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

const originalFetch = globalThis.fetch;
const goProvider = { id: "opencode-go", envVar: "OPENCODE_API_KEY", label: "OpenCode Go" };
const deepseekProvider = { id: "deepseek", envVar: "DEEPSEEK_API_KEY", label: "DeepSeek" };

function entry(
	provider: string,
	id: string,
	input: ModelCatalogEntry["input"] = ["text", "image"],
): ModelCatalogEntry {
	return {
		id,
		name: id,
		provider,
		reasoning: true,
		input,
		supportedLevels: ["off", "low", "medium", "high"],
		cost: { input: 0.15, output: 0.6, cacheRead: 0.01, cacheWrite: 0 },
		contextWindow: 1_000_000,
		maxTokens: 16_384,
	};
}

const goFlash = entry("opencode-go", "deepseek-v4.1-flash");
const goFast = entry("opencode-go", "deepseek-v4.1-flash-fast");
const zenFlash = entry("opencode", "deepseek-v4.1-flash");
const deepseekText = entry("deepseek", "deepseek-v4.1-flash", ["text"]);

function catalog(
	models: ModelCatalogEntry[],
	providers: Array<{ id: string; envVar: string; keyPresent: boolean }>,
	slots: ModelCatalogHttpResponse["slots"] = { strong: null, cheap: null, vision: null },
): ModelCatalogHttpResponse {
	return {
		models,
		providers,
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

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let requestLog: string[] = [];

async function waitFor(predicate: () => boolean) {
	const deadline = Date.now() + 2000;
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error(`Timed out waiting for setup state; requests=${requestLog.join(",")}; body=${document.body.textContent}`);
		}
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
	}
}

function element(testid: string): HTMLElement {
	const node = document.querySelector<HTMLElement>(`[data-testid="${testid}"]`);
	assert.ok(node, `expected ${testid}`);
	return node;
}

async function click(target: HTMLElement) {
	await act(async () => {
		for (const type of ["pointerdown", "pointerup", "click"]) {
			const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
			Object.assign(event, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, detail: 1 });
			target.dispatchEvent(event);
		}
	});
}

