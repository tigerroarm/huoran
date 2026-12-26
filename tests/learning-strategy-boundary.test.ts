import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DAY_MS } from "../src/core/study-stats.ts";
import { learningGuidance } from "../src/core/learning-strategy.ts";
import type { GradedAttempt, LearningSnapshot } from "../src/core/learning.ts";
import { LearningLedger, type StoredQuestion } from "../src/store/learning.ts";
import { getHelp, startPractice, submitPractice } from "../src/server/learning-session.ts";
import { learningSnapshot } from "../src/server/learning-snapshot.ts";

const START = Date.parse("2026-12-25T23:30:00.000Z");

function createLedger(t: TestContext, questionIds: string[]) {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	store.saveCourse({
		id: "course-a", title: "策略边界课程", goal: "", minutes: 60,
		createdAt: START - 10 * DAY_MS,
	});
	store.saveTopic({
		id: "topic-a", courseId: "course-a", title: "策略边界知识点", stage: "new",
		attempts: 0, independentCorrect: 0, activeErrors: 0,
		reason: "还没有作答记录。", prerequisites: [],
	});
	const questions: StoredQuestion[] = questionIds.map((id) => ({
		id, topicId: "topic-a", prompt: `题目 ${id}`, options: ["甲", "乙", "丙"],
		answer: 0, explanation: `${id} 解析`, hint: `${id} 提示`,
		errors: ["误区一", "误区二", "误区三"], source: "course", hasHint: true,
	}));
	for (const question of questions) store.addQuestion(question);
	const answer = (
		question: StoredQuestion,
		at: number,
		options: { choice?: number; hint?: boolean } = {},
	): GradedAttempt => store.transaction(() => {
		const session = startPractice(store, question, at);
		if (options.hint) getHelp(store, session, question, "hint", at);
		const active = options.hint ? store.session(session.id)! : session;
		return submitPractice(store, active, question, {
			choice: options.choice ?? question.answer,
		}, at);
	});
	return { store, questions, answer };
}

function snapshot(store: LearningLedger, now: number, minutes = 60): LearningSnapshot {
	return learningSnapshot(store, { now, timeZone: "Asia/Shanghai", minutes });
}

test("真实内存档案：错题短间隔到期仍先 repair，24 小时后仍不降为 review", (t) => {
	const { store, questions, answer } = createLedger(t, ["q1", "q2"]);
	const [q1, q2] = questions as [StoredQuestion, StoredQuestion];
	const wrong = answer(q1, START, { choice: (q1.answer + 1) % q1.options.length });
	assert.equal(wrong.correct, false);
	assert.equal(wrong.assistance, "none");
	const topic = store.topic("topic-a")!;
	assert.equal(topic.stage, "exploring");
	assert.equal(topic.activeErrors, 1);
	const dueAt = topic.dueAt;
	assert.ok(dueAt !== undefined && dueAt > START && dueAt <= START + DAY_MS);

	const due = snapshot(store, dueAt);
	const dueTask = due.plan.find((task) => task.topicId === topic.id);
	assert.equal(dueTask?.kind, "repair");
	assert.notEqual(dueTask?.kind, "review");
	assert.equal(dueTask?.questionId, q2.id);
	assert.match(dueTask?.reason ?? "", /同一知识点/);

	const nextDay = snapshot(store, START + DAY_MS);
	const repairTask = nextDay.plan.find((task) => task.topicId === topic.id);
	assert.equal(repairTask?.kind, "repair");
	assert.equal(repairTask?.questionId, q1.id);
	assert.match(repairTask?.reason ?? "", /已满 24 小时/);
	assert.match(repairTask?.reason ?? "", /独立订正原错题/);
});

test("错题解法的查看时间影响选题，但不会代替作答或改变学习进度", (t) => {
	const { store, questions, answer } = createLedger(t, ["old", "fresh"]);
	const [old, fresh] = questions as [StoredQuestion, StoredQuestion];
	answer(old, START, { choice: 1 });
	const viewedAt = START + 8 * DAY_MS;
	const before = snapshot(store, viewedAt);
	assert.equal(before.plan[0]?.questionId, old.id);
	store.recordQuestionView(old.id, "solution", viewedAt);
	const after = snapshot(store, viewedAt);
	assert.equal(after.plan[0]?.questionId, fresh.id);
	assert.match(after.plan[0]?.reason ?? "", /加练同一知识点/);
	assert.deepEqual(after.stats, before.stats);
	assert.deepEqual(after.topics, before.topics);
	assert.deepEqual(after.mistakes, before.mistakes);
	assert.equal(snapshot(store, viewedAt - 1).plan[0]?.questionId, old.id);
	assert.equal(snapshot(store, viewedAt + DAY_MS - 1).plan[0]?.questionId, fresh.id);
	assert.equal(snapshot(store, viewedAt + DAY_MS).plan[0]?.questionId, old.id);
});

test("只剩一道题时，刚看过作答历史的排课不能承诺可以独立订正", (t) => {
	const { store, questions, answer } = createLedger(t, ["only"]);
	answer(questions[0]!, START, { choice: 1 });
	const viewedAt = START + 8 * DAY_MS;
	store.recordQuestionView("only", "hint", viewedAt);
	const task = snapshot(store, viewedAt + DAY_MS - 1).plan[0]!;
	assert.equal(task.questionId, "only");
	assert.equal(task.kind, "repair");
	assert.match(task.reason, /看过.*间隔 24 小时/);
	assert.doesNotMatch(task.reason, /已满|已答对|刚答错/);
	assert.match(snapshot(store, viewedAt + DAY_MS).plan[0]?.reason ?? "", /先独立订正/);
});

