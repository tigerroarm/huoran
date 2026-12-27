/**
 * 学习资料工作台的共享类型与纯逻辑辅助。
 *
 * 关键约束：
 * - 接口契约严格对齐 `/api/huoran/materials`、`/api/huoran/knowledge`、`/api/huoran/learning`；
 * - 全部函数为纯函数、无 IO、可在浏览器与 Node 测试环境直接复用；
 * - 长文阅读必须基于行窗口切片，避免万行资料一次性渲染造成主线程卡顿。
 */

import { findMaterialFocus, type KbSearchResult, type LearningCourseInput, type MaterialReference } from "@/src/core";

export type { MaterialReference };

export interface MaterialSection {
	title: string;
	line: number;
	page?: number;
}

export type MaterialKind =
	| "pdf"
	| "markdown"
	| "text"
	| "srt"
	| "vtt"
	| "html"
	| "docx"
	| "pptx"
	| "image"
	| "video";

export interface MaterialItem {
	id: string;
	title: string;
	sections: MaterialSection[];
	size: number;
	/** 服务端返回的资料类型；旧接口响应未携带时由标题后缀推断。 */
	kind?: MaterialKind;
	/**
	 * 服务端乐观锁版本号：确认核对文字时随 PATCH 回传，冲突时不静默覆盖。
	 * 仅可校对资料（图片、视频、扫描 PDF）携带；普通只读 PDF/文档不含此字段。
	 */
	revision?: string;
	/**
	 * 详情接口顶层只读版本，仅用于普通文档的引用定位校验，
	 * 绝不能提升为可校对依据，避免把普通 PDF 误判为可编辑扫描件。
	 */
	sourceRevision?: string;
	/** 仅由服务端字段判断是否需要人工核对，不根据正文语句猜测。 */
	needsReview?: boolean;
}

export interface MaterialListResponse {
	materials: MaterialItem[];
}

export interface MaterialDetailResponse {
	material: MaterialItem;
	text: string;
	/** 详情接口顶层版本；普通文档的 material 不携带 revision，优先使用媒体自身 revision。 */
	sourceRevision?: string;
}

export interface MaterialUploadResponse {
	material: MaterialItem;
	text?: string;
}

export interface KnowledgeSearchResponse {
	query: string;
	results: KbSearchResult[];
}

export type MaterialTopicAnchor = NonNullable<LearningCourseInput["topicAnchors"]>[number];

export interface MaterialCourseCreateRequest {
	action: "create";
	course: LearningCourseInput & { sourceRevision?: string };
}

export interface MaterialCourseCreateResponse {
	courseId?: string;
	error?: string;
}

export interface MaterialPageAnchor {
	page: number;
	startLine: number;
	endLine: number;
}

export interface ParsedMaterialDocument {
	lines: string[];
	totalLines: number;
	/** 从原文 `--- Page N ---` 标记或目录页码推导出的页码定位点（按页码升序）。 */
	pages: MaterialPageAnchor[];
	/** 行号（1-indexed）对应的页码标记（仅当原文存在显式分页标记时记录）。 */
	pageBreakAtLine: Map<number, number>;
}

export interface LineWindow {
	startLine: number;
	endLine: number;
	windowed: boolean;
}

export interface MaterialTextSelection {
	text: string;
	lineStart?: number;
	lineEnd?: number;
	page?: number;
	sectionTitle?: string;
}

export interface MaterialLocationParams {
	id?: string;
	line?: number;
	page?: number;
	revision?: string;
	focus?: MaterialLineFocus;
	q?: string;
}

export type MaterialLineFocus = NonNullable<MaterialReference["focus"]>;

/** 只传行内 UTF-16 区间，不把课件内容、问题或知识点写进 URL。 */
export const materialLineFocus = findMaterialFocus;

/** 本机 Tesseract OCR 支持的板书图片格式。 */
export const IMAGE_MATERIAL_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp"] as const;

/** 本机 FFmpeg 字幕提取 / whisper.cpp 转写支持的视频格式。 */
export const VIDEO_MATERIAL_EXTENSIONS = [".mp4", ".mov", ".webm", ".mkv"] as const;

/** 支持上传的学习资料扩展名（与后端解析器保持一致）。 */
export const SUPPORTED_MATERIAL_EXTENSIONS = [
	".pdf",
	".txt",
	".md",
	".markdown",
	".html",
	".htm",
	".docx",
	".pptx",
	".srt",
	".vtt",
	...IMAGE_MATERIAL_EXTENSIONS,
	...VIDEO_MATERIAL_EXTENSIONS,
] as const;

