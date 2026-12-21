/**
 * 智能讲义的数据契约。
 *
 * 借鉴 DeepTutor 的“提案 → 骨架 → 章节 → 块”流水线，但不搬它的运行时：
 * 先定目录，再一章一章写；每章写完立刻落盘，所以中断后能接着写，也能
 * 只重写某一章。块只有五种，渲染器是白名单，弱模型也生不出坏页面。
 */

export const HANDBOOK_VERSION = 1 as const;

export type HandbookBlockType = "section" | "callout" | "quiz" | "flashcards" | "figure";

export interface HandbookQuizOption {
	label: string;
	text: string;
}

/** The badge already shows A/B/C. Drop the same letter when the model wrote it into the option text. */
export function handbookOptionText(label: string, text: string): string {
	const trimmed = text.trim();
	const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const stripped = trimmed.replace(new RegExp(`^${escaped}(?:\\.|、|．|\\)|）|:|：)\\s*`), "");
	return stripped || trimmed;
}

export interface HandbookBlock {
	id: string;
	type: HandbookBlockType;
	title?: string;
	body?: string;
	items?: string[];
	tone?: "note" | "warning" | "success";
	question?: string;
	options?: HandbookQuizOption[];
	answer?: string;
	explanation?: string;
	cards?: Array<{ front: string; back: string }>;
}

export interface HandbookOutlineItem {
	title: string;
	goal: string;
}

export interface HandbookChapter {
	id: string;
	index: number;
	title: string;
	goal: string;
	summary?: string;
	blocks: HandbookBlock[];
	updatedAt: string;
	generatedBy?: "model" | "template";
}

export type HandbookStatus = "outline" | "writing" | "ready" | "failed";

export interface HandbookRecord {
	version: typeof HANDBOOK_VERSION;
	id: string;
	title: string;
	topic: string;
	audience?: string;
	status: HandbookStatus;
	outline: HandbookOutlineItem[];
	chapters: HandbookChapter[];
	createdAt: string;
	updatedAt: string;
	model?: string;
	error?: string;
}

export interface HandbookSummary {
	id: string;
	title: string;
	topic: string;
	status: HandbookStatus;
	chapterCount: number;
	totalChapters: number;
	updatedAt: string;
}

const MAX_TITLE = 120;
const MAX_GOAL = 400;
const MAX_BODY = 6000;

export function handbookId(): string {
	return `hb_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

export function handbookBlockId(): string {
	return `blk_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
}

function cleanText(value: unknown, max: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.replace(/\r\n/g, "\n").trim();
	return trimmed ? trimmed.slice(0, max) : undefined;
}

function stringItems(value: unknown, max = 12): string[] | undefined {
	if (typeof value === "string") {
		const items = value.split(/\n|；|;/).map((item) => item.replace(/^[-*·]\s*/, "").trim()).filter(Boolean);
		return items.length > 0 ? items.slice(0, max) : undefined;
	}
	if (!Array.isArray(value)) return undefined;
	const items = value
		.map((item) => cleanText(item, 800))
		.filter((item): item is string => Boolean(item))
		.slice(0, max);
	return items.length > 0 ? items : undefined;
}

function normalizeBlock(raw: unknown): HandbookBlock | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const item = raw as Record<string, unknown>;
	const type = item.type;
	const allowed: HandbookBlockType[] = ["section", "callout", "quiz", "flashcards", "figure"];
	const blockType = typeof type === "string" && allowed.includes(type as HandbookBlockType)
		? type as HandbookBlockType
		: "section";
	const body = cleanText(item.body, MAX_BODY);
	const title = cleanText(item.title, MAX_TITLE);
	const items = stringItems(item.items);
	const cards = Array.isArray(item.cards)
		? item.cards
			.map((card) => {
				if (!card || typeof card !== "object") return undefined;
				const c = card as Record<string, unknown>;
				const front = cleanText(c.front ?? c.q ?? c.term, 200);
				const back = cleanText(c.back ?? c.a ?? c.definition, 600);
				return front && back ? { front, back } : undefined;
			})
			.filter((card): card is { front: string; back: string } => Boolean(card))
			.slice(0, 12)
		: undefined;
	const options = Array.isArray(item.options)
		? item.options
			.map((option, index) => {
				if (typeof option === "string") {
					const label = String.fromCharCode(65 + index);
					return { label, text: handbookOptionText(label, option.slice(0, 400)) };
				}
				if (!option || typeof option !== "object") return undefined;
				const o = option as Record<string, unknown>;
				const label = cleanText(o.label, 4) ?? String.fromCharCode(65 + index);
				const text = cleanText(o.text ?? o.label, 400);
				return text ? { label, text: handbookOptionText(label, text) } : undefined;
			})
			.filter((option): option is HandbookQuizOption => Boolean(option))
			.slice(0, 6)
		: undefined;
	const question = cleanText(item.question ?? item.prompt, 800);
	if (!title && !body && !items && !cards && !question) return undefined;
	const tone = item.tone === "warning" || item.tone === "success" || item.tone === "note" ? item.tone : undefined;
	return {
		id: typeof item.id === "string" && /^blk_[A-Za-z0-9_-]+$/.test(item.id) ? item.id : handbookBlockId(),
		type: blockType,
		...(title ? { title } : {}),
		...(body ? { body } : {}),
		...(items ? { items } : {}),
		...(tone ? { tone } : {}),
		...(question ? { question } : {}),
		...(options && options.length > 1 ? { options } : {}),
		...(cleanText(item.answer, 400) ? { answer: cleanText(item.answer, 400) } : {}),
		...(cleanText(item.explanation, 1200) ? { explanation: cleanText(item.explanation, 1200) } : {}),
		...(cards && cards.length > 0 ? { cards } : {}),
	};
}

