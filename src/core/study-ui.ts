/**
 * 讲解画布（study UI）的共享数据契约。
 *
 * 模型只输出一份扁平的、可降级的卡片描述；服务端负责修补缺失字段，
 * 客户端只渲染白名单里的组件。弱模型漏字段、把数组写成字符串，
 * 或者干脆只返回一段说明时，界面仍然能退化成可读的讲解卡片。
 */

export const STUDY_UI_TOOL = "study_ui";

export const STUDY_UI_BLOCK_TYPES = [
	"explain",
	"steps",
	"compare",
	"formula",
	"timeline",
	"flashcards",
	"quiz",
	"table",
	"keypoints",
	"note",
] as const;

export type StudyUiBlockType = (typeof STUDY_UI_BLOCK_TYPES)[number];

export interface StudyUiFlashcard {
	front: string;
	back: string;
}

export interface StudyUiBlock {
	type: StudyUiBlockType;
	title?: string;
	body?: string;
	items?: string[];
	leftTitle?: string;
	leftItems?: string[];
	rightTitle?: string;
	rightItems?: string[];
	columns?: string[];
	rows?: string[][];
	formula?: string;
	note?: string;
	cards?: StudyUiFlashcard[];
	question?: string;
	options?: string[];
	answer?: string;
	explanation?: string;
}

export interface StudyUiAction {
	label: string;
	prompt: string;
}

/**
 * 画布只有两种密度：focus 适合一段讲解，split 适合对照或练习。
 * 没有 layout 时按内容推断，避免把布局选择也压给弱模型。
 */
export type StudyUiLayout = "focus" | "split";

export interface StudyUiSpec {
	version: 1;
	title: string;
	subtitle?: string;
	layout: StudyUiLayout;
	blocks: StudyUiBlock[];
	actions?: StudyUiAction[];
	/** 说明这张画布依据了什么资料，可留空。 */
	sources?: string[];
}

const MAX_BLOCKS = 12;
const MAX_ITEMS = 12;
const MAX_ROWS = 12;
const MAX_TEXT = 6000;
const MAX_TITLE = 160;

function record(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}

function text(value: unknown, limit = MAX_TEXT): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (!trimmed) return undefined;
	return trimmed.slice(0, limit);
}

function stringList(value: unknown, limit = MAX_ITEMS): string[] | undefined {
	const source = typeof value === "string"
		? value.split(/\r?\n|；|;/)
		: Array.isArray(value) ? value : undefined;
	if (!source) return undefined;
	const out = source
		.map((entry) => text(entry, 1200))
		.filter((entry): entry is string => entry !== undefined)
		.slice(0, limit);
	return out.length > 0 ? out : undefined;
}

/** Models sometimes serialize a choice object as a string. Only this known
 * shape is decoded; ordinary answer text can itself be a JSON literal. */
