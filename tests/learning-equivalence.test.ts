import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { normalizeLearningText, questionEvidenceKey } from "../src/core/learning-equivalence.ts";
import { parseCoursePack } from "../src/core/course-pack.ts";
import { DAY_MS } from "../src/core/study-stats.ts";
import type { LearningCommand } from "../src/core/learning.ts";
import { LearningLedger, type StoredQuestion } from "../src/store/learning.ts";
import { addPracticeQuestion } from "../src/server/learning-courses.ts";
import { exportCourse } from "../src/server/learning-courses.ts";
import { startPractice, getHelp, submitPractice } from "../src/server/learning-session.ts";
import { recordEmbeddedQuiz, runLocalCommand } from "../src/server/learning-service.ts";
import { homeLearningSnapshot, learningSnapshot } from "../src/server/learning-snapshot.ts";
import type { ResolvedQuiz } from "../src/server/learning-quiz.ts";

const T0 = Date.parse("2026-12-25T23:30:00.000Z");

type LocalCommand = Exclude<LearningCommand, { action: "generate" }>;

function question(prompt: string, options: string[], answer: number) {
	return { prompt, options, answer, explanation: `${prompt}的解析`, hint: `${prompt}的提示` };
}

function pack(title: string, topics: Array<{ title: string; prompts: Array<ReturnType<typeof question>> }>) {
	return {
		version: 1 as const,
		title,
		topics: topics.map(topic => ({ title: topic.title, questions: topic.prompts })),
	};
}

function withStore(t: { after(fn: () => void): void }) {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = (command: LocalCommand, at = T0) => store.transaction(() => runLocalCommand(store, command, at));
	return { store, run };
}

test("内容键规范换行、全半角中英文标点与横向空白，选项顺序与参考答案无关但保留数学/代码/数量/大小写与标点语义", () => {
	const base = question("计算 2×3=？", ["5", "6"], 1);
	const normalized = question("  计算　2×3＝？  ", ["6", "5"], 0);
	assert.equal(normalizeLearningText("计算， 2×3=？\r\n"), "计算, 2×3=?");
	assert.equal(questionEvidenceKey(base), questionEvidenceKey(normalized));
	assert.equal(questionEvidenceKey(base), questionEvidenceKey(question("计算 2×3=？", ["5", "6"], 1)));
	// 题干和选项集合相同即同一证据；参考答案不同不产生新题，也不应算变式。
	assert.equal(questionEvidenceKey(base), questionEvidenceKey(question("计算 2×3=？", ["5", "6"], 0)));
	assert.equal(questionEvidenceKey(base), questionEvidenceKey(question("计算 2×3=？", ["6", "5"], 1)));
	assert.notEqual(questionEvidenceKey(base), questionEvidenceKey(question("计算 2×3=？", ["5", "7"], 1)), "选项集合不同不能算同证据");
	for (const different of [
		base.prompt.replace("2×3", "2x3"),
		base.prompt.replace("2×3", "2×3.0"),
		"计算 2 3=？",
		"计算 23=？",
	]) {
		assert.notEqual(questionEvidenceKey(base), questionEvidenceKey({ ...base, prompt: different }));
	}
	assert.notEqual(questionEvidenceKey(question("求 X 的值", ["a", "b"], 0)),
		questionEvidenceKey(question("求 x 的值", ["a", "b"], 0)), "大小写必须保留");
	const code = "判断输出：\nif x:\n    y = 1\nz = 2";
	assert.equal(questionEvidenceKey(question(code, ["1", "2"], 0)),
		questionEvidenceKey(question("判断输出:\r\nif x:\r\n    y = 1\r\nz = 2  ", ["1", "2"], 0)));
	// tab 缩进与 4 空格等义，但 0、2、4 空格之间的缩进差异必须保留。
	assert.equal(questionEvidenceKey(question(code, ["1", "2"], 0)),
		questionEvidenceKey(question("判断输出：\nif x:\n\ty = 1\nz = 2", ["1", "2"], 0)), "行首 tab 与 4 空格等义");
	assert.notEqual(questionEvidenceKey(question(code, ["1", "2"], 0)),
		questionEvidenceKey(question("判断输出：\nif x:\n    y = 1\n    z = 2", ["1", "2"], 0)), "代码缩进 0 与 4 不能折叠");
	assert.notEqual(questionEvidenceKey(question(code, ["1", "2"], 0)),
		questionEvidenceKey(question("判断输出：\nif x:\n  y = 1\nz = 2", ["1", "2"], 0)), "代码缩进 2 与 4 不能折叠");
	assert.notEqual(questionEvidenceKey(question("求 x² 的值", ["a", "b"], 0)),
		questionEvidenceKey(question("求 x2 的值", ["a", "b"], 0)), "不能用 NFKC 混淆 x² 和 x2");
	assert.notEqual(questionEvidenceKey(question("求 x² 的值", ["a", "b"], 0)),
		questionEvidenceKey(question("求 x^2 的值", ["a", "b"], 0)));
	// 标点语义不能擅自改写：破折号不是减号，书名号不是尖括号，弯引号不是直引号。
	assert.equal(normalizeLearningText("甲——乙《丙》“丁”〈戊〉"), "甲——乙《丙》“丁”〈戊〉");
	for (const [source, ascii, message] of [
		["甲——乙", "甲-乙", "中文破折号不能识别为数学运算符"],
		["《甲》", "<甲>", "书名号不能当作大于小于"],
		["〈甲〉", "<甲>", "单书名号不能当作大于小于"],
		["“甲”", "\"甲\"", "弯引号不能改成直引号"],
		["‘甲’", "'甲'", "单弯引号不能改成直引号"],
	] as const) {
		assert.notEqual(questionEvidenceKey(question(source, ["对", "错"], 0)),
			questionEvidenceKey(question(ascii, ["对", "错"], 0)), message);
	}
});

