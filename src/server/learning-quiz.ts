/**
 * 学习测验的真实来源解析。
 *
 * 只从服务端已存储的讲义章节或 study_ui 工具结果里取题，客户端传来的题面、
 * 选项、答案、标题和分数一律忽略。无法唯一确定正确选项时返回 null，
 * 让上层诚实拒绝判分，而不是猜一个下标。
 */

import { createHash } from "node:crypto";
import type { PackQuestion } from "../core/course-pack.ts";
import { STUDY_UI_TOOL, normalizeStudyUi } from "../core/study-ui.ts";
import { projectView } from "../core/view.ts";
import { readHandbook } from "./huoran-handbooks.ts";
import { stores } from "./stores.ts";

export interface ResolvedQuiz {
	source: "handbook" | "chat";
	sourceId: string;
	courseTitle: string;
	topicTitle: string;
	question: PackQuestion;
	stableId: string;
}

interface QuizOption {
	label: string;
	text: string;
}

const LETTERS = "ABCDEFGH";

function letterLabel(index: number): string {
	return LETTERS[index] ?? "";
}

function idString(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value : undefined;
}

function titleText(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed || undefined;
}

function normalizeOptions(raw: unknown): QuizOption[] | null {
	if (!Array.isArray(raw) || raw.length < 2 || raw.length > 8) return null;
	const options: QuizOption[] = [];
	const seenTexts = new Set<string>();
	for (let index = 0; index < raw.length; index += 1) {
		const entry = raw[index];
		let text: string | undefined;
		let label = letterLabel(index);
		if (typeof entry === "string") {
			text = titleText(entry);
		} else if (entry && typeof entry === "object" && !Array.isArray(entry)) {
			const record = entry as Record<string, unknown>;
			text = titleText(record.text);
			const explicitLabel = titleText(record.label);
			if (explicitLabel) label = explicitLabel;
		}
		if (!text) return null;
		const key = text.toLowerCase();
		if (seenTexts.has(key)) return null;
		seenTexts.add(key);
		options.push({ label, text });
	}
	return options;
}

/**
 * 答案必须唯一落到一个选项上。沿用图文讲解渲染器的约定：
 * 支持选项文本、选项标签（A/B 或自定义 label）以及从 1 开始的序号；
 * 任一表示指向不同选项时视为有歧义，直接拒绝，不做数字猜测。
 */
function resolveAnswerIndex(options: readonly QuizOption[], rawAnswer: unknown): number | null {
	if (typeof rawAnswer !== "string") return null;
	const answer = rawAnswer.trim().toLowerCase();
	if (!answer) return null;
	const matches = new Set<number>();
	if (/^[1-9]\d*$/.test(answer)) {
		const position = Number(answer);
		if (Number.isSafeInteger(position) && position >= 1 && position <= options.length) {
			matches.add(position - 1);
		}
	}
	for (let index = 0; index < options.length; index += 1) {
		const option = options[index];
		if (!option) continue;
		if (answer === option.label.trim().toLowerCase()) matches.add(index);
		if (answer === option.text.trim().toLowerCase()) matches.add(index);
	}
	return matches.size === 1 ? [...matches][0]! : null;
}

function buildQuestion(
	rawPrompt: unknown,
	rawOptions: unknown,
	rawAnswer: unknown,
	rawExplanation: unknown,
): PackQuestion | null {
	const prompt = titleText(rawPrompt);
	if (!prompt) return null;
	const options = normalizeOptions(rawOptions);
	if (!options) return null;
	const answer = resolveAnswerIndex(options, rawAnswer);
	if (answer === null) return null;
	const explanation = typeof rawExplanation === "string" ? rawExplanation.trim() : "";
	return {
		prompt,
		options: options.map((option) => option.text),
		answer,
		explanation,
	};
}

function stableId(parts: readonly unknown[]): string {
	const digest = createHash("sha256")
		.update(JSON.stringify(["learning-quiz-v1", ...parts]))
		.digest("hex");
	return `quiz_${digest}`;
}

