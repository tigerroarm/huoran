import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { ServerEvent } from "../src/core/events.ts";

const root = mkdtempSync(join(tmpdir(), "huoran-learning-events-"));
const previousEnv = new Map<string, string | undefined>();
for (const key of ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "LH_IGNORE_ENV_KEYS", "OPENAI_API_KEY"]) {
	previousEnv.set(key, process.env[key]);
}
process.env.LH_DATA_DIR = join(root, "data");
process.env.LH_AUTH_FILE = join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
process.env.OPENAI_API_KEY = "offline-learning-events-key";
delete process.env.LH_PUBLIC_DEMO;

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
	throw new Error("Unexpected network in learning event tests");
};

after(() => {
	globalThis.fetch = originalFetch;
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

const { emit, subscribe, SERVER_EVENT_TYPES } = await import("../src/core/events.ts");
const { eventsResponse } = await import("../src/server/events-stream.ts");
const { withLedger, runLocalCommand, runLearningCommand, recordEmbeddedQuiz } = await import("../src/server/learning-service.ts");
const { learningPolicy, learningGet, learningPost, learningQuizPost } = await import("../src/server/learning-http.ts");
const { learningFile } = await import("../src/store/learning.ts");
const { learningSnapshot } = await import("../src/server/learning-snapshot.ts");
const { writeSettings } = await import("../src/store/settings.ts");

const T = Date.parse("2026-12-25T23:30:00.000Z");

function capture() {
	const events: ServerEvent[] = [];
	const off = subscribe((event) => {
		if (event.type === "learning-changed") events.push(event);
	});
	return { events, off };
}

function run(command: Parameters<typeof runLocalCommand>[1], at: number) {
	return withLedger((store) => runLocalCommand(store, command, at), true);
}

function coursePack(title: string, topics: Array<{ title: string; prompts: string[] }>) {
	return {
		version: 1,
		title,
		topics: topics.map((topic) => ({
			title: topic.title,
			questions: topic.prompts.map((prompt, index) => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: index % 3,
				explanation: `${prompt}的解析`,
				hint: `${prompt}的提示`,
			})),
		})),
	};
}

test("核心事件词汇包含 learning-changed，SSE 帧只发送空载荷", async () => {
	assert.ok((SERVER_EVENT_TYPES as readonly string[]).includes("learning-changed"));
	const got: ServerEvent[] = [];
	const off = subscribe((event) => got.push(event));
	const res = eventsResponse();
	const reader = res.body!.getReader();
	try {
		emit("learning-changed", {});
		const { value, done } = await reader.read();
		assert.equal(done, false);
		assert.equal(new TextDecoder().decode(value!), "event: learning-changed\ndata: {}\n\n");
		assert.deepEqual(got, [{ type: "learning-changed" }]);
	} finally {
		off();
		await reader.cancel();
	}
});

test("公开示范课拒绝所有学习写入口，不建档且不发事件", async () => {
	const { events, off } = capture();
	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const post = (body: unknown) => learningPost(new Request("http://localhost/api/huoran/learning", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}));
		assert.equal((await post({ action: "create", course: { title: "示范课", topics: ["主题"] } })).status, 403);
		const policy = learningPolicy(new Request("http://localhost/api/huoran/learning/policy", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ maxTasks: 1 }),
		}));
		assert.equal((await policy).status, 403);
		const quiz = learningQuizPost(new Request("http://localhost/api/huoran/learning/quiz", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({}),
		}));
		assert.equal((await quiz).status, 403);
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
		off();
	}
	assert.equal(events.length, 0);
	assert.equal(existsSync(learningFile()), false);
});

