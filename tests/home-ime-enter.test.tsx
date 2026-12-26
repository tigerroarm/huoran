import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import type { HomeLearningSnapshot } from "../components/huoran/home-state.ts";
import {
	BUILTIN_THEMES,
	DEFAULT_THEME,
	buildHomeDashboard,
	emptyLearnerMemory,
	type HomeDashboardData,
	type ModelCatalogResponse,
} from "../src/core/index.ts";

(globalThis as Record<string, unknown>).React = React;
type TestWindow = Window & {
	Event: typeof Event;
	HTMLTextAreaElement: typeof HTMLTextAreaElement;
};
const bootstrapWindow = globalThis.window as unknown as Record<string, unknown>;
if (!("CompositionEvent" in bootstrapWindow)) {
	bootstrapWindow.CompositionEvent = class CompositionEvent extends Event {};
}
const { HuoranHome } = await import("../components/huoran/home.tsx");
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");
const { AppearanceProvider } = await import("../components/settings/appearance.tsx");
const { SidebarProvider } = await import("../components/sidebar.tsx");

function emptyDashboard(): HomeDashboardData {
	return buildHomeDashboard({
		chats: [],
		memory: emptyLearnerMemory("2026-12-27T00:00:00.000Z"),
		handbooks: [],
		now: new Date("2026-12-27T00:00:00.000Z"),
	});
}