test("内嵌对话同 topicTitle 不同卡片同内容：只重复原题不晋升变式或掌握，保留原题与判分", (t) => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const base = question("计算 2×3=？", ["5", "6"], 1);
	const swapped = question("计算　2×3＝？", ["6", "5"], 0);
	const quiz = (stableId: string, content: ReturnType<typeof question>): ResolvedQuiz => ({
		source: "chat", sourceId: "conversation-1", courseTitle: "数学", topicTitle: "乘法",
		question: content, stableId,
	});
	const first = store.transaction(() => recordEmbeddedQuiz(store, quiz("quiz_chat_a", base), 1, undefined, T0));
	const second = store.transaction(() => recordEmbeddedQuiz(store, quiz("quiz_chat_b", swapped), 0, undefined, T0 + 1));
	const third = store.transaction(() => recordEmbeddedQuiz(store, quiz("quiz_chat_c", base), 1, undefined, T0 + 8 * DAY_MS));
	assert.equal(first.attempt?.assistance, "none");
	assert.equal(first.attempt?.kind, "practice");
	assert.equal(second.attempt?.assistance, "repeat", "24h 内同内容不同卡片继承重做辅助");
	assert.equal(second.attempt?.kind, "practice");
	assert.equal(third.attempt?.assistance, "none");
	assert.equal(third.attempt?.kind, "practice", "只重复原题不能成为变式");
	const topic = store.topics()[0]!;
	assert.equal(topic.stage, "independent");
	assert.equal(topic.transferAt, undefined);
	assert.equal(topic.masteredAt, undefined);
	const attempts = store.attempts(topic.id);
	assert.deepEqual(attempts.map(a => [a.questionId, a.choice, a.answer, a.correct, a.kind]), [
		["quiz_chat_a", 1, 1, true, "practice"],
		["quiz_chat_b", 0, 0, true, "practice"],
		["quiz_chat_c", 1, 1, true, "practice"],
	]);
	const stored = store.questions().map(q => q.id);
	assert.deepEqual(stored, ["quiz_chat_a", "quiz_chat_b", "quiz_chat_c"]);
	assert.deepEqual(store.question("quiz_chat_a")!.options, ["5", "6"]);
	assert.deepEqual(store.question("quiz_chat_b")!.options, ["6", "5"]);
	// 同一卡片同选项重放保持原判分与原始尝试，不追加新记录。
	const replay = store.transaction(() => recordEmbeddedQuiz(store, quiz("quiz_chat_b", swapped), 0, undefined, T0 + 8 * DAY_MS + 1));
	assert.equal(replay.attempt?.id, second.attempt?.id);
	const conflict = store.transaction(() => recordEmbeddedQuiz(store, quiz("quiz_chat_b", swapped), 1, undefined, T0 + 8 * DAY_MS + 2));
	assert.deepEqual(conflict, { conflict: true, questionId: "quiz_chat_b" });
	assert.equal(store.attempts(topic.id).length, 3);
	const snapshot = learningSnapshot(store, { now: T0 + 8 * DAY_MS + 3, timeZone: "Asia/Shanghai", minutes: 10 });
	const home = homeLearningSnapshot(store, { now: T0 + 8 * DAY_MS + 3, timeZone: "Asia/Shanghai", minutes: 10 });
	for (const serialized of [JSON.stringify(snapshot), JSON.stringify(home)]) {
		assert.equal(serialized.includes("evidenceKey"), false);
		assert.equal(serialized.includes("的解析"), false, "公开投影不泄漏答案、解析或提示");
		assert.equal(serialized.includes("\"answer\":"), false);
	}
});