test("课程、导入与排课策略只在真实变更提交后通知一次，查询/无效/重复/回滚不发", async () => {
	const { events, off } = capture();
	try {
		const created = run({
			action: "create",
			course: {
				title: "SECRET_COURSE_TITLE",
				goal: "SECRET_COURSE_GOAL",
				topics: ["SECRET_TOPIC_TITLE"],
				minutes: 25,
			},
		}, T);
		const courseId = created.courseId!;
		assert.equal(events.length, 1);
		assert.deepEqual(events[0], { type: "learning-changed" });
		assert.equal(JSON.stringify(events), '[{"type":"learning-changed"}]');
		assert.doesNotMatch(JSON.stringify(events), /SECRET_COURSE_TITLE|SECRET_COURSE_GOAL|SECRET_TOPIC_TITLE/);
		assert.equal(JSON.stringify(events).includes(courseId), false);

		assert.equal(learningGet(new Request("http://localhost/api/huoran/learning")).status, 200);
		assert.equal((await learningPolicy(new Request("http://localhost/api/huoran/learning/policy"))).status, 200);
		withLedger((store) => learningSnapshot(store, { now: T, timeZone: "Asia/Shanghai" }), false);
		assert.equal(events.length, 1);

		const sameUpdate = {
			action: "update" as const,
			courseId,
			title: "SECRET_COURSE_TITLE",
			goal: "SECRET_COURSE_GOAL",
			examDate: "",
			minutes: 25,
		};
		run(sameUpdate, T + 1_000);
		assert.equal(events.length, 1);
		run({ ...sameUpdate, title: "更新后的标题", examDate: "2027-01-15" }, T + 2_000);
		assert.equal(events.length, 2);
		assert.deepEqual(events[1], { type: "learning-changed" });
		assert.throws(() => run({ ...sameUpdate, courseId: "missing" }, T + 3_000));
		assert.equal(events.length, 2);

		run({ action: "archive", courseId, archived: true }, T + 4_000);
		assert.equal(events.length, 3);
		run({ action: "archive", courseId, archived: true }, T + 5_000);
		assert.equal(events.length, 3);
		run({ action: "archive", courseId, archived: false }, T + 6_000);
		assert.equal(events.length, 4);
		run({ action: "archive", courseId, archived: false }, T + 7_000);
		assert.equal(events.length, 4);

		const topicId = withLedger((store) => store.topics(courseId)[0]!.id, false);
		run({ action: "understood", topicId }, T + 8_000);
		assert.equal(events.length, 5);
		run({ action: "understood", topicId }, T + 9_000);
		assert.equal(events.length, 5);

		const policyRequest = (method: string, body?: unknown) => learningPolicy(new Request("http://localhost/api/huoran/learning/policy", {
			method,
			...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
		}));
		assert.equal((await policyRequest("POST", { maxTasks: 2, taskMinutes: { learn: 7 } })).status, 200);
		assert.equal(events.length, 6);
		assert.equal((await policyRequest("POST", { maxTasks: 2, taskMinutes: { learn: 7 } })).status, 200);
		assert.equal(events.length, 6);
		assert.equal((await policyRequest("POST", { maxTasks: 0 })).status, 400);
		assert.equal(events.length, 6);
		assert.equal((await policyRequest("GET")).status, 200);
		assert.equal(events.length, 6);

		const imported = run({ action: "import", pack: coursePack("导入课程", [{ title: "导入知识点", prompts: ["导入题一"] }]) }, T + 10_000);
		assert.ok(imported.courseId);
		assert.equal(events.length, 7);
		assert.throws(() => run({ action: "import", pack: { version: 1, title: "坏包", topics: [] } }, T + 11_000));
		assert.equal(events.length, 7);

		const beforeCourses = withLedger((store) => store.courses().length, false);
		assert.throws(() => run({ action: "create", course: { title: "回滚课程", topics: ["重复", "重复"] } }, T + 12_000));
		assert.equal(events.length, 7);
		assert.equal(withLedger((store) => store.courses().length, false), beforeCourses);

		assert.ok(events.every((event) => JSON.stringify(event) === '{"type":"learning-changed"}'));
	} finally {
		off();
	}
});

