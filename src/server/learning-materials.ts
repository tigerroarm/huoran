/**
 * 本地学习资料库（`data/huoran/materials/`）：只保存学生自己导入的原文、
 * 提取后的可读文本和少量元数据。不调用模型、不联网、不写图谱/note-text，
 * 也不改已有笔记来源与检索。
 *
 * 每份资料一个随机 id 目录，目录内固定三份文件：
 *   - meta.json  元数据与真实章节/页码索引
 *   - text.md    提取后的正文（GET ?id= 与 readLearningMaterial 返回）
 *   - original   上传的原始字节（GET ?id=&original=1 原样下载）
 * 写入先落在同目录临时文件夹再原子重命名；读取和删除都拒绝符号链接。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import { PATHS } from "../../config.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import {
	LearningMaterialError,
	MAX_MATERIAL_BODY_BYTES,
	MAX_MATERIAL_FILE_BYTES,
	deriveMaterialTitle,
	extractMaterialSections,
	parseLearningMaterialFile,
	type LearningMaterialKind,
	type LearningMaterialSection,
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
}

interface StoredLearningMaterial extends LearningMaterial {
	version: 1;
	fileName: string;
	kind: LearningMaterialKind;
	createdAt: string;
}

const DIR = path.join(PATHS.data, "huoran", "materials");
const MATERIAL_ID = /^mat_[a-f0-9]{24}$/;
const META_FILE = "meta.json";
const TEXT_FILE = "text.md";
const ORIGINAL_FILE = "original";
const OWNED_FILES = [META_FILE, TEXT_FILE, ORIGINAL_FILE] as const;
const KINDS: readonly LearningMaterialKind[] = ["pdf", "markdown", "text", "srt", "vtt", "html", "docx", "pptx", "image", "video"];

export function isValidLearningMaterialId(id: string): boolean {
	return MATERIAL_ID.test(id);
}

function safeUploadName(raw: string): string {
	const base = raw.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
	const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
	return cleaned || "未命名资料";
}

function publicMaterial(record: StoredLearningMaterial | LearningMaterial): LearningMaterial {
	return {
		id: record.id,
		title: record.title,
		sections: record.sections.map((section) => ({ ...section })),
		size: record.size,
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

export function listLearningMaterials(): LearningMaterial[] {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(DIR, { withFileTypes: true });
	} catch {
		return [];
	}
	const found: StoredLearningMaterial[] = [];
	for (const entry of entries) {
		if (!entry.isDirectory() || !isValidLearningMaterialId(entry.name)) continue;
		const record = readStoredMeta(entry.name);
		if (record) found.push(record);
	}
	found.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
	return found.map(publicMaterial);
}

export function readLearningMaterial(id: string): { material: LearningMaterial; text: string } | null {
	const record = readStoredMeta(id);
	if (!record) return null;
	const text = readOwnedText(materialDirectory(id));
	if (text === null) return null;
	return { material: publicMaterial(record), text };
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

export async function importLearningMaterial(file: File): Promise<LearningMaterial> {
	if (file.size > MAX_MATERIAL_FILE_BYTES) {
		throw new LearningMaterialError("文件过大，最大 25 MiB。", 413);
	}
	const bytes = new Uint8Array(await file.arrayBuffer());
	if (bytes.byteLength === 0) throw new LearningMaterialError("文件是空的。");
	if (bytes.byteLength > MAX_MATERIAL_FILE_BYTES) {
		throw new LearningMaterialError("文件过大，最大 25 MiB。", 413);
	}
	const fileName = safeUploadName(file.name || "未命名资料");
	const parsed = await parseLearningMaterialFile(fileName, bytes);
	const title = deriveMaterialTitle(fileName, parsed.text, parsed.title);
	const sections = extractMaterialSections(parsed.text).map((section) => ({
		title: section.title || title,
		line: section.line,
		...(section.page === undefined ? {} : { page: section.page }),
	}));

	fs.mkdirSync(DIR, { recursive: true });
	let id = "";
	let directory = "";
	for (let attempt = 0; attempt < 5; attempt++) {
		id = `mat_${randomBytes(12).toString("hex")}`;
		directory = materialDirectory(id);
		if (!fs.existsSync(directory)) break;
	}
	const record: StoredLearningMaterial = {
		version: 1,
		id,
		title,
		fileName,
		kind: parsed.kind,
		size: bytes.byteLength,
		createdAt: new Date().toISOString(),
		sections,
	};
	const temp = path.join(DIR, `.tmp-${id}`);
	try {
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
	return publicMaterial(record);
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
}
