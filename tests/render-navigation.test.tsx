import "./radix-dom-bootstrap.ts";
import React, { act, type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { CommandPalette, openCommandPalette } from "../components/command-palette.tsx";
import {
	COMMAND_PALETTE_DEFAULT_LIMITS,
	isLearningToolPath,
	isNavRouteActive,
	LEARNING_TOOL_LINKS,
	openLearningTools,
	PAGE_SECTION_LABELS,
	PRIMARY_NAV_ITEMS,
	slicePaletteCollection,
	type HuoranPageSection,
} from "../components/huoran/navigation.ts";
import { HuoranPageShell } from "../components/huoran/page-shell.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { AppShell, SidebarProvider, SidebarToggle } from "../components/sidebar.tsx";
import { DEFAULT_THEME } from "../src/core/themes.ts";

function createRouter(pushed: string[]) {
	return {
		bfcacheId: "nav-fixture",
		back() {},
		forward() {},
		refresh() {},
		hmrRefresh() {},
		push(href: string) {
			pushed.push(href);
		},
		replace(href: string) {
			pushed.push(href);
		},
		async prefetch() {},
	};
}

function Providers({
	pathname = "/",
	pushed = [],
	children,
}: {
	pathname?: string;
	pushed?: string[];
	children: ReactNode;
}) {
	const router = createRouter(pushed);
	return (
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value={pathname}>
				<ServerEventsProvider>
					<PluginsProvider>
						<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
							<SidebarProvider>
								<ActivityProvider>{children}</ActivityProvider>
							</SidebarProvider>
						</AppearanceProvider>
					</PluginsProvider>
				</ServerEventsProvider>
			</PathnameContext.Provider>
		</AppRouterContext.Provider>
	);
}

interface MountedDom {
	document: Document;
	window: Window & typeof globalThis;
	pushed: string[];
	render: (node: ReactNode) => Promise<void>;
	click: (el: Element | null) => Promise<void>;
	close: () => Promise<void>;
}

async function mountNavDom({
	width = 1280,
	storage = {},
	fetchHandler,
}: {
	width?: number;
	storage?: Record<string, string>;
	fetchHandler?: (url: string) => Response | undefined;
} = {}): Promise<MountedDom> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	// React 通过 `"oninput" in document` 判定 DOM 是否支持受控输入事件。
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const win = dom.window as unknown as Window & typeof globalThis;
	const store = new Map(Object.entries(storage));
	const localStorageMock = {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => {
			store.set(key, String(value));
		},
		removeItem: (key: string) => {
			store.delete(key);
		},
		clear: () => store.clear(),
	};
	Object.defineProperty(win, "innerWidth", { configurable: true, writable: true, value: width });
	Object.defineProperty(win, "localStorage", { configurable: true, value: localStorageMock });
	Object.defineProperty(win, "ResizeObserver", {
		configurable: true,
		value: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	});
	Object.defineProperty(win, "requestAnimationFrame", {
		configurable: true,
		value: (cb: FrameRequestCallback) => {
			cb(0);
			return 1;
		},
	});
	Object.defineProperty(win, "cancelAnimationFrame", { configurable: true, value: () => {} });
	const stubGetComputedStyle = () => ({
		display: "block",
		visibility: "visible",
		paddingLeft: "0px",
		paddingTop: "0px",
		paddingRight: "0px",
		marginLeft: "0px",
		marginTop: "0px",
		marginRight: "0px",
		getPropertyValue: () => "",
	});
	Object.defineProperty(win, "getComputedStyle", { configurable: true, value: stubGetComputedStyle });
	Object.defineProperty(win, "matchMedia", {
		configurable: true,
		value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	});
	if (!win.HTMLElement.prototype.scrollIntoView) {
		win.HTMLElement.prototype.scrollIntoView = () => {};
	}
	// linkedom 未聚焦时 activeElement 可能为 undefined，对齐浏览器默认为 document.body 的行为（cmdk 依赖）。
	let currentActive: Element | null = dom.document.body;
	Object.defineProperty(dom.document, "activeElement", {
		configurable: true,
		get: () => currentActive ?? dom.document.body,
	});
	const origFocus = win.HTMLElement.prototype.focus;
	win.HTMLElement.prototype.focus = function focus(this: HTMLElement, options?: FocusOptions) {
		currentActive = this;
		if (typeof origFocus === "function") origFocus.call(this, options);
	};

	class StubEventSource {
		readyState = 1;
		addEventListener() {}
		removeEventListener() {}
		close() {}
	}

	const globals: Record<string, unknown> = {
		window: win,
		self: win,
		document: dom.document,
		HTMLElement: win.HTMLElement,
		HTMLInputElement: win.HTMLInputElement,
		Element: win.Element,
		Node: win.Node,
		Event: win.Event,
		CustomEvent: win.CustomEvent,
		KeyboardEvent: win.KeyboardEvent,
		MouseEvent: win.MouseEvent,
		PointerEvent: win.MouseEvent,
		MutationObserver: win.MutationObserver,
		ResizeObserver: (win as unknown as { ResizeObserver: unknown }).ResizeObserver,
		EventSource: StubEventSource,
		localStorage: localStorageMock,
		requestAnimationFrame: win.requestAnimationFrame,
		cancelAnimationFrame: win.cancelAnimationFrame,
		navigator: { userAgent: "Mozilla/5.0", platform: "MacIntel" },
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	const savedFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
		if (fetchHandler) {
			const custom = fetchHandler(url);
			if (custom) return custom;
		}
		if (url.startsWith("/api/plugins")) return Response.json({ plugins: [], communityEnabled: false });
		if (url.startsWith("/api/chats")) return Response.json({ chats: [] });
		if (url.startsWith("/api/huoran/memory")) return Response.json({ memory: { profile: { name: "测试同学" }, entries: [] } });
		if (url.startsWith("/api/huoran/handbooks")) return Response.json({ handbooks: [] });
		if (url.startsWith("/api/activity")) return Response.json({ jobs: [], pluginWorkers: [], extractions: [] });
		if (url.startsWith("/api/graph/sources")) return Response.json({ organization: { folders: [], placements: [] }, notes: [] });
		return Response.json({});
	}) as typeof fetch;

	const pushed: string[] = [];
	// 在 dom.document.oninput 注入后再加载 react-dom/client，使受控 <input> 的 input 事件可被 React 正常捕获。
	const { createRoot } = await import("react-dom/client");
	const root = createRoot(dom.document.querySelector("#root")!);

	return {
		document: dom.document,
		window: win,
		pushed,
		async render(node: ReactNode) {
			await act(async () => {
				root.render(node);
			});
			await act(async () => {
				await Promise.resolve();
			});
		},
		async click(el: Element | null) {
			assert.ok(el, "clickable element must exist");
			await act(async () => {
				el.dispatchEvent(new win.Event("click", { bubbles: true, cancelable: true }));
			});
			await act(async () => {
				await Promise.resolve();
			});
		},
		async close() {
			await act(async () => {
				root.unmount();
			});
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
			if (savedFetch) Object.defineProperty(globalThis, "fetch", savedFetch);
		},
	};
}

