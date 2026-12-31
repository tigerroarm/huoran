/**
 * 图文讲解（study UI）的共享数据契约。
 *
 * 模型只输出一份扁平的、可降级的卡片描述；服务端负责修补缺失字段，
 * 客户端只渲染白名单里的组件。弱模型漏字段、把数组写成字符串，
 * 或者干脆只返回一段说明时，界面仍然能退化成可读的讲解卡片。
 */

import { secantRange } from "../../lib/secant-range.ts";
import { collectQuizAnswerCandidates, resolveQuizAnswerIndex } from "./quiz-answer.ts";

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
	"callout",
	"diagram",
	"bars",
	"explorer",
] as const;

export type StudyUiBlockType = (typeof STUDY_UI_BLOCK_TYPES)[number];

export const STUDY_UI_EXPLORER_PRESETS = [
	"secant-tangent",
	"flux-induction",
	"attention-weights",
	"quadratic-parabola",
	"binary-search",
	"ohms-law",
] as const;

export type StudyUiExplorerPreset = (typeof STUDY_UI_EXPLORER_PRESETS)[number];

export type StudyUiCalloutTone = "info" | "warning" | "success" | "analogy";

export type StudyUiBarTone = "accent" | "stuck" | "mastered" | "muted";

export interface StudyUiBarItem {
	label: string;
	value: number;
	max?: number;
	note?: string;
	tone?: StudyUiBarTone;
}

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
	/** 提示/类比框语气（type === "callout"）。 */
	tone?: StudyUiCalloutTone;
	/** 声明式 Mermaid 图表源码（type === "diagram"）。 */
	diagram?: string;
	/** 声明式柱状/比例图数据（type === "bars"）。 */
	bars?: StudyUiBarItem[];
	unit?: string;
	/** 交互式图解参数（type === "explorer"）。 */
	preset?: StudyUiExplorerPreset;
	caption?: string;
	paramLabel?: string;
	min?: number;
	max?: number;
	step?: number;
	initial?: number;
}

export interface StudyUiAction {
	label: string;
	prompt: string;
}

/**
 * 图文讲解只有两种密度：focus 适合一段讲解，split 适合对照或练习。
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
	/** 说明这份图文讲解依据了什么资料，可留空。 */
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

type LegacyQuizChoice = { kind: "plain" } | { kind: "invalid" } | {
	kind: "choice";
	label: string;
	alias: string;
};

/** Only the known legacy {label,value} shape is a choice. Other JSON can
 * itself be legitimate option text (e.g. a programming exercise). */
function legacyQuizChoice(value: unknown): LegacyQuizChoice {
	let candidate = value;
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed.startsWith("{")) return { kind: "plain" };
		if (trimmed.length > 12000) return /^\{\s*"(?:label|value)"\s*:/.test(trimmed)
			? { kind: "invalid" } : { kind: "plain" };
		try {
			candidate = JSON.parse(trimmed) as unknown;
		} catch {
			return /^\{\s*"(?:label|value)"\s*:/.test(trimmed)
				? { kind: "invalid" }
				: { kind: "plain" };
		}
	}
	const fields = record(candidate);
	if (!fields || (!Object.hasOwn(fields, "label") && !Object.hasOwn(fields, "value"))) return { kind: "plain" };
	if (Object.keys(fields).length !== 2 || !Object.hasOwn(fields, "label") || !Object.hasOwn(fields, "value")) {
		return { kind: "invalid" };
	}
	const label = typeof fields.label === "string" ? fields.label.trim() : "";
	const alias = typeof fields.value === "string" ? fields.value.trim() : "";
	if (!label || label.length > 1200 || !alias || alias.length > 1600) return { kind: "invalid" };
	return { kind: "choice", label, alias };
}

/** Keep the block index, question and explanation, but remove every
 * grading field when normalization would move an option or choose an
 * ambiguous key. The reader's existing no-options quiz path exposes an
 * explanation only when the learner explicitly requests it. */
function quizWithoutGrading(block: StudyUiBlock): StudyUiBlock {
	return {
		...block,
		question: block.question ?? block.body ?? block.title ?? "这道检查题的题面不完整。",
		options: undefined,
		answer: undefined,
	};
}