async function typeInto(input: HTMLInputElement, value: string) {
	await act(async () => {
		input.focus();
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

interface Fixture {
	initial: ModelCatalogHttpResponse;
	connected: ModelCatalogHttpResponse;
	writeResponse?: (count: number) => Promise<Response>;
}

async function mount(fixture: Fixture) {
	let connected = false;
	const writes: ModelsSettings[] = [];
	const writeSignals: AbortSignal[] = [];
	let completed = 0;
	let closed = 0;
	requestLog = [];
	globalThis.fetch = async (input, init) => {
		const url = new URL(String(input), "http://localhost");
		requestLog.push(`${init?.method ?? "GET"} ${url.pathname}`);
		if (url.pathname === "/api/keys" && (!init?.method || init.method === "GET")) {
			return Response.json({
				providers: [goProvider, deepseekProvider],
				keys: [],
			});
		}
		if (url.pathname.startsWith("/api/keys/") && init?.method === "PUT") {
			connected = true;
			return Response.json({ ok: true });
		}
		if (url.pathname === "/api/models") {
			return Response.json(connected ? fixture.connected : fixture.initial);
		}
		if (url.pathname === "/api/settings/models" && init?.method === "PUT") {
			writes.push(JSON.parse(String(init.body)) as ModelsSettings);
			writeSignals.push(init.signal as AbortSignal);
			const response = fixture.writeResponse
				? fixture.writeResponse(writes.length)
				: Promise.resolve(Response.json({ settings: { models: writes.at(-1) } }));
			return response;
		}
		throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url.pathname}`);
	};
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(
			<InteractionLayersProvider>
				<SetupDialog open onClose={() => { closed++; }} onDone={() => { completed++; }} />
			</InteractionLayersProvider>,
		);
	});
	await waitFor(() => Boolean(document.querySelector('[data-testid="setup-stage-keys"]')));
	return {
		writes,
		writeSignals,
		completed: () => completed,
		closed: () => closed,
	};
}

async function connect(providerTestid: string) {
	await click(element(providerTestid));
	const input = element("setup-key-input") as HTMLInputElement;
	await typeInto(input, "fixture-key-not-real");
	assert.equal(element("setup-key-save").hasAttribute("disabled"), false);
	await act(async () => {
		input.closest("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
	});
}

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = undefined;
	host?.remove();
	host = undefined;
	globalThis.fetch = originalFetch;
});

describe("first-run automatic model configuration", () => {
	it("saves OpenCode Go DeepSeek 1214 once and never selects OpenCode Zen", async () => {
		const fixture = await mount({
			initial: catalog([], [
				{ ...goProvider, keyPresent: false },
				{ ...deepseekProvider, keyPresent: false },
			]),
			connected: catalog([goFlash, goFast, zenFlash], [
				{ ...goProvider, keyPresent: true },
			]),
		});
		await connect("setup-provider-opencode-go");
		await waitFor(() => fixture.writes.length === 1 && fixture.completed() === 1);
		assert.deepEqual(
			Object.fromEntries(Object.entries(fixture.writes[0]!).map(([slot, value]) => [slot, value?.model])),
			{
				strong: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
				cheap: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
				vision: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
			},
		);
	});

	it("does not auto-write or overwrite an existing partial configuration without strong", async () => {
		// 反例约束：仅有非主力槽（如 cheap）已保存、主力槽缺失时属于未完成配置，不得自动覆写且须保留已有选择与思考强度。
		const savedCheap = {
			model: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
			thinkingLevel: "high" as const,
		};
		const fixture = await mount({
			initial: catalog([], [
				{ ...goProvider, keyPresent: false },
				{ ...deepseekProvider, keyPresent: false },
			], { strong: null, cheap: savedCheap, vision: null }),
			connected: catalog([goFlash, deepseekText], [
				{ ...deepseekProvider, keyPresent: true },
			], { strong: null, cheap: savedCheap, vision: null }),
		});
		await connect("setup-provider-deepseek");
		await waitFor(() => Boolean(document.querySelector('[data-testid="setup-stage-pickers"]')));
		assert.equal(fixture.writes.length, 0);
		assert.equal(fixture.completed(), 0);
		assert.equal(element("setup-trigger-cheap").textContent, "deepseek-v4.1-flash▾");
		assert.equal(element("setup-thinking-cheap").textContent?.trim(), "高▾");
	});

	it("closes recovery without overwriting when strong is already saved (cheap/vision optional)", async () => {
		// 新规则：仅保存 strong.model 即视为已配置，重连密钥后直接关闭恢复，绝不覆写既有配置。
		const savedStrong = {
			model: { provider: "opencode-go", id: "deepseek-v4.1-flash" },
			thinkingLevel: "high" as const,
		};
		const fixture = await mount({
			initial: catalog([], [
				{ ...goProvider, keyPresent: false },
				{ ...deepseekProvider, keyPresent: false },
			], { strong: savedStrong, cheap: null, vision: null }),
			connected: catalog([goFlash, deepseekText], [
				{ ...deepseekProvider, keyPresent: true },
			], { strong: savedStrong, cheap: null, vision: null }),
		});
		await connect("setup-provider-deepseek");
		await waitFor(() => fixture.closed() === 1);
		assert.equal(fixture.writes.length, 0);
		assert.equal(fixture.completed(), 0);
	});

	it("auto-configures a text-only service successfully without assigning a fake vision slot", async () => {
		// 纯文字服务（仅 input: ["text"]）必须直接自动配置成功，且提交体绝不包含虚假 vision 槽位。
		const fixture = await mount({
			initial: catalog([], [{ ...deepseekProvider, keyPresent: false }]),
			connected: catalog([deepseekText], [{ ...deepseekProvider, keyPresent: true }]),
		});
		await connect("setup-provider-deepseek");
		await waitFor(() => fixture.writes.length === 1 && fixture.completed() === 1);
		assert.deepEqual(fixture.writes[0]?.strong?.model, { provider: "deepseek", id: "deepseek-v4.1-flash" });
		assert.deepEqual(fixture.writes[0]?.cheap?.model, { provider: "deepseek", id: "deepseek-v4.1-flash" });
		assert.equal(fixture.writes[0]?.vision, undefined);
		assert.equal(Object.hasOwn(fixture.writes[0]!, "vision"), false);
	});

	it("falls back to manual picker on text-only auto-save failure, allows retry without vision or connecting another service", async () => {
		// 纯文字自动保存失败后可回退手动选择并重试成功（仍无 vision），也可随时切去连接其他服务；反例：缺少主力模型时禁止保存。
		const fixture = await mount({
			initial: catalog([], [{ ...deepseekProvider, keyPresent: false }]),
			connected: catalog([deepseekText], [{ ...deepseekProvider, keyPresent: true }]),
			writeResponse: (count) => count === 1
				? Promise.resolve(Response.json({ error: "text write failed" }, { status: 500 }))
				: Promise.resolve(Response.json({ ok: true })),
		});
		await connect("setup-provider-deepseek");
		await waitFor(() => fixture.writes.length === 1 && Boolean(document.querySelector('[data-testid="setup-stage-pickers"]')));
		assert.match(element("setup-save-error").textContent ?? "", /自动配置失败：text write failed/);
		assert.equal(element("setup-save").hasAttribute("disabled"), false);
		assert.ok(element("setup-optional-vision"));
		await click(element("setup-connect-another"));
		assert.ok(element("setup-stage-keys"));
		await click(element("setup-back-to-pickers"));
		assert.ok(element("setup-stage-pickers"));
		await click(element("setup-save"));
		await waitFor(() => fixture.writes.length === 2 && fixture.completed() === 1);
		assert.equal(fixture.writes[1]?.vision, undefined);
		assert.equal(Object.hasOwn(fixture.writes[1]!, "vision"), false);
	});

	it("falls back to the manual picker after an automatic save failure", async () => {
		const fixture = await mount({
			initial: catalog([], [{ ...goProvider, keyPresent: false }]),
			connected: catalog([goFlash, goFast], [{ ...goProvider, keyPresent: true }]),
			writeResponse: (count) => count === 1
				? Promise.resolve(Response.json({ error: "fixture write failed" }, { status: 500 }))
				: Promise.resolve(Response.json({ ok: true })),
		});
		await connect("setup-provider-opencode-go");
		await waitFor(() => fixture.writes.length === 1 && Boolean(document.querySelector('[data-testid="setup-stage-pickers"]')));
		assert.match(element("setup-stage-pickers").textContent ?? "", /自动配置失败：fixture write failed/);
		assert.equal(fixture.completed(), 0);
		await click(element("setup-save"));
		await waitFor(() => fixture.writes.length === 2 && fixture.completed() === 1);
		assert.deepEqual(fixture.writes[1], fixture.writes[0]);
	});

	it("aborts an in-flight automatic save on unmount without reporting completion", async () => {
		let finishWrite!: (response: Response) => void;
		const pendingWrite = new Promise<Response>((resolve) => { finishWrite = resolve; });
		const fixture = await mount({
			initial: catalog([], [{ ...goProvider, keyPresent: false }]),
			connected: catalog([goFlash], [{ ...goProvider, keyPresent: true }]),
			writeResponse: () => pendingWrite,
		});
		await connect("setup-provider-opencode-go");
		await waitFor(() => fixture.writeSignals.length === 1);
		assert.equal(fixture.writeSignals[0]!.aborted, false);
		await act(async () => { root?.unmount(); });
		root = undefined;
		assert.equal(fixture.writeSignals[0]!.aborted, true);
		finishWrite(Response.json({ ok: true }));
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
		assert.equal(fixture.completed(), 0);
	});
});