function resolveHandbook(input: Record<string, unknown>): ResolvedQuiz | null {
	const handbookId = idString(input.handbookId);
	const chapterId = idString(input.chapterId);
	const blockId = idString(input.blockId);
	if (!handbookId || !chapterId || !blockId) return null;

	const handbook = readHandbook(handbookId);
	if (!handbook) return null;
	if (!Array.isArray(handbook.chapters)) return null;
	const chapters = handbook.chapters.filter(
		(chapter) => chapter && typeof chapter === "object" && chapter.id === chapterId,
	);
	if (chapters.length !== 1) return null;
	const chapter = chapters[0]!;
	if (!Array.isArray(chapter.blocks)) return null;
	const blocks = chapter.blocks.filter(
		(block) => block && typeof block === "object" && block.id === blockId,
	);
	if (blocks.length !== 1) return null;
	const block = blocks[0]!;
	if (block.type !== "quiz") return null;

	const question = buildQuestion(block.question, block.options, block.answer, block.explanation);
	if (!question) return null;

	const courseTitle = titleText(handbook.title) ?? titleText(handbook.topic) ?? "智能讲义";
	const topicTitle = titleText(chapter.title) ?? titleText(chapter.goal) ?? courseTitle;
	const revision = [titleText(handbook.updatedAt), titleText(chapter.updatedAt)];
	return {
		source: "handbook",
		sourceId: handbookId,
		courseTitle,
		topicTitle,
		question,
		stableId: stableId([
			"handbook",
			handbookId,
			chapterId,
			blockId,
			revision,
			courseTitle,
			topicTitle,
			question.prompt,
			question.options,
			question.answer,
			question.explanation,
		]),
	};
}

function resolveChat(input: Record<string, unknown>): ResolvedQuiz | null {
	const chatId = idString(input.chatId);
	const toolCallId = idString(input.toolCallId);
	const blockIndex = input.blockIndex;
	if (!chatId || !toolCallId) return null;
	if (typeof blockIndex !== "number" || !Number.isSafeInteger(blockIndex) || blockIndex < 0) return null;

	const chat = stores.chatStore.getChat(chatId);
	if (!chat || !Array.isArray(chat.messages)) return null;

	// 走客户端同一套视图投影，保证只读取真实工具调用及其成功结果。
	const view = projectView(chat.messages);
	const parts = view.flatMap((message) => message.parts).filter(
		(part) => part.type === `tool-${STUDY_UI_TOOL}` && part.toolCallId === toolCallId,
	);
	if (parts.length !== 1) return null;
	const part = parts[0]!;
	if (part.state !== "output-available") return null;

	const courseTitle = titleText(chat.title) ?? "对话讲解";
	const spec = normalizeStudyUi(part.output, courseTitle);
	const block = spec.blocks[blockIndex];
	if (!block || block.type !== "quiz" || !Array.isArray(block.options)) return null;

	const question = buildQuestion(
		block.question,
		block.options.map((text, index) => ({ label: letterLabel(index), text })),
		block.answer,
		block.explanation,
	);
	if (!question) return null;

	const topicTitle = titleText(spec.title) ?? titleText(block.title) ?? courseTitle;
	const revision = titleText(chat.updatedAt) ?? "";
	return {
		source: "chat",
		sourceId: chatId,
		courseTitle,
		topicTitle,
		question,
		stableId: stableId([
			"chat",
			chatId,
			toolCallId,
			blockIndex,
			revision,
			courseTitle,
			topicTitle,
			question.prompt,
			question.options,
			question.answer,
			question.explanation,
		]),
	};
}

export function resolveLearningQuiz(input: unknown): ResolvedQuiz | null {
	try {
		if (!input || typeof input !== "object" || Array.isArray(input)) return null;
		const record = input as Record<string, unknown>;
		if (record.source === "handbook") return resolveHandbook(record);
		if (record.source === "chat") return resolveChat(record);
		return null;
	} catch {
		return null;
	}
}
