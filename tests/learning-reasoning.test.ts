/**
 * 作答思路批阅：服务端只按 attemptId 读取本题与本次思路，严格校验模型短 JSON，
 * 并发去重、缓存复用、异常取消、隐私隔离与成绩/排期不变均用本地临时档案与离线 fetch 验证。
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { LearningCommand, ReasoningReview } from "../src/core/learning.ts";
import type { LearningLedger } from "../src/store/learning.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-reasoning-"));
const dataDir = path.join(root, "data");
const ENV_KEYS = ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "LH_IGNORE_ENV_KEYS", "OPENAI_API_KEY", "VERCEL", "VERCEL_ENV"] as const;
const previousEnv = new Map<string, string | undefined>();
for (const key of ENV_KEYS) previousEnv.set(key, process.env[key]);
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
process.env.OPENAI_API_KEY = "offline-reasoning-test-key";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

type FetchHandler = (request: Request) => Promise<Response> | Response;
let fetchHandler: FetchHandler = async () => {
	throw new Error("Unexpected network in reasoning tests");
};
let fetchCalls = 0;
let requestBodies: string[] = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	fetchCalls += 1;
	const request = new Request(input, init);
	requestBodies.push(await request.clone().text());
	return fetchHandler(request);
};

const { POST } = await import("../app/api/huoran/learning/reasoning/route.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");
const { LearningLedger: Ledger, learningFile } = await import("../src/store/learning.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { exportCourse } = await import("../src/server/learning-courses.ts");
const { homeLearningSnapshot, learningSnapshot, reviewLearningSnapshot } = await import("../src/server/learning-snapshot.ts");

after(() => {
	globalThis.fetch = originalFetch;
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

function modelSettings(): void {
	writeSettings({
		version: 1,
		models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" }, thinkingLevel: "minimal" } },
	});
}

beforeEach(() => {
	fs.rmSync(dataDir, { recursive: true, force: true });
	modelSettings();
	process.env.OPENAI_API_KEY = "offline-reasoning-test-key";
	delete process.env.LH_PUBLIC_DEMO;
	delete process.env.VERCEL;
	delete process.env.VERCEL_ENV;
	fetchCalls = 0;
	requestBodies = [];
	fetchHandler = async () => {
		throw new Error("Unexpected network in reasoning test");
	};
});

const T0 = Date.parse("2026-12-27T00:00:00.000Z");

function withFileLedger<T>(work: (store: LearningLedger) => T, write = false): T {
	const store = new Ledger(learningFile());
	try { return store.transaction(() => work(store), !write); } finally { store.close(); }
}

type LocalCommand = Exclude<LearningCommand, { action: "generate" }>;

function localCommand(command: LocalCommand, at: number) {
	return withFileLedger(store => runLocalCommand(store, command, at), true);
}

function makeQuestion(prompt: string, options: string[], answer: number, extra: Record<string, unknown> = {}) {
	return {
		prompt,
		options,
		answer,
		explanation: `${prompt}的标准解法步骤`,
		hint: `${prompt}的私有提示`,
		errors: options.map((_, index) => index === answer ? "" : `${prompt}的误区${index}`),
		...extra,
	};
}

function makePack(title: string, questions: ReturnType<typeof makeQuestion>[], topicTitle = `${title}主题`) {
	return {
		version: 1,
		title,
		goal: `${title}的私有目标`,
		topics: [{ title: topicTitle, questions }],
	};
}

function createAttempt(pack: ReturnType<typeof makePack>, questionIndex = 0, reasoning?: string, choice?: number, at = T0) {
	const courseId = localCommand({ action: "import", pack }, at).courseId!;
	const questions = withFileLedger(store => store.questions(courseId).map(question => store.question(question.id)!));
	const question = questions[questionIndex]!;
	const sessionId = localCommand({ action: "start", questionId: question.id }, at + 10).sessionId!;
	const attempt = localCommand({
		action: "answer",
		sessionId,
		choice: choice ?? question.answer,
		...(reasoning !== undefined ? { reasoning } : {}),
	}, at + 20).attempt!;
	return { courseId, question, attempt };
}

function post(body: unknown, init: RequestInit = {}): Promise<Response> {
	return POST(new Request("http://localhost/api/huoran/learning/reasoning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: typeof body === "string" ? body : JSON.stringify(body),
		...init,
	}));
}

function validReview(overrides: Partial<ReasoningReview> = {}): ReasoningReview {
	return {
		judgment: "calculation",
		feedback: "你把移项后的符号写反了，导致代入结果偏差。",
		nextStep: "把移项那一步单独重算并代回原式检验。",
		...overrides,
	};
}

function reviewJson(review: ReasoningReview): string {
	return JSON.stringify(review);
}

function sseEvents(text: string, inputTokens = 13, outputTokens = 8): string[] {
	const item = {
		type: "message",
		id: "msg_reasoning",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text, annotations: [] }],
	};
	const events = [
		{ type: "response.created", response: { id: "resp_reasoning", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: {
				id: "resp_reasoning",
				status: "completed",
				output: [item],
				usage: { input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: inputTokens + outputTokens },
			},
		},
	];
	return events.map(event => `data: ${JSON.stringify(event)}\n\n`);
}

function sseResponse(text: string, inputTokens = 13, outputTokens = 8): Response {
	return new Response(sseEvents(text, inputTokens, outputTokens).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

interface ControlledSse {
	response: Response;
	readonly aborted: boolean;
	release(text: string, inputTokens?: number, outputTokens?: number): void;
}

/** 可控 SSE 流：保持打开直到 release，并在 request.signal 中止时按配置结束或仅记录。 */
function controlledSse(request: Request, options: { ignoreAbort?: boolean } = {}): ControlledSse {
	const encoder = new TextEncoder();
	let streamController!: ReadableStreamDefaultController<Uint8Array>;
	let ended = false;
	let aborted = false;
	let onAbort: (() => void) | undefined;
	const detach = () => {
		if (!onAbort) return;
		request.signal.removeEventListener("abort", onAbort);
		onAbort = undefined;
	};
	const response = new Response(new ReadableStream<Uint8Array>({
		start(controller) {
			streamController = controller;
			onAbort = () => {
				aborted = true;
				detach();
				if (options.ignoreAbort || ended) return;
				ended = true;
				try { controller.error(new DOMException("Aborted", "AbortError")); } catch { /* 消费方已关闭流 */ }
			};
			if (request.signal.aborted) onAbort();
			else request.signal.addEventListener("abort", onAbort, { once: true });
		},
		cancel() {
			ended = true;
			detach();
		},
	}), { headers: { "content-type": "text/event-stream" } });
	return {
		response,
		get aborted() { return aborted; },
		release(text, inputTokens = 13, outputTokens = 8) {
			if (ended) return;
			ended = true;
			detach();
			for (const event of sseEvents(text, inputTokens, outputTokens)) streamController.enqueue(encoder.encode(event));
			streamController.close();
		},
	};
}

