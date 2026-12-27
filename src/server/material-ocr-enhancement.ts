/**
 * 板书大图本机 OCR 的受限增强辅助：
 * - 仅对通过 checkImageDimensions 的非动画有限大图启用带 TSV 的布局识别；
 * - 只解析 Tesseract 合并 stdout 中的原始文字段，TSV 缺失/顺序异常/结构不明时拒绝；
 * - 仅合并两次识别结构一致且置信度明显提升的大字低置信度行。
 */
import { checkImageDimensions } from "../agent/tools/learner-image-dimensions.ts";

export const OCR_ENHANCEMENT_MIN_LONG_SIDE = 1600;
export const OCR_ENHANCEMENT_MAX_PIXELS = 8_000_000;
export const OCR_LARGE_LINE_MIN_HEIGHT = 56;
export const OCR_LOW_CONFIDENCE_BELOW = 60;
export const OCR_MIN_CONFIDENCE_GAIN = 15;
export const OCR_MIN_ENHANCED_CONFIDENCE = 70;

const TSV_HEADER = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext";
const TSV_LIKE_LINE = /^\s*[0-9]+\t/;

export interface OcrEnhancementGeometry {
	width: number;
	height: number;
	mimeType: "image/png" | "image/jpeg" | "image/webp";
}

export interface OcrLayoutLine {
	left: number;
	top: number;
	width: number;
	height: number;
	conf: number;
	text: string;
}

export interface ParsedOcrLayout {
	rawText: string;
	rawLines: string[];
	lines: OcrLayoutLine[];
	lineTextIndexes: number[];
}

interface ParsedTsvRow {
	level: number;
	page: number;
	block: number;
	par: number;
	line: number;
	word: number;
	left: number;
	top: number;
	width: number;
	height: number;
	conf: number;
	text: string;
}

function pngAnimated(bytes: Uint8Array): boolean | null {
	const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let at = 8;
	while (at + 12 <= b.length) {
		const length = b.readUInt32BE(at);
		if (length > b.length - at - 12) return null;
		const type = b.toString("ascii", at + 4, at + 8);
		if (at === 8 && (type !== "IHDR" || length !== 13)) return null;
		if (type === "acTL") return true;
		if (type === "IDAT") return false;
		at += 12 + length;
	}
	return null;
}

function webpAnimated(bytes: Uint8Array): boolean | null {
	const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (b.length < 12 || b.toString("ascii", 0, 4) !== "RIFF" || b.toString("ascii", 8, 12) !== "WEBP") {
		return null;
	}
	const end = b.readUInt32LE(4) + 8;
	if (end < 12 || end > b.length) return null;
	let at = 12;
	while (at < end) {
		if (at + 8 > end) return null;
		const kind = b.toString("ascii", at, at + 4);
		const size = b.readUInt32LE(at + 4);
		const start = at + 8;
		if (size > end - start) return null;
		if (kind === "VP8X") {
			if (size < 10) return null;
			if ((b[start]! & 0x02) !== 0) return true;
		}
		if (kind === "ANIM" || kind === "ANMF") return true;
		at = start + size + (size % 2);
	}
	return at === end ? false : null;
}

/** 头部尺寸/格式无法安全判定、超限或动画图一律返回 null，沿用原 OCR 流程。 */
export function ocrEnhancementGeometry(
	bytes: Uint8Array,
	format: "png" | "jpeg" | "webp",
): OcrEnhancementGeometry | null {
	const mimeType = format === "png" ? "image/png" : format === "jpeg" ? "image/jpeg" : "image/webp";
	let dims: { width: number; height: number };
	try {
		dims = checkImageDimensions(bytes, mimeType);
	} catch {
		return null;
	}
	if (Math.max(dims.width, dims.height) < OCR_ENHANCEMENT_MIN_LONG_SIDE) return null;
	if (dims.width * dims.height > OCR_ENHANCEMENT_MAX_PIXELS) return null;
	let animated: boolean | null;
	try {
		animated = format === "png" ? pngAnimated(bytes) : format === "webp" ? webpAnimated(bytes) : false;
	} catch {
		animated = null;
	}
	if (animated !== false) return null;
	return { width: dims.width, height: dims.height, mimeType };
}

