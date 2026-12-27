import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import type { LearningCommand, ReviewLearningSnapshot } from "../src/core/index.ts";

const root = mkdtempSync(join(tmpdir(), "huoran-review-projection-"));
const previousData = process.env.LH_DATA_DIR;
process.env.LH_DATA_DIR = join(root, "data");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

after(() => {
	if (previousData === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = previousData;
	rmSync(root, { recursive: true, force: true });
});

const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");
const { homeLearningSnapshot, learningSnapshot, reviewLearningSnapshot } = await import("../src/server/learning-snapshot.ts");
const { learningGet } = await import("../src/server/learning-http.ts");
const { apiRequestRefusal } = await import("../src/server/desktop-access.ts");

const start = Date.parse("2026-12-25T23:30:00.000Z");
type Command = Exclude<LearningCommand, { action: "generate" }>;

function coursePack(title: string, topics: Array<{ title: string; prompts: string[] }>) {
	return {
		version: 1,
		title,
		topics: topics.map(topic => ({
			title: topic.title,
			questions: topic.prompts.map((prompt, index) => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: index % 3,
				explanation: `${prompt}的私有解析`,
				hint: `${prompt}的私有提示`,
			})),
		})),
	};
}

function runner(store: InstanceType<typeof LearningLedger>, now: () => number) {
	return (command: Command, at = now()) => store.transaction(() => runLocalCommand(store, command, at));
}

