import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { LearningCourse, LearningTopic, PracticeQuestion } from "../src/core/learning.ts";
import type { LearningCommand } from "../src/core/learning.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-learning-agenda-"));
process.env.LH_DATA_DIR = path.join(root, "data");
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

const { GET } = await import("../app/api/huoran/learning/agenda/route.ts");
const { planExamAgenda } = await import("../src/core/exam-agenda.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");
const { homeLearningSnapshot } = await import("../src/server/learning-snapshot.ts");

after(() => fs.rmSync(root, { recursive: true, force: true }));

const makeCourse = (patch: Partial<LearningCourse> = {}): LearningCourse => ({
	id: "course-1",
	title: "高数冲刺",
	goal: "考前复习",
	examDate: "2027-01-10",
	minutes: 25,
	createdAt: 0,
	...patch,
});

const makeTopic = (patch: Partial<LearningTopic>): LearningTopic => ({
	id: "topic",
	courseId: "course-1",
	title: "知识点",
	stage: "new",
	attempts: 0,
	independentCorrect: 0,
	activeErrors: 0,
	reason: "",
	prerequisites: [],
	...patch,
});

const makeQuestion = (id: string, topicId: string): PracticeQuestion => ({
	id,
	topicId,
	prompt: "题干",
	options: ["甲", "乙"],
	source: "course",
	hasHint: false,
});

test("备考日程优先安排能独立完成的任务，看过报告的题次日可正常安排", () => {
	const now = Date.parse("2027-01-04T04:00:00Z");
	const old = makeTopic({ id: "old", stage: "transfer", dueAt: now - 1 });
	const fresh = makeTopic({ id: "fresh", stage: "new" });
	const input = {
		course: makeCourse(), topics: [old, fresh], now, minutes: 5, timeZone: "Asia/Shanghai",
		questions: [makeQuestion("q1", old.id), makeQuestion("q2", fresh.id)], attempts: [],
	};
	assert.equal(planExamAgenda(input).days[0]?.items[0]?.topicId, "old");
	const agenda = planExamAgenda({ ...input, questionViews: new Map([["q1", { at: now }]]) });
	assert.equal(agenda.days[0]?.items[0]?.topicId, "fresh");
	assert.equal(agenda.days[1]?.items[0]?.topicId, "old");
	assert.doesNotMatch(agenda.days[1]?.items[0]?.reason ?? "", /看过/);
});

test("备考直接传入不含答案的学生题面，只有新内容才算变式", () => {
	const now = Date.parse("2027-01-04T04:00:00Z");
	const topic = makeTopic({ id: "product", stage: "independent", attempts: 1, independentCorrect: 1 });
	const first = { ...makeQuestion("q1", topic.id), prompt: "计算 2×3？", options: ["5", "6"] };
	const same = { ...makeQuestion("q2", topic.id), prompt: "计算　2×3?", options: ["6", "5"] };
	const different = { ...makeQuestion("q3", topic.id), prompt: "计算 3×4？", options: ["7", "12"] };
	const plan = (questions: PracticeQuestion[]) => planExamAgenda({
		course: makeCourse(), topics: [topic], now, minutes: 10, timeZone: "Asia/Shanghai", questions,
		attempts: [{ topicId: topic.id, questionId: first.id, at: now - 60_000,
			correct: true, assistance: "none", kind: "practice" }],
	}).days[0]?.items[0];
	assert.equal(plan([first, same])?.kind, "check");
	assert.equal(plan([first, same, different])?.kind, "variant");
	assert.equal(plan([first, same, different])?.questionId, different.id);
});

