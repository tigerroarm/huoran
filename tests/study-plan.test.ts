import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";
import type { ProberToolContext, TeacherToolContext } from "../src/agent/tools.ts";
import type { StudyPlanResult } from "../src/agent/tools/study-plan.ts";

const root = mkdtempSync(join(tmpdir(), "huoran-study-plan-"));
const dataDir = join(root, "data");
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
after(() => rmSync(root, { recursive: true, force: true }));

const { normalizeBrowserTimeZone, studyPlan } = await import("../src/server/study-plan.ts");
const { studyPlanTool } = await import("../src/agent/tools/study-plan.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");
const {
	askUserQuestionTool,
	createProberTools,
	createTeacherTools,
} = await import("../src/agent/tools.ts");
const {
	CONVERSATION_TOOL_NAMES,
	createProberAgent,
	createTeacherAgent,
} = await import("../src/agent/teacher-agent.ts");
const { practiceTools } = await import("../src/agent/tools/practice.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");

const seedTime = Date.parse("2025-01-15T02:00:00.000Z");
const tool = studyPlanTool((input) => studyPlan(input));

interface SeedQuestion {
	prompt: string;
	options: string[];
	answer: number;
	explanation: string;
	hint?: string;
	errors?: string[];
	citation?: string;
}

interface SeedTopic {
	title: string;
	prompts?: string[];
	questions?: SeedQuestion[];
}

function coursePack(title: string, topics: SeedTopic[], goal?: string) {
	return {
		version: 1,
		title,
		...(goal !== undefined ? { goal } : {}),
		topics: topics.map((topic) => ({
			title: topic.title,
			questions: topic.questions ?? (topic.prompts ?? []).map((prompt, index) => ({
				prompt,
				options: ["甲", "乙", "丙"],
				answer: index % 3,
				explanation: `${prompt}的解析`,
				hint: `${prompt}的提示`,
			})),
		})),
	};
}

