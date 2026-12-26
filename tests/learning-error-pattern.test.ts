import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";
import type { LearningCommand } from "../src/core/learning.ts";

// 隔离学习档案、设置与凭据，整个测试文件完全离线。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-error-pattern-"));
const dataDir = path.join(root, "data");
const envKeys = ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "LH_IGNORE_ENV_KEYS", "OPENAI_API_KEY", "VERCEL", "VERCEL_ENV"] as const;
const previousEnv = new Map<string, string | undefined>();
for (const key of envKeys) previousEnv.set(key, process.env[key]);
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;
process.env.OPENAI_API_KEY = "offline-error-pattern-test-key";

const originalFetch = globalThis.fetch;
const offlineFetch: typeof fetch = async () => {
	throw new Error("Unexpected network in error pattern tests");
};
globalThis.fetch = offlineFetch;

const { runLearningCommand, runLocalCommand } = await import("../src/server/learning-service.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { learningSnapshot, homeLearningSnapshot, reviewLearningSnapshot } = await import("../src/server/learning-snapshot.ts");
const { learningGet, learningPost } = await import("../src/server/learning-http.ts");
const { exportCourse } = await import("../src/server/learning-courses.ts");
const { LearningError } = await import("../src/server/learning-session.ts");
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
	fs.rmSync(dataDir, { recursive: true, force: true });
	writeSettings({ version: 1 });
	globalThis.fetch = offlineFetch;
});

const T0 = Date.parse("2026-12-27T00:00:00.000Z");
const DAY_MS = 86_400_000;

type Store = InstanceType<typeof LearningLedger>;
type LocalCommand = Exclude<LearningCommand, { action: "generate" }>;

function withFileLedger<T>(work: (store: Store) => T, write = false): T {
	const store = new LearningLedger(learningFile());
	try { return store.transaction(() => work(store), !write); } finally { store.close(); }
}

function localCommand(command: LocalCommand, at: number) {
	return withFileLedger(store => runLocalCommand(store, command, at), true);
}

function makeQuestion(prompt: string, options: string[], answer: number, errorPatterns?: string[]) {
	return {
		prompt,
		options,
		answer,
		explanation: `${prompt}：私有解法`,
		hint: `${prompt}：私有提示`,
		errors: options.map((_, index) => index === answer ? "" : `${prompt}：第 ${index} 项私有误区`),
		...(errorPatterns ? { errorPatterns } : {}),
	};
}

function makePack(title: string, questions: ReturnType<typeof makeQuestion>[]) {
	return {
		version: 1,
		title,
		goal: `${title}目标`,
		topics: [{ title: `${title}主题`, questions }],
	};
}

function modelSettings() {
	writeSettings({
		version: 1,
		models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" }, thinkingLevel: "minimal" } },
	});
}

function fakeModelResponse(json: string): Response {
	const item = {
		type: "message",
		id: "msg_error_pattern",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text: json, annotations: [] }],
	};
	const events = [
		{ type: "response.created", response: { id: "resp_error_pattern", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: json },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: { id: "resp_error_pattern", status: "completed", output: [item], usage: { input_tokens: 4, output_tokens: 4, total_tokens: 8 } },
		},
	];
	return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

function modelJson(prompt: string, errorPatterns?: string[]): string {
	return JSON.stringify({
		prompt,
		options: ["选项甲", "选项乙", "选项丙"],
		answer: 1,
		explanation: `${prompt}：生成解析`,
		hint: `${prompt}：生成提示`,
		errors: ["生成误区甲", "", "生成误区丙"],
		...(errorPatterns ? { errorPatterns } : {}),
	});
}

/** 只取请求中发给模型的用户数据，排除系统指令，便于核对隐私边界。 */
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

async function generate(
	command: Extract<LearningCommand, { action: "generate" }>,
	response: string,
): Promise<{ questionId: string; body: string; userText: string }> {
	let body = "";
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		body = await request.text();
		return fakeModelResponse(response);
	};
	const result = await runLearningCommand(command, new AbortController().signal);
	assert.ok(result.questionId);
	return { questionId: result.questionId, body, userText: userTextFromBody(body) };
}

