import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import type { ModelCatalogHttpResponse, ModelsSettings } from "../src/core/index.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Node: dom.window.Node,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Event: dom.window.Event,
	KeyboardEvent: dom.window.KeyboardEvent,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
});
after(installModalDom(dom));
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const {
	AgentSection,
	ConnectionVerification,
	CONNECTION_VERIFY_DISCLOSURE,
	parseConnectionVerification,
} = await import("../components/settings/agent-section.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

const provider = { id: "deepseek", envVar: "DEEPSEEK_API_KEY", label: "DeepSeek" };
const strongModel: ModelsSettings = {
	strong: {
		model: { provider: "deepseek", id: "deepseek-chat" },
		thinkingLevel: "medium",
	},
};

function catalogResponse(): ModelCatalogHttpResponse {
	return {
		models: [{
			id: "deepseek-chat",
			name: "DeepSeek Chat",
			provider: "deepseek",
			reasoning: false,
			input: ["text"],
			supportedLevels: ["off", "low", "medium"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 8192,
			maxTokens: 1024,
		}],
		providers: [{ ...provider, keyPresent: true }],
		slots: { strong: null, cheap: null, vision: null },
		defaults: null,
		rolePins: {
			researcher: null,
			demoBuilder: null,
			visualMaker: null,
			extractor: null,
			auditor: null,
			sideQuestion: null,
		},
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
	return { promise, resolve, reject };
}

function element(testId: string): HTMLElement {
	const node = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
	assert.ok(node, `expected ${testId}`);
	return node;
}

async function click(target: HTMLElement) {
	await act(async () => {
		target.click();
	});
}

async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<InteractionLayersProvider>{node}</InteractionLayersProvider>);
	});
	await act(async () => { await Promise.resolve(); });
}

function agentSection(models: ModelsSettings | undefined) {
	return (
		<AgentSection
			agent={undefined}
			models={models}
			graph={undefined}
			compaction={undefined}
			onSectionChange={() => true}
			onModelsChange={() => {}}
			onCompactionChange={() => true}
		/>
	);
}

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = undefined;
	host?.remove();
	host = undefined;
	globalThis.fetch = originalFetch;
});