export const SUPPORTED_MATERIAL_LABELS = [
	"PDF",
	"TXT",
	"Markdown",
	"HTML",
	"DOCX",
	"PPTX",
	"SRT",
	"VTT",
	"PNG/JPG/JPEG/WEBP",
	"MP4/MOV/WebM/MKV",
] as const;

export const MATERIAL_ACCEPT_ATTR = SUPPORTED_MATERIAL_EXTENSIONS.join(",");

/** 手机拍板书入口只收本机 OCR 支持的图片，并交由系统后置相机采集。 */
export const MATERIAL_CAPTURE_ACCEPT_ATTR = [
	...IMAGE_MATERIAL_EXTENSIONS,
	"image/png",
	"image/jpeg",
	"image/webp",
].join(",");

export const MATERIAL_KIND_LABELS: Record<MaterialKind | "unknown", string> = {
	pdf: "PDF",
	markdown: "Markdown",
	text: "文本",
	srt: "字幕",
	vtt: "字幕",
	html: "网页",
	docx: "Word",
	pptx: "PPT",
	image: "图片",
	video: "视频",
	unknown: "资料",
};

const MATERIAL_KIND_BY_EXTENSION: Record<string, MaterialKind> = {
	".pdf": "pdf",
	".txt": "text",
	".md": "markdown",
	".markdown": "markdown",
	".html": "html",
	".htm": "html",
	".docx": "docx",
	".pptx": "pptx",
	".srt": "srt",
	".vtt": "vtt",
	".png": "image",
	".jpg": "image",
	".jpeg": "image",
	".webp": "image",
	".mp4": "video",
	".mov": "video",
	".webm": "video",
	".mkv": "video",
};

/** 长文单屏默认渲染行数；超过阈值自动进入分窗渲染，避免万行文本卡死页面。 */
export const DEFAULT_WINDOW_LINES = 200;
export const FULL_RENDER_THRESHOLD = 250;

/** 定向提问带入选中文本的最大字符数，防止超长选区撑爆 sessionStorage 或对话首屏。 */
export const MAX_PROMPT_QUOTE_CHARS = 1800;

const PAGE_MARKER_RE = /^\s*---\s*Page\s+(\d+)\s*---\s*$/i;
/** 扫描 PDF 服务端分页分隔行的严格格式；校对时应原样保留，不得误删、新增或调换。 */
const STRICT_PAGE_MARKER_RE = /^--- Page ([1-9]\d*) ---$/;

export function isMaterialKind(value: unknown): value is MaterialKind {
	return typeof value === "string" && Object.values(MATERIAL_KIND_BY_EXTENSION).includes(value as MaterialKind);
}

export function detectMaterialKind(fileName: string): MaterialKind | null {
	const lower = fileName.trim().toLowerCase();
	for (const [ext, kind] of Object.entries(MATERIAL_KIND_BY_EXTENSION)) {
		if (lower.endsWith(ext)) return kind;
	}
	return null;
}

export function isSupportedMaterialFile(fileName: string): boolean {
	return detectMaterialKind(fileName) !== null;
}

/** 补齐服务端旧响应缺失的 kind：优先保留显式类型，其次按上传文件名或标题后缀推断。 */
export function withMaterialKind(material: MaterialItem, kindHint?: MaterialKind | null): MaterialItem {
	if (isMaterialKind(material.kind)) return material;
	const inferred = isMaterialKind(kindHint) ? kindHint : detectMaterialKind(material.title);
	return inferred ? { ...material, kind: inferred } : material;
}

export function withMaterialKindHint(material: MaterialItem, nameHint?: string): MaterialItem {
	return withMaterialKind(material, nameHint ? detectMaterialKind(nameHint) : null);
}

export function resolveMaterialKind(item: Pick<MaterialItem, "title" | "kind">): MaterialKind | "unknown" {
	if (isMaterialKind(item.kind)) return item.kind;
	return detectMaterialKind(item.title) ?? "unknown";
}

/** 是否处于服务端标记的待核对状态；只认显式字段，不扫描正文语句。 */
export function requiresMaterialReview(material: Pick<MaterialItem, "needsReview">): boolean {
	return material.needsReview === true;
}

