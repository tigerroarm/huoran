import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";
import { NumericConsistencyError, verifyNumericConsistency } from "../src/server/learning-numeric.ts";

// 在加载服务端模块前隔离数据目录、凭据与配置；测试全程离线。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-generation-numeric-"));
const dataDir = path.join(root, "data");
const envKeys = ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "LH_IGNORE_ENV_KEYS", "OPENAI_API_KEY"] as const;
const previousEnv = new Map<string, string | undefined>();
for (const key of envKeys) previousEnv.set(key, process.env[key]);
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
process.env.OPENAI_API_KEY = "offline-numeric-generation-test-key";

const originalFetch = globalThis.fetch;
const offlineFetch: typeof fetch = async () => {
	throw new Error("Unexpected network in numeric generation tests");
};
globalThis.fetch = offlineFetch;

const { runLearningCommand } = await import("../src/server/learning-service.ts");
const { LearningError } = await import("../src/server/learning-session.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { writeSettings } = await import("../src/store/settings.ts");

after(() => {
	globalThis.fetch = originalFetch;
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
	writeSettings({ version: 1 });
	globalThis.fetch = offlineFetch;
});

function expectNumericReject(work: () => void, pattern?: RegExp) {
	assert.throws(work, (error: unknown) => {
		if (!(error instanceof NumericConsistencyError)) return false;
		return /[\u4e00-\u9fff]/.test(error.message)
			&& /重新生成/.test(error.message)
			&& (!pattern || pattern.test(error.message));
	});
}

test("数值一致性单元校验：放行精确题、保留零与非零区分并拒绝重复和歧义", () => {
	assert.doesNotThrow(() => verifyNumericConsistency(["1/2", "3/4", "1"], 1, "1/2 + 1/4"));
	assert.doesNotThrow(() => verifyNumericConsistency(["-0", "1e-300", "1"], 0, "0"));
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "1e-300", "2"], 0, "0"));
	// 精确有理数只接受真正相等的值，不放宽到 0.333333 这类近似值。
	assert.doesNotThrow(() => verifyNumericConsistency(["0.1 + 0.2", "1/3", "2"], 0, "0.3"));
	assert.doesNotThrow(() => verifyNumericConsistency(["1/3", "0.33", "1"], 0, "1/3"));
	// 0 与精确非零微小数严格区分；0.1+0.2-0.3 精确为 0；0e-27 不是下溢。
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "1", "2"], 0, "0.1 + 0.2 - 0.3"));
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "1", "2"], 0, "0e-27"));
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "1e-220 * 1e-220", "2"], 1, "1e-220 * 1e-220"));
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "1e-320", "2"], 1, "1e-320"));
	// 精确大整数中间量、科学计数、分数、负指数与 ** 乘方均按精确值核对。
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "1", "2"], 1, "(10^16+1)-10^16"));
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "125", "2"], 1, "1.25e2"));
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "1/4", "2"], 1, "-1/2 + 3/4"));
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "1/8", "2"], 1, "2^-3"));
	assert.doesNotThrow(() => verifyNumericConsistency(["0", "8", "2"], 1, "2 ** 3"));
	// 大数量级下的相邻精确整数必须保持可区分，不能按固定相对容差判重。
	assert.doesNotThrow(() => verifyNumericConsistency(
		["1000000000000000", "1000000000000001", "0"], 1, "1000000000000000 + 1",
	));
	assert.doesNotThrow(() => verifyNumericConsistency(
		["9007199254740990", "9007199254740991", "0"], 1, "9007199254740991",
	));

	expectNumericReject(() => verifyNumericConsistency(["1/2", "3/4", "1"], 0, "1/2 + 1/4"), /唯一|不一致/);
	expectNumericReject(() => verifyNumericConsistency(["1/2", "3/4", "1"], 1, "5/4"), /唯一|不一致/);
	expectNumericReject(() => verifyNumericConsistency(["0", "1", "2"], 0, "1e-300"), /唯一|不一致/);
	expectNumericReject(() => verifyNumericConsistency(["1/2", "0.5", "3/4"], 0, "0.5"), /重复/);
	expectNumericReject(() => verifyNumericConsistency(["0.1 + 0.2", "0.3", "1"], 0, "0.3"), /重复/);
	// 原 ULP 判别漏过的精确差异必须拒绝。
	expectNumericReject(() => verifyNumericConsistency(["0", "1", "2"], 0, "1e-220 * 1e-220"), /唯一|不一致/);
	expectNumericReject(() => verifyNumericConsistency(["0", "1", "2"], 0, "(10^16+1)-10^16"), /唯一|不一致/);
	expectNumericReject(() => verifyNumericConsistency(["0.3", "1", "2"], 0, "0.30000000000000004"), /唯一|不一致/);
	expectNumericReject(() => verifyNumericConsistency(["0", "0e-27", "1"], 0, "0"), /重复/);
	expectNumericReject(() => verifyNumericConsistency(["0", "0.1 + 0.2 - 0.3", "2"], 0, "0"), /重复/);
	expectNumericReject(() => verifyNumericConsistency(["1/2", "3/4", "1"], 1, null), /计算式/);
	expectNumericReject(() => verifyNumericConsistency(["1/2", "3/4", "1"], 1, "   "), /计算式/);
	expectNumericReject(() => verifyNumericConsistency(["1/2", "", "1"], 0, "1/2"), /不能为空/);
});

