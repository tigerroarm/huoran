import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "huoran-archive-"));
const previousData = process.env.LH_DATA_DIR;
process.env.LH_DATA_DIR = join(root, "data");
process.env.LH_IGNORE_ENV_KEYS = "1";
after(() => {
	if (previousData === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = previousData;
	rmSync(root, { recursive: true, force: true });
});

const { DAY_MS } = await import("../src/core/study-stats.ts");
const { LearningLedger } = await import("../src/store/learning.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");
const { homeLearningSnapshot, learningSnapshot } = await import("../src/server/learning-snapshot.ts");
const { exportCourse } = await import("../src/server/learning-courses.ts");
const { learningGet, learningPackGet, learningPost } = await import("../src/server/learning-http.ts");
const { LearningError } = await import("../src/server/learning-session.ts");
const { apiRequestRefusal } = await import("../src/server/desktop-access.ts");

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

function setup(t: { after(fn: () => void): void }) {
	const store = new LearningLedger(":memory:");
	t.after(() => store.close());
	let now = start;
	const run = (command: Parameters<typeof runLocalCommand>[1], at = now) => store.transaction(() => runLocalCommand(store, command, at));
	return { store, run, getNow: () => now, setNow: (value: number) => { now = value; } };
}

function answer(store: InstanceType<typeof LearningLedger>, run: ReturnType<typeof setup>["run"], questionId: string, choice: number, at: number) {
	const sessionId = run({ action: "start", questionId }, at).sessionId!;
	return run({ action: "answer", sessionId, choice }, at).attempt!;
}

test("归档只隐藏指定课程，保留同名知识点隔离、原记录与显式导出，恢复后原样返回", t => {
	const { store, run } = setup(t);
	const a = run({ action: "import", pack: coursePack("归档课程", [{ title: "同名知识点", prompts: ["A题一", "A题二"] }]) }).courseId!;
	const b = run({ action: "import", pack: coursePack("在学课程", [{ title: "同名知识点", prompts: ["B题一", "B题二"] }]) }).courseId!;
	const aTopic = store.topics(a)[0]!;
	const bTopic = store.topics(b)[0]!;
	assert.equal(aTopic.title, bTopic.title);
	const aQuestions = store.questions(a);
	const bQuestions = store.questions(b);
	const aQuestion = store.question(aQuestions[0]!.id)!;
	const bQuestion = store.question(bQuestions[0]!.id)!;
	answer(store, run, aQuestion.id, (aQuestion.answer + 1) % aQuestion.options.length, start);
	answer(store, run, bQuestion.id, (bQuestion.answer + 1) % bQuestion.options.length, start);
	const exam = run({ action: "exam-start", courseId: a }).exam!;
	run({ action: "exam-save", examId: exam.id, questionId: aQuestions[1]!.id, choice: 0 }, start);

	const archivedAt = start + 1000;
	assert.deepEqual(run({ action: "archive", courseId: a, archived: true }, archivedAt), { courseId: a });
	assert.equal(store.course(a)!.archivedAt, archivedAt);
	assert.deepEqual(run({ action: "archive", courseId: a, archived: true }, archivedAt + 5000), { courseId: a });
	assert.equal(store.course(a)!.archivedAt, archivedAt, "重复归档保留原时间");
	run({ action: "update", courseId: a, title: "归档课程改名", goal: "继续保留", minutes: 20 }, archivedAt + 6000);
	assert.equal(store.course(a)!.archivedAt, archivedAt, "更新课程不清除归档时间");
	const beforeExport = exportCourse(store, a);

	const now = archivedAt + 7000;
	const options = { now, timeZone: "Asia/Shanghai", minutes: 10 };
	const active = learningSnapshot(store, options);
	const activeHome = homeLearningSnapshot(store, options);
	assert.deepEqual(active.courses.map(course => course.id), [b]);
	assert.deepEqual(active.topics.map(topic => topic.id), [bTopic.id]);
	assert.ok(active.questions.every(question => question.topicId === bTopic.id));
	assert.ok(active.mistakes.every(mistake => mistake.question.topicId === bTopic.id));
	assert.ok(active.plan.length > 0 && active.plan.every(task => task.topicId === bTopic.id));
	assert.deepEqual(activeHome.courses.map(course => course.id), [b]);
	assert.deepEqual(activeHome.topics.map(topic => topic.id), [bTopic.id]);
	assert.deepEqual(Object.keys(activeHome.openErrorsByCourse), [b]);
	assert.ok(activeHome.plan.every(task => task.topicId === bTopic.id));

	const archived = learningSnapshot(store, { ...options, scope: "archived" });
	const archivedHome = homeLearningSnapshot(store, { ...options, scope: "archived" });
	assert.deepEqual(archived.courses.map(course => course.id), [a]);
	assert.deepEqual(archived.topics.map(topic => topic.id), [aTopic.id]);
	assert.ok(archived.questions.every(question => question.topicId === aTopic.id));
	assert.ok(archived.mistakes.every(mistake => mistake.question.topicId === aTopic.id));
	assert.deepEqual(archived.plan, []);
	assert.deepEqual(archivedHome.courses.map(course => course.id), [a]);
	assert.deepEqual(archivedHome.plan, []);
	assert.deepEqual(Object.keys(archivedHome.openErrorsByCourse), [a]);

	const all = learningSnapshot(store, { ...options, scope: "all" });
	assert.deepEqual(new Set(all.courses.map(course => course.id)), new Set([a, b]));
	assert.deepEqual(new Set(all.topics.map(topic => topic.id)), new Set([aTopic.id, bTopic.id]));
	assert.equal(all.questions.length, aQuestions.length + bQuestions.length);
	assert.ok(all.mistakes.some(mistake => mistake.question.topicId === aTopic.id));
	assert.ok(all.mistakes.some(mistake => mistake.question.topicId === bTopic.id));
	assert.ok(all.plan.length > 0 && all.plan.every(task => task.topicId === bTopic.id), "scope=all 也不为归档课程排任务");

	const hidden = learningSnapshot(store, { ...options, courseId: a });
	assert.deepEqual([hidden.courses.length, hidden.topics.length, hidden.questions.length, hidden.mistakes.length, hidden.plan.length], [0, 0, 0, 0, 0]);
	const hiddenHome = homeLearningSnapshot(store, { ...options, courseId: a });
	assert.deepEqual([hiddenHome.courses.length, hiddenHome.topics.length, hiddenHome.plan.length], [0, 0, 0]);
	assert.equal(learningSnapshot(store, { ...options, courseId: a, scope: "archived" }).courses[0]!.id, a);
	assert.equal(learningSnapshot(store, { ...options, courseId: a, scope: "all" }).courses[0]!.id, a);

	assert.deepEqual(exportCourse(store, a), beforeExport, "归档不改变原课包导出");
	assert.equal(beforeExport.title, "归档课程改名");
	assert.equal(store.questions(a).length, aQuestions.length);
	assert.equal(store.attempts(aTopic.id).length, 1);
	assert.equal(store.activeExam(a)!.id, exam.id);
	assert.deepEqual(run({ action: "exam-get", examId: exam.id }).exam, run({ action: "exam-start", courseId: a }).exam, "未交试卷归档后仍可恢复");

	assert.deepEqual(run({ action: "archive", courseId: a, archived: false }, now), { courseId: a });
	assert.equal("archivedAt" in store.course(a)!, false);
	assert.deepEqual(run({ action: "archive", courseId: a, archived: false }, now + 1000), { courseId: a });
	const restored = learningSnapshot(store, { ...options, now: now + 1000 });
	assert.deepEqual(new Set(restored.courses.map(course => course.id)), new Set([a, b]));
	assert.equal(restored.courses.find(course => course.id === a)!.title, "归档课程改名");
	assert.equal(learningSnapshot(store, { ...options, now: now + 1000, scope: "archived" }).courses.length, 0);
	assert.deepEqual(exportCourse(store, a), beforeExport);
	assert.deepEqual(run({ action: "exam-get", examId: exam.id }).exam, run({ action: "exam-start", courseId: a }).exam);

	assert.throws(
		() => run({ action: "archive", courseId: "missing", archived: true }),
		(error: unknown) => error instanceof LearningError && error.status === 404,
	);
});

test("归档全部后学习证据与历史统计不消失，scope 投影和恢复保持原样", t => {
	const { store, run } = setup(t);
	const courseId = run({ action: "import", pack: coursePack("统计课程", [
		{ title: "掌握主题", prompts: ["掌握一", "掌握二", "掌握三"] },
		{ title: "订正主题", prompts: ["订正题"] },
	]) }).courseId!;
	const topics = store.topics(courseId);
	const [masterTopic, correctTopic] = topics;
	const masterQuestions = store.questions(courseId).filter(question => question.topicId === masterTopic!.id).map(question => store.question(question.id)!);
	const correctQuestion = store.questions(courseId).filter(question => question.topicId === correctTopic!.id).map(question => store.question(question.id)!)[0]!;
	const wrong = (question: { answer: number; options: string[] }) => (question.answer + 1) % question.options.length;

	const day0 = start;
	const day1 = day0 + DAY_MS;
	const day8 = day1 + 7 * DAY_MS;
	answer(store, run, masterQuestions[0]!.id, wrong(masterQuestions[0]!), day0);
	answer(store, run, correctQuestion.id, wrong(correctQuestion), day0);
	answer(store, run, masterQuestions[0]!.id, masterQuestions[0]!.answer, day1);
	answer(store, run, masterQuestions[2]!.id, masterQuestions[2]!.answer, day1);
	answer(store, run, masterQuestions[1]!.id, masterQuestions[1]!.answer, day8);
	answer(store, run, correctQuestion.id, correctQuestion.answer, day8);

	const options = { now: day8, timeZone: "Asia/Shanghai", minutes: 10 };
	const before = learningSnapshot(store, options);
	assert.equal(before.stats.masteredToday, 1);
	assert.equal(before.stats.masteredWeek, 1);
	assert.equal(before.stats.correctedToday, 1);
	assert.equal(before.stats.delayedCorrect, 1);
	assert.equal(before.stats.delayedTotal, 1);
	const historicalStats = ({ masteredToday, masteredWeek, correctedToday, delayedCorrect, delayedTotal }: typeof before.stats) =>
		({ masteredToday, masteredWeek, correctedToday, delayedCorrect, delayedTotal });
	const beforeHistorical = historicalStats(before.stats);
	const beforeTopics = store.topics(courseId);
	const beforeQuestions = store.questions(courseId);
	const beforeAttempts = store.attempts();
	const beforeCourse = store.course(courseId)!;
	const beforeExport = exportCourse(store, courseId);

	run({ action: "archive", courseId, archived: true }, day8);
	const after = learningSnapshot(store, options);
	const afterHome = homeLearningSnapshot(store, options);
	assert.deepEqual([after.courses.length, after.topics.length, after.questions.length, after.mistakes.length, after.plan.length], [0, 0, 0, 0, 0]);
	assert.deepEqual(historicalStats(after.stats), beforeHistorical, "全部归档不抹掉今日/本周掌握与订正及历史活动统计");
	assert.equal(after.stats.openErrors, 0);
	assert.deepEqual(afterHome.stats, after.stats);
	assert.deepEqual([afterHome.courses.length, afterHome.topics.length, afterHome.plan.length], [0, 0, 0]);
	assert.deepEqual(afterHome.openErrorsByCourse, {});

	const archived = learningSnapshot(store, { ...options, scope: "archived" });
	assert.deepEqual(archived.courses.map(course => course.id), [courseId]);
	assert.equal(archived.topics.length, 2);
	assert.equal(archived.questions.length, 4);
	assert.deepEqual(archived.plan, []);
	assert.deepEqual(historicalStats(archived.stats), beforeHistorical);

	const all = learningSnapshot(store, { ...options, scope: "all" });
	assert.deepEqual(all.courses.map(course => course.id), [courseId]);
	assert.equal(all.topics.length, 2);
	assert.equal(all.questions.length, 4);
	assert.deepEqual(all.plan, []);
	assert.deepEqual(historicalStats(all.stats), beforeHistorical);

	assert.deepEqual(store.topics(courseId), beforeTopics);
	assert.deepEqual(store.questions(courseId), beforeQuestions);
	assert.deepEqual(store.attempts(), beforeAttempts);
	assert.deepEqual(store.course(courseId), { ...beforeCourse, archivedAt: day8 });
	assert.deepEqual(exportCourse(store, courseId), beforeExport);

	run({ action: "archive", courseId, archived: false }, day8);
	assert.equal("archivedAt" in store.course(courseId)!, false);
	const restored = learningSnapshot(store, options);
	assert.deepEqual(restored, before);
	assert.equal(learningSnapshot(store, { ...options, scope: "archived" }).courses.length, 0);
});

test("归档接口校验命令与 scope，公开示范路由保持原有拦截", async () => {
	const post = (body: unknown) => learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
	}));
	const get = (query = "") => learningGet(new Request(`http://localhost/api/huoran/learning${query}`));

	const created = await post({ action: "create", course: { title: "接口课程", topics: ["接口主题"], minutes: 25 } });
	assert.equal(created.status, 200);
	const { courseId } = await created.json() as { courseId: string };
	assert.equal((await post({ action: "archive", courseId, archived: true })).status, 200);

	const archived = await get("?scope=archived");
	assert.equal(archived.status, 200);
	const archivedBody = await archived.json() as { courses: Array<{ id: string; archivedAt?: number }> };
	assert.equal(archivedBody.courses.find(course => course.id === courseId)?.archivedAt !== undefined, true);
	const activeBody = await (await get()).json() as { courses: Array<{ id: string }> };
	assert.equal(activeBody.courses.some(course => course.id === courseId), false);
	const hiddenBody = await (await get(`?courseId=${courseId}`)).json() as { courses: Array<{ id: string }> };
	assert.equal(hiddenBody.courses.length, 0);
	const allBody = await (await get("?scope=all")).json() as { courses: Array<{ id: string }> };
	assert.equal(allBody.courses.some(course => course.id === courseId), true);
	assert.equal((await get("?scope=unknown")).status, 400);

	for (const body of [
		{ action: "archive", courseId, archived: "yes" },
		{ action: "archive", courseId, archived: true, extra: true },
		{ action: "archive", courseId: "", archived: true },
		{ action: "delete", courseId },
	]) assert.equal((await post(body)).status, 400);
	const missing = await post({ action: "archive", courseId: "missing", archived: true });
	assert.equal(missing.status, 404);
	assert.match(((await missing.json()) as { error: string }).error, /找不到这门课程/);

	const pack = learningPackGet(new Request(`http://localhost/api/huoran/learning/pack?courseId=${courseId}`));
	assert.equal(pack.status, 200);
	assert.equal((await pack.json() as { title: string }).title, "接口课程");

	assert.equal((await post({ action: "archive", courseId, archived: false })).status, 200);
	for (const env of [{ VERCEL: "1" }, { LH_PUBLIC_DEMO: "1" }]) {
		for (const method of ["GET", "POST"]) {
			const request = new Request("http://localhost/api/huoran/learning?scope=archived", { method });
			assert.match(apiRequestRefusal(request, env)!, /公开示范课/);
		}
	}
});