/**
 * 图片、视频与扫描 PDF 识别结果可进入人工核对编辑；已核对后仍可再次修改。
 * 关键约束：
 * - 普通 PDF 旧格式无 material.revision，详情顶层 sourceRevision 只用于引用校验，绝不当作可编辑；
 * - 扫描 PDF 必须由服务端返回 kind='pdf'（或可识别为 pdf）且携带非空 material.revision。
 */
export function isMaterialTextReviewable(
	material: Pick<MaterialItem, "title" | "kind" | "needsReview" | "revision">,
): boolean {
	const kind = resolveMaterialKind(material);
	const hasOwnRevision = isNonEmptyTrimmedString(material.revision);
	if (kind === "pdf") {
		return hasOwnRevision;
	}
	if (kind !== "image" && kind !== "video") return false;
	// 待核对状态只由 needsReview 判定；带 revision 的图片/视频（含后端省略 false 的已核对记录）仍可再次修改。
	return material.needsReview === true
		|| material.needsReview === false
		|| hasOwnRevision;
}

export interface PdfPageMarkerIssue {
	kind: "missing" | "extra" | "duplicate" | "reordered" | "modified";
	missingPages: number[];
	extraPages: number[];
	duplicatePages: number[];
	expectedPages: number[];
	actualPages: number[];
	/** 简短的客户端恢复提示，提示保留草稿且不破坏用户输入。 */
	message: string;
}

/** 按严格格式提取文本中的扫描 PDF 分页分隔行页码序列。 */
export function extractPdfPageMarkers(text: string): number[] {
	if (!text) return [];
	const pages: number[] = [];
	for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
		const match = STRICT_PAGE_MARKER_RE.exec(line);
		if (!match) continue;
		const pageNum = Number(match[1]);
		if (Number.isSafeInteger(pageNum) && pageNum >= 1) pages.push(pageNum);
	}
	return pages;
}

function formatPageMarkerList(pages: readonly number[]): string {
	const preview = pages.slice(0, 3).map((page) => `--- Page ${page} ---`).join("、");
	return pages.length > 3 ? `${preview} 等 ${pages.length} 处` : preview;
}

/**
 * 扫描 PDF 客户端提交前分隔行预检：
 * 仅在基线正文存在 `--- Page N ---` 时生效，识别明确的误删、新增、重复、调换顺序或格式改动，
 * 返回简短恢复提示供界面展示，绝不改写或清空草稿；后端仍会做最终校验。
 */
