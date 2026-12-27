import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";

(globalThis as Record<string, unknown>).React = React;

type TestWindow = Window & {
	Event: typeof Event;
	HTMLTextAreaElement: typeof HTMLTextAreaElement;
};

async function withMountedStudio(
	run: (ctx: {
		document: Document;
		window: TestWindow;
		flush: () => Promise<void>;
		requests: { url: string; method?: string; body: unknown }[];
		pushed: string[];
	}) => Promise<void>,
	createResponse?: () => Response,
) {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const requests: { url: string; method?: string; body: unknown }[] = [];
	const pushed: string[] = [];
	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		KeyboardEvent: dom.window.KeyboardEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/huoran/handbooks" && init?.method === "POST") {
				requests.push({
					url,
					method: init.method,
					body: JSON.parse(String(init.body)) as unknown,
				});
				return createResponse?.() ?? Response.json({ handbook: { id: `hb_ime_${requests.length}` } });
			}
			return new Response(null, { status: 404 });
		},
	};
	if (!("CompositionEvent" in dom.window)) {
		(dom.window as unknown as Record<string, unknown>).CompositionEvent = class CompositionEvent extends Event {};
	}
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const { HandbookStudio } = await import("../components/huoran/handbook-studio.tsx");
	const root = createRoot(dom.document.getElementById("root")!);
	const router = {
		bfcacheId: "ime-handbook-fixture",
		back() {},
		forward() {},
		refresh() {},
		hmrRefresh() {},
		push(href: string) { pushed.push(href); },
		replace(href: string) { pushed.push(href); },
		async prefetch() {},
	};
	const flush = async () => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
	};
	try {
		await act(async () => {
			root.render(
				<AppRouterContext.Provider value={router}>
					<HandbookStudio initial={[]} />
				</AppRouterContext.Provider>,
			);
		});
		await run({
			document: dom.document as unknown as Document,
			window: dom.window as unknown as TestWindow,
			flush,
			requests,
			pushed,
		});
	} finally {
		await act(async () => {
			root.unmount();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	}
}

async function setTextarea(win: TestWindow, textarea: HTMLTextAreaElement, value: string) {
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")?.set;
		const tracker = Reflect.get(textarea, "_valueTracker") as { setValue?: (value: string) => void } | undefined;
		const previous = textarea.value;
		if (setter) setter.call(textarea, value);
		else textarea.value = value;
		tracker?.setValue?.(previous);
		textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
	});
}

async function composition(win: TestWindow, target: Element, type: string) {
	await act(async () => {
		target.dispatchEvent(new win.Event(type, { bubbles: true }));
	});
}

async function enterKey(win: TestWindow, target: Element, extra: Record<string, unknown> = {}) {
	const event = Object.assign(new win.Event("keydown", { bubbles: true, cancelable: true }), {
		key: "Enter",
		...extra,
	});
	await act(async () => {
		target.dispatchEvent(event);
	});
	return event;
}

const TOPIC = "想学daoshu导数的几何意义";

async function clickCreate(document: Document) {
	const button = [...document.querySelectorAll("button")].find((item) => /生成目录/.test(item.textContent ?? ""));
	assert.ok(button);
	await act(async () => {
		button.click();
	});
}


describe("讲义创建的输入法 Enter 守卫", () => {
	it("IME 组词与确认候选时 Ctrl+Enter 不建讲义且不阻止默认，退出组词后正常创建", async () => {
		await withMountedStudio(async ({ document, window, flush, requests, pushed }) => {
			const input = document.querySelector<HTMLTextAreaElement>("textarea");
			assert.ok(input);
			await setTextarea(window, input, TOPIC);

			await composition(window, input, "compositionstart");
			const imeConfirm = await enterKey(window, input, { ctrlKey: true, isComposing: true, keyCode: 229 });
			assert.equal(imeConfirm.defaultPrevented, false, "确认候选时不得 preventDefault");
			const activeComposition = await enterKey(window, input, { ctrlKey: true, keyCode: 13 });
			assert.equal(activeComposition.defaultPrevented, false);
			assert.equal(requests.length, 0, "组词期间不得创建讲义");

			await composition(window, input, "compositionend");
			const nativeFlagOnly = await enterKey(window, input, { ctrlKey: true, isComposing: true, keyCode: 13 });
			assert.equal(nativeFlagOnly.defaultPrevented, false);
			const legacyKeyCodeOnly = await enterKey(window, input, { ctrlKey: true, keyCode: 229 });
			assert.equal(legacyKeyCodeOnly.defaultPrevented, false);
			assert.equal(requests.length, 0, "仅通过 isComposing/keyCode 229 标记时也不得创建讲义");

			const plainEnter = await enterKey(window, input, { keyCode: 13 });
			const shiftEnter = await enterKey(window, input, { shiftKey: true, keyCode: 13 });
			assert.equal(plainEnter.defaultPrevented, false);
			assert.equal(shiftEnter.defaultPrevented, false);
			assert.equal(requests.length, 0);

			const create = await enterKey(window, input, { ctrlKey: true, keyCode: 13 });
			assert.equal(create.defaultPrevented, true);
			await flush();
			assert.deepEqual(requests, [
				{ url: "/api/huoran/handbooks", method: "POST", body: { topic: TOPIC } },
			]);
			assert.deepEqual(pushed, ["/handbooks/hb_ime_1"]);
		});
	});

	it("Meta+Enter 仍保留原创建行为", async () => {
		await withMountedStudio(async ({ document, window, flush, requests, pushed }) => {
			const input = document.querySelector<HTMLTextAreaElement>("textarea");
			assert.ok(input);
			await setTextarea(window, input, TOPIC);
			const create = await enterKey(window, input, { metaKey: true, keyCode: 13 });
			assert.equal(create.defaultPrevented, true);
			await flush();
			assert.deepEqual(requests, [
				{ url: "/api/huoran/handbooks", method: "POST", body: { topic: TOPIC } },
			]);
			assert.deepEqual(pushed, ["/handbooks/hb_ime_1"]);
		});
	});
	it("创建目录返回清晰失败时显示错误、保留输入且不跳转", async () => {
		await withMountedStudio(async ({ document, window, flush, pushed }) => {
			const input = document.querySelector<HTMLTextAreaElement>("textarea");
			assert.ok(input);
			await setTextarea(window, input, TOPIC);
			await clickCreate(document);
			await flush();
			const text = document.body.textContent ?? "";
			assert.match(text, /还没有配置可用的文字模型/);
			assert.equal(input.value, TOPIC, "失败后保留主题输入");
			assert.deepEqual(pushed, [], "失败不得跳转到不存在的讲义");
		}, () => Response.json(
			{ error: "还没有配置可用的文字模型，请先在设置中连接模型后重试。", failure: { code: "model_unconfigured" } },
			{ status: 503 },
		));
	});

});
