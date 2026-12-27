import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { LearningCommand } from "../src/core/learning.ts";
import { DAY_MS } from "../src/core/study-stats.ts";
import { LearningLedger } from "../src/store/learning.ts";
import { LearningError } from "../src/server/learning-session.ts";
import { runLocalCommand } from "../src/server/learning-service.ts";

const start = Date.parse("2026-12-25T23:30:00.000Z");
const HOUR_MS = 3_600_000;
type Command = Exclude<LearningCommand, { action: "generate" }>;

function coursePack(title: string, prompts: string[]) {
	return {
		version: 1,
		title,
		topics: [{
			title: `${title}主题`,
			questions: prompts.map(prompt => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: 0,
				explanation: `${prompt}的解析`,
				hint: `${prompt}的提示`,
			})),
		}],
	};
}

function withRunner(t: { after(fn: () => void): void }) {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = (command: Command, at: number) =>
		store.transaction(() => runLocalCommand(store, command, at));
	return { store, run };
}

test("T0 锁错题 25h 后交卷揭示答案，下一秒重练原题记 repeat 且不清错", t => {
	const { store, run } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("延迟揭示", ["题一", "题二"]) }, start).courseId!;
	const [q1, q2] = store.questions(courseId).map(question => store.question(question.id)!);
	const exam = run({ action: "exam-start", courseId }, start).exam!;
	const wrong = (q1!.answer + 1) % q1!.options.length;
	run({ action: "exam-save", examId: exam.id, questionId: q1!.id, choice: wrong }, start);

	const submittedAt = start + 25 * HOUR_MS;
	assert.equal(store.latestExamRevealAt(courseId, q1!.id, submittedAt, DAY_MS), undefined);
	const report = run({ action: "exam-submit", examId: exam.id }, submittedAt).exam!;
	const examAttempt = report.attempts![0]!;
	assert.equal(examAttempt.at, start, "保留 lockedAt 作为原始证据时间");
	assert.equal(examAttempt.correct, false);
	assert.equal(report.submittedAt, submittedAt);
	assert.equal(store.latestExamRevealAt(courseId, q1!.id, submittedAt, DAY_MS), submittedAt);
	assert.equal(store.latestExamRevealAt(courseId, q1!.id, submittedAt - 1, DAY_MS), undefined);

	const answeredAt = submittedAt + 1000;
	const sessionId = run({ action: "start", questionId: q1!.id }, answeredAt).sessionId!;
	const redo = run({ action: "answer", sessionId, choice: q1!.answer }, answeredAt).attempt!;
	assert.equal(redo.correct, true);
	assert.equal(redo.assistance, "repeat");
	const topic = store.topic(q1!.topicId)!;
	assert.equal(topic.activeErrors, 1, "刚揭示答案后的重做不能清除错题");
	assert.equal(topic.stage, "guided");
	assert.equal(topic.independentCorrect, 0);
});

