/**
 * 本地学习资料的结构化提取（不调用模型、不联网）。
 *
 * PDF 复用仓库已有的 pdfjs 转换；Office 文档在内存里按受限 ZIP 读取，
 * 拒绝多卷、加密、ZIP64、路径穿越、重复条目和超量解压；HTML 用
 * linkedom + Turndown 转成 Markdown；板书图片和视频只交给 material-media
 * 的本机受限工具处理。所有分页/行号都来自实际提取出的文本，找不到真实
 * 分页标记时绝不补造页码。
 */

import { crc32, inflateRawSync } from "node:zlib";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { convertPdf, openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { joinPages, type PdfPage } from "../agent/subagents/pdf-markdown.ts";
import { renderOpenPdfPage } from "../agent/subagents/headless.ts";
import {
	MaterialMediaError,
	OCR_REVIEW_NOTICE,
	TRANSCRIPT_REVIEW_NOTICE,
	detectImageFormat,
	extractMaterialVideo,
	isSupportedVideoSignature,
	recognizeMaterialImage,
	type MaterialVideoFormat,
} from "./material-media.ts";

/** 上传原始文件的硬上限（25 MiB），与现有资料导入保持一致。 */
export const MAX_MATERIAL_FILE_BYTES = 25 * 1024 * 1024;
/** multipart 请求体的硬上限，给文件名和边界留出 1 MiB。 */
export const MAX_MATERIAL_BODY_BYTES = 26 * 1024 * 1024;

const MAX_PDF_PAGES = 1000;
const MAX_SELECTED_TEXT_CHARS = 20_000_000;
const CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/;
const utf8Strict = new TextDecoder("utf-8", { fatal: true });
const utf8Name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const turndown = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });

export type LearningMaterialKind = "pdf" | "markdown" | "text" | "srt" | "vtt" | "html" | "docx" | "pptx" | "image" | "video";

export interface LearningMaterialSection {
	title: string;
	/** 1-based 行号，指向提取后正文（readLearningMaterial 返回的 text）里的真实行。 */
	line: number;
	/** 仅当原文存在真实分页/幻灯片标记时给出。 */
	page?: number;
}

/** 仅扫描型 PDF 使用：记录真实页数，供公开契约与校对页码标记校验。 */
export interface PdfOcrMetadata {
	pageCount: number;
}

export interface ParsedLearningMaterial {
	kind: LearningMaterialKind;
	text: string;
	/** 文档自带的标题（如 HTML <title>）；没有时由首个一级标题或文件名补齐。 */
	title?: string;
	/** 仅扫描型 PDF（本机逐页 OCR 产出正文）存在；普通 PDF 不设置，保持旧响应契约。 */
	pdfOcr?: PdfOcrMetadata;
}

export interface ParseLearningMaterialOptions {
	/** 可选取消信号；取消后停止本机工具、重试并释放资源，不返回半成品。 */
	signal?: AbortSignal;
}

export class LearningMaterialError extends Error {
	constructor(message: string, public readonly status = 400) {
		super(message);
		this.name = "LearningMaterialError";
	}
}

const fail = (message: string, status = 400): never => {
	throw new LearningMaterialError(message, status);
};

function decodeUtf8Text(bytes: Uint8Array, what = "文件"): string {
	let text: string;
	try {
		text = utf8Strict.decode(bytes);
	} catch {
		fail(`${what}不是有效的 UTF-8 文本。`);
	}
	if (CONTROL_CHARS.test(text!)) fail(`${what}包含二进制或控制字符，不是可读文本。`);
	return text!;
}

function assertText(text: string): string {
	if (!text.trim()) fail("资料中没有可提取的文字。");
	return text;
}

function sanitizeTitleText(value: string): string {
	return value
		.replace(/[\u0000-\u001f\u007f]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 160);
}

