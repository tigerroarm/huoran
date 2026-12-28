import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import type {
	ModelCatalogEntry,
	ModelCatalogHttpResponse,
	ModelsSettings,
	SlotPins,
} from "../src/core/index.ts";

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
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

const { createRoot } = await import("react-dom/client");
const { SetupDialog } = await import("../components/setup-dialog.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { CONNECTION_VERIFY_DISCLOSURE } = await import("../components/settings/agent-section.tsx");

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

const provider = { id: "deepseek", envVar: "DEEPSEEK_API_KEY", label: "DeepSeek" };

function entry(id: string, name: string): ModelCatalogEntry {
	return {
		id,
		name,
		provider: provider.id,
		reasoning: false,
		input: ["text"],
		supportedLevels: ["off", "medium"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 8192,
		maxTokens: 1024,
	};
}

const alpha = entry("alpha-chat", "Alpha Chat");
const beta = entry("beta-chat", "Beta Chat");
const gamma = entry("gamma-chat", "Gamma Chat");
const delta = entry("delta-chat", "Delta Chat");
const epsilon = entry("epsilon-chat", "Epsilon Chat");
const zeta = entry("zeta-chat", "Zeta Chat");

function catalog(
	keyPresent: boolean,
	models: ModelCatalogEntry[],
	slots: SlotPins = { strong: null, cheap: null, vision: null },
): ModelCatalogHttpResponse {
	return {
		models,
		providers: [{ ...provider, keyPresent }],
		slots,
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

type RequestRecord = {
	method: string;
	path: string;
	body?: unknown;
	signal?: AbortSignal;
};

interface HarnessOptions {
	initialKeyPresent: boolean;
	models: ModelCatalogEntry[];
	initialSlots?: SlotPins;
	verification?: () => Promise<Response>;
	modelWriteFailure?: boolean;
}

async function mount(options: HarnessOptions) {
	let keyPresent = options.initialKeyPresent;
	let slots: SlotPins = options.initialSlots ?? { strong: null, cheap: null, vision: null };
	const requests: RequestRecord[] = [];
	const writes: ModelsSettings[] = [];
	let completed = 0;
	let closed = 0;
	let connectionCalls = 0;

	globalThis.fetch = async (input, init) => {
		const method = init?.method ?? "GET";
		const path = new URL(String(input), "http://localhost").pathname;
		const body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : undefined;
		requests.push({ method, path, body, signal: init?.signal ?? undefined });
		if (path === "/api/keys" && method === "GET") {
			return Response.json({ providers: [{ ...provider, keyPresent }], keys: [] });
		}
		if (path === "/api/keys/DEEPSEEK_API_KEY" && method === "PUT") {
			keyPresent = true;
			return Response.json({ ok: true });
		}
		if (path === "/api/models" && method === "GET") {
			return Response.json(catalog(keyPresent, keyPresent ? options.models : [], slots));
		}
		if (path === "/api/settings/models" && method === "PUT") {
			const next = body as ModelsSettings;
			writes.push(next);
			if (options.modelWriteFailure) {
				return Response.json({ error: "保存模型失败" }, { status: 500 });
			}
			const pin = (value: ModelsSettings["strong"]): SlotPins["strong"] =>
				value?.model ? { ...value, model: { provider: value.model.provider, id: value.model.id } } : null;
			slots = { strong: pin(next.strong), cheap: pin(next.cheap), vision: pin(next.vision) };
			return Response.json({ settings: { models: next } });
		}
		if (path === "/api/huoran/connection" && method === "POST") {
			connectionCalls += 1;
			if (options.verification) return options.verification();
			return Response.json({ ok: true, provider: provider.id, model: alpha.id, elapsedMs: 123 });
		}
		throw new Error(`Unexpected request: ${method} ${path}`);
	};

	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(
			<InteractionLayersProvider>
				<SetupDialog
					open
					onClose={() => { closed += 1; }}
					onDone={() => { completed += 1; }}
				/>
			</InteractionLayersProvider>,
		);
	});
	return {
		requests,
		writes,
		completed: () => completed,
		closed: () => closed,
		connectionCalls: () => connectionCalls,
	};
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

async function typeInto(input: HTMLInputElement, value: string) {
	await act(async () => {
		input.focus();
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

async function waitFor(predicate: () => boolean, label: string) {
	const deadline = Date.now() + 2500;
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error(`Timed out waiting for ${label}; body=${document.body.textContent}`);
		}
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
	}
}

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = undefined;
	host?.remove();
	host = undefined;
	globalThis.fetch = originalFetch;
});

describe("setup wizard explicit connection verification", () => {
	it("picker saves an unsaved model first, verifies the saved model once, and keeps setup open with feedback", async () => {
		const verification = deferred<Response>();
		const harness = await mount({
			initialKeyPresent: true,
			models: [alpha, beta],
			verification: () => verification.promise,
		});
		await waitFor(() => document.querySelector('[data-testid="setup-stage-pickers"]') !== null && element("setup-trigger-strong").textContent?.includes("Alpha Chat") === true, "picker with alpha");
		assert.equal(harness.connectionCalls(), 0, "opening the wizard must not call verification");
		assert.equal(harness.writes.length, 0, "opening the wizard must not save");
		assert.ok(element("setup-verify-disclosure").textContent?.includes(CONNECTION_VERIFY_DISCLOSURE));
		const verify = element("setup-verify") as HTMLButtonElement;
		assert.equal(verify.textContent, "验证连接");

		await click(element("setup-trigger-strong"));
		await click(element("model-option-beta-chat"));
		assert.match(element("setup-trigger-strong").textContent ?? "", /Beta Chat/);
		assert.equal(harness.connectionCalls(), 0, "menu interaction must not auto-verify");

		await click(verify);
		await waitFor(() => harness.connectionCalls() === 1, "verification POST");
		assert.equal(harness.writes.length, 1, "unsaved model is persisted before verification");
		assert.equal(harness.writes[0]?.strong?.model?.id, "beta-chat");
		const writeIndex = harness.requests.findIndex((request) => request.path === "/api/settings/models" && request.method === "PUT");
		const verifyIndex = harness.requests.findIndex((request) => request.path === "/api/huoran/connection" && request.method === "POST");
		assert.ok(writeIndex >= 0 && verifyIndex > writeIndex, "PUT /api/settings/models precedes POST /api/huoran/connection");
		const verifyRequest = harness.requests[verifyIndex]!;
		assert.deepEqual(verifyRequest.body, {});
		assert.ok(typeof verifyRequest.body === "object" && verifyRequest.body !== null);
		assert.equal((element("setup-verify") as HTMLButtonElement).disabled, true);
		assert.equal(element("setup-verify").textContent, "验证中…");
		assert.ok(element("setup-verify-cancel"));
		assert.equal(element("setup-save").hasAttribute("disabled"), true, "start is disabled while verification is in flight");
		assert.equal(element("setup-dialog").isConnected, true);

		await act(async () => {
			verification.resolve(Response.json({ ok: true, provider: provider.id, model: "beta-chat", elapsedMs: 456 }));
		});
		await waitFor(() => document.querySelector('[data-testid="setup-verify-status"]') !== null, "success feedback");
		const status = element("setup-verify-status").textContent ?? "";
		assert.match(status, /deepseek/);
		assert.match(status, /beta-chat/);
		assert.match(status, /456 ms/);
		assert.equal(harness.completed(), 0, "verification is feedback, not auto-completion");
		assert.match(element("setup-trigger-strong").textContent ?? "", /Beta Chat/);
		assert.equal(element("setup-save").hasAttribute("disabled"), false);
	});

	it("already saved strong model verifies without rewriting unchanged settings", async () => {
		const slots: SlotPins = {
			strong: { model: { provider: provider.id, id: "alpha-chat" }, thinkingLevel: "medium" },
			cheap: null,
			vision: null,
		};
		const harness = await mount({
			initialKeyPresent: true,
			models: [alpha, beta],
			initialSlots: slots,
		});
		await waitFor(() => document.querySelector('[data-testid="setup-stage-pickers"]') !== null && element("setup-trigger-strong").textContent?.includes("Alpha Chat") === true, "saved picker");
		await click(element("setup-verify"));
		await waitFor(() => document.querySelector('[data-testid="setup-verify-status"]') !== null, "saved verify success");
		assert.equal(harness.requests.filter((request) => request.path === "/api/settings/models").length, 0, "unchanged saved model needs no PUT");
		assert.equal(harness.connectionCalls(), 1);
		assert.match(element("setup-verify-status").textContent ?? "", /123 ms/);
	});

	it("verification failure keeps the chosen model, guides retry, and lets the learner skip to start", async () => {
		let mode: "fail" | "retry" = "fail";
		const harness = await mount({
			initialKeyPresent: true,
			models: [gamma],
			verification: async () => mode === "fail"
				? Response.json({ ok: false, code: "provider_error", error: "模型服务响应失败" }, { status: 502 })
				: Response.json({ ok: true, provider: provider.id, model: "gamma-chat", elapsedMs: 77 }),
		});
		await waitFor(() => document.querySelector('[data-testid="setup-stage-pickers"]') !== null && element("setup-trigger-strong").textContent?.includes("Gamma Chat") === true, "picker");
		await click(element("setup-verify"));
		await waitFor(() => document.querySelector('[data-testid="setup-verify-error"]') !== null, "failure feedback");
		assert.equal(element("setup-verify-error").textContent, "模型服务响应失败");
		assert.equal(element("setup-verify-error").getAttribute("data-code"), "provider_error");
		assert.equal(element("setup-verify").textContent, "重试");
		assert.ok(element("setup-verify-skip"));
		assert.equal(harness.completed(), 0);
		assert.equal(harness.writes.length, 1);
		assert.match(element("setup-trigger-strong").textContent ?? "", /Gamma Chat/, "failure must not clear the chosen model");

		mode = "retry";
		await click(element("setup-verify"));
		await waitFor(() => document.querySelector('[data-testid="setup-verify-status"]') !== null, "retry success");
		assert.equal(harness.writes.length, 1, "retry reuses the already-persisted model");
		assert.equal(harness.connectionCalls(), 2);
		assert.equal(harness.completed(), 0);
	});

	it("skip after failure starts with the saved payload and does not clear the draft or write again", async () => {
		const harness = await mount({
			initialKeyPresent: true,
			models: [delta],
			verification: async () => Response.json({ ok: false, code: "network", error: "服务不可用" }, { status: 503 }),
		});
		await waitFor(() => document.querySelector('[data-testid="setup-stage-pickers"]') !== null && element("setup-trigger-strong").textContent?.includes("Delta Chat") === true, "picker");
		await click(element("setup-verify"));
		await waitFor(() => document.querySelector('[data-testid="setup-verify-error"]') !== null, "failure");
		assert.equal(harness.writes.length, 1);
		await click(element("setup-verify-skip"));
		assert.equal(harness.completed(), 1);
		assert.equal(harness.writes.length, 1, "skip reuses persisted model");
		assert.match(element("setup-trigger-strong").textContent ?? "", /Delta Chat/, "skip keeps the selected model");
	});

	it("cancel aborts the setup verification and later completion does not overwrite recovered state", async () => {
		const pending: Array<ReturnType<typeof deferred<Response>>> = [];
		const harness = await mount({
			initialKeyPresent: true,
			models: [epsilon],
			verification: () => {
				const request = deferred<Response>();
				pending.push(request);
				return request.promise;
			},
		});
		await waitFor(() => document.querySelector('[data-testid="setup-stage-pickers"]') !== null && element("setup-trigger-strong").textContent?.includes("Epsilon Chat") === true, "picker");
		await click(element("setup-verify"));
		await waitFor(() => harness.connectionCalls() === 1, "pending verification");
		const connectionRequest = harness.requests.find((request) => request.path === "/api/huoran/connection")!;
		assert.equal(connectionRequest.signal?.aborted, false);
		await click(element("setup-verify-cancel"));
		assert.equal(connectionRequest.signal?.aborted, true);
		assert.equal(element("setup-verify").textContent, "验证连接");
		assert.equal(element("setup-verify").hasAttribute("disabled"), false);
		await act(async () => {
			pending[0]!.resolve(Response.json({ ok: true, provider: provider.id, model: "stale", elapsedMs: 1 }));
		});
		assert.equal(document.querySelector('[data-testid="setup-verify-status"]'), null);
		assert.equal(harness.completed(), 0);
	});

	it("key screen verify-and-start stays explicit, saves key and model first, then completes once on success", async () => {
		const verification = deferred<Response>();
		const harness = await mount({
			initialKeyPresent: false,
			models: [zeta],
			verification: () => verification.promise,
		});
		await waitFor(() => document.querySelector('[data-testid="setup-stage-keys"]') !== null, "key stage");
		await click(element("setup-provider-deepseek"));
		const input = element("setup-key-input") as HTMLInputElement;
		await typeInto(input, "fixture-key-not-real");
		assert.equal((element("setup-key-save-verify") as HTMLButtonElement).disabled, false);
		assert.ok(element("setup-key-verify-disclosure").textContent?.includes(CONNECTION_VERIFY_DISCLOSURE));
		assert.equal(harness.connectionCalls(), 0, "typing a key must not verify");
		assert.equal(harness.completed(), 0);

		await click(element("setup-key-save-verify"));
		await waitFor(() => harness.connectionCalls() === 1, "explicit key verify POST");
		const keyIndex = harness.requests.findIndex((request) => request.path === "/api/keys/DEEPSEEK_API_KEY" && request.method === "PUT");
		const modelIndex = harness.requests.findIndex((request) => request.path === "/api/settings/models" && request.method === "PUT");
		const verifyIndex = harness.requests.findIndex((request) => request.path === "/api/huoran/connection" && request.method === "POST");
		assert.ok(keyIndex >= 0 && modelIndex > keyIndex && verifyIndex > modelIndex, "key save, model auto-save, then verification");
		assert.equal(harness.writes.length, 1);
		assert.equal(harness.writes[0]?.strong?.model?.id, "zeta-chat");
		assert.equal(harness.completed(), 0);
		assert.equal(element("setup-dialog").isConnected, true);
		assert.match(element("setup-trigger-strong").textContent ?? "", /Zeta Chat/);

		await act(async () => {
			verification.resolve(Response.json({ ok: true, provider: provider.id, model: "zeta-chat", elapsedMs: 321 }));
		});
		await waitFor(() => harness.completed() === 1, "verify-and-start completion");
		assert.match(element("setup-verify-status").textContent ?? "", /zeta-chat/);
		assert.match(element("setup-verify-status").textContent ?? "", /321 ms/);
		assert.equal(harness.completed(), 1, "explicit verification success completes setup without another click");
		assert.equal(harness.writes.length, 1, "completion reuses the already saved model payload");
	});

	it("key screen save-only never verifies or incurs verification billing", async () => {
		const harness = await mount({
			initialKeyPresent: false,
			models: [zeta],
		});
		await waitFor(() => document.querySelector('[data-testid="setup-stage-keys"]') !== null, "key stage");
		await click(element("setup-provider-deepseek"));
		const input = element("setup-key-input") as HTMLInputElement;
		await typeInto(input, "fixture-key-not-real");
		await click(element("setup-key-save"));
		await waitFor(() => harness.completed() === 1, "save-only completion");
		assert.equal(harness.connectionCalls(), 0, "save-only explicitly skips verification");
		assert.equal(harness.requests.some((request) => request.path === "/api/huoran/connection"), false);
		assert.equal(harness.writes.length, 1);
	});

	it("key screen verification failure keeps setup open and completes only after an explicit retry", async () => {
		let attempts = 0;
		const harness = await mount({
			initialKeyPresent: false,
			models: [zeta],
			verification: async () => {
				attempts += 1;
				return attempts === 1
					? Response.json({ ok: false, code: "invalid_key", error: "密钥无效" }, { status: 401 })
					: Response.json({ ok: true, provider: provider.id, model: "zeta-chat", elapsedMs: 88 });
			},
		});
		await waitFor(() => document.querySelector('[data-testid="setup-stage-keys"]') !== null, "key stage");
		await click(element("setup-provider-deepseek"));
		const input = element("setup-key-input") as HTMLInputElement;
		await typeInto(input, "fixture-key-not-real");
		await click(element("setup-key-save-verify"));
		await waitFor(() => document.querySelector('[data-testid="setup-verify-error"]') !== null, "verify failure");
		assert.equal(element("setup-verify-error").textContent, "密钥无效");
		assert.equal(harness.completed(), 0, "failed verification must not complete setup");
		assert.equal(harness.writes.length, 1);
		await click(element("setup-verify"));
		await waitFor(() => harness.completed() === 1, "retry success completion");
		assert.equal(harness.connectionCalls(), 2);
		assert.equal(harness.writes.length, 1, "retry reuses the already saved model");
	});
});
