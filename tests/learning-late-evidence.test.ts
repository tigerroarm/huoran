import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY_MS } from "../src/core/study-stats.ts";
import type { LearningCommand } from "../src/core/learning.ts";
import { LearningLedger, type StoredQuestion } from "../src/store/learning.ts";
import { runLocalCommand } from "../src/server/learning-service.ts";
import { learningSnapshot } from "../src/server/learning-snapshot.ts";

const start = Date.parse("2026-12-25T23:30:00.000Z");

function coursePack(title: string, prompts: string[]) {
	return {
		version: 1,
		title,
		topics: [{
			title: `${title}主题`,
			questions: prompts.map((prompt, index) => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: index % 3,
				explanation: `${prompt}的解析`,
				hint: `${prompt}的提示`,
			})),
		}],
	};
}

function withRunner(t: { after(fn: () => void): void }) {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	let now = start;
	const run = (command: Exclude<LearningCommand, { action: "generate" }>, at = now) =>
		store.transaction(() => runLocalCommand(store, command, at));
	return { store, run, setNow: (value: number) => { now = value; }, getNow: () => now };
}

test("迟交插入锁卷题后，后续独立练习题改为变式并可在七天后掌握", t => {
	const { store, run, setNow } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("补偿课程", ["题一", "题二"]) }).courseId!;
	const [q1, q2] = store.questions(courseId).map(question => store.question(question.id)!);
	const exam = run({ action: "exam-start", courseId }).exam!;

	setNow(start + 1000);
	run({ action: "exam-save", examId: exam.id, questionId: q2!.id, choice: q2!.answer });
	const lockedAt = start + 1000;

	setNow(start + 2000);
	const practiceSession = run({ action: "start", questionId: q1!.id }).sessionId!;
	const practice = run({ action: "answer", sessionId: practiceSession, choice: q1!.answer, reasoning: "独立推导" }).attempt!;
	assert.equal(practice.kind, "practice");
	assert.equal(practice.assistance, "none");

	setNow(start + 3000);
	const report = run({ action: "exam-submit", examId: exam.id }).exam!;
	const examAttempt = report.attempts![0]!;
	assert.equal(examAttempt.questionId, q2!.id);
	assert.equal(examAttempt.at, lockedAt);
	assert.equal(examAttempt.kind, "practice");

	const topic = store.topic(q1!.topicId)!;
	assert.equal(topic.stage, "transfer");
	assert.equal(topic.transferAt, practice.at);
	assert.equal(topic.dueAt, practice.at + 7 * DAY_MS);
	const stored = store.attempts(topic.id);
	assert.deepEqual(stored.map(a => [a.questionId, a.kind, a.at, a.assistance]), [
		[q2!.id, "practice", lockedAt, "none"],
		[q1!.id, "variant", practice.at, "none"],
	]);
	// 迟交只重算类别和派生状态，不覆盖原有作答内容。
	assert.deepEqual([stored[1]!.choice, stored[1]!.answer, stored[1]!.reasoning, stored[1]!.explanation],
		[q1!.answer, q1!.answer, "独立推导", "题一的解析"]);

	setNow(practice.at + 7 * DAY_MS);
	const reviewSession = run({ action: "start", questionId: q1!.id }).sessionId!;
	const review = run({ action: "answer", sessionId: reviewSession, choice: q1!.answer }).attempt!;
	assert.equal(review.kind, "review");
	assert.equal(store.topic(topic.id)!.stage, "mastered");
	assert.equal(store.topic(topic.id)!.masteredAt, review.at);
});

test("同知识点多题锁定时间乱序时按锁定时间回放类别和变式时间", t => {
	const { store, run, setNow } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("乱序课程", ["题一", "题二", "题三"]) }).courseId!;
	const [q1, q2, q3] = store.questions(courseId).map(question => store.question(question.id)!);
	const exam = run({ action: "exam-start", courseId }).exam!;

	// 先锁卷面最后一题，中间练习第一题，最后锁第二题，交卷时按锁定时间重排。
	setNow(start);
	run({ action: "exam-save", examId: exam.id, questionId: q3!.id, choice: q3!.answer });
	setNow(start + 1000);
	const practiceSession = run({ action: "start", questionId: q1!.id }).sessionId!;
	const practice = run({ action: "answer", sessionId: practiceSession, choice: q1!.answer }).attempt!;
	setNow(start + 2000);
	run({ action: "exam-save", examId: exam.id, questionId: q2!.id, choice: q2!.answer });
	setNow(start + 3000);
	run({ action: "exam-submit", examId: exam.id });

	const topic = store.topic(q1!.topicId)!;
	assert.equal(topic.stage, "transfer");
	assert.equal(topic.transferAt, practice.at);
	assert.equal(topic.dueAt, practice.at + 7 * DAY_MS);
	const stored = store.attempts(topic.id);
	assert.deepEqual(stored.map(a => [a.questionId, a.kind, a.at]), [
		[q3!.id, "practice", start],
		[q1!.id, "variant", start + 1000],
		[q2!.id, "variant", start + 2000],
	]);
});