function cleanSectionTitle(raw: string): string {
	return raw
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/\*\*|__|[*`]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 200);
}

// ─── 章节/标题提取 ─────────────────────────────────────────────────────────

const MARKDOWN_HEADING = /^\s{0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$/;
const PAGE_MARKER = /^\s*---\s*Page\s+(\d+)\s*---\s*$/i;
const CHAPTER_HEADING = /^(?:第\s*[0-9零〇一二三四五六七八九十百千万两]+\s*[章节回讲课编部篇单元]|(?:chapter|unit|lesson|part|lecture|section)\s+[0-9ivxlcdm]+(?:\b|[\s:：.、-]))/i;

function isFenceLine(line: string): string | null {
	const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
	return match?.[1] ?? null;
}

/** 扫描提取文本里的 Markdown 标题和常见教材章节标题，记录真实行号/页码。 */
export function extractMaterialSections(text: string, splitLines?: readonly string[]): LearningMaterialSection[] {
	const lines = splitLines ?? text.split(/\r?\n/);
	const sections: LearningMaterialSection[] = [];
	let page: number | undefined;
	let fence: string | null = null;
	let firstContent: { line: number; page?: number } | undefined;
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i]!;
		fence = updateFence(raw, fence);
		if (fence) continue;
		const marker = PAGE_MARKER.exec(raw);
		if (marker) {
			page = Number(marker[1]);
			continue;
		}
		const heading = MARKDOWN_HEADING.exec(raw);
		let title = heading ? cleanSectionTitle(heading[2] ?? "") : "";
		const trimmed = raw.trim();
		if (!title && trimmed.length >= 2 && trimmed.length <= 120
			&& !/^(?:[-*+>]|\d+[.)、])\s*/.test(trimmed)
			&& !/[。！？!?；;，,]$/.test(trimmed)
			&& CHAPTER_HEADING.test(trimmed)) {
			title = cleanSectionTitle(trimmed);
		}
		if (title) {
			sections.push({ title, line: i + 1, ...(page !== undefined ? { page } : {}) });
			continue;
		}
		if (!firstContent && trimmed) firstContent = { line: i + 1, ...(page !== undefined ? { page } : {}) };
	}
	if (sections.length > 0) return sections;
	return [{ title: "", line: firstContent?.line ?? 1, ...(firstContent?.page !== undefined ? { page: firstContent.page } : {}) }];
}

/** 只在同一围栏符号且长度不短于开头时关闭代码围栏。 */
function updateFence(line: string, current: string | null): string | null {
	if (!current) return isFenceLine(line);
	const match = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
	if (!match) return current;
	const fence = match[1]!;
	return fence[0] === current[0] && fence.length >= current.length ? null : current;
}

export function deriveMaterialTitle(fileName: string, text: string, preferred?: string): string {
	const preferredClean = preferred ? sanitizeTitleText(preferred) : "";
	if (preferredClean) return preferredClean;
	const lines = text.split(/\r?\n/);
	let fence: string | null = null;
	for (const line of lines) {
		fence = updateFence(line, fence);
		if (fence) continue;
		const match = /^\s{0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$/.exec(line);
		if (match && match[1] === "#") {
			const heading = cleanSectionTitle(match[2] ?? "");
			if (heading) return sanitizeTitleText(heading);
		}
	}
	const base = fileName.replace(/\\/g, "/").split("/").pop() || fileName;
	const stem = base.replace(/\.(?:pdf|md|markdown|txt|srt|vtt|html?|docx|pptx|png|jpe?g|webp|mp4|mov|webm|mkv)$/i, "");
	return sanitizeTitleText(stem) || "未命名资料";
}

// ─── 文本 / Markdown / 字幕 / HTML ─────────────────────────────────────────

function parsePlain(kind: "markdown" | "text", bytes: Uint8Array): ParsedLearningMaterial {
	const text = assertText(decodeUtf8Text(bytes));
	return { kind, text };
}

function decodeEntities(value: string): string {
	return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (entity, body: string) => {
		if (body === "amp") return "&";
		if (body === "lt") return "<";
		if (body === "gt") return ">";
		if (body === "quot") return '"';
		if (body === "apos") return "'";
		if (body === "nbsp") return " ";
		if (body.startsWith("#x") || body.startsWith("#X")) {
			const code = Number.parseInt(body.slice(2), 16);
			return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
		}
		const code = Number.parseInt(body.slice(1), 10);
		return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
	});
}

const TIMESTAMP_LINE = /^\s*([0-9:.,]+)\s*-->\s*([0-9:.,]+)(?:\s+.*)?$/;
const TIMESTAMP_VALUE = /^(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}$/;

function parseSubtitleCues(text: string, format: "srt" | "vtt"): string[] {
	const blocks: string[][] = [];
	let current: string[] = [];
	for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
		if (!line.trim()) {
			if (current.length > 0) blocks.push(current);
			current = [];
		} else {
			current.push(line);
		}
	}
	if (current.length > 0) blocks.push(current);

	const cues: string[] = [];
	for (const block of blocks) {
		const first = block[0]?.trim() ?? "";
		if (format === "vtt" && /^(?:WEBVTT(?:\s|$)|NOTE(?:\s|$)|STYLE(?:\s|$)|REGION(?:\s|$))/.test(first)) continue;
		const timeIndex = block.findIndex((line) => TIMESTAMP_LINE.test(line));
		if (timeIndex < 0) continue;
		const match = TIMESTAMP_LINE.exec(block[timeIndex]!)!;
		const start = match[1]!.trim();
		const end = match[2]!.trim();
		if (!TIMESTAMP_VALUE.test(start) || !TIMESTAMP_VALUE.test(end)) continue;
		const payload = block.slice(timeIndex + 1)
			.join("\n")
			.replace(/<[^>]*>/g, "")
			.split("\n")
			.map((line) => decodeEntities(line).trim())
			.filter((line, index, all) => line.length > 0 || (index > 0 && index < all.length - 1))
			.join("\n")
			.trim();
		if (!payload) continue;
		cues.push(`[${start} --> ${end}]\n${payload}`);
	}
	return cues;
}

function parseSubtitles(kind: "srt" | "vtt", bytes: Uint8Array): ParsedLearningMaterial {
	const raw = decodeUtf8Text(bytes);
	const cues = parseSubtitleCues(raw, kind);
	if (cues.length === 0) fail("没有找到可提取的字幕内容。");
	return { kind, text: cues.join("\n\n") };
}

function parseHtml(bytes: Uint8Array): ParsedLearningMaterial {
	const html = decodeUtf8Text(bytes, "HTML 文件");
	const { document } = parseHTML(html);
	const rawTitle = document.querySelector("title")?.textContent ?? "";
	for (const element of document.querySelectorAll("script,style,noscript,template,svg,iframe,object,embed,canvas")) {
		(element as unknown as { remove?: () => void }).remove?.();
	}
	const body = document.querySelector("body") ?? document.documentElement;
	let markdown: string;
	try {
		markdown = turndown.turndown(body?.innerHTML ?? html);
	} catch {
		return fail("无法解析这个 HTML 文件。");
	}
	const text = assertText(markdown.replace(/\r\n?/g, "\n").trim());
	const title = sanitizeTitleText(rawTitle);
	return { kind: "html", text, ...(title ? { title } : {}) };
}

// ─── 受限 ZIP（DOCX / PPTX） ────────────────────────────────────────────────

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_EOCD = 0x06054b50;
const MAX_ZIP_ENTRIES = 4096;
const MAX_ZIP_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 128 * 1024 * 1024;
const MAX_ZIP_EXTRACTED_BYTES = 48 * 1024 * 1024;

interface ZipEntry {
	name: string;
	dir: boolean;
	offset: number;
	from: number;
	compressed: number;
	size: number;
	method: number;
	crc: number;
	limit: number;
}

interface ZipArchive {
	has(name: string): boolean;
	names(): string[];
	extract(name: string): Buffer;
}

const zipFail = (): never => fail("Office 文档的压缩结构无效或超出安全限制。");

function openZip(input: Uint8Array): ZipArchive {
	const zip = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
	if (zip.length < 22) zipFail();
	const u16 = (at: number) => zip.readUInt16LE(at);
	const u32 = (at: number) => zip.readUInt32LE(at);
	let end = zip.length - 22;
	const lowest = Math.max(0, zip.length - 22 - 0xffff);
	for (; end >= lowest; end--) {
		if (u32(end) === ZIP_EOCD && end + 22 + u16(end + 20) === zip.length) break;
	}
	if (end < lowest) zipFail();
	const total = u16(end + 10);
	const start = u32(end + 16);
	if (u16(end + 4) !== 0 || u16(end + 6) !== 0 || u16(end + 8) !== total || total === 0
		|| total === 0xffff || start === 0xffffffff || u32(end + 12) === 0xffffffff) zipFail();
	if (total > MAX_ZIP_ENTRIES || start > end || start === 0) zipFail();
	const entries: ZipEntry[] = [];
	const names = new Map<string, ZipEntry>();
	const seenFolded = new Set<string>();
	let cursor = start;
	let expanded = 0;
	for (let i = 0; i < total; i++) {
		if (cursor + 46 > end || u32(cursor) !== ZIP_CENTRAL) zipFail();
		const flags = u16(cursor + 8);
		const method = u16(cursor + 10);
		const crc = u32(cursor + 16);
		const compressed = u32(cursor + 20);
		const size = u32(cursor + 24);
		const nameLength = u16(cursor + 28);
		const extraLength = u16(cursor + 30);
		const commentLength = u16(cursor + 32);
		const disk = u16(cursor + 34);
		const attrs = u32(cursor + 38);
		const offset = u32(cursor + 42);
		const next = cursor + 46 + nameLength + extraLength + commentLength;
		if (!nameLength || next > end || disk !== 0 || (flags & ~0x080e) || (method !== 0 && method !== 8)) zipFail();
		const rawName = zip.subarray(cursor + 46, cursor + 46 + nameLength);
		let full: string;
		try {
			full = utf8Name.decode(rawName);
		} catch {
			zipFail();
			throw new Error("unreachable");
		}
		if (full.length > 1024 || full.includes("\\") || full.includes("\0") || full.startsWith("/") || /^[A-Za-z]:/.test(full)) zipFail();
		const dir = full.endsWith("/");
		const name = dir ? full.slice(0, -1) : full;
		const parts = name.split("/");
		if (!name || parts.some((part) => !part || part === "." || part === "..")) zipFail();
		const folded = name.toLowerCase();
		if (names.has(name) || seenFolded.has(folded)) zipFail();
		const kind = (attrs >>> 16) & 0xf000;
		if ((attrs & 0x400) || (kind && kind !== (dir ? 0x4000 : 0x8000)) || (!dir && (attrs & 0x10))) zipFail();
		if ((dir && size !== 0) || (method === 0 && size !== compressed) || size > MAX_ZIP_ENTRY_BYTES) zipFail();
		expanded += size;
		if (expanded > MAX_ZIP_TOTAL_BYTES) zipFail();
		if (offset + 30 > start || u32(offset) !== ZIP_LOCAL || u16(offset + 6) !== flags
			|| u16(offset + 8) !== method || u16(offset + 26) !== nameLength) zipFail();
		if (!rawName.equals(zip.subarray(offset + 30, offset + 30 + nameLength))) zipFail();
		const from = offset + 30 + nameLength + u16(offset + 28);
		let limit = from + compressed;
		if (limit > start) zipFail();
		if (flags & 8) {
			const matches = (at: number) => at + 12 <= start && u32(at) === crc && u32(at + 4) === compressed && u32(at + 8) === size;
			if (limit + 16 <= start && u32(limit) === 0x08074b50 && matches(limit + 4)) limit += 16;
			else if (matches(limit)) limit += 12;
			else zipFail();
		} else if (u32(offset + 14) !== crc || u32(offset + 18) !== compressed || u32(offset + 22) !== size) {
			zipFail();
		}
		const entry: ZipEntry = { name, dir, offset, from, compressed, size, method, crc, limit };
		entries.push(entry);
		names.set(name, entry);
		seenFolded.add(folded);
		cursor = next;
	}
	if (cursor !== end) zipFail();
	let expectedOffset = 0;
	for (const entry of [...entries].sort((a, b) => a.offset - b.offset)) {
		// 每条本地记录（含可能的扩展字段/数据描述符）必须紧挨着上一条，禁止夹带数据。
		if (entry.offset !== expectedOffset) zipFail();
		expectedOffset = entry.limit;
	}
	if (expectedOffset !== start) zipFail();

	let extractedBytes = 0;
	return {
		has: (name) => names.has(name),
		names: () => entries.filter((entry) => !entry.dir).map((entry) => entry.name),
		extract(name) {
			const entry = names.get(name);
			if (!entry || entry.dir) return zipFail();
			if (extractedBytes + entry.size > MAX_ZIP_EXTRACTED_BYTES) return zipFail();
			const compressed = zip.subarray(entry.from, entry.from + entry.compressed);
			let out: Buffer;
			try {
				out = entry.method === 0
					? Buffer.from(compressed)
					: inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.size) });
			} catch {
				return zipFail();
			}
			if (out.length !== entry.size || crc32(out) !== entry.crc) return zipFail();
			extractedBytes += out.length;
			return out;
		},
	};
}

// ─── 轻量 XML 事件解析（Office XML，无外部实体/DTD 展开） ───────────────────

type XmlEvent =
	| { type: "open"; name: string; attrs: Record<string, string> }
	| { type: "close"; name: string }
	| { type: "text"; text: string };

function localName(name: string): string {
	const colon = name.lastIndexOf(":");
	return colon >= 0 ? name.slice(colon + 1) : name;
}

function attrValue(attrs: Record<string, string>, name: string): string | undefined {
	if (attrs[name] !== undefined) return attrs[name];
	if (name.startsWith(":")) {
		const local = name.slice(1);
		for (const [key, value] of Object.entries(attrs)) {
			if (key !== local && localName(key) === local && key.includes(":")) return value;
		}
		return undefined;
	}
	for (const [key, value] of Object.entries(attrs)) {
		if (localName(key) === name) return value;
	}
	return undefined;
}

function* xmlEvents(xml: string): Generator<XmlEvent> {
	const length = xml.length;
	let i = 0;
	while (i < length) {
		const lt = xml.indexOf("<", i);
		if (lt < 0) {
			if (i < length) {
				const text = decodeEntities(xml.slice(i));
				if (text) yield { type: "text", text };
			}
			break;
		}
		if (lt > i) {
			const text = decodeEntities(xml.slice(i, lt));
			if (text) yield { type: "text", text };
		}
		if (xml.startsWith("<!--", lt)) {
			const close = xml.indexOf("-->", lt + 4);
			i = close < 0 ? length : close + 3;
			continue;
		}
		if (xml.startsWith("<![CDATA[", lt)) {
			const close = xml.indexOf("]]>", lt + 9);
			const raw = xml.slice(lt + 9, close < 0 ? length : close);
			if (raw) yield { type: "text", text: raw };
			i = close < 0 ? length : close + 3;
			continue;
		}
		if (xml.startsWith("<?", lt)) {
			const close = xml.indexOf("?>", lt + 2);
			i = close < 0 ? length : close + 2;
			continue;
		}
		if (xml.startsWith("<!", lt)) {
			let j = lt + 2;
			let quote = "";
			for (; j < length; j++) {
				const c = xml[j]!;
				if (quote) { if (c === quote) quote = ""; }
				else if (c === '"' || c === "'") quote = c;
				else if (c === ">") break;
			}
			i = j + 1;
			continue;
		}
		let j = lt + 1;
		let quote = "";
		for (; j < length; j++) {
			const c = xml[j]!;
			if (quote) { if (c === quote) quote = ""; }
			else if (c === '"' || c === "'") quote = c;
			else if (c === ">") break;
		}
		if (j >= length) break;
		let body = xml.slice(lt + 1, j);
		i = j + 1;
		if (!body) continue;
		if (body.startsWith("/")) {
			const name = body.slice(1).trim().split(/\s+/)[0];
			if (name) yield { type: "close", name };
			continue;
		}
		const selfClosing = /\/\s*$/.test(body);
		if (selfClosing) body = body.replace(/\/\s*$/, "");
		let k = 0;
		while (k < body.length && !/\s/.test(body[k]!)) k++;
		const name = body.slice(0, k);
		if (!name || /[<>=]/.test(name)) continue;
		const attrs: Record<string, string> = {};
		let p = k;
		while (p < body.length) {
			while (p < body.length && /\s/.test(body[p]!)) p++;
			if (p >= body.length) break;
			const nameStart = p;
			while (p < body.length && !/[\s=]/.test(body[p]!)) p++;
			const attrName = body.slice(nameStart, p);
			while (p < body.length && /\s/.test(body[p]!)) p++;
			let value = "";
			if (body[p] === "=") {
				p++;
				while (p < body.length && /\s/.test(body[p]!)) p++;
				const q = body[p];
				if (q === '"' || q === "'") {
					p++;
					const valueStart = p;
					while (p < body.length && body[p] !== q) p++;
					value = body.slice(valueStart, p);
					if (p < body.length) p++;
				} else {
					const valueStart = p;
					while (p < body.length && !/\s/.test(body[p]!)) p++;
					value = body.slice(valueStart, p);
				}
			}
			if (attrName) attrs[attrName] = decodeEntities(value);
			else p++;
		}
		yield { type: "open", name, attrs };
		if (selfClosing) yield { type: "close", name };
	}
}

function headingLevelFromStyle(styleId: string | undefined, styles: Map<string, number>): number | undefined {
	if (!styleId) return undefined;
	const mapped = styles.get(styleId);
	if (mapped) return mapped;
	if (/^(?:title|标题)$/i.test(styleId)) return 1;
	const match = /^(?:heading|标题)\s*([1-6])$/i.exec(styleId)
		?? /^([1-6])$/.exec(styleId);
	return match ? Number(match[1]) : undefined;
}

function parseDocxStyles(xml: string): Map<string, number> {
	const styles = new Map<string, number>();
	let active: { id: string; name: string; outline?: number; type?: string } | null = null;
	for (const event of xmlEvents(xml)) {
		if (event.type === "open") {
			const local = localName(event.name);
			if (local === "style") {
				const id = attrValue(event.attrs, "styleId");
				if (id) active = { id, name: "", type: attrValue(event.attrs, "type") };
			} else if (active && local === "name") {
				active.name = attrValue(event.attrs, "val") ?? "";
			} else if (active && local === "outlineLvl") {
				const level = Number(attrValue(event.attrs, "val"));
				if (Number.isInteger(level) && level >= 0 && level <= 5) active.outline = level + 1;
			}
		} else if (event.type === "close" && localName(event.name) === "style" && active) {
			if (!active.type || active.type === "paragraph") {
				const named = /^(?:heading|标题)\s*([1-6])$/i.exec(active.name);
				const title = /^(?:title|标题)$/i.test(active.name);
				const level = active.outline ?? (named ? Number(named[1]) : title ? 1 : undefined);
				if (level && level >= 1 && level <= 6) styles.set(active.id, level);
			}
			active = null;
		}
	}
	return styles;
}

function docxToMarkdown(xml: string, styles: Map<string, number>): string {
	interface Paragraph { text: string; styleId?: string; outline?: number }
	const paragraphs = new Map<number, Paragraph>();
	const stack: number[] = [];
	const out: string[] = [];
	let nextId = 0;
	let inText = false;
	for (const event of xmlEvents(xml)) {
		if (event.type === "open") {
			const local = localName(event.name);
			if (local === "p") {
				const id = nextId++;
				paragraphs.set(id, { text: "" });
				stack.push(id);
			} else if (local === "t") {
				inText = true;
			} else if (local === "tab" || local === "br" || local === "cr") {
				const p = paragraphs.get(stack.at(-1) ?? -1);
				if (p) p.text += local === "tab" ? "\t" : "\n";
			} else if (local === "pStyle") {
				const p = paragraphs.get(stack.at(-1) ?? -1);
				const styleId = attrValue(event.attrs, "val");
				if (p && styleId) p.styleId = styleId;
			} else if (local === "outlineLvl") {
				const p = paragraphs.get(stack.at(-1) ?? -1);
				const level = Number(attrValue(event.attrs, "val"));
				if (p && Number.isInteger(level) && level >= 0 && level <= 5) p.outline = level + 1;
			}
		} else if (event.type === "close") {
			const local = localName(event.name);
			if (local === "t") {
				inText = false;
			} else if (local === "p") {
				const id = stack.pop();
				const p = id === undefined ? undefined : paragraphs.get(id);
				if (id !== undefined) paragraphs.delete(id);
				if (!p) continue;
				const text = p.text.replace(/[ \t]+\n/g, "\n").trim();
				if (!text) continue;
				const level = p.outline ?? headingLevelFromStyle(p.styleId, styles);
				if (level && level >= 1 && level <= 6) {
					out.push(`${"#".repeat(level)} ${text.replace(/\s*\n\s*/g, " ")}`);
				} else {
					out.push(text);
				}
			}
		} else if (inText) {
			const p = paragraphs.get(stack.at(-1) ?? -1);
			if (p) p.text += event.text;
		}
	}
	return out.join("\n\n");
}

function parseDocx(bytes: Uint8Array): ParsedLearningMaterial {
	const archive = openZip(bytes);
	if (!archive.has("word/document.xml")) fail("不是有效的 DOCX 文档。");
	const stylesXml = archive.has("word/styles.xml") ? archive.extract("word/styles.xml").toString("utf8") : "";
	const documentXml = archive.extract("word/document.xml").toString("utf8");
	const styles = stylesXml ? parseDocxStyles(stylesXml) : new Map<string, number>();
	const text = assertText(docxToMarkdown(documentXml, styles));
	return { kind: "docx", text };
}

function resolvePptxTarget(target: string): string | null {
	let clean = target.replace(/\\/g, "/").trim();
	if (!clean || clean.startsWith("/")) clean = clean.replace(/^\/+/, "");
	if (!clean || clean.split("/").some((part) => part === ".." || part === ".")) return null;
	if (!clean.startsWith("ppt/")) clean = `ppt/${clean}`;
	return clean;
}

function pptxSlidePaths(archive: ZipArchive): string[] {
	const ordered: string[] = [];
	if (archive.has("ppt/presentation.xml") && archive.has("ppt/_rels/presentation.xml.rels")) {
		try {
			const rels = new Map<string, string>();
			for (const event of xmlEvents(archive.extract("ppt/_rels/presentation.xml.rels").toString("utf8"))) {
				if (event.type !== "open" || localName(event.name) !== "Relationship") continue;
				const id = attrValue(event.attrs, "Id");
				const target = attrValue(event.attrs, "Target");
				const type = attrValue(event.attrs, "Type") ?? "";
				if (!id || !target || !type.endsWith("/slide")) continue;
				const resolved = resolvePptxTarget(target);
				if (resolved) rels.set(id, resolved);
			}
			for (const event of xmlEvents(archive.extract("ppt/presentation.xml").toString("utf8"))) {
				if (event.type !== "open" || localName(event.name) !== "sldId") continue;
				const rid = attrValue(event.attrs, ":id");
				const path = rid ? rels.get(rid) : undefined;
				if (path && archive.has(path) && !ordered.includes(path)) ordered.push(path);
			}
		} catch {
			/* 损坏的关系文件不阻止按兜底顺序读取幻灯片 */
		}
	}
	if (ordered.length > 0) return ordered;
	return archive.names()
		.map((name) => {
			const match = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
			return match ? { name, number: Number(match[1]) } : null;
		})
		.filter((entry): entry is { name: string; number: number } => entry !== null)
		.sort((a, b) => a.number - b.number)
		.map((entry) => entry.name);
}

function slideToMarkdown(xml: string): string {
	interface SlideParagraph { text: string; title: boolean }
	const paragraphs: SlideParagraph[] = [];
	let titleShape = false;
	let current: { text: string; title: boolean } | null = null;
	let inText = false;
	for (const event of xmlEvents(xml)) {
		if (event.type === "open") {
			const local = localName(event.name);
			if (local === "sp") titleShape = false;
			else if (local === "ph") {
				const type = attrValue(event.attrs, "type") ?? "";
				if (type === "title" || type === "ctrTitle") titleShape = true;
			} else if (local === "p") current = { text: "", title: titleShape };
			else if (local === "t") inText = true;
			else if (local === "br" && current) current.text += "\n";
			else if (local === "tab" && current) current.text += "\t";
		} else if (event.type === "close") {
			const local = localName(event.name);
			if (local === "t") inText = false;
			else if (local === "p" && current) {
				const text = current.text.replace(/[ \t]+\n/g, "\n").trim();
				if (text) paragraphs.push({ text, title: current.title });
				current = null;
			} else if (local === "sp") titleShape = false;
		} else if (inText && current) {
			current.text += event.text;
		}
	}
	if (paragraphs.length === 0) return "";
	let headingIndex = paragraphs.findIndex((p) => p.title);
	if (headingIndex < 0 && paragraphs[0] && paragraphs[0].text.length <= 120 && !paragraphs[0].text.includes("\n")) headingIndex = 0;
	const parts: string[] = [];
	if (headingIndex >= 0) {
		const heading = paragraphs[headingIndex]!;
		parts.push(`# ${heading.text.replace(/\s*\n\s*/g, " ")}`);
	}
	for (let i = 0; i < paragraphs.length; i++) {
		if (i === headingIndex) continue;
		const p = paragraphs[i]!;
		parts.push(p.text);
	}
	return parts.join("\n\n");
}