test("数值一致性单元校验：拒绝时错误消息为可重试中文且不泄漏计算式", () => {
	const calculation = "123456789 + 987654321";
	assert.throws(
		() => verifyNumericConsistency(["0", "1", "2"], 0, calculation),
		(error: unknown) => error instanceof NumericConsistencyError
			&& /重新生成/.test(error.message)
			&& !error.message.includes(calculation)
			&& !error.message.includes("123456789"),
	);
});

test("数值一致性单元校验：拒绝不支持语法、非有限值、不安全大数和下溢歧义", () => {
	for (const [options, answer, calculation] of [
		[["1/0", "1", "2"], 0, "1"],
		[["sqrt(-1)", "1", "2"], 0, "1"],
		[["1e309", "1", "2"], 0, "1"],
		[["2 + x", "1", "2"], 0, "1"],
		[["2m", "1", "2"], 0, "1"],
		[["≈ 0.75", "1", "2"], 0, "1"],
		[["1/2", "3/4", "1"], 1, "1/0"],
		[["1/2", "3/4", "1"], 1, "10^400"],
		[["1", "2", "3"], 0, "0^0"],
		[["0**(1-1)", "2", "3"], 0, "1"],
		[["1/2", "3/4", "1"], 1, "alert(1)"],
		[["1/2", "3/4", "1"], 1, "1/2 + x"],
		[["9007199254740992", "0", "1"], 0, "0"],
		[["9007199254740993 - 9007199254740992", "0", "1"], 0, "0"],
		[["1/2", "3/4", "1"], 1, "9007199254740992"],
		[["1e-400", "0", "1"], 0, "0"],
		[["1/2", "3/4", "1"], 1, "1e-400"],
		[["1/2", "3/4", "1"], 1, "1e-321"],
		[["1/2", "3/4", "1"], 1, "sqrt(4)"],
		[["1/2", "3/4", "1"], 1, "sin(0)"],
		[["1/2", "3/4", "1"], 1, "pi"],
		[["1/2", "3/4", "1"], 1, "e"],
		[["1/2", "3/4", "1"], 1, "pow(2, 3)"],
		[["1/2", "3/4", "1"], 1, "abs(-1)"],
		[["1/2", "3/4", "1"], 1, "2^33"],
		[["1/2", "3/4", "1"], 1, "2^-33"],
		[["1/2", "3/4", "1"], 1, "2^1.5"],
		[["1/2", "3/4", "1"], 1, "((2^32)^32)^32"],
		[["1/2", "3/4", "1"], 1, "0^-1"],
		[["1/2", "3/4", "1"], 1, "10^16"],
		[["sqrt(4)", "1", "2"], 0, "2"],
		[["1/2", "3/4", "1"], 1, `1.${"1".repeat(65)}`],
	] as Array<[string[], number, unknown]>) {
		expectNumericReject(() => verifyNumericConsistency(options, answer, calculation));
	}
});

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => { resolve = done; });
	return { promise, resolve };
}

function fakeModelResponse(json: string): Response {
	const item = {
		type: "message",
		id: "msg_numeric_generation",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text: json, annotations: [] }],
	};
	const events = [
		{ type: "response.created", response: { id: "resp_numeric_generation", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: json },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: { id: "resp_numeric_generation", status: "completed", output: [item], usage: { input_tokens: 4, output_tokens: 4, total_tokens: 8 } },
		},
	];
	return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

