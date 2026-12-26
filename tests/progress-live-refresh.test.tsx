import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { HuoranHome } from "../components/huoran/home.tsx";
import { MistakeBook } from "../components/huoran/mistake-book.tsx";
import {
	HIDDEN_RESYNC_THRESHOLD_MS,
	msUntilNextLocalMidnight,
	useLearningLiveRefresh,
} from "../components/huoran/use-learning-live-refresh.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import {
	BUILTIN_THEMES,
	DEFAULT_THEME,
	buildHomeDashboard,
	emptyLearnerMemory,
	type GradedAttempt,
	type HomeDashboardData,
	type HomeLearningSnapshot,
	type LearningCommand,
	type LearningSnapshot,
	type ModelCatalogResponse,
	type PracticeQuestion,
} from "../src/core/index.ts";

(globalThis as Record<string, unknown>).React = React;
if (typeof globalThis.document !== "undefined" && !("oninput" in globalThis.document)) {
	Object.defineProperty(globalThis.document, "oninput", { configurable: true, value: null });
}

interface ControlledNotifySource extends NotifySource {
	push(name: string, payload: unknown): void;
	open(): void;
	closed: boolean;
}

function createFakeSource(): ControlledNotifySource {
	const events = new Map<string, Set<(data: string) => void>>();
	const opens = new Set<() => void>();
	return {
		closed: false,
		close() {
			this.closed = true;
		},
		onOpen(cb) {
			opens.add(cb);
		},
		onEvent(name, cb) {
			const set = events.get(name) ?? new Set();
			events.set(name, set);
			set.add(cb);
		},
		push(name, payload) {
			for (const cb of events.get(name) ?? []) cb(JSON.stringify(payload));
		},
		open() {
			for (const cb of opens) cb();
		},
	};
}

function emptyDashboard(): HomeDashboardData {
	return buildHomeDashboard({
		chats: [],
		memory: emptyLearnerMemory("2026-12-27T00:00:00.000Z"),
		handbooks: [],
		now: new Date("2026-12-27T00:00:00.000Z"),
	});
}

