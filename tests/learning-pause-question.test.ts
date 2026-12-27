import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import type { LearningCommand } from "../src/core/learning.ts";

const root = mkdtempSync(join(tmpdir(), "huoran-pause-question-"));
const dataDir = join(root, "data");
const envKeys = ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "LH_IGNORE_ENV_KEYS", "OPENAI_API_KEY", "VERCEL", "VERCEL_ENV"] as const;
const previousEnv = new Map<string, string | undefined>();
for (const key of envKeys) previousEnv.set(key, process.env[key]);
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
process.env.OPENAI_API_KEY = "offline-pause-test-key";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
	throw new Error("Unexpected network in pause question tests");
};

after(() => {
	globalThis.fetch = originalFetch;
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(root, { recursive: true, force: true });
});

const { DAY_MS } = await import("../src/core/study-stats.ts");
const { planExamAgenda } = await import("../src/core/exam-agenda.ts");
const { subscribe } = await import("../src/core/events.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { runLocalCommand, runLearningCommand, recordEmbeddedQuiz } = await import("../src/server/learning-service.ts");
const { homeLearningSnapshot, learningSnapshot, reviewLearningSnapshot } = await import("../src/server/learning-snapshot.ts");
const { addPracticeQuestion, exportCourse } = await import("../src/server/learning-courses.ts");
const { learningPost } = await import("../src/server/learning-http.ts");
const { getHelp, LearningError, startPractice, submitPractice } = await import("../src/server/learning-session.ts");
const { writeSettings } = await import("../src/store/settings.ts");

const T0 = Date.parse("2026-12-25T23:30:00.000Z");
type LocalCommand = Exclude<LearningCommand, { action: "generate" }>;

function coursePack(title: string, topics: Array<{ title: string; prompts: string[] }>) {
	return {
		version: 1,
		title,
		topics: topics.map((topic) => ({
			title: topic.title,
			questions: topic.prompts.map((prompt, index) => {
				const answer = index % 3;
				return {
					prompt,
					options: ["甲", "乙", "丙"],
					answer,
					explanation: `${prompt}的解析`,
					hint: `${prompt}的提示`,
					errors: ["甲", "乙", "丙"].map((label, option) => option === answer ? "" : `${prompt}的${label}误区`),
				};
			}),
		})),
	};
}

function withStore(t: { after(fn: () => void): void }) {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	const run = (command: LocalCommand, at: number) => store.transaction(() => runLocalCommand(store, command, at));
	return { store, run };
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

function wrongChoice(question: { answer: number; options: string[] }) {
	return (question.answer + 1) % question.options.length;
}

test("暂停/恢复命令幂等保留首次时间、只通知真实变化且未答过题不影响知识点", t => {
	const { store, run } = withStore(t);
	const events: string[] = [];
	const off = subscribe((event) => { if (event.type === "learning-changed") events.push(event.type); });
	t.after(off);

	const courseId = run({ action: "import", pack: coursePack("暂停命令课程", [
		{ title: "暂停主题", prompts: ["未答题一"] },
	]) }, T0).courseId!;
	const topicBefore = store.topic(store.topics(courseId)[0]!.id)!;
	const question = store.questions(courseId)[0]!;
	assert.equal("pausedAt" in store.question(question.id)!, false);
	assert.equal(events.length, 1);

	const paused = run({ action: "pause-question", questionId: question.id, paused: true }, T0 + 1000);
	assert.deepEqual(paused, { questionId: question.id, paused: true });
	assert.equal(store.question(question.id)!.pausedAt, T0 + 1000);
	assert.equal(store.pausedQuestionIds().has(question.id), true);
	assert.equal(store.pausedQuestions().get(question.id), T0 + 1000);
	assert.equal(events.length, 2);
	assert.deepEqual(store.topic(topicBefore.id), topicBefore, "未答过题的暂停不重写知识点");
	assert.equal(store.questions(courseId)[0]!.pausedAt, T0 + 1000);
	assert.equal(store.questionsForTopics([topicBefore.id])[0]!.pausedAt, T0 + 1000);

	assert.deepEqual(run({ action: "pause-question", questionId: question.id, paused: true }, T0 + 2000), paused);
	assert.equal(store.question(question.id)!.pausedAt, T0 + 1000, "重复暂停保留首次时间");
	assert.equal(events.length, 2, "幂等暂停不重复通知");

	assert.deepEqual(run({ action: "pause-question", questionId: question.id, paused: false }, T0 + 3000), {
		questionId: question.id,
		paused: false,
	});
	assert.equal("pausedAt" in store.question(question.id)!, false);
	assert.equal(store.pausedQuestions().size, 0);
	assert.equal(events.length, 3);
	assert.deepEqual(store.topic(topicBefore.id), topicBefore, "未答过题的恢复不改动知识点");
	assert.deepEqual(run({ action: "pause-question", questionId: question.id, paused: false }, T0 + 4000), {
		questionId: question.id,
		paused: false,
	});
	assert.equal(events.length, 3);
	assert.throws(
		() => run({ action: "pause-question", questionId: "missing", paused: true }, T0 + 5000),
		(error: unknown) => error instanceof LearningError && error.status === 404,
	);
	assert.ok(events.every((type) => type === "learning-changed"));
});

test("旧档案只在未作答的开始理解状态沿用看懂时间，不能将答错的时间当作看懂", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: coursePack("旧数据", [
		{ title: "读过讲解", prompts: ["第一道题"] },
		{ title: "只答错过", prompts: ["第二道题"] },
	]) }, T0).courseId!;
	const [first, other] = store.topics(courseId);
	store.saveTopic({ ...first!, stage: "exploring", lastAt: T0, reason: "旧版看懂标记" });
	for (const q of store.questions(courseId)) {
		const sessionId = run({ action: "start", questionId: q.id }, T0 + 10).sessionId!;
		run({ action: "answer", sessionId, choice: wrongChoice(q) }, T0 + 20);
		run({ action: "pause-question", questionId: q.id, paused: true }, T0 + 30);
	}
	assert.equal(store.topic(first!.id)!.stage, "exploring");
	assert.equal(store.topic(first!.id)!.understoodAt, T0);
	assert.equal(store.topic(other!.id)!.stage, "new");
	assert.equal(store.topic(other!.id)!.understoodAt, undefined);
});

