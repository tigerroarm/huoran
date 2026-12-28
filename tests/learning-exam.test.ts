import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { DAY_MS } from "../src/core/study-stats.ts";
import { subscribe } from "../src/core/events.ts";
import type { LearningCommand } from "../src/core/learning.ts";
import { addPracticeQuestion } from "../src/server/learning-courses.ts";
import { LearningLedger } from "../src/store/learning.ts";
import { LearningError } from "../src/server/learning-session.ts";
import { runLocalCommand } from "../src/server/learning-service.ts";

const start = Date.parse("2026-12-25T23:30:00.000Z");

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
				explanation: `${prompt}的解析`,
				hint: `${prompt}的提示`,
			})),
		})),
	};
}

function withStore(t: { after(fn: () => void): void }, file = ":memory:") {
	const store = new LearningLedger(file);
	t.after(() => store.close());
	return store;
}

function rawTableSnapshot(file: string, tables: readonly string[]): Record<string, unknown[]> {
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		return Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all()]));
	} finally { db.close(); }
}

function assertQuestionEvidenceSchema(file: string): void {
	const db = new DatabaseSync(file, { readOnly: true });
	try {
		const columns = db.prepare("PRAGMA table_info(question_evidence)").all() as Array<{ name?: unknown; type?: unknown; pk?: unknown }>;
		assert.deepEqual(Object.fromEntries(columns.map((column) => [String(column.name), String(column.type).toUpperCase()])), {
			question_id: "TEXT", topic_id: "TEXT", digest: "TEXT",
		});
		assert.equal(Number(columns.find((column) => column.name === "question_id")?.pk), 1);
	} finally { db.close(); }
}

function commandRunner(store: LearningLedger, now: () => number) {
	return (command: Exclude<LearningCommand, { action: "generate" }>, at = now()) =>
		store.transaction(() => runLocalCommand(store, command, at));
}

test("模拟考冻结本课题序、交卷前严格保密、跨标签页幂等与冲突拒绝", t => {
	const store = withStore(t);
	let now = start;
	const run = commandRunner(store, () => now);
	const c1 = run({ action: "import", pack: coursePack("课程一", [{ title: "主题一", prompts: ["题一", "题二", "题三"] }]) }).courseId!;
	const c2 = run({ action: "import", pack: coursePack("课程二", [{ title: "主题二", prompts: ["另一课题"] }]) }).courseId!;
	const q1 = store.questions(c1).map(question => question.id);
	const q2 = store.questions(c2).map(question => question.id);
	const empty = run({ action: "create", course: { title: "空课程", topics: ["空知识点"] } }).courseId!;
	assert.throws(() => run({ action: "exam-start", courseId: empty }), /还没有题目/);

	const started = run({ action: "exam-start", courseId: c1 }).exam!;
	assert.deepEqual(Object.keys(started).sort(), ["answers", "courseId", "id", "questionIds", "startedAt"]);
	assert.equal(started.courseId, c1);
	assert.equal(started.startedAt, now);
	assert.deepEqual(started.questionIds, q1);
	assert.deepEqual(started.answers, []);

	now += 1000;
	const resumed = run({ action: "exam-start", courseId: c1 }).exam!;
	assert.equal(resumed.id, started.id);
	assert.equal(resumed.startedAt, start);
	const otherExam = run({ action: "exam-start", courseId: c2 }).exam!;
	assert.notEqual(otherExam.id, started.id);
	assert.deepEqual(otherExam.questionIds, q2);
	assert.throws(() => run({ action: "exam-save", examId: started.id, questionId: q2[0]!, choice: 0 }), LearningError);
	assert.throws(() => run({ action: "exam-save", examId: otherExam.id, questionId: q1[0]!, choice: 0 }), LearningError);

	const firstQuestion = store.question(q1[0]!)!;
	const lockedAt = now;
	const saved = run({
		action: "exam-save", examId: started.id, questionId: firstQuestion.id,
		choice: firstQuestion.answer, reasoning: "  先移项  ",
	}).exam!;
	assert.deepEqual(saved.answers, [{ questionId: firstQuestion.id, choice: firstQuestion.answer, reasoning: "先移项" }]);
	assert.equal("attempts" in saved, false);
	assert.equal("submittedAt" in saved, false);
	assert.doesNotMatch(JSON.stringify(saved), /解析|correct|explanation|error/);
	const replay = run({ action: "exam-save", examId: started.id, questionId: firstQuestion.id, choice: firstQuestion.answer, reasoning: "先移项" });
	assert.deepEqual(replay, { exam: saved });
	assert.throws(
		() => run({ action: "exam-save", examId: started.id, questionId: firstQuestion.id, choice: (firstQuestion.answer + 1) % 3 }),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);
	assert.throws(
		() => run({ action: "exam-save", examId: started.id, questionId: firstQuestion.id, choice: firstQuestion.answer, reasoning: "改口" }),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);
	assert.equal(store.attempts().length, 0);
	assert.equal(store.topics(c1).every(topic => topic.attempts === 0 && topic.stage === "new"), true);
	assert.throws(() => run({ action: "exam-submit", examId: otherExam.id }), /至少作答一道题/);
	assert.equal(store.attempts().length, 0);

	now += 1000;
	const submitted = run({ action: "exam-submit", examId: started.id }).exam!;
	assert.equal(submitted.submittedAt, now);
	assert.equal(submitted.attempts?.length, 1);
	assert.equal(submitted.attempts?.[0]?.questionId, firstQuestion.id);
	assert.equal(submitted.attempts?.[0]?.at, lockedAt);
	assert.equal(submitted.attempts?.[0]?.correct, true);
	assert.equal(submitted.attempts?.[0]?.reasoning, "先移项");
	assert.equal(store.attempts().length, 1);
	const topicAfter = store.topic(firstQuestion.topicId)!;
	assert.deepEqual(run({ action: "exam-get", examId: started.id }).exam, submitted);

	now += DAY_MS;
	assert.deepEqual(run({ action: "exam-submit", examId: started.id }).exam, submitted);
	assert.equal(store.attempts().length, 1);
	assert.deepEqual(store.topic(firstQuestion.topicId), topicAfter);
	assert.throws(
		() => run({ action: "exam-save", examId: started.id, questionId: q1[1]!, choice: 0 }),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);
	const next = run({ action: "exam-start", courseId: c1 }).exam!;
	assert.notEqual(next.id, started.id);
	assert.equal(next.submittedAt, undefined);
	assert.deepEqual(next.questionIds, q1);
});