test("复习投影：在学与归档课程、指定课/全部、统计顺序一致且不返回错题历史与私有内容", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = runner(store, () => start);

	const archivedId = run({ action: "import", pack: coursePack("归档课程", [
		{ title: "归档主题", prompts: ["归档秘密题干一", "归档秘密题干二"] },
	]) }).courseId!;
	const activeId = run({ action: "import", pack: coursePack("在学课程", [
		{ title: "在学主题", prompts: ["在学题干一", "在学题干二", "在学题干三", "在学题干四"] },
	]) }).courseId!;
	const otherActiveId = run({ action: "create", course: {
		title: "另一在学课程", goal: "另一课程目标", examDate: "2027-01-15", minutes: 37, topics: ["另一在学主题"],
	} }).courseId!;
	const archivedTopic = store.topics(archivedId)[0]!;
	const activeTopics = store.topics(activeId);
	const archivedQuestions = store.questions(archivedId).map(question => store.question(question.id)!);
	const activeQuestions = store.questions(activeId).map(question => store.question(question.id)!);
	const [q1, q2, q3, q4] = activeQuestions;
	assert.ok(q1 && q2 && q3 && q4 && archivedQuestions[0]);

	const answerAt = (question: NonNullable<typeof q1>, choice: number, at: number, reasoning?: string) => {
		const sessionId = run({ action: "start", questionId: question.id }, at).sessionId!;
		return run({ action: "answer", sessionId, choice, ...(reasoning ? { reasoning } : {}) }, at).attempt!;
	};

	// 归档课程也留有真实证据，验证 scope 投影与历史统计一致。
	answerAt(archivedQuestions[0]!, (archivedQuestions[0]!.answer + 1) % archivedQuestions[0]!.options.length, start, "归档私有思路");
	answerAt(q1, q1.answer, start + 60_000, "正确私有思路");
	answerAt(q2, (q2.answer + 1) % q2.options.length, start + 120_000, "错误私有思路");
	const hintSession = run({ action: "start", questionId: q3.id }, start + 180_000).sessionId!;
	assert.equal(run({ action: "hint", sessionId: hintSession }, start + 180_000).hint, "在学题干三的私有提示");
	run({ action: "answer", sessionId: hintSession, choice: q3.answer, reasoning: "提示私有思路" }, start + 180_000);
	const exam = run({ action: "exam-start", courseId: activeId }, start + 240_000).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: q4.id, choice: q4.answer, reasoning: "考试私有思路" }, start + 240_000);
	run({ action: "exam-submit", examId: exam.id }, start + 300_000);
	run({ action: "archive", courseId: archivedId, archived: true }, start + 400_000);

	const now = start + 500_000;
	const activeOptions = [
		{ id: otherActiveId, title: "另一在学课程" },
		{ id: activeId, title: "在学课程" },
	];
	const cases: Array<Parameters<typeof learningSnapshot>[1]> = [
		{ now, timeZone: "Asia/Shanghai", minutes: 10 },
		{ now, timeZone: "Asia/Shanghai", minutes: 10, courseId: activeId },
		{ now, timeZone: "Asia/Shanghai", minutes: 10, courseId: archivedId },
		{ now, timeZone: "Asia/Shanghai", minutes: 10, scope: "archived" },
		{ now, timeZone: "Asia/Shanghai", minutes: 10, scope: "all" },
		{ now, timeZone: "Asia/Shanghai", minutes: 10, scope: "archived", courseId: archivedId },
		{ now, timeZone: "Asia/Shanghai", minutes: 10, scope: "all", courseId: activeId },
	];
	for (const options of cases) {
		const full = learningSnapshot(store, options);
		const { mistakes, ...expected } = full;
		const review: ReviewLearningSnapshot = reviewLearningSnapshot(store, options);
		assert.deepEqual(review, { ...expected, courseOptions: activeOptions });
		assert.equal("mistakes" in review, false);
		const text = JSON.stringify(review);
		for (const forbidden of [
			"私有解析", "私有提示", "私有思路", "\"explanation\"", "\"reasoning\"",
			"\"mistakes\"", "\"history\"", "\"resolvedAt\"", "\"assistance\"", "\"choice\"",
			"\"answer\"", "\"errors\"",
		]) {
			assert.equal(text.includes(forbidden), false, `${forbidden} 不应出现在复习投影中`);
		}
		for (const question of review.questions) {
			assert.deepEqual(Object.keys(question).sort(), ["hasHint", "id", "options", "prompt", "source", "topicId"]);
		}
		for (const option of review.courseOptions) {
			assert.deepEqual(Object.keys(option).sort(), ["id", "title"]);
		}
	}

	const activeReview = reviewLearningSnapshot(store, cases[0]!);
	assert.deepEqual(activeReview.courses.map(course => course.id), [otherActiveId, activeId]);
	assert.deepEqual(activeReview.topics.map(topic => topic.id), [...activeTopics.map(topic => topic.id), store.topics(otherActiveId)[0]!.id]);
	assert.deepEqual(activeReview.questions.map(question => question.id), activeQuestions.map(question => question.id));
	assert.equal(activeReview.questions.some(question => question.topicId === archivedTopic.id), false);
	assert.ok(activeReview.plan.length > 0 && activeReview.plan.every(task => activeReview.topics.some(topic => topic.id === task.topicId)));
	assert.deepEqual(activeReview.courseOptions, activeOptions);
	assert.equal(JSON.stringify(activeReview).includes(archivedId), false);
	assert.equal(JSON.stringify(activeReview).includes("归档课程"), false);

	// 指定在学课程时，未选的在学课程只出现在 courseOptions 的 id/title 中。
	const filteredActive = reviewLearningSnapshot(store, cases[1]!);
	assert.deepEqual(filteredActive.courses.map(course => course.id), [activeId]);
	assert.deepEqual(filteredActive.questions.map(question => question.id), activeQuestions.map(question => question.id));
	assert.deepEqual(filteredActive.courseOptions, activeOptions);
	assert.equal(JSON.stringify(filteredActive).includes(otherActiveId), true);
	assert.equal(JSON.stringify(filteredActive).includes("另一在学课程"), true);
	assert.equal(JSON.stringify(filteredActive).includes("另一课程目标"), false);
	assert.equal(JSON.stringify(filteredActive).includes("2027-01-15"), false);

	const hiddenReview = reviewLearningSnapshot(store, cases[2]!);
	assert.deepEqual([hiddenReview.courses.length, hiddenReview.topics.length, hiddenReview.questions.length, hiddenReview.plan.length], [0, 0, 0, 0]);
	assert.deepEqual(hiddenReview.courseOptions, activeOptions);
	assert.equal(JSON.stringify(hiddenReview).includes(archivedId), false);

	const archivedReview = reviewLearningSnapshot(store, cases[3]!);
	assert.deepEqual(archivedReview.courses.map(course => course.id), [archivedId]);
	assert.ok(archivedReview.questions.every(question => question.topicId === archivedTopic.id));
	assert.deepEqual(archivedReview.plan, []);
	assert.deepEqual(archivedReview.courseOptions, activeOptions);

	const allReview = reviewLearningSnapshot(store, cases[4]!);
	assert.deepEqual(new Set(allReview.courses.map(course => course.id)), new Set([archivedId, activeId, otherActiveId]));
	assert.ok(allReview.questions.some(question => question.topicId === archivedTopic.id));
	assert.ok(allReview.questions.some(question => question.topicId === activeTopics[0]!.id));
	assert.deepEqual(allReview.courseOptions, activeOptions);

	// 统计/计划只走索引，不读取完整作答历史；课程与索引各只查询一次。
	const expectedGuarded = reviewLearningSnapshot(store, cases[0]!);
	const calls = { courses: 0, questionIndex: 0, attemptIndex: 0 };
	const originalCourses = store.courses.bind(store);
	const originalQuestionIndex = store.questionIndex.bind(store);
	const originalAttemptIndex = store.attemptIndex.bind(store);
	store.courses = () => { calls.courses++; return originalCourses(); };
	store.questionIndex = (courseId?: string) => { calls.questionIndex++; return originalQuestionIndex(courseId); };
	store.attemptIndex = (courseId?: string) => { calls.attemptIndex++; return originalAttemptIndex(courseId); };
	store.courseAttempts = () => { throw new Error("复习投影不得读取完整作答历史"); };
	store.attempts = () => { throw new Error("复习投影不得读取完整作答历史"); };
	assert.deepEqual(reviewLearningSnapshot(store, cases[0]!), expectedGuarded);
	assert.deepEqual(calls, { courses: 1, questionIndex: 1, attemptIndex: 1 });
});

