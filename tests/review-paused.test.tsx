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

type TestCommand = LearningCommand;

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(dom.document, { oninput: null });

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

async function mount(element: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(element);
	});
	await flush();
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
		assert.equal(commands.length, 0);
	});

	it("错题复做排除暂停题：最新快照已暂停时不重开暂停题", async () => {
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
		assert.ok(document.querySelector('[data-testid="review-round-summary"]'));
		const startsBefore = commands.filter((cmd) => cmd.action === "start").length;
		await click('[data-testid="summary-redo-wrong-btn"]');
		assert.equal(commands.filter((cmd) => cmd.action === "start").length, startsBefore);
		assert.equal(document.querySelector('[data-testid="review-practice-card"]'), null);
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
});

function setWindowUrl(nextHref: string) {
	currentHref = new URL(nextHref, "http://localhost:3000/review").toString();
}