for (const path of ["practice", "exam"] as const) {
	test(path + " 暂停全部已答题时保留学生看懂讲解的记录，不能升级为掌握", t => {
		const { store, run } = withStore(t);
		const courseId = run({ action: "import", pack: coursePack("算术", [
			{ title: "口算", prompts: ["第一题", "第二题"] },
		]) }, T0).courseId!;
		const [q, other] = store.questions(courseId);
		const { id: questionId, topicId, answer: choice } = q!;
		run({ action: "understood", topicId }, T0 + 1);
		const before = store.topic(topicId)!;
		assert.equal(before.stage, "exploring");
		const pause = (paused: boolean, at: number) => run({ action: "pause-question", questionId, paused }, at);
		if (path === "exam") {
			const examId = run({ action: "exam-start", courseId }, T0 + 2).exam!.id;
			run({ action: "exam-save", examId, questionId, choice }, T0 + 3);
			pause(true, T0 + 4);
			run({ action: "exam-submit", examId }, T0 + 5);
		} else {
			const sessionId = run({ action: "start", questionId }, T0 + 2).sessionId!;
			run({ action: "answer", sessionId, choice }, T0 + 3);
			pause(true, T0 + 4);
		}
		assert.deepEqual(store.topic(topicId), before);
		const { plan, stats } = homeLearningSnapshot(store, { now: T0 + 6 });
		assert.equal(plan[0]?.kind, "check");
		assert.equal(plan[0]?.questionId, other!.id);
		assert.equal(stats.masteredWeek, 0);
		assert.equal(store.schedule(topicId), undefined);
		pause(false, T0 + 7);
		assert.equal(store.topic(topicId)?.stage, "independent");
		pause(true, T0 + 8);
		assert.deepEqual(store.topic(topicId), before);
		assert.equal(store.attempts().length, 1);
	});
}

test("全部暂停的知识点不占今日或考前预算，部分暂停和从未出题的知识点仍能安排", t => {
	const { store, run } = withStore(t);
	const pack = coursePack("可用时间", [
		{ title: "暂缓核对", prompts: ["需核对的题"] },
		{ title: "有可用题", prompts: ["需核对的另一题", "能练的题"] },
		{ title: "还没出题", prompts: [] },
	]);
	const courseId = run({ action: "import", pack }, T0).courseId!;
	const [first, second, available] = store.questions(courseId);
	for (const q of [first!, second!]) run({ action: "pause-question", questionId: q.id, paused: true }, T0);
	const options = { courseId, minutes: 10, timeZone: "UTC", now: T0 };
	const home = homeLearningSnapshot(store, options);
	assert.deepEqual(home.plan.map(task => [task.questionId, task.minutes]), [[available!.id, 10]]);
	assert.deepEqual(reviewLearningSnapshot(store, options).plan, home.plan);
	assert.deepEqual(learningSnapshot(store, options).plan, home.plan);
	assert.deepEqual(homeLearningSnapshot(store, { ...options, courseId: undefined }).plan, home.plan);
	const agenda = planExamAgenda({ ...options, course: { ...store.course(courseId)!, examDate: "2026-12-29" },
		topics: store.topics(courseId), questions: store.questionIndex(courseId), attempts: [],
		fullyPausedTopicIds: store.fullyPausedTopicIds(courseId) });
	assert.deepEqual(agenda.days.flatMap(day => day.items.map(item => item.title)), ["有可用题", "还没出题"]);
	assert.deepEqual(agenda.unplaced.map(item => item.topicId), [first!.topicId]);
	assert.match(agenda.unplaced[0]!.reason, /暂停/);
	run({ action: "pause-question", questionId: first!.id, paused: false }, T0 + 1);
	assert.deepEqual(homeLearningSnapshot(store, options).plan.map(task => task.questionId), [first!.id]);
});

