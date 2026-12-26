/**
 * 本地学习资料库（`data/huoran/materials/`）：只保存学生自己导入的原文、
 * 提取后的可读文本和少量元数据。不调用模型、不联网、不写图谱/note-text，
 * 也不改已有笔记来源与检索。
 *
 * 每份资料一个随机 id 目录：
 *   - meta.json  元数据与真实章节/页码索引（媒体与扫描版 PDF 额外记录初始 revision；扫描版 PDF 用 pdfOcr 标记）
 *   - text.md    初始提取正文（永不覆盖，保留原始 OCR/转写结果）
 *   - original   上传的原始字节（GET ?id=&original=1 原样下载）
 *   - proofreading.json  仅图片/视频/扫描版 PDF 校对后存在；原子保存最新修订与校对正文
 * 写入使用临时文件/目录再原子重命名；读取、修改和删除都拒绝符号链接。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { PATHS } from "../../config.ts";
import { removeLeftoverTemps, writeFileAtomicSync } from "../store/atomic-write.ts";
import { OCR_REVIEW_NOTICE, TRANSCRIPT_REVIEW_NOTICE } from "./material-media.ts";
import { isPublicDemo } from "./public-demo.ts";
import {
	LearningMaterialError,
	MAX_MATERIAL_BODY_BYTES,
	MAX_MATERIAL_FILE_BYTES,
	deriveMaterialTitle,
	extractMaterialSections,
	parseLearningMaterialFile,
	type LearningMaterialKind,
	type LearningMaterialSection,
	type PdfOcrMetadata,
} from "./learning-material-parse.ts";

export {
	LearningMaterialError,
	MAX_MATERIAL_BODY_BYTES,
	MAX_MATERIAL_FILE_BYTES,
	type LearningMaterialKind,
	type LearningMaterialSection,
};

export interface LearningMaterial {
	id: string;
	title: string;
	sections: LearningMaterialSection[];
	/** 原始上传文件的字节数。 */
	size: number;
	/** 仅图片/视频与扫描版 PDF 对外暴露校对契约；普通 PDF 等格式保持原对象结构。 */
	kind?: "image" | "video" | "pdf";
	revision?: string;
	needsReview?: boolean;
}

/** 文档正文只读，引用按内容标识。媒体校对已有独立修订号，继续沿用。 */
export function materialRevision(material: LearningMaterial, text: string): string {
	if (material.revision) return material.revision;
	const digest = createHash("sha256").update(material.id).update("\0").update(text).digest("hex").slice(0, 24);
	return "rev_" + digest;
}

interface StoredLearningMaterial {
	version: 1;
	id: string;
	title: string;
	fileName: string;
	kind: LearningMaterialKind;
	size: number;
	createdAt: string;
	sections: LearningMaterialSection[];
	/** 仅扫描版 PDF 存在：记录本机 OCR 页数；普通 PDF 无此字段，用于区分校对型扫描件。 */
	pdfOcr?: PdfOcrMetadata;
	revision?: string;
}

interface StoredProofreading {
	version: 1;
	revision: string;
	text: string;
}

type ProofreadingRead =
	| { state: "absent" }
	| { state: "invalid" }
	| { state: "present"; value: StoredProofreading };

/** 校对正文上限：控制请求体与本地存储，避免超大 JSON/持久化放大。 */
export const MAX_MATERIAL_TEXT_BYTES = 1024 * 1024;
export const MAX_MATERIAL_PATCH_BODY_BYTES = 3 * 1024 * 1024;