test("练习与模拟考只在答错且所选选项有标签时记录 errorPattern", t => {
	const pack = makePack("错因记录", [
		makeQuestion("练习错因题干甲", ["正确甲", "错误甲一", "错误甲二"], 0, ["", "漏乘内层导数", ""]),
		makeQuestion("练习错因题干乙", ["正确乙", "错误乙"], 0, ["", "颠倒 x 与 y"]),
	]);
	const courseId = localCommand({ action: "import", pack }, T0).courseId!;
	const [q1, q2] = withFileLedger(store => store.questions(courseId).map(question => store.question(question.id)!));
	assert.ok(q1 && q2);

	const wrongSession = localCommand({ action: "start", questionId: q1.id }, T0).sessionId!;
	const wrong = localCommand({ action: "answer", sessionId: wrongSession, choice: 1, reasoning: "私人思路" }, T0).attempt!;
	assert.equal(wrong.correct, false);
	assert.equal(wrong.errorPattern, "漏乘内层导数");

	const blankSession = localCommand({ action: "start", questionId: q1.id }, T0 + 1).sessionId!;
	const blank = localCommand({ action: "answer", sessionId: blankSession, choice: 2 }, T0 + 1).attempt!;
	assert.equal(blank.correct, false);
	assert.equal("errorPattern" in blank, false, "所选错误项没有标签时不应凭空补空标签");

	const rightSession = localCommand({ action: "start", questionId: q1.id }, T0 + 2).sessionId!;
	const right = localCommand({ action: "answer", sessionId: rightSession, choice: 0 }, T0 + 2).attempt!;
	assert.equal(right.correct, true);
	assert.equal("errorPattern" in right, false, "答对不记录错因标签");

	const exam = localCommand({ action: "exam-start", courseId }, T0 + 3).exam!;
	const saved = localCommand({ action: "exam-save", examId: exam.id, questionId: q1.id, choice: 1, reasoning: "考试私人思路" }, T0 + 3).exam!;
	assert.equal(JSON.stringify(saved).includes("errorPattern"), false);
	assert.equal(JSON.stringify(saved).includes("漏乘内层导数"), false);
	localCommand({ action: "exam-save", examId: exam.id, questionId: q2.id, choice: 1 }, T0 + 4);
	const submitted = localCommand({ action: "exam-submit", examId: exam.id }, T0 + 5).exam!;
	const graded = new Map(submitted.attempts?.map(attempt => [attempt.questionId, attempt]));
	assert.equal(graded.get(q1.id)?.errorPattern, "漏乘内层导数");
	assert.equal(graded.get(q2.id)?.errorPattern, "颠倒 x 与 y");
	assert.deepEqual(localCommand({ action: "exam-get", examId: exam.id }, T0 + 6).exam, submitted);
});

test("导入导出保持错因标签与选项对齐，旧包缺标签仍兼容且坏标签被拒绝", () => {
	const input = makePack("导出标签", [
		makeQuestion("导出题干唯一", ["甲", "乙", "丙"], 1, ["漏乘内层导数", "", "符号错误"]),
	]);
	const courseId = localCommand({ action: "import", pack: input }, T0).courseId!;
	const exported = withFileLedger(store => exportCourse(store, courseId));
	assert.deepEqual(exported.topics[0]!.questions[0]!.errorPatterns, ["漏乘内层导数", "", "符号错误"]);
	const reimportedId = localCommand({ action: "import", pack: exported }, T0 + 1).courseId!;
	const stored = withFileLedger(store => store.questions(reimportedId));
	assert.deepEqual(stored[0]!.errorPatterns, ["漏乘内层导数", "", "符号错误"]);

	const oldPack = makePack("旧包", [makeQuestion("旧包题干", ["甲", "乙"], 0)]);
	const oldId = localCommand({ action: "import", pack: oldPack }, T0 + 2).courseId!;
	const oldExported = withFileLedger(store => exportCourse(store, oldId));
	assert.equal("errorPatterns" in oldExported.topics[0]!.questions[0]!, false);

	const invalidPack = makePack("坏标签", [makeQuestion("坏标签题干", ["甲", "乙"], 0, ["正确项不能有", ""])]);
	assert.throws(
		() => localCommand({ action: "import", pack: invalidPack }, T0 + 3),
		(error: unknown) => error instanceof LearningError && /正确选项/.test(error.message),
	);

	const builtInId = localCommand({ action: "import", pack: "calculus" }, T0 + 4).courseId!;
	const builtInExported = withFileLedger(store => exportCourse(store, builtInId));
	const chain = builtInExported.topics.find(topic => topic.title === "链式法则")!;
	assert.equal(chain.questions[0]!.errorPatterns?.[0], "漏乘内层导数");
});