test("复习 HTTP 契约：view=review 精简投影、普通 GET 与 view=home 保持不变且公开站拒绝", async t => {
	const file = learningFile();
	rmSync(file, { force: true });
	const store = new LearningLedger(file);
	let activeId = "";
	let archivedId = "";
	try {
		const run = runner(store, () => start);
		archivedId = run({ action: "import", pack: coursePack("HTTP归档课程", [
			{ title: "HTTP归档主题", prompts: ["HTTP归档秘密题干"] },
		]) }).courseId!;
		activeId = run({ action: "import", pack: coursePack("HTTP在学课程", [
			{ title: "HTTP在学主题", prompts: ["HTTP在学题干一", "HTTP在学题干二"] },
		]) }).courseId!;
		const [q1, q2] = store.questions(activeId).map(question => store.question(question.id)!);
		assert.ok(q1 && q2);
		const wrongSession = run({ action: "start", questionId: q1.id }, start + 1000).sessionId!;
		run({ action: "answer", sessionId: wrongSession, choice: (q1.answer + 1) % q1.options.length, reasoning: "HTTP私有错误思路" }, start + 1000);
		const hintSession = run({ action: "start", questionId: q2.id }, start + 2000).sessionId!;
		run({ action: "hint", sessionId: hintSession }, start + 2000);
		run({ action: "answer", sessionId: hintSession, choice: q2.answer, reasoning: "HTTP私有提示思路" }, start + 2000);
		run({ action: "archive", courseId: archivedId, archived: true }, start + 3000);
	} finally {
		store.close();
	}

	const now = start + 60_000;
	t.mock.method(Date, "now", () => now);
	const options = { now, timeZone: "Asia/Shanghai", minutes: 10 };
	const expectedStore = new LearningLedger(file);
	let full: ReturnType<typeof learningSnapshot>;
	let home: ReturnType<typeof homeLearningSnapshot>;
	let review: ReviewLearningSnapshot;
	let filteredReview: ReviewLearningSnapshot;
	let hiddenReview: ReviewLearningSnapshot;
	let archivedReview: ReviewLearningSnapshot;
	try {
		full = learningSnapshot(expectedStore, options);
		home = homeLearningSnapshot(expectedStore, options);
		review = reviewLearningSnapshot(expectedStore, options);
		filteredReview = reviewLearningSnapshot(expectedStore, { ...options, courseId: activeId });
		hiddenReview = reviewLearningSnapshot(expectedStore, { ...options, courseId: archivedId });
		archivedReview = reviewLearningSnapshot(expectedStore, { ...options, scope: "archived" });
	} finally {
		expectedStore.close();
	}

	const get = (query: string) => learningGet(new Request(`http://localhost/api/huoran/learning${query}`));
	const query = "timeZone=Asia%2FShanghai&minutes=10";
	const normalResponse = get(`?${query}`);
	assert.equal(normalResponse.status, 200);
	assert.equal(normalResponse.headers.get("cache-control"), "private, no-store");
	assert.deepEqual(await normalResponse.json(), full);

	const homeResponse = get(`?view=home&${query}`);
	assert.equal(homeResponse.status, 200);
	assert.deepEqual(await homeResponse.json(), home);

	const reviewResponse = get(`?view=review&${query}`);
	assert.equal(reviewResponse.status, 200);
	assert.equal(reviewResponse.headers.get("cache-control"), "private, no-store");
	const reviewBody = await reviewResponse.json() as ReviewLearningSnapshot;
	assert.deepEqual(reviewBody, review);
	assert.equal("mistakes" in reviewBody, false);
	assert.deepEqual(reviewBody.courseOptions.map(option => Object.keys(option).sort()), [["id", "title"]]);
	const reviewText = JSON.stringify(reviewBody);
	for (const forbidden of ["HTTP私有错误思路", "HTTP私有提示思路", "HTTP归档秘密题干", "HTTP归档主题", "explanation", "reasoning", "mistakes"]) {
		assert.equal(reviewText.includes(forbidden), false, `${forbidden} 不应出现在 HTTP 复习投影中`);
	}

	assert.deepEqual(await get(`?view=review&${query}&courseId=${activeId}`).json(), filteredReview);
	assert.deepEqual(await get(`?view=review&${query}&courseId=${archivedId}`).json(), hiddenReview);
	assert.deepEqual(await get(`?view=review&${query}&scope=archived`).json(), archivedReview);
	assert.deepEqual(await get(`?view=unknown&${query}`).json(), full);
	assert.equal(get("?view=review&minutes=0").status, 400);

	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const demoResponse = get("?view=review");
		assert.equal(demoResponse.status, 403);
		assert.match((await demoResponse.json() as { error: string }).error, /公开示范/);
		for (const env of [{ VERCEL: "1" }, { LH_PUBLIC_DEMO: "1" }]) {
			const request = new Request("http://localhost/api/huoran/learning?view=review", { method: "GET" });
			assert.match(apiRequestRefusal(request, env) ?? "", /公开示范课/);
		}
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
	}
});