const DIR = path.join(PATHS.data, "huoran", "materials");
const MATERIAL_ID = /^mat_[a-f0-9]{24}$/;
const META_FILE = "meta.json";
const TEXT_FILE = "text.md";
const ORIGINAL_FILE = "original";
const PROOFREADING_FILE = "proofreading.json";
const OWNED_FILES = [META_FILE, TEXT_FILE, ORIGINAL_FILE, PROOFREADING_FILE] as const;
const KINDS: readonly LearningMaterialKind[] = ["pdf", "markdown", "text", "srt", "vtt", "html", "docx", "pptx", "image", "video"];
const REVIEW_NOTICES = new Set([OCR_REVIEW_NOTICE, TRANSCRIPT_REVIEW_NOTICE]);
const LOCK_PREFIX = ".tmp-lock-";
const LOCK_STALE_MS = 30_000;

export function isValidLearningMaterialId(id: string): boolean {
	return MATERIAL_ID.test(id);
}

function isMediaKind(kind: LearningMaterialKind): kind is "image" | "video" {
	return kind === "image" || kind === "video";
}

function isScannedPdf(record: Pick<StoredLearningMaterial, "pdfOcr">): boolean {
	return record.pdfOcr !== undefined;
}

function isProofreadable(record: StoredLearningMaterial): boolean {
	return isMediaKind(record.kind) || isScannedPdf(record);
}

function isRevision(value: unknown): value is string {
	return typeof value === "string"
		&& value.length >= 1
		&& value.length <= 128
		&& !/[\x00-\x1f\x7f/\\]/.test(value);
}

function newRevision(): string {
	return `rev_${randomBytes(12).toString("hex")}`;
}

function legacyRevision(record: StoredLearningMaterial): string {
	const digest = createHash("sha256")
		.update(JSON.stringify([record.id, record.kind, record.createdAt, record.size]))
		.digest("hex")
		.slice(0, 24);
	return `rev_${digest}`;
}

function hasReviewNotice(text: string): boolean {
	return text.split(/\r?\n/).some((line) => REVIEW_NOTICES.has(line.trim()));
}

/** 图片 OCR 一律先视为未核对；视频只有本机语音转写（带结构化提示行）才需要核对。 */
function mediaNeedsReview(kind: "image" | "video", text: string, reviewed: boolean): boolean {
	if (reviewed) return false;
	return kind === "image" || hasReviewNotice(text);
}

/** 扫描版 PDF 的 OCR 正文在显式校对前一律待核对；普通 PDF 不进入校对契约。 */
function materialNeedsReview(record: StoredLearningMaterial, text: string, reviewed: boolean): boolean {
	if (reviewed) return false;
	if (isScannedPdf(record)) return true;
	return isMediaKind(record.kind) ? mediaNeedsReview(record.kind, text, false) : false;
}

function safeUploadName(raw: string): string {
	const base = raw.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
	const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
	return cleaned || "未命名资料";
}

interface MaterialViewState {
	revision?: string;
	needsReview?: boolean;
	sections?: LearningMaterialSection[];
}

/** 校对会增删标题或换行，章节索引必须按当前正文只读派生，不改写初始 meta.json。 */
function sectionsFromText(title: string, text: string): LearningMaterialSection[] {
	return extractMaterialSections(text).map((section) => ({
		title: section.title || title,
		line: section.line,
		...(section.page === undefined ? {} : { page: section.page }),
	}));
}

function publicMaterial(record: StoredLearningMaterial, state?: MaterialViewState): LearningMaterial {
	const base: LearningMaterial = {
		id: record.id,
		title: record.title,
		sections: (state?.sections ?? record.sections).map((section) => ({ ...section })),
		size: record.size,
	};
	if (!isProofreadable(record)) return base;
	const revision = state?.revision ?? record.revision ?? legacyRevision(record);
	const kind = isScannedPdf(record) ? "pdf" : record.kind as "image" | "video";
	return {
		...base,
		kind,
		revision,
		needsReview: state?.needsReview ?? false,
	};
}

function isKind(value: unknown): value is LearningMaterialKind {
	return typeof value === "string" && (KINDS as readonly string[]).includes(value);
}