test("考试批次跨锁定时间穿插普通练习时按锁定时间回放顺序与类别", t => {
	const { store, run, setNow } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("穿插课程", ["题一", "题二", "题三"]) }).courseId!;
	const [q1, q2, q3] = store.questions(courseId).map(question => store.question(question.id)!);
	const exam = run({ action: "exam-start", courseId }, start).exam!;

	// 模拟批次锁定：先锁题一，期间普通练习题二，最后锁题三，交卷时再统一回放。
	run({ action: "exam-save", examId: exam.id, questionId: q1!.id, choice: q1!.answer }, start + 1000);
	setNow(start + 2000);
	const practiceSession = run({ action: "start", questionId: q2!.id }).sessionId!;
	const practice = run({ action: "answer", sessionId: practiceSession, choice: q2!.answer }).attempt!;
	run({ action: "exam-save", examId: exam.id, questionId: q3!.id, choice: q3!.answer }, start + 3000);
	setNow(start + 4000);
	const report = run({ action: "exam-submit", examId: exam.id }).exam!;

	const topic = store.topic(q1!.topicId)!;
	assert.equal(topic.stage, "transfer");
	assert.equal(topic.transferAt, practice.at);
	assert.equal(topic.dueAt, practice.at + 7 * DAY_MS);
	assert.deepEqual(store.attempts(topic.id).map(a => [a.questionId, a.kind, a.at]), [
		[q1!.id, "practice", start + 1000],
		[q2!.id, "variant", start + 2000],
		[q3!.id, "variant", start + 3000],
	]);
	assert.deepEqual(report.attempts?.map(a => [a.questionId, a.kind, a.at]), [
		[q1!.id, "practice", start + 1000],
		[q3!.id, "variant", start + 3000],
	]);
});

test("考试批次跨时间穿插普通练习时，批次中间假掌握不落首掌握标记", t => {
	const { store, run, setNow } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("穿插掌握课程", ["题一", "题二"]) }).courseId!;
	const [q1, q2] = store.questions(courseId).map(question => store.question(question.id)!);
	const answer = (question: StoredQuestion, at: number) => {
		setNow(at);
		const sessionId = run({ action: "start", questionId: question.id }).sessionId!;
		return run({ action: "answer", sessionId, choice: question.answer }).attempt!;
	};
	answer(q1!, start);
	const variant = answer(q2!, start + 1000);
	assert.equal(store.topic(q1!.topicId)!.transferAt, variant.at);

	const lockedAt = variant.at + 7 * DAY_MS;
	setNow(lockedAt);
	const exam = run({ action: "exam-start", courseId }).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: q1!.id, choice: q1!.answer });
	// 锁定延迟复习后先穿插普通练习（真实时间在两次锁定之间），再锁定同批次错题。
	answer(q2!, lockedAt + DAY_MS);
	run({ action: "exam-save", examId: exam.id, questionId: q2!.id, choice: (q2!.answer + 1) % 3 }, lockedAt + 2 * DAY_MS);
	run({ action: "exam-submit", examId: exam.id }, lockedAt + 3 * DAY_MS);

	const topic = store.topic(q1!.topicId)!;
	assert.equal(topic.stage, "guided");
	assert.equal(topic.masteredAt, undefined);
	assert.equal(topic.activeErrors, 1);
	assert.deepEqual(store.firstMasteries(), []);
	assert.deepEqual(store.attempts(topic.id).map(a => [a.questionId, a.kind, a.at]), [
		[q1!.id, "practice", start],
		[q2!.id, "variant", start + 1000],
		[q1!.id, "review", lockedAt],
		[q2!.id, "practice", lockedAt + DAY_MS],
		[q2!.id, "practice", lockedAt + 2 * DAY_MS],
	]);
});

