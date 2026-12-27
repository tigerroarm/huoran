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
	calls.courses = 0;
	calls.questionIndex = 0;
	calls.attemptIndex = 0;
	const focused = reviewLearningSnapshot(store, { ...cases[0]!, focusTopicId: activeTopics[0]!.id });
	assert.deepEqual(calls, { courses: 1, questionIndex: 1, attemptIndex: 1 });
	assert.deepEqual(focused.plan, expectedGuarded.plan);
	assert.equal(focused.focusTask?.topicId, activeTopics[0]!.id);
	assert.ok(activeQuestions.some(question => question.id === focused.focusTask?.questionId && question.topicId === focused.focusTask?.topicId));
});

test("复习专练：目标已在计划时直接复用，未进计划时独立补选且不改写原计划", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = runner(store, () => start);
	const courseId = run({ action: "import", pack: coursePack("专练复用课程", [
		{ title: "复用主题", prompts: ["复用题干一", "复用题干二"] },
		{ title: "补选主题", prompts: ["补选题干"] },
	]) }).courseId!;
	const topics = store.topics(courseId);
	const reuseTopic = topics.find(topic => topic.title === "复用主题")!;
	const extraTopic = topics.find(topic => topic.title === "补选主题")!;
	const questions = store.questions(courseId);
	const reuseQuestions = questions.filter(question => question.topicId === reuseTopic.id);
	const extraQuestion = questions.find(question => question.topicId === extraTopic.id)!;
	const [q1, q2] = reuseQuestions;
	assert.ok(q1 && q2);
	const answerAt = (question: typeof q1, choice: number, at: number) => {
		const sessionId = run({ action: "start", questionId: question.id }, at).sessionId!;
		return run({ action: "answer", sessionId, choice }, at).attempt!;
	};

	// 刚独立订正原题后，正常计划已安排另一道变式；专练直接复用该任务。
	answerAt(q1, (q1.answer + 1) % q1.options.length, start + 1000);
	const correctedAt = start + 86_400_000 + 1000;
	answerAt(q1, q1.answer, correctedAt);
	const now = correctedAt + 1000;
	store.savePolicy({ maxTasks: 1 });
	const baseOptions = { now, timeZone: "Asia/Shanghai", minutes: 10 };
	const base = reviewLearningSnapshot(store, baseOptions);
	assert.equal("focusTask" in base, false);
	assert.deepEqual(base.plan.map(task => task.topicId), [reuseTopic.id]);

	const focusedReuse = reviewLearningSnapshot(store, { ...baseOptions, focusTopicId: reuseTopic.id });
	assert.deepEqual(focusedReuse.plan, base.plan);
	assert.deepEqual(focusedReuse.focusTask, base.plan.find(task => task.topicId === reuseTopic.id));
	assert.equal(focusedReuse.focusTask?.kind, "variant");
	assert.equal(focusedReuse.focusTask?.questionId, q2.id);
	assert.notEqual(focusedReuse.focusTask?.questionId, q1.id);
	const { focusTask: _reused, ...withoutFocus } = focusedReuse;
	assert.deepEqual(withoutFocus, base);

	// maxTasks=1 让补选主题未进计划；专练仍独立给出该知识点的题目，且计划保持原样。
	const focusedExtra = reviewLearningSnapshot(store, { ...baseOptions, focusTopicId: extraTopic.id });
	assert.deepEqual(focusedExtra.plan, base.plan);
	assert.equal(focusedExtra.plan.some(task => task.topicId === extraTopic.id), false);
	assert.equal(focusedExtra.focusTask?.topicId, extraTopic.id);
	assert.equal(focusedExtra.focusTask?.title, extraTopic.title);
	assert.equal(focusedExtra.focusTask?.kind, "learn");
	assert.equal(focusedExtra.focusTask?.questionId, extraQuestion.id);
	assert.equal(focusedExtra.focusTask?.minutes, 10);
	assert.match(focusedExtra.focusTask?.reason ?? "", /开始学习新知识点/);
});

