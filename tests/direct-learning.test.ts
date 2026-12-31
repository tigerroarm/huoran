import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createFauxCore } from "@earendil-works/pi-ai";

const dir = mkdtempSync(join(tmpdir(), "huoran-direct-"));
process.env.LH_DATA_DIR = dir;
process.env.LH_IGNORE_ENV_KEYS = "1";
process.env.LH_AUTH_FILE = join(dir, "auth.json");
after(() => rmSync(dir, { recursive: true, force: true }));
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { createProberAgent, createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { askUserQuestionTool } = await import("../src/agent/tools.ts");

function agent(direct = false, research = true, extraSystemContext?: string, whiteboard = false) {
	const api = createFauxCore({ provider: "classroom", models: [{ id: "test" }] });
	return createProberAgent({
		chatId: "single-question", chatStore, jobStore, deliver: () => {}, spawn: () => {},
	}, { direct, whiteboard, extraSystemContext, toolToggles: { research }, engine: { model: api.getModel(), streamFn: api.streamSimple } });
}

test("问答明确区分本轮有无可用记录，不跨会话复用证据", () => {
	const record = "上周独立区分了位移与路程。";
	const prior = agent(true, false, record).state.systemPrompt;
	assert.ok(prior.includes(record));
	assert.ok(prior.includes("本轮附带的学习记录"));
	assert.ok(!prior.includes("本轮未附带学习记录"));
	for (const blank of [undefined, "   "]) {
		const fresh = agent(true, false, blank).state.systemPrompt;
		assert.ok(fresh.includes("本轮未附带学习记录"));
		assert.ok(!fresh.includes(record));
	}
	assert.ok(!agent(false).state.systemPrompt.includes("本轮未附带学习记录"));
});

test("问答随会话保留，旧会话和刷题不切到问答", () => {
	const course = chatStore.createChat("系统课");
	const direct = chatStore.createChat("为什么 JavaScript 会有闭包？", undefined, true);
	const practice = chatStore.createChat("专项练习", "practice", true);
	assert.equal(chatStore.getChat(course.id)?.direct, undefined);
	assert.equal(chatStore.getChat(practice.id)?.direct, undefined);
	assert.equal(chatStore.getChat(practice.id)?.kind, "practice");
	assert.equal(chatStore.getChat(direct.id)?.direct, true);
	assert.equal(chatStore.listChats().find(c => c.id === direct.id)?.direct, true);
});

test("直接答疑保留图解，诊断与课程切换仅在系统课提供", () => {
	const quick = agent(true).state;
	const full = agent().state;
	const questionNames = new Set(quick.tools?.map(t => t.name));
	const courseNames = new Set(full.tools?.map(t => t.name));
	assert.ok(questionNames.has("study_ui"));
	assert.ok(questionNames.has("research"));
	assert.ok(questionNames.has("calculate"));
	assert.ok(agent(true, false).state.tools?.every(tool => tool.name !== "research"));
	assert.ok(agent(true, false).state.tools?.some(tool => tool.name === "calculate"));
	for (const tool of ["probe", "probe_done", "ask_user_question", "ls", "find", "read"]) {
		assert.equal(questionNames.has(tool), false, tool);
		assert.ok(courseNames.has(tool), tool);
	}
	assert.match(quick.systemPrompt, /直接答疑/);
	assert.doesNotMatch(quick.systemPrompt, /probe_done|measure, then plan/);
	assert.match(full.systemPrompt, /probe_done/);
});

test("calculate 只在直接答疑与系统课教师可用，不污染 probe 或显式自定义工具通路", () => {
	const api = createFauxCore({ provider: "classroom", models: [{ id: "test" }] });
	const engine = { model: api.getModel(), streamFn: api.streamSimple };
	const prober = agent(false).state;
	assert.equal(prober.tools?.some(tool => tool.name === "calculate"), false, "probe 注册表保持原样");

	const chat = chatStore.createChat("系统课 calculate");
	const teacher = createTeacherAgent(
		{ chatId: chat.id, chatStore, jobStore, spawn: () => {} },
		{ engine },
	);
	const teacherNames = new Set(teacher.state.tools.map(tool => tool.name));
	assert.ok(teacherNames.has("calculate"), "系统课教师可用 calculate");
	for (const tool of ["quiz", "ask_user_question", "plan_init", "research", "pdf", "read"]) {
		assert.ok(teacherNames.has(tool), tool);
	}

	const custom = createTeacherAgent(undefined, { engine, tools: { ask: askUserQuestionTool } });
	assert.deepEqual(custom.state.tools.map(tool => tool.name), ["ask_user_question"], "显式工具注册表不自动追加 calculate");
});

test("explicit whiteboard mode is durable and shares the direct answer path", () => {
	const board = chatStore.createChat("图片题目讲解", undefined, false, true);
	assert.equal(chatStore.getChat(board.id)?.whiteboard, true);
	assert.equal(chatStore.getChat(board.id)?.direct, true);
	const practice = chatStore.createChat("不能变更刷题类型", "practice", true, true);
	assert.equal(chatStore.getChat(practice.id)?.whiteboard, undefined);
	assert.equal(chatStore.getChat(practice.id)?.direct, undefined);
	const prompt = agent(true, false, undefined, true).state;
	assert.match(prompt.systemPrompt, /学生选择了白板讲题/);
	assert.match(prompt.systemPrompt, /图中看不清.*先请学生确认/);
	assert.match(prompt.systemPrompt, /不把复述、模型判断或提示后答对记为独立掌握/);
	assert.ok(prompt.tools.some(tool => tool.name === "study_ui"));
	assert.doesNotMatch(agent(true).state.systemPrompt, /学生选择了白板讲题/);
	assert.doesNotMatch(agent(false, false, undefined, true).state.systemPrompt, /学生选择了白板讲题/);
});