test("讲义同内容不同 block 卡片只算同一道练习证据，且 24h 内继承提示", (t) => {
	const { store, run } = withStore(t);
	const base = question("计算导数：x²", ["2x", "x2"], 0);
	const swapped = question("计算导数:x²", ["x2", "2x"], 1);
	const quiz = (stableId: string, content: ReturnType<typeof question>): ResolvedQuiz => ({
		source: "handbook", sourceId: "handbook-1", courseTitle: "微积分", topicTitle: "导数",
		question: content, stableId,
	});
	const first = store.transaction(() => recordEmbeddedQuiz(store, quiz("quiz_hb_a", base), 0, undefined, T0));
	assert.equal(first.attempt?.assistance, "none");
	// 打开第一张卡看提示后再提交第二张同内容卡片，不能洗成独立作答。
	store.transaction(() => {
		const qA = store.question("quiz_hb_a")!;
		const pending = startPractice(store, qA, T0 + 100);
		assert.ok(getHelp(store, pending, qA, "hint", T0 + 200).hint);
	});
	const derived = store.transaction(() => recordEmbeddedQuiz(store, quiz("quiz_hb_b", swapped), 1, undefined, T0 + 300));
	assert.equal(derived.attempt?.assistance, "hint");
	assert.equal(derived.attempt?.kind, "practice");
	// 关闭第一张卡的未交卷提示会话，避免显式提示长期保留干扰后续 24h 过期验证。
	const closed = run({ action: "answer", sessionId: store.openSession("quiz_hb_a")!.id, choice: base.answer }, T0 + 400).attempt!;
	assert.equal(closed.assistance, "hint");
	const topic = store.topics()[0]!;
	assert.equal(topic.stage, "independent");
	assert.equal(topic.independentCorrect, 1, "提示答对不产生独立证据");
	assert.equal(topic.transferAt, undefined);
	assert.equal(topic.masteredAt, undefined);
	const snapshot = learningSnapshot(store, { now: T0 + 500, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(JSON.stringify(snapshot).includes("evidenceKey"), false);
	// 24h 后提示/查看过期，换卡片独立答对仍只能算同一内容的一次独立证据。
	const later = store.transaction(() => recordEmbeddedQuiz(store, quiz("quiz_hb_d", base), 0, undefined, T0 + DAY_MS + 500));
	assert.equal(later.attempt?.assistance, "none");
	assert.equal(store.topics()[0]!.stage, "independent");
	assert.equal(store.topics()[0]!.transferAt, undefined);
});

test("课程题库同内容换卡片不重复晋升，不同课程/知识点同内容不串", (t) => {
	const { store, run } = withStore(t);
	const c1 = question("计算 2×3=？", ["5", "6"], 1);
	const c2 = question("计算　2×3＝？", ["6", "5"], 0);
	const courseId = run({ action: "import", pack: pack("课程甲", [
		{ title: "乘法甲", prompts: [c1, c2] },
		{ title: "乘法乙", prompts: [question("计算 2×3＝？", ["5", "6"], 1)] },
	]) }, T0).courseId!;
	const otherId = run({ action: "import", pack: pack("课程乙", [
		{ title: "乘法丙", prompts: [question("计算 2×3=？", ["5", "6"], 1)] },
	]) }, T0).courseId!;
	const topics = store.topics(courseId);
	const otherTopic = store.topics(otherId)[0]!;
	const courseQuestions = store.questions(courseId);
	const byTopic = Map.groupBy(courseQuestions, q => q.topicId);
	const [q1, q2] = byTopic.get(topics[0]!.id)!;
	const q3 = byTopic.get(topics[1]!.id)![0]!;
	const otherQ = store.questions(otherId)[0]!;
	const keys = store.questionEvidenceKeys(courseId);
	assert.equal(keys.get(q1!.id)?.length, 64);
	assert.equal("evidenceKey" in q1!, false);
	// 同一课程内不同知识点的同内容题不得共享内容键。
	assert.notEqual(keys.get(q1!.id), keys.get(q3!.id));
	const answer = (q: StoredQuestion, at: number, choice = q.answer) =>
		run({ action: "answer", sessionId: run({ action: "start", questionId: q.id }, at).sessionId!, choice }, at).attempt!;
	assert.equal(answer(q1!, T0).assistance, "none");
	const repeated = answer(q2!, T0 + 1);
	assert.equal(repeated.assistance, "repeat");
	assert.equal(store.topic(topics[0]!.id)!.stage, "independent");
	assert.equal(store.topic(topics[0]!.id)!.transferAt, undefined);
	// 另一知识点、另一课程同内容第一次独立作答不受影响。
	assert.equal(answer(q3!, T0 + 2).assistance, "none");
	assert.equal(store.topic(topics[1]!.id)!.stage, "independent");
	assert.equal(answer(otherQ, T0 + 3).assistance, "none");
	assert.equal(store.topic(otherTopic.id)!.stage, "independent");
	// 导出仍不含内部证据键。
	assert.equal(JSON.stringify(exportCourse(store, courseId)).includes("evidenceKey"), false);
});

test("不同内容的正例可跨天形成变式与延迟复习，同内容卡片始终只算一道证据", (t) => {
	const { store, run } = withStore(t);
	const sameA = question("计算 2×3=？", ["5", "6"], 1);
	const sameB = question("计算　2×3＝？", ["6", "5"], 0);
	const varied = question("计算 3×4=？", ["11", "12"], 1);
	const courseId = run({ action: "import", pack: pack("跨天课程", [
		{ title: "乘法", prompts: [sameA, sameB, varied] },
	]) }, T0).courseId!;
	const topic = store.topics(courseId)[0]!;
	const [q1, q2, q3] = store.questions(courseId);
	const answer = (q: StoredQuestion, at: number, choice = q.answer) =>
		run({ action: "answer", sessionId: run({ action: "start", questionId: q.id }, at).sessionId!, choice }, at).attempt!;
	assert.equal(answer(q1!, T0).kind, "practice");
	assert.equal(answer(q2!, T0 + 1).assistance, "repeat");
	assert.equal(store.topic(topic.id)!.stage, "independent");
	const variant = answer(q3!, T0 + DAY_MS);
	assert.equal(variant.kind, "variant");
	assert.equal(variant.assistance, "none");
	assert.equal(store.topic(topic.id)!.stage, "transfer");
	const reviewAt = T0 + 8 * DAY_MS;
	const review = answer(q1!, reviewAt);
	assert.equal(review.kind, "review");
	assert.equal(store.topic(topic.id)!.stage, "mastered");
	assert.equal(store.topic(topic.id)!.masteredAt, reviewAt);
});

test("提示、错题查看与考试锁定辅助在 24h 内跨同内容卡片继承，过期后可独立", (t) => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = (command: LocalCommand, at: number) => store.transaction(() => runLocalCommand(store, command, at));
	const courseId = run({ action: "import", pack: pack("辅助课程", [{
		title: "辅助主题",
		prompts: [question("题A。", ["甲", "乙"], 0), question("题A.", ["乙", "甲"], 1), question("题B", ["丙", "丁"], 0)],
	}]) }, T0).courseId!;
	const [qa, qb, qc] = store.questions(courseId).map(q => store.question(q.id)!);
	// 第一组：未提交会话里的明确提示跨卡片继承。
	const sessionA = run({ action: "start", questionId: qa!.id }, T0).sessionId!;
	run({ action: "hint", sessionId: sessionA }, T0 + 1);
	const attemptB = run({ action: "answer", sessionId: run({ action: "start", questionId: qb!.id }, T0 + 2).sessionId!, choice: qb!.answer }, T0 + 2).attempt!;
	assert.equal(attemptB.assistance, "hint");
	assert.equal(store.topic(qa!.topicId)!.independentCorrect, 0);
	// 第二组：错题本查看解法跨卡片生效且满 24h 过期。
	const wrong = (qa!.answer + 1) % qa!.options.length;
	const wrongAttempt = run({ action: "answer", sessionId: run({ action: "start", questionId: qa!.id }, T0 + DAY_MS).sessionId!, choice: wrong }, T0 + DAY_MS).attempt!;
	assert.equal(wrongAttempt.correct, false);
	const viewedAt = T0 + DAY_MS + 1000;
	assert.deepEqual(run({ action: "view-mistake", questionId: qa!.id, section: "solution" }, viewedAt), { viewed: true });
	const viewedAnswer = run({ action: "answer", sessionId: run({ action: "start", questionId: qb!.id }, viewedAt + 1000).sessionId!, choice: qb!.answer }, viewedAt + 1000).attempt!;
	assert.equal(viewedAnswer.assistance, "solution");
	const expired = run({ action: "answer", sessionId: run({ action: "start", questionId: qb!.id }, viewedAt + 2 * DAY_MS).sessionId!, choice: qb!.answer }, viewedAt + 2 * DAY_MS).attempt!;
	assert.equal(expired.assistance, "none", "满 24h 后查看证据过期");
	// 第三组：题目选项顺序不同但同内容，另一道不同知识点题不受影响。
	assert.equal(store.question(qb!.id)!.options.join(""), "乙甲");
	const separateContract = run({ action: "import", pack: pack("另课", [{ title: "辅助主题", prompts: [question("题A。", ["甲", "乙"], 0)] }]) }, T0 + 2 * DAY_MS).courseId!;
	const other = store.questions(separateContract)[0]!;
	const otherAttempt = run({ action: "answer", sessionId: run({ action: "start", questionId: other.id }, T0 + 2 * DAY_MS).sessionId!, choice: other.answer }, T0 + 2 * DAY_MS).attempt!;
	assert.equal(otherAttempt.assistance, "none");
	assert.equal(store.topic(other.topicId)!.stage, "independent");
	void qc;
});

test("考试冻结原题号与选项顺序，等价卡片不推高掌握，错题与历史仍按原记录", (t) => {
	const { store, run } = withStore(t);
	const q1 = question("计算 2×3=？", ["5", "6"], 1);
	const q2 = question("计算　2×3＝？", ["6", "5"], 0);
	const courseId = run({ action: "import", pack: pack("考试课程", [
		{ title: "乘法", prompts: [q1, q2] },
	]) }, T0).courseId!;
	const topic = store.topics(courseId)[0]!;
	const [storedQ1, storedQ2] = store.questions(courseId).map(q => store.question(q.id)!);
	const exam = run({ action: "exam-start", courseId }, T0).exam!;
	assert.deepEqual(exam.questionIds, [storedQ1!.id, storedQ2!.id]);
	// 开考后追加同内容卡片不影响已冻结题号与题序。
	const added = store.transaction(() => addPracticeQuestion(store, topic.id, {
		prompt: "计算 2×3 =？", options: ["5", "6"], answer: 1, explanation: "补充解析",
	}, "generated"));
	assert.deepEqual(run({ action: "exam-get", examId: exam.id }, T0 + 1).exam!.questionIds, [storedQ1!.id, storedQ2!.id]);
	run({ action: "exam-save", examId: exam.id, questionId: storedQ1!.id, choice: 0, reasoning: "原始错解" }, T0 + 10);
	run({ action: "exam-save", examId: exam.id, questionId: storedQ2!.id, choice: 0, reasoning: "原始正解" }, T0 + 20);
	const submitted = run({ action: "exam-submit", examId: exam.id }, T0 + 30).exam!;
	const byId = new Map(submitted.attempts!.map(a => [a.questionId, a]));
	assert.deepEqual([...byId.keys()], [storedQ1!.id, storedQ2!.id]);
	assert.equal(byId.get(storedQ1!.id)!.choice, 0);
	assert.equal(byId.get(storedQ1!.id)!.answer, 1);
	assert.equal(byId.get(storedQ1!.id)!.correct, false);
	assert.equal(byId.get(storedQ1!.id)!.kind, "practice");
	assert.equal(byId.get(storedQ2!.id)!.choice, 0);
	assert.equal(byId.get(storedQ2!.id)!.answer, 0);
	assert.equal(byId.get(storedQ2!.id)!.correct, true);
	assert.equal(byId.get(storedQ2!.id)!.kind, "practice");
	assert.equal(store.question(storedQ1!.id)!.options.join(""), "56");
	assert.equal(store.question(storedQ2!.id)!.options.join(""), "65");
	const topicAfter = store.topic(topic.id)!;
	assert.equal(topicAfter.stage, "guided");
	assert.equal(topicAfter.activeErrors, 1, "第二张卡答对不能替原错题订正");
	assert.equal(topicAfter.transferAt, undefined);
	assert.equal(topicAfter.masteredAt, undefined);
	const snapshot = learningSnapshot(store, { now: T0 + 40, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(snapshot.mistakes.length, 1);
	assert.equal(snapshot.mistakes[0]!.question.id, storedQ1!.id);
	assert.equal(snapshot.mistakes[0]!.attempt.reasoning, "原始错解");
	assert.equal(snapshot.mistakes[0]!.attempt.choice, 0);
	assert.equal(snapshot.stats.openErrors, 1);
	assert.equal(store.submittedExamSummaries(courseId, 0, 10)[0]!.correct, 1);
	assert.equal(store.submittedExamSummaries(courseId, 0, 10)[0]!.total, 2);
	// 后再练新增的同内容卡片仍不改变证据，也不改写已交卷记录。
	const later = run({ action: "answer", sessionId: run({ action: "start", questionId: added.id }, T0 + 40).sessionId!, choice: added.answer }, T0 + 40).attempt!;
	assert.equal(later.kind, "practice");
	assert.equal(store.topic(topic.id)!.stage, "independent");
	assert.deepEqual(run({ action: "exam-get", examId: exam.id }, T0 + 50).exam!.attempts!.map(a => a.questionId), [storedQ1!.id, storedQ2!.id]);
});

test("暂停刚交过的题不会让换序卡片立即成为新变式，24 小时后正常验证", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: pack("重新选题", [{ title: "乘法", prompts: [
		question("计算 2×3=？", ["5", "6"], 1),
		question("计算　2×3＝？", ["6", "5"], 0),
		question("计算 3×4=？", ["11", "12"], 1),
	] }]) }, T0).courseId!;
	const [a, b, c] = store.questions(courseId);
	const answer = (q: StoredQuestion, at: number) => {
		const sessionId = run({ action: "start", questionId: q.id }, at).sessionId!;
		return run({ action: "answer", sessionId, choice: q.answer }, at).attempt!;
	};
	answer(c!, T0);
	answer(a!, T0 + 1);
	run({ action: "pause-question", questionId: a!.id, paused: true }, T0 + 2);
	const snapshot = (now: number) => homeLearningSnapshot(store, { now, timeZone: "Asia/Shanghai" });
	assert.equal(snapshot(T0 + 3).topics[0]!.attempts, 1);
	assert.equal(snapshot(T0 + 3).plan[0]?.kind, "check");
	assert.match(snapshot(T0 + 3).plan[0]!.reason, /刚练过内容相同/);
	assert.equal(answer(b!, T0 + 3).assistance, "repeat");
	assert.equal(snapshot(T0 + 4).topics[0]!.stage, "independent");
	const later = T0 + DAY_MS + 3;
	assert.equal(snapshot(later).plan[0]?.kind, "variant");
	assert.equal(answer(b!, later).assistance, "none");
	assert.equal(snapshot(later).topics[0]!.stage, "transfer");
});