describe("导航契约与纯助手", () => {
	it("固定主导航 5 项与学习工具 3 项，且路径激活匹配不产生前缀误判", () => {
		assert.deepEqual(
			PRIMARY_NAV_ITEMS.map((item) => [item.href, item.label]),
			[
				["/", "首页"],
				["/courses", "我的课程"],
				["/materials", "我的资料"],
				["/mistakes", "错题本"],
				["/review", "复习"],
			],
		);
		assert.deepEqual(
			LEARNING_TOOL_LINKS.map((item) => [item.href, item.label]),
			[
				["/atlas", "知识地图"],
				["/handbooks", "智能讲义"],
				["/memory", "学习记忆"],
			],
		);

		assert.equal(isNavRouteActive("/", "/"), true);
		// 反例：首页仅精确匹配 /，不能误激活其他子路由
		assert.equal(isNavRouteActive("/courses", "/"), false);
		assert.equal(isNavRouteActive("/courses/linear-algebra", "/courses"), true);
		assert.equal(isNavRouteActive("/classroom", "/courses"), true);
		assert.equal(isNavRouteActive("/classroom/lesson-1", "/courses"), true);
		// 反例：相似前缀路径不得误激活
		assert.equal(isNavRouteActive("/materials-archive", "/materials"), false);

		assert.equal(isLearningToolPath("/atlas"), true);
		assert.equal(isLearningToolPath("/handbooks/hb_1"), true);
		assert.equal(isLearningToolPath("/memory"), true);
		assert.equal(isLearningToolPath("/courses"), false);
		assert.equal(isLearningToolPath("/demo"), false);
	});

	it("命令面板默认上限保持 [12, 8, 8]，输入关键词后放开全量检索历史记录", () => {
		assert.deepEqual(COMMAND_PALETTE_DEFAULT_LIMITS, { chats: 12, handbooks: 8, memory: 8 });
		const items = Array.from({ length: 15 }, (_, i) => `item-${i + 1}`);
		assert.equal(slicePaletteCollection(items, "", 12).length, 12);
		assert.equal(slicePaletteCollection(items, "   ", 8).length, 8);
		// 反例：带查询词时不得截断历史条目
		assert.equal(slicePaletteCollection(items, "item-15", 12).length, 15);
		assert.equal(slicePaletteCollection(items, "sentinel", 8).length, 15);
	});
});