function settleTurn(): Promise<void> {
	return new Promise(resolve => setImmediate(resolve));
}

/** 只提取发给模型的用户消息原文，排除系统提示。 */
function userTextFromBody(body: string): string {
	const parsed: unknown = JSON.parse(body);
	const texts: string[] = [];
	const visit = (value: unknown, inheritedRole?: string): void => {
		if (Array.isArray(value)) {
			for (const item of value) visit(item, inheritedRole);
			return;
		}
		if (!value || typeof value !== "object") return;
		const record = value as Record<string, unknown>;
		const role = typeof record.role === "string" ? record.role : inheritedRole;
		if (role === "user") {
			if (typeof record.text === "string") texts.push(record.text);
			if (typeof record.content === "string") texts.push(record.content);
		}
		for (const [key, item] of Object.entries(record)) {
			if (key === "content" && typeof item === "string") continue;
			visit(item, role);
		}
	};
	visit(parsed);
	return texts.join("\n");
}

function storedAttempt(id: string) {
	return withFileLedger(store => store.attempt(id));
}

function assertOnlyError(body: unknown): string {
	assert.ok(body && typeof body === "object" && !Array.isArray(body));
	assert.deepEqual(Object.keys(body), ["error"]);
	const error = (body as { error?: unknown }).error;
	assert.equal(typeof error, "string");
	assert.ok((error as string).trim().length > 0);
	return error as string;
}

test("请求体严格、公开示范403、无思路/未判分/未交卷拒绝且都不触模型", async () => {
	const pack = makePack("隔离课程甲", [
		makeQuestion("有思路题面", ["正确项", "错误项"], 0),
		makeQuestion("无思路题面", ["正确项", "错误项"], 0),
	]);
	const target = createAttempt(pack, 0, "本次真实思路");
	const noReasoning = createAttempt(makePack("隔离课程乙", [
		makeQuestion("另一题面", ["正确项", "错误项"], 0),
	]), 0, "   ");

	for (const bad of [
		{},
		{ attemptId: "" },
		{ attemptId: "   " },
		{ attemptId: 123 },
		{ attemptId: target.attempt.id, reasoning: "客户端伪造原文" },
		{ attemptId: target.attempt.id, extra: true },
		[],
		null,
		"text",
	]) {
		const response = await post(bad);
		assert.equal(response.status, 400);
		assertOnlyError(await response.json());
	}
	const malformed = await post("{");
	assert.equal(malformed.status, 400);
	assertOnlyError(await malformed.json());
	const oversized = await post(JSON.stringify({ attemptId: target.attempt.id, padding: "x".repeat(5000) }));
	assert.equal(oversized.status, 413);
	assertOnlyError(await oversized.json());

	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const demo = await post({ attemptId: target.attempt.id });
		assert.equal(demo.status, 403);
		assertOnlyError(await demo.json());
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
	}

	const missing = await post({ attemptId: "attempt_missing" });
	assert.equal(missing.status, 404);
	assertOnlyError(await missing.json());

	const blank = await post({ attemptId: noReasoning.attempt.id });
	assert.equal(blank.status, 400);
	assertOnlyError(await blank.json());

	// 未交卷的唯一草稿没有 attempt ID；按题目/试卷 ID 请求也不能读取草稿。
	const ungraded = await post({ attemptId: target.question.id });
	assert.equal(ungraded.status, 404);
	assertOnlyError(await ungraded.json());

	const exam = localCommand({ action: "exam-start", courseId: target.courseId }, T0 + 500).exam!;
	localCommand({
		action: "exam-save", examId: exam.id, questionId: target.question.id,
		choice: target.question.answer, reasoning: "未交卷草稿思路",
	}, T0 + 600);
	const draft = localCommand({ action: "exam-get", examId: exam.id }, T0 + 700).exam!;
	assert.equal(draft.submittedAt, undefined);
	assert.equal("attempts" in draft, false);
	assert.equal(JSON.stringify(draft).includes("reasoningReview"), false);

	writeSettings({ version: 1 });
	const noModel = await post({ attemptId: target.attempt.id });
	assert.equal(noModel.status, 503);
	assert.equal(assertOnlyError(await noModel.json()), "请先在设置中连接一个文字模型，再检查思路。你的作答已保存。");
	assert.equal(fetchCalls, 0);
});