test("作答、开题、考试草稿、交卷与内嵌练习仅在真实成功后通知一次", async () => {
	const { events, off } = capture();
	const base = T + 20_000;
	try {
		const courseId = run({
			action: "import",
			pack: coursePack("作答课程", [{ title: "作答知识点", prompts: ["题干一", "题干二"] }]),
		}, base).courseId!;
		assert.equal(events.length, 1);
		const questions = withLedger((store) => store.questions(courseId), false);
		const q1 = questions[0]!;
		const q2 = questions[1]!;

		const sessionId = run({ action: "start", questionId: q1.id }, base + 1_000).sessionId!;
		assert.equal(events.length, 1);
		assert.equal(run({ action: "start", questionId: q1.id }, base + 2_000).sessionId, sessionId);
		assert.equal(events.length, 1);
		assert.ok(run({ action: "hint", sessionId }, base + 3_000).hint);
		assert.equal(events.length, 1);
		assert.ok(run({ action: "solution", sessionId }, base + 4_000).solution);
		assert.equal(events.length, 1);
		assert.throws(() => run({ action: "answer", sessionId, choice: 99 }, base + 5_000));
		assert.equal(events.length, 1);

		const attempt = run({ action: "answer", sessionId, choice: q1.answer, reasoning: "PRIVATE_REASONING" }, base + 6_000).attempt!;
		assert.equal(events.length, 2);
		assert.deepEqual(events[1], { type: "learning-changed" });
		assert.doesNotMatch(JSON.stringify(events), /PRIVATE_REASONING|题干一/);
		assert.equal(JSON.stringify(events).includes(courseId), false);
		assert.deepEqual(run({ action: "answer", sessionId, choice: q1.answer }, base + 7_000).attempt, attempt);
		assert.equal(events.length, 2);
		assert.throws(() => run({ action: "answer", sessionId, choice: (q1.answer + 1) % q1.options.length }, base + 8_000));
		assert.equal(events.length, 2);

		const exam = run({ action: "exam-start", courseId }, base + 9_000).exam!;
		assert.equal(events.length, 2);
		assert.equal(run({ action: "exam-start", courseId }, base + 10_000).exam!.id, exam.id);
		assert.equal(events.length, 2);
		const examQuestionId = exam.questionIds.find((id) => id === q2.id)!;
		run({ action: "exam-save", examId: exam.id, questionId: examQuestionId, choice: q2.answer, reasoning: "EXAM_PRIVATE" }, base + 11_000);
		assert.equal(events.length, 2);
		run({ action: "exam-save", examId: exam.id, questionId: examQuestionId, choice: q2.answer, reasoning: "EXAM_PRIVATE" }, base + 12_000);
		assert.equal(events.length, 2);

		run({ action: "exam-submit", examId: exam.id }, base + 13_000);
		assert.equal(events.length, 3);
		assert.deepEqual(events[2], { type: "learning-changed" });
		run({ action: "exam-submit", examId: exam.id }, base + 14_000);
		assert.equal(events.length, 3);
		run({ action: "exam-get", examId: exam.id }, base + 15_000);
		assert.equal(events.length, 3);

		const emptyCourse = run({
			action: "import",
			pack: coursePack("空卷课程", [{ title: "空卷知识点", prompts: ["空卷题一"] }]),
		}, base + 16_000).courseId!;
		assert.equal(events.length, 4);
		const emptyExam = run({ action: "exam-start", courseId: emptyCourse }, base + 17_000).exam!;
		assert.equal(events.length, 4);
		assert.throws(() => run({ action: "exam-submit", examId: emptyExam.id }, base + 18_000), /至少作答一道题/);
		assert.equal(events.length, 4);

		const quiz = {
			stableId: "quiz_events_chat",
			source: "chat" as const,
			sourceId: "SECRET_CHAT_ID",
			courseTitle: "SECRET_QUIZ_COURSE",
			topicTitle: "SECRET_QUIZ_TOPIC",
			question: { prompt: "SECRET_QUIZ_PROMPT", options: ["甲", "乙", "丙"], answer: 0, explanation: "SECRET_QUIZ_EXPLANATION" },
		};
		const recordQuiz = (choice: number | null, at: number) =>
			withLedger((store) => recordEmbeddedQuiz(store, quiz, choice, undefined, at), true);
		assert.deepEqual(recordQuiz(null, base + 19_000), { viewed: true });
		assert.equal(events.length, 5);
		assert.doesNotMatch(JSON.stringify(events), /SECRET_CHAT_ID|SECRET_QUIZ_COURSE|SECRET_QUIZ_TOPIC|SECRET_QUIZ_PROMPT/);
		recordQuiz(null, base + 20_000);
		assert.equal(events.length, 5);
		const quizAnswer = recordQuiz(quiz.question.answer, base + 21_000);
		assert.ok("attempt" in quizAnswer && quizAnswer.attempt);
		assert.equal(events.length, 6);
		recordQuiz(quiz.question.answer, base + 22_000);
		assert.equal(events.length, 6);
		assert.deepEqual(recordQuiz((quiz.question.answer + 1) % quiz.question.options.length, base + 23_000), {
			conflict: true,
			questionId: quiz.stableId,
		});
		assert.equal(events.length, 6);

		const handbookQuiz = {
			...quiz,
			stableId: "quiz_events_handbook",
			source: "handbook" as const,
			sourceId: "SECRET_HANDBOOK_ID",
		};
		const recorded = withLedger((store) => recordEmbeddedQuiz(store, handbookQuiz, handbookQuiz.question.answer, "SECRET_REASONING", base + 24_000), true);
		assert.ok("attempt" in recorded && recorded.attempt);
		assert.equal(events.length, 7);
		withLedger((store) => recordEmbeddedQuiz(store, handbookQuiz, handbookQuiz.question.answer, "SECRET_REASONING", base + 25_000), true);
		assert.equal(events.length, 7);
		assert.ok(events.every((event) => JSON.stringify(event) === '{"type":"learning-changed"}'));
	} finally {
		off();
	}
});

