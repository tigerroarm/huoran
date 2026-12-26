import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import type { ModelCatalogEntry } from "../src/core/contracts/models.ts";

// As in render-update-banner: mount real React handlers against an isolated
// DOM. Fetch is wholly stubbed; no key, settings, or session writes can escape.
const dom = parseHTML("<html><body></body></html>");
Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
	requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
	cancelAnimationFrame: (id: number) => clearTimeout(id),
});
installModalDom(dom);
dom.window.HTMLElement.prototype.scrollIntoView = () => {};
const { SetupDialog } = await import("../components/setup-dialog.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");

const originalFetch = globalThis.fetch;
const provider = { id: "openrouter", envVar: "OPENROUTER_API_KEY", label: "OpenRouter" };
const deepseek = { id: "deepseek", envVar: "DEEPSEEK_API_KEY", label: "DeepSeek" };
const model: ModelCatalogEntry = {
	id: "fixture-text",
	name: "Fixture text",
	provider: provider.id,
	reasoning: false,
	input: ["text"],
	supportedLevels: ["off"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 8192,
	maxTokens: 1024,
};
let root: Root | null = null;
let host: HTMLDivElement | null = null;
let closed = 0;
let completed = 0;

async function mount({ keyed = false, catalogFails = false, emptyModels = false } = {}) {
	closed = 0;
	completed = 0;
	globalThis.fetch = async (input, init) => {
		assert.equal(init?.method ?? "GET", "GET", "interaction tests must not write data");
		const path = new URL(String(input), "http://localhost").pathname;
		assert.notEqual(path, "/api/huoran/local-models", "向导打开或交互时绝不得自动探测本机模型");
		if (path === "/api/keys") return Response.json({ providers: [provider, deepseek], keys: [] });
		if (path === "/api/custom-provider") return Response.json({ baseUrl: "", authMode: "keyless", keySource: "none", keyPresent: false, models: [], overrides: {}, manualModels: [] }, { headers: { etag: '"fixture"' } });
		assert.equal(path, "/api/models");
		if (catalogFails) throw new Error("fixture catalog failure");
		return Response.json({
			providers: [{ ...provider, keyPresent: keyed }],
			models: keyed && !emptyModels ? [model] : [],
			slots: { strong: null, cheap: null, vision: null },
		});
	};
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	function Harness() {
		const [open, setOpen] = React.useState(true);
		return <SetupDialog open={open} onClose={() => { closed++; setOpen(false); }} onDone={() => { completed++; }} />;
	}
	await act(async () => { root!.render(<InteractionLayersProvider><Harness /></InteractionLayersProvider>); });
}

function element(selector: string): HTMLElement {
	const node = document.querySelector<HTMLElement>(selector);
	assert.ok(node, `expected ${selector}`);
	return node;
}

async function event(target: HTMLElement, type: string) {
	await act(async () => {
		const dispatched = new dom.window.Event(type, { bubbles: true, cancelable: true });
		Object.assign(dispatched, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, detail: 1 });
		target.dispatchEvent(dispatched);
	});
}

async function click(target: HTMLElement) {
	for (const type of ["pointerdown", "pointerup", "click"]) await event(target, type);
}

async function escape() {
	await act(async () => {
		const key = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
		Object.assign(key, { key: "Escape" });
		document.dispatchEvent(key);
	});
}

afterEach(async () => {
	await act(async () => { root?.unmount(); });
	root = null;
	host?.remove();
	host = null;
	globalThis.fetch = originalFetch;
	assert.equal(completed, 0, "opening or dismissing setup must not save models");
});