function parsePptx(bytes: Uint8Array): ParsedLearningMaterial {
	const archive = openZip(bytes);
	const slides = pptxSlidePaths(archive);
	if (slides.length === 0) fail("不是有效的 PPTX 文档。");
	const pages: string[] = [];
	for (let i = 0; i < slides.length; i++) {
		const markdown = slideToMarkdown(archive.extract(slides[i]!).toString("utf8"));
		if (!markdown.trim()) continue;
		pages.push(`--- Page ${i + 1} ---\n\n${markdown}`);
	}
	const text = assertText(pages.join("\n\n"));
	return { kind: "pptx", text };
}

/** 扫描版 PDF 的资源上限：一次最多识别 20 个扫描页，单页按 150 DPI 渲染并限制长边。 */
export const MAX_PDF_OCR_PAGES = 20;
export const PDF_OCR_DPI = 150;
export const PDF_OCR_MAX_PAGE_SIDE = 2000;
/** 单次导入的 OCR 文档总时长上限（包含续跑检查与单页识别超时）。 */
export const PDF_OCR_TIMEOUT_MS = 120_000;
export const PDF_OCR_UNRECOGNIZED_NOTICE = "> 未识别：本页没有提取到可用文字，请对照 PDF 原件核对。";

function pdfOcrExplicitlyEnabled(): boolean {
	return (process.env.LH_PDF_OCR ?? "").trim() === "1";
}

