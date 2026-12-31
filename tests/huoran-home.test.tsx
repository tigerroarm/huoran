import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
import { renderToString } from "react-dom/server";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { HuoranHome } from "../components/huoran/home.tsx";
import {
	STARTER_SUGGESTIONS,
	TIME_BUDGET_OPTIONS,
	buildDashboardApiUrl,
	buildLearningApiUrl,
	computeExamCountdown,
	deriveHomeStats,
	deriveHomeView,
	describeModelEntry,
	detectLocalTimeZone,
	detectNativeSpeechRecognition,
	detectSpeechSupport,
	examSimulationHref,
	isHomeLearningSnapshot,
	isLearningSnapshot,
	isScopedExamSnapshotValid,
	mapSpeechErrorMessage,
	parseCalendarDateUtcMs,
	parseDashboardRefreshPayload,
	parseHomeLearningSnapshot,
	pickStarterSuggestions,
	reviewTopicHref,
	selectActiveExam,
	selectDueTopics,
	snapshotNeedsExamScope,
	type HomeLearningSnapshot,
} from "../components/huoran/home-state.ts";
import { DEMO_LESSON_TITLE } from "../components/huoran/demo-lesson-data.ts";
import {
	WEEKLY_MASTERY_API_PATH,
	WEEKLY_MASTERY_CRITERIA_TEXT,
	WeeklyMasteryExplorer,
	buildWeeklyMasteryMistakesHref,
	buildWeeklyMasteryUrl,
	classifyWeeklyMasteryRequestError,
	describeWeeklyMasteryNextReview,
	describeWeeklyMasteryRequestError,
	describeWeeklyMasteryState,
	fetchWeeklyMasteryPage,
	formatWeeklyMasteryTimestamp,
	parseWeeklyMasteryReport,
	resolveWeeklyMasteryAction,
	weeklyMasteryReportMatchesCourse,
} from "../components/huoran/weekly-mastery-explorer.tsx";
import { parseMistakeQuery } from "../components/huoran/mistake-model.ts";
import { parseReviewQuery } from "../components/huoran/review-model.ts";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { ServerEventsProvider, type NotifySource } from "../components/server-events.tsx";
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

function makeMistake(topicId: string, questionId = `q_${topicId}`): LearningSnapshot["mistakes"][number] {
	const attempt = {
		id: `a_${questionId}`,
		at: 1,
		questionId,
		topicId,
		choice: 0,
		answer: 1,
		correct: false,
		assistance: "none" as const,
		kind: "practice" as const,
		explanation: "",
	};
	return {
		question: {
			id: questionId,
			topicId,
			prompt: "",
			options: ["A", "B"],
			source: "course",
			hasHint: false,
		},
		attempt,
		history: [attempt],
	};
}