function parseTsvRow(line: string): ParsedTsvRow | null {
	const fields: string[] = [];
	let rest = line;
	for (let index = 0; index < 11; index++) {
		const tab = rest.indexOf("\t");
		if (tab < 0) return null;
		fields.push(rest.slice(0, tab));
		rest = rest.slice(tab + 1);
	}
	fields.push(rest);
	const ints: number[] = [];
	for (let index = 0; index < 10; index++) {
		const raw = fields[index]!;
		if (!/^\d+$/.test(raw)) return null;
		const value = Number(raw);
		if (!Number.isSafeInteger(value)) return null;
		ints.push(value);
	}
	const confRaw = fields[10]!;
	if (!/^-?\d+(?:\.\d+)?$/.test(confRaw)) return null;
	const conf = Number(confRaw);
	if (!Number.isFinite(conf)) return null;
	const level = ints[0]!;
	if (level < 1 || level > 5) return null;
	const page = ints[1]!;
	if (page < 1) return null;
	const row: ParsedTsvRow = {
		level,
		page,
		block: ints[2]!,
		par: ints[3]!,
		line: ints[4]!,
		word: ints[5]!,
		left: ints[6]!,
		top: ints[7]!,
		width: ints[8]!,
		height: ints[9]!,
		conf,
		text: fields[11]!,
	};
	if (level < 5) {
		if (row.text.trim() !== "") return null;
	} else if (row.word < 1) {
		return null;
	}
	return row;
}

/** 解析 TSV 在前或在后的合并输出；任何映射不唯一都返回 null。 */
export function parseOcrLayoutOutput(stdout: string): ParsedOcrLayout | null {
	const allLines = stdout.replace(/\r\n?/g, "\n").split("\n");
	const headerIndexes: number[] = [];
	for (let index = 0; index < allLines.length; index++) {
		if (allLines[index] === TSV_HEADER) headerIndexes.push(index);
	}
	if (headerIndexes.length !== 1) return null;
	const headerIndex = headerIndexes[0]!;
	const rows: ParsedTsvRow[] = [];
	let end = headerIndex + 1;
	while (end < allLines.length) {
		const row = parseTsvRow(allLines[end]!);
		if (!row) break;
		rows.push(row);
		end++;
	}
	if (rows.length === 0) return null;
	const before = allLines.slice(0, headerIndex);
	const after = allLines.slice(end);
	const beforeText = before.some((line) => line.trim() !== "");
	const afterText = after.some((line) => line.trim() !== "");
	// 正常顺序为 TSV 后接文字或文字后接 TSV；两侧都有正文或都没有正文都不可判。
	if (beforeText === afterText) return null;
	const textLines = beforeText ? before : after;
	// 防止残缺/错位 TSV 行混入正文。
	if (textLines.some((line) => line === TSV_HEADER || TSV_LIKE_LINE.test(line))) return null;
	const rawText = textLines.join("\n").replace(/\n+$/, "");

	const lineRows = new Map<string, ParsedTsvRow>();
	const wordsByLine = new Map<string, ParsedTsvRow[]>();
	const lineOrder: string[] = [];
	for (const row of rows) {
		const key = `${row.page}:${row.block}:${row.par}:${row.line}`;
		if (row.level === 4) {
			if (lineRows.has(key)) return null;
			lineRows.set(key, row);
			lineOrder.push(key);
		} else if (row.level === 5) {
			const words = wordsByLine.get(key) ?? [];
			words.push(row);
			wordsByLine.set(key, words);
		}
	}
	if (lineOrder.length === 0) return null;
	for (const key of wordsByLine.keys()) {
		if (!lineRows.has(key)) return null;
	}
	const lines: OcrLayoutLine[] = [];
	for (const key of lineOrder) {
		const row = lineRows.get(key)!;
		const words = (wordsByLine.get(key) ?? []).slice().sort((a, b) => a.word - b.word);
		if (words.length === 0) return null;
		const seenWords = new Set<number>();
		let weightedConf = 0;
		let totalChars = 0;
		const parts: string[] = [];
		for (const word of words) {
			if (seenWords.has(word.word)) return null;
			seenWords.add(word.word);
			if (word.conf < 0) return null;
			const chars = Array.from(word.text.replace(/\s+/g, "")).length;
			if (chars === 0) continue;
			weightedConf += word.conf * chars;
			totalChars += chars;
			parts.push(word.text);
		}
		if (totalChars === 0) return null;
		lines.push({
			left: row.left,
			top: row.top,
			width: row.width,
			height: row.height,
			conf: weightedConf / totalChars,
			text: parts.join(" "),
		});
	}

	const rawLines = rawText.split("\n");
	const lineTextIndexes: number[] = [];
	for (let index = 0; index < rawLines.length; index++) {
		if (rawLines[index]!.trim() !== "") lineTextIndexes.push(index);
	}
	if (lineTextIndexes.length !== lines.length) return null;
	const compact = (value: string): string => value.replace(/\s+/g, "");
	for (let index = 0; index < lines.length; index++) {
		const rawLine = rawLines[lineTextIndexes[index]!]!;
		if (compact(rawLine) !== compact(lines[index]!.text)) return null;
	}
	return { rawText, rawLines, lines, lineTextIndexes };
}