test("备考纯函数：今日临时预算、未来日常时长、真实到期日、前置条件与缺口都如实呈现", () => {
	const now = Date.parse("2027-01-04T04:00:00Z"); // 上海 2027-01-04 12:00
	const course = makeCourse({ examDate: "2027-01-10", minutes: 25 });
	const topics = [
		makeTopic({ id: "due-a", title: "今日到期甲", stage: "mastered", dueAt: now - 3_600_000 }),
		makeTopic({ id: "due-b", title: "今日到期乙", stage: "mastered", dueAt: now - 1_800_000 }),
		makeTopic({ id: "repair", title: "长期错题", stage: "guided", activeErrors: 1 }),
		makeTopic({ id: "variant", title: "独立变式", stage: "independent" }),
		makeTopic({ id: "future-mastered", title: "之后复习", stage: "mastered", dueAt: Date.parse("2027-01-06T00:00:00Z") }),
		// UTC 仍是 1 月 6 日，但上海已是 1 月 7 日凌晨；必须按学生当地自然日排。
		makeTopic({ id: "future-transfer", title: "延迟复习", stage: "transfer", dueAt: Date.parse("2027-01-06T16:30:00Z") }),
		makeTopic({ id: "prereq", title: "前置基础", stage: "new" }),
		makeTopic({ id: "dependent", title: "后续新课", stage: "new", prerequisites: ["prereq"] }),
		makeTopic({ id: "blocked", title: "缺前置课", stage: "new", prerequisites: ["missing"] }),
	];
	const questions = topics.filter((topic) => topic.id !== "blocked").map((topic) => makeQuestion(`q-${topic.id}`, topic.id));
	questions.push({ ...makeQuestion("q-other", "variant"), prompt: "改变条件后的新题" });
	const input = {
		course,
		topics,
		questions,
		attempts: [{ topicId: "variant", questionId: "q-variant", at: now - 60_000,
			correct: true, assistance: "none" as const, kind: "practice" as const }],
		now,
		timeZone: "Asia/Shanghai",
		minutes: 10,
	};
	const before = JSON.stringify(input);
	const agenda = planExamAgenda(input, { maxTasks: 3 });

	assert.equal(JSON.stringify(input), before, "纯函数不得改写调用方输入");
	assert.equal(agenda.courseId, course.id);
	assert.equal(agenda.today, "2027-01-04");
	assert.equal(agenda.examDate, "2027-01-10");
	assert.equal(agenda.status, "active");
	assert.equal(agenda.daysLeft, 6);
	assert.equal(agenda.dailyMinutes, 25, "dailyMinutes 保留课程日常时长");
	assert.equal(agenda.through, "2027-01-10");
	assert.equal(agenda.truncated, false);
	assert.deepEqual(agenda.days.map((day) => day.date), [
		"2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10",
	]);
	assert.equal(agenda.days[0]!.budget, 10, "今天的 budget 使用临时缩短时长");
	assert.deepEqual(agenda.days.map((day) => day.budget), [10, 25, 25, 25, 25, 25, 25]);
	assert.deepEqual(agenda.days[0]!.items.map((item) => item.topicId), ["due-a", "due-b"]);
	assert.ok(agenda.days.every((day) => day.items.reduce((sum, item) => sum + item.minutes, 0) <= day.budget));
	assert.ok(agenda.days.slice(1).every((day) => day.items.length <= 3));

	const byTopic = new Map<string, { date: string; item: typeof agenda.days[number]["items"][number] }>();
	for (const day of agenda.days) {
		for (const item of day.items) {
			assert.equal(byTopic.has(item.topicId), false, `每个知识点最多出现一次：${item.topicId}`);
			byTopic.set(item.topicId, { date: day.date, item });
		}
	}
	assert.equal(byTopic.has("due-a"), true);
	assert.equal(byTopic.has("due-b"), true);
	assert.equal(byTopic.get("repair")?.item.kind, "repair");
	assert.equal(byTopic.get("repair")?.date, "2027-01-05", "错题订正可提前安排在下一可用日");
	assert.equal(byTopic.get("variant")?.item.kind, "variant");
	assert.equal(byTopic.get("variant")?.item.questionId, "q-other");
	assert.equal(byTopic.get("prereq")?.item.kind, "learn");
	assert.equal(byTopic.get("future-mastered")?.date, "2027-01-06");
	assert.equal(byTopic.get("future-mastered")?.item.kind, "review");
	assert.equal(byTopic.get("future-transfer")?.date, "2027-01-07", "按上海当地自然日而非 UTC 日期");
	assert.equal(byTopic.get("future-transfer")?.item.kind, "review");
	const dependent = byTopic.get("dependent");
	assert.ok(dependent);
	assert.equal(dependent.item.kind, "learn");
	assert.ok(dependent.date > byTopic.get("prereq")!.date, "前置任务之后的日期才能安排新课");
	assert.deepEqual(dependent.item.conditionalOn, ["前置基础"]);
	assert.match(dependent.item.reason, /前置基础/);
	assert.doesNotMatch(dependent.item.reason, /已具备|已通过|已掌握/);

	const existingQuestionIds = new Set(questions.map((question) => question.id));
	for (const { item } of byTopic.values()) {
		if (item.questionId !== undefined) assert.equal(existingQuestionIds.has(item.questionId), true, "只能引用已有题目");
	}
	assert.deepEqual(agenda.unplaced.map((entry) => entry.topicId), ["blocked"]);
	assert.match(agenda.unplaced[0]!.reason, /缺少前置知识点/);
	assert.equal(JSON.stringify(agenda).includes("题干"), false);
});

