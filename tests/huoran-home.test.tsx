import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { HuoranHome } from "../components/huoran/home.tsx";
import {
	buildDashboardApiUrl,
	buildLearningApiUrl,
	computeExamCountdown,
	deriveHomeView,
	describeModelEntry,
	detectNativeSpeechRecognition,
	examSimulationHref,
	isLearningSnapshot,
	parseCalendarDateUtcMs,
	parseDashboardRefreshPayload,
	reviewTopicHref,
	selectActiveExam,
} from "../components/huoran/home-state.ts";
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
	type LearningSnapshot,
	type ModelCatalogResponse,
} from "../src/core/index.ts";

(globalThis as Record<string, unknown>).React = React;

function emptyDashboard(): HomeDashboardData {
	return buildHomeDashboard({
		chats: [],
		memory: emptyLearnerMemory("2026-12-27T00:00:00.000Z"),
		handbooks: [],
		now: new Date("2026-12-27T00:00:00.000Z"),
	});
}

function activeDashboard(): HomeDashboardData {
	const memory = emptyLearnerMemory("2026-12-27T00:00:00.000Z");
	memory.entries = [
		{
			id: "stuck-1",
			kind: "misconception",
			title: "链式法则漏乘内层导数",
			detail: "复合函数求导容易遗漏内层项",
			confidence: 0.86,
			createdAt: "2026-12-25T08:00:00.000Z",
			updatedAt: "2026-12-26T08:00:00.000Z",
		},
	];
	return buildHomeDashboard({
		chats: [
			{
				id: "chat_recent_1",
				title: "拉格朗日中值定理推导",
				kind: "teach",
				createdAt: "2026-12-26T09:00:00.000Z",
				updatedAt: "2026-12-26T10:00:00.000Z",
				messageCount: 6,
				hasStudyUi: true,
				messageTimestamps: [Date.parse("2026-12-26T10:00:00.000Z")],
			},
		],
		memory,
		handbooks: [],
		now: new Date("2026-12-27T00:00:00.000Z"),
	});
}