export function hasLowConfidenceLargeLine(layout: ParsedOcrLayout): boolean {
	return layout.lines.some((line) =>
		line.height >= OCR_LARGE_LINE_MIN_HEIGHT && line.conf < OCR_LOW_CONFIDENCE_BELOW
	);
}

function positionsMatch(
	original: OcrLayoutLine,
	resized: OcrLayoutLine,
	scaleX: number,
	scaleY: number,
): boolean {
	const width = Math.max(1, original.width * scaleX);
	const height = Math.max(1, original.height * scaleY);
	return Math.abs(resized.left - original.left * scaleX) <= Math.max(8, height * 0.2)
		&& Math.abs(resized.top - original.top * scaleY) <= Math.max(8, height * 0.2)
		&& Math.abs(resized.width - width) <= Math.max(12, width * 0.18)
		&& Math.abs(resized.height - height) <= Math.max(8, height * 0.25);
}

/** 结构对齐后仅替换置信度明显提升的低置信度大字行；其余文字与空白行保持原样。 */
export function mergeEnhancedOcrText(
	original: ParsedOcrLayout,
	resized: ParsedOcrLayout,
	scaleX: number,
	scaleY: number,
): string | null {
	if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY) || scaleX <= 0 || scaleY <= 0) return null;
	if (original.lines.length !== resized.lines.length) return null;
	if (original.rawLines.length !== resized.rawLines.length) return null;
	if (original.lineTextIndexes.length !== resized.lineTextIndexes.length) return null;
	for (let index = 0; index < original.lineTextIndexes.length; index++) {
		if (original.lineTextIndexes[index] !== resized.lineTextIndexes[index]) return null;
	}
	for (let index = 0; index < original.lines.length; index++) {
		if (!positionsMatch(original.lines[index]!, resized.lines[index]!, scaleX, scaleY)) return null;
	}
	const merged = original.rawLines.slice();
	let replaced = 0;
	for (let index = 0; index < original.lines.length; index++) {
		const before = original.lines[index]!;
		const after = resized.lines[index]!;
		if (before.height < OCR_LARGE_LINE_MIN_HEIGHT) continue;
		if (before.conf >= OCR_LOW_CONFIDENCE_BELOW) continue;
		if (after.conf < before.conf + OCR_MIN_CONFIDENCE_GAIN) continue;
		if (after.conf < OCR_MIN_ENHANCED_CONFIDENCE) continue;
		const targetIndex = original.lineTextIndexes[index]!;
		const replacement = resized.rawLines[resized.lineTextIndexes[index]!]!;
		if (replacement.trim() === "") return null;
		merged[targetIndex] = replacement;
		replaced++;
	}
	return replaced === 0 ? original.rawText : merged.join("\n");
}
