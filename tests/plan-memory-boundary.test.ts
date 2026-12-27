import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import {
	createFauxCore,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ProberToolContext } from "../src/agent/tools.ts";

const root = mkdtempSync(join(tmpdir(), "huoran-plan-memory-"));
const dataDir = join(root, "data");
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
after(() => rmSync(root, { recursive: true, force: true }));

const {
	createGuardedRememberLearner,
	rememberLearnerTool,
} = await import("../src/agent/tools/remember.ts");
const {
	createPlanMemoryTurnState,
	markPlanMemoryTurn,
	markStudyPlanPort,
	STUDY_PLAN_MEMORY_NOTE,
	studyPlanTool,
} = await import("../src/agent/tools/study-plan.ts");
const { studyPlan } = await import("../src/server/study-plan.ts");
const { clearLearnerMemory, readLearnerMemory, rememberLearnerFact } = await import("../src/server/huoran-memory.ts");
const { createProberAgent } = await import("../src/agent/teacher-agent.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
const { runLocalCommand } = await import("../src/server/learning-service.ts");

const MEMORY_FILE = join(dataDir, "huoran", "memory.json");
const seedTime = Date.parse("2025-01-15T02:00:00.000Z");

function seedCourse() {
	const file = learningFile();
	for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(`${file}${suffix}`, { force: true });
	const store = new LearningLedger(file);
	try {
		store.transaction(() => runLocalCommand(store, {
			action: "import",
			pack: {
				version: 1,
				title: "高数",
				goal: "稳固基础",
				topics: [{
					title: "极限",
					questions: [{
						prompt: "极限基础题",
						options: ["甲", "乙", "丙"],
						answer: 0,
						explanation: "极限解析",
					}],
				}],
			},
		}, seedTime));
	} finally {
		store.close();
	}
}

beforeEach(() => {
	clearLearnerMemory();
	seedCourse();
});

function realRememberPort(state: ReturnType<typeof createPlanMemoryTurnState>) {
	return createGuardedRememberLearner((input) => {
		const { scope: _scope, ...fact } = input;
		return rememberLearnerFact({ ...fact, sourceChatId: "plan-memory-test" });
	}, state);
}

function createTurn(engine: { model: any; streamFn: any }, state: ReturnType<typeof createPlanMemoryTurnState>) {
	const ctx: ProberToolContext = {
		chatId: "plan-memory-test",
		chatStore,
		jobStore,
		deliver: () => {},
		spawn: () => {},
		rememberLearner: realRememberPort(state),
		studyPlan: markStudyPlanPort((query) => studyPlan(query), state),
	};
	return createProberAgent(ctx, { direct: true, engine, planMemoryTurnState: state });
}

function fauxEngine(steps: Parameters<ReturnType<typeof createFauxCore>["setResponses"]>[0]) {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	return { model: faux.getModel(), streamFn: faux.streamSimple };
}

function toolResult(agent: { state: { messages: Array<{ role?: string; toolCallId?: string; isError?: boolean; content?: unknown }> } }, toolCallId: string) {
	const message = agent.state.messages.find((item) => item.role === "toolResult" && item.toolCallId === toolCallId);
	assert.ok(message, `missing tool result ${toolCallId}`);
	const content = message.content;
	const text = typeof content === "string"
		? content
		: Array.isArray(content)
			? content.map((part) => part && typeof part === "object" && (part as { type?: string }).type === "text" ? String((part as { text?: unknown }).text ?? "") : "").join("")
			: "";
	let json: any;
	try { json = JSON.parse(text); } catch { /* non-JSON error text */ }
	return { message, text, json };
}

function memorySnapshot() {
	return readFileSync(MEMORY_FILE, "utf-8");
}

function jsonContent(result: { content: unknown }) {
	const first = Array.isArray(result.content) ? result.content[0] as { type?: string; text?: unknown } | undefined : undefined;
	return JSON.parse(typeof first?.text === "string" ? first.text : "");
}

test("remember_learner 必须显式 scope：旧默认/临时范围不落盘，计划轮默认拒绝且返回未保存", async () => {
	rememberLearnerFact({
		kind: "preference",
		title: "喜欢先看例题",
		detail: "讲新概念前先给一个具体例子",
		sourceChatId: "older-chat",
	});
	const before = memorySnapshot();
	const state = createPlanMemoryTurnState();
	const tool = rememberLearnerTool(realRememberPort(state));

	// 旧式省略 scope：按旧默认写 goal 必须失败且不触碰存储。
	const oldDefault = await tool.execute!("old-default", {
		kind: "goal",
		title: "今天只有15分钟",
		detail: "下周三考高数，课程未设置日期",
	} as never);
	assert.equal(oldDefault.isError, true);
	assert.match(oldDefault.content[0]?.type === "text" ? oldDefault.content[0].text : "", /scope/);
	assert.equal(memorySnapshot(), before, "缺少 scope 不能沿用旧默认写入");

	// 显式临时范围：工具直接如实返回未保存，不调用存储端口。
	const ephemeral = await tool.execute!("ephemeral", {
		kind: "goal",
		scope: "ephemeral",
		title: "今天只有15分钟",
		detail: "下周三考高数，课程未设置考试日期",
	});
	assert.notEqual(ephemeral.isError, true);
	const ephemeralJson = jsonContent(ephemeral);
	assert.equal(ephemeralJson.ok, false);
	assert.equal(ephemeralJson.saved, false);
	assert.equal(ephemeralJson.reason, "ephemeral_scope");
	assert.match(ephemeralJson.message, /未保存/);
	assert.doesNotMatch(ephemeralJson.message, /已记住/);
	assert.equal(memorySnapshot(), before, "临时计划信息不能写入学习记忆");

	// 本轮调用过 study_plan 后，durable 写 goal/episode/preference 默认拒绝。
	markPlanMemoryTurn(state);
	for (const kind of ["goal", "episode", "preference"] as const) {
		const result = await tool.execute!(`plan-${kind}`, {
			kind,
			scope: "durable",
			title: "今天15分钟：高数冲刺",
			detail: "下周三考高数，计划查询说今天先做15分钟，课程未设日期",
		});
		assert.notEqual(result.isError, true);
		const body = jsonContent(result);
		assert.equal(body.ok, false, kind);
		assert.equal(body.saved, false, kind);
		assert.equal(body.reason, "plan_turn_protected_memory", kind);
		assert.match(body.message, /未保存/, kind);
		assert.match(body.message, /learner_explicit/, kind);
		assert.doesNotMatch(body.message, /已记住/, kind);
		assert.equal(memorySnapshot(), before, `${kind} 被拒绝时不能写入或删除其他记录`);
	}

	// 计划语境中的知识错误仍可记；计划轮中明确要求记住的长期目标也保留。
	const misconception = await tool.execute!("misconception", {
		kind: "misconception",
		scope: "durable",
		title: "极限夹逼容易漏边界",
		detail: "做题时只验证了左右两边，忘了核对取等条件",
	});
	assert.notEqual(misconception.isError, true);
	const misconceptionJson = jsonContent(misconception);
	assert.equal(misconceptionJson.ok, true);
	assert.equal(misconceptionJson.saved, true);
	assert.match(misconceptionJson.message, /已记住/);

	const explicit = await tool.execute!("explicit", {
		kind: "goal",
		scope: "learner_explicit",
		title: "长期目标：高数期末90分",
		detail: "学生明确要求记住这个长期目标",
	});
	assert.notEqual(explicit.isError, true);
	const explicitJson = jsonContent(explicit);
	assert.equal(explicitJson.ok, true);
	assert.equal(explicitJson.saved, true);
	const entries = readLearnerMemory().entries;
	assert.ok(entries.some((entry) => entry.title === "喜欢先看例题"), "原有其他记忆不能丢失");
	assert.ok(entries.some((entry) => entry.title === "极限夹逼容易漏边界"));
	assert.ok(entries.some((entry) => entry.title === "长期目标：高数期末90分"));
	assert.equal(entries.some((entry) => /今天15分钟|下周三考高数/.test(entry.title + entry.detail)), false);
});

test("真实 agent 工具执行：同批并行与分步顺序都受计划边界保护，下一轮恢复长期记忆能力", async () => {
	rememberLearnerFact({
		kind: "episode",
		title: "上次学完导数定义",
		detail: "已经能独立解释差商极限",
		sourceChatId: "older-chat",
	});
	const before = memorySnapshot();

	// 并行同批且故意让 remember_learner 排在 study_plan 之前，prepare/before 观察仍须先标记本轮计划上下文。
	const parallelState = createPlanMemoryTurnState();
	const parallelEngine = fauxEngine([
		fauxAssistantMessage([
			fauxToolCall("remember_learner", {
				kind: "goal",
				scope: "durable",
				title: "今天只有15分钟",
				detail: "下周三考高数，课程未设置日期",
			}, { id: "remember-parallel" }),
			fauxToolCall("study_plan", {
				course: "高数",
				minutes: 15,
				examWeek: 1,
				examWeekday: 3,
			}, { id: "plan-parallel" }),
		], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("先从极限基础题开始，只用十五分钟。")]),
	]);
	const parallelAgent = createTurn(parallelEngine, parallelState);
	await parallelAgent.prompt("下周三考高数，帮我安排一下复习。今天只有十五分钟，能从哪道题开始？");
	const parallelRemember = toolResult(parallelAgent, "remember-parallel");
	assert.equal(parallelRemember.message.isError, false);
	assert.equal(parallelRemember.json.saved, false);
	assert.equal(parallelRemember.json.reason, "plan_turn_protected_memory");
	assert.match(parallelRemember.text, /未保存/);
	assert.doesNotMatch(parallelRemember.text, /已记住/);
	const parallelPlan = toolResult(parallelAgent, "plan-parallel");
	assert.equal(parallelPlan.message.isError, false);
	assert.ok(parallelPlan.json.note.includes(STUDY_PLAN_MEMORY_NOTE));
	assert.equal(memorySnapshot(), before, "并行调用后不能留下计划内容");

	// 分步顺序：第一步 study_plan，第二步才 remember_learner，同一轮仍应拒绝。
	const sequentialState = createPlanMemoryTurnState();
	const sequentialEngine = fauxEngine([
		fauxAssistantMessage([
			fauxToolCall("study_plan", { course: "高数", minutes: 15 }, { id: "plan-seq" }),
		], { stopReason: "toolUse" }),
		fauxAssistantMessage([
			fauxToolCall("remember_learner", {
				kind: "episode",
				scope: "durable",
				title: "计划查询记录",
				detail: "今天15分钟，下周三考试，课程未设日期",
			}, { id: "remember-seq" }),
		], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("已按真实计划给出下一步。")]),
	]);
	const sequentialAgent = createTurn(sequentialEngine, sequentialState);
	await sequentialAgent.prompt("今天只有十五分钟，帮我从哪道题开始？");
	const sequentialRemember = toolResult(sequentialAgent, "remember-seq");
	assert.equal(sequentialRemember.json.saved, false);
	assert.equal(sequentialRemember.json.reason, "plan_turn_protected_memory");
	assert.equal(memorySnapshot(), before, "分步顺序仍不能把计划内容写成长记忆");

	// 旧式省略 scope 的真实工具调用必须在校验层失败，绝不落入旧默认。
	const oldState = createPlanMemoryTurnState();
	const oldEngine = fauxEngine([
		fauxAssistantMessage([
			fauxToolCall("remember_learner", {
				kind: "goal",
				title: "旧默认写法",
				detail: "省略 scope",
			}, { id: "remember-old" }),
		], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("没有保存。")]),
	]);
	const oldAgent = createTurn(oldEngine, oldState);
	await oldAgent.prompt("我的目标是每天学习。");
	const oldResult = toolResult(oldAgent, "remember-old");
	assert.equal(oldResult.message.isError, true);
	assert.match(oldResult.text, /scope/);
	assert.equal(memorySnapshot(), before, "旧默认调用不能写入长期记忆");

	// 下一轮新建状态后恢复普通长期记忆：明确长期目标/普通经历可正常写入，且不删除已有记录。
	const nextState = createPlanMemoryTurnState();
	assert.notEqual(nextState, parallelState);
	const nextEngine = fauxEngine([
		fauxAssistantMessage([
			fauxToolCall("remember_learner", {
				kind: "goal",
				scope: "durable",
				title: "长期目标：掌握高数",
				detail: "学生明确希望系统掌握高数基础",
			}, { id: "remember-next" }),
		], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("记下了。")]),
	]);
	const nextAgent = createTurn(nextEngine, nextState);
	await nextAgent.prompt("我现在的长期目标是系统掌握高数。");
	const nextResult = toolResult(nextAgent, "remember-next");
	assert.equal(nextResult.message.isError, false);
	assert.equal(nextResult.json.ok, true);
	assert.equal(nextResult.json.saved, true);
	const saved = readLearnerMemory().entries;
	assert.ok(saved.some((entry) => entry.title === "长期目标：掌握高数"));
	assert.ok(saved.some((entry) => entry.title === "上次学完导数定义"), "新写入不能删除其他记录");
});