test("长历史下复习投影仍与完整快照同一统计和顺序，且不读取完整作答历史", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = runner(store, () => start);
	const archivedId = run({ action: "import", pack: coursePack("长历史归档", [
		{ title: "长历史归档主题", prompts: ["长历史归档题干"] },
	]) }).courseId!;
	const activeId = run({ action: "import", pack: coursePack("长历史在学", [
		{ title: "长历史主题", prompts: ["长历史题干一", "长历史题干二", "长历史题干三"] },
	]) }).courseId!;
	const archivedQuestion = store.questions(archivedId).map(question => store.question(question.id)!)[0]!;
	const activeQuestions = store.questions(activeId).map(question => store.question(question.id)!);
	assert.equal(activeQuestions.length, 3);
	const archivedSession = run({ action: "start", questionId: archivedQuestion.id }, start).sessionId!;
	run({ action: "answer", sessionId: archivedSession, choice: archivedQuestion.answer, reasoning: "长历史归档思路" }, start);
	run({ action: "archive", courseId: archivedId, archived: true }, start + 1000);

	store.transaction(() => {
		for (let index = 0; index < 120; index++) {
			const at = start + index * 30 * 60_000;
			const question = activeQuestions[index % activeQuestions.length]!;
			const sessionId = runLocalCommand(store, { action: "start", questionId: question.id }, at).sessionId!;
			if (index % 5 === 0) runLocalCommand(store, { action: "hint", sessionId }, at);
			const correct = index % 4 !== 0;
			runLocalCommand(store, {
				action: "answer", sessionId,
				choice: correct ? question.answer : (question.answer + 1) % question.options.length,
				reasoning: `长历史私有思路${index}`,
			}, at);
		}
	});
	assert.ok(store.attempts().length > 100);

	const now = start + 121 * 30 * 60_000;
	const cases: Array<Parameters<typeof learningSnapshot>[1]> = [
		{ now, timeZone: "Asia/Shanghai", minutes: 10 },
		{ now, timeZone: "Asia/Shanghai", minutes: 10, courseId: activeId },
		{ now, timeZone: "Asia/Shanghai", minutes: 10, scope: "all" },
		{ now, timeZone: "Asia/Shanghai", minutes: 10, scope: "archived" },
	];
	const expected = cases.map(options => {
		const { mistakes: _mistakes, ...full } = learningSnapshot(store, options);
		return { options, expected: { ...full, courseOptions: [{ id: activeId, title: "长历史在学" }] } };
	});
	store.courseAttempts = () => { throw new Error("长历史复习投影不得读取完整作答历史"); };
	store.attempts = () => { throw new Error("长历史复习投影不得读取完整作答历史"); };
	for (const item of expected) {
		const review = reviewLearningSnapshot(store, item.options);
		assert.deepEqual(review, item.expected);
		assert.equal("mistakes" in review, false);
		assert.equal(JSON.stringify(review).includes("长历史私有思路"), false);
	}
});