describe("setup polish interactions", () => {
	it("first-run domestic providers lead and carry official key links; return only changes the local draft", async () => {
		await mount();
		const options = [...element('[data-testid="setup-provider-grid"]').querySelectorAll('button')];
		assert.deepEqual(options.map((e) => e.getAttribute("data-testid")), ["setup-provider-deepseek", "setup-provider-openrouter", "setup-provider-custom"]);
		assert.equal(new Set(options.map((e) => e.className)).size, 1, "all providers use the same visual style");
		assert.ok(element('[data-testid="setup-provider-custom"]').querySelector("svg"));
		assert.match(element('[data-testid="setup-provider-deepseek"]').innerHTML, /brands\.svg#deepseek-color/);
		assert.match(element('[data-testid="setup-provider-openrouter"]').innerHTML, /brands\.svg#openrouter-color/);
		await click(element('[data-testid="setup-provider-custom"]'));
		assert.ok(element('[data-testid="custom-baseurl-input"]'));
		assert.equal(document.querySelector('[data-testid="custom-reasoning-help"]'), null);
		await click(element('[data-testid="custom-cancel"]'));
		await click(element('[data-testid="setup-provider-deepseek"]'));
		const keyInput = element('[data-testid="setup-key-input"]') as HTMLInputElement;
		assert.equal(keyInput.getAttribute("type"), "password");
		assert.equal(keyInput.getAttribute("aria-label"), "DeepSeek API 密钥");
		assert.equal(element('[data-testid="setup-provider-docs"]').getAttribute("href"), "https://platform.deepseek.com/api_keys");
		assert.match(element('[data-testid="setup-stage-keys"]').textContent ?? "", /联网搜索已内置/);
		assert.equal(element('[data-testid="setup-key-save"]').hasAttribute("disabled"), true);
		await click(element('[data-testid="setup-stage-keys"] button[type="button"]'));
		assert.ok(element('[data-testid="setup-provider-custom"]'));
		assert.ok(element('[data-testid="setup-local-models-entry"]'));
		assert.equal(element('[data-testid="setup-demo-link"]').getAttribute("href"), "/demo");
		assert.equal(closed, 0);
	});

	it("mobile header keeps title and badge on their own lines and key page prioritizes get key, paste, verify and start", async () => {
		await mount();
		const header = element('[data-testid="setup-dialog"] header');
		assert.ok(header.className.includes("px-4") && header.className.includes("sm:px-7"), "mobile header uses compact padding, desktop keeps its rhythm");
		const title = element('[data-testid="setup-dialog"] h2');
		assert.equal(title.textContent?.trim(), "连接模型服务");
		assert.ok(title.className.includes("min-w-0") && title.className.includes("text-balance"), "title never squeezes into an orphan character");
		const titleGroup = title.parentElement as HTMLElement;
		assert.ok(titleGroup.className.includes("flex-wrap") && titleGroup.className.includes("min-w-0"), "badge wraps as a whole before squeezing the title");
		const badge = titleGroup.querySelector("span") as HTMLElement;
		assert.equal(badge.textContent?.trim(), "只需 1 个密钥");
		assert.ok(badge.className.includes("whitespace-nowrap") && badge.className.includes("shrink-0"), "badge text never breaks inside a word");

		const secondary = element('[data-testid="setup-secondary-entries"]');
		assert.ok(secondary.className.includes("grid-cols-2"), "local model and demo stay side by side on phones");
		assert.ok([...secondary.querySelectorAll("button,a")].every((el) => el.className.includes("min-h-11")));
		const stageHtml = element('[data-testid="setup-stage-keys"]').innerHTML;
		assert.ok(stageHtml.indexOf('data-testid="setup-secondary-entries"') < stageHtml.indexOf('data-testid="setup-provider-grid"'), "three routes are visible before scrolling the provider list");
		assert.ok(!stageHtml.includes("三步开始使用"), "redundant step strip is gone");

		await click(element('[data-testid="setup-provider-deepseek"]'));
		assert.ok(element('[data-testid="setup-provider-docs"]').className.includes("min-h-11"), "get-key link keeps a 44px touch target");
		const verify = element('[data-testid="setup-key-save-verify"]');
		assert.match(verify.textContent ?? "", /^验证并开始/);
		assert.equal(verify.getAttribute("data-variant"), "default");
		assert.equal(verify.getAttribute("type"), "button");
		const saveOnly = element('[data-testid="setup-key-save"]');
		assert.equal(saveOnly.textContent?.trim(), "仅保存并自动配置");
		assert.equal(saveOnly.getAttribute("data-variant"), "outline");
		assert.match(saveOnly.getAttribute("title") ?? "", /不发送测试消息/);
		assert.ok(element('[data-testid="setup-key-verify-disclosure"]').textContent?.includes("可能消耗少量额度"));
		assert.ok([verify, saveOnly].every((el) => el.className.includes("min-h-11")));
		assert.equal(closed, 0);
	});

	it("provider dropdown closes on a click elsewhere inside the dialog without closing setup", async () => {
		await mount();
		await click(element('[data-testid="setup-key-provider"]'));
		assert.ok(document.querySelector('[data-testid="setup-key-provider-menu"]'));
		await click(element('[data-testid="setup-dialog"] h2'));
		assert.equal(document.querySelector('[data-testid="setup-key-provider-menu"]'), null);
		assert.ok(document.querySelector('[data-testid="setup-dialog"]'));
		assert.equal(closed, 0);
	});

	it("provider trigger still toggles and picking an option still opens the key field", async () => {
		await mount();
		await click(element('[data-testid="setup-key-provider"]'));
		await click(element('[data-testid="setup-key-provider"]'));
		assert.equal(document.querySelector('[data-testid="setup-key-provider-menu"]'), null);
		await click(element('[data-testid="setup-key-provider"]'));
		await click(element('[data-testid="provider-option-openrouter"]'));
		assert.equal(document.querySelector('[data-testid="setup-key-provider-menu"]'), null);
		assert.ok(document.querySelector('[data-testid="setup-key-input"]'));
		assert.equal(closed, 0);
	});

	it("Escape closes the provider dropdown first, then setup on the next press", async () => {
		await mount();
		await click(element('[data-testid="setup-key-provider"]'));
		await escape();
		assert.equal(document.querySelector('[data-testid="setup-key-provider-menu"]'), null);
		assert.ok(document.querySelector('[data-testid="setup-dialog"]'));
		assert.equal(closed, 0);
		await escape();
		assert.equal(closed, 1);
		assert.equal(document.querySelector('[data-testid="setup-dialog"]'), null);
	});

	it("a genuine backdrop click closes setup and its open dropdown", async () => {
		await mount();
		await click(element('[data-testid="setup-key-provider"]'));
		await click(element('[data-testid="setup-backdrop"]'));
		assert.equal(closed, 1);
		assert.equal(document.querySelector('[data-testid="setup-dialog"]'), null);
		assert.equal(document.querySelector('[data-testid="setup-key-provider-menu"]'), null);
	});

	it("inside press followed by backdrop release and ancestor click does not dismiss setup", async () => {
		await mount();
		await event(element('[data-testid="setup-dialog"] h2'), "pointerdown");
		await event(element('[data-testid="setup-backdrop"]'), "pointerup");
		await event(element('[data-testid="setup-backdrop"]'), "click");
		assert.equal(closed, 0);
		assert.ok(document.querySelector('[data-testid="setup-dialog"]'));
	});

	it("model and thinking dropdowns keep outside-click dismissal, allow saving text-only without vision, and block when strong is missing", async () => {
		// 纯文字模型选好主力槽后即可保存，视觉槽保持可选且不伪造视觉；反例：主力槽缺失时保存按钮仍禁用。
		await mount({ keyed: true });
		assert.equal(
			element('[data-testid="setup-stage-pickers"] > p').textContent,
			"已选好主力模型，现在即可提问、讲解和刷题。视觉模型为可选项，需要看图或读 PDF 时再启用。",
		);
		assert.equal(element('[data-testid="setup-save"]').hasAttribute("disabled"), false);
		assert.ok(element('[data-testid="setup-optional-vision"]'));
		assert.equal(element('[data-testid="setup-pickers-demo-link"]').getAttribute("href"), "/demo");
		await click(element('[data-testid="setup-trigger-strong"]'));
		await click(element('[data-testid="setup-dialog"] h2'));
		assert.equal(document.querySelector('[data-testid="setup-menu-strong"]'), null);
		await click(element('[data-testid="setup-trigger-strong"]'));
		await click(element('[data-testid="model-option-fixture-text"]'));
		assert.match(element('[data-testid="setup-trigger-cheap"]').textContent ?? "", /Fixture text/);
		assert.equal(element('[data-testid="setup-trigger-vision"]').textContent?.includes("选择模型"), true);
		await click(element('[data-testid="setup-thinking-strong"]'));
		assert.ok(document.querySelector('[data-testid="setup-thinking-menu-strong"]'));
		await click(element('[data-testid="setup-dialog"] h2'));
		assert.equal(document.querySelector('[data-testid="setup-thinking-menu-strong"]'), null);
		assert.equal(closed, 0);

		// 反例：无任何可用模型导致主力槽为空时，保存按钮必须禁用并标出主力模型待选。
		await act(async () => { root?.unmount(); });
		root = null;
		host?.remove();
		host = null;
		await mount({ keyed: true, emptyModels: true });
		assert.equal(element('[data-testid="setup-save"]').hasAttribute("disabled"), true);
		assert.ok(element('[data-testid="setup-needed-strong"]'));
	});

	it("a missing model slot can connect another service without discarding the picker draft", async () => {
		await mount({ keyed: true });
		await click(element('[data-testid="setup-connect-another"]'));
		assert.ok(element('[data-testid="setup-stage-keys"]'));
		assert.equal(closed, 0);
	});

	it("the vision slot filters out built-in text-only models (image-capable or custom only)", async () => {
		await mount({ keyed: true });
		await click(element('[data-testid="setup-trigger-vision"]'));
		// The text-only openrouter fixture is neither image-capable nor a custom-
		// endpoint model, so the vision slot filters it out (built-ins must report
		// image input; only custom models stay selectable when capability is unknown).
		const menu = element('[data-testid="setup-menu-vision"]');
		assert.ok(!menu.textContent?.includes("fixture-text"));
		assert.ok(menu.textContent?.includes("没有匹配的模型。"));
	});

	it("catalog failure uses the Chinese error", async () => {
		await mount({ catalogFails: true });
		assert.ok(element('[data-testid="setup-dialog"]').textContent?.includes("模型目录加载失败，请检查网络连接。"));
	});
});