test("迟交重放校正历史作答类别后，读取旧试卷报告同步修正内嵌副本", t => {
	const { store, run, setNow } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("副本课程", ["题一", "题二"]) }).courseId!;
	const [q1, q2] = store.questions(courseId).map(question => store.question(question.id)!);

	setNow(start);
	const firstExam = run({ action: "exam-start", courseId }).exam!;
	run({ action: "exam-save", examId: firstExam.id, questionId: q2!.id, choice: q2!.answer }, start + 1000);
	setNow(start + 2000);
	const firstReport = run({ action: "exam-submit", examId: firstExam.id }).exam!;
	assert.equal(firstReport.attempts![0]!.kind, "practice");

	// 后续迟交的历史作答插到旧考试之前，使旧考试里的独立题改为变式。
	setNow(start + 3000);
	const secondExam = run({ action: "exam-start", courseId }).exam!;
	run({ action: "exam-save", examId: secondExam.id, questionId: q1!.id, choice: q1!.answer }, start + 500);
	setNow(start + 4000);
	run({ action: "exam-submit", examId: secondExam.id });

	const stored = store.attempts(q1!.topicId);
	assert.deepEqual(stored.map(a => [a.questionId, a.kind, a.at]), [
		[q1!.id, "practice", start + 500],
		[q2!.id, "variant", start + 1000],
	]);
	assert.equal(run({ action: "exam-get", examId: firstExam.id }).exam!.attempts![0]!.kind, "variant");
	assert.equal(run({ action: "exam-submit", examId: firstExam.id }).exam!.attempts![0]!.kind, "variant");
});

test("同一次交卷先延迟复习正确后答错，不留下中间掌握标记且最终统计一致", t => {
	const { store, run, setNow } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("中间态课程", ["题一", "题二"]) }).courseId!;
	const [q1, q2] = store.questions(courseId).map(question => store.question(question.id)!);
	const answer = (question: StoredQuestion, at: number) => {
		setNow(at);
		const sessionId = run({ action: "start", questionId: question.id }).sessionId!;
		return run({ action: "answer", sessionId, choice: question.answer }).attempt!;
	};
	answer(q1!, start);
	const variant = answer(q2!, start + 1000);
	assert.equal(store.topic(q1!.topicId)!.transferAt, variant.at);

	const lockedAt = variant.at + 7 * DAY_MS;
	setNow(lockedAt);
	const exam = run({ action: "exam-start", courseId }).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: q1!.id, choice: q1!.answer });
	run({ action: "exam-save", examId: exam.id, questionId: q2!.id, choice: (q2!.answer + 1) % 3 });
	setNow(lockedAt + 1000);
	run({ action: "exam-submit", examId: exam.id });

	const topic = store.topic(q1!.topicId)!;
	assert.equal(topic.stage, "guided");
	assert.equal(topic.masteredAt, undefined);
	assert.equal(topic.activeErrors, 1);
	assert.ok(topic.dueAt !== undefined && topic.dueAt > lockedAt);
	assert.deepEqual(store.firstMasteries(), []);
	const snapshot = learningSnapshot(store, { now: lockedAt + 1000, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(snapshot.stats.masteredToday, 0);
	assert.equal(snapshot.stats.masteredWeek, 0);
	assert.equal(snapshot.stats.openErrors, 1);
});