test("未交卷问卷跨重启恢复，失败交卷原子回滚，同毫秒按冻结题序判分", t => {
	const dir = mkdtempSync(join(tmpdir(), "huoran-exam-store-"));
	const file = join(dir, "learning.sqlite");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	let store = new LearningLedger(file);
	try {
		let now = start;
		const run = (command: Exclude<LearningCommand, { action: "generate" }>) =>
			store.transaction(() => runLocalCommand(store, command, now));
		const courseId = run({ action: "import", pack: coursePack("顺序课程", [
			{ title: "顺序主题", prompts: ["会错题", "会对题"] },
		]) }).courseId!;
		const questions = store.questions(courseId).map(question => store.question(question.id)!);
		const started = run({ action: "exam-start", courseId }).exam!;
		const wrong = (questions[0]!.answer + 1) % 3;
		run({ action: "exam-save", examId: started.id, questionId: questions[0]!.id, choice: wrong });
		store.close();

		store = new LearningLedger(file);
		const restored = store.transaction(() => runLocalCommand(store, { action: "exam-get", examId: started.id }, now)).exam!;
		assert.deepEqual(restored.answers, [{ questionId: questions[0]!.id, choice: wrong }]);
		assert.equal("attempts" in restored, false);
		assert.equal(store.transaction(() => runLocalCommand(store, { action: "exam-start", courseId }, now)).exam?.id, started.id);

		const stored = store.exam(started.id)!;
		store.saveExam({ ...stored, answers: [...stored.answers, { questionId: questions[1]!.id, choice: 99 }] });
		assert.throws(
			() => store.transaction(() => runLocalCommand(store, { action: "exam-submit", examId: started.id }, now)),
			LearningError,
		);
		assert.equal(store.attempts().length, 0);
		assert.equal(store.topics(courseId).every(topic => topic.attempts === 0), true);
		assert.equal(store.exam(started.id)!.submittedAt, undefined);

		store.saveExam({ ...stored, answers: [{ questionId: questions[0]!.id, choice: wrong }] });
		run({ action: "exam-save", examId: started.id, questionId: questions[1]!.id, choice: questions[1]!.answer });
		const submitted = run({ action: "exam-submit", examId: started.id }).exam!;
		assert.deepEqual(submitted.attempts?.map(attempt => attempt.questionId), questions.map(question => question.id));
		assert.deepEqual(store.attempts(questions[0]!.topicId).map(attempt => attempt.questionId), questions.map(question => question.id));
		assert.equal(store.topic(questions[0]!.topicId)!.stage, "independent");
		assert.equal(store.topic(questions[0]!.topicId)!.activeErrors, 1);
		assert.equal(submitted.attempts?.[0]?.correct, false);
		assert.equal(submitted.attempts?.[1]?.correct, true);
		store.close();

		store = new LearningLedger(file);
		const reopened = store.transaction(() => runLocalCommand(store, { action: "exam-get", examId: started.id }, now)).exam!;
		assert.equal(reopened.submittedAt, submitted.submittedAt);
		assert.deepEqual(reopened.attempts, submitted.attempts);
	} finally {
		try { store.close(); } catch { /* already closed */ }
	}
});