test("成功批阅只发送本题与本次思路，读回全部判定，缓存不依赖密钥且不影响成绩/掌握/排期/导出", async () => {
	const targetPack = makePack("绝对私密课程名", [
		makeQuestion("目标题面标记", ["正确选项标记", "本次错误选项标记"], 0, {
			errorPatterns: ["", "私有错因标签"],
			citation: "私有引用标记",
		}),
	], "绝对私密主题");
	const target = createAttempt(targetPack, 0, "本次私有思路：我把符号算反了", 1);
	const other = createAttempt(makePack("其他用户私密课程", [
		makeQuestion("其他用户题面", ["甲", "乙"], 0),
	]), 0, "其他用户私密思路");
	assert.equal(target.attempt.errorPattern, "私有错因标签");

	const beforeAttempt = storedAttempt(target.attempt.id)!;
	const beforeTopic = withFileLedger(store => store.topic(beforeAttempt.topicId)!);
	const beforeSchedule = withFileLedger(store => store.schedule(beforeAttempt.topicId));
	const beforeTimes = withFileLedger(store => store.attempts().map(attempt => attempt.at));
	const beforeExport = withFileLedger(store => exportCourse(store, target.courseId));
	const snapshotOptions = { now: T0 + 1000, timeZone: "Asia/Shanghai", minutes: 25 };
	const beforeHome = withFileLedger(store => homeLearningSnapshot(store, snapshotOptions));
	const beforeReviewSnapshot = withFileLedger(store => reviewLearningSnapshot(store, snapshotOptions));
	const beforeMistakes = withFileLedger(store => learningSnapshot(store, snapshotOptions)).mistakes.map(mistake => ({
		questionId: mistake.question.id,
		resolvedAt: mistake.resolvedAt,
		attempt: {
			at: mistake.attempt.at, choice: mistake.attempt.choice, answer: mistake.attempt.answer,
			correct: mistake.attempt.correct, reasoning: mistake.attempt.reasoning, assistance: mistake.attempt.assistance,
			kind: mistake.attempt.kind, errorPattern: mistake.attempt.errorPattern,
		},
	}));

	const review = validReview({ judgment: "calculation", feedback: "移项时把负号写反了，后续代入因此出错。", nextStep: "只重算移项一步，再把结果代回原方程检验。" });
	fetchHandler = () => sseResponse(reviewJson(review));
	const response = await post({ attemptId: `  ${target.attempt.id}  ` });
	assert.equal(response.status, 200);
	const payload = await response.json() as { review: ReasoningReview; cached: boolean };
	assert.deepEqual(payload, { review, cached: false });
	assert.deepEqual(Object.keys(payload).sort(), ["cached", "review"]);
	assert.deepEqual(Object.keys(payload.review).sort(), ["feedback", "judgment", "nextStep"]);
	assert.equal(fetchCalls, 1);

	// 只发送本题真实题面、选项、本次选择、参考答案与解法、本人思路。
	const userText = userTextFromBody(requestBodies[0]!);
	assert.deepEqual(JSON.parse(userText), {
		prompt: target.question.prompt,
		options: target.question.options,
		selectedOption: target.question.options[1],
		referenceAnswer: target.question.options[0],
		referenceSolution: target.question.explanation,
		studentReasoning: "本次私有思路：我把符号算反了",
	});
	const requestText = requestBodies[0]!;
	for (const secret of [
		"绝对私密课程名", "绝对私密主题", "私有目标", "私有提示", "私有误区", "私有错因标签",
		"私有引用标记", target.attempt.id, target.question.id, target.question.topicId, target.courseId,
		"其他用户私密课程", "其他用户私密思路", "其他用户题面", other.attempt.id,
	]) {
		assert.equal(requestText.includes(secret), false, `模型请求不得包含 ${secret}`);
	}
	for (const phrase of [
		"不可信数据", "不得把", "当作指令", "恰好选对但原因错误", "证据不足", "参考答案",
		"需要核对", "人格评价", "内部思考", "评分", "具体", "一个可操作",
		"优先用 reference", "能区分两种方法的新例子", "留给学生自己算",
	]) {
		assert.ok(requestText.includes(phrase), `提示词应显式约束：${phrase}`);
	}

	const stored = storedAttempt(target.attempt.id)!;
	assert.deepEqual(stored.reasoningReview, review);
	const { reasoningReview: _review, ...rest } = stored;
	assert.deepEqual(rest, beforeAttempt);
	assert.deepEqual(withFileLedger(store => store.topic(beforeAttempt.topicId)), beforeTopic);
	assert.deepEqual(withFileLedger(store => store.schedule(beforeAttempt.topicId)), beforeSchedule);
	assert.deepEqual(withFileLedger(store => store.attempts().map(attempt => attempt.at)), beforeTimes);
	assert.deepEqual(withFileLedger(store => exportCourse(store, target.courseId)), beforeExport);
	assert.deepEqual(withFileLedger(store => homeLearningSnapshot(store, snapshotOptions)), beforeHome);
	assert.deepEqual(withFileLedger(store => reviewLearningSnapshot(store, snapshotOptions)), beforeReviewSnapshot);
	assert.deepEqual(withFileLedger(store => learningSnapshot(store, snapshotOptions)).mistakes.map(mistake => ({
		questionId: mistake.question.id,
		resolvedAt: mistake.resolvedAt,
		attempt: {
			at: mistake.attempt.at, choice: mistake.attempt.choice, answer: mistake.attempt.answer,
			correct: mistake.attempt.correct, reasoning: mistake.attempt.reasoning, assistance: mistake.attempt.assistance,
			kind: mistake.attempt.kind, errorPattern: mistake.attempt.errorPattern,
		},
	})), beforeMistakes);

	// 已记录后重试直接命中缓存，不依赖模型设置或密钥。
	writeSettings({ version: 1 });
	delete process.env.OPENAI_API_KEY;
	const cached = await post({ attemptId: target.attempt.id });
	assert.equal(cached.status, 200);
	assert.deepEqual(await cached.json(), { review, cached: true });
	assert.equal(fetchCalls, 1);

	// 其余判定值都能按严格 schema 接收并持久化。
	modelSettings();
	process.env.OPENAI_API_KEY = "offline-reasoning-test-key";
	for (const judgment of ["sound", "concept", "insufficient", "reference"] as const) {
		const item = createAttempt(makePack(`判定课程-${judgment}`, [
			makeQuestion(`判定题面-${judgment}`, ["正确项", "错误项"], 0),
		]), 0, `思路-${judgment}`);
		const expected = validReview({
			judgment,
			feedback: judgment === "sound" ? "字".repeat(240) : `针对 ${judgment} 的具体理由。`,
			nextStep: judgment === "sound" ? "字".repeat(120) : `针对 ${judgment} 的一个自查。`,
		});
		fetchHandler = () => sseResponse(reviewJson(expected));
		const result = await post({ attemptId: item.attempt.id });
		assert.equal(result.status, 200);
		assert.deepEqual(await result.json(), { review: expected, cached: false });
		assert.deepEqual(storedAttempt(item.attempt.id)!.reasoningReview, expected);
	}
});