function readyCatalog(): ModelCatalogResponse {
	return {
		models: [
			{
				provider: "deepseek",
				id: "deepseek-chat",
				name: "DeepSeek V3",
				reasoning: false,
				input: ["text"],
				supportedLevels: ["off"],
				contextWindow: 64000,
				maxTokens: 8192,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			},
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

function makeHomeSnapshot(overrides: Partial<HomeLearningSnapshot> = {}): HomeLearningSnapshot {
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
		...overrides,
	};
}

function makeMistakeSnapshot(options: {
	mistakes?: LearningSnapshot["mistakes"];
	courses?: LearningSnapshot["courses"];
	topics?: LearningSnapshot["topics"];
	questions?: LearningSnapshot["questions"];
	date?: string;
} = {}): LearningSnapshot {
	const mistakes = options.mistakes ?? [];
	const openErrors = mistakes.filter((m) => !m.resolvedAt).length;
	return {
		courses: options.courses ?? [],
		topics: options.topics ?? [],
		questions: options.questions ?? mistakes.map((m) => m.question),
		mistakes,
		plan: [],
		minutes: 10,
		date: options.date ?? "2026-12-27",
		stats: {
			masteredToday: 0,
			masteredWeek: 0,
			correctedToday: 0,
			due: 0,
			openErrors,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

function makeQuestion(id: string, topicId: string, prompt: string): PracticeQuestion {
	return {
		id,
		topicId,
		prompt,
		options: ["正确选项 A", "干扰选项 B", "干扰选项 C", "干扰选项 D"],
		source: "course",
		hasHint: true,
	};
}

function makeWrongAttempt(id: string, questionId: string, topicId: string, at: number, error: string): GradedAttempt {
	return {
		id,
		at,
		questionId,
		topicId,
		choice: 1,
		answer: 0,
		correct: false,
		assistance: "none",
		kind: "practice",
		reasoning: "上次错选的思路",
		error,
		explanation: `保密解析_${questionId}`,
	};
}

function makeDeferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

interface TestDomEnv {
	document: Document;
	window: Window & typeof globalThis;
	eventSourceCreations: number;
	setVisibilityState(state: "visible" | "hidden"): void;
	flush(ms?: number): Promise<void>;
	mount(node: React.ReactNode): Promise<void>;
	cleanup(): Promise<void>;
}

async function createTestDomEnv(fetchHandler: typeof fetch): Promise<TestDomEnv> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	let visibilityState: "visible" | "hidden" = "visible";
	let eventSourceCreations = 0;
	const sessionData = new Map<string, string>();

	Object.defineProperty(dom.document, "visibilityState", {
		configurable: true,
		get: () => visibilityState,
	});
	// linkedom 默认没有 oninput，React 会因此退回 change 事件；补齐后受控 input/textarea 的 onChange 可收到 input。
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	// linkedom 默认不维护 document.activeElement；补齐浏览器语义以便真实断言焦点保持与恢复。
	let activeEl: Element | null = dom.document.body;
	Object.defineProperty(dom.document, "activeElement", {
		configurable: true,
		get: () => (activeEl && dom.document.contains(activeEl) ? activeEl : dom.document.body),
	});
	// linkedom 未实现 textarea.defaultValue -> textContent/value 的浏览器同步；
	// 补齐后 React 挂载新 <textarea value={...}> 时 textarea.value 与真实浏览器一致。
	Object.defineProperty(dom.window.HTMLTextAreaElement.prototype, "defaultValue", {
		configurable: true,
		get(this: HTMLTextAreaElement) {
			return this.textContent ?? "";
		},
		set(this: HTMLTextAreaElement, next: string) {
			this.textContent = String(next);
		},
	});
	const origFocus = dom.window.HTMLElement.prototype.focus;
	dom.window.HTMLElement.prototype.focus = function focus(this: HTMLElement) {
		activeEl = this;
		if (typeof origFocus === "function") {
			try {
				origFocus.call(this);
			} catch {
				/* ignore */
			}
		}
	};

	const win = dom.window as unknown as Record<string, unknown>;
	win.isSecureContext = true;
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
				() => { this.onerror?.(); },
			);
		}
	}

	class ForbiddenEventSource {
		constructor() {
			eventSourceCreations += 1;
		}
		close() {}
		addEventListener() {}
	}

	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLButtonElement: dom.window.HTMLButtonElement,
		HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLSelectElement: dom.window.HTMLSelectElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		CustomEvent: dom.window.CustomEvent,
		KeyboardEvent: dom.window.KeyboardEvent,
		MutationObserver: dom.window.MutationObserver,
		NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_SKIP: 3 },
		getComputedStyle: style,
		navigator: { maxTouchPoints: 0, userAgent: "fixture", onLine: true },
		localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
		sessionStorage: {
			getItem: (key: string) => sessionData.get(key) ?? null,
			setItem: (key: string, value: string) => { sessionData.set(key, value); },
			removeItem: (key: string) => { sessionData.delete(key); },
		},
		requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
		cancelAnimationFrame: () => {},
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		FileReader: TestFileReader,
		EventSource: ForbiddenEventSource,
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: fetchHandler,
	};

	const saved = new Map(
		Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
	);
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);

	const flush = async (ms = 20) => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, ms));
		});
	};

	return {
		document: dom.document as unknown as Document,
		window: dom.window as unknown as Window & typeof globalThis,
		get eventSourceCreations() {
			return eventSourceCreations;
		},
		setVisibilityState(next) {
			visibilityState = next;
		},
		flush,
		async mount(node) {
			await act(async () => {
				root.render(node);
			});
			await flush(25);
		},
		async cleanup() {
			await act(async () => {
				root.unmount();
				await new Promise((resolve) => setTimeout(resolve, 0));
			});
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

function wrapHomeProviders(
	children: React.ReactNode,
	options: { source?: ControlledNotifySource | null } = {},
) {
	const router = {
		bfcacheId: "live-fixture",
		back() {},
		forward() {},
		refresh() {},
		hmrRefresh() {},
		push() {},
		replace() {},
		async prefetch() {},
	};
	const inner = (
		<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
			<SidebarProvider>
				<InteractionLayersProvider>{children}</InteractionLayersProvider>
			</SidebarProvider>
		</AppearanceProvider>
	);
	return (
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/">
				{options.source ? (
					<ServerEventsProvider connect={() => options.source!}>{inner}</ServerEventsProvider>
				) : (
					inner
				)}
			</PathnameContext.Provider>
		</AppRouterContext.Provider>
	);
}

function setNativeInputValue(
	el: HTMLInputElement | HTMLTextAreaElement,
	value: string,
	win: Window & typeof globalThis,
) {
	// linkedom 对未显式传 type 的 <input> 返回 null，补齐浏览器默认 "text" 让 React 识别为文本输入控件。
	if (el.tagName === "INPUT" && !(el as HTMLInputElement).type) {
		(el as HTMLInputElement).type = "text";
	}
	const proto = el.tagName === "TEXTAREA"
		? win.HTMLTextAreaElement.prototype
		: win.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	const tracker = Reflect.get(el, "_valueTracker") as { setValue?: (v: string) => void } | undefined;
	const previous = el.value;
	if (setter) setter.call(el, value);
	else el.value = value;
	tracker?.setValue?.(previous);
	el.dispatchEvent(new win.Event("input", { bubbles: true }));
}

describe("首页与错题本实时刷新契约（learning-changed / resync / 隐藏与跨日 / 状态保护）", () => {
	it("同一 hub 通知联动：外部刷题答错后，早开的首页从新学切为纠错，早开的错题本从空态立刻现题且不泄题", async () => {
		const source = createFakeSource();
		const q1 = makeQuestion("mq1", "t1", "极限保号性只在去心邻域成立吗？");
		const wrong1 = makeWrongAttempt("att-1", "mq1", "t1", 1700001000000, "把去心邻域当成连续");

		let hasMistake = false;
		const learningUrls: string[] = [];

		const env = await createTestDomEnv(async (input) => {
			const url = String(input);
			if (url === "/api/models") return Response.json(readyCatalog());
			if (url === "/api/themes") return Response.json({ themes: BUILTIN_THEMES });
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url.startsWith("/api/chats") || url.startsWith("/api/huoran/memory") || url.startsWith("/api/sources")) {
				return Response.json({ chats: [], memory: { entries: [] }, sources: [] });
			}
			if (url.startsWith("/api/huoran/dashboard")) return new Response("Not Found", { status: 404 });
			if (url.startsWith("/api/huoran/learning")) {
				learningUrls.push(url);
				const isHomeView = new URL(url, "http://localhost").searchParams.get("view") === "home";
				if (isHomeView) {
					return Response.json(
						makeHomeSnapshot({
							courses: [{ id: "c1", title: "高等数学", goal: "", minutes: 30, createdAt: 1 }],
							topics: [{
								id: "t1",
								courseId: "c1",
								title: "极限保号性",
								stage: hasMistake ? "guided" : "new",
								attempts: hasMistake ? 1 : 0,
								independentCorrect: 0,
								activeErrors: hasMistake ? 1 : 0,
								reason: hasMistake ? "先订正错题" : "开始新学",
								prerequisites: [],
							}],
							plan: [{
								topicId: "t1",
								title: "极限保号性",
								kind: hasMistake ? "repair" : "learn",
								reason: hasMistake ? "先订正刚答错的题" : "首次新学",
								minutes: 10,
								questionId: hasMistake ? "mq1" : undefined,
							}],
							stats: {
								masteredToday: 0,
								masteredWeek: 0,
								correctedToday: 0,
								due: 0,
								openErrors: hasMistake ? 1 : 0,
								delayedCorrect: 0,
								delayedTotal: 0,
							},
							openErrorsByCourse: { c1: hasMistake ? 1 : 0 },
						}),
					);
				}
				return Response.json(
					hasMistake
						? makeMistakeSnapshot({
							courses: [{ id: "c1", title: "高等数学", goal: "", minutes: 10, createdAt: 1 }],
							topics: [{
								id: "t1",
								courseId: "c1",
								title: "极限保号性",
								stage: "guided",
								attempts: 1,
								independentCorrect: 0,
								activeErrors: 1,
								reason: "先订正",
								prerequisites: [],
							}],
							mistakes: [{ question: q1, attempt: wrong1, history: [wrong1] }],
						})
						: makeMistakeSnapshot(),
				);
			}
			return new Response("Not Found", { status: 404 });
		});

		try {
			await env.mount(
				wrapHomeProviders(
					<>
						<HuoranHome initialConfigured dashboard={emptyDashboard()} />
						<MistakeBook />
					</>,
					{ source },
				),
			);

			// 初始状态：首页显示新学，错题本为空态
			assert.match(env.document.querySelector('[data-testid="home-plan-next"]')?.textContent ?? "", /下一项 · 新学/);
			assert.ok(env.document.querySelector('[data-testid="mistakes-empty-state"]'));
			assert.equal(env.eventSourceCreations, 0, "不得另建 EventSource");

			// 模拟另一标签页答错后服务端发布空载荷 learning-changed
			hasMistake = true;
			await act(async () => {
				source.push("learning-changed", {});
			});
			await env.flush(110);

			// 首页安静切换为纠错，错题本从空态现题且保持防泄题
			assert.match(env.document.querySelector('[data-testid="home-plan-next"]')?.textContent ?? "", /下一项 · 纠错/);
			assert.match(env.document.querySelector('[data-testid="home-plan-section"]')?.textContent ?? "", /错题本 \(1\)/);
			assert.equal(env.document.querySelector('[data-testid="home-plan-refresh-error"]'), null);
			assert.equal(env.document.querySelector('[data-testid="mistakes-empty-state"]'), null);
			assert.ok(env.document.querySelector('[data-testid="mistake-card-mq1"]'));
			assert.ok(!env.document.body.textContent!.includes("保密解析_mq1"), "实时刷出的新错题未展开前不得泄题");
			assert.ok(!env.document.body.textContent!.includes("把去心邻域当成连续"), "未展开前不得泄露错因");
		} finally {
			await env.cleanup();
		}
	});

	it("首页考试态：事件先刷全局 view=home 再重新限定考试课，归档后不卡旧范围，异常不污染统计且不循环", async () => {
		const source = createFakeSource();
		let phase: "initial" | "updated-exam" | "scoped-fail" | "scoped-polluted" | "archived" = "initial";
		const learningRequests: string[] = [];

		const courseExam = { id: "math-exam", title: "高数期末", goal: "", examDate: "2027-01-06", minutes: 30, createdAt: 1 };
		const courseOther = { id: "other-course", title: "概率论", goal: "", minutes: 30, createdAt: 2 };
		const topicExam = { id: "t-exam", courseId: "math-exam", title: "中值定理", stage: "guided" as const, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "待纠错", prerequisites: [] };
		const topicOther = { id: "t-other", courseId: "other-course", title: "全概率公式", stage: "new" as const, attempts: 0, independentCorrect: 0, activeErrors: 0, reason: "新学", prerequisites: [] };

		const env = await createTestDomEnv(async (input) => {
			const url = String(input);
			if (url === "/api/models") return Response.json(readyCatalog());
			if (url === "/api/themes") return Response.json({ themes: BUILTIN_THEMES });
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url.startsWith("/api/chats") || url.startsWith("/api/huoran/memory") || url.startsWith("/api/sources")) {
				return Response.json({ chats: [], memory: { entries: [] }, sources: [] });
			}
			if (url.startsWith("/api/huoran/dashboard")) return new Response("Not Found", { status: 404 });
			if (url.startsWith("/api/huoran/learning")) {
				learningRequests.push(url);
				const params = new URL(url, "http://localhost").searchParams;
				assert.equal(params.get("view"), "home", "首页必须始终请求 view=home");
				const courseId = params.get("courseId");

				if (phase === "archived") {
					// 原考试课程已归档，全局视图只剩普通课；若错误地沿用旧 courseId 将返回 404 卡死
					if (courseId === "math-exam") return Response.json({ error: "课程已归档" }, { status: 404 });
					return Response.json(makeHomeSnapshot({
						courses: [courseOther],
						topics: [topicOther],
						plan: [{ topicId: "t-other", title: "全概率公式", kind: "learn", reason: "继续学习", minutes: 15 }],
						stats: { masteredToday: 0, masteredWeek: 1, correctedToday: 0, due: 0, openErrors: 0, delayedCorrect: 0, delayedTotal: 0 },
						openErrorsByCourse: { "other-course": 0 },
					}));
				}

				if (courseId === "math-exam") {
					if (phase === "scoped-fail") return Response.json({ error: "临时故障" }, { status: 500 });
					if (phase === "scoped-polluted") {
						// 反例：服务端异常仍返回含其他课的全量统计，前端必须拒绝污染且不无限重试
						return Response.json(makeHomeSnapshot({
							courses: [courseExam, courseOther],
							topics: [topicExam, topicOther],
							plan: [{ topicId: "t-exam", title: "中值定理", kind: "repair", reason: "订正", minutes: 10 }],
							stats: { masteredToday: 88, masteredWeek: 88, correctedToday: 88, due: 88, openErrors: 88, delayedCorrect: 0, delayedTotal: 0 },
							openErrorsByCourse: { "math-exam": 1, "other-course": 87 },
						}));
					}
					const correctedToday = phase === "updated-exam" ? 3 : 1;
					return Response.json(makeHomeSnapshot({
						courses: [courseExam],
						topics: [topicExam],
						plan: [{ topicId: "t-exam", title: "中值定理", kind: "repair", reason: phase === "updated-exam" ? "已更新任务" : "初始任务", minutes: 10 }],
						stats: { masteredToday: 1, masteredWeek: 2, correctedToday, due: 1, openErrors: 1, delayedCorrect: 1, delayedTotal: 2 },
						openErrorsByCourse: { "math-exam": 1 },
					}));
				}

				// 全局 view=home 包含考试课与其他课（携带明显不同的全局统计，用来验证绝不被污染）
				return Response.json(makeHomeSnapshot({
					courses: [courseExam, courseOther],
					topics: [topicExam, topicOther],
					plan: [{ topicId: "t-exam", title: "中值定理", kind: "repair", reason: "全局任务", minutes: 10 }],
					stats: { masteredToday: 99, masteredWeek: 99, correctedToday: 99, due: 99, openErrors: 99, delayedCorrect: 0, delayedTotal: 0 },
					openErrorsByCourse: { "math-exam": 1, "other-course": 98 },
				}));
			}
			return new Response("Not Found", { status: 404 });
		});

		try {
			await env.mount(
				wrapHomeProviders(<HuoranHome initialConfigured dashboard={emptyDashboard()} />, { source }),
			);
			assert.equal(env.document.querySelector("main")?.getAttribute("data-home-mode"), "exam");
			assert.equal(env.document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "1");

			// 1. 收到 learning-changed：先刷全局 view=home，再自动重新限定 math-exam
			learningRequests.length = 0;
			phase = "updated-exam";
			await act(async () => {
				source.push("learning-changed", {});
			});
			await env.flush(110);
			assert.equal(learningRequests.length, 2, "考试态后台刷新先全局探查、再限定考试课程");
			assert.equal(new URL(learningRequests[0]!, "http://localhost").searchParams.get("courseId"), null);
			assert.equal(new URL(learningRequests[1]!, "http://localhost").searchParams.get("courseId"), "math-exam");
			assert.equal(env.document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "3");

			// 2. 第二步限定失败：保留原值 3，不暴露全局 99，不报切时长错误
			phase = "scoped-fail";
			await act(async () => {
				source.push("learning-changed", {});
			});
			await env.flush(110);
			assert.equal(env.document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "3");
			assert.equal(env.document.querySelector('[data-testid="home-plan-refresh-error"]'), null);
			assert.equal(env.document.querySelector('[data-testid="home-stats-error"]'), null);

			// 3. 第二步异常返回未限定多课快照：拒绝污染（不出现 88），且静置后不陷入请求循环
			learningRequests.length = 0;
			phase = "scoped-polluted";
			await act(async () => {
				source.push("learning-changed", {});
			});
			await env.flush(160);
			assert.equal(env.document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "3");
			assert.equal(learningRequests.length, 2, "异常未限定响应只尝试一次，不得进入请求循环");

			// 4. 原考试课程被归档：全局刷新后解除旧范围，切回普通课回访态
			learningRequests.length = 0;
			phase = "archived";
			await act(async () => {
				source.push("learning-changed", {});
			});
			await env.flush(110);
			assert.equal(learningRequests.length, 1, "归档后全局已无考试课，仅发一次全局请求");
			assert.equal(env.document.querySelector("main")?.getAttribute("data-home-mode"), "returning");
			assert.match(env.document.querySelector('[data-testid="home-plan-next"]')?.textContent ?? "", /全概率公式/);
		} finally {
			await env.cleanup();
		}
	});

	it("首页保护未完成草稿、图片附件、学习模式、焦点、手选时长，以及同时提交与迟到结果", async () => {
		const source = createFakeSource();
		let hasActivity = false;
		let planTitle = "导数定义";
		let holdBgDeferred: ReturnType<typeof makeDeferred<Response>> | null = null;
		let holdChatDeferred: ReturnType<typeof makeDeferred<Response>> | null = null;
		const seenLearningUrls: string[] = [];

		const env = await createTestDomEnv(async (input, init) => {
			const url = String(input);
			if (url === "/api/models") return Response.json(readyCatalog());
			if (url === "/api/themes") return Response.json({ themes: BUILTIN_THEMES });
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url.startsWith("/api/chats") && init?.method === "POST") {
				if (holdChatDeferred) return holdChatDeferred.promise;
				return Response.json({ id: "chat_1" });
			}
			if (url.startsWith("/api/chats") || url.startsWith("/api/huoran/memory") || url.startsWith("/api/sources")) {
				return Response.json({ chats: [], memory: { entries: [] }, sources: [] });
			}
			if (url.startsWith("/api/huoran/dashboard")) return new Response("Not Found", { status: 404 });
			if (url.startsWith("/api/huoran/learning")) {
				seenLearningUrls.push(url);
				const mins = Number(new URL(url, "http://localhost").searchParams.get("minutes") || "30");
				if (holdBgDeferred && mins === 15) {
					const pending = holdBgDeferred;
					holdBgDeferred = null;
					return pending.promise;
				}
				if (!hasActivity) return Response.json(makeHomeSnapshot({ minutes: mins }));
				return Response.json(makeHomeSnapshot({
					minutes: mins,
					courses: [{ id: "c1", title: "高等数学", goal: "", minutes: 30, createdAt: 1 }],
					topics: [{ id: "t1", courseId: "c1", title: planTitle, stage: "guided", attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "复习", prerequisites: [] }],
					plan: [{ topicId: "t1", title: `${planTitle}_${mins}分钟`, kind: "repair", reason: "优先处理", minutes: Math.min(10, mins) }],
					stats: { masteredToday: 0, masteredWeek: 1, correctedToday: 0, due: 1, openErrors: 1, delayedCorrect: 0, delayedTotal: 0 },
					openErrorsByCourse: { c1: 1 },
				}));
			}
			return new Response("Not Found", { status: 404 });
		});

		try {
			await env.mount(
				wrapHomeProviders(<HuoranHome initialConfigured dashboard={emptyDashboard()} />, { source }),
			);
			assert.equal(env.document.querySelector("main")?.getAttribute("data-home-mode"), "first");

			// 1. 切换刷题模式、输入未完成草稿、粘贴图片并聚焦输入框
			const practiceRadio = [...env.document.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
				.find((btn) => btn.textContent?.includes("刷题"));
			assert.ok(practiceRadio);
			await act(async () => { practiceRadio.click(); });

			const textarea = env.document.querySelector<HTMLTextAreaElement>('[data-testid="home-composer-input"]')!;
			await act(async () => {
				textarea.focus();
				setNativeInputValue(textarea, "这道复合函数求导题怎么做", env.window);
			});

			const fileInput = env.document.querySelector<HTMLInputElement>('input[type="file"][accept*="image/png"]')!;
			const imgFile = new File([Uint8Array.from([137, 80, 78, 71])], "q.png", { type: "image/png" });
			Object.defineProperty(fileInput, "files", { configurable: true, value: [imgFile] });
			await act(async () => {
				fileInput.dispatchEvent(new env.window.Event("change", { bubbles: true }));
			});
			await env.flush(30);
			assert.ok(env.document.querySelector('[data-testid="home-composer-images"] img'));

			// 外部写入让首页从 first 切到 returning：草稿、模式、附件与焦点全保留
			hasActivity = true;
			await act(async () => { source.push("learning-changed", {}); });
			await env.flush(110);
			assert.equal(env.document.querySelector("main")?.getAttribute("data-home-mode"), "returning");
			const nextTextarea = env.document.querySelector<HTMLTextAreaElement>('[data-testid="home-composer-input"]')!;
			assert.equal(nextTextarea.value, "这道复合函数求导题怎么做");
			assert.equal(env.document.activeElement, nextTextarea, "三态切换后仍应保留输入框焦点");
			assert.ok(env.document.querySelector('[data-testid="home-composer-images"] img'), "已附加图片不得丢失");
			const practiceRadioAfter = [...env.document.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
				.find((btn) => btn.textContent?.includes("刷题"));
			assert.equal(practiceRadioAfter?.getAttribute("aria-checked"), "true");

			// 2. 手选 15 分钟后收到事件：保留 15 分钟，且迟到的旧请求不覆盖更新的 45 分钟请求
			const min15Btn = [...env.document.querySelectorAll<HTMLButtonElement>('[data-testid="home-time-selector"] button')]
				.find((btn) => btn.textContent?.includes("15"));
			const min45Btn = [...env.document.querySelectorAll<HTMLButtonElement>('[data-testid="home-time-selector"] button')]
				.find((btn) => btn.textContent?.includes("45"));
			assert.ok(min15Btn && min45Btn);
			await act(async () => { min15Btn.click(); });
			await env.flush(30);
			assert.equal(min15Btn.getAttribute("aria-checked"), "true");

			seenLearningUrls.length = 0;
			const slowBg = makeDeferred<Response>();
			holdBgDeferred = slowBg;
			await act(async () => { source.push("learning-changed", {}); });
			await env.flush(90);
			assert.ok(seenLearningUrls.some((u) => u.includes("minutes=15")), "后台刷新必须携带用户手选的 15 分钟");

			// 挂起的后台 15 分钟请求还没返回，用户立刻切到 45 分钟并先返回
			planTitle = "最新45分任务";
			await act(async () => { min45Btn.click(); });
			await env.flush(30);
			assert.match(env.document.querySelector('[data-testid="home-plan-next"]')?.textContent ?? "", /最新45分任务_45分钟/);
			assert.equal(min45Btn.getAttribute("aria-checked"), "true");

			// 迟到的旧 15 分钟后台响应此时才回来：必须被丢弃，不能滚回旧任务或旧时长
			await act(async () => {
				slowBg.resolve(Response.json(makeHomeSnapshot({
					minutes: 15,
					courses: [{ id: "c1", title: "高等数学", goal: "", minutes: 15, createdAt: 1 }],
					topics: [{ id: "t1", courseId: "c1", title: "迟到旧任务", stage: "guided", attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] }],
					plan: [{ topicId: "t1", title: "迟到旧任务_15分钟", kind: "repair", reason: "", minutes: 10 }],
					stats: { masteredToday: 0, masteredWeek: 0, correctedToday: 0, due: 1, openErrors: 1, delayedCorrect: 0, delayedTotal: 0 },
					openErrorsByCourse: { c1: 1 },
				})));
			});
			await env.flush(30);
			assert.match(env.document.querySelector('[data-testid="home-plan-next"]')?.textContent ?? "", /最新45分任务_45分钟/, "迟到旧响应绝不得覆盖更新的 45 分钟计划");
			assert.equal(min45Btn.getAttribute("aria-checked"), "true", "迟到旧响应绝不得回退手选时长");

			// 3. 同时提交创建会话（busy 期间延后后台刷新；提交失败后保留草稿并补刷最新计划）
			holdChatDeferred = makeDeferred<Response>();
			seenLearningUrls.length = 0;
			planTitle = "提交失败后补刷出的任务";
			const submitBtn = env.document.querySelector<HTMLButtonElement>('[data-testid="home-composer-submit"]')!;
			await act(async () => { submitBtn.click(); });
			await act(async () => { source.push("learning-changed", {}); });
			await env.flush(100);
			assert.equal(seenLearningUrls.length, 0, "正在提交会话期间暂缓后台刷新，避免打断提交流程");

			// 提交失败：草稿保留，随后自动补刷最新计划
			await act(async () => {
				holdChatDeferred!.resolve(Response.json({ error: "模型服务繁忙" }, { status: 503 }));
			});
			await env.flush(90);
			assert.equal(
				env.document.querySelector<HTMLTextAreaElement>('[data-testid="home-composer-input"]')?.value,
				"这道复合函数求导题怎么做",
			);
			assert.ok(seenLearningUrls.length >= 1, "提交结束后应自动补刷被延后的事件");
			assert.match(env.document.querySelector('[data-testid="home-plan-next"]')?.textContent ?? "", /提交失败后补刷出的任务_45分钟/);
		} finally {
			await env.cleanup();
		}
	});

	it("错题本保护筛选、搜索焦点、正在重练草稿与已展开答案反馈；处理同时提交、迟到结果与背景失败", async () => {
		const source = createFakeSource();
		const q1 = makeQuestion("mq1", "t1", "极限保号性只在去心邻域成立吗？");
		const q2 = makeQuestion("mq2", "t2", "方阵可逆的充要条件是什么？");
		const q3 = makeQuestion("mq3", "t1", "夹逼准则需要上下界极限相等吗？");
		const w1 = makeWrongAttempt("att-1", "mq1", "t1", 1700001000000, "错因一");
		const w2 = makeWrongAttempt("att-2", "mq2", "t2", 1700000500000, "错因二");
		const w3 = makeWrongAttempt("att-3", "mq3", "t1", 1700002000000, "错因三");

		const courses = [
			{ id: "c1", title: "高等数学", goal: "", minutes: 10, createdAt: 1 },
			{ id: "c2", title: "线性代数", goal: "", minutes: 10, createdAt: 2 },
		];
		const topics = [
			{ id: "t1", courseId: "c1", title: "函数极限", stage: "guided" as const, attempts: 2, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] },
			{ id: "t2", courseId: "c2", title: "矩阵可逆", stage: "guided" as const, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] },
		];

		let resolvedM1 = false;
		let includeM3 = false;
		let failNextGet = false;
		let holdFirstSlowGet: ReturnType<typeof makeDeferred<Response>> | null = null;

		const buildCurrentSnapshot = () => makeMistakeSnapshot({
			courses,
			topics,
			questions: includeM3 ? [q1, q2, q3] : [q1, q2],
			mistakes: [
				{
					question: q1,
					attempt: w1,
					history: resolvedM1
						? [w1, { ...w1, id: "att-1-ok", at: 1700003000000, choice: 0, correct: true, kind: "review" }]
						: [w1],
					resolvedAt: resolvedM1 ? 1700003000000 : undefined,
				},
				{ question: q2, attempt: w2, history: [w2] },
				...(includeM3 ? [{ question: q3, attempt: w3, history: [w3] }] : []),
			],
		});

		const env = await createTestDomEnv(async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				if (failNextGet) {
					failNextGet = false;
					return Response.json({ error: "背景刷新临时失败" }, { status: 500 });
				}
				if (holdFirstSlowGet) {
					const pending = holdFirstSlowGet;
					holdFirstSlowGet = null;
					return pending.promise;
				}
				return Response.json(buildCurrentSnapshot());
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				resolvedM1 = true;
				return Response.json({
					attempt: {
						id: "att-1-retry-ok",
						at: 1700003000000,
						questionId: "mq1",
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: true,
						assistance: "none",
						kind: "review",
						explanation: "重练反馈_已掌握去心邻域",
					},
				});
			}
			return Response.json({});
		});

		try {
			await env.mount(
				<ServerEventsProvider connect={() => source}>
					<MistakeBook />
				</ServerEventsProvider>,
			);

			// 1. 选定“待订正”筛选并在搜索框保持输入与焦点
			await act(async () => {
				env.document.querySelector<HTMLButtonElement>('[data-testid="mistakes-filter-open"]')?.click();
			});
			const searchInput = env.document.querySelector<HTMLInputElement>('[data-testid="mistakes-search-input"]')!;
			await act(async () => {
				searchInput.focus();
				setNativeInputValue(searchInput, "极限", env.window);
			});
			assert.equal(env.document.querySelectorAll('[data-testid^="mistake-card-"]').length, 1);

			// 2. 打开 mq1 立即重练，选择选项并写思路草稿（未提交）
			await act(async () => {
				env.document.querySelector<HTMLButtonElement>('[data-testid="mistake-retry-btn-mq1"]')?.click();
			});
			await env.flush(30);
			await act(async () => {
				env.document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.click();
			});
			const reasoningEl = env.document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')!;
			await act(async () => {
				setNativeInputValue(reasoningEl, "正在写的重练思路草稿", env.window);
			});

			// 外部先把 mq1 解决并发 learning-changed：即使在“待订正”筛选下，正在重练的 mq1 绝不可被撤掉！
			resolvedM1 = true;
			await act(async () => { source.push("learning-changed", {}); });
			await env.flush(110);
			assert.ok(env.document.querySelector('[data-testid="mistake-card-mq1"]'), "正在重练的卡片不得被后台刷新撤掉");
			assert.ok(env.document.querySelector('[data-testid="mistake-inline-practice-mq1"]'));
			assert.equal(
				env.document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
				"正在写的重练思路草稿",
				"重练思路草稿必须完整保留",
			);
			assert.equal(
				env.document.querySelector<HTMLInputElement>('[data-testid="mistakes-search-input"]')?.value,
				"极限",
				"筛选关键词必须保留",
			);

			// 3. 提交重练答案的同时，另一窗口提交新错题 mq3 并发事件（同时提交 + 保护已展开答案反馈）
			includeM3 = true;
			await act(async () => {
				env.document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.click();
				source.push("learning-changed", {});
			});
			await env.flush(120);
			assert.ok(env.document.querySelector('[data-testid="mistake-inline-practice-mq1"]'), "提交后的练习区不得被撤掉");
			assert.match(
				env.document.querySelector('[data-testid="mistake-inline-practice-mq1"]')?.textContent ?? "",
				/重练反馈_已掌握去心邻域/,
				"刚展开的答案反馈必须保留",
			);
			assert.ok(env.document.querySelector('[data-testid="mistake-card-mq3"]'), "外部同时提交的新错题应实时合入");

			// 4. 迟到结果验证：一个慢请求返回旧快照（无 mq3），不能覆盖已有的新快照
			const staleSnapshot = makeMistakeSnapshot({
				courses,
				topics,
				questions: [q1, q2],
				mistakes: [{ question: q2, attempt: w2, history: [w2] }],
			});
			const slowStaleGet = makeDeferred<Response>();
			holdFirstSlowGet = slowStaleGet;
			await act(async () => { source.push("learning-changed", {}); });
			await env.flush(90);
			// 在慢请求返回前，通过重连触发一次更快的新请求
			await act(async () => { source.open(); });
			await env.flush(40);
			// 现在让先前的慢请求才返回旧快照
			await act(async () => { slowStaleGet.resolve(Response.json(staleSnapshot)); });
			await env.flush(30);
			assert.ok(env.document.querySelector('[data-testid="mistake-card-mq3"]'), "迟到旧快照绝不能覆盖较新结果");

			// 5. 背景刷新失败保持当前数据且不弹出错误提示
			failNextGet = true;
			await act(async () => { source.push("learning-changed", {}); });
			await env.flush(110);
			assert.equal(env.document.querySelector('[data-testid="mistakes-load-error"]'), null);
			assert.ok(env.document.querySelector('[data-testid="mistake-card-mq3"]'));
			assert.ok(env.document.querySelector('[data-testid="mistake-inline-practice-mq1"]'));

			// 6. 用户主动点击“完成并收起”后，已解决的 mq1 才按“待订正”筛选自然收口离开
			const continueBtn = [...env.document.querySelectorAll<HTMLButtonElement>('[data-testid="mistake-inline-practice-mq1"] button')]
				.find((btn) => btn.textContent?.includes("完成并收起"));
			assert.ok(continueBtn);
			await act(async () => { continueBtn.click(); });
			await env.flush(20);
			assert.equal(env.document.querySelector('[data-testid="mistake-card-mq1"]'), null, "收起后已解决卡片应按待订正筛选收口");
			assert.ok(env.document.querySelector('[data-testid="mistake-card-mq3"]'));
		} finally {
			await env.cleanup();
		}
	});

	it("防首屏重复、断线重连恢复、连续事件合并、隐藏恢复补刷、跨本地日刷新与获焦不无条件重拉", async () => {
		const source = createFakeSource();
		const initialDeferred = makeDeferred<Response>();
		let getCount = 0;
		let inflightCount = 0;
		let maxConcurrent = 0;
		let holdInFlightRefresh: ReturnType<typeof makeDeferred<Response>> | null = null;
		const q1 = makeQuestion("mq1", "t1", "重连后同步的新错题");
		const w1 = makeWrongAttempt("att-r1", "mq1", "t1", 1700001000000, "错因");
		let hasRemoteMistake = false;

		const env = await createTestDomEnv(async () => {
			getCount += 1;
			inflightCount += 1;
			maxConcurrent = Math.max(maxConcurrent, inflightCount);
			try {
				if (getCount === 1) return await initialDeferred.promise;
				if (holdInFlightRefresh) {
					const pending = holdInFlightRefresh;
					holdInFlightRefresh = null;
					return await pending.promise;
				}
				return Response.json(
					hasRemoteMistake
						? makeMistakeSnapshot({
							courses: [{ id: "c1", title: "高数", goal: "", minutes: 10, createdAt: 1 }],
							topics: [{ id: "t1", courseId: "c1", title: "极限", stage: "guided", attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] }],
							mistakes: [{ question: q1, attempt: w1, history: [w1] }],
						})
						: makeMistakeSnapshot(),
				);
			} finally {
				inflightCount -= 1;
			}
		});

		try {
			await env.mount(
				<ServerEventsProvider connect={() => source}>
					<MistakeBook />
				</ServerEventsProvider>,
			);

			// 1. 首屏请求仍在途时触发冷启动 SSE 首次 open：不得引起首屏重复读取
			await act(async () => { source.open(); });
			await env.flush(30);
			assert.equal(getCount, 1, "冷启动首次 onopen 不得导致首屏重复读取");

			// 完成首屏加载
			await act(async () => { initialDeferred.resolve(Response.json(makeMistakeSnapshot())); });
			await env.flush(30);
			assert.equal(getCount, 1);

			// 2. 同日无事件反复获焦与短时切回：0 次冗余请求
			for (let i = 0; i < 4; i += 1) {
				await act(async () => {
					env.window.dispatchEvent(new env.window.Event("focus"));
					env.document.dispatchEvent(new env.window.Event("visibilitychange"));
				});
			}
			await env.flush(80);
			assert.equal(getCount, 1, "获焦与无事件可见性变化不得无条件重拉");

			// 3. 断线重连（再次 open）立刻安静恢复最新数据
			hasRemoteMistake = true;
			await act(async () => { source.open(); });
			await env.flush(40);
			assert.equal(getCount, 2, "断线重连应触发一次安静刷新");
			assert.ok(env.document.querySelector('[data-testid="mistake-card-mq1"]'));

			// 4. 连续连发 5 次 learning-changed：合并为 1 次；飞行中再连发 3 次：串行补刷 1 次且不并发
			const inFlightRefresh = makeDeferred<Response>();
			holdInFlightRefresh = inFlightRefresh;
			await act(async () => {
				for (let i = 0; i < 5; i += 1) source.push("learning-changed", {});
			});
			await env.flush(90);
			assert.equal(getCount, 3, "短窗内连续 5 次事件应合并为 1 次请求");

			await act(async () => {
				source.push("learning-changed", {});
				source.push("learning-changed", {});
				source.push("learning-changed", {});
			});
			await env.flush(90);
			assert.equal(getCount, 3, "刷新在途时不并发叠发请求");
			await act(async () => {
				inFlightRefresh.resolve(Response.json(makeMistakeSnapshot()));
			});
			await env.flush(50);
			assert.equal(getCount, 4, "在途期间积攒的多次事件结束后串行补刷 1 次");
			assert.equal(maxConcurrent, 1, "后台实时刷新全程最大并发不得超过 1");

			// 5. 窗口隐藏期间收到通知：隐藏时不发请求，恢复可见时补刷 1 次
			env.setVisibilityState("hidden");
			await act(async () => {
				env.document.dispatchEvent(new env.window.Event("visibilitychange"));
				source.push("learning-changed", {});
				source.push("learning-changed", {});
			});
			await env.flush(100);
			assert.equal(getCount, 4, "窗口隐藏期间不得浪费发起后台请求");

			env.setVisibilityState("visible");
			await act(async () => {
				env.document.dispatchEvent(new env.window.Event("visibilitychange"));
			});
			await env.flush(50);
			assert.equal(getCount, 5, "窗口恢复可见时立刻合并补刷 1 次");

			// 6. 静置不循环
			await env.flush(150);
			assert.equal(getCount, 5, "静置期间不得触发额外请求或循环");
		} finally {
			await env.cleanup();
		}
	});

	it("跨本地自然日与隐藏超时恢复在获焦/可见时仅补刷一次", async () => {
		const source = createFakeSource();
		// 用本地日历字段构造，保证测试在任意时区都落在生产代码使用的当地自然日边界。
		let currentMs = new Date(2026, 11, 27, 23, 0, 0).getTime();
		let refreshCalls = 0;

		function HookProbe() {
			useLearningLiveRefresh({
				onRefresh: () => {
					refreshCalls += 1;
				},
				debounceMs: 20,
				now: () => new Date(currentMs),
			});
			return <div data-testid="probe" />;
		}

		const env = await createTestDomEnv(async () => Response.json({}));
		try {
			await env.mount(
				<ServerEventsProvider connect={() => source}>
					<HookProbe />
				</ServerEventsProvider>,
			);

			// 1. 同日无事件获焦不触发
			await act(async () => { env.window.dispatchEvent(new env.window.Event("focus")); });
			assert.equal(refreshCalls, 0);

			// 2. 同日短时隐藏再恢复（未超阈值、无通知、未跨日）：不触发冗余刷新
			env.setVisibilityState("hidden");
			await act(async () => { env.document.dispatchEvent(new env.window.Event("visibilitychange")); });
			currentMs += 5_000;
			env.setVisibilityState("visible");
			await act(async () => { env.document.dispatchEvent(new env.window.Event("visibilitychange")); });
			assert.equal(refreshCalls, 0, "短于隐藏阈值且未跨日、无通知时不刷新");

			// 3. 同日隐藏超过阈值（模拟休眠/后台冻结可能丢过通知）后恢复可见：补刷一次
			env.setVisibilityState("hidden");
			await act(async () => { env.document.dispatchEvent(new env.window.Event("visibilitychange")); });
			currentMs += HIDDEN_RESYNC_THRESHOLD_MS + 1_000;
			env.setVisibilityState("visible");
			await act(async () => { env.document.dispatchEvent(new env.window.Event("visibilitychange")); });
			assert.equal(refreshCalls, 1, "长时间隐藏恢复可见时应补刷一次以防休眠丢通知");

			// 4. 跨到本地次日 2026-12-28 后获焦：触发 1 次跨本地日刷新
			currentMs = new Date(2026, 11, 28, 0, 0, 5).getTime();
			await act(async () => { env.window.dispatchEvent(new env.window.Event("focus")); });
			assert.equal(refreshCalls, 2, "跨本地自然日后获焦应刷新一次");

			// 5. 次日内再次获焦：不再重复刷新
			await act(async () => { env.window.dispatchEvent(new env.window.Event("focus")); });
			assert.equal(refreshCalls, 2, "跨日刷新后同日再获焦不得重复请求");

			// 6. 校验午夜距离计算边界
			const toMidnight = msUntilNextLocalMidnight(new Date(2026, 11, 27, 23, 59, 50));
			assert.ok(toMidnight >= 10_000 && toMidnight <= 12_000);
		} finally {
			await env.cleanup();
		}
	});

	it("独立渲染无 hub 时安全不订阅、不建 EventSource，页面与本地重练交互正常", async () => {
		const q1 = makeQuestion("mq1", "t1", "无 hub 场景下也能正常重练吗？");
		const w1 = makeWrongAttempt("att-nh-1", "mq1", "t1", 1700001000000, "错因");
		let resolved = false;

		const env = await createTestDomEnv(async (input, init) => {
			const url = String(input);
			if (url === "/api/models") return Response.json(readyCatalog());
			if (url === "/api/themes") return Response.json({ themes: BUILTIN_THEMES });
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url.startsWith("/api/chats") || url.startsWith("/api/huoran/memory") || url.startsWith("/api/sources")) {
				return Response.json({ chats: [], memory: { entries: [] }, sources: [] });
			}
			if (url.startsWith("/api/huoran/dashboard")) return new Response("Not Found", { status: 404 });
			if (url.startsWith("/api/huoran/learning")) {
				if (init?.method === "POST") {
					const cmd = JSON.parse(String(init.body)) as LearningCommand;
					if (cmd.action === "start") return Response.json({ sessionId: "sess-nohub" });
					if (cmd.action === "answer") {
						resolved = true;
						return Response.json({
							attempt: {
								id: "att-nh-ok",
								at: 1700002000000,
								questionId: "mq1",
								topicId: "t1",
								choice: 0,
								answer: 0,
								correct: true,
								assistance: "none",
								kind: "review",
								explanation: "答对",
							},
						});
					}
				}
				const isHome = new URL(url, "http://localhost").searchParams.get("view") === "home";
				if (isHome) return Response.json(makeHomeSnapshot());
				return Response.json(makeMistakeSnapshot({
					courses: [{ id: "c1", title: "高数", goal: "", minutes: 10, createdAt: 1 }],
					topics: [{ id: "t1", courseId: "c1", title: "极限", stage: "guided", attempts: 1, independentCorrect: 0, activeErrors: resolved ? 0 : 1, reason: "", prerequisites: [] }],
					mistakes: [{ question: q1, attempt: w1, history: [w1], resolvedAt: resolved ? 1700002000000 : undefined }],
				}));
			}
			return new Response("Not Found", { status: 404 });
		});

		try {
			// 同时挂载无 ServerEventsProvider 的 HuoranHome 和 MistakeBook，确认两者均不要求 hub 也不建 EventSource
			await env.mount(
				wrapHomeProviders(
					<>
						<HuoranHome initialConfigured dashboard={emptyDashboard()} />
						<MistakeBook />
					</>,
					{ source: null },
				),
			);

			assert.equal(env.eventSourceCreations, 0, "无 hub 时绝不可自建 EventSource");
			assert.equal(env.document.querySelector("main")?.getAttribute("data-home-mode"), "first");
			assert.ok(env.document.querySelector('[data-testid="mistake-card-mq1"]'));

			// 本地重练作答在无 hub 模式下仍可立即同步状态
			await act(async () => {
				env.document.querySelector<HTMLButtonElement>('[data-testid="mistake-retry-btn-mq1"]')?.click();
			});
			await env.flush(30);
			await act(async () => {
				env.document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.click();
			});
			await act(async () => {
				env.document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.click();
			});
			await env.flush(40);
			assert.match(env.document.querySelector('[data-testid="mistake-status-mq1"]')?.textContent ?? "", /已解决/);
		} finally {
			await env.cleanup();
		}
	});
});