function validateStoredMaterial(raw: unknown, id: string): StoredLearningMaterial | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const item = raw as Record<string, unknown>;
	if (item.version !== 1 || item.id !== id) return null;
	if (typeof item.title !== "string" || !item.title.trim()) return null;
	if (typeof item.fileName !== "string" || !item.fileName.trim()) return null;
	if (!isKind(item.kind)) return null;
	if (typeof item.createdAt !== "string" || !Number.isFinite(Date.parse(item.createdAt))) return null;
	if (!Number.isSafeInteger(item.size) || (item.size as number) < 0) return null;
	if (item.revision !== undefined && !isRevision(item.revision)) return null;
	let pdfOcr: PdfOcrMetadata | undefined;
	if (item.pdfOcr !== undefined) {
		if (item.kind !== "pdf" || !item.pdfOcr || typeof item.pdfOcr !== "object" || Array.isArray(item.pdfOcr)) return null;
		const rawOcr = item.pdfOcr as Record<string, unknown>;
		if (!Number.isSafeInteger(rawOcr.pageCount) || (rawOcr.pageCount as number) < 1) return null;
		pdfOcr = { pageCount: rawOcr.pageCount as number };
	}
	if (!Array.isArray(item.sections)) return null;
	const sections: LearningMaterialSection[] = [];
	for (const rawSection of item.sections) {
		if (!rawSection || typeof rawSection !== "object" || Array.isArray(rawSection)) return null;
		const section = rawSection as Record<string, unknown>;
		if (typeof section.title !== "string" || !section.title.trim() || section.title.length > 240) return null;
		if (!Number.isSafeInteger(section.line) || (section.line as number) < 1) return null;
		if (section.page !== undefined && (!Number.isSafeInteger(section.page) || (section.page as number) < 1)) return null;
		sections.push({
			title: section.title,
			line: section.line as number,
			...(section.page === undefined ? {} : { page: section.page as number }),
		});
	}
	return {
		version: 1,
		id,
		title: item.title,
		fileName: item.fileName,
		kind: item.kind,
		size: item.size as number,
		createdAt: item.createdAt,
		sections,
		...(pdfOcr === undefined ? {} : { pdfOcr }),
		...(item.revision === undefined ? {} : { revision: item.revision }),
	};
}

function materialDirectory(id: string): string {
	return path.join(DIR, id);
}

function readStoredMeta(id: string): StoredLearningMaterial | null {
	if (!isValidLearningMaterialId(id)) return null;
	const directory = materialDirectory(id);
	let dirStat: fs.Stats;
	try {
		dirStat = fs.lstatSync(directory);
	} catch {
		return null;
	}
	if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null;
	const metaPath = path.join(directory, META_FILE);
	try {
		const stat = fs.lstatSync(metaPath);
		if (!stat.isFile() || stat.isSymbolicLink()) return null;
		return validateStoredMaterial(JSON.parse(fs.readFileSync(metaPath, "utf-8")) as unknown, id);
	} catch {
		return null;
	}
}

function readOwnedText(directory: string): string | null {
	const textPath = path.join(directory, TEXT_FILE);
	try {
		const stat = fs.lstatSync(textPath);
		if (!stat.isFile() || stat.isSymbolicLink()) return null;
		return fs.readFileSync(textPath, "utf-8");
	} catch {
		return null;
	}
}

function hasRegularOwnedFile(directory: string, name: string): boolean {
	try {
		const stat = fs.lstatSync(path.join(directory, name));
		return stat.isFile() && !stat.isSymbolicLink();
	} catch {
		return false;
	}
}

function readProofreading(directory: string): ProofreadingRead {
	const file = path.join(directory, PROOFREADING_FILE);
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "absent" };
		return { state: "invalid" };
	}
	if (!stat.isFile() || stat.isSymbolicLink()) return { state: "invalid" };
	let parsed: unknown;
	try {
		parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
	} catch {
		return { state: "invalid" };
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { state: "invalid" };
	const value = parsed as Record<string, unknown>;
	if (value.version !== 1 || !isRevision(value.revision) || typeof value.text !== "string") {
		return { state: "invalid" };
	}
	const text = value.text;
	if (!text.trim() || text.includes("\0") || Buffer.byteLength(text, "utf8") > MAX_MATERIAL_TEXT_BYTES) {
		return { state: "invalid" };
	}
	return { state: "present", value: { version: 1, revision: value.revision, text } };
}