test("八天旧错题暂停后退出排课/错题/统计与 FSRS，恢复按真实原时间重放且不新增证据", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: coursePack("旧错题课程", [
		{ title: "旧错题主题", prompts: ["八天旧错题"] },
	]) }, T0).courseId!;
	const question = store.questions(courseId).map((item) => store.question(item.id)!)[0]!;
	const sessionId = run({ action: "start", questionId: question.id }, T0).sessionId!;
	const attempt = run({
		action: "answer", sessionId, choice: wrongChoice(question), reasoning: "八天前的原始思路",
	}, T0).attempt!;
	assert.equal(attempt.correct, false);
	const topicBefore = store.topic(question.topicId)!;
	assert.equal(topicBefore.activeErrors, 1);
	assert.ok(topicBefore.dueAt !== undefined);
	assert.equal(store.schedule(topicBefore.id) !== undefined, true);

	const pauseAt = T0 + 8 * DAY_MS;
	const activity = store.activitySince(T0);
	assert.deepEqual(activity, [T0]);
	const snapshotBefore = learningSnapshot(store, { now: pauseAt - 1, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(snapshotBefore.stats.openErrors, 1);
	assert.equal(snapshotBefore.plan.some((task) => task.questionId === question.id && task.kind === "repair"), true);

	const paused = run({ action: "pause-question", questionId: question.id, paused: true }, pauseAt);
	assert.deepEqual(paused, { questionId: question.id, paused: true });
	assert.deepEqual(store.activitySince(T0), activity, "暂停不能抹去真实答题日");
	assert.deepEqual(store.activitySince(pauseAt), [], "点击暂停不计为学习活动");
	const resetTopic = store.topic(question.topicId)!;
	assert.equal(resetTopic.stage, "new");
	assert.equal(resetTopic.attempts, 0);
	assert.equal(resetTopic.independentCorrect, 0);
	assert.equal(resetTopic.activeErrors, 0);
	assert.equal("dueAt" in resetTopic, false);
	assert.equal("lastAt" in resetTopic, false);
	assert.equal("transferAt" in resetTopic, false);
	assert.equal("masteredAt" in resetTopic, false);
	assert.match(resetTopic.reason, /还没有作答记录/);
	assert.equal(store.schedule(resetTopic.id), undefined, "0 证据清空旧 FSRS 排期");
	assert.deepEqual(store.firstMasteries(), []);

	const full = learningSnapshot(store, { now: pauseAt, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(full.stats.openErrors, 0);
	assert.equal(full.stats.due, 0);
	assert.equal(full.plan.some((task) => task.questionId === question.id), false);
	const pausedSnapshot = full.questions.find((item) => item.id === question.id)!;
	assert.equal(pausedSnapshot.pausedAt, pauseAt);
	assert.equal(pausedSnapshot.prompt, question.prompt);
	const mistake = full.mistakes.find((item) => item.question.id === question.id)!;
	assert.equal(mistake.question.pausedAt, pauseAt);
	assert.equal(mistake.attempt.reasoning, "八天前的原始思路");
	assert.equal(mistake.history.length, 1);
	assert.equal(store.attempts(topicBefore.id).length, 1, "原始判分与思路保留");
	assert.deepEqual(store.attempts(topicBefore.id), [attempt]);

	const review = reviewLearningSnapshot(store, { now: pauseAt, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(review.questions.find((item) => item.id === question.id)?.pausedAt, pauseAt);
	const home = homeLearningSnapshot(store, { now: pauseAt, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(home.stats.openErrors, 0);
	assert.equal(home.plan.some((task) => task.questionId === question.id), false);

	const resumeAt = pauseAt + 5000;
	assert.deepEqual(run({ action: "pause-question", questionId: question.id, paused: false }, resumeAt), {
		questionId: question.id,
		paused: false,
	});
	assert.deepEqual(store.topic(topicBefore.id), topicBefore, "恢复按原时间重放回完全相同的知识点状态");
	assert.deepEqual(store.activitySince(T0), activity, "恢复不产生新的学习活动");
	assert.equal(store.schedule(topicBefore.id) !== undefined, true);
	assert.equal(store.attempts(topicBefore.id).length, 1, "恢复不伪造或新增作答证据");
	assert.equal(store.question(question.id)!.pausedAt, undefined);
	const restored = learningSnapshot(store, { now: resumeAt, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(restored.stats.openErrors, 1);
	assert.equal(restored.plan.find((task) => task.questionId === question.id)?.kind, "repair");
});

test("暂停一题后其它题继续作答仍按有效证据推进，恢复时合并真实历史", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: coursePack("隔离课程", [
		{ title: "隔离主题", prompts: ["隔离题一", "隔离题二"] },
	]) }, T0).courseId!;
	const [q1, q2] = store.questions(courseId).map((item) => store.question(item.id)!);
	assert.ok(q1 && q2);
	const wrongSession = run({ action: "start", questionId: q1.id }, T0).sessionId!;
	run({ action: "answer", sessionId: wrongSession, choice: wrongChoice(q1), reasoning: "暂停前的错题" }, T0);
	run({ action: "pause-question", questionId: q1.id, paused: true }, T0 + 1000);
	assert.equal(store.topic(q1.topicId)!.stage, "new");

	// 暂停期间照常练习同知识点其它题，不能把暂停错题重新算回掌握/错题/排期。
	const q2Session = run({ action: "start", questionId: q2.id }, T0 + 2000).sessionId!;
	const q2Attempt = run({ action: "answer", sessionId: q2Session, choice: q2.answer, reasoning: "暂停期间新证据" }, T0 + 2000).attempt!;
	const afterQ2 = store.topic(q1.topicId)!;
	assert.equal(afterQ2.stage, "independent");
	assert.equal(afterQ2.attempts, 1);
	assert.equal(afterQ2.independentCorrect, 1);
	assert.equal(afterQ2.activeErrors, 0);
	const snapshot = learningSnapshot(store, { now: T0 + 3000, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(snapshot.stats.openErrors, 0);
	assert.equal(snapshot.questions.find((question) => question.id === q1.id)?.pausedAt, T0 + 1000);
	assert.equal(snapshot.mistakes.find((mistake) => mistake.question.id === q1.id)?.attempt.reasoning, "暂停前的错题");

	// 恢复后把暂停前的真实错题和暂停期间的新作答按原时间一起重放。
	run({ action: "pause-question", questionId: q1.id, paused: false }, T0 + 4000);
	const restored = store.topic(q1.topicId)!;
	assert.equal(restored.attempts, 2);
	assert.equal(restored.stage, "independent");
	assert.equal(restored.independentCorrect, 1);
	assert.equal(restored.activeErrors, 1);
	const attempts = store.attempts(q1.topicId);
	assert.deepEqual(attempts.map((attempt) => [attempt.questionId, attempt.at]), [
		[q1.id, T0],
		[q2.id, T0 + 2000],
	]);
	assert.equal(attempts.find((attempt) => attempt.questionId === q2.id)?.reasoning, "暂停期间新证据");
	assert.equal(q2Attempt.correct, true);
});

test("多题同毫秒考试批次暂停：先去掉暂停题证据，全部暂停零证据，恢复后原样重建掌握与首次达成", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: coursePack("同毫秒批次课程", [
		{ title: "批次主题", prompts: ["批次题一", "批次题二"] },
	]) }, T0).courseId!;
	const [q1, q2] = store.questions(courseId).map((item) => store.question(item.id)!);
	assert.ok(q1 && q2);
	const topicId = q1.topicId;
	const answer = (question: typeof q1, at: number) => {
		const sessionId = run({ action: "start", questionId: question.id }, at).sessionId!;
		return run({ action: "answer", sessionId, choice: question.answer, reasoning: `思路 ${question.prompt}` }, at).attempt!;
	};
	answer(q1, T0);
	answer(q2, T0 + 1000);
	const exam = run({ action: "exam-start", courseId }, T0 + 1000).exam!;
	const lockedAt = T0 + 1000 + 7 * DAY_MS;
	run({ action: "exam-save", examId: exam.id, questionId: q1.id, choice: q1.answer, reasoning: "同毫秒锁定一" }, lockedAt);
	run({ action: "exam-save", examId: exam.id, questionId: q2.id, choice: q2.answer, reasoning: "同毫秒锁定二" }, lockedAt);
	const submitted = run({ action: "exam-submit", examId: exam.id }, lockedAt + 1000).exam!;
	assert.equal(submitted.attempts?.length, 2);
	const topicBefore = store.topic(topicId)!;
	assert.equal(topicBefore.stage, "mastered");
	assert.equal(topicBefore.masteredAt, lockedAt);
	assert.equal(store.attempts(topicId).length, 4);
	assert.deepEqual(store.firstMasteries(), [{ topicId, at: lockedAt }]);
	const attemptsBefore = structuredClone(store.attempts(topicId));

	// 暂停一题后，同批次里的另一题仍按同一锁定时间参与重放，但不再有首次掌握。
	run({ action: "pause-question", questionId: q1.id, paused: true }, lockedAt + 10 * DAY_MS);
	const withoutQ1 = store.topic(topicId)!;
	assert.notEqual(withoutQ1.stage, "mastered");
	assert.equal(withoutQ1.masteredAt, undefined);
	assert.deepEqual(store.firstMasteries(), []);
	const pausedAttempts = store.attempts(topicId);
	assert.equal(pausedAttempts.length, 4, "暂停不清除原始作答");
	assert.equal(pausedAttempts.filter((attempt) => attempt.questionId === q1.id).every((attempt) => attempt.reasoning?.startsWith("思路") || attempt.reasoning?.startsWith("同毫秒")), true);

	// 再暂停另一题：零有效证据，清空排期与派生状态。
	run({ action: "pause-question", questionId: q2.id, paused: true }, lockedAt + 10 * DAY_MS + 1);
	const emptyTopic = store.topic(topicId)!;
	assert.equal(emptyTopic.stage, "new");
	assert.equal(emptyTopic.attempts, 0);
	assert.equal("dueAt" in emptyTopic, false);
	assert.equal(store.schedule(topicId), undefined);
	assert.equal(store.attempts(topicId).length, 4);
	assert.equal(store.firstMasteries().length, 0);

	run({ action: "pause-question", questionId: q1.id, paused: false }, lockedAt + 10 * DAY_MS + 2);
	assert.equal(store.topic(topicId)!.stage, "independent");
	assert.equal(store.topic(topicId)!.attempts, 2);
	run({ action: "pause-question", questionId: q2.id, paused: false }, lockedAt + 10 * DAY_MS + 3);
	assert.deepEqual(store.topic(topicId), topicBefore, "全部恢复后按原时序重建同一状态");
	assert.deepEqual(store.firstMasteries(), [{ topicId, at: lockedAt }]);
	assert.equal(store.attempts(topicId).length, 4);
	assert.deepEqual(store.attempts(topicId).map(({ id, at, questionId, kind }) => ({ id, at, questionId, kind })),
		attemptsBefore.map(({ id, at, questionId, kind }) => ({ id, at, questionId, kind })), "恢复不新增证据，只重建派生类别");
});

test("已有未交卷试卷始终可锁定提交恢复，暂停题判卷但不参与证据，恢复按锁定时间重放", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: coursePack("已有试卷课程", [
		{ title: "已卷主题", prompts: ["已卷题一", "已卷题二"] },
	]) }, T0).courseId!;
	const [q1, q2] = store.questions(courseId).map((item) => store.question(item.id)!);
	assert.ok(q1 && q2);
	const exam = run({ action: "exam-start", courseId }, T0).exam!;
	assert.deepEqual(exam.questionIds, [q1.id, q2.id]);

	run({ action: "pause-question", questionId: q1.id, paused: true }, T0 + 500);
	assert.deepEqual(run({ action: "exam-start", courseId }, T0 + 600).exam, exam, "暂停后未交卷仍恢复原冻结卷序");
	const lockedAt = T0 + 1000;
	run({ action: "exam-save", examId: exam.id, questionId: q1.id, choice: q1.answer }, lockedAt);
	run({ action: "exam-save", examId: exam.id, questionId: q2.id, choice: wrongChoice(q2) }, lockedAt + 1);
	const submitted = run({ action: "exam-submit", examId: exam.id }, T0 + 10_000).exam!;
	assert.equal(submitted.attempts?.length, 2, "暂停题照常判卷并出现在报告");
	const pausedAttempt = submitted.attempts!.find((attempt) => attempt.questionId === q1.id)!;
	assert.equal(pausedAttempt.correct, true);
	assert.equal(pausedAttempt.at, lockedAt);
	assert.equal(pausedAttempt.id.length > 0, true);
	assert.deepEqual(run({ action: "exam-get", examId: exam.id }, T0 + 20_000).exam, submitted);
	assert.deepEqual(run({ action: "exam-submit", examId: exam.id }, T0 + 30_000).exam, submitted, "已提交幂等重放仍可读");
	assert.equal(store.attempts(q1.topicId).length, 2, "原始判卷记录保留");

	const topicWhilePaused = store.topic(q1.topicId)!;
	assert.equal(topicWhilePaused.stage, "exploring", "暂停题作答不参与掌握证据");
	assert.equal(topicWhilePaused.activeErrors, 1);
	assert.equal(topicWhilePaused.independentCorrect, 0);
	const indexWhilePaused = store.attemptIndex(courseId);
	assert.deepEqual(indexWhilePaused.map((attempt) => attempt.questionId), [q2.id]);

	run({ action: "pause-question", questionId: q1.id, paused: false }, T0 + 40_000);
	const restored = store.topic(q1.topicId)!;
	assert.equal(restored.attempts, 2);
	assert.equal(restored.activeErrors, 1);
	assert.equal(restored.independentCorrect, 1);
	assert.equal(restored.stage, "guided");
	const q1Attempt = store.attempts(q1.topicId).find((attempt) => attempt.questionId === q1.id)!;
	assert.equal(q1Attempt.at, lockedAt, "恢复使用真实锁定时间而非恢复时间");
	assert.equal(store.firstMasteries().length, 0);
});

test("新开卷排除暂停题、刷新只追加未暂停题，全部暂停时给出可懂提示", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: coursePack("刷新暂停课程", [
		{ title: "刷新主题", prompts: ["刷新题一", "刷新题二"] },
	]) }, T0).courseId!;
	const [q1, q2] = store.questions(courseId).map((item) => store.question(item.id)!);
	assert.ok(q1 && q2);
	run({ action: "pause-question", questionId: q1.id, paused: true }, T0 + 100);
	const exam = run({ action: "exam-start", courseId }, T0 + 200).exam!;
	assert.deepEqual(exam.questionIds, [q2.id]);
	const topic = store.topic(q2.topicId)!;
	const added = store.transaction(() => addPracticeQuestion(store, topic.id, {
		prompt: "后加未暂停题", options: ["甲", "乙", "丙"], answer: 2,
		explanation: "后加解析", hint: "后加提示",
	}, "generated"));
	const pausedAdded = store.transaction(() => addPracticeQuestion(store, topic.id, {
		prompt: "后加暂停题", options: ["甲", "乙", "丙"], answer: 1,
		explanation: "暂停解析", hint: "暂停提示",
	}, "generated"));
	run({ action: "pause-question", questionId: pausedAdded.id, paused: true }, T0 + 300);
	const refreshed = run({ action: "exam-refresh", examId: exam.id }, T0 + 400).exam!;
	assert.deepEqual(refreshed.questionIds, [q2.id, added.id], "只追加未暂停的新题");
	assert.equal(store.attempts().length, 0);

	const allPausedCourse = run({ action: "import", pack: coursePack("全暂停课程", [
		{ title: "全暂停主题", prompts: ["唯一暂停题"] },
	]) }, T0 + 500).courseId!;
	const only = store.questions(allPausedCourse)[0]!;
	run({ action: "pause-question", questionId: only.id, paused: true }, T0 + 600);
	assert.throws(
		() => run({ action: "exam-start", courseId: allPausedCourse }, T0 + 700),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /暂停/.test(error.message),
	);
	assert.equal(store.activeExam(allPausedCourse), undefined);

	// 冻结卷面里的题后来被暂停时，刷新仍保留原冻结顺序，不删除旧题。
	run({ action: "pause-question", questionId: q2.id, paused: true }, T0 + 800);
	const replayed = run({ action: "exam-refresh", examId: exam.id }, T0 + 900).exam!;
	assert.deepEqual(replayed.questionIds, [q2.id, added.id]);
});

