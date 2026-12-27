import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type {
	GradedAttempt,
	LearningCommand,
	LearningExam,
	LearningSnapshot,
	PracticeQuestion,
	ReviewLearningSnapshot,
} from "../src/core/index.ts";
import {
	buildCourseRecoveryUrl,
	buildExamQueue,
	buildRedoQueue,
	buildReviewQueue,
	getCourseQuestions,
	isQuestionPaused,
} from "../components/huoran/review-model.ts";
import {
	buildExamRecords,
	countPendingExamQuestions,
} from "../components/huoran/review-exam-model.ts";
import {
	LearningApiError,
	setQuestionPaused,
} from "../components/huoran/review-api.ts";
import { ReviewWorkspace } from "../components/huoran/review-workspace.tsx";
import { ReviewPracticeCard } from "../components/huoran/review-practice-card.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";

type TestCommand = LearningCommand;

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(dom.document, { oninput: null });

let currentVisibility: "visible" | "hidden" = "visible";
Object.defineProperty(dom.document, "visibilityState", {
	configurable: true,
	get: () => currentVisibility,
});

let currentHref = "http://localhost:3000/review";
const replacedUrls: string[] = [];
const mockLocation = {
	get href() {
		return currentHref;
	},
	get protocol() {
		return new URL(currentHref).protocol;
	},
	get pathname() {
		return new URL(currentHref).pathname;
	},
	get search() {
		return new URL(currentHref).search;
	},
	get hash() {
		return new URL(currentHref).hash;
	},
};
const mockHistory = {
	replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
		if (url == null) return;
		const resolved = new URL(String(url), currentHref);
		currentHref = resolved.toString();
		replacedUrls.push(`${resolved.pathname}${resolved.search}${resolved.hash}`);
	},
};
Object.defineProperty(dom.window, "location", { configurable: true, value: mockLocation });
Object.defineProperty(dom.window, "history", { configurable: true, value: mockHistory });
Object.assign(globalThis, {
	window: dom.window,
	self: dom.window,
	document: dom.document,
	Node: dom.window.Node,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLButtonElement: dom.window.HTMLButtonElement,
	HTMLSelectElement: dom.window.HTMLSelectElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function flush(ms = 15) {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
}

interface ControlledNotifySource extends NotifySource {
	push(name: string, payload: unknown): void;
	open(): void;
}

function createControlledNotifySource(): ControlledNotifySource {
	const events = new Map<string, Set<(data: string) => void>>();
	const opens = new Set<() => void>();
	return {
		close() {},
		onOpen(cb) {
			opens.add(cb);
		},
		onEvent(name, cb) {
			const set = events.get(name) ?? new Set();
			events.set(name, set);
			set.add(cb);
		},
		push(name, payload) {
			for (const cb of events.get(name) ?? []) cb(JSON.stringify(payload));
		},
		open() {
			for (const cb of opens) cb();
		},
	};
}

function createDeferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function mount(element: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(element);
	});
	await flush();
}

async function mountWithLiveSource(
	element: React.ReactNode,
	source: ControlledNotifySource,
) {
	await mount(
		<ServerEventsProvider connect={() => source}>{element}</ServerEventsProvider>,
	);
}

async function emitLearningChanged(source: ControlledNotifySource, waitMs = 120) {
	await act(async () => {
		source.push("learning-changed", {});
	});
	await flush(waitMs);
}

function setVisibilityState(state: "visible" | "hidden") {
	currentVisibility = state;
	document.dispatchEvent(new dom.window.Event("visibilitychange"));
}

async function rerender(element: React.ReactNode) {
	assert.ok(root, "需要先 mount 组件");
	await act(async () => {
		root!.render(element);
	});
	await flush();
}

async function unmount() {
	await act(async () => {
		root?.unmount();
	});
	host?.remove();
	root = undefined;
	host = undefined;
}

async function click(selector: string) {
	const el = document.querySelector<HTMLElement>(selector);
	assert.ok(el, `期望找到可点击元素: ${selector}`);
	await act(async () => {
		el.click();
		await new Promise((resolve) => setTimeout(resolve, 15));
	});
}

