import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { GradedAttempt, LearningCommand } from "../src/core/learning.ts";
import { DAY_MS } from "../src/core/study-stats.ts";
import { LearningLedger } from "../src/store/learning.ts";
import { runLocalCommand } from "../src/server/learning-service.ts";
import { homeLearningSnapshot, learningSnapshot, reviewLearningSnapshot, type SnapshotOptions } from "../src/server/learning-snapshot.ts";

type LocalCommand = Exclude<LearningCommand, { action: "generate" }>;

function ledgerHarness(t: { after(fn: () => void): void }) {
	const dir = mkdtempSync(join(tmpdir(), "huoran-mistake-resolution-"));
	const file = join(dir, "learning.sqlite");
	let store = new LearningLedger(file);
	t.after(() => {
		try { store.close(); } catch { /* 已关闭 */ }
		rmSync(dir, { recursive: true, force: true });
	});
	return {
		store: () => store,
		reopen() {
			store.close();
			store = new LearningLedger(file);
			return store;
		},
	};
}

function run(store: LearningLedger, input: LocalCommand, at: number) {
	return store.transaction(() => runLocalCommand(store, input, at));
}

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

function wrongChoice(question: { answer: number; options: string[] }) {
	return (question.answer + 1) % question.options.length;
}

function answer(
	store: LearningLedger,
	question: { id: string; answer: number; options: string[] },
	at: number,
	correct = true,
) {
	const sessionId = run(store, { action: "start", questionId: question.id }, at).sessionId!;
	return run(store, {
		action: "answer",
		sessionId,
		choice: correct ? question.answer : wrongChoice(question),
	}, at).attempt!;
}

function projections(store: LearningLedger, options: SnapshotOptions) {
	const full = learningSnapshot(store, options);
	const review = reviewLearningSnapshot(store, options);
	const home = homeLearningSnapshot(store, options);
	assert.deepEqual(review.stats, full.stats);
	assert.deepEqual(home.stats, full.stats);
	const expected: Record<string, number> = {};
	for (const mistake of full.mistakes) {
		if (mistake.question.pausedAt !== undefined || mistake.resolvedAt !== undefined) continue;
		const topic = full.topics.find(item => item.id === mistake.question.topicId);
		assert.ok(topic, `错题 ${mistake.question.id} 的知识点应在可见范围`);
		expected[topic.courseId] = (expected[topic.courseId] ?? 0) + 1;
	}
	assert.deepEqual(home.openErrorsByCourse, expected);
	return { full, review, home };
}