test("刚看过解答就暂停原题，排课仍能避开换序卡片并在满一天后恢复", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: pack("临时跳过", [{ title: "个位数乘法", prompts: [
		question("计算 2×3=？", ["5", "6"], 1),
		question("计算　2×3＝？", ["6", "5"], 0),
		question("计算 3×4=？", ["11", "12"], 1),
	] }]) }, T0).courseId!;
	const [first, equivalent, fresh] = store.questions(courseId);
	const sessionId = run({ action: "start", questionId: first!.id }, T0).sessionId!;
	run({ action: "solution", sessionId }, T0);
	run({ action: "pause-question", questionId: first!.id, paused: true }, T0 + 1);
	const next = (now: number) => homeLearningSnapshot(store, { now, timeZone: "Asia/Shanghai", minutes: 10 }).plan[0];
	assert.equal(next(T0 + 2)?.questionId, fresh!.id);
	run({ action: "pause-question", questionId: fresh!.id, paused: true }, T0 + 3);
	assert.equal(next(T0 + 4)?.questionId, equivalent!.id);
	assert.match(next(T0 + 4)!.reason, /24 小时/);
	assert.doesNotMatch(next(T0 + DAY_MS)!.reason, /24 小时/);
});

test("推荐安排不把同内容换卡片当作变式，有不同内容题时才安排变式", (t) => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: pack("排课课程", [
		{ title: "乘法", prompts: [question("计算 2×3=？", ["5", "6"], 1), question("计算　2×3＝？", ["6", "5"], 0)] },
	]) }, T0).courseId!;
	const topic = store.topics(courseId)[0]!;
	const [q1] = store.questions(courseId);
	run({ action: "answer", sessionId: run({ action: "start", questionId: q1!.id }, T0).sessionId!, choice: q1!.answer }, T0);
	const now = T0 + 2 * DAY_MS;
	const limited = homeLearningSnapshot(store, { now, timeZone: "Asia/Shanghai", minutes: 10 });
	const limitedTask = limited.plan.find(task => task.topicId === topic.id)!;
	assert.equal(limitedTask.kind, "check");
	assert.doesNotMatch(limitedTask.reason, /变式/);
	const added = store.transaction(() => addPracticeQuestion(store, topic.id, {
		prompt: "计算 3×4=？", options: ["11", "12"], answer: 1, explanation: "新解析",
	}, "generated"));
	const expanded = homeLearningSnapshot(store, { now, timeZone: "Asia/Shanghai", minutes: 10 });
	const expandedTask = expanded.plan.find(task => task.topicId === topic.id)!;
	assert.equal(expandedTask.kind, "variant");
	assert.equal(expandedTask.questionId, added.id);
	assert.equal(JSON.stringify(expanded).includes("evidenceKey"), false);
});