test("仅已作答题交卷揭示；同题、未答题与交卷 24h 边界分开判定", t => {
	const { store, run } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("边界揭示", ["已答一", "未答二", "边界三"]) }, start).courseId!;
	const [q1, q2, q3] = store.questions(courseId).map(question => store.question(question.id)!);
	const exam = run({ action: "exam-start", courseId }, start).exam!;
	const wrong = (question: typeof q1) => (question!.answer + 1) % question!.options.length;
	run({ action: "exam-save", examId: exam.id, questionId: q1!.id, choice: wrong(q1) }, start);
	run({ action: "exam-save", examId: exam.id, questionId: q3!.id, choice: wrong(q3) }, start);

	const submittedAt = start + 25 * HOUR_MS;
	const beforeSubmit = submittedAt - 1000;
	const beforeSession = run({ action: "start", questionId: q1!.id }, beforeSubmit).sessionId!;
	assert.equal(store.session(beforeSession)!.assistance, "none", "未提交的答案不得提前作为揭示证据");
	assert.doesNotMatch(JSON.stringify(run({ action: "exam-get", examId: exam.id }, beforeSubmit).exam), /解析|correct|explanation/);

	run({ action: "exam-submit", examId: exam.id }, submittedAt);
	assert.equal(store.latestExamRevealAt(courseId, q1!.id, submittedAt, DAY_MS), submittedAt);
	assert.equal(store.latestExamRevealAt(courseId, q2!.id, submittedAt, DAY_MS), undefined, "未作答题不揭示");
	assert.equal(store.latestExamRevealAt(courseId, q1!.id, submittedAt + DAY_MS, DAY_MS), undefined);

	const within = submittedAt + DAY_MS - 1;
	const q1Session = run({ action: "start", questionId: q1!.id }, within).sessionId!;
	assert.equal(run({ action: "answer", sessionId: q1Session, choice: q1!.answer }, within).attempt!.assistance, "repeat");
	const q2Session = run({ action: "start", questionId: q2!.id }, within).sessionId!;
	assert.equal(run({ action: "answer", sessionId: q2Session, choice: q2!.answer }, within).attempt!.assistance, "none");

	const atBoundary = submittedAt + DAY_MS;
	const q3Session = run({ action: "start", questionId: q3!.id }, atBoundary).sessionId!;
	assert.equal(run({ action: "answer", sessionId: q3Session, choice: q3!.answer }, atBoundary).attempt!.assistance, "none");
});

test("跨页 pending 会话交卷后继承重做，重启仍保留揭示与并发幂等", t => {
	const dir = mkdtempSync(join(tmpdir(), "huoran-evidence-reveal-"));
	const file = join(dir, "learning.sqlite");
	let store = new LearningLedger(file);
	t.after(() => {
		try { store.close(); } catch { /* 已关闭 */ }
		rmSync(dir, { recursive: true, force: true });
	});
	const run = (command: Command, at: number) =>
		store.transaction(() => runLocalCommand(store, command, at));

	const courseId = run({ action: "import", pack: coursePack("跨页揭示", ["跨页题"]) }, start).courseId!;
	const question = store.question(store.questions(courseId)[0]!.id)!;
	const tabA = run({ action: "start", questionId: question.id }, start).sessionId!;
	const tabB = run({ action: "start", questionId: question.id }, start).sessionId!;
	assert.equal(tabB, tabA, "并发标签页复用同一未交卷会话");

	const exam = run({ action: "exam-start", courseId }, start).exam!;
	const lockedAt = start + 1000;
	run({ action: "exam-save", examId: exam.id, questionId: question.id, choice: (question.answer + 1) % question.options.length }, lockedAt);
	store.close();
	store = new LearningLedger(file);

	const submittedAt = lockedAt + 25 * HOUR_MS;
	const report = run({ action: "exam-submit", examId: exam.id }, submittedAt).exam!;
	assert.equal(report.attempts![0]!.at, lockedAt);
	store.close();
	store = new LearningLedger(file);
	assert.equal(store.latestExamRevealAt(courseId, question.id, submittedAt, DAY_MS), submittedAt);

	const answeredAt = submittedAt + 1000;
	const first = run({ action: "answer", sessionId: tabA, choice: question.answer }, answeredAt).attempt!;
	assert.equal(first.assistance, "repeat");
	const replay = run({ action: "answer", sessionId: tabB, choice: question.answer }, answeredAt).attempt!;
	assert.equal(replay.id, first.id);
	assert.throws(
		() => run({ action: "answer", sessionId: tabB, choice: (question.answer + 1) % question.options.length }, answeredAt),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);
	assert.equal(store.topic(question.topicId)!.activeErrors, 1);
});

