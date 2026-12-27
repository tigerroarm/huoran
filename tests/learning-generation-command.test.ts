import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, beforeEach, test } from "node:test";
import { DatabaseSync } from "node:sqlite";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-generation-command-"));
const dataDir = path.join(root, "data");
const envKeys = ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "LH_IGNORE_ENV_KEYS", "OPENAI_API_KEY"] as const;
const previousEnv = new Map<string, string | undefined>();
for (const key of envKeys) previousEnv.set(key, process.env[key]);
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
process.env.OPENAI_API_KEY = "offline-generation-test-key";

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
	throw new Error("Unexpected network in learning generation command tests");
};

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
	globalThis.fetch = async () => {
		throw new Error("Unexpected network in learning generation command tests");
	};
});

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => { resolve = done; });
	return { promise, resolve };
}

function fakeModelResponse(json: string): Response {
	const item = {
		type: "message",
		id: "msg_generation",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text: json, annotations: [] }],
	};
	const events = [
		{ type: "response.created", response: { id: "resp_generation", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: json },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: { id: "resp_generation", status: "completed", output: [item], usage: { input_tokens: 4, output_tokens: 4, total_tokens: 8 } },
		},
	];
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

function modelJson(prompt: string): string {
	return JSON.stringify({
		prompt,
		options: ["选项甲", "选项乙", "选项丙"],
		answer: 1,
		explanation: "完整解析只保留在服务端。",
		hint: "先回想定义。",
		errors: ["误区甲", "", "误区丙"],
	});
}

function generateSettings() {
	writeSettings({
		version: 1,
		models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" }, thinkingLevel: "minimal" } },
	});
}

function run(command: Parameters<typeof runLearningCommand>[0], signal = new AbortController().signal) {
	return runLearningCommand(command, signal);
}

async function importCourse(title: string, topics: Array<{ title: string; prompts?: string[] }>): Promise<string> {
	const pack = {
		version: 1,
		title,
		topics: topics.map((topic) => ({
			title: topic.title,
			questions: (topic.prompts ?? []).map((prompt, index) => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: index % 3,
				explanation: `${prompt}的解析`,
				hint: `${prompt}的提示`,
			})),
		})),
	};
	return (await run({ action: "import", pack })).courseId!;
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

test("同一知识点并发生成只发起一次模型调用，不同 variantOf 也拒绝，其他知识点可并行且成功后释放锁", async () => {
	generateSettings();
	const courseId = await importCourse("并发生成课程", [
		{ title: "并发知识点甲", prompts: ["甲原题一：求一加一。", "甲原题二：求二加二。"] },
		{ title: "并发知识点乙", prompts: ["乙原题：求三加三。"] },
	]);
	const snapshot = storedCourse(courseId);
	const topicA = snapshot.topics.find((topic) => topic.title === "并发知识点甲")!;
	const topicB = snapshot.topics.find((topic) => topic.title === "并发知识点乙")!;
	const aQuestions = snapshot.questions.filter((question) => question.topicId === topicA.id);

	let calls = 0;
	const firstEntered = deferred();
	const releaseFirst = deferred();
	const otherEntered = deferred();
	const releaseOther = deferred();
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		const call = ++calls;
		if (call === 1) {
			firstEntered.resolve();
			await releaseFirst.promise;
			return fakeModelResponse(modelJson("甲生成题：求四加四。"));
		}
		if (call === 2) {
			otherEntered.resolve();
			await releaseOther.promise;
			return fakeModelResponse(modelJson("乙生成题：求五加五。"));
		}
		return fakeModelResponse(modelJson(`后续生成题${call}：求六加六。`));
	};

	const first = run({ action: "generate", topicId: topicA.id });
	await firstEntered.promise;
	await assert.rejects(
		run({ action: "generate", topicId: topicA.id, variantOf: aQuestions[1]!.id }),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /正在生成/.test(error.message),
	);
	assert.equal(calls, 1, "同知识点的第二次请求必须在模型调用前被拒绝");

	const other = run({ action: "generate", topicId: topicB.id });
	await otherEntered.promise;
	assert.equal(calls, 2, "其他知识点必须可以并行出题");

	releaseFirst.resolve();
	releaseOther.resolve();
	const [firstResult, otherResult] = await Promise.all([first, other]);
	assert.ok(firstResult.questionId);
	assert.ok(otherResult.questionId);
	const after = storedCourse(courseId);
	assert.equal(after.questions.length, 5);
	assert.ok(after.questions.some((question) => question.id === firstResult.questionId));
	assert.ok(after.questions.some((question) => question.id === otherResult.questionId));

	const next = await run({ action: "generate", topicId: topicA.id });
	assert.equal(calls, 3, "成功结束后必须释放锁");
	assert.ok(next.questionId);
});

