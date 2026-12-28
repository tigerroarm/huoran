import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { GradedAttempt, LearningCommand } from "../src/core/learning.ts";
import { DAY_MS } from "../src/core/study-stats.ts";
import { LearningLedger, type StoredQuestion } from "../src/store/learning.ts";
import { inheritedAssistance } from "../src/server/learning-session.ts";
import { runLocalCommand } from "../src/server/learning-service.ts";

const T0 = Date.parse("2026-12-25T23:30:00.000Z");
const HOUR_MS = 3_600_000;
type LocalCommand = Exclude<LearningCommand, { action: "generate" }>;

function coursePack(title: string, topics: Array<{ title: string; prompts: string[] }>) {
	return {
		version: 1 as const,
		title,
		topics: topics.map(topic => ({
			title: topic.title,
			questions: topic.prompts.map(prompt => ({
				prompt,
				options: ["5", "6"],
				answer: 1,
				explanation: `${prompt}解析`,
				hint: `${prompt}提示`,
			})),
		})),
	};
}

test("缺失或损坏摘要的单题只回退本题号，本题显式帮助仍按旧规则保留", t => {
	const dir = mkdtempSync(join(tmpdir(), "huoran-assistance-query-"));
	const file = join(dir, "learning.sqlite");
	let store = new LearningLedger(file);
	t.after(() => {
		try { store.close(); } catch { /* 已关闭 */ }
		rmSync(dir, { recursive: true, force: true });
	});
	const run = (command: LocalCommand, at: number) =>
		store.transaction(() => runLocalCommand(store, command, at));
	const courseId = run({
		action: "import",
		pack: coursePack("摘要回退", [
			{ title: "缺摘要主题", prompts: ["计算 2×3=？", "计算　2×3＝？"] },
			{ title: "空摘要主题", prompts: ["计算 3×4=？", "计算　3×4＝？"] },
		]),
	}, T0).courseId!;
	const byTopic = Map.groupBy(store.questions(courseId), question => question.topicId);
	const [missingTopic] = store.topics(courseId).filter(topic => topic.title === "缺摘要主题");
	const [emptyTopic] = store.topics(courseId).filter(topic => topic.title === "空摘要主题");
	const [a, b] = byTopic.get(missingTopic!.id)! as [StoredQuestion, StoredQuestion];
	const [c, d] = byTopic.get(emptyTopic!.id)! as [StoredQuestion, StoredQuestion];
	for (const question of [b, d]) {
		const sessionId = run({ action: "start", questionId: question.id }, T0).sessionId!;
		run({ action: "solution", sessionId }, T0);
	}
	store.close();

	const db = new DatabaseSync(file);
	try {
		db.prepare("DELETE FROM question_evidence WHERE question_id=?").run(a.id);
		db.prepare("UPDATE question_evidence SET digest='' WHERE question_id=?").run(c.id);
	} finally {
		db.close();
	}
	store = new LearningLedger(file);

	assert.deepEqual(store.equivalentQuestionIds(missingTopic!.id, a.id), [a.id]);
	assert.deepEqual(store.equivalentQuestionIds(emptyTopic!.id, c.id), [c.id]);
	const at = T0 + HOUR_MS;
	const aSession = run({ action: "start", questionId: a.id }, at).sessionId!;
	assert.equal(store.session(aSession)!.assistance, "none", "缺摘要不能继承等价卡的未交卷解答");
	const cSession = run({ action: "start", questionId: c.id }, at).sessionId!;
	assert.equal(store.session(cSession)!.assistance, "none", "空摘要不能继承等价卡的未交卷解答");

	run({ action: "solution", sessionId: aSession }, at + 1);
	const attempt = run({ action: "answer", sessionId: aSession, choice: a.answer }, at + 2).attempt!;
	assert.equal(attempt.assistance, "solution", "本题显式查看不受摘要回退影响");
});