interface MaterialContent {
	text: string;
	revision?: string;
	needsReview?: boolean;
}

function readMaterialContent(record: StoredLearningMaterial): MaterialContent | null {
	const directory = materialDirectory(record.id);
	const proofreading = readProofreading(directory);
	if (proofreading.state === "invalid") return null;
	const initialText = readOwnedText(directory);
	if (initialText === null) return null;
	const reviewed = proofreading.state === "present";
	const text = reviewed ? proofreading.value.text : initialText;
	if (!isProofreadable(record)) return { text };
	const revision = reviewed
		? proofreading.value.revision
		: (record.revision ?? legacyRevision(record));
	return {
		text,
		revision,
		needsReview: materialNeedsReview(record, text, reviewed),
	};
}

function readProofreadableViewState(record: StoredLearningMaterial): MaterialViewState | null {
	if (!isProofreadable(record)) return null;
	const directory = materialDirectory(record.id);
	const proofreading = readProofreading(directory);
	if (proofreading.state === "invalid") return null;
	if (proofreading.state === "present") {
		if (!hasRegularOwnedFile(directory, TEXT_FILE)) return null;
		return {
			revision: proofreading.value.revision,
			needsReview: materialNeedsReview(record, proofreading.value.text, true),
			sections: sectionsFromText(record.title, proofreading.value.text),
		};
	}
	const initialText = readOwnedText(directory);
	if (initialText === null) return null;
	return {
		revision: record.revision ?? legacyRevision(record),
		needsReview: materialNeedsReview(record, initialText, false),
		sections: sectionsFromText(record.title, initialText),
	};
}

export function listLearningMaterials(): LearningMaterial[] {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(DIR, { withFileTypes: true });
	} catch {
		return [];
	}
	const found: Array<{ record: StoredLearningMaterial; state?: MaterialViewState }> = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || !isValidLearningMaterialId(entry.name)) continue;
		const record = readStoredMeta(entry.name);
		if (!record) continue;
		if (isProofreadable(record)) {
			const state = readProofreadableViewState(record);
			if (!state) continue;
			found.push({ record, state });
		} else {
			found.push({ record });
		}
	}
	found.sort((a, b) => b.record.createdAt.localeCompare(a.record.createdAt) || a.record.id.localeCompare(b.record.id));
	return found.map(({ record, state }) => publicMaterial(record, state));
}

export function readLearningMaterial(id: string): { material: LearningMaterial; text: string } | null {
	const record = readStoredMeta(id);
	if (!record) return null;
	const content = readMaterialContent(record);
	if (!content) return null;
	return {
		material: publicMaterial(record, {
			revision: content.revision,
			needsReview: content.needsReview,
			sections: sectionsFromText(record.title, content.text),
		}),
		text: content.text,
	};
}

export function readLearningMaterialOriginal(id: string): { fileName: string; bytes: Uint8Array } | null {
	const record = readStoredMeta(id);
	if (!record) return null;
	const originalPath = path.join(materialDirectory(id), ORIGINAL_FILE);
	try {
		const stat = fs.lstatSync(originalPath);
		if (!stat.isFile() || stat.isSymbolicLink()) return null;
		const buffer = fs.readFileSync(originalPath);
		return {
			fileName: record.fileName,
			bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
		};
	} catch {
		return null;
	}
}

export interface ImportLearningMaterialOptions {
	/** 可选取消信号；取消后不继续本机识别、重试或写入资料目录。 */
	signal?: AbortSignal;
}