export function normalizeHandbookBlocks(raw: unknown): HandbookBlock[] {
	if (!Array.isArray(raw)) return [];
	return raw.map(normalizeBlock).filter((block): block is HandbookBlock => Boolean(block)).slice(0, 18);
}

export function normalizeOutline(raw: unknown): HandbookOutlineItem[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.map((entry) => {
			if (typeof entry === "string") return { title: entry.slice(0, MAX_TITLE), goal: "" };
			if (!entry || typeof entry !== "object") return undefined;
			const item = entry as Record<string, unknown>;
			const title = cleanText(item.title ?? item.chapter ?? item.name, MAX_TITLE);
			if (!title) return undefined;
			return { title, goal: cleanText(item.goal ?? item.purpose ?? item.summary, MAX_GOAL) ?? "" };
		})
		.filter((entry): entry is HandbookOutlineItem => Boolean(entry))
		.slice(0, 12);
}

export function handbookSummary(record: HandbookRecord): HandbookSummary {
	return {
		id: record.id,
		title: record.title,
		topic: record.topic,
		status: record.status,
		chapterCount: record.chapters.length,
		totalChapters: record.outline.length,
		updatedAt: record.updatedAt,
	};
}

export function handbookMarkdown(record: HandbookRecord): string {
	const lines: string[] = [`# ${record.title}`, ""];
	if (record.audience) lines.push(`> 适合：${record.audience}`, "");
	for (const chapter of record.chapters) {
		lines.push(`## ${chapter.index + 1}. ${chapter.title}`, "");
		if (chapter.goal) lines.push(`**这一章要解决：** ${chapter.goal}`, "");
		if (chapter.generatedBy === "template") lines.push("> 这一章是离线骨架，还没有按主题写完整。", "");
		for (const block of chapter.blocks) {
			if (block.type === "section") {
				if (block.title) lines.push(`### ${block.title}`, "");
				if (block.body) lines.push(block.body, "");
				for (const item of block.items ?? []) lines.push(`- ${item}`);
				if (block.items?.length) lines.push("");
			} else if (block.type === "callout") {
				lines.push(`> **${block.title ?? "提示"}**`, `> ${(block.body ?? "").replace(/\n/g, "\n> ")}`, "");
			} else if (block.type === "quiz") {
				lines.push(`### 检查题：${block.question ?? block.title ?? ""}`, "");
				for (const option of block.options ?? []) lines.push(`- ${option.label}. ${handbookOptionText(option.label, option.text)}`);
				if (block.answer) lines.push("", `**答案：** ${block.answer}`);
				if (block.explanation) lines.push("", block.explanation);
				lines.push("");
			} else if (block.type === "flashcards") {
				lines.push(`### 记忆卡：${block.title ?? ""}`, "");
				for (const card of block.cards ?? []) lines.push(`- **${card.front}**：${card.back}`);
				lines.push("");
			} else if (block.type === "figure") {
				if (block.title) lines.push(`### ${block.title}`, "");
				for (const item of block.items ?? []) lines.push(`- ${item}`);
				if (block.body) lines.push("", block.body);
				lines.push("");
			}
		}
	}
	return lines.join("\n").trim() + "\n";
}