test("24h 内重做记 repeat 不记独立，提示/看答案覆盖重做并继承到交卷判分", t => {
	const store = withStore(t);
	const now = start;
	const run = commandRunner(store, () => now);
	const evidencePack = coursePack("证据课程", ["一", "二", "三", "四", "五", "六"].map(title => ({
		title, prompts: [`题${title}`],
	})));
	const courseId = run({ action: "import", pack: evidencePack }).courseId!;
	const questions = store.questions(courseId);
	const [q1, q2, q3, q4, q5, q6] = questions.map(question => question.id);
	const q = (id: string) => store.question(id)!;

	const practice = (id: string) => run({ action: "start", questionId: id }).sessionId!;
	const answer = (id: string, choice = q(id).answer) => {
		const sessionId = practice(id);
		const attempt = run({ action: "answer", sessionId, choice }).attempt!;
		return { sessionId, attempt };
	};

	const first = answer(q1!);
	assert.equal(first.attempt.assistance, "none");
	const repeat = answer(q1!);
	assert.equal(repeat.attempt.assistance, "repeat");
	assert.equal(repeat.attempt.correct, true);
	assert.equal(store.topic(q(q1!).topicId)!.independentCorrect, 1);
	assert.equal(store.topic(q(q1!).topicId)!.stage, "independent");

	const overrideSession = practice(q1!);
	assert.equal(store.session(overrideSession)!.assistance, "repeat");
	run({ action: "hint", sessionId: overrideSession });
	assert.equal(store.session(overrideSession)!.assistance, "hint");
	run({ action: "solution", sessionId: overrideSession });
	assert.equal(store.session(overrideSession)!.assistance, "solution");
	run({ action: "hint", sessionId: overrideSession });
	assert.equal(store.session(overrideSession)!.assistance, "solution");

	const hintSession = practice(q2!);
	run({ action: "hint", sessionId: hintSession });
	const solutionSession = practice(q3!);
	run({ action: "solution", sessionId: solutionSession });
	const recent = answer(q4!);
	assert.equal(recent.attempt.assistance, "none");

	const exam = run({ action: "exam-start", courseId }).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: q2!, choice: q(q2!).answer });
	run({ action: "exam-save", examId: exam.id, questionId: q3!, choice: q(q3!).answer });
	run({ action: "exam-save", examId: exam.id, questionId: q4!, choice: q(q4!).answer });
	run({ action: "exam-submit", examId: exam.id });
	const report = run({ action: "exam-get", examId: exam.id }).exam!;
	const byQuestion = new Map(report.attempts?.map(attempt => [attempt.questionId, attempt]));
	assert.equal(byQuestion.get(q2!)?.assistance, "hint");
	assert.equal(byQuestion.get(q3!)?.assistance, "solution");
	assert.equal(byQuestion.get(q4!)?.assistance, "repeat");
	assert.equal(byQuestion.has(q5!), false);
	assert.equal(store.topic(q(q2!).topicId)!.independentCorrect, 0);
	assert.equal(store.topic(q(q3!).topicId)!.independentCorrect, 0);
	assert.equal(store.topic(q(q4!).topicId)!.independentCorrect, 1);
	assert.equal(store.openSession(q2!)?.id, hintSession);
	assert.equal(store.openSession(q2!)?.assistance, "hint");
	assert.equal(store.openSession(q3!)?.id, solutionSession);
	assert.equal(store.openSession(q3!)?.assistance, "solution");

	const boundary = answer(q5!);
	assert.equal(boundary.attempt.assistance, "none");
	const later = start + DAY_MS;
	const boundarySession = store.transaction(() => runLocalCommand(store, { action: "start", questionId: q5! }, later)).sessionId!;
	assert.equal(store.session(boundarySession)!.assistance, "none");
	assert.equal(answer(q6!).attempt.assistance, "none");
});