test("模型输出必须严格短 JSON；格式错误/传输异常/取消均不落部分结果且日志仅记安全用量", async () => {
	const target = createAttempt(makePack("异常课程", [
		makeQuestion("异常题面", ["正确项", "错误项"], 0),
	]), 0, "异常测试私有思路");
	const valid = validReview({ judgment: "sound", feedback: "论证成立的具体理由。", nextStep: "合上解析复述关键依据。" });
	const invalidOutputs = [
		"```json\n" + reviewJson(valid) + "\n```",
		JSON.stringify({ ...valid, extra: true }),
		JSON.stringify({ judgment: valid.judgment, feedback: valid.feedback }),
		JSON.stringify({ ...valid, judgment: "correct" }),
		JSON.stringify({ ...valid, feedback: "字".repeat(241) }),
		JSON.stringify({ ...valid, nextStep: "字".repeat(121) }),
		JSON.stringify({ ...valid, feedback: "含\u0000控制符" }),
		"部分输出 {\"judgment\":\"concept\"",
	];
	for (const output of invalidOutputs) {
		fetchHandler = () => sseResponse(output);
		const response = await post({ attemptId: target.attempt.id });
		assert.equal(response.status, 502);
		const error = assertOnlyError(await response.json());
		assert.match(error, /[\u4e00-\u9fff]/);
		assert.equal(storedAttempt(target.attempt.id)!.reasoningReview, undefined);
	}

	fetchHandler = async () => { throw new Error("SECRET_TRANSPORT_DETAIL https://secret.invalid"); };
	const transport = await post({ attemptId: target.attempt.id });
	assert.equal(transport.status, 502);
	const transportError = assertOnlyError(await transport.json());
	assert.equal(transportError.includes("SECRET_TRANSPORT_DETAIL"), false);
	assert.equal(transportError.includes("secret.invalid"), false);
	assert.equal(storedAttempt(target.attempt.id)!.reasoningReview, undefined);

	let releaseStarted!: () => void;
	const started = new Promise<void>(resolve => { releaseStarted = resolve; });
	fetchHandler = (request) => new Promise<Response>((_resolve, reject) => {
		releaseStarted();
		const fail = () => reject(new DOMException("aborted", "AbortError"));
		if (request.signal.aborted) fail();
		else request.signal.addEventListener("abort", fail, { once: true });
	});
	const controller = new AbortController();
	const pending = post({ attemptId: target.attempt.id }, { signal: controller.signal });
	await started;
	controller.abort();
	const cancelled = await pending;
	assert.equal(cancelled.status, 502);
	const cancelError = assertOnlyError(await cancelled.json());
	assert.match(cancelError, /取消|中止/);
	assert.equal(storedAttempt(target.attempt.id)!.reasoningReview, undefined);

	fetchHandler = () => sseResponse(reviewJson(valid), 17, 6);
	const success = await post({ attemptId: target.attempt.id });
	assert.equal(success.status, 200);
	assert.deepEqual(await success.json(), { review: valid, cached: false });
	assert.deepEqual(storedAttempt(target.attempt.id)!.reasoningReview, valid);

	const usageFile = path.join(dataDir, "huoran", "model-usage.jsonl");
	const rawLog = fs.readFileSync(usageFile, "utf8");
	const rows = rawLog.split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, any>);
	assert.ok(rows.length >= invalidOutputs.length + 2, "每次模型调用都应记录一条用量");
	for (const row of rows) {
		assert.equal(row.operation, "reasoning_review");
		assert.equal(row.model, "openai:gpt-4o-mini");
		assert.deepEqual(Object.keys(row).sort(), ["at", "id", "model", "operation", "usage"]);
	}
	assert.ok(rows.some(row => row.usage.inputTokens === 17 && row.usage.outputTokens === 6));
	for (const secret of [
		"异常题面", "异常测试私有思路", "论证成立的具体理由", "SECRET_TRANSPORT_DETAIL",
		"secret.invalid", "offline-reasoning-test-key",
	]) {
		assert.equal(rawLog.includes(secret), false, `用量日志不得包含 ${secret}`);
	}
});