/** 纯扫描 PDF 自动启用 OCR 需要管理员显式提供本机 Tesseract 配置；混排补识别则要求显式开启。 */
function pdfOcrConfiguredLocally(): boolean {
	return Boolean((process.env.LH_TESSERACT_CMD ?? "").trim() || (process.env.LH_TESSDATA_DIR ?? "").trim());
}

function pdfOcrMissingConfigMessage(): string {
	return "这份 PDF 没有可提取的文字（可能是扫描件）。请安装本机 Tesseract 并设置 LH_TESSERACT_CMD 或 LH_TESSDATA_DIR，或明确设置 LH_PDF_OCR=1 启用本机 OCR；也可以把页面导出为图片、TXT 或 Markdown 后再导入。";
}

function composePdfOcrText(
	pages: readonly PdfPage[],
	ocrTexts: ReadonlyMap<number, string>,
): string {
	const parts: string[] = [];
	for (const page of pages) {
		const marker = `--- Page ${page.number} ---`;
		if (page.kind === "text" && page.markdown.trim()) {
			// 已有文本页必须原样保留，绝不用 OCR 覆盖或截断。
			parts.push(`${marker}\n\n${page.markdown}`);
		} else if (ocrTexts.has(page.number)) {
			parts.push(`${marker}\n\n${ocrTexts.get(page.number)}`);
		} else {
			parts.push(`${marker}\n\n${PDF_OCR_UNRECOGNIZED_NOTICE}`);
		}
	}
	return `${OCR_REVIEW_NOTICE}\n\n${parts.join("\n\n")}`;
}