test("复习专练：零配置下短预算与课程预算可补选，近期提示和同内容按 24h 规则处理", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = runner(store, () => start);
	const courseId = run({ action: "import", pack: coursePack("零配置专练课程", [
		{ title: "预算主题甲", prompts: ["预算甲题"] },
		{ title: "预算主题乙", prompts: ["预算乙题"] },
	]) }).courseId!;
	const topics = store.topics(courseId);
	const firstTopic = topics.find(topic => topic.title === "预算主题甲")!;
	const secondTopic = topics.find(topic => topic.title === "预算主题乙")!;
	const firstQuestion = store.questions(courseId).find(question => question.topicId === firstTopic.id)!;
	const secondQuestion = store.questions(courseId).find(question => question.topicId === secondTopic.id)!;
	const now = start + 1000;

	// 未保存任何策略：总时长 5 分钟被第一个知识点占满，第二个仍可按默认时长补选。
	const shortOptions = { now, timeZone: "Asia/Shanghai", minutes: 5 };
	const shortBase = reviewLearningSnapshot(store, shortOptions);
	assert.deepEqual(shortBase.plan.map(task => task.topicId), [firstTopic.id]);
	assert.equal(shortBase.plan[0]?.minutes, 5);
	const shortFocus = reviewLearningSnapshot(store, { ...shortOptions, focusTopicId: secondTopic.id });
	assert.deepEqual(shortFocus.plan, shortBase.plan);
	assert.equal(shortFocus.focusTask?.topicId, secondTopic.id);
	assert.equal(shortFocus.focusTask?.kind, "learn");
	assert.equal(shortFocus.focusTask?.questionId, secondQuestion.id);
	assert.equal(shortFocus.focusTask?.minutes, 5);
	assert.equal(firstQuestion.topicId, firstTopic.id);

	// 课程日常时长只有 5 分钟且已被占满：专练仍独立返回，单项不超过完整预算。
	run({ action: "update", courseId, title: "零配置专练课程", goal: "", minutes: 5 }, now);
	const budgetOptions = { now, timeZone: "Asia/Shanghai", minutes: 10 };
	const budgetBase = reviewLearningSnapshot(store, budgetOptions);
	assert.deepEqual(budgetBase.plan.map(task => task.topicId), [firstTopic.id]);
	assert.equal(budgetBase.plan[0]?.minutes, 5);
	const budgetFocus = reviewLearningSnapshot(store, { ...budgetOptions, focusTopicId: secondTopic.id });
	assert.deepEqual(budgetFocus.plan, budgetBase.plan);
	assert.equal(budgetFocus.focusTask?.topicId, secondTopic.id);
	assert.equal(budgetFocus.focusTask?.questionId, secondQuestion.id);
	assert.equal(budgetFocus.focusTask?.minutes, 5);
});