test("暂停题封禁 start/遗留练习/embedded 新提交与提示，但已提交幂等重放仍可读", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: coursePack("禁止练习课程", [
		{ title: "禁止主题", prompts: ["禁止题一", "禁止题二", "禁止题三"] },
	]) }, T0).courseId!;
	const [q1, q2, q3] = store.questions(courseId).map((item) => store.question(item.id)!);
	assert.ok(q1 && q2 && q3);

	const openSession = run({ action: "start", questionId: q1.id }, T0).sessionId!;
	run({ action: "pause-question", questionId: q1.id, paused: true }, T0 + 1);
	assert.throws(
		() => run({ action: "start", questionId: q1.id }, T0 + 2),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /暂停/.test(error.message),
	);
	for (const command of [
		{ action: "answer" as const, sessionId: openSession, choice: q1.answer },
		{ action: "hint" as const, sessionId: openSession },
		{ action: "solution" as const, sessionId: openSession },
		{ action: "reference" as const, sessionId: openSession },
	]) {
		assert.throws(
			() => run(command, T0 + 3),
			(error: unknown) => error instanceof LearningError && error.status === 409,
			JSON.stringify(command),
		);
	}
	assert.throws(
		() => store.transaction(() => startPractice(store, store.question(q1.id)!, T0 + 4)),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);
	assert.throws(
		() => store.transaction(() => getHelp(store, store.session(openSession)!, store.question(q1.id)!, "solution", T0 + 4)),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);
	assert.throws(
		() => store.transaction(() => submitPractice(store, store.session(openSession)!, store.question(q1.id)!, { choice: q1.answer }, T0 + 4)),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);

	const correctSession = run({ action: "start", questionId: q2.id }, T0).sessionId!;
	const existing = run({ action: "answer", sessionId: correctSession, choice: q2.answer, reasoning: "原思路" }, T0).attempt!;
	run({ action: "pause-question", questionId: q2.id, paused: true }, T0 + 5);
	assert.deepEqual(run({ action: "answer", sessionId: correctSession, choice: q2.answer, reasoning: "原思路" }, T0 + 6).attempt, existing);
	assert.throws(
		() => run({ action: "answer", sessionId: correctSession, choice: wrongChoice(q2), reasoning: "新思路" }, T0 + 7),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);
	assert.throws(
		() => run({ action: "hint", sessionId: correctSession }, T0 + 7),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);

	const quizExisting = {
		stableId: "quiz_pause_existing", source: "chat" as const, sourceId: "pause-chat",
		courseTitle: "内嵌课程", topicTitle: "内嵌主题",
		question: { prompt: "内嵌已提交题", options: ["甲", "乙", "丙"], answer: 1, explanation: "内嵌解析", hint: "内嵌提示" },
	};
	const savedQuiz = store.transaction(() => recordEmbeddedQuiz(store, quizExisting, quizExisting.question.answer, "内嵌思路", T0));
	assert.ok("attempt" in savedQuiz);
	run({ action: "pause-question", questionId: quizExisting.stableId, paused: true }, T0 + 10);
	const replayQuiz = store.transaction(() => recordEmbeddedQuiz(store, quizExisting, quizExisting.question.answer, "内嵌思路", T0 + 11));
	assert.deepEqual(replayQuiz && "attempt" in replayQuiz ? replayQuiz.attempt : undefined, savedQuiz.attempt);
	const conflictQuiz = store.transaction(() => recordEmbeddedQuiz(store, quizExisting, wrongChoice(quizExisting.question), undefined, T0 + 12));
	assert.deepEqual(conflictQuiz, { conflict: true, questionId: quizExisting.stableId });
	assert.throws(
		() => store.transaction(() => recordEmbeddedQuiz(store, quizExisting, null, undefined, T0 + 13)),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);

	const quizNew = {
		stableId: "quiz_pause_new", source: "handbook" as const, sourceId: "pause-handbook",
		courseTitle: "内嵌新课程", topicTitle: "内嵌新主题",
		question: { prompt: "内嵌未答题", options: ["甲", "乙", "丙"], answer: 2, explanation: "新解析", hint: "新提示" },
	};
	store.transaction(() => recordEmbeddedQuiz(store, quizNew, null, undefined, T0));
	run({ action: "pause-question", questionId: quizNew.stableId, paused: true }, T0 + 14);
	for (const choice of [null, quizNew.question.answer]) {
		assert.throws(
			() => store.transaction(() => recordEmbeddedQuiz(store, quizNew, choice, undefined, T0 + 15)),
			(error: unknown) => error instanceof LearningError && error.status === 409,
		);
	}
	assert.equal(store.question(q3.id)!.pausedAt, undefined, "不影响其它题");
});