test("模型异常或请求中止都会释放锁", async () => {
	generateSettings();
	const courseId = await importCourse("释放锁课程", [
		{ title: "释放锁知识点", prompts: ["释放原题：求七加七。"] },
	]);
	const topic = storedCourse(courseId).topics[0]!;
	const abortEntered = deferred();
	let calls = 0;
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		calls++;
		if (calls === 1) throw new Error("offline model failure");
		if (calls === 3) {
			abortEntered.resolve();
			const signal = init?.signal ?? request.signal;
			await new Promise<never>((_, reject) => {
				if (signal.aborted) {
					reject(new DOMException("Aborted", "AbortError"));
					return;
				}
				signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
			});
		}
		return fakeModelResponse(modelJson(`恢复生成题${calls}：求八加八。`));
	};

	await assert.rejects(
		run({ action: "generate", topicId: topic.id }),
		(error: unknown) => error instanceof LearningError && error.status === 502,
	);
	const afterError = await run({ action: "generate", topicId: topic.id });
	assert.ok(afterError.questionId, "模型异常后锁必须释放");

	const controller = new AbortController();
	const aborted = run({ action: "generate", topicId: topic.id }, controller.signal);
	await abortEntered.promise;
	controller.abort();
	await assert.rejects(
		aborted,
		(error: unknown) => error instanceof LearningError && error.status === 502,
	);
	const afterAbort = await run({ action: "generate", topicId: topic.id });
	assert.ok(afterAbort.questionId, "中止后锁必须释放");
	assert.equal(calls, 4);
});

test("显式 variantOf 必须存在且属于同一知识点，拒绝时不触发模型", async () => {
	generateSettings();
	const courseId = await importCourse("原题归属课程", [
		{ title: "原题知识点甲", prompts: ["显式甲原题。"] },
		{ title: "原题知识点乙", prompts: ["显式乙原题。"] },
	]);
	const snapshot = storedCourse(courseId);
	const topicA = snapshot.topics.find((topic) => topic.title === "原题知识点甲")!;
	const topicB = snapshot.topics.find((topic) => topic.title === "原题知识点乙")!;
	const otherQuestion = snapshot.questions.find((question) => question.topicId === topicB.id)!;
	let calls = 0;
	globalThis.fetch = async () => {
		calls++;
		throw new Error("拒绝无效原题时不应调用模型");
	};

	await assert.rejects(
		run({ action: "generate", topicId: topicA.id, variantOf: otherQuestion.id }),
		(error: unknown) => error instanceof LearningError && error.status === 400 && /不匹配/.test(error.message),
	);
	await assert.rejects(
		run({ action: "generate", topicId: topicA.id, variantOf: "missing-question" }),
		(error: unknown) => error instanceof LearningError && error.status === 404 && /找不到原题/.test(error.message),
	);
	assert.equal(calls, 0);
});

test("默认原题优先首道非 generated，显式 variantOf 使用指定原题", async () => {
	generateSettings();
	const originalPrompt = "原始来源题：求函数单调区间。";
	const courseId = await importCourse("来源选择课程", [
		{ title: "来源选择知识点", prompts: [originalPrompt] },
	]);
	const topic = storedCourse(courseId).topics[0]!;
	const generatedPrompts = [
		"生成来源一：判断导函数符号。",
		"生成来源二：求极值点。",
		"显式来源生成三：求切线方程。",
		"默认来源生成四：求最值。",
	];
	const payloads: string[] = [];
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		payloads.push(await request.text());
		return fakeModelResponse(modelJson(generatedPrompts[payloads.length - 1]!));
	};

	const first = await run({ action: "generate", topicId: topic.id });
	assert.match(payloads[0]!, new RegExp(originalPrompt));
	const second = await run({ action: "generate", topicId: topic.id });
	assert.match(payloads[1]!, new RegExp(originalPrompt), "新增 generated 题后默认仍应引用原始非 generated 题");
	assert.doesNotMatch(payloads[1]!, /生成来源一/);
	const explicit = await run({ action: "generate", topicId: topic.id, variantOf: first.questionId! });
	assert.match(payloads[2]!, /生成来源一/);
	assert.doesNotMatch(payloads[2]!, new RegExp(originalPrompt));
	const fourth = await run({ action: "generate", topicId: topic.id });
	assert.match(payloads[3]!, new RegExp(originalPrompt));
	assert.doesNotMatch(payloads[3]!, /生成来源二/);
	assert.ok(second.questionId && explicit.questionId && fourth.questionId);
	assert.equal(storedCourse(courseId).questions.length, 5);
});