function generateSettings() {
	writeSettings({
		version: 1,
		models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" }, thinkingLevel: "minimal" } },
	});
}

async function importCourse(title: string, prompts: string[]): Promise<string> {
	const pack = {
		version: 1,
		title,
		topics: [{
			title: "数值知识点",
			questions: prompts.map((prompt, index) => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: index % 3,
				explanation: `${prompt}的解析`,
				hint: `${prompt}的提示`,
			})),
		}],
	};
	return (await runLearningCommand({ action: "import", pack }, new AbortController().signal)).courseId!;
}

function storedCourse(courseId: string) {
	const ledger = new LearningLedger(learningFile());
	try {
		return {
			course: ledger.course(courseId),
			topics: ledger.topics(courseId),
			questions: ledger.questions(courseId),
		};
	} finally {
		ledger.close();
	}
}

test("生成接口：数值校验拒绝不入库并释放锁，成功题正确重排且计算式不落库，旧格式兼容", async () => {
	generateSettings();
	const courseId = await importCourse("数值一致性课程", ["原始数值题"]);
	const topic = storedCourse(courseId).topics[0]!;
	const originalQuestions = storedCourse(courseId).questions;
	assert.equal(originalQuestions.length, 1);

	const validOptions = ["3/4", "1/2", "1", "2/3"];
	const validErrors = ["", "只取了第一个加数", "把分子相加且分母相加", "误把除法当加法"];
	const validPatterns = ["", "漏看第二个加数", "分数加法法则错误", "混淆运算"];
	const modelPayloads: string[] = [];
	let calls = 0;
	const responses = [
		JSON.stringify({
			prompt: "数值答案不一致题",
			options: ["1/2", "3/4", "1"],
			answer: 0,
			explanation: "通分得 3/4。",
			hint: "先通分。",
			errors: ["", "漏加一项", "分子分母分别相加"],
			calculation: "1/2 + 1/4",
		}),
		JSON.stringify({
			prompt: "数值重复选项题",
			options: ["1/2", "0.5", "3/4"],
			answer: 0,
			explanation: "选项等价。",
			hint: "先化简。",
			errors: ["", "近似值", "计算错误"],
			calculation: "1/2",
		}),
		JSON.stringify({
			prompt: "带额外字段题",
			options: ["1/2", "3/4", "1"],
			answer: 1,
			explanation: "通分得 3/4。",
			hint: "先通分。",
			errors: ["漏加一项", "", "分子分母分别相加"],
			calculation: "1/2 + 1/4",
			unexpected: true,
		}),
		JSON.stringify({
			prompt: "数值校验成功题",
			options: validOptions,
			answer: 0,
			explanation: "先通分，再把分子相加得到正确结果。",
			hint: "先通分再相加。",
			errors: validErrors,
			errorPatterns: validPatterns,
			calculation: "1/2 + 1/4",
		}),
		JSON.stringify({
			prompt: "旧格式兼容题",
			options: ["选项甲", "选项乙", "选项丙"],
			answer: 1,
			explanation: "旧格式解析。",
			hint: "旧格式提示。",
			errors: ["误区甲", "", "误区丙"],
		}),
	];
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		modelPayloads.push(await request.text());
		const response = responses[calls++];
		assert.ok(response, "不应发起额外模型请求");
		return fakeModelResponse(response);
	};

	const rejected = (pattern: RegExp) => (error: unknown) =>
		error instanceof LearningError
		&& error.status === 422
		&& /[\u4e00-\u9fff]/.test(error.message)
		&& /重新生成/.test(error.message)
		&& pattern.test(error.message);

	await assert.rejects(
		runLearningCommand({ action: "generate", topicId: topic.id }, new AbortController().signal),
		rejected(/唯一|不一致/),
	);
	assert.equal(storedCourse(courseId).questions.length, 1, "答案不匹配时应拒绝且不入库");
	assert.equal(storedCourse(courseId).questions.some(question => question.prompt === "数值答案不一致题"), false);

	await assert.rejects(
		runLearningCommand({ action: "generate", topicId: topic.id }, new AbortController().signal),
		rejected(/重复/),
	);
	assert.equal(storedCourse(courseId).questions.length, 1, "数值重复选项应拒绝且不入库");

	await assert.rejects(
		runLearningCommand({ action: "generate", topicId: topic.id }, new AbortController().signal),
		rejected(/缺少可核对/),
	);
	assert.equal(storedCourse(courseId).questions.length, 1, "额外字段仍应拒绝且不入库");

	const success = await runLearningCommand({ action: "generate", topicId: topic.id }, new AbortController().signal);
	assert.ok(success.questionId, "前面拒绝后锁必须释放并可成功生成");
	const withSuccess = storedCourse(courseId);
	assert.equal(withSuccess.questions.length, 2);
	const stored = withSuccess.questions.find(question => question.id === success.questionId)!;
	assert.equal(stored.options[stored.answer], "3/4");
	assert.deepEqual([...stored.options].sort(), [...validOptions].sort());
	for (let index = 0; index < stored.options.length; index++) {
		const option = stored.options[index]!;
		const originalIndex = validOptions.indexOf(option);
		assert.notEqual(originalIndex, -1, `未知选项 ${option}`);
		assert.equal(stored.errors?.[index], validErrors[originalIndex]);
		assert.equal(stored.errorPatterns?.[index], validPatterns[originalIndex]);
	}
	assert.equal("calculation" in stored, false, "计算式不能进入存储");
	assert.equal(JSON.stringify(stored).includes("1/2 + 1/4"), false, "计算式不能泄漏到题目数据");

	const legacy = await runLearningCommand({ action: "generate", topicId: topic.id }, new AbortController().signal);
	assert.ok(legacy.questionId, "未提供 calculation 的旧模型输出必须继续兼容");
	const withLegacy = storedCourse(courseId);
	assert.equal(withLegacy.questions.length, 3);
	const storedLegacy = withLegacy.questions.find(question => question.id === legacy.questionId)!;
	assert.equal(storedLegacy.options[storedLegacy.answer], "选项乙");
	assert.equal("calculation" in storedLegacy, false);
	assert.equal(calls, responses.length, "每个失败请求只调用一次模型且没有额外请求");

	assert.match(modelPayloads[0]!, /calculation/);
	assert.match(modelPayloads[0]!, /保持原格式/);
	assert.match(modelPayloads[0]!, /不要强行改成计算题/);
});