function removeLearningFiles() {
	const file = learningFile();
	for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${file}${suffix}`, { force: true });
}

function seed(work: (
	store: InstanceType<typeof LearningLedger>,
	run: (command: Parameters<typeof runLocalCommand>[1], at?: number) => ReturnType<typeof runLocalCommand>,
) => void) {
	removeLearningFiles();
	const store = new LearningLedger(learningFile());
	try {
		work(store, (command, at = seedTime) => store.transaction(() => runLocalCommand(store, command, at)));
	} finally {
		store.close();
	}
}

async function executeJson(args: Record<string, unknown>): Promise<StudyPlanResult> {
	const result = await tool.execute!("study-plan-test", args as never);
	assert.notEqual(result.isError, true, JSON.stringify(result.content));
	assert.equal(result.content[0]?.type, "text");
	return JSON.parse((result.content[0] as { text: string }).text) as StudyPlanResult;
}

function fauxEngine() {
	const faux = createFauxCore({});
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

test("未建档：无需模型、不创建空文件或目录，只建议真实入口", async () => {
	const file = learningFile();
	assert.equal(existsSync(file), false, "测试前不应存在学习档案");
	const result = await executeJson({});
	assert.equal(result.status, "no_courses");
	assert.equal(result.readOnly, true);
	assert.equal(result.dateSource, "server_estimate");
	assert.deepEqual(result.tasks, []);
	assert.deepEqual(result.courses, []);
	assert.deepEqual(result.links, [{ label: "课程与学习计划", url: "/courses" }]);
	assert.match(result.note, /服务端按自身时区估计/);
	assert.match(result.note, /不能创建或修改/);
	assert.match(result.note, /不代表验证掌握/);
	assert.equal(existsSync(file), false, "只读查询不能创建学习档案");
	assert.equal(existsSync(join(dataDir, "huoran")), false, "未建档时不能创建空目录");
});

test("有教材、无题的任务直达对应章节，查询结果不带私有材料定位", async () => {
	let topicId = "";
	let courseId = "";
	seed((store, run) => {
		courseId = run({ action: "import", pack: coursePack("线性代数", [{ title: "矩阵乘法" }]) }).courseId!;
		const topic = store.topics(courseId)[0]!;
		topicId = topic.id;
		store.saveTopic({ ...topic, materialRef: { id: "mat_private", revision: "rev_private", line: 3 } });
	});
	for (const args of [{ minutes: 13 }, { minutes: 13, course: "线性代数" }]) {
		const result = await executeJson(args);
		assert.equal(result.status, "ok");
		assert.equal(result.tasks.length, 1);
		assert.equal(result.tasks[0]!.link, `/review?topic=${topicId}&minutes=13&course=${courseId}`);
		assert.doesNotMatch(JSON.stringify(result), /mat_private|rev_private/);
		assert.match(result.note, /禁止添加协议或域名/);
	}
});

test("study_plan 仅在系统教学与直接答疑注入，不污染 probe、practice、显式工具或无上下文路径", () => {
	const port = (input: Parameters<typeof studyPlan>[0]) => studyPlan(input);
	const proberCtx: ProberToolContext = {
		chatId: "study-plan-prober-fixture",
		chatStore,
		deliver: () => {},
		jobStore,
		spawn: () => {},
		studyPlan: port,
	};
	const teacherCtx: TeacherToolContext = {
		chatId: "study-plan-teacher-fixture",
		chatStore,
		jobStore,
		spawn: () => {},
		studyPlan: port,
	};

	assert.ok(CONVERSATION_TOOL_NAMES.includes("study_plan"));
	assert.ok(createTeacherTools(teacherCtx).study_plan);
	assert.equal("study_plan" in createTeacherTools({ ...teacherCtx, studyPlan: undefined }), false);
	assert.equal("study_plan" in createProberTools(proberCtx), false, "probe 注册表不能出现 study_plan");
	assert.equal("study_plan" in practiceTools({ chatId: "study-plan-practice-fixture", chatStore }), false);

	const direct = createProberAgent(proberCtx, { direct: true, engine: fauxEngine() });
	assert.ok(direct.state.tools?.some((entry) => entry.name === "study_plan"));
	const probe = createProberAgent(proberCtx, { direct: false, engine: fauxEngine() });
	assert.equal(probe.state.tools?.some((entry) => entry.name === "study_plan"), false);
	const teacher = createTeacherAgent(teacherCtx, { engine: fauxEngine() });
	assert.ok(teacher.state.tools?.some((entry) => entry.name === "study_plan"));
	const bare = createTeacherAgent(undefined, { engine: fauxEngine() });
	assert.equal(bare.state.tools?.some((entry) => entry.name === "study_plan"), false);
	const explicit = createTeacherAgent(undefined, {
		engine: fauxEngine(),
		tools: { ask_user_question: askUserQuestionTool },
	});
	assert.deepEqual(explicit.state.tools?.map((entry) => entry.name), ["ask_user_question"]);
});

test("同名课程不猜重复课程；歧义最多列五门真实课程，唯一匹配可用", async () => {
	seed((_store, run) => {
		for (let index = 0; index < 6; index += 1) {
			run({ action: "import", pack: coursePack("同名课程", [
				{ title: `同名知识点${index}`, prompts: [`同名题${index}`] },
			], `同名目标${index}`) });
		}
		run({ action: "import", pack: coursePack("概率论小测", [
			{ title: "条件概率", prompts: ["条件概率题"] },
		]) });
	});

	const ambiguous = await executeJson({ course: "同名课程" });
	assert.equal(ambiguous.status, "ambiguous_course");
	assert.deepEqual(ambiguous.tasks, []);
	assert.equal(ambiguous.choices?.length, 5, "歧义时最多列五个课程标题");
	assert.ok(ambiguous.choices?.every((choice) => choice.title === "同名课程"));
	assert.ok(ambiguous.choices?.every((choice) => choice.link.startsWith("/courses?id=")));
	assert.doesNotMatch(JSON.stringify(ambiguous), /同名知识点|同名目标/);
	assert.match(ambiguous.note, /不要猜|无法确定/);
	assert.equal(ambiguous.readOnly, true);

	const unique = await executeJson({ course: "概率论" });
	assert.equal(unique.status, "ok");
	assert.equal(unique.tasks[0]?.course, "概率论小测");
});

test("已归档课程不会出现在计划、候选标题或链接里", async () => {
	let archivedId = "";
	let activeId = "";
	seed((_store, run) => {
		archivedId = run({ action: "import", pack: coursePack("归档旧课", [
			{ title: "归档秘密知识点", prompts: ["归档秘密题"] },
		], "归档秘密目标") }).courseId!;
		activeId = run({ action: "import", pack: coursePack("在学新课", [
			{ title: "在学知识点", prompts: ["在学题"] },
		], "在学目标") }).courseId!;
		run({ action: "archive", courseId: archivedId, archived: true }, seedTime + 1000);
	});

	const missing = await executeJson({ course: "归档旧课" });
	assert.equal(missing.status, "course_not_found");
	assert.deepEqual(missing.tasks, []);
	assert.doesNotMatch(JSON.stringify(missing), /归档旧课|归档秘密/);
	assert.ok(missing.choices?.every((choice) => choice.title === "在学新课"));

	const all = await executeJson({ minutes: 10 });
	assert.equal(all.status, "ok");
	assert.ok(all.tasks.some((task) => task.course === "在学新课"));
	assert.ok(all.courses.some((course) => course.link === `/courses?id=${activeId}`));
	assert.doesNotMatch(JSON.stringify(all), /归档旧课|归档秘密/);
});

test("10 分钟真实计划、可执行链接、未设考试日提示、信息不泄漏且不写入档案", async () => {
	let courseId = "";
	let questionId = "";
	seed((store, run) => {
		const goal = `稳固高数基础 ${"长".repeat(240)}`;
		courseId = run({ action: "import", pack: coursePack("高数计划", [
			{
				title: "有题主题",
				questions: [{
					prompt: "SECRET_PROMPT_MARKER 原题",
					options: ["SECRET_OPTION_MARKER", "乙选项"],
					answer: 0,
					explanation: "SECRET_EXPLANATION_MARKER 解析",
					hint: "SECRET_HINT_MARKER 提示",
					errors: ["", "SECRET_ERROR_MARKER 误区"],
					citation: "SECRET_CITATION_MARKER 出处",
				}],
			},
			{ title: "无题主题", questions: [] },
		], goal) }).courseId!;
		const topic = store.topics(courseId).find((item) => item.title === "有题主题")!;
		const question = store.questions(courseId).find((item) => item.topicId === topic.id)!;
		questionId = question.id;
		const sessionId = run({ action: "start", questionId: question.id }).sessionId!;
		run({ action: "answer", sessionId, choice: 1, reasoning: "SECRET_REASONING_MARKER 私人思路" });
	});

	const file = learningFile();
	const beforeBytes = readFileSync(file);
	const beforeMtime = statSync(file).mtimeMs;
	const beforeFiles = readdirSync(dirname(file)).sort();
	const previousKey = process.env.OPENAI_API_KEY;
	process.env.OPENAI_API_KEY = "sk-SECRET_KEY_MARKER_123456";
	let result: StudyPlanResult;
	try {
		result = await executeJson({ minutes: 10 });
	} finally {
		if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
		else process.env.OPENAI_API_KEY = previousKey;
	}

	assert.equal(result.status, "ok");
	assert.equal(result.minutes, 10);
	assert.ok(result.tasks.length >= 2);
	assert.ok(result.tasks.length <= 5, "返回任务数量受限");
	assert.ok(result.tasks.reduce((sum, task) => sum + task.minutes, 0) <= 10, "总时长不能超过 10 分钟");
	for (const task of result.tasks) {
		assert.ok(task.minutes >= 1 && task.minutes <= 10);
		assert.ok(task.title.length <= 100);
		assert.ok(task.reason.length <= 120);
		assert.ok(task.stage.length > 0);
	}

	const withQuestion = result.tasks.find((task) => task.link.startsWith("/review?question="));
	assert.ok(withQuestion, "有题任务必须返回 /review?question=...");
	assert.equal(new URL(withQuestion.link, "http://localhost").searchParams.get("question"), questionId);
	assert.equal(new URL(withQuestion.link, "http://localhost").searchParams.get("minutes"), "10");
	const specific = studyPlan({ course: "高数计划", minutes: 10 });
	const link = new URL(specific.tasks.find(task => task.link.startsWith("/review?question="))!.link, "http://localhost");
	assert.equal(link.searchParams.get("course"), courseId);
	assert.equal(link.searchParams.get("question"), questionId);
	assert.ok(link.searchParams.get("topic"));
	const withoutQuestion = result.tasks.find((task) => !task.link.startsWith("/review?question="));
	assert.ok(withoutQuestion, "无题任务必须返回 /courses?id=...");
	assert.equal(withoutQuestion.link, `/courses?id=${courseId}`);

	assert.ok(result.courses.length >= 1 && result.courses.length <= 5);
	const summary = result.courses.find((course) => course.title === "高数计划");
	assert.ok(summary);
	assert.ok(summary.goal.startsWith("稳固高数基础"));
	assert.ok(summary.goal.length <= 120, "课程目标摘要受限");
	assert.equal(summary.examDate, null);
	assert.equal(summary.link, `/courses?id=${courseId}`);
	assert.match(result.note, /未设置考试日/);
	assert.match(result.note, /编辑/);
	assert.match(result.note, /不能替学生修改学习档案/);
	assert.match(result.note, /服务端按自身时区估计/);
	assert.match(result.note, /不代表验证掌握/);
	assert.match(result.note, /独立作答和延迟复习记录/);

	const serialized = JSON.stringify(result);
	for (const marker of [
		"SECRET_PROMPT_MARKER",
		"SECRET_OPTION_MARKER",
		"SECRET_EXPLANATION_MARKER",
		"SECRET_HINT_MARKER",
		"SECRET_ERROR_MARKER",
		"SECRET_CITATION_MARKER",
		"SECRET_REASONING_MARKER",
		"SECRET_KEY_MARKER",
	]) {
		assert.equal(serialized.includes(marker), false, `不得泄漏 ${marker}`);
	}
	assert.ok(serialized.length < 6000, "返回长度受限");
	assert.deepEqual(Object.keys(result.tasks[0]!).sort(), ["course", "link", "minutes", "reason", "stage", "title"]);

	const repeated = await executeJson({ minutes: 10 });
	assert.deepEqual(repeated, result, "相同输入重复调用应返回同一计划");
	assert.deepEqual(readFileSync(file), beforeBytes, "只读查询不得修改学习档案");
	assert.equal(statSync(file).mtimeMs, beforeMtime, "只读查询不得写入学习档案");
	assert.deepEqual(readdirSync(dirname(file)).sort(), beforeFiles, "只读查询不得创建临时或空档案文件");
});

test("考试冲刺：显式学生本地日期参与真实排序，服务端估计另有明确限制", async () => {
	seed((_store, run) => {
		// 先创建考试课、后创建英语，使无冲刺时较新的英语排在前面。
		const examId = run({ action: "import", pack: coursePack("高数考试", [
			{ title: "极限冲刺", prompts: ["极限冲刺题"] },
		], "冲刺目标") }).courseId!;
		run({ action: "update", courseId: examId, title: "高数考试", goal: "冲刺目标", examDate: "2026-12-31", minutes: 25 });
		run({ action: "import", pack: coursePack("英语", [
			{ title: "阅读理解", prompts: ["阅读题"] },
		]) });
	});

	const now = Date.parse("2026-01-01T00:00:00.000Z");
	const estimated = studyPlan({ minutes: 30 }, { now, timeZone: "Asia/Shanghai" });
	assert.equal(estimated.dateSource, "server_estimate");
	assert.equal(estimated.date, "2026-01-01");
	assert.equal(estimated.tasks[0]?.course, "英语", "未到冲刺窗口时按既有课程顺序");
	assert.doesNotMatch(estimated.tasks[0]?.reason ?? "", /考试冲刺/);
	assert.match(estimated.note, /服务端按自身时区估计/);

	const explicit = studyPlan({ minutes: 30, date: "2026-12-28" }, { now, timeZone: "Asia/Shanghai" });
	assert.equal(explicit.status, "ok");
	assert.equal(explicit.dateSource, "student");
	assert.equal(explicit.date, "2026-12-28");
	assert.equal(explicit.tasks[0]?.course, "高数考试", "考试冲刺课程必须排到前面");
	assert.match(explicit.tasks[0]?.reason ?? "", /考试冲刺/);
	assert.ok(explicit.tasks.some((task) => task.course === "英语"));
	assert.match(explicit.note, /按学生明确提供的本地日期 2026-12-28 计算/);
});

test("模型查询不会迁移旧库，用户打开课程后仍可升级", async () => {
	seed((_store, run) => run({ action: "import", pack: "calculus" }));
	const file = learningFile();
	const db = new DatabaseSync(file);
	try { db.exec("DROP TABLE planning_policy; PRAGMA user_version=3;"); }
	finally { db.close(); }
	const old = readFileSync(file);
	assert.equal((await executeJson({})).status, "unavailable");
	assert.deepEqual(readFileSync(file), old);
	const store = new LearningLedger(file);
	try { assert.deepEqual(store.policy(), {}); }
	finally { store.close(); }
	assert.equal((await executeJson({})).status, "ok");
});

test("study_plan 参数校验：minutes 1..480 整数、date 有效本地日期、course 为字符串", async () => {
	for (const invalid of [
		{ minutes: 0 },
		{ minutes: 481 },
		{ minutes: 1.5 },
		{ minutes: "10" },
		{ date: "2026-02-30" },
		{ date: "2026-1-1" },
		{ date: 20261228 },
		{ course: 1 },
	]) {
		const result = await tool.execute!("invalid", invalid as never);
		assert.equal(result.isError, true, JSON.stringify(invalid));
	}
	for (const valid of [{ minutes: 1 }, { minutes: 480 }, { date: "2026-12-28" }]) {
		const result = await tool.execute!("valid", valid as never);
		assert.notEqual(result.isError, true, JSON.stringify(valid));
	}
});

test("浏览器时区头值只接受长度受限且有效的 IANA 名称", () => {
	assert.equal(normalizeBrowserTimeZone("Asia/Shanghai"), "Asia/Shanghai");
	assert.equal(normalizeBrowserTimeZone("  asia/shanghai  "), "Asia/Shanghai");
	assert.equal(normalizeBrowserTimeZone("UTC"), "UTC");
	assert.equal(normalizeBrowserTimeZone("+08:00"), undefined);
	assert.equal(normalizeBrowserTimeZone("Invalid/Zone"), undefined);
	assert.equal(normalizeBrowserTimeZone(`${"A".repeat(78)}/B`), undefined);
	assert.equal(normalizeBrowserTimeZone(""), undefined);
	assert.equal(normalizeBrowserTimeZone(undefined), undefined);
});

test("study_plan 考试日期参数校验：绝对与相对日期互斥且范围受限", async () => {
	for (const invalid of [
		{ examDate: "2026-02-30" },
		{ examDate: "2026-1-1" },
		{ examDate: 20261231 },
		{ examDate: "" },
		{ examWeek: 0 },
		{ examWeekday: 1 },
		{ examWeek: 2, examWeekday: 1 },
		{ examWeek: 0, examWeekday: 0 },
		{ examWeek: 0, examWeekday: 8 },
		{ examWeek: 0, examWeekday: 1.5 },
		{ examInDays: -1 },
		{ examInDays: 366 },
		{ examInDays: 1.5 },
		{ examInDays: "3" },
		{ examDate: "2027-01-01", examInDays: 1 },
		{ examDate: "2027-01-01", examWeek: 0, examWeekday: 1 },
		{ examWeek: 0, examWeekday: 1, examInDays: 2 },
		{ examWeek: 0, examInDays: 2 },
		{ examWeekday: 1, examInDays: 2 },
	]) {
		const result = await tool.execute!("invalid-exam", invalid as never);
		assert.equal(result.isError, true, JSON.stringify(invalid));
	}
	for (const valid of [
		{ examDate: "2027-01-01" },
		{ examInDays: 0 },
		{ examInDays: 365 },
		{ examWeek: 0, examWeekday: 1 },
		{ examWeek: 1, examWeekday: 7 },
	]) {
		const result = await tool.execute!("valid-exam", valid as never);
		assert.notEqual(result.isError, true, JSON.stringify(valid));
	}
});

test("考试日期建议：唯一活跃课程、非过去且不同于现有值时才返回，且只读并保留原计划", () => {
	let mathId = "";
	seed((_store, run) => {
		mathId = run({ action: "import", pack: coursePack("高数", [
			{ title: "极限", prompts: ["极限题"] },
		], "冲刺目标") }).courseId!;
		run({ action: "import", pack: coursePack("英语", [
			{ title: "阅读", prompts: ["阅读题"] },
		]) });
	});
	const now = Date.parse("2026-12-31T16:00:00.000Z");
	const options = { now, browserTimeZone: "Asia/Shanghai" };
	const baseline = studyPlan({ course: "高数", minutes: 10 }, options);
	assert.equal(baseline.dateSource, "browser");
	assert.equal(baseline.date, "2027-01-01");
	assert.equal(baseline.examSuggestion, undefined);

	const file = learningFile();
	const before = readFileSync(file);
	const suggested = studyPlan({ course: "高数", minutes: 10, examDate: "2027-01-15" }, options);
	assert.deepEqual(suggested.examSuggestion, {
		date: "2027-01-15",
		link: `/courses?id=${mathId}&examDate=2027-01-15`,
	});
	assert.notEqual(suggested.examSuggestion!.link, baseline.courses[0]!.link);
	assert.match(suggested.examSuggestion!.link, /^\/courses\?id=[^&]+&examDate=2027-01-15$/);
	assert.deepEqual(suggested.tasks, baseline.tasks, "建议不得改动原计划任务链接或时长");
	assert.equal(suggested.minutes, baseline.minutes);
	assert.deepEqual(suggested.courses, baseline.courses, "实际课程考试日仍保持原值");
	assert.equal(suggested.courses.find((course) => course.title === "高数")?.examDate, null);
	assert.match(suggested.note, /建议/);
	assert.match(suggested.note, /examSuggestion\.link/);
	assert.match(suggested.note, /不能修改实际课程/);
	assert.match(suggested.note, /原计划任务链接与时长保持不变/);
	assert.equal(suggested.readOnly, true);
	assert.deepEqual(readFileSync(file), before, "考试日期建议不得写入学习档案");

	const past = studyPlan({ course: "高数", examDate: "2026-12-31" }, options);
	assert.equal(past.examSuggestion, undefined, "过去日期不能生成建议");
	const pastWeek = studyPlan({ course: "高数", examWeek: 0, examWeekday: 1 }, options);
	assert.equal(pastWeek.examSuggestion, undefined, "本周已过去的周一不能生成建议");
});

test("已有考试日：相同值不重复建议，不同值只返回建议且不覆盖原记录", () => {
	let courseId = "";
	seed((_store, run) => {
		courseId = run({ action: "import", pack: coursePack("高数", [
			{ title: "极限", prompts: ["极限题"] },
		], "冲刺目标") }).courseId!;
		run({ action: "update", courseId, title: "高数", goal: "冲刺目标", examDate: "2027-01-10", minutes: 25 });
	});
	const now = Date.parse("2026-12-31T16:00:00.000Z");
	const options = { now, browserTimeZone: "Asia/Shanghai" };
	const same = studyPlan({ course: "高数", examDate: "2027-01-10" }, options);
	assert.equal(same.examSuggestion, undefined);
	assert.equal(same.courses[0]?.examDate, "2027-01-10");

	const file = learningFile();
	const before = readFileSync(file);
	const changed = studyPlan({ course: "高数", examDate: "2027-01-15" }, options);
	assert.deepEqual(changed.examSuggestion, {
		date: "2027-01-15",
		link: `/courses?id=${courseId}&examDate=2027-01-15`,
	});
	assert.equal(changed.courses[0]?.examDate, "2027-01-10", "建议不能覆盖实际课程记录");
	assert.deepEqual(readFileSync(file), before);

	const implicitUnique = studyPlan({ examDate: "2027-01-15" }, options);
	assert.deepEqual(implicitUnique.examSuggestion, changed.examSuggestion, "唯一活跃课程也视为匹配唯一课程");
});

test("歧义、缺失或无课程时不给考试日期建议", () => {
	const now = Date.parse("2026-12-31T16:00:00.000Z");
	const options = { now, browserTimeZone: "Asia/Shanghai" };
	removeLearningFiles();
	const none = studyPlan({ course: "高数", examDate: "2027-01-15" }, options);
	assert.equal(none.status, "no_courses");
	assert.equal(none.examSuggestion, undefined);
	assert.equal(existsSync(learningFile()), false, "无课程时仍不得创建档案");

	seed((_store, run) => {
		for (let index = 0; index < 2; index += 1) {
			run({ action: "import", pack: coursePack("同名课程", [
				{ title: `同名知识点${index}`, prompts: [`同名题${index}`] },
			]) });
		}
		run({ action: "import", pack: coursePack("唯一课程", [
			{ title: "唯一知识点", prompts: ["唯一题"] },
		]) });
	});
	const ambiguous = studyPlan({ course: "同名课程", examDate: "2027-01-15" }, options);
	assert.equal(ambiguous.status, "ambiguous_course");
	assert.equal(ambiguous.examSuggestion, undefined);
	const missing = studyPlan({ course: "不存在课程", examDate: "2027-01-15" }, options);
	assert.equal(missing.status, "course_not_found");
	assert.equal(missing.examSuggestion, undefined);
	const omittedMultiple = studyPlan({ examDate: "2027-01-15" }, options);
	assert.equal(omittedMultiple.examSuggestion, undefined, "未指定课程且有多门在学课程时不能猜课程");
});

test("相对考试日期按当地日历跨时区、跨年计算，学生日期优先，服务端估算保留核对提示", () => {
	let courseId = "";
	seed((_store, run) => {
		courseId = run({ action: "import", pack: coursePack("高数", [
			{ title: "极限", prompts: ["极限题"] },
		], "冲刺目标") }).courseId!;
	});
	const now = Date.parse("2026-12-31T20:00:00.000Z");
	const shanghai = { now, browserTimeZone: "Asia/Shanghai" };
	const losAngeles = { now, browserTimeZone: "America/Los_Angeles" };

	const shanghaiToday = studyPlan({ course: "高数", examInDays: 0 }, shanghai);
	assert.equal(shanghaiToday.dateSource, "browser");
	assert.equal(shanghaiToday.date, "2027-01-01");
	assert.deepEqual(shanghaiToday.examSuggestion, {
		date: "2027-01-01",
		link: `/courses?id=${courseId}&examDate=2027-01-01`,
	});

	const laToday = studyPlan({ course: "高数", examInDays: 0 }, losAngeles);
	assert.equal(laToday.dateSource, "browser");
	assert.equal(laToday.date, "2026-12-31");
	assert.deepEqual(laToday.examSuggestion, {
		date: "2026-12-31",
		link: `/courses?id=${courseId}&examDate=2026-12-31`,
	});

	const studentFirst = studyPlan({ course: "高数", date: "2026-12-30", examInDays: 2 }, shanghai);
	assert.equal(studentFirst.dateSource, "student");
	assert.equal(studentFirst.date, "2026-12-30");
	assert.deepEqual(studentFirst.examSuggestion, {
		date: "2027-01-01",
		link: `/courses?id=${courseId}&examDate=2027-01-01`,
	});

	const nextWeekMonday = studyPlan({ course: "高数", examWeek: 1, examWeekday: 1 }, shanghai);
	assert.deepEqual(nextWeekMonday.examSuggestion, {
		date: "2027-01-04",
		link: `/courses?id=${courseId}&examDate=2027-01-04`,
	}, "下周周一跨年计算");
	const thisWeekSunday = studyPlan({ course: "高数", examWeek: 0, examWeekday: 7 }, shanghai);
	assert.equal(thisWeekSunday.examSuggestion?.date, "2027-01-03");

	const serverEstimate = studyPlan({ course: "高数", examInDays: 0 }, { now, timeZone: "America/Los_Angeles" });
	assert.equal(serverEstimate.dateSource, "server_estimate");
	assert.equal(serverEstimate.date, "2026-12-31");
	assert.equal(serverEstimate.examSuggestion?.date, "2026-12-31");
	assert.match(serverEstimate.note, /相对日期/);
	assert.match(serverEstimate.note, /核对当地日期/);

	const invalidBrowser = studyPlan({ course: "高数", examInDays: 0 }, { now, timeZone: "America/Los_Angeles", browserTimeZone: "+08:00" });
	assert.equal(invalidBrowser.dateSource, "server_estimate");
	assert.equal(invalidBrowser.date, "2026-12-31");
});

test("study_plan 工具返回真实考试建议链接并保留原任务字段", async () => {
	let courseId = "";
	seed((_store, run) => {
		courseId = run({ action: "import", pack: coursePack("高数", [
			{ title: "极限", prompts: ["极限题"] },
		], "冲刺目标") }).courseId!;
	});
	const result = await executeJson({ course: "高数", examDate: "2099-01-05" });
	assert.equal(result.status, "ok");
	assert.deepEqual(result.examSuggestion, {
		date: "2099-01-05",
		link: `/courses?id=${courseId}&examDate=2099-01-05`,
	});
	assert.match(result.note, /examSuggestion\.link/);
	for (const task of result.tasks) {
		assert.ok(task.link === `/courses?id=${courseId}` || task.link.startsWith("/review?question="));
		assert.ok(task.minutes >= 1);
	}
});
