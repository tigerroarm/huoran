/**
 * 文字连接验证的后端测试：严格空请求体、公开示范门禁、仅用已保存 strong、
 * 禁止外部 CLI/订阅提供方、并发/重复防误扣费、超时/取消、错误分类脱敏。
 * 全部使用离线假引擎，不访问网络或真实凭据。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import type { AssistantMessageEvent, Model, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import type { PiEngine, ResolvedModelSpec } from "../src/agent/models.ts";
import type { EffectiveSlot } from "../src/core/settings-resolution.ts";
import type { LearningConnectionDeps } from "../src/server/learning-connection.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-learning-connection-"));
const authFile = path.join(scratch, "auth.json");
const originalEnv = process.env;
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	HOME: scratch,
	LH_DATA_DIR: scratch,
	LH_AUTH_FILE: authFile,
	LH_IGNORE_ENV_KEYS: "1",
};
const FIXTURE_KEY = "sk-fixture-openrouter-1234567890";
writeAuth(FIXTURE_KEY);

const {
	CONNECTION_CHECK_MAX_TOKENS,
	verifyLearningConnection,
} = await import("../src/server/learning-connection.ts");
const route = await import("../app/api/huoran/connection/route.ts");
const { writeSettings } = await import("../src/store/settings.ts");

const savedStrong: EffectiveSlot = {
	provider: "openrouter",
	id: "fixture/saved-model",
	thinkingLevel: "low",
};

interface FakeCall {
	spec: ResolvedModelSpec;
	model: PiEngine["model"];
	context: TranscriptContext;
	options: SimpleStreamOptions;
}

function writeAuth(key?: string): void {
	fs.writeFileSync(authFile, JSON.stringify(key ? { OPENROUTER_API_KEY: key } : {}));
}

function setStrong(strong: EffectiveSlot | null): void {
	writeSettings({ version: 1, models: strong ? { strong: { model: { provider: strong.provider, id: strong.id }, ...(strong.thinkingLevel ? { thinkingLevel: strong.thinkingLevel } : {}) } } : {} });
}

function postRequest(body = "{}", signal?: AbortSignal): Request {
	const init: RequestInit = { method: "POST", headers: { "content-type": "application/json" } };
	if (body !== null) init.body = body;
	if (signal) init.signal = signal;
	return new Request("http://localhost:3000/api/huoran/connection", init);
}

const streamOf = (items: unknown[]): AsyncIterable<AssistantMessageEvent> =>
	(async function* () {
		for (const item of items) yield item as AssistantMessageEvent;
	})();

const doneEvent = {
	type: "done",
	reason: "stop",
	message: { role: "assistant", content: [{ type: "text", text: "OK" }], stopReason: "stop" },
};
const errorEvent = (errorMessage: string) => ({
	type: "error",
	reason: "error",
	error: { role: "assistant", content: [], stopReason: "error", errorMessage },
});

function fakeEngine(spec: ResolvedModelSpec, calls: FakeCall[], produce: (call: FakeCall) => AsyncIterable<AssistantMessageEvent>): PiEngine {
	return {
		model: { provider: spec.provider, id: spec.id } as unknown as Model<never> as PiEngine["model"],
		level: "low",
		streamFn: (model, context, options) => {
			const call: FakeCall = { spec, model, context, options: options ?? {} };
			calls.push(call);
			return produce(call) as unknown as ReturnType<PiEngine["streamFn"]>;
		},
	};
}

function depsFor(
	strong: EffectiveSlot,
	calls: FakeCall[],
	specs: ResolvedModelSpec[],
	produce: (call: FakeCall) => AsyncIterable<AssistantMessageEvent>,
	extra: Partial<LearningConnectionDeps> = {},
): LearningConnectionDeps {
	return {
		readStrong: () => strong,
		keyPresent: () => true,
		engineForSpec: (spec) => {
			specs.push(spec);
			return fakeEngine(spec, calls, produce);
		},
		...extra,
	};
}

function deferred<T = void>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	const promise = new Promise<T>((r) => { resolve = r; });
	return { promise, resolve };
}

beforeEach(() => {
	writeAuth(FIXTURE_KEY);
	delete process.env.LH_PUBLIC_DEMO;
	delete process.env.VERCEL;
	delete process.env.VERCEL_ENV;
});
afterEach(() => {
	delete process.env.LH_PUBLIC_DEMO;
	delete process.env.VERCEL;
	delete process.env.VERCEL_ENV;
});
after(() => {
	process.env = originalEnv;
	fs.rmSync(scratch, { recursive: true, force: true });
});

describe("POST /api/huoran/connection request and gates", () => {
	it("accepts only a strict empty JSON object and rejects URL/key/model fields before reading settings", async () => {
		let readStrong = 0, keyPresent = 0, engine = 0;
		const deps: LearningConnectionDeps = {
			readStrong: () => { readStrong++; return savedStrong; },
			keyPresent: () => { keyPresent++; return true; },
			engineForSpec: () => { engine++; throw new Error("must not run"); },
		};
		for (const body of [
			"", "{", "[]", "null", '"text"', "1", "true",
			'{"url":"https://evil.example/v1"}', '{"apiKey":"sk-evil"}',
			'{"baseUrl":"http://127.0.0.1:9"}', '{"model":"other"}', '{"foo":null}',
		]) {
			const response = await verifyLearningConnection(postRequest(body), deps);
			assert.equal(response.status, 400, body);
			assert.equal(response.headers.get("cache-control"), "no-store");
			const payload = await response.json() as Record<string, unknown>;
			assert.deepEqual(Object.keys(payload).sort(), ["code", "error", "ok"], body);
			assert.equal(payload.ok, false);
			assert.equal(payload.code, "invalid_request");
			assert.match(String(payload.error), /空/);
		}
		// 路由本身也返回同样的严格形状（不依赖 Next 的自动 405 逻辑）。
		const viaRoute = await route.POST(postRequest('{"url":"https://evil.example/v1"}'));
		assert.equal(viaRoute.status, 400);
		assert.equal((await viaRoute.json() as { code: string }).code, "invalid_request");
		assert.equal(readStrong, 0);
		assert.equal(keyPresent, 0);
		assert.equal(engine, 0);
	});

	it("refers public demo and hosted deployments without touching models or keys", async () => {
		writeAuth(FIXTURE_KEY);
		for (const env of [
			{ LH_PUBLIC_DEMO: "1" },
			{ VERCEL: "1" },
			{ VERCEL_ENV: "production" },
		] as Record<string, string>[]) {
			Object.assign(process.env, env);
			let touched = 0;
			const response = await verifyLearningConnection(postRequest(), {
				readStrong: () => { touched++; return savedStrong; },
				keyPresent: () => { touched++; return true; },
				engineForSpec: () => { touched++; throw new Error("must not run"); },
			});
			assert.equal(response.status, 403, JSON.stringify(env));
			const payload = await response.json() as { ok: boolean; code: string; error: string };
			assert.equal(payload.ok, false);
			assert.equal(payload.code, "public_demo");
			assert.match(payload.error, /公开示范/);
			assert.equal(touched, 0);
			for (const key of Object.keys(env)) delete process.env[key];
		}
		const viaRoute = await verifyLearningConnection(postRequest(), { publicDemo: () => true });
		assert.equal(viaRoute.status, 403);
	});

	it("reports not configured for a missing strong slot or missing key without calling the engine", async () => {
		const calls: FakeCall[] = [];
		const specs: ResolvedModelSpec[] = [];
		let engine = 0;
		const missingModel = await verifyLearningConnection(postRequest(), {
			readStrong: () => null,
			keyPresent: () => { throw new Error("must not check key"); },
			engineForSpec: () => { engine++; throw new Error("must not run"); },
		});
		assert.equal(missingModel.status, 503);
		const missingModelBody = await missingModel.json() as { ok: boolean; code: string; error: string };
		assert.equal(missingModelBody.ok, false);
		assert.equal(missingModelBody.code, "not_configured");
		assert.match(missingModelBody.error, /文字模型/);
		assert.doesNotMatch(missingModelBody.error, /strong/);

		const missingKey = await verifyLearningConnection(postRequest(), {
			readStrong: () => savedStrong,
			keyPresent: () => false,
			engineForSpec: () => { engine++; throw new Error("must not run"); },
		});
		assert.equal(missingKey.status, 503);
		const missingKeyBody = await missingKey.json() as { code: string; error: string };
		assert.equal(missingKeyBody.code, "not_configured");
		assert.match(missingKeyBody.error, /密钥/);
		assert.equal(engine, 0);
		assert.deepEqual(calls, []);
		assert.deepEqual(specs, []);
	});

	it("refuses external CLI, subscription and unsupported providers before engine/key access", async () => {
		for (const provider of [
			"claude-code", "chatgpt", "github-copilot-subscription", "xai-subscription",
			"openai-codex", "github-copilot", "amazon-bedrock",
		]) {
			let keyChecks = 0, engine = 0;
			const response = await verifyLearningConnection(postRequest(), {
				readStrong: () => ({ provider, id: "fixture-model" }),
				keyPresent: () => { keyChecks++; return true; },
				engineForSpec: () => { engine++; throw new Error("must not start"); },
			});
			assert.equal(response.status, 503, provider);
			const payload = await response.json() as { ok: boolean; code: string; error: string };
			assert.equal(payload.ok, false);
			assert.equal(payload.code, "model_unavailable");
			assert.match(payload.error, /文字模型/);
			assert.doesNotMatch(payload.error, /strong/);
			assert.equal(keyChecks, 0, provider);
			assert.equal(engine, 0, provider);
		}
	});

	it("uses saved effectiveSettings strong and a bounded deterministic text handshake", async () => {
		setStrong(savedStrong);
		const calls: FakeCall[] = [];
		const specs: ResolvedModelSpec[] = [];
		const response = await verifyLearningConnection(postRequest(), {
			engineForSpec: (spec) => {
				specs.push(spec);
				return fakeEngine(spec, calls, () => streamOf([
					{ type: "text_delta", delta: "OK" },
					doneEvent,
				]));
			},
		});
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		const payload = await response.json() as Record<string, unknown>;
		assert.deepEqual(Object.keys(payload).sort(), ["elapsedMs", "model", "ok", "provider"]);
		assert.equal(payload.ok, true);
		assert.equal(payload.provider, "openrouter");
		assert.equal(payload.model, "fixture/saved-model");
		assert.equal(typeof payload.elapsedMs, "number");
		assert.ok(Number.isInteger(payload.elapsedMs) && (payload.elapsedMs as number) >= 0);

		assert.equal(specs.length, 1);
		assert.deepEqual(specs[0], { provider: "openrouter", id: "fixture/saved-model", thinkingLevel: "low" });
		assert.equal(calls.length, 1);
		const call = calls[0]!;
		const system = call.context.messages.find((message) => message.role === "system");
		const user = call.context.messages.find((message) => message.role === "user");
		assert.match(String(system?.content), /connection check/i);
		assert.match(String(user?.content), /OK/);
		assert.equal(call.options.temperature, 0);
		assert.equal(call.options.maxRetries, 0);
		assert.ok(call.options.maxTokens && call.options.maxTokens <= CONNECTION_CHECK_MAX_TOKENS && call.options.maxTokens <= 64);
		assert.equal(call.options.signal?.aborted, false);
		assert.match(call.options.sessionId ?? "", /^connection_check_[0-9a-f-]{36}$/);
	});

	it("ignores client-supplied query/header URL or key values and always uses saved strong", async () => {
		writeSettings({ version: 1, models: { strong: { model: { provider: "openrouter", id: "fixture/saved-model" } } } });
		const calls: FakeCall[] = [];
		const specs: ResolvedModelSpec[] = [];
		const response = await verifyLearningConnection(new Request(
			"http://localhost:3000/api/huoran/connection?baseUrl=https://evil.example/v1&apiKey=sk-client-secret",
			{
				method: "POST",
				headers: { "content-type": "application/json", "x-api-key": "sk-client-secret", "x-base-url": "https://evil.example/v1" },
				body: "{}",
			},
		), {
			engineForSpec: (spec) => {
				specs.push(spec);
				return fakeEngine(spec, calls, () => streamOf([doneEvent]));
			},
		});
		assert.equal(response.status, 200);
		const payload = await response.json() as { provider: string; model: string };
		assert.equal(payload.provider, "openrouter");
		assert.equal(payload.model, "fixture/saved-model");
		assert.deepEqual(specs, [{ provider: "openrouter", id: "fixture/saved-model" }]);
		assert.equal(calls.length, 1);
		assert.equal(JSON.stringify(calls[0]!.options).includes("sk-client-secret"), false);
	});

	it("also treats a done event with text content as success", async () => {
		const calls: FakeCall[] = [];
		const response = await verifyLearningConnection(postRequest(), depsFor(savedStrong, calls, [], () => streamOf([doneEvent])));
		assert.equal(response.status, 200);
		assert.equal((await response.json() as { ok: boolean }).ok, true);
		assert.equal(calls.length, 1);
	});
});

describe("error classification without sensitive details", () => {
	const cases: Array<{ raw: string; code: string; status: number; mode?: "throw" | "event" }> = [
		{ raw: "401 Unauthorized: invalid api key sk-secret-key https://secret.example", code: "invalid_key", status: 401 },
		{ raw: "403 Forbidden: Incorrect API key provided", code: "invalid_key", status: 401 },
		{ raw: "402 Payment Required: balance exhausted", code: "insufficient_balance", status: 402 },
		{ raw: "429 insufficient_quota: credit balance too low", code: "insufficient_balance", status: 402 },
		{ raw: "429 Too Many Requests: rate limit exceeded", code: "rate_limited", status: 429 },
		{ raw: "fetch failed: connect ECONNREFUSED 10.0.0.1", code: "network_error", status: 502 },
		{ raw: "503 Service Unavailable", code: "network_error", status: 502 },
		{ raw: "404 model_not_found for ghost-secret-model", code: "model_unavailable", status: 503 },
		{ raw: "Request timed out after 30s", code: "timeout", status: 504 },
		{ raw: "No API key for provider: openrouter", code: "not_configured", status: 503 },
		{ raw: "provider exploded sk-secret-key at https://secret.example", code: "provider_error", status: 502, mode: "throw" },
	];
	for (const entry of cases) {
		it(`maps ${entry.code} (${entry.mode ?? "event"}) without echoing raw provider text`, async () => {
			const calls: FakeCall[] = [];
			const response = await verifyLearningConnection(postRequest(), depsFor(savedStrong, calls, [], () => {
				if (entry.mode === "throw") throw new Error(entry.raw);
				return streamOf([errorEvent(entry.raw)]);
			}));
			assert.equal(response.status, entry.status);
			const payload = await response.json() as { ok: boolean; code: string; error: string };
			assert.deepEqual(Object.keys(payload).sort(), ["code", "error", "ok"]);
			assert.equal(payload.ok, false);
			assert.equal(payload.code, entry.code);
			assert.match(payload.error, /[\u4e00-\u9fff]/);
			const serialized = JSON.stringify(payload);
			assert.ok(!serialized.includes("sk-secret"));
			assert.ok(!serialized.includes("secret.example"));
			assert.ok(!serialized.includes("ghost-secret-model"));
			assert.ok(!serialized.includes("ECONNREFUSED"));
		});
	}

	it("treats an empty text reply as an unavailable text model", async () => {
		const calls: FakeCall[] = [];
		const response = await verifyLearningConnection(postRequest(), depsFor(savedStrong, calls, [], () => streamOf([
			{ type: "done", reason: "stop", message: { role: "assistant", content: [], stopReason: "stop" } },
		])));
		assert.equal(response.status, 503);
		assert.equal((await response.json() as { code: string }).code, "model_unavailable");
	});
});

describe("timeout, cancellation and concurrency", () => {
	it("times out independently of an uncooperative stream and releases the single-flight lock", async () => {
		let capturedSignal: AbortSignal | undefined;
		const calls: FakeCall[] = [];
		const hanging = () => (async function* () {
			await new Promise<void>(() => { /* 永不结束且不响应 abort */ });
		})();
		const response = await verifyLearningConnection(postRequest(), depsFor(savedStrong, calls, [], () => hanging(), {
			timeoutMs: 25,
			engineForSpec: (spec) => fakeEngine(spec, calls, (call) => { capturedSignal = call.options.signal; return hanging(); }),
		}));
		assert.equal(response.status, 504);
		const payload = await response.json() as { ok: boolean; code: string; error: string };
		assert.equal(payload.code, "timeout");
		assert.match(payload.error, /超时/);
		assert.equal(capturedSignal?.aborted, true);

		// 超时后锁已释放，下一次请求可以正常执行。
		const next = await verifyLearningConnection(postRequest(), depsFor(savedStrong, calls, [], () => streamOf([doneEvent])));
		assert.equal(next.status, 200);
	});

	it("cancels the underlying stream when the request aborts and releases the lock", async () => {
		const controller = new AbortController();
		const entered = deferred();
		let capturedSignal: AbortSignal | undefined;
		const calls: FakeCall[] = [];
		const deps: LearningConnectionDeps = {
			readStrong: () => savedStrong,
			keyPresent: () => true,
			engineForSpec: (spec) => fakeEngine(spec, calls, (call) => {
				capturedSignal = call.options.signal;
				entered.resolve();
				return (async function* () {
					await new Promise<void>((_, reject) => {
						const signal = call.options.signal;
						if (signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
						signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
					});
				})();
			}),
		};
		const pending = verifyLearningConnection(postRequest("{}", controller.signal), deps);
		await entered.promise;
		controller.abort();
		const response = await pending;
		assert.equal(response.status, 499);
		const payload = await response.json() as { ok: boolean; code: string; error: string };
		assert.equal(payload.ok, false);
		assert.equal(payload.code, "cancelled");
		assert.match(payload.error, /取消/);
		assert.equal(capturedSignal?.aborted, true);
		const next = await verifyLearningConnection(postRequest(), depsFor(savedStrong, calls, [], () => streamOf([doneEvent])));
		assert.equal(next.status, 200);
	});

	it("rejects concurrent duplicate calls with busy without starting a second engine call", async () => {
		const gate = deferred();
		const entered = deferred();
		const calls: FakeCall[] = [];
		const specs: ResolvedModelSpec[] = [];
		let engineCreations = 0;
		const deps: LearningConnectionDeps = {
			readStrong: () => savedStrong,
			keyPresent: () => true,
			engineForSpec: (spec) => {
				engineCreations++;
				specs.push(spec);
				if (engineCreations === 1) {
					return fakeEngine(spec, calls, () => (async function* () {
						entered.resolve();
						await gate.promise;
						yield doneEvent as unknown as AssistantMessageEvent;
					})());
				}
				return fakeEngine(spec, calls, () => streamOf([doneEvent]));
			},
		};
		const first = verifyLearningConnection(postRequest(), deps);
		await entered.promise;
		const duplicate = await verifyLearningConnection(postRequest(), deps);
		assert.equal(duplicate.status, 409);
		const duplicatePayload = await duplicate.json() as { ok: boolean; code: string; error: string };
		assert.equal(duplicatePayload.ok, false);
		assert.equal(duplicatePayload.code, "busy");
		assert.match(duplicatePayload.error, /正在进行/);
		assert.equal(engineCreations, 1, "duplicate request must not create another billed engine call");
		assert.equal(calls.length, 1);

		gate.resolve();
		const firstResponse = await first;
		assert.equal(firstResponse.status, 200);
		assert.equal((await firstResponse.json() as { ok: boolean }).ok, true);

		const later = await verifyLearningConnection(postRequest(), deps);
		assert.equal(later.status, 200);
		assert.equal(engineCreations, 2, "lock is released after the in-flight verification settles");
	});
});