describe("connection verification contract", () => {
	it("parses success payloads strictly and preserves API error text/code", () => {
		assert.deepEqual(
			parseConnectionVerification(true, 200, { ok: true, provider: "deepseek", model: "deepseek-chat", elapsedMs: 321 }),
			{ ok: true, provider: "deepseek", model: "deepseek-chat", elapsedMs: 321 },
		);
		const malformed = parseConnectionVerification(true, 200, { ok: true, provider: "deepseek" });
		assert.equal(malformed.ok, false);
		if (!malformed.ok) {
			assert.equal(malformed.code, "invalid_response");
			assert.match(malformed.error, /请重试/);
		}
		const apiFailure = parseConnectionVerification(false, 401, { ok: false, code: "invalid_key", error: "密钥无效" });
		assert.deepEqual(apiFailure, { ok: false, code: "invalid_key", error: "密钥无效" });
		const fallback = parseConnectionVerification(false, 503, null);
		assert.equal(fallback.ok, false);
		if (!fallback.ok) {
			assert.equal(fallback.code, "verify_failed");
			assert.match(fallback.error, /503/);
			assert.match(fallback.error, /重试/);
		}
	});

	it("settings shows explicit verification only for a saved strong model, discloses cost before click, and never auto-calls", async () => {
		const connectionRequests: Array<{ method?: string; body?: string; contentType?: string }> = [];
		let resolveVerification: ((response: Response) => void) | undefined;
		globalThis.fetch = async (input, init) => {
			const path = new URL(String(input), "http://localhost").pathname;
			if (path === "/api/keys") return Response.json({ providers: [provider], keys: [] });
			if (path === "/api/models") return Response.json(catalogResponse());
			if (path === "/api/settings/prompts") return Response.json({ teacher: [], prober: [], practice: [] });
			if (path === "/api/search") return Response.json({ available: false, engine: null, reason: "fixture" });
			if (path === "/api/huoran/connection" && init?.method === "POST") {
				const headers = new Headers(init.headers);
				connectionRequests.push({ method: init.method, body: String(init.body), contentType: headers.get("content-type") ?? undefined });
				return new Promise<Response>((resolve) => { resolveVerification = resolve; });
			}
			throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${path}`);
		};

		await mount(agentSection(undefined));
		assert.equal(document.querySelector('[data-testid="settings-connection-verification"]'), null, "no strong model = no verification action");

		await act(async () => {
			root!.render(<InteractionLayersProvider>{agentSection(strongModel)}</InteractionLayersProvider>);
			await Promise.resolve();
		});
		const container = element("settings-connection-verification");
		assert.ok(container.textContent?.includes(CONNECTION_VERIFY_DISCLOSURE));
		assert.match(element("settings-verify-disclosure").textContent ?? "", /极短测试消息/);
		assert.match(element("settings-verify-disclosure").textContent ?? "", /可能消耗少量额度/);
		assert.match(element("settings-verify-disclosure").textContent ?? "", /不会发送你的问题或教材/);
		assert.equal(connectionRequests.length, 0, "merely showing settings must not verify");
		const verify = element("settings-verify") as HTMLButtonElement;
		assert.equal(verify.textContent, "验证连接");
		assert.equal(verify.disabled, false);

		await click(verify);
		assert.equal(connectionRequests.length, 1);
		assert.equal(connectionRequests[0]?.method, "POST");
		assert.equal(connectionRequests[0]?.body, "{}");
		assert.equal(connectionRequests[0]?.contentType, "application/json");
		assert.equal((element("settings-verify") as HTMLButtonElement).disabled, true);
		assert.match(element("settings-verify").textContent ?? "", /验证中/);
		assert.ok(element("settings-verify-cancel"));

		await act(async () => {
			resolveVerification?.(Response.json({ ok: true, provider: "deepseek", model: "deepseek-chat", elapsedMs: 321 }));
		});
		const status = element("settings-verify-status");
		assert.match(status.textContent ?? "", /deepseek/);
		assert.match(status.textContent ?? "", /deepseek-chat/);
		assert.match(status.textContent ?? "", /321 ms/);
		assert.equal((element("settings-verify") as HTMLButtonElement).disabled, false);
		assert.match(element("settings-verify").textContent ?? "", /再次验证/);
		assert.match(element("slot-model-strong").textContent ?? "", /DeepSeek Chat/);
	});

	it("failure retains the saved model, guides retry, and allows skipping verification", async () => {
		let attempts = 0;
		globalThis.fetch = async (input, init) => {
			const path = new URL(String(input), "http://localhost").pathname;
			if (path === "/api/keys") return Response.json({ providers: [provider], keys: [] });
			if (path === "/api/models") return Response.json(catalogResponse());
			if (path === "/api/settings/prompts") return Response.json({ teacher: [], prober: [], practice: [] });
			if (path === "/api/search") return Response.json({ available: false, engine: null, reason: "fixture" });
			if (path === "/api/huoran/connection" && init?.method === "POST") {
				attempts += 1;
				if (attempts === 1) {
					return Response.json({ ok: false, code: "invalid_credentials", error: "密钥无效，请检查后重试。" }, { status: 401 });
				}
				return Response.json({ ok: true, provider: "deepseek", model: "deepseek-chat", elapsedMs: 88 });
			}
			throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${path}`);
		};
		await mount(agentSection(strongModel));
		await click(element("settings-verify"));
		const error = element("settings-verify-error");
		assert.equal(error.getAttribute("role"), "alert");
		assert.equal(error.textContent, "密钥无效，请检查后重试。");
		assert.equal(error.getAttribute("data-code"), "invalid_credentials");
		assert.equal(element("settings-verify").textContent, "重试");
		assert.ok(element("settings-verify-skip"));
		assert.match(element("slot-model-strong").textContent ?? "", /DeepSeek Chat/, "failure must not clear configured model");
		assert.equal(element("models-advanced").isConnected, true, "settings remain usable after failure");

		await click(element("settings-verify"));
		assert.equal(attempts, 2);
		assert.match(element("settings-verify-status").textContent ?? "", /88 ms/);
		assert.equal(document.querySelector('[data-testid="settings-verify-skip"]'), null);
	});

	it("cancel aborts the request, a new request fences stale results, and skip clears only the error", async () => {
		const requests: Array<{ promise: ReturnType<typeof deferred<Response>>; signal?: AbortSignal }> = [];
		globalThis.fetch = async (input, init) => {
			const path = new URL(String(input), "http://localhost").pathname;
			if (path === "/api/keys") return Response.json({ providers: [provider], keys: [] });
			if (path === "/api/models") return Response.json(catalogResponse());
			if (path === "/api/settings/prompts") return Response.json({ teacher: [], prober: [], practice: [] });
			if (path === "/api/search") return Response.json({ available: false, engine: null, reason: "fixture" });
			if (path === "/api/huoran/connection" && init?.method === "POST") {
				const pending = deferred<Response>();
				requests.push({ promise: pending, signal: init.signal ?? undefined });
				return pending.promise;
			}
			throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${path}`);
		};
		await mount(agentSection(strongModel));

		await click(element("settings-verify"));
		assert.equal(requests.length, 1);
		assert.equal(requests[0]?.signal?.aborted, false);
		await click(element("settings-verify-cancel"));
		assert.equal(requests[0]?.signal?.aborted, true);
		assert.equal(element("settings-verify").textContent, "验证连接");
		assert.equal((element("settings-verify") as HTMLButtonElement).disabled, false);

		await click(element("settings-verify"));
		assert.equal(requests.length, 2);
		await act(async () => {
			requests[0]!.promise.resolve(Response.json({ ok: true, provider: "deepseek", model: "stale-model", elapsedMs: 999 }));
		});
		assert.equal(document.querySelector('[data-testid="settings-verify-status"]'), null, "cancelled response must not update UI");
		assert.equal((element("settings-verify") as HTMLButtonElement).disabled, true, "new request stays active");

		await act(async () => {
			requests[1]!.promise.resolve(Response.json({ ok: false, code: "provider_error", error: "服务暂不可用" }, { status: 502 }));
		});
		assert.equal(element("settings-verify-error").textContent, "服务暂不可用");
		await click(element("settings-verify-skip"));
		assert.equal(document.querySelector('[data-testid="settings-verify-error"]'), null);
		assert.equal(element("settings-verify").textContent, "验证连接");
	});

	it("timeout recovers to a retryable error even when fetch ignores abort", async () => {
		const signals: AbortSignal[] = [];
		globalThis.fetch = async (_input, init) => {
			if (init?.signal) signals.push(init.signal);
			return new Promise<Response>(() => {});
		};
		await mount(<ConnectionVerification testIdPrefix="direct" timeoutMs={20} />);
		await click(element("direct-verify"));
		assert.equal(signals.length, 1);
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 45)); });
		assert.equal(signals[0]?.aborted, true);
		assert.equal(element("direct-verify-error").textContent, "验证超时，请重试。");
		assert.equal(element("direct-verify-error").getAttribute("data-code"), "timeout");
		assert.equal(element("direct-verify").textContent, "重试");
		assert.equal((element("direct-verify") as HTMLButtonElement).disabled, false);
	});

	it("changing the verified target cancels the old request and resets the status", async () => {
		const requests: Array<{ promise: ReturnType<typeof deferred<Response>>; signal?: AbortSignal }> = [];
		globalThis.fetch = async (_input, init) => {
			const pending = deferred<Response>();
			requests.push({ promise: pending, signal: init?.signal ?? undefined });
			return pending.promise;
		};
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => {
			root!.render(<ConnectionVerification testIdPrefix="target" targetKey="a" />);
		});
		await click(element("target-verify"));
		assert.equal(requests.length, 1);
		await act(async () => {
			root!.render(<ConnectionVerification testIdPrefix="target" targetKey="b" />);
		});
		assert.equal(requests[0]?.signal?.aborted, true);
		assert.equal(element("target-verify").textContent, "验证连接");
		await act(async () => {
			requests[0]!.promise.resolve(Response.json({ ok: true, provider: "deepseek", model: "stale", elapsedMs: 1 }));
		});
		assert.equal(document.querySelector('[data-testid="target-verify-status"]'), null);
	});
});