async function ocrPdfPages(
	bytes: Uint8Array,
	pageNumbers: readonly number[],
	externalSignal?: AbortSignal,
): Promise<Map<number, string>> {
	externalSignal?.throwIfAborted();
	const results = new Map<number, string>();
	const controller = new AbortController();
	const timeoutError = () => new LearningMaterialError(
		`扫描版 PDF 的本机 OCR 超过文档总时长上限（${Math.round(PDF_OCR_TIMEOUT_MS / 1000)} 秒），未保存任何资料。请拆分 PDF 后重试，或把页面导出为图片、TXT/Markdown 后再导入。`,
		400,
	);
	const timer = setTimeout(() => controller.abort(timeoutError()), PDF_OCR_TIMEOUT_MS);
	timer.unref?.();
	const onExternalAbort = () => controller.abort(externalSignal?.reason);
	externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
	if (externalSignal?.aborted) onExternalAbort();
	const throwIfAborted = () => {
		// 调用方取消优先于文档超时，保留调用方的取消原因。
		externalSignal?.throwIfAborted();
		if (!controller.signal.aborted) return;
		const reason = controller.signal.reason;
		throw reason instanceof LearningMaterialError ? reason : timeoutError();
	};
	const startedAt = Date.now();
	const remainingMs = () => PDF_OCR_TIMEOUT_MS - (Date.now() - startedAt);
	let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
	try {
		try {
			opened = await openPdfBytes(bytes.slice(), controller.signal);
		} catch {
			throwIfAborted();
			throw new LearningMaterialError("无法读取这份 PDF，文件可能已损坏或加密。", 400);
		}
		throwIfAborted();
		if (!opened) throw new LearningMaterialError("无法读取这份 PDF，文件可能已损坏或加密。", 400);
		const document = opened.doc;
		for (const pageNumber of pageNumbers) {
			throwIfAborted();
			if (remainingMs() <= 0) throw timeoutError();
			let page: Awaited<ReturnType<typeof document.getPage>>;
			try {
				page = await document.getPage(pageNumber);
			} catch {
				throwIfAborted();
				throw new LearningMaterialError(`扫描版 PDF 第 ${pageNumber} 页读取失败，无法完成本机 OCR。请检查文件是否完整，或拆分后重试。`, 400);
			}
			throwIfAborted();
			let png: Buffer;
			try {
				throwIfAborted();
				png = await renderOpenPdfPage(
					page,
					{ dpi: PDF_OCR_DPI, fitLongSide: PDF_OCR_MAX_PAGE_SIDE },
					controller.signal,
				);
				throwIfAborted();
			} catch (error) {
				throwIfAborted();
				if (error instanceof LearningMaterialError) throw error;
				throw new LearningMaterialError(`扫描版 PDF 第 ${pageNumber} 页渲染失败，无法完成本机 OCR。请检查文件是否完整，或拆分后重试。`, 400);
			} finally {
				try { page.cleanup(); } catch { /* 页面已失效时仍继续释放文档 */ }
			}
			const remaining = remainingMs();
			if (remaining <= 0) throw timeoutError();
			try {
				// 单页识别预算不超过文档剩余总预算；识别器内部重试也只能在总预算内。
				const { text } = await recognizeMaterialImage(png, "png", {
					timeoutMs: remaining,
					signal: controller.signal,
				});
				throwIfAborted();
				results.set(pageNumber, text);
			} catch (error) {
				throwIfAborted();
				if (remainingMs() <= 0) throw timeoutError();
				if (error instanceof LearningMaterialError) throw error;
				if (error instanceof MaterialMediaError) {
					if (error.code === "timeout") throw timeoutError();
					// 空白页或照片中确实没有文字：保留页码并明确标记未识别，不编造内容；
					// 工具缺失/超时/输出超限等请求级失败仍会中止整次导入，不落半份数据。
					if (error.code === "no-text") continue;
					throw new LearningMaterialError(
						`扫描版 PDF 第 ${pageNumber} 页的本机 OCR 未能完成：${error.message}`,
						error.status,
					);
				}
				throw new LearningMaterialError(
					`扫描版 PDF 第 ${pageNumber} 页的本机 OCR 未能完成。请检查页面是否清晰完整，或把该页导出为图片、TXT/Markdown 后重试。`,
					400,
				);
			}
		}
		throwIfAborted();
		return results;
	} finally {
		clearTimeout(timer);
		externalSignal?.removeEventListener("abort", onExternalAbort);
		if (opened) {
			try {
				await opened.task.destroy();
			} catch {
				/* 释放失败不覆盖主错误 */
			}
		}
	}
}