test("暂停保留查看证据与归档状态，快照隔离统计/计划且课程包导出跳过暂停题", t => {
	const { store, run } = withStore(t);
	const courseId = run({ action: "import", pack: coursePack("导出暂停课程", [
		{ title: "导出主题", prompts: ["隐藏暂停题", "保留共享题"] },
	]) }, T0).courseId!;
	const [pausedQuestion, activeQuestion] = store.questions(courseId).map((item) => store.question(item.id)!);
	assert.ok(pausedQuestion && activeQuestion);
	const sessionId = run({ action: "start", questionId: pausedQuestion.id }, T0).sessionId!;
	run({ action: "answer", sessionId, choice: wrongChoice(pausedQuestion), reasoning: "保留的解题思路" }, T0 + 1000).attempt!;
	const viewedAt = T0 + 2 * 60 * 60_000;
	assert.deepEqual(run({ action: "view-mistake", questionId: pausedQuestion.id, section: "solution" }, viewedAt), { viewed: true });
	const pauseAt = T0 + 3 * 60 * 60_000;
	run({ action: "pause-question", questionId: pausedQuestion.id, paused: true }, pauseAt);
	assert.deepEqual(store.recentQuestionView(pausedQuestion.id, pauseAt + 1000, DAY_MS), { assistance: "solution", at: viewedAt });
	assert.equal(store.recentQuestionViews(pauseAt + 1000, DAY_MS).get(pausedQuestion.id)?.assistance, "solution");

	const options = { now: pauseAt + 2000, timeZone: "Asia/Shanghai", minutes: 10 };
	const full = learningSnapshot(store, options);
	const review = reviewLearningSnapshot(store, options);
	const home = homeLearningSnapshot(store, options);
	assert.equal(full.questions.find((item) => item.id === pausedQuestion.id)?.pausedAt, pauseAt);
	assert.equal(review.questions.find((item) => item.id === pausedQuestion.id)?.pausedAt, pauseAt);
	assert.equal(full.mistakes.find((item) => item.question.id === pausedQuestion.id)?.question.pausedAt, pauseAt);
	assert.equal(full.stats.openErrors, 0);
	assert.equal(home.stats.openErrors, 0);
	assert.equal(review.stats.openErrors, 0);
	assert.equal(full.plan.some((task) => task.questionId === pausedQuestion.id), false);
	assert.equal(review.plan.some((task) => task.questionId === pausedQuestion.id), false);
	assert.equal(home.plan.some((task) => task.questionId === pausedQuestion.id), false);

	// 首页/复习精简投影不得读取完整作答或题目正文集合。
	const originalQuestions = store.questions;
	const originalCourseAttempts = store.courseAttempts;
	const originalAttempts = store.attempts;
	store.questions = () => { throw new Error("精简投影不得读取完整题目集合"); };
	store.courseAttempts = () => { throw new Error("精简投影不得读取完整作答"); };
	store.attempts = () => { throw new Error("精简投影不得读取完整作答"); };
	try {
		assert.deepEqual(reviewLearningSnapshot(store, options), review);
		assert.deepEqual(homeLearningSnapshot(store, options), home);
	} finally {
		store.questions = originalQuestions;
		store.courseAttempts = originalCourseAttempts;
		store.attempts = originalAttempts;
	}

	const exported = exportCourse(store, courseId);
	const exportedPrompts = exported.topics.flatMap((topic) => topic.questions.map((item) => item.prompt));
	assert.deepEqual(exportedPrompts, [activeQuestion.prompt], "导出跳过暂停题");
	assert.equal(JSON.stringify(exported).includes(pausedQuestion.prompt), false);
	const reimportedId = run({ action: "import", pack: exported }, pauseAt + 3000).courseId!;
	assert.deepEqual(store.questions(reimportedId).map((item) => item.prompt), [activeQuestion.prompt]);

	// 归档不改变暂停状态、原题、历史与导出过滤。
	run({ action: "archive", courseId, archived: true }, pauseAt + 4000);
	assert.equal(store.question(pausedQuestion.id)!.pausedAt, pauseAt);
	const archived = learningSnapshot(store, { ...options, scope: "archived" });
	assert.equal(archived.questions.find((item) => item.id === pausedQuestion.id)?.pausedAt, pauseAt);
	assert.equal(archived.mistakes.find((item) => item.question.id === pausedQuestion.id)?.attempt.reasoning, "保留的解题思路");
	assert.deepEqual(exportCourse(store, courseId), exported);
	assert.throws(
		() => run({ action: "start", questionId: pausedQuestion.id }, pauseAt + 5000),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);
	run({ action: "archive", courseId, archived: false }, pauseAt + 6000);
	assert.equal(store.question(pausedQuestion.id)!.pausedAt, pauseAt);

	// 恢复后原查看证据仍在 24h 窗口内按真实时间生效。
	const resumeAt = pauseAt + 7000;
	run({ action: "pause-question", questionId: pausedQuestion.id, paused: false }, resumeAt);
	const reusedSession = run({ action: "start", questionId: pausedQuestion.id }, resumeAt + 1000).sessionId!;
	const resumedAttempt = run({ action: "answer", sessionId: reusedSession, choice: pausedQuestion.answer }, resumeAt + 1000).attempt!;
	assert.equal(resumedAttempt.assistance, "solution", "暂停不抹掉真实查看证据");
});

