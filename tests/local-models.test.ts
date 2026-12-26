/**
 * Manual local-model discovery (GET /api/huoran/local-models): fixed loopback
 * targets only, bounded responses/timeouts, rejected redirects, and a gate
 * that allows only a local same-origin browser or the trusted desktop window.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import {
	discoverLocalModels,
	LOCAL_DISCOVERY_MAX_BODY_BYTES,
	LOCAL_MODEL_TARGETS,
	localDiscoveryRefusal,
} from "../src/server/local-models.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-local-models-"));
const originalEnv = process.env;
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	HOME: scratch,
	LH_DATA_DIR: scratch,
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	LH_IGNORE_ENV_KEYS: "1",
};
fs.writeFileSync(path.join(scratch, "auth.json"), "{}");
const route = await import("../app/api/huoran/local-models/route.ts");
const originalFetch = globalThis.fetch;
let fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

beforeEach(() => {
	fetchCalls = [];
	delete process.env.LH_DEMO_SEED;
	delete process.env.LH_DESKTOP_SERVER;
	delete process.env.LH_DESKTOP_API_SECRET;
	delete process.env.VERCEL;
	delete process.env.VERCEL_ENV;
	delete process.env.LH_ALLOWED_HOSTS;
});
afterEach(() => {
	globalThis.fetch = originalFetch;
});
after(() => {
	process.env = originalEnv;
	fs.rmSync(scratch, { recursive: true, force: true });
});

describe("localDiscoveryRefusal", () => {
	it("allows a local same-origin browser request", () => {
		for (const url of [
			"http://localhost:3000/api/huoran/local-models",
			"http://127.0.0.1:3000/api/huoran/local-models",
			"http://[::1]:3000/api/huoran/local-models",
		]) {
			assert.equal(localDiscoveryRefusal(new Request(url), {}), undefined, url);
		}
		const sameOrigin = new Request("http://localhost:3000/api/huoran/local-models", {
			headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin" },
		});
		assert.equal(localDiscoveryRefusal(sameOrigin, {}), undefined);
	});

	it("refuses remote/LAN hosts, cross-site browser requests, the public demo and hosted deployments", () => {
		for (const url of [
			"http://192.168.1.20:3000/api/huoran/local-models",
			"http://example.com/api/huoran/local-models",
			"http://mymac.local:3000/api/huoran/local-models",
		]) {
			assert.match(localDiscoveryRefusal(new Request(url), {}) ?? "", /only available from this computer/, url);
		}
		const crossSite = new Request("http://localhost:3000/api/huoran/local-models", {
			headers: { "sec-fetch-site": "cross-site" },
		});
		assert.match(localDiscoveryRefusal(crossSite, {}) ?? "", /same-origin/);
		const badOrigin = new Request("http://localhost:3000/api/huoran/local-models", {
			headers: { origin: "https://evil.example" },
		});
		assert.match(localDiscoveryRefusal(badOrigin, {}) ?? "", /same-origin/);
		assert.match(localDiscoveryRefusal(new Request("http://localhost:3000/api/huoran/local-models"), { LH_DEMO_SEED: "1" }) ?? "", /public demo/);
		for (const env of [{ VERCEL: "1" }, { VERCEL_ENV: "production" }]) {
			assert.match(localDiscoveryRefusal(new Request("http://localhost:3000/api/huoran/local-models"), env) ?? "", /hosted/);
		}
	});

	it("requires the trusted desktop capability in desktop mode (even on loopback)", () => {
		const secret = "d".repeat(64);
		const env = { LH_DESKTOP_SERVER: "1", LH_DESKTOP_API_SECRET: secret };
		assert.match(localDiscoveryRefusal(new Request("http://127.0.0.1:3000/api/huoran/local-models"), env) ?? "", /trusted desktop window/);
		assert.match(localDiscoveryRefusal(new Request("http://127.0.0.1:3000/api/huoran/local-models", { headers: { "x-learnharness-desktop": "wrong" } }), env) ?? "", /trusted desktop window/);
		const authorized = new Request("http://127.0.0.1:3000/api/huoran/local-models", { headers: { "x-learnharness-desktop": secret } });
		assert.equal(localDiscoveryRefusal(authorized, env), undefined);
	});
});

describe("discoverLocalModels", () => {
	it("probes only the two fixed loopback targets' standard model-list endpoints, without credentials", async () => {
		const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input);
			fetchCalls.push({ url, init });
			if (url === "http://127.0.0.1:11434/v1/models") {
				return Response.json({ data: [{ id: "qwen:7b" }, { id: "llama3:latest" }] });
			}
			if (url === "http://127.0.0.1:1234/v1/models") return Response.json({ data: [{ id: "lm-model" }] });
			return new Response("not found", { status: 404 });
		}) as typeof fetch;
		const result = await discoverLocalModels({ fetchImpl });
		assert.deepEqual(result, {
			services: [
				{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", models: ["llama3:latest", "qwen:7b"] },
				{ name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", models: ["lm-model"] },
			],
		});
		assert.deepEqual(fetchCalls.map((call) => call.url), [
			"http://127.0.0.1:11434/v1/models",
			"http://127.0.0.1:1234/v1/models",
		]);
		const allowed = new Set(LOCAL_MODEL_TARGETS.flatMap((target) => target.probeUrls));
		for (const call of fetchCalls) {
			assert.ok(allowed.has(call.url), "only fixed standard endpoints are reachable");
			assert.equal(call.init?.method, "GET");
			assert.equal(call.init?.redirect, "manual");
			assert.ok(call.init?.signal instanceof AbortSignal);
			const headers = new Headers(call.init?.headers);
			assert.equal(headers.get("authorization"), null);
			assert.equal(headers.get("x-learnharness-desktop"), null);
		}
	});

	it("falls back to the native standard list interfaces and parses Ollama name rows", async () => {
		const fetchImpl = (async (input: string | URL | Request) => {
			const url = String(input);
			if (url === "http://127.0.0.1:11434/api/tags") {
				return Response.json({ models: [{ name: "llama3:latest" }, { model: "qwen2.5:7b" }] });
			}
			if (url === "http://127.0.0.1:1234/api/v0/models") return Response.json({ data: [{ id: "lm-native" }] });
			return new Response("not found", { status: 404 });
		}) as typeof fetch;
		const result = await discoverLocalModels({ fetchImpl });
		assert.deepEqual(result.services, [
			{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", models: ["llama3:latest", "qwen2.5:7b"] },
			{ name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", models: ["lm-native"] },
		]);
	});

	it("omits unavailable/malformed services and never follows redirects", async () => {
		const fetchImpl = (async (input: string | URL | Request) => {
			const url = String(input);
			fetchCalls.push({ url });
			if (url === "http://127.0.0.1:11434/v1/models") return new Response(null, { status: 302, headers: { location: "http://evil.example/" } });
			if (url === "http://127.0.0.1:1234/v1/models") return Response.json({ unexpected: true });
			return new Response("not found", { status: 404 });
		}) as typeof fetch;
		const result = await discoverLocalModels({ fetchImpl });
		assert.deepEqual(result, { services: [] });
		assert.ok(!fetchCalls.some((call) => call.url === "http://evil.example/"));
		assert.ok(!fetchCalls.some((call) => call.url === "http://127.0.0.1:11434/api/tags"), "redirect stops that service");
	});

	it("dedupes/trims/sorts model ids and tolerates an empty reachable model list", async () => {
		const fetchImpl = (async (input: string | URL | Request) => {
			const url = String(input);
			if (url === "http://127.0.0.1:11434/v1/models") return Response.json({ data: [] });
			if (url === "http://127.0.0.1:1234/v1/models") {
				return Response.json({ data: [{ id: " b " }, { id: "a" }, { id: "a" }, { id: 42 }, "c"] });
			}
			return new Response("not found", { status: 404 });
		}) as typeof fetch;
		const result = await discoverLocalModels({ fetchImpl });
		assert.deepEqual(result.services, [
			{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", models: [] },
			{ name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", models: ["a", "b", "c"] },
		]);
	});

	it("bounds response bodies by content-length and streamed bytes", async () => {
		const oversized = "x".repeat(LOCAL_DISCOVERY_MAX_BODY_BYTES + 1);
		const fetchImpl = (async (input: string | URL | Request) => {
			const url = String(input);
			fetchCalls.push({ url });
			if (url === "http://127.0.0.1:11434/v1/models") {
				return new Response(oversized, { status: 200, headers: { "content-length": String(Buffer.byteLength(oversized)) } });
			}
			return new Response(new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(oversized));
					controller.close();
				},
			}), { status: 200 });
		}) as typeof fetch;
		const result = await discoverLocalModels({ fetchImpl, timeoutMs: 500 });
		assert.deepEqual(result, { services: [] });
		assert.ok(!fetchCalls.some((call) => call.url === "http://127.0.0.1:11434/api/tags"), "oversized body stops that service");
		assert.ok(!fetchCalls.some((call) => call.url === "http://127.0.0.1:1234/api/v0/models"), "oversized body stops that service");
	});

	it("times out hung services within the configured bound and aborts their requests", async () => {
		let aborted = 0;
		let calls = 0;
		const fetchImpl = ((_: string | URL | Request, init?: RequestInit) => {
			calls++;
			return new Promise<Response>((_, reject) => {
				init?.signal?.addEventListener("abort", () => {
					aborted++;
					reject(new DOMException("Aborted", "AbortError"));
				});
			});
		}) as typeof fetch;
		const started = Date.now();
		const result = await discoverLocalModels({ fetchImpl, timeoutMs: 25 });
		assert.deepEqual(result, { services: [] });
		assert.ok(Date.now() - started < 1000, "timeout is bounded");
		assert.equal(aborted, 2, "both fixed targets aborted");
		assert.equal(calls, 2, "no fallback probe after abort");
	});
});

describe("GET /api/huoran/local-models", () => {
	it("returns discovered services for a local browser request with no-store headers", async () => {
		globalThis.fetch = (async (input: string | URL | Request) => {
			const url = String(input);
			if (url === "http://127.0.0.1:11434/v1/models") return Response.json({ data: [{ id: "llama3:latest" }] });
			return new Response("not found", { status: 404 });
		}) as typeof fetch;
		const response = await route.GET(new Request("http://localhost:3000/api/huoran/local-models", {
			headers: { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" },
		}));
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("cache-control"), "no-store");
		assert.deepEqual(await response.json(), {
			services: [{ name: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", models: ["llama3:latest"] }],
		});
	});

	it("refuses remote hosts, public demo and missing desktop capability before probing", async () => {
		let called = 0;
		globalThis.fetch = (async () => {
			called++;
			throw new Error("must not probe");
		}) as typeof fetch;
		assert.equal((await route.GET(new Request("http://192.168.1.20:3000/api/huoran/local-models"))).status, 403);
		process.env.LH_DEMO_SEED = "1";
		assert.equal((await route.GET(new Request("http://localhost:3000/api/huoran/local-models"))).status, 403);
		delete process.env.LH_DEMO_SEED;
		process.env.LH_DESKTOP_SERVER = "1";
		process.env.LH_DESKTOP_API_SECRET = "s".repeat(64);
		assert.equal((await route.GET(new Request("http://127.0.0.1:3000/api/huoran/local-models"))).status, 403);
		assert.equal(called, 0);
	});
});
