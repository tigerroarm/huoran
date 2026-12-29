/**
 * 智能讲义：目录提案 + 逐章生成 + 立即落盘 + Markdown 导出。
 *
 * 生成不是一次长请求，而是每章一次。好处很实际：
 * - 中断后从下一章继续，不用整本重来；
 * - 弱模型只负责一章，上下文短，跑偏了也只坏一章；
 * - 前端能显示真实进度，而不是一个转圈。
 *
 * 模型未配置、被取消、超时或输出不合格都按真实失败落盘并保留已完成章节；
 * 只有历史数据里已经存在的 offline template 章节保持可读、可导出。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { classifyModelFailure, MODEL_FAILURE_MESSAGES } from "../core/model-failure.ts";
import {
	HANDBOOK_VERSION,
	handbookId,
	handbookSummary,
	normalizeHandbookBlocks,
	normalizeOutline,
	type HandbookChapter,
	type HandbookFailure,
	type HandbookFailureCode,
	type HandbookRecord,
	type HandbookSummary,
} from "../core/handbook.ts";
import { learnerMemoryContext, type LearnerMemory } from "../core/learner-memory.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { activeLearningContext } from "./huoran-memory.ts";
import type { LessonUsageOperation } from "./lesson-usage.ts";
import { effectiveSettings } from "./stores.ts";
import { LessonModelError, requestLessonText } from "./lesson-model.ts";

const DIR = path.join(PATHS.data, "huoran", "handbooks");
// Next 可能把同一份服务打入多个入口。整本讲义共用一个写入锁，防止重写和续写相互覆盖。
const LOCKS_KEY = Symbol.for("huoran.handbook.chapter-locks.v1");
const shared = globalThis as typeof globalThis & { [LOCKS_KEY]?: Set<string> };
const CHAPTERS_IN_FLIGHT = (shared[LOCKS_KEY] ??= new Set<string>());

export const HANDBOOK_GENERATION_LIMITS = Object.freeze({
	timeoutMs: 90_000,
	maxOutputChars: 64_000,
	maxTokens: 8192,
});

export interface HandbookGenerationOptions {
	signal?: AbortSignal;
	timeoutMs?: number;
}

const FAILURE_MESSAGES: Record<HandbookFailureCode, string> = {
	model_unconfigured: "还没有配置可用的文字模型，请先在设置中连接模型后重试。",
	model_unavailable: MODEL_FAILURE_MESSAGES.model_unavailable,
	cancelled: "已取消本次生成，已完成的章节仍然保留。",
	timeout: "模型响应超时，已完成的章节仍然保留，请重试。",
	auth: MODEL_FAILURE_MESSAGES.auth,
	quota: MODEL_FAILURE_MESSAGES.quota,
	rate_limit: MODEL_FAILURE_MESSAGES.rate_limit,
	network: MODEL_FAILURE_MESSAGES.network,
	stream_error: "模型流式响应中断或报错，请重试。",
	too_large: MODEL_FAILURE_MESSAGES.too_large,
	invalid_output: "模型返回的内容格式不完整或无法解析，请重试。",
	provider_error: MODEL_FAILURE_MESSAGES.provider_error,
};

const FAILURE_RETRYABLE: Record<HandbookFailureCode, boolean> = {
	model_unconfigured: false,
	model_unavailable: false,
	cancelled: true,
	timeout: true,
	auth: false,
	quota: false,
	rate_limit: true,
	network: true,
	stream_error: true,
	too_large: true,
	invalid_output: true,
	provider_error: true,
};

export function handbookFailureHttpStatus(code: HandbookFailureCode): number {
	if (code === "model_unconfigured") return 503;
	if (code === "cancelled") return 499;
	return 502;
}

export class HandbookGenerationError extends Error {
	readonly failure: HandbookFailure;

	constructor(code: HandbookFailureCode, stage: HandbookFailure["stage"], message?: string) {
		const failure: HandbookFailure = {
			code,
			stage,
			message: message ?? FAILURE_MESSAGES[code],
			retryable: FAILURE_RETRYABLE[code],
			at: new Date().toISOString(),
		};
		super(failure.message);
		this.name = "HandbookGenerationError";
		this.failure = failure;
	}
}

function normalizeGenerationOptions(input?: AbortSignal | HandbookGenerationOptions): HandbookGenerationOptions {
	if (!input) return {};
	if (typeof (input as AbortSignal).aborted === "boolean" && typeof (input as AbortSignal).addEventListener === "function") {
		return { signal: input as AbortSignal };
	}
	return input as HandbookGenerationOptions;
}

function timeoutFor(options: HandbookGenerationOptions): number {
	const value = options.timeoutMs;
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: HANDBOOK_GENERATION_LIMITS.timeoutMs;
}

function ensureDir(): void {
	fs.mkdirSync(DIR, { recursive: true });
}

function safeId(id: string): boolean {
	return /^hb_[a-z0-9]{4,32}$/.test(id);
}

function fileFor(id: string): string {
	return path.join(DIR, `${id}.json`);
}

export function readHandbook(id: string): HandbookRecord | null {
	if (!safeId(id)) return null;
	try {
		const raw = JSON.parse(fs.readFileSync(fileFor(id), "utf-8")) as HandbookRecord;
		if (!raw || raw.version !== HANDBOOK_VERSION || raw.id !== id) return null;
		return raw;
	} catch {
		return null;
	}
}

export function writeHandbook(record: HandbookRecord): HandbookRecord {
	ensureDir();
	const next = { ...record, updatedAt: new Date().toISOString() };
	writeFileAtomicSync(fileFor(next.id), JSON.stringify(next, null, "\t"), { allowInPlaceFallback: true });
	return next;
}

export function listHandbooks(): HandbookSummary[] {
	ensureDir();
	const out: HandbookSummary[] = [];
	for (const name of fs.readdirSync(DIR)) {
		if (!name.endsWith(".json")) continue;
		const record = readHandbook(name.slice(0, -5));
		if (record) out.push(handbookSummary(record));
	}
	return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deleteHandbook(id: string): boolean {
	if (!safeId(id)) return false;
	try {
		fs.unlinkSync(fileFor(id));
		return true;
	} catch {
		return false;
	}
}

interface Completion {
	text: string;
	model: string;
}

// ─── 失败识别：只看结构化 status/code 与受控关键词，不持久化原始上游文案 ─────

function classifyGenerationError(error: unknown, stage: HandbookFailure["stage"]): HandbookGenerationError {
	if (error instanceof HandbookGenerationError) return error;
	const code = error instanceof LessonModelError ? error.code : classifyModelFailure(error);
	return new HandbookGenerationError(code, stage);
}

async function completeText(
	system: string,
	user: string,
	operation: LessonUsageOperation,
	stage: HandbookFailure["stage"],
	options: HandbookGenerationOptions,
): Promise<Completion> {
	const strong = effectiveSettings().models.strong;
	if (!strong) throw new HandbookGenerationError("model_unconfigured", stage);
	const timeoutMs = timeoutFor(options);
	const timeout = AbortSignal.timeout(timeoutMs);
	const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
	try {
		const text = (await requestLessonText({
			spec: strong, system, data: user, operation, signal, timeoutMs,
			maxChars: HANDBOOK_GENERATION_LIMITS.maxOutputChars,
			maxTokens: HANDBOOK_GENERATION_LIMITS.maxTokens,
		})).trim();
		if (!text) throw new HandbookGenerationError("invalid_output", stage);
		return { text, model: strong.provider + ":" + strong.id };
	} catch (error) {
		if (options.signal?.aborted) throw new HandbookGenerationError("cancelled", stage);
		if (timeout.aborted) throw new HandbookGenerationError("timeout", stage);
		throw classifyGenerationError(error, stage);
	}
}

function extractJson(text: string): unknown {
	const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
	const candidate = (fenced ?? text).trim();
	const start = candidate.indexOf("{");
	const end = candidate.lastIndexOf("}");
	if (start === -1 || end === -1 || end <= start) return null;
	try {
		return JSON.parse(candidate.slice(start, end + 1)) as unknown;
	} catch {
		return null;
	}
}

function memoryLine(memory: LearnerMemory): string {
	const context = learnerMemoryContext(memory);
	return context ? `\n\n学生的档案（只用来调整难度和例子，不要直接复述）：\n${context}` : "";
}

const OUTLINE_SYSTEM = `你是一位中国高中/大学的一线教研老师，正在为学生排一本能自己读懂的讲义。

任务：只提出目录，不写正文。

要求：
1. 5 到 7 章。每章解决一个具体困惑，不要写“概述”“总结”这种空章。
2. 章节顺序按“先补前置 → 再讲核心 → 最后练”排列。
3. 每章 goal 用一句话说清“学完这章，学生能做什么”。
4. 面向中国课堂：用人教版/国内大学教材里常见的说法、符号和例题类型。
5. 标题短，像老师写在黑板上的话，不堆术语。

只输出 JSON，不要解释，不要 Markdown 代码块：
{"title":"整本讲义标题","outline":[{"title":"章标题","goal":"这一章解决什么"}]}`;

const CHAPTER_SYSTEM = `你是一位中国的一线老师，正在写讲义中的一章。读者是基础一般、容易在步骤中间卡住的学生。

写作规则：
- 先说人话结论，再拆步骤；每一步都回答“为什么可以这样”。
- 例子用贴近用户所在地区和日常经验的情境与题型，不硬套陌生文化背景。
- 公式用 LaTeX：行内 $...$，独立 $$...$$。
- 不写空话，不写“综上所述”，不重复章标题。
- 讲完一个难点，立刻给一个很小的检查题。

只输出 JSON，不要 Markdown 代码块：
{"summary":"这一章的三句话总结","blocks":[
{"type":"section","title":"小节标题","body":"正文，可含 LaTeX","items":["要点"]},
{"type":"callout","title":"提醒","body":"最容易错的地方","tone":"warning"},
{"type":"quiz","question":"题干","options":["A选项","B选项","C选项"],"answer":"B","explanation":"为什么"},
{"type":"flashcards","title":"记忆卡","cards":[{"front":"正面","back":"背面"}]},
{"type":"figure","title":"结构图","items":["第一步","第二步","第三步"]}
]}`;

export async function createHandbook(
	input: {
		topic: string;
		audience?: string;
	},
	signalOrOptions?: AbortSignal | HandbookGenerationOptions,
): Promise<HandbookRecord> {
	const options = normalizeGenerationOptions(signalOrOptions);
	const topic = input.topic.trim().slice(0, 300);
	// 讲义只消费当前有效记忆，不把已被结构化练习推翻的旧结论带进提示词。
	const { memory } = activeLearningContext();
	const now = new Date().toISOString();

	const completion = await completeText(
		OUTLINE_SYSTEM,
		`主题：${topic}\n读者：${input.audience || "中国高中/大学学生，基础一般"}${memoryLine(memory)}`,
		"handbook_outline",
		"outline",
		options,
	);
	const parsed = extractJson(completion.text);
	const parsedRecord = parsed && typeof parsed === "object" && !Array.isArray(parsed)
		? parsed as Record<string, unknown>
		: null;
	const outline = normalizeOutline(parsedRecord?.outline);
	if (!parsedRecord || outline.length < 3) {
		throw new HandbookGenerationError("invalid_output", "outline");
	}
	const modelTitle = typeof parsedRecord.title === "string" ? parsedRecord.title.trim().slice(0, 120) : "";
	const title = modelTitle || `${topic}：从看懂到会做`;

	const record: HandbookRecord = {
		version: HANDBOOK_VERSION,
		id: handbookId(),
		title,
		topic,
		...(input.audience ? { audience: input.audience.slice(0, 120) } : {}),
		status: "outline",
		outline,
		chapters: [],
		createdAt: now,
		updatedAt: now,
		model: completion.model,
	};
	if (options.signal?.aborted) throw new HandbookGenerationError("cancelled", "outline");
	return writeHandbook(record);
}

export class HandbookConflictError extends Error {
	constructor() {
		super("讲义正在生成或已有更新，请刷新后再试。");
	}
}

async function draftChapter(record: HandbookRecord, index: number, options: HandbookGenerationOptions): Promise<HandbookRecord> {
	if (options.signal?.aborted) throw new HandbookGenerationError("cancelled", "chapter");
	const item = record.outline[index]!;
	const { memory } = activeLearningContext();
	const existing = record.chapters.filter(chapter => chapter.index !== index).map((chapter) => `第${chapter.index + 1}章 ${chapter.title}`).join("\n");
	const completion = await completeText(
		CHAPTER_SYSTEM,
		`整本讲义：${record.title}\n当前主题：${record.topic}\n` +
		`已经写完：\n${existing || "（这是第一章）"}\n\n` +
		`现在写第 ${index + 1} 章《${item.title}》。\n这一章的目标：${item.goal}\n` +
		`读者：${record.audience || "中国高中/大学学生，基础一般"}${memoryLine(memory)}`,
		"handbook_chapter",
		"chapter",
		options,
	);
	const parsed = extractJson(completion.text);
	const parsedRecord = parsed && typeof parsed === "object" && !Array.isArray(parsed)
		? parsed as Record<string, unknown>
		: null;
	const blocks = normalizeHandbookBlocks(parsedRecord?.blocks);
	if (!parsedRecord || blocks.length < 2) {
		throw new HandbookGenerationError("invalid_output", "chapter");
	}
	const chapter: HandbookChapter = {
		id: `ch_${index + 1}_${crypto.randomUUID().replace(/-/g, "").slice(0, 7)}`,
		index,
		title: item.title,
		goal: item.goal,
		summary: typeof parsedRecord.summary === "string" ? parsedRecord.summary.slice(0, 800) : item.goal,
		blocks,
		updatedAt: new Date().toISOString(),
		generatedBy: "model",
	};
	if (options.signal?.aborted) throw new HandbookGenerationError("cancelled", "chapter");
	const chapters = [...record.chapters];
	chapters[index] = chapter;
	return {
		...record,
		status: chapters.length >= record.outline.length ? "ready" : "writing",
		chapters,
		model: completion.model,
		failure: undefined,
		error: undefined,
	};
}

async function generateChapter(
	id: string,
	rewriteIndex: number | undefined,
	options: HandbookGenerationOptions,
): Promise<{ record: HandbookRecord; added: boolean; pending: boolean } | null> {
	const record = readHandbook(id);
	if (!record) return null;
	const index = rewriteIndex ?? record.chapters.length;
	if (rewriteIndex !== undefined && (record.chapters[index]?.index !== index || !record.outline[index])) return null;
	const key = fileFor(id);
	if (CHAPTERS_IN_FLIGHT.has(key)) return { record, added: false, pending: true };
	if (index >= record.outline.length) return { record, added: false, pending: false };
	CHAPTERS_IN_FLIGHT.add(key);
	try {
		let next: HandbookRecord;
		try {
			next = await draftChapter(record, index, options);
		} catch (error) {
			const failure = { ...classifyGenerationError(error, "chapter").failure, chapterIndex: index };
			next = { ...record, status: "failed", failure, error: failure.message };
		}
		// 等待模型时可能已删除讲义或恢复了备份。成功和失败都不能覆盖之后的版本。
		const latest = readHandbook(id);
		if (!latest) return null;
		if (JSON.stringify(latest) !== JSON.stringify(record)) throw new HandbookConflictError();
		return { record: writeHandbook(next), added: rewriteIndex === undefined && !next.failure, pending: false };
	} finally {
		CHAPTERS_IN_FLIGHT.delete(key);
	}
}

export function generateNextChapter(id: string, signalOrOptions?: AbortSignal | HandbookGenerationOptions) {
	return generateChapter(id, undefined, normalizeGenerationOptions(signalOrOptions));
}

export async function regenerateChapter(
	id: string,
	index: number,
	signalOrOptions?: AbortSignal | HandbookGenerationOptions,
): Promise<HandbookRecord | null> {
	if (!Number.isSafeInteger(index) || index < 0) return null;
	const result = await generateChapter(id, index, normalizeGenerationOptions(signalOrOptions));
	if (result?.pending) throw new HandbookConflictError();
	return result?.record ?? null;
}