export async function importLearningMaterial(
	file: File,
	options: ImportLearningMaterialOptions = {},
): Promise<LearningMaterial> {
	const signal = options.signal;
	signal?.throwIfAborted();
	if (file.size > MAX_MATERIAL_FILE_BYTES) {
		throw new LearningMaterialError("文件过大，最大 25 MiB。", 413);
	}
	const bytes = new Uint8Array(await file.arrayBuffer());
	signal?.throwIfAborted();
	if (bytes.byteLength === 0) throw new LearningMaterialError("文件是空的。");
	if (bytes.byteLength > MAX_MATERIAL_FILE_BYTES) {
		throw new LearningMaterialError("文件过大，最大 25 MiB。", 413);
	}
	const fileName = safeUploadName(file.name || "未命名资料");
	const parsed = await parseLearningMaterialFile(fileName, bytes, { signal });
	signal?.throwIfAborted();
	const title = deriveMaterialTitle(fileName, parsed.text, parsed.title);
	const sections = sectionsFromText(title, parsed.text);
	signal?.throwIfAborted();

	fs.mkdirSync(DIR, { recursive: true });
	let id = "";
	let directory = "";
	for (let attempt = 0; attempt < 5; attempt++) {
		id = `mat_${randomBytes(12).toString("hex")}`;
		directory = materialDirectory(id);
		if (!fs.existsSync(directory)) break;
	}
	signal?.throwIfAborted();
	const proofreadable = isMediaKind(parsed.kind) || parsed.pdfOcr !== undefined;
	const revision = proofreadable ? newRevision() : undefined;
	const record: StoredLearningMaterial = {
		version: 1,
		id,
		title,
		fileName,
		kind: parsed.kind,
		size: bytes.byteLength,
		createdAt: new Date().toISOString(),
		sections,
		...(parsed.pdfOcr === undefined ? {} : { pdfOcr: parsed.pdfOcr }),
		...(revision === undefined ? {} : { revision }),
	};
	const temp = path.join(DIR, `.tmp-${id}`);
	try {
		signal?.throwIfAborted();
		fs.mkdirSync(temp, { recursive: true });
		fs.writeFileSync(path.join(temp, ORIGINAL_FILE), bytes);
		writeFileAtomicSync(path.join(temp, TEXT_FILE), parsed.text, { allowInPlaceFallback: true });
		writeFileAtomicSync(path.join(temp, META_FILE), JSON.stringify(record, null, "\t"), { allowInPlaceFallback: true });
		fs.renameSync(temp, directory);
	} catch (error) {
		try {
			fs.rmSync(temp, { recursive: true, force: true });
		} catch {
			/* 清理临时目录失败不覆盖原始写入错误 */
		}
		throw error;
	}
	return publicMaterial(record, proofreadable ? {
		revision: record.revision,
		needsReview: materialNeedsReview(record, parsed.text, false),
	} : undefined);
}

/** 同一进程与多 worker 共用目录内独占锁文件；锁文件放在资料目录外，不污染删除白名单。 */
function withMaterialLock<T>(id: string, work: () => T): T {
	const lockPath = path.join(DIR, `${LOCK_PREFIX}${id}`);
	for (;;) {
		try {
			const fd = fs.openSync(lockPath, "wx", 0o600);
			try {
				fs.writeFileSync(fd, `${process.pid}\n${Date.now()}\n`);
			} finally {
				fs.closeSync(fd);
			}
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			try {
				const stat = fs.lstatSync(lockPath);
				if (!stat.isFile() || stat.isSymbolicLink()) {
					throw new LearningMaterialError("资料正在被修改，请稍后重试。", 409);
				}
				if (Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
					fs.unlinkSync(lockPath);
					continue;
				}
			} catch (statError) {
				if (statError instanceof LearningMaterialError) throw statError;
				if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue;
				throw statError;
			}
			// 让客户端保留草稿并重试，避免同步等待锁时阻塞同一进程里的其他学习请求。
			throw new LearningMaterialError("资料正在被修改，请稍后重试。", 409);
		}
	}
	try {
		return work();
	} finally {
		try {
			fs.unlinkSync(lockPath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				console.warn("[materials] 无法清理资料修改锁:", error);
			}
		}
	}
}

