import assert from "node:assert/strict";
import { test } from "node:test";
import type { LearningCommand } from "../src/core/learning.ts";
import { DAY_MS } from "../src/core/study-stats.ts";
import { LearningLedger, type StoredQuestion } from "../src/store/learning.ts";
import { addPracticeQuestion } from "../src/server/learning-courses.ts";
import { recordReference } from "../src/server/learning-session.ts";
import { runLocalCommand } from "../src/server/learning-service.ts";

const T0 = Date.parse("2026-12-25T23:30:00.000Z");
const HOUR_MS = 3_600_000;
type LocalCommand = Exclude<LearningCommand, { action: "generate" }>;

function question(prompt: string, options: string[] = ["5", "6"], answer = 1) {
	return { prompt, options, answer, explanation: `${prompt}解析`, hint: `${prompt}提示` };
}

function coursePack(title: string, topics: Array<{ title: string; prompts: Array<ReturnType<typeof question>> }>) {
	return {
		version: 1 as const,
		title,
		topics: topics.map(topic => ({ title: topic.title, questions: topic.prompts })),
	};
}

function setup(t: { after(fn: () => void): void }) {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = (command: LocalCommand, at = T0) =>
		store.transaction(() => runLocalCommand(store, command, at));
	return { store, run };
}

const variantA = question("计算 2×3=？", ["5", "6"], 1);
const variantB = question("计算　2×3＝？", ["6", "5"], 0);
const variantC = question("计算 2×3＝？", ["5", "6"], 1);
const variantD = question("计算  2×3=？", ["6", "5"], 0);

function questions(store: LearningLedger, courseId: string): StoredQuestion[] {
	return store.questions(courseId).map(item => store.question(item.id)!);
}

test("A 未交卷查看解答：B 当天跨卡提交记录 solution，A 逾期后仍为 solution", t => {
	const { store, run } = setup(t);
	const courseId = run({ action: "import", pack: coursePack("换序卡片", [{
		title: "等价主题",
		prompts: [variantA, variantB, question("不同内容题", ["甲", "乙"], 0)],
	}]) }).courseId!;
	const [qa, qb, other] = questions(store, courseId);
	const aSession = run({ action: "start", questionId: qa!.id }).sessionId!;
	run({ action: "solution", sessionId: aSession });

	const bSession = run({ action: "start", questionId: qb!.id }, T0 + 1000).sessionId!;
	assert.equal(store.session(bSession)!.assistance, "solution");
	assert.equal(store.session(bSession)!.viewed, false, "继承的解答不能写成 viewed=true");
	const bAttempt = run({ action: "answer", sessionId: bSession, choice: qb!.answer }, T0 + 1000).attempt!;
	assert.equal(bAttempt.assistance, "solution");

	const otherSession = run({ action: "start", questionId: other!.id }, T0 + 2000).sessionId!;
	assert.equal(store.session(otherSession)!.assistance, "none", "不同内容题不继承解法");
	assert.equal(run({ action: "answer", sessionId: otherSession, choice: other!.answer }, T0 + 2000).attempt!.assistance, "none");

	const overdue = run({ action: "answer", sessionId: aSession, choice: qa!.answer }, T0 + DAY_MS).attempt!;
	assert.equal(overdue.assistance, "solution", "本题会话的显式解答不因等待过期");
});

test("增量创建等价卡片：重复打开不续期，过期后打开 A 不重置 B/C，未交卷 A 不永久锁死", t => {
	const { store, run } = setup(t);
	const courseId = run({ action: "import", pack: coursePack("增量换序", [{
		title: "等价主题",
		prompts: [variantA, question("其他题", ["丙", "丁"], 0)],
	}]) }).courseId!;
	const [qa] = questions(store, courseId);
	const topicId = qa!.topicId;
	const qb = store.transaction(() => addPracticeQuestion(store, topicId, variantB, "course"));
	const qc = store.transaction(() => addPracticeQuestion(store, topicId, variantC, "course"));

	const aSession = run({ action: "start", questionId: qa!.id }).sessionId!;
	run({ action: "solution", sessionId: aSession });
	assert.equal(store.session(aSession)!.viewedAt, T0);
	const bSession = run({ action: "start", questionId: qb.id }, T0 + HOUR_MS).sessionId!;
	assert.equal(store.session(bSession)!.assistance, "solution");
	assert.equal(store.session(bSession)!.viewed, false);

	// B 已开始后再开 A：复用原会话，不刷新查看时间。
	assert.equal(run({ action: "start", questionId: qa!.id }, T0 + 2 * HOUR_MS).sessionId, aSession);
	assert.equal(store.session(aSession)!.viewedAt, T0);

	const boundary = T0 + DAY_MS;
	// 过期后重新打开 A 产生新会话，仍保留原查看时间，不能把 B/C 的继承窗口重置。
	const reopenedA = run({ action: "start", questionId: qa!.id }, boundary).sessionId!;
	assert.notEqual(reopenedA, aSession);
	assert.equal(store.session(reopenedA)!.assistance, "solution");
	assert.equal(store.session(reopenedA)!.viewed, true);
	assert.equal(store.session(reopenedA)!.viewedAt, T0);

	const cSession = run({ action: "start", questionId: qc.id }, boundary).sessionId!;
	assert.equal(store.session(cSession)!.assistance, "none");
	assert.equal(store.session(cSession)!.viewed, false);
	const bAttempt = run({ action: "answer", sessionId: bSession, choice: qb.answer }, boundary).attempt!;
	assert.equal(bAttempt.assistance, "none", "B 的推导会话在查看满 24h 后独立");
	const cAttempt = run({ action: "answer", sessionId: cSession, choice: qc.answer }, boundary + DAY_MS).attempt!;
	assert.equal(cAttempt.assistance, "none");
});