async function setTextareaValue(selector: string, value: string) {
	const el = document.querySelector<HTMLTextAreaElement>(selector);
	assert.ok(el, `期望找到输入框: ${selector}`);
	await act(async () => {
		const protoSetter = Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(el),
			"value",
		)?.set;
		if (protoSetter) protoSetter.call(el, value);
		else el.value = value;
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
}

afterEach(async () => {
	await unmount();
	currentHref = "http://localhost:3000/review";
	currentVisibility = "visible";
	replacedUrls.length = 0;
});

function makeQuestion(
	id: string,
	topicId: string,
	overrides: Partial<PracticeQuestion> = {},
): PracticeQuestion {
	return {
		id,
		topicId,
		prompt: `题干 ${id}`,
		options: ["选项 A", "选项 B", "选项 C"],
		source: "course",
		hasHint: true,
		...overrides,
	};
}

function makeAttempt(overrides: Partial<GradedAttempt> = {}): GradedAttempt {
	return {
		id: "att-1",
		at: 1700000500000,
		questionId: "q1",
		topicId: "t1",
		choice: 1,
		answer: 0,
		correct: false,
		assistance: "none",
		kind: "review",
		explanation: "原卷解析",
		error: "概念不清",
		...overrides,
	};
}

function makeExam(overrides: Partial<LearningExam> = {}): LearningExam {
	return {
		id: "exam-1",
		courseId: "c1",
		startedAt: 1700000900000,
		questionIds: ["q1"],
		answers: [],
		...overrides,
	};
}

function makeSnapshot(options: {
	questions?: PracticeQuestion[];
	plan?: LearningSnapshot["plan"];
	courseOptions?: ReviewLearningSnapshot["courseOptions"];
} = {}): LearningSnapshot {
	const questions = options.questions ?? [makeQuestion("q1", "t1")];
	return {
		courses: [
			{ id: "c1", title: "微积分基础", goal: "期末复习", minutes: 10, createdAt: 1700000000000 },
			{ id: "c2", title: "线性代数", goal: "概念梳理", minutes: 10, createdAt: 1700000100000 },
		],
		topics: [
			{
				id: "t1",
				courseId: "c1",
				title: "可导与连续",
				stage: "guided",
				attempts: 1,
				independentCorrect: 0,
				activeErrors: 0,
				reason: "到期巩固",
				prerequisites: [],
			},
			{
				id: "t2",
				courseId: "c1",
				title: "链式法则",
				stage: "exploring",
				attempts: 0,
				independentCorrect: 0,
				activeErrors: 0,
				reason: "待练习",
				prerequisites: [],
			},
			{
				id: "t3",
				courseId: "c2",
				title: "线性无关",
				stage: "new",
				attempts: 0,
				independentCorrect: 0,
				activeErrors: 0,
				reason: "新课",
				prerequisites: [],
			},
		],
		questions,
		mistakes: [],
		plan: options.plan ?? [
			{
				topicId: "t1",
				title: "可导与连续",
				kind: "review",
				reason: "到期巩固",
				minutes: 4,
				questionId: questions[0]?.id,
			},
		],
		minutes: 10,
		date: "2026-12-27",
		stats: {
			masteredToday: 0,
			masteredWeek: 0,
			correctedToday: 0,
			due: 1,
			openErrors: 0,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

describe("暂停题模型过滤契约", () => {
	it("pausedAt 仅在 !== undefined 时视为暂停，0 也属于暂停；课程恢复地址带课程编号", () => {
		assert.equal(isQuestionPaused(undefined), false);
		assert.equal(isQuestionPaused(makeQuestion("q1", "t1")), false);
		assert.equal(isQuestionPaused(makeQuestion("q1", "t1", { pausedAt: 0 })), true);
		assert.equal(isQuestionPaused(makeQuestion("q1", "t1", { pausedAt: 1700000000000 })), true);
		assert.equal(buildCourseRecoveryUrl("c 1"), "/courses?id=c%201");
		assert.equal(buildCourseRecoveryUrl(""), "/courses");
		assert.equal(buildCourseRecoveryUrl(undefined), "/courses");
	});

	it("新考试与课程题库只取可用题，暂停题不进入新试卷", () => {
		const snapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1"),
				makeQuestion("q2", "t1", { pausedAt: 0 }),
				makeQuestion("q3", "t3"),
			],
		});
		assert.deepEqual(getCourseQuestions(snapshot, "c1").map((q) => q.id), ["q1"]);
		assert.deepEqual(
			buildReviewQueue(snapshot, { mode: "exam", courseId: "c1" }).map((item) => item.question?.id),
			["q1"],
		);
		const onlyPaused = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 1700000000000 })],
		});
		assert.deepEqual(getCourseQuestions(onlyPaused, "c1"), []);
		assert.deepEqual(buildReviewQueue(onlyPaused, { mode: "exam", courseId: "c1" }), []);
	});

	it("普通计划排除暂停任务与暂停题，只有暂停题的知识点不误判为无题", () => {
		const paused = makeQuestion("q1", "t1", { pausedAt: 0 });
		const active = makeQuestion("q2", "t2");
		const snapshot = makeSnapshot({
			questions: [paused, active],
			plan: [
				{ topicId: "t1", title: "可导与连续", kind: "repair", reason: "暂停任务", minutes: 4, questionId: "q1" },
				{ topicId: "t2", title: "链式法则", kind: "review", reason: "可用任务", minutes: 4, questionId: "q2" },
			],
		});
		const queue = buildReviewQueue(snapshot, { mode: "review" });
		assert.deepEqual(queue.map((item) => item.question?.id), ["q2"]);
		assert.ok(!queue.some((item) => item.question?.id === "q1"));

		// 无指定题号的任务也不能回退到暂停题。
		const fallbackSnapshot = makeSnapshot({
			questions: [paused, active],
			plan: [
				{ topicId: "t1", title: "可导与连续", kind: "review", reason: "仅暂停题", minutes: 4 },
				{ topicId: "t2", title: "链式法则", kind: "review", reason: "可用题", minutes: 4 },
			],
		});
		const fallbackQueue = buildReviewQueue(fallbackSnapshot, { mode: "review" });
		assert.deepEqual(fallbackQueue.map((item) => item.question?.id), ["q2"]);

		// 只有暂停题的知识点不产出「待生成」占位，真正无题的知识点仍保留原入口。
		const topicOnlyPaused = buildReviewQueue(
			makeSnapshot({ questions: [paused] }),
			{ mode: "review", topicId: "t1" },
		);
		assert.deepEqual(topicOnlyPaused, []);
		const emptyTopicSnapshot = makeSnapshot({ questions: [paused] });
		emptyTopicSnapshot.topics.push({
			id: "t4",
			courseId: "c1",
			title: "无题知识点",
			stage: "new",
			attempts: 0,
			independentCorrect: 0,
			activeErrors: 0,
			reason: "尚无题",
			prerequisites: [],
		});
		const emptyTopicQueue = buildReviewQueue(emptyTopicSnapshot, { mode: "review", topicId: "t4" });
		assert.equal(emptyTopicQueue.length, 1);
		assert.equal(emptyTopicQueue[0]?.question, undefined);
	});

	it("按 topic 过滤暂停题，混合题库仅留可用题；question 直达暂停题不暗中换题", () => {
		const paused = makeQuestion("q1", "t1", { pausedAt: 1700000000000 });
		const active = makeQuestion("q2", "t1");
		const planned = makeQuestion("q3", "t2");
		const snapshot = makeSnapshot({
			questions: [paused, active, planned],
			plan: [
				{ topicId: "t1", title: "可导与连续", kind: "review", reason: "混合", minutes: 4, questionId: "q1" },
				{ topicId: "t2", title: "链式法则", kind: "review", reason: "可用", minutes: 4, questionId: "q3" },
			],
		});
		const topicQueue = buildReviewQueue(snapshot, { mode: "review", topicId: "t1" });
		assert.deepEqual(topicQueue.map((item) => item.question?.id), ["q2"]);
		const directPaused = buildReviewQueue(snapshot, { mode: "review", questionId: "q1" });
		assert.deepEqual(directPaused, [], "指定暂停题不得换成其他计划题");
		const directActive = buildReviewQueue(snapshot, { mode: "review", questionId: "q2" });
		assert.deepEqual(directActive.map((item) => item.question?.id), ["q2", "q3"]);
	});

	it("错题复做以最新快照暂停状态过滤；冻结试卷保留暂停题并照原卷 attempts 计分", () => {
		const stalePausedRecord = {
			itemKey: "redo:q1",
			question: makeQuestion("q1", "t1"),
			attempt: makeAttempt({ questionId: "q1" }),
		};
		const activeRecord = {
			itemKey: "redo:q2",
			question: makeQuestion("q2", "t2"),
			attempt: makeAttempt({ id: "att-2", questionId: "q2", topicId: "t2" }),
		};
		const snapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1", { pausedAt: 0 }),
				makeQuestion("q2", "t2"),
			],
		});
		const redoQueue = buildRedoQueue([stalePausedRecord, activeRecord], snapshot);
		assert.deepEqual(redoQueue.map((item) => item.question?.id), ["q2"]);
		assert.deepEqual(
			buildRedoQueue([stalePausedRecord, activeRecord], makeSnapshot({ questions: [] })),
			[],
			"当前快照没有可用题时不得凭旧记录生成复做队列",
		);

		const frozenSnapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1", { pausedAt: 0 }),
				makeQuestion("q2", "t1"),
			],
		});
		const frozenQueue = buildExamQueue(frozenSnapshot, ["q1", "q2"]);
		assert.deepEqual(frozenQueue.map((item) => item.question?.id), ["q1", "q2"]);
		const attempt = makeAttempt({ id: "att-frozen", questionId: "q1", correct: true, choice: 0 });
		const records = buildExamRecords(frozenQueue, [attempt]);
		assert.deepEqual(records.map((record) => record.question.id), ["q1"]);
	});

	it("空白卷更新题数不把暂停题算作新题，也不伪造新题数量", () => {
		const snapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1"),
				makeQuestion("q2", "t2"),
				makeQuestion("q3", "t2", { pausedAt: 1700000000000 }),
			],
		});
		const exam = makeExam({ questionIds: ["q1"] });
		assert.equal(countPendingExamQuestions(snapshot, exam), 1);
		const onlyPausedNew = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1"),
				makeQuestion("q3", "t2", { pausedAt: 0 }),
			],
		});
		assert.equal(countPendingExamQuestions(onlyPausedNew, exam), 0);
		assert.equal(countPendingExamQuestions(snapshot, { ...exam, submittedAt: 1 }), 0);
	});
});

describe("暂停命令 API 契约", () => {
	it("setQuestionPaused 复用 POST /api/huoran/learning，只接受严格匹配的 questionId 与 paused", async () => {
		const requests: Array<{ url: string; method?: string; body: unknown }> = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const body = JSON.parse(String(init?.body ?? "{}")) as { questionId: string; paused: boolean };
			requests.push({ url: String(input), method: init?.method, body });
			return Response.json({ questionId: body.questionId, paused: body.paused });
		};
		assert.deepEqual(await setQuestionPaused("q1", true, fetchMock), { questionId: "q1", paused: true });
		assert.deepEqual(await setQuestionPaused("q1", false, fetchMock), { questionId: "q1", paused: false });
		assert.deepEqual(requests, [
			{
				url: "/api/huoran/learning",
				method: "POST",
				body: { action: "pause-question", questionId: "q1", paused: true },
			},
			{
				url: "/api/huoran/learning",
				method: "POST",
				body: { action: "pause-question", questionId: "q1", paused: false },
			},
		]);

		const malformed: unknown[] = [
			{ questionId: "q1", paused: false },
			{ questionId: "q2", paused: true },
			{ questionId: "q1" },
			{ questionId: "q1", paused: "yes" },
			{ questionId: "q1", paused: true, extra: 1 },
			null,
			[],
		];
		for (const payload of malformed) {
			await assert.rejects(
				() => setQuestionPaused("q1", true, async () => Response.json(payload)),
				(error: unknown) => {
					assert.ok(error instanceof LearningApiError);
					assert.equal(error.status, 502);
					assert.match(error.message, /暂停状态返回格式异常/);
					return true;
				},
			);
		}
	});

	it("setQuestionPaused 保留已知友好报错，不泄漏原始响应与网络异常原文", async () => {
		await assert.rejects(
			() => setQuestionPaused("q1", false, async () =>
				Response.json({ error: "这道题不存在。", code: "question_missing" }, { status: 404 })),
			(error: unknown) => {
				assert.ok(error instanceof LearningApiError);
				assert.equal(error.status, 404);
				assert.equal(error.code, "question_missing");
				assert.equal(error.message, "这道题不存在。");
				return true;
			},
		);
		await assert.rejects(
			() => setQuestionPaused("q1", true, async () =>
				Response.json({ error: "服务端暂时不可用" }, { status: 500 })),
			(error: unknown) => {
				assert.ok(error instanceof LearningApiError);
				assert.equal(error.message, "服务端暂时不可用");
				return true;
			},
		);
		await assert.rejects(
			() => setQuestionPaused("q1", false, async () =>
				new Response("RAW_HTML_SECRET", { status: 502 })),
			(error: unknown) => {
				assert.ok(error instanceof LearningApiError);
				assert.equal(error.message, "操作未能完成，请稍后重试。");
				assert.doesNotMatch(error.message, /RAW_HTML_SECRET/);
				return true;
			},
		);
		await assert.rejects(
			() => setQuestionPaused("q1", true, async () =>
				new Response("<html>RAW_JSON_SECRET</html>", { status: 200 })),
			(error: unknown) => {
				assert.ok(error instanceof LearningApiError);
				assert.equal(error.status, 502);
				assert.doesNotMatch(error.message, /RAW_JSON_SECRET|html/i);
				return true;
			},
		);
		for (const [paused, label] of [[true, "暂停"], [false, "恢复"]] as const) {
			await assert.rejects(
				() => setQuestionPaused("q1", paused, async () => {
					throw new TypeError("ECONNREFUSED RAW_NETWORK_SECRET");
				}),
				(error: unknown) => {
					assert.ok(error instanceof LearningApiError);
					assert.match(error.message, new RegExp(`未能${label}这道题`));
					assert.match(error.message, /网络异常/);
					assert.doesNotMatch(error.message, /RAW_NETWORK_SECRET|ECONNREFUSED/);
					return true;
				},
			);
		}
	});
});