test("等价跨卡片参考答案不同仍不构成新变式，判题与原始选项各用各的", (t) => {
	const { store, run } = withStore(t);
	const first = question("计算 2×3=？", ["4", "5", "6"], 2);
	const second = question("计算　2×3＝？", ["6", "5", "4"], 1);
	const courseId = run({ action: "import", pack: pack("异答案课程", [
		{ title: "异答案知识点", prompts: [first, second] },
	]) }, T0).courseId!;
	const topic = store.topics(courseId)[0]!;
	const [q1, q2] = store.questions(courseId).map(q => store.question(q.id)!);
	const keys = store.questionEvidenceKeys();
	assert.ok(keys.get(q1!.id));
	assert.equal(keys.get(q1!.id), keys.get(q2!.id), "题干与选项集合相同即同证据，参考答案不参与内容键");
	const answer = (q: StoredQuestion, at: number, choice = q.answer) =>
		run({ action: "answer", sessionId: run({ action: "start", questionId: q.id }, at).sessionId!, choice }, at).attempt!;
	const firstAttempt = answer(q1!, T0);
	assert.equal(firstAttempt.kind, "practice");
	assert.equal(firstAttempt.answer, 2);
	assert.equal(firstAttempt.correct, true);
	const secondAttempt = answer(q2!, T0 + 1);
	assert.equal(secondAttempt.assistance, "repeat");
	assert.equal(secondAttempt.kind, "practice", "参考答案不同的等价卡片不能成为新变式");
	assert.equal(secondAttempt.answer, 1, "判题使用第二张卡自己的参考答案");
	assert.equal(secondAttempt.correct, true);
	assert.deepEqual(store.question(q1!.id)!.options, ["4", "5", "6"]);
	assert.deepEqual(store.question(q2!.id)!.options, ["6", "5", "4"], "保留原题选项顺序");
	assert.equal(store.topic(topic.id)!.stage, "independent");
	assert.equal(store.topic(topic.id)!.transferAt, undefined);
	// 超过 24h 后等价卡片仍只是同一内容证据，不因答案不同成为变式。
	const laterAttempt = answer(q2!, T0 + 2 * DAY_MS);
	assert.equal(laterAttempt.assistance, "none");
	assert.equal(laterAttempt.kind, "practice");
	assert.equal(store.topic(topic.id)!.stage, "independent");
	assert.equal(store.topic(topic.id)!.transferAt, undefined);
	// 用第二张卡的答案作答第一张卡必须按第一张卡自己的答案判错。
	const wrongAttempt = answer(q1!, T0 + 2 * DAY_MS + 1, q2!.answer);
	assert.equal(wrongAttempt.questionId, q1!.id);
	assert.equal(wrongAttempt.choice, 1);
	assert.equal(wrongAttempt.answer, 2);
	assert.equal(wrongAttempt.correct, false);
});