describe("HuoranPageShell 分区扩展与免密钥示范课", () => {
	const sections: Array<[HuoranPageSection, string]> = [
		["/courses", "我的课程"],
		["/materials", "我的资料"],
		["/mistakes", "错题本"],
		["/review", "复习"],
		["/demo", "免密钥示范课"],
		["/classroom", "互动课堂"],
		["/handbooks", "智能讲义"],
		["/memory", "学习记忆"],
	];

	it("支持全部 8 个 active 分区，且仅 /demo 渲染免密钥提示", () => {
		for (const [section, label] of sections) {
			assert.equal(PAGE_SECTION_LABELS[section], label);
			const html = renderToStaticMarkup(
				<Providers pathname={section}>
					<InteractionLayersProvider>
						<SettingsDialogProvider>
							<HuoranPageShell active={section}>
								<div>分区正文</div>
							</HuoranPageShell>
						</SettingsDialogProvider>
					</InteractionLayersProvider>
				</Providers>,
			);
			assert.ok(html.includes(`data-page-section="${section}"`), `${section} 应声明 data-page-section`);
			assert.ok(html.includes(`data-testid="page-shell-section"`), `${section} 应渲染标题槽`);
			assert.ok(html.includes(label), `${section} 应显示中文标题「${label}」`);
			assert.ok(html.includes("返回首页"), `${section} 页脚应返回首页`);
			if (section === "/demo") {
				assert.ok(html.includes('data-testid="page-shell-demo-note"'), "/demo 应标注无需配置密钥");
				assert.ok(html.includes("无需配置密钥"));
			} else {
				// 反例：非示范课页面不得误显免密钥示范课标签
				assert.ok(!html.includes('data-testid="page-shell-demo-note"'), `${section} 不得显示示范课免密钥提示`);
			}
		}
	});

	it("窄屏下页壳头部按钮与返回首页链接具备 44px 触控热区", async () => {
		const dom = await mountNavDom({ width: 390 });
		try {
			await dom.render(
				<Providers pathname="/demo" pushed={dom.pushed}>
					<InteractionLayersProvider>
						<SettingsDialogProvider>
							<HuoranPageShell active="/demo">
								<div>示范课正文</div>
							</HuoranPageShell>
						</SettingsDialogProvider>
					</InteractionLayersProvider>
				</Providers>,
			);
			const toggle = dom.document.querySelector('[data-testid="sidebar-toggle"]');
			assert.ok(toggle?.className.includes("size-11"), "移动端打开侧栏按钮应达到 44px (size-11)");
			const footerHome = dom.document.querySelector('footer a[href="/"]');
			assert.ok(footerHome?.className.includes("min-h-11"), "移动端页脚返回首页链接应达到 44px");
		} finally {
			await dom.close();
		}
	});

	it("/review 使用紧凑主区留白并收紧窄屏顶栏间距，其他页面保持既有留白节奏", async () => {
		const dom = await mountNavDom({ width: 320 });
		try {
			await dom.render(
				<Providers pathname="/review" pushed={dom.pushed}>
					<InteractionLayersProvider>
						<SettingsDialogProvider>
							<HuoranPageShell active="/review">
								<div>复习正文</div>
							</HuoranPageShell>
						</SettingsDialogProvider>
					</InteractionLayersProvider>
				</Providers>,
			);
			const reviewMain = dom.document.querySelector("main")!;
			assert.ok(reviewMain.className.includes("pt-3"), "/review 移动端主区顶部留白应紧凑");
			assert.ok(reviewMain.className.includes("md:pt-5"), "/review 桌面端主区顶部留白应紧凑");
			const sectionEl = dom.document.querySelector('[data-testid="page-shell-section"]')!;
			assert.equal(sectionEl.textContent?.trim(), "复习");
			assert.ok(sectionEl.className.includes("text-sm"), "窄屏页名采用 text-sm 避免 320px 截断");
			const headerBar = dom.document.querySelector("header > div")!;
			assert.ok(headerBar.className.includes("px-3"), "320px 顶栏使用更紧凑横向内边距留出页名空间");
			// 反例：其他子页面（如 /mistakes）必须维持既有 pt-8 / md:pt-12 留白节奏。
			await dom.render(
				<Providers pathname="/mistakes" pushed={dom.pushed}>
					<InteractionLayersProvider>
						<SettingsDialogProvider>
							<HuoranPageShell active="/mistakes">
								<div>错题正文</div>
							</HuoranPageShell>
						</SettingsDialogProvider>
					</InteractionLayersProvider>
				</Providers>,
			);
			const mistakesMain = dom.document.querySelector("main")!;
			assert.ok(mistakesMain.className.includes("pt-8"));
			assert.ok(mistakesMain.className.includes("md:pt-12"));
		} finally {
			await dom.close();
		}
	});
});

