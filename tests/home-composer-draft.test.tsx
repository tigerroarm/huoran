import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { HuoranHome } from "../components/huoran/home.tsx";
import {
	clearHomeComposerDraft,
	hasHomeComposerContent,
	normalizeHomeComposerDraft,
	readHomeComposerDraft,
	writeHomeComposerDraft,
	type HomeComposerDraft,
} from "../components/huoran/home-composer-draft.ts";
import type { HomeLearningSnapshot } from "../components/huoran/home-state.ts";
import {
	FIRST_LESSON_FORMAT,
	FIRST_LESSON_STORAGE_KEY,
	FIRST_LESSON_VERSION,
	parseFirstLessonRecord,
} from "../components/huoran/first-lesson-record.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import {
	BUILTIN_THEMES,
	DEFAULT_THEME,
	buildHomeDashboard,
	emptyLearnerMemory,
	type HomeDashboardData,
	type ModelCatalogResponse,
} from "../src/core/index.ts";

(globalThis as Record<string, unknown>).React = React;

const PNG_1X1 =
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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

function readyCatalog(): ModelCatalogResponse {
	return {
		models: [
			{
				provider: "deepseek",
				id: "deepseek-chat",
				name: "DeepSeek V3",
				imageInput: false,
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
			strong: { model: { provider: "deepseek", id: "deepseek-chat" }, thinkingLevel: "off" },
			cheap: { model: { provider: "deepseek", id: "deepseek-chat" }, thinkingLevel: "off" },
			vision: { model: { provider: "deepseek", id: "deepseek-chat" }, thinkingLevel: "off" },
		},
		providers: [{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: true }],
	};
}

interface FixtureOptions {
	catalog?: ModelCatalogResponse;
	initialConfigured?: boolean;
	online?: boolean;
	chatCreationResponse?: (url: string, init: RequestInit | undefined, body: unknown) => Promise<Response> | Response;
	materialUploadResponse?: (file: File | null, init: RequestInit | undefined) => Promise<Response> | Response;
}

class TestFileReader {
	result: string | null = null;
	onload: (() => void) | null = null;
	onerror: (() => void) | null = null;
	readAsDataURL(file: Blob) {
		void file.arrayBuffer().then(
			(buffer) => {
				this.result = `data:${file.type};base64,${Buffer.from(buffer).toString("base64")}`;
				this.onload?.();
			},
			() => this.onerror?.(),
		);
	}
}

async function createHomeTab(options: FixtureOptions = {}) {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	const fetchedUrls: string[] = [];
	const pushedUrls: string[] = [];
	const chatCreationBodies: unknown[] = [];
	const materialUploads: File[] = [];
	const localData = new Map<string, string>();
	const sessionData = new Map<string, string>();
	const localWrites: string[] = [];
	const sessionWrites: string[] = [];

	// linkedom 默认没有 oninput，React 会因此退回 change 事件；补齐后受控 textarea 的 onChange 可收到 input。
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });

	const win = dom.window as unknown as Record<string, unknown>;
	win.isSecureContext = true;
	win.SpeechRecognition = undefined;
	win.webkitSpeechRecognition = undefined;
	const navigationListeners = new Set<() => void>();
	const navigation = {
		currentEntry: { url: "http://localhost/" },
		addEventListener: (type: string, listener: () => void) => {
			if (type === "currententrychange") navigationListeners.add(listener);
		},
	};
	win.navigation = navigation;
	const navigateTo = (url: string) => {
		navigation.currentEntry.url = new URL(url, "http://localhost").toString();
		for (const listener of navigationListeners) listener();
	};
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

	const navigatorMock: { maxTouchPoints: number; userAgent: string; onLine?: boolean } = {
		maxTouchPoints: 0,
		userAgent: "fixture",
		...(options.online === undefined ? {} : { onLine: options.online }),
	};
	let activeRoot: ReturnType<typeof import("react-dom/client").createRoot> | null = null;
	const flush = async () => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
	};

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
		navigator: navigatorMock,
		localStorage: {
			getItem: (key: string) => localData.get(key) ?? null,
			setItem: (key: string, value: string) => {
				localWrites.push(`${key}=${value}`);
				localData.set(key, value);
			},
			removeItem: (key: string) => {
				localData.delete(key);
			},
		},
		sessionStorage: {
			getItem: (key: string) => sessionData.get(key) ?? null,
			setItem: (key: string, value: string) => {
				sessionWrites.push(`${key}=${value}`);
				sessionData.set(key, value);
			},
			removeItem: (key: string) => {
				sessionData.delete(key);
			},
		},
		requestAnimationFrame: (callback: () => void) => {
			callback();
			return 1;
		},
		cancelAnimationFrame: () => {},
		ResizeObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
		FileReader: TestFileReader,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			fetchedUrls.push(url);
			if (url === "/api/models") return Response.json(options.catalog ?? readyCatalog());
			if (url === "/api/themes") return Response.json({ themes: BUILTIN_THEMES });
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url.startsWith("/api/stt/token?probe=1")) return Response.json({ available: false });
			if (url.startsWith("/api/huoran/learning")) return Response.json(makeHomeSnapshot());
			if (url.startsWith("/api/huoran/dashboard")) return new Response("Not Found", { status: 404 });
			if (url === "/api/huoran/materials" && init?.method === "POST") {
				const body = init.body;
				const file = body instanceof FormData ? body.get("file") : null;
				const upload = file && typeof file === "object" && "name" in file && "size" in file
					? file as File
					: null;
				if (upload) materialUploads.push(upload);
				if (options.materialUploadResponse) return options.materialUploadResponse(upload, init);
				return Response.json({
					material: {
						id: `mat_home_${materialUploads.length}`,
						title: upload ? upload.name.replace(/\.[^.]+$/, "") || "资料" : "资料",
						sections: [],
						size: upload?.size ?? 0,
					},
				});
			}
			if (url === "/api/chats" && init?.method === "POST") {
				const body: unknown = JSON.parse(String(init.body));
				chatCreationBodies.push(body);
				if (options.chatCreationResponse) return options.chatCreationResponse(url, init, body);
				return Response.json({ id: `chat_home_${chatCreationBodies.length}` });
			}
			if (url.startsWith("/api/chats") || url.startsWith("/api/huoran/memory") || url.startsWith("/api/sources")) {
				return Response.json({ chats: [], memory: { entries: [] }, sources: [] });
			}
			return new Response("Not Found", { status: 404 });
		},
	};

	const saved = new Map(
		Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const router = {
		bfcacheId: "home-tab-fixture",
		back() {},
		forward() {},
		refresh() {},
		hmrRefresh() {},
		push(href: string) {
			pushedUrls.push(href);
		},
		replace(href: string) {
			pushedUrls.push(href);
		},
		async prefetch() {},
	};

	const { createRoot } = await import("react-dom/client");

	const mount = async () => {
		const container = dom.document.createElement("div");
		container.id = "root";
		const existing = dom.document.getElementById("root");
		if (existing?.parentNode) existing.parentNode.replaceChild(container, existing);
		else dom.document.body.appendChild(container);
		const root = createRoot(container);
		activeRoot = root;
		await act(async () => {
			root.render(
				<AppRouterContext.Provider value={router}>
					<PathnameContext.Provider value="/">
						<ServerEventsProvider connect={() => ({ close() {}, onOpen() {}, onEvent() {} })}>
							<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
								<SidebarProvider>
									<InteractionLayersProvider>
										<HuoranHome
											initialConfigured={options.initialConfigured ?? true}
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
	};

	const unmount = async () => {
		if (!activeRoot) return;
		const root = activeRoot;
		activeRoot = null;
		await act(async () => {
			root.unmount();
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
	};

	const cleanup = async () => {
		await unmount();
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};

	return {
		window: win as unknown as Window & { HTMLTextAreaElement: typeof HTMLTextAreaElement; Event: typeof Event },
		document: dom.document as unknown as Document,
		fetchedUrls,
		pushedUrls,
		chatCreationBodies,
		materialUploads,
		localWrites,
		sessionWrites,
		sessionData,
		navigateTo,
		flush,
		mount,
		unmount,
		cleanup,
	};
}

type HomeTab = Awaited<ReturnType<typeof createHomeTab>>;

const FIRST_LESSON_FIELDS = ["format", "version", "openedAt", "startedAt", "completedAt"];

/** 首页挂载只允许写入唯一一条本机首课计时；按精确结构白名单核对，草稿仍不得落盘。 */
function assertOnlyFirstLessonTimerWrite(writes: readonly string[], sessionWrites: readonly string[]): string {
	assert.deepEqual(sessionWrites, [], "sessionStorage must stay empty");
	assert.equal(writes.length, 1, "only the one-time local first-lesson timer may be written");
	const [timerWrite] = writes;
	assert.ok(timerWrite, "missing first-lesson timer write");
	assert.ok(
		timerWrite.startsWith(`${FIRST_LESSON_STORAGE_KEY}=`),
		"localStorage may only contain the first-lesson timer key",
	);
	const raw = timerWrite.slice(FIRST_LESSON_STORAGE_KEY.length + 1);
	const json: unknown = JSON.parse(raw);
	assert.ok(json !== null && typeof json === "object" && !Array.isArray(json));
	assert.deepEqual(Object.keys(json as Record<string, unknown>), FIRST_LESSON_FIELDS);
	const parsed = parseFirstLessonRecord(raw);
	assert.ok(parsed.status === "valid", "first-lesson timer record must parse as valid");
	assert.equal(parsed.record.format, FIRST_LESSON_FORMAT);
	assert.equal(parsed.record.version, FIRST_LESSON_VERSION);
	assert.ok(Number.isSafeInteger(parsed.record.openedAt) && parsed.record.openedAt > 0);
	assert.equal(parsed.record.startedAt, null);
	assert.equal(parsed.record.completedAt, null);
	return timerWrite;
}

function queryTestId<T extends HTMLElement = HTMLElement>(document: Document, id: string): T | null {
	return document.querySelector<T>(`[data-testid="${id}"]`);
}

async function setTextarea(tab: HomeTab, textarea: HTMLTextAreaElement, value: string) {
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(tab.window.HTMLTextAreaElement.prototype, "value")?.set;
		const tracker = Reflect.get(textarea, "_valueTracker") as { setValue?: (value: string) => void } | undefined;
		const previous = textarea.value;
		if (setter) setter.call(textarea, value);
		else textarea.value = value;
		tracker?.setValue?.(previous);
		textarea.dispatchEvent(new tab.window.Event("input", { bubbles: true }));
	});
}

async function dropFiles(tab: HomeTab, files: File[]) {
	const target = queryTestId(tab.document, "home-composer");
	assert.ok(target, "home composer must be mounted");
	await act(async () => {
		target.dispatchEvent(Object.assign(new tab.window.Event("drop", { bubbles: true, cancelable: true }), {
			dataTransfer: { files, types: ["Files"] },
		}));
	});
	await tab.flush();
}

async function chooseMode(tab: HomeTab, label: string) {
	const option = [...tab.document.querySelectorAll('[role="radio"]')].find(
		(element) => element.textContent?.trim() === label,
	) as HTMLButtonElement | undefined;
	assert.ok(option, `mode option ${label} must exist`);
	await act(async () => {
		option.click();
	});
}

function makeImage(name = "题目.png", type = "image/png"): File {
	return new File([Buffer.from(PNG_1X1, "base64")], name, { type });
}

describe("home composer draft memory store", () => {
	it("round-trips validated drafts per window scope and clones nested images", () => {
		const windowA = {};
		const windowB = {};
		const draft: HomeComposerDraft = {
			mode: "course",
			topic: "  保留自定义文本  ",
			images: [{ type: "image", data: PNG_1X1, mimeType: "image/png" }],
			importedMaterial: { id: "mat_1", title: "讲义" },
		};
		writeHomeComposerDraft(draft, windowA);
		assert.deepEqual(readHomeComposerDraft(windowA), draft);
		assert.equal(readHomeComposerDraft(windowB), null, "different windows must not share drafts");
		assert.equal(readHomeComposerDraft(null), null);

		const read = readHomeComposerDraft(windowA);
		assert.ok(read);
		read.images[0]!.data = "mutated";
		read.importedMaterial!.title = "changed";
		draft.images[0]!.data = "source-mutated";
		draft.importedMaterial!.title = "source-changed";
		assert.deepEqual(readHomeComposerDraft(windowA), {
			mode: "course",
			topic: "  保留自定义文本  ",
			images: [{ type: "image", data: PNG_1X1, mimeType: "image/png" }],
			importedMaterial: { id: "mat_1", title: "讲义" },
		});

		clearHomeComposerDraft(windowA);
		assert.equal(readHomeComposerDraft(windowA), null);
		assert.equal(readHomeComposerDraft(windowB), null);
	});

	it("rejects invalid payloads, caps images, and drops empty or whitespace-only drafts", () => {
		assert.deepEqual(
			normalizeHomeComposerDraft({
				mode: "unknown",
				topic: "   ",
				images: [
					{ type: "image", data: PNG_1X1, mimeType: "image/png" },
					{ type: "image", data: "", mimeType: "image/png" },
					{ type: "image", data: PNG_1X1, mimeType: "image/svg+xml" },
				],
				importedMaterial: { id: " ", title: "无 id" },
			}),
			{
				mode: "ask",
				topic: "",
				images: [{ type: "image", data: PNG_1X1, mimeType: "image/png" }],
				importedMaterial: null,
			},
		);

		const scope = {};
		const six = Array.from({ length: 6 }, () => ({ type: "image" as const, data: PNG_1X1, mimeType: "image/png" as const }));
		writeHomeComposerDraft({ mode: "practice", topic: "", images: six, importedMaterial: null }, scope);
		const stored = readHomeComposerDraft(scope);
		assert.ok(stored);
		assert.equal(stored.images.length, 4);
		assert.equal(hasHomeComposerContent(stored), true);

		writeHomeComposerDraft({ mode: "practice", topic: "   ", images: [], importedMaterial: null }, scope);
		assert.equal(readHomeComposerDraft(scope), null, "whitespace-only mode is not a draft");
		writeHomeComposerDraft({ mode: "ask", topic: "", images: [], importedMaterial: { id: "mat_2", title: "笔记" } }, scope);
		assert.deepEqual(readHomeComposerDraft(scope), {
			mode: "ask",
			topic: "",
			images: [],
			importedMaterial: { id: "mat_2", title: "笔记" },
		});
	});
});

describe("HuoranHome draft return across same-tab navigation", () => {
	it("restores text, mode, image, and imported material after reading a material, without reposting", async () => {
		const tab = await createHomeTab();
		try {
			await tab.mount();
			const storageBaseline = tab.localWrites.length + tab.sessionWrites.length;
			await chooseMode(tab, "系统课");
			const input = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(input);
			const text = "  复合函数求导先看哪一层？  ";
			await setTextarea(tab, input, text);
			await dropFiles(tab, [makeImage("题目.png")]);
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 1);
			await dropFiles(tab, [new File(["# 讲义"], "复习讲义.md", { type: "text/markdown" })]);
			assert.equal(tab.materialUploads.length, 1);
			assert.equal(
				queryTestId(tab.document, "home-material-read-link")?.getAttribute("href"),
				"/materials?id=mat_home_1",
			);
			assert.equal(tab.localWrites.length + tab.sessionWrites.length, storageBaseline);
			assert.equal(tab.pushedUrls.length, 0);
			assert.equal(tab.chatCreationBodies.length, 0);

			// 模拟 Next 客户端导航到阅读页：首页组件卸载；同一 window 返回后重新挂载。
			await tab.unmount();
			await tab.mount();

			const restoredInput = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(restoredInput);
			assert.equal(restoredInput.value, text);
			const checkedMode = [...tab.document.querySelectorAll('[role="radio"]')].find(
				(element) => element.getAttribute("aria-checked") === "true",
			);
			assert.equal(checkedMode?.textContent?.trim(), "系统课");
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 1);
			const restoredImage = tab.document.querySelector('[data-testid="home-composer-images"] img') as HTMLImageElement | null;
			assert.equal(restoredImage?.getAttribute("src"), `data:image/png;base64,${PNG_1X1}`);
			assert.match(queryTestId(tab.document, "home-material-notice")?.textContent ?? "", /已导入《复习讲义》/);
			assert.equal(
				queryTestId(tab.document, "home-material-read-link")?.getAttribute("href"),
				"/materials?id=mat_home_1",
			);
			assert.equal(tab.materialUploads.length, 1, "restore must not re-import the material");
			assert.equal(tab.chatCreationBodies.length, 0, "restore must not auto-send");
			assert.equal(tab.pushedUrls.length, 0);
			assert.equal(tab.localWrites.length + tab.sessionWrites.length, storageBaseline);

			// 再模拟“我的资料”入口返回，草稿仍在同一标签页保留。
			await tab.unmount();
			await tab.mount();
			assert.equal(
				queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input")?.value,
				text,
			);
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 1);
			assert.match(queryTestId(tab.document, "home-material-notice")?.textContent ?? "", /已导入《复习讲义》/);
			assert.equal(tab.materialUploads.length, 1);
			assert.equal(tab.chatCreationBodies.length, 0);
			assert.equal(
				queryTestId(tab.document, "home-materials-link")?.getAttribute("href"),
				"/materials",
			);
		} finally {
			await tab.cleanup();
		}
	});

	it("keeps the draft for material routes but clears it when a new session starts", async () => {
		const tab = await createHomeTab();
		try {
			await tab.mount();
			await chooseMode(tab, "系统课");
			const input = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(input);
			await setTextarea(tab, input, "阅读资料前写下的草稿");
			await dropFiles(tab, [makeImage("题目.png")]);

			tab.navigateTo("/materials?id=mat_home_1");
			await tab.unmount();
			await tab.mount();
			assert.equal(
				queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input")?.value,
				"阅读资料前写下的草稿",
			);
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 1);

			tab.navigateTo("/chat/new?mode=practice");
			await tab.unmount();
			await tab.mount();
			assert.equal(queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input")?.value, "");
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 0);
			const checkedMode = [...tab.document.querySelectorAll('[role="radio"]')].find(
				(element) => element.getAttribute("aria-checked") === "true",
			);
			assert.equal(checkedMode?.textContent?.trim(), "问答");
		} finally {
			await tab.cleanup();
		}
	});

	it("clears the draft after a successful send and never resurrects it on return", async () => {
		const tab = await createHomeTab();
		try {
			await tab.mount();
			await chooseMode(tab, "刷题");
			const input = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(input);
			await setTextarea(tab, input, "求极限的先化简再代入");
			await dropFiles(tab, [makeImage("题目.png")]);
			await dropFiles(tab, [new File(["# 讲义"], "复习讲义.md", { type: "text/markdown" })]);
			assert.equal(tab.materialUploads.length, 1);

			const submit = queryTestId<HTMLButtonElement>(tab.document, "home-composer-submit");
			assert.ok(submit);
			await act(async () => {
				submit.click();
			});
			await tab.flush();
			assert.deepEqual(tab.chatCreationBodies, [{ title: "求极限的先化简再代入", kind: "practice" }]);
			assert.equal(tab.pushedUrls.at(-1), "/chat/chat_home_1");
			assert.equal(tab.materialUploads.length, 1, "sending must not re-import material");

			await tab.unmount();
			await tab.mount();

			const restoredInput = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(restoredInput);
			assert.equal(restoredInput.value, "");
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 0);
			assert.equal(queryTestId(tab.document, "home-material-notice"), null);
			const checkedMode = [...tab.document.querySelectorAll('[role="radio"]')].find(
				(element) => element.getAttribute("aria-checked") === "true",
			);
			assert.equal(checkedMode?.textContent?.trim(), "问答");
			assert.equal(queryTestId<HTMLButtonElement>(tab.document, "home-composer-submit")?.disabled, true);
			assert.equal(tab.chatCreationBodies.length, 1, "return after success must not auto-send again");
			assert.equal(tab.materialUploads.length, 1);
		} finally {
			await tab.cleanup();
		}
	});

	it("clears the draft when the learner actively removes all content", async () => {
		const tab = await createHomeTab();
		try {
			await tab.mount();
			await chooseMode(tab, "系统课");
			const input = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(input);
			await setTextarea(tab, input, "先保留这段文字");
			await dropFiles(tab, [makeImage("题目.png")]);

			const removeImage = tab.document.querySelector('[aria-label="移除第 1 张图片"]') as HTMLButtonElement | null;
			assert.ok(removeImage);
			await act(async () => {
				removeImage.click();
			});
			await tab.unmount();
			await tab.mount();
			assert.equal(queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input")?.value, "先保留这段文字");
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 0);

			const nextInput = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(nextInput);
			await setTextarea(tab, nextInput, "   ");
			await tab.unmount();
			await tab.mount();
			assert.equal(queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input")?.value, "");
			const checkedMode = [...tab.document.querySelectorAll('[role="radio"]')].find(
				(element) => element.getAttribute("aria-checked") === "true",
			);
			assert.equal(checkedMode?.textContent?.trim(), "问答");
			assert.equal(queryTestId<HTMLButtonElement>(tab.document, "home-composer-submit")?.disabled, true);
		} finally {
			await tab.cleanup();
		}
	});

	it("keeps the draft after a failed send, restores it for manual retry, and clears after retry succeeds", async () => {
		let attempts = 0;
		const tab = await createHomeTab({
			online: false,
			chatCreationResponse: async () => {
				if (++attempts === 1) throw new TypeError("Failed to fetch");
				return Response.json({ id: "chat_after_retry" });
			},
		});
		try {
			await tab.mount();
			await chooseMode(tab, "系统课");
			const input = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(input);
			await setTextarea(tab, input, "失败后仍要保留的提问");
			await dropFiles(tab, [makeImage("题目.png")]);
			const submit = queryTestId<HTMLButtonElement>(tab.document, "home-composer-submit");
			assert.ok(submit);
			await act(async () => {
				submit.click();
			});
			await tab.flush();
			assert.equal(tab.chatCreationBodies.length, 1);
			assert.match(tab.document.querySelector('[role="alert"]')?.textContent ?? "", /重连|网络|离线/);
			assert.equal(tab.pushedUrls.length, 0);

			await tab.unmount();
			await tab.mount();
			const restoredInput = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(restoredInput);
			assert.equal(restoredInput.value, "失败后仍要保留的提问");
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 1);
			const checkedMode = [...tab.document.querySelectorAll('[role="radio"]')].find(
				(element) => element.getAttribute("aria-checked") === "true",
			);
			assert.equal(checkedMode?.textContent?.trim(), "系统课");
			assert.equal(tab.chatCreationBodies.length, 1, "restore while retrying must not auto-resubmit");

			(globalThis.navigator as { onLine?: boolean }).onLine = true;
			const retry = queryTestId<HTMLButtonElement>(tab.document, "home-composer-submit");
			assert.ok(retry);
			await act(async () => {
				retry.click();
			});
			await tab.flush();
			assert.equal(tab.chatCreationBodies.length, 2);
			assert.equal(tab.pushedUrls.at(-1), "/chat/chat_after_retry");

			await tab.unmount();
			await tab.mount();
			assert.equal(queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input")?.value, "");
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 0);
		} finally {
			await tab.cleanup();
		}
	});

	it("drops private draft data on a new window/tab after a refresh or close", async () => {
		const first = await createHomeTab();
		try {
			await first.mount();
			const timerWrite = assertOnlyFirstLessonTimerWrite(first.localWrites, first.sessionWrites);
			await chooseMode(first, "系统课");
			const input = queryTestId<HTMLTextAreaElement>(first.document, "home-composer-input");
			assert.ok(input);
			await setTextarea(first, input, "只存在当前窗口的私密问题");
			await dropFiles(first, [makeImage("私密题图.png")]);
			assert.equal(first.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 1);
			await dropFiles(first, [new File(["# 讲义"], "私密讲义.md", { type: "text/markdown" })]);
			assert.equal(first.materialUploads.length, 1);
			assert.match(queryTestId(first.document, "home-material-notice")?.textContent ?? "", /已导入《私密讲义》/);
			// 首课计时记录在草稿写入前后保持不变；草稿内容、图片、资料引用和模式都不进入 Web 存储。
			assert.deepEqual(first.localWrites, [timerWrite], "composing the draft must not add or rewrite web storage");
			assert.deepEqual(first.sessionWrites, [], "composing the draft must not persist to sessionStorage");
			const persisted = [...first.localWrites, ...first.sessionWrites].join("\n");
			assert.doesNotMatch(
				persisted,
				/只存在当前窗口的私密问题|私密题图|私密讲义|mat_home_1|data:image|base64|"mode"|"topic"|"images"|"importedMaterial"|course|practice/i,
			);
			assert.equal(persisted.includes(PNG_1X1), false);
			await first.unmount();
			assert.deepEqual(first.localWrites, [timerWrite], "closing must not rewrite the timer or persist the draft");
		} finally {
			await first.cleanup();
		}

		const second = await createHomeTab();
		try {
			await second.mount();
			const timerWrite = assertOnlyFirstLessonTimerWrite(second.localWrites, second.sessionWrites);
			const restoredInput = queryTestId<HTMLTextAreaElement>(second.document, "home-composer-input");
			assert.ok(restoredInput);
			assert.equal(restoredInput.value, "");
			assert.equal(second.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 0);
			assert.equal(queryTestId(second.document, "home-material-notice"), null);
			assert.equal(second.chatCreationBodies.length, 0);
			assert.equal(second.materialUploads.length, 0);
			assert.deepEqual(second.localWrites, [timerWrite]);
			assert.doesNotMatch(
				[...second.localWrites, ...second.sessionWrites].join("\n"),
				/只存在当前窗口的私密问题|私密题图|私密讲义|mat_home_1|data:image|base64|"mode"|"topic"|"images"|"importedMaterial"|course|practice/i,
			);
		} finally {
			await second.cleanup();
		}
	});

	it("does not resurrect a late material result after a successful send cleared the draft", async () => {
		let resolveUpload!: (response: Response) => void;
		const tab = await createHomeTab({
			materialUploadResponse: () => new Promise<Response>((resolve) => {
				resolveUpload = resolve;
			}),
		});
		try {
			await tab.mount();
			const input = queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input");
			assert.ok(input);
			await setTextarea(tab, input, "发送后再有导入结果");
			const target = queryTestId(tab.document, "home-composer");
			assert.ok(target);
			await act(async () => {
				target.dispatchEvent(Object.assign(new tab.window.Event("drop", { bubbles: true, cancelable: true }), {
					dataTransfer: {
						files: [new File(["# 讲义"], "迟到讲义.md", { type: "text/markdown" })],
						types: ["Files"],
					},
				}));
			});
			assert.equal(tab.materialUploads.length, 1);

			const submit = queryTestId<HTMLButtonElement>(tab.document, "home-composer-submit");
			assert.ok(submit);
			await act(async () => {
				submit.click();
			});
			await tab.flush();
			assert.equal(tab.chatCreationBodies.length, 1, "send is allowed while the material import is still pending");
			assert.equal(tab.pushedUrls.at(-1), "/chat/chat_home_1");

			await tab.unmount();
			await act(async () => {
				resolveUpload(Response.json({
					material: { id: "mat_late_after_send", title: "迟到讲义", sections: [], size: 4 },
				}));
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			await tab.mount();
			assert.equal(queryTestId<HTMLTextAreaElement>(tab.document, "home-composer-input")?.value, "");
			assert.equal(tab.document.querySelectorAll('[data-testid="home-composer-images"] img').length, 0);
			assert.equal(queryTestId(tab.document, "home-material-notice"), null);
		} finally {
			await tab.cleanup();
		}
	});
});