function quizChoice(value: unknown): { structured: boolean; label?: string; value?: string } {
	let candidate = value;
	if (typeof candidate === "string") {
		const trimmed = candidate.trim();
		if (!trimmed.startsWith("{")) return { structured: false };
		const looksLikeChoice = /^\{\s*"(?:label|value)"\s*:/.test(trimmed);
		if (trimmed.length > 1200) return { structured: looksLikeChoice };
		try { candidate = JSON.parse(trimmed) as unknown; }
		catch { return { structured: looksLikeChoice }; }
	}
	const fields = record(candidate);
	if (!fields || (!Object.hasOwn(fields, "label") && !Object.hasOwn(fields, "value"))) return { structured: false };
	if (Object.keys(fields).length !== 2 || !Object.hasOwn(fields, "label") || !Object.hasOwn(fields, "value")) return { structured: true };
	const label = text(fields.label, 1200), alias = text(fields.value, 1600);
	return { structured: true, label, value: alias };
}

function quizExplanation(block: StudyUiBlock): StudyUiBlock {
	return { type: "explain", title: block.question ? block.title : undefined, body: block.question ?? block.body ?? block.title ?? "这道练习暂时无法显示。" };
}

// Keep this in agreement with the renderer: answers can be label text, A/B,
// or a one-based position. Ambiguous shorthand must never mark two options.
function hasUniqueQuizAnswer(block: StudyUiBlock): boolean {
	const options = block.options ?? [];
	const answer = block.answer?.trim().toLowerCase();
	if (!block.question || options.length < 2 || !answer) return false;
	if (new Set(options.map((option) => option.toLowerCase())).size !== options.length) return false;
	return options.filter((option, index) =>
		answer === String(index + 1) || answer === option.toLowerCase() || answer === String.fromCharCode(97 + index)
	).length === 1;
}

function normalizeQuiz(item: Record<string, unknown>, block: StudyUiBlock): StudyUiBlock {
	if (!Array.isArray(item.options)) return hasUniqueQuizAnswer(block) ? block : quizExplanation(block);
	if (item.options.length > MAX_ITEMS) return quizExplanation(block);
	const choices = item.options.map(quizChoice);
	if (!choices.some((choice) => choice.structured)) {
		// Filtering out a malformed option can move a positional answer.
		return item.options.length === block.options?.length && hasUniqueQuizAnswer(block) ? block : quizExplanation(block);
	}
	if (block.question && choices.length >= 2 && choices.every((choice) => choice.structured && choice.label && choice.value)) {
		const labels = choices.map((choice) => choice.label!);
		const aliases = choices.map((choice) => choice.value!.toLowerCase());
		const answer = block.answer?.toLowerCase();
		const matches = choices.map((choice, index) => answer === aliases[index] || answer === choice.label!.toLowerCase() ? index : -1).filter((index) => index >= 0);
		if (new Set(aliases).size === choices.length && matches.length === 1) {
			const match = matches[0]!;
			const decoded = { ...block, options: labels, answer: labels[match]! };
			if (hasUniqueQuizAnswer(decoded)) return decoded;
		}
	}
	return quizExplanation(block);
}

function rows(value: unknown): string[][] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out = value.slice(0, MAX_ROWS).flatMap((row) => {
		const cells = Array.isArray(row) ? row : typeof row === "string" ? row.split("|") : undefined;
		if (!cells) return [];
		const normalized = cells.slice(0, 8).map((cell) => text(cell, 500) ?? "");
		return normalized.some(Boolean) ? [normalized] : [];
	});
	return out.length > 0 ? out : undefined;
}

function flashcards(value: unknown): StudyUiFlashcard[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out = value.slice(0, 16).flatMap((entry) => {
		const item = record(entry);
		if (!item) return [];
		const front = text(item.front ?? item.question ?? item.term, 600);
		const back = text(item.back ?? item.answer ?? item.definition, 1200);
		return front && back ? [{ front, back }] : [];
	});
	return out.length > 0 ? out : undefined;
}

function normalizeType(value: unknown): StudyUiBlockType {
	const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
	if ((STUDY_UI_BLOCK_TYPES as readonly string[]).includes(raw)) return raw as StudyUiBlockType;
	if (/step|流程|步骤/.test(raw)) return "steps";
	if (/compare|对比|对照|区别/.test(raw)) return "compare";
	if (/formula|公式/.test(raw)) return "formula";
	if (/time|时间线/.test(raw)) return "timeline";
	if (/quiz|题|练习/.test(raw)) return "quiz";
	if (/table|表格/.test(raw)) return "table";
	if (/card|闪卡/.test(raw)) return "flashcards";
	if (/key|要点/.test(raw)) return "keypoints";
	return raw ? "explain" : "explain";
}