describe("侧栏新结构、折叠学习工具与移动端导航交互", () => {
	it("桌面端展示单主操作「新建学习」、5 项主导航、最近对话、默认折叠的学习工具及底部设置", async () => {
		const dom = await mountNavDom({ width: 1280, storage: { "lh:sidebar-open": "1" } });
		try {
			await dom.render(
				<Providers pathname="/" pushed={dom.pushed}>
					<AppShell>
						<main>首页正文</main>
					</AppShell>
				</Providers>,
			);

			const newBtn = dom.document.querySelector('[data-testid="new-session"]');
			assert.ok(newBtn?.textContent?.includes("新建学习"), "唯一主操作文案为「新建学习」");
			// 默认折叠时，旧刷题入口与学习工具面板不占据主导航区
			assert.equal(dom.document.querySelector('[data-testid="learning-tools-panel"]'), null);
			assert.equal(dom.document.querySelector('[data-testid="new-session-practice"]'), null);

			const primaryLinks = [...dom.document.querySelectorAll('nav[aria-label="主导航"] a')];
			assert.deepEqual(
				primaryLinks.map((a) => [a.getAttribute("href"), a.textContent?.trim()]),
				[
					["/", "首页"],
					["/courses", "我的课程"],
					["/materials", "我的资料"],
					["/mistakes", "错题本"],
					["/review", "复习"],
				],
			);
			assert.equal(primaryLinks[0]?.getAttribute("aria-current"), "page");
			assert.ok(dom.document.body.textContent?.includes("最近对话"));
			assert.ok(!dom.document.body.textContent?.includes("最近学习"));
			// 无对话时隐藏不必要的筛选控件，但保留创建、导航、搜索面板、学习工具、主题与设置快捷入口。
			assert.equal(dom.document.querySelector('[data-testid="session-search"]'), null);
			assert.equal(dom.document.querySelector('[data-testid="session-kind-filter"]'), null);
			assert.equal(dom.document.querySelector('[data-testid="session-kind-filter-band"]'), null);
			assert.ok(dom.document.querySelector('[data-testid="command-palette-trigger"]'));
			assert.ok(dom.document.querySelector('[data-testid="learning-tools-toggle"]'));
			assert.ok(dom.document.querySelector('[data-testid="huoran-theme-toggle"]'));
			assert.ok(dom.document.querySelector('[data-testid="settings-entry"]'));
			assert.ok(dom.document.querySelector('[data-testid="new-session"]'));
			assert.match(dom.document.body.textContent ?? "", /还没有对话。/);

			// 展开「学习工具」后可访问刷题巩固、知识地图、智能讲义、学习记忆与后台任务
			const toolsToggle = dom.document.querySelector('[data-testid="learning-tools-toggle"]');
			assert.equal(toolsToggle?.getAttribute("aria-expanded"), "false");
			await dom.click(toolsToggle);
			assert.equal(toolsToggle?.getAttribute("aria-expanded"), "true");
			const panel = dom.document.querySelector('[data-testid="learning-tools-panel"]');
			assert.ok(panel, "点击学习工具后应展开面板");
			assert.ok(panel.querySelector('[data-testid="new-session-practice"]'), "折叠工具保留刷题巩固");
			assert.deepEqual(
				[...panel.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.textContent?.trim()]),
				[
					["/atlas", "知识地图"],
					["/handbooks", "智能讲义"],
					["/memory", "学习记忆"],
				],
			);
			assert.ok(panel.querySelector('[data-testid="activity-section"]'), "折叠工具保留后台任务面板");

			await dom.click(newBtn);
			assert.deepEqual(dom.pushed, ["/chat/new"]);
		} finally {
			await dom.close();
		}
	});

	it("有对话时显示搜索与类型筛选，并保留全部快捷入口", async () => {
		const chats = [
			{
				id: "chat_1",
				title: "导数与瞬时速度",
				kind: "teach",
				createdAt: "2026-12-26T09:00:00.000Z",
				updatedAt: "2026-12-26T10:00:00.000Z",
				messageCount: 4,
				phase: "teach",
				pendingQuestion: false,
				pendingProblem: false,
				busy: false,
				compacting: false,
			},
		];
		const dom = await mountNavDom({
			width: 1280,
			storage: { "lh:sidebar-open": "1" },
			fetchHandler: (url) => (url.startsWith("/api/chats") ? Response.json({ chats }) : undefined),
		});
		try {
			await dom.render(
				<Providers pathname="/" pushed={dom.pushed}>
					<AppShell>
						<main>首页正文</main>
					</AppShell>
				</Providers>,
			);
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 10));
			});
			assert.ok(dom.document.body.textContent?.includes("最近对话"));
			assert.ok(dom.document.querySelector('[data-testid="session-search"]'), "search appears once chats exist");
			assert.ok(dom.document.querySelector('[data-testid="session-kind-filter"]'), "kind filter appears once chats exist");
			assert.ok(dom.document.body.textContent?.includes("导数与瞬时速度"));
			// 快捷入口仍全部可用。
			assert.ok(dom.document.querySelector('[data-testid="new-session"]'));
			assert.ok(dom.document.querySelector('[data-testid="command-palette-trigger"]'));
			assert.ok(dom.document.querySelector('[data-testid="learning-tools-toggle"]'));
			assert.ok(dom.document.querySelector('[data-testid="huoran-theme-toggle"]'));
			assert.ok(dom.document.querySelector('[data-testid="settings-entry"]'));
		} finally {
			await dom.close();
		}
	});

	it("位于旧工具路由时自动展开「学习工具」，命令面板事件也可直接唤出后台任务", async () => {
		const dom = await mountNavDom({ width: 1280, storage: { "lh:sidebar-open": "1" } });
		try {
			await dom.render(
				<Providers pathname="/handbooks" pushed={dom.pushed}>
					<AppShell>
						<main>讲义页</main>
					</AppShell>
				</Providers>,
			);
			assert.equal(
				dom.document.querySelector('[data-testid="learning-tools-toggle"]')?.getAttribute("aria-expanded"),
				"true",
			);
			assert.equal(
				dom.document.querySelector('[data-testid="learning-tools-panel"] a[href="/handbooks"]')?.getAttribute("aria-current"),
				"page",
			);
			// 手动折叠后再通过命令面板「查看后台任务」事件重新展开
			await dom.click(dom.document.querySelector('[data-testid="learning-tools-toggle"]'));
			assert.equal(dom.document.querySelector('[data-testid="learning-tools-panel"]'), null);
			await act(async () => {
				openLearningTools({ focusActivity: true });
			});
			assert.ok(dom.document.querySelector('[data-testid="activity-section"]'));
		} finally {
			await dom.close();
		}
	});

	it("手机端覆盖导航可整体滚动、满足 44px 触控，并支持按钮/遮罩/Esc 轻松退出且不污染桌面偏好", async () => {
		const dom = await mountNavDom({ width: 390, storage: { "lh:sidebar-open": "1" } });
		try {
			await dom.render(
				<Providers pathname="/" pushed={dom.pushed}>
					<AppShell>
						<header>
							<SidebarToggle />
						</header>
						<main>手机页面</main>
					</AppShell>
				</Providers>,
			);

			const aside = () => dom.document.querySelector("aside")!;
			assert.equal(aside().getAttribute("aria-hidden"), "true", "窄屏首帧默认关闭侧栏以保留正文阅读区");

			const toggleBtn = dom.document.querySelector('[data-testid="sidebar-toggle"]');
			assert.ok(toggleBtn?.className.includes("size-11"), "移动端侧栏开关按钮为 44px");
			await dom.click(toggleBtn);

			assert.equal(aside().getAttribute("aria-hidden"), "false");
			assert.equal(aside().getAttribute("role"), "dialog");
			assert.equal(aside().getAttribute("aria-modal"), "true");
			const scrollBody = dom.document.querySelector('[data-testid="sidebar-scroll-body"]');
			assert.ok(scrollBody?.className.includes("overflow-y-auto"), "手机导航主体应可滚动");
			assert.ok(scrollBody?.className.includes("overscroll-contain"), "手机导航滚动应隔离穿透");

			const closeBtn = dom.document.querySelector('[data-testid="sidebar-close"]');
			assert.ok(closeBtn?.className.includes("size-11"), "手机导航顶栏退出按钮为 44px");
			const newBtn = dom.document.querySelector('[data-testid="new-session"]');
			assert.ok(newBtn?.className.includes("min-h-11"), "手机端主操作按钮为 44px");
			for (const link of dom.document.querySelectorAll('nav[aria-label="主导航"] a')) {
				assert.ok(link.className.includes("min-h-11"), "手机端每个主导航项至少 44px 高");
			}
			// 无对话时手机抽屉也不堆叠筛选控件，创建与全部快捷入口仍保留。
			assert.equal(dom.document.querySelector('[data-testid="session-search"]'), null);
			assert.equal(dom.document.querySelector('[data-testid="session-kind-filter"]'), null);
			assert.ok(dom.document.querySelector('[data-testid="command-palette-trigger"]'));
			assert.ok(dom.document.querySelector('[data-testid="learning-tools-toggle"]'));
			assert.ok(dom.document.querySelector('[data-testid="huoran-theme-toggle"]'));
			assert.ok(dom.document.querySelector('[data-testid="settings-entry"]'));
			assert.ok(dom.document.querySelector('[data-testid="sidebar-backdrop"]'), "打开时展示可点按退出的遮罩层");

			// 通过 Esc 退出抽屉
			await act(async () => {
				const esc = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" });
				dom.document.dispatchEvent(esc);
			});
			assert.equal(aside().getAttribute("aria-hidden"), "true", "按 Esc 应关闭手机覆盖抽屉");
			assert.equal(dom.window.localStorage.getItem("lh:sidebar-open"), "1", "手机端关闭不得改写桌面侧栏偏好");

			// 再次打开后通过遮罩点击退出
			await dom.click(toggleBtn);
			assert.equal(aside().getAttribute("aria-hidden"), "false");
			await dom.click(dom.document.querySelector('[data-testid="sidebar-backdrop"]'));
			assert.equal(aside().getAttribute("aria-hidden"), "true", "点击遮罩应关闭手机抽屉");
		} finally {
			await dom.close();
		}
	});
});