test("A 暂停或恢复只影响本题，跨卡继承仍按查看时间 24h 生效/过期", t => {
	const { store, run } = setup(t);
	const courseId = run({ action: "import", pack: coursePack("暂停等价", [{
		title: "等价主题",
		prompts: [variantA, variantB, variantC],
	}]) }).courseId!;
	const [qa, qb, qc] = questions(store, courseId);
	const aSession = run({ action: "start", questionId: qa!.id }).sessionId!;
	run({ action: "solution", sessionId: aSession }, T0);
	run({ action: "pause-question", questionId: qa!.id, paused: true }, T0 + HOUR_MS);

	const bAttempt = run({
		action: "answer", sessionId: run({ action: "start", questionId: qb!.id }, T0 + 2 * HOUR_MS).sessionId!, choice: qb!.answer,
	}, T0 + 2 * HOUR_MS).attempt!;
	assert.equal(bAttempt.assistance, "solution");
	run({ action: "pause-question", questionId: qa!.id, paused: false }, T0 + 3 * HOUR_MS);
	const cAttempt = run({
		action: "answer", sessionId: run({ action: "start", questionId: qc!.id }, T0 + 2 * HOUR_MS + DAY_MS).sessionId!,
		choice: qc!.answer,
	}, T0 + 2 * HOUR_MS + DAY_MS).attempt!;
	assert.equal(cAttempt.assistance, "none", "满查看 24h 后不因 A 未交卷或暂停/恢复被锁死");
});

test("继承解答的卡片主动点提示只记 hint，过期后不误标为 solution", t => {
	const { store, run } = setup(t);
	const courseId = run({ action: "import", pack: coursePack("继承提示", [{
		title: "等价主题",
		prompts: [variantA, variantB, variantC],
	}]) }).courseId!;
	const [qa, qb, qc] = questions(store, courseId);
	const aSession = run({ action: "start", questionId: qa!.id }).sessionId!;
	run({ action: "solution", sessionId: aSession }, T0);
	const bSession = run({ action: "start", questionId: qb!.id }, T0 + HOUR_MS).sessionId!;
	const cSession = run({ action: "start", questionId: qc!.id }, T0 + HOUR_MS).sessionId!;
	assert.equal(store.session(bSession)!.assistance, "solution");
	assert.equal(store.session(bSession)!.viewed, false);
	assert.equal(store.session(cSession)!.assistance, "solution");
	assert.equal(store.session(cSession)!.viewed, false);

	const afterExpiry = T0 + DAY_MS + 1000;
	// 过期后重新开始继承卡片，推导出的 solution 必须按当刻证据消失且不写 viewed=true。
	const cReopened = run({ action: "start", questionId: qc!.id }, afterExpiry).sessionId!;
	assert.equal(store.session(cReopened)!.assistance, "none");
	assert.equal(store.session(cReopened)!.viewed, false);

	run({ action: "hint", sessionId: bSession }, afterExpiry);
	assert.equal(store.session(bSession)!.assistance, "hint", "主动点提示不能被继承的解答误标为 solution");
	assert.equal(store.session(bSession)!.viewed, true);
	assert.equal(store.session(bSession)!.viewedAt, afterExpiry);
	const bAttempt = run({ action: "answer", sessionId: bSession, choice: qb!.answer }, afterExpiry + 1).attempt!;
	assert.equal(bAttempt.assistance, "hint");
});

