/**
 * 独立模型调用用量记录的持久化、隐私、权限与直接流接入回归。
 * 数据目录与模型传输全部在临时目录和离线 fetch 夹具中完成。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AssistantMessage, AssistantMessageEvent, Usage } from "@earendil-works/pi-ai";
import type { LearningCourse, LearningTopic } from "../src/core/learning.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-lesson-usage-"));
const dataDir = path.join(root, "data");
const previousEnv = new Map<string, string | undefined>();
for (const key of ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "OPENAI_API_KEY"]) {
	previousEnv.set(key, process.env[key]);
}
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENAI_API_KEY = "offline-lesson-usage-test-key";
delete process.env.LH_PUBLIC_DEMO;

let fetchHandler: (request: Request) => Promise<Response> | Response = async () => {
	throw new Error("Unexpected network in lesson usage tests");
};
let networkCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	networkCalls += 1;
	const request = new Request(input, init);
	return fetchHandler(request);
};

const { trackLessonUsage, normalizeLessonModelId } = await import("../src/server/lesson-usage.ts");
const { markUnadmittedUsage } = await import("../src/agent/subscription-request-cycle.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { generatePracticeQuestion } = await import("../src/server/learning-generation.ts");
const { generateMaterialOutline, MaterialOutlineError } = await import("../src/server/material-outline.ts");
const { importLearningMaterial } = await import("../src/server/learning-materials.ts");
const { HandbookGenerationError, createHandbook, generateNextChapter } = await import("../src/server/huoran-handbooks.ts");
const { learningPost } = await import("../src/server/learning-http.ts");
const { withLedger } = await import("../src/server/learning-service.ts");
const { LearningError } = await import("../src/server/learning-session.ts");

after(() => {
	globalThis.fetch = originalFetch;
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

const usageFile = path.join(dataDir, "huoran", "model-usage.jsonl");

function usage(overrides: Partial<Usage> = {}): Usage {
	return {
		input: 12,
		output: 3,
		cacheRead: 2,
		cacheWrite: 4,
		cacheWrite1h: 1,
		reasoning: 1,
		totalTokens: 21,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		...overrides,
	};
}

function assistantMessage(value: Usage, stopReason: AssistantMessage["stopReason"] = "stop", secret = "SECRET_ASSISTANT_TEXT"): AssistantMessage {
	return {
		role: "assistant",
		api: "openai-responses",
		provider: "openai",
		model: "gpt-4o-mini",
		content: [{ type: "text", text: secret }],
		stopReason,
		timestamp: Date.now(),
		usage: value,
		...(stopReason === "error" ? { errorMessage: secret } : {}),
	};
}

function doneEvent(message: AssistantMessage): AssistantMessageEvent {
	return { type: "done", reason: "stop", message };
}

function errorEvent(message: AssistantMessage, reason: "error" | "aborted" = "error"): AssistantMessageEvent {
	return { type: "error", reason, error: message };
}

function readRows(): any[] {
	if (!fs.existsSync(usageFile)) return [];
	return fs.readFileSync(usageFile, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
}

function clearRows(): void {
	fs.rmSync(usageFile, { force: true });
}

function sseResponse(text: string, inputTokens = 11, outputTokens = 7): Response {
	const item = {
		type: "message",
		id: "msg_lesson_usage",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text, annotations: [] }],
	};
	const events = [
		{ type: "response.created", response: { id: "resp_lesson_usage", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: {
				id: "resp_lesson_usage",
				status: "completed",
				output: [item],
				usage: { input_tokens: inputTokens, output_tokens: outputTokens, total_tokens: inputTokens + outputTokens },
			},
		},
	];
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

test("终态 token 映射与聊天同口径；错误/中止/未准入/无终态只记缺失，不写伪零或隐私内容", () => {
	clearRows();
	const model = { provider: "openai", id: "gpt-4o-mini" };
	const normal = trackLessonUsage("practice_question", model);
	normal.observe(doneEvent(assistantMessage(usage(), "stop", "SECRET_PROMPT_OR_OUTPUT")));
	normal.finish();
	normal.finish();

	const zeroError = trackLessonUsage("material_outline", model);
	zeroError.observe(errorEvent(assistantMessage(usage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0 }), "error", "SECRET_ERROR_TEXT")));
	zeroError.finish();

	const aborted = trackLessonUsage("handbook_outline", model);
	aborted.observe(errorEvent(assistantMessage(usage({ input: 22, output: 9 }), "aborted", "SECRET_ABORT_TEXT"), "aborted"));
	aborted.finish();

	const missing = trackLessonUsage("handbook_chapter", model);
	missing.finish();

	const positiveError = trackLessonUsage("practice_question", model);
	positiveError.observe(errorEvent(assistantMessage(usage({ input: 5, output: 2, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0 }), "error", "SECRET_POSITIVE_ERROR")));

	const unadmittedUsage = usage({ input: 99, output: 88 });
	markUnadmittedUsage(unadmittedUsage);
	const unadmitted = trackLessonUsage("practice_question", model);
	unadmitted.observe(doneEvent(assistantMessage(unadmittedUsage, "stop", "SECRET_UNADMITTED")));
	unadmitted.finish();

	const unsafe = trackLessonUsage("practice_question", { provider: "evil provider", id: "SECRET\nMODEL" });
	unsafe.observe(doneEvent(assistantMessage(usage())));
	unsafe.finish();

	const rows = readRows();
	assert.equal(rows.length, 7, "每调用只追加一行，重复 finish/observe 不重复");
	assert.deepEqual(Object.keys(rows[0]!).sort(), ["at", "id", "model", "operation", "usage"]);
	assert.match(rows[0]!.id, /^call_[0-9a-f-]{36}$/);
	assert.equal(Number.isFinite(Date.parse(rows[0]!.at)), true);
	assert.equal(rows[0]!.operation, "practice_question");
	assert.equal(rows[0]!.model, "openai:gpt-4o-mini");
	assert.deepEqual(rows[0]!.usage, {
		inputTokens: 12,
		outputTokens: 3,
		cacheReadTokens: 2,
		cacheWriteTokens: 4,
		cacheWrite1hTokens: 1,
		reasoningTokens: 1,
	});
	assert.equal(rows[0]!.usage.inputTokens, 12);
	assert.deepEqual(rows[1]!.usage, {}, "错误占位全零 usage 不虚报零");
	assert.deepEqual(rows[2]!.usage, {}, "中止终态不虚报 token");
	assert.deepEqual(rows[3]!.usage, {}, "没有终态也要记缺失行");
	assert.deepEqual(rows[4]!.usage, {
		inputTokens: 5,
		outputTokens: 2,
		cacheReadTokens: 0,
		cacheWriteTokens: 0,
		cacheWrite1hTokens: 0,
		reasoningTokens: 0,
	});
	assert.deepEqual(rows[5]!.usage, {}, "未准入用量不得记成实际 token");
	assert.equal(rows[6]!.model, "unknown:unsafe-model");
	assert.equal(normalizeLessonModelId("openai", "gpt-4o-mini"), "openai:gpt-4o-mini");
	const serialized = fs.readFileSync(usageFile, "utf8");
	for (const secret of ["SECRET_PROMPT_OR_OUTPUT", "SECRET_ERROR_TEXT", "SECRET_ABORT_TEXT", "SECRET_POSITIVE_ERROR", "SECRET_UNADMITTED", "SECRET", "evil provider"]) {
		assert.equal(serialized.includes(secret), false, `日志不得包含 ${secret}`);
	}
	assert.equal(fs.statSync(usageFile).mode & 0o777, 0o600);
});

test("模型 ID 允许真实 pi-ai 形态，拒绝 URL、凭据、密钥与敏感路径且不回显", () => {
	const valid: Array<[string, string, string]> = [
		["openai", "gpt-4o-mini", "openai:gpt-4o-mini"],
		["anthropic", "claude-haiku-4-5-20251001", "anthropic:claude-haiku-4-5-20251001"],
		["openrouter", "openai/gpt-4o-mini", "openrouter:openai/gpt-4o-mini"],
		["openrouter", "anthropic/claude-3.5-sonnet:beta", "openrouter:anthropic/claude-3.5-sonnet:beta"],
		["openrouter", "~anthropic/claude-sonnet-latest", "openrouter:~anthropic/claude-sonnet-latest"],
		["openrouter", "vendor/model:free", "openrouter:vendor/model:free"],
		["baseten", "deepseek-ai/DeepSeek-V4.1-Flash-1017", "baseten:deepseek-ai/DeepSeek-V4.1-Flash-1017"],
		["cloudflare-workers-ai", "@cf/meta/llama-3.3-70b-instruct-fp8-fast", "cloudflare-workers-ai:@cf/meta/llama-3.3-70b-instruct-fp8-fast"],
		["cloudflare-ai-gateway", "workers-ai/@cf/openai/gpt-oss-120b", "cloudflare-ai-gateway:workers-ai/@cf/openai/gpt-oss-120b"],
		["amazon-bedrock", "us.anthropic.claude-haiku-4-5-20251001-v1:0", "amazon-bedrock:us.anthropic.claude-haiku-4-5-20251001-v1:0"],
		["google", "gemini-2.5-pro-preview-05-06", "google:gemini-2.5-pro-preview-05-06"],
		["ollama", "llama3:8b", "ollama:llama3:8b"],
		["custom", "qwen2.5:7b", "custom:qwen2.5:7b"],
		["custom", "deepseek-r1:8b", "custom:deepseek-r1:8b"],
		["custom", "model@20250101", "custom:model@20250101"],
		["xai-subscription", "grok-4.1", "xai-subscription:grok-4.1"],
	];
	for (const [provider, id, expected] of valid) {
		assert.equal(normalizeLessonModelId(provider, id), expected, `${provider}:${id} 不应被误杀`);
	}
	const unsafe = [
		"https://host/foo",
		"http://user:secret@host/foo",
		"user:secret@host",
		"user:secret@host/path",
		"api.example.com/v1/models",
		"localhost:11434/v1",
		"users/alice/.ssh/id_rsa",
		"home/alice/.aws/credentials",
		"owner/sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX",
		"gateway/" + "oc_sk_" + "x".repeat(24),
		"sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
		"sk-proj-abcdefghijklmnopqrstuvwxyz012345",
		"ghp_abcdefghijklmnopqrstuvwxyz1234567890",
		"github_pat_abcdefghijklmnopqrstuvwxyz123456",
		"AKIAIOSFODNN7EXAMPLE",
		"AIzaSyA1234567890abcdefghijklmnopqrs",
		"xoxb-1234567890-abcdefghijkl",
		"hf_abcdefghijklmnopqrstuvwxyz",
		"eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwxyz",
	];
	for (const id of unsafe) {
		assert.equal(normalizeLessonModelId("openai", id), "openai:unsafe-model", `应拒绝 ${id}`);
	}
	assert.equal(
		normalizeLessonModelId("sk-proj-abcdefghijklmnopqrstuvwxyz", "gpt-4o-mini"),
		"unknown:gpt-4o-mini",
		"provider 中的密钥同样不得进入日志",
	);

	clearRows();
	const secretModel = "sk-proj-SECRETMODELKEY0123456789";
	const tracker = trackLessonUsage("practice_question", { provider: "openai", id: secretModel });
	tracker.observe(doneEvent(assistantMessage(usage())));
	tracker.finish();
	const rows = readRows();
	assert.equal(rows.length, 1);
	assert.equal(rows[0]!.model, "openai:unsafe-model");
	const serialized = fs.readFileSync(usageFile, "utf8");
	assert.equal(serialized.includes(secretModel), false);
	assert.equal(serialized.includes("SECRETMODELKEY"), false);
	clearRows();
});

test("日志保护权限与符号链接，统计失败不抛错且不修改链接目标", () => {
	clearRows();
	const first = trackLessonUsage("practice_question", { provider: "openai", id: "gpt-4o-mini" });
	first.observe(doneEvent(assistantMessage(usage())));
	fs.chmodSync(usageFile, 0o644);
	const second = trackLessonUsage("practice_question", { provider: "openai", id: "gpt-4o-mini" });
	second.observe(doneEvent(assistantMessage(usage())));
	assert.equal(fs.statSync(usageFile).mode & 0o777, 0o600, "已有文件权限应收敛为 0600");

	const outside = path.join(root, "outside-usage-sentinel.txt");
	fs.writeFileSync(outside, "keep outside sentinel");
	fs.rmSync(usageFile);
	fs.symlinkSync(outside, usageFile);
	assert.doesNotThrow(() => {
		const linked = trackLessonUsage("material_outline", { provider: "openai", id: "gpt-4o-mini" });
		linked.observe(doneEvent(assistantMessage(usage())));
		linked.finish();
	});
	assert.equal(fs.readFileSync(outside, "utf8"), "keep outside sentinel");
	assert.equal(fs.lstatSync(usageFile).isSymbolicLink(), true);
	fs.unlinkSync(usageFile);

	const hardlinkTarget = path.join(root, "outside-hardlink-sentinel.txt");
	fs.writeFileSync(hardlinkTarget, "keep hardlink sentinel");
	fs.linkSync(hardlinkTarget, usageFile);
	assert.doesNotThrow(() => {
		const hardlinked = trackLessonUsage("material_outline", { provider: "openai", id: "gpt-4o-mini" });
		hardlinked.observe(doneEvent(assistantMessage(usage())));
		hardlinked.finish();
	});
	assert.equal(fs.readFileSync(hardlinkTarget, "utf8"), "keep hardlink sentinel");
	fs.unlinkSync(usageFile);
});

test("出题成功、格式失败与重复校验失败都记录实际终态 token，统计失败不中断学习", async () => {
	clearRows();
	writeSettings({ version: 1, models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" } } } });
	const created = await learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ action: "create", course: { title: "用量测试", goal: "记录实际 token", minutes: 25, topics: ["极限"] } }),
	}));
	assert.equal(created.status, 200);
	const { courseId } = await created.json() as { courseId: string };
	const loaded = withLedger((store) => ({
		course: store.course(courseId)!,
		topic: store.topics(courseId)[0]!,
	}));
	const questionJson = JSON.stringify({
		prompt: "下列哪项是导数的定义？",
		options: ["增量比的极限", "函数值", "面积"],
		answer: 0,
		hint: "看极限过程",
		explanation: "导数是函数增量与自变量增量之比在增量趋于零时的极限。",
		errors: ["", "把函数值当导数", "把面积当导数"],
	});
	fetchHandler = () => sseResponse(questionJson, 13, 8);
	const question = await generatePracticeQuestion(loaded.course, loaded.topic, undefined, new AbortController().signal);
	assert.equal(question.prompt, "下列哪项是导数的定义？");
	let rows = readRows();
	assert.equal(rows.length, 1);
	assert.equal(rows[0]!.operation, "practice_question");
	assert.equal(rows[0]!.model, "openai:gpt-4o-mini");
	assert.equal(rows[0]!.usage.inputTokens, 13);
	assert.equal(rows[0]!.usage.outputTokens, 8);

	fetchHandler = () => sseResponse("不是合法 JSON", 14, 9);
	await assert.rejects(
		generatePracticeQuestion(loaded.course, loaded.topic, undefined, new AbortController().signal),
		(error: unknown) => error instanceof LearningError && error.status === 422,
	);
	rows = readRows();
	assert.equal(rows.length, 2, "成功后格式校验失败仍保留终态用量");
	assert.equal(rows[1]!.usage.inputTokens, 14);
	assert.equal(rows[1]!.usage.outputTokens, 9);

	clearRows();
	const generate = (topicId: string) => learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ action: "generate", topicId }),
	}));
	fetchHandler = () => sseResponse(questionJson, 15, 6);
	const first = await generate(loaded.topic.id);
	assert.equal(first.status, 200);
	fetchHandler = () => sseResponse(questionJson, 16, 7);
	const duplicate = await generate(loaded.topic.id);
	assert.equal(duplicate.status, 409);
	rows = readRows();
	assert.equal(rows.length, 2, "重复题校验失败前已记录该次实际用量");
	assert.equal(rows[0]!.usage.inputTokens, 15);
	assert.equal(rows[1]!.usage.inputTokens, 16);

	// 统计日志被替换成符号链接时，生成仍成功且不触碰链接目标。
	clearRows();
	const outside = path.join(root, "outside-during-generation.txt");
	fs.writeFileSync(outside, "keep generation sentinel");
	fs.symlinkSync(outside, usageFile);
	try {
		fetchHandler = () => sseResponse(JSON.stringify({ ...JSON.parse(questionJson), prompt: "另一道独立题" }), 17, 4);
		const response = await generate(loaded.topic.id);
		assert.equal(response.status, 200, "统计写入失败不能中断学习");
		assert.equal(fs.readFileSync(outside, "utf8"), "keep generation sentinel");
	} finally {
		fs.unlinkSync(usageFile);
	}
});

test("模型提纲成功/格式校验失败/传输异常分别记实际用量、实际用量与缺失", async () => {
	clearRows();
	writeSettings({ version: 1, models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" } } } });
	const text = "# 资料标题\n\n## 导数\n\n导数描述变化率。";
	const material = await importLearningMaterial(new File([new TextEncoder().encode(text)], "资料.md"));
	const lines = text.split("\n");
	const line = lines.findIndex((entry) => entry.includes("导数描述变化率")) + 1;

	fetchHandler = () => sseResponse(JSON.stringify({ title: "资料大纲", topics: [{ title: "导数", line }] }), 21, 10);
	const outline = await generateMaterialOutline({ sourceId: material.id, mode: "model" });
	assert.equal(outline.mode, "model");
	assert.deepEqual(outline.topics.map((topic) => topic.title), ["导数"]);
	let rows = readRows();
	assert.equal(rows.length, 1);
	assert.equal(rows[0]!.operation, "material_outline");
	assert.equal(rows[0]!.usage.inputTokens, 21);
	assert.equal(rows[0]!.usage.outputTokens, 10);

	fetchHandler = () => sseResponse("不是 JSON 大纲", 22, 11);
	await assert.rejects(
		generateMaterialOutline({ sourceId: material.id, mode: "model" }),
		(error: unknown) => error instanceof MaterialOutlineError && error.status === 502,
	);
	rows = readRows();
	assert.equal(rows.length, 2);
	assert.equal(rows[1]!.usage.inputTokens, 22);
	assert.equal(rows[1]!.usage.outputTokens, 11);

	fetchHandler = async () => { throw new Error("offline transport failed"); };
	await assert.rejects(
		generateMaterialOutline({ sourceId: material.id, mode: "model" }),
		(error: unknown) => error instanceof MaterialOutlineError && error.status === 502,
	);
	rows = readRows();
	assert.equal(rows.length, 3);
	assert.deepEqual(rows[2]!.usage, {}, "异常调用记录缺失而不是伪零");
});

test("讲义目录与章节的单独模型调用分别落一条实际终态用量", async () => {
	clearRows();
	writeSettings({ version: 1, models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" } } } });
	fetchHandler = () => sseResponse(JSON.stringify({
		title: "极限讲义",
		outline: [
			{ title: "第一章 极限是什么", goal: "说清极限定义" },
			{ title: "第二章 怎么求极限", goal: "会求常见极限" },
			{ title: "第三章 易错点", goal: "识别常见误区" },
		],
	}), 31, 12);
	const handbook = await createHandbook({ topic: "极限" });
	assert.equal(handbook.status, "outline");
	let rows = readRows();
	assert.equal(rows.length, 1);
	assert.equal(rows[0]!.operation, "handbook_outline");
	assert.equal(rows[0]!.usage.inputTokens, 31);
	assert.equal(rows[0]!.usage.outputTokens, 12);

	fetchHandler = () => sseResponse("{\"summary\":\"坏章节\"}", 32, 13);
	const failed = await generateNextChapter(handbook.id);
	assert.ok(failed);
	assert.equal(failed.added, false);
	assert.equal(failed.record.status, "failed");
	assert.equal(failed.record.failure?.code, "invalid_output");
	rows = readRows();
	assert.equal(rows.length, 2);
	assert.equal(rows[1]!.operation, "handbook_chapter");
	assert.equal(rows[1]!.usage.inputTokens, 32);
	assert.equal(rows[1]!.usage.outputTokens, 13);
	assert.equal(networkCalls > 0, true);

	fetchHandler = () => sseResponse(JSON.stringify({
		summary: "本章摘要",
		blocks: [
			{ type: "section", title: "小节一", body: "正文一" },
			{ type: "section", title: "小节二", body: "正文二" },
		],
	}), 33, 14);
	const next = await generateNextChapter(handbook.id);
	assert.ok(next);
	assert.equal(next.added, true);
	assert.equal(next.record.failure, undefined);
	rows = readRows();
	assert.equal(rows.length, 3);
	assert.equal(rows[2]!.operation, "handbook_chapter");
	assert.equal(rows[2]!.usage.inputTokens, 33);
	assert.equal(rows[2]!.usage.outputTokens, 14);

	// 未配置模型时没有实际调用，也不伪造记录；创建目录明确失败。
	clearRows();
	writeSettings({ version: 1 });
	await assert.rejects(
		createHandbook({ topic: "无模型" }),
		(error: unknown) => error instanceof HandbookGenerationError && error.failure.code === "model_unconfigured",
	);
	assert.equal(readRows().length, 0);
});