test("短时练习提醒不顶替订正与独立检查，考后才到期的已掌握项不占考前计划", () => {
	const now = Date.parse("2027-01-04T04:00:00Z");
	const topics = [
		makeTopic({ id: "review", stage: "transfer", dueAt: now }),
		makeTopic({ id: "mistake", stage: "guided", activeErrors: 1, dueAt: now - 120_000 }),
		makeTopic({ id: "only", stage: "independent", dueAt: now - 60_000 }),
		makeTopic({ id: "stable", stage: "mastered", dueAt: Date.parse("2027-01-11T00:00:00Z") }),
	];
	const agenda = planExamAgenda({
		course: makeCourse(), topics, questions: topics.map(t => makeQuestion("q-" + t.id, t.id)),
		attempts: [{ topicId: "only", questionId: "q-only", at: now - 120_000,
			correct: true, assistance: "none", kind: "practice" }],
		now, timeZone: "Asia/Shanghai", minutes: 5,
	});
	assert.deepEqual(agenda.days[0]!.items.map(t => t.kind), ["review"]);
	assert.deepEqual(agenda.days.slice(1).flatMap(day => day.items.map(t => [t.topicId, t.kind])),
		[["mistake", "repair"], ["only", "check"]]);
	assert.deepEqual(agenda.unplaced, []);
});

test("备考纯函数：跨年、DST、31 天边界、超窗和过期目标都按当地自然日诚实处理", () => {
	// 上海此时已是 2027-01-01，展示跨年自然日与超窗截断。
	const yearNow = Date.parse("2026-12-31T23:30:00Z");
	const yearAgenda = planExamAgenda({
		course: makeCourse({ examDate: "2027-02-15", minutes: 25 }),
		topics: [
			makeTopic({ id: "far-due", title: "远期复习", stage: "mastered", dueAt: Date.parse("2027-02-10T04:00:00Z") }),
			makeTopic({ id: "new-a", title: "新课甲" }),
		],
		questions: [makeQuestion("q-a", "new-a")],
		attempts: [],
		now: yearNow,
		timeZone: "Asia/Shanghai",
		minutes: 5,
	});
	assert.equal(yearAgenda.today, "2027-01-01");
	assert.equal(yearAgenda.examDate, "2027-02-15");
	assert.equal(yearAgenda.status, "active");
	assert.equal(yearAgenda.daysLeft, 45);
	assert.equal(yearAgenda.days.length, 31);
	assert.equal(yearAgenda.days[0]!.date, "2027-01-01");
	assert.equal(yearAgenda.days.at(-1)!.date, "2027-01-31");
	assert.equal(yearAgenda.through, "2027-01-31");
	assert.equal(yearAgenda.truncated, true);
	assert.deepEqual(yearAgenda.unplaced.map((entry) => entry.topicId), ["far-due"]);
	assert.match(yearAgenda.unplaced[0]!.reason, /超出展望窗口/);

	// 正好含今天在内 31 天不标 truncated，再多一天才截断。
	const boundaryInput = {
		course: makeCourse({ examDate: "2027-02-03", minutes: 25 }), // 1/4 + 30 天
		topics: [],
		questions: [],
		attempts: [],
		now: Date.parse("2027-01-04T04:00:00Z"),
		timeZone: "Asia/Shanghai",
		minutes: 5,
	};
	const boundary = planExamAgenda(boundaryInput);
	assert.equal(boundary.days.length, 31);
	assert.equal(boundary.truncated, false);
	const truncated = planExamAgenda({ ...boundaryInput, course: makeCourse({ examDate: "2027-02-04", minutes: 25 }) });
	assert.equal(truncated.days.length, 31);
	assert.equal(truncated.truncated, true);

	// 美国夏令时切换日按当地日期排到期复习。
	const dstNow = Date.parse("2027-03-13T12:00:00Z"); // 纽约 3/13 07:00 EST
	const dstAgenda = planExamAgenda({
		course: makeCourse({ examDate: "2027-03-16", minutes: 25 }),
		topics: [makeTopic({ id: "dst-due", title: "夏令时复习", stage: "mastered", dueAt: Date.parse("2027-03-15T03:30:00Z") })],
		questions: [makeQuestion("q-dst", "dst-due")],
		attempts: [],
		now: dstNow,
		timeZone: "America/New_York",
		minutes: 5,
	});
	assert.equal(dstAgenda.today, "2027-03-13");
	assert.equal(dstAgenda.daysLeft, 3);
	assert.deepEqual(dstAgenda.days.map((day) => day.date), ["2027-03-13", "2027-03-14", "2027-03-15", "2027-03-16"]);
	const dstReview = dstAgenda.days.find((day) => day.items.some((item) => item.topicId === "dst-due"));
	// 3/15T03:30Z 在纽约是 3/14 23:30 EDT。
	assert.equal(dstReview?.date, "2027-03-14");

	const past = planExamAgenda({
		course: makeCourse({ examDate: "2027-01-02", minutes: 25 }),
		topics: [makeTopic({ id: "pending", title: "待复习" })],
		questions: [makeQuestion("q-pending", "pending")],
		attempts: [],
		now: Date.parse("2027-01-04T04:00:00Z"),
		timeZone: "Asia/Shanghai",
		minutes: 5,
	});
	assert.equal(past.status, "past");
	assert.equal(past.daysLeft, -2);
	assert.deepEqual(past.days, []);
	assert.equal(past.through, "2027-01-04");
	assert.equal(past.truncated, false);
	assert.deepEqual(past.unplaced.map((entry) => entry.topicId), ["pending"]);
	assert.match(past.unplaced[0]!.reason, /考试日期已过/);
});