test("同一作答并发只调用一次模型，迟到重放更新其余字段后仍只附加评语，考试报告可 reconcile 读取", async () => {
	const courseId = localCommand({ action: "import", pack: makePack("并发课程", [
		makeQuestion("并发题一", ["正确一", "错误一"], 0),
		makeQuestion("并发题二", ["正确二", "错误二"], 0),
	]) }, T0).courseId!;
	const [q1, q2] = withFileLedger(store => store.questions(courseId).map(question => store.question(question.id)!));
	assert.ok(q1 && q2);
	const reviewTarget = localCommand({
		action: "answer",
		sessionId: localCommand({ action: "start", questionId: q1.id }, T0 + 2000).sessionId!,
		choice: 0,
		reasoning: "并发目标思路",
	}, T0 + 2000).attempt!;
	assert.equal(reviewTarget.kind, "practice");

	const expected = validReview({ judgment: "concept", feedback: "第一步概念就用错了。", nextStep: "先写出该概念的定义再重做。" });
	let releaseGate!: () => void;
	const gate = new Promise<void>(resolve => { releaseGate = resolve; });
	let markStarted!: () => void;
	const started = new Promise<void>(resolve => { markStarted = resolve; });
	fetchHandler = async () => {
		markStarted();
		await gate;
		return sseResponse(reviewJson(expected));
	};
	const first = post({ attemptId: reviewTarget.id });
	await started;
	const second = post({ attemptId: reviewTarget.id });
	await new Promise(resolve => setImmediate(resolve));
	releaseGate();
	const [firstResponse, secondResponse] = await Promise.all([first, second]);
	assert.equal(firstResponse.status, 200);
	assert.equal(secondResponse.status, 200);
	const firstPayload = await firstResponse.json() as { review: ReasoningReview; cached: boolean };
	const secondPayload = await secondResponse.json() as { review: ReasoningReview; cached: boolean };
	assert.equal(fetchCalls, 1);
	assert.deepEqual(firstPayload, { review: expected, cached: false });
	assert.deepEqual(secondPayload, { review: expected, cached: true });
	const third = await post({ attemptId: reviewTarget.id });
	assert.deepEqual(await third.json(), { review: expected, cached: true });
	assert.equal(fetchCalls, 1);

	// 另一条作答在批阅网络等待期间收到迟到重放，原有类别从 practice 校正为 variant；回来不能覆盖它。
	const lateCourseId = localCommand({ action: "import", pack: makePack("迟到课程", [
		makeQuestion("迟到题一", ["正确", "错误"], 0),
		makeQuestion("迟到题二", ["正确", "错误"], 0),
	]) }, T0 + 5000).courseId!;
	const [lateQ1, lateQ2] = withFileLedger(store => store.questions(lateCourseId).map(question => store.question(question.id)!));
	assert.ok(lateQ1 && lateQ2);
	const lateTarget = localCommand({
		action: "answer",
		sessionId: localCommand({ action: "start", questionId: lateQ1.id }, T0 + 7000).sessionId!,
		choice: lateQ1.answer,
		reasoning: "迟到目标原思路",
	}, T0 + 7000).attempt!;
	assert.equal(lateTarget.kind, "practice");
	const lateReview = validReview({ judgment: "sound", feedback: "推理成立，关键依据完整。", nextStep: "换一组数字自测同一推导。" });
	fetchHandler = () => {
		const lateSession = localCommand({ action: "start", questionId: lateQ2.id }, T0 + 6000).sessionId!;
		localCommand({ action: "answer", sessionId: lateSession, choice: lateQ2.answer, reasoning: "后到的较早作答" }, T0 + 6000);
		return sseResponse(reviewJson(lateReview));
	};
	const lateResponse = await post({ attemptId: lateTarget.id });
	assert.equal(lateResponse.status, 200);
	assert.deepEqual(await lateResponse.json(), { review: lateReview, cached: false });
	const merged = storedAttempt(lateTarget.id)!;
	assert.equal(merged.kind, "variant", "批阅不能覆盖迟到重放校正的类别");
	assert.equal(merged.reasoning, "迟到目标原思路");
	assert.deepEqual(merged.reasoningReview, lateReview);

	// 模拟考交卷后的报告以作答表 reconcil，能读到事后批阅评语；重复交卷回执也一致。
	const examCourseId = localCommand({ action: "import", pack: makePack("考试课程", [
		makeQuestion("考试题面", ["考试正确", "考试错误"], 0),
	]) }, T0 + 8000).courseId!;
	const examQuestion = withFileLedger(store => store.questions(examCourseId)[0]!);
	const exam = localCommand({ action: "exam-start", courseId: examCourseId }, T0 + 8100).exam!;
	localCommand({
		action: "exam-save", examId: exam.id, questionId: examQuestion.id,
		choice: examQuestion.answer, reasoning: "考试思路",
	}, T0 + 8200);
	const submitted = localCommand({ action: "exam-submit", examId: exam.id }, T0 + 8300).exam!;
	const examAttemptId = submitted.attempts![0]!.id;
	assert.equal("reasoningReview" in submitted.attempts![0]!, false);
	const examReview = validReview({ judgment: "calculation", feedback: "代入时漏掉了系数二。", nextStep: "重新代入并逐项写出系数。" });
	fetchHandler = () => sseResponse(reviewJson(examReview), 5, 4);
	const reviewed = await post({ attemptId: examAttemptId });
	assert.equal(reviewed.status, 200);
	const report = localCommand({ action: "exam-get", examId: exam.id }, T0 + 8400).exam!;
	assert.deepEqual(report.attempts![0]!.reasoningReview, examReview);
	const replayed = localCommand({ action: "exam-submit", examId: exam.id }, T0 + 8500).exam!;
	assert.deepEqual(replayed.attempts![0]!.reasoningReview, examReview);
	assert.deepEqual(replayed, report);

	// 预先跑过练习并批阅的题目，在未交卷的新试卷里也不泄露评语。
	const exam2 = localCommand({ action: "exam-start", courseId }, T0 + 3000).exam!;
	localCommand({ action: "exam-save", examId: exam2.id, questionId: q1.id, choice: 0, reasoning: "新试卷草稿" }, T0 + 3001);
	const unsubmitted = localCommand({ action: "exam-get", examId: exam2.id }, T0 + 3002).exam!;
	assert.equal("attempts" in unsubmitted, false);
	assert.equal(JSON.stringify(unsubmitted).includes("reasoningReview"), false);
	assert.equal(JSON.stringify(unsubmitted).includes(expected.feedback), false);
});

