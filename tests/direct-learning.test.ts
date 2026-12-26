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
const { createProberAgent } = await import("../src/agent/teacher-agent.ts");

function agent(direct = false, research = true) {
	const api = createFauxCore({ provider: "classroom", models: [{ id: "test" }] });
	return createProberAgent({
		chatId: "single-question", chatStore, jobStore, deliver: () => {}, spawn: () => {},
	}, { direct, toolToggles: { research }, engine: { model: api.getModel(), streamFn: api.streamSimple } });
}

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
	assert.ok(agent(true, false).state.tools?.every(tool => tool.name !== "research"));
	for (const tool of ["probe", "probe_done", "ask_user_question", "ls", "find", "read"]) {
		assert.equal(questionNames.has(tool), false, tool);
		assert.ok(courseNames.has(tool), tool);
	}
	assert.match(quick.systemPrompt, /直接答疑/);
	assert.doesNotMatch(quick.systemPrompt, /probe_done|measure, then plan/);
	assert.match(full.systemPrompt, /probe_done/);
});