describe("复习与考试中的暂停题交互", () => {
	it("指定暂停题直达显示暂停与回课程入口，不启动会话也不退到其它计划题", async () => {
		const commands: TestCommand[] = [];
		const snapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1", { pausedAt: 0 }),
				makeQuestion("q2", "t2"),
			],
			plan: [
				{ topicId: "t1", title: "可导与连续", kind: "review", reason: "暂停题", minutes: 4, questionId: "q1" },
				{ topicId: "t2", title: "链式法则", kind: "review", reason: "可用题", minutes: 4, questionId: "q2" },
			],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />);
		assert.equal(document.querySelector('[data-testid="review-practice-card"]'), null);
		assert.equal(document.querySelector('[data-testid="review-no-question-card"]'), null);
		assert.equal(document.querySelector('[data-testid="review-generate-btn"]'), null);
		const notice = document.querySelector<HTMLElement>('[data-testid="review-paused-notice"]');
		assert.ok(notice, "应显示暂停说明");
		assert.match(notice.textContent ?? "", /暂停/);
		assert.match(notice.textContent ?? "", /课程/);
		assert.match(notice.textContent ?? "", /恢复/);
		assert.doesNotMatch(notice.textContent ?? "", /题干 q2/);
		const link = document.querySelector<HTMLAnchorElement>('[data-testid="review-paused-course-link"]');
		assert.ok(link);
		assert.equal(link.getAttribute("href"), "/courses?id=c1");
		assert.ok(link.className.includes("min-h-11"), "移动端保持 44px 触控高度");
		assert.equal(document.querySelector("aside"), null, "直达暂停题已有主区提示，不再显示重复空队列");
		assert.doesNotMatch(document.body.textContent ?? "", /0\/0|约 10 分钟|执行队列|排期/);
		assert.equal(commands.length, 0, "直达暂停题不得 start 或退到其他题");
	});

	it("按 topic 只有暂停题时不误判空题；混合题库只展示可用题", async () => {
		const commands: TestCommand[] = [];
		let snapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1", { pausedAt: 1700000000000 }),
			],
			plan: [],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ topic: "t1" }} fetchImpl={fetchMock} />);
		assert.ok(document.querySelector('[data-testid="review-paused-notice"]'));
		assert.equal(document.querySelector("aside"), null, "直达全部暂停知识点也不显示重复空队列");
		assert.equal(document.querySelector('[data-testid="review-no-question-card"]'), null);
		assert.equal(document.querySelector('[data-testid="review-generate-btn"]'), null);
		assert.equal(commands.some((cmd) => cmd.action === "start"), false);

		await unmount();
		snapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1", { pausedAt: 1700000000000 }),
				makeQuestion("q2", "t1"),
			],
			plan: [],
		});
		await mount(<ReviewWorkspace initialQuery={{ topic: "t1" }} fetchImpl={fetchMock} />);
		const card = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		assert.ok(card);
		assert.equal(card.getAttribute("data-question-id"), "q2");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /题干 q2/);
		assert.equal(commands.some((cmd) => cmd.action === "start" && cmd.questionId === "q1"), false);
	});

	it("默认安排只有暂停题或全部暂停时提示回课程恢复，不误入空态", async () => {
		const snapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 0 })],
			plan: [{ topicId: "t1", title: "可导与连续", kind: "review", reason: "暂停任务", minutes: 4, questionId: "q1" }],
		});
		const commands: TestCommand[] = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			commands.push(JSON.parse(String(init.body)) as TestCommand);
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ course: "c1" }} fetchImpl={fetchMock} />);
		assert.equal(document.querySelector('[data-testid="review-empty-state"]'), null);
		const notice = document.querySelector<HTMLElement>('[data-testid="review-paused-notice"]');
		assert.ok(notice);
		assert.equal(
			document.querySelector<HTMLAnchorElement>('[data-testid="review-paused-course-link"]')?.getAttribute("href"),
			"/courses?id=c1",
		);
		const aside = document.querySelector("aside");
		assert.ok(aside, "非直达暂停仍保留队列上下文");
		assert.match(aside.textContent ?? "", /暂停/);
		assert.match(aside.textContent ?? "", /复习/);
		assert.doesNotMatch(aside.textContent ?? "", /执行队列|排期/);
		assert.equal(commands.length, 0);
	});

	it("错题复做入口过滤暂停题：全部暂停时不显示死按钮并保留刷新与错题本入口", async () => {
		const commands: TestCommand[] = [];
		let paused = false;
		const snapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [{ topicId: "t1", title: "可导与连续", kind: "review", reason: "到期", minutes: 4, questionId: "q1" }],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				return Response.json(paused
					? {
						...snapshot,
						questions: [makeQuestion("q1", "t1", { pausedAt: 1700000000000 })],
						plan: [],
					}
					: snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") return Response.json({ attempt: makeAttempt({ questionId: "q1" }) });
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		paused = true;
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="practice-continue-btn"]');
		await flush(80);
		const summary = document.querySelector<HTMLElement>('[data-testid="review-round-summary"]');
		assert.ok(summary);
		assert.match(summary.textContent ?? "", /共提交\s*1\s*题/);
		assert.match(summary.textContent ?? "", /正确率\s*0%/);
		const startsBefore = commands.filter((cmd) => cmd.action === "start").length;
		assert.equal(document.querySelector('[data-testid="summary-redo-wrong-btn"]'), null, "没有可复做错题时不显示死按钮");
		assert.ok([...summary.querySelectorAll("button")].some((button) => button.textContent?.includes("刷新最新安排")));
		assert.ok(summary.querySelector('a[href="/mistakes"]'), "仍保留错题本入口");
		assert.equal(commands.filter((cmd) => cmd.action === "start").length, startsBefore);
		assert.equal(document.querySelector('[data-testid="review-practice-card"]'), null);
	});

	it("小结复做入口按实时可用错题更新：混合只算可用题、全部暂停隐藏、恢复后按原记录重做", async () => {
		const source = createControlledNotifySource();
		const commands: TestCommand[] = [];
		let currentSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1"), makeQuestion("q2", "t2")],
			plan: [
				{ topicId: "t1", title: "可导与连续", kind: "review", reason: "到期", minutes: 4, questionId: "q1" },
				{ topicId: "t2", title: "链式法则", kind: "review", reason: "到期", minutes: 4, questionId: "q2" },
			],
		});
		let answerSeq = 0;
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(currentSnapshot);
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				answerSeq += 1;
				const questionId = cmd.sessionId.replace("sess-", "");
				return Response.json({
					attempt: makeAttempt({
						id: `att-live-summary-${answerSeq}`,
						questionId,
						topicId: questionId === "q1" ? "t1" : "t2",
						choice: cmd.choice,
						answer: 0,
						correct: false,
						kind: "review",
						reasoning: cmd.reasoning,
						explanation: "实时小结解析",
					}),
				});
			}
			return Response.json({});
		};
		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ course: "c1" }} fetchImpl={fetchMock} />,
			source,
		);
		await click('[data-testid="practice-option-1"]');
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="practice-continue-btn"]');
		await click('[data-testid="practice-option-1"]');
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="practice-continue-btn"]');
		await flush(80);
		const summary = document.querySelector<HTMLElement>('[data-testid="review-round-summary"]');
		assert.ok(summary);
		assert.match(summary.textContent ?? "", /共提交\s*2\s*题/);
		assert.match(summary.textContent ?? "", /正确率\s*0%/);
		assert.match(document.querySelector('[data-testid="summary-redo-wrong-btn"]')?.textContent ?? "", /重做这 2 道错题/);

		currentSnapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1", { pausedAt: 1700000000000 }),
				makeQuestion("q2", "t2", { pausedAt: 1700000000000 }),
			],
			plan: [],
		});
		await emitLearningChanged(source);
		assert.match(document.querySelector('[data-testid="review-round-summary"]')?.textContent ?? "", /共提交\s*2\s*题/);
		assert.match(document.querySelector('[data-testid="review-round-summary"]')?.textContent ?? "", /正确率\s*0%/);
		assert.equal(document.querySelector('[data-testid="summary-redo-wrong-btn"]'), null, "全部暂停后隐藏复做入口");

		currentSnapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1", { pausedAt: 1700000000000 }),
				makeQuestion("q2", "t2"),
			],
			plan: [],
		});
		await emitLearningChanged(source);
		assert.match(document.querySelector('[data-testid="summary-redo-wrong-btn"]')?.textContent ?? "", /重做这 1 道错题/);
		const startsBefore = commands.filter((cmd) => cmd.action === "start").length;
		await click('[data-testid="summary-redo-wrong-btn"]');
		const newStarts = commands.filter((cmd) => cmd.action === "start").slice(startsBefore);
		assert.deepEqual(newStarts.map((cmd) => (cmd.action === "start" ? cmd.questionId : "")), ["q2"]);
		assert.equal(document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"), "q2");
	});

	it("已开始练习在另一页暂停：刷新保留选项与思路草稿、不标为已提交并阻止继续提交", async () => {
		const commands: TestCommand[] = [];
		let getCount = 0;
		const activeQuestion = makeQuestion("q1", "t1");
		const activeSnapshot = makeSnapshot({
			questions: [activeQuestion],
			plan: [{ topicId: "t1", title: "可导与连续", kind: "review", reason: "到期", minutes: 4, questionId: "q1" }],
		});
		const pausedSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 1700000000000 })],
			plan: [],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(getCount === 1 ? activeSnapshot : pausedSnapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") return Response.json({ attempt: makeAttempt() });
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "跨页暂停前的推导草稿");
		await click('[data-testid="minutes-5"]');

		const card = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		assert.ok(card, "刷新后仍保留当前卡片以保住草稿");
		assert.equal(card.getAttribute("data-question-id"), "q1");
		assert.equal(card.getAttribute("data-locked"), "false");
		assert.equal(card.getAttribute("data-paused"), "true");
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
			"不得清空已选选项",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"跨页暂停前的推导草稿",
			"不得清空思路草稿",
		);
		assert.equal(document.querySelector('[data-testid="practice-feedback"]'), null, "不得误显示为已提交");
		const notice = document.querySelector<HTMLElement>('[data-testid="practice-paused-notice"]');
		assert.ok(notice);
		assert.match(notice.textContent ?? "", /暂停/);
		assert.match(notice.textContent ?? "", /不会记为已提交/);
		const link = document.querySelector<HTMLAnchorElement>('[data-testid="practice-paused-course-link"]');
		assert.ok(link);
		assert.equal(link.getAttribute("href"), "/courses?id=c1");
		assert.ok(link.className.includes("min-h-11"));
		const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]');
		assert.equal(submitBtn?.disabled, true, "暂停态不能继续提交");
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(commands.some((cmd) => cmd.action === "answer"), false);
		assert.equal(
			commands.filter((cmd) => cmd.action === "start").length,
			1,
			"暂停刷新不得重新 start 或提交",
		);
	});

	it("独立练习卡初始为暂停题不自动 start，直接暂停也保留草稿且 44px 回课程入口", async () => {
		const commands: TestCommand[] = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			const cmd = JSON.parse(String(init?.body ?? "{}")) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};
		await mount(
			<ReviewPracticeCard
				question={makeQuestion("q1", "t1", { pausedAt: 0 })}
				topicTitle="可导与连续"
				courseId="c1"
				fetchImpl={fetchMock}
			/>,
		);
		assert.equal(commands.length, 0, "暂停题不应建立新会话");
		assert.ok(document.querySelector('[data-testid="practice-paused-notice"]'));
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.disabled,
			true,
		);
		assert.ok(
			document.querySelector<HTMLAnchorElement>('[data-testid="practice-paused-course-link"]')?.className
				.includes("min-h-11"),
		);

		await unmount();
		await mount(
			<ReviewPracticeCard
				question={makeQuestion("q1", "t1")}
				topicTitle="可导与连续"
				courseId="c1"
				fetchImpl={fetchMock}
			/>,
		);
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "保留中的草稿");
		await rerender(
			<ReviewPracticeCard
				question={makeQuestion("q1", "t1")}
				topicTitle="可导与连续"
				courseId="c1"
				paused={true}
				fetchImpl={fetchMock}
			/>,
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"保留中的草稿",
		);
		assert.equal(document.querySelector('[data-testid="practice-feedback"]'), null);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"false",
		);
	});
});