test("备考纯函数：按策略收窄任务时长与数量，排不下的知识点进入 unplaced 而不是假装修完", () => {
	const now = Date.parse("2027-01-04T04:00:00Z");
	const course = makeCourse({ examDate: "2027-01-04", minutes: 5 });
	const topics = [
		makeTopic({ id: "a", title: "任务甲", stage: "new" }),
		makeTopic({ id: "b", title: "任务乙", stage: "new" }),
	];
	const agenda = planExamAgenda({
		course,
		topics,
		questions: [makeQuestion("q-a", "a"), makeQuestion("q-b", "b")],
		attempts: [],
		now,
		timeZone: "Asia/Shanghai",
		minutes: 5,
	}, { maxTasks: 1, taskMinutes: { learn: 8 } });
	assert.equal(agenda.days.length, 1);
	assert.equal(agenda.days[0]!.budget, 5);
	assert.equal(agenda.days[0]!.items.length, 1, "maxTasks 限制每天任务数");
	assert.equal(agenda.days[0]!.items[0]!.minutes, 5, "最后一项时长受当天预算收缩");
	assert.deepEqual(agenda.unplaced.map((entry) => entry.topicId), ["b"]);
	assert.match(agenda.unplaced[0]!.reason, /可用时间不足/);

	// 自定义前置阶段可把已达到 independent 的知识点仍视为未通过，依赖课只能排在其任务之后。
	const gated = planExamAgenda({
		course: makeCourse({ examDate: "2027-01-06", minutes: 25 }),
		topics: [
			makeTopic({ id: "dependent", title: "依赖课", stage: "new", prerequisites: ["base"] }),
			makeTopic({ id: "base", title: "基础课", stage: "independent" }),
		],
		questions: [makeQuestion("q-base", "base"), makeQuestion("q-dependent", "dependent")],
		attempts: [],
		now,
		timeZone: "Asia/Shanghai",
		minutes: 25,
	}, { prerequisiteStages: ["mastered"] });
	const baseDay = gated.days.find((day) => day.items.some((item) => item.topicId === "base"));
	const dependentDay = gated.days.find((day) => day.items.some((item) => item.topicId === "dependent"));
	assert.ok(baseDay && dependentDay);
	assert.ok(dependentDay.date > baseDay.date);
	const conditional = dependentDay.items.find((item) => item.topicId === "dependent")!;
	assert.deepEqual(conditional.conditionalOn, ["基础课"]);
});

function pack(title: string, topics: Array<{ title: string; prerequisites?: string[]; prompts: string[] }>) {
	return {
		version: 1,
		title,
		topics: topics.map((topic) => ({
			title: topic.title,
			...(topic.prerequisites ? { prerequisites: topic.prerequisites } : {}),
			questions: topic.prompts.map((prompt, index) => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: index % 3,
				explanation: `${prompt}的秘密解析`,
				hint: `${prompt}的秘密提示`,
			})),
		})),
	};
}

