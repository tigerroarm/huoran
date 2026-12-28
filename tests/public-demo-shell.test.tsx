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
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { parseHTML } from "linkedom";
import {
	classifyPublicDemoNavigation,
	PUBLIC_DEMO_DESKTOP_RELEASE_URL,
	PUBLIC_DEMO_DOWNLOADS_PATH,
	PUBLIC_DEMO_SELF_HOST_URL,
	PUBLIC_DEMO_THEME_STORAGE_KEY,
	type PublicDemoThemeBoots,
} from "../components/huoran/public-demo-contract.ts";
import { publicDemoThemeBoot } from "../components/huoran/public-demo-boot.tsx";
import { PublicDemoShell } from "../components/huoran/public-demo-shell.tsx";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-public-demo-"));
after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

const PUBLIC_DEMO_THEME_BOOTS: PublicDemoThemeBoots = {
	light: publicDemoThemeBoot("light"),
	dark: publicDemoThemeBoot("dark"),
};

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

			// 下传给客户端壳的两组主题数据必须可完整序列化，不携带函数、类或磁盘句柄。
			const boots = { light, dark };
			assert.deepEqual(JSON.parse(JSON.stringify(boots)), boots);
		} finally {
			if (prevDir === undefined) delete process.env.LH_DATA_DIR;
			else process.env.LH_DATA_DIR = prevDir;
		}
	});

	it("classifyPublicDemoNavigation 准确区分放行链接、返回首页与私有页面", () => {
		const origin = "https://huoran.vercel.app";
		// 放行：/demo 路由（含公开下载页）、页内锚点、外链与 mailto
		assert.equal(classifyPublicDemoNavigation("/demo", origin), "allow");
		assert.equal(classifyPublicDemoNavigation("/demo?step=2#quiz", origin), "allow");
		assert.equal(classifyPublicDemoNavigation("/demo/calculus", origin), "allow");
		assert.equal(classifyPublicDemoNavigation(PUBLIC_DEMO_DOWNLOADS_PATH, origin), "allow");
		assert.equal(classifyPublicDemoNavigation("/demo/downloads?from=demo#mac", origin), "allow");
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
	it("清楚展示公开示范课、本机数据、不收密钥说明与站内下载/自托管/发布页兜底链接", () => {
		const html = renderToStaticMarkup(
			<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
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

		const doc = parseHTML(html).document;
		// 主入口是站内「下载豁然」普通锚点，不新开、不预取，全页只出现一次；不再把空白 GitHub 发布页当主按钮。
		const downloadsLink = doc.querySelector('[data-testid="public-demo-downloads-link"]');
		assert.ok(downloadsLink, "首屏应有站内下载豁然入口");
		assert.equal(downloadsLink.getAttribute("href"), PUBLIC_DEMO_DOWNLOADS_PATH);
		assert.equal(downloadsLink.getAttribute("target"), null);
		assert.equal(downloadsLink.textContent?.trim(), "下载豁然");
		assert.equal(doc.querySelectorAll(`a[href="${PUBLIC_DEMO_DOWNLOADS_PATH}"]`).length, 1);
		assert.doesNotMatch(html, /下载桌面版|桌面版下载/);

		// GitHub 发布页仍在页脚作为兜底（非主按钮），自托管指向部署文档，均新开且带 noopener noreferrer。
		const footerRelease = doc.querySelector('[data-testid="public-demo-desktop-link"]');
		assert.ok(footerRelease, "页脚应保留 GitHub 发布页兜底链接");
		assert.equal(footerRelease.getAttribute("href"), PUBLIC_DEMO_DESKTOP_RELEASE_URL);
		assert.equal(footerRelease.getAttribute("target"), "_blank");
		assert.equal(footerRelease.getAttribute("rel"), "noopener noreferrer");
		assert.match(footerRelease.textContent ?? "", /GitHub 发布页/);
		assert.ok(html.includes(`href="${PUBLIC_DEMO_SELF_HOST_URL}"`));
		assert.match(html, /rel="noopener noreferrer"/);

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

	it("下载页顶部回到示范课且不指回本页，保留主题、自托管与发布页兜底", () => {
		const html = renderToStaticMarkup(
			<PathnameContext.Provider value={PUBLIC_DEMO_DOWNLOADS_PATH}>
				<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
					<div>下载正文</div>
				</PublicDemoShell>
			</PathnameContext.Provider>,
		);
		const doc = parseHTML(html).document;

		// 当前页不再渲染指回 /demo/downloads 的导航入口；顶部提供回到示范课普通锚点。
		assert.equal(doc.querySelectorAll(`a[href="${PUBLIC_DEMO_DOWNLOADS_PATH}"]`).length, 0);
		const backLink = doc.querySelector('[data-testid="public-demo-back-link"]');
		assert.ok(backLink, "下载页顶部应有回到示范课入口");
		assert.equal(backLink.getAttribute("href"), "/demo");
		assert.equal(backLink.getAttribute("target"), null);
		assert.match(backLink.textContent ?? "", /回到示范课/);

		// 主题切换、自托管、发布页兜底与 44px 触控目标继续保留。
		assert.equal(doc.querySelectorAll('[data-testid="huoran-theme-toggle"]').length, 1);
		assert.ok(doc.querySelector(`a[href="${PUBLIC_DEMO_SELF_HOST_URL}"]`));
		const footerRelease = doc.querySelector('[data-testid="public-demo-desktop-link"]');
		assert.ok(footerRelease);
		assert.equal(footerRelease.getAttribute("href"), PUBLIC_DEMO_DESKTOP_RELEASE_URL);
		assert.equal(footerRelease.getAttribute("target"), "_blank");
		assert.equal(footerRelease.getAttribute("rel"), "noopener noreferrer");
		assert.match(html, /回到示范课/);
		assert.match(html, /min-h-11/);
		// 反例对照：下载页继续沿用原有「保存在本机」告知，不被 /demo/lab 短课文案覆盖。
		assert.match(doc.querySelector('[data-testid="public-demo-notice-strip"]')?.textContent ?? "", /不收集模型密钥与个人数据.*学习记录保存在本机/);
	});

	it("公开 /demo/lab 短课页将顶部告知统一为免密钥不存档，不出现保存在本机误导", () => {
		const html = renderToStaticMarkup(
			<PathnameContext.Provider value="/demo/lab">
				<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
					<div>短课正文</div>
				</PublicDemoShell>
			</PathnameContext.Provider>,
		);
		const doc = parseHTML(html).document;
		const noticeText = doc.querySelector('[data-testid="public-demo-notice-strip"]')?.textContent?.replace(/\s+/g, " ").trim() ?? "";

		assert.equal(noticeText, "免密钥体验 · 本页练习不存档，不计入个人掌握");
		assert.doesNotMatch(html, /学习记录保存在本机/);
		// 仍保留下载豁然普通锚点、单一主题切换器与页脚兜底外链，不新增预取或接口。
		assert.equal(doc.querySelectorAll(`a[href="${PUBLIC_DEMO_DOWNLOADS_PATH}"]`).length, 1);
		assert.equal(doc.querySelectorAll('[data-testid="huoran-theme-toggle"]').length, 1);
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
					<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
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
					<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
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
					<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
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

	it("使用服务端下传的浅/深两组主题变量切换，不依赖客户端重新计算", async () => {
		const env = installDomEnv();
		const suppliedBoots: PublicDemoThemeBoots = {
			light: {
				theme: { ...PUBLIC_DEMO_THEME_BOOTS.light.theme, mode: "light" },
				vars: { ...PUBLIC_DEMO_THEME_BOOTS.light.vars, "--background": "#010203" },
			},
			dark: {
				theme: { ...PUBLIC_DEMO_THEME_BOOTS.dark.theme, mode: "dark" },
				vars: { ...PUBLIC_DEMO_THEME_BOOTS.dark.vars, "--background": "#040506" },
			},
		};
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(document.getElementById("root")!);
		try {
			await act(async () => {
				root.render(
					<PublicDemoShell themeBoots={suppliedBoots}>
						<div>示范课正文</div>
					</PublicDemoShell>,
				);
			});
			const darkBtn = document.querySelector<HTMLButtonElement>('button[aria-label="切换至深色模式"]')!;
			const lightBtn = document.querySelector<HTMLButtonElement>('button[aria-label="切换至浅色模式"]')!;
			await act(async () => {
				darkBtn.click();
			});
			assert.equal(document.documentElement.classList.contains("dark"), true);
			assert.equal(document.documentElement.style.getPropertyValue("--background"), "#040506");
			assert.equal(
				document.documentElement.style.getPropertyValue("--foreground"),
				PUBLIC_DEMO_THEME_BOOTS.dark.vars["--foreground"],
			);
			await act(async () => {
				lightBtn.click();
			});
			assert.equal(document.documentElement.classList.contains("light"), true);
			assert.equal(document.documentElement.style.getPropertyValue("--background"), "#010203");
			assert.equal(
				document.documentElement.style.getPropertyValue("--foreground"),
				PUBLIC_DEMO_THEME_BOOTS.light.vars["--foreground"],
			);
			assert.equal(env.fetchCalls.length, 0);
			assert.equal(env.eventSourceCalls, 0);
		} finally {
			await act(async () => root.unmount());
			env.restore();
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
					<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
						<div data-testid="mock-demo-lesson">
							<Link id="link-home" href="/" onClick={trackChildClick("/")}>返回首页</Link>
							<Link id="link-private" href="/settings" onClick={trackChildClick("/settings")}>模型设置</Link>
							<Link id="link-demo" href="/demo#step-2" onClick={trackChildClick("/demo#step-2")}>下一节</Link>
							<a id="link-external" href={PUBLIC_DEMO_DESKTOP_RELEASE_URL} onClick={trackChildClick(PUBLIC_DEMO_DESKTOP_RELEASE_URL)}>发布页</a>
							<a id="link-downloads" href={PUBLIC_DEMO_DOWNLOADS_PATH} onClick={trackChildClick(PUBLIC_DEMO_DOWNLOADS_PATH)}>下载豁然</a>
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

			// 3. 反例：/demo 站内锚点、下载页、外链、Ctrl+点击、target="_blank" 均不拦截。
			assert.equal((await clickLink("link-demo")).defaultPrevented, false);
			assert.equal((await clickLink("link-downloads")).defaultPrevented, false);
			assert.equal((await clickLink("link-external")).defaultPrevented, false);
			assert.equal((await clickLink("link-home", { ctrlKey: true })).defaultPrevented, false);
			assert.equal((await clickLink("link-blank")).defaultPrevented, false);
			assert.deepEqual(allowedNavigations, [
				"/demo#step-2",
				PUBLIC_DEMO_DOWNLOADS_PATH,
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

describe("公开/私有打包与隔离边界约束", () => {
	const root = process.cwd();
	const read = (relativePath: string) => fs.readFileSync(path.resolve(root, relativePath), "utf8");
	const privateModuleSpecs = [
		"@/components/sidebar",
		"@/components/activity-dock",
		"@/components/server-events",
		"@/components/settings/appearance",
		"@/components/plugins",
		"@/components/update-banner",
		"@/components/huoran/demo-page-chrome",
	] as const;
	const providerSymbols = [
		"ServerEventsProvider",
		"PluginsProvider",
		"AppearanceProvider",
		"SidebarProvider",
		"ActivityProvider",
		"AppShell",
		"UpdateBanner",
	] as const;

	it("根布局公开分支先于私人主题与包装加载返回，且不导入任何私人模块", () => {
		const source = read("app/layout.tsx");

		// 直接从 @/src/server 导入真实 isPublicDemo 与 readThemeBoot，无过渡包装或环境回退。
		assert.match(source, /import\s*\{\s*isPublicDemo\s*,\s*readThemeBoot\s*\}\s*from\s*["']@\/src\/server["']/);
		assert.doesNotMatch(source, /PublicDemoServerSurface|isPublicDemoMode|LH_PUBLIC_DEMO|as unknown as/);

		const publicBranchStart = source.indexOf("if (isPublicDemo())");
		const privateThemeBoot = source.indexOf("readThemeBoot();");
		assert.ok(publicBranchStart > 0, "app/layout.tsx 必须包含公开示范模式隔离分支");
		assert.ok(privateThemeBoot > publicBranchStart, "公开分支必须在 readThemeBoot() 之前返回");

		assert.match(
			source,
			/import\s*\{\s*publicDemoThemeBoot\s*\}\s*from\s*["']@\/components\/huoran\/public-demo-boot["']/,
		);

		const publicBranch = source.slice(publicBranchStart, privateThemeBoot);
		assert.match(publicBranch, /publicDemoThemeBoot\("light"\)/);
		assert.match(publicBranch, /publicDemoThemeBoot\("dark"\)/);
		assert.match(
			publicBranch,
			/const themeBoots = \{\s*light: publicDemoThemeBoot\("light"\),\s*dark: publicDemoThemeBoot\("dark"\),\s*\};/,
		);
		assert.match(publicBranch, /const \{ theme, vars \} = themeBoots\.light;/);
		assert.match(publicBranch, /className=\{`\$\{theme\.mode\} \$\{fontClasses\}`\}/);
		assert.match(publicBranch, /style=\{vars as React\.CSSProperties\}/);
		assert.match(
			publicBranch,
			/<PublicDemoShell themeBoots=\{themeBoots\}>\{children\}<\/PublicDemoShell>/,
		);
		assert.match(publicBranch, /fontClasses/);
		assert.equal(publicBranch.includes("_private/private-workspace-layout"), false);

		// 公开分支绝不可挂载任何个人上下文、侧栏、插件、更新横幅或 SSE provider。
		for (const forbidden of [
			"readThemeBoot",
			"PrivateWorkspaceLayout",
			...providerSymbols,
		]) {
			assert.equal(
				publicBranch.includes(forbidden),
				false,
				`公开模式分支不得包含个人上下文符号: ${forbidden}`,
			);
		}

		// 公开入口与整个根布局都不静态导入私人模块；本地动态 import 仅允许出现在公开分支之后的私人路径。
		const topLevelSource = source.slice(0, publicBranchStart);
		const privateBranch = source.slice(privateThemeBoot);
		for (const spec of privateModuleSpecs) {
			for (const [label, scope] of [
				["根布局顶层", topLevelSource],
				["公开分支", publicBranch],
				["根布局整文件", source],
			] as const) {
				assert.equal(
					scope.includes(`from "${spec}"`) || scope.includes(`from '${spec}'`),
					false,
					`${label}不得静态导入私人模块: ${spec}`,
				);
			}
			assert.equal(
				publicBranch.includes(`import("${spec}")`) || publicBranch.includes(`import('${spec}')`),
				false,
				`公开分支不得触发私人模块加载: ${spec}`,
			);
			assert.equal(
				privateBranch.includes(`import("${spec}")`) || privateBranch.includes(`import('${spec}')`),
				false,
				`私人模块必须聚合到 PrivateWorkspaceLayout/Provider 独立分块: ${spec}`,
			);
		}

		// 私人分支保留首帧主题与 HTTP 属性，只通过服务端包装按需加载全部私人上下文。
		const privateDeclaration = source.slice(source.indexOf("const { appearance, theme, vars } = readThemeBoot();"));
		assert.match(privateDeclaration, /const \{\s*appearance,\s*theme,\s*vars\s*\}\s*=\s*readThemeBoot\(\);/);
		assert.match(
			privateBranch,
			/const \{\s*PrivateWorkspaceLayout\s*\}\s*=\s*await import\("\.\/_private\/private-workspace-layout"\);/,
		);
		assert.match(privateBranch, /<html[\s\S]*className=\{`\$\{theme\.mode\} \$\{fontClasses\}`\}/);
		assert.match(privateBranch, /style=\{vars as React\.CSSProperties\}/);
		assert.match(
			privateBranch,
			/<PrivateWorkspaceLayout appearance=\{appearance\} theme=\{theme\}>\s*\{children\}\s*<\/PrivateWorkspaceLayout>/,
		);
	});

	it("公开示范课客户端模块只消费轻量纯契约，服务端主题启动仅由根布局导入", () => {
		const contract = read("components/huoran/public-demo-contract.ts");
		assert.doesNotMatch(contract, /^\s*["']use client["']/m);
		assert.match(contract, /export const PUBLIC_DEMO_LIGHT_THEME_ID = "ivory";/);
		assert.match(contract, /export const PUBLIC_DEMO_DARK_THEME_ID = "default";/);
		assert.match(contract, /export const PUBLIC_DEMO_THEME_STORAGE_KEY = "huoran:public-demo-theme";/);
		assert.match(contract, /export const PUBLIC_DEMO_DOWNLOADS_PATH = "\/demo\/downloads";/);
		assert.match(contract, /export interface PublicDemoThemeBoots/);
		assert.match(contract, /export function classifyPublicDemoNavigation/);
		assert.doesNotMatch(contract, /publicDemoThemeBoot/);
		assert.doesNotMatch(contract, /#[0-9a-fA-F]{3,8}\b/, "轻量契约不得拷贝硬编码主题色值");
		assert.doesNotMatch(contract, /@\/src\/core\//, "轻量契约不得深层引用 src/core 子模块");
		for (const line of contract.split("\n")) {
			if (line.includes("@/src/core")) {
				assert.match(line, /^\s*import\s+type\b/, "轻量契约仅允许类型级 core 导入");
			}
		}

		// 下载入口必须是普通锚点，不能使用 next/link 预取到 /demo/downloads。
		const shellSource = read("components/huoran/public-demo-shell.tsx");
		assert.match(
			shellSource,
			/<a\s+href=\{PUBLIC_DEMO_DOWNLOADS_PATH\}[\s\S]*?data-testid="public-demo-downloads-link"/,
		);
		assert.doesNotMatch(shellSource, /<Link[^>]*href=\{PUBLIC_DEMO_DOWNLOADS_PATH\}/);
		assert.doesNotMatch(shellSource, /prefetch=|prefetch\b/);

		for (const relPath of [
			"components/huoran/public-demo-shell.tsx",
			"components/huoran/public-demo-theme.tsx",
		] as const) {
			const src = read(relPath);
			assert.match(src, /^\s*["']use client["']/m, `${relPath} 应保持客户端边界`);
			assert.doesNotMatch(src, /@\/src\/core(?:\/|["'])/, `${relPath} 不得运行时导入 core 通配入口`);
			assert.doesNotMatch(src, /from\s*["']\.\/public-demo-boot["']/, `${relPath} 不得导入服务端主题启动模块`);
			assert.match(src, /from\s*["']\.\/public-demo-contract["']/, `${relPath} 必须消费轻量纯契约`);
		}
		const preload = read("components/huoran/public-demo-preload.ts");
		assert.doesNotMatch(preload, /@\/src\/core(?:\/|["'])/, "公开预加载模块不得运行时导入 core 通配入口");
		assert.match(
			preload,
			/import\s+type\s+\{[^}]*ThemeMode[^}]*\}\s*from\s*["']\.\/public-demo-contract["']/,
		);

		const boot = read("components/huoran/public-demo-boot.tsx");
		assert.doesNotMatch(boot, /^\s*["']use client["']/m, "publicDemoThemeBoot 必须保持服务端模块");
		assert.match(boot, /import\s*\{\s*resolveTheme,\s*themeVars\s*\}\s*from\s*["']@\/src\/core["']/);
		assert.doesNotMatch(boot, /#[0-9a-fA-F]{3,8}\b/, "服务端启动模块不得拷贝硬编码主题色值");
		assert.doesNotMatch(boot, /@\/src\/core\//, "服务端启动模块不得深层引用 src/core 子模块");
		assert.doesNotMatch(boot, /from\s+["']@\/src\/server["']|from\s+["']node:fs["']/);

		const bootImporters: string[] = [];
		const walk = (dir: string) => {
			for (const entry of fs.readdirSync(path.resolve(root, dir), { withFileTypes: true })) {
				const relative = path.join(dir, entry.name);
				if (entry.isDirectory()) {
					walk(relative);
				} else if (/\.[tj]sx?$/.test(entry.name) && relative !== "components/huoran/public-demo-boot.tsx") {
					const src = read(relative);
					if (/from\s*["'](?:@\/components\/huoran\/|\.\/)?public-demo-boot["']/.test(src)) {
						bootImporters.push(relative);
					}
				}
			}
		};
		walk("app");
		walk("components");
		assert.deepEqual(bootImporters.sort(), ["app/layout.tsx"]);
	});

	it("PrivateWorkspaceLayout 服务端包装聚合全部旧 Provider，并由 Client Component 的 next/dynamic 独立分块且保留 SSR", () => {
		const wrapper = read("app/_private/private-workspace-layout.tsx");
		const loader = read("app/_private/private-workspace-loader.tsx");
		const providers = read("app/_private/private-workspace-providers.tsx");

		// 服务端包装本身不得进入客户端模块图，只负责把私人依赖交给 thin client 分块加载。
		assert.doesNotMatch(wrapper, /^\s*["']use client["']/m, "PrivateWorkspaceLayout 必须是服务端专属模块");
		assert.match(wrapper, /import\s*\{\s*PrivateWorkspaceLoader\s*\}\s*from\s*["']\.\/private-workspace-loader["']/);
		assert.match(
			wrapper,
			/<PrivateWorkspaceLoader appearance=\{appearance\} theme=\{theme\}>\s*\{children\}\s*<\/PrivateWorkspaceLoader>/,
		);
		for (const spec of privateModuleSpecs) {
			assert.equal(
				wrapper.includes(`from "${spec}"`) || wrapper.includes(`from '${spec}'`) || wrapper.includes(`import("${spec}")`),
				false,
				`PrivateWorkspaceLayout 不得直接承载私人模块: ${spec}`,
			);
		}

		// next/dynamic 必须在 Client Component 中；禁止 ssr:false，保证私人首屏 SSR 与更新监听完整。
		assert.match(loader, /^\s*["']use client["']/m);
		assert.match(loader, /import\s+dynamic\s+from\s+["']next\/dynamic["']/);
		assert.match(
			loader,
			/const\s+PrivateWorkspaceProviders\s*=\s*dynamic\(\(\)\s*=>\s*import\("\.\/private-workspace-providers"\)\.then\(\(mod\)\s*=>\s*mod\.PrivateWorkspaceProviders\)\s*,?\s*\)/,
		);
		assert.doesNotMatch(loader, /from\s+["']\.\/private-workspace-providers["']/);
		assert.doesNotMatch(loader, /\bssr\s*:\s*false\b/);
		for (const spec of privateModuleSpecs) {
			assert.equal(
				loader.includes(`from "${spec}"`) || loader.includes(`from '${spec}'`) || loader.includes(`import("${spec}")`),
				false,
				`PrivateWorkspaceLoader 只能通过动态目标间接分块: ${spec}`,
			);
		}
		assert.match(
			loader,
			/<PrivateWorkspaceProviders appearance=\{appearance\} theme=\{theme\}>\s*\{children\}\s*<\/PrivateWorkspaceProviders>/,
		);

		// 全部旧 Provider 与更新横幅保留在独立分块目标中，且保持原层叠顺序。
		assert.match(providers, /^\s*["']use client["']/m);
		for (const [symbol, spec] of [
			["ServerEventsProvider", "@/components/server-events"],
			["PluginsProvider", "@/components/plugins"],
			["AppearanceProvider", "@/components/settings/appearance"],
			["SidebarProvider", "@/components/sidebar"],
			["ActivityProvider", "@/components/activity-dock"],
			["AppShell", "@/components/sidebar"],
			["UpdateBanner", "@/components/update-banner"],
		] as const) {
			assert.ok(providers.includes(symbol), `PrivateWorkspaceProviders 缺少旧组件: ${symbol}`);
			assert.ok(
				providers.includes(`from "${spec}"`) || providers.includes(`from '${spec}'`),
				`PrivateWorkspaceProviders 必须从原模块导入: ${spec}`,
			);
		}
		assert.ok(providers.includes("initialAppearance={appearance}"));
		assert.ok(providers.includes("initialTheme={theme}"));
		assert.match(providers, /<AppShell>\{children\}<\/AppShell>/);

		let previousIndex = -1;
		for (const tag of [
			"<ServerEventsProvider>",
			"<PluginsProvider>",
			"<AppearanceProvider",
			"<SidebarProvider>",
			"<ActivityProvider>",
			"<AppShell>",
		]) {
			const index = providers.indexOf(tag);
			assert.ok(index > previousIndex, `Provider 层叠顺序不得改变: ${tag}`);
			previousIndex = index;
		}
		assert.ok(providers.indexOf("<UpdateBanner />") > providers.indexOf("</ServerEventsProvider>"));
	});

	it("app/demo/page.tsx 公开分支保持干净，私人 DemoPageChrome 经服务端包装与 next/dynamic 独立分块", () => {
		const source = read("app/demo/page.tsx");
		const wrapper = read("app/_private/private-demo-page.tsx");
		const loader = read("app/_private/private-demo-page-loader.tsx");

		assert.match(source, /import\s*\{\s*isPublicDemo\s*\}\s*from\s*["']@\/src\/server["']/);
		assert.doesNotMatch(source, /readIsPublicDemo|as\s*\{\s*isPublicDemo\??:|同事分支合并|兼容读取/);

		const publicBranchStart = source.indexOf("if (isPublicDemo())");
		const privateWrapperImport = source.indexOf('import("../_private/private-demo-page")');
		assert.ok(publicBranchStart > 0, "app/demo/page.tsx 必须包含公开模式隔离分支");
		assert.ok(privateWrapperImport > publicBranchStart, "私人演示包装必须在公开分支之后按需加载");

		const publicBranch = source.slice(publicBranchStart, privateWrapperImport);
		assert.match(publicBranch, /<DemoLesson/);
		assert.match(publicBranch, /showHeader=\{false\}/);
		assert.match(publicBranch, /homeHref=\{null\}/);
		assert.match(publicBranch, /coursesHref=\{null\}/);
		assert.equal(publicBranch.includes("_private/private-demo-page"), false);

		// 页面整文件不得直接引用 DemoPageChrome / Sidebar / Appearance，也不得静态导入私人包装。
		assert.doesNotMatch(source, /demo-page-chrome|components\/sidebar|components\/settings\/appearance/);
		assert.doesNotMatch(source, /^\s*import\s+.*_private\/private-demo-page/m);
		const privateBranch = source.slice(publicBranchStart);
		assert.match(
			privateBranch,
			/const \{\s*PrivateDemoPage\s*\}\s*=\s*await import\("\.\.\/_private\/private-demo-page"\);/,
		);
		assert.match(privateBranch, /return <PrivateDemoPage initialStep=\{initialStep\}\s*\/>;/);

		assert.doesNotMatch(wrapper, /^\s*["']use client["']/m, "PrivateDemoPage 必须是服务端专属模块");
		assert.match(wrapper, /import\s*\{\s*PrivateDemoPageLoader\s*\}\s*from\s*["']\.\/private-demo-page-loader["']/);
		assert.match(wrapper, /<PrivateDemoPageLoader initialStep=\{initialStep\}\s*\/>/);
		assert.doesNotMatch(wrapper, /demo-page-chrome|components\/sidebar|components\/settings\/appearance/);

		assert.match(loader, /^\s*["']use client["']/m);
		assert.match(loader, /import\s+dynamic\s+from\s+["']next\/dynamic["']/);
		assert.match(
			loader,
			/const\s+DemoPageChrome\s*=\s*dynamic\(\(\)\s*=>\s*import\("@\/components\/huoran\/demo-page-chrome"\)\.then\(\(mod\)\s*=>\s*mod\.DemoPageChrome\)\s*,?\s*\)/,
		);
		assert.doesNotMatch(loader, /from\s+["']@\/components\/huoran\/demo-page-chrome["']/);
		assert.doesNotMatch(loader, /\bssr\s*:\s*false\b/);
		assert.doesNotMatch(loader, /from\s+["']@\/components\/(?:sidebar|settings\/appearance)["']/);
		assert.match(loader, /<DemoPageChrome initialStep=\{initialStep\}\s*\/>/);

		// 私人 chrome 本身保持原路由与课程入口能力，不被本次拆包改写。
		const chromeSource = read("components/huoran/demo-page-chrome.tsx");
		assert.match(chromeSource, /useRouter/);
		assert.match(chromeSource, /coursesHref="\/courses"/);
		assert.match(chromeSource, /onNavigate=\{navigate\}/);
		assert.match(chromeSource, /SidebarToggle/);
	});

	it("error / not-found 等公共加载点不引用私人工作台模块或 Provider", () => {
		for (const relativePath of ["app/error.tsx", "app/not-found.tsx"]) {
			const source = read(relativePath);
			for (const spec of privateModuleSpecs) {
				assert.equal(
					source.includes(`from "${spec}"`) || source.includes(`from '${spec}'`),
					false,
					`${relativePath} 不得引用私人模块: ${spec}`,
				);
			}
			assert.doesNotMatch(source, /_private\/(?:private-workspace|private-demo-page)/);
			for (const symbol of providerSymbols) {
				assert.equal(source.includes(symbol), false, `${relativePath} 不得引用私人上下文符号: ${symbol}`);
			}
		}
	});
});