test("第六天锁定、第七天交卷不算延迟复习，揭示答案满 24h 后独立作答才算", t => {
	const store = withStore(t);
	let now = start;
	const run = commandRunner(store, () => now);
	const courseId = run({ action: "import", pack: coursePack("迁移课程", [
		{ title: "迁移主题", prompts: ["基础题", "变式题"] },
	]) }).courseId!;
	const questions = store.questions(courseId).map(question => store.question(question.id)!);
	const q1 = questions[0]!;
	const q2 = questions[1]!;
	const answer = (question: typeof q1) => {
		const sessionId = run({ action: "start", questionId: question.id }).sessionId!;
		return run({ action: "answer", sessionId, choice: question.answer }).attempt!;
	};
	assert.equal(answer(q1).kind, "practice");
	const variant = answer(q2);
	assert.equal(variant.kind, "variant");
	assert.equal(store.topic(q1.topicId)!.stage, "transfer");
	assert.equal(store.topic(q1.topicId)!.transferAt, start);

	now = start + 6 * DAY_MS;
	const exam = run({ action: "exam-start", courseId }).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: q1.id, choice: q1.answer });
	assert.equal(store.attempts().length, 2);
	now = start + 7 * DAY_MS;
	const submitted = run({ action: "exam-submit", examId: exam.id }).exam!;
	const attempt = submitted.attempts![0]!;
	assert.equal(attempt.at, start + 6 * DAY_MS);
	assert.equal(submitted.submittedAt, now);
	assert.equal(attempt.kind, "practice");
	assert.equal(store.topic(q1.topicId)!.stage, "transfer");
	assert.equal(store.topic(q1.topicId)!.masteredAt, undefined);
	// 交卷报告刚揭示答案，立即重做仍在 24h 重做窗口内；等窗口届满后才算独立作答。
	now += DAY_MS;
	const nextExam = run({ action: "exam-start", courseId }).exam!;
	run({ action: "exam-save", examId: nextExam.id, questionId: q1.id, choice: q1.answer });
	const review = run({ action: "exam-submit", examId: nextExam.id }).exam!.attempts![0]!;
	assert.equal(review.kind, "review");
	assert.equal(review.assistance, "none");
	assert.equal(store.topic(q1.topicId)!.stage, "mastered");
	assert.equal(store.topic(q1.topicId)!.masteredAt, now);
});

test("跨页重做、锁定时已看提示和迟交后的活动时间都按真实证据计算", t => {
	const store = withStore(t);
	let now = start;
	const run = commandRunner(store, () => now);
	const courseId = run({ action: "import", pack: coursePack("跨页", [
		{ title: "同一主题", prompts: ["第一题", "第二题"] },
	]) }).courseId!;
	const [one, two] = store.questions(courseId);
	const open = run({ action: "start", questionId: one!.id }).sessionId!;
	const helped = run({ action: "start", questionId: two!.id }).sessionId!;
	run({ action: "hint", sessionId: helped });
	const examId = run({ action: "exam-start", courseId }).exam!.id;
	for (const q of [one!, two!]) {
		const exam = run({ action: "exam-save", examId, questionId: q.id, choice: q.answer }).exam!;
		assert.doesNotMatch(JSON.stringify(exam), /lockedAt|assistance|attempts|correct/);
	}
	now += 60_000;
	const other = run({ action: "answer", sessionId: open, choice: one!.answer }).attempt!;
	assert.equal(other.assistance, "repeat");
	assert.doesNotMatch(store.topic(one!.topicId)!.reason, /使用了提示|答案帮助/);
	now += 8 * DAY_MS;
	const report = run({ action: "exam-submit", examId }).exam!;
	assert.deepEqual(report.attempts?.map(a => [a.assistance, a.at]), [["none", start], ["hint", start]]);
	const topic = store.topic(one!.topicId)!;
	assert.equal(topic.independentCorrect, 1);
	assert.equal(topic.lastAt, other.at);
	assert.equal(topic.stage, "independent");
});