function normalizeQuiz(rawOptions: unknown, rawAnswer: unknown, block: StudyUiBlock): StudyUiBlock {
	// Explicitly optionless self-checks already have a non-grading path.
	// Retain their reference answer; provided but malformed choices still
	// fail closed below. Re-normalizing a degraded quiz cannot restore its
	// answer, because quizWithoutGrading has already removed it.
	if (rawOptions === undefined && block.question) return block;
	const source = typeof rawOptions === "string"
		? rawOptions.split(/\r?\n|；|;/)
		: Array.isArray(rawOptions) ? rawOptions : undefined;
	if (!block.question || !source || source.length < 2 || source.length > MAX_ITEMS
		|| (typeof rawAnswer === "string" && rawAnswer.trim().length > 1600)) {
		return quizWithoutGrading(block);
	}
	const choices = source.map(legacyQuizChoice);
	if (choices.some((choice) => choice.kind !== "plain")) {
		if (!choices.every((choice) => choice.kind === "choice")) return quizWithoutGrading(block);
		if (choices.some((choice) => legacyQuizChoice(choice.label).kind !== "plain")) return quizWithoutGrading(block);
		const options = choices.map((choice, index) => ({
			label: String.fromCharCode(65 + index),
			text: choice.label,
		}));
		const aliases = choices.map((choice) => ({ label: choice.alias, text: choice.label }));
		// The old value field is not proof that an answer like "B" was an
		// alias rather than the displayed second option. Collect both sets
		// of interpretations and demand one unique index across them.
		const aliasMatches = collectQuizAnswerCandidates(block.answer, aliases);
		const positionMatches = collectQuizAnswerCandidates(block.answer, options);
		if (!aliasMatches || !positionMatches) return quizWithoutGrading(block);
		const matched = new Set([...aliasMatches, ...positionMatches]);
		if (matched.size !== 1) return quizWithoutGrading(block);
		const index = [...matched][0]!;
		const answerText = options[index]!.text;
		// The stored normalized result must still resolve to the same choice
		// when the client or the authoritative server normalizes it again.
		if (resolveQuizAnswerIndex(answerText, options) !== index) return quizWithoutGrading(block);
		return { ...block, options: options.map((option) => option.text), answer: answerText };
	}

	// Never let a filtered blank/non-string choice, or truncated text,
	// reassign the meaning of an answer such as "B" to another position.
	if (source.some((option) => typeof option !== "string" || !option.trim() || option.trim().length > 1200)
		|| block.options?.length !== source.length) {
		return quizWithoutGrading(block);
	}
	// Well-formed plain-text quizzes already use the shared server and
	// offline resolver, including an explicit answerless/ungraded fallback.
	return block;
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

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeExplorerPreset(value: unknown): StudyUiExplorerPreset {
	const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
	// 二分查找与欧姆定律只认结构化 preset 精确值，不能靠正文关键词猜测，避免把普通讲解误换成该演示。
	if (raw === "binary-search") return "binary-search";
	if (raw === "ohms-law") return "ohms-law";
	if (raw === "flux-induction" || /flux|faraday|lenz|感应|磁通|楞次/.test(raw)) {
		return "flux-induction";
	}
	if (raw === "attention-weights" || /attention|softmax|transformer|注意力|缩放点积/.test(raw)) {
		return "attention-weights";
	}
	if (raw === "quadratic-parabola" || /quadratic|parabola|二次函数|抛物线/.test(raw)) {
		return "quadratic-parabola";
	}
	return "secant-tangent";
}

function normalizeCalloutTone(value: unknown): StudyUiCalloutTone {
	const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
	if (raw === "warning" || raw === "warn" || /易错|警示|坑/.test(raw)) return "warning";
	if (raw === "success" || /结论|掌握|要点/.test(raw)) return "success";
	if (raw === "analogy" || /类比|比喻|直觉/.test(raw)) return "analogy";
	return "info";
}

function normalizeBarTone(value: unknown): StudyUiBarTone | undefined {
	const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
	if (raw === "accent" || raw === "stuck" || raw === "mastered" || raw === "muted") return raw;
	return undefined;
}

function normalizeBars(value: unknown): StudyUiBarItem[] | undefined {
	if (!Array.isArray(value)) return undefined;
	const out = value.slice(0, MAX_ITEMS).flatMap((entry) => {
		const item = record(entry);
		if (!item) return [];
		const label = text(item.label ?? item.name ?? item.key, 80);
		const num = finiteNumber(item.value ?? item.score ?? item.weight);
		if (!label || num === undefined) return [];
		const rawMax = finiteNumber(item.max);
		return [{
			label,
			value: num,
			max: rawMax !== undefined && rawMax > 0 ? rawMax : undefined,
			note: text(item.note ?? item.caption, 200),
			tone: normalizeBarTone(item.tone),
		}];
	});
	return out.length > 0 ? out : undefined;
}

function stripMermaidFence(value: string): string {
	const trimmed = value.trim();
	const fenced = trimmed.match(/^```(?:mermaid)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
	return (fenced?.[1] ?? trimmed).trim();
}

function explorerDefaults(preset: Exclude<StudyUiExplorerPreset, "secant-tangent">): { min: number; max: number; step: number; initial: number } {
	switch (preset) {
		case "ohms-law":
			return { min: 0, max: 12, step: 1, initial: 6 };
		case "flux-induction":
			return { min: 0, max: 6.28, step: 0.04, initial: 1.04 };
		case "attention-weights":
			return { min: 1, max: 512, step: 1, initial: 64 };
		case "quadratic-parabola":
			return { min: -2.5, max: 2.5, step: 0.1, initial: 1 };
		case "binary-search":
			return { min: 0, max: 7, step: 1, initial: 0 };
	}
}

function normalizeType(value: unknown): StudyUiBlockType {
	const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
	if ((STUDY_UI_BLOCK_TYPES as readonly string[]).includes(raw)) return raw as StudyUiBlockType;
	if (/explorer|interactive|slider|交互|滑块|图解/.test(raw)) return "explorer";
	if (/diagram|mermaid|flowchart|flow|流程图|结构图|关系图|示意图/.test(raw)) return "diagram";
	if (/bar|chart|meter|柱状|比例|分布/.test(raw)) return "bars";
	if (/callout|analogy|tip|hint|类比|提示/.test(raw)) return "callout";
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
	if (type === "explorer") {
		const preset = normalizeExplorerPreset(item.preset);
		const base = {
			type,
			title: text(item.title, MAX_TITLE),
			preset,
			caption: text(item.caption ?? item.body ?? item.note, 600),
		} as const;
		if (preset === "secant-tangent") {
			const { min, max, step, initial } = item;
			return { ...base, ...secantRange({ min, max, step, initial }), paramLabel: text(item.paramLabel, 60) };
		}
		const defaults = explorerDefaults(preset);
		// 二分查找切换的是目标值，每次从第一步开始，不接收模型指定的边界或步号。
		if (preset === "binary-search") return { ...base, ...defaults };
		// 其余图解的主滑块由组件固定。先限幅再按整数刻度取最近值，避免方程与滑块各显示一个数。
		const rawInitial = finiteNumber(item.initial) ?? defaults.initial;
		const bounded = Math.min(defaults.max, Math.max(defaults.min, rawInitial));
		const scale = 1 / defaults.step;
		const initial = Math.round(bounded * scale) / scale || 0;
		return { ...base, ...defaults, initial };
	}
	if (type === "diagram") {
		const rawDiagram = text(item.diagram ?? item.mermaid ?? item.code ?? item.body, MAX_TEXT);
		if (!rawDiagram) return undefined;
		return {
			type: "diagram",
			title: text(item.title, MAX_TITLE),
			diagram: stripMermaidFence(rawDiagram),
			caption: text(item.caption ?? item.note, 600),
		};
	}
	if (type === "bars") {
		const bars = normalizeBars(item.bars ?? item.data ?? item.items);
		if (!bars) return undefined;
		return {
			type: "bars",
			title: text(item.title, MAX_TITLE),
			body: text(item.body ?? item.caption, 800),
			bars,
			unit: text(item.unit, 20),
			note: text(item.note, 600),
		};
	}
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
		tone: type === "callout" ? normalizeCalloutTone(item.tone) : undefined,
		cards: flashcards(item.cards),
		question: text(item.question, 1600),
		options: stringList(item.options),
		answer: text(item.answer, 1600),
		explanation: text(item.explanation, 2400),
	};

	if (type === "quiz") return normalizeQuiz(item.options, item.answer, block);

	// 弱模型常见退化：只给 title，不给内容。这里不丢弃它，而是把
	// title 当作正文，让图文讲解至少保留信息。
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
export function normalizeStudyUi(input: unknown, fallbackTitle = "图文讲解"): StudyUiSpec {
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
			body: summary ?? "这部分内容暂时没有整理成图文讲解，先看上面的文字说明。",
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

/** 从提问里给图文讲解一个可读的兜底标题。 */
export function studyUiFallbackTitle(question: string): string {
	const clean = question.replace(/\s+/g, " ").trim();
	if (!clean) return "图文讲解";
	const cut = clean.slice(0, 28);
	return clean.length > 28 ? `${cut}…` : cut;
}