function createLegacyMasteredFixture(dir: string) {
	const file = join(dir, "learning.sqlite");
	const store = new LearningLedger(file);
	const courseId = store.transaction(() => runLocalCommand(store, {
		action: "import",
		pack: pack("旧档课程", [{
			title: "旧档主题",
			prompts: [
				question("计算 2×3=？", ["5", "6"], 1),
				question("计算　2×3＝？", ["6", "5"], 0),
				question("计算 2×3＝？", ["5", "6"], 1),
				question("计算 3×4=？", ["11", "12"], 1),
			],
		}]),
	}, T0)).courseId!;
	const topic = store.topics(courseId)[0]!;
	const questions = store.questions(courseId).map(q => store.question(q.id)!);
	store.close();

	const db = new DatabaseSync(file);
	try {
		// 模拟旧版本档案：题库没有内容键，历史按不同题号错误算成 practice -> variant -> review -> mastered。
		db.exec("DROP TABLE question_evidence; PRAGMA user_version=6;");
		const insertSession = db.prepare("INSERT INTO sessions(id,question_id,body,closed) VALUES (?,?,?,1)");
		const insertAttempt = db.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)");
		const legacyAttempts: Array<[StoredQuestion, number, string, number]> = [
			[questions[0]!, T0, "practice", 0],
			[questions[1]!, T0 + 1, "variant", 0],
			[questions[2]!, T0 + 8 * DAY_MS, "review", 1],
		];
		const attempts = legacyAttempts.map(([q, at, kind, mastered], index) => {
			const id = `legacy_session_${index}`;
			insertSession.run(id, q.id, JSON.stringify({ id, questionId: q.id, assistance: "none", started: at }));
			const body = {
				id, topicId: topic.id, questionId: q.id, at, choice: q.answer, answer: q.answer,
				correct: true, assistance: "none", kind, explanation: "旧档解析", reasoning: `旧档思路${index}`,
			};
			insertAttempt.run(id, topic.id, q.id, at, mastered, JSON.stringify(body));
			return body;
		});
		const masteredTopic = {
			...topic, stage: "mastered", attempts: 3, independentCorrect: 3, activeErrors: 0,
			transferAt: T0 + 1, masteredAt: T0 + 8 * DAY_MS, dueAt: T0 + 15 * DAY_MS,
			reason: "旧档错误掌握",
		};
		db.prepare("UPDATE topics SET body=? WHERE id=?").run(JSON.stringify(masteredTopic), topic.id);
		return { file, courseId, topic, questions, attempts };
	} finally {
		db.close();
	}
}