function pausedMistake(
	topicId: string,
	questionId: string,
	pausedAt: number,
): LearningSnapshot["mistakes"][number] {
	const mistake = makeMistake(topicId, questionId);
	return { ...mistake, question: { ...mistake.question, pausedAt } };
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

function customModelCatalog(name: string): ModelCatalogResponse {
	const model = { provider: "custom", id: "custom-ultra-long-model" };
	return {
		models: [
			{
				provider: model.provider,
				id: model.id,
				name,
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
			strong: { model, thinkingLevel: "off" },
			cheap: { model, thinkingLevel: "off" },
			vision: { model, thinkingLevel: "off" },
		},
		providers: [{ id: model.provider, envVar: "CUSTOM_API_KEY", keyPresent: true }],
	};
}

function keyWithoutStrongCatalog(): ModelCatalogResponse {
	return {
		...zeroKeysCatalog(),
		providers: [{ id: "deepseek", envVar: "DEEPSEEK_API_KEY", keyPresent: true }],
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

type TestWindow = Pick<typeof globalThis, "Event">;

interface MountOptions {
	dashboard?: HomeDashboardData;
	initialConfigured?: boolean;
	profileName?: string;
	viewportWidth?: number;
	catalog?: ModelCatalogResponse;
	learningResponse?: (url: string) => Promise<Response>;
	masteryResponse?: (url: string, init?: RequestInit) => Promise<Response> | Response;
	source?: NotifySource;
	dashboardResponse?: (url: string) => Promise<Response>;
	chatCreationResponse?: (url: string, init: RequestInit | undefined, body: unknown) => Promise<Response> | Response;
	materialUploadResponse?: (file: File | null, init: RequestInit | undefined) => Promise<Response> | Response;
	online?: boolean;
	sttProbeAvailable?: boolean;
	/** false/省略 = 无原生识别；true/"network" = 仅联网识别；"local" = available() 确认可本机识别。 */
	nativeSpeech?: boolean | "network" | "local";
}

/** 记录每次创建与启动的假识别实例，用于断言「同意前不录音」「本机模式要求 processLocally」。 */
class FakeSpeechRecognition {
	static instances: FakeSpeechRecognition[] = [];
	lang = "";
	continuous = false;
	interimResults = false;
	processLocally: boolean | undefined = undefined;
	started = false;
	onresult: ((e: unknown) => void) | null = null;
	onerror: ((e: unknown) => void) | null = null;
	onend: (() => void) | null = null;
	constructor() { FakeSpeechRecognition.instances.push(this); }
	start() { this.started = true; }
	stop() { this.onend?.(); }
	abort() { this.onend?.(); }
}

class LocalFakeSpeechRecognition extends FakeSpeechRecognition {
	static availableCalls: unknown[] = [];
	static async available(options: unknown) {
		LocalFakeSpeechRecognition.availableCalls.push(options);
		return "available";
	}
}

async function withMountedHome(
	options: MountOptions,
	run: (ctx: {
		document: Document;
		window: TestWindow;
		fetchedUrls: string[];
		pushedUrls: string[];
		prefetchedUrls: string[];
		chatCreationBodies: unknown[];
		materialUploads: File[];
		flush: (delayMs?: number) => Promise<void>;
		speech: FakeSpeechRecognition[];
	}) => Promise<void>,
) {
	FakeSpeechRecognition.instances = [];
	LocalFakeSpeechRecognition.availableCalls = [];
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	const fetchedUrls: string[] = [];
	const pushedUrls: string[] = [];
	const prefetchedUrls: string[] = [];
	const chatCreationBodies: unknown[] = [];
	const materialUploads: File[] = [];
	const sessionData = new Map<string, string>();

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

	const win = dom.window as unknown as Record<string, unknown>;
	if (options.viewportWidth !== undefined) {
		Object.defineProperty(win, "innerWidth", { configurable: true, writable: true, value: options.viewportWidth });
	}
	win.isSecureContext = true;
	if (options.nativeSpeech === "local") {
		win.SpeechRecognition = LocalFakeSpeechRecognition;
	} else if (options.nativeSpeech) {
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
		navigator: { maxTouchPoints: 0, userAgent: "fixture", ...(options.online === undefined ? {} : { onLine: options.online }) },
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
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: async (input: unknown, init?: RequestInit) => {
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
			if (url.startsWith("/api/huoran/learning/mastery")) {
				if (options.masteryResponse) return options.masteryResponse(url, init);
				return new Response("Not Found", { status: 404 });
			}
			if (url.startsWith("/api/huoran/learning")) {
				if (options.learningResponse) return options.learningResponse(url);
				return Response.json(makeSnapshot());
			}
			if (url.startsWith("/api/huoran/dashboard")) {
				if (options.dashboardResponse) return options.dashboardResponse(url);
				return new Response("Not Found", { status: 404 });
			}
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
		async prefetch(href: string) { prefetchedUrls.push(href); },
	};

	const flush = async (delayMs = 15) => {
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		});
	};

	try {
		await act(async () => {
			root.render(
				<AppRouterContext.Provider value={router}>
					<PathnameContext.Provider value="/">
						<ServerEventsProvider connect={() => options.source ?? ({ close() {}, onOpen() {}, onEvent() {} })}>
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
			window: dom.window as unknown as TestWindow,
			fetchedUrls,
			pushedUrls,
			prefetchedUrls,
			chatCreationBodies,
			materialUploads,
			flush,
			speech: FakeSpeechRecognition.instances,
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

async function dropHomeFiles(window: TestWindow, document: Document, files: File[]) {
	const target = document.querySelector('[data-testid="home-composer"]');
	assert.ok(target, "home composer must be mounted");
	await act(async () => {
		target.dispatchEvent(Object.assign(new window.Event("drop", { bubbles: true, cancelable: true }), {
			dataTransfer: { files, types: ["Files"] },
		}));
	});
}

async function chooseHomeMaterialFile(window: TestWindow, document: Document, files: File[]) {
	const input = document.querySelector('[data-testid="home-material-input"]') as HTMLInputElement | null;
	assert.ok(input, "home material input must exist");
	Object.defineProperty(input, "files", { configurable: true, value: files });
	await act(async () => {
		input.dispatchEvent(new window.Event("change", { bubbles: true }));
	});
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
				{ id: "t2", courseId: "near", title: "贝叶斯公式", stage: "transfer", dueAt: 100, attempts: 2, independentCorrect: 2, activeErrors: 0, reason: "延迟复习到期", prerequisites: [] },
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

	it("scopes exam tasks, due topics, and open mistakes to the active exam course", () => {
		const snapshot = makeSnapshot({
			date: "2026-12-27",
			courses: [
				{ id: "exam", title: "线代期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 },
				{ id: "other", title: "概率期末", goal: "", examDate: "2027-01-20", minutes: 30, createdAt: 2 },
			],
			topics: [
				{ id: "e1", courseId: "exam", title: "特征值", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] },
				{ id: "e2", courseId: "exam", title: "矩阵", stage: "new", attempts: 0, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] },
				{ id: "e3", courseId: "exam", title: "行列式", stage: "transfer", dueAt: 50, attempts: 2, independentCorrect: 2, activeErrors: 0, reason: "延迟复习到期", prerequisites: [] },
				{ id: "o1", courseId: "other", title: "条件概率", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 3, reason: "", prerequisites: [] },
			],
			mistakes: [
				makeMistake("e1", "eq1"),
				makeMistake("o1", "oq1"),
				makeMistake("o1", "oq2"),
			],
			plan: [
				{ topicId: "o1", title: "条件概率", kind: "repair", reason: "其他课程", minutes: 15 },
				{ topicId: "e1", title: "特征值", kind: "repair", reason: "本课错题", minutes: 15 },
				{ topicId: "e2", title: "矩阵", kind: "learn", reason: "本课新学", minutes: 15 },
			],
			stats: {
				masteredToday: 0,
				masteredWeek: 0,
				correctedToday: 0,
				due: 3,
				openErrors: 3,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
		});

		const view = deriveHomeView(emptyDashboard(), { status: "ready", snapshot }, 1000);
		assert.equal(view.mode, "exam");
		assert.equal(view.activeExam?.course.id, "exam");
		assert.equal(view.activeExam?.openErrors, 1, "other course mistakes must not leak into exam count");
		assert.equal(view.activeExam?.dueCount, 1, "到期只算真实延迟复习，且其他课程不泄漏进考试统计");
		assert.equal(view.openMistakeCount, 1, "global stats.openErrors must not leak in exam mode");
		assert.deepEqual(view.priorityTasks.map((task) => task.topicId), ["e1", "e2"]);
		assert.deepEqual(view.dueTopics.map((topic) => topic.id), ["e1", "e3"]);
		assert.deepEqual(view.extraDueTopics.map((topic) => topic.id), ["e3"], "planned exam topic must not repeat in due list");
	});

	it("excludes paused questions (including pausedAt=0) from active mistakes across slim/full home, exam and first states", () => {
		const examCourse = { id: "exam", title: "线代期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 };
		const otherCourse = { id: "other", title: "概率期末", goal: "", examDate: "2027-02-01", minutes: 30, createdAt: 2 };
		const examTopic = { id: "e1", courseId: "exam", title: "特征值", stage: "guided" as const, dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] };
		const otherTopic = { id: "o1", courseId: "other", title: "条件概率", stage: "guided" as const, dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] };
		const examStats = {
			masteredToday: 0,
			masteredWeek: 0,
			correctedToday: 0,
			due: 0,
			openErrors: 1,
			delayedCorrect: 0,
			delayedTotal: 0,
		};
		const examPlan = [
			{ topicId: "e1", title: "特征值", kind: "repair" as const, reason: "本课错题", minutes: 15 },
		];
		const fullExam = makeSnapshot({
			date: "2026-12-27",
			courses: [examCourse, otherCourse],
			topics: [examTopic, otherTopic],
			mistakes: [
				makeMistake("e1", "eq-active"),
				pausedMistake("e1", "eq-paused-zero", 0),
				pausedMistake("o1", "oq-paused-time", 1_700_000_000_000),
				{ ...makeMistake("o1", "oq-resolved"), resolvedAt: 50 },
			],
			plan: examPlan,
			stats: examStats,
		});
		const slimExam = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [examCourse, otherCourse],
			topics: [examTopic, otherTopic],
			plan: examPlan,
			stats: examStats,
			openErrorsByCourse: { exam: 1 },
		});
		const examSummary = selectActiveExam(fullExam, 1000);
		assert.equal(examSummary?.openErrors, 1, "pausedAt=0 与历史暂停题都不是活跃错题");
		assert.deepEqual(examSummary, selectActiveExam(slimExam, 1000));
		const fullExamView = deriveHomeView(emptyDashboard(), { status: "ready", snapshot: fullExam }, 1000);
		const slimExamView = deriveHomeView(emptyDashboard(), { status: "ready", snapshot: slimExam }, 1000);
		assert.equal(fullExamView.mode, "exam");
		assert.equal(fullExamView.openMistakeCount, 1);
		assert.deepEqual(fullExamView, slimExamView, "考试态全量与精简快照口径一致");
		const parsedExam = parseHomeLearningSnapshot(fullExam);
		assert.ok(parsedExam);
		assert.deepEqual(parsedExam.openErrorsByCourse, { exam: 1 }, "归一化不把暂停题计入分课程错题，也不虚构零计数课程");
		assert.equal("questions" in parsedExam, false);
		assert.equal("mistakes" in parsedExam, false);
		assert.deepEqual(deriveHomeView(emptyDashboard(), { status: "ready", snapshot: parsedExam }, 1000), slimExamView);

		const plainCourse = { id: "plain", title: "常规课程", goal: "", minutes: 30, createdAt: 1 };
		const plainTopic = { id: "p1", courseId: "plain", title: "极限", stage: "guided" as const, dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] };
		const returningStats = { ...examStats, openErrors: 1 };
		const fullReturning = makeSnapshot({
			date: "2026-12-27",
			courses: [plainCourse],
			topics: [plainTopic],
			mistakes: [
				makeMistake("p1", "pq-active"),
				pausedMistake("p1", "pq-paused-zero", 0),
				pausedMistake("p1", "pq-paused-time", 1_700_000_000_000),
			],
			stats: returningStats,
		});
		const slimReturning = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [plainCourse],
			topics: [plainTopic],
			stats: returningStats,
			openErrorsByCourse: { plain: 1 },
		});
		const fullReturningView = deriveHomeView(emptyDashboard(), { status: "ready", snapshot: fullReturning }, 1000);
		const slimReturningView = deriveHomeView(emptyDashboard(), { status: "ready", snapshot: slimReturning }, 1000);
		assert.equal(fullReturningView.mode, "returning");
		assert.equal(fullReturningView.openMistakeCount, 1);
		assert.deepEqual(fullReturningView, slimReturningView, "个人首页全量与精简快照口径一致");
		const parsedReturning = parseHomeLearningSnapshot(fullReturning);
		assert.ok(parsedReturning);
		assert.deepEqual(parsedReturning.openErrorsByCourse, { plain: 1 });
		assert.deepEqual(deriveHomeView(emptyDashboard(), { status: "ready", snapshot: parsedReturning }, 1000), slimReturningView);

		const pausedOnly = makeSnapshot({
			mistakes: [
				pausedMistake("p1", "q-paused-zero", 0),
				pausedMistake("p1", "q-paused-time", 1_700_000_000_000),
				{ ...makeMistake("p1", "q-resolved"), resolvedAt: 10 },
			],
		});
		const emptyView = deriveHomeView(emptyDashboard(), { status: "ready", snapshot: makeHomeSnapshot() }, 1000);
		const pausedOnlyView = deriveHomeView(emptyDashboard(), { status: "ready", snapshot: pausedOnly }, 1000);
		assert.equal(pausedOnlyView.mode, "first");
		assert.equal(pausedOnlyView.hasLearningActivity, false, "只有暂停/已订正旧错题不得伪造活跃记录");
		assert.deepEqual(pausedOnlyView, emptyView, "无记录状态全量与精简快照口径一致");
		const parsedPausedOnly = parseHomeLearningSnapshot(pausedOnly);
		assert.ok(parsedPausedOnly);
		assert.deepEqual(parsedPausedOnly.openErrorsByCourse, {});
		assert.deepEqual(deriveHomeView(emptyDashboard(), { status: "ready", snapshot: parsedPausedOnly }, 1000), emptyView);
	});

	it("counts only real delayed review as due while keeping open errors in attention sets", () => {
		const now = 1000;
		const snapshot = makeSnapshot({
			date: "2026-12-27",
			courses: [{ id: "exam", title: "线代期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 }],
			topics: [
				{ id: "guided-short", courseId: "exam", title: "引导短时", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] },
				{ id: "independent-short", courseId: "exam", title: "独立短时", stage: "independent", dueAt: 100, attempts: 2, independentCorrect: 1, activeErrors: 0, reason: "", prerequisites: [] },
				{ id: "guided-error", courseId: "exam", title: "引导错题", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] },
				{ id: "transfer-error", courseId: "exam", title: "迁移错题", stage: "transfer", dueAt: 100, attempts: 2, independentCorrect: 1, activeErrors: 2, reason: "", prerequisites: [] },
				{ id: "mastered-due", courseId: "exam", title: "掌握到期", stage: "mastered", dueAt: 200, attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] },
				{ id: "transfer-due", courseId: "exam", title: "迁移到期", stage: "transfer", dueAt: 300, attempts: 2, independentCorrect: 2, activeErrors: 0, reason: "", prerequisites: [] },
				{ id: "mastered-future", courseId: "exam", title: "掌握未到期", stage: "mastered", dueAt: 2000, attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] },
			],
		});
		const active = selectActiveExam(snapshot, now);
		assert.equal(active?.dueCount, 2, "只有无错题的 transfer/mastered 到期才计入到期数");
		assert.deepEqual(
			selectDueTopics(snapshot, now).map((topic) => topic.id),
			["transfer-error", "guided-error", "mastered-due", "transfer-due"],
			"关注集合仍保留单独的待订正，并按错题优先、到期最早排序",
		);
		const view = deriveHomeView(emptyDashboard(), { status: "ready", snapshot }, now);
		assert.deepEqual(view.dueTopics.map((topic) => topic.id), [
			"transfer-error",
			"guided-error",
			"mastered-due",
			"transfer-due",
		]);
		assert.equal(view.activeExam?.dueCount, 2);
	});

	it("scopes exams and overall open mistakes via openErrorsByCourse and stats.openErrors", () => {
		const examCourse = { id: "exam", title: "线代期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 };
		const otherCourse = { id: "other", title: "概率期末", goal: "", examDate: "2027-02-01", minutes: 30, createdAt: 2 };
		const snapshot = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [examCourse, otherCourse],
			topics: [
				{ id: "e1", courseId: "exam", title: "特征值", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] },
				{ id: "o1", courseId: "other", title: "条件概率", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 3, reason: "", prerequisites: [] },
			],
			plan: [
				{ topicId: "o1", title: "条件概率", kind: "repair", reason: "其他课程", minutes: 15 },
				{ topicId: "e1", title: "特征值", kind: "repair", reason: "本课错题", minutes: 15 },
			],
			stats: {
				masteredToday: 0,
				masteredWeek: 0,
				correctedToday: 0,
				due: 2,
				openErrors: 5,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
			openErrorsByCourse: { exam: 1, other: 3 },
		});

		const active = selectActiveExam(snapshot, 1000);
		assert.equal(active?.course.id, "exam");
		assert.equal(active?.openErrors, 1, "exam count comes only from openErrorsByCourse[courseId]");
		const view = deriveHomeView(emptyDashboard(), { status: "ready", snapshot }, 1000);
		assert.equal(view.mode, "exam");
		assert.equal(view.openMistakeCount, 1, "exam mode never falls back to global stats.openErrors");
		assert.deepEqual(view.priorityTasks.map((task) => task.topicId), ["e1"]);

		// 非考试态使用 stats.openErrors；无数据的课程计数缺省为 0，不伪造错题。
		const noExam = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [{ id: "plain", title: "常规课程", goal: "", minutes: 30, createdAt: 1 }],
			topics: [{ id: "p1", courseId: "plain", title: "极限", stage: "guided", attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] }],
			stats: {
				masteredToday: 0,
				masteredWeek: 0,
				correctedToday: 0,
				due: 0,
				openErrors: 4,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
			openErrorsByCourse: { plain: 2 },
		});
		const returningView = deriveHomeView(emptyDashboard(), { status: "ready", snapshot: noExam }, 1000);
		assert.equal(returningView.mode, "returning");
		assert.equal(returningView.openMistakeCount, 4, "non-exam mode reports stats.openErrors");

		const noErrorsData = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [examCourse],
			topics: [],
			openErrorsByCourse: {},
		});
		assert.equal(selectActiveExam(noErrorsData, 1000)?.openErrors, 0);
		const emptyView = deriveHomeView(emptyDashboard(), { status: "ready", snapshot: makeHomeSnapshot() }, 1000);
		assert.equal(emptyView.mode, "first");
		assert.equal(emptyView.openMistakeCount, 0);
	});

	it("rotates starter suggestions deterministically by mode, rotation, and known topics", () => {
		const teach0 = pickStarterSuggestions("teach", 0);
		assert.equal(teach0.length, 3);
		assert.deepEqual(pickStarterSuggestions("teach", 0), teach0, "pure output keeps SSR and first client render identical");
		assert.ok(teach0.every((item) => STARTER_SUGGESTIONS.teach.includes(item)));
		assert.ok(
			STARTER_SUGGESTIONS.teach.every((item) => !item.includes("瞬时速度") && !DEMO_LESSON_TITLE.includes(item)),
			"starter questions never duplicate the keyless demo lesson",
		);
		const teach1 = pickStarterSuggestions("teach", 1);
		assert.notDeepEqual(teach1, teach0);
		assert.ok(teach1.every((item) => STARTER_SUGGESTIONS.teach.includes(item)));

		const practice = pickStarterSuggestions("practice", 0);
		assert.ok(practice.every((item) => STARTER_SUGGESTIONS.practice.includes(item)));
		assert.ok(practice.every((item) => !STARTER_SUGGESTIONS.teach.includes(item)));

		const filtered = pickStarterSuggestions("teach", 0, ["导数", "注意力机制"]);
		assert.equal(filtered.length, 3);
		assert.ok(filtered.every((item) => !item.includes("导数") && !item.includes("注意力机制")));

		// 反例：已有主题覆盖整个池时仍保证展示 3 条；超量请求按池大小截断；负序号归一化。
		assert.equal(pickStarterSuggestions("teach", 0, STARTER_SUGGESTIONS.teach).length, 3);
		assert.equal(pickStarterSuggestions("teach", 0, [], 99).length, STARTER_SUGGESTIONS.teach.length);
		assert.deepEqual(
			pickStarterSuggestions("teach", -1),
			pickStarterSuggestions("teach", STARTER_SUGGESTIONS.teach.length - 1),
		);
	});

	it("keeps course starter suggestions distinct from direct Q&A and practice pools", () => {
		assert.equal(STARTER_SUGGESTIONS.course.length, 6);
		const course0 = pickStarterSuggestions("course", 0);
		assert.equal(course0.length, 3);
		assert.ok(course0.every((item) => STARTER_SUGGESTIONS.course.includes(item)));
		assert.ok(
			STARTER_SUGGESTIONS.course.every(
				(item) => !STARTER_SUGGESTIONS.teach.includes(item) && !STARTER_SUGGESTIONS.practice.includes(item),
			),
		);
		assert.ok(STARTER_SUGGESTIONS.teach.every((item) => !STARTER_SUGGESTIONS.practice.includes(item)));
	});

	it("detects local vs network speech support and maps honest error messages", async () => {
		const calls: unknown[] = [];
		class LocalCtor {
			static async available(options: unknown) {
				calls.push(options);
				return "available";
			}
		}
		const local = await detectSpeechSupport({ isSecureContext: true, SpeechRecognition: LocalCtor });
		assert.equal(local?.mode, "local");
		assert.equal(local?.ctor, LocalCtor);
		assert.deepEqual(calls, [{ langs: ["zh-CN"], processLocally: true }]);

		// 反例：无 available()、需下载语言包、探测失败均不得被描述为本机识别。
		const network = await detectSpeechSupport({ isSecureContext: true, webkitSpeechRecognition: function () {} });
		assert.equal(network?.mode, "network");
		const downloadable = await detectSpeechSupport({
			isSecureContext: true,
			SpeechRecognition: class {
				static async available() {
					return "downloadable";
				}
			},
		});
		assert.equal(downloadable?.mode, "network");
		const throwing = await detectSpeechSupport({
			isSecureContext: true,
			SpeechRecognition: class {
				static async available() {
					throw new Error("denied");
				}
			},
		});
		assert.equal(throwing?.mode, "network");
		assert.equal(await detectSpeechSupport({ isSecureContext: true }), null);
		assert.equal(await detectSpeechSupport({ isSecureContext: false, SpeechRecognition: LocalCtor }), null);

		assert.match(mapSpeechErrorMessage("language-not-supported"), /语言包/);
		assert.match(mapSpeechErrorMessage("network"), /联网语音识别/);
		assert.equal(mapSpeechErrorMessage("aborted"), "");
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

	it("derives home stats from real learning fields and 7-day activity, not all-time chat counts", () => {
		const now = new Date("2026-12-27T08:00:00.000Z");
		const dashboard = buildHomeDashboard({
			chats: [
				{
					id: "recent-chat",
					title: "近期对话",
					kind: "teach",
					createdAt: "2026-12-27T06:00:00.000Z",
					updatedAt: "2026-12-27T07:00:00.000Z",
					messageCount: 1,
					messageTimestamps: [Date.parse("2026-12-27T07:00:00.000Z")],
				},
				{
					id: "old-chat",
					title: "旧对话",
					kind: "teach",
					createdAt: "2026-11-01T07:00:00.000Z",
					updatedAt: "2026-11-01T08:00:00.000Z",
					messageCount: 1,
					messageTimestamps: [Date.parse("2026-11-01T08:00:00.000Z")],
				},
			],
			memory: emptyLearnerMemory(now.toISOString()),
			handbooks: [],
			now,
			timeZone: "UTC",
		});
		assert.equal(dashboard.counts.totalSessions, 2);
		assert.equal(dashboard.counts.activeDaysCount, 1);
		const snapshot = makeSnapshot({
			stats: {
				masteredToday: 1,
				masteredWeek: 4,
				correctedToday: 2,
				due: 3,
				openErrors: 1,
				delayedCorrect: 3,
				delayedTotal: 5,
			},
		});
		assert.deepEqual(deriveHomeStats(dashboard, { status: "ready", snapshot }), {
			correctedToday: 2,
			masteredWeek: 4,
			due: 3,
			masteredToday: 1,
			delayedCorrect: 3,
			delayedTotal: 5,
			activeDays: 1,
		});
		// 反例：加载中、报错或仅聊天快照绝不伪造学习统计零值。
		assert.equal(deriveHomeStats(dashboard, { status: "loading" }), null);
		assert.equal(deriveHomeStats(dashboard, { status: "error", message: "boom" }), null);
		assert.deepEqual(deriveHomeStats(dashboard, { status: "ready", snapshot: makeSnapshot() }), {
			...{ correctedToday: 0, masteredWeek: 0, due: 0, masteredToday: 0, delayedCorrect: 0, delayedTotal: 0 },
			activeDays: 1,
		});
	});

	it("detects when an exam snapshot still needs course scoping", () => {
		const examCourse = { id: "exam", title: "线代期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 };
		const otherCourse = { id: "other", title: "概率", goal: "", examDate: "2027-02-01", minutes: 30, createdAt: 2 };
		const globalSnapshot = makeSnapshot({ date: "2026-12-27", courses: [examCourse, otherCourse] });
		const activeExam = selectActiveExam(globalSnapshot, Date.parse("2026-12-27T00:00:00.000Z"));
		assert.ok(activeExam);
		assert.equal(activeExam.course.id, "exam");
		assert.equal(snapshotNeedsExamScope(globalSnapshot, activeExam), true);
		assert.equal(snapshotNeedsExamScope(makeSnapshot({ courses: [otherCourse, examCourse] }), activeExam), true);
		// 仅剩一门可见考试课但全局快照包含隐藏归档历史时，也必须按考试课程重新拉取。
		const singleWithArchived = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [examCourse],
			hasArchivedHistory: true,
		});
		assert.equal(snapshotNeedsExamScope(singleWithArchived, activeExam), true);
		assert.equal(snapshotNeedsExamScope(singleWithArchived, null), false, "非考试态保留含归档历史的全局统计");
		// 反例：无归档历史（缺省或 false）、已按考试课程返回或非考试态不再触发额外拉取。
		assert.equal(snapshotNeedsExamScope(makeHomeSnapshot({ date: "2026-12-27", courses: [examCourse] }), activeExam), false);
		assert.equal(snapshotNeedsExamScope(makeHomeSnapshot({ date: "2026-12-27", courses: [examCourse], hasArchivedHistory: false }), activeExam), false);
		assert.equal(snapshotNeedsExamScope(makeSnapshot({ date: "2026-12-27", courses: [examCourse] }), activeExam), false);
		assert.equal(snapshotNeedsExamScope(globalSnapshot, null), false);
		assert.equal(snapshotNeedsExamScope(makeSnapshot({ courses: [otherCourse] }), activeExam), true);

		// 按 courseId 拉取后的范围完整性校验：拒绝仍带归档历史、跨课、多课或无有效考试课的异常响应。
		const validScoped = makeHomeSnapshot({ date: "2026-12-27", courses: [examCourse] });
		assert.equal(isScopedExamSnapshotValid(validScoped, "exam"), true);
		assert.equal(isScopedExamSnapshotValid({ ...validScoped, hasArchivedHistory: false }, "exam"), true);
		assert.equal(isScopedExamSnapshotValid(singleWithArchived, "exam"), false);
		assert.equal(isScopedExamSnapshotValid(makeHomeSnapshot({ date: "2026-12-27", courses: [examCourse, otherCourse] }), "exam"), false);
		assert.equal(isScopedExamSnapshotValid(makeHomeSnapshot({ date: "2026-12-27", courses: [otherCourse] }), "exam"), false);
		assert.equal(isScopedExamSnapshotValid(makeHomeSnapshot({ date: "2026-12-27", courses: [] }), "exam"), false);
		assert.equal(
			isScopedExamSnapshotValid(
				makeHomeSnapshot({
					date: "2026-12-27",
					courses: [{ id: "exam", title: "已取消考试日期", goal: "", minutes: 30, createdAt: 1 }],
				}),
				"exam",
			),
			false,
		);
	});

	it("validates slim home snapshots and normalizes legacy full snapshots without fabricating question banks", () => {
		const slim = makeHomeSnapshot({ openErrorsByCourse: { c1: 2 } });
		assert.equal(isHomeLearningSnapshot(slim), true);
		const parsed = parseHomeLearningSnapshot(slim);
		assert.deepEqual(parsed, slim);
		assert.equal(parsed !== null && "hasArchivedHistory" in parsed, false, "缺省时不补写 hasArchivedHistory 字段");
		assert.equal(parsed !== null && "questions" in parsed, false);
		assert.equal(parsed !== null && "mistakes" in parsed, false);

		// 透传 hasArchivedHistory（true / false）并剥离未知多余字段，同时拒绝非布尔脏值。
		const slimArchived = makeHomeSnapshot({ openErrorsByCourse: { c1: 2 }, hasArchivedHistory: true });
		assert.equal(isHomeLearningSnapshot(slimArchived), true);
		const parsedArchived = parseHomeLearningSnapshot({ ...slimArchived, extraIgnored: "noise" });
		assert.deepEqual(parsedArchived, slimArchived);
		assert.equal(parsedArchived?.hasArchivedHistory, true);
		assert.equal(parsedArchived !== null && "extraIgnored" in parsedArchived, false);

		const slimNotArchived = makeHomeSnapshot({ openErrorsByCourse: { c1: 2 }, hasArchivedHistory: false });
		assert.equal(isHomeLearningSnapshot(slimNotArchived), true);
		assert.deepEqual(parseHomeLearningSnapshot(slimNotArchived), slimNotArchived);

		for (const badFlag of ["true", 1, null, {}]) {
			assert.equal(isHomeLearningSnapshot({ ...slim, hasArchivedHistory: badFlag }), false);
			assert.equal(parseHomeLearningSnapshot({ ...slim, hasArchivedHistory: badFlag }), null);
		}

		// 反例：缺映射、映射为数组/空值/非数字/负数、旧坏统计字段均拒绝。
		assert.equal(isHomeLearningSnapshot({ ...slim, openErrorsByCourse: undefined }), false);
		assert.equal(isHomeLearningSnapshot({ ...slim, openErrorsByCourse: [] }), false);
		assert.equal(isHomeLearningSnapshot({ ...slim, openErrorsByCourse: null }), false);
		assert.equal(isHomeLearningSnapshot({ ...slim, openErrorsByCourse: { c1: "2" } }), false);
		assert.equal(isHomeLearningSnapshot({ ...slim, openErrorsByCourse: { c1: -1 } }), false);
		const missingDelayed = { ...slim.stats } as Record<string, unknown>;
		delete missingDelayed.delayedCorrect;
		assert.equal(parseHomeLearningSnapshot({ ...slim, stats: missingDelayed }), null);
		assert.equal(parseHomeLearningSnapshot({ ...slim, openErrorsByCourse: { c1: "bad" } }), null);

		// 旧版全量响应：按知识点所属课程推导未解错题数，丢弃题库/历史，不伪造完整题库。
		const examCourse = { id: "exam", title: "线代期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 };
		const otherCourse = { id: "other", title: "概率期末", goal: "", examDate: "2027-02-01", minutes: 30, createdAt: 2 };
		const legacy = makeSnapshot({
			courses: [examCourse, otherCourse],
			topics: [
				{ id: "e1", courseId: "exam", title: "特征值", stage: "guided", attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] },
				{ id: "o1", courseId: "other", title: "条件概率", stage: "guided", attempts: 1, independentCorrect: 0, activeErrors: 2, reason: "", prerequisites: [] },
			],
			mistakes: [
				makeMistake("e1", "q-e1"),
				makeMistake("o1", "q-o1"),
				{ ...makeMistake("o1", "q-o2"), resolvedAt: 123 },
			],
		});
		assert.equal(isLearningSnapshot(legacy), true);
		const normalized = parseHomeLearningSnapshot(legacy);
		assert.ok(normalized);
		assert.deepEqual(normalized.openErrorsByCourse, { exam: 1, other: 1 });
		assert.equal("questions" in normalized, false);
		assert.equal("mistakes" in normalized, false);
		const legacyBadStats = { ...legacy, stats: missingDelayed };
		assert.equal(isLearningSnapshot(legacyBadStats), false);
		assert.equal(parseHomeLearningSnapshot(legacyBadStats), null);
		assert.equal(parseHomeLearningSnapshot({ courses: [] }), null);
	});

	it("validates snapshot/dashboard payloads, URL builders, model entry, and speech detection", () => {
		assert.equal(isLearningSnapshot(makeSnapshot()), true);
		assert.equal(isLearningSnapshot({ courses: [] }), false);
		assert.equal(isLearningSnapshot(null), false);
		const missingDelayed = { ...makeSnapshot().stats } as Record<string, unknown>;
		delete missingDelayed.delayedCorrect;
		assert.equal(isLearningSnapshot({ ...makeSnapshot(), stats: missingDelayed }), false, "missing delayed stats must be rejected");
		const missingDelayedTotal = { ...makeSnapshot().stats } as Record<string, unknown>;
		delete missingDelayedTotal.delayedTotal;
		assert.equal(isLearningSnapshot({ ...makeSnapshot(), stats: missingDelayedTotal }), false);

		assert.ok(parseDashboardRefreshPayload({ dashboard: emptyDashboard(), profileName: "小明" }));
		assert.equal(parseDashboardRefreshPayload({ dashboard: null }), null);

		assert.equal(buildLearningApiUrl(), "/api/huoran/learning?view=home", "home always requests the slim view");
		assert.equal(buildLearningApiUrl("   ", 0, " "), "/api/huoran/learning?view=home", "blank/zero filters are omitted but view stays");
		assert.equal(buildLearningApiUrl("Asia/Shanghai", 45), "/api/huoran/learning?view=home&timeZone=Asia%2FShanghai&minutes=45");
		assert.equal(buildLearningApiUrl("Asia/Shanghai", 45, "course_1"), "/api/huoran/learning?view=home&timeZone=Asia%2FShanghai&minutes=45&courseId=course_1");
		assert.equal(buildDashboardApiUrl("Asia/Shanghai"), "/api/huoran/dashboard?timeZone=Asia%2FShanghai");
		assert.equal(reviewTopicHref("topic/a b"), "/review?topic=topic%2Fa%20b");
		assert.equal(
			reviewTopicHref("topic/a b", { questionId: "q/2 题", minutes: 25, courseId: "course 1" }),
			"/review?topic=topic%2Fa%20b&question=q%2F2%20%E9%A2%98&minutes=25&course=course%201",
		);
		assert.equal(examSimulationHref("course 1"), "/review?mode=exam&course=course%201");
		assert.equal(
			examSimulationHref("course 1", 25),
			"/review?mode=exam&course=course%201&minutes=25",
		);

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
			// 简化重复品牌、说明与快捷键话术。
			assert.doesNotMatch(main?.textContent ?? "", /本地学习工作台|Enter 开始|Shift\+Enter/);

			// 首次示例提问按当前题型展示 3 条，均来自所属池，且不重复免密钥示范课题。
			const suggestions = [...document.querySelectorAll('[data-testid="home-suggestion"]')];
			assert.equal(suggestions.length, 3);
			assert.ok(
				suggestions.every((el) => STARTER_SUGGESTIONS.teach.includes(el.textContent?.trim() ?? "")),
				"teach starter suggestions come from the teach pool",
			);
			assert.ok(
				suggestions.every((el) => !(el.textContent ?? "").includes("瞬时速度") && el.textContent?.trim() !== DEMO_LESSON_TITLE),
				"fixed starter questions must not repeat the demo lesson",
			);

			// 问答 / 刷题模式切换与拖图/拍照、我的资料、免费示范课与试题入口。
			assert.ok(document.querySelector('[data-testid="home-composer-input"]'));
			assert.equal(document.querySelector('[data-testid="home-materials-link"]')?.getAttribute("href"), "/materials");
			// 输入框底部工具条按自身容器宽度收敛为图标：窄容器隐藏文字但保留图标、可访问名称与悬停提示，主按钮右对齐。
			const submit = document.querySelector('[data-testid="home-composer-submit"]');
			const toolbar = submit?.parentElement;
			assert.ok(toolbar?.className.includes("@container"), "composer toolbar adapts to its own width");
			assert.ok(toolbar?.className.includes("flex-nowrap"), "composer tools stay in one row on phones");
			assert.ok(submit?.className.includes("ml-auto") && submit?.className.includes("shrink-0"), "primary action stays right-aligned");
			assert.ok(submit?.className.includes("min-h-11") && submit?.className.includes("min-w-11"), "compact submit keeps a 44px touch target");
			assert.equal(submit?.getAttribute("aria-label"), "开始问答");
			assert.equal(submit?.getAttribute("title"), "开始问答");
			assert.ok(submit?.querySelector("span")?.className.includes("hidden @xl:inline"));
			const tools = toolbar?.firstElementChild as HTMLElement | null;
			assert.ok(tools?.className.includes("min-w-0") && tools?.className.includes("flex-1"));
			const imageButton = [...document.querySelectorAll('button')].find((el) => el.getAttribute("aria-label") === "拖图或拍照上传题目");
			assert.ok(imageButton?.getAttribute("title") === "拖图或拍照上传题目");
			assert.ok(imageButton?.className.includes("min-h-11") && imageButton?.className.includes("min-w-11"));
			assert.ok(imageButton?.querySelector("span")?.className.includes("hidden @xl:inline"));
			const materialsLink = document.querySelector('[data-testid="home-materials-link"]');
			assert.equal(materialsLink?.getAttribute("aria-label"), "我的资料");
			assert.equal(materialsLink?.getAttribute("title"), "我的资料");
			assert.ok(materialsLink?.className.includes("min-h-11") && materialsLink?.className.includes("min-w-11"));
			assert.ok(materialsLink?.querySelector("span")?.className.includes("hidden @xl:inline"));
			// 首页本地选择单份文档/视频的入口与可访问名称。
			const materialInput = document.querySelector('[data-testid="home-material-input"]') as HTMLInputElement | null;
			assert.ok(materialInput);
			const materialAccept = materialInput.getAttribute("accept") ?? "";
			for (const ext of [".pdf", ".docx", ".pptx", ".md", ".txt", ".srt", ".vtt", ".mp4", ".mov", ".webm", ".mkv"]) {
				assert.ok(materialAccept.includes(ext), `首页资料选择 accept 应包含 ${ext}`);
			}
			assert.equal(materialInput.hasAttribute("multiple"), false, "首页一次只选择导入一份资料");
			const materialPick = document.querySelector('[data-testid="home-material-pick"]') as HTMLButtonElement | null;
			assert.ok(materialPick);
			assert.equal(materialPick.getAttribute("aria-label"), "导入一份文档或视频");
			assert.ok(materialPick.className.includes("min-h-11") && materialPick.className.includes("min-w-11"));
			assert.ok(materialPick.querySelector("span")?.className.includes("hidden @xl:inline"));
			const mainHtml = document.querySelector("main")?.innerHTML ?? "";
			const composerIndex = mainHtml.indexOf('data-testid="home-composer-input"');
			const demoIndex = mainHtml.indexOf('data-testid="home-demo-strip"');
			const suggestionIndex = mainHtml.indexOf('data-testid="home-suggestion"');
			assert.ok(composerIndex >= 0 && composerIndex < demoIndex && demoIndex < suggestionIndex, "keyless demo is elevated above starter questions");
			const demoLesson = document.querySelector('[data-testid="home-demo-lesson"]');
			const demoPractice = document.querySelector('[data-testid="home-demo-practice"]');
			assert.equal(demoLesson?.getAttribute("href"), "/demo");
			assert.equal(demoPractice?.getAttribute("href"), "/demo?step=practice");
			// 新用户示范课：真实课程标题、主行动明确（主按钮 vs 次级 ghost），不再重复说明。
			const demoText = document.querySelector('[data-testid="home-demo-strip"]')?.textContent ?? "";
			assert.ok(demoText.includes(DEMO_LESSON_TITLE), "demo strip title matches the actual lesson");
			assert.match(demoText, /开始示范课/);
			assert.match(demoText, /直接做题/);
			assert.match(demoLesson?.className ?? "", /bg-primary/);
			assert.doesNotMatch(demoText, /先看一节示范课|无需密钥，可直接看讲解或试做示范题|体验试题/);
			assert.equal(document.querySelector('[data-testid="home-stats-section"]'), null, "first state never renders empty stats card");

			// smoke 强依赖节点：home-model-status span:last-child、setup-cta-keys、home-rhythm-summary。
			const statusLabel = document.querySelector('[data-testid="home-model-status"] span:last-child');
			assert.equal(statusLabel?.textContent?.trim(), "未配置密钥");
			const setupKeysButtons = document.querySelectorAll('[data-testid="setup-cta-keys"]');
			assert.equal(setupKeysButtons.length, 1, "model setup entry must converge into a single clickable button");
			assert.equal(document.querySelectorAll('[data-testid="home-onboarding"]').length, 0, "no duplicate onboarding card");
			assert.equal(document.querySelectorAll('[data-testid="home-onboarding-setup"]').length, 0, "no duplicate onboarding setup CTA");

			// 空态去掉空白卡片与“暂无/尚无”占位，保留 smoke 依赖且含中文字形的 home-rhythm-summary。
			assert.doesNotMatch(document.body.textContent ?? "", /还没有学习记录|暂无已记录的卡点|暂无|尚无/);
			const summary = document.querySelector('[data-testid="home-rhythm-summary"]');
			assert.match(summary?.textContent ?? "", /保存在当前学习空间/);
			assert.match(summary?.textContent ?? "", /云模型.*发送的内容.*模型服务/);
			assert.doesNotMatch(summary?.textContent ?? "", /只保存在本机/);
			assert.match(summary?.className ?? "", /font-ui/);
			assert.doesNotMatch(main?.textContent ?? "", /学习次数|已记录强项|待攻克卡点|窗口内/);

			// 语音不可用时不展示语音按钮。
			assert.equal(document.querySelector('[data-testid="home-voice-button"]'), null);
		});
	});

	it("composer toolbar: container-based compact mode keeps all tools, 44px targets and accessible names across home states, modes and attachments", async () => {
		const assertToolbarContract = (
			document: Document,
			mode: "first" | "returning" | "exam",
			submitLabel: string,
			toolCount: number,
		) => {
			assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), mode);
			const submit = document.querySelector('[data-testid="home-composer-submit"]') as HTMLButtonElement | null;
			assert.ok(submit, `${mode}: submit remains present`);
			const toolbar = submit.parentElement;
			assert.ok(toolbar, `${mode}: submit stays inside the composer toolbar`);
			assert.ok(toolbar.className.includes("@container"), "toolbar adapts to its actual width, including a narrow desktop with sidebar");
			assert.ok(toolbar.className.includes("flex-nowrap"), "controls stay in one row without overlapping");
			assert.ok(submit.className.includes("ml-auto") && submit.className.includes("shrink-0"));
			assert.ok(submit.className.includes("min-h-11") && submit.className.includes("min-w-11"), "compact submit keeps a 44px touch target");
			assert.ok(submit.className.includes("@xl:px-4"), "full label spacing returns only when the container is wide");
			assert.equal(submit.getAttribute("aria-label"), submitLabel);
			assert.equal(submit.getAttribute("title"), submitLabel);
			const submitText = submit.querySelector("span");
			assert.equal(submitText?.textContent?.trim(), submitLabel, "submit label remains in DOM for wide containers");
			assert.ok(submitText?.className.includes("hidden @xl:inline"));
			assert.ok(submit.querySelector("svg"), "compact submit keeps the existing direction icon");
			const tools = toolbar.firstElementChild as HTMLElement | null;
			assert.ok(tools);
			assert.ok(tools.className.includes("min-w-0") && tools.className.includes("flex-1"));
			const controls = [...tools.querySelectorAll("button, a")];
			assert.equal(controls.length, toolCount, `${mode}: every tool remains available`);
			for (const control of controls) {
				assert.ok(control.getAttribute("aria-label"), "icon-only tools keep accessible names");
				assert.ok(control.getAttribute("title"), "icon-only tools keep titles");
				assert.ok(!control.className.includes("hidden"), "function controls are never hidden");
				assert.ok(control.className.includes("min-h-11") && control.className.includes("min-w-11"), "touch targets stay 44px");
				const label = control.querySelector("span");
				assert.ok(label?.textContent?.trim(), "tool label remains in DOM for wide containers");
				assert.ok(label?.className.includes("hidden @xl:inline"));
			}
		};

		// 新用户态：320 宽、联网语音（最长标签）+ 已附加图片 + 三种模式。
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, viewportWidth: 320, nativeSpeech: true },
			async ({ document, window, flush }) => {
				assertToolbarContract(document, "first", "开始问答", 4);
				const image = new File([new Uint8Array([137, 80, 78, 71])], "第一题.png", { type: "image/png" });
				await dropHomeFiles(window, document, [image]);
				await flush();
				assert.ok(document.querySelector('[data-testid="home-composer-images"] img'), "attached image remains visible");
				assertToolbarContract(document, "first", "开始问答", 4);
				for (const [label, submitLabel] of [["系统课", "开始学习"], ["刷题", "开始刷题"], ["问答", "开始问答"]] as const) {
					const option = [...document.querySelectorAll('[role="radio"]')].find((el) => el.textContent?.trim() === label) as HTMLButtonElement | undefined;
					assert.ok(option, `${label} mode option exists`);
					await act(async () => { option.click(); });
					assertToolbarContract(document, "first", submitLabel, 4);
				}
			},
		);

		// 继续学习态：覆盖 320/360/390/412/768，以及 864 桌面临界宽度与侧边栏展开后的可用宽度。
		for (const viewportWidth of [320, 360, 390, 412, 768, 864, 1024]) {
			await withMountedHome(
				{ dashboard: activeDashboard(), catalog: readyCatalog(), initialConfigured: true, viewportWidth, nativeSpeech: true },
				async ({ document }) => {
					assert.equal(
						document.querySelector('[data-testid="sidebar-toggle"]')?.getAttribute("aria-hidden"),
						String(viewportWidth >= 864),
						`${viewportWidth}: desktop threshold toggles the inline sidebar state used for width squeeze coverage`,
					);
					assertToolbarContract(document, "returning", "开始问答", 4);
				},
			);
		}

		// 备考态：带语音入口与提交按钮，窄宽同样不丢功能。
		const examSnapshot = makeSnapshot({
			date: "2026-12-27",
			courses: [{ id: "exam-toolbar", title: "线代期末", goal: "", examDate: "2099-01-05", minutes: 30, createdAt: 1 }],
			topics: [{ id: "t1", courseId: "exam-toolbar", title: "特征值", stage: "guided", attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] }],
			stats: { masteredToday: 0, masteredWeek: 0, correctedToday: 0, due: 0, openErrors: 0, delayedCorrect: 0, delayedTotal: 0 },
		});
		for (const viewportWidth of [320, 768]) {
			await withMountedHome(
				{
					dashboard: emptyDashboard(),
					catalog: readyCatalog(),
					initialConfigured: true,
					viewportWidth,
					nativeSpeech: true,
					learningResponse: async () => Response.json(examSnapshot),
				},
				async ({ document, flush }) => {
					await flush();
					assertToolbarContract(document, "exam", "开始问答", 4);
				},
			);
		}
	});

	it("header keeps brand, sidebar, 44px controls, and compact connected status on 320px with a long custom model name", async () => {
		const longName = "超长自定义模型名称 · Custom Ultra Long Model 2026 Edition With Extra Tokens";
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: customModelCatalog(longName),
				initialConfigured: true,
				viewportWidth: 320,
			},
			async ({ document, flush }) => {
				const header = document.querySelector("header");
				assert.ok(header);
				const headerRow = header.firstElementChild as HTMLElement | null;
				assert.ok(headerRow);
				assert.ok(headerRow.className.includes("h-13"), "header height stays stable across states");
				assert.ok(headerRow.className.includes("gap-2") && headerRow.className.includes("sm:gap-3"));

				const left = headerRow.firstElementChild as HTMLElement | null;
				assert.ok(left?.className.includes("min-w-0") && left?.className.includes("flex-1"));
				const brand = [...(left?.querySelectorAll("span") ?? [])].find((el) => el.textContent?.trim() === "豁然");
				assert.ok(brand, "brand stays present in the header");
				assert.ok(brand.className.includes("shrink-0") && brand.className.includes("whitespace-nowrap"));
				assert.ok(!brand.className.includes("truncate"), "brand must never be squeezed or truncated by model status");

				const sidebarButton = document.querySelector('[data-testid="sidebar-toggle"]');
				assert.ok(sidebarButton);
				assert.equal(sidebarButton.getAttribute("aria-label"), "打开侧栏");
				assert.ok(sidebarButton.className.includes("size-11"), "sidebar toggle meets 44px overlay touch target");

				const theme = document.querySelector('[data-testid="huoran-theme-toggle"]');
				assert.ok(theme, "theme entry remains available on phones");
				assert.ok(theme.className.includes("[&_button]:size-11"), "compact theme buttons expand to 44px in overlay mode");
				assert.ok(theme.className.includes("max-sm:gap-0"));
				const themeButtons = [...theme.querySelectorAll("button")];
				assert.equal(themeButtons.length, 2);
				assert.equal(themeButtons.filter((button) => button.hasAttribute("disabled")).length, 0);

				const modelEntry = document.querySelector('[data-testid="home-model-status"]') as HTMLElement | null;
				const modelButton = modelEntry?.querySelector("button") as HTMLButtonElement | null;
				assert.ok(modelButton);
				assert.equal(modelButton.getAttribute("aria-label"), `已连接：${longName}`);
				assert.equal(modelButton.getAttribute("title"), `已连接：${longName}`);
				assert.ok(modelButton.className.includes("min-h-11"), "model entry keeps 44px height");
				const statusSpans = [...modelButton.querySelectorAll("span")];
				const mobileLabel = statusSpans.find((span) => span.textContent?.trim() === "已连接");
				assert.ok(mobileLabel?.className.includes("sm:hidden"));
				const desktopLabel = statusSpans.find((span) => span.textContent?.trim() === longName);
				assert.ok(desktopLabel?.className.includes("hidden"));
				assert.ok(desktopLabel?.className.includes("sm:inline"));
				assert.ok(desktopLabel?.className.includes("truncate") && desktopLabel?.className.includes("max-w-[200px]"));
				assert.equal(modelEntry?.querySelector("span:last-child")?.textContent?.trim(), longName, "desktop smoke selector still resolves to the actual model name");
				assert.equal(document.querySelectorAll('[data-testid="home-model-status"]').length, 1);

				await act(async () => {
					modelButton.click();
				});
				await flush();
				assert.ok(document.querySelector('[data-testid="setup-dialog"]'), "model entry remains clickable on phones");
			},
		);
	});

	it("header preserves unconnected setup-cta hooks and labels at 320px", async () => {
		await withMountedHome(
			{dashboard: emptyDashboard(), catalog: zeroKeysCatalog(), viewportWidth: 320},
			async ({ document }) => {
				const button = document.querySelector('[data-testid="setup-cta-keys"]');
				assert.ok(button);
				assert.equal(document.querySelectorAll('[data-testid="setup-cta-keys"]').length, 1);
				assert.equal(document.querySelector('[data-testid="setup-cta"]'), null);
				assert.equal(document.querySelector('[data-testid="home-model-status"] span:last-child')?.textContent?.trim(), "未配置密钥");
				assert.equal(button.getAttribute("aria-label"), "未配置密钥");
				assert.equal(button.getAttribute("title"), "未配置密钥");
				assert.ok(button.className.includes("min-h-11"));
				assert.ok(document.querySelector('[data-testid="sidebar-toggle"]'));
				assert.ok(document.querySelector('[data-testid="huoran-theme-toggle"]'));
				assert.match(document.querySelector("header")?.textContent ?? "", /豁然/);
			},
		);

		await withMountedHome(
			{dashboard: emptyDashboard(), initialConfigured: false, catalog: keyWithoutStrongCatalog(), viewportWidth: 320},
			async ({ document }) => {
				const buttons = document.querySelectorAll('[data-testid="setup-cta"]');
				assert.equal(buttons.length, 1);
				const button = buttons[0]!;
				assert.equal(document.querySelectorAll('[data-testid="setup-cta-keys"]').length, 0);
				assert.equal(document.querySelector('[data-testid="home-model-status"] span:last-child')?.textContent?.trim(), "选择模型");
				assert.equal(button.getAttribute("aria-label"), "选择模型");
				assert.equal(button.getAttribute("title"), "选择模型");
				assert.ok(button.className.includes("min-h-11"));
			},
		);
	});

	it("first-time state: preserves draft input when submitting without API keys and opens setup dialog", async () => {
		await withMountedHome({ dashboard: emptyDashboard(), catalog: zeroKeysCatalog() }, async ({ document, flush }) => {
			const textarea = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
			const submit = document.querySelector('[data-testid="home-composer-submit"]') as HTMLButtonElement;
			assert.ok(textarea && submit);

			const suggestion = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement | undefined;
			assert.ok(suggestion, "suggestion starter button exists");
			const suggestionText = suggestion.textContent?.trim() ?? "";
			assert.ok(STARTER_SUGGESTIONS.teach.includes(suggestionText));
			await act(async () => {
				suggestion.click();
			});
			assert.equal(textarea.value, suggestionText);
			assert.equal(submit.disabled, false);

			await act(async () => {
				submit.click();
			});
			await flush();

			assert.equal(textarea.value, suggestionText, "draft must stay intact before connecting model");
			assert.ok(document.querySelector('[data-testid="home-draft-notice"]'));
			assert.ok(document.querySelector('[data-testid="setup-dialog"]'), "setup dialog opens after preserving draft");
		});
	});

	it("first-time state: drops supported documents or videos on the homepage without keys and preserves the draft", async () => {
		let uploadIndex = 0;
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: zeroKeysCatalog(),
				initialConfigured: false,
				nativeSpeech: false,
				materialUploadResponse: (file) => {
					assert.ok(file);
					uploadIndex += 1;
					return Response.json({
						material: {
							id: `mat_home_${uploadIndex}`,
							title: file.name.replace(/\.[^.]+$/, ""),
							sections: [],
							size: file.size,
						},
					});
				},
			},
			async ({ document, window, flush, materialUploads, fetchedUrls, chatCreationBodies }) => {
				const suggestion = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => { suggestion.click(); });
				const textarea = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = textarea.value;
				assert.ok(draft.length > 0);

				const cases = [
					["线性代数讲义.pdf", "application/pdf"],
					["课程笔记.md", "text/markdown"],
					["课堂字幕.srt", "text/plain"],
					["录屏讲解.mp4", "video/mp4"],
				] as const;
				for (let i = 0; i < cases.length; i += 1) {
					const [name, type] = cases[i]!;
					await dropHomeFiles(window, document, [new File(["synthetic material bytes"], name, { type })]);
					await flush();
					assert.equal(materialUploads.at(-1)?.name, name);
					const notice = document.querySelector('[data-testid="home-material-notice"]');
					assert.ok(notice, `${name} import success notice renders`);
					assert.match(notice.textContent ?? "", /未加入当前提问/);
					assert.match(notice.textContent ?? "", /当前输入仍保留/);
					assert.doesNotMatch(notice.textContent ?? "", /已发送|已绑定|已关联/);
					const link = document.querySelector('[data-testid="home-material-read-link"]');
					assert.equal(link?.getAttribute("href"), `/materials?id=mat_home_${i + 1}`);
					assert.equal(link?.textContent?.trim(), "阅读");
					assert.equal(textarea.value, draft, "draft stays intact after importing material");
					assert.equal(document.querySelector('[data-testid="home-composer-images"]'), null);
					assert.equal(document.querySelector('[data-testid="home-material-importing"]'), null);
				}
				assert.equal(materialUploads.length, cases.length);
				assert.equal(chatCreationBodies.length, 0, "importing material must not create a chat");
				assert.equal(fetchedUrls.some((url) => url === "/api/chats"), false);
				assert.equal(document.querySelector('[data-testid="setup-dialog"]'), null, "importing works without API keys");
			},
		);
	});

	it("first-time state: local material picker selects one document or video and preserves the draft", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: zeroKeysCatalog(), initialConfigured: false },
			async ({ document, window, flush, materialUploads }) => {
				const suggestion = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => { suggestion.click(); });
				const textarea = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = textarea.value;
				const input = document.querySelector('[data-testid="home-material-input"]') as HTMLInputElement;
				const pick = document.querySelector('[data-testid="home-material-pick"]') as HTMLButtonElement;
				let pickerOpened = 0;
				input.click = () => { pickerOpened += 1; };
				await act(async () => { pick.click(); });
				assert.equal(pickerOpened, 1, "toolbar button opens the local file picker");

				const file = new File(["# 复习笔记"], "复习笔记.md", { type: "text/markdown" });
				await chooseHomeMaterialFile(window, document, [file]);
				await flush();
				assert.deepEqual(materialUploads.map((item) => item.name), ["复习笔记.md"]);
				assert.equal(
					document.querySelector('[data-testid="home-material-read-link"]')?.getAttribute("href"),
					"/materials?id=mat_home_1",
				);
				assert.equal(textarea.value, draft);
				assert.equal(input.value, "", "选择后立即清空 input，便于再次选择同名文件");
			},
		);
	});

	it("first-time state: reports multiple, mixed, unsupported and oversized material files without partial writes", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: zeroKeysCatalog(), initialConfigured: false },
			async ({ document, window, flush, materialUploads }) => {
				const suggestion = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => { suggestion.click(); });
				const textarea = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = textarea.value;
				const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? "";

				await dropHomeFiles(window, document, [
					new File(["a"], "a.pdf", { type: "application/pdf" }),
					new File(["b"], "b.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
				]);
				await flush();
				assert.equal(materialUploads.length, 0);
				assert.match(alertText(), /一次只能导入一份文档或视频/);
				assert.match(alertText(), /未导入任何文件/);
				assert.equal(textarea.value, draft);

				await dropHomeFiles(window, document, [
					new File(["pdf"], "mixed.pdf", { type: "application/pdf" }),
					new File(["png"], "mixed.png", { type: "image/png" }),
				]);
				await flush();
				assert.equal(materialUploads.length, 0);
				assert.equal(document.querySelector('[data-testid="home-composer-images"]'), null);
				assert.match(alertText(), /请分开操作/);
				assert.match(alertText(), /未添加或导入任何文件/);
				assert.equal(textarea.value, draft);

				await dropHomeFiles(window, document, [
					new File(["pdf"], "valid.pdf", { type: "application/pdf" }),
					new File(["bin"], "bad.exe", { type: "application/octet-stream" }),
				]);
				await flush();
				assert.equal(materialUploads.length, 0);
				assert.match(alertText(), /暂不支持 bad\.exe/);
				assert.match(alertText(), /未添加或导入任何文件/);
				assert.equal(textarea.value, draft);

				await dropHomeFiles(window, document, [
					new File(["svg"], "图.svg", { type: "image/svg+xml" }),
				]);
				await flush();
				assert.equal(materialUploads.length, 0);
				assert.match(alertText(), /暂不支持 图\.svg/);

				const huge = new File(["x"], "过大资料.pdf", { type: "application/pdf" });
				Object.defineProperty(huge, "size", { configurable: true, value: 25 * 1024 * 1024 + 1 });
				await dropHomeFiles(window, document, [huge]);
				await flush();
				assert.equal(materialUploads.length, 0);
				assert.match(alertText(), /文件过大，最大 25 MiB/);
				assert.match(alertText(), /过大资料\.pdf/);
				assert.equal(textarea.value, draft);
				assert.equal(document.querySelector('[data-testid="home-material-notice"]'), null);
			},
		);
	});

	it("first-time state: guards duplicate in-flight imports, shows server errors, and never blindly retries network failures", async () => {
		let resolvePending!: (response: Response) => void;
		let mode: "pending" | "server-error" | "network";
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: zeroKeysCatalog(),
				initialConfigured: false,
				materialUploadResponse: (file) => {
					if (mode === "pending") return new Promise<Response>((resolve) => { resolvePending = resolve; });
					if (mode === "server-error") {
						return Response.json({ error: "文件已损坏，无法解析。" }, { status: 422 });
					}
					throw new TypeError("Failed to fetch");
				},
			},
			async ({ document, window, flush, materialUploads }) => {
				const suggestion = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => { suggestion.click(); });
				const textarea = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = textarea.value;
				const pick = document.querySelector('[data-testid="home-material-pick"]') as HTMLButtonElement;

				mode = "pending";
				await dropHomeFiles(window, document, [new File(["notes"], "课堂笔记.md", { type: "text/markdown" })]);
				await flush();
				assert.equal(materialUploads.length, 1);
				assert.ok(document.querySelector('[data-testid="home-material-importing"]'));
				assert.equal(pick.disabled, true);
				await dropHomeFiles(window, document, [new File(["second"], "另一份.pdf", { type: "application/pdf" })]);
				await flush();
				assert.equal(materialUploads.length, 1, "an in-flight import must not start a duplicate upload");
				assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /正在导入上一份资料/);
				assert.equal(textarea.value, draft);
				await act(async () => {
					resolvePending(Response.json({
						material: { id: "mat_home_pending", title: "课堂笔记", sections: [], size: 5 },
					}));
				});
				await flush();
				assert.equal(
					document.querySelector('[data-testid="home-material-read-link"]')?.getAttribute("href"),
					"/materials?id=mat_home_pending",
				);
				assert.equal(document.querySelector('[data-testid="home-material-importing"]'), null);
				assert.equal(pick.disabled, false);
				assert.equal(document.querySelector('[role="alert"]'), null);
				assert.equal(textarea.value, draft);

				mode = "server-error";
				await dropHomeFiles(window, document, [new File(["bad"], "损坏.pptx", { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" })]);
				await flush();
				assert.equal(materialUploads.length, 2);
				assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /文件已损坏，无法解析/);
				assert.equal(document.querySelector('[data-testid="home-material-notice"]'), null);
				assert.equal(textarea.value, draft);

				mode = "network";
				await dropHomeFiles(window, document, [new File(["offline"], "离线资料.pdf", { type: "application/pdf" })]);
				await flush();
				assert.equal(materialUploads.length, 3);
				const networkAlert = document.querySelector('[role="alert"]')?.textContent ?? "";
				assert.match(networkAlert, /未确认/);
				assert.match(networkAlert, /网络连接失败/);
				assert.match(networkAlert, /核对/);
				assert.match(networkAlert, /避免重复导入/);
				assert.equal(document.querySelector('[data-testid="home-material-notice"]'), null);
				await flush();
				assert.equal(materialUploads.length, 3, "network failure must not auto-retry or duplicate writes");
				assert.equal(textarea.value, draft);
			},
		);
	});

	it("first-time state: keeps image drag, screenshot paste and local image selection for direct questions", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: false },
			async ({ document, window, flush, materialUploads, fetchedUrls }) => {
				const suggestion = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => { suggestion.click(); });
				const textarea = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = textarea.value;
				const image = (name: string, type = "image/png") =>
					new File([new Uint8Array([137, 80, 78, 71])], name, { type });

				await dropHomeFiles(window, document, [image("第一题.png"), image("第二题.jpg", "image/jpeg")]);
				await flush();
				assert.equal(document.querySelectorAll('[data-testid="home-composer-images"] img').length, 2);
				assert.equal(materialUploads.length, 0);
				assert.equal(textarea.value, draft);

				await act(async () => {
					textarea.dispatchEvent(Object.assign(new window.Event("paste", { bubbles: true, cancelable: true }), {
						clipboardData: { files: [image("截图.png")] },
					}));
				});
				await flush();
				assert.equal(document.querySelectorAll('[data-testid="home-composer-images"] img').length, 3);
				assert.equal(textarea.value, draft);

				const imageInput = document.querySelector('input[accept="image/png,image/jpeg,image/webp,image/gif"]') as HTMLInputElement;
				assert.ok(imageInput);
				Object.defineProperty(imageInput, "files", { configurable: true, value: [image("第四题.png")] });
				await act(async () => {
					imageInput.dispatchEvent(new window.Event("change", { bubbles: true }));
				});
				await flush();
				assert.equal(document.querySelectorAll('[data-testid="home-composer-images"] img').length, 4);

				await dropHomeFiles(window, document, [image("第五题.png")]);
				await flush();
				assert.equal(document.querySelectorAll('[data-testid="home-composer-images"] img').length, 4);
				assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /最多添加 4 张题目图片/);
				assert.equal(textarea.value, draft);
				assert.equal(materialUploads.length, 0);
				assert.equal(fetchedUrls.some((url) => url === "/api/huoran/materials"), false);
			},
		);
	});

	it("first-time suggestions switch pools when toggling teach and practice mode", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: false },
			async ({ document }) => {
				const practice = [...document.querySelectorAll('[role="radio"]')].find(
					(el) => el.textContent?.trim() === "刷题",
				) as HTMLButtonElement | undefined;
				assert.ok(practice);
				await act(async () => {
					practice.click();
				});
				const texts = [...document.querySelectorAll('[data-testid="home-suggestion"]')].map(
					(el) => el.textContent?.trim() ?? "",
				);
				assert.equal(texts.length, 3);
				assert.ok(texts.every((text) => STARTER_SUGGESTIONS.practice.includes(text)));
			},
		);
	});

	it("defaults to 问答 with four compact modes, switches mode-specific suggestions, and keeps the draft", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: false },
			async ({ document }) => {
				const group = document.querySelector('[role="radiogroup"][aria-label="学习方式"]');
				assert.ok(group);
				const options = [...group.querySelectorAll('[role="radio"]')] as HTMLButtonElement[];
				assert.deepEqual(options.map((el) => el.textContent?.trim()), ["问答", "白板讲题", "系统课", "刷题"]);
				assert.deepEqual(options.map((el) => el.getAttribute("aria-checked")), ["true", "false", "false", "false"]);
				assert.ok(
					options.every((el) => el.className.includes("min-h-11") && el.className.includes("whitespace-nowrap")),
					"mode options keep 44px targets and unwrapped labels",
				);
				const suggestions = () =>
					[...document.querySelectorAll('[data-testid="home-suggestion"]')].map(
						(el) => el.textContent?.trim() ?? "",
					);
				assert.ok(suggestions().every((text) => STARTER_SUGGESTIONS.teach.includes(text)));
				assert.equal(document.querySelector('[data-testid="home-composer-submit"]')?.textContent?.trim(), "开始问答");

				const first = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => {
					first.click();
				});
				const input = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = input.value;
				assert.ok(draft.length > 0);

				await act(async () => {
					options[1]!.click();
				});
				assert.deepEqual(options.map((el) => el.getAttribute("aria-checked")), ["false", "true", "false", "false"]);
				assert.equal(input.value, draft);
				assert.equal(document.querySelector('[data-testid="home-composer-submit"]')?.textContent?.trim(), "开始白板讲题");
				assert.ok(document.querySelector('[data-testid="home-whiteboard-camera"]'));
				assert.equal(document.querySelector('[data-testid="question-camera"]'), null, "camera never opens on mode selection");
				await act(async () => { options[2]!.click(); });
				assert.deepEqual(options.map((el) => el.getAttribute("aria-checked")), ["false", "false", "true", "false"]);
				assert.equal(input.value, draft);
				assert.equal(document.querySelector('[data-testid="home-composer-submit"]')?.textContent?.trim(), "开始学习");
				assert.ok(suggestions().every((text) => STARTER_SUGGESTIONS.course.includes(text)));

				await act(async () => {
					options[3]!.click();
				});
				assert.equal(input.value, draft);
				assert.equal(document.querySelector('[data-testid="home-composer-submit"]')?.textContent?.trim(), "开始刷题");
				assert.ok(suggestions().every((text) => STARTER_SUGGESTIONS.practice.includes(text)));

				await act(async () => {
					options[0]!.click();
				});
				assert.ok(suggestions().every((text) => STARTER_SUGGESTIONS.teach.includes(text)));
			},
		);
	});

	it("posts the exact creation body for 问答, 白板讲题, 系统课 and 刷题 submissions", async () => {
		const cases = [
			{ label: "问答", pool: STARTER_SUGGESTIONS.teach },
			{ label: "白板讲题", pool: STARTER_SUGGESTIONS.teach },
			{ label: "系统课", pool: STARTER_SUGGESTIONS.course },
			{ label: "刷题", pool: STARTER_SUGGESTIONS.practice },
		] as const;
		for (const item of cases) {
			await withMountedHome(
				{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: false },
				async ({ document, flush, chatCreationBodies, pushedUrls }) => {
					if (item.label !== "问答") {
						const option = [...document.querySelectorAll('[role="radio"]')].find(
							(el) => el.textContent?.trim() === item.label,
						) as HTMLButtonElement | undefined;
						assert.ok(option, `${item.label} option exists`);
						await act(async () => {
							option.click();
						});
					}
					const suggestion = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
					assert.ok(suggestion, `${item.label} suggestion exists`);
					const title = suggestion.textContent?.trim() ?? "";
					assert.ok((item.pool as readonly string[]).includes(title));
					await act(async () => {
						suggestion.click();
					});
					const submit = document.querySelector('[data-testid="home-composer-submit"]') as HTMLButtonElement;
					assert.equal(submit.disabled, false);
					await act(async () => {
						submit.click();
					});
					await flush();
					const expected =
						item.label === "问答"
							? { title, direct: true }
							: item.label === "白板讲题"
							? { title, direct: true, whiteboard: true }
							: item.label === "系统课"
								? { title }
								: { title, kind: "practice" };
					assert.deepEqual(chatCreationBodies, [expected]);
					assert.equal(pushedUrls.at(-1), "/chat/chat_home_1");
				},
			);
		}
	});

	it("whiteboard keeps a picture and question when strong is text-only even if a visual slot is configured", async () => {
		const catalog = readyCatalog();
		catalog.models[0]!.input = ["text"];
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog, initialConfigured: true, nativeSpeech: false },
			async ({ document, window, flush, chatCreationBodies }) => {
				const mode = [...document.querySelectorAll('[role="radiogroup"][aria-label="学习方式"] [role="radio"]')].find(option => option.textContent?.trim() === "白板讲题") as HTMLButtonElement;
				assert.ok(mode);
				await act(async () => { mode.click(); });
				assert.equal(mode.getAttribute("aria-checked"), "true");
				const hint = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => { hint.click(); });
				const input = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = input.value;
				await dropHomeFiles(window, document, [new File([new Uint8Array([137,80,78,71])], "题图.png", { type: "image/png" })]);
				await flush();
				assert.match(document.querySelector('[data-testid="home-whiteboard-image-source"]')?.textContent ?? "", /主力模型不支持读图/);
				const submit = document.querySelector('[data-testid="home-composer-submit"]') as HTMLButtonElement;
				await act(async () => { submit.click(); });
				await flush();
				assert.deepEqual(chatCreationBodies, []);
				assert.ok(document.querySelector('[data-testid="setup-dialog"]'));
				assert.equal(input.value, draft);
				assert.equal(document.querySelectorAll('[data-testid="home-composer-images"] img').length, 1);
			},
		);
	});

	it("whiteboard blocks both button and Enter while an image is being read, then hands it off intact", async () => {
		const catalog = readyCatalog();
		catalog.models[0]!.input = ["text", "image"];
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog, initialConfigured: true, nativeSpeech: false },
			async ({ document, window, flush, chatCreationBodies }) => {
				const mode = [...document.querySelectorAll('[role="radiogroup"][aria-label="学习方式"] [role="radio"]')].find(option => option.textContent?.trim() === "白板讲题") as HTMLButtonElement;
				await act(async () => { mode.click(); });
				const hint = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => { hint.click(); });
				const input = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = input.value;
				const bytes = new Uint8Array([137,80,78,71]);
				const file = new File([bytes], "慢速题图.png", { type: "image/png" });
				let release!: (bytes: ArrayBuffer) => void;
				Object.defineProperty(file, "arrayBuffer", { value: () => new Promise<ArrayBuffer>(resolve => { release = resolve; }) });
				await dropHomeFiles(window, document, [file]);
				const submit = document.querySelector('[data-testid="home-composer-submit"]') as HTMLButtonElement;
				assert.equal(submit.disabled, true);
				await act(async () => {
					submit.click();
					// Linkedom lacks legacy attachEvent; React selects its input-event polyfill in this test DOM.
					Object.assign(input, { attachEvent() {}, detachEvent() {} });
					input.dispatchEvent(new window.Event("focusin", { bubbles: true }));
					input.dispatchEvent(Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter", keyCode: 13 }));
				});
				assert.deepEqual(chatCreationBodies, []);
				await act(async () => { release(bytes.buffer); });
				await flush();
				assert.equal(submit.disabled, false);
				assert.equal(input.value, draft);
				assert.equal(document.querySelectorAll('[data-testid="home-composer-images"] img').length, 1);
				await act(async () => { submit.click(); });
				await flush();
				assert.deepEqual(chatCreationBodies, [{ title: draft, direct: true, whiteboard: true }]);
				const stored = JSON.parse(globalThis.sessionStorage.getItem("lh.openingImages.chat_home_1") ?? "[]");
				assert.equal(stored.length, 1);
				assert.equal(stored[0].data, Buffer.from(bytes).toString("base64"));
			},
		);
	});

	it("whiteboard requests camera permission only on click and stops a stream resolved after closing", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: false },
			async ({ document, flush, chatCreationBodies }) => {
				let resolveStream!: (stream: unknown) => void;
				let stopCount = 0;
				const calls: MediaStreamConstraints[] = [];
				Object.assign(globalThis.navigator, { mediaDevices: {
					getUserMedia(options: MediaStreamConstraints) {
						calls.push(options);
						return new Promise(resolve => { resolveStream = resolve; });
					},
				} });
				const mode = [...document.querySelectorAll('[role="radiogroup"][aria-label="学习方式"] [role="radio"]')].find(option => option.textContent?.trim() === "白板讲题") as HTMLButtonElement;
				await act(async () => { mode.click(); });
				assert.equal(calls.length, 0);
				const open = document.querySelector('[data-testid="home-whiteboard-camera"]') as HTMLButtonElement;
				await act(async () => { open.click(); });
				assert.equal(calls.length, 1);
				assert.equal(calls[0]?.audio, false);
				assert.deepEqual(calls[0]?.video, { facingMode: { ideal: "environment" } });
				const close = document.querySelector('[aria-label="关闭相机"]') as HTMLButtonElement;
				await act(async () => { close.click(); });
				assert.equal(document.querySelector('[data-testid="question-camera"]'), null);
				await act(async () => { resolveStream({ getTracks: () => [{ stop: () => { stopCount++; } }] }); });
				await flush();
				assert.equal(stopCount, 1);
				assert.equal(document.querySelector('[data-testid="home-composer-images"]'), null);
				assert.deepEqual(chatCreationBodies, []);
			},
		);
	});

	it("offline creation failure keeps the draft, explains reconnect/delivery, and manual retry still works", async () => {
		let attempts = 0;
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				online: false,
				chatCreationResponse: async () => {
					if (++attempts === 1) throw new TypeError("Failed to fetch");
					return Response.json({ id: "chat_after_reconnect" });
				},
			},
			async ({ document, flush, chatCreationBodies, pushedUrls }) => {
				const suggestion = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => { suggestion.click(); });
				const textarea = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = textarea.value;
				const submit = document.querySelector('[data-testid="home-composer-submit"]') as HTMLButtonElement;
				await act(async () => { submit.click(); });
				await flush();

				const alert = document.querySelector('[role="alert"]')?.textContent ?? "";
				assert.match(alert, /网络|离线/);
				assert.match(alert, /重连/);
				assert.match(alert, /是否已送达/);
				assert.doesNotMatch(alert, /Failed to fetch|没有打开成功|模型连接/);
				assert.equal(textarea.value, draft, "draft stays intact after network failure");
				assert.equal(pushedUrls.length, 0);
				assert.equal(chatCreationBodies.length, 1, "the failed attempt reached /api/chats once");
				assert.equal(submit.disabled, false, "manual retry is available after failure");

				(globalThis.navigator as { onLine?: boolean }).onLine = true;
				await act(async () => { submit.click(); });
				await flush();
				assert.equal(chatCreationBodies.length, 2, "one manual retry posts again");
				assert.equal(pushedUrls.at(-1), "/chat/chat_after_reconnect");
				assert.equal(document.querySelector('[role="alert"]'), null, "retry success clears the old error");
			},
		);
	});

	it("server refusal at creation is shown instead of being relabeled as a network failure", async () => {
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				chatCreationResponse: () => Response.json({ error: "额度不足，暂时无法创建学习记录。" }, { status: 503 }),
			},
			async ({ document, flush }) => {
				const suggestion = document.querySelector('[data-testid="home-suggestion"]') as HTMLButtonElement;
				await act(async () => { suggestion.click(); });
				const textarea = document.querySelector('[data-testid="home-composer-input"]') as HTMLTextAreaElement;
				const draft = textarea.value;
				const submit = document.querySelector('[data-testid="home-composer-submit"]') as HTMLButtonElement;
				await act(async () => { submit.click(); });
				await flush();
				const alert = document.querySelector('[role="alert"]')?.textContent ?? "";
				assert.match(alert, /额度不足，暂时无法创建学习记录。/);
				assert.doesNotMatch(alert, /网络连接失败|离线状态|重连|是否已送达/);
				assert.equal(textarea.value, draft);
			},
		);
	});

	it("voice input: uses native browser SpeechRecognition without calling server probe", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: true },
			async ({ document, fetchedUrls }) => {
				const button = document.querySelector('[data-testid="home-voice-button"]');
				assert.ok(button);
				assert.equal(button.getAttribute("data-voice-mode"), "network");
				assert.ok(button.className.includes("min-h-11") && button.className.includes("min-w-11"));
				assert.ok(button.querySelector("span")?.className.includes("hidden @xl:inline"));
				assert.match(button.getAttribute("title") ?? "", /联网语音输入.*录音会发送到浏览器的在线语音服务/);
				assert.equal(
					fetchedUrls.some((u) => u.includes("/api/stt/token")),
					false,
					"native SpeechRecognition should not need Deepgram probe",
				);
			},
		);
	});

	it("voice input: hides the entry and does not probe unimplemented server dictation when unavailable", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: false, sttProbeAvailable: true },
			async ({ document, fetchedUrls }) => {
				assert.equal(
					fetchedUrls.some((u) => u.includes("/api/stt/token")),
					false,
					"home must not advertise server dictation that it cannot execute",
				);
				assert.equal(document.querySelector('[data-testid="home-voice-button"]'), null);
				// 降级：隐藏语音后仍可正常输入与提交。
				assert.ok(document.querySelector('[data-testid="home-composer-input"]'));
				assert.ok(document.querySelector('[data-testid="home-composer-submit"]'));
			},
		);
	});

	it("voice input: requests processLocally only when confirmed available and starts local recognition directly", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: "local" },
			async ({ document, speech }) => {
				const button = document.querySelector('[data-testid="home-voice-button"]') as HTMLButtonElement | null;
				assert.ok(button);
				assert.equal(button.getAttribute("data-voice-mode"), "local");
				assert.deepEqual(LocalFakeSpeechRecognition.availableCalls, [
					{ langs: ["zh-CN"], processLocally: true },
				]);
				await act(async () => {
					button.click();
				});
				assert.equal(document.querySelector('[data-testid="home-voice-consent"]'), null);
				assert.equal(speech.length, 1);
				assert.equal(speech[0]?.started, true);
				assert.equal(speech[0]?.processLocally, true);
			},
		);
	});

	it("voice input: requires explicit consent before network recognition and never claims offline", async () => {
		await withMountedHome(
			{ dashboard: emptyDashboard(), catalog: readyCatalog(), initialConfigured: true, nativeSpeech: "network" },
			async ({ document, speech }) => {
				const button = document.querySelector('[data-testid="home-voice-button"]') as HTMLButtonElement | null;
				assert.ok(button);
				assert.equal(button.getAttribute("data-voice-mode"), "network");
				assert.match(button.getAttribute("aria-label") ?? "", /联网语音/);

				await act(async () => {
					button.click();
				});
				assert.equal(speech.length, 0, "must not start recording before consent");
				const consent = document.querySelector('[data-testid="home-voice-consent"]');
				assert.ok(consent);
				assert.match(consent.textContent ?? "", /会把录音发送到浏览器厂商的在线服务/);
				assert.match(consent.textContent ?? "", /并非离线识别/);

				const cancel = [...consent.querySelectorAll("button")].find(
					(el) => el.textContent?.trim() === "取消",
				) as HTMLButtonElement | undefined;
				assert.ok(cancel);
				await act(async () => {
					cancel.click();
				});
				assert.equal(document.querySelector('[data-testid="home-voice-consent"]'), null);
				assert.equal(speech.length, 0);

				await act(async () => {
					button.click();
				});
				const confirm = [...document.querySelectorAll('[data-testid="home-voice-consent"] button')].find(
					(el) => el.textContent?.trim() === "同意并开始",
				) as HTMLButtonElement | undefined;
				assert.ok(confirm);
				await act(async () => {
					confirm.click();
				});
				assert.equal(speech.length, 1);
				assert.equal(speech[0]?.started, true);
				assert.equal(speech[0]?.processLocally, undefined, "network mode must not set processLocally");
				assert.equal(document.querySelector('[data-testid="home-voice-consent"]'), null);
			},
		);
	});

	it("returning state: aligns plan/composer/stats, shows due topics and real stats, and omits the stuck card", async () => {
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
				{
					id: "topic_prob",
					courseId: "c1",
					title: "条件概率",
					stage: "guided",
					dueAt: Date.now() - 20_000,
					attempts: 1,
					independentCorrect: 0,
					activeErrors: 1,
					reason: "错题待订正",
					prerequisites: [],
				},
				{
					id: "topic_guided_short",
					courseId: "c1",
					title: "引导短时",
					stage: "guided",
					dueAt: Date.now() - 30_000,
					attempts: 1,
					independentCorrect: 0,
					activeErrors: 0,
					reason: "短时练习",
					prerequisites: [],
				},
				{
					id: "topic_independent_short",
					courseId: "c1",
					title: "独立短时",
					stage: "independent",
					dueAt: Date.now() - 35_000,
					attempts: 2,
					independentCorrect: 1,
					activeErrors: 0,
					reason: "下一次变式",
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
				due: 2,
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

				// 计划任务与未排期到期知识点都带上当前实际时间预算，同一题不能在两处重复。
				const planLink = planSec.querySelector('a[href="/review?topic=topic_chain&minutes=30"]');
				assert.ok(planLink, "plan task links to /review?topic=...&minutes=...");
				const startLink = document.querySelector('[data-testid="home-plan-start"]');
				assert.equal(startLink?.getAttribute("href"), "/review?topic=topic_chain&minutes=30");
				assert.match(startLink?.textContent ?? "", /开始 · 15 分钟/);
				assert.equal(
					document.querySelector('[data-testid="home-plan-full-link"]')?.getAttribute("href"),
					"/review?minutes=30",
				);
				const dueSection = document.querySelector('[data-testid="home-due-section"]');
				const dueLink = dueSection?.querySelector('a[href="/review?topic=topic_prob&minutes=30"]');
				assert.ok(dueLink, "unplanned due topic links keep the selected minutes");
				assert.equal(
					dueSection?.querySelector('a[href="/review?topic=topic_chain&minutes=30"]'),
					null,
					"planned topic must not repeat in due/mistake list",
				);
				assert.equal(document.querySelectorAll('a[href="/review?topic=topic_chain&minutes=30"]').length, 1);
				assert.equal(document.querySelector('a[href="/review?topic=topic_guided_short&minutes=30"]'), null);
				assert.equal(document.querySelector('a[href="/review?topic=topic_independent_short&minutes=30"]'), null);
				assert.match(document.querySelector('[data-testid="home-due-section"]')?.textContent ?? "", /待纠错/);

				// 可用时间包含 10 分钟并保持原选项。
				assert.deepEqual(
					[...document.querySelectorAll('[data-testid="home-time-selector"] button')].map((el) => el.textContent?.trim()),
					TIME_BUDGET_OPTIONS.map((mins) => `${mins} 分钟`),
				);

				// 去掉独立“待攻克卡点”卡；统计改为真实学习字段，不再出现旧的学习次数/已记录强项/窗口内。
				assert.equal(document.querySelector('[data-testid="home-stuck-section"]'), null);
				assert.doesNotMatch(document.querySelector("main")?.textContent ?? "", /待攻克卡点|记录置信度|学习次数|已记录强项|窗口内/);
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "2");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "2");
				assert.equal(document.querySelector('[data-testid="home-stat-active-days"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-today"]')?.textContent?.trim(), "0");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "0 / 0");
				const statsText = statsSec.textContent ?? "";
				for (const label of ["今天独立订正", "7 天新增掌握", "待复习", "7 天活跃天数", "今日新掌握", "延迟复习答对"]) {
					assert.ok(statsText.includes(label), `stats must present ${label}`);
				}
				assert.equal(statsSec.getAttribute("aria-describedby"), "home-stats-scope-note");
				assert.match(document.querySelector('[data-testid="home-rhythm-summary"]')?.textContent ?? "", /近 7 个自然日/);

				// 三块内容统一在 740px 列内对齐，计划与统计是平铺区块而非悬浮卡（不叠加阴影）。
				assert.ok(statsSec.parentElement?.className.includes("max-w-[740px]"), "stats shares the 740px aligned column");
				assert.ok(planSec.className.includes("flex flex-col") && !planSec.className.includes("shadow-"), "plan is flat, not a floating card");
				assert.equal(statsSec.className.includes("shadow-"), false, "stats is flat, not a floating card");

				// 点击时间选择 15 分钟会继续请求 view=home 并传 minutes=15。
				assert.ok(
					requestedMinutes.every((url) => new URL(url, "http://localhost").searchParams.get("view") === "home"),
					`all home requests must keep view=home, got ${JSON.stringify(requestedMinutes)}`,
				);
				const btn15 = [...document.querySelectorAll('[data-testid="home-time-selector"] button')].find(
					(el) => el.textContent?.includes("15 分钟"),
				) as HTMLButtonElement | undefined;
				assert.ok(btn15);
				await act(async () => {
					btn15.click();
				});
				await flush();
				const refreshed = requestedMinutes.find((url) => url.includes("minutes=15"));
				assert.ok(refreshed, `expected minutes=15 request, got ${JSON.stringify(requestedMinutes)}`);
				assert.equal(new URL(refreshed, "http://localhost").searchParams.get("view"), "home");
				// 切换时间后，计划任务与「完整计划」入口同步带上新的预算。
				assert.equal(
					document.querySelector('[data-testid="home-plan-start"]')?.getAttribute("href"),
					"/review?topic=topic_chain&minutes=15",
				);
				assert.equal(
					document.querySelector('[data-testid="home-plan-full-link"]')?.getAttribute("href"),
					"/review?minutes=15",
				);
			},
		);
	});

	it("time budget selector: includes a non-preset active budget in sorted order and does not duplicate presets", async () => {
		const baseSnapshot = makeSnapshot({
			courses: [{ id: "c1", title: "高等数学", goal: "", minutes: 25, createdAt: 1 }],
			plan: [{ topicId: "t1", title: "导数", kind: "review", reason: "到期复习", minutes: 15 }],
		});
		const radioState = (document: Document) => {
			const radios = [...document.querySelectorAll('[data-testid="home-time-selector"] [role="radio"]')];
			return {
				labels: radios.map((el) => el.textContent?.trim()),
				checked: radios.map((el) => el.getAttribute("aria-checked")),
			};
		};

		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json({ ...baseSnapshot, minutes: 25 }),
			},
			async ({ document }) => {
				assert.deepEqual(radioState(document), {
					labels: ["10 分钟", "15 分钟", "25 分钟", "30 分钟", "45 分钟", "60 分钟"],
					checked: ["false", "false", "true", "false", "false", "false"],
				});
			},
		);

		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json({ ...baseSnapshot, minutes: 30 }),
			},
			async ({ document }) => {
				assert.deepEqual(radioState(document), {
					labels: TIME_BUDGET_OPTIONS.map((mins) => `${mins} 分钟`),
					checked: ["false", "false", "true", "false", "false"],
				});
			},
		);
	});

	it("returning slim snapshot: reads view=home payload without question banks and shows per-course mistakes", async () => {
		const requested: string[] = [];
		const slim = makeHomeSnapshot({
			minutes: 30,
			courses: [{ id: "c1", title: "高等数学", goal: "", minutes: 30, createdAt: 1 }],
			topics: [
				{ id: "topic_chain", courseId: "c1", title: "复合函数链式法则", stage: "guided", dueAt: Date.now() - 10_000, attempts: 2, independentCorrect: 0, activeErrors: 2, reason: "有 2 道未订正错题", prerequisites: [] },
			],
			plan: [
				{ topicId: "topic_chain", title: "复合函数链式法则", kind: "repair", reason: "先攻克近期错题", minutes: 15 },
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
			openErrorsByCourse: { c1: 2 },
		});
		assert.equal("questions" in slim, false);
		assert.equal("mistakes" in slim, false);

		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					requested.push(url);
					return Response.json(slim);
				},
			},
			async ({ document }) => {
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "returning");
				assert.ok(requested[0]?.includes("view=home"), "first request asks for the slim home view");
				assert.equal(document.querySelector('[data-testid="home-plan-error"]'), null);
				assert.ok(document.querySelector('[data-testid="home-plan-list"] a[href="/review?topic=topic_chain&minutes=30"]'));
				const mistakeLink = [...document.querySelectorAll('a[href="/mistakes"]')].find(
					(el) => /错题本 \(2\)/.test(el.textContent ?? ""),
				);
				assert.ok(mistakeLink, "plan card uses openErrorsByCourse count for the mistake book link");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "1");
			},
		);
	});

	it("returning without recent chats: leads with next executable task, removes empty continue card, offers 10 minutes, and keeps composer/stats after", async () => {
		const requestedMinutes: string[] = [];
		const baseSnapshot = makeSnapshot({
			minutes: 30,
			courses: [{ id: "c1", title: "高等数学", goal: "", minutes: 30, createdAt: 1 }],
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
				{
					id: "topic_prob",
					courseId: "c1",
					title: "条件概率",
					stage: "guided",
					dueAt: Date.now() - 20_000,
					attempts: 1,
					independentCorrect: 0,
					activeErrors: 1,
					reason: "待复习",
					prerequisites: [],
				},
			],
			plan: [
				{ topicId: "topic_chain", title: "复合函数链式法则", kind: "repair", reason: "先攻克近期错题", minutes: 15 },
			],
			stats: {
				masteredToday: 0,
				masteredWeek: 1,
				correctedToday: 0,
				due: 2,
				openErrors: 2,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
		});

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					requestedMinutes.push(url);
					const mins = Number(new URL(url, "http://localhost").searchParams.get("minutes") ?? "30");
					return Response.json({ ...baseSnapshot, minutes: mins });
				},
			},
			async ({ document, flush }) => {
				const main = document.querySelector("main");
				assert.equal(main?.getAttribute("data-home-mode"), "returning");
				assert.equal(document.querySelector('[data-testid="home-continue-section"]'), null, "empty continue card removed");
				assert.doesNotMatch(main?.textContent ?? "", /暂无最近会话/);

				const next = document.querySelector('[data-testid="home-plan-next"]');
				const start = document.querySelector('[data-testid="home-plan-start"]');
				assert.ok(next && start);
				assert.match(next.textContent ?? "", /复合函数链式法则/);
				assert.equal(start.getAttribute("href"), "/review?topic=topic_chain&minutes=30");
				assert.match(start.textContent ?? "", /开始 · 15 分钟/);

				const mainHtml = main?.innerHTML ?? "";
				const planIndex = mainHtml.indexOf('data-testid="home-plan-section"');
				const composerIndex = mainHtml.indexOf('data-testid="home-composer-input"');
				const dueIndex = mainHtml.indexOf('data-testid="home-due-section"');
				const statsIndex = mainHtml.indexOf('data-testid="home-stats-section"');
				assert.ok(planIndex >= 0 && composerIndex > planIndex, "next task must come before composer");
				assert.ok(dueIndex > composerIndex, "due/mistake section follows composer");
				assert.ok(statsIndex > dueIndex, "stats move below due/mistake section");

				const due = document.querySelector('[data-testid="home-due-section"]');
				assert.ok(due?.querySelector('a[href="/review?topic=topic_prob&minutes=30"]'));
				assert.equal(due?.querySelector('a[href="/review?topic=topic_chain&minutes=30"]'), null);

				assert.ok(TIME_BUDGET_OPTIONS.includes(10));
				const btn10 = [...document.querySelectorAll('[data-testid="home-time-selector"] button')].find(
					(el) => el.textContent?.trim() === "10 分钟",
				) as HTMLButtonElement | undefined;
				assert.ok(btn10, "10-minute option is selectable");
				await act(async () => {
					btn10.click();
				});
				await flush();
				assert.ok(
					requestedMinutes.some((u) => u.includes("minutes=10")),
					`expected minutes=10 request, got ${JSON.stringify(requestedMinutes)}`,
				);
				assert.equal(
					document.querySelector('[data-testid="home-plan-start"]')?.getAttribute("href"),
					"/review?topic=topic_chain&minutes=10",
				);
			},
		);
	});

	it("returning chat-only state: reports real 7-day active days, not all-time chat count as study times", async () => {
		const now = new Date("2026-12-27T08:00:00.000Z");
		const dashboard = buildHomeDashboard({
			chats: [
				{
					id: "chat_recent",
					title: "昨天的导数问题",
					kind: "teach",
					createdAt: "2026-12-27T06:00:00.000Z",
					updatedAt: "2026-12-27T07:00:00.000Z",
					messageCount: 1,
					messageTimestamps: [Date.parse("2026-12-27T07:00:00.000Z")],
				},
				{
					id: "chat_old",
					title: "上个月的旧对话",
					kind: "teach",
					createdAt: "2026-11-01T07:00:00.000Z",
					updatedAt: "2026-11-01T08:00:00.000Z",
					messageCount: 3,
					messageTimestamps: [
						Date.parse("2026-11-01T07:30:00.000Z"),
						Date.parse("2026-11-01T07:45:00.000Z"),
						Date.parse("2026-11-01T08:00:00.000Z"),
					],
				},
			],
			memory: emptyLearnerMemory(now.toISOString()),
			handbooks: [],
			now,
			timeZone: "UTC",
		});
		assert.equal(dashboard.counts.totalSessions, 2);
		assert.equal(dashboard.counts.activeDaysCount, 1);
		await withMountedHome(
			{
				dashboard,
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(makeSnapshot()),
			},
			async ({ document }) => {
				const main = document.querySelector("main");
				assert.equal(main?.getAttribute("data-home-mode"), "returning");
				assert.equal(document.querySelector('[data-testid="home-stat-active-days"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "0");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "0");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "0");
				assert.doesNotMatch(main?.textContent ?? "", /学习次数|已记录强项|窗口内/);
				const chart = document.querySelector('[data-testid="home-stats-section"] svg[role="img"]');
				assert.equal(chart?.getAttribute("aria-label"), "近 7 日对话与作答活动分布");
				assert.match(document.querySelector('[data-testid="home-rhythm-summary"]')?.textContent ?? "", /真实对话与作答/);
			},
		);
	});

	it("returning stats: exposes masteredToday, delayed review accuracy and metric definitions", async () => {
		const snapshot = makeSnapshot({
			stats: {
				masteredToday: 1,
				masteredWeek: 4,
				correctedToday: 2,
				due: 3,
				openErrors: 1,
				delayedCorrect: 3,
				delayedTotal: 5,
			},
		});
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(snapshot),
			},
			async ({ document }) => {
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "2");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "4");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "3");
				assert.equal(document.querySelector('[data-testid="home-stat-active-days"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-today"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "3 / 5");
				const statsSec = document.querySelector('[data-testid="home-stats-section"]');
				assert.equal(statsSec?.getAttribute("aria-describedby"), "home-stats-scope-note");
				assert.match(document.querySelector('[data-testid="home-rhythm-summary"]')?.textContent ?? "", /延迟复习/);
				const labels = [...document.querySelectorAll('[data-testid="home-stats-section"] dt')];
				for (const label of ["今天独立订正", "7 天新增掌握", "待复习", "7 天活跃天数", "今日新掌握", "延迟复习答对"]) {
					const node = labels.find((el) => el.textContent?.trim() === label);
					assert.ok(node?.getAttribute("title"), `${label} keeps its definition hint`);
				}
				const dueHint = labels.find((el) => el.textContent?.trim() === "待复习")?.getAttribute("title") ?? "";
				assert.match(dueHint, /延迟复习/);
				assert.match(dueHint, /不含短时学习步骤与待订正错题/);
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
				assert.ok(document.querySelector('[data-testid="home-stats-loading"]'), "stats keeps an honest loading state");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-active-days"]')?.textContent?.trim(), "1");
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
				assert.ok(document.querySelector('[data-testid="home-stats-error"]'), "stats never fabricates zeros on failure");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "—");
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
				assert.ok(document.querySelector('[data-testid="home-plan-list"] a[href="/review?topic=t1&minutes=30"]'));
				const btn45 = [...document.querySelectorAll('[data-testid="home-time-selector"] button')].find(
					(el) => el.textContent?.includes("45 分钟"),
				) as HTMLButtonElement | undefined;
				assert.ok(btn45);
				await act(async () => {
					btn45.click();
				});
				await flush();
				assert.ok(document.querySelector('[data-testid="home-plan-refresh-error"]'));
				assert.ok(document.querySelector('[data-testid="home-plan-list"] a[href="/review?topic=t1&minutes=30"]'));
			},
		);

		// 反例 4：精简响应缺少 openErrorsByCourse（且非旧版全量）按格式异常处理，不误报空任务。
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json({
					courses: [],
					topics: [],
					plan: [],
					minutes: 30,
					date: "2026-12-27",
					stats: makeHomeSnapshot().stats,
				}),
			},
			async ({ document }) => {
				assert.ok(document.querySelector('[data-testid="home-plan-error"]'));
				assert.equal(document.querySelector('[data-testid="home-plan-empty"]'), null);
				assert.ok(document.querySelector('[data-testid="home-stats-error"]'));
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "—");
			},
		);
	});

	it("exam slim snapshot: scopes open errors via openErrorsByCourse and keeps view=home on scoped refetch", async () => {
		const mathFinal = { id: "math-final", title: "高等数学期末冲刺", goal: "稳过 85 分", examDate: "2027-01-08", minutes: 45, createdAt: 1 };
		const probMid = { id: "prob-mid", title: "概率论小测", goal: "", examDate: "2027-02-01", minutes: 30, createdAt: 2 };
		const globalSlim = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [mathFinal, probMid],
			topics: [
				{ id: "t2", courseId: "math-final", title: "分部积分", stage: "guided", attempts: 2, independentCorrect: 0, activeErrors: 1, reason: "符号易错", prerequisites: [] },
				{ id: "other-topic", courseId: "prob-mid", title: "条件概率", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 4, reason: "其他课程", prerequisites: [] },
			],
			plan: [
				{ topicId: "other-topic", title: "条件概率", kind: "repair", reason: "其他课程", minutes: 15 },
				{ topicId: "t2", title: "分部积分", kind: "repair", reason: "优先攻克错题", minutes: 15 },
			],
			stats: {
				masteredToday: 3,
				masteredWeek: 9,
				correctedToday: 4,
				due: 6,
				openErrors: 4,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
			openErrorsByCourse: { "math-final": 1, "prob-mid": 3 },
		});
		const scopedSlim = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [mathFinal],
			topics: [globalSlim.topics[0]!],
			plan: [globalSlim.plan[1]!],
			stats: {
				masteredToday: 1,
				masteredWeek: 2,
				correctedToday: 1,
				due: 1,
				openErrors: 1,
				delayedCorrect: 2,
				delayedTotal: 3,
			},
			openErrorsByCourse: { "math-final": 1 },
		});
		assert.equal("questions" in globalSlim, false);
		assert.equal("mistakes" in globalSlim, false);
		const requests: string[] = [];

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					requests.push(url);
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					if (courseId === "math-final") return Response.json(scopedSlim);
					return Response.json(globalSlim);
				},
			},
			async ({ document, flush }) => {
				await flush();
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "exam");
				const scoped = requests.find((url) => url.includes("courseId=math-final"));
				assert.ok(scoped, "exam mode still refetches the course-scoped snapshot");
				assert.equal(new URL(scoped, "http://localhost").searchParams.get("view"), "home");
				const mistakesLink = document.querySelector('[data-testid="home-exam-mistakes-link"]');
				assert.match(mistakesLink?.textContent ?? "", /错题本 \(1\)/, "only the active exam course open errors are shown");
				assert.doesNotMatch(mistakesLink?.textContent ?? "", /\(3\)|\(4\)/);
				assert.doesNotMatch(document.querySelector('[data-testid="home-exam-tasks"]')?.textContent ?? "", /条件概率/);
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "1");
			},
		);
	});

	it("exam state: shows real examDate countdown, mastery progress, 3 priority tasks, complete plan, exam simulation and /mistakes", async () => {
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
				{
					id: "prob-mid",
					title: "概率论小测",
					goal: "",
					examDate: "2027-02-01",
					minutes: 30,
					createdAt: 2,
				},
			],
			topics: [
				{ id: "t1", courseId: "math-final", title: "泰勒展开", stage: "mastered", attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] },
				{ id: "t2", courseId: "math-final", title: "分部积分", stage: "guided", attempts: 2, independentCorrect: 0, activeErrors: 1, reason: "符号易错", prerequisites: [] },
				{ id: "t3", courseId: "math-final", title: "级数收敛判别", stage: "exploring", attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "待练习", prerequisites: [] },
				{ id: "t4", courseId: "math-final", title: "微分方程", stage: "new", attempts: 0, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] },
				{ id: "other-topic", courseId: "prob-mid", title: "条件概率", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 4, reason: "其他课程", prerequisites: [] },
			],
			mistakes: [
				makeMistake("t2", "exam-q1"),
				makeMistake("other-topic", "other-q1"),
				makeMistake("other-topic", "other-q2"),
			],
			plan: [
				{ topicId: "other-topic", title: "条件概率", kind: "repair", reason: "其他课程不应出现", minutes: 15 },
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
		const scopedStats = {
			masteredToday: 1,
			masteredWeek: 2,
			correctedToday: 1,
			due: 1,
			openErrors: 1,
			delayedCorrect: 2,
			delayedTotal: 3,
		};
		const scopedSnapshot = makeSnapshot({
			...examSnapshot,
			courses: examSnapshot.courses.filter((course) => course.id === "math-final"),
			topics: examSnapshot.topics.filter((topic) => topic.courseId === "math-final"),
			mistakes: examSnapshot.mistakes.filter((mistake) =>
				examSnapshot.topics.some((topic) => topic.id === mistake.question.topicId && topic.courseId === "math-final"),
			),
			plan: examSnapshot.plan.filter((task) =>
				examSnapshot.topics.some((topic) => topic.id === task.topicId && topic.courseId === "math-final"),
			),
			// 在真实接口语义下按 courseId 返回裁剪后的考试课程快照。
			stats: scopedStats,
		});
		let scopedRequests = 0;

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					if (courseId) {
						assert.equal(courseId, "math-final");
						scopedRequests += 1;
						return Response.json(scopedSnapshot);
					}
					return Response.json(examSnapshot);
				},
			},
			async ({ document, flush, fetchedUrls }) => {
				await flush();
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
					"/review?mode=exam&course=math-final&minutes=30",
				);
				assert.equal(
					document.querySelector('[data-testid="home-exam-courses-link"]')?.getAttribute("href"),
					"/review?course=math-final&minutes=30",
				);
				assert.equal(
					document.querySelector('[data-testid="home-exam-mistakes-link"]')?.getAttribute("href"),
					"/mistakes",
				);

				const taskLinks = [...document.querySelectorAll('[data-testid="home-exam-tasks"] ol a')];
				assert.equal(taskLinks.length, 3, "exam mode shows at most 3 priority tasks");
				assert.deepEqual(
					taskLinks.map((a) => a.getAttribute("href")),
					[
						"/review?topic=t2&minutes=30&course=math-final",
						"/review?topic=t3&minutes=30&course=math-final",
						"/review?topic=t4&minutes=30&course=math-final",
					],
				);
				assert.equal(
					document.querySelector('[data-testid="home-exam-tasks"] h2')?.textContent?.trim(),
					"三项优先任务",
				);
				assert.doesNotMatch(
					document.querySelector('[data-testid="home-exam-tasks"]')?.textContent ?? "",
					/条件概率/,
					"other course task must never enter exam priority tasks",
				);
				assert.match(
					document.querySelector('[data-testid="home-exam-mistakes-link"]')?.textContent ?? "",
					/错题本 \(1\)/,
					"exam mistakes count only includes the active exam course",
				);

				// 考试态统计只展示带 courseId 拉取后的本课程快照，不串用其他课程数字。
				assert.ok(scopedRequests >= 1, "exam mode refetches scoped snapshot");
				assert.ok(fetchedUrls.some((url) => url.includes("courseId=math-final")), "scoped request carries courseId");
				const statsSec = document.querySelector('[data-testid="home-stats-section"]');
				assert.equal(statsSec?.getAttribute("aria-label"), "当前考试课程学习统计");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "2");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-today"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "2 / 3");
				assert.match(statsSec?.textContent ?? "", /仅统计当前考试课程/);
			},
		);
	});

	it("exam scope: pending course-scoped snapshot never flashes other-course stats", async () => {
		const globalSnapshot = makeSnapshot({
			date: "2026-12-27",
			courses: [
				{ id: "exam-course", title: "线代期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 },
				{ id: "other-course", title: "概率期末", goal: "", examDate: "2027-02-01", minutes: 30, createdAt: 2 },
			],
			topics: [
				{ id: "exam-topic", courseId: "exam-course", title: "特征值", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] },
				{ id: "other-topic", courseId: "other-course", title: "条件概率", stage: "guided", dueAt: 100, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] },
			],
			stats: {
				masteredToday: 6,
				masteredWeek: 7,
				correctedToday: 5,
				due: 9,
				openErrors: 8,
				delayedCorrect: 4,
				delayedTotal: 9,
			},
		});
		const scopedSnapshot = makeSnapshot({
			date: "2026-12-27",
			courses: [globalSnapshot.courses[0]!],
			topics: [globalSnapshot.topics[0]!],
			stats: {
				masteredToday: 1,
				masteredWeek: 2,
				correctedToday: 1,
				due: 1,
				openErrors: 1,
				delayedCorrect: 2,
				delayedTotal: 3,
			},
		});
		let resolveScoped!: (res: Response) => void;
		const pending = new Promise<Response>((resolve) => {
			resolveScoped = resolve;
		});
		let scopedUrl = "";
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					if (courseId === "exam-course") {
						scopedUrl = url;
						return pending;
					}
					assert.equal(courseId, null);
					return Response.json(globalSnapshot);
				},
			},
			async ({ document, flush }) => {
				await flush();
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "exam");
				assert.ok(scopedUrl.includes("courseId=exam-course"), "scoped request fired for active exam course");
				assert.ok(document.querySelector('[data-testid="home-stats-loading"]'));
				assert.match(document.querySelector('[data-testid="home-stats-loading"]')?.textContent ?? "", /当前考试课程/);
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-today"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "—");
				assert.doesNotMatch(document.querySelector('[data-testid="home-stats-section"]')?.textContent ?? "", /1 \/ 2|2 \/ 3/);
				resolveScoped(Response.json(scopedSnapshot));
				await flush();
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "2");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-today"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "2 / 3");
			},
		);
	});

	it("home plan handoff carries backend question, encoded id, non-preset minutes and no-question link", async () => {
		const snapshot = makeHomeSnapshot({
			minutes: 25,
			date: "2026-12-27",
			courses: [
				{ id: "c1", title: "微积分", goal: "", minutes: 25, createdAt: 1 },
				{ id: "c2", title: "线性代数", goal: "", minutes: 25, createdAt: 2 },
			],
			topics: [
				{ id: "t1", courseId: "c1", title: "平均速度", stage: "guided", attempts: 2, independentCorrect: 0, activeErrors: 1, reason: "先订正错题", prerequisites: [] },
				{ id: "t3", courseId: "c2", title: "线性无关", stage: "new", attempts: 0, independentCorrect: 0, activeErrors: 0, reason: "开始学习", prerequisites: [] },
			],
			plan: [
				{ topicId: "t1", title: "平均速度", kind: "repair", reason: "先订正第一题", minutes: 5, questionId: "q_first" },
				{ topicId: "t1", title: "平均速度", kind: "check", reason: "后端指定第二题", minutes: 5, questionId: "q/2 题" },
				{ topicId: "t3", title: "线性无关", kind: "learn", reason: "暂无题，可现场生成", minutes: 15 },
			],
			stats: {
				masteredToday: 0,
				masteredWeek: 1,
				correctedToday: 0,
				due: 1,
				openErrors: 1,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
			openErrorsByCourse: { c1: 1, c2: 0 },
		});

		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(snapshot),
			},
			async ({ document }) => {
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "returning");
				assert.equal(
					document.querySelector('[data-testid="home-plan-start"]')?.getAttribute("href"),
					"/review?topic=t1&question=q_first&minutes=25",
				);
				const secondTask = document.querySelector(
					'[data-testid="home-plan-list"] a[href="/review?topic=t1&question=q%2F2%20%E9%A2%98&minutes=25"]',
				);
				assert.ok(secondTask, "后端指定的第二题需按题号编码原样传到复习页");
				const noQuestion = document.querySelector('[data-testid="home-plan-list"] a[href="/review?topic=t3&minutes=25"]');
				assert.ok(noQuestion, "无题任务仍保留可执行的知识点入口");
				assert.equal(
					new URL(noQuestion.getAttribute("href") ?? "", "http://localhost").searchParams.has("question"),
					false,
				);
				assert.equal(
					document.querySelector('[data-testid="home-plan-full-link"]')?.getAttribute("href"),
					"/review?minutes=25",
				);
			},
		);
	});

	it("exam plan with a single task matches its heading and preserves exam course and minutes in links", async () => {
		const examCourse = { id: "exam-c", title: "线代期末", goal: "", examDate: "2027-01-05", minutes: 25, createdAt: 1 };
		const otherCourse = { id: "other-c", title: "概率期末", goal: "", examDate: "2027-02-01", minutes: 30, createdAt: 2 };
		const examTopic = { id: "e1", courseId: "exam-c", title: "特征值", stage: "guided" as const, attempts: 2, independentCorrect: 0, activeErrors: 1, reason: "优先订正", prerequisites: [] };
		const otherTopic = { id: "o1", courseId: "other-c", title: "条件概率", stage: "guided" as const, attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "其他课程", prerequisites: [] };
		const globalSnapshot = makeHomeSnapshot({
			minutes: 25,
			date: "2026-12-27",
			courses: [examCourse, otherCourse],
			topics: [examTopic, otherTopic],
			plan: [
				{ topicId: "o1", title: "条件概率", kind: "repair", reason: "不应出现", minutes: 5, questionId: "q-other" },
				{ topicId: "e1", title: "特征值", kind: "repair", reason: "本课任务", minutes: 10, questionId: "q/题 2" },
			],
			stats: {
				masteredToday: 0,
				masteredWeek: 1,
				correctedToday: 0,
				due: 2,
				openErrors: 1,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
			openErrorsByCourse: { "exam-c": 1, "other-c": 0 },
		});
		const scopedSnapshot = {
			...globalSnapshot,
			courses: [examCourse],
			topics: [examTopic],
			plan: [globalSnapshot.plan[1]!],
			openErrorsByCourse: { "exam-c": 1 },
		};

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					return Response.json(courseId ? scopedSnapshot : globalSnapshot);
				},
			},
			async ({ document, flush }) => {
				await flush();
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "exam");
				const heading = document.querySelector('[data-testid="home-exam-tasks"] h2');
				assert.equal(heading?.textContent?.trim(), "一项优先任务");
				assert.doesNotMatch(heading?.textContent ?? "", /三项/);
				const taskLinks = [...document.querySelectorAll('[data-testid="home-exam-tasks"] ol a')];
				assert.deepEqual(
					taskLinks.map((link) => link.getAttribute("href")),
					["/review?topic=e1&question=q%2F%E9%A2%98%202&minutes=25&course=exam-c"],
				);
				assert.equal(
					document.querySelector('[data-testid="home-exam-courses-link"]')?.getAttribute("href"),
					"/review?course=exam-c&minutes=25",
				);
				assert.equal(
					document.querySelector('[data-testid="home-exam-sim-link"]')?.getAttribute("href"),
					"/review?mode=exam&course=exam-c&minutes=25",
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

	it("exam scope with archived history: single active exam course refetches scoped snapshot so weekly mastery, detail, correction and delayed review exclude archived courses", async () => {
		const mathCourse = { id: "math-calc", title: "高等数学·微分学", goal: "稳过期末", examDate: "2027-01-08", minutes: 30, createdAt: 1 };
		const mathTopic = {
			id: "t_cont",
			courseId: "math-calc",
			title: "判断函数在一点是否连续",
			stage: "mastered" as const,
			attempts: 4,
			independentCorrect: 4,
			activeErrors: 0,
			reason: "",
			prerequisites: [],
		};
		// 复现真实归档场景：在学课仅剩一门考试课，但另两门已归档，全局 view=home 带 hasArchivedHistory: true 且数字混入归档历史。
		const globalArchivedPolluted = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [mathCourse],
			topics: [mathTopic],
			plan: [{ topicId: "t_cont", title: mathTopic.title, kind: "review", reason: "到期复习", minutes: 10 }],
			stats: {
				masteredToday: 1,
				masteredWeek: 14,
				correctedToday: 3,
				due: 4,
				openErrors: 1,
				delayedCorrect: 17,
				delayedTotal: 17,
			},
			openErrorsByCourse: { "math-calc": 1 },
			hasArchivedHistory: true,
		});
		// 按 courseId 筛选后的快照不带 hasArchivedHistory，所有统计仅限考试课。
		const scopedExamOnly = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [mathCourse],
			topics: [mathTopic],
			plan: [{ topicId: "t_cont", title: mathTopic.title, kind: "review", reason: "到期复习", minutes: 10 }],
			stats: {
				masteredToday: 0,
				masteredWeek: 12,
				correctedToday: 1,
				due: 2,
				openErrors: 1,
				delayedCorrect: 12,
				delayedTotal: 12,
			},
			openErrorsByCourse: { "math-calc": 1 },
		});
		let resolveScoped!: (res: Response) => void;
		const pendingScoped = new Promise<Response>((resolve) => {
			resolveScoped = resolve;
		});
		const learningRequests: string[] = [];
		const masteryRequests: string[] = [];

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					learningRequests.push(url);
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					if (courseId === "math-calc") return pendingScoped;
					return Response.json(globalArchivedPolluted);
				},
				masteryResponse: (url) => {
					masteryRequests.push(url);
					return Response.json(makeMasteryReport({
						date: "2026-12-27",
						from: "2026-12-21",
						total: 12,
						nextOffset: 10,
						items: [makeMasteryItem({
							topicId: "t_cont",
							topicTitle: "判断函数在一点是否连续",
							courseId: "math-calc",
							courseTitle: "高等数学·微分学",
						})],
					}));
				},
			},
			async ({ document, flush }) => {
				await flush();
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "exam");
				assert.equal(learningRequests.length, 2, "单门考试课含归档历史时必须自动发起 scoped 拉取");
				assert.equal(new URL(learningRequests[1]!, "http://localhost").searchParams.get("courseId"), "math-calc");
				// scoped 未返回前绝不闪现全局 14 / 3 / 17/17，也不提前挂出明细按钮。
				assert.ok(document.querySelector('[data-testid="home-stats-loading"]'));
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-today"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="weekly-mastery-toggle"]'), null);

				resolveScoped(Response.json(scopedExamOnly));
				await flush();
				// scoped 返回后，7 天新增数字、今日订正、待复习、今日新掌握与延迟复习全部只看考试课。
				assert.equal(document.querySelector('[data-testid="home-stats-loading"]'), null);
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "12");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "2");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-today"]')?.textContent?.trim(), "0");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "12 / 12");
				assert.doesNotMatch(document.querySelector('[data-testid="home-stats-section"]')?.textContent ?? "", /14|17 \/ 17/);

				// 点开 7 天新增明细：请求带上 courseId=math-calc，明细总数 12 与首页数字 12 一致。
				const toggle = document.querySelector('[data-testid="weekly-mastery-toggle"]') as HTMLButtonElement | null;
				assert.ok(toggle);
				await act(async () => { toggle.click(); });
				await flush();
				assert.equal(masteryRequests.length, 1);
				assert.deepEqual(
					new URL(masteryRequests[0]!, "http://localhost").searchParams.getAll("courseId"),
					["math-calc"],
				);
				assert.match(document.querySelector('[data-testid="weekly-mastery-panel"]')?.textContent ?? "", /共 12 个知识点/);
			},
		);
	});

	it("exam scope with archived history: zero exam stats never flash archived non-zero numbers and show zero-mastery help", async () => {
		const mathCourse = { id: "math-zero", title: "概率论期末", goal: "", examDate: "2027-01-08", minutes: 30, createdAt: 1 };
		const globalWithArchived = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [mathCourse],
			topics: [{ id: "p1", courseId: "math-zero", title: "条件概率", stage: "new", attempts: 0, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] }],
			stats: {
				masteredToday: 2,
				masteredWeek: 5,
				correctedToday: 3,
				due: 1,
				openErrors: 0,
				delayedCorrect: 6,
				delayedTotal: 7,
			},
			openErrorsByCourse: { "math-zero": 0 },
			hasArchivedHistory: true,
		});
		const scopedZero = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [mathCourse],
			topics: globalWithArchived.topics,
			stats: {
				masteredToday: 0,
				masteredWeek: 0,
				correctedToday: 0,
				due: 0,
				openErrors: 0,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
			openErrorsByCourse: { "math-zero": 0 },
		});
		let resolveScoped!: (res: Response) => void;
		const pendingScoped = new Promise<Response>((resolve) => {
			resolveScoped = resolve;
		});

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					return courseId === "math-zero" ? pendingScoped : Response.json(globalWithArchived);
				},
			},
			async ({ document, flush }) => {
				await flush();
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="weekly-mastery-toggle"]'), null);
				assert.equal(document.querySelector('[data-testid="weekly-mastery-zero-help-toggle"]'), null);

				resolveScoped(Response.json(scopedZero));
				await flush();
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "0");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "0");
				assert.equal(document.querySelector('[data-testid="home-stat-due"]')?.textContent?.trim(), "0");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-today"]')?.textContent?.trim(), "0");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "0 / 0");
				assert.equal(document.querySelector('[data-testid="weekly-mastery-toggle"]'), null);
				assert.ok(document.querySelector('[data-testid="weekly-mastery-zero-help-toggle"]'));
			},
		);
	});

	it("exam scope with archived history: scope failure or abnormal archived payload never flashes archived stats and never retries infinitely", async () => {
		const mathCourse = { id: "math-fail", title: "高数期末", goal: "", examDate: "2027-01-08", minutes: 30, createdAt: 1 };
		const globalWithArchived = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [mathCourse],
			topics: [{ id: "m1", courseId: "math-fail", title: "泰勒公式", stage: "guided", attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] }],
			stats: {
				masteredToday: 1,
				masteredWeek: 14,
				correctedToday: 3,
				due: 2,
				openErrors: 0,
				delayedCorrect: 17,
				delayedTotal: 17,
			},
			openErrorsByCourse: { "math-fail": 0 },
			hasArchivedHistory: true,
		});

		// 反例 1：scoped 请求返回 500 -> 显示范围错误，统计保持 "—"，绝不回退显示全局 14，且只请求一次不循环。
		let scopedCalls500 = 0;
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					if (courseId === "math-fail") {
						scopedCalls500 += 1;
						return new Response("Server Error", { status: 500 });
					}
					return Response.json(globalWithArchived);
				},
			},
			async ({ document, flush }) => {
				await flush(80);
				assert.equal(scopedCalls500, 1, "scoped 失败后不得无限重试");
				assert.equal(document.querySelector('[data-testid="home-stats-loading"]'), null);
				assert.ok(document.querySelector('[data-testid="home-stats-error"]'));
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "—");
				assert.doesNotMatch(document.querySelector('[data-testid="home-stats-section"]')?.textContent ?? "", /14|17 \/ 17/);
			},
		);

		// 反例 2：scoped 响应异常仍携带 hasArchivedHistory: true -> 拒绝落地，报错且不卡永久加载、不闪现 14、不循环。
		let scopedCallsPolluted = 0;
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async (url) => {
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					if (courseId === "math-fail") {
						scopedCallsPolluted += 1;
						return Response.json(globalWithArchived);
					}
					return Response.json(globalWithArchived);
				},
			},
			async ({ document, flush }) => {
				await flush(80);
				assert.equal(scopedCallsPolluted, 1, "异常带归档历史的 scoped 响应不得触发无限重试");
				assert.equal(document.querySelector('[data-testid="home-stats-loading"]'), null, "异常响应后不应卡在永久加载态");
				assert.ok(document.querySelector('[data-testid="home-stats-error"]'));
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "—");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "—");
				assert.doesNotMatch(document.querySelector('[data-testid="home-stats-section"]')?.textContent ?? "", /14|17 \/ 17/);
			},
		);
	});

	it("exam scope with archived history: background refresh, course switch, archive/restore and stale responses stay scoped", async () => {
		const source = createControlledSource();
		const mathCourse = { id: "math-exam", title: "高等数学·微分学", goal: "", examDate: "2027-01-10", minutes: 30, createdAt: 1 };
		const physicsCourse = { id: "physics-exam", title: "大学物理期末", goal: "", examDate: "2027-01-04", minutes: 30, createdAt: 2 };
		const plainCourse = { id: "plain-course", title: "线性代数日常", goal: "", minutes: 30, createdAt: 3 };
		const mathTopic = { id: "m1", courseId: "math-exam", title: "洛必达法则", stage: "mastered" as const, attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] };
		const physicsTopic = { id: "p1", courseId: "physics-exam", title: "动量守恒", stage: "mastered" as const, attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] };
		const plainTopic = { id: "pl1", courseId: "plain-course", title: "矩阵秩", stage: "guided" as const, attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] };

		type Phase =
			| "initial-math"
			| "bg-math-updated"
			| "bg-scoped-fail"
			| "bg-scoped-archived-anomaly"
			| "restored-physics"
			| "rearchived-physics"
			| "archived-all-exams";
		let phase: Phase = "initial-math";
		const requests: string[] = [];

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				source,
				learningResponse: async (url) => {
					requests.push(url);
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					if (phase === "archived-all-exams") {
						// 考试课全部归档、仅剩非考试课且含归档历史 -> 回访态保留全局归档统计，无需 scoped 请求。
						assert.equal(courseId, null);
						return Response.json(makeHomeSnapshot({
							date: "2026-12-27",
							courses: [plainCourse],
							topics: [plainTopic],
							plan: [{ topicId: "pl1", title: "矩阵秩", kind: "learn", reason: "继续学习", minutes: 15 }],
							stats: { masteredToday: 1, masteredWeek: 18, correctedToday: 4, due: 1, openErrors: 0, delayedCorrect: 20, delayedTotal: 22 },
							openErrorsByCourse: { "plain-course": 0 },
							hasArchivedHistory: true,
						}));
					}
					if (phase === "restored-physics") {
						if (courseId === "physics-exam") {
							return Response.json(makeHomeSnapshot({
								date: "2026-12-27",
								courses: [physicsCourse],
								topics: [physicsTopic],
								stats: { masteredToday: 1, masteredWeek: 4, correctedToday: 0, due: 1, openErrors: 0, delayedCorrect: 4, delayedTotal: 5 },
								openErrorsByCourse: { "physics-exam": 0 },
							}));
						}
						// 归档恢复了更近的物理考试课（另仍有第 3 门归档课），自动切课并限定到 physics-exam。
						return Response.json(makeHomeSnapshot({
							date: "2026-12-27",
							courses: [mathCourse, physicsCourse],
							topics: [mathTopic, physicsTopic],
							stats: { masteredToday: 5, masteredWeek: 20, correctedToday: 5, due: 5, openErrors: 0, delayedCorrect: 25, delayedTotal: 25 },
							openErrorsByCourse: { "math-exam": 0, "physics-exam": 0 },
							hasArchivedHistory: true,
						}));
					}
					if (courseId === "math-exam") {
						if (phase === "bg-scoped-fail") return new Response("Upstream Error", { status: 500 });
						if (phase === "bg-scoped-archived-anomaly") {
							return Response.json(makeHomeSnapshot({
								date: "2026-12-27",
								courses: [mathCourse],
								topics: [mathTopic],
								stats: { masteredToday: 9, masteredWeek: 99, correctedToday: 9, due: 9, openErrors: 0, delayedCorrect: 99, delayedTotal: 99 },
								openErrorsByCourse: { "math-exam": 0 },
								hasArchivedHistory: true,
							}));
						}
						const updated = phase === "bg-math-updated" || phase === "rearchived-physics";
						return Response.json(makeHomeSnapshot({
							date: "2026-12-27",
							courses: [mathCourse],
							topics: [mathTopic],
							stats: {
								masteredToday: updated ? 1 : 0,
								masteredWeek: updated ? 13 : 12,
								correctedToday: updated ? 2 : 1,
								due: 1,
								openErrors: 0,
								delayedCorrect: updated ? 13 : 12,
								delayedTotal: updated ? 13 : 12,
							},
							openErrorsByCourse: { "math-exam": 0 },
						}));
					}
					// 全局 view=home：仅剩 math-exam 一门可见课，但带 hasArchivedHistory: true。
					return Response.json(makeHomeSnapshot({
						date: "2026-12-27",
						courses: [mathCourse],
						topics: [mathTopic],
						stats: { masteredToday: 3, masteredWeek: 15, correctedToday: 5, due: 3, openErrors: 0, delayedCorrect: 19, delayedTotal: 19 },
						openErrorsByCourse: { "math-exam": 0 },
						hasArchivedHistory: true,
					}));
				},
			},
			async ({ document, flush }) => {
				await flush();
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "12");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "1");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "12 / 12");

				// 1. 背景刷新遇到单门考试课 + hasArchivedHistory: true，先全局再 scoped 原子提交，不闪现 15。
				requests.length = 0;
				phase = "bg-math-updated";
				await act(async () => { source.push("learning-changed", {}); });
				await flush(110);
				assert.equal(requests.length, 2);
				assert.equal(new URL(requests[0]!, "http://localhost").searchParams.get("courseId"), null);
				assert.equal(new URL(requests[1]!, "http://localhost").searchParams.get("courseId"), "math-exam");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "13");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "2");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "13 / 13");

				// 2. 背景 scoped 失败与异常带 hasArchivedHistory: true：均保留原值 13，不闪现 15/99，不循环重试。
				requests.length = 0;
				phase = "bg-scoped-fail";
				await act(async () => { source.push("learning-changed", {}); });
				await flush(110);
				assert.equal(requests.length, 2);
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "13");
				assert.equal(document.querySelector('[data-testid="home-stats-error"]'), null);

				requests.length = 0;
				phase = "bg-scoped-archived-anomaly";
				await act(async () => { source.push("learning-changed", {}); });
				await flush(140);
				assert.equal(requests.length, 2, "异常带归档历史的背景响应不得循环重试");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "13");

				// 3. 归档恢复更近的物理考试课：切课并限定统计到 physics-exam。
				requests.length = 0;
				phase = "restored-physics";
				await act(async () => { source.push("learning-changed", {}); });
				await flush(110);
				assert.equal(requests.length, 2);
				assert.equal(new URL(requests[1]!, "http://localhost").searchParams.get("courseId"), "physics-exam");
				assert.match(document.querySelector("h1")?.textContent ?? "", /大学物理期末/);
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "4");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "4 / 5");

				// 4. 物理课再次归档后只剩数学课 + hasArchivedHistory: true：切回数学课并限定统计。
				requests.length = 0;
				phase = "rearchived-physics";
				await act(async () => { source.push("learning-changed", {}); });
				await flush(110);
				assert.equal(requests.length, 2);
				assert.equal(new URL(requests[1]!, "http://localhost").searchParams.get("courseId"), "math-exam");
				assert.match(document.querySelector("h1")?.textContent ?? "", /高等数学·微分学/);
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "13");

				// 5. 考试课归档后只剩普通课（带 hasArchivedHistory: true）：切回回访态且只需 1 次全局请求。
				requests.length = 0;
				phase = "archived-all-exams";
				await act(async () => { source.push("learning-changed", {}); });
				await flush(110);
				assert.equal(requests.length, 1);
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "returning");
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "18");
			},
		);
	});

	it("exam scope with archived history: stale background scoped response resolving after a newer minutes switch is discarded", async () => {
		const source = createControlledSource();
		const mathCourse = { id: "math-stale", title: "高等数学·微分学", goal: "", examDate: "2027-01-08", minutes: 30, createdAt: 1 };
		const mathTopic = { id: "m1", courseId: "math-stale", title: "隐函数求导", stage: "mastered" as const, attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] };
		const globalWithArchived = makeHomeSnapshot({
			date: "2026-12-27",
			minutes: 30,
			courses: [mathCourse],
			topics: [mathTopic],
			stats: { masteredToday: 1, masteredWeek: 14, correctedToday: 3, due: 2, openErrors: 0, delayedCorrect: 17, delayedTotal: 17 },
			openErrorsByCourse: { "math-stale": 0 },
			hasArchivedHistory: true,
		});
		let scopedCalls = 0;
		let resolveSlowBgScoped!: (res: Response) => void;
		const slowBgScoped = new Promise<Response>((resolve) => {
			resolveSlowBgScoped = resolve;
		});

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				source,
				learningResponse: async (url) => {
					const params = new URL(url, "http://localhost").searchParams;
					const courseId = params.get("courseId");
					const minutes = params.get("minutes");
					if (courseId === "math-stale" && minutes === "15") {
						return Response.json(makeHomeSnapshot({
							date: "2026-12-27",
							minutes: 15,
							courses: [mathCourse],
							topics: [mathTopic],
							stats: { masteredToday: 0, masteredWeek: 12, correctedToday: 2, due: 1, openErrors: 0, delayedCorrect: 12, delayedTotal: 12 },
							openErrorsByCourse: { "math-stale": 0 },
						}));
					}
					if (courseId === "math-stale") {
						scopedCalls += 1;
						if (scopedCalls === 1) {
							return Response.json(makeHomeSnapshot({
								date: "2026-12-27",
								minutes: 30,
								courses: [mathCourse],
								topics: [mathTopic],
								stats: { masteredToday: 0, masteredWeek: 11, correctedToday: 1, due: 1, openErrors: 0, delayedCorrect: 11, delayedTotal: 11 },
								openErrorsByCourse: { "math-stale": 0 },
							}));
						}
						// 第二次是背景刷新发起的 scoped 请求，挂起模拟慢响应。
						return slowBgScoped;
					}
					return Response.json(globalWithArchived);
				},
			},
			async ({ document, flush }) => {
				await flush();
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "11");

				// 触发背景刷新：全局带 hasArchivedHistory: true，随后发起慢 scoped 请求。
				await act(async () => { source.push("learning-changed", {}); });
				await flush(110);
				assert.equal(scopedCalls, 2, "背景刷新应已发出 scoped 请求并处于在途状态");

				// 慢背景 scoped 尚未返回，用户切到 15 分钟并立即拿到最新 scoped 结果。
				const btn15 = [...document.querySelectorAll('[data-testid="home-time-selector"] button')].find(
					(el) => el.textContent?.includes("15 分钟"),
				) as HTMLButtonElement | undefined;
				assert.ok(btn15);
				assert.equal(btn15.disabled, false);
				await act(async () => { btn15.click(); });
				await flush();
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "12");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "2");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "12 / 12");
				assert.equal(btn15.getAttribute("aria-checked"), "true");

				// 迟到的旧背景 scoped 响应此时才回来：必须丢弃，不得覆盖 12 / 2 / 12/12 与 15 分钟。
				await act(async () => {
					resolveSlowBgScoped(Response.json(makeHomeSnapshot({
						date: "2026-12-27",
						minutes: 30,
						courses: [mathCourse],
						topics: [mathTopic],
						stats: { masteredToday: 9, masteredWeek: 99, correctedToday: 9, due: 9, openErrors: 0, delayedCorrect: 99, delayedTotal: 99 },
						openErrorsByCourse: { "math-stale": 0 },
					})));
				});
				await flush();
				assert.equal(document.querySelector('[data-testid="home-stat-mastered-week"]')?.textContent?.trim(), "12");
				assert.equal(document.querySelector('[data-testid="home-stat-corrected-today"]')?.textContent?.trim(), "2");
				assert.equal(document.querySelector('[data-testid="home-stat-delayed"]')?.textContent?.trim(), "12 / 12");
				assert.equal(btn15.getAttribute("aria-checked"), "true");
			},
		);
	});
});

