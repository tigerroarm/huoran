/**
 * 智能讲义：目录提案 + 逐章生成 + 立即落盘 + Markdown 导出。
 *
 * 生成不是一次长请求，而是每章一次。好处很实际：
 * - 中断后从下一章继续，不用整本重来；
 * - 弱模型只负责一章，上下文短，跑偏了也只坏一章；
 * - 前端能显示真实进度，而不是一个转圈。
 *
 * 模型不可用或输出不合格时，落“讲义骨架”而不是报错。骨架明确标注
 * 哪些地方还需要补，学生至少能拿到结构和自测题。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { piEngineForSpec } from "../agent/models.ts";
import { normalizeContext } from "@earendil-works/pi-ai";
import {
	HANDBOOK_VERSION,
	handbookBlockId,
	handbookId,
	handbookSummary,
	normalizeHandbookBlocks,
	normalizeOutline,
	type HandbookBlock,
	type HandbookChapter,
	type HandbookRecord,
	type HandbookSummary,
} from "../core/handbook.ts";
import { learnerMemoryContext, type LearnerMemory } from "../core/learner-memory.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { activeLearningContext } from "./huoran-memory.ts";
import { trackLessonUsage, type LessonUsageOperation } from "./lesson-usage.ts";
import { effectiveSettings } from "./stores.ts";

const DIR = path.join(PATHS.data, "huoran", "handbooks");
const CHAPTERS_IN_FLIGHT = new Set<string>();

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

async function completeText(
	system: string,
	user: string,
	operation: Extract<LessonUsageOperation, "handbook_outline" | "handbook_chapter">,
): Promise<Completion | null> {
	const effective = effectiveSettings();
	const strong = effective.models.strong;
	if (!strong) return null;
	const spec = { provider: strong.provider, id: strong.id, thinkingLevel: strong.thinkingLevel };
	try {
		const engine = piEngineForSpec(spec, false);
		const usage = trackLessonUsage(operation, engine.model);
		try {
			const stream = engine.streamFn(
				engine.model,
				normalizeContext({ systemPrompt: system, messages: [{ role: "user", content: user, timestamp: Date.now() }] }),
				// OpenCode Go 拒绝没有会话标识的请求。讲义生成不挂在某一堂课上，但仍要带上这个标识。
				{ sessionId: `handbook_${crypto.randomUUID()}` },
			);
			let text = "";
			for await (const event of stream) {
				usage.observe(event);
				if (event.type === "text_delta") text += event.delta;
				else if (event.type === "error") return null;
			}
			const trimmed = text.trim();
			return trimmed ? { text: trimmed, model: `${spec.provider}:${spec.id}` } : null;
		} finally {
			usage.finish();
		}
	} catch {
		return null;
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

function fallbackOutline(topic: string): Array<{ title: string; goal: string }> {
	return [
		{ title: "先把问题说清楚", goal: `分清「${topic}」里哪些是会考的定义，哪些只是背景。` },
		{ title: "核心原理是怎么来的", goal: "能用自己的话复述关键原理，不靠背结论。" },
		{ title: "典型题的第一步", goal: "看到题先判断类型，知道第一步该写什么。" },
		{ title: "最容易错的地方", goal: "识别三个高频错误，并能说出错在哪。" },
		{ title: "十分钟自测", goal: "用五道小题检查自己是不是真的会了。" },
	];
}

function scaffoldChapter(topic: string, title: string, goal: string, index: number): HandbookBlock[] {
	const intro: HandbookBlock = {
		id: handbookBlockId(),
		type: "section",
		title: "这一章怎么读",
		body: `先把最容易混淆的地方分开：**它是什么**、**为什么成立**、**题目里怎么用**。读的时候手边放一张纸，每读完一小节，合上书用自己的话写一句。`,
	};
	const callout: HandbookBlock = {
		id: handbookBlockId(),
		type: "callout",
		title: "这一章先记住",
		tone: "note",
		body: `不要一上来套公式。先判断题目在问「${title}」的哪一层：概念、推导，还是应用。层判断错了，后面算得再快也没用。`,
	};
	const quiz: HandbookBlock = {
		id: handbookBlockId(),
		type: "quiz",
		question: `下面哪种做法最像在真正理解「${topic}」，而不是背答案？`,
		options: [
			{ label: "A", text: "把课本上的结论原样抄三遍" },
			{ label: "B", text: "换一个数字，自己重推一遍并解释每一步" },
			{ label: "C", text: "只看例题的最终答案" },
		],
		answer: "B",
		explanation: "能换条件重推、还能解释为什么，说明你握住的是关系，不是句子。",
	};
	const cards: HandbookBlock = {
		id: handbookBlockId(),
		type: "flashcards",
		title: "随手记",
		cards: [
			{ front: "先问什么", back: "这道题在考哪一层：概念、推导还是应用？" },
			{ front: "最容易错", back: "条件没看全就开始套公式。" },
			{ front: "怎么算真会", back: "不看笔记，能把这个例子讲给同学听。" },
		],
	};
	if (index === 0) {
		return [
			intro,
			{
				id: handbookBlockId(),
				type: "section",
				title: "先分清三层",
				body: "同一句结论，在三个地方出现，意思并不一样：定义回答“它是什么”，推导回答“为什么可以这样”，应用回答“题目里什么时候用”。三层混在一起，就会出现“每个字都认识，连起来不会”。",
				items: [
					`用自己的话写下「${topic}」的一句话定义，不许抄书。`,
					"找一个最小例子，把定义里的每个条件都对上。",
					"换掉一个条件，看结论还成不成立；不成立的地方就是易错点。",
				],
			},
			callout,
			quiz,
			cards,
		];
	}
	if (index === 1) {
		return [
			intro,
			{
				id: handbookBlockId(),
				type: "figure",
				title: "原理通常这样长出来",
				items: ["观察一个具体例子", "猜一个规律", "换条件验证", "写成能复用的结论"],
				body: "不要直接背最后一步。回到第一个例子，看它是从哪个量开始变的、哪一步做了近似或等价变形。",
			},
			{
				id: handbookBlockId(),
				type: "callout",
				title: "推导里最容易被跳过的一句",
				tone: "warning",
				body: "“显然”“同理”“代入可得”后面，往往正是考试要你写的那一步。合上书，把这三个词后面的内容补出来。",
			},
			quiz,
			cards,
		];
	}
	if (index === 2) {
		return [
			intro,
			{
				id: handbookBlockId(),
				type: "section",
				title: "看到题，先做这三件事",
				body: "解题速度不是从第一行公式开始的，是从读题那三十秒开始的。",
				items: [
					"圈出题目最后一句到底在问什么，不要急着看已知。",
					"把已知条件翻译成符号或图，缺什么先标出来。",
					"判断它属于哪一类：直接套、要变形、还是要先证明一个小结论。",
				],
			},
			callout,
			{
				id: handbookBlockId(),
				type: "quiz",
				question: "一道题算了很久还是不对，最该先回头检查什么？",
				options: [
					{ label: "A", text: "再算一遍最后一步" },
					{ label: "B", text: "题目到底在问什么，条件有没有用全" },
					{ label: "C", text: "换一个公式试试" },
				],
				answer: "B",
				explanation: "大多数“算错”其实是题意或条件读漏。先对齐问题，再谈计算。",
			},
			cards,
		];
	}
	if (index === 3) {
		return [
			intro,
			{
				id: handbookBlockId(),
				type: "section",
				title: "三个高频错误",
				body: "下面三种错法，几乎每次考试都能遇到。看到题目时先在心里过一遍，能省下很多返工。",
				items: [
					"条件没看全就套公式，尤其是“恒成立”“任意”“至少”这类限定词。",
					"把特殊情况当成一般结论，换一个数就失效。",
					"只写答案不写依据，过程分全丢。",
				],
			},
			{
				id: handbookBlockId(),
				type: "callout",
				title: "检查清单",
				tone: "warning",
				body: "做完题别立刻翻答案。先用三十秒做三件事：单位对不对、边界条件代没代、结论和题目问的是不是同一件事。",
			},
			quiz,
			cards,
		];
	}
	return [
		intro,
		{
			id: handbookBlockId(),
			type: "section",
			title: "闭卷自测",
			body: `下面不追求难题，只检查「${topic}」有没有真的立住。先合上讲义，把答案写在纸上，再回来对照。`,
		},
		{
			id: handbookBlockId(),
			type: "quiz",
			question: "不看笔记，用一句话说出这个主题在解决什么问题。",
			options: [
				{ label: "A", text: "说不出来，或者只能说标题" },
				{ label: "B", text: "能说出来，但例子要看书" },
				{ label: "C", text: "能说出来，还能举一个反例" },
			],
			answer: "C",
			explanation: "能举反例，说明你知道结论的边界在哪里。",
		},
		{
			id: handbookBlockId(),
			type: "quiz",
			question: "找一道做错过的题，不看答案重做一遍。你最先卡在哪一步？",
			options: [
				{ label: "A", text: "读不懂题" },
				{ label: "B", text: "知道思路但算不下去" },
				{ label: "C", text: "算完了但不确定对不对" },
			],
			answer: "先如实记下来",
			explanation: "卡点写清楚，下次问老师或问豁然时，就能直接从那里讲起。",
		},
		cards,
	];
}

export async function createHandbook(input: {
	topic: string;
	audience?: string;
}): Promise<HandbookRecord> {
	const topic = input.topic.trim().slice(0, 300);
	// 讲义只消费当前有效记忆，不把已被结构化练习推翻的旧结论带进提示词。
	const { memory } = activeLearningContext();
	const now = new Date().toISOString();

	let title = `${topic}：从看懂到会做`;
	let outline = fallbackOutline(topic);
	let model: string | undefined;

	const completion = await completeText(
		OUTLINE_SYSTEM,
		`主题：${topic}\n读者：${input.audience || "中国高中/大学学生，基础一般"}${memoryLine(memory)}`,
		"handbook_outline",
	);
	if (completion) {
		const parsed = extractJson(completion.text) as Record<string, unknown> | null;
		const proposed = normalizeOutline(parsed?.outline);
		if (proposed.length >= 3) {
			outline = proposed;
			model = completion.model;
		}
		if (typeof parsed?.title === "string" && parsed.title.trim()) title = parsed.title.trim().slice(0, 120);
	}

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
		...(model ? { model } : {}),
	};
	return writeHandbook(record);
}

function fallbackChapter(record: HandbookRecord, index: number): HandbookChapter {
	const item = record.outline[index]!;
	return {
		id: `ch_${index + 1}_${crypto.randomUUID().replace(/-/g, "").slice(0, 7)}`,
		index,
		title: item.title,
		goal: item.goal,
		summary: item.goal,
		blocks: scaffoldChapter(record.topic, item.title, item.goal, index),
		updatedAt: new Date().toISOString(),
		generatedBy: "template",
	};
}

export async function generateNextChapter(id: string): Promise<{ record: HandbookRecord; added: boolean; pending: boolean } | null> {
	const record = readHandbook(id);
	if (!record) return null;
	if (record.chapters.length >= record.outline.length) {
		if (record.status !== "ready") {
			const ready = writeHandbook({ ...record, status: "ready", error: undefined });
			return { record: ready, added: false, pending: false };
		}
		return { record, added: false, pending: false };
	}
	const key = `${id}:${record.chapters.length}`;
	if (CHAPTERS_IN_FLIGHT.has(key)) return { record, added: false, pending: true };
	CHAPTERS_IN_FLIGHT.add(key);
	try {
		const index = record.chapters.length;
		const item = record.outline[index]!;
		const { memory } = activeLearningContext();
		const existing = record.chapters.map((chapter) => `第${chapter.index + 1}章 ${chapter.title}`).join("\n");
		const completion = await completeText(
			CHAPTER_SYSTEM,
			`整本讲义：${record.title}\n当前主题：${record.topic}\n` +
			`已经写完：\n${existing || "（这是第一章）"}\n\n` +
			`现在写第 ${index + 1} 章《${item.title}》。\n这一章的目标：${item.goal}\n` +
			`读者：${record.audience || "中国高中/大学学生，基础一般"}${memoryLine(memory)}`,
			"handbook_chapter",
		);
		let chapter = fallbackChapter(record, index);
		let usedModel = false;
		if (completion) {
			const parsed = extractJson(completion.text) as Record<string, unknown> | null;
			const blocks = normalizeHandbookBlocks(parsed?.blocks);
			if (blocks.length >= 2) {
				chapter = {
					...chapter,
					summary: typeof parsed?.summary === "string" ? parsed.summary.slice(0, 800) : chapter.summary,
					blocks,
					generatedBy: "model",
				};
				usedModel = true;
			}
		}
		const next = writeHandbook({
			...record,
			status: record.chapters.length + 1 >= record.outline.length ? "ready" : "writing",
			chapters: [...record.chapters, chapter],
			...(usedModel && completion ? { model: completion.model } : {}),
		});
		return { record: next, added: true, pending: false };
	} catch (error) {
		const failed = writeHandbook({
			...record,
			status: "failed",
			error: error instanceof Error ? error.message.slice(0, 300) : "生成失败",
		});
		return { record: failed, added: false, pending: false };
	} finally {
		CHAPTERS_IN_FLIGHT.delete(key);
	}
}

export async function regenerateChapter(id: string, index: number): Promise<HandbookRecord | null> {
	const record = readHandbook(id);
	if (!record || !Number.isInteger(index) || index < 0 || index >= record.outline.length) return null;
	const trimmed: HandbookRecord = {
		...record,
		status: "writing",
		error: undefined,
		chapters: record.chapters.filter((chapter) => chapter.index < index),
	};
	return writeHandbook(trimmed);
}