test("空白未交卷可按最新题库刷新同一试卷并幂等，锁定或交卷后返回 exam_changed", t => {
	const store = withStore(t);
	let now = start;
	const run = commandRunner(store, () => now);
	const events: string[] = [];
	const off = subscribe(event => { if (event.type === "learning-changed") events.push(event.type); });
	t.after(off);
	const courseId = run({ action: "import", pack: coursePack("刷新课程", [
		{ title: "刷新主题", prompts: ["原题一", "原题二"] },
	]) }).courseId!;
	const topic = store.topics(courseId)[0]!;
	const started = run({ action: "exam-start", courseId }).exam!;
	assert.deepEqual(run({ action: "exam-refresh", examId: started.id }).exam, started, "题库无变化时幂等返回原卷");

	const added = store.transaction(() => addPracticeQuestion(store, topic.id, {
		prompt: "新增题", options: ["甲", "乙", "丙"], answer: 2,
		explanation: "秘密新解析", hint: "秘密新提示",
	}, "generated"));
	const eventsBeforeRefresh = events.length;
	now += 5000;
	const refreshed = run({ action: "exam-refresh", examId: started.id }).exam!;
	assert.equal(refreshed.id, started.id);
	assert.equal(refreshed.startedAt, started.startedAt, "刷新保留真实开考时间");
	assert.deepEqual(refreshed.questionIds, [...started.questionIds, added.id], "原题序保留，新题只追加");
	assert.deepEqual(refreshed.answers, []);
	assert.equal("submittedAt" in refreshed, false);
	assert.equal(JSON.stringify(refreshed).includes("秘密新解析"), false);
	assert.equal(events.length, eventsBeforeRefresh, "刷新不触发学习变化通知");
	assert.deepEqual(run({ action: "exam-refresh", examId: started.id }).exam, refreshed, "再次刷新幂等");
	assert.equal(events.length, eventsBeforeRefresh);
	assert.deepEqual(run({ action: "exam-start", courseId }).exam, refreshed);
	assert.deepEqual(run({ action: "exam-get", examId: started.id }).exam, refreshed);
	assert.equal(store.attempts().length, 0);
	assert.equal(store.topics(courseId).every(item => item.attempts === 0 && item.stage === "new"), true);

	now += 1000;
	const newQuestion = store.question(added.id)!;
	const lockedAt = now;
	run({
		action: "exam-save", examId: started.id, questionId: newQuestion.id,
		choice: newQuestion.answer, expectedQuestionCount: refreshed.questionIds.length,
	});
	assert.equal(store.exam(started.id)!.answers[0]!.lockedAt, lockedAt);
	assert.throws(
		() => run({ action: "exam-refresh", examId: started.id }),
		(error: unknown) => error instanceof LearningError && error.status === 409 && error.code === "exam_changed",
	);
	now += 1000;
	run({ action: "exam-submit", examId: started.id, expectedQuestionCount: refreshed.questionIds.length });
	assert.throws(
		() => run({ action: "exam-refresh", examId: started.id }),
		(error: unknown) => error instanceof LearningError && error.status === 409 && error.code === "exam_changed",
	);
});

test("旧窗口用旧题数锁题或交卷返回 exam_changed，未传可选字段兼容历史", t => {
	const store = withStore(t);
	let now = start;
	const run = commandRunner(store, () => now);
	const courseId = run({ action: "import", pack: coursePack("旧窗口课程", [
		{ title: "旧窗口主题", prompts: ["旧卷题"] },
	]) }).courseId!;
	const topic = store.topics(courseId)[0]!;
	const started = run({ action: "exam-start", courseId }).exam!;
	const oldQuestion = store.question(started.questionIds[0]!)!;
	store.transaction(() => addPracticeQuestion(store, topic.id, {
		prompt: "新增题", options: ["甲", "乙", "丙"], answer: 1,
		explanation: "新解析", hint: "新提示",
	}, "generated"));
	const refreshed = run({ action: "exam-refresh", examId: started.id }).exam!;
	const oldCount = started.questionIds.length;
	const newCount = refreshed.questionIds.length;
	assert.equal(newCount, oldCount + 1);

	assert.throws(
		() => run({
			action: "exam-save", examId: started.id, questionId: oldQuestion.id,
			choice: oldQuestion.answer, expectedQuestionCount: oldCount,
		}),
		(error: unknown) => error instanceof LearningError && error.status === 409 && error.code === "exam_changed",
	);
	assert.deepEqual(store.exam(started.id)!.answers, []);
	assert.throws(
		() => run({ action: "exam-submit", examId: started.id, expectedQuestionCount: oldCount }),
		(error: unknown) => error instanceof LearningError && error.status === 409 && error.code === "exam_changed",
	);
	assert.equal(store.exam(started.id)!.submittedAt, undefined);

	run({ action: "exam-save", examId: started.id, questionId: oldQuestion.id, choice: oldQuestion.answer, expectedQuestionCount: newCount });
	assert.throws(
		() => run({ action: "exam-submit", examId: started.id, expectedQuestionCount: oldCount }),
		(error: unknown) => error instanceof LearningError && error.status === 409 && error.code === "exam_changed",
	);
	const submitted = run({ action: "exam-submit", examId: started.id, expectedQuestionCount: newCount }).exam!;
	assert.ok(submitted.submittedAt);

	const legacyCourse = run({ action: "import", pack: coursePack("历史兼容课程", [
		{ title: "历史主题", prompts: ["历史原题"] },
	]) }).courseId!;
	const legacyTopic = store.topics(legacyCourse)[0]!;
	const legacyExam = run({ action: "exam-start", courseId: legacyCourse }).exam!;
	const legacyQuestion = store.question(legacyExam.questionIds[0]!)!;
	store.transaction(() => addPracticeQuestion(store, legacyTopic.id, {
		prompt: "历史新增题", options: ["甲", "乙", "丙"], answer: 0,
		explanation: "解析", hint: "提示",
	}, "generated"));
	run({ action: "exam-refresh", examId: legacyExam.id });
	run({ action: "exam-save", examId: legacyExam.id, questionId: legacyQuestion.id, choice: legacyQuestion.answer });
	const legacySubmitted = run({ action: "exam-submit", examId: legacyExam.id }).exam!;
	assert.ok(legacySubmitted.submittedAt, "不传 expectedQuestionCount 的历史调用保持可用");
});