test("旧会话自动 repeat 到期按当刻状态重判，主动看提示或答案等待 24h 仍保留", t => {
	const { store, run } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("长会话", ["纯重做题", "提示反例题", "答案反例题"]) }, start).courseId!;
	const [pure, hinted, solved] = store.questions(courseId).map(question => store.question(question.id)!);
	const wrong = (question: typeof pure) => (question!.answer + 1) % question!.options.length;
	for (const question of [pure!, hinted!, solved!]) {
		const sessionId = run({ action: "start", questionId: question.id }, start).sessionId!;
		assert.equal(run({ action: "answer", sessionId, choice: wrong(question) }, start).attempt!.assistance, "none");
	}

	const openedAt = start + HOUR_MS;
	const pureSession = run({ action: "start", questionId: pure!.id }, openedAt).sessionId!;
	const hintSession = run({ action: "start", questionId: hinted!.id }, openedAt).sessionId!;
	const solutionSession = run({ action: "start", questionId: solved!.id }, openedAt).sessionId!;
	assert.equal(store.session(pureSession)!.assistance, "repeat");
	assert.equal(store.session(hintSession)!.assistance, "repeat");
	assert.equal(store.session(solutionSession)!.assistance, "repeat");
	run({ action: "hint", sessionId: hintSession }, openedAt);
	run({ action: "solution", sessionId: solutionSession }, openedAt);

	const answeredAt = start + 25 * HOUR_MS;
	const pureAttempt = run({ action: "answer", sessionId: pureSession, choice: pure!.answer }, answeredAt).attempt!;
	assert.equal(pureAttempt.assistance, "none", "纯历史 repeat 到期后按当刻真实状态重判");
	const hintAttempt = run({ action: "answer", sessionId: hintSession, choice: hinted!.answer }, answeredAt).attempt!;
	assert.equal(hintAttempt.assistance, "hint", "本次会话主动看过提示不能因等待 24h 被抹掉");

	// 超过 24h 后重新打开同题也不能洗掉本次未交卷会话里看过的解答。
	const reopened = run({ action: "start", questionId: solved!.id }, answeredAt).sessionId!;
	assert.notEqual(reopened, solutionSession);
	assert.equal(store.session(reopened)!.assistance, "solution");
	const solutionAttempt = run({ action: "answer", sessionId: reopened, choice: solved!.answer }, answeredAt).attempt!;
	assert.equal(solutionAttempt.assistance, "solution");

	const topic = store.topic(pure!.topicId)!;
	assert.equal(topic.activeErrors, 2, "提示/答案反例不得清错或记独立");
	assert.equal(topic.independentCorrect, 1);
});

test("旧作答不会因后来交卷或迟到插入被倒灌为 repeat", t => {
	const { store, run } = withRunner(t);
	const courseId = run({ action: "import", pack: coursePack("不倒灌", ["旧证据题"]) }, start).courseId!;
	const question = store.question(store.questions(courseId)[0]!.id)!;
	const firstSession = run({ action: "start", questionId: question.id }, start).sessionId!;
	const first = run({ action: "answer", sessionId: firstSession, choice: question.answer }, start).attempt!;
	assert.equal(first.assistance, "none");

	const lockedAt = start + HOUR_MS;
	const exam = run({ action: "exam-start", courseId }, lockedAt).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: question.id, choice: (question.answer + 1) % question.options.length }, lockedAt);
	const submittedAt = lockedAt + 25 * HOUR_MS;
	run({ action: "exam-submit", examId: exam.id }, submittedAt);

	assert.equal(store.attempt(first.id)!.assistance, "none", "重放开旧证据不因后来的提交改成 repeat");
	assert.equal(store.latestExamRevealAt(courseId, question.id, submittedAt - 1, DAY_MS), undefined);

	const historical = start - 1000;
	assert.equal(store.latestExamRevealAt(courseId, question.id, historical, DAY_MS), undefined);
	const historicalSession = run({ action: "start", questionId: question.id }, historical).sessionId!;
	assert.equal(store.session(historicalSession)!.assistance, "none");
	const inserted = run({ action: "answer", sessionId: historicalSession, choice: question.answer }, historical).attempt!;
	assert.equal(inserted.assistance, "none", "迟到插入只按当时已有证据判定");
});