export function validatePdfPageMarkers(baselineText: string, draftText: string): PdfPageMarkerIssue | null {
	const expectedPages = extractPdfPageMarkers(baselineText);
	if (expectedPages.length === 0) return null;

	const actualPages: number[] = [];
	const malformedMarkers: string[] = [];
	for (const line of draftText.replace(/\r\n?/g, "\n").split("\n")) {
		const strict = STRICT_PAGE_MARKER_RE.exec(line);
		if (strict) {
			const pageNum = Number(strict[1]);
			if (Number.isSafeInteger(pageNum) && pageNum >= 1) {
				actualPages.push(pageNum);
				continue;
			}
		}
		if (PAGE_MARKER_RE.test(line)) {
			malformedMarkers.push(line.trim());
		}
	}

	const expectedCounts = new Map<number, number>();
	for (const page of expectedPages) {
		expectedCounts.set(page, (expectedCounts.get(page) ?? 0) + 1);
	}
	const actualCounts = new Map<number, number>();
	for (const page of actualPages) {
		actualCounts.set(page, (actualCounts.get(page) ?? 0) + 1);
	}

	const missingPages: number[] = [];
	const seenMissing = new Set<number>();
	for (const page of expectedPages) {
		if (!seenMissing.has(page) && (actualCounts.get(page) ?? 0) < (expectedCounts.get(page) ?? 0)) {
			seenMissing.add(page);
			missingPages.push(page);
		}
	}

	const extraPages: number[] = [];
	const seenExtra = new Set<number>();
	const duplicatePages: number[] = [];
	const seenDuplicate = new Set<number>();
	for (const page of actualPages) {
		const expectedCount = expectedCounts.get(page) ?? 0;
		if (expectedCount === 0) {
			if (!seenExtra.has(page)) {
				seenExtra.add(page);
				extraPages.push(page);
			}
		} else if ((actualCounts.get(page) ?? 0) > expectedCount && !seenDuplicate.has(page)) {
			seenDuplicate.add(page);
			duplicatePages.push(page);
		}
	}

	if (missingPages.length > 0 && (extraPages.length > 0 || duplicatePages.length > 0)) {
		const added = [...extraPages, ...duplicatePages];
		return {
			kind: "modified",
			missingPages,
			extraPages,
			duplicatePages,
			expectedPages,
			actualPages,
			message: `分页分隔行有改动（缺少 ${formatPageMarkerList(missingPages)}，多出 ${formatPageMarkerList(added)}），未提交；草稿已保留，请恢复原分隔行后再确认。`,
		};
	}

	if (missingPages.length > 0) {
		return {
			kind: "missing",
			missingPages,
			extraPages,
			duplicatePages,
			expectedPages,
			actualPages,
			message: `检测到缺少分隔行 ${formatPageMarkerList(missingPages)}，未提交；草稿已保留，请恢复原分隔行后再确认。`,
		};
	}

	if (extraPages.length > 0) {
		return {
			kind: "extra",
			missingPages,
			extraPages,
			duplicatePages,
			expectedPages,
			actualPages,
			message: `检测到新增分隔行 ${formatPageMarkerList(extraPages)}，未提交；草稿已保留，请删除多余分隔行后再确认。`,
		};
	}

	if (duplicatePages.length > 0) {
		return {
			kind: "duplicate",
			missingPages,
			extraPages,
			duplicatePages,
			expectedPages,
			actualPages,
			message: `检测到重复分隔行 ${formatPageMarkerList(duplicatePages)}，未提交；草稿已保留，请删除多余分隔行后再确认。`,
		};
	}

	if (malformedMarkers.length > 0) {
		return {
			kind: "modified",
			missingPages,
			extraPages,
			duplicatePages,
			expectedPages,
			actualPages,
			message: "检测到分隔行格式被改动，未提交；草稿已保留，请保留原样 --- Page N --- 后再确认。",
		};
	}

	if (
		actualPages.length !== expectedPages.length
		|| actualPages.some((page, index) => page !== expectedPages[index])
	) {
		return {
			kind: "reordered",
			missingPages,
			extraPages,
			duplicatePages,
			expectedPages,
			actualPages,
			message: `检测到分页分隔行顺序被调换，未提交；草稿已保留，请恢复为从 --- Page ${expectedPages[0]} --- 开始的原页序后再确认。`,
		};
	}

	return null;
}

/** 首行 `> 待核对：...` 是服务端识别提示，不是用户正文。 */
export function parseMaterialReviewNotice(line: string): string | null {
	const match = /^>\s*待核对[：:]\s*(.*)$/.exec(line.trim());
	return match ? (match[1] ?? "").trim() : null;
}

/**
 * 进入编辑时去掉服务端首行待核对提示及其后插入的一个空行，
 * 保证确认时不会把提示写回正文；非首行保留原样。
 */
export function stripMaterialReviewNotice(text: string): string {
	const lineEnd = text.indexOf("\n");
	const firstLine = lineEnd === -1 ? text : text.slice(0, lineEnd);
	if (!/^>\s*待核对[：:]/.test(firstLine.trim())) return text;
	if (lineEnd === -1) return "";
	let rest = text.slice(lineEnd + 1);
	if (rest.startsWith("\r\n")) rest = rest.slice(2);
	else if (rest.startsWith("\n")) rest = rest.slice(1);
	return rest;
}