test("迟交错误推翻历史上已标注的掌握时清除旧标记，但保留后续真实遗忘前的首次掌握", t => {
	const { store, run, setNow } = withRunner(t);
	// 场景一：迟交错误插入到既有掌握之前，历史掌握结论不成立，必须清除 mastered 标记。
	const invalidCourse = run({ action: "import", pack: coursePack("推翻课程", ["题一", "题二", "题三"]) }).courseId!;
	const [i1, i2, i3] = store.questions(invalidCourse).map(question => store.question(question.id)!);
	const practice = (question: StoredQuestion, at: number, correct = true) => {
		setNow(at);
		const sessionId = run({ action: "start", questionId: question.id }).sessionId!;
		return run({ action: "answer", sessionId, choice: correct ? question.answer : (question.answer + 1) % 3 }).attempt!;
	};
	practice(i1!, start);
	const invalidVariant = practice(i2!, start + 1000);
	const lockedWrongAt = invalidVariant.at + 6 * DAY_MS;
	setNow(lockedWrongAt);
	const exam = run({ action: "exam-start", courseId: invalidCourse }).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: i3!.id, choice: (i3!.answer + 1) % 3 });
	const masteredAt = invalidVariant.at + 7 * DAY_MS;
	const masterAttempt = practice(i1!, masteredAt);
	assert.equal(masterAttempt.kind, "review");
	assert.equal(store.topic(i1!.topicId)!.stage, "mastered");
	assert.deepEqual(store.firstMasteries(), [{ topicId: i1!.topicId, at: masteredAt }]);

	const invalidSubmitAt = masteredAt + 2 * DAY_MS;
	setNow(invalidSubmitAt);
	run({ action: "exam-submit", examId: exam.id });
	const invalidTopic = store.topic(i1!.topicId)!;
	assert.equal(invalidTopic.masteredAt, undefined);
	assert.equal(invalidTopic.activeErrors, 1);
	assert.ok(invalidTopic.dueAt !== undefined && invalidTopic.dueAt > masteredAt);
	assert.deepEqual(store.firstMasteries(), []);
	const invalidSnapshot = learningSnapshot(store, { now: invalidSubmitAt, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(invalidSnapshot.stats.masteredToday, 0);
	assert.equal(invalidSnapshot.stats.masteredWeek, 0);

	// 场景二：真实掌握之后另一次独立练习答错，应保留真实发生过的首次掌握历史。
	const keptCourse = run({ action: "import", pack: coursePack("保留课程", ["题一", "题二"]) }).courseId!;
	const [k1, k2] = store.questions(keptCourse).map(question => store.question(question.id)!);
	const keptPractice = (question: StoredQuestion, at: number, correct = true) => {
		setNow(at);
		const sessionId = run({ action: "start", questionId: question.id }).sessionId!;
		return run({ action: "answer", sessionId, choice: correct ? question.answer : (question.answer + 1) % 3 }).attempt!;
	};
	keptPractice(k1!, start);
	const keptVariant = keptPractice(k2!, start + 1000);
	const keptMasteredAt = keptVariant.at + 7 * DAY_MS;
	keptPractice(k1!, keptMasteredAt);
	assert.equal(store.topic(k1!.topicId)!.stage, "mastered");
	const forgotAt = keptMasteredAt + DAY_MS;
	keptPractice(k2!, forgotAt, false);
	assert.notEqual(store.topic(k1!.topicId)!.stage, "mastered");
	assert.deepEqual(store.firstMasteries(), [{ topicId: k1!.topicId, at: keptMasteredAt }]);
	const keptSnapshot = learningSnapshot(store, { now: forgotAt, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(keptSnapshot.stats.masteredWeek, 1);
});

test("迟交新增掌握按锁定时间推进 FSRS，不再沿用旧 transfer 到期时间", t => {
	const { store, run, setNow } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("排期课程", ["题一", "题二"]) }).courseId!;
	const [q1, q2] = store.questions(courseId).map(question => store.question(question.id)!);
	const answer = (question: StoredQuestion, at: number) => {
		setNow(at);
		const sessionId = run({ action: "start", questionId: question.id }).sessionId!;
		return run({ action: "answer", sessionId, choice: question.answer }).attempt!;
	};
	answer(q1!, start);
	const variant = answer(q2!, start + 1000);
	const lockedAt = variant.at + 7 * DAY_MS;
	setNow(lockedAt);
	const exam = run({ action: "exam-start", courseId }).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: q1!.id, choice: q1!.answer });

	const practiceAt = lockedAt + DAY_MS;
	setNow(practiceAt);
	const helped = run({ action: "start", questionId: q1!.id }).sessionId!;
	run({ action: "hint", sessionId: helped });
	const hintAttempt = run({ action: "answer", sessionId: helped, choice: q1!.answer }).attempt!;
	assert.equal(hintAttempt.assistance, "hint");
	assert.equal(store.topic(q1!.topicId)!.stage, "transfer");
	assert.equal(store.topic(q1!.topicId)!.dueAt, variant.at + 7 * DAY_MS);

	const submittedAt = practiceAt + 1000;
	setNow(submittedAt);
	const report = run({ action: "exam-submit", examId: exam.id }).exam!;
	const examAttempt = report.attempts![0]!;
	assert.equal(examAttempt.at, lockedAt);
	assert.equal(examAttempt.kind, "review");
	assert.equal(examAttempt.assistance, "none");

	const topic = store.topic(q1!.topicId)!;
	assert.equal(topic.stage, "mastered");
	assert.equal(topic.masteredAt, lockedAt);
	assert.ok(topic.dueAt !== undefined && topic.dueAt > topic.masteredAt);
	assert.ok(topic.dueAt > submittedAt);
	const stored = store.attempts(topic.id);
	assert.deepEqual(stored.map(a => [a.questionId, a.kind, a.at, a.assistance]), [
		[q1!.id, "practice", start, "none"],
		[q2!.id, "variant", variant.at, "none"],
		[q1!.id, "review", lockedAt, "none"],
		[q1!.id, "practice", practiceAt, "hint"],
	]);
	const snapshot = learningSnapshot(store, { now: submittedAt, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(snapshot.stats.due, 0);
	assert.equal(snapshot.plan.some(task => task.topicId === topic.id && task.kind === "review"), false);
});