test("复习专练：近期提示与等价内容沿用 24h 规则，只有同内容时不谎称变式", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = runner(store, () => start);
	const courseId = run({ action: "import", pack: coursePack("同内容专练课程", [
		{ title: "优先主题", prompts: ["优先题干"] },
		{ title: "同内容主题", prompts: ["计算 2×3=？", "计算　2×3＝？", "计算 3×4=？"] },
		{ title: "仅同内容主题", prompts: ["计算 4×5=？", "计算　4×5＝？"] },
	]) }).courseId!;
	const topics = store.topics(courseId);
	const priorityTopic = topics.find(topic => topic.title === "优先主题")!;
	const mixedTopic = topics.find(topic => topic.title === "同内容主题")!;
	const duplicateTopic = topics.find(topic => topic.title === "仅同内容主题")!;
	const questions = store.questions(courseId);
	const byTopic = Map.groupBy(questions, question => question.topicId);
	const [qPriority] = byTopic.get(priorityTopic.id)!;
	const [eqA, eqB, distinct] = byTopic.get(mixedTopic.id)!;
	const [eqC, eqD] = byTopic.get(duplicateTopic.id)!;
	assert.ok(qPriority && eqA && eqB && distinct && eqC && eqD);
	const answerAt = (question: typeof eqA, at: number) => {
		const sessionId = run({ action: "start", questionId: question.id }, at).sessionId!;
		return run({ action: "answer", sessionId, choice: question.answer }, at).attempt!;
	};
	const now = start + 2 * 86_400_000;
	answerAt(qPriority, start);
	answerAt(eqA, start);
	answerAt(eqC, start);
	store.recordQuestionView(eqA.id, "hint", now - 3_600_000);
	store.recordQuestionView(eqC.id, "hint", now - 3_600_000);
	store.savePolicy({ maxTasks: 1 });
	const options = { now, timeZone: "Asia/Shanghai", minutes: 10 };

	// 提示只落在 eqA，但换序等价卡 eqB 同样在 24h 内；专练应选内容不同的变式。
	const mixed = reviewLearningSnapshot(store, { ...options, focusTopicId: mixedTopic.id });
	assert.equal(mixed.focusTask?.topicId, mixedTopic.id);
	assert.equal(mixed.focusTask?.kind, "variant");
	assert.equal(mixed.focusTask?.questionId, distinct.id);
	assert.notEqual(mixed.focusTask?.questionId, eqA.id);
	assert.notEqual(mixed.focusTask?.questionId, eqB.id);
	assert.match(mixed.focusTask?.reason ?? "", /变式/);

	// 题库只有两张等价卡时，近期提示让两张卡都不能充当新变式。
	const duplicate = reviewLearningSnapshot(store, { ...options, focusTopicId: duplicateTopic.id });
	assert.equal(duplicate.focusTask?.topicId, duplicateTopic.id);
	assert.equal(duplicate.focusTask?.kind, "check");
	assert.equal(duplicate.focusTask?.questionId, eqC.id);
	assert.match(duplicate.focusTask?.reason ?? "", /看过|24 小时|提示/);
	assert.doesNotMatch(duplicate.focusTask?.reason ?? "", /变式/);
});