test("数据损坏：未选归档课程坏题不污染在学复习，选中课程损坏返回通用 500", async t => {
	t.mock.method(console, "error", () => {});
	const file = learningFile();
	rmSync(file, { force: true });
	const store = new LearningLedger(file);
	let activeQuestionId = "";
	let archivedQuestionId = "";
	try {
		const run = runner(store, () => start);
		const archivedId = run({ action: "import", pack: coursePack("损坏归档课程", [
			{ title: "损坏归档主题", prompts: ["损坏归档题干"] },
		]) }).courseId!;
		const activeId = run({ action: "import", pack: coursePack("损坏在学课程", [
			{ title: "损坏在学主题", prompts: ["损坏在学题干"] },
		]) }).courseId!;
		archivedQuestionId = store.questions(archivedId)[0]!.id;
		activeQuestionId = store.questions(activeId)[0]!.id;
		run({ action: "archive", courseId: archivedId, archived: true }, start + 1000);
	} finally {
		store.close();
	}

	const db = new DatabaseSync(file);
	try {
		db.prepare("UPDATE questions SET body=? WHERE id=?").run("{broken", archivedQuestionId);
	} finally {
		db.close();
	}
	const activeResponse = learningGet(new Request("http://localhost/api/huoran/learning?view=review"));
	assert.equal(activeResponse.status, 200);
	const activeBody = await activeResponse.json() as ReviewLearningSnapshot;
	assert.equal(JSON.stringify(activeBody).includes(archivedQuestionId), false);
	assert.equal(JSON.stringify(activeBody).includes("损坏归档题干"), false);

	const corrupt = new DatabaseSync(file);
	try {
		corrupt.prepare("UPDATE questions SET body=? WHERE id=?").run("{broken", activeQuestionId);
	} finally {
		corrupt.close();
	}
	const failed = learningGet(new Request("http://localhost/api/huoran/learning?view=review"));
	assert.equal(failed.status, 500);
	assert.equal(failed.headers.get("cache-control"), "private, no-store");
	const failedBody = await failed.json() as { error: string };
	assert.equal(failedBody.error, "暂时无法访问学习档案，请稍后重试。");
	assert.equal(JSON.stringify(failedBody).includes("{broken"), false);

	rmSync(file, { force: true });
	writeFileSync(file, "not a sqlite database");
	const brokenFile = learningGet(new Request("http://localhost/api/huoran/learning?view=review"));
	assert.equal(brokenFile.status, 500);
	assert.deepEqual(await brokenFile.json(), { error: "暂时无法访问学习档案，请稍后重试。" });
});