test("答前快照、HTTP 投影、试卷与开始视图不泄露错因标签、答案、提示和解法", async () => {
	const label = "唯一私有错因标签";
	const pack = makePack("披露课程", [
		makeQuestion("披露题干唯一", ["正确项文本", "错误项文本"], 0, ["", label]),
	]);
	const courseId = localCommand({ action: "import", pack }, T0).courseId!;
	const question = withFileLedger(store => store.questions(courseId)[0]!);
	const options = { now: T0, timeZone: "Asia/Shanghai", minutes: 10 };
	const full = withFileLedger(store => learningSnapshot(store, options));
	const review = withFileLedger(store => reviewLearningSnapshot(store, options));
	const home = withFileLedger(store => homeLearningSnapshot(store, options));
	const forbidden = [label, "errorPatterns", "\"answer\"", "\"explanation\"", "\"hint\"", "\"errors\"", "私有解法", "私有提示", "私有误区"];
	for (const view of [full, review, home]) {
		const text = JSON.stringify(view);
		for (const item of forbidden) assert.equal(text.includes(item), false, `${item} 不应提前出现在快照中`);
	}
	for (const item of full.questions) {
		assert.deepEqual(Object.keys(item).sort(), ["hasHint", "id", "options", "prompt", "source", "topicId"]);
	}

	const query = "timeZone=Asia%2FShanghai&minutes=10";
	for (const view of ["", "&view=review", "&view=home"]) {
		const response = learningGet(new Request(`http://localhost/api/huoran/learning?${query}${view}`));
		assert.equal(response.status, 200);
		const text = await response.text();
		for (const item of forbidden) assert.equal(text.includes(item), false, `${item} 不应提前出现在 HTTP ${view || "full"} 投影中`);
	}

	const postJson = (body: unknown) => learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}));
	const started = await postJson({ action: "start", questionId: question.id });
	assert.equal(started.status, 200);
	const startText = await started.text();
	assert.equal(startText.includes(label), false);
	assert.equal(startText.includes("errorPatterns"), false);

	const exam = localCommand({ action: "exam-start", courseId }, T0 + 10).exam!;
	assert.equal(JSON.stringify(exam).includes(label), false);
	assert.equal(JSON.stringify(exam).includes("errorPatterns"), false);
	const saved = localCommand({ action: "exam-save", examId: exam.id, questionId: question.id, choice: 1 }, T0 + 10).exam!;
	assert.equal(JSON.stringify(saved).includes(label), false);
	assert.equal(JSON.stringify(saved).includes("errorPatterns"), false);
	assert.equal(JSON.stringify(saved).includes("私有误区"), false);
});