function makeHomeSnapshot(): HomeLearningSnapshot {
	return {
		courses: [],
		topics: [],
		plan: [],
		minutes: 30,
		date: "2026-12-27",
		stats: {
			masteredToday: 0,
			masteredWeek: 0,
			correctedToday: 0,
			due: 0,
			openErrors: 0,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
		openErrorsByCourse: {},
	};
}

function zeroKeysCatalog(): ModelCatalogResponse {
	return {
		models: [],
		defaults: null,
		rolePins: {
			researcher: null,
			demoBuilder: null,
			visualMaker: null,
			extractor: null,
			auditor: null,
			sideQuestion: null,
		},
		slots: { strong: null, cheap: null, vision: null },
		providers: [],
	};
}

function readyCatalog(): ModelCatalogResponse {
	const model = { provider: "deepseek", id: "deepseek-chat" };
	return {
		models: [
			{
				...model,
				name: "DeepSeek V3",
				input: ["text"],
				reasoning: false,
				supportedLevels: ["off"],
				contextWindow: 64000,
				maxTokens: 8192,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			} as unknown as ModelCatalogResponse["models"][number],
		],
		defaults: null,
		rolePins: {
			researcher: null,
			demoBuilder: null,
			visualMaker: null,
			extractor: null,
			auditor: null,
			sideQuestion: null,
		},
		slots: {
			strong: { model, thinkingLevel: "off" },
			cheap: { model, thinkingLevel: "off" },
			vision: null,
		},
		providers: [{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: true }],
	};
}

interface MountOptions {
	catalog: ModelCatalogResponse;
	initialConfigured: boolean;
}

async function withMountedHome(
	options: MountOptions,
	run: (ctx: {
		document: Document;
		window: TestWindow;
		flush: () => Promise<void>;
		chatCreationBodies: unknown[];
		pushedUrls: string[];
	}) => Promise<void>,
) {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	const chatCreationBodies: unknown[] = [];
	const pushedUrls: string[] = [];
	const localData = new Map<string, string>();
	const sessionData = new Map<string, string>();

	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const win = dom.window as unknown as Record<string, unknown>;
	if (!("CompositionEvent" in win)) {
		win.CompositionEvent = class CompositionEvent extends Event {};
	}
	win.isSecureContext = true;
	delete win.SpeechRecognition;
	delete win.webkitSpeechRecognition;
	win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
	const style = () => ({
		display: "block",
		visibility: "visible",
		position: "static",
		overflow: "visible",
		paddingLeft: "0px",
		paddingRight: "0px",
		marginLeft: "0px",
		marginRight: "0px",
		borderLeftWidth: "0px",
		borderRightWidth: "0px",
	});
	win.getComputedStyle = style;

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
		MutationObserver: dom.window.MutationObserver,
		NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
		getComputedStyle: style,
		navigator: { maxTouchPoints: 0, userAgent: "fixture" },
		localStorage: {
			getItem: (key: string) => localData.get(key) ?? null,
			setItem: (key: string, value: string) => { localData.set(key, value); },
			removeItem: (key: string) => { localData.delete(key); },
		},
		sessionStorage: {
			getItem: (key: string) => sessionData.get(key) ?? null,
			setItem: (key: string, value: string) => { sessionData.set(key, value); },
			removeItem: (key: string) => { sessionData.delete(key); },
		},
		requestAnimationFrame: (callback: () => void) => { callback(); return 1; },
		cancelAnimationFrame: () => {},
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/models") return Response.json(options.catalog);
			if (url === "/api/themes") return Response.json({ themes: BUILTIN_THEMES });
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url.startsWith("/api/stt/token?probe=1")) return Response.json({ available: false });
			if (url.startsWith("/api/huoran/learning")) return Response.json(makeHomeSnapshot());
			if (url.startsWith("/api/huoran/dashboard")) return new Response("Not Found", { status: 404 });
			if (url === "/api/chats" && init?.method === "POST") {
				chatCreationBodies.push(JSON.parse(String(init.body)));
				return Response.json({ id: `chat_home_${chatCreationBodies.length}` });
			}
			if (url.startsWith("/api/chats") || url.startsWith("/api/huoran/memory") || url.startsWith("/api/sources")) {
				return Response.json({ chats: [], memory: { entries: [] }, sources: [] });
			}
			return new Response("Not Found", { status: 404 });
		},
	};

	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);
	const router = {
		bfcacheId: "ime-home-fixture",
		back() {},
		forward() {},
		refresh() {},
		hmrRefresh() {},
		push(href: string) { pushedUrls.push(href); },
		replace(href: string) { pushedUrls.push(href); },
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
					<PathnameContext.Provider value="/">
						<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
							<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
								<SidebarProvider>
									<InteractionLayersProvider>
										<HuoranHome
											initialConfigured={options.initialConfigured}
											dashboard={emptyDashboard()}
										/>
									</InteractionLayersProvider>
								</SidebarProvider>
							</AppearanceProvider>
						</ServerEventsProvider>
					</PathnameContext.Provider>
				</AppRouterContext.Provider>,
			);
		});
		await flush();
		await run({
			document: dom.document as unknown as Document,
			window: dom.window as unknown as TestWindow,
			flush,
			chatCreationBodies,
			pushedUrls,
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

describe("首页输入法 Enter 守卫", () => {
	it("IME 组词与确认候选时 Enter 不提交且不阻止默认，退出组词后恢复正常提交", async () => {
		await withMountedHome({ catalog: readyCatalog(), initialConfigured: true }, async ({
			document,
			window,
			flush,
			chatCreationBodies,
			pushedUrls,
		}) => {
			const input = document.querySelector<HTMLTextAreaElement>('[data-testid="home-composer-input"]');
			assert.ok(input);
			await setTextarea(window, input, "想学daoshu");

			await composition(window, input, "compositionstart");
			const imeConfirm = await enterKey(window, input, { isComposing: true, keyCode: 229 });
			assert.equal(imeConfirm.defaultPrevented, false, "确认候选时不得 preventDefault");
			const activeComposition = await enterKey(window, input, { keyCode: 13 });
			assert.equal(activeComposition.defaultPrevented, false);
			assert.equal(chatCreationBodies.length, 0, "组词期间不得提交");

			await composition(window, input, "compositionend");
			const nativeFlagOnly = await enterKey(window, input, { isComposing: true, keyCode: 13 });
			assert.equal(nativeFlagOnly.defaultPrevented, false);
			const legacyKeyCodeOnly = await enterKey(window, input, { keyCode: 229 });
			assert.equal(legacyKeyCodeOnly.defaultPrevented, false);
			assert.equal(chatCreationBodies.length, 0, "浏览器只通过 isComposing/keyCode 229 标记时也不得提交");

			const newline = await enterKey(window, input, { shiftKey: true, keyCode: 13 });
			assert.equal(newline.defaultPrevented, false, "Shift+Enter 保持换行");
			assert.equal(chatCreationBodies.length, 0);

			const submit = await enterKey(window, input, { keyCode: 13 });
			assert.equal(submit.defaultPrevented, true);
			await flush();
			assert.deepEqual(chatCreationBodies, [{ title: "想学daoshu", direct: true }]);
			assert.equal(pushedUrls.at(-1), "/chat/chat_home_1");
		});
	});

	it("未配置模型时 IME 候选阶段 Enter 不误开设置，正常 Enter 仍打开设置并保留草稿", async () => {
		await withMountedHome({ catalog: zeroKeysCatalog(), initialConfigured: false }, async ({
			document,
			window,
			flush,
		}) => {
			const input = document.querySelector<HTMLTextAreaElement>('[data-testid="home-composer-input"]');
			assert.ok(input);
			await setTextarea(window, input, "想学daoshu");

			await composition(window, input, "compositionstart");
			const imeConfirm = await enterKey(window, input, { isComposing: true, keyCode: 229 });
			assert.equal(imeConfirm.defaultPrevented, false);
			await flush();
			assert.equal(document.querySelector('[data-testid="setup-dialog"]'), null);
			assert.equal(document.querySelector('[data-testid="home-draft-notice"]'), null);
			assert.equal(input.value, "想学daoshu");

			const nextInput = document.querySelector<HTMLTextAreaElement>('[data-testid="home-composer-input"]');
			assert.ok(nextInput);
			await composition(window, nextInput, "compositionend");
			const enter = await enterKey(window, nextInput, { keyCode: 13 });
			assert.equal(enter.defaultPrevented, true);
			await flush();
			assert.ok(document.querySelector('[data-testid="setup-dialog"]'));
			assert.ok(document.querySelector('[data-testid="home-draft-notice"]'));
			const current = document.querySelector<HTMLTextAreaElement>('[data-testid="home-composer-input"]');
			assert.equal(current?.value, "想学daoshu", "打开设置前保留草稿");
		});
	});

	it("Ctrl/Meta+Enter 仍保留原提交行为", async () => {
		for (const modifier of ["ctrlKey", "metaKey"] as const) {
			await withMountedHome({ catalog: readyCatalog(), initialConfigured: true }, async ({
				document,
				window,
				flush,
				chatCreationBodies,
			}) => {
				const input = document.querySelector<HTMLTextAreaElement>('[data-testid="home-composer-input"]');
				assert.ok(input);
				await setTextarea(window, input, "想学导数的几何意义");
				const event = await enterKey(window, input, { [modifier]: true, keyCode: 13 });
				assert.equal(event.defaultPrevented, true);
				await flush();
				assert.deepEqual(chatCreationBodies, [{ title: "想学导数的几何意义", direct: true }]);
			});
		}
	});
});
