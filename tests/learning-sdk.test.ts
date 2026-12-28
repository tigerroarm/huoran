import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CoursePack } from "../src/core/course-pack.ts";
import type {
	HomeLearningSnapshot,
	LearningCommand,
	LearningResult,
	LearningSnapshot,
	StudyTask,
} from "../src/core/learning.ts";
import {
	createLearningClient,
	LearningClient,
	LearningClientError,
	parseLearningPolicy,
	planLearning,
	type PlanLearningInput,
} from "../src/sdk/learning.ts";

interface FetchCall {
	url: string;
	init?: RequestInit;
}

function requestUrl(input: RequestInfo | URL): string {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.toString();
	return input.url;
}

function makeJsonFetch(
	payload: unknown,
	options: { status?: number; headers?: Record<string, string> } = {},
): { calls: FetchCall[]; fetchImpl: typeof fetch } {
	const calls: FetchCall[] = [];
	const fetchImpl: typeof fetch = async (input, init) => {
		calls.push({ url: requestUrl(input), init });
		return new Response(JSON.stringify(payload), {
			status: options.status ?? 200,
			headers: { "content-type": "application/json", ...(options.headers ?? {}) },
		});
	};
	return { calls, fetchImpl };
}

const stats: LearningSnapshot["stats"] = {
	masteredToday: 0,
	masteredWeek: 0,
	correctedToday: 0,
	due: 0,
	openErrors: 0,
	delayedCorrect: 0,
	delayedTotal: 0,
};

const plan: StudyTask[] = [
	{
		topicId: "t1",
		title: "知识点",
		kind: "learn",
		reason: "前置知识已具备，开始学习新知识点",
		minutes: 10,
		questionId: "q1",
	},
];

const snapshot: LearningSnapshot = {
	courses: [],
	topics: [],
	questions: [],
	mistakes: [],
	plan,
	minutes: 25,
	date: "2026-01-01",
	stats,
};

const homeSnapshot: HomeLearningSnapshot = {
	courses: [],
	topics: [],
	plan,
	minutes: 25,
	date: "2026-01-01",
	stats,
	openErrorsByCourse: { c1: 0 },
};

const coursePack: CoursePack = {
	version: 1,
	title: "导数入门",
	topics: [
		{
			title: "基础",
			questions: [
				{
					prompt: "1+1=?",
					options: ["1", "2"],
					answer: 1,
					explanation: "1+1=2。",
				},
			],
		},
	],
};