test("只有 generated 题时默认固定引用最早一题，避免连续漂移", async () => {
	generateSettings();
	const courseId = await importCourse("仅生成题课程", [
		{ title: "仅生成知识点", prompts: [] },
	]);
	const topic = storedCourse(courseId).topics[0]!;
	const prompts = [
		"无原题生成一：判断极限存在性。",
		"无原题生成二：求导数定义。",
		"无原题生成三：判断连续性。",
	];
	const payloads: string[] = [];
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		payloads.push(await request.text());
		return fakeModelResponse(modelJson(prompts[payloads.length - 1]!));
	};

	const first = await run({ action: "generate", topicId: topic.id });
	const second = await run({ action: "generate", topicId: topic.id });
	const third = await run({ action: "generate", topicId: topic.id });
	assert.doesNotMatch(payloads[0]!, /无原题生成/);
	assert.match(payloads[1]!, /无原题生成一/);
	assert.match(payloads[2]!, /无原题生成一/);
	assert.doesNotMatch(payloads[2]!, /无原题生成二/);
	assert.ok(first.questionId && second.questionId && third.questionId);
	assert.equal(storedCourse(courseId).questions.length, 3);
});

test("重复题判定规范换行、全半角标点与横向空白，但保留缩进、指数、大小写、数量和标点语义", async () => {
	generateSettings();
	const codePrompt = "阅读程序，判断输出：\nif x:\n    y = 1\nz = 2";
	const mathPrompt = "比较 2 3 与 23 是否相同。";
	const symbolPrompt = "比较 x² 与 x2，且保留大小写 A（含 2 3 与 23）。";
	const punctPrompt = "说明“甲—乙”与《内积》的差异。";
	const courseId = await importCourse("重复判定课程", [
		{ title: "重复判定知识点", prompts: [codePrompt, mathPrompt, symbolPrompt, punctPrompt] },
	]);
	const topic = storedCourse(courseId).topics[0]!;
	const responses = [
		// 正例：CRLF、全半角标点、行首 tab 与 4 空格、首尾空白都可规范化后判重。
		"\r\n阅读程序,判断输出:\nif x:\n\ty = 1\nz = 2  \r\n",
		// 反例：代码 z 行缩进 0 与 4 不能折叠。
		"阅读程序，判断输出：\nif x:\n    y = 1\n    z = 2",
		// 反例：代码 y 行缩进 2 与 4 不能折叠。
		"阅读程序，判断输出：\nif x:\n  y = 1\nz = 2",
		// 反例：数量间空白不能折叠（2 3 与 23 不同）。
		"比较 23 与 23 是否相同。",
		// 正例：全角空格、首尾空白与制表符可规范化后判重。
		"　比较　2 3　与　23　是否相同。\t",
		// 反例：x² 与 x2 不能因 NFKC 被混淆。
		"比较 x2 与 x2，且保留大小写 A（含 2 3 与 23）。",
		// 反例：大小写不同保留语义差异。
		"比较 x² 与 x2，且保留大小写 a（含 2 3 与 23）。",
		// 反例：数量间空白不能折叠（2 3 与 23 不同）。
		"比较 x² 与 x2，且保留大小写 A（含 23 与 23）。",
		// 正例：全角标点、全角空格、制表符与首尾空白可规范化后判重。
		"　比较　x²　与　x2,且保留大小写　A(含　2 3　与　23).\t",
		// 反例：破折号、书名号、弯引号不能擅自改成减号、尖括号或直引号。
		"说明\"甲-乙\"与<内积>的差异.",
		// 正例：保留原标点时，仅空白与换行排版不同仍应判重。
		"　说明“甲—乙”与《内积》的差异。\t",
	];
	let calls = 0;
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		const prompt = responses[calls++]!;
		return fakeModelResponse(modelJson(prompt));
	};
	const duplicate = (error: unknown) => error instanceof LearningError && error.status === 409 && /重复/.test(error.message);

	await assert.rejects(run({ action: "generate", topicId: topic.id }), duplicate);
	const differentCodeIndent0 = await run({ action: "generate", topicId: topic.id });
	assert.ok(differentCodeIndent0.questionId);
	const differentCodeIndent2 = await run({ action: "generate", topicId: topic.id });
	assert.ok(differentCodeIndent2.questionId);
	const differentMathQuantity = await run({ action: "generate", topicId: topic.id });
	assert.ok(differentMathQuantity.questionId);
	await assert.rejects(run({ action: "generate", topicId: topic.id }), duplicate);
	const differentExponent = await run({ action: "generate", topicId: topic.id });
	assert.ok(differentExponent.questionId);
	const differentCase = await run({ action: "generate", topicId: topic.id });
	assert.ok(differentCase.questionId);
	const differentQuantity = await run({ action: "generate", topicId: topic.id });
	assert.ok(differentQuantity.questionId);
	await assert.rejects(run({ action: "generate", topicId: topic.id }), duplicate);
	const differentPunctuation = await run({ action: "generate", topicId: topic.id });
	assert.ok(differentPunctuation.questionId);
	await assert.rejects(run({ action: "generate", topicId: topic.id }), duplicate);
	assert.equal(calls, responses.length);
	const stored = storedCourse(courseId).questions;
	assert.equal(stored.length, 11);
	for (const questionId of [
		differentCodeIndent0.questionId,
		differentCodeIndent2.questionId,
		differentMathQuantity.questionId,
		differentExponent.questionId,
		differentCase.questionId,
		differentQuantity.questionId,
		differentPunctuation.questionId,
	]) {
		assert.ok(stored.some((question) => question.id === questionId));
	}
});