test("仅提示与查看原文跨等价卡片按 hint 继承 24h，且不污染其他知识点", t => {
	const { store, run } = setup(t);
	const courseId = run({ action: "import", pack: coursePack("原文提示", [
		{ title: "等价主题", prompts: [variantA, variantB, variantC] },
	]) }).courseId!;
	const otherCourseId = run({ action: "import", pack: coursePack("另一个课程", [
		{ title: "另一个主题", prompts: [question("计算 2×3=？", ["5", "6"], 1)] },
	]) }).courseId!;
	const questionsInCourse = questions(store, courseId);
	const [qa, qb, qc] = [questionsInCourse[0]!, questionsInCourse[1]!, questionsInCourse[2]!];
	const otherTopicQuestion = questions(store, otherCourseId)[0]!;
	const aSession = run({ action: "start", questionId: qa.id }).sessionId!;
	run({ action: "hint", sessionId: aSession }, T0);
	const bSession = run({ action: "start", questionId: qb.id }, T0).sessionId!;
	assert.equal(store.session(bSession)!.assistance, "hint");
	const bAttempt = run({ action: "answer", sessionId: bSession, choice: qb.answer }, T0).attempt!;
	assert.equal(bAttempt.assistance, "hint");
	const otherAttempt = run({
		action: "answer", sessionId: run({ action: "start", questionId: otherTopicQuestion.id }, T0 + 1000).sessionId!,
		choice: otherTopicQuestion.answer,
	}, T0 + 1000).attempt!;
	assert.equal(otherAttempt.assistance, "none", "其他知识点同题干不继承");

	const cAtBoundary = run({
		action: "answer", sessionId: run({ action: "start", questionId: qc.id }, T0 + DAY_MS).sessionId!, choice: qc.answer,
	}, T0 + DAY_MS).attempt!;
	assert.equal(cAtBoundary.assistance, "none", "满 24h 后提示过期");

	// 原文查看同样按 hint 继承：另一组题目验证查看时间与到期边界。
	const refCourseId = run({ action: "import", pack: coursePack("原文另一组", [{
		title: "原文主题",
		prompts: [variantA, variantB, variantC],
	}]) }).courseId!;
	const [ra, rb, rc] = questions(store, refCourseId);
	const refSession = run({ action: "start", questionId: ra!.id }).sessionId!;
	store.transaction(() => recordReference(store, store.session(refSession)!, { id: "m1", line: 2, revision: "r1" }, T0 + 1000));
	assert.equal(store.session(refSession)!.assistance, "hint");
	assert.equal(store.session(refSession)!.viewedAt, T0 + 1000);
	const rbAttempt = run({
		action: "answer", sessionId: run({ action: "start", questionId: rb!.id }, T0 + 1000).sessionId!, choice: rb!.answer,
	}, T0 + 1000).attempt!;
	assert.equal(rbAttempt.assistance, "hint");
	const rcAttempt = run({
		action: "answer", sessionId: run({ action: "start", questionId: rc!.id }, T0 + 1000 + DAY_MS).sessionId!, choice: rc!.answer,
	}, T0 + 1000 + DAY_MS).attempt!;
	assert.equal(rcAttempt.assistance, "none");
});

test("旧档同卡未提交显式查看不失效，旧会话跨卡继承仍以原查看时间 24h 为限", t => {
	const { store, run } = setup(t);
	const legacyCourseId = run({ action: "import", pack: coursePack("旧档同卡", [{
		title: "旧档主题",
		prompts: [variantA],
	}]) }).courseId!;
	const [legacyQuestion] = questions(store, legacyCourseId);
	store.transaction(() => store.saveSession({
		id: "legacy_same", questionId: legacyQuestion!.id, assistance: "solution", started: T0,
	}));
	const legacyAttempt = run({
		action: "answer", sessionId: "legacy_same", choice: legacyQuestion!.answer,
	}, T0 + 2 * DAY_MS).attempt!;
	assert.equal(legacyAttempt.assistance, "solution", "缺省 viewed 的旧同卡显式查看长期保留");

	const courseId = run({ action: "import", pack: coursePack("旧档跨卡", [{
		title: "旧档主题二",
		prompts: [variantA, variantB, variantC],
	}]) }).courseId!;
	const [qa, qb, qc] = questions(store, courseId);
	store.transaction(() => store.saveSession({
		id: "legacy_a", questionId: qa!.id, assistance: "solution", started: T0,
	}));
	const bAttempt = run({
		action: "answer", sessionId: run({ action: "start", questionId: qb!.id }, T0 + HOUR_MS).sessionId!, choice: qb!.answer,
	}, T0 + HOUR_MS).attempt!;
	assert.equal(bAttempt.assistance, "solution");
	const reopened = run({ action: "start", questionId: qa!.id }, T0 + 2 * DAY_MS).sessionId!;
	assert.equal(store.session(reopened)!.viewedAt, T0, "旧档重开必须保留原查看时间，不能续期");
	const cAttempt = run({
		action: "answer", sessionId: run({ action: "start", questionId: qc!.id }, T0 + 2 * DAY_MS + 1000).sessionId!,
		choice: qc!.answer,
	}, T0 + 2 * DAY_MS + 1000).attempt!;
	assert.equal(cAttempt.assistance, "none");
	const aAttempt = run({ action: "answer", sessionId: reopened, choice: qa!.answer }, T0 + 2 * DAY_MS + 2000).attempt!;
	assert.equal(aAttempt.assistance, "solution");
});

