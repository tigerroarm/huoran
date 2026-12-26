/**
 * 公开示范课外壳与隔离约束测试：
 * - 验证首屏主题纯内存计算，完全跳过 readThemeBoot() 与本机设置文件；
 * - 验证公开示范课文案、桌面版发布页链接、自托管链接、不收密钥表单与 44px 移动端触控目标；
 * - 验证客户端挂载与双主题切换零 /api fetch、零 EventSource SSE；
 * - 验证 DemoLesson「返回首页」与私有路由的受控导航拦截，以及合法链接放行反例；
 * - 验证 app/layout.tsx 公开/私有双分支隔离边界与字体变量复用。
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import Link from "next/link";
import { parseHTML } from "linkedom";
import {
	classifyPublicDemoNavigation,
	PUBLIC_DEMO_DESKTOP_RELEASE_URL,
	PUBLIC_DEMO_SELF_HOST_URL,
	PUBLIC_DEMO_THEME_STORAGE_KEY,
	publicDemoThemeBoot,
} from "../components/huoran/public-demo-boot.tsx";
import { PublicDemoShell } from "../components/huoran/public-demo-shell.tsx";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-public-demo-"));
after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

function installDomEnv(options?: { storedTheme?: string | null; throwOnStorage?: boolean }) {
	const dom = parseHTML("<!doctype html><html lang='zh-CN' class='light'><body><div id='root'></div></body></html>");
	const storageMap = new Map<string, string>();
	if (options?.storedTheme) {
		storageMap.set(PUBLIC_DEMO_THEME_STORAGE_KEY, options.storedTheme);
	}
	const scrollCalls: unknown[] = [];
	const fetchCalls: unknown[] = [];
	let eventSourceCalls = 0;

	const localStorageMock = {
		getItem(key: string) {
			if (options?.throwOnStorage) throw new Error("storage blocked");
			return storageMap.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			if (options?.throwOnStorage) throw new Error("storage blocked");
			storageMap.set(key, value);
		},
	};

	// linkedom 默认 window.location 可能缺少 origin，这里固定为公开示范站域以验证同源/异源判定。
	Object.defineProperty(dom.window, "location", {
		configurable: true,
		value: new URL("https://huoran.vercel.app/demo"),
	});
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: localStorageMock,
	});
	Object.defineProperty(dom.window, "scrollTo", {
		configurable: true,
		value: (...args: unknown[]) => scrollCalls.push(args),
	});
	Object.defineProperty(dom.window, "matchMedia", {
		configurable: true,
		value: () => ({ matches: false }),
	});

	class ForbiddenEventSource {
		constructor(url: string) {
			eventSourceCalls++;
			throw new Error(`公开模式严禁建立 SSE 连接: ${url}`);
		}
	}

	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLAnchorElement: dom.window.HTMLAnchorElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		localStorage: localStorageMock,
		IS_REACT_ACT_ENVIRONMENT: true,
		EventSource: ForbiddenEventSource,
		fetch: async (input: unknown) => {
			fetchCalls.push(input);
			throw new Error(`公开模式严禁调用后端 API: ${String(input)}`);
		},
	};

	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	return {
		dom,
		storageMap,
		scrollCalls,
		fetchCalls,
		get eventSourceCalls() {
			return eventSourceCalls;
		},
		restore() {
			for (const [key, descriptor] of saved) {
				if (descriptor) {
					Object.defineProperty(globalThis, key, descriptor);
				} else {
					Reflect.deleteProperty(globalThis, key);
				}
			}
		},
	};
}

describe("公开示范课纯内存主题启动与受控导航判定", () => {
	it("publicDemoThemeBoot 跳过本机磁盘设置，始终输出纸墨浅色与石墨深色 token", () => {
		// 即使本机数据目录写入自定义/其他主题设置，公开首屏也不得读取。
		const prevDir = process.env.LH_DATA_DIR;
		process.env.LH_DATA_DIR = TMP_DATA;
		fs.writeFileSync(
			path.join(TMP_DATA, "settings.json"),
			JSON.stringify({ version: 1, appearance: { theme: "gruvbox-dark", background: "#010203" } }),
		);
		try {
			const light = publicDemoThemeBoot("light");
			assert.equal(light.theme.id, "ivory");
			assert.equal(light.theme.mode, "light");
			assert.equal(light.vars["--background"], "#f3f2ee");
			assert.equal(light.vars["--foreground"], "#1a1a18");

			const dark = publicDemoThemeBoot("dark");
			assert.equal(dark.theme.id, "default");
			assert.equal(dark.theme.mode, "dark");
			assert.equal(dark.vars["--background"], "#111215");
			assert.equal(dark.vars["--foreground"], "#f1f0ec");
		} finally {
			if (prevDir === undefined) delete process.env.LH_DATA_DIR;
			else process.env.LH_DATA_DIR = prevDir;
		}
	});

	it("classifyPublicDemoNavigation 准确区分放行链接、返回首页与私有页面", () => {
		const origin = "https://huoran.vercel.app";
		// 放行：/demo 路由、页内锚点、外链与 mailto
		assert.equal(classifyPublicDemoNavigation("/demo", origin), "allow");
		assert.equal(classifyPublicDemoNavigation("/demo?step=2#quiz", origin), "allow");
		assert.equal(classifyPublicDemoNavigation("/demo/calculus", origin), "allow");
		assert.equal(classifyPublicDemoNavigation("#public-demo-main", origin), "allow");
		assert.equal(classifyPublicDemoNavigation(PUBLIC_DEMO_DESKTOP_RELEASE_URL, origin), "allow");
		assert.equal(classifyPublicDemoNavigation(PUBLIC_DEMO_SELF_HOST_URL, origin), "allow");
		assert.equal(classifyPublicDemoNavigation("mailto:hello@example.com", origin), "allow");

		// 根路径：DemoLesson 返回首页
		assert.equal(classifyPublicDemoNavigation("/", origin), "home");
		assert.equal(classifyPublicDemoNavigation("/?from=demo", origin), "home");
		assert.equal(classifyPublicDemoNavigation("https://huoran.vercel.app/", origin), "home");

		// 站内私有页面与 API：全部拦截
		assert.equal(classifyPublicDemoNavigation("/settings", origin), "blocked-private");
		assert.equal(classifyPublicDemoNavigation("/memory", origin), "blocked-private");
		assert.equal(classifyPublicDemoNavigation("/handbooks", origin), "blocked-private");
		assert.equal(classifyPublicDemoNavigation("/atlas", origin), "blocked-private");
		assert.equal(classifyPublicDemoNavigation("/chat/session-1", origin), "blocked-private");
		assert.equal(classifyPublicDemoNavigation("/api/events", origin), "blocked-private");
	});
});

describe("PublicDemoShell 静态渲染与外链/隐私契约", () => {
	it("清楚展示公开示范课、本机数据、不收密钥说明与桌面版/自托管链接", () => {
		const html = renderToStaticMarkup(
			<PublicDemoShell>
				<article>
					<h1>导数与瞬时速度示范课</h1>
					<Link href="/">返回首页</Link>
				</article>
			</PublicDemoShell>,
		);

		assert.match(html, /data-testid="public-demo-shell"/);
		assert.match(html, /公开示范课/);
		assert.match(html, /不收集模型密钥与个人数据/);
		assert.match(html, /保存在本机/);
		assert.match(html, /导数与瞬时速度示范课/);

		// 桌面版链接指向 GitHub releases/latest 的发布页（不承诺已有可下载的正式包），自托管指向部署文档，均新开且带 noopener noreferrer。
		assert.ok(html.includes(`href="${PUBLIC_DEMO_DESKTOP_RELEASE_URL}"`));
		assert.ok(html.includes(`href="${PUBLIC_DEMO_SELF_HOST_URL}"`));
		assert.match(html, /rel="noopener noreferrer"/);
		assert.match(html, /桌面版发布页/);
		assert.doesNotMatch(html, /下载桌面版|桌面版下载/);

		// 隐私/本机说明只出现一次：页头提示条已承担，页脚不再重复。
		assert.equal(html.match(/不收集模型密钥与个人数据/g)?.length, 1);
		assert.equal(html.match(/保存在本机/g)?.length, 1);

		// 品牌字标指向 /demo 而非私有根路由 /，且全页只有一个主题切换器，不出现密钥输入框。
		assert.match(html, /aria-label="豁然 Huoran · 公开示范课"[^>]*href="\/demo"|href="\/demo"[^>]*aria-label="豁然 Huoran · 公开示范课"/);
		assert.equal(html.match(/data-testid="huoran-theme-toggle"/g)?.length, 1);
		assert.doesNotMatch(html, /<input\b|<textarea\b/i);

		// 移动端 44px（min-h-11）触控目标覆盖主要顶栏与页脚链接。
		assert.match(html, /min-h-11/);
		assert.ok(html.includes('data-testid="public-demo-self-host-link"'));
		assert.ok(html.includes('data-testid="public-demo-desktop-link"'));
	});
});

describe("PublicDemoShell 客户端交互：零网络双主题切换与受控导航", () => {
	it("挂载与双主题切换不触发任何 fetch 或 SSE，并同步更新 html 类名与语义 CSS 变量", async () => {
		const env = installDomEnv();
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(document.getElementById("root")!);
		try {
			await act(async () => {
				root.render(
					<PublicDemoShell>
						<div>示范课正文</div>
					</PublicDemoShell>,
				);
			});

			const lightBtn = document.querySelector<HTMLButtonElement>('button[aria-label="切换至浅色模式"]')!;
			const darkBtn = document.querySelector<HTMLButtonElement>('button[aria-label="切换至深色模式"]')!;
			assert.equal(lightBtn.getAttribute("aria-checked"), "true");
			assert.equal(darkBtn.getAttribute("aria-checked"), "false");

			await act(async () => {
				darkBtn.click();
			});
			assert.equal(document.documentElement.classList.contains("dark"), true);
			assert.equal(document.documentElement.classList.contains("light"), false);
			assert.equal(document.documentElement.style.getPropertyValue("--background"), "#111215");
			assert.equal(darkBtn.getAttribute("aria-checked"), "true");
			assert.equal(env.storageMap.get(PUBLIC_DEMO_THEME_STORAGE_KEY), "dark");

			// 键盘方向键在单选组内切回浅色主题。
			const group = document.querySelector<HTMLDivElement>('[data-testid="huoran-theme-toggle"]')!;
			const arrowLeft = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
				key: "ArrowLeft",
			});
			await act(async () => {
				group.dispatchEvent(arrowLeft);
			});
			assert.equal(document.documentElement.classList.contains("light"), true);
			assert.equal(document.documentElement.style.getPropertyValue("--background"), "#f3f2ee");
			assert.equal(lightBtn.getAttribute("aria-checked"), "true");
			assert.equal(env.storageMap.get(PUBLIC_DEMO_THEME_STORAGE_KEY), "light");

			assert.equal(env.fetchCalls.length, 0);
			assert.equal(env.eventSourceCalls, 0);
		} finally {
			await act(async () => root.unmount());
			env.restore();
		}
	});

	it("挂载时恢复本地已选深色主题；localStorage 不可用时仍可正常切换", async () => {
		const env = installDomEnv({ storedTheme: "dark" });
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(document.getElementById("root")!);
		try {
			await act(async () => {
				root.render(
					<PublicDemoShell>
						<div>示范课正文</div>
					</PublicDemoShell>,
				);
			});
			assert.equal(document.documentElement.classList.contains("dark"), true);
			assert.equal(document.documentElement.style.getPropertyValue("--background"), "#111215");
			assert.equal(env.fetchCalls.length, 0);
		} finally {
			await act(async () => root.unmount());
			env.restore();
		}

		// 反例：localStorage 抛错（例如受限隐私模式）时不得崩溃，主题仍可切换。
		const blockedEnv = installDomEnv({ throwOnStorage: true });
		const blockedRoot = createRoot(document.getElementById("root")!);
		try {
			await act(async () => {
				blockedRoot.render(
					<PublicDemoShell>
						<div>示范课正文</div>
					</PublicDemoShell>,
				);
			});
			const darkBtn = document.querySelector<HTMLButtonElement>('button[aria-label="切换至深色模式"]')!;
			await act(async () => {
				darkBtn.click();
			});
			assert.equal(document.documentElement.classList.contains("dark"), true);
			assert.equal(blockedEnv.fetchCalls.length, 0);
		} finally {
			await act(async () => blockedRoot.unmount());
			blockedEnv.restore();
		}
	});

	it("捕获阶段受控拦截 DemoLesson 的「返回首页」与私有页面跳转，放行 /demo、外链与修饰键点击", async () => {
		const env = installDomEnv();
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(document.getElementById("root")!);
		// 模拟 next/link 内部行为：仅当 !e.defaultPrevented 时才视为放行触发客户端路由。
		const allowedNavigations: string[] = [];
		const trackChildClick = (href: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
			if (!event.defaultPrevented) {
				allowedNavigations.push(href);
			}
		};
		try {
			await act(async () => {
				root.render(
					<PublicDemoShell>
						<div data-testid="mock-demo-lesson">
							<Link id="link-home" href="/" onClick={trackChildClick("/")}>返回首页</Link>
							<Link id="link-private" href="/settings" onClick={trackChildClick("/settings")}>模型设置</Link>
							<Link id="link-demo" href="/demo#step-2" onClick={trackChildClick("/demo#step-2")}>下一节</Link>
							<a id="link-external" href={PUBLIC_DEMO_DESKTOP_RELEASE_URL} onClick={trackChildClick(PUBLIC_DEMO_DESKTOP_RELEASE_URL)}>下载页</a>
							<Link id="link-blank" href="/" target="_blank" rel="noopener noreferrer" onClick={trackChildClick("blank:/")}>新标签</Link>
						</div>
					</PublicDemoShell>,
				);
			});

			const clickLink = async (id: string, init?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; button?: number }) => {
				const anchor = document.getElementById(id)!;
				const event = Object.assign(new window.Event("click", { bubbles: true, cancelable: true }), {
					button: init?.button ?? 0,
					ctrlKey: init?.ctrlKey ?? false,
					metaKey: init?.metaKey ?? false,
					shiftKey: init?.shiftKey ?? false,
					altKey: init?.altKey ?? false,
				});
				await act(async () => {
					anchor.dispatchEvent(event);
				});
				return event;
			};

			// 1. 点击 DemoLesson 的「返回首页」：拦截默认跳转、回到顶部并给出明确状态提示。
			const homeEvent = await clickLink("link-home");
			assert.equal(homeEvent.defaultPrevented, true);
			assert.equal(env.scrollCalls.length, 1);
			const homeNotice = document.querySelector('[data-testid="public-demo-nav-notice"]');
			assert.ok(homeNotice);
			assert.equal(homeNotice.getAttribute("data-notice-kind"), "home");

			// 按 Esc 关闭提示条。
			const escEvent = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
				key: "Escape",
			});
			await act(async () => {
				window.dispatchEvent(escEvent);
			});
			assert.equal(document.querySelector('[data-testid="public-demo-nav-notice"]'), null);

			// 2. 点击私有路由 /settings：拦截并提示仅桌面版/自托管开放。
			const privateEvent = await clickLink("link-private");
			assert.equal(privateEvent.defaultPrevented, true);
			const privateNotice = document.querySelector('[data-testid="public-demo-nav-notice"]');
			assert.ok(privateNotice);
			assert.equal(privateNotice.getAttribute("data-notice-kind"), "blocked-private");

			// 点击关闭按钮关闭提示条。
			const closeBtn = document.querySelector<HTMLButtonElement>('button[aria-label="关闭导航提示"]')!;
			await act(async () => {
				closeBtn.click();
			});
			assert.equal(document.querySelector('[data-testid="public-demo-nav-notice"]'), null);

			// 3. 反例：/demo 站内锚点、外链、Ctrl+点击、target="_blank" 均不拦截。
			assert.equal((await clickLink("link-demo")).defaultPrevented, false);
			assert.equal((await clickLink("link-external")).defaultPrevented, false);
			assert.equal((await clickLink("link-home", { ctrlKey: true })).defaultPrevented, false);
			assert.equal((await clickLink("link-blank")).defaultPrevented, false);
			assert.deepEqual(allowedNavigations, [
				"/demo#step-2",
				PUBLIC_DEMO_DESKTOP_RELEASE_URL,
				"/",
				"blank:/",
			]);
			assert.equal(document.querySelector('[data-testid="public-demo-nav-notice"]'), null);
			assert.equal(env.fetchCalls.length, 0);
		} finally {
			await act(async () => root.unmount());
			env.restore();
		}
	});
});

describe("app/layout.tsx 公开/私有隔离边界约束", () => {
	it("公开分支先于 readThemeBoot 返回且不挂载任何个人上下文，私有分支保持原样", () => {
		const source = fs.readFileSync(path.resolve(process.cwd(), "app/layout.tsx"), "utf8");

		// 直接从 @/src/server 导入真实 isPublicDemo 与 readThemeBoot，无过渡包装或环境回退。
		assert.match(source, /import\s*\{\s*isPublicDemo\s*,\s*readThemeBoot\s*\}\s*from\s*["']@\/src\/server["']/);
		assert.doesNotMatch(source, /PublicDemoServerSurface|isPublicDemoMode|LH_PUBLIC_DEMO|as unknown as/);

		const publicBranchStart = source.indexOf("if (isPublicDemo())");
		const privateThemeBoot = source.indexOf("readThemeBoot();");
		assert.ok(publicBranchStart > 0, "app/layout.tsx 必须包含公开示范模式隔离分支");
		assert.ok(privateThemeBoot > publicBranchStart, "公开分支必须在 readThemeBoot() 之前返回");

		const publicBranch = source.slice(publicBranchStart, privateThemeBoot);
		assert.match(publicBranch, /publicDemoThemeBoot/);
		assert.match(publicBranch, /<PublicDemoShell>\{children\}<\/PublicDemoShell>/);
		assert.match(publicBranch, /fontClasses/);

		// 公开分支绝不可挂载任何个人上下文、侧栏、插件、更新横幅或 SSE provider。
		for (const forbidden of [
			"readThemeBoot",
			"ServerEventsProvider",
			"PluginsProvider",
			"AppearanceProvider",
			"SidebarProvider",
			"ActivityProvider",
			"AppShell",
			"UpdateBanner",
		]) {
			assert.equal(
				publicBranch.includes(forbidden),
				false,
				`公开模式分支不得包含个人上下文符号: ${forbidden}`,
			);
		}

		// 私有专属客户端组件不得静态导入，避免公开示范首屏解析或加载个人工作台模块。
		const privateModuleSpecs = [
			"@/components/sidebar",
			"@/components/activity-dock",
			"@/components/server-events",
			"@/components/settings/appearance",
			"@/components/plugins",
			"@/components/update-banner",
		] as const;
		const topLevelSource = source.slice(0, publicBranchStart);
		for (const spec of privateModuleSpecs) {
			assert.equal(
				topLevelSource.includes(`from "${spec}"`) || topLevelSource.includes(`from '${spec}'`),
				false,
				`私有模块不得静态导入: ${spec}`,
			);
			assert.equal(
				publicBranch.includes(`import("${spec}")`) || publicBranch.includes(`import('${spec}')`),
				false,
				`公开分支不得触发私有模块加载: ${spec}`,
			);
		}

		// 私有分支保持原样，继续承载全部既有个人工作台 Provider（按需动态加载）。
		const privateBranch = source.slice(privateThemeBoot);
		for (const required of [
			"ServerEventsProvider",
			"PluginsProvider",
			"AppearanceProvider",
			"SidebarProvider",
			"ActivityProvider",
			"AppShell",
			"UpdateBanner",
		]) {
			assert.equal(
				privateBranch.includes(required),
				true,
				`私有模式分支必须保留既有组件: ${required}`,
			);
		}
		for (const spec of privateModuleSpecs) {
			assert.ok(
				privateBranch.includes(`import("${spec}")`),
				`私有分支应按需加载: ${spec}`,
			);
		}
	});
});