describe("CommandPalette 新导航与 [12, 8, 8] 历史检索契约", () => {
	it("保留末尾三组 [12, 8, 8] 默认截断、新页面与学习工具命令，并可检索第 13/9 条历史记录", async () => {
		const chats = Array.from({ length: 13 }, (_, idx) => ({
			id: `chat_${idx + 1}`,
			title: idx === 12 ? "old-chat-sentinel" : `Synthetic canvas ${idx + 1}`,
			kind: "teach",
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: "2026-12-20T00:00:00.000Z",
			messageCount: 2,
			phase: "teach",
			pendingQuestion: false,
			pendingProblem: false,
			busy: false,
			compacting: false,
		}));
		const handbooks = Array.from({ length: 9 }, (_, idx) => ({
			id: `hb_${idx + 1}`,
			title: idx === 8 ? "old-handbook-sentinel" : `Synthetic handbook ${idx + 1}`,
			topic: "Topic",
			status: "ready",
			chapterCount: 1,
			totalChapters: 1,
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: "2026-12-20T00:00:00.000Z",
		}));
		const entries = Array.from({ length: 9 }, (_, idx) => ({
			id: `mem_${idx + 1}`,
			kind: "weakness",
			title: idx === 8 ? "old-memory-sentinel" : `Synthetic memory ${idx + 1}`,
			detail: "detail",
			confidence: 0.9,
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: "2026-12-20T00:00:00.000Z",
		}));

		const dom = await mountNavDom({
			width: 1280,
			fetchHandler: (url) => {
				if (url.startsWith("/api/chats")) return Response.json({ chats });
				if (url.startsWith("/api/huoran/handbooks")) return Response.json({ handbooks });
				if (url.startsWith("/api/huoran/memory")) return Response.json({ memory: { version: 1, profile: {}, updatedAt: "2026-12-20T00:00:00.000Z", entries } });
				return undefined;
			},
		});

		try {
			await dom.render(
				<Providers pathname="/" pushed={dom.pushed}>
					<InteractionLayersProvider>
						<SettingsDialogProvider>
							<CommandPalette />
						</SettingsDialogProvider>
					</InteractionLayersProvider>
				</Providers>,
			);

			await act(async () => {
				openCommandPalette();
			});
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 10));
			});

			const palette = dom.document.querySelector('[data-testid="command-palette"]');
			assert.ok(palette, "命令面板应已挂载");
			const text = palette.textContent ?? "";
			for (const expected of [
				"新建学习",
				"前往首页",
				"前往我的课程",
				"前往我的资料",
				"前往错题本",
				"前往复习",
				"前往免密钥示范课",
				"开始刷题巩固",
				"前往知识地图",
				"前往智能讲义",
				"前往学习记忆",
				"查看后台任务",
				"13 条学习记录 · 9 卡点",
			]) {
				assert.ok(text.includes(expected), `命令面板缺少预期项：${expected}`);
			}

			// 严格校验末尾三个数据分组为 [12, 8, 8]（对齐 smoke-command-palette-print.mjs）
			const groupCounts = [...palette.querySelectorAll("[cmdk-group]")]
				.slice(-3)
				.map((group) => group.querySelectorAll("[cmdk-item]").length);
			assert.deepEqual(groupCounts, [12, 8, 8]);
			// 反例：空查询时第 13 条聊天与第 9 条讲义不应挤进默认列表
			assert.equal(text.includes("old-chat-sentinel"), false);
			assert.equal(text.includes("old-handbook-sentinel"), false);

			// 输入历史关键词时应命中第 13 条学习记录、第 9 条讲义与第 9 条记忆（全量历史可检索）
			const input = dom.document.querySelector<HTMLInputElement>('[data-testid="command-palette-input"]')!;
			assert.ok(input, "命令面板搜索框应存在");
			const nativeValueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
			assert.ok(nativeValueSetter, "HTMLInputElement.prototype.value setter 应可用");
			for (const sentinel of ["old-chat-sentinel", "old-handbook-sentinel", "old-memory-sentinel"]) {
				await act(async () => {
					input.focus();
					nativeValueSetter.call(input, sentinel);
					input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
				});
				assert.ok(
					(dom.document.querySelector('[data-testid="command-palette"]')?.textContent ?? "").includes(sentinel),
					`输入「${sentinel}」后应检索到历史条目`,
				);
			}
		} finally {
			await dom.close();
		}
	});
});
