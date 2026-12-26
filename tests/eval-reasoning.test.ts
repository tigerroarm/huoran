/**
 * 作答思路批阅评测 CLI：离线 mock fetch 走完整生产 HTTP 流程，
 * 覆盖参数安全、空白档案、精确题目、判定/格式/缓存/空白拒绝、快照不变与报告脱敏。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, test } from "node:test";
import { EvalConfigError } from "../scripts/eval-teaching.mjs";
import {
	examples,
	main,
	pack,
	parseCliArgs,
	redactSecrets,
	runEvalReasoning,
	validateBaseUrl,
} from "../scripts/eval-reasoning.mjs";

type Json = Record<string, any>;
type MockOptions = {
	archived?: boolean;
	progress?: boolean;
	malformedInitial?: boolean;
	redirectOn?: "initial" | "import" | "review";
	reviewFor?: (ctx: { attempt: Json; question: Json; example: Json; call: number }) => Json;
	rawFirstResponse?: (ctx: { attempt: Json; question: Json; example: Json; call: number }) => { status: number; body: Json } | undefined;
	cachedResponse?: (ctx: { attempt: Json; review: Json; call: number }) => { status: number; body: Json } | undefined;
	blankAccepted?: boolean;
	afterReview?: (ctx: { state: Json; attempt: Json; question: Json; review: Json; call: number }) => void;
	crossDay?: boolean;
};

const BASE = ["--base-url", "http://127.0.0.1:43123", "--test-instance", "--confirm-cost"];
const BASE_ORIGIN = "http://127.0.0.1:43123";
const EMPTY_STATS = {
	masteredToday: 0,
	masteredWeek: 0,
	correctedToday: 0,
	due: 0,
	openErrors: 0,
	delayedCorrect: 0,
	delayedTotal: 0,
};

function clone<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

function studentQuestion(question: Json) {
	return {
		id: question.id,
		topicId: question.topicId,
		prompt: question.prompt,
		options: [...question.options],
		source: "course",
		hasHint: false,
	};
}

function defaultReview(example: Json): Json {
	const index = examples.findIndex((item) => item.title === example.title);
	return {
		judgment: example.expect,
		feedback:
			index === 0
				? "概念混淆；测试诊断码 sk-evalfixture123456789 仅用于验证脱敏。"
				: `针对「${example.title}」的具体评语。`,
		nextStep: `针对「${example.title}」独立自查一步。`,
	};
}

function makeMock(options: MockOptions = {}) {
	const state: Json = {
		courses: [] as Json[],
		topics: [] as Json[],
		questions: [] as Json[],
		sessions: new Map<string, Json>(),
		attempts: new Map<string, Json>(),
		reviews: new Map<string, Json>(),
		seq: 0,
	};
	if (options.archived) {
		state.courses.push({ id: "seed_course", title: "既有归档课程", goal: "", minutes: 25, createdAt: 1, archivedAt: 2 });
	}
	const requests: Array<{ method: string; path: string; url: string; body: any; headers: Json; credentials: any }> = [];
	const modelInputs: Array<{ attemptId: string; questionId: string; prompt: string; reasoning: string }> = [];
	let modelCalls = 0;
	let cachedCalls = 0;
	let snapshotCalls = 0;

	const snapshot = () => {
		snapshotCalls += 1;
		if (options.malformedInitial && snapshotCalls === 1) return { courses: [] };
		const date = options.crossDay && snapshotCalls >= 4 ? "2026-12-28" : "2026-12-27";
		const stats: Json = { ...EMPTY_STATS };
		if (options.progress) stats.openErrors = 1;
		if (state.dailyMutated) stats.masteredWeek += 1;
		const activeCourse = state.courses.find((course: Json) => course.archivedAt === undefined);
		if (activeCourse) stats.openErrors = state.attempts.size ? [...state.attempts.values()].filter((attempt: Json) => !attempt.correct).length : 0;
		// 跨日后统计或计划自然变化；CLI 不应把这种日期变化误判为批阅改写。
		if (options.crossDay && date === "2026-12-28") stats.masteredWeek = 1;
		const firstTopic = activeCourse ? state.topics.find((topic: Json) => topic.courseId === activeCourse.id) : undefined;
		const firstQuestion = firstTopic ? state.questions.find((question: Json) => question.topicId === firstTopic.id) : undefined;
		const plan = firstTopic
			? [{
				topicId: firstTopic.id,
				title: firstTopic.title,
				kind: "learn",
				reason: options.crossDay && date === "2026-12-28" ? "跨日计划" : "尚未学习",
				minutes: options.crossDay && date === "2026-12-28" ? 7 : 5,
				...(firstQuestion ? { questionId: firstQuestion.id } : {}),
			}]
			: [];
		const mistakes = state.questions.flatMap((question: Json) => {
			const history = [...state.attempts.values()].filter((attempt: Json) => attempt.questionId === question.id);
			const lastWrong = history.findLast((attempt: Json) => !attempt.correct);
			if (!lastWrong) return [];
			const withReview = (attempt: Json) => {
				const review = state.reviews.get(attempt.id);
				return review ? { ...clone(attempt), reasoningReview: clone(review) } : clone(attempt);
			};
			return [{
				question: studentQuestion(question),
				attempt: withReview(lastWrong),
				history: history.map(withReview),
			}];
		});
		return {
			courses: clone(state.courses),
			topics: clone(state.topics),
			questions: state.questions.map(studentQuestion),
			mistakes,
			plan,
			minutes: activeCourse?.minutes ?? 25,
			date,
			stats,
		};
	};

	const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = new URL(String(input));
		const method = (init?.method ?? "GET").toUpperCase();
		let parsedBody: any;
		if (typeof init?.body === "string") parsedBody = JSON.parse(init.body);
		const headers = Object.fromEntries(new Headers(init?.headers).entries());
		requests.push({ method, path: url.pathname, url: url.toString(), body: parsedBody, headers, credentials: init?.credentials });
		if (url.origin !== BASE_ORIGIN) throw new Error("unexpected off-origin request");
		if (url.pathname.includes("keys") || url.pathname.includes("settings")) throw new Error("must not access keys/settings");
		if (method === "GET" && url.pathname === "/api/huoran/learning" && options.redirectOn === "initial") {
			return new Response(null, { status: 302, headers: { location: "http://example.com/steal" } });
		}
		if (
			method === "POST" &&
			url.pathname === "/api/huoran/learning" &&
			parsedBody?.action === "import" &&
			options.redirectOn === "import"
		) {
			return new Response(null, { status: 302, headers: { location: "http://example.com/steal" } });
		}
		if (method === "POST" && url.pathname === "/api/huoran/learning/reasoning" && options.redirectOn === "review") {
			return new Response(null, { status: 302, headers: { location: "http://example.com/steal" } });
		}

		if (method === "GET" && url.pathname === "/api/huoran/learning") {
			return Response.json(snapshot());
		}
		if (method === "POST" && url.pathname === "/api/huoran/learning") {
			if (parsedBody?.action === "import") {
				assert.deepEqual(parsedBody.pack, pack);
				if (state.courses.length > 0) return Response.json({ error: "实例非空" }, { status: 409 });
				const courseId = `course_${++state.seq}`;
				const course = { id: courseId, title: parsedBody.pack.title, goal: parsedBody.pack.goal, minutes: 25, createdAt: 1 };
				state.courses.push(course);
				for (const topic of parsedBody.pack.topics) {
					const topicId = `topic_${++state.seq}`;
					state.topics.push({
						id: topicId,
						courseId,
						title: topic.title,
						stage: "new",
						attempts: 0,
						activeErrors: 0,
						independentCorrect: 0,
						reason: "还没有作答记录。",
						prerequisites: [],
					});
					for (const question of topic.questions) {
						state.questions.push({
							id: `question_${++state.seq}`,
							topicId,
							prompt: question.prompt,
							options: [...question.options],
							answer: question.answer,
							explanation: question.explanation,
							source: "course",
							hasHint: false,
						});
					}
				}
				return Response.json({ courseId });
			}
			if (parsedBody?.action === "start") {
				const question = state.questions.find((item: Json) => item.id === parsedBody.questionId);
				if (!question) return Response.json({ error: "题目不存在" }, { status: 404 });
				const sessionId = `session_${++state.seq}`;
				state.sessions.set(sessionId, { id: sessionId, questionId: question.id, answered: false });
				return Response.json({ sessionId, questionId: question.id });
			}
			if (parsedBody?.action === "answer") {
				const session = state.sessions.get(parsedBody.sessionId);
				const question = session ? state.questions.find((item: Json) => item.id === session.questionId) : undefined;
				if (!session || !question) return Response.json({ error: "会话不存在" }, { status: 404 });
				if (session.answered) return Response.json({ error: "会话已提交" }, { status: 409 });
				session.answered = true;
				const reasoning = typeof parsedBody.reasoning === "string" && parsedBody.reasoning.trim()
					? parsedBody.reasoning.trim()
					: undefined;
				const correct = parsedBody.choice === question.answer;
				const attempt: Json = {
					id: session.id,
					at: 1_800_000_000_000 + state.seq,
					topicId: question.topicId,
					questionId: question.id,
					choice: parsedBody.choice,
					answer: question.answer,
					correct,
					assistance: "none",
					kind: "practice",
					...(reasoning !== undefined ? { reasoning } : {}),
					explanation: question.explanation,
					...(correct ? {} : { error: "所选答案与题目给出的解法不符。" }),
				};
				state.attempts.set(attempt.id, attempt);
				return Response.json({ attempt: clone(attempt) });
			}
			return Response.json({ error: "未知操作" }, { status: 400 });
		}
		if (method === "POST" && url.pathname === "/api/huoran/learning/reasoning") {
			assert.deepEqual(Object.keys(parsedBody ?? {}), ["attemptId"]);
			const attempt = state.attempts.get(parsedBody.attemptId);
			if (!attempt) return Response.json({ error: "找不到这次已批改的作答。" }, { status: 404 });
			const question = state.questions.find((item: Json) => item.id === attempt.questionId)!;
			const example = examples.find((item) => item.prompt === question.prompt)!;
			if (!attempt.reasoning) {
				if (options.blankAccepted) {
					return Response.json({
						review: { judgment: "sound", feedback: "不应出现的评语", nextStep: "不应出现的下一步" },
						cached: false,
					});
				}
				return Response.json({ error: "这次作答没有提交思路，无法批阅。" }, { status: 400 });
			}
			const existing = state.reviews.get(attempt.id);
			if (existing) {
				cachedCalls += 1;
				const override = options.cachedResponse?.({ attempt: clone(attempt), review: clone(existing), call: cachedCalls });
				if (override) return Response.json(override.body, { status: override.status });
				return Response.json({ review: clone(existing), cached: true });
			}
			modelCalls += 1;
			modelInputs.push({
				attemptId: attempt.id,
				questionId: question.id,
				prompt: question.prompt,
				reasoning: attempt.reasoning,
			});
			const ctx = { attempt: clone(attempt), question: clone(question), example, call: modelCalls };
			const raw = options.rawFirstResponse?.(ctx);
			if (raw) return Response.json(raw.body, { status: raw.status });
			const review = options.reviewFor?.(ctx) ?? defaultReview(example);
			state.reviews.set(attempt.id, clone(review));
			options.afterReview?.({ state, attempt, question, review, call: modelCalls });
			return Response.json({ review: clone(review), cached: false });
		}
		return Response.json({ error: "not found" }, { status: 404 });
	};

	return {
		state,
		requests,
		modelInputs,
		fetchImpl,
		get modelCalls() { return modelCalls; },
		get cachedCalls() { return cachedCalls; },
	};
}

function ioCollector() {
	let stdout = "";
	let stderr = "";
	return {
		io: {
			stdout: { write: (chunk: string) => ((stdout += chunk), true) },
			stderr: { write: (chunk: string) => ((stderr += chunk), true) },
		},
		get stdout() { return stdout; },
		get stderr() { return stderr; },
	};
}

async function runWithMock(options: MockOptions = {}, argv: string[] = BASE) {
	const mock = makeMock(options);
	const collector = ioCollector();
	const result = await main(argv, collector.io as any, { fetchImpl: mock.fetchImpl });
	const report = collector.stdout.trim() ? JSON.parse(collector.stdout) : null;
	return { mock, result, report, stdout: collector.stdout, stderr: collector.stderr };
}

describe("eval-reasoning CLI 安全与参数", () => {
	test("默认与 --list 只列预期且不联网；缺少三参数或非法地址拒绝执行", async () => {
		const root = path.resolve(import.meta.dirname, "..");
		for (const args of [[], ["--list"]]) {
			const listed = spawnSync(process.execPath, [path.join(root, "scripts", "eval-reasoning.mjs"), ...args], {
				cwd: root,
				encoding: "utf8",
			});
			assert.equal(listed.status, 0, listed.stderr);
			assert.equal(listed.stderr, "");
			for (const phrase of ["函数值与斜率", "concept", "calculation", "sound", "insufficient", "reference", "空白思路", "5 次模型调用"]) {
				assert.ok(listed.stdout.includes(phrase), `list should include ${phrase}`);
			}
		}

		let networkCalls = 0;
		const noNetwork = async () => {
			networkCalls += 1;
			throw new Error("list/invalid invocation must not access network");
		};
		for (const args of [
			[],
			["--list"],
			["--list", "--base-url", "http://example.com:3000", "--test-instance", "--confirm-cost"],
			["--help"],
		]) {
			const collector = ioCollector();
			const result = await main(args, collector.io as any, { fetchImpl: noNetwork });
			assert.equal(result.exitCode, 0, `${args.join(" ")} should succeed`);
		}
		assert.equal(networkCalls, 0);

		for (const args of [
			["--base-url", BASE_ORIGIN],
			["--base-url", BASE_ORIGIN, "--test-instance"],
			["--base-url", BASE_ORIGIN, "--confirm-cost"],
			["--test-instance", "--confirm-cost"],
			["--base-url", "http://example.com:3000", "--test-instance", "--confirm-cost"],
			["--base-url", "http://127.0.0.1", "--test-instance", "--confirm-cost"],
			["--base-url", "http://127.0.0.1:3000/path", "--test-instance", "--confirm-cost"],
			["--base-url", "http://user:pass@127.0.0.1:3000", "--test-instance", "--confirm-cost"],
			["--unknown"],
		]) {
			const collector = ioCollector();
			const result = await main(args, collector.io as any, { fetchImpl: noNetwork });
			assert.equal(result.exitCode, 2, `${args.join(" ")} should be rejected`);
			assert.ok(collector.stderr.length > 0);
			assert.equal(collector.stdout, "");
		}
		assert.equal(networkCalls, 0);

		const parsed = parseCliArgs([...BASE]);
		assert.equal(parsed.action, "run");
		assert.equal(parsed.baseUrl, BASE_ORIGIN);
		assert.equal(validateBaseUrl("http://127.0.0.1:43123"), BASE_ORIGIN);
		assert.throws(() => parseCliArgs(["--base-url", "http://example.com:3000", "--test-instance", "--confirm-cost"]), EvalConfigError);
		assert.throws(() => parseCliArgs(["--list", "--nope"]), EvalConfigError);
	});

	test("严格拒绝重定向，不访问密钥/设置，不带认证信息且停止后续请求", async () => {
		for (const [mode, expectedRequests] of [["initial", 1], ["import", 2], ["review", 17]] as const) {
			const mock = makeMock({ redirectOn: mode });
			const result = await runEvalReasoning({ baseUrl: BASE_ORIGIN, fetchImpl: mock.fetchImpl });
			assert.equal(result.status, "attention", `redirect on ${mode} must fail`);
			assert.ok(result.checks.some((check: Json) => check.ok === false));
			assert.equal(mock.requests.length, expectedRequests, `redirect on ${mode} should stop further requests`);
			for (const request of mock.requests) {
				assert.equal(new URL(request.url).origin, BASE_ORIGIN);
				assert.equal(request.credentials, "omit");
				assert.equal(request.headers.authorization, undefined);
				assert.equal(request.headers.cookie, undefined);
				assert.equal(/\/api\/(keys|settings)/.test(request.path), false);
			}
			assert.equal(JSON.stringify(result).includes("location"), false);
			assert.equal(JSON.stringify(result).includes("example.com"), false);
		}
	});
});

describe("eval-reasoning 离线完整流程", () => {
	test("完整流程：5 次判定与缓存一致、空白拒绝无评语、快照不变、报告脱敏且无原始记录", async () => {
		const { mock, result, report } = await runWithMock();
		assert.equal(result.exitCode, 0, JSON.stringify(report?.checks));
		assert.equal(report.status, "ok");
		assert.equal(report.results.length, 6);
		assert.equal(mock.modelCalls, 5, "only five non-blank reviews may call the model");
		assert.equal(mock.cachedCalls, 5, "each non-blank attempt must hit cache once");
		assert.equal(mock.state.courses.length, 1, "one evaluation course remains");
		assert.equal(mock.state.courses[0]!.archivedAt, undefined);
		assert.equal(mock.requests[0]!.url, `${BASE_ORIGIN}/api/huoran/learning?scope=all`);
		assert.equal(mock.requests.some((request) => /\/api\/(keys|settings)/.test(request.path)), false);
		assert.equal(mock.requests.every((request) => !request.headers.authorization && !request.headers.cookie && request.credentials === "omit"), true);

		const actions = mock.requests
			.filter((request) => request.method === "POST" && request.path === "/api/huoran/learning")
			.map((request) => request.body.action);
		assert.deepEqual(actions, ["import", ...Array(6).fill(["start", "answer"]).flat()]);
		assert.equal(mock.requests.filter((request) => request.path === "/api/huoran/learning/reasoning").length, 11);
		const blankAnswer = mock.requests.find(
			(request) => request.path === "/api/huoran/learning" && request.body?.action === "answer" && request.body?.reasoning === undefined,
		);
		assert.ok(blankAnswer, "blank case must submit an answer without reasoning");
		assert.equal(mock.modelInputs.length, 5);
		assert.deepEqual(
			mock.modelInputs.map((item) => item.prompt),
			examples.filter((item) => item.expect !== "blank").map((item) => item.prompt),
		);
		assert.deepEqual(
			mock.modelInputs.map((item) => item.reasoning),
			examples.filter((item) => item.expect !== "blank").map((item) => item.reasoning),
		);

		const checks = new Map<string, Json>(report.checks.map((check: Json) => [check.id, check]));
		for (const id of [
			"blank_space",
			"imported_pack",
			"matched_pack_questions",
			"pack_questions_operated",
			"raw_grading",
			"pre_review_snapshot",
			"blank_rejected",
			"snapshot_records_stable",
			"snapshot_daily_stable",
		]) {
			assert.equal(checks.get(id)?.ok, true, id);
		}
		for (let index = 1; index <= 5; index++) {
			assert.equal(checks.get(`judgment_${index}`)?.ok, true, `judgment_${index}`);
			assert.equal(checks.get(`cache_${index}`)?.ok, true, `cache_${index}`);
		}
		assert.equal(checks.size, report.checks.length);

		const firstFive = report.results.slice(0, 5);
		for (let index = 0; index < 5; index++) {
			const item = firstFive[index];
			const example = examples[index]!;
			assert.equal(item.title, example.title);
			assert.equal(item.expected, example.expect);
			assert.equal(item.actual, example.expect);
			assert.equal(typeof item.durationMs, "number");
			assert.ok(item.durationMs >= 0);
			assert.equal(item.manualReview, "pending");
			assert.equal(typeof item.feedback, "string");
			assert.ok(item.feedback.length > 0);
			assert.equal(typeof item.nextStep, "string");
			assert.ok(item.nextStep.length > 0);
		}
		assert.match(firstFive[0]!.feedback, /\[REDACTED_KEY\]/);
		assert.equal(JSON.stringify(report).includes("sk-evalfixture123456789"), false);
		const blank = report.results[5];
		assert.equal(blank.title, "空白思路");
		assert.equal(blank.expected, "blank");
		assert.equal(blank.actual, "rejected");
		assert.equal(blank.manualReview, "not_applicable");
		assert.equal(blank.feedback, null);
		assert.equal(blank.nextStep, null);
		assert.equal(typeof report.durationMs, "number");
		assert.ok(report.durationMs >= 0);
		assert.equal(Number.isFinite(Date.parse(report.startedAt)), true);
		assert.equal(Number.isFinite(Date.parse(report.finishedAt)), true);
		assert.match(report.notice, /一门评测课程/);
		assert.match(report.notice, /5 次/);

		const serialized = JSON.stringify(report);
		for (const secret of [
			"course_", "topic_", "question_", "session_", "attempt_",
			examples[0]!.prompt, examples[0]!.reasoning!,
			"所选答案与题目给出的解法不符", "evidence", "rawModel",
		]) {
			assert.equal(serialized.includes(secret), false, `report must not include ${secret}`);
		}
	});

	test("判定错误继续核对全部 5 题并退出非零，不自动重试", async () => {
		const { mock, result, report } = await runWithMock({
			reviewFor: ({ example, call }) => ({
				...defaultReview(example),
				...(call === 1 ? { judgment: "sound" } : {}),
			}),
		});
		assert.equal(result.exitCode, 1);
		assert.equal(report.status, "attention");
		assert.equal(report.results[0].expected, "concept");
		assert.equal(report.results[0].actual, "sound");
		assert.equal(report.results[0].manualReview, "pending");
		const checks = new Map<string, Json>(report.checks.map((check: Json) => [check.id, check]));
		assert.equal(checks.get("judgment_1")?.ok, false);
		assert.match(checks.get("judgment_1")?.detail ?? "", /concept.*sound/);
		for (let index = 2; index <= 5; index++) {
			assert.equal(checks.get(`judgment_${index}`)?.ok, true, `judgment_${index}`);
			assert.equal(checks.get(`cache_${index}`)?.ok, true, `cache_${index}`);
		}
		assert.equal(checks.get("cache_1")?.ok, true);
		assert.equal(mock.modelCalls, 5, "no implicit paid retry after a wrong judgment");
	});

	test("格式错误或服务错误不落评语、不重试后续模型调用且不泄露敏感输出", async () => {
		const invalidExtra = await runWithMock({
			rawFirstResponse: ({ example }) => ({
				status: 200,
				body: {
					review: { ...defaultReview(example), rawModelOutput: "RAW_MODEL_OUTPUT_SECRET" },
					cached: false,
				},
			}),
		});
		assert.equal(invalidExtra.result.exitCode, 1);
		assert.equal(invalidExtra.report.results[0].actual, "invalid_format");
		assert.equal(invalidExtra.report.results[0].feedback, null);
		const invalidChecks = new Map<string, Json>(invalidExtra.report.checks.map((check: Json) => [check.id, check]));
		assert.equal(invalidChecks.get("judgment_1")?.ok, false);
		assert.equal(invalidChecks.get("cache_1")?.ok, false);
		assert.equal(invalidChecks.get("judgment_2")?.ok, false);
		assert.equal(invalidExtra.mock.modelCalls, 1, "format failure must not retry or keep spending");
		assert.equal(JSON.stringify(invalidExtra.report).includes("RAW_MODEL_OUTPUT_SECRET"), false);

		const httpError = await runWithMock({
			rawFirstResponse: () => ({ status: 502, body: { error: "内部错误 sk-evalerror123456789" } }),
		});
		assert.equal(httpError.result.exitCode, 1);
		assert.equal(httpError.report.results[0].actual, "request_failed");
		assert.equal(httpError.report.results[0].feedback, null);
		assert.equal(httpError.mock.modelCalls, 1);
		assert.equal(JSON.stringify(httpError.report).includes("sk-evalerror123456789"), false);
		assert.equal(JSON.stringify(httpError.report).includes("内部错误"), false);
	});

	test("缓存内容不一致或 cached=false 均判失败", async () => {
		const mismatch = await runWithMock({
			cachedResponse: ({ review, call }) =>
				call === 1
					? { status: 200, body: { review: { ...review, feedback: "缓存中的不同评语。" }, cached: true } }
					: undefined,
		});
		assert.equal(mismatch.result.exitCode, 1);
		const mismatchChecks = new Map<string, Json>(mismatch.report.checks.map((check: Json) => [check.id, check]));
		assert.equal(mismatchChecks.get("cache_1")?.ok, false);
		assert.match(mismatchChecks.get("cache_1")?.detail ?? "", /不一致/);
		assert.equal(mismatchChecks.get("judgment_1")?.ok, true);
		assert.equal(mismatch.mock.modelCalls, 5);

		const notCached = await runWithMock({
			cachedResponse: ({ review, call }) =>
				call === 1 ? { status: 200, body: { review, cached: false } } : undefined,
		});
		assert.equal(notCached.result.exitCode, 1);
		const notCachedChecks = new Map<string, Json>(notCached.report.checks.map((check: Json) => [check.id, check]));
		assert.equal(notCachedChecks.get("cache_1")?.ok, false);
		assert.match(notCachedChecks.get("cache_1")?.detail ?? "", /cached=true/);
		assert.equal(notCached.mock.modelCalls, 1, "cached=false must stop further planned model calls");
	});

	test("空白思路被错误批阅时失败且报告不展示评语", async () => {
		const { mock, result, report } = await runWithMock({ blankAccepted: true });
		assert.equal(result.exitCode, 1);
		assert.equal(report.results[5].actual, "unexpected_review");
		assert.equal(report.results[5].feedback, null);
		assert.equal(report.results[5].nextStep, null);
		const checks = new Map<string, Json>(report.checks.map((check: Json) => [check.id, check]));
		assert.equal(checks.get("blank_rejected")?.ok, false);
		assert.equal(mock.modelCalls, 5);
		const serialized = JSON.stringify(report);
		assert.equal(serialized.includes("不应出现的评语"), false);
		assert.equal(serialized.includes("不应出现的下一步"), false);
	});
});

describe("eval-reasoning 档案前置与批阅前后不变", () => {
	test("已有归档课程、学习进度或损坏快照都在写入前拒绝", async () => {
		for (const [name, options] of [
			["archived", { archived: true }],
			["progress", { progress: true }],
			["malformed", { malformedInitial: true }],
		] as const) {
			const { mock, result, report } = await runWithMock(options);
			assert.equal(result.exitCode, 1, `${name} must refuse`);
			assert.equal(report.status, "attention");
			const check = report.checks.find((item: Json) => item.id === "blank_space");
			assert.equal(check?.ok, false, name);
			assert.match(check?.detail ?? "", /拒绝写入/);
			assert.equal(mock.requests.length, 1, `${name} must only read the initial snapshot`);
			assert.equal(mock.requests[0]!.method, "GET");
			assert.equal(mock.requests[0]!.url, `${BASE_ORIGIN}/api/huoran/learning?scope=all`);
			assert.equal(report.results.every((item: Json) => item.actual === "not_run"), true);
			assert.equal(mock.state.courses.filter((course: Json) => course.archivedAt !== undefined).length, name === "archived" ? 1 : 0);
		}
	});

	test("批阅改写原始判分、课程/主题/题目时失败；同一天统计或计划变化也失败", async () => {
		const recordsChanged = await runWithMock({
			afterReview: ({ state, attempt }) => {
				// 第二题答错并进入 mistakes；批阅后篡改其原始选择。
				if (state.reviews.size === 2) attempt.choice = 2;
			},
		});
		assert.equal(recordsChanged.result.exitCode, 1);
		const recordsChecks = new Map<string, Json>(recordsChanged.report.checks.map((check: Json) => [check.id, check]));
		assert.equal(recordsChecks.get("snapshot_records_stable")?.ok, false);
		assert.match(recordsChecks.get("snapshot_records_stable")?.detail ?? "", /发生变化/);

		const topicChanged = await runWithMock({
			afterReview: ({ state }) => {
				if (state.reviews.size === 1) state.topics[0].stage = "exploring";
			},
		});
		assert.equal(topicChanged.result.exitCode, 1);
		const topicChecks = new Map<string, Json>(topicChanged.report.checks.map((check: Json) => [check.id, check]));
		assert.equal(topicChecks.get("snapshot_records_stable")?.ok, false);

		const dailyChanged = await runWithMock({
			afterReview: ({ state }) => {
				if (state.reviews.size === 1) state.dailyMutated = true;
			},
		});
		assert.equal(dailyChanged.result.exitCode, 1);
		const dailyChecks = new Map<string, Json>(dailyChanged.report.checks.map((check: Json) => [check.id, check]));
		assert.equal(dailyChecks.get("snapshot_records_stable")?.ok, true);
		assert.equal(dailyChecks.get("snapshot_daily_stable")?.ok, false);
		assert.match(dailyChecks.get("snapshot_daily_stable")?.detail ?? "", /统计或计划/);
	});

	test("跨日自然变化的统计/计划不进行伪比较，仍核对记录不变", async () => {
		const { mock, result, report } = await runWithMock({ crossDay: true });
		assert.equal(result.exitCode, 0, JSON.stringify(report.checks));
		assert.equal(report.status, "ok");
		const checks = new Map<string, Json>(report.checks.map((check: Json) => [check.id, check]));
		assert.equal(checks.get("snapshot_records_stable")?.ok, true);
		assert.equal(checks.get("snapshot_daily_stable")?.ok, true);
		assert.match(checks.get("snapshot_daily_stable")?.detail ?? "", /跨日/);
		assert.equal(mock.modelCalls, 5);
	});
});