describe("模拟考试中的暂停题与冻结试卷", () => {
	it("空白冻结卷新增题提示不计暂停题，不伪造新题数量", async () => {
		const snapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1"),
				makeQuestion("q2", "t2"),
				makeQuestion("q3", "t2", { pausedAt: 1700000000000 }),
			],
		});
		const commands: TestCommand[] = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam: makeExam({ questionIds: ["q1"] }) });
			throw new Error(`意外命令：${cmd.action}`);
		};
		await mount(
			<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />,
		);
		const notice = document.querySelector<HTMLElement>('[data-testid="exam-refresh-notice"]');
		assert.ok(notice);
		assert.match(notice.textContent ?? "", /题库新增\s*1\s*道题/);
		assert.doesNotMatch(notice.textContent ?? "", /题库新增\s*2\s*道题/);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 1);
	});

	it("只有暂停题时开考失败仍可访问历次成绩并打开暂停题报告，标明只计原卷成绩", async () => {
		const snapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 0 })],
			plan: [],
		});
		const commands: TestCommand[] = [];
		const submittedExam = makeExam({
			id: "hist-1",
			questionIds: ["q1"],
			answers: [{ questionId: "q1", choice: 0 }],
			submittedAt: 1700000999000,
			attempts: [makeAttempt({
				id: "att-hist",
				questionId: "q1",
				choice: 0,
				answer: 0,
				correct: true,
				explanation: "原卷历史解析",
			})],
		});
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/learning/exams")) {
					return Response.json({
						exams: [{
							id: "hist-1",
							courseId: "c1",
							startedAt: 1,
							submittedAt: 2,
							total: 1,
							answered: 1,
							correct: 0,
						}],
						nextOffset: null,
					});
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") {
				return Response.json({ error: "这门课程没有可用题目，无法开始模拟考试。" }, { status: 400 });
			}
			if (cmd.action === "exam-get") {
				assert.equal(cmd.examId, "hist-1");
				return Response.json({ exam: submittedExam });
			}
			throw new Error(`意外命令：${cmd.action}`);
		};
		setWindowUrl("/review?mode=exam&course=c1");
		await mount(
			<ReviewWorkspace
				initialQuery={{ mode: "exam", course: "c1" }}
				fetchImpl={fetchMock}
			/>,
		);
		assert.ok(document.querySelector('[data-testid="exam-load-error"]'));
		const pausedNotice = document.querySelector<HTMLElement>('[data-testid="exam-paused-notice"]');
		assert.ok(pausedNotice);
		assert.match(pausedNotice.textContent ?? "", /暂停/);
		assert.equal(
			document.querySelector<HTMLAnchorElement>('[data-testid="exam-paused-course-link"]')?.getAttribute("href"),
			"/courses?id=c1",
		);
		const historyToggle = document.querySelector<HTMLButtonElement>('[data-testid="exam-history-toggle"]');
		assert.ok(historyToggle, "全部暂停时仍应可打开历次成绩");
		await click('[data-testid="exam-history-toggle"]');
		assert.ok(document.querySelector('[data-testid="exam-history-item-hist-1"]'));
		await click('[data-testid="exam-history-item-hist-1"]');
		const report = document.querySelector<HTMLElement>('[data-testid="exam-report-panel"]');
		assert.ok(report, "历史报告仍可打开");
		assert.match(report.textContent ?? "", /共 1 题 · 已答 1 题 · 答对 1 题 · 正确率 100%/);
		assert.match(report.textContent ?? "", /原卷历史解析/);
		const pausedNote = document.querySelector<HTMLElement>('[data-testid="exam-report-paused-note"]');
		assert.ok(pausedNote);
		assert.match(pausedNote.textContent ?? "", /均已暂停|全部/);
		assert.match(pausedNote.textContent ?? "", /只计原卷成绩/);
		const itemTag = document.querySelector<HTMLElement>('[data-testid="exam-report-item-paused-0"]');
		assert.ok(itemTag);
		assert.match(itemTag.textContent ?? "", /已暂停/);
		assert.match(itemTag.textContent ?? "", /只计原卷成绩/);
	});

	it("冻结未交卷试卷仅有暂停题仍可继续作答交卷，报告标明暂停题只计原卷成绩", async () => {
		const snapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 1700000000000 })],
			plan: [],
		});
		const commands: TestCommand[] = [];
		let exam = makeExam({ id: "exam-frozen", questionIds: ["q1"] });
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam });
			if (cmd.action === "exam-save") {
				exam = { ...exam, answers: [{ questionId: "q1", choice: 0, reasoning: cmd.reasoning }] };
				return Response.json({ exam });
			}
			if (cmd.action === "exam-submit") {
				exam = {
					...exam,
					submittedAt: 1700001000000,
					attempts: [makeAttempt({
						id: "att-frozen",
						questionId: "q1",
						choice: 0,
						answer: 0,
						correct: true,
						explanation: "冻结原卷解析",
					})],
				};
				return Response.json({ exam });
			}
			throw new Error(`意外命令：${cmd.action}`);
		};
		setWindowUrl("/review?mode=exam&course=c1");
		await mount(
			<ReviewWorkspace
				initialQuery={{ mode: "exam", course: "c1" }}
				fetchImpl={fetchMock}
			/>,
		);
		const card = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		assert.ok(card, "冻结试卷里的暂停题仍按原卷展示");
		assert.equal(card.getAttribute("data-question-id"), "q1");
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "原卷作答思路");
		await click('[data-testid="practice-submit-btn"]');
		assert.ok(document.querySelector('[data-testid="exam-locked-notice"]'));
		await click('[data-testid="exam-finish-btn"]');
		const report = document.querySelector<HTMLElement>('[data-testid="exam-report-panel"]');
		assert.ok(report);
		assert.match(report.textContent ?? "", /冻结原卷解析/);
		assert.ok(document.querySelector('[data-testid="exam-report-paused-note"]'));
		assert.ok(document.querySelector('[data-testid="exam-report-item-paused-0"]'));
	});

	it("重载已交卷暂停题报告只读恢复、不重新开考，并标明暂停题只计原卷成绩", async () => {
		const snapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 0 })],
			plan: [],
		});
		const commands: TestCommand[] = [];
		const submittedExam = makeExam({
			id: "hist-reload",
			questionIds: ["q1"],
			answers: [{ questionId: "q1", choice: 0 }],
			submittedAt: 1700001000000,
			attempts: [makeAttempt({
				id: "att-reload",
				questionId: "q1",
				choice: 0,
				answer: 0,
				correct: true,
			})],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") {
				assert.equal(cmd.examId, "hist-reload");
				assert.equal(cmd.openReport, true);
				return Response.json({ exam: submittedExam });
			}
			throw new Error(`重载报告不得调用：${cmd.action}`);
		};
		setWindowUrl("/review?mode=exam&course=c1&exam=hist-reload");
		await mount(
			<ReviewWorkspace
				initialQuery={{ mode: "exam", course: "c1", exam: "hist-reload" }}
				fetchImpl={fetchMock}
			/>,
		);
		assert.ok(document.querySelector('[data-testid="exam-report-panel"]'));
		assert.equal(commands.length, 1);
		assert.equal(commands[0]?.action, "exam-get");
		assert.ok(document.querySelector('[data-testid="exam-report-paused-note"]'));
		assert.ok(document.querySelector('[data-testid="exam-report-item-paused-0"]'));
	});

	it("已交卷旧卷错题已暂停：保留原卷成绩与作答，隐藏错题复做并禁止无效重开新卷", async () => {
		const snapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 0 })],
			plan: [],
		});
		const commands: TestCommand[] = [];
		const submittedExam = makeExam({
			id: "hist-wrong-paused",
			questionIds: ["q1"],
			answers: [{ questionId: "q1", choice: 1, reasoning: "原卷思路" }],
			submittedAt: 1700001000000,
			attempts: [makeAttempt({
				id: "att-wrong-paused",
				questionId: "q1",
				choice: 1,
				answer: 0,
				correct: false,
				reasoning: "原卷思路",
				explanation: "原卷错题解析",
				error: "概念混淆",
			})],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") return Response.json({ exam: submittedExam });
			if (cmd.action === "exam-start") {
				return Response.json({ error: "这门课程的题目都已暂停，恢复后才能开始模拟考试。" }, { status: 409 });
			}
			throw new Error(`意外命令：${cmd.action}`);
		};
		setWindowUrl("/review?mode=exam&course=c1&exam=hist-wrong-paused");
		await mount(
			<ReviewWorkspace
				initialQuery={{ mode: "exam", course: "c1", exam: "hist-wrong-paused" }}
				fetchImpl={fetchMock}
			/>,
		);
		const report = document.querySelector<HTMLElement>('[data-testid="exam-report-panel"]');
		assert.ok(report, "旧卷暂停时仍可只读恢复查看");
		assert.match(report.textContent ?? "", /共 1 题 · 已答 1 题 · 答对 0 题 · 正确率 0%/);
		assert.match(report.textContent ?? "", /第 1 题/);
		assert.match(report.textContent ?? "", /选项 B/);
		assert.match(report.textContent ?? "", /原卷思路/);
		assert.match(report.textContent ?? "", /原卷错题解析/);
		assert.match(report.textContent ?? "", /概念混淆/);
		const pausedNote = document.querySelector<HTMLElement>('[data-testid="exam-report-paused-note"]');
		assert.ok(pausedNote);
		assert.match(pausedNote.textContent ?? "", /本卷 1 道题均已暂停/);
		assert.match(pausedNote.textContent ?? "", /只计原卷成绩/);
		assert.match(pausedNote.textContent ?? "", /重新开考/);
		assert.doesNotMatch(report.textContent ?? "", /后续安排|执行队列|排期/);
		assert.ok(document.querySelector('[data-testid="exam-report-item-paused-0"]'));
		assert.equal(document.querySelector('[data-testid="exam-redo-wrong-btn"]'), null, "无可复做错题时不出现死按钮");
		assert.ok(report.querySelector('a[href="/mistakes"]'), "仍保留错题本入口");
		const retake = document.querySelector<HTMLButtonElement>('[data-testid="exam-retake-btn"]');
		assert.ok(retake);
		assert.equal(retake.disabled, true, "原卷全部暂停时禁止无效重开新卷");
		await click('[data-testid="exam-retake-btn"]');
		await flush();
		assert.equal(commands.some((cmd) => cmd.action === "exam-start"), false, "不得发起无效开新卷请求");
		assert.equal(commands.filter((cmd) => cmd.action === "exam-get").length, 1);
	});

	it("混合错题按当前快照可用题计数与复做：原卷错误数不变，只复做未暂停题", async () => {
		const snapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1", { pausedAt: 1700000000000 }),
				makeQuestion("q2", "t2"),
			],
			plan: [],
		});
		const commands: TestCommand[] = [];
		const submittedExam = makeExam({
			id: "hist-mixed",
			questionIds: ["q1", "q2"],
			answers: [
				{ questionId: "q1", choice: 1 },
				{ questionId: "q2", choice: 1 },
			],
			submittedAt: 1700001000000,
			attempts: [
				makeAttempt({
					id: "att-mixed-1",
					questionId: "q1",
					topicId: "t1",
					choice: 1,
					answer: 0,
					correct: false,
					explanation: "暂停题解析",
				}),
				makeAttempt({
					id: "att-mixed-2",
					questionId: "q2",
					topicId: "t2",
					choice: 1,
					answer: 0,
					correct: false,
					explanation: "可用题解析",
				}),
			],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") return Response.json({ exam: submittedExam });
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			throw new Error(`意外命令：${cmd.action}`);
		};
		setWindowUrl("/review?mode=exam&course=c1&exam=hist-mixed");
		await mount(
			<ReviewWorkspace
				initialQuery={{ mode: "exam", course: "c1", exam: "hist-mixed" }}
				fetchImpl={fetchMock}
			/>,
		);
		const report = document.querySelector<HTMLElement>('[data-testid="exam-report-panel"]');
		assert.ok(report);
		assert.match(report.textContent ?? "", /共 2 题 · 已答 2 题 · 答对 0 题 · 正确率 0%/);
		assert.ok(document.querySelector('[data-testid="exam-report-item-paused-0"]'));
		assert.equal(document.querySelector('[data-testid="exam-report-item-paused-1"]'), null);
		const pausedNote = document.querySelector<HTMLElement>('[data-testid="exam-report-paused-note"]');
		assert.ok(pausedNote);
		assert.match(pausedNote.textContent ?? "", /本卷含 1 道已暂停题目/);
		assert.match(pausedNote.textContent ?? "", /只计原卷成绩/);
		assert.match(document.querySelector('[data-testid="exam-redo-wrong-btn"]')?.textContent ?? "", /错题复做（1）/);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="exam-retake-btn"]')?.disabled, false);
		await click('[data-testid="exam-redo-wrong-btn"]');
		const starts = commands.filter((cmd) => cmd.action === "start");
		assert.deepEqual(starts.map((cmd) => (cmd.action === "start" ? cmd.questionId : "")), ["q2"]);
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q2",
		);
	});

	it("已交卷报告实时同步跨窗口暂停与恢复：成绩与作答不变，复做按钮和暂停标记跟随当前快照", async () => {
		const source = createControlledNotifySource();
		const commands: TestCommand[] = [];
		let phase: "active" | "paused" | "resumed" = "active";
		const activeSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [],
		});
		const pausedSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 1700000000000 })],
			plan: [],
		});
		const submittedExam = makeExam({
			id: "hist-live-pause",
			questionIds: ["q1"],
			answers: [{ questionId: "q1", choice: 1, reasoning: "原卷思路" }],
			submittedAt: 1700001000000,
			attempts: [makeAttempt({
				id: "att-live-pause",
				questionId: "q1",
				choice: 1,
				answer: 0,
				correct: false,
				reasoning: "原卷思路",
				explanation: "实时报告原卷解析",
			})],
		});
		let getCount = 0;
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(phase === "paused" ? pausedSnapshot : activeSnapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") return Response.json({ exam: submittedExam });
			throw new Error(`意外命令：${cmd.action}`);
		};
		setWindowUrl("/review?mode=exam&course=c1&exam=hist-live-pause");
		await mountWithLiveSource(
			<ReviewWorkspace
				initialQuery={{ mode: "exam", course: "c1", exam: "hist-live-pause" }}
				fetchImpl={fetchMock}
			/>,
			source,
		);
		const assertOriginalScore = () => {
			const report = document.querySelector<HTMLElement>('[data-testid="exam-report-panel"]');
			assert.ok(report);
			assert.match(report.textContent ?? "", /共 1 题 · 已答 1 题 · 答对 0 题 · 正确率 0%/);
			assert.match(report.textContent ?? "", /选项 B/);
			assert.match(report.textContent ?? "", /原卷思路/);
			assert.match(report.textContent ?? "", /实时报告原卷解析/);
		};
		assertOriginalScore();
		assert.match(document.querySelector('[data-testid="exam-redo-wrong-btn"]')?.textContent ?? "", /错题复做（1）/);
		assert.equal(document.querySelector('[data-testid="exam-report-item-paused-0"]'), null);

		phase = "paused";
		await emitLearningChanged(source);
		assert.equal(getCount, 2);
		assertOriginalScore();
		assert.equal(document.querySelector('[data-testid="exam-redo-wrong-btn"]'), null);
		assert.ok(document.querySelector('[data-testid="exam-report-item-paused-0"]'));
		assert.match(document.querySelector('[data-testid="exam-report-paused-note"]')?.textContent ?? "", /只计原卷成绩/);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="exam-retake-btn"]')?.disabled, true);

		phase = "resumed";
		await emitLearningChanged(source);
		assert.equal(getCount, 3);
		assertOriginalScore();
		assert.match(document.querySelector('[data-testid="exam-redo-wrong-btn"]')?.textContent ?? "", /错题复做（1）/);
		assert.equal(document.querySelector('[data-testid="exam-report-item-paused-0"]'), null);
		assert.equal(document.querySelector('[data-testid="exam-report-paused-note"]'), null);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="exam-retake-btn"]')?.disabled, false);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-get").length, 1);
		assert.equal(commands.some((cmd) => cmd.action === "exam-start"), false);
	});
});