test("复习专练：未知、归档、越界、无题与暂停知识点不返回任务，部分暂停不选中暂停题", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = runner(store, () => start);
	const activeId = run({ action: "import", pack: coursePack("专练过滤课程", [
		{ title: "部分暂停主题", prompts: ["部分暂停题干甲", "部分暂停题干乙"] },
		{ title: "全暂停主题", prompts: ["全暂停题干"] },
	]) }).courseId!;
	const otherActiveId = run({ action: "import", pack: coursePack("另一在学课程", [
		{ title: "他课主题", prompts: ["他课题干"] },
	]) }).courseId!;
	const archivedId = run({ action: "import", pack: coursePack("归档专练课程", [
		{ title: "归档主题", prompts: ["归档题干"] },
	]) }).courseId!;
	const noQuestionId = run({ action: "create", course: { title: "无题专练课程", topics: ["无题主题"] } }).courseId!;
	const activeTopics = store.topics(activeId);
	const partialTopic = activeTopics.find(topic => topic.title === "部分暂停主题")!;
	const pausedTopic = activeTopics.find(topic => topic.title === "全暂停主题")!;
	const otherTopic = store.topics(otherActiveId)[0]!;
	const archivedTopic = store.topics(archivedId)[0]!;
	const noQuestionTopic = store.topics(noQuestionId)[0]!;
	const partialQuestions = store.questions(activeId).filter(question => question.topicId === partialTopic.id);
	const pausedQuestion = store.questions(activeId).find(question => question.topicId === pausedTopic.id)!;
	const [pausedOne, activeOne] = partialQuestions;
	assert.ok(pausedOne && activeOne);
	const now = start + 1000;
	const options = { now, timeZone: "Asia/Shanghai", minutes: 10 };
	const expectNoFocus = (focusTopicId: string, extra: Partial<Parameters<typeof reviewLearningSnapshot>[1]> = {}) => {
		const result = reviewLearningSnapshot(store, { ...options, ...extra, focusTopicId });
		assert.equal("focusTask" in result, false, `${focusTopicId} 不应返回 focusTask`);
		return result;
	};
	expectNoFocus("missing-topic");

	run({ action: "pause-question", questionId: pausedOne.id, paused: true }, now);
	run({ action: "pause-question", questionId: pausedQuestion.id, paused: true }, now);
	run({ action: "archive", courseId: archivedId, archived: true }, now);

	// 部分暂停：选题只落在同知识点的可用题上，不选暂停题。
	const partial = reviewLearningSnapshot(store, { ...options, focusTopicId: partialTopic.id });
	assert.equal(partial.focusTask?.topicId, partialTopic.id);
	assert.equal(partial.focusTask?.questionId, activeOne.id);
	assert.notEqual(partial.focusTask?.questionId, pausedOne.id);
	const partialQuestion = partial.questions.find(question => question.id === partial.focusTask?.questionId);
	assert.ok(partialQuestion && partialQuestion.topicId === partialTopic.id && partialQuestion.pausedAt === undefined);

	// 全部暂停、归档课程、无题知识点、越界课程与跨 scope 均不返回任务。
	expectNoFocus(pausedTopic.id);
	expectNoFocus(archivedTopic.id);
	expectNoFocus(noQuestionTopic.id);
	expectNoFocus(otherTopic.id, { courseId: activeId });
	const archivedScope = expectNoFocus(partialTopic.id, { scope: "archived" });
	assert.equal(archivedScope.topics.some(topic => topic.id === partialTopic.id), false);
	const allScope = expectNoFocus(archivedTopic.id, { scope: "all" });
	assert.equal(allScope.topics.some(topic => topic.id === archivedTopic.id), true);
	const activeOnlyAudit = expectNoFocus(archivedTopic.id);
	assert.equal(JSON.stringify(activeOnlyAudit).includes("归档专练课程"), false);
	assert.equal(JSON.stringify(activeOnlyAudit).includes("归档主题"), false);
	// 指定课程外的在学知识点不会出现在过滤后的题面中。
	const outOfScope = reviewLearningSnapshot(store, { ...options, courseId: activeId, focusTopicId: otherTopic.id });
	assert.equal("focusTask" in outOfScope, false);
	assert.equal(outOfScope.questions.some(question => question.topicId === otherTopic.id), false);
});

