/**
 * 学习测验的真实来源解析。
 *
 * 只从服务端已存储的讲义章节或 study_ui 工具结果里取题，客户端传来的题面、
 * 选项、答案、标题和分数一律忽略。无法唯一确定正确选项时返回 null，
 * 让上层诚实拒绝判分，而不是猜一个下标。
 */

import { createHash } from "node:crypto";
import type { PackQuestion } from "../core/course-pack.ts";
import { resolveQuizAnswerIndex } from "../core/quiz-answer.ts";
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
	const answer = resolveQuizAnswerIndex(rawAnswer, options);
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
	return {
		source: "handbook",
		sourceId: handbookId,
		courseTitle,
		topicTitle,
		question,
		// 只绑定来源定位与题目本体；标题、更新时间和解析变化不应造出重复题。
		stableId: stableId([
			"handbook",
			handbookId,
			chapterId,
			blockId,
			question.prompt,
			question.options,
			question.answer,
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
	return {
		source: "chat",
		sourceId: chatId,
		courseTitle,
		topicTitle,
		question,
		// 同一工具题块追加聊天消息或改标题/时间后仍应命中原题，只有题干/选项/答案变化才换 ID。
		stableId: stableId([
			"chat",
			chatId,
			toolCallId,
			blockIndex,
			question.prompt,
			question.options,
			question.answer,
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