test("真实 SQLite 生命周期：新题重错只重开本题，原题重错重新打开，重启与三投影一致", t => {
	const harness = ledgerHarness(t);
	let store = harness.store();
	const t0 = Date.parse("2027-01-01T00:00:00Z");
	const courseId = run(store, {
		action: "import", pack: coursePack("生命周期课程", ["原题甲", "变式乙", "复习丙"]),
	}, t0).courseId!;
	const topicId = store.topics(courseId)[0]!.id;
	const [qA, qB, qC] = store.questions(courseId).map(question => store.question(question.id)!);
	assert.ok(qA && qB && qC);

	assert.equal(answer(store, qA, t0, false).correct, false);
	const correctAAt = t0 + DAY_MS + 1000;
	assert.equal(answer(store, qA, correctAAt).assistance, "none");
	const variantAt = correctAAt + 1000;
	assert.equal(answer(store, qB, variantAt).kind, "variant");
	const masteredAt = variantAt + 7 * DAY_MS;
	const mastery = answer(store, qC, masteredAt);
	assert.equal(mastery.kind, "review");
	assert.equal(mastery.assistance, "none");
	assert.equal(store.topic(topicId)!.stage, "mastered");
	assert.deepEqual(store.firstMasteries(), [{ topicId, at: masteredAt }]);

	const options = { timeZone: "UTC", minutes: 10 };
	let view = projections(store, { ...options, now: masteredAt });
	assert.equal(view.full.stats.openErrors, 0);
	assert.equal(view.full.stats.masteredToday, 1);
	assert.equal(view.full.stats.masteredWeek, 1);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, masteredAt);

	// 重启后掌握与解决时间保持不变。
	store = harness.reopen();
	view = projections(store, { ...options, now: masteredAt });
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, masteredAt);
	assert.deepEqual(store.firstMasteries(), [{ topicId, at: masteredAt }]);

	// 新题 B 次日答错：A 保留原解决时间，只有 B 重新打开。
	const wrongBAt = masteredAt + DAY_MS + 1000;
	assert.equal(answer(store, qB, wrongBAt, false).correct, false);
	assert.notEqual(store.topic(topicId)!.stage, "mastered");
	view = projections(store, { ...options, now: wrongBAt });
	assert.equal(view.full.stats.openErrors, 1);
	assert.equal(view.home.openErrorsByCourse[courseId], 1);
	assert.equal(view.full.stats.masteredToday, 0);
	assert.equal(view.full.stats.masteredWeek, 1);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, masteredAt);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qB.id)!.resolvedAt, undefined);

	// 归档只隐藏投影，不抹去历史解决时间与错题数；在学范围不泄漏归档统计。
	run(store, { action: "archive", courseId, archived: true }, wrongBAt + 1000);
	const archived = projections(store, { ...options, now: wrongBAt + 2000, scope: "archived" });
	assert.equal(archived.full.stats.openErrors, 1);
	assert.equal(archived.home.openErrorsByCourse[courseId], 1);
	assert.equal(archived.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, masteredAt);
	assert.equal(archived.full.mistakes.find(mistake => mistake.question.id === qB.id)!.resolvedAt, undefined);
	assert.ok(archived.review.questions.some(question => question.id === qA.id));
	const activeWhileArchived = projections(store, { ...options, now: wrongBAt + 2000 });
	assert.equal(activeWhileArchived.full.stats.openErrors, 0);
	assert.deepEqual(activeWhileArchived.home.openErrorsByCourse, {});
	assert.equal(activeWhileArchived.full.mistakes.length, 0);
	const allScopes = projections(store, { ...options, now: wrongBAt + 2000, scope: "all" });
	assert.equal(allScopes.full.stats.openErrors, 1);
	assert.equal(allScopes.home.openErrorsByCourse[courseId], 1);
	run(store, { action: "archive", courseId, archived: false }, wrongBAt + 3000);

	// 重新掌握：B 取本次首次稳定掌握时间，A 仍保留历史首次解决时间，首次掌握计数仍按最初那次。
	const correctBAt = wrongBAt + DAY_MS + 1000;
	assert.equal(answer(store, qB, correctBAt).assistance, "none");
	const variant2At = correctBAt + 1000;
	assert.equal(answer(store, qA, variant2At).kind, "variant");
	const mastered2At = variant2At + 7 * DAY_MS;
	assert.equal(answer(store, qC, mastered2At).kind, "review");
	assert.equal(store.topic(topicId)!.stage, "mastered");
	view = projections(store, { ...options, now: mastered2At });
	assert.equal(view.full.stats.openErrors, 0);
	assert.equal(view.full.stats.masteredToday, 0);
	assert.equal(view.full.stats.masteredWeek, 0);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, masteredAt);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qB.id)!.resolvedAt, mastered2At);
	assert.deepEqual(store.firstMasteries(), [{ topicId, at: masteredAt }]);

	// 原题 A 再次答错：A 重新打开，已解决的 B 不受影响。
	const wrongAAAt = mastered2At + 1000;
	assert.equal(answer(store, qA, wrongAAAt, false).correct, false);
	view = projections(store, { ...options, now: wrongAAAt });
	assert.equal(view.full.stats.openErrors, 1);
	assert.equal(view.home.openErrorsByCourse[courseId], 1);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, undefined);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qB.id)!.resolvedAt, mastered2At);

	// A 再次稳定掌握：取 A 最近一次答错后的首次掌握时间，B 仍保留上一次解决时间。
	const correctA2At = wrongAAAt + DAY_MS + 1000;
	assert.equal(answer(store, qA, correctA2At).assistance, "none");
	const variant3At = correctA2At + 1000;
	assert.equal(answer(store, qB, variant3At).kind, "variant");
	const mastered3At = variant3At + 7 * DAY_MS;
	assert.equal(answer(store, qC, mastered3At).kind, "review");
	assert.equal(store.topic(topicId)!.stage, "mastered");
	view = projections(store, { ...options, now: mastered3At });
	assert.equal(view.full.stats.openErrors, 0);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, mastered3At);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qB.id)!.resolvedAt, mastered2At);
	assert.deepEqual(store.firstMasteries(), [{ topicId, at: masteredAt }]);
	assert.equal(view.full.stats.masteredWeek, 0);
});