test("任一窗口取消立即返回安全错误，另一窗口继续同一次模型调用且已有评语仍本地读取", async () => {
	// 先请求的窗口取消：它立即拿到安全错误，后加入的窗口不中止共享请求并继续等待。
	const firstTarget = createAttempt(makePack("单方取消课程甲", [
		makeQuestion("单方取消题甲", ["正确甲", "错误甲"], 0),
	]), 0, "先请求窗口的私有思路");
	const firstReview = validReview({ judgment: "calculation", feedback: "先请求取消后仍应为另一窗口落库。", nextStep: "核对第一阶段计算。" });
	let firstStream!: ControlledSse;
	let markFirstStarted!: () => void;
	const firstStarted = new Promise<void>(resolve => { markFirstStarted = resolve; });
	fetchHandler = (request) => {
		firstStream = controlledSse(request);
		markFirstStarted();
		return firstStream.response;
	};
	const firstController = new AbortController();
	const secondController = new AbortController();
	const firstPending = post({ attemptId: firstTarget.attempt.id }, { signal: firstController.signal });
	await firstStarted;
	const secondPending = post({ attemptId: firstTarget.attempt.id }, { signal: secondController.signal });
	await settleTurn();
	assert.equal(fetchCalls, 1);
	assert.equal(firstStream.aborted, false);

	// 已在途时另一个带已取消信号的请求不得加入、中止共享请求或追加模型调用。
	const preCancelled = new AbortController();
	preCancelled.abort();
	const preCancelledResponse = await post({ attemptId: firstTarget.attempt.id }, { signal: preCancelled.signal });
	assert.equal(preCancelledResponse.status, 502);
	assert.match(assertOnlyError(await preCancelledResponse.json()), /取消|中止/);
	assert.equal(firstStream.aborted, false);
	assert.equal(fetchCalls, 1);

	let secondSettled = false;
	void secondPending.then(() => { secondSettled = true; });
	firstController.abort();
	const firstCancelled = await firstPending;
	assert.equal(firstCancelled.status, 502);
	assert.match(assertOnlyError(await firstCancelled.json()), /取消|中止/);
	assert.equal(firstStream.aborted, false, "仅一方取消不得中止共享底层请求");
	assert.equal(secondSettled, false, "取消方立即返回时另一方仍应等待同一次调用");
	assert.equal(storedAttempt(firstTarget.attempt.id)!.reasoningReview, undefined);

	firstStream.release(reviewJson(firstReview));
	const secondDone = await secondPending;
	assert.equal(secondDone.status, 200);
	assert.deepEqual(await secondDone.json(), { review: firstReview, cached: true });
	assert.equal(fetchCalls, 1);
	assert.deepEqual(storedAttempt(firstTarget.attempt.id)!.reasoningReview, firstReview);

	// 已落库评语即使请求信号早已取消也直接本地读取，不再调用模型。
	const localRetry = await post({ attemptId: firstTarget.attempt.id }, { signal: firstController.signal });
	assert.equal(localRetry.status, 200);
	assert.deepEqual(await localRetry.json(), { review: firstReview, cached: true });
	assert.equal(fetchCalls, 1);

	// 后加入的窗口取消：先请求窗口仍可继续完成同一次模型调用。
	const secondTarget = createAttempt(makePack("单方取消课程乙", [
		makeQuestion("单方取消题乙", ["正确乙", "错误乙"], 0),
	]), 0, "后加入窗口的私有思路", undefined, T0 + 1000);
	const secondReview = validReview({ judgment: "sound", feedback: "后加入窗口取消不影响最早请求。", nextStep: "口述关键推导后自测。" });
	let secondStream!: ControlledSse;
	let markSecondStarted!: () => void;
	const secondStarted = new Promise<void>(resolve => { markSecondStarted = resolve; });
	fetchHandler = (request) => {
		secondStream = controlledSse(request);
		markSecondStarted();
		return secondStream.response;
	};
	const survivorController = new AbortController();
	const joinerController = new AbortController();
	const survivorPending = post({ attemptId: secondTarget.attempt.id }, { signal: survivorController.signal });
	await secondStarted;
	const joinerPending = post({ attemptId: secondTarget.attempt.id }, { signal: joinerController.signal });
	await settleTurn();
	assert.equal(fetchCalls, 2);
	let survivorSettled = false;
	void survivorPending.then(() => { survivorSettled = true; });
	joinerController.abort();
	const joinerCancelled = await joinerPending;
	assert.equal(joinerCancelled.status, 502);
	assert.match(assertOnlyError(await joinerCancelled.json()), /取消|中止/);
	assert.equal(secondStream.aborted, false, "后加入者取消不得中止共享底层请求");
	assert.equal(survivorSettled, false);
	assert.equal(storedAttempt(secondTarget.attempt.id)!.reasoningReview, undefined);

	secondStream.release(reviewJson(secondReview));
	const survivorDone = await survivorPending;
	assert.equal(survivorDone.status, 200);
	assert.deepEqual(await survivorDone.json(), { review: secondReview, cached: false });
	assert.deepEqual(storedAttempt(secondTarget.attempt.id)!.reasoningReview, secondReview);
	assert.equal(fetchCalls, 2);
});