export function formatMaterialSize(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** 将资料原文规范化为 1-indexed 行数组，并提取真实页码定位点。 */
export function parseMaterialDocument(text: string, sections: readonly MaterialSection[] = []): ParsedMaterialDocument {
	if (!text) {
		return { lines: [], totalLines: 0, pages: [], pageBreakAtLine: new Map() };
	}
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	const totalLines = lines.length;
	const pageBreakAtLine = new Map<number, number>();
	const explicitPages: MaterialPageAnchor[] = [];

	for (let i = 0; i < totalLines; i++) {
		const match = lines[i]!.match(PAGE_MARKER_RE);
		if (!match) continue;
		const pageNum = Number(match[1]);
		if (!Number.isInteger(pageNum) || pageNum < 1) continue;
		const lineNo = i + 1;
		pageBreakAtLine.set(lineNo, pageNum);
		if (explicitPages.length > 0) {
			explicitPages[explicitPages.length - 1]!.endLine = Math.max(
				explicitPages[explicitPages.length - 1]!.startLine,
				lineNo - 1,
			);
		}
		explicitPages.push({ page: pageNum, startLine: lineNo, endLine: totalLines });
	}

	if (explicitPages.length > 0) {
		return { lines, totalLines, pages: explicitPages, pageBreakAtLine };
	}

	// 若原文不含显式分页标记，但后端目录携带了页码，仍提供按页定位入口。
	const pageToLine = new Map<number, number>();
	for (const section of sections) {
		if (typeof section.page !== "number" || !Number.isInteger(section.page) || section.page < 1) continue;
		const lineNo = clampLine(section.line, totalLines);
		const prev = pageToLine.get(section.page);
		if (prev === undefined || lineNo < prev) {
			pageToLine.set(section.page, lineNo);
		}
	}
	const sorted = [...pageToLine.entries()].sort((a, b) => a[0] - b[0]);
	const pages: MaterialPageAnchor[] = sorted.map(([page, startLine], idx) => {
		const nextStart = sorted[idx + 1]?.[1];
		return {
			page,
			startLine,
			endLine: nextStart !== undefined ? Math.max(startLine, nextStart - 1) : totalLines,
		};
	});

	return { lines, totalLines, pages, pageBreakAtLine };
}

export function clampLine(line: number, totalLines: number): number {
	if (totalLines <= 0) return 1;
	if (!Number.isFinite(line)) return 1;
	return Math.max(1, Math.min(totalLines, Math.floor(line)));
}

/** 计算包含目标锚点行的渲染窗口；短文直接整篇返回，长文围绕锚点切片。 */
export function computeLineWindow(
	totalLines: number,
	anchorLine: number | null,
	windowSize = DEFAULT_WINDOW_LINES,
): LineWindow {
	if (totalLines <= 0) return { startLine: 1, endLine: 0, windowed: false };
	if (totalLines <= FULL_RENDER_THRESHOLD || totalLines <= windowSize) {
		return { startLine: 1, endLine: totalLines, windowed: false };
	}
	const safeSize = Math.max(40, Math.floor(windowSize));
	const target = anchorLine !== null ? clampLine(anchorLine, totalLines) : 1;
	const lead = Math.floor(safeSize * 0.25);
	let startLine = Math.max(1, target - lead);
	let endLine = Math.min(totalLines, startLine + safeSize - 1);
	if (endLine - startLine + 1 < safeSize) {
		startLine = Math.max(1, endLine - safeSize + 1);
	}
	return { startLine, endLine, windowed: true };
}

/** 查找某个行号所属的最近章节。 */
export function findSectionForLine(sections: readonly MaterialSection[], line: number): MaterialSection | undefined {
	if (sections.length === 0) return undefined;
	let matched: MaterialSection | undefined;
	for (const section of sections) {
		if (section.line <= line && (!matched || section.line >= matched.line)) {
			matched = section;
		}
	}
	return matched ?? sections[0];
}

/** 查找某个行号所属的页码。 */
export function findPageForLine(pages: readonly MaterialPageAnchor[], line: number): number | undefined {
	for (const item of pages) {
		if (line >= item.startLine && line <= item.endLine) return item.page;
	}
	return undefined;
}

/** 从材料目录提炼去重后的可编辑课程章节列表。 */
export function deriveInitialCourseTopics(material: Pick<MaterialItem, "title" | "sections">): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const section of material.sections) {
		const cleaned = section.title.trim();
		if (!cleaned) continue;
		const key = cleaned.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(cleaned);
	}
	if (out.length > 0) return out;
	const fallback = material.title.trim();
	return fallback ? [fallback] : ["核心知识点"];
}