test("多窗口共享暂停状态，内置课程继续学习与导出合同保持可用", t => {
	rmSync(dataDir, { recursive: true, force: true });
	const file = join(dataDir, "huoran", "learning.sqlite");
	const first = new LearningLedger(file);
	const second = new LearningLedger(file);
	t.after(() => {
		try { first.close(); } catch { /* 已关闭 */ }
		try { second.close(); } catch { /* 已关闭 */ }
	});
	const courseId = first.transaction(() => runLocalCommand(first, { action: "import", pack: "calculus" }, T0)).courseId!;
	const paused = first.questions(courseId)[0]!;
	const runFirst = (command: LocalCommand, at: number) => first.transaction(() => runLocalCommand(first, command, at));
	const runSecond = (command: LocalCommand, at: number) => second.transaction(() => runLocalCommand(second, command, at));
	runFirst({ action: "pause-question", questionId: paused.id, paused: true }, T0 + 100);
	assert.equal(second.question(paused.id)!.pausedAt, T0 + 100, "另一连接立即看到暂停");
	assert.equal(second.questionIndex(courseId).some((question) => question.id === paused.id), false);
	assert.equal(second.attemptIndex(courseId).some((attempt) => attempt.questionId === paused.id), false);
	assert.throws(
		() => runSecond({ action: "start", questionId: paused.id }, T0 + 200),
		(error: unknown) => error instanceof LearningError && error.status === 409,
	);
	const review = reviewLearningSnapshot(second, { now: T0 + 300, timeZone: "Asia/Shanghai", minutes: 10 });
	assert.equal(review.questions.find((question) => question.id === paused.id)?.pausedAt, T0 + 100);
	assert.deepEqual(runSecond({ action: "continue-course", pack: "calculus" }, T0 + 400), { courseId, courseState: "active" });
	assert.equal(second.courses().length, 1, "暂停题不影响内置课程识别");
	const exported = exportCourse(second, courseId);
	const prompts = exported.topics.flatMap((topic) => topic.questions.map((question) => question.prompt));
	assert.equal(prompts.length, 11, "导出的内置课程跳过暂停题");
	assert.equal(prompts.includes(paused.prompt), false);
	const reimported = runSecond({ action: "import", pack: exported }, T0 + 500).courseId!;
	assert.equal(second.questions(reimported).length, 11);
	runSecond({ action: "pause-question", questionId: paused.id, paused: false }, T0 + 600);
	assert.equal(first.question(paused.id)!.pausedAt, undefined, "恢复跨窗口同步");
});

test("HTTP 严格校验暂停命令、公开示范 403 且写入事务通知一次", async () => {
	rmSync(dataDir, { recursive: true, force: true });
	const { learningGet } = await import("../src/server/learning-http.ts");
	const post = async (body: unknown) => {
		const response = await learningPost(new Request("http://localhost/api/huoran/learning", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}));
		return { status: response.status, cacheControl: response.headers.get("cache-control"), body: await response.json() as Record<string, unknown> };
	};
	const store = new LearningLedger(learningFile());
	let questionId = "";
	try {
		const run = (command: LocalCommand, at: number) => store.transaction(() => runLocalCommand(store, command, at));
		const courseId = run({ action: "import", pack: coursePack("HTTP暂停课程", [
			{ title: "HTTP主题", prompts: ["HTTP题"] },
		]) }, T0).courseId!;
		questionId = store.questions(courseId)[0]!.id;
	} finally {
		store.close();
	}
	for (const invalid of [
		{},
		{ action: "pause-question" },
		{ action: "pause-question", questionId },
		{ action: "pause-question", questionId: "", paused: true },
		{ action: "pause-question", questionId: "   ", paused: true },
		{ action: "pause-question", questionId, paused: "true" },
		{ action: "pause-question", questionId, paused: 1 },
		{ action: "pause-question", questionId, paused: true, at: T0 },
		{ action: "pause-question", questionId, paused: true, pausedAt: T0 },
	]) {
		const rejected = await post(invalid);
		assert.equal(rejected.status, 400, JSON.stringify(invalid));
		assert.equal(typeof rejected.body.error, "string");
	}
	assert.equal((await post({ action: "pause-question", questionId: "missing", paused: true })).status, 404);

	const events: string[] = [];
	const off = subscribe((event) => { if (event.type === "learning-changed") events.push(event.type); });
	try {
		const paused = await post({ action: "pause-question", questionId, paused: true });
		assert.equal(paused.status, 200);
		assert.equal(paused.cacheControl, "private, no-store");
		assert.deepEqual(paused.body, { questionId, paused: true });
		assert.equal(events.length, 1);
		const repeated = await post({ action: "pause-question", questionId, paused: true });
		assert.equal(repeated.status, 200);
		assert.deepEqual(repeated.body, { questionId, paused: true });
		assert.equal(events.length, 1);
		const resumed = await post({ action: "pause-question", questionId, paused: false });
		assert.equal(resumed.status, 200);
		assert.deepEqual(resumed.body, { questionId, paused: false });
		assert.equal(events.length, 2);
		const repeatedResume = await post({ action: "pause-question", questionId, paused: false });
		assert.equal(repeatedResume.status, 200);
		assert.equal(events.length, 2);
		const view = learningGet(new Request("http://localhost/api/huoran/learning?timeZone=Asia%2FShanghai&minutes=10"));
		assert.equal(view.status, 200);
	} finally {
		off();
	}

	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const denied = await post({ action: "pause-question", questionId, paused: true });
		assert.equal(denied.status, 403);
		assert.match(String(denied.body.error), /公开示范/);
		const inspected = new LearningLedger(learningFile(), { readOnly: true });
		try { assert.equal(inspected.pausedQuestions().size, 0); } finally { inspected.close(); }
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
	}
});