test("双连接交错时刷新与锁题互不覆盖，晚到的旧题数一律 exam_changed", t => {
	const dir = mkdtempSync(join(tmpdir(), "huoran-exam-race-"));
	const file = join(dir, "learning.sqlite");
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const first = new LearningLedger(file);
	const second = new LearningLedger(file);
	t.after(() => { try { first.close(); } catch { /* 已关闭 */ } try { second.close(); } catch { /* 已关闭 */ } });
	const run = (store: LearningLedger, command: Exclude<LearningCommand, { action: "generate" }>, at: number) =>
		store.transaction(() => runLocalCommand(store, command, at));

	const lockedCourse = run(first, { action: "import", pack: coursePack("先锁后刷", [
		{ title: "先锁主题", prompts: ["先锁题"] },
	]) }, start).courseId!;
	const lockedTopic = first.topics(lockedCourse)[0]!;
	const lockedExam = run(first, { action: "exam-start", courseId: lockedCourse }, start).exam!;
	const lockedQuestion = first.question(lockedExam.questionIds[0]!)!;
	first.transaction(() => addPracticeQuestion(first, lockedTopic.id, {
		prompt: "后来新题", options: ["甲", "乙", "丙"], answer: 0, explanation: "解析", hint: "提示",
	}, "generated"));
	run(second, {
		action: "exam-save", examId: lockedExam.id, questionId: lockedQuestion.id,
		choice: lockedQuestion.answer, expectedQuestionCount: lockedExam.questionIds.length,
	}, start + 1000);
	assert.throws(
		() => run(first, { action: "exam-refresh", examId: lockedExam.id }, start + 2000),
		(error: unknown) => error instanceof LearningError && error.status === 409 && error.code === "exam_changed",
	);
	assert.deepEqual(first.exam(lockedExam.id)!.questionIds, lockedExam.questionIds, "另一窗口锁题后不得再扩卷");
	assert.equal(first.exam(lockedExam.id)!.answers.length, 1);

	const refreshedCourse = run(first, { action: "import", pack: coursePack("先刷后锁", [
		{ title: "先刷主题", prompts: ["先刷题"] },
	]) }, start).courseId!;
	const refreshedTopic = first.topics(refreshedCourse)[0]!;
	const refreshedExam = run(first, { action: "exam-start", courseId: refreshedCourse }, start).exam!;
	const refreshedQuestion = first.question(refreshedExam.questionIds[0]!)!;
	first.transaction(() => addPracticeQuestion(first, refreshedTopic.id, {
		prompt: "先刷新题", options: ["甲", "乙", "丙"], answer: 1, explanation: "解析", hint: "提示",
	}, "generated"));
	const expanded = run(first, { action: "exam-refresh", examId: refreshedExam.id }, start + 1000).exam!;
	assert.equal(expanded.questionIds.length, refreshedExam.questionIds.length + 1);
	assert.throws(
		() => run(second, {
			action: "exam-save", examId: refreshedExam.id, questionId: refreshedQuestion.id,
			choice: refreshedQuestion.answer, expectedQuestionCount: refreshedExam.questionIds.length,
		}, start + 2000),
		(error: unknown) => error instanceof LearningError && error.status === 409 && error.code === "exam_changed",
	);
	assert.throws(
		() => run(second, {
			action: "exam-submit", examId: refreshedExam.id, expectedQuestionCount: refreshedExam.questionIds.length,
		}, start + 3000),
		(error: unknown) => error instanceof LearningError && error.status === 409 && error.code === "exam_changed",
	);
	assert.deepEqual(run(second, { action: "exam-get", examId: refreshedExam.id }, start + 3500).exam, expanded);
	assert.equal(run(second, { action: "exam-refresh", examId: refreshedExam.id }, start + 4000).exam?.id, refreshedExam.id);
});

