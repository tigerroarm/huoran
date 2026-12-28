import assert from "node:assert/strict";
import { test } from "node:test";
import { LearningLedger } from "../src/store/learning.ts";
import { runLocalCommand } from "../src/server/learning-service.ts";
import { homeLearningSnapshot, learningSnapshot } from "../src/server/learning-snapshot.ts";
import { DAY_MS } from "../src/core/study-stats.ts";

test("只剩一门在学课程时，全局统计仍明确标记归档历史，按课读取时不混入", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const now = Date.parse("2026-12-27T01:00:00Z");
	const run = (command: Parameters<typeof runLocalCommand>[1], at = now) =>
		store.transaction(() => runLocalCommand(store, command, at));
	const active = run({ action: "import", pack: "calculus" }, now - 12 * DAY_MS).courseId!;
	const prior = run({ action: "import", pack: "calculus" }, now - 11 * DAY_MS).courseId!;
	const [q1, q2] = store.questions(prior);
	for (const [question, at] of [[q1!, now - 9 * DAY_MS], [q2!, now - 8 * DAY_MS], [q1!, now - DAY_MS]] as const) {
		const sessionId = run({ action: "start", questionId: question.id }, at).sessionId!;
		run({ action: "answer", sessionId, choice: question.answer }, at);
	}
	run({ action: "archive", courseId: prior, archived: true });
	const global = homeLearningSnapshot(store, { now, timeZone: "Asia/Shanghai" });
	assert.deepEqual(global.courses.map(c => c.id), [active]);
	assert.equal(global.stats.masteredWeek, 1);
	assert.equal(global.hasArchivedHistory, true);
	assert.equal(JSON.stringify(global).includes(prior), false);
	const scoped = homeLearningSnapshot(store, { now, timeZone: "Asia/Shanghai", courseId: active });
	assert.equal(scoped.hasArchivedHistory, undefined);
	assert.equal(scoped.stats.masteredWeek, 0);
	assert.equal(scoped.stats.delayedTotal, 0);
});

test("首页索引与完整档案共用统计口径，并且不读取题目、思路或历次解析", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const first = Date.parse("2026-12-25T23:30:00Z");
	const ids = [0, 1].map(() => store.transaction(() => runLocalCommand(store, { action: "import", pack: "calculus" }, first).courseId!));
	const [one, two] = store.questions(ids[0]);
	const another = store.questions(ids[1])[0]!;
	function answer(question: typeof another, at: number, correct: boolean) {
		store.transaction(() => {
			const sessionId = runLocalCommand(store, { action: "start", questionId: question.id }, at).sessionId!;
			runLocalCommand(store, { action: "answer", sessionId, choice: correct ? question.answer : (question.answer + 1) % question.options.length,
				reasoning: "只留在练习页的私有思路" }, at);
		});
	}
	answer(one!, first, false);
	answer(another, first, false);
	answer(one!, first + DAY_MS, true);
	answer(two!, first + DAY_MS + 1, true);
	const reviewed = first + 8 * DAY_MS + 1;
	const compare = (now: number, courseId?: string) => {
		const options = { now, courseId, timeZone: "Asia/Shanghai", minutes: 10 };
		const { mistakes, questions, ...expected } = learningSnapshot(store, options);
		const { openErrorsByCourse, ...actual } = homeLearningSnapshot(store, options);
		assert.deepEqual(actual, expected);
		assert.equal(Object.values(openErrorsByCourse).reduce((a, b) => a + b, 0), mistakes.filter(m => !m.resolvedAt).length);
		assert.doesNotMatch(JSON.stringify(actual), /只留在练习页的私有思路|explanation|reasoning|options/);
		assert.deepEqual(store.questionIndex(courseId), questions.map(({ id, topicId }) => ({ id, topicId })));
		return { ...actual, openErrorsByCourse };
	};
	const early = compare(first + DAY_MS + 1);
	assert.equal(early.date, "2026-12-27");
	assert.equal(early.stats.correctedToday, 1);
	assert.equal(early.openErrorsByCourse[ids[0]!], 1);
	answer(one!, reviewed, true);
	const all = compare(reviewed);
	assert.equal(all.stats.masteredWeek, 1);
	assert.equal(all.stats.delayedCorrect, 1);
	assert.deepEqual(all.openErrorsByCourse, { [ids[1]!]: 1 });
	assert.equal(compare(reviewed, ids[0]).stats.openErrors, 0);
	assert.equal(compare(reviewed, ids[1]).stats.masteredToday, 0);
	assert.equal(compare(reviewed, "unknown").topics.length, 0);
	store.questions = store.courseAttempts = store.attempts = () => { throw new Error("首页意外读取完整记录"); };
	assert.deepEqual(homeLearningSnapshot(store, { now: reviewed, timeZone: "Asia/Shanghai", minutes: 10 }), all);
});