interface TestMasteryItem {
	topicId: string;
	topicTitle: string;
	courseId: string;
	courseTitle: string;
	archived: boolean;
	stage: string;
	activeErrors: number;
	firstMasteredAt: number;
	independentAt?: number;
	variantAt?: number;
	dueAt?: number;
}

interface TestMasteryReport {
	date: string;
	from: string;
	total: number;
	nextOffset: number | null;
	items: TestMasteryItem[];
}

function makeMasteryItem(overrides: Record<string, unknown> = {}): TestMasteryItem {
	return {
		topicId: "topic_1",
		topicTitle: "条件概率",
		courseId: "c1",
		courseTitle: "高等数学",
		archived: false,
		stage: "mastered",
		activeErrors: 0,
		firstMasteredAt: Date.parse("2026-12-30T03:00:00.000Z"),
		...overrides,
	} as TestMasteryItem;
}

function makeMasteryReport(overrides: Record<string, unknown> = {}): TestMasteryReport {
	return {
		date: "2027-01-05",
		from: "2026-12-30",
		total: 1,
		nextOffset: null,
		items: [makeMasteryItem()],
		...overrides,
	} as TestMasteryReport;
}

function makeReturningMasterySnapshot(masteredWeek: number) {
	return makeHomeSnapshot({
		date: "2027-01-05",
		courses: [{ id: "c1", title: "高等数学", goal: "", minutes: 30, createdAt: 1 }],
		stats: {
			masteredToday: 1,
			masteredWeek,
			correctedToday: 0,
			due: 0,
			openErrors: 0,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
		openErrorsByCourse: { c1: 0 },
	});
}

function createControlledSource(): NotifySource & {
	push(name: string, payload: unknown): void;
	open(): void;
} {
	const events = new Map<string, Set<(data: string) => void>>();
	const opens = new Set<() => void>();
	return {
		close() {},
		onOpen(cb) { opens.add(cb); },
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

describe("weekly mastery explorer contracts and UI", () => {
	it("builds scoped endpoint URLs and strictly validates the shared report contract", () => {
		const ordinary = buildWeeklyMasteryUrl({ timeZone: "Asia/Shanghai", offset: 0, limit: 10 });
		assert.equal(ordinary, `${WEEKLY_MASTERY_API_PATH}?timeZone=Asia%2FShanghai&offset=0&limit=10`);
		const scoped = buildWeeklyMasteryUrl({ timeZone: "UTC", courseId: "math/exam 1", offset: 20 });
		assert.equal(scoped, `${WEEKLY_MASTERY_API_PATH}?timeZone=UTC&courseId=math%2Fexam+1&offset=20&limit=10`);

		const valid = parseWeeklyMasteryReport(makeMasteryReport({
			items: [
				makeMasteryItem(),
				makeMasteryItem({ topicId: "topic_missing", archived: true, stage: "guided", activeErrors: 2 }),
			],
		}));
		assert.ok(valid);
		assert.equal(valid.items[1]?.independentAt, undefined);
		assert.equal(valid.items[1]?.variantAt, undefined);
		assert.equal(valid.items[1]?.dueAt, undefined);

		assert.equal(parseWeeklyMasteryReport(null), null);
		assert.equal(parseWeeklyMasteryReport(makeMasteryReport({ date: "2026-02-31" })), null);
		assert.equal(parseWeeklyMasteryReport(makeMasteryReport({ total: -1 })), null);
		assert.equal(parseWeeklyMasteryReport(makeMasteryReport({ nextOffset: "10" })), null);
		assert.equal(parseWeeklyMasteryReport(makeMasteryReport({
			items: [makeMasteryItem({ stage: "not-a-stage" })],
		})), null);
		assert.equal(parseWeeklyMasteryReport(makeMasteryReport({
			items: [makeMasteryItem({ independentAt: "2026-12-20" })],
		})), null);
		assert.equal(parseWeeklyMasteryReport(makeMasteryReport({ items: [makeMasteryItem({ archived: "no" })] })), null);

		const report = valid;
		assert.equal(weeklyMasteryReportMatchesCourse(report, "c1"), true);
		assert.equal(weeklyMasteryReportMatchesCourse(report, null), true);
		assert.equal(weeklyMasteryReportMatchesCourse(report, "other"), false);

		assert.equal(describeWeeklyMasteryState({ stage: "mastered", activeErrors: 0 }).label, "仍掌握");
		assert.equal(describeWeeklyMasteryState({ stage: "mastered", activeErrors: 1 }).label, "需要订正");
		assert.equal(describeWeeklyMasteryState({ stage: "transfer", activeErrors: 0 }).label, "尚未稳定掌握");
		assert.equal(
			formatWeeklyMasteryTimestamp(Date.parse("2027-01-05T08:09:00.000Z"), "UTC"),
			"2027-01-05 08:09",
		);
		assert.deepEqual(
			describeWeeklyMasteryNextReview({ dueAt: Date.parse("2027-01-05T08:09:00.000Z"), activeErrors: 1 }, "UTC"),
			{ text: "2027-01-05 08:09", tone: "normal" },
		);
		assert.deepEqual(
			describeWeeklyMasteryNextReview({ dueAt: undefined, activeErrors: 2 }, "UTC"),
			{ text: "先订正错题", tone: "stuck" },
		);
		assert.deepEqual(
			describeWeeklyMasteryNextReview({ dueAt: undefined, activeErrors: 0 }, "UTC"),
			{ text: "暂未安排", tone: "muted" },
		);
		assert.doesNotMatch(WEEKLY_MASTERY_CRITERIA_TEXT, /缺失的证据不计入|[;；]/);
	});

	it("classifies request errors, trusts only known 409 codes, and never leaks status codes or raw server text", async () => {
		const pendingFetch = ((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener("abort", () => {
				reject(new DOMException("aborted", "AbortError"));
			});
		})) as typeof fetch;
		const timedOut = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: pendingFetch,
			timeoutMs: 15,
		});
		assert.equal(timedOut.ok, false);
		if (!timedOut.ok) assert.equal(timedOut.kind, "timeout");

		const controller = new AbortController();
		const abortedPromise = fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: pendingFetch,
			timeoutMs: 500,
			signal: controller.signal,
		});
		controller.abort();
		const aborted = await abortedPromise;
		assert.equal(aborted.ok, false);
		if (!aborted.ok) assert.equal(aborted.kind, "aborted");

		const invalid = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: (async () => Response.json({ date: "2027-01-05" })) as unknown as typeof fetch,
			timeoutMs: 100,
		});
		assert.equal(invalid.ok, false);
		if (!invalid.ok) assert.equal(invalid.kind, "invalid");

		// 404 不透传任意服务端文本，且即使携带 409 受信码也绝不误判为 409 升级提示。
		const httpError = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: (async () => Response.json({ code: "upgrade_ledger", error: "Error: archived at /srv/db" }, { status: 404 })) as unknown as typeof fetch,
			timeoutMs: 100,
		});
		assert.deepEqual(httpError, { ok: false, kind: "http", status: 404 });

		const upgradeLedger = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: (async () => Response.json({ code: "upgrade_ledger", error: "SQLITE_SCHEMA v6" }, { status: 409 })) as unknown as typeof fetch,
			timeoutMs: 100,
		});
		assert.deepEqual(upgradeLedger, { ok: false, kind: "http", status: 409, code: "upgrade_ledger" });

		const upgradeApp = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: (async () => Response.json({ code: "upgrade_app", error: "schema too new" }, { status: 409 })) as unknown as typeof fetch,
			timeoutMs: 100,
		});
		assert.deepEqual(upgradeApp, { ok: false, kind: "http", status: 409, code: "upgrade_app" });

		const unknownConflict = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: (async () => Response.json({ code: "arbitrary_code", error: "Error stack trace" }, { status: 409 })) as unknown as typeof fetch,
			timeoutMs: 100,
		});
		assert.deepEqual(unknownConflict, { ok: false, kind: "http", status: 409 });

		const nonJsonConflict = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: (async () => new Response("<html>409</html>", { status: 409 })) as unknown as typeof fetch,
			timeoutMs: 100,
		});
		assert.deepEqual(nonJsonConflict, { ok: false, kind: "http", status: 409 });

		const malformed = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: (async () => new Response("{bad", { headers: { "content-type": "application/json" } })) as unknown as typeof fetch,
			timeoutMs: 100,
		});
		assert.equal(malformed.ok, false);
		if (!malformed.ok) assert.equal(malformed.kind, "invalid");

		const html = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: (async () => new Response("<html></html>", { headers: { "content-type": "text/html" } })) as unknown as typeof fetch,
			timeoutMs: 100,
		});
		assert.equal(html.ok, false);
		if (!html.ok) assert.equal(html.kind, "invalid");

		const network = await fetchWeeklyMasteryPage("/api/huoran/learning/mastery", {
			fetchImpl: (async () => { throw new TypeError("offline"); }) as unknown as typeof fetch,
			timeoutMs: 100,
		});
		assert.equal(network.ok, false);
		if (!network.ok) assert.equal(network.kind, "network");

		const cases = [
			{ input: { ok: false as const, kind: "http" as const, status: 400 }, retryable: false, match: /检查时间和当前课程/ },
			{ input: { ok: false as const, kind: "http" as const, status: 403 }, retryable: false, match: /当前环境不可查看个人/ },
			{ input: { ok: false as const, kind: "http" as const, status: 404 }, retryable: false, match: /课程已归档或不可用/ },
			{ input: { ok: false as const, kind: "http" as const, status: 409, code: "upgrade_ledger" as const }, retryable: false, match: /打开课程页.*升级/ },
			{ input: { ok: false as const, kind: "http" as const, status: 409, code: "upgrade_app" as const }, retryable: false, match: /升级豁然/ },
			{ input: { ok: false as const, kind: "http" as const, status: 409 }, retryable: false, match: /暂时无法查看/ },
			{ input: { ok: false as const, kind: "http" as const, status: 422 }, retryable: false, match: /暂时无法查看/ },
			{ input: { ok: false as const, kind: "http" as const, status: 408 }, retryable: true, match: /超时/ },
			{ input: { ok: false as const, kind: "http" as const, status: 500 }, retryable: true, match: /稍后重试/ },
			{ input: { ok: false as const, kind: "http" as const, status: 503 }, retryable: true, match: /稍后重试/ },
			{ input: { ok: false as const, kind: "timeout" as const }, retryable: true, match: /超时/ },
			{ input: { ok: false as const, kind: "network" as const }, retryable: true, match: /网络后重试/ },
			{ input: { ok: false as const, kind: "invalid" as const }, retryable: true, match: /重试/ },
		];
		for (const item of cases) {
			const notice = classifyWeeklyMasteryRequestError(item.input);
			assert.equal(notice.retryable, item.retryable);
			assert.equal(describeWeeklyMasteryRequestError(item.input), notice.message);
			assert.match(notice.message, item.match);
			assert.doesNotMatch(notice.message, /\b[45]\d{2}\b|[;；]|upgrade_ledger|upgrade_app/i);
		}
	});

	it("zero mastery offers a 44px keyboard-expandable explanation and never requests by default", async () => {
		const masteryRequests: string[] = [];
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(makeReturningMasterySnapshot(0)),
				masteryResponse: (url) => {
					masteryRequests.push(url);
					return Response.json(makeMasteryReport());
				},
			},
			async ({ document, fetchedUrls }) => {
				assert.equal(document.querySelector("[data-testid=\"home-stat-mastered-week\"]")?.textContent?.trim(), "0");
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-toggle\"]"), null);
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-panel\"]"), null);
				assert.equal(masteryRequests.length, 0);
				assert.equal(fetchedUrls.some((url) => url.startsWith("/api/huoran/learning/mastery")), false);
				const label = [...document.querySelectorAll("[data-testid=\"home-stats-section\"] dt")]
					.find((node) => node.textContent?.trim() === "7 天新增掌握");
				assert.match(label?.getAttribute("title") ?? "", /独立答对/);
				assert.match(label?.getAttribute("title") ?? "", /变式/);
				assert.match(label?.getAttribute("title") ?? "", /至少 7 天/);

				const help = document.getElementById("weekly-mastery-zero-help");
				assert.ok(help);
				assert.match(help.textContent ?? "", /7 天新增掌握为 0/);
				assert.match(help.textContent ?? "", /独立答对/);
				assert.match(help.textContent ?? "", /首次通过复习/);
				assert.doesNotMatch(help.textContent ?? "", /缺失的证据不计入|[;；]/);
				assert.equal(help.className.includes("sr-only"), false);
				assert.equal(help.hasAttribute("hidden"), true);

				const helpToggle = document.querySelector("[data-testid=\"weekly-mastery-zero-help-toggle\"]") as HTMLButtonElement | null;
				assert.ok(helpToggle);
				assert.equal(helpToggle.tagName, "BUTTON");
				assert.equal(helpToggle.getAttribute("type"), "button");
				assert.equal(helpToggle.getAttribute("aria-expanded"), "false");
				assert.equal(helpToggle.getAttribute("aria-controls"), "weekly-mastery-zero-help");
				assert.ok((helpToggle.className ?? "").includes("min-h-11"), "mobile touch target stays 44px");
				assert.match(helpToggle.textContent ?? "", /如何达到掌握/);
				assert.doesNotMatch(helpToggle.textContent ?? "", /点击查看/);
				assert.equal(helpToggle.hasAttribute("disabled"), false);

				for (const dl of document.querySelectorAll("[data-testid=\"home-stats-section\"] dl")) {
					for (const child of [...dl.children]) {
						assert.ok(child.tagName === "DT" || child.tagName === "DD", `dl direct children must be dt/dd, got ${child.tagName}`);
					}
				}

				await act(async () => { helpToggle.click(); });
				assert.equal(helpToggle.getAttribute("aria-expanded"), "true");
				assert.equal(help.hasAttribute("hidden"), false);
				assert.equal(masteryRequests.length, 0, "expanding local help must not fetch mastery");
				assert.equal(fetchedUrls.some((url) => url.startsWith("/api/huoran/learning/mastery")), false);
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-panel\"]"), null);

				await act(async () => { helpToggle.click(); });
				assert.equal(helpToggle.getAttribute("aria-expanded"), "false");
				assert.equal(help.hasAttribute("hidden"), true);
				assert.equal(masteryRequests.length, 0);
			},
		);
	});

	it("expands only on demand, shows evidence/status/archive, and paginates using nextOffset without courseId", async () => {
		const masteryRequests: string[] = [];
		const timeZone = detectLocalTimeZone();
		const masteredItem = makeMasteryItem({
			topicId: "topic_mastered",
			topicTitle: "条件概率",
			courseId: "c1",
			courseTitle: "高等数学",
			stage: "mastered",
			activeErrors: 0,
			firstMasteredAt: Date.parse("2026-12-30T03:00:00.000Z"),
			independentAt: Date.parse("2026-12-18T01:00:00.000Z"),
			variantAt: Date.parse("2026-12-20T02:00:00.000Z"),
			dueAt: Date.parse("2027-01-12T04:00:00.000Z"),
		});
		const fixItem = makeMasteryItem({
			topicId: "topic_fix",
			topicTitle: "泰勒展开",
			courseId: "c2",
			courseTitle: "线性代数",
			archived: true,
			stage: "guided",
			activeErrors: 2,
			firstMasteredAt: Date.parse("2026-12-31T05:00:00.000Z"),
		});
		const unscheduledItem = makeMasteryItem({
			topicId: "topic_unscheduled",
			topicTitle: "矩阵秩的性质",
			courseId: "c2",
			courseTitle: "线性代数",
			archived: false,
			stage: "transfer",
			activeErrors: 0,
			firstMasteredAt: Date.parse("2026-12-31T06:00:00.000Z"),
		});
		const pageOneItems = [
			masteredItem,
			fixItem,
			unscheduledItem,
			...Array.from({ length: 7 }, (_, index) => makeMasteryItem({
				topicId: `topic_fill_${index}`,
				topicTitle: `填充知识点 ${index + 1}`,
				stage: "independent",
				activeErrors: 1,
			})),
		];
		const pageTwoItems = [
			makeMasteryItem({ topicId: "topic_second", topicTitle: "假设检验", stage: "mastered" }),
			makeMasteryItem({ topicId: "topic_third", topicTitle: "回归分析", stage: "mastered" }),
		];

		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(makeReturningMasterySnapshot(2)),
				masteryResponse: (url) => {
					masteryRequests.push(url);
					const offset = new URL(url, "http://localhost").searchParams.get("offset");
					if (offset === "10") {
						return Response.json(makeMasteryReport({
							total: 12,
							nextOffset: null,
							items: pageTwoItems,
						}));
					}
					return Response.json(makeMasteryReport({
						total: 12,
						nextOffset: 10,
						items: pageOneItems,
					}));
				},
			},
			async ({ document, fetchedUrls, flush }) => {
				assert.equal(document.querySelector("[data-testid=\"home-stat-mastered-week\"]")?.textContent?.trim(), "2");
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-toggle\"]"));
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-panel\"]"), null);
				assert.equal(masteryRequests.length, 0, "expanding must be user initiated");
				assert.equal(fetchedUrls.some((url) => url.startsWith("/api/huoran/learning/mastery")), false);

				const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
				assert.ok((toggle.className ?? "").includes("min-h-11"), "toggle keeps 44px touch target");
				assert.equal(toggle.getAttribute("aria-expanded"), "false");
				await act(async () => { toggle.click(); });
				await flush();
				assert.equal(toggle.getAttribute("aria-expanded"), "true");
				assert.equal(toggle.getAttribute("aria-controls"), "weekly-mastery-panel");
				assert.equal(masteryRequests.length, 1);
				const firstParams = new URL(masteryRequests[0]!, "http://localhost").searchParams;
				assert.equal(firstParams.get("timeZone"), timeZone);
				assert.equal(firstParams.has("courseId"), false);
				assert.equal(firstParams.get("offset"), "0");
				assert.equal(firstParams.get("limit"), "10");

				const panel = document.querySelector("[data-testid=\"weekly-mastery-panel\"]");
				assert.ok(panel);
				for (const dl of panel.querySelectorAll("dl")) {
					for (const child of [...dl.children]) {
						assert.ok(child.tagName === "DT" || child.tagName === "DD", `dl direct children must be dt/dd, got ${child.tagName}`);
					}
				}
				assert.match(panel.textContent ?? "", /2026-12-30 至 2027-01-05/);
				assert.match(panel.textContent ?? "", /全部课程/);
				assert.match(panel.textContent ?? "", /共 12 个知识点，已显示 10 个/);
				assert.match(panel.textContent ?? "", /至少 7 天/);
				assert.doesNotMatch(panel.textContent ?? "", /缺失的证据不计入|[;；]/);
				const masteredNode = document.querySelector("[data-testid=\"weekly-mastery-item-topic_mastered\"]");
				assert.ok(masteredNode);
				assert.match(masteredNode.textContent ?? "", /高等数学/);
				assert.match(masteredNode.textContent ?? "", /仍掌握/);
				assert.match(masteredNode.textContent ?? "", /独立答对：/);
				assert.match(masteredNode.textContent ?? "", new RegExp(formatWeeklyMasteryTimestamp(masteredItem.independentAt!, timeZone)));
				assert.match(masteredNode.textContent ?? "", /变式通过：/);
				assert.match(masteredNode.textContent ?? "", new RegExp(formatWeeklyMasteryTimestamp(masteredItem.variantAt!, timeZone)));
				assert.match(masteredNode.textContent ?? "", /首次通过复习：/);
				assert.doesNotMatch(masteredNode.textContent ?? "", /至少 7 天后延迟复习首次通过/);
				assert.match(masteredNode.textContent ?? "", new RegExp(formatWeeklyMasteryTimestamp(masteredItem.firstMasteredAt, timeZone)));
				assert.match(masteredNode.textContent ?? "", /下次复习：/);
				assert.match(masteredNode.textContent ?? "", new RegExp(formatWeeklyMasteryTimestamp(masteredItem.dueAt!, timeZone)));
				assert.doesNotMatch(masteredNode.textContent ?? "", /先订正错题/);

				const fixNode = document.querySelector("[data-testid=\"weekly-mastery-item-topic_fix\"]");
				assert.ok(fixNode);
				assert.match(fixNode.textContent ?? "", /线性代数/);
				assert.match(fixNode.textContent ?? "", /需要订正/);
				assert.match(fixNode.textContent ?? "", /2 道待订正/);
				assert.match(fixNode.textContent ?? "", /当前阶段：引导下完成/);
				assert.match(fixNode.textContent ?? "", /课程已归档/);
				assert.match(fixNode.textContent ?? "", /下次复习：\s*先订正错题/);
				assert.equal((fixNode.textContent ?? "").match(/未记录/g)?.length, 2, "missing independent/variant dates stay honest while dueAt guides correction");

				const unscheduledNode = document.querySelector("[data-testid=\"weekly-mastery-item-topic_unscheduled\"]");
				assert.ok(unscheduledNode);
				assert.match(unscheduledNode.textContent ?? "", /下次复习：\s*暂未安排/);
				assert.doesNotMatch(unscheduledNode.textContent ?? "", /先订正错题|课程已归档/);
				assert.equal(panel.querySelector("input, [role=\"checkbox\"], [role=\"radio\"]"), null);
				assert.doesNotMatch(panel.textContent ?? "", /正确答案|选项/);

				const next = document.querySelector("[data-testid=\"weekly-mastery-next\"]") as HTMLButtonElement;
				assert.ok(next);
				await act(async () => { next.click(); });
				await flush();
				assert.equal(masteryRequests.length, 2);
				const nextParams = new URL(masteryRequests[1]!, "http://localhost").searchParams;
				assert.equal(nextParams.has("courseId"), false);
				assert.equal(nextParams.get("offset"), "10");
				assert.equal(nextParams.get("limit"), "10");
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_second\"]"));
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_mastered\"]"));
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-next\"]"), null);
				assert.match(panel.textContent ?? "", /共 12 个知识点/);

				await act(async () => { toggle.click(); });
				await flush();
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-panel\"]"), null);
				assert.equal(toggle.getAttribute("aria-expanded"), "false");
			},
		);
	});

	it("shows request errors with retry and an honest empty state", async () => {
		const masteryRequests: string[] = [];
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(makeReturningMasterySnapshot(2)),
				masteryResponse: (url) => {
					masteryRequests.push(url);
					if (masteryRequests.length === 1) return new Response("Internal Error", { status: 500 });
					return Response.json(makeMasteryReport({ total: 0, nextOffset: null, items: [] }));
				},
			},
			async ({ document, flush }) => {
				const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
				await act(async () => { toggle.click(); });
				await flush();
				const error = document.querySelector("[data-testid=\"weekly-mastery-error\"]");
				assert.ok(error);
				assert.match(error.textContent ?? "", /暂时无法读取掌握明细，请稍后重试/);
				assert.doesNotMatch(error.textContent ?? "", /500|Internal Error|服务器返回/);
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-item-topic_1\"]"), null);

				const retry = document.querySelector("[data-testid=\"weekly-mastery-retry\"]") as HTMLButtonElement;
				assert.ok(retry);
				assert.ok((retry.className ?? "").includes("min-h-11"), "retry button keeps 44px touch target on mobile");
				await act(async () => { retry.click(); });
				await flush();
				assert.equal(masteryRequests.length, 2);
				assert.equal(new URL(masteryRequests[1]!, "http://localhost").searchParams.get("offset"), "0");
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-empty\"]"));
				assert.match(
					document.querySelector("[data-testid=\"weekly-mastery-empty\"]")?.textContent ?? "",
					/这 7 天内没有首次达到稳定掌握的知识点/,
				);
				assert.match(
					document.querySelector("[data-testid=\"weekly-mastery-panel\"]")?.textContent ?? "",
					/独立答对/,
				);
			},
		);
	});

	it("collapse aborts and discards late pages; reopening starts from offset 0 fresh", async () => {
		const masteryRequests: string[] = [];
		let resolveMore!: (response: Response) => void;
		const pendingMore = new Promise<Response>((resolve) => {
			resolveMore = resolve;
		});
		let initialCalls = 0;
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(makeReturningMasterySnapshot(2)),
				masteryResponse: (url) => {
					masteryRequests.push(url);
					const offset = new URL(url, "http://localhost").searchParams.get("offset");
					if (offset === "10") return pendingMore;
					initialCalls += 1;
					if (initialCalls === 1) {
						return Response.json(makeMasteryReport({
							total: 2,
							nextOffset: 10,
							items: [makeMasteryItem({ topicId: "topic_first", topicTitle: "首次掌握" })],
						}));
					}
					return Response.json(makeMasteryReport({
						total: 1,
						nextOffset: null,
						items: [makeMasteryItem({ topicId: "topic_fresh", topicTitle: "重新读取" })],
					}));
				},
			},
			async ({ document, flush }) => {
				const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
				await act(async () => { toggle.click(); });
				await flush();
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_first\"]"));

				const next = document.querySelector("[data-testid=\"weekly-mastery-next\"]") as HTMLButtonElement;
				await act(async () => { next.click(); });
				await flush();
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-next\"]")?.hasAttribute("disabled"));

				await act(async () => { toggle.click(); });
				await flush();
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-panel\"]"), null);

				await act(async () => {
					resolveMore(Response.json(makeMasteryReport({
						total: 2,
						nextOffset: null,
						items: [makeMasteryItem({ topicId: "topic_stale", topicTitle: "过期页" })],
					})));
					await new Promise((resolve) => setTimeout(resolve, 0));
				});
				await flush();
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-panel\"]"), null);
				assert.equal(document.querySelector('[data-testid="weekly-mastery-item-topic_stale"]'), null);

				await act(async () => { toggle.click(); });
				await flush();
				assert.equal(masteryRequests.length, 3, "reopen reloads page 0");
				assert.equal(new URL(masteryRequests[2]!, "http://localhost").searchParams.get("offset"), "0");
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_fresh\"]"));
				assert.equal(document.querySelector('[data-testid="weekly-mastery-item-topic_stale"]'), null);
			},
		);
	});

	it("exam scope carries the unique active courseId and rejects wrong-course payloads", async () => {
		const masteryRequests: string[] = [];
		const examCourse = { id: "math-exam", title: "高等数学期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 };
		const scopedSnapshot = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [examCourse],
			topics: [{ id: "t1", courseId: "math-exam", title: "分部积分", stage: "mastered", attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] }],
			stats: { masteredToday: 1, masteredWeek: 2, correctedToday: 0, due: 1, openErrors: 0, delayedCorrect: 0, delayedTotal: 0 },
			openErrorsByCourse: { "math-exam": 0 },
		});
		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(scopedSnapshot),
				masteryResponse: (url) => {
					masteryRequests.push(url);
					return Response.json(makeMasteryReport({
						items: [makeMasteryItem({ topicId: "wrong_topic", topicTitle: "串课知识点", courseId: "other-course" })],
					}));
				},
			},
			async ({ document, flush }) => {
				await flush();
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "exam");
				const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
				await act(async () => { toggle.click(); });
				await flush();
				assert.equal(masteryRequests.length, 1);
				const params = new URL(masteryRequests[0]!, "http://localhost").searchParams;
				assert.deepEqual(params.getAll("courseId"), ["math-exam"]);
				const error = document.querySelector("[data-testid=\"weekly-mastery-error\"]");
				assert.ok(error);
				assert.match(error.textContent ?? "", /不属于当前考试课程/);
				assert.equal(document.querySelector('[data-testid="weekly-mastery-item-wrong_topic"]'), null);
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-list\"]"), null);
			},
		);
	});

	it("exam course switch, stale responses and reconnect all refresh against the newest snapshot", async () => {
		const source = createControlledSource();
		const masteryRequests: string[] = [];
		const mathCourse = { id: "math-exam", title: "高等数学期末", goal: "", examDate: "2027-01-05", minutes: 30, createdAt: 1 };
		const physicsCourse = { id: "physics-exam", title: "物理期末", goal: "", examDate: "2027-01-08", minutes: 30, createdAt: 2 };
		const mathSnapshot = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [mathCourse],
			topics: [{ id: "t1", courseId: "math-exam", title: "分部积分", stage: "mastered", attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] }],
			stats: { masteredToday: 1, masteredWeek: 2, correctedToday: 0, due: 0, openErrors: 0, delayedCorrect: 0, delayedTotal: 0 },
			openErrorsByCourse: { "math-exam": 0 },
		});
		const globalMathSnapshot = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [mathCourse, physicsCourse],
			topics: [{ id: "t1", courseId: "math-exam", title: "分部积分", stage: "mastered", attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] }],
			stats: { masteredToday: 1, masteredWeek: 2, correctedToday: 0, due: 0, openErrors: 0, delayedCorrect: 0, delayedTotal: 0 },
			openErrorsByCourse: { "math-exam": 0 },
		});
		const physicsSnapshot = makeHomeSnapshot({
			date: "2026-12-27",
			courses: [physicsCourse],
			topics: [{ id: "p1", courseId: "physics-exam", title: "动量守恒", stage: "mastered", attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "", prerequisites: [] }],
			stats: { masteredToday: 1, masteredWeek: 3, correctedToday: 0, due: 0, openErrors: 0, delayedCorrect: 0, delayedTotal: 0 },
			openErrorsByCourse: { "physics-exam": 0 },
		});
		const physicsNextDaySnapshot = makeHomeSnapshot({
			...physicsSnapshot,
			date: "2026-12-28",
		});
		let phase: "math" | "physics" | "physics-next" = "math";
		let resolveMath!: (response: Response) => void;
		const pendingMath = new Promise<Response>((resolve) => {
			resolveMath = resolve;
		});

		await withMountedHome(
			{
				dashboard: emptyDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				source,
				learningResponse: async (url) => {
					const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
					if (phase === "math") {
						return Response.json(courseId === "math-exam" ? mathSnapshot : globalMathSnapshot);
					}
					return Response.json(phase === "physics" ? physicsSnapshot : physicsNextDaySnapshot);
				},
				masteryResponse: (url) => {
					masteryRequests.push(url);
					const params = new URL(url, "http://localhost").searchParams;
					const courseId = params.get("courseId");
					if (courseId === "math-exam") return pendingMath;
					if (phase === "physics-next") {
						return Response.json(makeMasteryReport({
							date: "2026-12-28",
							from: "2026-12-22",
							items: [makeMasteryItem({
								topicId: "physics_next",
								topicTitle: "牛顿第二定律",
								courseId: "physics-exam",
								courseTitle: "物理期末",
							})],
						}));
					}
					return Response.json(makeMasteryReport({
						items: [makeMasteryItem({
							topicId: "physics_topic",
							topicTitle: "动量守恒",
							courseId: "physics-exam",
							courseTitle: "物理期末",
						})],
					}));
				},
			},
			async ({ document, flush }) => {
				await flush();
				await flush();
				assert.equal(document.querySelector("main")?.getAttribute("data-home-mode"), "exam");
				const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
				await act(async () => { toggle.click(); });
				await flush();
				assert.equal(masteryRequests.length, 1);
				assert.equal(new URL(masteryRequests[0]!, "http://localhost").searchParams.get("courseId"), "math-exam");
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-loading\"]"));

				// 考试课程切换到物理：新请求走唯一新 courseId，旧课程迟到响应被丢弃。
				phase = "physics";
				await act(async () => { source.push("learning-changed", {}); });
				await flush(120);
				await flush();
				assert.equal(masteryRequests.length, 2);
				assert.deepEqual(
					new URL(masteryRequests[1]!, "http://localhost").searchParams.getAll("courseId"),
					["physics-exam"],
				);
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-physics_topic\"]"));

				await act(async () => {
					resolveMath(Response.json(makeMasteryReport({
						items: [makeMasteryItem({ topicId: "stale_math", topicTitle: "旧课程", courseId: "math-exam", courseTitle: "高等数学期末" })],
					})));
					await new Promise((resolve) => setTimeout(resolve, 0));
				});
				await flush();
				assert.equal(document.querySelector('[data-testid="weekly-mastery-item-stale_math"]'), null);
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-physics_topic\"]"));

				// 重连触发父页面刷新并跨本地日：新快照带来新日期，明细重新读取并替换旧列表。
				phase = "physics-next";
				await act(async () => { source.open(); });
				await flush(40);
				await flush();
				assert.equal(masteryRequests.length, 3);
				assert.deepEqual(
					new URL(masteryRequests[2]!, "http://localhost").searchParams.getAll("courseId"),
					["physics-exam"],
				);
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-physics_next\"]"));
				assert.equal(document.querySelector('[data-testid="weekly-mastery-item-physics_topic"]'), null);
				assert.match(
					document.querySelector("[data-testid=\"weekly-mastery-panel\"]")?.textContent ?? "",
					/2026-12-22 至 2026-12-28/,
				);
			},
		);
	});

	it("load-more failure keeps current page intact and retries the same nextOffset", async () => {
		const masteryRequests: string[] = [];
		let pageTwoCalls = 0;
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(makeReturningMasterySnapshot(2)),
				masteryResponse: (url) => {
					masteryRequests.push(url);
					const offset = new URL(url, "http://localhost").searchParams.get("offset");
					if (offset === "10") {
						pageTwoCalls += 1;
						if (pageTwoCalls === 1) return new Response("Upstream Timeout", { status: 503 });
						return Response.json(makeMasteryReport({
							total: 2,
							nextOffset: null,
							items: [makeMasteryItem({ topicId: "topic_page_two", topicTitle: "第二页" })],
						}));
					}
					return Response.json(makeMasteryReport({
						total: 2,
						nextOffset: 10,
						items: [makeMasteryItem({ topicId: "topic_page_one", topicTitle: "第一页" })],
					}));
				},
			},
			async ({ document, flush }) => {
				const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
				await act(async () => { toggle.click(); });
				await flush();
				const next = document.querySelector("[data-testid=\"weekly-mastery-next\"]") as HTMLButtonElement;
				await act(async () => { next.click(); });
				await flush();
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_page_one\"]"));
				const moreError = document.querySelector("[data-testid=\"weekly-mastery-more-error\"]");
				assert.ok(moreError);
				assert.doesNotMatch(moreError.textContent ?? "", /503|Upstream Timeout|服务器返回/);
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-item-topic_page_two\"]"), null);
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-next\"]"), null);

				const retry = document.querySelector("[data-testid=\"weekly-mastery-more-retry\"]") as HTMLButtonElement;
				await act(async () => { retry.click(); });
				await flush();
				assert.equal(masteryRequests.length, 3);
				assert.equal(new URL(masteryRequests[2]!, "http://localhost").searchParams.get("offset"), "10");
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_page_one\"]"));
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_page_two\"]"));
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-more-error\"]"), null);
			},
		);
	});

	it("load-more into a changed date range discards the page and reloads from offset 0", async () => {
		const masteryRequests: string[] = [];
		let firstPageCalls = 0;
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(makeReturningMasterySnapshot(2)),
				masteryResponse: (url) => {
					masteryRequests.push(url);
					const offset = new URL(url, "http://localhost").searchParams.get("offset");
					if (offset === "10") {
						return Response.json(makeMasteryReport({
							date: "2027-01-06",
							from: "2026-12-31",
							total: 2,
							nextOffset: null,
							items: [makeMasteryItem({ topicId: "topic_next_day", topicTitle: "跨日新明细" })],
						}));
					}
					firstPageCalls += 1;
					if (firstPageCalls === 1) {
						return Response.json(makeMasteryReport({
							total: 2,
							nextOffset: 10,
							items: [makeMasteryItem({ topicId: "topic_today", topicTitle: "当天明细" })],
						}));
					}
					return Response.json(makeMasteryReport({
						date: "2027-01-06",
						from: "2026-12-31",
						total: 1,
						nextOffset: null,
						items: [makeMasteryItem({ topicId: "topic_next_day", topicTitle: "跨日新明细" })],
					}));
				},
			},
			async ({ document, flush }) => {
				const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
				await act(async () => { toggle.click(); });
				await flush();
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_today\"]"));

				const next = document.querySelector("[data-testid=\"weekly-mastery-next\"]") as HTMLButtonElement;
				await act(async () => { next.click(); });
				await flush();
				assert.equal(masteryRequests.length, 3, "date change triggers a fresh offset 0 request");
				const offsets = masteryRequests.map((url) => new URL(url, "http://localhost").searchParams.get("offset"));
				assert.deepEqual(offsets, ["0", "10", "0"]);
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_next_day\"]"));
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-item-topic_today\"]"), null);
				assert.match(
					document.querySelector("[data-testid=\"weekly-mastery-panel\"]")?.textContent ?? "",
					/2026-12-31 至 2027-01-06/,
				);
			},
		);
	});

	it("shows non-retryable guidance without retry button or raw server details for 400, 403, 404, and 409", async () => {
		const scenarios: Array<{
			name: string;
			response: () => Response;
			expected: RegExp;
			forbidden: RegExp;
		}> = [
			{
				name: "400 invalid params",
				response: () => Response.json({ error: "Invalid tz stack at /app/src/server.ts:42" }, { status: 400 }),
				expected: /检查时间和当前课程/,
				forbidden: /400|Invalid tz|stack|server\.ts|重试/,
			},
			{
				name: "403 forbidden environment",
				response: () => Response.json({ error: "Demo mode blocked by policy" }, { status: 403 }),
				expected: /当前环境不可查看个人掌握明细/,
				forbidden: /403|Demo mode|policy|重试/,
			},
			{
				name: "404 archived course",
				response: () => Response.json({ error: "Course row c1 missing in sqlite" }, { status: 404 }),
				expected: /这门课程已归档或不可用/,
				forbidden: /404|sqlite|Course row|重试/,
			},
			{
				name: "409 upgrade_ledger",
				response: () => Response.json({ code: "upgrade_ledger", error: "ledger schema v6 needs migration" }, { status: 409 }),
				expected: /先打开课程页完成升级/,
				forbidden: /409|upgrade_ledger|schema|migration|重试/,
			},
			{
				name: "409 upgrade_app",
				response: () => Response.json({ code: "upgrade_app", error: "ledger schema v9 unsupported" }, { status: 409 }),
				expected: /先升级豁然/,
				forbidden: /409|upgrade_app|schema|unsupported|重试/,
			},
			{
				name: "409 unknown code",
				response: () => Response.json({ code: "raw_internal_code", error: "TypeError: boom\n  at db.ts:9" }, { status: 409 }),
				expected: /学习档案状态已变化，暂时无法查看掌握明细/,
				forbidden: /409|raw_internal_code|TypeError|db\.ts|重试/,
			},
		];

		for (const scenario of scenarios) {
			await withMountedHome(
				{
					dashboard: activeDashboard(),
					catalog: readyCatalog(),
					initialConfigured: true,
					learningResponse: async () => Response.json(makeReturningMasterySnapshot(2)),
					masteryResponse: () => scenario.response(),
				},
				async ({ document, flush }) => {
					const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
					await act(async () => { toggle.click(); });
					await flush();
					const error = document.querySelector("[data-testid=\"weekly-mastery-error\"]");
					assert.ok(error, `${scenario.name} should show alert message`);
					assert.match(error.textContent ?? "", scenario.expected);
					assert.doesNotMatch(error.textContent ?? "", scenario.forbidden);
					assert.equal(
						document.querySelector("[data-testid=\"weekly-mastery-retry\"]"),
						null,
						`${scenario.name} must not render an ineffective retry button`,
					);
				},
			);
		}
	});

	it("keeps retry on network/timeout errors and hides retry on non-retryable load-more errors", async () => {
		let initialCalls = 0;
		let pageTwoCalls = 0;
		await withMountedHome(
			{
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(makeReturningMasterySnapshot(2)),
				masteryResponse: (url) => {
					const offset = new URL(url, "http://localhost").searchParams.get("offset");
					if (offset === "0") {
						initialCalls += 1;
						if (initialCalls === 1) return Promise.reject(new TypeError("offline"));
						return Response.json(makeMasteryReport({
							total: 3,
							nextOffset: 10,
							items: [makeMasteryItem({ topicId: "topic_p1", topicTitle: "第一页知识点" })],
						}));
					}
					pageTwoCalls += 1;
					if (pageTwoCalls === 1) return Promise.reject(new DOMException("timeout", "TimeoutError"));
					if (pageTwoCalls === 2) {
						return Response.json(makeMasteryReport({
							total: 3,
							nextOffset: 20,
							items: [makeMasteryItem({ topicId: "topic_p2", topicTitle: "第二页知识点" })],
						}));
					}
					return Response.json({ code: "upgrade_ledger", error: "raw sqlite stack" }, { status: 409 });
				},
			},
			async ({ document, flush }) => {
				const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
				await act(async () => { toggle.click(); });
				await flush();
				const netError = document.querySelector("[data-testid=\"weekly-mastery-error\"]");
				assert.ok(netError);
				assert.match(netError.textContent ?? "", /检查网络后重试/);
				assert.doesNotMatch(netError.textContent ?? "", /offline|TypeError/);
				const retryInitial = document.querySelector("[data-testid=\"weekly-mastery-retry\"]") as HTMLButtonElement;
				assert.ok(retryInitial);
				await act(async () => { retryInitial.click(); });
				await flush();
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_p1\"]"));

				// 翻页超时保留重试并可成功加载第二页。
				const next = document.querySelector("[data-testid=\"weekly-mastery-next\"]") as HTMLButtonElement;
				await act(async () => { next.click(); });
				await flush();
				const timeoutError = document.querySelector("[data-testid=\"weekly-mastery-more-error\"]");
				assert.ok(timeoutError);
				assert.match(timeoutError.textContent ?? "", /超时/);
				const retryMore = document.querySelector("[data-testid=\"weekly-mastery-more-retry\"]") as HTMLButtonElement;
				assert.ok(retryMore);
				await act(async () => { retryMore.click(); });
				await flush();
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_p2\"]"));

				// 翻页遇到 409 upgrade_ledger：保留已有条目，给出升级提示，不给无效重试按钮。
				const nextAgain = document.querySelector("[data-testid=\"weekly-mastery-next\"]") as HTMLButtonElement;
				await act(async () => { nextAgain.click(); });
				await flush();
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_p1\"]"));
				assert.ok(document.querySelector("[data-testid=\"weekly-mastery-item-topic_p2\"]"));
				const conflictMore = document.querySelector("[data-testid=\"weekly-mastery-more-error\"]");
				assert.ok(conflictMore);
				assert.match(conflictMore.textContent ?? "", /先打开课程页完成升级/);
				assert.doesNotMatch(conflictMore.textContent ?? "", /409|upgrade_ledger|sqlite/);
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-more-retry\"]"), null);
				assert.equal(document.querySelector("[data-testid=\"weekly-mastery-next\"]"), null);
			},
		);
	});

	it("resolves next actions by priority with encoded target-page URLs and strict counterexamples", () => {
		const now = Date.parse("2027-01-05T10:00:00.000Z");
		const specialCourseId = "course/math & 2026+1";
		const specialTopicId = "topic/导数 & 链式#1?x=2";
		const parseUrlParams = (href: string) => {
			const url = new URL(href, "http://localhost");
			return { pathname: url.pathname, params: Object.fromEntries(url.searchParams.entries()) };
		};

		// 1. 编码与目标页 parseMistakeQuery 对齐，且 URL 绝不携带标题、答案或思路。
		const mistakeAction = resolveWeeklyMasteryAction({
			topicId: specialTopicId,
			courseId: specialCourseId,
			archived: false,
			stage: "mastered",
			activeErrors: 2,
			// 即使异常同时带已到期 dueAt，待订正错题优先级仍高于复习。
			dueAt: now - 60_000,
		}, { nowMs: now, minutes: 25 });
		assert.ok(mistakeAction);
		assert.equal(mistakeAction.kind, "mistakes");
		assert.equal(mistakeAction.label, "先订正错题");
		assert.equal(mistakeAction.href, buildWeeklyMasteryMistakesHref(specialCourseId, specialTopicId));
		const parsedMistakeUrl = parseUrlParams(mistakeAction.href);
		assert.equal(parsedMistakeUrl.pathname, "/mistakes");
		assert.deepEqual(Object.keys(parsedMistakeUrl.params).sort(), ["course", "status", "topic"]);
		assert.deepEqual(parseMistakeQuery(parsedMistakeUrl.params), {
			status: "open",
			courseId: specialCourseId,
			topicId: specialTopicId,
			query: "",
		});

		// 2. 无错、未归档且真实延迟复习已到期（含边界 dueAt === nowMs）：直达 /review 且能被 parseReviewQuery 解析。
		const dueExact = resolveWeeklyMasteryAction({
			topicId: specialTopicId,
			courseId: specialCourseId,
			archived: false,
			stage: "mastered",
			activeErrors: 0,
			dueAt: now,
		}, { nowMs: now, minutes: 20 });
		assert.ok(dueExact);
		assert.equal(dueExact.kind, "review");
		assert.equal(dueExact.label, "去复习");
		const parsedReviewUrl = parseUrlParams(dueExact.href);
		assert.equal(parsedReviewUrl.pathname, "/review");
		assert.deepEqual(Object.keys(parsedReviewUrl.params).sort(), ["course", "minutes", "topic"]);
		assert.deepEqual(parseReviewQuery(parsedReviewUrl.params), {
			topic: specialTopicId,
			question: undefined,
			mode: "review",
			course: specialCourseId,
			minutes: 20,
		});

		// 3. 反例：未到期（含 dueAt === nowMs + 1）与 SSR 未知时间（nowMs=null）均不引导提前刷题，哪怕阶段仍是 transfer。
		assert.equal(resolveWeeklyMasteryAction({
			topicId: "t_future_mastered",
			courseId: "c1",
			archived: false,
			stage: "mastered",
			activeErrors: 0,
			dueAt: now + 1,
		}, { nowMs: now }), null);
		assert.equal(resolveWeeklyMasteryAction({
			topicId: "t_future_transfer",
			courseId: "c1",
			archived: false,
			stage: "transfer",
			activeErrors: 0,
			dueAt: now + 60_000,
		}, { nowMs: now }), null);
		assert.equal(resolveWeeklyMasteryAction({
			topicId: "t_ssr",
			courseId: "c1",
			archived: false,
			stage: "mastered",
			activeErrors: 0,
			dueAt: now - 60_000,
		}, { nowMs: null }), null);

		// 4. 状态未稳定、无错、无延迟复习排期（含初学阶段被 scheduledReviewAt 过滤的短时 dueAt）：提供“继续练习”。
		for (const item of [
			{ topicId: "t_transfer_no_due", courseId: "c1", archived: false, stage: "transfer" as const, activeErrors: 0 },
			{ topicId: "t_guided_fsrs", courseId: "c1", archived: false, stage: "guided" as const, activeErrors: 0, dueAt: now - 10_000 },
		]) {
			const practice = resolveWeeklyMasteryAction(item, { nowMs: now });
			assert.ok(practice, `${item.topicId} should offer practice`);
			assert.equal(practice.kind, "practice");
			assert.equal(practice.label, "继续练习");
			const parsed = parseUrlParams(practice.href);
			assert.equal(parsed.pathname, "/review");
			assert.deepEqual(parseReviewQuery(parsed.params), {
				topic: item.topicId,
				question: undefined,
				mode: "review",
				course: item.courseId,
				minutes: undefined,
			});
		}

		// 5. 反例：已稳定掌握且无错无排期不打扰；归档课程在任何状态下均不给操作。
		assert.equal(resolveWeeklyMasteryAction({
			topicId: "t_stable",
			courseId: "c1",
			archived: false,
			stage: "mastered",
			activeErrors: 0,
		}, { nowMs: now }), null);
		for (const archivedCase of [
			{ stage: "guided" as const, activeErrors: 2, dueAt: undefined },
			{ stage: "mastered" as const, activeErrors: 0, dueAt: now - 60_000 },
			{ stage: "transfer" as const, activeErrors: 0, dueAt: undefined },
		]) {
			assert.equal(resolveWeeklyMasteryAction({
				topicId: "t_archived",
				courseId: "c1",
				archived: true,
				...archivedCase,
			}, { nowMs: now }), null);
		}
	});

	it("renders direct links without extra fetches or prefetching, preserves dates, and blocks archived or undue actions", async () => {
		const timeZone = detectLocalTimeZone();
		const now = Date.now();
		const pastDueAt = now - 2 * 60 * 60 * 1000;
		const futureDueAt = now + 7 * 24 * 60 * 60 * 1000;
		const longTitle = "辨别平均速度与瞬时速度在分段函数拐点处的左右极限差异（含参数讨论与几何意义完整分析）";
		const encodedCourseId = "course/calc & 1";
		const encodedTopicId = "topic/speed & limit#2";

		// SSR 渲染阶段只输出确定性加载态，绝不调用 Date.now() 产生水合差异或提前渲染到期操作。
		const ssrFirst = renderToString(<WeeklyMasteryExplorer open scope="all" />);
		const ssrSecond = renderToString(<WeeklyMasteryExplorer open scope="all" />);
		assert.equal(ssrFirst, ssrSecond);
		assert.match(ssrFirst, /weekly-mastery-loading/);
		assert.doesNotMatch(ssrFirst, /weekly-mastery-action-/);

		const items = [
			makeMasteryItem({
				topicId: encodedTopicId,
				topicTitle: longTitle,
				courseId: encodedCourseId,
				courseTitle: "高等数学·微分学（含超长课程名称核验折行不溢出）",
				archived: false,
				stage: "guided",
				activeErrors: 1,
			}),
			makeMasteryItem({
				topicId: "topic_due_review",
				topicTitle: "隐函数求导",
				courseId: "c1",
				courseTitle: "高等数学",
				archived: false,
				stage: "mastered",
				activeErrors: 0,
				dueAt: pastDueAt,
			}),
			makeMasteryItem({
				topicId: "topic_undue_mastered",
				topicTitle: "连续性判定",
				courseId: "c1",
				courseTitle: "高等数学",
				archived: false,
				stage: "mastered",
				activeErrors: 0,
				dueAt: futureDueAt,
			}),
			makeMasteryItem({
				topicId: "topic_unstable_practice",
				topicTitle: "复合函数求导",
				courseId: "c1",
				courseTitle: "高等数学",
				archived: false,
				stage: "transfer",
				activeErrors: 0,
			}),
			makeMasteryItem({
				topicId: "topic_stable_no_due",
				topicTitle: "二阶导数几何意义",
				courseId: "c1",
				courseTitle: "高等数学",
				archived: false,
				stage: "mastered",
				activeErrors: 0,
			}),
			makeMasteryItem({
				topicId: "topic_archived_errors",
				topicTitle: "归档课程错题",
				courseId: "c_arch",
				courseTitle: "旧课程",
				archived: true,
				stage: "guided",
				activeErrors: 2,
			}),
			makeMasteryItem({
				topicId: "topic_archived_due",
				topicTitle: "归档课程到期",
				courseId: "c_arch",
				courseTitle: "旧课程",
				archived: true,
				stage: "mastered",
				activeErrors: 0,
				dueAt: pastDueAt,
			}),
		];

		await withMountedHome(
			{
				viewportWidth: 320,
				dashboard: activeDashboard(),
				catalog: readyCatalog(),
				initialConfigured: true,
				learningResponse: async () => Response.json(makeReturningMasterySnapshot(items.length)),
				masteryResponse: () => Response.json(makeMasteryReport({ total: items.length, items })),
			},
			async ({ document, window, fetchedUrls, prefetchedUrls, flush }) => {
				const fetchCountBeforeExpand = fetchedUrls.length;
				const toggle = document.querySelector("[data-testid=\"weekly-mastery-toggle\"]") as HTMLButtonElement;
				await act(async () => { toggle.click(); });
				await flush();

				// 展开面板只发一次明细 GET，无额外请求且链接均关闭 prefetch。
				const addedFetches = fetchedUrls.slice(fetchCountBeforeExpand);
				assert.equal(addedFetches.length, 1);
				assert.ok(addedFetches[0]!.startsWith(WEEKLY_MASTERY_API_PATH));

				// 1. 未归档有错：保留“先订正错题”文字并变为可操作链接，无重复文案，44px 触控与无障碍名称齐全。
				const mistakeRow = document.querySelector(`[data-testid="weekly-mastery-item-${encodedTopicId}"]`);
				assert.ok(mistakeRow);
				assert.equal((mistakeRow.textContent ?? "").match(/先订正错题/g)?.length, 1);
				const mistakeLink = mistakeRow.querySelector("a") as HTMLAnchorElement | null;
				assert.ok(mistakeLink);
				assert.equal(mistakeLink.textContent?.trim(), "先订正错题");
				assert.equal(mistakeLink.getAttribute("aria-label"), `先订正错题：${longTitle}`);
				assert.ok(mistakeLink.className.includes("min-h-11"), "mobile action target must stay >= 44px");
				assert.ok(mistakeLink.className.includes("focus-visible:ring-"), "keyboard focus ring stays visible");
				const mistakeHref = mistakeLink.getAttribute("href") ?? "";
				assert.equal(mistakeHref.includes("辨别平均速度"), false, "URL must never carry topic titles");
				const mistakeUrl = new URL(mistakeHref, "http://localhost");
				assert.equal(mistakeUrl.pathname, "/mistakes");
				assert.deepEqual(
					parseMistakeQuery(Object.fromEntries(mistakeUrl.searchParams.entries())),
					{ status: "open", courseId: encodedCourseId, topicId: encodedTopicId, query: "" },
				);

				// 2. 无错未归档且已到期：保留日期并提供带课程、知识点和当前时长的复习直达链接。
				const dueRow = document.querySelector("[data-testid=\"weekly-mastery-item-topic_due_review\"]");
				assert.ok(dueRow);
				assert.match(dueRow.textContent ?? "", new RegExp(formatWeeklyMasteryTimestamp(pastDueAt, timeZone)));
				const dueLink = dueRow.querySelector("a") as HTMLAnchorElement | null;
				assert.ok(dueLink);
				assert.equal(dueLink.textContent?.trim(), "去复习");
				assert.equal(dueLink.getAttribute("aria-label"), "去复习：隐函数求导");
				assert.ok(dueLink.className.includes("min-h-11"));
				const dueUrl = new URL(dueLink.getAttribute("href") ?? "", "http://localhost");
				assert.equal(dueUrl.pathname, "/review");
				assert.deepEqual(
					parseReviewQuery(Object.fromEntries(dueUrl.searchParams.entries())),
					{ topic: "topic_due_review", question: undefined, mode: "review", course: "c1", minutes: 30 },
				);

				// 3. 未稳定、无错、无排期：保留“暂未安排”并提供“继续练习”直达链接。
				const practiceRow = document.querySelector("[data-testid=\"weekly-mastery-item-topic_unstable_practice\"]");
				assert.ok(practiceRow);
				assert.match(practiceRow.textContent ?? "", /下次复习：\s*暂未安排/);
				const practiceLink = practiceRow.querySelector("a") as HTMLAnchorElement | null;
				assert.ok(practiceLink);
				assert.equal(practiceLink.textContent?.trim(), "继续练习");
				const practiceUrl = new URL(practiceLink.getAttribute("href") ?? "", "http://localhost");
				assert.equal(practiceUrl.pathname, "/review");
				assert.deepEqual(
					parseReviewQuery(Object.fromEntries(practiceUrl.searchParams.entries())),
					{ topic: "topic_unstable_practice", question: undefined, mode: "review", course: "c1", minutes: 30 },
				);

				// 4. 反例：未到期、已稳定无排期、归档课程（无论有错还是到期）均不提供链接。
				for (const id of [
					"topic_undue_mastered",
					"topic_stable_no_due",
					"topic_archived_errors",
					"topic_archived_due",
				]) {
					const row = document.querySelector(`[data-testid="weekly-mastery-item-${id}"]`);
					assert.ok(row, `${id} should render`);
					assert.equal(row.querySelector("a"), null, `${id} must not render an action link`);
				}
				assert.match(
					document.querySelector("[data-testid=\"weekly-mastery-item-topic_archived_errors\"]")?.textContent ?? "",
					/下次复习：\s*先订正错题/,
				);
				assert.match(
					document.querySelector("[data-testid=\"weekly-mastery-item-topic_undue_mastered\"]")?.textContent ?? "",
					new RegExp(formatWeeklyMasteryTimestamp(futureDueAt, timeZone)),
				);

				// 悬停与聚焦明细链接均不得触发 router.prefetch 泄露。
				for (const link of [mistakeLink, dueLink, practiceLink]) {
					await act(async () => {
						link.dispatchEvent(new window.Event("mouseenter", { bubbles: true }));
						link.dispatchEvent(new window.Event("focus", { bubbles: true }));
					});
				}
				assert.equal(
					prefetchedUrls.some((url) => url.startsWith("/mistakes?") || url.startsWith("/review?")),
					false,
					"mastery links must keep prefetch={false}",
				);
				assert.equal(fetchedUrls.length, fetchCountBeforeExpand + 1, "no extra network fetches allowed");
			},
		);
	});
});