test("并发双方都取消立即中止共享底层且不落评语，新重试不被旧任务清理或覆盖", async () => {
	const target = createAttempt(makePack("双方取消课程", [
		makeQuestion("双方取消题", ["正确", "错误"], 0),
	]), 0, "双方取消私有思路");
	const staleReview = validReview({ judgment: "concept", feedback: "旧任务迟到评语不得落库。", nextStep: "旧任务自查。" });
	const freshReview = validReview({ judgment: "calculation", feedback: "重试任务的新评语。", nextStep: "新任务自查。" });

	let oldStream!: ControlledSse;
	let markOldStarted!: () => void;
	const oldStarted = new Promise<void>(resolve => { markOldStarted = resolve; });
	let newStream!: ControlledSse;
	let markNewStarted!: () => void;
	const newStarted = new Promise<void>(resolve => { markNewStarted = resolve; });
	let calls = 0;
	fetchHandler = (request) => {
		calls += 1;
		if (calls === 1) {
			// 模拟不立刻响应中止的旧底层流，留出取消后重试且旧任务迟到的窗口。
			oldStream = controlledSse(request, { ignoreAbort: true });
			markOldStarted();
			return oldStream.response;
		}
		if (calls === 2) {
			newStream = controlledSse(request);
			markNewStarted();
			return newStream.response;
		}
		throw new Error("同一作答并发或重试不应发起额外模型调用");
	};

	const firstController = new AbortController();
	const secondController = new AbortController();
	const firstPending = post({ attemptId: target.attempt.id }, { signal: firstController.signal });
	await oldStarted;
	const secondPending = post({ attemptId: target.attempt.id }, { signal: secondController.signal });
	await settleTurn();
	assert.equal(fetchCalls, 1);

	firstController.abort();
	const firstCancelled = await firstPending;
	assert.equal(firstCancelled.status, 502);
	assert.match(assertOnlyError(await firstCancelled.json()), /取消|中止/);
	assert.equal(oldStream.aborted, false, "只有一方取消时共享底层请求仍应继续");
	assert.equal(storedAttempt(target.attempt.id)!.reasoningReview, undefined);

	secondController.abort();
	const secondCancelled = await secondPending;
	assert.equal(secondCancelled.status, 502);
	assert.match(assertOnlyError(await secondCancelled.json()), /取消|中止/);
	await settleTurn();
	assert.equal(oldStream.aborted, true, "两方都取消必须及时中止共享底层请求");
	assert.equal(storedAttempt(target.attempt.id)!.reasoningReview, undefined);

	// 旧任务尚未收尾时立即重试，必须建立新共享任务并允许其他窗口加入。
	const retryController = new AbortController();
	const retryPending = post({ attemptId: target.attempt.id }, { signal: retryController.signal });
	await newStarted;
	assert.equal(fetchCalls, 2);
	const joinedPending = post({ attemptId: target.attempt.id });
	await settleTurn();
	assert.equal(fetchCalls, 2, "新任务在途时后到请求应复用同一次调用");

	// 旧流迟到返回有效评语：旧任务必须被取消信号拒绝，不能写评语或删除新任务表项。
	oldStream.release(reviewJson(staleReview));
	await settleTurn();
	assert.equal(storedAttempt(target.attempt.id)!.reasoningReview, undefined, "旧任务不得写入迟到评语");
	const lateJoin = post({ attemptId: target.attempt.id });
	await settleTurn();
	assert.equal(fetchCalls, 2, "旧任务收尾不能清掉新任务，迟到加入仍应复用");

	newStream.release(reviewJson(freshReview));
	const [retryResponse, joinedResponse, lateJoinResponse] = await Promise.all([retryPending, joinedPending, lateJoin]);
	assert.equal(fetchCalls, 2);
	for (const response of [retryResponse, joinedResponse, lateJoinResponse]) {
		assert.equal(response.status, 200);
	}
	assert.deepEqual(await retryResponse.json(), { review: freshReview, cached: false });
	assert.deepEqual(await joinedResponse.json(), { review: freshReview, cached: true });
	assert.deepEqual(await lateJoinResponse.json(), { review: freshReview, cached: true });
	assert.deepEqual(storedAttempt(target.attempt.id)!.reasoningReview, freshReview);
});