describe("LearningClient 读取接口", () => {
	it("备考日历只查询指定在学课程，保留时区和本次预算，拒绝跨课响应", async () => {
		const agenda = { courseId: "数学 A", status: "active", today: "2027-01-01", examDate: "2027-01-02",
			through: "2027-01-02", daysLeft: 1, dailyMinutes: 25, truncated: false, days: [], unplaced: [] };
		const { calls, fetchImpl } = makeJsonFetch(agenda);
		const client = createLearningClient({ fetch: fetchImpl });
		const { signal } = new AbortController();
		assert.deepEqual(await client.getExamAgenda(" 数学 A ", { signal, timeZone: "Asia/Shanghai", minutes: 10 }), agenda);
		const url = new URL(calls[0]!.url, "http://localhost");
		assert.equal(url.pathname, "/api/huoran/learning/agenda");
		assert.deepEqual(Object.fromEntries(url.searchParams), { courseId: "数学 A", minutes: "10", timeZone: "Asia/Shanghai" });
		assert.equal(calls[0]!.init?.method, "GET");
		assert.equal(calls[0]!.init?.signal, signal);
		await assert.rejects(client.getExamAgenda(" "), { status: 400 });
		assert.equal(calls.length, 1);
		await assert.rejects(client.getExamAgenda("数学 B"), { status: 502 });
	});

	it("读取完整进展，正确编码 query 并透传自定义 fetch 与 signal", async () => {
		const { calls, fetchImpl } = makeJsonFetch(snapshot);
		const client = createLearningClient({ fetch: fetchImpl });
		const controller = new AbortController();
		const result = await client.getSnapshot({
			timeZone: "Asia/Shanghai",
			minutes: 25,
			courseId: "calc/1&x=2",
			signal: controller.signal,
		});

		assert.deepEqual(result, snapshot);
		assert.equal(
			calls[0]?.url,
			"/api/huoran/learning?timeZone=Asia%2FShanghai&minutes=25&courseId=calc%2F1%26x%3D2",
		);
		const parsed = new URL(calls[0]!.url, "http://localhost");
		assert.equal(parsed.searchParams.get("courseId"), "calc/1&x=2");
		assert.equal(calls[0]?.init?.method, "GET");
		assert.equal(calls[0]?.init?.cache, "no-store");
		assert.equal(calls[0]?.init?.signal, controller.signal);
		assert.equal(calls[0]?.init?.credentials, undefined);
		assert.equal(calls[0]?.init?.headers, undefined);
	});

	it("读取首页精简进展与今日计划，使用 view=home 且不下载完整题目", async () => {
		const { calls, fetchImpl } = makeJsonFetch(homeSnapshot);
		const client = new LearningClient({ fetch: fetchImpl });
		const result = await client.getHomeSnapshot({
			timeZone: "Asia/Shanghai",
			minutes: 10,
			courseId: "c/1",
		});

		assert.deepEqual(result, homeSnapshot);
		assert.equal(
			calls[0]?.url,
			"/api/huoran/learning?view=home&timeZone=Asia%2FShanghai&minutes=10&courseId=c%2F1",
		);

		const planFetch = makeJsonFetch(homeSnapshot);
		const planClient = new LearningClient({ fetch: planFetch.fetchImpl });
		const tasks = await planClient.getPlan();
		assert.deepEqual(tasks, plan);
		assert.match(planFetch.calls[0]?.url ?? "", /[?&]view=home([&]|$)/);
	});

	it("复习只请求当前课题面，课程清单仅有编号和名称，拒绝带答案或历史的旧响应", async () => {
		const question = { id: "q1", topicId: "t1", prompt: "1+1=?", source: "course", hasHint: false, options: ["2", "3"] };
		const review = { courses: [], topics: [], questions: [question], plan, minutes: 15, date: "2026-01-01", stats,
			courseOptions: [{ id: "c/1", title: "数学" }, { id: "c2", title: "英语" }] };
		const { calls, fetchImpl } = makeJsonFetch(review);
		const client = createLearningClient({ fetch: fetchImpl });
		assert.deepEqual(await client.getReviewSnapshot({ courseId: "c/1", minutes: 15 }), review);
		assert.equal(calls[0]?.url, "/api/huoran/learning?view=review&minutes=15&courseId=c%2F1");
		assert.equal(calls[0]?.init?.cache, "no-store");
		for (const payload of [snapshot, { ...review, mistakes: [] }, { ...review, questions: [{ ...question, answer: 0 }] },
			{ ...review, courseOptions: [{ id: "c1", title: "数学", goal: "个人目标" }] }]) {
			await assert.rejects(client.getReviewSnapshot({ fetch: makeJsonFetch(payload).fetchImpl }),
				(error) => error instanceof LearningClientError && error.status === 502);
		}
	});

	it("复习专练携带 focusTopicId 并校验可选 focusTask", async () => {
		const question = { id: "q1", topicId: "t1", prompt: "1+1=?", source: "course", hasHint: false, options: ["2", "3"] };
		const focusTask = { topicId: "t1", title: "知识点", kind: "variant", reason: "用变式题验证迁移", minutes: 5, questionId: "q1" };
		const review = { courses: [], topics: [], questions: [question], plan, minutes: 15, date: "2026-01-01", stats,
			courseOptions: [{ id: "c/1", title: "数学" }], focusTask };
		const { calls, fetchImpl } = makeJsonFetch(review);
		const client = createLearningClient({ fetch: fetchImpl });
		assert.deepEqual(await client.getReviewSnapshot({ courseId: "c/1", minutes: 15, focusTopicId: " t/1 " }), review);
		assert.equal(calls[0]?.url, "/api/huoran/learning?view=review&minutes=15&courseId=c%2F1&focusTopicId=t%2F1");
		await client.getReviewSnapshot({ focusTopicId: "   " });
		assert.equal(calls[1]?.url, "/api/huoran/learning?view=review");
		await assert.rejects(client.getReviewSnapshot({ focusTopicId: "x".repeat(257) }), { status: 400 });
		assert.equal(calls.length, 2);

		for (const payload of [
			{ ...review, focusTask: { ...focusTask, kind: "unknown" } },
			{ ...review, focusTask: { ...focusTask, minutes: 0 } },
			{ ...review, focusTask: { ...focusTask, minutes: 1.5 } },
			{ ...review, focusTask: { ...focusTask, questionId: "missing" } },
			{ ...review, focusTask: { ...focusTask, topicId: "t2" } },
			{ ...review, focusTask: { ...focusTask, questionId: "" } },
			{ ...review, focusTask: { ...focusTask, extra: true } },
			{ ...review, focusTask: null },
			{ ...review, questions: [{ ...question, pausedAt: 123 }] },
		]) {
			await assert.rejects(client.getReviewSnapshot({ fetch: makeJsonFetch(payload).fetchImpl }),
				(error) => error instanceof LearningClientError && error.status === 502);
		}
	});

	it("允许显式本机开发服务地址，拒绝外部、带凭据或带路径的地址", async () => {
		const { calls, fetchImpl } = makeJsonFetch(snapshot);
		const client = createLearningClient({ baseUrl: "http://127.0.0.1:4310/", fetch: fetchImpl });
		await client.getSnapshot();
		assert.equal(calls[0]?.url, "http://127.0.0.1:4310/api/huoran/learning");

		for (const baseUrl of [
			"https://example.com",
			"http://localhost.evil.com",
			"http://user:pass@localhost:3000",
			"http://127.0.0.1:3000/api",
			"http://127.0.0.1:3000?x=1",
			"http://127.0.0.1:3000#hash",
			"file:///tmp/huoran",
		]) {
			assert.throws(
				() => createLearningClient({ baseUrl }),
				(error: unknown) => {
					assert.ok(error instanceof LearningClientError);
					assert.equal(error.status, 400);
					return true;
				},
			);
		}
	});
});