test("复习 HTTP 契约：view=review 精简投影、普通 GET 与 view=home 保持不变且公开站拒绝", async t => {
	const file = learningFile();
	rmSync(file, { force: true });
	const store = new LearningLedger(file);
	let activeId = "";
	let archivedId = "";
	let activeTopicId = "";
	let archivedTopicId = "";
	try {
		const run = runner(store, () => start);
		archivedId = run({ action: "import", pack: coursePack("HTTP归档课程", [
			{ title: "HTTP归档主题", prompts: ["HTTP归档秘密题干"] },
		]) }).courseId!;
		activeId = run({ action: "import", pack: coursePack("HTTP在学课程", [
			{ title: "HTTP在学主题", prompts: ["HTTP在学题干一", "HTTP在学题干二"] },
		]) }).courseId!;
		activeTopicId = store.topics(activeId)[0]!.id;
		archivedTopicId = store.topics(archivedId)[0]!.id;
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
	let focusedReview: ReviewLearningSnapshot;
	let filteredReview: ReviewLearningSnapshot;
	let hiddenReview: ReviewLearningSnapshot;
	let archivedReview: ReviewLearningSnapshot;
	let allReview: ReviewLearningSnapshot;
	try {
		full = learningSnapshot(expectedStore, options);
		home = homeLearningSnapshot(expectedStore, options);
		review = reviewLearningSnapshot(expectedStore, options);
		focusedReview = reviewLearningSnapshot(expectedStore, { ...options, focusTopicId: activeTopicId });
		filteredReview = reviewLearningSnapshot(expectedStore, { ...options, courseId: activeId });
		hiddenReview = reviewLearningSnapshot(expectedStore, { ...options, courseId: archivedId });
		archivedReview = reviewLearningSnapshot(expectedStore, { ...options, scope: "archived" });
		allReview = reviewLearningSnapshot(expectedStore, { ...options, scope: "all" });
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
	assert.equal("focusTask" in reviewBody, false);
	assert.deepEqual(reviewBody.courseOptions.map(option => Object.keys(option).sort()), [["id", "title"]]);
	const reviewText = JSON.stringify(reviewBody);
	for (const forbidden of ["HTTP私有错误思路", "HTTP私有提示思路", "HTTP归档秘密题干", "HTTP归档主题", "explanation", "reasoning", "mistakes"]) {
		assert.equal(reviewText.includes(forbidden), false, `${forbidden} 不应出现在 HTTP 复习投影中`);
	}

	const focusedResponse = get(`?view=review&${query}&focusTopicId=${activeTopicId}`);
	assert.equal(focusedResponse.status, 200);
	assert.equal(focusedResponse.headers.get("cache-control"), "private, no-store");
	const focusedBody = await focusedResponse.json() as ReviewLearningSnapshot;
	assert.deepEqual(focusedBody, focusedReview);
	assert.equal(focusedBody.focusTask?.topicId, activeTopicId);
	assert.deepEqual(Object.keys(focusedBody.focusTask ?? {}).sort(), ["kind", "minutes", "questionId", "reason", "title", "topicId"]);
	const focusedQuestion = focusedBody.questions.find(question => question.id === focusedBody.focusTask?.questionId);
	assert.ok(focusedQuestion && focusedQuestion.topicId === activeTopicId && focusedQuestion.pausedAt === undefined);
	const focusedText = JSON.stringify(focusedBody);
	for (const forbidden of ["HTTP私有错误思路", "HTTP私有提示思路", "HTTP归档秘密题干", "HTTP归档主题", "explanation", "reasoning", "mistakes", "\"answer\""]) {
		assert.equal(focusedText.includes(forbidden), false, `${forbidden} 不应出现在 HTTP 专练投影中`);
	}
	assert.deepEqual(await get(`?view=review&${query}&focusTopicId=missing-topic`).json(), review);
	assert.deepEqual(await get(`?view=review&${query}&focusTopicId=${archivedTopicId}`).json(), review);
	assert.deepEqual(await get(`?view=review&${query}&scope=all&focusTopicId=${archivedTopicId}`).json(), allReview);
	assert.deepEqual(await get(`?view=review&${query}&courseId=${activeId}&focusTopicId=${archivedTopicId}`).json(), filteredReview);
	assert.deepEqual(await get(`?${query}&focusTopicId=${activeTopicId}`).json(), full);
	assert.deepEqual(await get(`?view=home&${query}&focusTopicId=${activeTopicId}`).json(), home);

	assert.deepEqual(await get(`?view=review&${query}&courseId=${activeId}`).json(), filteredReview);
	assert.deepEqual(await get(`?view=review&${query}&courseId=${archivedId}`).json(), hiddenReview);
	assert.deepEqual(await get(`?view=review&${query}&scope=archived`).json(), archivedReview);
	assert.deepEqual(await get(`?view=unknown&${query}`).json(), full);
	assert.equal(get("?view=review&minutes=0").status, 400);
	for (const invalid of ["", "%20%20", "x".repeat(257)]) {
		assert.equal(get(`?view=review&focusTopicId=${invalid}`).status, 400);
	}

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