test("planMemoryTurnState 本身按轮隔离：一个轮次进入计划不污染另一个并行轮次", async () => {
	const planned = createPlanMemoryTurnState();
	const other = createPlanMemoryTurnState();
	markPlanMemoryTurn(planned);
	const tool = rememberLearnerTool(realRememberPort(planned));
	const blocked = await tool.execute!("blocked", {
		kind: "preference",
		scope: "durable",
		title: "喜欢短计划",
		detail: "今天只想学十五分钟",
	});
	assert.equal(jsonContent(blocked).saved, false);
	const otherTool = rememberLearnerTool(realRememberPort(other));
	const allowed = await otherTool.execute!("allowed", {
		kind: "preference",
		scope: "durable",
		title: "喜欢先看例题",
		detail: "讲概念前先看具体例子",
	});
	assert.equal(jsonContent(allowed).saved, true);
	const allowedEntry = readLearnerMemory().entries.find((entry) => entry.title === "喜欢先看例题");
	assert.ok(allowedEntry);
	// 计划端口包装只标记传入的那一个轮次。
	const planState = createPlanMemoryTurnState();
	const planTool = studyPlanTool(markStudyPlanPort((query) => studyPlan(query), planState));
	const planResult = await planTool.execute!("plan", { course: "高数", minutes: 15 });
	assert.notEqual(planResult.isError, true);
	assert.equal(planState.planQueried, true);
});