async function parsePdfWithOcr(
	bytes: Uint8Array,
	pages: readonly PdfPage[],
	signal?: AbortSignal,
): Promise<{ text: string; recognized: number }> {
	signal?.throwIfAborted();
	const pending = pages.filter((page) => page.kind !== "text" || !page.markdown.trim());
	const ocrPages = pending.filter((page) => page.kind === "image-only").map((page) => page.number);
	if (ocrPages.length > MAX_PDF_OCR_PAGES) {
		return fail(
			`这份 PDF 需要识别的扫描页过多（共 ${ocrPages.length} 页，本机 OCR 单次最多处理 ${MAX_PDF_OCR_PAGES} 个扫描页）。请拆分 PDF 后分批导入，或导出为图片、TXT/Markdown 后再导入。`,
			400,
		);
	}
	const ocrTexts = await ocrPdfPages(bytes, ocrPages, signal);
	signal?.throwIfAborted();
	const text = composePdfOcrText(pages, ocrTexts);
	if (text.length > MAX_SELECTED_TEXT_CHARS) fail("提取出的文本过长，无法保存在本地资料库中。", 413);
	return { text, recognized: ocrTexts.size };
}

async function parsePdf(bytes: Uint8Array, signal?: AbortSignal): Promise<ParsedLearningMaterial> {
	signal?.throwIfAborted();
	let converted: Awaited<ReturnType<typeof convertPdf>>;
	try {
		// pdfjs 会接管并清空传入的字节缓冲；原件还要原样落盘，必须交给它一份副本。
		converted = await convertPdf(bytes.slice(), MAX_PDF_PAGES, { signal });
	} catch (error) {
		signal?.throwIfAborted();
		return fail("无法读取这份 PDF。");
	}
	signal?.throwIfAborted();
	if (converted.kind === "unreadable") return fail("无法读取这份 PDF，文件可能已损坏或加密。");
	if (converted.kind === "too-long") return fail("PDF 页数过多，最多支持 1,000 页。");
	const pages = converted.pages;
	const hasText = pages.some((page) => page.kind === "text" && page.markdown.trim());
	const hasImageOnly = pages.some((page) => page.kind === "image-only");
	if (!hasText) {
		if (!hasImageOnly) return fail("这份 PDF 没有可提取的文字。");
		// 纯扫描件优先本机逐页识别；未配置本机 Tesseract 且未显式开启时给出可解决的配置提示。
		if (!pdfOcrExplicitlyEnabled() && !pdfOcrConfiguredLocally()) return fail(pdfOcrMissingConfigMessage());
		const result = await parsePdfWithOcr(bytes, pages, signal);
		signal?.throwIfAborted();
		if (result.recognized === 0) {
			return fail("没有从这份扫描版 PDF 中识别出可用文字。请检查扫描是否清晰完整，或把页面导出为图片、TXT/Markdown 后重试。");
		}
		return { kind: "pdf", text: result.text, pdfOcr: { pageCount: pages.length } };
	}
	// 混排 PDF 仅在显式 LH_PDF_OCR=1 时补识别缺少文本的扫描页，不去碰已有文本页。
	if (pdfOcrExplicitlyEnabled() && hasImageOnly) {
		const result = await parsePdfWithOcr(bytes, pages, signal);
		signal?.throwIfAborted();
		return { kind: "pdf", text: result.text, pdfOcr: { pageCount: pages.length } };
	}
	const text = joinPages(pages);
	if (text.length > MAX_SELECTED_TEXT_CHARS) fail("提取出的文本过长，无法保存在本地资料库中。", 413);
	signal?.throwIfAborted();
	return { kind: "pdf", text };
}

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const VIDEO_EXTENSIONS: Record<string, MaterialVideoFormat> = {
	".mp4": "mp4",
	".mov": "mov",
	".webm": "webm",
	".mkv": "mkv",
};