test("生成变式：暂停原题在模型请求前拒绝，等待期间被暂停也拒绝保存且释放锁", async () => {
	rmSync(dataDir, { recursive: true, force: true });
	writeSettings({
		version: 1,
		models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" }, thinkingLevel: "minimal" } },
	});
	const run = (command: LearningCommand) => runLearningCommand(command, new AbortController().signal);
	const imported = await run({
		action: "import",
		pack: coursePack("生成暂停课程", [{ title: "生成暂停主题", prompts: ["生成原题一", "生成原题二"] }]),
	});
	const courseId = imported.courseId!;
	const fileStore = new LearningLedger(learningFile());
	let q1 = "";
	let q2 = "";
	let topicId = "";
	try {
		const questions = fileStore.questions(courseId);
		q1 = questions[0]!.id;
		q2 = questions[1]!.id;
		topicId = questions[0]!.topicId;
	} finally { fileStore.close(); }

	const modelJson = (prompt: string) => JSON.stringify({
		prompt,
		options: ["选项甲", "选项乙", "选项丙"],
		answer: 1,
		explanation: "生成解析",
		hint: "生成提示",
		errors: ["误区甲", "", "误区丙"],
	});
	const fakeModelResponse = (prompt: string): Response => {
		const json = modelJson(prompt);
		const item = {
			type: "message", id: "msg_pause", role: "assistant", status: "completed",
			content: [{ type: "output_text", text: json, annotations: [] }],
		};
		const events = [
			{ type: "response.created", response: { id: "resp_pause", status: "in_progress" } },
			{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
			{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: json },
			{ type: "response.output_item.done", output_index: 0, item },
			{
				type: "response.completed",
				response: { id: "resp_pause", status: "completed", output: [item], usage: { input_tokens: 4, output_tokens: 4, total_tokens: 8 } },
			},
		];
		return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
			headers: { "content-type": "text/event-stream" },
		});
	};

	await run({ action: "pause-question", questionId: q1, paused: true });
	let fetchCalls = 0;
	globalThis.fetch = async () => {
		fetchCalls++;
		throw new Error("暂停题不应触发模型请求");
	};
	await assert.rejects(
		run({ action: "generate", topicId, variantOf: q1 }),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /暂停/.test(error.message),
	);
	assert.equal(fetchCalls, 0);

	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let started!: () => void;
	const startedPromise = new Promise<void>((resolve) => { started = resolve; });
	globalThis.fetch = async (input, init) => {
		fetchCalls++;
		await new Request(input, init).text();
		started();
		await gate;
		return fakeModelResponse("等待期间被暂停后不应保存的新题");
	};
	const pending = run({ action: "generate", topicId, variantOf: q2 });
	await startedPromise;
	await run({ action: "pause-question", questionId: q2, paused: true });
	release();
	await assert.rejects(
		pending,
		(error: unknown) => error instanceof LearningError && error.status === 409 && /暂停/.test(error.message),
	);
	assert.equal(fetchCalls, 1);
	const verify = new LearningLedger(learningFile());
	try {
		assert.equal(verify.questions(courseId).length, 2, "等待期间被暂停的变式不得入库");
		assert.equal(verify.questions(courseId).some((question) => question.prompt.includes("不应保存")), false);
	} finally { verify.close(); }

	// 恢复后生成锁已释放，可以正常保存另一道变式。
	await run({ action: "pause-question", questionId: q2, paused: false });
	globalThis.fetch = async (input, init) => {
		fetchCalls++;
		await new Request(input, init).text();
		return fakeModelResponse("恢复后生成的合法变式题");
	};
	const generated = await run({ action: "generate", topicId, variantOf: q2 });
	assert.ok(generated.questionId);
	const after = new LearningLedger(learningFile());
	try {
		assert.equal(after.questions(courseId).length, 3);
		assert.equal(after.question(generated.questionId!)!.prompt, "恢复后生成的合法变式题");
	} finally { after.close(); }
});