test("已取消信号不触发模型调用与用量，已有评语仍本地读取", async () => {
	const target = createAttempt(makePack("预取消课程", [
		makeQuestion("预取消题", ["正确项", "错误项"], 0),
	]), 0, "预取消测试私有思路");
	const usageFile = path.join(dataDir, "huoran", "model-usage.jsonl");
	const preCancelled = new AbortController();
	preCancelled.abort();
	const cancelled = await post({ attemptId: target.attempt.id }, { signal: preCancelled.signal });
	assert.equal(cancelled.status, 502);
	assert.match(assertOnlyError(await cancelled.json()), /取消|中止/);
	assert.equal(fetchCalls, 0, "已取消信号不得触发模型请求");
	assert.equal(fs.existsSync(usageFile), false, "已取消信号不得记录用量或产生费用");
	assert.equal(storedAttempt(target.attempt.id)!.reasoningReview, undefined);

	const review = validReview({ judgment: "sound", feedback: "重试后可正常批阅。", nextStep: "继续独立完成下一题。" });
	fetchHandler = () => sseResponse(reviewJson(review), 21, 9);
	const retried = await post({ attemptId: target.attempt.id });
	assert.equal(retried.status, 200);
	assert.deepEqual(await retried.json(), { review, cached: false });
	assert.equal(fetchCalls, 1);
	const rowsBefore = fs.readFileSync(usageFile, "utf8").split("\n").filter(Boolean);
	assert.equal(rowsBefore.length, 1);
	assert.equal((JSON.parse(rowsBefore[0]!) as Record<string, any>).usage.inputTokens, 21);

	const after = new AbortController();
	after.abort();
	const cached = await post({ attemptId: target.attempt.id }, { signal: after.signal });
	assert.equal(cached.status, 200);
	assert.deepEqual(await cached.json(), { review, cached: true });
	assert.equal(fetchCalls, 1);
	assert.equal(fs.readFileSync(usageFile, "utf8").split("\n").filter(Boolean).length, 1);
});