function normalizeBlock(value: unknown): StudyUiBlock | undefined {
	const item = record(value);
	if (!item) return undefined;
	const type = normalizeType(item.type ?? item.kind);
	const block: StudyUiBlock = {
		type,
		title: text(item.title, MAX_TITLE),
		body: text(item.body ?? item.text ?? item.content),
		items: stringList(item.items ?? item.steps ?? item.points),
		leftTitle: text(item.leftTitle ?? item.left_label, MAX_TITLE),
		leftItems: stringList(item.leftItems ?? item.left),
		rightTitle: text(item.rightTitle ?? item.right_label, MAX_TITLE),
		rightItems: stringList(item.rightItems ?? item.right),
		columns: stringList(item.columns ?? item.headers),
		rows: rows(item.rows ?? item.data),
		formula: text(item.formula, 1600),
		note: text(item.note ?? item.hint, 1200),
		cards: flashcards(item.cards),
		question: text(item.question, 1600),
		options: stringList(item.options),
		answer: text(item.answer, 1600),
		explanation: text(item.explanation, 2400),
	};

	if (type === "quiz") {
		const quiz = normalizeQuiz(item, block);
		if (quiz !== block) return quiz;
	}

	// 弱模型常见退化：只给 title，不给内容。这里不丢弃它，而是把
	// title 当作正文，让画布至少保留信息。
	if (!block.body && !block.items && !block.cards && !block.rows && !block.formula && !block.question && block.title) {
		block.body = block.title;
		block.title = undefined;
	}
	const hasPayload = block.body || block.items || block.cards || block.rows || block.formula
		|| block.question || block.options || block.leftItems || block.rightItems;
	return hasPayload ? block : undefined;
}

function normalizeActions(value: unknown): StudyUiAction[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out = value.slice(0, 4).flatMap((entry) => {
		const item = record(entry);
		const label = text(item?.label ?? (typeof entry === "string" ? entry : undefined), 40);
		const prompt = text(item?.prompt, 800) ?? label;
		return label && prompt ? [{ label, prompt }] : [];
	});
	return out.length > 0 ? out : undefined;
}

function inferLayout(blocks: readonly StudyUiBlock[]): StudyUiLayout {
	return blocks.some((block) =>
		block.type === "compare" || block.type === "quiz" || block.type === "flashcards" || block.type === "table",
	) ? "split" : "focus";
}

/**
 * 把模型的任意输出收束成可渲染的 StudyUiSpec。
 * 这是唯一的写入边界；客户端渲染时不再相信原始输入。
 */
export function normalizeStudyUi(input: unknown, fallbackTitle = "讲解画布"): StudyUiSpec {
	const root = record(input);
	const rawBlocks = root
		? Array.isArray(root.blocks) ? root.blocks
			: Array.isArray(root.cards) ? root.cards
				: root.block ? [root.block] : []
		: typeof input === "string" ? [{ type: "explain", body: input }] : [];
	let blocks: StudyUiBlock[] = rawBlocks.slice(0, MAX_BLOCKS)
		.map(normalizeBlock)
		.filter((block): block is StudyUiBlock => block !== undefined);
	const summary = text(root?.summary ?? root?.body ?? root?.intro);
	// A summary is the readable fallback when the model returned only
	// structured cards. If an explain block already carries the prose,
	// prepending the summary would say the same thing twice.
	if (summary && !blocks.some((block) => block.type === "explain" || block.body === summary)) {
		const summaryBlock: StudyUiBlock = { type: "explain", body: summary };
		blocks = [summaryBlock, ...blocks].slice(0, MAX_BLOCKS);
	}
	if (blocks.length === 0) {
		const fallbackBlock: StudyUiBlock = {
			type: "explain",
			body: summary ?? "这部分内容暂时没有生成可交互的画布，先看上面的文字讲解。",
		};
		blocks = [fallbackBlock];
	}
	const layout = root?.layout === "split" || root?.layout === "focus" ? root.layout : inferLayout(blocks);
	return {
		version: 1,
		title: text(root?.title, MAX_TITLE) ?? fallbackTitle,
		subtitle: text(root?.subtitle, 400),
		layout,
		blocks,
		actions: normalizeActions(root?.actions),
		sources: stringList(root?.sources, 8),
	};
}

/** 从提问里给画布一个可读的兜底标题。 */
export function studyUiFallbackTitle(question: string): string {
	const clean = question.replace(/\s+/g, " ").trim();
	if (!clean) return "讲解画布";
	const cut = clean.slice(0, 28);
	return clean.length > 28 ? `${cut}…` : cut;
}
