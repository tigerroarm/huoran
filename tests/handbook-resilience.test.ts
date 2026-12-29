/**
 * 智能讲义生成的真实失败语义回归：模型未配置、provider 状态码、网络/流错误、
 * 超时/取消不悬挂、输出边界、失败持久化、保留已完成章节与重试恢复。
 * 全部离线运行；不读取用户 auth.json 或真实密钥。
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, afterEach, test } from "node:test";
import type { HandbookRecord } from "../src/core/index.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-handbook-resilience-"));
const dataDir = path.join(root, "data");
const previousEnv = new Map<string, string | undefined>();
for (const key of ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO", "OPENAI_API_KEY"]) {
	previousEnv.set(key, process.env[key]);
}
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.OPENAI_API_KEY = "offline-handbook-resilience-key";
delete process.env.LH_PUBLIC_DEMO;

let fetchImpl: (request: Request) => Promise<Response> | Response = async () => {
	throw new Error("Unexpected network in handbook resilience tests");
};
let fetchCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	fetchCalls += 1;
	const request = new Request(input, init);
	return fetchImpl(request);
};

const {
	HandbookGenerationError,
	createHandbook,
	generateNextChapter,
	readHandbook,
	writeHandbook,
} = await import("../src/server/huoran-handbooks.ts");
const { writeSettings } = await import("../src/store/settings.ts");
const { handbookMarkdown } = await import("../src/core/index.ts");
const { POST: createRoute } = await import("../app/api/huoran/handbooks/route.ts");
const { POST: chaptersRoute } = await import("../app/api/huoran/handbooks/[id]/chapters/route.ts");

after(() => {
	globalThis.fetch = originalFetch;
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

const usageFile = path.join(dataDir, "huoran", "model-usage.jsonl");
function readUsageRows(): any[] {
	if (!fs.existsSync(usageFile)) return [];
	return fs.readFileSync(usageFile, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
}
function clearUsage(): void {
	fs.rmSync(usageFile, { force: true });
}

function configureModel(): void {
	writeSettings({ version: 1, models: { strong: { model: { provider: "openai", id: "gpt-4o-mini" } } } });
}

function sseText(text: string, inputTokens = 17, outputTokens = 9): Response {
	const item = {
		type: "message",
		id: "msg_handbook_resilience",
		role: "assistant",
		status: "completed",
		content: [{ type: "output_text", text, annotations: [] }],
	};
	const events = [
		{ type: "response.created", response: { id: "resp_handbook_resilience", status: "in_progress" } },
		{ type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
		{ type: "response.output_item.done", output_index: 0, item },
		{
			type: "response.completed",
			response: {
				id: "resp_handbook_resilience",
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


function hangingSseResponse(): Response {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(`data: ${JSON.stringify({
				type: "response.created",
				response: { id: "resp_handbook_hang", status: "in_progress" },
			})}\n\n`));
		},
	});
	return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

function sseStreamError(message: string): Response {
	return new Response(`data: ${JSON.stringify({ type: "error", code: "server_error", message })}\n\n`, {
		headers: { "content-type": "text/event-stream" },
	});
}

function httpError(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
}

function makeRecord(id: string, completed = 1, total = 3): HandbookRecord {
	const outline = Array.from({ length: total }, (_, index) => ({
		title: `章节${index + 1}`,
		goal: `目标${index + 1}`,
	}));
	const chapters = Array.from({ length: completed }, (_, index) => ({
		id: `ch_${index + 1}_old`,
		index,
		title: `章节${index + 1}`,
		goal: `目标${index + 1}`,
		summary: `已有摘要${index + 1}`,
		blocks: [
			{ id: `blk_${index + 1}_a`, type: "section" as const, title: "已写好的内容", body: `已完成的第${index + 1}章正文。` },
			{ id: `blk_${index + 1}_b`, type: "section" as const, title: "另一节", body: "保持完整。" },
		],
		updatedAt: "2026-12-27T00:00:00.000Z",
		generatedBy: "model" as const,
	}));
	return {
		version: 1,
		id,
		title: "导数讲义",
		topic: "导数",
		status: completed >= total ? "ready" : "writing",
		outline,
		chapters,
		createdAt: "2026-12-27T00:00:00.000Z",
		updatedAt: "2026-12-27T00:00:00.000Z",
	};
}

function chapterJson(blocks = 2): string {
	return JSON.stringify({
		summary: "本章摘要",
		blocks: Array.from({ length: blocks }, (_, index) => ({
			type: "section",
			title: `小节${index + 1}`,
			body: `正文${index + 1}`,
		})),
	});
}

afterEach(() => {
	clearUsage();
	fetchImpl = async () => {
		throw new Error("Unexpected network in handbook resilience tests");
	};
});

test("未配置模型：创建明确失败不保存假大纲，章节失败持久化并保留已完成章节", async () => {
	writeSettings({ version: 1 });
	const before = fetchCalls;
	await assert.rejects(
		createHandbook({ topic: "极限" }),
		(error: unknown) => error instanceof HandbookGenerationError
			&& error.failure.code === "model_unconfigured"
			&& error.failure.stage === "outline"
			&& error.failure.retryable === false,
	);
	assert.equal(fetchCalls, before, "未配置模型不应发起网络请求");
	assert.equal(readUsageRows().length, 0, "未配置模型不伪造用量行");

	const createResponse = await createRoute(new Request("http://localhost/api/huoran/handbooks", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ topic: "极限" }),
	}));
	assert.equal(createResponse.status, 503);
	const createBody = await createResponse.json() as { error?: string; failure?: { code?: string }; handbook?: unknown };
	assert.equal(createBody.handbook, undefined);
	assert.equal(createBody.failure?.code, "model_unconfigured");
	assert.match(createBody.error ?? "", /还没有配置/);

	const record = writeHandbook(makeRecord("hb_unconf01", 1, 3));
	const result = await generateNextChapter(record.id);
	assert.ok(result);
	assert.equal(result.added, false);
	assert.equal(result.record.status, "failed");
	assert.equal(result.record.failure?.code, "model_unconfigured");
	assert.equal(result.record.failure?.stage, "chapter");
	assert.equal(result.record.chapters.length, 1);
	assert.equal(result.record.chapters[0]?.id, "ch_1_old");
	assert.equal(result.record.failure?.message, result.record.error);
	assert.equal(result.record.error?.includes("SECRET"), false);
	const persisted = readHandbook(record.id);
	assert.equal(persisted?.status, "failed");
	assert.equal(persisted?.failure?.code, "model_unconfigured");
	assert.equal(readUsageRows().length, 0);
});

test("provider 402/401/403/429 映射为 quota/auth/rate_limit，持久化安全消息且不泄露上游原文", async () => {
	configureModel();
	const cases: Array<{ status: number; body: unknown; code: string }> = [
		{ status: 402, body: { error: { message: "SECRET_QUOTA_BODY insufficient balance sk-live-secret" } }, code: "quota" },
		{ status: 401, body: { error: { message: "SECRET_AUTH_BODY Authorization: Bearer sk-secret" } }, code: "auth" },
		{ status: 403, body: { error: { message: "SECRET_FORBIDDEN_BODY /Users/alice/private" } }, code: "auth" },
		{ status: 429, body: { error: { message: "SECRET_RATE_BODY rate limit exceeded" } }, code: "rate_limit" },
	];
	for (const [index, entry] of cases.entries()) {
		clearUsage();
		const record = writeHandbook(makeRecord(`hb_status${index}`, 1, 3));
		fetchImpl = () => httpError(entry.status, entry.body);
		const result = await generateNextChapter(record.id);
		assert.ok(result);
		assert.equal(result.added, false);
		assert.equal(result.record.status, "failed");
		assert.equal(result.record.failure?.code, entry.code, `HTTP ${entry.status} 应映射为 ${entry.code}`);
		assert.equal(result.record.chapters.length, 1, "失败不得丢弃已完成章节");
		assert.equal(result.record.failure?.message.includes("SECRET"), false);
		const raw = fs.readFileSync(path.join(dataDir, "huoran", "handbooks", `${record.id}.json`), "utf8");
		for (const secret of ["SECRET_QUOTA_BODY", "SECRET_AUTH_BODY", "SECRET_FORBIDDEN_BODY", "SECRET_RATE_BODY", "sk-live-secret", "sk-secret", "/Users/alice"]) {
			assert.equal(raw.includes(secret), false, `持久化记录不得泄露 ${secret}`);
		}
		assert.equal(readUsageRows().length, 1, "失败也应只落一条用量记录");
	}

	// 402 同样用于创建目录：抛出 typed error 且不保存任何讲义。
	writeSettings({ version: 1 });
	configureModel();
	fetchImpl = () => httpError(402, { error: { message: "SECRET_CREATE_BALANCE" } });
	await assert.rejects(
		createHandbook({ topic: "余额" }),
		(error: unknown) => error instanceof HandbookGenerationError && error.failure.code === "quota" && error.failure.stage === "outline",
	);
});

test("上下文超限提示缩小范围并保存已完成章节，不泄露服务商原文", async () => {
	configureModel();
	clearUsage();
	const record = writeHandbook(makeRecord("hb_context01", 1, 3));
	fetchImpl = () => httpError(400, { error: {
		type: "exceed_context_size_error",
		message: "Prompt exceeds the available context size. SECRET_CONTEXT_BODY",
		n_prompt_tokens: 16708,
		n_ctx: 16384,
	} });
	const failed = await generateNextChapter(record.id);
	assert.equal(failed?.record.status, "failed");
	assert.equal(failed?.record.failure?.code, "too_large");
	assert.match(failed?.record.failure?.message ?? "", /缩小范围/);
	assert.equal(failed?.record.chapters.length, 1);
	const raw = fs.readFileSync(path.join(dataDir, "huoran", "handbooks", `${record.id}.json`), "utf8");
	assert.doesNotMatch(raw, /SECRET_CONTEXT_BODY|exceed_context_size_error|16708|16384/);
	assert.equal(readUsageRows().length, 1);
});

test("网络异常与流式 error 事件分别归类且失败后章节保留", async () => {
	configureModel();
	const networkRecord = writeHandbook(makeRecord("hb_network01", 1, 3));
	fetchImpl = async () => {
		throw new TypeError("fetch failed");
	};
	const network = await generateNextChapter(networkRecord.id);
	assert.equal(network?.record.status, "failed");
	assert.equal(network?.record.failure?.code, "network");
	assert.equal(network?.record.chapters.length, 1);

	const streamRecord = writeHandbook(makeRecord("hb_stream01", 1, 3));
	fetchImpl = () => sseStreamError("boom SECRET_STREAM_BODY");
	const stream = await generateNextChapter(streamRecord.id);
	assert.equal(stream?.record.status, "failed");
	assert.equal(stream?.record.failure?.code, "stream_error");
	assert.equal(stream?.record.chapters.length, 1);
	assert.equal(stream?.record.failure?.message.includes("SECRET"), false);
	assert.equal(fs.readFileSync(path.join(dataDir, "huoran", "handbooks", `${streamRecord.id}.json`), "utf8").includes("SECRET_STREAM_BODY"), false);

	// 未知 provider 错误归为安全的通用 provider_error，不误报 quota。
	const unknownRecord = writeHandbook(makeRecord("hb_unknown01", 1, 3));
	fetchImpl = () => httpError(418, { error: { message: "SECRET_UNKNOWN quota policy aside" } });
	const unknown = await generateNextChapter(unknownRecord.id);
	assert.equal(unknown?.record.status, "failed");
	assert.equal(unknown?.record.failure?.code, "provider_error");
	assert.equal(unknown?.record.failure?.message.includes("SECRET"), false);
	const unknownRaw = fs.readFileSync(path.join(dataDir, "huoran", "handbooks", `${unknownRecord.id}.json`), "utf8");
	assert.equal(unknownRaw.includes("SECRET_UNKNOWN"), false);
});

test("上游流悬挂（无视 signal）仍会超时或以 cancelled 失败收尾，并释放并发锁", async () => {
	configureModel();

	// 超时：响应流一直不结束，不监听 signal。
	fetchImpl = () => hangingSseResponse();
	let timeoutStarted = Date.now();
	await assert.rejects(
		createHandbook({ topic: "超时讲义" }, { timeoutMs: 40 }),
		(error: unknown) => error instanceof HandbookGenerationError && error.failure.code === "timeout",
	);
	const elapsed = Date.now() - timeoutStarted;
	assert.ok(elapsed < 2000, `超时不应悬挂，实际 ${elapsed}ms`);

	// 取消：正在生成的章节落为 failed/cancelled 并保留已完成章节，随后重试可立即继续。
	clearUsage();
	const record = writeHandbook(makeRecord("hb_cancel01", 1, 3));
	let started!: () => void;
	const startedPromise = new Promise<void>((resolve) => { started = resolve; });
	fetchImpl = () => {
		started();
		return hangingSseResponse();
	};
	const controller = new AbortController();
	const pending = generateNextChapter(record.id, { signal: controller.signal, timeoutMs: 10_000 });
	await startedPromise;
	const concurrent = await generateNextChapter(record.id);
	assert.equal(concurrent?.pending, true, "同一章并发请求应返回 pending 而不重复派发");
	await new Promise((resolve) => setTimeout(resolve, 10));
	const cancelStarted = Date.now();
	controller.abort();
	const cancelled = await pending;
	assert.ok(Date.now() - cancelStarted < 2000, "取消应快速返回");
	assert.equal(cancelled?.added, false);
	assert.equal(cancelled?.record.status, "failed");
	assert.equal(cancelled?.record.failure?.code, "cancelled");
	assert.equal(cancelled?.record.chapters.length, 1);
	assert.equal(cancelled?.record.chapters[0]?.id, "ch_1_old");
	assert.equal(readHandbook(record.id)?.failure?.code, "cancelled");
	assert.equal(readUsageRows().length, 1, "取消也要 finish 用量且只记一条");

	// 重试不再 pending，成功追加章节并清除 failure。
	fetchImpl = () => sseText(chapterJson());
	const retried = await generateNextChapter(record.id);
	assert.ok(retried);
	assert.equal(retried.pending, false);
	assert.equal(retried.added, true);
	assert.equal(retried.record.status, "writing");
	assert.equal(retried.record.chapters.length, 2);
	assert.equal(retried.record.chapters[0]?.id, "ch_1_old");
	assert.equal(retried.record.failure, undefined);
	assert.equal(retried.record.error, undefined);
	assert.equal(retried.record.chapters[1]?.generatedBy, "model");
});

test("输出超限、空文本、半截 JSON 与 blocks 不足都失败且绝不降级为模板章节", async () => {
	configureModel();
	const record = writeHandbook(makeRecord("hb_invalid01", 1, 3));
	const beforeChapter = record.chapters[0]!;
	const outputs: Array<{ label: string; response: () => Response; code: string }> = [
		{ label: "too_large", response: () => sseText("x".repeat(64_001)), code: "too_large" },
		{ label: "empty", response: () => sseText("   \n  "), code: "invalid_output" },
		{ label: "half-json", response: () => sseText('{"summary":"半截","blocks":[{"type":"section","title":"a","body":"b"}'), code: "invalid_output" },
		{ label: "few-blocks", response: () => sseText(JSON.stringify({ summary: "不足", blocks: [{ type: "section", title: "a", body: "b" }] })), code: "invalid_output" },
	];
	for (const item of outputs) {
		clearUsage();
		fetchImpl = item.response;
		const result = await generateNextChapter(record.id);
		assert.ok(result, item.label);
		assert.equal(result.added, false, item.label);
		assert.equal(result.record.status, "failed", item.label);
		assert.equal(result.record.failure?.code, item.code, item.label);
		assert.equal(result.record.chapters.length, 1, `${item.label} 不得追加模板章节`);
		assert.deepEqual(result.record.chapters[0], beforeChapter, `${item.label} 必须保留原已完成章节`);
		assert.equal(result.record.chapters.some((chapter) => chapter.generatedBy === "template"), false);
		assert.equal(readUsageRows().length, 1, `${item.label} 只记一条用量`);
	}

	// 重试成功：追加第二章并清除 failure，尚未到最后一章仍是 writing。
	fetchImpl = () => sseText(chapterJson(2));
	const second = await generateNextChapter(record.id);
	assert.equal(second?.record.status, "writing");
	assert.equal(second?.record.chapters.length, 2);
	assert.equal(second?.record.failure, undefined);
	assert.equal(second?.record.error, undefined);
	assert.equal(second?.record.chapters[1]?.generatedBy, "model");
	const raw = fs.readFileSync(path.join(dataDir, "huoran", "handbooks", `${record.id}.json`), "utf8");
	assert.equal(raw.includes("\"failure\""), false, "成功后 JSON 不应残留 failure");
	assert.equal(raw.includes("\"error\""), false, "成功后 JSON 不应残留 error");

	// 最后一章成功才 ready。
	fetchImpl = () => sseText(chapterJson(2));
	const third = await generateNextChapter(record.id);
	assert.equal(third?.record.status, "ready");
	assert.equal(third?.record.chapters.length, 3);
	assert.equal(third?.record.failure, undefined);
});

test("创建目录输出不合法时抛 typed error 且不保存假记录，API 返回可读 502 JSON", async () => {
	configureModel();
	const listingBefore = fs.readdirSync(path.join(dataDir, "huoran", "handbooks")).filter((name) => name.endsWith(".json")).length;
	fetchImpl = () => sseText('{"title":"半截目录","outline":[{"title":"一","goal":"a"}]}');
	await assert.rejects(
		createHandbook({ topic: "不合法目录" }),
		(error: unknown) => error instanceof HandbookGenerationError
			&& error.failure.code === "invalid_output"
			&& error.failure.stage === "outline",
	);
	fetchImpl = () => sseText('{"title":"两章","outline":[{"title":"一","goal":"a"},{"title":"二","goal":"b"}]}');
	await assert.rejects(
		createHandbook({ topic: "章节不足" }),
		(error: unknown) => error instanceof HandbookGenerationError && error.failure.code === "invalid_output",
	);

	fetchImpl = () => sseText("不是 JSON");
	const response = await createRoute(new Request("http://localhost/api/huoran/handbooks", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ topic: "坏目录" }),
	}));
	assert.equal(response.status, 502);
	const body = await response.json() as { error?: string; failure?: { code?: string; stage?: string }; handbook?: unknown };
	assert.equal(body.handbook, undefined);
	assert.equal(body.failure?.code, "invalid_output");
	assert.equal(body.failure?.stage, "outline");
	assert.match(body.error ?? "", /格式|解析/);
	const listingAfter = fs.readdirSync(path.join(dataDir, "huoran", "handbooks")).filter((name) => name.endsWith(".json")).length;
	assert.equal(listingAfter, listingBefore, "目录失败不得保存假讲义");
});

test("路由传递 request.signal：取消当前章节后持久化 cancelled，重试路由可继续并落盘", async () => {
	configureModel();
	const record = writeHandbook(makeRecord("hb_route001", 1, 3));
	let started!: () => void;
	const startedPromise = new Promise<void>((resolve) => { started = resolve; });
	fetchImpl = () => {
		started();
		return hangingSseResponse();
	};
	const controller = new AbortController();
	const routePromise = chaptersRoute(
		new Request(`http://localhost/api/huoran/handbooks/${record.id}/chapters`, {
			method: "POST",
			signal: controller.signal,
		}),
		{ params: Promise.resolve({ id: record.id }) },
	);
	await startedPromise;
	await new Promise((resolve) => setTimeout(resolve, 10));
	controller.abort();
	const abortResponse = await routePromise;
	const abortBody = await abortResponse.json() as { handbook?: HandbookRecord; added?: boolean };
	assert.equal(abortBody.handbook?.status, "failed");
	assert.equal(abortBody.handbook?.failure?.code, "cancelled");
	assert.equal(abortBody.handbook?.chapters.length, 1);
	assert.equal(readHandbook(record.id)?.failure?.code, "cancelled");

	// 重试 POST chapters 不带 index，从当前已完成章数继续。
	fetchImpl = () => sseText(chapterJson(2));
	const retryResponse = await chaptersRoute(
		new Request(`http://localhost/api/huoran/handbooks/${record.id}/chapters`, { method: "POST" }),
		{ params: Promise.resolve({ id: record.id }) },
	);
	assert.equal(retryResponse.status, 200);
	const retryBody = await retryResponse.json() as { handbook?: HandbookRecord; added?: boolean };
	assert.equal(retryBody.added, true);
	assert.equal(retryBody.handbook?.status, "writing");
	assert.equal(retryBody.handbook?.chapters.length, 2);
	assert.equal(retryBody.handbook?.failure, undefined);
});

test("整本讲义只重写指定一章，失败与重试保留两边的原文章节", async () => {
	configureModel();
	const record = writeHandbook(makeRecord("hb_rewrite01", 3, 3));
	const post = (body?: string) => chaptersRoute(
		new Request("http://localhost/api/huoran/handbooks/" + record.id + "/chapters", { method: "POST", body }),
		{ params: Promise.resolve({ id: record.id }) },
	);
	const before = fetchCalls;
	for (const malformed of ["null", "{", "[]", '{"index":null}', '{"index":0.5}', '{"index":-1}', '{"wrong":1}']) {
		assert.equal((await post(malformed)).status, 400);
	}
	assert.equal((await post('{"index":3}')).status, 404);
	assert.equal(fetchCalls, before);
	fetchImpl = () => sseText('{"summary":"坏","blocks":[]}');
	const failed = await (await post('{"index":1}')).json();
	assert.equal(failed.handbook.status, "failed");
	assert.equal(failed.handbook.failure.code, "invalid_output");
	assert.equal(failed.handbook.failure.chapterIndex, 1);
	assert.deepEqual(failed.handbook.chapters, record.chapters);
	assert.equal(failed.handbook.failure.message.includes("格式"), true);
	assert.deepEqual((await (await post()).json()).handbook, failed.handbook);
	assert.deepEqual(readHandbook(record.id), failed.handbook);

	fetchImpl = () => sseText(chapterJson(2));
	const retried = await (await post('{"index":1}')).json();
	assert.equal(retried.added, false);
	assert.equal(retried.pending, false);
	assert.equal(retried.handbook.status, "ready");
	assert.equal(retried.handbook.chapters.length, 3);
	assert.deepEqual(retried.handbook.chapters[0], record.chapters[0]);
	assert.notEqual(retried.handbook.chapters[1].id, record.chapters[1]!.id);
	assert.equal(retried.handbook.chapters[1].generatedBy, "model");
	assert.deepEqual(retried.handbook.chapters[2], record.chapters[2]);
	assert.equal(retried.handbook.failure, undefined);
	assert.deepEqual(readHandbook(record.id), retried.handbook);
});

test("历史 template 章节仍可读取、导出并保持兼容", () => {
	const legacy: HandbookRecord = {
		version: 1,
		id: "hb_legacy001",
		title: "旧离线骨架",
		topic: "旧主题",
		status: "failed",
		outline: [{ title: "旧章" , goal: "旧目标" }],
		chapters: [{
			id: "ch_1_legacy",
			index: 0,
			title: "旧章",
			goal: "旧目标",
			summary: "旧目标",
			blocks: [
				{ id: "blk_legacy_a", type: "section", title: "旧内容", body: "离线骨架正文。" },
				{ id: "blk_legacy_b", type: "quiz", question: "自测题", options: [{ label: "A", text: "选项" }], answer: "A" },
			],
			updatedAt: "2026-12-27T00:00:00.000Z",
			generatedBy: "template",
		}],
		createdAt: "2026-12-27T00:00:00.000Z",
		updatedAt: "2026-12-27T00:00:00.000Z",
		error: "旧失败信息",
	};
	writeHandbook(legacy);
	const loaded = readHandbook(legacy.id);
	assert.equal(loaded?.chapters[0]?.generatedBy, "template");
	const markdown = handbookMarkdown(legacy);
	assert.match(markdown, /离线骨架/);
	assert.match(markdown, /离线骨架正文/);
});