describe("LearningClient 交互、考试与导出", () => {
	it("交互式作答与考试动作映射为既有 LearningCommand，且不附带凭据或密钥", async () => {
		const bodies: LearningCommand[] = [];
		const calls: FetchCall[] = [];
		const fetchImpl: typeof fetch = async (input, init) => {
			calls.push({ url: requestUrl(input), init });
			bodies.push(JSON.parse(String(init?.body)) as LearningCommand);
			return new Response("{}", {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};
		const client = createLearningClient({ fetch: fetchImpl });
		const expectedResult: LearningResult = {};

		assert.deepEqual(await client.send({ action: "import", pack: "calculus" }), expectedResult);
		await client.startPractice("q1");
		await client.hint("s1");
		await client.solution("s1");
		await client.answer("s1", 2, { reasoning: "先求导再代入" });
		await client.answer("s2", 0);
		await client.understood("t1");
		await client.generateQuestion("t1", { variantOf: "q0" });
		await client.startExam("c1");
		await client.saveExamAnswer({
			examId: "e1",
			questionId: "q1",
			choice: 1,
			reasoning: "检查结果",
		});
		await client.submitExam("e1");
		await client.getExam("e1");

		assert.deepEqual(bodies, [
			{ action: "import", pack: "calculus" },
			{ action: "start", questionId: "q1" },
			{ action: "hint", sessionId: "s1" },
			{ action: "solution", sessionId: "s1" },
			{ action: "answer", sessionId: "s1", choice: 2, reasoning: "先求导再代入" },
			{ action: "answer", sessionId: "s2", choice: 0 },
			{ action: "understood", topicId: "t1" },
			{ action: "generate", topicId: "t1", variantOf: "q0" },
			{ action: "exam-start", courseId: "c1" },
			{ action: "exam-save", examId: "e1", questionId: "q1", choice: 1, reasoning: "检查结果" },
			{ action: "exam-submit", examId: "e1" },
			{ action: "exam-get", examId: "e1" },
		]);

		for (const call of calls) {
			assert.equal(call.url, "/api/huoran/learning");
			assert.equal(call.init?.method, "POST");
			assert.deepEqual(call.init?.headers, { "content-type": "application/json" });
			assert.equal(call.init?.credentials, undefined);
			const headers = call.init?.headers as Record<string, string> | undefined;
			assert.equal(headers?.authorization, undefined);
			assert.equal(headers?.["x-api-key"], undefined);
		}
	});

	it("考试刷新与 expectedQuestionCount 走同一 POST 契约，409 code 透传且不带凭据", async () => {
		const bodies: LearningCommand[] = [];
		const calls: FetchCall[] = [];
		const fetchImpl: typeof fetch = async (input, init) => {
			calls.push({ url: requestUrl(input), init });
			bodies.push(JSON.parse(String(init?.body)) as LearningCommand);
			return new Response(JSON.stringify({ exam: { id: "e1" } }), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};
		const client = createLearningClient({ fetch: fetchImpl });

		assert.deepEqual(await client.refreshExam("e1"), { exam: { id: "e1" } });
		await client.saveExamAnswer({ examId: "e1", questionId: "q1", choice: 1, expectedQuestionCount: 2 });
		await client.submitExam("e1", { expectedQuestionCount: 2 });
		assert.deepEqual(bodies, [
			{ action: "exam-refresh", examId: "e1" },
			{ action: "exam-save", examId: "e1", questionId: "q1", choice: 1, expectedQuestionCount: 2 },
			{ action: "exam-submit", examId: "e1", expectedQuestionCount: 2 },
		]);
		for (const call of calls) {
			assert.equal(call.url, "/api/huoran/learning");
			assert.equal(call.init?.method, "POST");
			assert.deepEqual(call.init?.headers, { "content-type": "application/json" });
			assert.equal(call.init?.credentials, undefined);
			const headers = call.init?.headers as Record<string, string> | undefined;
			assert.equal(headers?.authorization, undefined);
			assert.equal(headers?.["x-api-key"], undefined);
		}

		const conflict = makeJsonFetch({ error: "试卷题目已更新。", code: "exam_changed" }, { status: 409 });
		const conflictClient = createLearningClient({ fetch: conflict.fetchImpl });
		await assert.rejects(
			conflictClient.submitExam("e1", { expectedQuestionCount: 1 }),
			(error: unknown) => error instanceof LearningClientError
				&& error.status === 409 && error.code === "exam_changed" && error.message === "试卷题目已更新。",
		);
	});

	it("reference 只提交会话 ID 并返回服务端核对后的 materialRef", async () => {
		const materialRef = { id: "mat_ref", line: 6, page: 2, revision: "rev_1" };
		const { calls, fetchImpl } = makeJsonFetch({ materialRef });
		const client = createLearningClient({ fetch: fetchImpl });
		const controller = new AbortController();
		const result = await client.reference("s1", { signal: controller.signal });

		assert.deepEqual(result, { materialRef });
		assert.equal(calls[0]?.url, "/api/huoran/learning");
		assert.equal(calls[0]?.init?.method, "POST");
		assert.deepEqual(calls[0]?.init?.headers, { "content-type": "application/json" });
		assert.equal(calls[0]?.init?.signal, controller.signal);
		assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { action: "reference", sessionId: "s1" });
	});

	it("导出课程包使用正确编码的 query 并校验为合法 CoursePack", async () => {
		const { calls, fetchImpl } = makeJsonFetch(coursePack);
		const client = new LearningClient({ fetch: fetchImpl });
		const controller = new AbortController();
		const exported = await client.exportCoursePack("calc/1", { signal: controller.signal });

		assert.deepEqual(exported, coursePack);
		assert.equal(calls[0]?.url, "/api/huoran/learning/pack?courseId=calc%2F1");
		assert.equal(calls[0]?.init?.method, "GET");
		assert.equal(calls[0]?.init?.cache, "no-store");
		assert.equal(calls[0]?.init?.signal, controller.signal);

		const malformed = makeJsonFetch({ version: 1, title: "", topics: [] });
		const malformedClient = new LearningClient({ fetch: malformed.fetchImpl });
		await assert.rejects(
			malformedClient.exportCoursePack("calc/1"),
			(error: unknown) => {
				assert.ok(error instanceof LearningClientError);
				assert.equal(error.status, 502);
				assert.match(error.message, /课程包/);
				return true;
			},
		);
	});

	it("服务端错误保留 status 与消息，HTML 页面和无效 JSON 不会冒充成功", async () => {
		const errorFetch = makeJsonFetch({ error: "找不到这门课程。" }, { status: 404 }).fetchImpl;
		await assert.rejects(
			new LearningClient({ fetch: errorFetch }).exportCoursePack("missing"),
			(error: unknown) => {
				assert.ok(error instanceof LearningClientError);
				assert.equal(error.status, 404);
				assert.equal(error.message, "找不到这门课程。");
				return true;
			},
		);

		const htmlOk: typeof fetch = async () => new Response(
			"<!doctype html><html><body>登录页</body></html>",
			{ status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
		);
		await assert.rejects(
			new LearningClient({ fetch: htmlOk }).getSnapshot(),
			(error: unknown) => {
				assert.ok(error instanceof LearningClientError);
				assert.equal(error.status, 502);
				assert.match(error.message, /HTML/);
				assert.doesNotMatch(error.message, /<html>/i);
				return true;
			},
		);

		const htmlError: typeof fetch = async () => new Response(
			"<html><body>Internal Server Error</body></html>",
			{ status: 500, headers: { "content-type": "text/html" } },
		);
		await assert.rejects(
			new LearningClient({ fetch: htmlError }).getSnapshot(),
			(error: unknown) => {
				assert.ok(error instanceof LearningClientError);
				assert.equal(error.status, 500);
				assert.doesNotMatch(error.message, /<html>/i);
				return true;
			},
		);

		const plainText: typeof fetch = async () => new Response("OK", {
			status: 200,
			headers: { "content-type": "text/plain" },
		});
		await assert.rejects(
			new LearningClient({ fetch: plainText }).getSnapshot(),
			(error: unknown) => {
				assert.ok(error instanceof LearningClientError);
				assert.equal(error.status, 502);
				assert.match(error.message, /JSON/);
				return true;
			},
		);

		const wrongShape = makeJsonFetch({ error: "伪装成功" }).fetchImpl;
		await assert.rejects(
			new LearningClient({ fetch: wrongShape }).getSnapshot(),
			(error: unknown) => {
				assert.ok(error instanceof LearningClientError);
				assert.equal(error.status, 502);
				assert.match(error.message, /格式/);
				return true;
			},
		);
	});
});

describe("策略与计划导出", () => {
	it("直接导出 planLearning，用 parseLearningPolicy 生成的自定义策略计算计划", () => {
		const input: PlanLearningInput = {
			courses: [{ id: "c1", title: "课程", goal: "", minutes: 30, createdAt: 0 }],
			topics: [
				{
					id: "t1",
					courseId: "c1",
					title: "知识点一",
					stage: "new",
					attempts: 0,
					independentCorrect: 0,
					activeErrors: 0,
					reason: "",
					prerequisites: [],
				},
				{
					id: "t2",
					courseId: "c1",
					title: "知识点二",
					stage: "new",
					attempts: 0,
					independentCorrect: 0,
					activeErrors: 0,
					reason: "",
					prerequisites: [],
				},
			],
			questions: [],
			attempts: [],
			minutes: 30,
			now: 0,
			date: "2026-01-01",
		};

		const defaultPlan = planLearning(input);
		assert.equal(defaultPlan.length, 2);
		assert.equal(defaultPlan[0]?.minutes, 15);

		const policy = parseLearningPolicy({ taskMinutes: { learn: 10 }, maxTasks: 1 });
		const customPlan = planLearning(input, policy);
		assert.equal(customPlan.length, 1);
		assert.equal(customPlan[0]?.topicId, "t1");
		assert.equal(customPlan[0]?.kind, "learn");
		assert.equal(customPlan[0]?.minutes, 10);
	});
});

describe("作答思路批阅封装", () => {
	it("题库与独立检验结果冲突时，保留参考答案待核对的判定", async () => {
		const review = { judgment: "reference", feedback: "代回原式后，题库给的数值无法使等式成立。", nextStep: "请对照教材核对题干中的符号。" };
		const { fetchImpl } = makeJsonFetch({ review, cached: false });
		const client = createLearningClient({ fetch: fetchImpl });
		assert.deepEqual(await client.reviewReasoning("a1"), { review, cached: false });
	});

	it("reviewReasoning 只提交作答编号并校验响应，拒绝空编号与畸形评语", async () => {
		const review = { judgment: "concept" as const, feedback: "概念用错了。", nextStep: "先复述定义再重做。" };
		const { calls, fetchImpl } = makeJsonFetch({ review, cached: true });
		const client = createLearningClient({ fetch: fetchImpl });
		const controller = new AbortController();
		assert.deepEqual(await client.reviewReasoning(" a1 ", { signal: controller.signal }), { review, cached: true });
		assert.equal(calls[0]?.url, "/api/huoran/learning/reasoning");
		assert.equal(calls[0]?.init?.method, "POST");
		assert.deepEqual(calls[0]?.init?.headers, { "content-type": "application/json" });
		assert.equal(calls[0]?.init?.signal, controller.signal);
		assert.equal(calls[0]?.init?.credentials, undefined);
		assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { attemptId: "a1" });

		await assert.rejects(client.reviewReasoning("   "), { status: 400 });
		assert.equal(calls.length, 1);
		for (const payload of [
			{ review, cached: "yes" },
			{ review: { ...review, judgment: "correct" }, cached: false },
			{ review: { ...review, feedback: "字".repeat(241) }, cached: false },
			{ review: { ...review, extra: 1 }, cached: false },
		]) {
			await assert.rejects(
				createLearningClient({ fetch: makeJsonFetch(payload).fetchImpl }).reviewReasoning("a1"),
				(error: unknown) => error instanceof LearningClientError && error.status === 502,
			);
		}
		const failed = makeJsonFetch({ error: "找不到这次已批改的作答。" }, { status: 404 });
		await assert.rejects(
			createLearningClient({ fetch: failed.fetchImpl }).reviewReasoning("a1"),
			(error: unknown) => error instanceof LearningClientError && error.status === 404
				&& error.message === "找不到这次已批改的作答。",
		);
	});
});

describe("错题与报告查看封装", () => {
	it("view-mistake 与 exam-get openReport 走同一 POST 契约且默认查询不附加字段", async () => {
		const bodies: LearningCommand[] = [];
		const fetchImpl: typeof fetch = async (_input, init) => {
			bodies.push(JSON.parse(String(init?.body)) as LearningCommand);
			return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
		};
		const client = createLearningClient({ fetch: fetchImpl });
		assert.deepEqual(await client.viewMistake(" q1 ", "history"), {});
		assert.deepEqual(await client.viewMistake("q1", "solution"), {});
		assert.deepEqual(await client.getExam("e1", { openReport: true }), {});
		assert.deepEqual(await client.getExam("e1"), {});
		assert.deepEqual(bodies, [
			{ action: "view-mistake", questionId: " q1 ", section: "history" },
			{ action: "view-mistake", questionId: "q1", section: "solution" },
			{ action: "exam-get", examId: "e1", openReport: true },
			{ action: "exam-get", examId: "e1" },
		]);
	});
});

describe("题目暂停封装", () => {
	it("setQuestionPaused 提交暂停/恢复命令并校验响应，拒绝畸形输入与响应", async () => {
		const bodies: LearningCommand[] = [];
		const calls: FetchCall[] = [];
		const responses = [
			{ questionId: "q1", paused: true },
			{ questionId: "q1", paused: false },
		];
		const fetchImpl: typeof fetch = async (input, init) => {
			calls.push({ url: requestUrl(input), init });
			bodies.push(JSON.parse(String(init?.body)) as LearningCommand);
			return new Response(JSON.stringify(responses.shift()), {
				status: 200,
				headers: { "content-type": "application/json" },
			});
		};
		const client = createLearningClient({ fetch: fetchImpl });
		const controller = new AbortController();
		assert.deepEqual(await client.setQuestionPaused(" q1 ", true, { signal: controller.signal }), { questionId: "q1", paused: true });
		assert.deepEqual(await client.setQuestionPaused("q1", false), { questionId: "q1", paused: false });
		assert.deepEqual(bodies, [
			{ action: "pause-question", questionId: "q1", paused: true },
			{ action: "pause-question", questionId: "q1", paused: false },
		]);
		for (const call of calls) {
			assert.equal(call.url, "/api/huoran/learning");
			assert.equal(call.init?.method, "POST");
			assert.deepEqual(call.init?.headers, { "content-type": "application/json" });
			assert.equal(call.init?.credentials, undefined);
			const headers = call.init?.headers as Record<string, string> | undefined;
			assert.equal(headers?.authorization, undefined);
			assert.equal(headers?.["x-api-key"], undefined);
		}
		assert.equal(calls[0]?.init?.signal, controller.signal);

		const untouched = makeJsonFetch({ questionId: "q1", paused: true });
		const strictClient = createLearningClient({ fetch: untouched.fetchImpl });
		for (const [questionId, paused] of [
			["   ", true],
			["x".repeat(257), true],
			[42, true],
			["q1", "yes"],
		] as Array<[unknown, unknown]>) {
			await assert.rejects(
				strictClient.setQuestionPaused(questionId as string, paused as boolean),
				(error: unknown) => error instanceof LearningClientError && error.status === 400,
			);
		}
		assert.equal(untouched.calls.length, 0, "非法输入不得发出请求");

		for (const payload of [
			{ questionId: "q1" },
			{ questionId: "q1", paused: "yes" },
			{ questionId: "q2", paused: true },
			{ questionId: "q1", paused: true, extra: 1 },
			{ questionId: "q1", paused: false },
		]) {
			const malformed = makeJsonFetch(payload);
			await assert.rejects(
				createLearningClient({ fetch: malformed.fetchImpl }).setQuestionPaused("q1", true),
				(error: unknown) => error instanceof LearningClientError && error.status === 502,
			);
		}

		const failed = makeJsonFetch({ error: "这道题不存在。", code: "question_missing" }, { status: 404 });
		await assert.rejects(
			createLearningClient({ fetch: failed.fetchImpl }).setQuestionPaused("missing", false),
			(error: unknown) => error instanceof LearningClientError && error.status === 404
				&& error.code === "question_missing" && error.message === "这道题不存在。",
		);
	});

	it("setQuestionPaused 传递取消信号，取消后拒绝此次请求", async () => {
		const controller = new AbortController();
		const client = createLearningClient({
			fetch: async (_input, init) => {
				assert.equal(init?.signal, controller.signal);
				return new Promise<Response>((_resolve, reject) => {
					controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
				});
			},
		});
		const pending = client.setQuestionPaused("q1", true, { signal: controller.signal });
		controller.abort(new Error("cancelled"));
		await assert.rejects(pending, /cancelled/);
	});
});