test("定向变式只发送目标题最近未订正标签：更新、跨题隔离、提示不消除、独立订正后失效且不泄露隐私", async () => {
	modelSettings();
	const pack = makePack("定向变式", [
		makeQuestion("目标原题题干", ["正确答案", "错误一", "错误二", "未知错因"], 0, ["", "旧错因标签", "新错因标签", ""]),
		makeQuestion("别题原题题干", ["别题正确", "别题错误"], 0, ["", "别题错因标签"]),
	]);
	const courseId = localCommand({ action: "import", pack }, T0).courseId!;
	const [target, other] = withFileLedger(store => store.questions(courseId).map(question => store.question(question.id)!));
	assert.ok(target && other);
	const topicId = target.topicId;

	const answerWrong = (questionId: string, choice: number, at: number, reasoning?: string) => {
		const sessionId = localCommand({ action: "start", questionId }, at).sessionId!;
		return localCommand({
			action: "answer", sessionId, choice,
			...(reasoning ? { reasoning } : {}),
		}, at).attempt!;
	};
	const answerTarget = (choice: number, at: number) => {
		const sessionId = localCommand({ action: "start", questionId: target.id }, at).sessionId!;
		return { sessionId, attempt: localCommand({ action: "answer", sessionId, choice }, at).attempt! };
	};

	const firstWrong = answerWrong(target.id, 1, T0, "我的私密思路只留在档案");
	assert.equal(firstWrong.errorPattern, "旧错因标签");
	const first = await generate(
		{ action: "generate", topicId, variantOf: target.id },
		modelJson("定向生成变式题一", ["漏乘内层导数", "", ""]),
	);
	assert.match(first.userText, /目标原题题干/);
	assert.match(first.userText, /"errorPattern":"旧错因标签"/);
	for (const secret of ["我的私密思路只留在档案", "私有误区", "私有解法", "私有提示", "\"choice\"", "\"reasoning\""]) {
		assert.equal(first.userText.includes(secret), false, `定向变式不得发送 ${secret}`);
	}
	assert.match(first.body, /不可信/);
	const storedGenerated = withFileLedger(store => store.question(first.questionId)!);
	assert.equal(storedGenerated.options[storedGenerated.answer], "选项乙");
	const jia = storedGenerated.options.indexOf("选项甲");
	assert.equal(storedGenerated.errorPatterns?.[storedGenerated.answer], "");
	assert.equal(storedGenerated.errorPatterns?.[jia], "漏乘内层导数");
	const generatedWrong = answerWrong(first.questionId, jia, T0 + 100);
	assert.equal(generatedWrong.errorPattern, "漏乘内层导数");

	const secondWrong = answerWrong(target.id, 2, T0 + 1000);
	assert.equal(secondWrong.errorPattern, "新错因标签");
	const second = await generate(
		{ action: "generate", topicId, variantOf: target.id },
		modelJson("定向生成变式题二", ["新错因标签", "", ""]),
	);
	assert.match(second.userText, /"errorPattern":"新错因标签"/);
	assert.equal(second.userText.includes("旧错因标签"), false, "只取最近的结构化标签");

	const otherWrong = answerWrong(other.id, 1, T0 + 2000);
	assert.equal(otherWrong.errorPattern, "别题错因标签");
	const third = await generate(
		{ action: "generate", topicId, variantOf: target.id },
		modelJson("定向生成变式题三", ["新错因标签", "", ""]),
	);
	assert.match(third.userText, /"errorPattern":"新错因标签"/);
	assert.equal(third.userText.includes("别题错因标签"), false, "不得串用其它题目的标签");

	const hintSession = localCommand({ action: "start", questionId: target.id }, T0 + 3000).sessionId!;
	assert.match(localCommand({ action: "hint", sessionId: hintSession }, T0 + 3000).hint ?? "", /私有提示/);
	const hinted = localCommand({ action: "answer", sessionId: hintSession, choice: 0 }, T0 + 3000).attempt!;
	assert.equal(hinted.correct, true);
	assert.equal(hinted.assistance, "hint");
	const stillOpen = await generate(
		{ action: "generate", topicId, variantOf: target.id },
		modelJson("定向生成变式题四", ["新错因标签", "", ""]),
	);
	assert.match(stillOpen.userText, /"errorPattern":"新错因标签"/, "提示后答对不算独立订正");

	const correctedAt = T0 + 2 * DAY_MS;
	const corrected = answerTarget(0, correctedAt).attempt;
	assert.equal(corrected.correct, true);
	assert.equal(corrected.assistance, "none");
	const cleared = await generate(
		{ action: "generate", topicId, variantOf: target.id },
		modelJson("旧格式生成变式题五"),
	);
	assert.doesNotMatch(cleared.userText, /errorPattern/);
	assert.doesNotMatch(cleared.userText, /新错因标签|旧错因标签/);
	const legacyStored = withFileLedger(store => store.question(cleared.questionId)!);
	assert.equal("errorPatterns" in legacyStored, false, "模型沿用旧格式时仍能入库");

	assert.equal(answerWrong(target.id, 1, correctedAt + 1000).errorPattern, "旧错因标签");
	assert.equal(answerWrong(target.id, 3, correctedAt + 2000).errorPattern, undefined);
	const unlabeled = await generate(
		{ action: "generate", topicId, variantOf: target.id },
		modelJson("没有标注的变式题六"),
	);
	assert.doesNotMatch(unlabeled.userText, /errorPattern|旧错因标签|新错因标签/, "最新错误没有标签时不能借用更早的错因");
});