test("备考 API：校验入口、只读不污染、今天与首页快照一致且未来按策略排课", async (t) => {
	const file = learningFile();
	assert.equal(fs.existsSync(file), false, "尚未创建学习档案");

	// 公开示范必须在任何本地 IO 前拒绝，即使参数无效且数据库还不存在。
	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const demo = GET(new Request("http://localhost/api/huoran/learning/agenda?courseId=missing"));
		assert.equal(demo.status, 403);
		assert.match((await demo.json() as { error: string }).error, /公开示范/);
		assert.equal(fs.existsSync(file), false, "公开示范拒绝路径不能触发建档 IO");
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
	}

	const missing = GET(new Request("http://localhost/api/huoran/learning/agenda?courseId=missing"));
	assert.equal(missing.status, 404);
	assert.equal(fs.existsSync(file), false, "不存在的课程也不能创建新档案");

	for (const query of [
		"",
		"?courseId=",
		"?courseId=%20",
		`?courseId=${"x".repeat(257)}`,
		"?courseId=missing&minutes=0",
		"?courseId=missing&minutes=481",
		"?courseId=missing&minutes=1.5",
		"?courseId=missing&minutes=abc",
	]) {
		const response = GET(new Request(`http://localhost/api/huoran/learning/agenda${query}`));
		assert.equal(response.status, 400, query);
		const body = await response.json() as { error?: string; days?: unknown };
		assert.equal(typeof body.error, "string", query);
		assert.equal(body.days, undefined, query);
	}

	const now = Date.parse("2027-01-04T04:00:00Z");
	t.mock.method(Date, "now", () => now);
	let courseId = "";
	let archivedId = "";
	let noExamId = "";
	const run = (store: InstanceType<typeof LearningLedger>, command: Exclude<LearningCommand, { action: "generate" }>, at: number) =>
		store.transaction(() => runLocalCommand(store, command, at));

	const store = new LearningLedger(file);
	try {
		const secretReasoning = "学生秘密思路仅存服务端";
		run(store, { action: "import", pack: pack("备考高数", [
			{ title: "极限", prompts: ["秘密题干极限"] },
			{ title: "导数", prompts: ["秘密题干导数"] },
			{ title: "积分", prompts: ["秘密题干积分"] },
		]) }, now);
		courseId = store.courses().find((course) => course.title === "备考高数")!.id;
		run(store, { action: "update", courseId, title: "备考高数", goal: "考前冲刺", examDate: "2027-01-10", minutes: 30 }, now);
		archivedId = run(store, { action: "import", pack: pack("归档课", [{ title: "归档主题", prompts: ["归档题干"] }]) }, now).courseId!;
		run(store, { action: "archive", courseId: archivedId, archived: true }, now);
		noExamId = run(store, { action: "import", pack: pack("无目标课", [{ title: "无目标主题", prompts: ["无目标题干"] }]) }, now).courseId!;

		const firstQuestion = store.questions(courseId)[0]!;
		const sessionId = run(store, { action: "start", questionId: firstQuestion.id }, now).sessionId!;
		run(store, { action: "answer", sessionId, choice: (firstQuestion.answer + 1) % firstQuestion.options.length, reasoning: secretReasoning }, now);
		store.savePolicy({ maxTasks: 1, taskMinutes: { learn: 7 } });

		const beforeCourse = store.course(courseId);
		const beforeTopics = store.topics(courseId);
		const beforeAttempts = store.attempts();
		const beforePolicy = store.policy();
		const beforeBytes = fs.readFileSync(file);
		const beforeFiles = fs.readdirSync(path.dirname(file)).sort();

		const response = GET(new Request(
			`http://localhost/api/huoran/learning/agenda?courseId=${encodeURIComponent(courseId)}&timeZone=Asia%2FShanghai&minutes=10`,
		));
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "private, no-store");
		const text = await response.clone().text();
		const agenda = JSON.parse(text) as Awaited<ReturnType<typeof planExamAgenda>>;

		assert.deepEqual(Object.keys(agenda).sort(), [
			"courseId", "dailyMinutes", "days", "daysLeft", "examDate",
			"status", "through", "today", "truncated", "unplaced",
		]);
		assert.equal(agenda.courseId, courseId);
		assert.equal(agenda.today, "2027-01-04");
		assert.equal(agenda.examDate, "2027-01-10");
		assert.equal(agenda.status, "active");
		assert.equal(agenda.daysLeft, 6);
		assert.equal(agenda.dailyMinutes, 30);
		assert.equal(agenda.through, "2027-01-10");
		assert.equal(agenda.truncated, false);
		assert.equal(agenda.days.length, 7);
		assert.equal(agenda.days[0]!.budget, 10);
		assert.ok(agenda.days.slice(1).every((day) => day.budget === 30));
		assert.ok(agenda.days.slice(1).every((day) => day.items.length <= 1));

		const snapshot = homeLearningSnapshot(store, { now, timeZone: "Asia/Shanghai", minutes: 10, courseId });
		assert.deepEqual(agenda.days[0]!.items, snapshot.plan.map((task) => ({ ...task, conditionalOn: [] })));
		assert.ok(agenda.days[0]!.items.some((item) => item.kind === "repair"));

		const futureItems = agenda.days.slice(1).flatMap((day) => day.items);
		assert.ok(futureItems.length > 0);
		assert.ok(futureItems.every((item) => item.minutes <= 7), "未来任务沿用策略时长");
		assert.equal(new Set(agenda.days.flatMap((day) => day.items.map((item) => item.topicId))).size,
			agenda.days.reduce((sum, day) => sum + day.items.length, 0), "整个日历不重复知识点");
		assert.equal(agenda.days.flatMap((day) => day.items).some((item) => item.topicId === archivedId), false);
		for (const item of agenda.days.flatMap((day) => day.items)) {
			assert.equal(Object.hasOwn(item, "conditionalOn"), true);
			if (item.questionId !== undefined) {
				assert.ok(store.questions(courseId).some((question) => question.id === item.questionId));
			}
		}
		assert.deepEqual(agenda.unplaced, []);

		for (const secret of ["秘密题干", "秘密解析", "秘密提示", secretReasoning, "秘密尝试", "reasoning", "prompt", "explanation", "options"]) {
			assert.equal(text.includes(secret), false, `响应不应泄漏 ${secret}`);
		}
		assert.equal(JSON.stringify(agenda).includes(archivedId), false);
		assert.equal(JSON.stringify(agenda).includes(noExamId), false);

		assert.equal(Buffer.compare(beforeBytes, fs.readFileSync(file)), 0, "GET 不得改写学习库");
		assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), beforeFiles, "GET 不得留下写入产物");
		assert.deepEqual(store.course(courseId), beforeCourse);
		assert.deepEqual(store.topics(courseId), beforeTopics);
		assert.deepEqual(store.attempts(), beforeAttempts);
		assert.deepEqual(store.policy(), beforePolicy);

		const archived = GET(new Request(`http://localhost/api/huoran/learning/agenda?courseId=${archivedId}`));
		assert.equal(archived.status, 409);
		assert.match((await archived.json() as { error: string }).error, /归档/);
		const noExam = GET(new Request(`http://localhost/api/huoran/learning/agenda?courseId=${noExamId}`));
		assert.equal(noExam.status, 409);
		assert.match((await noExam.json() as { error: string }).error, /考试日期/);

		run(store, { action: "pause-question", questionId: firstQuestion.id, paused: true }, now);
		const paused = GET(new Request(`http://localhost/api/huoran/learning/agenda?courseId=${courseId}&timeZone=Asia%2FShanghai&minutes=10`));
		const changed = await paused.json() as ReturnType<typeof planExamAgenda>;
		assert.equal(paused.status, 200);
		assert.equal(changed.days.flatMap(day => day.items).some(item => item.topicId === firstQuestion.topicId), false);
		assert.equal(changed.days[0]!.items[0]?.title, "导数");
		assert.match(changed.unplaced.find(item => item.topicId === firstQuestion.topicId)!.reason, /暂停/);

		// 过去的目标日期返回诚实的 past 状态，而不是把负天数误算成今天到期。
		run(store, { action: "update", courseId, title: "备考高数", goal: "考前冲刺", examDate: "2026-12-31", minutes: 30 }, now);
		const past = GET(new Request(`http://localhost/api/huoran/learning/agenda?courseId=${courseId}&timeZone=Asia%2FShanghai`));
		assert.equal(past.status, 200);
		const pastBody = await past.json() as Awaited<ReturnType<typeof planExamAgenda>>;
		assert.equal(pastBody.status, "past");
		assert.equal(pastBody.daysLeft, -4);
		assert.deepEqual(pastBody.days, []);
	} finally {
		store.close();
	}
});