/** 构造带入已有聊天入口的定向讲解/出题提示词，优先使用用户实际选中的原文片段。 */
export function buildMaterialChatPrompt(input: {
	mode: "explain" | "practice";
	materialTitle: string;
	selection?: MaterialTextSelection | null;
	fallbackExcerpt?: string;
	line?: number;
	page?: number;
	sectionTitle?: string;
}): { prompt: string; truncated: boolean } {
	const rawQuote = (input.selection?.text ?? input.fallbackExcerpt ?? "").trim();
	const truncated = rawQuote.length > MAX_PROMPT_QUOTE_CHARS;
	const quote = truncated ? `${rawQuote.slice(0, MAX_PROMPT_QUOTE_CHARS).trim()}…` : rawQuote;

	const locParts: string[] = [];
	const page = input.selection?.page ?? input.page;
	const sectionTitle = input.selection?.sectionTitle ?? input.sectionTitle;
	const lineStart = input.selection?.lineStart ?? input.line;
	const lineEnd = input.selection?.lineEnd;
	if (typeof page === "number" && page >= 1) locParts.push(`第 ${page} 页`);
	if (sectionTitle) locParts.push(`§ ${sectionTitle}`);
	if (typeof lineStart === "number" && lineStart >= 1) {
		locParts.push(
			typeof lineEnd === "number" && lineEnd > lineStart ? `第 ${lineStart}–${lineEnd} 行` : `第 ${lineStart} 行`,
		);
	}

	const header = locParts.length > 0
		? `基于资料《${input.materialTitle}》（${locParts.join(" · ")}）`
		: `基于资料《${input.materialTitle}》`;

	const instruction = input.mode === "practice"
		? "请围绕下面这段原文出 3 道递进的自测题，先让我独立作答，再结合原文逐题讲清思路和易错点："
		: "请结合下面这段原文，把核心概念、推导逻辑和容易混淆的地方讲透，并给一个具体例子帮助我理解：";

	if (!quote) {
		const plainInstruction = input.mode === "practice"
			? `${header}，请围绕当前定位内容出 3 道递进的自测题，先让我作答再解析。`
			: `${header}，请帮我系统讲解当前定位内容的核心概念、推导逻辑和易错点。`;
		return { prompt: plainInstruction, truncated: false };
	}

	return {
		prompt: `${header}，${instruction}\n\n> ${quote.replace(/\n/g, "\n> ")}`,
		truncated,
	};
}

function isNonEmptyTrimmedString(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0;
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function readLineFocus(value: unknown): MaterialLineFocus | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return;
	const { start, end } = value as Record<string, unknown>;
	if ((start === 0 || isPositiveInteger(start)) && isPositiveInteger(end) && end > start && end - start <= 160) {
		return { start, end };
	}
}

/** 严格校验结构化 materialRef；缺少版本或行号时拒绝推断，绝不从 citation 猜链接。 */
export function parseMaterialRef(value: unknown): MaterialReference | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	if (!isNonEmptyTrimmedString(raw.id) || !isPositiveInteger(raw.line) || !isNonEmptyTrimmedString(raw.revision)) {
		return null;
	}
	if (raw.page !== undefined && !isPositiveInteger(raw.page)) return null;
	const id = raw.id.trim();
	const revision = raw.revision.trim();
	if (!id || !revision) return null;
	const focus = readLineFocus(raw.focus);
	return {
		id,
		line: raw.line,
		...(raw.page !== undefined ? { page: raw.page } : {}),
		revision,
		...(focus && { focus }),
	};
}

/** 读取对象自身携带的 materialRef 字段并通过结构校验。 */
export function readMaterialRef(source: unknown): MaterialReference | null {
	if (!source || typeof source !== "object" || Array.isArray(source)) return null;
	return parseMaterialRef((source as { materialRef?: unknown }).materialRef);
}

/** 优先采用资料自身 material.revision（含 PATCH 保存后的新版本），缺失时回退只读 sourceRevision。 */
export function resolveMaterialRevision(
	material: Pick<MaterialItem, "revision" | "sourceRevision">,
	sourceRevision?: unknown,
): string | null {
	if (typeof material.revision === "string" && material.revision.trim()) return material.revision.trim();
	if (typeof material.sourceRevision === "string" && material.sourceRevision.trim()) return material.sourceRevision.trim();
	if (typeof sourceRevision === "string" && sourceRevision.trim()) return sourceRevision.trim();
	return null;
}

/**
 * 将详情顶层版本归一到 UI 内部资料对象：
 * - 自身带有效 material.revision 时保留在 revision；
 * - 图片/视频缺少 material.revision 时兼容旧契约回退写入 revision；
 * - 普通文档/普通 PDF 绝不把顶层 sourceRevision 写入 revision，而是仅记录在 sourceRevision 供引用校验，
 *   防止把只读普通 PDF 误判为可编辑扫描件；非法空白版本会被移除。
 */