function fileExtension(name: string): string {
	const lower = name.toLowerCase();
	const dot = lower.lastIndexOf(".");
	return dot >= 0 ? lower.slice(dot) : "";
}

function failMediaError(error: unknown): never {
	if (error instanceof MaterialMediaError) fail(error.message, error.status);
	throw error;
}

async function parseImage(
	format: Parameters<typeof recognizeMaterialImage>[1],
	bytes: Uint8Array,
	signal?: AbortSignal,
): Promise<ParsedLearningMaterial> {
	signal?.throwIfAborted();
	try {
		const { text } = await recognizeMaterialImage(bytes, format, { signal });
		signal?.throwIfAborted();
		return { kind: "image", text: `${OCR_REVIEW_NOTICE}\n\n${text}` };
	} catch (error) {
		signal?.throwIfAborted();
		return failMediaError(error);
	}
}

async function parseVideo(format: MaterialVideoFormat, bytes: Uint8Array, signal?: AbortSignal): Promise<ParsedLearningMaterial> {
	signal?.throwIfAborted();
	try {
		const extracted = await extractMaterialVideo(bytes, format, { signal });
		signal?.throwIfAborted();
		const cues = parseSubtitleCues(extracted.srt, "srt");
		if (cues.length === 0) fail("视频中没有找到可提取的字幕内容。请导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT）。");
		const body = cues.join("\n\n");
		// 只有本机语音转写需要待核对；内嵌文本字幕是原文提取，不额外标注。
		const text = extracted.origin === "whisper" ? `${TRANSCRIPT_REVIEW_NOTICE}\n\n${body}` : body;
		signal?.throwIfAborted();
		return { kind: "video", text };
	} catch (error) {
		signal?.throwIfAborted();
		return failMediaError(error);
	}
}