test("失败回滚重置变更标记，后续只读不误发", () => {
	const { events, off } = capture();
	try {
		assert.throws(() => withLedger((store) => {
			store.savePolicy({ maxTasks: 3 });
			throw new Error("rollback");
		}, true));
		assert.equal(events.length, 0);
		withLedger((store) => store.policy(), false);
		assert.equal(events.length, 0);
		withLedger((store) => store.savePolicy({ maxTasks: 3 }), true);
		assert.equal(events.length, 1);
		withLedger((store) => store.policy(), false);
		assert.equal(events.length, 1);
	} finally {
		off();
	}
});

test("模型出题入库只在成功写入后通知一次，重复与失败不发", async () => {
	writeSettings({
		version: 1,
		models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" }, thinkingLevel: "minimal" } },
	});
	const { events, off } = capture();
	const previousFetch = globalThis.fetch;
	const base = T + 60_000;
	let prompt = "模型生成题：二加二";
	const modelJson = () => JSON.stringify({
		prompt,
		options: ["选项甲", "选项乙", "选项丙"],
		answer: 1,
		explanation: "解析",
		hint: "提示",
		errors: ["误区甲", "", "误区丙"],
	});
	globalThis.fetch = async (input, init) => {
		const request = new Request(input, init);
		await request.text();
		const item = {
			type: "message",
			id: "msg_learning_events",
			role: "assistant",
			status: "completed",
			content: [{ type: "output_text", text: modelJson(), annotations: [] }],
		};
		const events = [
			{ type: "response.created", response: { id: "resp_learning_events", status: "in_progress" } },
			{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
			{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: modelJson() },
			{ type: "response.output_item.done", output_index: 0, item },
			{
				type: "response.completed",
				response: { id: "resp_learning_events", status: "completed", output: [item], usage: { input_tokens: 4, output_tokens: 4, total_tokens: 8 } },
			},
		];
		return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
			headers: { "content-type": "text/event-stream" },
		});
	};
	try {
		const courseId = run({
			action: "import",
			pack: coursePack("生成课程", [{ title: "生成知识点", prompts: ["原题：一加一"] }]),
		}, base).courseId!;
		assert.equal(events.length, 1);
		const topicId = withLedger((store) => store.topics(courseId)[0]!.id, false);

		const generated = await runLearningCommand({ action: "generate", topicId }, new AbortController().signal);
		assert.ok(generated.questionId);
		assert.equal(events.length, 2);
		assert.deepEqual(events[1], { type: "learning-changed" });
		assert.doesNotMatch(JSON.stringify(events), /模型生成题|选项甲/);

		await assert.rejects(runLearningCommand({ action: "generate", topicId }, new AbortController().signal), /重复/);
		assert.equal(events.length, 2);

		globalThis.fetch = async () => { throw new Error("offline model failure"); };
		prompt = "模型生成题：三加三";
		await assert.rejects(runLearningCommand({ action: "generate", topicId }, new AbortController().signal), /模型|生成|失败|暂时/);
		assert.equal(events.length, 2);
	} finally {
		globalThis.fetch = previousFetch;
		off();
	}
});