function makeTrulyEmptySnapshot(): LearningSnapshot {
	return {
		courses: [],
		topics: [],
		questions: [],
		mistakes: [],
		plan: [],
		minutes: 10,
		date: "2026-12-27",
		stats: {
			masteredToday: 0,
			masteredWeek: 0,
			correctedToday: 0,
			due: 0,
			openErrors: 0,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

describe("ReviewWorkspace 复习页真实 learning-changed 通知流", () => {
	it("另一页暂停当前题后静默保留选择与思路、阻止提交；恢复后可用原草稿继续提交且不重建轮次", async () => {
		const source = createControlledNotifySource();
		const commands: TestCommand[] = [];
		let phase: "active" | "paused" | "resumed" = "active";
		let getCount = 0;
		const activeSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [{
				topicId: "t1",
				title: "可导与连续",
				kind: "review",
				reason: "到期巩固",
				minutes: 4,
				questionId: "q1",
			}],
		});
		const pausedSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 1700000000000 })],
			plan: [],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(
					phase === "paused" ? pausedSnapshot : activeSnapshot,
				);
			}
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				return Response.json({
					attempt: makeAttempt({
						id: "att-live-pause",
						questionId: "q1",
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: cmd.choice === 0,
						kind: "review",
						reasoning: cmd.reasoning,
						explanation: "恢复后提交的原解析",
					}),
				});
			}
			return Response.json({});
		};

		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />,
			source,
		);
		assert.equal(getCount, 1);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 1);
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "暂停前保留的思路草稿");
		assert.equal(commands.filter((cmd) => cmd.action === "start").length, 1);

		phase = "paused";
		await emitLearningChanged(source);
		assert.equal(getCount, 2, "真实 learning-changed 应触发一次安静后台快照读取");
		const pausedCard = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		assert.ok(pausedCard, "暂停刷新不得卸载当前冻结卡片");
		assert.equal(pausedCard.getAttribute("data-question-id"), "q1");
		assert.equal(pausedCard.getAttribute("data-paused"), "true");
		assert.equal(pausedCard.getAttribute("data-locked"), "false");
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
			"暂停后必须保留学生已选选项",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"暂停前保留的思路草稿",
			"暂停后必须保留学生思路草稿",
		);
		assert.equal(document.querySelector('[data-testid="practice-feedback"]'), null, "暂停不得伪装为已提交");
		const pausedNotice = document.querySelector<HTMLElement>('[data-testid="practice-paused-notice"]');
		assert.ok(pausedNotice);
		assert.match(pausedNotice.textContent ?? "", /暂停/);
		assert.match(pausedNotice.textContent ?? "", /保留/);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.disabled,
			true,
			"暂停期间不得继续提交",
		);
		assert.doesNotMatch(document.body.textContent ?? "", /正在读取今日安排/, "静默刷新不得显示加载态");
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 1, "冻结本轮队列不得重建");
		assert.equal(commands.filter((cmd) => cmd.action === "start").length, 1, "暂停刷新不得重新 start");
		assert.equal(commands.filter((cmd) => cmd.action === "answer").length, 0);
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(commands.filter((cmd) => cmd.action === "answer").length, 0);

		phase = "resumed";
		await emitLearningChanged(source);
		assert.equal(getCount, 3, "恢复通知同样只静默刷新快照");
		const resumedCard = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		assert.ok(resumedCard);
		assert.equal(resumedCard.getAttribute("data-paused"), "false");
		assert.equal(document.querySelector('[data-testid="practice-paused-notice"]'), null);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"暂停前保留的思路草稿",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.disabled,
			false,
			"恢复后应允许继续提交原草稿",
		);
		assert.doesNotMatch(document.body.textContent ?? "", /正在读取今日安排/);

		await click('[data-testid="practice-submit-btn"]');
		const answers = commands.filter(
			(cmd): cmd is Extract<LearningCommand, { action: "answer" }> => cmd.action === "answer",
		);
		assert.equal(answers.length, 1, "恢复后原草稿应只提交一次");
		assert.equal(answers[0]?.choice, 1);
		assert.equal(answers[0]?.reasoning, "暂停前保留的思路草稿");
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /这题答错了/);
		assert.equal(commands.filter((cmd) => cmd.action === "start").length, 1);
	});

	it("旧链接直达暂停题明确提示不会换成其他题，实时通知刷新后仍不跳到其他题", async () => {
		const source = createControlledNotifySource();
		const commands: TestCommand[] = [];
		let getCount = 0;
		const snapshot = makeSnapshot({
			questions: [
				makeQuestion("q1", "t1", { pausedAt: 0 }),
				makeQuestion("q2", "t2"),
			],
			plan: [{
				topicId: "t2",
				title: "链式法则",
				kind: "review",
				reason: "其他可练题",
				minutes: 4,
				questionId: "q2",
			}],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(snapshot);
			}
			commands.push(JSON.parse(String(init.body)) as TestCommand);
			return Response.json({});
		};

		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />,
			source,
		);
		const assertPausedLink = () => {
			const notice = document.querySelector<HTMLElement>('[data-testid="review-paused-notice"]');
			assert.ok(notice);
			assert.match(notice.textContent ?? "", /不会自动换成其他题目/);
			assert.equal(document.querySelector('[data-testid="review-practice-card"]'), null);
			assert.doesNotMatch(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /题干 q2/);
			assert.equal(
				document.querySelector<HTMLAnchorElement>('[data-testid="review-paused-course-link"]')?.getAttribute("href"),
				"/courses?id=c1",
			);
			assert.equal(commands.length, 0, "指定暂停题不得启动或退到其它题");
		};
		assertPausedLink();
		assert.equal(getCount, 1);

		await emitLearningChanged(source);
		assert.equal(getCount, 2);
		assertPausedLink();
	});

	it("前台请求在途时延后后台刷新，结束后按最新时长补刷一次且不显示加载态", async () => {
		const source = createControlledNotifySource();
		const getUrls: string[] = [];
		let heldForeground: ReturnType<typeof createDeferred<Response>> | null = null;
		const snapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [{
				topicId: "t1",
				title: "可导与连续",
				kind: "review",
				reason: "到期巩固",
				minutes: 4,
				questionId: "q1",
			}],
		});
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				getUrls.push(String(input));
				if (getUrls.length === 2 && heldForeground) return heldForeground.promise;
				return Response.json(snapshot);
			}
			return Response.json({});
		};

		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />,
			source,
		);
		assert.equal(getUrls.length, 1);
		heldForeground = createDeferred<Response>();
		await click('[data-testid="minutes-5"]');
		assert.equal(getUrls.length, 2, "切换时长应立即发起前台快照请求");

		await emitLearningChanged(source);
		assert.equal(getUrls.length, 2, "前台请求在途时后台刷新必须延后，不得并发抢占");
		assert.doesNotMatch(document.body.textContent ?? "", /正在读取今日安排/);

		await act(async () => {
			heldForeground!.resolve(Response.json(snapshot));
		});
		await flush(90);
		assert.equal(getUrls.length, 3, "前台落定后应自动补刷一次被延后的通知");
		for (const url of getUrls.slice(1)) {
			const params = new URL(url, "http://localhost").searchParams;
			assert.equal(params.get("minutes"), "5");
			assert.equal(params.get("view"), "review");
		}
		assert.equal(document.querySelector('[data-testid="minutes-5"]')?.getAttribute("aria-pressed"), "true");
		assert.doesNotMatch(document.body.textContent ?? "", /正在读取今日安排/);
	});

	it("后台慢刷新不抢占前台切时长，迟到响应作废且不覆盖新快照", async () => {
		const source = createControlledNotifySource();
		const getUrls: string[] = [];
		const heldBackground = createDeferred<Response>();
		const activeSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [{
				topicId: "t1",
				title: "可导与连续",
				kind: "review",
				reason: "到期巩固",
				minutes: 4,
				questionId: "q1",
			}],
		});
		const stalePausedSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1", { pausedAt: 1700000000000 })],
			plan: [],
		});
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				getUrls.push(String(input));
				if (getUrls.length === 2) return heldBackground.promise;
				return Response.json(activeSnapshot);
			}
			return Response.json({});
		};

		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />,
			source,
		);
		assert.equal(getUrls.length, 1);
		await act(async () => {
			source.push("learning-changed", {});
		});
		await flush(90);
		assert.equal(getUrls.length, 2, "后台通知刷新已发起并在途");

		await click('[data-testid="minutes-5"]');
		assert.equal(getUrls.length, 3, "前台切时长不得等待后台慢请求");
		assert.match(getUrls[2] ?? "", /minutes=5/);
		assert.equal(document.querySelector('[data-testid="minutes-5"]')?.getAttribute("aria-pressed"), "true");

		await act(async () => {
			heldBackground.resolve(Response.json(stalePausedSnapshot));
		});
		await flush(80);
		assert.equal(getUrls.length, 3, "被前台作废的后台响应不得再触发请求");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-paused"),
			"false",
			"迟到的旧暂停快照不得覆盖前台新结果",
		);
		assert.equal(document.querySelector('[data-testid="practice-paused-notice"]'), null);
	});

	it("作答后的自身快照刷新与 SSE 串行合并，不并发抢序号且保留反馈与草稿", async () => {
		const source = createControlledNotifySource();
		const commands: TestCommand[] = [];
		let getCount = 0;
		let activeGets = 0;
		let maxConcurrentGets = 0;
		const heldAnswerRefresh = createDeferred<Response>();
		const base = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [{
				topicId: "t1",
				title: "可导与连续",
				kind: "review",
				reason: "到期巩固",
				minutes: 4,
				questionId: "q1",
			}],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				activeGets += 1;
				maxConcurrentGets = Math.max(maxConcurrentGets, activeGets);
				try {
					if (getCount === 2) return await heldAnswerRefresh.promise;
					return Response.json(base);
				} finally {
					activeGets -= 1;
				}
			}
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				return Response.json({
					attempt: makeAttempt({
						id: "att-answer-refresh",
						questionId: "q1",
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: true,
						kind: "review",
						reasoning: cmd.reasoning,
						explanation: "作答后的反馈保留",
					}),
				});
			}
			return Response.json({});
		};

		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />,
			source,
		);
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "作答保留的推导");
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(getCount, 2, "作答后自身快照刷新已发起");
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /回答正确/);

		await emitLearningChanged(source);
		assert.equal(getCount, 2, "在途刷新期间收到 SSE 不得并发发起第二个快照请求");
		assert.equal(maxConcurrentGets, 1);

		await act(async () => {
			heldAnswerRefresh.resolve(Response.json(base));
		});
		await flush(90);
		assert.equal(getCount, 3, "在途刷新结束后应串行补刷一次合并的 SSE");
		assert.equal(maxConcurrentGets, 1, "作答刷新与 SSE 补刷全程不得并发");
		assert.equal(commands.filter((cmd) => cmd.action === "answer").length, 1);
		assert.equal(commands.filter((cmd) => cmd.action === "start").length, 1);
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /回答正确/);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"作答保留的推导",
		);
		assert.doesNotMatch(document.body.textContent ?? "", /正在读取今日安排/);
	});

	it("生成题请求在途时延后后台刷新，生成后的自身快照刷新先落定再补刷 SSE", async () => {
		const source = createControlledNotifySource();
		const commands: TestCommand[] = [];
		const getUrls: string[] = [];
		const heldGenerate = createDeferred<Response>();
		const generatedQuestion = makeQuestion("q-gen", "t4", { prompt: "新生成的变式题" });
		const initialSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [],
		});
		initialSnapshot.topics.push({
			id: "t4",
			courseId: "c1",
			title: "无题知识点",
			stage: "new",
			attempts: 0,
			independentCorrect: 0,
			activeErrors: 0,
			reason: "尚无题",
			prerequisites: [],
		});
		const generatedSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1"), generatedQuestion],
			plan: [],
		});
		generatedSnapshot.topics.push(...initialSnapshot.topics.slice(-1));
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				getUrls.push(String(input));
				return Response.json(getUrls.length === 1 ? initialSnapshot : generatedSnapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "generate") return heldGenerate.promise;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};

		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />,
			source,
		);
		assert.equal(getUrls.length, 1);
		assert.ok(document.querySelector('[data-testid="review-generate-btn"]'));
		await click('[data-testid="review-generate-btn"]');
		assert.equal(commands.filter((cmd) => cmd.action === "generate").length, 1);

		await emitLearningChanged(source);
		assert.equal(getUrls.length, 1, "生成命令在途时不得并发抢占后台快照请求");

		await act(async () => {
			heldGenerate.resolve(Response.json({ questionId: "q-gen" }));
		});
		await flush(120);
		assert.ok(getUrls.length >= 2);
		const generatedGet = new URL(getUrls[1]!, "http://localhost");
		assert.equal(generatedGet.searchParams.get("view"), "review");
		assert.equal(generatedGet.searchParams.get("minutes"), "10");
		const card = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		assert.ok(card);
		assert.equal(card.getAttribute("data-question-id"), "q-gen");
		assert.match(card.textContent ?? "", /新生成的变式题/);
		const starts = commands.filter((cmd) => cmd.action === "start");
		assert.equal(starts.length, 1);
		assert.equal(starts[0]?.questionId, "q-gen");
		assert.equal(commands.filter((cmd) => cmd.action === "generate").length, 1);
		assert.doesNotMatch(document.body.textContent ?? "", /正在读取今日安排/);
	});

	it("考试中后台快照变空仍保留未交试卷、选项与思路草稿，不重复开考", async () => {
		const source = createControlledNotifySource();
		const commands: TestCommand[] = [];
		let phase: "active" | "empty" = "active";
		let getCount = 0;
		const exam = makeExam({ id: "exam-live-preserve", courseId: "c1", questionIds: ["q1"] });
		const activeSnapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(phase === "empty" ? makeTrulyEmptySnapshot() : activeSnapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam });
			if (cmd.action === "exam-save") return Response.json({ exam });
			throw new Error(`考试后台快照测试意外命令：${cmd.action}`);
		};

		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />,
			source,
		);
		await flush(20);
		assert.equal(getCount, 1);
		const card = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		assert.ok(card);
		assert.equal(card.getAttribute("data-question-id"), "q1");
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "未交试卷原草稿");
		assert.equal(commands.filter((cmd) => cmd.action === "exam-start").length, 1);

		phase = "empty";
		await emitLearningChanged(source);
		assert.equal(getCount, 2, "考试页收到通知同样只静默刷新快照");
		assert.equal(document.querySelector('[data-testid="review-empty-state"]'), null, "未交试卷不得因快照变空被清掉");
		const preserved = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		assert.ok(preserved, "未交试卷卡片必须保留");
		assert.equal(preserved.getAttribute("data-question-id"), "q1");
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"未交试卷原草稿",
		);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-start").length, 1, "后台刷新不得重新开考");
		assert.equal(commands.some((cmd) => cmd.action === "answer" || cmd.action === "start"), false);
		assert.doesNotMatch(document.body.textContent ?? "", /正在读取今日安排/);
	});

	it("首屏加载在途时跳过建连重同步、暂存真实通知并在首屏落定后补刷一次", async () => {
		const source = createControlledNotifySource();
		let getCount = 0;
		const initialResponse = createDeferred<Response>();
		const snapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [{
				topicId: "t1",
				title: "可导与连续",
				kind: "review",
				reason: "到期巩固",
				minutes: 4,
				questionId: "q1",
			}],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				if (getCount === 1) return initialResponse.promise;
				return Response.json(snapshot);
			}
			return Response.json({});
		};

		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />,
			source,
		);
		assert.equal(getCount, 1);
		await act(async () => {
			source.open();
		});
		await flush(40);
		assert.equal(getCount, 1, "首屏加载在途时冷启动 onopen 不得重复请求");

		await emitLearningChanged(source);
		assert.equal(getCount, 1, "首屏加载在途时真实通知应暂存而不并发请求");
		assert.doesNotMatch(document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "", /题干 q1/);

		await act(async () => {
			initialResponse.resolve(Response.json(snapshot));
		});
		await flush(100);
		assert.equal(getCount, 2, "首屏落定后应按暂存通知补刷一次");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /题干 q1/);
	});

	it("隐藏期间不请求、恢复可见补刷一次、静置不轮询且卸载后不再响应通知", async () => {
		const source = createControlledNotifySource();
		let getCount = 0;
		const snapshot = makeSnapshot({
			questions: [makeQuestion("q1", "t1")],
			plan: [{
				topicId: "t1",
				title: "可导与连续",
				kind: "review",
				reason: "到期巩固",
				minutes: 4,
				questionId: "q1",
			}],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(snapshot);
			}
			return Response.json({});
		};

		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />,
			source,
		);
		assert.equal(getCount, 1);

		await act(async () => {
			setVisibilityState("hidden");
			source.push("learning-changed", {});
		});
		await flush(120);
		assert.equal(getCount, 1, "隐藏期间收到通知不得浪费请求");

		await act(async () => {
			setVisibilityState("visible");
		});
		await flush(120);
		assert.equal(getCount, 2, "恢复可见后应静默补刷一次");

		await flush(300);
		assert.equal(getCount, 2, "无事件静置期间不得轮询");

		await act(async () => {
			source.open();
		});
		await flush(120);
		assert.equal(getCount, 3, "重连应触发一次安静重读");

		await unmount();
		await act(async () => {
			source.push("learning-changed", {});
		});
		await flush(150);
		assert.equal(getCount, 3, "卸载后必须清理订阅，不再响应通知或发起请求");
	});

	it("专练态跨页 learning-changed 静默刷新保持 focusTopicId 且不破坏草稿，取消专练后不再带旧焦点", async () => {
		const source = createControlledNotifySource();
		const q1 = makeQuestion("q1", "t1");
		const q2 = makeQuestion("q2", "t1");
		const q3 = makeQuestion("q3", "t1");
		const getUrls: URL[] = [];
		let revision = 0;

		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const url = new URL(String(input), "http://localhost");
				getUrls.push(url);
				revision += 1;
				const focusId = url.searchParams.get("focusTopicId");
				const base = makeSnapshot({
					questions: [q1, q2, q3],
					plan: [],
				});
				return Response.json({
					...base,
					...(focusId === "t1"
						? {
							focusTask: {
								topicId: "t1",
								title: "可导与连续",
								kind: "variant" as const,
								reason: revision === 1 ? "首屏推荐第二题" : "跨页后服务端改推第三题",
								minutes: 4,
								questionId: revision === 1 ? "q2" : "q3",
							},
						}
						: {}),
				});
			}
			const cmd = JSON.parse(String(init.body)) as TestCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};

		setWindowUrl("/review?course=c1&topic=t1");
		await mountWithLiveSource(
			<ReviewWorkspace initialQuery={{ course: "c1", topic: "t1" }} fetchImpl={fetchMock} />,
			source,
		);
		assert.equal(getUrls[0]?.searchParams.get("focusTopicId"), "t1");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q2",
		);

		// 学生正在 q2 上输入草稿时收到跨页变更通知：后台刷新携带 focusTopicId=t1，但绝不重建冻结轮次清草稿。
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "正在写的变式思路");
		await emitLearningChanged(source);
		assert.equal(getUrls.length, 2);
		assert.equal(getUrls[1]?.searchParams.get("focusTopicId"), "t1");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q2",
			"跨页刷新不得切走正在作答的题",
		);
		assert.equal(
			document.querySelector('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
			"跨页刷新不得清空已选选项",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"正在写的变式思路",
			"跨页刷新不得清空思路草稿",
		);

		// 取消专练后再收到跨页变更通知：后台刷新不再携带旧 focusTopicId。
		await click('[data-testid="clear-focus-btn"]');
		await emitLearningChanged(source);
		assert.equal(getUrls.length, 3);
		assert.equal(getUrls[2]?.searchParams.get("focusTopicId"), null, "取消专练后的跨页刷新不得带旧焦点");
	});
});

function setWindowUrl(nextHref: string) {
	currentHref = new URL(nextHref, "http://localhost:3000/review").toString();
}