export function withResolvedMaterialRevision(material: MaterialItem, sourceRevision?: unknown): MaterialItem {
	const ownRevision = isNonEmptyTrimmedString(material.revision) ? material.revision.trim() : null;
	const topRevision = isNonEmptyTrimmedString(sourceRevision)
		? sourceRevision.trim()
		: isNonEmptyTrimmedString(material.sourceRevision)
			? material.sourceRevision.trim()
			: null;

	if (ownRevision !== null) {
		if (material.revision === ownRevision && material.sourceRevision === undefined) return material;
		const { sourceRevision: _dropSource, ...rest } = material;
		return { ...rest, revision: ownRevision };
	}

	const kind = resolveMaterialKind(material);
	const isLegacyMedia = kind === "image" || kind === "video";
	const { revision: _dropInvalid, sourceRevision: _dropSource, ...rest } = material;

	if (isLegacyMedia) {
		return topRevision !== null ? { ...rest, revision: topRevision } : rest;
	}
	return topRevision !== null ? { ...rest, sourceRevision: topRevision } : rest;
}

/** 校对 revision（或普通文档只读 sourceRevision）与请求版本一致时才信任地址里的行/页定位。 */
export function isMaterialRevisionTrusted(
	material: Pick<MaterialItem, "revision" | "sourceRevision">,
	requestedRevision: string | null | undefined,
): boolean {
	if (!requestedRevision) return true;
	const currentRevision = resolveMaterialRevision(material);
	return currentRevision !== null && currentRevision === requestedRevision;
}

export interface TopicAnchorCandidate {
	title: string;
	selected: boolean;
	anchor?: MaterialTopicAnchor | null;
}

/**
 * 只收集仍与采纳大纲时标题一致、已勾选且无同名歧义的知识点锚点。
 * 改名、取消勾选、新增或重复标题都不得猜一个行号提交给后端。
 */
export function collectTopicAnchors(rows: readonly TopicAnchorCandidate[]): MaterialTopicAnchor[] {
	const selectedTitleCounts = new Map<string, number>();
	for (const row of rows) {
		if (!row.selected) continue;
		const title = row.title.trim();
		if (!title) continue;
		selectedTitleCounts.set(title, (selectedTitleCounts.get(title) ?? 0) + 1);
	}
	const anchors: MaterialTopicAnchor[] = [];
	const emitted = new Set<string>();
	for (const row of rows) {
		if (!row.selected) continue;
		const title = row.title.trim();
		const anchor = row.anchor;
		if (!title || !anchor || !isPositiveInteger(anchor.line)) continue;
		const anchorTitle = typeof anchor.title === "string" ? anchor.title.trim() : "";
		if (!anchorTitle || title !== anchorTitle) continue;
		if ((selectedTitleCounts.get(title) ?? 0) !== 1) continue;
		if (emitted.has(title)) continue;
		emitted.add(title);
		anchors.push({ title, line: anchor.line });
	}
	return anchors;
}

/** 严格解析 `/materials?id=&line=&page=&revision=&q=` 查询参数，屏蔽非法值。 */
export function parseMaterialLocationParams(raw: {
	id?: string | string[] | null;
	line?: string | string[] | null;
	page?: string | string[] | null;
	revision?: string | string[] | null;
	focus?: string | string[] | null;
	q?: string | string[] | null;
}): MaterialLocationParams {
	const pick = (v: string | string[] | null | undefined): string | undefined => {
		const s = Array.isArray(v) ? v[0] : v;
		if (typeof s !== "string") return undefined;
		const trimmed = s.trim();
		return trimmed.length > 0 ? trimmed : undefined;
	};
	const parsePositiveInt = (v: string | undefined): number | undefined => {
		if (!v || !/^\d+$/.test(v)) return undefined;
		const n = Number(v);
		return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
	};
	const revision = pick(raw.revision);
	const range = pick(raw.focus)?.split("-");
	const start = range?.[0] === "0" ? 0 : parsePositiveInt(range?.[0]);
	const end = parsePositiveInt(range?.[1]);
	const focus = revision && range?.length === 2 ? readLineFocus({ start, end }) : undefined;
	return {
		id: pick(raw.id),
		line: parsePositiveInt(pick(raw.line)),
		page: parsePositiveInt(pick(raw.page)),
		...(revision ? { revision } : {}),
		...(focus ? { focus } : {}),
		q: pick(raw.q),
	};
}