function normalizeProofreadText(raw: string): string {
	if (raw.includes("\0")) throw new LearningMaterialError("校对后的正文不能包含空字符。", 400);
	if (Buffer.byteLength(raw, "utf8") > MAX_MATERIAL_TEXT_BYTES) {
		throw new LearningMaterialError("校对文本过大，最大 1 MiB。", 413);
	}
	const lines = raw.replace(/\r\n?/g, "\n").split("\n");
	const kept: string[] = [];
	let removedNotice = false;
	for (const line of lines) {
		if (REVIEW_NOTICES.has(line.trim())) {
			removedNotice = true;
			continue;
		}
		kept.push(line);
	}
	// 只清理待核对提示行及其在正文开头留下的分隔空行，绝不任意裁剪正文。
	if (removedNotice) {
		while (kept.length > 0 && kept[0]!.trim() === "") kept.shift();
	}
	const text = kept.join("\n");
	if (!text.trim()) throw new LearningMaterialError("校对后的正文不能为空。", 400);
	return text;
}

const PDF_PAGE_MARKER_LINE = /^\s*---\s*Page\s+(\d+)\s*---\s*$/i;

/** 扫描版 PDF 的校对正文必须原顺序保留真实页码标记，防止误删/改号/调换后错配出处。 */
function validateScannedPdfPageMarkers(text: string, pageCount: number): void {
	const markers: Array<{ line: string; number: number }> = [];
	for (const line of text.split("\n")) {
		const match = PDF_PAGE_MARKER_LINE.exec(line);
		if (!match) continue;
		markers.push({ line, number: Number(match[1]) });
	}
	for (let index = 0; index < markers.length; index++) {
		const marker = markers[index]!;
		if (marker.line !== `--- Page ${index + 1} ---` || marker.number !== index + 1) {
			throw new LearningMaterialError(
				"扫描版 PDF 的页码标记必须按原顺序完整保留（--- Page 1 --- 至 --- Page N ---），不能改动、删除或调换。",
				400,
			);
		}
	}
	if (markers.length !== pageCount) {
		throw new LearningMaterialError(
			`扫描版 PDF 校对正文必须保留全部 ${pageCount} 个页码标记（--- Page 1 --- 至 --- Page ${pageCount} ---），不能改动、删除或调换。`,
			400,
		);
	}
}