test("v5 档案原地迁移到 v7 后可暂停旧题，未知未来版本拒写且不改动文件", t => {
	const base = mkdtempSync(join(tmpdir(), "huoran-pause-migrate-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const file = join(base, "learning.sqlite");
	const old = new DatabaseSync(file);
	const course = { id: "c_v5", title: "旧版课程", goal: "", minutes: 25, createdAt: T0 };
	const topic = { id: "t_v5", courseId: course.id, title: "旧版主题", stage: "independent", attempts: 1,
		independentCorrect: 1, activeErrors: 0, reason: "旧版理由", prerequisites: [], materialRef: { id: "m1", line: 2, revision: "r1" } };
	const question = { id: "q_v5", topicId: topic.id, prompt: "旧版题", options: ["甲", "乙"], answer: 0,
		explanation: "旧版解析", source: "course", hasHint: false };
	const session = { id: "s_v5", questionId: question.id, assistance: "none", started: T0 };
	const attempt = { id: session.id, at: T0, topicId: topic.id, questionId: question.id, choice: 0, answer: 0,
		correct: true, assistance: "none", kind: "practice", explanation: "旧版解析" };
	old.exec(`
		PRAGMA foreign_keys=ON;
		CREATE TABLE courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
		CREATE TABLE topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), body TEXT NOT NULL, schedule TEXT);
		CREATE TABLE questions(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id), body TEXT NOT NULL);
		CREATE TABLE sessions(id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES questions(id), body TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE attempts(id TEXT PRIMARY KEY REFERENCES sessions(id), topic_id TEXT NOT NULL REFERENCES topics(id), question_id TEXT NOT NULL REFERENCES questions(id), at INTEGER NOT NULL, mastered INTEGER NOT NULL, body TEXT NOT NULL);
		CREATE TABLE planning_policy(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
		CREATE TABLE question_views(question_id TEXT PRIMARY KEY REFERENCES questions(id), hint_at INTEGER, solution_at INTEGER);
		PRAGMA user_version=5;
	`);
	old.prepare("INSERT INTO courses(id,body) VALUES (?,?)").run(course.id, JSON.stringify(course));
	old.prepare("INSERT INTO topics(id,course_id,body,schedule) VALUES (?,?,?,?)").run(topic.id, course.id, JSON.stringify(topic), JSON.stringify({ due: T0 + DAY_MS }));
	old.prepare("INSERT INTO questions(id,topic_id,body) VALUES (?,?,?)").run(question.id, topic.id, JSON.stringify(question));
	old.prepare("INSERT INTO sessions(id,question_id,body,closed) VALUES (?,?,?,1)").run(session.id, question.id, JSON.stringify(session));
	old.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
		.run(attempt.id, topic.id, question.id, attempt.at, 0, JSON.stringify(attempt));
	old.close();

	assert.throws(() => new LearningLedger(file, { readOnly: true }), /请先在课程页/);
	const migrated = new LearningLedger(file);
	try {
		const inspector = new DatabaseSync(file, { readOnly: true });
		try {
			assert.equal(Number(inspector.prepare("PRAGMA user_version").get()?.user_version), 7);
		} finally { inspector.close(); }
		assert.equal(migrated.course(course.id)?.title, course.title);
		assert.deepEqual(migrated.attempts(topic.id), [attempt]);
		const run = (command: LocalCommand, at: number) => migrated.transaction(() => runLocalCommand(migrated, command, at));
		assert.deepEqual(run({ action: "pause-question", questionId: question.id, paused: true }, T0 + 1000), {
			questionId: question.id, paused: true,
		});
		const reset = migrated.topic(topic.id)!;
		assert.equal(reset.stage, "new");
		assert.deepEqual(reset.materialRef, topic.materialRef, "0 证据重置保留资料字段");
		assert.equal(migrated.schedule(topic.id), undefined);
		const resetAttempts = migrated.attempts(topic.id);
		assert.equal(resetAttempts.length, 1);
		assert.equal(resetAttempts[0]!.correct, true);
		assert.equal(resetAttempts[0]!.explanation, "旧版解析");
		assert.deepEqual(run({ action: "pause-question", questionId: question.id, paused: false }, T0 + 2000), {
			questionId: question.id, paused: false,
		});
		assert.equal(migrated.topic(topic.id)!.stage, "independent");
	} finally { migrated.close(); }

	const futureFile = join(base, "future.sqlite");
	const future = new DatabaseSync(futureFile);
	future.exec("CREATE TABLE attempts(id TEXT PRIMARY KEY); PRAGMA user_version=8;");
	future.close();
	const before = readFileSync(futureFile);
	assert.throws(() => new LearningLedger(futureFile), /较新的版本/);
	assert.throws(() => new LearningLedger(futureFile, { readOnly: true }), /较新的版本.*升级豁然/);
	const after = new DatabaseSync(futureFile, { readOnly: true });
	try {
		assert.equal(Number(after.prepare("PRAGMA user_version").get()?.user_version), 8);
	} finally { after.close(); }
	assert.deepEqual(readFileSync(futureFile), before);
});

test("v6 档案原地迁移到 v7 保留暂停与原始数据并可继续操作", t => {
	const base = mkdtempSync(join(tmpdir(), "huoran-pause-migrate-v6-"));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const file = join(base, "learning.sqlite");
	const old = new DatabaseSync(file);
	const course = { id: "c_v6", title: "旧版课程", goal: "", minutes: 25, createdAt: T0 };
	const topic = { id: "t_v6", courseId: course.id, title: "旧版主题", stage: "independent", attempts: 1,
		independentCorrect: 1, activeErrors: 0, reason: "旧版理由", prerequisites: [], materialRef: { id: "m6", line: 3, revision: "r6" } };
	const question = { id: "q_v6", topicId: topic.id, prompt: "旧版题", options: ["甲", "乙"], answer: 0,
		explanation: "旧版解析", source: "course", hasHint: false };
	const session = { id: "s_v6", questionId: question.id, assistance: "none", started: T0 };
	const attempt = { id: session.id, at: T0, topicId: topic.id, questionId: question.id, choice: 0, answer: 0,
		correct: true, assistance: "none", kind: "practice", explanation: "旧版解析" };
	const schedule = { due: T0 + 3 * DAY_MS, stability: 1 };
	const pausedAt = T0 + 1000;
	old.exec(`
		PRAGMA foreign_keys=ON;
		CREATE TABLE courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
		CREATE TABLE topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), body TEXT NOT NULL, schedule TEXT);
		CREATE TABLE questions(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id), body TEXT NOT NULL);
		CREATE TABLE sessions(id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES questions(id), body TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
		CREATE TABLE attempts(id TEXT PRIMARY KEY REFERENCES sessions(id), topic_id TEXT NOT NULL REFERENCES topics(id), question_id TEXT NOT NULL REFERENCES questions(id), at INTEGER NOT NULL, mastered INTEGER NOT NULL, body TEXT NOT NULL);
		CREATE TABLE planning_policy(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
		CREATE TABLE question_views(question_id TEXT PRIMARY KEY REFERENCES questions(id), hint_at INTEGER, solution_at INTEGER);
		CREATE TABLE paused_questions(question_id TEXT PRIMARY KEY REFERENCES questions(id), paused_at INTEGER NOT NULL);
		PRAGMA user_version=6;
	`);
	old.prepare("INSERT INTO courses(id,body) VALUES (?,?)").run(course.id, JSON.stringify(course));
	old.prepare("INSERT INTO topics(id,course_id,body,schedule) VALUES (?,?,?,?)").run(topic.id, course.id, JSON.stringify(topic), JSON.stringify(schedule));
	old.prepare("INSERT INTO questions(id,topic_id,body) VALUES (?,?,?)").run(question.id, topic.id, JSON.stringify(question));
	old.prepare("INSERT INTO sessions(id,question_id,body,closed) VALUES (?,?,?,1)").run(session.id, question.id, JSON.stringify(session));
	old.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
		.run(attempt.id, topic.id, question.id, attempt.at, 0, JSON.stringify(attempt));
	old.prepare("INSERT INTO planning_policy(id,body) VALUES (1,?)").run("{}");
	old.prepare("INSERT INTO question_views(question_id,hint_at) VALUES (?,?)").run(question.id, T0 + 200);
	old.prepare("INSERT INTO paused_questions(question_id,paused_at) VALUES (?,?)").run(question.id, pausedAt);
	old.close();

	const originalTables = ["courses", "topics", "questions", "sessions", "attempts", "planning_policy", "question_views", "paused_questions"];
	const originalRows = rawTableSnapshot(file, originalTables);
	assert.throws(() => new LearningLedger(file, { readOnly: true }), /请先在课程页/);
	const migrated = new LearningLedger(file);
	try {
		assert.equal(migrated.question(question.id)?.pausedAt, pausedAt);
		assert.equal(migrated.pausedQuestionIds().has(question.id), true);
		assert.deepEqual(migrated.pausedQuestions(), new Map([[question.id, pausedAt]]));
		assert.deepEqual(migrated.attempts(topic.id), [attempt]);
		assert.deepEqual(migrated.topic(topic.id), topic);
		assert.deepEqual(migrated.schedule(topic.id), schedule);
	} finally { migrated.close(); }
	const inspector = new DatabaseSync(file, { readOnly: true });
	try {
		assert.equal(Number(inspector.prepare("PRAGMA user_version").get()?.user_version), 7);
	} finally { inspector.close(); }
	assertQuestionEvidenceSchema(file);
	assert.deepEqual(rawTableSnapshot(file, originalTables), originalRows, "v6 升级只追加索引表，旧记录必须原样保留");

	const reopened = new LearningLedger(file);
	try {
		const run = (command: LocalCommand, at: number) => reopened.transaction(() => runLocalCommand(reopened, command, at));
		assert.deepEqual(run({ action: "pause-question", questionId: question.id, paused: false }, T0 + 2000), {
			questionId: question.id, paused: false,
		});
		assert.equal(reopened.question(question.id)?.pausedAt, undefined);
		assert.equal(reopened.pausedQuestions().size, 0);
	} finally { reopened.close(); }
});