test("24h 判定只读轻量历史并保留未来防护、过期边界、外部 history 与锁卷窗口", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = (command: LocalCommand, at: number) =>
		store.transaction(() => runLocalCommand(store, command, at));
	const courseId = run({
		action: "import",
		pack: coursePack("轻量历史", [{ title: "历史主题", prompts: ["题一。", "题一."] }]),
	}, T0).courseId!;
	const [q1, q2] = store.questions(courseId).map(question => store.question(question.id)!);
	const firstSession = run({ action: "start", questionId: q1!.id }, T0).sessionId!;
	run({ action: "answer", sessionId: firstSession, choice: q1!.answer, reasoning: "绝密思路" }, T0);

	const now = T0 + HOUR_MS;
	const evidence = store.recentTopicAttemptEvidence(q1!.topicId, [q1!.id, q2!.id], now, DAY_MS);
	assert.equal(evidence.length, 1);
	assert.deepEqual(Object.keys(evidence[0]!).sort(), ["assistance", "at", "questionId"]);
	assert.equal(JSON.stringify(evidence).includes("绝密思路"), false, "轻量历史不得读取或返回学生思路");

	const future = T0 + 2 * DAY_MS;
	const futureSession = run({ action: "start", questionId: q1!.id }, future).sessionId!;
	run({ action: "solution", sessionId: futureSession }, future);
	const futureAttempt = run({ action: "answer", sessionId: futureSession, choice: q1!.answer }, future).attempt!;
	assert.equal(futureAttempt.assistance, "solution");
	assert.equal(store.recentTopicAttemptEvidence(q1!.topicId, [q1!.id, q2!.id], now, DAY_MS).length, 1,
		"未来作答不能倒灌进过去时点");
	const repeatSession = run({ action: "start", questionId: q2!.id }, now).sessionId!;
	assert.equal(store.session(repeatSession)!.assistance, "repeat", "只看 24h 内真实重做，不继承未来解答");
	const boundarySession = run({ action: "start", questionId: q2!.id }, T0 + DAY_MS).sessionId!;
	assert.equal(store.session(boundarySession)!.assistance, "none", "满 24h 后重做证据按当刻过期");

	const historyAttempt = (id: string, at: number, assistance: GradedAttempt["assistance"]): GradedAttempt => ({
		id, topicId: q1!.topicId, questionId: q1!.id, at, choice: q1!.answer, answer: q1!.answer,
		correct: true, assistance, kind: "practice", explanation: "历史解析", reasoning: "历史思路",
	});
	const history: GradedAttempt[] = [
		historyAttempt("valid", now, "hint"),
		historyAttempt("future", now + 1000, "solution"),
		historyAttempt("expired", now - DAY_MS, "solution"),
	];
	assert.equal(inheritedAssistance(store, q2!, now, history), "hint",
		"外部历史仍参与判定，未来与刚满 24h 的记录不参与");

	const examCourseId = run({
		action: "import",
		pack: coursePack("锁卷窗口", [{ title: "锁卷主题", prompts: ["锁题一。", "锁题一."] }]),
	}, T0).courseId!;
	const [examQ1, examQ2] = store.questions(examCourseId).map(question => store.question(question.id)!);
	const exam = run({ action: "exam-start", courseId: examCourseId }, T0).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: examQ1!.id, choice: examQ1!.answer, reasoning: "锁卷思路" }, T0);
	assert.equal(store.hasRecentLockedExamAnswer(examCourseId, [examQ1!.id, examQ2!.id], T0 + DAY_MS - 1, DAY_MS), true);
	assert.equal(store.hasRecentLockedExamAnswer(examCourseId, [examQ1!.id, examQ2!.id], T0 + DAY_MS, DAY_MS), false);
	const lockedSession = run({ action: "start", questionId: examQ2!.id }, now).sessionId!;
	assert.equal(store.session(lockedSession)!.assistance, "repeat", "窗口内锁卷题仍按重做继承");
	const lockedExpired = run({ action: "start", questionId: examQ2!.id }, T0 + DAY_MS).sessionId!;
	assert.equal(store.session(lockedExpired)!.assistance, "none", "锁卷满 24h 后独立");
});

test("大量等价题经数组参数批量判题，不构造超长 IN 占位符列表", t => {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = (command: LocalCommand, at: number) =>
		store.transaction(() => runLocalCommand(store, command, at));
	const courseId = run({
		action: "import",
		pack: coursePack("大量等价题", [{ title: "批量主题", prompts: ["共同题干"] }]),
	}, T0).courseId!;
	const topic = store.topics(courseId)[0]!;
	const base = store.questions(courseId)[0]!;
	const extras: StoredQuestion[] = [];
	store.transaction(() => {
		for (let index = 0; index < 1000; index++) {
			const question: StoredQuestion = {
				id: `bulk_equivalent_${index}`, topicId: topic.id, prompt: base.prompt,
				options: [...base.options], answer: base.answer, explanation: "批量解析",
				hint: "批量提示", source: "course", hasHint: true,
			};
			store.addQuestion(question);
			extras.push(question);
		}
	});

	const baseSession = run({ action: "start", questionId: base.id }, T0).sessionId!;
	assert.equal(store.session(baseSession)!.assistance, "none");
	const solved = extras[500]!;
	const solvedSession = run({ action: "start", questionId: solved.id }, T0 + 1000).sessionId!;
	run({ action: "solution", sessionId: solvedSession }, T0 + 1000);
	const reopened = run({ action: "start", questionId: base.id }, T0 + 2000);
	assert.equal(reopened.sessionId, baseSession);
	assert.equal(store.session(reopened.sessionId)!.assistance, "solution",
		"千余等价题的未交卷解答仍能通过批量查询继承");
});