test("旧档升级即修正重复题的虚假掌握，答题和暂停恢复保留原始记录", (t) => {
	const dir = mkdtempSync(join(tmpdir(), "huoran-equivalence-legacy-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	// 第一次打开就要校正，不能等到学生再次答题。
	const fixture = createLegacyMasteredFixture(dir);
	const store = new LearningLedger(fixture.file);
	let storeClosed = false;
	t.after(() => { if (!storeClosed) store.close(); });
	const run = (command: LocalCommand, at: number) => store.transaction(() => runLocalCommand(store, command, at));
	assert.equal(store.topic(fixture.topic.id)?.stage, "independent");
	assert.deepEqual(store.firstMasteries(), []);
	assert.equal(store.topicEvidenceKeys(fixture.topic.id).size, fixture.questions.length);
	assert.deepEqual(store.questions(fixture.courseId), fixture.questions);
	assert.equal(homeLearningSnapshot(store, { now: T0 + 9 * DAY_MS, timeZone: "Asia/Shanghai" }).stats.masteredWeek, 0);
	const nextSession = run({ action: "start", questionId: fixture.questions[0]!.id }, T0 + 9 * DAY_MS).sessionId!;
	const nextAttempt = run({ action: "answer", sessionId: nextSession, choice: fixture.questions[0]!.answer }, T0 + 9 * DAY_MS).attempt!;
	assert.equal(nextAttempt.kind, "practice");
	const topic = store.topic(fixture.topic.id)!;
	assert.equal(topic.stage, "independent");
	assert.equal(topic.masteredAt, undefined);
	assert.equal(topic.transferAt, undefined);
	const storedAttempts = store.attempts(topic.id);
	assert.equal(storedAttempts.length, 4, "修正历史不得删除原始尝试");
	for (let index = 0; index < 3; index++) {
		const old = storedAttempts.find(a => a.id === `legacy_session_${index}`)!;
		const expected = fixture.attempts[index]!;
		assert.equal(old.kind, "practice");
		assert.equal(old.choice, expected.choice);
		assert.equal(old.answer, expected.answer);
		assert.equal(old.explanation, expected.explanation);
		assert.equal(old.reasoning, expected.reasoning);
	}
	assert.equal(store.attempts(topic.id).some(a => a.id === "legacy_session_2" && a.correct), true);
	assert.equal(store.firstMasteries().some(entry => entry.topicId === topic.id), false);
	assert.deepEqual(store.question(fixture.questions[0]!.id)!.options, ["5", "6"]);
	assert.equal(exportCourse(store, fixture.courseId).topics[0]!.questions[0]!.prompt, "计算 2×3=？");
	store.close();
	storeClosed = true;

	// 另一份旧档通过暂停/恢复重放修正。
	const dir2 = mkdtempSync(join(tmpdir(), "huoran-equivalence-legacy-replay-"));
	t.after(() => rmSync(dir2, { recursive: true, force: true }));
	const replayFixture = createLegacyMasteredFixture(dir2);
	const second = new LearningLedger(replayFixture.file);
	let secondClosed = false;
	t.after(() => { if (!secondClosed) second.close(); });
	const runSecond = (command: LocalCommand, at: number) => second.transaction(() => runLocalCommand(second, command, at));
	assert.deepEqual(runSecond({ action: "pause-question", questionId: replayFixture.questions[0]!.id, paused: true }, T0 + 9 * DAY_MS), {
		questionId: replayFixture.questions[0]!.id, paused: true,
	});
	assert.equal(second.topic(replayFixture.topic.id)!.stage, "independent");
	assert.equal(second.topic(replayFixture.topic.id)!.masteredAt, undefined);
	assert.equal(second.attempts(replayFixture.topic.id).length, 3);
	assert.equal(second.attempts(replayFixture.topic.id).every(a => a.kind === "practice"), true);
	assert.deepEqual(runSecond({ action: "pause-question", questionId: replayFixture.questions[0]!.id, paused: false }, T0 + 9 * DAY_MS + 1), {
		questionId: replayFixture.questions[0]!.id, paused: false,
	});
	assert.equal(second.topic(replayFixture.topic.id)!.stage, "independent");
	assert.equal(second.topic(replayFixture.topic.id)!.masteredAt, undefined);
	for (let index = 0; index < 3; index++) {
		const old = second.attempts(replayFixture.topic.id).find(a => a.id === `legacy_session_${index}`)!;
		assert.equal(old.choice, replayFixture.attempts[index]!.choice);
		assert.equal(old.answer, replayFixture.attempts[index]!.answer);
		assert.equal(old.reasoning, replayFixture.attempts[index]!.reasoning);
	}
});

test("课程包仍拒绝完全相同题干，兼容导出后重新导入", () => {
	const parsed = parseCoursePack(pack("唯一性", [{ title: "主题", prompts: [question("题干", ["甲", "乙"], 0)] }]));
	assert.equal(parsed.topics[0]!.questions.length, 1);
	assert.throws(
		() => parseCoursePack(pack("唯一性", [{ title: "主题", prompts: [question("题干", ["甲", "乙"], 0), question("题干", ["丙", "丁"], 1)] }])),
		/题目重复/,
	);
});