test("v1 学习档案原地迁移保留旧证据并兼容新版备份", t => {
	const dir = mkdtempSync(join(tmpdir(), "huoran-exam-migrate-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const dataDir = join(dir, "data");
	const file = join(dataDir, "huoran", "learning.sqlite");
	mkdirSync(join(dataDir, "huoran"), { recursive: true });
	const old = new DatabaseSync(file);
	const course = { id: "c_old", title: "旧课程", goal: "", minutes: 25, createdAt: start };
	const topic = { id: "t_old", courseId: "c_old", title: "旧知识点", stage: "new", attempts: 0,
		independentCorrect: 0, activeErrors: 0, reason: "还没有作答记录。", prerequisites: [] };
	const question = { id: "q_old", topicId: "t_old", prompt: "旧题", options: ["甲", "乙"], answer: 0,
		explanation: "旧解析", source: "course", hasHint: false };
	const session = { id: "s_old", questionId: "q_old", assistance: "none", started: start };
	const attempt = { id: "s_old", at: start, topicId: "t_old", questionId: "q_old", choice: 0, answer: 0,
		correct: true, assistance: "none", kind: "practice", explanation: "旧解析" };
	old.exec(`
		PRAGMA foreign_keys=ON;
		CREATE TABLE courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
		CREATE TABLE topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), body TEXT NOT NULL, schedule TEXT);
		CREATE TABLE questions(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id), body TEXT NOT NULL);
		CREATE TABLE sessions(id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES questions(id), body TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE attempts(id TEXT PRIMARY KEY REFERENCES sessions(id), topic_id TEXT NOT NULL REFERENCES topics(id), question_id TEXT NOT NULL REFERENCES questions(id), at INTEGER NOT NULL, mastered INTEGER NOT NULL, body TEXT NOT NULL);
		PRAGMA user_version=1;
	`);
	old.prepare("INSERT INTO courses(id,body) VALUES (?,?)").run(course.id, JSON.stringify(course));
	old.prepare("INSERT INTO topics(id,course_id,body) VALUES (?,?,?)").run(topic.id, course.id, JSON.stringify(topic));
	old.prepare("INSERT INTO questions(id,topic_id,body) VALUES (?,?,?)").run(question.id, topic.id, JSON.stringify(question));
	old.prepare("INSERT INTO sessions(id,question_id,body,closed) VALUES (?,?,?,1)").run(session.id, question.id, JSON.stringify(session));
	old.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
		.run(attempt.id, topic.id, question.id, attempt.at, 0, JSON.stringify(attempt));
	old.close();

	let store = new LearningLedger(file);
	try {
		assert.equal(store.course("c_old")?.title, "旧课程");
		assert.equal(store.attempts("t_old")[0]?.id, "s_old");
		const run = (command: Exclude<LearningCommand, { action: "generate" }>, now = start) =>
			store.transaction(() => runLocalCommand(store, command, now));
		const exam = run({ action: "exam-start", courseId: "c_old" }).exam!;
		assert.deepEqual(exam.questionIds, ["q_old"]);
		run({ action: "exam-save", examId: exam.id, questionId: "q_old", choice: 0 }, start + DAY_MS);
		const report = run({ action: "exam-submit", examId: exam.id }, start + DAY_MS).exam!;
		assert.equal(report.attempts?.length, 1);
		assert.equal(store.attempts("t_old").length, 2);
	} finally {
		store.close();
	}
	const versionDb = new DatabaseSync(file, { readOnly: true });
	try {
		assert.equal(Number(versionDb.prepare("PRAGMA user_version").get()?.user_version), 7);
	} finally {
		versionDb.close();
	}

	const backup = join(dir, "backup");
	const result = spawnSync(process.execPath, ["scripts/huoran-backup.mjs", "backup", "--out", backup], {
		cwd: join(import.meta.dirname, ".."),
		encoding: "utf8",
		env: { ...process.env, NODE_ENV: "test", LH_DATA_DIR: dataDir },
	});
	assert.equal(result.status, 0, result.stderr);
	const manifest = JSON.parse(readFileSync(join(backup, "manifest.json"), "utf8"));
	assert.deepEqual(manifest.schemaVersions.sqlite, [7]);
});

test("v6 档案原地迁移到 v7 保留试卷、作答与原始数据", t => {
	const dir = mkdtempSync(join(tmpdir(), "huoran-exam-migrate-v6-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const file = join(dir, "learning.sqlite");
	const old = new DatabaseSync(file);
	const course = { id: "c_v6", title: "旧版课程", goal: "", minutes: 25, createdAt: start };
	const topic = { id: "t_v6", courseId: course.id, title: "旧版知识点", stage: "new", attempts: 0,
		independentCorrect: 0, activeErrors: 0, reason: "旧理由", prerequisites: [] };
	const question = { id: "q_v6", topicId: topic.id, prompt: "旧版题", options: ["甲", "乙"], answer: 0,
		explanation: "旧解析", source: "course", hasHint: false };
	const session = { id: "s_v6", questionId: question.id, assistance: "none", started: start };
	const attempt = { id: session.id, at: start, topicId: topic.id, questionId: question.id, choice: 0, answer: 0,
		correct: true, assistance: "none", kind: "practice", explanation: "旧解析" };
	const exam = { id: "e_v6", courseId: course.id, startedAt: start + 500, questionIds: [question.id],
		answers: [{ questionId: question.id, choice: 0, reasoning: "旧思路", lockedAt: start + 800 }] };
	old.exec(`
		PRAGMA foreign_keys=ON;
		CREATE TABLE courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
		CREATE TABLE topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), body TEXT NOT NULL, schedule TEXT);
		CREATE TABLE questions(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id), body TEXT NOT NULL);
		CREATE TABLE sessions(id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES questions(id), body TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE attempts(id TEXT PRIMARY KEY REFERENCES sessions(id), topic_id TEXT NOT NULL REFERENCES topics(id), question_id TEXT NOT NULL REFERENCES questions(id), at INTEGER NOT NULL, mastered INTEGER NOT NULL, body TEXT NOT NULL);
		CREATE TABLE exams(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), submitted_at INTEGER, body TEXT NOT NULL);
		CREATE TABLE planning_policy(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
		CREATE TABLE question_views(question_id TEXT PRIMARY KEY REFERENCES questions(id), hint_at INTEGER, solution_at INTEGER);
		CREATE TABLE paused_questions(question_id TEXT PRIMARY KEY REFERENCES questions(id), paused_at INTEGER NOT NULL);
		PRAGMA user_version=6;
	`);
	old.prepare("INSERT INTO courses(id,body) VALUES (?,?)").run(course.id, JSON.stringify(course));
	old.prepare("INSERT INTO topics(id,course_id,body) VALUES (?,?,?)").run(topic.id, course.id, JSON.stringify(topic));
	old.prepare("INSERT INTO questions(id,topic_id,body) VALUES (?,?,?)").run(question.id, topic.id, JSON.stringify(question));
	old.prepare("INSERT INTO sessions(id,question_id,body,closed) VALUES (?,?,?,1)").run(session.id, question.id, JSON.stringify(session));
	old.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
		.run(attempt.id, topic.id, question.id, attempt.at, 0, JSON.stringify(attempt));
	old.prepare("INSERT INTO exams(id,course_id,submitted_at,body) VALUES (?,?,NULL,?)").run(exam.id, course.id, JSON.stringify(exam));
	old.prepare("INSERT INTO planning_policy(id,body) VALUES (1,?)").run("{}");
	old.close();

	const originalTables = ["courses", "topics", "questions", "sessions", "attempts", "exams", "planning_policy", "question_views", "paused_questions"];
	const originalRows = rawTableSnapshot(file, originalTables);
	assert.throws(() => new LearningLedger(file, { readOnly: true }), /请先在课程页/);
	const migrated = new LearningLedger(file);
	try {
		assert.equal(migrated.course(course.id)?.title, course.title);
		assert.deepEqual(migrated.attempts(topic.id), [attempt]);
		assert.deepEqual(migrated.exam(exam.id), exam);
		assert.equal(migrated.activeExam(course.id)?.id, exam.id);
	} finally { migrated.close(); }
	const inspector = new DatabaseSync(file, { readOnly: true });
	try {
		assert.equal(Number(inspector.prepare("PRAGMA user_version").get()?.user_version), 7);
	} finally { inspector.close(); }
	assertQuestionEvidenceSchema(file);
	assert.deepEqual(rawTableSnapshot(file, originalTables), originalRows, "v6 升级只追加索引表，试卷与旧记录必须原样保留");
	const readOnly = new LearningLedger(file, { readOnly: true });
	try {
		assert.deepEqual(readOnly.exam(exam.id), exam);
	} finally { readOnly.close(); }

	const futureFile = join(dir, "future.sqlite");
	const future = new DatabaseSync(futureFile);
	future.exec("CREATE TABLE attempts(id TEXT PRIMARY KEY); PRAGMA user_version=8;");
	future.close();
	const futureBefore = readFileSync(futureFile);
	assert.throws(() => new LearningLedger(futureFile), /较新的版本/);
	assert.throws(() => new LearningLedger(futureFile, { readOnly: true }), /较新的版本.*升级豁然/);
	const futureInspector = new DatabaseSync(futureFile, { readOnly: true });
	try {
		assert.equal(Number(futureInspector.prepare("PRAGMA user_version").get()?.user_version), 8);
	} finally { futureInspector.close(); }
	assert.deepEqual(readFileSync(futureFile), futureBefore, "未知未来版本不得改动文件");
});