export function buildMaterialUrl(params: {
	id?: string;
	line?: number;
	page?: number;
	revision?: string;
}): string {
	const search = new URLSearchParams();
	if (params.id) search.set("id", params.id);
	if (typeof params.line === "number" && Number.isInteger(params.line) && params.line >= 1) {
		search.set("line", String(params.line));
	}
	if (typeof params.page === "number" && Number.isInteger(params.page) && params.page >= 1) {
		search.set("page", String(params.page));
	}
	if (typeof params.revision === "string" && params.revision.trim()) {
		search.set("revision", params.revision.trim());
	}
	const qs = search.toString();
	return qs ? `/materials?${qs}` : "/materials";
}

/** 结构化原文引用的唯一链接构造入口（含校对 revision）。 */
export function buildMaterialRefUrl(materialRef: MaterialReference, focus = materialRef.focus): string {
	const url = buildMaterialUrl(materialRef);
	return focus ? url + "&focus=" + focus.start + "-" + focus.end : url;
}

export function buildOriginalDownloadUrl(materialId: string): string {
	return `/api/huoran/materials?id=${encodeURIComponent(materialId)}&original=1`;
}

export interface MaterialSearchLocation {
	materialId: string;
	line?: number;
	page?: number;
}

export interface KnowledgeSearchHitSummary {
	/** 命中内容的真实来源，用于图谱笔记/概念页等无法在资料阅读器定位的条目。 */
	source: string;
	/** 可直接阅读的摘要文本；优先使用检索生成的真实摘录。 */
	summary: string;
}

function isPositiveAnchorNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

/**
 * 只有命中真实存在于当前资料清单且带有有效原文锚点（行或页）时，才允许定位。
 * 图谱笔记/概念页等 sourceId 绝不能触发 `/api/huoran/materials` 请求。
 */
export function resolveMaterialSearchLocation(
	hit: Pick<KbSearchResult, "sourceId" | "lineStart" | "lineEnd" | "matchLine" | "page">,
	materials: readonly MaterialItem[],
): MaterialSearchLocation | null {
	const sourceId = typeof hit.sourceId === "string" ? hit.sourceId.trim() : "";
	if (!sourceId) return null;
	if (!materials.some((item) => item.id === sourceId)) return null;

	const page = isPositiveAnchorNumber(hit.page) ? hit.page : undefined;
	let line = isPositiveAnchorNumber(hit.lineStart) ? hit.lineStart : undefined;
	if (line !== undefined && hit.lineEnd !== undefined) {
		if (!isPositiveAnchorNumber(hit.lineEnd) || hit.lineEnd < line) line = undefined;
		else if (isPositiveAnchorNumber(hit.matchLine) && hit.matchLine >= line && hit.matchLine <= hit.lineEnd) line = hit.matchLine;
	}
	if (line === undefined && page === undefined) return null;
	return {
		materialId: sourceId,
		...(line !== undefined ? { line } : {}),
		...(page !== undefined ? { page } : {}),
	};
}

export function formatMaterialSearchAnchor(location: Pick<MaterialSearchLocation, "line" | "page">): string {
	const parts: string[] = [];
	if (isPositiveAnchorNumber(location.page)) parts.push(`第 ${location.page} 页`);
	if (isPositiveAnchorNumber(location.line)) parts.push(`第 ${location.line} 行`);
	return parts.join(" · ");
}

export function describeKnowledgeSearchHit(hit: KbSearchResult): KnowledgeSearchHitSummary {
	const explicitSource = [hit.citation, hit.filePath]
		.map((value) => (typeof value === "string" ? value.trim() : ""))
		.find(Boolean);
	const wikiSource = hit.kind === "维基" && hit.wikiSlug ? `wiki/concepts/${hit.wikiSlug}.md` : "";
	const fallbackSource = hit.kind === "命题" ? "知识图谱" : hit.kind === "维基" ? "概念页" : "资料库";
	const summary = (hit.excerpt ?? "").trim() || (hit.statement ?? "").trim();
	return {
		source: explicitSource || wikiSource || fallbackSource,
		summary,
	};
}

/** 当未显式划词时，从当前行周围抽取一段干净的原文作为兜底上下文。 */
export function extractLineNeighborhood(lines: readonly string[], centerLine: number, radius = 8): string {
	if (lines.length === 0) return "";
	const safeCenter = clampLine(centerLine, lines.length);
	const startIdx = Math.max(0, safeCenter - 1 - Math.floor(radius / 2));
	const endIdx = Math.min(lines.length, startIdx + radius + 1);
	return lines
		.slice(startIdx, endIdx)
		.filter((line) => !PAGE_MARKER_RE.test(line))
		.join("\n")
		.trim();
}