test("生成接口：模型请求等待期间拒绝数值错误后仍不占用锁", async () => {
	generateSettings();
	const courseId = await importCourse("锁释放数值课程", ["锁释放原题"]);
	const topic = storedCourse(courseId).topics[0]!;
	let calls = 0;
	const entered = deferred();
	const release = deferred();
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		calls++;
		if (calls === 1) {
			entered.resolve();
			await release.promise;
			return fakeModelResponse(JSON.stringify({
				prompt: "异步拒绝数值题",
				options: ["1/2", "3/4", "1"],
				answer: 0,
				explanation: "通分得 3/4。",
				hint: "先通分。",
				errors: ["", "漏加一项", "分子分母分别相加"],
				calculation: "1/2 + 1/4",
			}));
		}
		return fakeModelResponse(JSON.stringify({
			prompt: "异步恢复成功题",
			options: ["1/2", "3/4", "1"],
			answer: 1,
			explanation: "通分得 3/4。",
			hint: "先通分。",
			errors: ["漏加一项", "", "分子分母分别相加"],
			calculation: "1/2 + 1/4",
		}));
	};
	const pending = runLearningCommand({ action: "generate", topicId: topic.id }, new AbortController().signal);
	await entered.promise;
	await assert.rejects(
		runLearningCommand({ action: "generate", topicId: topic.id }, new AbortController().signal),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /正在生成/.test(error.message),
	);
	release.resolve();
	await assert.rejects(
		pending,
		(error: unknown) => error instanceof LearningError && error.status === 422 && /重新生成/.test(error.message),
	);
	assert.equal(storedCourse(courseId).questions.length, 1, "异步等待后的数值拒绝不能入库");
	const recovered = await runLearningCommand({ action: "generate", topicId: topic.id }, new AbortController().signal);
	assert.ok(recovered.questionId, "异步数值拒绝后必须释放锁");
	assert.equal(calls, 2);
	const stored = storedCourse(courseId).questions.find(question => question.id === recovered.questionId)!;
	assert.equal(stored.options[stored.answer], "3/4");
});