/** 按字节头 + 扩展名识别并提取资料，所有转换都在本机进程内完成。 */
export async function parseLearningMaterialFile(
	fileName: string,
	bytes: Uint8Array,
	options: ParseLearningMaterialOptions = {},
): Promise<ParsedLearningMaterial> {
	const signal = options.signal;
	signal?.throwIfAborted();
	if (bytes.byteLength === 0) fail("文件是空的。");
	if (bytes.byteLength > MAX_MATERIAL_FILE_BYTES) fail("文件过大，最大 25 MiB。", 413);
	const ext = fileExtension(fileName);
	const isPdf = bytes.length >= 5
		&& bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
	if (isPdf || ext === ".pdf") return parsePdf(bytes, signal);
	if (ext === ".docx") return parseDocx(bytes);
	if (ext === ".pptx") return parsePptx(bytes);
	if (ext === ".html" || ext === ".htm") return parseHtml(bytes);
	if (ext === ".srt") return parseSubtitles("srt", bytes);
	const isVtt = bytes.length >= 6 && /^WEBVTT(?:\s|$)/.test(new TextDecoder().decode(bytes.subarray(0, 16)));
	if (ext === ".vtt" || isVtt) return parseSubtitles("vtt", bytes);
	if (ext === ".md" || ext === ".markdown") return parsePlain("markdown", bytes);
	if (ext === ".txt") return parsePlain("text", bytes);
	const videoFormat = VIDEO_EXTENSIONS[ext];
	if (videoFormat) {
		if (!isSupportedVideoSignature(videoFormat, bytes)) {
			fail("不是有效的 MP4/MOV/WebM/MKV 视频，或扩展名与文件内容不符。");
		}
		return parseVideo(videoFormat, bytes, signal);
	}
	const imageFormat = detectImageFormat(bytes);
	if (imageFormat) return parseImage(imageFormat, bytes, signal);
	if (IMAGE_EXTENSIONS.has(ext)) fail("图片文件格式无效或已损坏，仅支持 PNG、JPG/JPEG 和 WEBP。");
	return fail("不支持这种文件格式。支持 PDF、Markdown、TXT、SRT、VTT、HTML、DOCX、PPTX、PNG/JPG/JPEG/WEBP 图片及 MP4/MOV/WebM/MKV 视频。");
}