test("异步等待期间课程归档或知识点/课程失效时禁止写入并释放锁", async () => {
	generateSettings();

	// 等待期间归档课程：拒绝入库，恢复后释放锁可继续生成。
	const archivedCourseId = await importCourse("等待归档课程", [
		{ title: "等待归档知识点", prompts: ["归档等待原题。"] },
	]);
	const archivedTopic = storedCourse(archivedCourseId).topics[0]!;
	const archiveEntered = deferred();
	const releaseArchive = deferred();
	let archiveCalls = 0;
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		archiveCalls++;
		if (archiveCalls === 1) {
			archiveEntered.resolve();
			await releaseArchive.promise;
		}
		return fakeModelResponse(modelJson("归档恢复后新题：求十加十。"));
	};
	const archivePending = run({ action: "generate", topicId: archivedTopic.id });
	await archiveEntered.promise;
	await run({ action: "archive", courseId: archivedCourseId, archived: true });
	releaseArchive.resolve();
	await assert.rejects(
		archivePending,
		(error: unknown) => error instanceof LearningError && error.status === 409 && /归档/.test(error.message),
	);
	assert.equal(storedCourse(archivedCourseId).questions.length, 1);
	await run({ action: "archive", courseId: archivedCourseId, archived: false });
	const recovered = await run({ action: "generate", topicId: archivedTopic.id });
	assert.ok(recovered.questionId);
	assert.equal(archiveCalls, 2);

	// 等待期间知识点失效：拒绝入库。
	const topicCourseId = await importCourse("等待删除知识点课程", [
		{ title: "等待删除知识点", prompts: ["删除知识点原题。"] },
	]);
	const removedTopic = storedCourse(topicCourseId).topics[0]!;
	const topicEntered = deferred();
	const releaseTopic = deferred();
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		topicEntered.resolve();
		await releaseTopic.promise;
		return fakeModelResponse(modelJson("删除知识点期间生成题：不应写入。"));
	};
	const topicPending = run({ action: "generate", topicId: removedTopic.id });
	await topicEntered.promise;
	const db = new DatabaseSync(learningFile());
	try {
		db.exec("PRAGMA foreign_keys=OFF");
		db.prepare("DELETE FROM questions WHERE topic_id=?").run(removedTopic.id);
		db.prepare("DELETE FROM topics WHERE id=?").run(removedTopic.id);
	} finally {
		db.close();
	}
	releaseTopic.resolve();
	await assert.rejects(
		topicPending,
		(error: unknown) => error instanceof LearningError && error.status === 409 && /知识点/.test(error.message),
	);
	const afterTopicDelete = storedCourse(topicCourseId);
	assert.equal(afterTopicDelete.topics.length, 0);
	assert.equal(afterTopicDelete.questions.length, 0);

	// 等待期间课程失效：拒绝入库。
	const deletedCourseId = await importCourse("等待删除课程", [
		{ title: "等待删除课程知识点", prompts: ["删除课程原题。"] },
	]);
	const deletedTopic = storedCourse(deletedCourseId).topics[0]!;
	const courseEntered = deferred();
	const releaseCourse = deferred();
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		courseEntered.resolve();
		await releaseCourse.promise;
		return fakeModelResponse(modelJson("删除课程期间生成题：不应写入。"));
	};
	const coursePending = run({ action: "generate", topicId: deletedTopic.id });
	await courseEntered.promise;
	const deleteDb = new DatabaseSync(learningFile());
	try {
		deleteDb.exec("PRAGMA foreign_keys=OFF");
		deleteDb.prepare("DELETE FROM questions WHERE topic_id=?").run(deletedTopic.id);
		deleteDb.prepare("DELETE FROM topics WHERE id=?").run(deletedTopic.id);
		deleteDb.prepare("DELETE FROM courses WHERE id=?").run(deletedCourseId);
	} finally {
		deleteDb.close();
	}
	releaseCourse.resolve();
	await assert.rejects(
		coursePending,
		(error: unknown) => error instanceof LearningError && error.status === 409 && /课程/.test(error.message),
	);
	const afterCourseDelete = storedCourse(deletedCourseId);
	assert.equal(afterCourseDelete.course, undefined);
	assert.equal(afterCourseDelete.topics.length, 0);
	assert.equal(afterCourseDelete.questions.length, 0);
});