test("等价卡片的临时解答不能覆盖这张卡自己的提示，跨窗口重开后仍按查看时刻恢复", t => {
	const { store, run } = setup(t);
	const courseId = run({ action: "import", pack: coursePack("多窗口", [{
		title: "乘法", prompts: [variantA, variantB],
	}]) }).courseId!;
	const [a, b] = questions(store, courseId);
	const sid = run({ action: "start", questionId: a!.id }).sessionId!;
	run({ action: "hint", sessionId: sid });
	const other = run({ action: "start", questionId: b!.id }, T0 + HOUR_MS).sessionId!;
	run({ action: "solution", sessionId: other }, T0 + HOUR_MS);
	assert.equal(run({ action: "start", questionId: a!.id }, T0 + 2 * HOUR_MS).sessionId, sid);
	assert.equal(store.session(sid)?.assistance, "solution");
	const expired = T0 + HOUR_MS + DAY_MS;
	const retry = run({ action: "start", questionId: a!.id }, expired).sessionId!;
	assert.equal(run({ action: "answer", sessionId: retry, choice: a!.answer }, expired).attempt?.assistance, "hint");
});

test("先看解答后隔天再看提示，其他等价题只继承当天的提示", t => {
	const { store, run } = setup(t);
	const courseId = run({ action: "import", pack: coursePack("两次帮助", [{
		title: "乘法", prompts: [variantA, variantB],
	}]) }).courseId!;
	const [a, b] = questions(store, courseId);
	const sid = run({ action: "start", questionId: a!.id }).sessionId!;
	run({ action: "solution", sessionId: sid });
	run({ action: "hint", sessionId: sid }, T0 + DAY_MS);
	assert.equal(store.session(sid)?.assistance, "solution");
	const other = run({ action: "start", questionId: b!.id }, T0 + DAY_MS + 1).sessionId!;
	assert.equal(store.session(other)?.assistance, "hint");
});

test("模拟考锁题按查看时间 24h 内继承解答，满 24h 后独立", t => {
	const { store, run } = setup(t);
	const withinCourse = run({ action: "import", pack: coursePack("考内继承", [{
		title: "等价主题",
		prompts: [variantA, variantB],
	}]) }).courseId!;
	const [withinA, withinB] = questions(store, withinCourse);
	const withinSession = run({ action: "start", questionId: withinA!.id }).sessionId!;
	run({ action: "solution", sessionId: withinSession }, T0);
	const withinExam = run({ action: "exam-start", courseId: withinCourse }, T0 + HOUR_MS).exam!;
	run({ action: "exam-save", examId: withinExam.id, questionId: withinB!.id, choice: withinB!.answer }, T0 + HOUR_MS);
	assert.equal(store.exam(withinExam.id)!.answers[0]!.assistance, "solution");

	const expiredCourse = run({ action: "import", pack: coursePack("考满过期", [{
		title: "等价主题",
		prompts: [variantA, variantB],
	}]) }).courseId!;
	const [expiredA] = questions(store, expiredCourse);
	const expiredSession = run({ action: "start", questionId: expiredA!.id }).sessionId!;
	run({ action: "solution", sessionId: expiredSession }, T0);
	const expiredExam = run({ action: "exam-start", courseId: expiredCourse }, T0 + 2 * HOUR_MS).exam!;
	run({ action: "exam-save", examId: expiredExam.id, questionId: expiredA!.id, choice: expiredA!.answer }, T0 + DAY_MS);
	assert.equal(store.exam(expiredExam.id)!.answers[0]!.assistance, "none");
});