export function proofreadLearningMaterial(input: unknown): { material: LearningMaterial; text: string } {
	if (isPublicDemo()) throw new LearningMaterialError("公开示范课模式不支持修改资料。", 403);
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw new LearningMaterialError("请求格式不正确，需要 JSON {id, revision, text}。", 400);
	}
	const body = input as Record<string, unknown>;
	const keys = Object.keys(body);
	if (keys.length !== 3 || !["id", "revision", "text"].every((key) => Object.hasOwn(body, key))) {
		throw new LearningMaterialError("请求格式不正确，需要 JSON {id, revision, text}。", 400);
	}
	if (typeof body.id !== "string" || typeof body.revision !== "string" || typeof body.text !== "string") {
		throw new LearningMaterialError("请求字段 id、revision、text 必须是字符串。", 400);
	}
	const id = body.id;
	const revision = body.revision;
	const text = normalizeProofreadText(body.text);
	if (!id) throw new LearningMaterialError("资料 id 无效。", 400);
	if (/[\\/\u0000-\u001f\u007f]/.test(id) || id === "." || id === ".." || id.includes("..")) {
		throw new LearningMaterialError("资料 id 无效。", 400);
	}
	if (!isValidLearningMaterialId(id)) throw new LearningMaterialError("没有找到这份资料。", 404);
	if (!isRevision(revision)) throw new LearningMaterialError("资料 revision 无效。", 400);

	const directory = materialDirectory(id);
	let dirStat: fs.Stats;
	try {
		dirStat = fs.lstatSync(directory);
	} catch {
		throw new LearningMaterialError("没有找到这份资料。", 404);
	}
	if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new LearningMaterialError("没有找到这份资料。", 404);

	return withMaterialLock(id, () => {
		const record = readStoredMeta(id);
		if (!record) throw new LearningMaterialError("没有找到这份资料。", 404);
		if (!isProofreadable(record)) {
			throw new LearningMaterialError("只有图片、视频或扫描版 PDF 资料支持校对提取文字。", 400);
		}
		const proofreading = readProofreading(directory);
		if (proofreading.state === "invalid") {
			throw new LearningMaterialError("资料校对文件状态异常，未保存修改。", 409);
		}
		const initialText = readOwnedText(directory);
		if (initialText === null) {
			throw new LearningMaterialError("资料正文状态异常，未保存修改。", 409);
		}
		try {
			const originalStat = fs.lstatSync(path.join(directory, ORIGINAL_FILE));
			if (!originalStat.isFile() || originalStat.isSymbolicLink()) {
				throw new LearningMaterialError("资料原件状态异常，未保存修改。", 409);
			}
		} catch (error) {
			if (error instanceof LearningMaterialError) throw error;
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		const currentRevision = proofreading.state === "present"
			? proofreading.value.revision
			: (record.revision ?? legacyRevision(record));
		if (revision !== currentRevision) {
			throw new LearningMaterialError("资料已被更新，请刷新后重试。", 409);
		}
		if (isScannedPdf(record)) validateScannedPdfPageMarkers(text, record.pdfOcr!.pageCount);
		const nextRevision = newRevision();
		const next: StoredProofreading = { version: 1, revision: nextRevision, text };
		const proofreadingPath = path.join(directory, PROOFREADING_FILE);
		removeLeftoverTemps(proofreadingPath);
		writeFileAtomicSync(proofreadingPath, JSON.stringify(next, null, "\t"), { allowInPlaceFallback: true });
		return {
			material: publicMaterial(record, {
				revision: nextRevision,
				needsReview: materialNeedsReview(record, text, true),
				sections: sectionsFromText(record.title, text),
			}),
			text,
		};
	});
}

export function deleteLearningMaterial(id: string): boolean {
	if (!isValidLearningMaterialId(id)) return false;
	const directory = materialDirectory(id);
	let dirStat: fs.Stats;
	try {
		dirStat = fs.lstatSync(directory);
	} catch {
		return false;
	}
	if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return false;
	return withMaterialLock(id, () => {
		if (!readStoredMeta(id)) return false;
		let names: string[];
		try {
			names = fs.readdirSync(directory);
		} catch {
			return false;
		}
		const allowed = new Set<string>(OWNED_FILES);
		if (names.some((name) => !allowed.has(name))) {
			throw new LearningMaterialError("资料目录包含未知内容，未删除任何文件。", 409);
		}
		// 先全部核对再删除：任何符号链接/异常文件都让本次删除整体拒绝。
		for (const name of OWNED_FILES) {
			const file = path.join(directory, name);
			let stat: fs.Stats;
			try {
				stat = fs.lstatSync(file);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
				throw error;
			}
			if (!stat.isFile() || stat.isSymbolicLink()) {
				throw new LearningMaterialError("资料文件状态异常，未删除任何文件。", 409);
			}
		}
		for (const name of OWNED_FILES) {
			try {
				fs.unlinkSync(path.join(directory, name));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}
		try {
			fs.rmdirSync(directory);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
			if ((error as NodeJS.ErrnoException).code === "ENOTEMPTY") {
				throw new LearningMaterialError("资料目录状态已变化，未能删除目录。", 409);
			}
			throw error;
		}
		return true;
	});
}