test("同毫秒按 at,rowid 稳定排序：掌握后的同毫秒错题不误重开旧题，错后的同毫秒掌握仍能解决", t => {
	const harness = ledgerHarness(t);
	const store = harness.store();
	const t0 = Date.parse("2027-02-01T00:00:00Z");
	const courseId = run(store, {
		action: "import", pack: coursePack("同毫秒课程", ["原题甲", "变式乙", "复习丙"]),
	}, t0).courseId!;
	const [qA, qB, qC] = store.questions(courseId).map(question => store.question(question.id)!);
	assert.ok(qA && qB && qC);
	assert.equal(answer(store, qA, t0, false).correct, false);
	const correctAAt = t0 + DAY_MS + 1000;
	answer(store, qA, correctAAt);
	const variantAt = correctAAt + 1000;
	answer(store, qB, variantAt);
	const masteredAt = variantAt + 7 * DAY_MS;
	// 先在同一毫秒写入掌握事件，再写入 B 的答错；B 的 rowid 更晚，不能被更早的掌握事件解决。
	answer(store, qC, masteredAt);
	assert.equal(answer(store, qB, masteredAt, false).correct, false);
	const view = projections(store, { now: masteredAt, timeZone: "UTC", minutes: 10 });
	assert.equal(view.full.stats.openErrors, 1);
	assert.equal(view.home.openErrorsByCourse[courseId], 1);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, masteredAt);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qB.id)!.resolvedAt, undefined);

	// 同一毫秒内，答错之后的掌握 rowid 仍可解决该错题；更晚的答错不会被更早的掌握解决。
	const second = ledgerHarness(t);
	const secondStore = second.store();
	const at = Date.parse("2027-02-10T00:00:00Z");
	const secondCourseId = run(secondStore, {
		action: "import", pack: coursePack("同毫秒顺序课程", ["错题一", "掌握二", "错题三"]),
	}, at).courseId!;
	const [q1, q2, q3] = secondStore.questions(secondCourseId).map(question => secondStore.question(question.id)!);
	assert.ok(q1 && q2 && q3);
	const attempt = (question: typeof q1, correct: boolean, id: string): GradedAttempt => ({
		id, at, questionId: question.id, topicId: question.topicId,
		choice: correct ? question.answer : wrongChoice(question), answer: question.answer,
		correct, assistance: "none", kind: "practice", explanation: "同毫秒解析",
	});
	const seeded = [
		{ question: q1, correct: false, mastered: false, id: "same-ms-wrong-before" },
		{ question: q2, correct: true, mastered: true, id: "same-ms-mastery" },
		{ question: q3, correct: false, mastered: false, id: "same-ms-wrong-after" },
	];
	secondStore.transaction(() => {
		for (const item of seeded) {
			secondStore.saveClosedSession({ id: item.id, questionId: item.question.id, assistance: "none", started: at });
			secondStore.submit(attempt(item.question, item.correct, item.id), item.mastered);
		}
	});
	const ordered = projections(secondStore, { now: at, timeZone: "UTC", minutes: 10 });
	assert.equal(ordered.full.stats.openErrors, 1);
	assert.equal(ordered.home.openErrorsByCourse[secondCourseId], 1);
	assert.equal(ordered.full.mistakes.find(mistake => mistake.question.id === q1.id)!.resolvedAt, at);
	assert.equal(ordered.full.mistakes.find(mistake => mistake.question.id === q3.id)!.resolvedAt, undefined);
});