test("真实内存档案：首次独立后短间隔到期仍为 variant，单题当日重做降为 check", (t) => {
	const { store, questions, answer } = createLedger(t, ["q1", "q2"]);
	const [q1, q2] = questions as [StoredQuestion, StoredQuestion];
	const independent = answer(q1, START);
	assert.equal(independent.assistance, "none");
	const topic = store.topic("topic-a")!;
	assert.equal(topic.stage, "independent");
	const dueAt = topic.dueAt;
	assert.ok(dueAt !== undefined && dueAt > START && dueAt <= START + 3_600_000);
	const due = snapshot(store, dueAt);
	const variantTask = due.plan.find((item) => item.topicId === topic.id);
	assert.equal(variantTask?.kind, "variant");
	assert.equal(variantTask?.questionId, q2.id);
	assert.notEqual(variantTask?.kind, "review");

	const single = createLedger(t, ["only"]);
	const only = single.questions[0]!;
	single.answer(only, START);
	const singleTopic = single.store.topic("topic-a")!;
	assert.equal(singleTopic.stage, "independent");
	const singleDueAt = singleTopic.dueAt;
	assert.ok(singleDueAt !== undefined);
	const singleDue = snapshot(single.store, singleDueAt);
	const singleTask = singleDue.plan.find((item) => item.topicId === singleTopic.id);
	assert.equal(singleTask?.kind, "check");
	assert.equal(singleTask?.questionId, only.id);
	assert.doesNotMatch(singleTask?.reason ?? "", /变式/);
	assert.match(singleTask?.reason ?? "", /同一道题/);
	assert.match(singleTask?.reason ?? "", /24 小时/);
});

test("真实内存档案：提示答对后短间隔到期仍为 check 而非 review", (t) => {
	const { store, questions, answer } = createLedger(t, ["q1", "q2"]);
	const q1 = questions[0]!;
	const helped = answer(q1, START, { hint: true });
	assert.equal(helped.correct, true);
	assert.equal(helped.assistance, "hint");
	const topic = store.topic("topic-a")!;
	assert.equal(topic.stage, "guided");
	assert.equal(topic.activeErrors, 0);
	const dueAt = topic.dueAt;
	assert.ok(dueAt !== undefined && dueAt > START && dueAt <= START + 3_600_000);
	const due = snapshot(store, dueAt);
	const task = due.plan.find((item) => item.topicId === topic.id);
	assert.equal(task?.kind, "check");
	assert.notEqual(task?.kind, "review");
});

test("真实内存档案：提示旧题与刚独立新题构成合法变式并应用策略时长", (t) => {
	const { store, questions, answer } = createLedger(t, ["q0", "q1"]);
	const [q0, q1] = questions as [StoredQuestion, StoredQuestion];
	store.savePolicy({ taskMinutes: { variant: 30 } });
	const now = START + 10 * DAY_MS;
	answer(q1, now - 3 * DAY_MS, { hint: true });
	const independent = answer(q0, now - 60_000);
	assert.equal(independent.assistance, "none");
	const topic = store.topic("topic-a")!;
	assert.equal(topic.stage, "independent");
	const due = snapshot(store, now);
	const task = due.plan.find((item) => item.topicId === topic.id);
	assert.equal(task?.kind, "variant");
	assert.equal(task?.questionId, q1.id);
	assert.equal(task?.minutes, 30);
	assert.match(task?.reason ?? "", /变式/);
	assert.doesNotMatch(task?.reason ?? "", /同一道题/);
});

test("真实内存档案：guided 失误回退与 repeat 答错不虚报，快照仍保留 guided 状态", (t) => {
	const { store, questions, answer } = createLedger(t, ["q1", "q2"]);
	const [q1, q2] = questions as [StoredQuestion, StoredQuestion];
	answer(q1, START);
	const wrong = answer(q2, START + 60_000, { choice: (q2.answer + 1) % q2.options.length });
	assert.equal(wrong.correct, false);
	assert.equal(wrong.assistance, "none");
	const guided = snapshot(store, START + 2 * 60_000);
	const guidedTopic = guided.topics[0]!;
	assert.equal(guidedTopic.stage, "guided");
	assert.equal(guidedTopic.activeErrors, 1);
	assert.match(guidedTopic.reason, /答错/);
	assert.doesNotMatch(guidedTopic.reason, /答对|提示|答案/);
	const guidance = learningGuidance(guided.topics, "策略边界知识点");
	assert.doesNotMatch(guidance, /在提示或答案帮助下答对|重做原题答对/);
	assert.match(guidance, /下一步：先独立订正错题/);
	assert.equal(guided.plan.find((task) => task.topicId === guidedTopic.id)?.kind, "repair");

	const repeat = answer(q2, START + 3 * 60_000, { choice: (q2.answer + 1) % q2.options.length });
	assert.equal(repeat.correct, false);
	assert.equal(repeat.assistance, "repeat");
	const repeated = snapshot(store, START + 4 * 60_000);
	const repeatedTopic = repeated.topics[0]!;
	assert.equal(repeatedTopic.stage, "guided");
	assert.equal(repeatedTopic.activeErrors, 1);
	assert.match(repeatedTopic.reason, /答错/);
	assert.doesNotMatch(repeatedTopic.reason, /答对|重做原题答对/);
});
