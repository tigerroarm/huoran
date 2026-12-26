/**
 * 直接流调用（出题、模型提纲、讲义）必须以前台派发：
 * 订阅连接关闭后台使用时前台仍成功，模型自身后台任务语义不被放宽。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { LearningCourse, LearningTopic } from "../src/core/learning.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-lesson-foreground-"));
const dataDir = path.join(root, "data");
const previousEnv = new Map<string, string | undefined>();
for (const key of ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "LH_DESKTOP_SERVER", "LH_DESKTOP_API_SECRET"]) {
	previousEnv.set(key, process.env[key]);
}
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_DESKTOP_SERVER = "1";
process.env.LH_DESKTOP_API_SECRET = "d".repeat(64);
delete process.env.LH_PUBLIC_DEMO;
const originalSend = Object.getOwnPropertyDescriptor(process, "send");
const originalConnected = Object.getOwnPropertyDescriptor(process, "connected");
const originalFetch = globalThis.fetch;
Object.defineProperty(process, "connected", { configurable: true, value: true });

const { piModels, piEngineForSpec } = await import("../src/agent/models.ts");
const { NATIVE_SUBSCRIPTIONS } = await import("../src/core/contracts/subscriptions.ts");
const { refreshSubscriptionModels } = await import("../src/agent/subscription-bridge.ts");
const { normalizeContext } = await import("@earendil-works/pi-ai");
const { writeSettings } = await import("../src/store/settings.ts");
const { generatePracticeQuestion } = await import("../src/server/learning-generation.ts");
const { generateMaterialOutline } = await import("../src/server/material-outline.ts");
const { importLearningMaterial } = await import("../src/server/learning-materials.ts");
const { createHandbook } = await import("../src/server/huoran-handbooks.ts");

let revision = 0;
function snapshot(background: boolean) {
	revision += 1;
	return {
		statuses: NATIVE_SUBSCRIPTIONS.map((p) => ({
			providerId: p.providerId,
			available: true,
			connected: true,
			pending: false,
			allowBackgroundUse: background,
			connectionId: `fixture-${p.providerId}`,
			epoch: 1,
			authorityRevision: 1,
			revision,
		})),
		models: Object.fromEntries(NATIVE_SUBSCRIPTIONS.map((p) => [p.providerId, piModels().getModels(p.providerId)])),
	};
}
const emit = (value: unknown) => (process.emit as (event: string, value: unknown) => boolean)("message", value);
let leaseRequests = 0;
Object.defineProperty(process, "send", {
	configurable: true,
	value: (message: { id?: string; op?: string; scope?: unknown }, callback?: () => void) => {
		if (message?.op === "snapshot") {
			queueMicrotask(() => emit({ channel: "lh:subscriptions", id: message.id, op: "snapshot", ok: true, value: snapshot(false) }));
			callback?.();
			return true;
		}
		if (message?.op === "lease") {
			leaseRequests += 1;
			queueMicrotask(() => emit({
				channel: "lh:subscriptions",
				id: message.id,
				op: "lease",
				ok: true,
				value: { scope: message.scope, auth: { apiKey: "fixture-oauth-only" } },
			}));
			callback?.();
			return true;
		}
		callback?.();
		return false;
	},
});

let fetchCalls = 0;
let nextTexts: string[] = [];
globalThis.fetch = async (input, init) => {
	fetchCalls += 1;
	new Request(input, init);
	const text = nextTexts.shift();
	if (text === undefined) throw new Error("Unexpected model fetch in foreground test");
	const item = {
		type: "message",
		id: "msg_foreground",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text, annotations: [] }],
	};
	const payload = [
		{ type: "response.created", response: { id: "resp_foreground", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: {
				id: "resp_foreground",
				status: "completed",
				output: [item],
				usage: { input_tokens: 17, output_tokens: 6, total_tokens: 23 },
			},
		},
	];
	return new Response(payload.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
};

await refreshSubscriptionModels();

after(() => {
	globalThis.fetch = originalFetch;
	if (originalSend) Object.defineProperty(process, "send", originalSend);
	else delete process.send;
	if (originalConnected) Object.defineProperty(process, "connected", originalConnected);
	else delete (process as { connected?: boolean }).connected;
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

const modelId = piModels().getModels("xai")[0]!.id;
const usageFile = path.join(dataDir, "huoran", "model-usage.jsonl");

function readRows(): any[] {
	if (!fs.existsSync(usageFile)) return [];
	return fs.readFileSync(usageFile, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
}

test("出题、模型提纲与讲义由前台点击触发：后台关闭时仍派发成功并记录订阅模型", async () => {
	writeSettings({ version: 1, models: { strong: { model: { provider: "xai-subscription", id: modelId } } } });
	const questionJson = JSON.stringify({
		prompt: "前台出题测试？",
		options: ["选项甲", "选项乙", "选项丙"],
		answer: 0,
		hint: "提示",
		explanation: "解释",
		errors: ["", "误区乙", "误区丙"],
	});
	const materialText = "# 物理\n\n## 牛顿定律\n\n力等于质量乘加速度。";
	const material = await importLearningMaterial(new File([new TextEncoder().encode(materialText)], "物理.md"));
	const line = materialText.split("\n").findIndex((entry) => entry.includes("牛顿定律")) + 1;
	const outlineJson = JSON.stringify({ title: "物理大纲", topics: [{ title: "牛顿定律", line }] });
	const handbookJson = JSON.stringify({
		title: "牛顿定律讲义",
		outline: [
			{ title: "第一章 力", goal: "理解力" },
			{ title: "第二章 质量", goal: "理解质量" },
			{ title: "第三章 加速度", goal: "理解加速度" },
		],
	});
	nextTexts = [questionJson, outlineJson, handbookJson];
	const course: LearningCourse = { id: "course_fg", title: "前台测试", goal: "", minutes: 25, createdAt: 1 };
	const topic: LearningTopic = {
		id: "topic_fg", courseId: course.id, title: "牛顿定律", stage: "new",
		attempts: 0, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [],
	};
	const question = await generatePracticeQuestion(course, topic, undefined, new AbortController().signal);
	assert.equal(question.prompt, "前台出题测试？");
	const outline = await generateMaterialOutline({ sourceId: material.id, mode: "model" });
	assert.equal(outline.mode, "model");
	assert.deepEqual(outline.topics.map((entry) => entry.title), ["牛顿定律"]);
	const handbook = await createHandbook({ topic: "牛顿定律" });
	assert.equal(handbook.status, "outline");
	assert.equal(fetchCalls, 3, "三次前台直接流均实际派发");
	assert.ok(leaseRequests >= 3);
	const rows = readRows();
	assert.deepEqual(rows.map((row) => row.operation), ["practice_question", "material_outline", "handbook_outline"]);
	for (const row of rows) {
		assert.equal(row.model, `xai-subscription:${modelId}`);
		assert.equal(row.usage.inputTokens, 17);
		assert.equal(row.usage.outputTokens, 6);
	}
	// 订阅模型不能当作 API 美元计价：只记录实际 token 与模型身份。
	assert.equal(JSON.stringify(rows).includes("fixture-oauth-only"), false);
});

test("既有后台调用仍按 background 拒绝，不因前台修复被放宽", async () => {
	const beforeFetch = fetchCalls;
	const beforeRows = readRows().length;
	const engine = piEngineForSpec({ provider: "xai-subscription", id: modelId }, true);
	const result = await engine.streamFn(
		engine.model,
		normalizeContext({ messages: [{ role: "user", content: "后台任务", timestamp: 1 }] }),
		{},
	).result();
	assert.equal(result.stopReason, "error");
	assert.equal(fetchCalls, beforeFetch, "后台关闭时不得派发网络请求");
	assert.equal(readRows().length, beforeRows, "被拒绝的后台调用不产生伪造用量");
});