test("暂停/恢复与归档：暂停历史可见但不参与统计，别题通过不假解决暂停题，恢复按有效证据重算", t => {
	const harness = ledgerHarness(t);
	let store = harness.store();
	const t0 = Date.parse("2027-03-01T00:00:00Z");
	const courseId = run(store, {
		action: "import", pack: coursePack("暂停恢复课程", ["暂停错题", "独立一", "变式二", "复习三"]),
	}, t0).courseId!;
	const topicId = store.topics(courseId)[0]!.id;
	const [qA, qB, qC, qD] = store.questions(courseId).map(question => store.question(question.id)!);
	assert.ok(qA && qB && qC && qD);
	assert.equal(answer(store, qA, t0, false).correct, false);
	const pausedAt = t0 + 1000;
	run(store, { action: "pause-question", questionId: qA.id, paused: true }, pausedAt);
	assert.equal(store.topic(topicId)!.stage, "new");
	const independentBAt = pausedAt + 1000;
	assert.equal(answer(store, qB, independentBAt).assistance, "none");
	const variantCAt = independentBAt + 1000;
	assert.equal(answer(store, qC, variantCAt).kind, "variant");
	const masteredAt = variantCAt + 7 * DAY_MS;
	assert.equal(answer(store, qD, masteredAt).kind, "review");
	assert.equal(store.topic(topicId)!.stage, "mastered");
	assert.deepEqual(store.firstMasteries(), [{ topicId, at: masteredAt }]);

	const options = { timeZone: "UTC", minutes: 10 };
	let view = projections(store, { ...options, now: masteredAt });
	assert.equal(view.full.stats.openErrors, 0);
	assert.equal(view.full.questions.find(question => question.id === qA.id)!.pausedAt, pausedAt);
	assert.equal(view.review.questions.find(question => question.id === qA.id)!.pausedAt, pausedAt);
	const pausedMistake = view.full.mistakes.find(mistake => mistake.question.id === qA.id)!;
	assert.equal(pausedMistake.question.pausedAt, pausedAt);
	assert.equal(pausedMistake.resolvedAt, undefined, "暂停题不能仅因别题稳定掌握被假解决");
	assert.equal(view.full.plan.some(task => task.questionId === qA.id), false);

	// 重启后暂停状态、历史与统计口径保持一致。
	store = harness.reopen();
	view = projections(store, { ...options, now: masteredAt });
	const restartedMistake = view.full.mistakes.find(mistake => mistake.question.id === qA.id)!;
	assert.equal(restartedMistake.question.pausedAt, pausedAt);
	assert.equal(restartedMistake.resolvedAt, undefined);
	assert.equal(view.full.stats.openErrors, 0);
	assert.deepEqual(store.firstMasteries(), [{ topicId, at: masteredAt }]);

	// 恢复后原错题重新参与有效证据，之前的掌握结论因未订正错题被重算撤回。
	const resumedAt = masteredAt + 1000;
	run(store, { action: "pause-question", questionId: qA.id, paused: false }, resumedAt);
	assert.notEqual(store.topic(topicId)!.stage, "mastered");
	assert.equal(store.topic(topicId)!.activeErrors, 1);
	assert.deepEqual(store.firstMasteries(), []);
	view = projections(store, { ...options, now: resumedAt + 1000 });
	assert.equal(view.full.stats.openErrors, 1);
	assert.equal(view.home.openErrorsByCourse[courseId], 1);
	assert.equal(view.full.stats.masteredWeek, 0);
	assert.equal(view.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, undefined);
	assert.equal(view.full.questions.find(question => question.id === qA.id)!.pausedAt, undefined);

	// 归档后历史错题仍在归档投影可见，在学投影不泄漏统计。
	run(store, { action: "archive", courseId, archived: true }, resumedAt + 2000);
	const archived = projections(store, { ...options, now: resumedAt + 3000, scope: "archived" });
	assert.equal(archived.full.stats.openErrors, 1);
	assert.equal(archived.home.openErrorsByCourse[courseId], 1);
	assert.equal(archived.full.mistakes.find(mistake => mistake.question.id === qA.id)!.resolvedAt, undefined);
	const active = projections(store, { ...options, now: resumedAt + 3000 });
	assert.equal(active.full.stats.openErrors, 0);
	assert.deepEqual(active.home.openErrorsByCourse, {});
	assert.equal(active.full.mistakes.length, 0);
});
