/**
 * 公开下载页与公开课入口回归：
 * - 四状态区分：未发布 / 检查失败 / 文件不完整不渲染假下载或假按钮，available 才展示真实链接与元数据；
 * - 版本、文件大小、可选 SHA-256 可复制及 Windows 首次运行放行指引；
 * - 服务端页面个人环境先 redirect("/demo") 且不联网，公开站经服务端 barrel 获取发布信息；
 * - 边界：页面函数只从 @/src/server 读取，组件类型只从 @/src/core 导入；
 * - 复用公开 shell 时下载页顶部回到示范课且不指回本页，入口普通锚点不预取；
 * - 隔离不调用个人 API / SSE，复制校验值仅使用本地剪贴板。
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import {
	DesktopDownloadsContent,
	formatDownloadSize,
	formatReleaseVersion,
} from "../components/huoran/desktop-downloads.tsx";
import { PublicDemoShell } from "../components/huoran/public-demo-shell.tsx";
import { publicDemoThemeBoot } from "../components/huoran/public-demo-boot.tsx";
import {
	PUBLIC_DEMO_DESKTOP_RELEASE_URL,
	PUBLIC_DEMO_DOWNLOADS_PATH,
	PUBLIC_DEMO_SELF_HOST_URL,
	type PublicDemoThemeBoots,
} from "../components/huoran/public-demo-contract.ts";
import DesktopDownloadsPage, {
	dynamic as downloadsPageDynamic,
	metadata as downloadsPageMetadata,
} from "../app/demo/downloads/page.tsx";
import type { DesktopRelease } from "../src/core/index.ts";
import { getPublicDesktopRelease } from "../src/server/index.ts";

const PUBLIC_DEMO_THEME_BOOTS: PublicDemoThemeBoots = {
	light: publicDemoThemeBoot("light"),
	dark: publicDemoThemeBoot("dark"),
};

const ASSET_BASE = "https://github.com/tigerroarm/huoran/releases/download/v1.2.3";
const AVAILABLE_RELEASE: Extract<DesktopRelease, { status: "available" }> = {
	status: "available",
	version: "1.2.3",
	downloads: {
		mac: {
			name: "Huoran-1.2.3-arm64.dmg",
			size: 142_606_336,
			url: `${ASSET_BASE}/Huoran-1.2.3-arm64.dmg`,
			sha256: "a".repeat(64),
		},
		windows: {
			name: "Huoran-1.2.3-x64-setup.exe",
			size: 98_304_000,
			url: `${ASSET_BASE}/Huoran-1.2.3-x64-setup.exe`,
			sha256: "b".repeat(64),
		},
		appImage: {
			name: "Huoran-1.2.3-x86_64.AppImage",
			size: 120_586_240,
			url: `${ASSET_BASE}/Huoran-1.2.3-x86_64.AppImage`,
			sha256: "c".repeat(64),
		},
		deb: {
			name: "Huoran-1.2.3-amd64.deb",
			size: 89_128_960,
			url: `${ASSET_BASE}/Huoran-1.2.3-amd64.deb`,
		},
	},
};

function renderPageMarkup(release: DesktopRelease): string {
	return renderToStaticMarkup(<DesktopDownloadsContent release={release} />);
}

function installDomEnv() {
	const dom = parseHTML("<!doctype html><html lang='zh-CN' class='light'><body><div id='root'></div></body></html>");
	const fetchCalls: unknown[] = [];
	let eventSourceCalls = 0;
	const storageMap = new Map<string, string>();
	const localStorageMock = {
		getItem(key: string) {
			return storageMap.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			storageMap.set(key, value);
		},
	};
	Object.defineProperty(dom.window, "location", {
		configurable: true,
		value: new URL("https://huoran.vercel.app/demo/downloads"),
	});
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: localStorageMock,
	});
	Object.defineProperty(dom.window, "scrollTo", {
		configurable: true,
		value: () => {},
	});
	Object.defineProperty(dom.window, "matchMedia", {
		configurable: true,
		value: () => ({ matches: false }),
	});

	class ForbiddenEventSource {
		constructor(url: string) {
			eventSourceCalls += 1;
			throw new Error(`公开下载页严禁建立 SSE 连接: ${url}`);
		}
	}

	const clipboard = {
		writeText: async (_value: string) => {},
	};
	Object.defineProperty(dom.window, "navigator", {
		configurable: true,
		value: { clipboard },
	});

	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLAnchorElement: dom.window.HTMLAnchorElement,
		HTMLButtonElement: dom.window.HTMLButtonElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		KeyboardEvent: dom.window.KeyboardEvent,
		localStorage: localStorageMock,
		navigator: { clipboard },
		IS_REACT_ACT_ENVIRONMENT: true,
		EventSource: ForbiddenEventSource,
		fetch: async (input: unknown) => {
			fetchCalls.push(input);
			throw new Error(`公开下载页严禁调用后端 API: ${String(input)}`);
		},
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	return {
		dom,
		clipboard,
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

describe("公开下载页四状态与诚实下载约束", () => {
	it("未发布、检查失败、文件不完整文案与状态互相区分，均不渲染假下载或假按钮", () => {
		const cases = [
			{
				status: "unpublished" as const,
				statusSentence: "桌面版尚未发布公开安装包。",
				expectStatus: /桌面版尚未发布公开安装包。/,
				reject: /暂时无法检查|检查失败|不完整/,
			},
			{
				status: "unavailable" as const,
				statusSentence: "暂时无法检查桌面版发布状态，请稍后再试。",
				expectStatus: /暂时无法检查桌面版发布状态，请稍后再试。/,
				reject: /尚未发布|不完整/,
			},
			{
				status: "incomplete" as const,
				statusSentence: "桌面版安装包不完整，暂时不能下载。",
				expectStatus: /桌面版安装包不完整，暂时不能下载。/,
				reject: /尚未发布|暂时无法检查/,
			},
		];

		for (const entry of cases) {
			const html = renderPageMarkup({ status: entry.status });
			const doc = parseHTML(html).document;
			const root = doc.querySelector("[data-testid='desktop-downloads-page']");
			assert.ok(root, `${entry.status} 应渲染下载页根节点`);
			assert.equal(root.getAttribute("data-release-status"), entry.status);
			assert.equal(doc.querySelector("h1")?.textContent?.trim(), "下载豁然");
			assert.match(html, entry.expectStatus);
			assert.doesNotMatch(html, entry.reject);
			assert.doesNotMatch(html, /暂无可下载文件/);
			assert.doesNotMatch(html, /4 个平台|共 4 个平台/);
			assert.equal(doc.querySelectorAll("a[download]").length, 0, `${entry.status} 不得出现下载链接`);
			assert.equal(doc.querySelectorAll("button").length, 0, `${entry.status} 不得出现假下载按钮`);
			assert.doesNotMatch(html, /releases\/download/);

			// 标题下正文只说明一次当前状态，不在每个平台行重复同一条灰状态。
			const header = doc.querySelector("header");
			assert.ok(header, `${entry.status} 应渲染标题区域`);
			assert.match(header.textContent ?? "", entry.expectStatus);
			assert.equal(html.split(entry.statusSentence).length - 1, 1, `${entry.status} 状态说明只应出现一次`);
			assert.doesNotMatch(html, /查看豁然桌面版支持的系统与安装包/);
			assert.doesNotMatch(header.textContent ?? "", /[：；]/);
			const statusSection = doc.querySelector("[data-testid='desktop-downloads-status']");
			assert.ok(statusSection, `${entry.status} 应渲染状态操作区域`);
			assert.equal(statusSection.getAttribute("data-release-status"), entry.status);
			assert.doesNotMatch(statusSection.textContent ?? "", /[：；]/);

			// 简明列出系统、架构和真实扩展名，不显示普通人不需要的打包术语。
			const platformList = doc.querySelector("[data-testid='desktop-platform-list']")!;
			const platformText = platformList.textContent ?? "";
			for (const expected of [
				"macOS Apple Silicon",
				"M 系列 · .dmg",
				"Windows 10/11 x64",
				".exe 安装包",
				"Linux AppImage",
				"x86_64 · .AppImage",
				"Linux Debian",
				"amd64 · .deb",
			]) {
				assert.ok(platformText.includes(expected), `${entry.status} 缺少系统与格式说明 ${expected}`);
			}
			assert.equal(doc.querySelectorAll("[data-testid='desktop-platform-list'] [data-platform]").length, 4);
			assert.equal(doc.querySelectorAll("[data-testid^='platform-status-']").length, 0);
			assert.doesNotMatch(platformText, /尚未发布|暂时无法|不完整|暂无可下载文件/);
			assert.doesNotMatch(html, /NSIS/);

			// 未发布/失败/不完整时，继续网页版示范课与个人版自托管说明是最明显的可执行项。
			const continueLink = doc.querySelector("[data-testid='downloads-continue-demo']");
			assert.ok(continueLink);
			assert.equal(continueLink.getAttribute("href"), "/demo");
			assert.match(continueLink.textContent ?? "", /继续网页版示范课/);
			const selfHostLink = doc.querySelector("[data-testid='downloads-self-host-link']");
			assert.ok(selfHostLink);
			assert.equal(selfHostLink.getAttribute("href"), PUBLIC_DEMO_SELF_HOST_URL);
			assert.equal(selfHostLink.getAttribute("target"), "_blank");
			assert.equal(selfHostLink.getAttribute("rel"), "noopener noreferrer");
			assert.match(selfHostLink.textContent ?? "", /个人版自托管说明/);
			assert.doesNotMatch(html, /自托管说明会打开部署文档/);
		}
	});

	it("公开官网下载页指向免密钥示范，自托管保持返回真实工作区", () => {
		for (const release of [AVAILABLE_RELEASE, { status: "unavailable" as const }]) {
			const publicDoc = parseHTML(renderToStaticMarkup(<DesktopDownloadsContent release={release} webHome publicSite />)).document;
			const publicEntry = publicDoc.querySelector("[data-web-home]") ?? publicDoc.querySelector("[data-testid='downloads-continue-demo']");
			assert.equal(publicEntry?.getAttribute("href"), "/demo");
			assert.equal(publicEntry?.textContent?.trim(), "课程示例");
			assert.equal(publicDoc.querySelectorAll("header a[href='/']").length, 0);
			const privateDoc = parseHTML(renderToStaticMarkup(<DesktopDownloadsContent release={release} webHome />)).document;
			assert.equal(privateDoc.querySelector("[data-web-home]")?.getAttribute("href"), "/");
			assert.match(privateDoc.querySelector("[data-web-home]")?.textContent ?? "", /直接使用网页版/);
		}
	});

	it("available 才展示四个真实下载链接、版本、大小、可选校验值与 Windows 首次运行放行指引", () => {
		const html = renderPageMarkup(AVAILABLE_RELEASE);
		const doc = parseHTML(html).document;
		const root = doc.querySelector("[data-testid='desktop-downloads-page']")!;
		assert.equal(root.getAttribute("data-release-status"), "available");
		assert.equal(root.getAttribute("data-version"), "1.2.3");
		assert.match(html, /下载豁然/);
		assert.equal(doc.querySelector("[data-testid='desktop-release-version']")?.textContent?.trim(), "v1.2.3");
		assert.match(html, /3 个系统 · 4 个安装包/);
		assert.doesNotMatch(html, /4 个平台|共 4 个平台/);

		const platformText = doc.querySelector("[data-testid='desktop-platform-list']")?.textContent ?? "";
		for (const expected of [
			"macOS Apple Silicon",
			"M 系列 · .dmg",
			"Windows 10/11 x64",
			".exe 安装包",
			"Linux AppImage",
			"x86_64 · .AppImage",
			"Linux Debian",
			"amd64 · .deb",
		]) {
			assert.ok(platformText.includes(expected), `缺少系统与格式说明 ${expected}`);
		}
		assert.doesNotMatch(html, /NSIS/);

		for (const key of ["mac", "windows", "appImage", "deb"] as const) {
			const asset = AVAILABLE_RELEASE.downloads[key];
			const link = doc.querySelector(`[data-testid='download-${key}']`);
			assert.ok(link, `缺少 ${key} 下载链接`);
			assert.equal(link.getAttribute("href"), asset.url);
			assert.equal(link.getAttribute("download"), asset.name);
			assert.equal(doc.querySelector(`[data-testid='asset-name-${key}']`)?.textContent?.trim(), asset.name);
			assert.equal(
				doc.querySelector(`[data-testid='asset-size-${key}']`)?.textContent?.trim(),
				formatDownloadSize(asset.size),
			);
		}
		assert.equal(doc.querySelectorAll("[data-testid^='download-']").length, 4);

		// 有校验值才展示完整 SHA-256 与复制按钮；缺失校验值的 deb 不伪造空值。
		for (const key of ["mac", "windows", "appImage"] as const) {
			const sha = AVAILABLE_RELEASE.downloads[key].sha256!;
			assert.equal(doc.querySelector(`[data-testid='asset-sha256-${key}']`)?.textContent?.trim(), sha);
			assert.ok(doc.querySelector(`[data-testid='copy-checksum-${key}']`));
		}
		assert.equal(doc.querySelector("[data-testid='asset-sha256-deb']"), null);
		assert.equal(doc.querySelector("[data-testid='copy-checksum-deb']"), null);

		// Windows 首次运行放行指引明确可见；不得宣称 macOS 包已签名或已公证。
		const windowsNotice = doc.querySelector("[data-testid='windows-unsigned-notice']");
		assert.ok(windowsNotice);
		assert.match(windowsNotice.textContent ?? "", /仍要运行/);
		assert.match(windowsNotice.textContent ?? "", /更多信息/);
		assert.doesNotMatch(html, /已签名|公证|notariz/i);
		const macRowText = doc.querySelector("[data-platform='mac']")?.textContent ?? "";
		assert.doesNotMatch(macRowText, /签名|公证/);

		// available 时自托管仅作为次级说明，不抢主下载入口。
		const selfHostNote = doc.querySelector(`a[href='${PUBLIC_DEMO_SELF_HOST_URL}']`);
		assert.ok(selfHostNote);
		assert.equal(doc.querySelectorAll("[data-testid^='download-']").length, 4);
		assert.equal(doc.querySelector("[data-testid='downloads-continue-demo']"), null);
	});

	it("版本与文件大小格式化稳定且不伪造未知大小", () => {
		assert.equal(formatReleaseVersion("1.2.3"), "v1.2.3");
		assert.equal(formatReleaseVersion("v1.2.3"), "v1.2.3");
		assert.equal(formatReleaseVersion("   "), "未知版本");
		assert.equal(formatDownloadSize(0), "大小未知");
		assert.equal(formatDownloadSize(512), "512 B");
		assert.equal(formatDownloadSize(1024), "1.0 KB");
		assert.equal(formatDownloadSize(1024 * 1024), "1.0 MB");
		assert.equal(formatDownloadSize(142_606_336), "136.0 MB");
	});
});

describe("公开下载页客户端隔离与校验值复制", () => {
	it("挂载与复制校验值只走本地剪贴板，零 fetch / SSE；复制失败有明确反馈", async () => {
		const env = installDomEnv();
		const copied: string[] = [];
		env.clipboard.writeText = async (value: string) => {
			copied.push(value);
		};
		const { createRoot } = await import("react-dom/client");
		const root = createRoot(document.getElementById("root")!);
		try {
			await act(async () => {
				root.render(
					<PathnameContext.Provider value={PUBLIC_DEMO_DOWNLOADS_PATH}>
						<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
							<DesktopDownloadsContent release={AVAILABLE_RELEASE} />
						</PublicDemoShell>
					</PathnameContext.Provider>,
				);
			});

			// 下载页外壳不指回本页，顶部回到示范课；主题切换与发布页/自托管兜底仍在。
			assert.equal(document.querySelectorAll(`a[href="${PUBLIC_DEMO_DOWNLOADS_PATH}"]`).length, 0);
			const backLink = document.querySelector<HTMLAnchorElement>('[data-testid="public-demo-back-link"]');
			assert.ok(backLink);
			assert.equal(backLink.getAttribute("href"), "/demo");
			assert.equal(document.querySelectorAll('[data-testid="huoran-theme-toggle"]').length, 1);
			assert.ok(document.querySelector(`a[href="${PUBLIC_DEMO_DESKTOP_RELEASE_URL}"]`));
			assert.ok(document.querySelector(`a[href="${PUBLIC_DEMO_SELF_HOST_URL}"]`));

			const macCopy = document.querySelector<HTMLButtonElement>('[data-testid="copy-checksum-mac"]')!;
			await act(async () => {
				macCopy.click();
			});
			assert.deepEqual(copied, [AVAILABLE_RELEASE.downloads.mac.sha256]);
			assert.equal(macCopy.textContent?.includes("已复制"), true);

			// 反例：剪贴板 API 抛错时显示复制失败，不误报成功、不发起网络请求。
			env.clipboard.writeText = async () => {
				throw new Error("clipboard blocked");
			};
			const windowsCopy = document.querySelector<HTMLButtonElement>('[data-testid="copy-checksum-windows"]')!;
			await act(async () => {
				windowsCopy.click();
			});
			assert.equal(windowsCopy.textContent?.includes("复制失败"), true);
			assert.equal(env.fetchCalls.length, 0);
			assert.equal(env.eventSourceCalls, 0);
		} finally {
			await act(async () => root.unmount());
			env.restore();
		}
	});
});

describe("公开下载页服务端契约与隔离", () => {
	it("页面为显式访问的动态服务端组件，经服务端 barrel 获取发布信息并在个人环境先 redirect(/demo) 不联网", async () => {
		assert.equal(downloadsPageDynamic, "force-dynamic");
		assert.equal(downloadsPageMetadata.title, "下载豁然");
		assert.equal(typeof getPublicDesktopRelease, "function");

		const pageSource = fs.readFileSync(path.resolve(process.cwd(), "app/demo/downloads/page.tsx"), "utf8");
		assert.doesNotMatch(pageSource, /^\s*["']use client["']/m);
		assert.match(pageSource, /export const dynamic = "force-dynamic";/);
		assert.match(
			pageSource,
			/import\s*\{[^}]*\bgetPublicDesktopRelease\b[^}]*\}\s*from\s*["']@\/src\/server["']/,
		);
		assert.match(
			pageSource,
			/import\s+type\s*\{[^}]*\bDesktopRelease\b[^}]*\}\s*from\s*["']@\/src\/core["']/,
		);
		assert.doesNotMatch(pageSource, /@\/src\/server\/desktop-downloads/);
		assert.doesNotMatch(pageSource, /eslint-disable/);
		assert.doesNotMatch(pageSource, /\/api\//);
		assert.doesNotMatch(
			pageSource,
			/useRouter|next\/navigation.*push|sidebar|appearance|private-workspace|components\/huoran\/demo-page-chrome/,
		);

		const componentSource = fs.readFileSync(
			path.resolve(process.cwd(), "components/huoran/desktop-downloads.tsx"),
			"utf8",
		);
		assert.match(
			componentSource,
			/import\s+type\s*\{[^}]*\bDesktopAsset\b[^}]*\bDesktopRelease\b[^}]*\}\s*from\s*["']@\/src\/core["']/,
		);
		assert.doesNotMatch(componentSource, /@\/src\/server/);
		assert.doesNotMatch(componentSource, /eslint-disable/);

		const redirectIndex = pageSource.indexOf("if (!isPublicDemo())");
		const fetchIndex = pageSource.indexOf("getPublicDesktopRelease()");
		assert.ok(redirectIndex > 0, "页面必须检查公开模式");
		assert.ok(fetchIndex > redirectIndex, "必须先完成个人环境重定向，再拉取桌面版发布信息");
		assert.match(pageSource, /redirect\("\/demo"\)/);

		const savedEnv = {
			LH_PUBLIC_DEMO: process.env.LH_PUBLIC_DEMO,
			VERCEL: process.env.VERCEL,
			VERCEL_ENV: process.env.VERCEL_ENV,
		};
		const originalFetch = globalThis.fetch;
		let fetchCalls = 0;
		globalThis.fetch = (async () => {
			fetchCalls += 1;
			throw new Error("个人环境不应联网检查发布");
		}) as typeof fetch;
		try {
			delete process.env.LH_PUBLIC_DEMO;
			delete process.env.VERCEL;
			delete process.env.VERCEL_ENV;
			await assert.rejects(
				() => DesktopDownloadsPage(),
				(error: unknown) => {
					assert.ok(error instanceof Error);
					assert.equal(error.message, "NEXT_REDIRECT");
					assert.equal((error as Error & { digest?: string }).digest, "NEXT_REDIRECT;replace;/demo;307;");
					return true;
				},
			);
			assert.equal(fetchCalls, 0, "个人环境不得发起发布检查请求");
		} finally {
			globalThis.fetch = originalFetch;
			for (const [key, value] of Object.entries(savedEnv)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	});

	it("公开课入口保持普通锚点不预取，下载页不出现重复下载入口或指回本页的导航", () => {
		const shellSource = fs.readFileSync(path.resolve(process.cwd(), "components/huoran/public-demo-shell.tsx"), "utf8");
		assert.match(
			shellSource,
			/<a\s+href=\{PUBLIC_DEMO_DOWNLOADS_PATH\}[\s\S]*?data-testid="public-demo-downloads-link"/,
		);
		assert.doesNotMatch(shellSource, /<Link[^>]*href=\{PUBLIC_DEMO_DOWNLOADS_PATH\}/);
		assert.match(shellSource, /href=\{PUBLIC_DEMO_DESKTOP_RELEASE_URL\}/);

		const demoHtml = renderToStaticMarkup(
			<PathnameContext.Provider value="/demo">
				<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
					<div>示范课正文</div>
				</PublicDemoShell>
			</PathnameContext.Provider>,
		);
		const demoDoc = parseHTML(demoHtml).document;
		assert.equal(demoDoc.querySelectorAll(`a[href="${PUBLIC_DEMO_DOWNLOADS_PATH}"]`).length, 1);
		const entry = demoDoc.querySelector('[data-testid="public-demo-downloads-link"]');
		assert.equal(entry?.getAttribute("target"), null);
		assert.equal(entry?.getAttribute("prefetch"), null);

		const downloadsHtml = renderToStaticMarkup(
			<PathnameContext.Provider value={PUBLIC_DEMO_DOWNLOADS_PATH}>
				<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
					<DesktopDownloadsContent release={{ status: "unpublished" }} />
				</PublicDemoShell>
			</PathnameContext.Provider>,
		);
		const downloadsDoc = parseHTML(downloadsHtml).document;
		assert.equal(downloadsDoc.querySelectorAll(`a[href="${PUBLIC_DEMO_DOWNLOADS_PATH}"]`).length, 0);
		assert.equal(downloadsDoc.querySelectorAll('[data-testid="huoran-theme-toggle"]').length, 1);
		assert.ok(downloadsDoc.querySelector('[data-testid="public-demo-back-link"]'));
		assert.ok(downloadsDoc.querySelector(`a[href="${PUBLIC_DEMO_SELF_HOST_URL}"]`));
		assert.ok(downloadsDoc.querySelector(`a[href="${PUBLIC_DEMO_DESKTOP_RELEASE_URL}"]`));
	});
});