function makeSnapshot(overrides: Partial<LearningSnapshot> = {}): LearningSnapshot {
	return {
		courses: [],
		topics: [],
		questions: [],
		mistakes: [],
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
		...overrides,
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

interface MountOptions {
	dashboard?: HomeDashboardData;
	initialConfigured?: boolean;
	profileName?: string;
	catalog?: ModelCatalogResponse;
	learningResponse?: (url: string) => Promise<Response>;
	dashboardResponse?: (url: string) => Promise<Response>;
	sttProbeAvailable?: boolean;
	nativeSpeech?: boolean;
}

async function withMountedHome(
	options: MountOptions,
	run: (ctx: {
		document: Document;
		fetchedUrls: string[];
		pushedUrls: string[];
		flush: () => Promise<void>;
	}) => Promise<void>,
) {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	const fetchedUrls: string[] = [];
	const pushedUrls: string[] = [];

	class FakeSpeechRecognition {
		lang = "";
		continuous = false;
		interimResults = false;
		onresult: ((e: unknown) => void) | null = null;
		onerror: ((e: unknown) => void) | null = null;
		onend: (() => void) | null = null;
		start() {}
		stop() { this.onend?.(); }
		abort() { this.onend?.(); }
	}

	const win = dom.window as unknown as Record<string, unknown>;
	win.isSecureContext = true;
	if (options.nativeSpeech) {
		win.SpeechRecognition = FakeSpeechRecognition;
	} else {
		delete win.SpeechRecognition;
		delete win.webkitSpeechRecognition;
	}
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
		localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
		requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
		cancelAnimationFrame: () => {},
		ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (input: unknown) => {
			const url = String(input);
			fetchedUrls.push(url);
			if (url === "/api/models") {
				return Response.json(options.catalog ?? zeroKeysCatalog());
			}
			if (url === "/api/themes") {
				return Response.json({ themes: BUILTIN_THEMES });
			}
			if (url === "/api/keys") {
				return Response.json({ keys: [], providers: [] });
			}
			if (url.startsWith("/api/stt/token?probe=1")) {
				return Response.json({ available: Boolean(options.sttProbeAvailable) });
			}
			if (url.startsWith("/api/huoran/learning")) {
				if (options.learningResponse) return options.learningResponse(url);
				return Response.json(makeSnapshot());
			}
			if (url.startsWith("/api/huoran/dashboard")) {
				if (options.dashboardResponse) return options.dashboardResponse(url);
				return new Response("Not Found", { status: 404 });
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

	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.getElementById("root")!);
	const router = {
		bfcacheId: "home-fixture",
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
											initialConfigured={options.initialConfigured ?? false}
											dashboard={options.dashboard ?? emptyDashboard()}
											profileName={options.profileName}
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
			fetchedUrls,
			pushedUrls,
			flush,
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

describe("home-state pure contracts", () => {
	it("validates calendar dates strictly and computes exact exam countdowns", () => {
		assert.equal(parseCalendarDateUtcMs("2026-02-31"), null);
		assert.equal(parseCalendarDateUtcMs("not-a-date"), null);
		assert.equal(computeExamCountdown("2027-01-10", "2026-12-27"), 14);
		assert.equal(computeExamCountdown("2026-12-27", "2026-12-27"), 0);
		assert.equal(computeExamCountdown("2026-12-20", "2026-12-27"), -7);
		assert.equal(computeExamCountdown(undefined, "2026-12-27"), null);
	});

	it("selects nearest upcoming exam and ignores past examDate", () => {
		const snapshot = makeSnapshot({
			date: "2026-12-27",
			courses: [
				{ id: "past", title: "过期考试", goal: "", examDate: "2026-12-01", minutes: 30, createdAt: 1 },
				{ id: "far", title: "期末高数", goal: "90+", examDate: "2027-01-20", minutes: 30, createdAt: 2 },
				{ id: "near", title: "概率论测验", goal: "冲刺", examDate: "2027-01-03", minutes: 30, createdAt: 3 },
			],
			topics: [
				{ id: "t1", courseId: "near", title: "条件概率", stage: "mastered", attempts: 2, independentCorrect: 2, activeErrors: 0, reason: "", prerequisites: [] },
				{ id: "t2", courseId: "near", title: "贝叶斯公式", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "易混", prerequisites: [] },
			],
		});
		const active = selectActiveExam(snapshot, 1000);
		assert.ok(active);
		assert.equal(active.course.id, "near");
		assert.equal(active.daysLeft, 7);
		assert.equal(active.totalTopics, 2);
		assert.equal(active.masteredTopics, 1);
		assert.equal(active.progressPct, 50);
		assert.equal(active.dueCount, 1);

		// 反例：仅包含已过期考试时不进入考试倒计时状态。
		const onlyPast = makeSnapshot({
			date: "2026-12-27",
			courses: [{ id: "past", title: "已结束", goal: "", examDate: "2026-12-20", minutes: 30, createdAt: 1 }],
		});
		assert.equal(selectActiveExam(onlyPast, 1000), null);
	});

	it("handles zero-topic exam courses without NaN percentage", () => {
		const snapshot = makeSnapshot({
			date: "2026-12-27",
			courses: [{ id: "c0", title: "空课程", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 }],
		});
		const active = selectActiveExam(snapshot, 1000);
		assert.ok(active);
		assert.equal(active.totalTopics, 0);
		assert.equal(active.progressPct, null);
	});

	it("derives first / returning / exam states honestly without misreporting on loading or error", () => {
		const emptyDash = emptyDashboard();
		assert.equal(deriveHomeView(emptyDash, { status: "loading" }).mode, "first");
		assert.equal(deriveHomeView(emptyDash, { status: "error", message: "boom" }).mode, "first");
		assert.equal(deriveHomeView(emptyDash, { status: "ready", snapshot: makeSnapshot() }).mode, "first");

		const actDash = activeDashboard();
		assert.equal(deriveHomeView(actDash, { status: "loading" }).mode, "returning");
		assert.equal(deriveHomeView(actDash, { status: "error", message: "boom" }).mode, "returning");

		const examSnap = makeSnapshot({
			courses: [{ id: "c1", title: "线代期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 }],
		});
		assert.equal(deriveHomeView(emptyDash, { status: "ready", snapshot: examSnap }).mode, "exam");

		// 过期 examDate 落回回访态（因存在真实课程），不会进入考试倒计时。
		const pastExamSnap = makeSnapshot({
			courses: [{ id: "c1", title: "旧考试", goal: "", examDate: "2026-12-01", minutes: 30, createdAt: 1 }],
		});
		assert.equal(deriveHomeView(emptyDash, { status: "ready", snapshot: pastExamSnap }).mode, "returning");
	});

	it("validates snapshot/dashboard payloads, URL builders, model entry, and speech detection", () => {
		assert.equal(isLearningSnapshot(makeSnapshot()), true);
		assert.equal(isLearningSnapshot({ courses: [] }), false);
		assert.equal(isLearningSnapshot(null), false);

		assert.ok(parseDashboardRefreshPayload({ dashboard: emptyDashboard(), profileName: "小明" }));
		assert.equal(parseDashboardRefreshPayload({ dashboard: null }), null);

		assert.equal(buildLearningApiUrl("Asia/Shanghai", 45), "/api/huoran/learning?timeZone=Asia%2FShanghai&minutes=45");
		assert.equal(buildDashboardApiUrl("Asia/Shanghai"), "/api/huoran/dashboard?timeZone=Asia%2FShanghai");
		assert.equal(reviewTopicHref("topic/a b"), "/review?topic=topic%2Fa%20b");
		assert.equal(examSimulationHref("course 1"), "/review?mode=exam&course=course%201");

		assert.deepEqual(describeModelEntry(false, true), {
			label: "未配置密钥",
			ready: false,
			testId: "setup-cta-keys",
		});
		assert.deepEqual(describeModelEntry(false, false), {
			label: "选择模型",
			ready: false,
			testId: "setup-cta",
		});
		assert.deepEqual(describeModelEntry(true, false, "DeepSeek V3"), {
			label: "DeepSeek V3",
			ready: true,
		});

		assert.equal(detectNativeSpeechRecognition({ isSecureContext: true, webkitSpeechRecognition: function () {} }) !== null, true);
		assert.equal(detectNativeSpeechRecognition({ isSecureContext: false, SpeechRecognition: function () {} }), null);
		assert.equal(detectNativeSpeechRecognition({ isSecureContext: true }), null);
	});
});

describe("HuoranHome three-state UI", () => {
	it("first-time state: shows brand, prompt, demo/materials links, single converged model entry, and smoke hooks without blank cards", async () => {
		await withMountedHome({ dashboard: emptyDashboard(), catalog: zeroKeysCatalog(), sttProbeAvailable: false, nativeSpeech: false }, async ({ document }) => {
			const main = document.querySelector("main");
			assert.equal(main?.getAttribute("data-home-mode"), "first");
			assert.match(document.body.textContent ?? "", /豁然/);
			assert.match(document.body.textContent ?? "", /今天想学点什么？/);

			// 问答 / 刷题模式切换与拖图/拍照、我的资料、免费示范课与试题入口。
			assert.ok(document.querySelector('[data-testid="home-composer-input"]'));
			assert.equal(document.querySelector('[data-testid="home-materials-link"]')?.getAttribute("href"), "/materials");
			assert.equal(document.querySelector('[data-testid="home-demo-lesson"]')?.getAttribute("href"), "/demo");
			assert.equal(document.querySelector('[data-testid="home-demo-practice"]')?.getAttribute("href"), "/demo?step=practice");

			// smoke 强依赖节点：home-model-status span:last-child、setup-cta-keys、home-rhythm-summary。
			const statusLabel = document.querySelector('[data-testid="home-model-status"] span:last-child');
			assert.equal(statusLabel?.textContent?.trim(), "未配置密钥");
			const setupKeysButtons = document.querySelectorAll('[data-testid="setup-cta-keys"]');
			assert.equal(setupKeysButtons.length, 1, "model setup entry must converge into a single clickable button");
			assert.equal(document.querySelectorAll('[data-testid="home-onboarding"]').length, 0, "no duplicate onboarding card");
			assert.equal(document.querySelectorAll('[data-testid="home-onboarding-setup"]').length, 0, "no duplicate onboarding setup CTA");

			// 空态去掉空白卡片，但保留诚实的 home-rhythm-summary 小字提示。
			assert.doesNotMatch(document.body.textContent ?? "", /还没有学习记录|暂无已记录的卡点/);
			const summary = document.querySelector('[data-testid="home-rhythm-summary"]');
			assert.ok(summary && /尚无学习记录/.test(summary.textContent ?? ""));

			// 语音不可用时不展示语音按钮。
			assert.equal(document.querySelector('[data-testid="home-voice-button"]'), null);
		});
	});

	it("first-time state: preserves draft input when submitting without API keys and opens setup dialog", async () => {
		await withMountedHome({ dashboard: emptyDashboard(), catalog: zeroKeysCatalog() }, async ({ document, flush }) => {
			const textarea = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
			const submit = document.querySelector('[data-testid="home-composer-submit"]') as HTMLButtonElement;
			assert.ok(textarea && submit);

			const suggestion = [...document.querySelectorAll("button")].find(
				(btn) => btn.textContent?.trim() === "讲透拉格朗日中值定理",
			) as HTMLButtonElement | undefined;
			assert.ok(suggestion, "suggestion starter button exists");
			await act(async () => {
				suggestion.click();
			});
			assert.equal(textarea.value, "讲透拉格朗日中值定理");
			assert.equal(submit.disabled, false);

			await act(async () => {
				submit.click();
			});
			await flush();

			assert.equal(textarea.value, "讲透拉格朗日中值定理", "draft must stay intact before connecting model");
			assert.ok(document.querySelector('[data-testid="home-draft-notice"]'));
			assert.ok(document.querySelector('[data-testid="setup-dialog"]'), "setup dialog opens after preserving draft");
		});
	});

	it("voice input: prioritizes native browser SpeechRecognition without calling Deepgram probe", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: true },
			async ({ document, fetchedUrls }) => {
				assert.ok(document.querySelector('[data-testid="home-voice-button"]'));
				assert.equal(
					fetchedUrls.some((u) => u.includes("/api/stt/token")),
					false,
					"native SpeechRecognition should not need Deepgram probe",
				);
			},
		);
	});

	it("voice input: falls back to Deepgram probe when native SpeechRecognition is absent", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: false, sttProbeAvailable: true },
			async ({ document, fetchedUrls }) => {
				assert.ok(fetchedUrls.some((u) => u.includes("/api/stt/token?probe=1")));
				assert.ok(document.querySelector('[data-testid="home-voice-button"]'));
			},
		);
	});

	it("returning state: prioritizes continue sessions, plan tasks with time selector, due topics, stuck points, and moves stats down", async () => {
		const requestedMinutes: string[] = [];
		const snapshot30 = makeSnapshot({
			minutes: 30,
			courses: [{ id: "c1", title: "高等数学", goal: "夯实基础", minutes: 30, createdAt: 1 }],
			topics: [
				{
					id: "topic_chain",
					courseId: "c1",
					title: "复合函数链式法则",
					stage: "guided",
					dueAt: Date.now() - 10_000,
					attempts: 2,
					independentCorrect: 0,
					activeErrors: 2,
					reason: "有 2 道未订正错题",
					prerequisites: [],
				},
			],
			plan: [
				{
					topicId: "topic_chain",
					title: "复合函数链式法则",
					kind: "repair",
					reason: "先攻克近期错题",
					minutes: 15,
				},
			],
			stats: {
				masteredToday: 0,
				masteredWeek: 2,
				correctedToday: 1,
				due: 1,
				openErrors: 2,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
		});

		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					requestedMinutes.push(url);
					const mins = Number(new URL(url, "http://localhost").searchParams.get("minutes") ?? "30");
					return Response.json({ ...snapshot30, minutes: mins });
				},
			},
			async ({ document, flush }) => {
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "returning");
				// 继续学习与今日计划存在，且统计区位于下方。
				const continueSec = document.querySelector('[data-testid="home-continue-section"]');
				const planSec = document.querySelector('[data-testid="home-plan-section"]');
				const statsSec = document.querySelector('[data-testid="home-stats-section"]');
				assert.ok(continueSec && planSec && statsSec);
				const mainHtml = document.querySelector("main")?.innerHTML ?? "";
				assert.ok(
					mainHtml.indexOf('data-testid="home-continue-section"') < mainHtml.indexOf('data-testid="home-stats-section"')
						&& mainHtml.indexOf('data-testid="home-plan-section"') < mainHtml.indexOf('data-testid="home-stats-section"'),
					"stats section must come after continue and plan sections",
				);

				// 计划任务与到期复习均指向 /review?topic=...
				const planLink = planSec.querySelector('a[href="/review?topic=topic_chain"]');
				assert.ok(planLink, "plan task links to /review?topic=...");
				const dueLink = document.querySelector('[data-testid="home-due-section"] a[href="/review?topic=topic_chain"]');
				assert.ok(dueLink, "due topic links to /review?topic=...");

				// 卡点保留诚实标签“记录置信度”。
				const stuckText = document.querySelector('[data-testid="home-stuck-section"]')?.textContent ?? "";
				assert.match(stuckText, /记录置信度/);

				// 点击时间选择 15 分钟会向 /api/huoran/learning 传 minutes=15。
				const btn15 = [...document.querySelectorAll('[data-testid="home-time-selector"] button')].find(
					(el) => el.textContent?.includes("15 分钟"),
				) as HTMLButtonElement | undefined;
				assert.ok(btn15);
				await act(async () => {
					btn15.click();
				});
				await flush();
				assert.ok(
					requestedMinutes.some((u) => u.includes("minutes=15")),
					`expected minutes=15 request, got ${JSON.stringify(requestedMinutes)}`,
				);
			},
		);
	});

	it("returning state counterexamples: pending or failed learning API never misreports empty tasks", async () => {
		// 反例 1：接口处于未返回（挂起）状态，不能误报无任务。
		let resolvePending!: (res: Response) => void;
		const pendingPromise = new Promise<Response>((resolve) => {
			resolvePending = resolve;
		});
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: () => pendingPromise,
			},
			async ({ document }) => {
				assert.ok(document.querySelector('[data-testid="home-plan-loading"]'));
				assert.equal(document.querySelector('[data-testid="home-plan-empty"]'), null);
				resolvePending(Response.json(makeSnapshot()));
			},
		);

		// 反例 2：接口返回 500 错误，必须显示错误与重试，绝不误报无任务。
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => new Response("Internal Error", { status: 500 }),
			},
			async ({ document }) => {
				assert.ok(document.querySelector('[data-testid="home-plan-error"]'));
				assert.equal(document.querySelector('[data-testid="home-plan-empty"]'), null);
			},
		);

		// 反例 3：切换时长失败时保留原有计划并给出错误提示，不丢失已加载计划。
		let calls = 0;
		const readySnap = makeSnapshot({
			minutes: 30,
			courses: [{ id: "c1", title: "高等数学", goal: "", minutes: 30, createdAt: 1 }],
			plan: [{ topicId: "t1", title: "洛必达法则", kind: "review", reason: "到期复习", minutes: 15 }],
		});
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => {
					calls += 1;
					if (calls === 1) return Response.json(readySnap);
					return new Response("Upstream Timeout", { status: 503 });
				},
			},
			async ({ document, flush }) => {
				assert.ok(document.querySelector('[data-testid="home-plan-list"] a[href="/review?topic=t1"]'));
				const btn45 = [...document.querySelectorAll('[data-testid="home-time-selector"] button')].find(
					(el) => el.textContent?.includes("45 分钟"),
				) as HTMLButtonElement | undefined;
				assert.ok(btn45);
				await act(async () => {
					btn45.click();
				});
				await flush();
				assert.ok(document.querySelector('[data-testid="home-plan-refresh-error"]'));
				assert.ok(document.querySelector('[data-testid="home-plan-list"] a[href="/review?topic=t1"]'));
			},
		);
	});

	it("exam state: shows real examDate countdown, mastery progress, 3 priority tasks, /courses, exam simulation and /mistakes", async () => {
		const examSnapshot = makeSnapshot({
			date: "2026-12-27",
			courses: [
				{
					id: "math-final",
					title: "高等数学期末冲刺",
					goal: "稳过 85 分",
					examDate: "2027-01-08",
					minutes: 45,
					createdAt: 1,
				},
			],
			topics: [
				{ id: "t1", courseId: "math-final", title: "泰勒展开", stage: "mastered", attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] },
				{ id: "t2", courseId: "math-final", title: "分部积分", stage: "guided", attempts: 2, independentCorrect: 0, activeErrors: 1, reason: "符号易错", prerequisites: [] },
				{ id: "t3", courseId: "math-final", title: "级数收敛判别", stage: "exploring", attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "待练习", prerequisites: [] },
				{ id: "t4", courseId: "math-final", title: "微分方程", stage: "new", attempts: 0, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] },
			],
			plan: [
				{ topicId: "t2", title: "分部积分", kind: "repair", reason: "优先攻克错题", minutes: 15 },
				{ topicId: "t3", title: "级数收敛判别", kind: "review", reason: "高频考点", minutes: 15 },
				{ topicId: "t4", title: "微分方程", kind: "learn", reason: "尚未覆盖", minutes: 15 },
				{ topicId: "t1", title: "泰勒展开", kind: "variant", reason: "超出三项应截断", minutes: 10 },
			],
			stats: {
				masteredToday: 1,
				masteredWeek: 1,
				correctedToday: 0,
				due: 2,
				openErrors: 3,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
		});

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(examSnapshot),
			},
			async ({ document }) => {
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "exam");
				assert.equal(
					document.querySelector('[data-testid="home-exam-countdown"]')?.textContent?.trim(),
					"距离考试 12 天",
				);
				assert.match(
					document.querySelector('[data-testid="home-exam-progress"]')?.textContent ?? "",
					/已掌握 1 \/ 4 个知识点.*25%/,
				);
				assert.equal(
					document.querySelector('[data-testid="home-exam-sim-link"]')?.getAttribute("href"),
					"/review?mode=exam&course=math-final",
				);
				assert.equal(
					document.querySelector('[data-testid="home-exam-courses-link"]')?.getAttribute("href"),
					"/courses",
				);
				assert.equal(
					document.querySelector('[data-testid="home-exam-mistakes-link"]')?.getAttribute("href"),
					"/mistakes",
				);

				const taskLinks = [...document.querySelectorAll('[data-testid="home-exam-tasks"] ol a')];
				assert.equal(taskLinks.length, 3, "exam mode shows at most 3 priority tasks");
				assert.deepEqual(
					taskLinks.map((a) => a.getAttribute("href")),
					["/review?topic=t2", "/review?topic=t3", "/review?topic=t4"],
				);
			},
		);
	});

	it("refreshes dashboard with local timeZone when GET /api/huoran/dashboard responds", async () => {
		const refreshed = activeDashboard();
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				dashboardResponse: async () => Response.json({ dashboard: refreshed, profileName: "林同学" }),
				learningResponse: async () => Response.json(makeSnapshot()),
			},
			async ({ document, fetchedUrls }) => {
				assert.ok(fetchedUrls.some((u) => u.startsWith("/api/huoran/dashboard?timeZone=")));
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "returning");
				assert.match(document.body.textContent ?? "", /林同学/);
			},
		);
	});
});
