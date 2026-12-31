/**
 * 公开示范课离线控制、断网真实导航与公开 webmanifest 契约测试：
 * - 离线控制只在公开示范课页面展示，遵循独立离线模块契约，不直接操作缓存/配额/本地学习进度；
 * - 覆盖不支持浏览器、首次保存、保存失败重试、已保存后按需更新、清除确认（含 Esc/焦点）与清除失败重试；
 * - 同一时刻只允许一个在途操作，状态查询只发起一次；
 * - 断网时切课与返回 /demo 走真实文档导航，阻止 Next Link 客户端导航；
 * - 公开 /demo/manifest.webmanifest 仅公开模式返回，复用已有图标与品牌，私有模式 404。
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot, type Root } from "react-dom/client";
import Link from "next/link";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { parseHTML } from "linkedom";
import {
	PublicDemoOfflineControl,
	type PublicDemoOfflineApi,
} from "../components/huoran/public-demo-offline-control.tsx";
import { PublicDemoShell } from "../components/huoran/public-demo-shell.tsx";
import { PUBLIC_DEMO_OFFLINE_PAGES } from "../components/huoran/public-demo-offline.ts";
import { publicDemoThemeBoot } from "../components/huoran/public-demo-boot.tsx";
import type { PublicDemoThemeBoots } from "../components/huoran/public-demo-contract.ts";
import { GET as getPublicDemoManifest } from "../app/demo/manifest.webmanifest/route.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (relative: string) => fs.readFileSync(path.join(ROOT, relative), "utf8");

const THEME_BOOTS: PublicDemoThemeBoots = {
	light: publicDemoThemeBoot("light"),
	dark: publicDemoThemeBoot("dark"),
};

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (reason?: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function flush(): Promise<void> {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

interface MountedEnv {
	dom: ReturnType<typeof parseHTML>;
	host: HTMLElement;
	assignedUrls: string[];
	focusCalls: Element[];
	storageMap: Map<string, string>;
	setOnline(online: boolean): void;
	render(node: React.ReactNode): Promise<void>;
	flush(): Promise<void>;
	cleanup(): Promise<void>;
}

async function mountEnv(
	node: React.ReactNode,
	options?: {
		url?: string;
		online?: boolean;
		storageSeed?: Record<string, string>;
	},
): Promise<MountedEnv> {
	const dom = parseHTML(
		"<!doctype html><html lang='zh-CN' class='light'><body><div id='root'></div></body></html>",
	);
	const host = dom.document.getElementById("root") as HTMLElement;
	const assignedUrls: string[] = [];
	const focusCalls: Element[] = [];
	const storageMap = new Map(Object.entries(options?.storageSeed ?? {}));
	const navigatorMock = { onLine: options?.online ?? true, userAgent: "fixture" };
	const initialUrl = options?.url ?? "https://huoran.vercel.app/demo";
	const parsedUrl = new URL(initialUrl);
	const locationMock = {
		get href() {
			return initialUrl;
		},
		get origin() {
			return parsedUrl.origin;
		},
		get pathname() {
			return parsedUrl.pathname;
		},
		get search() {
			return parsedUrl.search;
		},
		get hash() {
			return parsedUrl.hash;
		},
		assign(url: string) {
			assignedUrls.push(url);
		},
	};
	const localStorageMock = {
		getItem(key: string) {
			return storageMap.get(key) ?? null;
		},
		setItem(key: string, value: string) {
			storageMap.set(key, value);
		},
		removeItem(key: string) {
			storageMap.delete(key);
		},
		clear() {
			storageMap.clear();
		},
	};

	Object.defineProperty(dom.window, "location", {
		configurable: true,
		value: locationMock,
	});
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: localStorageMock,
	});
	Object.defineProperty(dom.window, "navigator", {
		configurable: true,
		value: navigatorMock,
	});
	Object.defineProperty(dom.window, "scrollTo", {
		configurable: true,
		value: () => {},
	});
	Object.defineProperty(dom.window, "matchMedia", {
		configurable: true,
		value: () => ({ matches: false }),
	});
	const origFocus = dom.window.HTMLElement.prototype.focus;
	dom.window.HTMLElement.prototype.focus = function (this: Element, ...args: unknown[]) {
		focusCalls.push(this);
		try {
			return origFocus?.apply(this, args as never);
		} catch {
			return undefined;
		}
	};

	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		navigator: navigatorMock,
		HTMLElement: dom.window.HTMLElement,
		HTMLAnchorElement: dom.window.HTMLAnchorElement,
		HTMLButtonElement: dom.window.HTMLButtonElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLFieldSetElement: dom.window.HTMLFieldSetElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		MouseEvent: dom.window.MouseEvent,
		KeyboardEvent: dom.window.KeyboardEvent,
		localStorage: localStorageMock,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const root: Root = createRoot(host);
	await act(async () => {
		root.render(node);
	});
	await flush();

	return {
		dom,
		host,
		assignedUrls,
		focusCalls,
		storageMap,
		setOnline(online: boolean) {
			navigatorMock.onLine = online;
		},
		async render(nextNode: React.ReactNode) {
			await act(async () => {
				root.render(nextNode);
			});
			await flush();
		},
		flush,
		async cleanup() {
			await act(async () => {
				root.unmount();
			});
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

async function clickElement(element: Element | null): Promise<void> {
	assert.ok(element, "expected element to click");
	await act(async () => {
		(element as HTMLElement).click();
	});
}

interface FakeOfflineApi extends PublicDemoOfflineApi {
	calls: { supported: number; status: number; save: number; clear: number };
	statusImpl: () => Promise<boolean>;
	saveImpl: () => Promise<void>;
	clearImpl: () => Promise<void>;
}

function createFakeApi(options?: {
	supported?: boolean;
	saved?: boolean;
	status?: () => Promise<boolean>;
	save?: () => Promise<void>;
	clear?: () => Promise<void>;
}): FakeOfflineApi {
	let saved = options?.saved ?? false;
	const calls = { supported: 0, status: 0, save: 0, clear: 0 };
	const api: FakeOfflineApi = {
		calls,
		statusImpl: options?.status ?? (() => Promise.resolve(saved)),
		saveImpl:
			options?.save ??
			(() => {
				saved = true;
				return Promise.resolve();
			}),
		clearImpl:
			options?.clear ??
			(() => {
				saved = false;
				return Promise.resolve();
			}),
		isSupported() {
			calls.supported += 1;
			return options?.supported ?? true;
		},
		status() {
			calls.status += 1;
			return api.statusImpl();
		},
		save() {
			calls.save += 1;
			return api.saveImpl();
		},
		clear() {
			calls.clear += 1;
			return api.clearImpl();
		},
	};
	return api;
}

describe("PublicDemoOfflineControl 状态机与无障碍交互", () => {
	it("SSR 不渲染控制；不支持离线时完全隐藏且不查询状态", async () => {
		const html = renderToStaticMarkup(<PublicDemoOfflineControl api={createFakeApi()} />);
		assert.equal(html, "", "服务端首屏不能假定浏览器支持离线缓存");

		const api = createFakeApi({ supported: false });
		const env = await mountEnv(<PublicDemoOfflineControl api={api} />);
		try {
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-control"]'), null);
			assert.equal(api.calls.status, 0);
			assert.equal(api.calls.save, 0);
			assert.equal(api.calls.clear, 0);
		} finally {
			await env.cleanup();
		}
	});

	it("首次保存：显示离线保存、保存中、已保存，双击只发起一次保存请求且状态只查询一次", async () => {
		const saveGate = deferred();
		const cleanApi = createFakeApi({
			save: () => saveGate.promise,
		});
		const env = await mountEnv(<PublicDemoOfflineControl api={cleanApi} />);
		try {
			const root = env.host.querySelector<HTMLElement>('[data-testid="public-demo-offline-control"]')!;
			assert.ok(root, "支持离线时应显示轻量控制");
			assert.equal(root.getAttribute("data-offline-state"), "idle");
			assert.equal(root.getAttribute("data-offline-saved"), "false");
			assert.equal(root.getAttribute("aria-busy"), null);
			assert.equal(root.getAttribute("role"), "group");
			assert.equal(cleanApi.calls.status, 1);

			const status = env.host.querySelector('[data-testid="public-demo-offline-status"]')!;
			assert.equal(status.getAttribute("role"), "status");
			assert.equal(status.getAttribute("aria-live"), "polite");
			assert.equal(status.textContent?.trim(), "");

			const saveButton = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-save"]')!;
			assert.ok(saveButton);
			assert.equal(saveButton.textContent?.trim(), "离线保存");
			assert.match(saveButton.className, /min-h-11/);
			assert.equal(saveButton.hasAttribute("disabled"), false);

			// 同一 tick 连点两次：同步在途锁只允许一次调用。
			await act(async () => {
				saveButton.click();
				saveButton.click();
			});
			assert.equal(cleanApi.calls.save, 1);
			assert.equal(root.getAttribute("data-offline-state"), "saving");
			assert.equal(root.getAttribute("aria-busy"), "true");
			const savingButton = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-save"]')!;
			assert.equal(savingButton.hasAttribute("disabled"), true);
			assert.equal(savingButton.textContent?.trim(), "保存中…");
			assert.match(env.host.querySelector('[data-testid="public-demo-offline-status"]')?.textContent ?? "", /保存中/);

			saveGate.resolve();
			await env.flush();

			assert.equal(root.getAttribute("data-offline-state"), "saved");
			assert.equal(root.getAttribute("data-offline-saved"), "true");
			assert.equal(root.getAttribute("aria-busy"), null);
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-save"]'), null);
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-status"]')?.textContent?.trim(), "已保存");
			assert.ok(env.host.querySelector('[data-testid="public-demo-offline-update"]'));
			assert.ok(env.host.querySelector('[data-testid="public-demo-offline-clear"]'));
			assert.equal(cleanApi.calls.status, 1, "保存状态切换不得重复查询离线状态");
			assert.equal(cleanApi.calls.save, 1);
		} finally {
			await env.cleanup();
		}
	});

	it("保存失败显示可重试状态，重试成功后进入已保存；状态查询失败不阻塞手动保存", async () => {
		let saveAttempt = 0;
		const api = createFakeApi({
			status: () => Promise.reject(new Error("cache unavailable")),
			save: () => {
				saveAttempt += 1;
				return saveAttempt === 1 ? Promise.reject(new Error("disk full")) : Promise.resolve();
			},
		});
		const env = await mountEnv(<PublicDemoOfflineControl api={api} />);
		try {
			const root = env.host.querySelector<HTMLElement>('[data-testid="public-demo-offline-control"]')!;
			assert.equal(root.getAttribute("data-offline-state"), "idle");

			await clickElement(env.host.querySelector('[data-testid="public-demo-offline-save"]'));
			await env.flush();
			assert.equal(root.getAttribute("data-offline-state"), "error");
			assert.equal(root.getAttribute("data-offline-saved"), "false");
			const error = env.host.querySelector('[data-testid="public-demo-offline-error"]')!;
			assert.ok(error);
			assert.equal(error.getAttribute("role"), "alert");
			assert.match(error.textContent ?? "", /保存失败/);
			const retry = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-save"]')!;
			assert.equal(retry.textContent?.trim(), "重试保存");

			await clickElement(retry);
			await env.flush();
			assert.equal(saveAttempt, 2);
			assert.equal(root.getAttribute("data-offline-state"), "saved");
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-error"]'), null);
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-status"]')?.textContent?.trim(), "已保存");
			assert.equal(api.calls.status, 1);
		} finally {
			await env.cleanup();
		}
	});

	it("已保存后按需更新：更新中禁用操作并保留已保存结论，失败可重试且不重复请求", async () => {
		let updateGate = deferred();
		let attempt = 0;
		const api = createFakeApi({
			saved: true,
			save: () => {
				attempt += 1;
				if (attempt === 1) return updateGate.promise;
				if (attempt === 2) return Promise.reject(new Error("network failed"));
				return Promise.resolve();
			},
		});
		const env = await mountEnv(<PublicDemoOfflineControl api={api} />);
		try {
			const root = env.host.querySelector<HTMLElement>('[data-testid="public-demo-offline-control"]')!;
			assert.equal(root.getAttribute("data-offline-state"), "saved");
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-status"]')?.textContent?.trim(), "已保存");

			const update = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-update"]')!;
			const clear = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-clear"]')!;
			assert.ok(update);
			assert.ok(clear);
			assert.match(update.className, /min-h-11/);
			assert.match(clear.className, /min-h-11/);

			await act(async () => {
				update.click();
				update.click();
			});
			assert.equal(api.calls.save, 1);
			assert.equal(root.getAttribute("data-offline-state"), "updating");
			assert.equal(root.getAttribute("aria-busy"), "true");
			assert.equal(root.getAttribute("data-offline-saved"), "true");
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-update"]')?.hasAttribute("disabled"), true);
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-clear"]')?.hasAttribute("disabled"), true);
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-status"]')?.textContent?.trim(), "更新中…");

			updateGate.resolve();
			await env.flush();
			assert.equal(root.getAttribute("data-offline-state"), "saved");
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-status"]')?.textContent?.trim(), "已保存");

			await clickElement(env.host.querySelector('[data-testid="public-demo-offline-update"]'));
			await env.flush();
			assert.equal(attempt, 2);
			assert.equal(root.getAttribute("data-offline-state"), "error");
			assert.equal(root.getAttribute("data-offline-saved"), "true");
			assert.match(env.host.querySelector('[data-testid="public-demo-offline-error"]')?.textContent ?? "", /更新失败/);
			const retryUpdate = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-update"]')!;
			assert.equal(retryUpdate.textContent?.trim(), "重试更新");

			await clickElement(retryUpdate);
			await env.flush();
			assert.equal(attempt, 3);
			assert.equal(root.getAttribute("data-offline-state"), "saved");
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-error"]'), null);
			assert.equal(api.calls.status, 1);
		} finally {
			await env.cleanup();
		}
	});

	it("清除离线副本需内联确认，Esc/取消不调用清除并归还焦点，确认后只清除离线副本", async () => {
		const clearGate = deferred();
		const api = createFakeApi({
			saved: true,
			clear: () => clearGate.promise,
		});
		const env = await mountEnv(<PublicDemoOfflineControl api={api} />, {
			storageSeed: { "huoran:demo-lesson:v1": "preserved-progress" },
		});
		try {
			const root = env.host.querySelector<HTMLElement>('[data-testid="public-demo-offline-control"]')!;
			const clearTrigger = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-clear"]')!;
			assert.equal(clearTrigger.textContent?.trim(), "清除离线副本");

			await clickElement(clearTrigger);
			const confirm = env.host.querySelector('[data-testid="public-demo-offline-clear-confirm"]')!;
			assert.ok(confirm);
			assert.equal(root.getAttribute("data-offline-state"), "confirm-clear");
			assert.match(confirm.textContent ?? "", /不会删除本机答题进度/);
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-clear"]'), null);
			const cancel = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-clear-cancel"]')!;
			assert.ok(cancel);
			assert.match(cancel.className, /min-h-11/);
			assert.equal(env.focusCalls.at(-1), cancel, "打开确认时焦点进入确认组");

			await clickElement(cancel);
			assert.equal(api.calls.clear, 0);
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-clear-confirm"]'), null);
			assert.equal(env.focusCalls.at(-1), env.host.querySelector('[data-testid="public-demo-offline-clear"]'));

			// Esc 取消确认并把焦点归还清除触发器。
			await clickElement(env.host.querySelector('[data-testid="public-demo-offline-clear"]'));
			await act(async () => {
				const esc = Object.assign(new env.dom.window.Event("keydown", { bubbles: true, cancelable: true }), {
					key: "Escape",
				});
				window.dispatchEvent(esc);
			});
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-clear-confirm"]'), null);
			assert.equal(env.focusCalls.at(-1), env.host.querySelector('[data-testid="public-demo-offline-clear"]'));

			// 确认清除：进入清除中并禁用确认/取消（同一 tick 连点只调用一次）。
			await clickElement(env.host.querySelector('[data-testid="public-demo-offline-clear"]'));
			const accept = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-clear-accept"]')!;
			await act(async () => {
				accept.click();
				accept.click();
			});
			assert.equal(api.calls.clear, 1);
			assert.equal(root.getAttribute("data-offline-state"), "clearing");
			assert.equal(root.getAttribute("aria-busy"), "true");
			assert.equal(
				env.host.querySelector('[data-testid="public-demo-offline-clear-accept"]')?.hasAttribute("disabled"),
				true,
			);
			assert.equal(
				env.host.querySelector('[data-testid="public-demo-offline-clear-cancel"]')?.hasAttribute("disabled"),
				true,
			);

			clearGate.resolve();
			await env.flush();
			assert.equal(root.getAttribute("data-offline-state"), "idle");
			assert.equal(root.getAttribute("data-offline-saved"), "false");
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-clear-confirm"]'), null);
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-save"]')?.textContent?.trim(), "离线保存");
			assert.equal(env.storageMap.get("huoran:demo-lesson:v1"), "preserved-progress");
			assert.equal(api.calls.status, 1);
		} finally {
			await env.cleanup();
		}
	});

	it("清除失败保留已保存副本与确认组，允许重试清除", async () => {
		let clearAttempt = 0;
		const api = createFakeApi({
			saved: true,
			clear: () => {
				clearAttempt += 1;
				return clearAttempt === 1 ? Promise.reject(new Error("cache busy")) : Promise.resolve();
			},
		});
		const env = await mountEnv(<PublicDemoOfflineControl api={api} />);
		try {
			const root = env.host.querySelector<HTMLElement>('[data-testid="public-demo-offline-control"]')!;
			await clickElement(env.host.querySelector('[data-testid="public-demo-offline-clear"]'));
			await clickElement(env.host.querySelector('[data-testid="public-demo-offline-clear-accept"]'));
			await env.flush();
			assert.equal(root.getAttribute("data-offline-state"), "error");
			assert.equal(root.getAttribute("data-offline-saved"), "true");
			assert.match(env.host.querySelector('[data-testid="public-demo-offline-error"]')?.textContent ?? "", /清除失败/);
			assert.ok(env.host.querySelector('[data-testid="public-demo-offline-clear-confirm"]'));
			const retryAccept = env.host.querySelector<HTMLButtonElement>('[data-testid="public-demo-offline-clear-accept"]')!;
			assert.equal(retryAccept.textContent?.trim(), "重试清除");

			await clickElement(retryAccept);
			await env.flush();
			assert.equal(clearAttempt, 2);
			assert.equal(root.getAttribute("data-offline-state"), "idle");
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-error"]'), null);
			assert.equal(env.host.querySelector('[data-testid="public-demo-offline-save"]')?.textContent?.trim(), "离线保存");
			assert.equal(api.calls.status, 1);
		} finally {
			await env.cleanup();
		}
	});

	it("公开控制源码只调用离线契约函数，不直接操作缓存、配额、安装弹窗或本地学习进度", () => {
		const source = read("components/huoran/public-demo-offline-control.tsx");
		assert.match(source, /^\s*["']use client["']/m);
		assert.match(
			source,
			/import\s*\{[^}]*isDemoOfflineSupported[^}]*demoOfflineStatus[^}]*saveDemoOffline[^}]*clearDemoOffline[^}]*\}\s*from\s*["']\.\/public-demo-offline["']/s,
		);
		assert.doesNotMatch(source, /localStorage|sessionStorage|indexedDB/);
		assert.doesNotMatch(source, /navigator\.storage|navigator\.serviceWorker|navigator\.caches/);
		assert.doesNotMatch(source, /beforeinstallprompt|Notification\.requestPermission|PermissionDescriptor/);
		assert.doesNotMatch(source, /@\/src\/core(?:\/|["'])/, "公开控制不得运行时导入 core 通配入口");
		assert.doesNotMatch(source, /@\/src\/server|@\/src\/store/);
		assert.match(source, /from\s+["']lucide-react["']/);
		assert.match(source, /from\s+["']@\/components\/ui\/button["']/);
	});
});

describe("公开示范课外壳的离线入口与断网真实导航", () => {
	it("离线控制只挂在公开外壳页脚且下载、新白板页隐藏；品牌返回 /demo 使用普通锚点无 Next 预取", () => {
		const shell = read("components/huoran/public-demo-shell.tsx");
		const layout = read("app/layout.tsx");
		assert.doesNotMatch(shell, /from\s+["']next\/link["']/, "公开外壳不得再使用 Next Link 触发预取或 RSC 导航");
		assert.doesNotMatch(shell, /prefetch\b|prefetch=/);
		assert.match(shell, /<a\s+href="\/demo"[\s\S]*?aria-label="豁然 Huoran · 公开示范课"/);
		const footerStart = shell.indexOf("<footer");
		const footerEnd = shell.indexOf("</footer>");
		assert.ok(footerStart > 0 && footerEnd > footerStart);
		const footer = shell.slice(footerStart, footerEnd);
		assert.match(footer, /<PublicDemoOfflineControl\b/);
		assert.match(footer, /\{!isDownloadsPage\s*&&\s*!isBoardPage\s*&&\s*<PublicDemoOfflineControl\s*\/>\}/, "下载及尚未加入缓存的新白板页不显示离线控制");
		assert.equal(layout.includes("PublicDemoOfflineControl"), false, "私人/公开根布局不直接挂载离线控制，仅公开外壳内嵌");
	});

	it("断网点击站内 /demo 链接、DemoLab 切课与返回 /demo 时走真实导航并阻止子组件 Next 路由处理", async () => {
		const childClicks: string[] = [];
		const env = await mountEnv(
			<PublicDemoShell themeBoots={THEME_BOOTS}>
				<div>
					<Link
						id="offline-home-link"
						href="/demo"
						onClick={(event) => {
							if (
								!event.defaultPrevented &&
								event.button === 0 &&
								!event.metaKey &&
								!event.ctrlKey &&
								!event.shiftKey &&
								!event.altKey
							) {
								childClicks.push("home");
							}
						}}
					>
						返回示范课
					</Link>
					<a
						id="offline-lab-link"
						href="/demo/lab?lesson=ohms-law"
						onClick={(event) => {
							if (!event.defaultPrevented) childClicks.push("lab");
						}}
					>
						去物理与编程短课
					</a>
					<div data-testid="demo-lab" data-lesson="ohms-law">
						<button
							type="button"
							data-testid="demo-lab-tab-binary-search"
							onClick={(event) => {
								if (!event.defaultPrevented) childClicks.push("tab-binary");
							}}
						>
							二分查找
						</button>
						<button
							type="button"
							data-testid="demo-lab-switch-other"
							onClick={(event) => {
								if (!event.defaultPrevented) childClicks.push("switch-other");
							}}
						>
							切换到二分查找
						</button>
					</div>
					<a id="offline-hash" href="#section">
						页内锚点
					</a>
					<a id="offline-external" href="https://example.invalid/doc">
						外部文档
					</a>
				</div>
			</PublicDemoShell>,
			{ url: "https://huoran.vercel.app/demo/lab", online: false },
		);
		try {
			const dispatchClick = async (id: string, init?: { ctrlKey?: boolean }) => {
				const element = env.host.querySelector(`#${id}, [data-testid="${id}"]`)!;
				const event = Object.assign(new env.dom.window.Event("click", { bubbles: true, cancelable: true }), {
					button: 0,
					ctrlKey: init?.ctrlKey ?? false,
					metaKey: false,
					shiftKey: false,
					altKey: false,
				});
				await act(async () => {
					element.dispatchEvent(event);
				});
				return event;
			};

			const homeEvent = await dispatchClick("offline-home-link");
			assert.equal(homeEvent.defaultPrevented, true);
			assert.deepEqual(env.assignedUrls.at(-1), "https://huoran.vercel.app/demo");

			const labEvent = await dispatchClick("offline-lab-link");
			assert.equal(labEvent.defaultPrevented, true);
			assert.deepEqual(env.assignedUrls.at(-1), "https://huoran.vercel.app/demo/lab?lesson=ohms-law");

			const tabEvent = await dispatchClick("demo-lab-tab-binary-search");
			assert.equal(tabEvent.defaultPrevented, true);
			assert.deepEqual(env.assignedUrls.at(-1), "https://huoran.vercel.app/demo/lab?lesson=binary-search");

			const switchOtherEvent = await dispatchClick("demo-lab-switch-other");
			assert.equal(switchOtherEvent.defaultPrevented, true);
			assert.deepEqual(env.assignedUrls.at(-1), "https://huoran.vercel.app/demo/lab?lesson=binary-search");

			assert.deepEqual(childClicks, [], "拦截必须发生在捕获阶段，阻止 Next Link/切课按钮处理");

			const hashEvent = await dispatchClick("offline-hash");
			assert.equal(hashEvent.defaultPrevented, false);
			const externalEvent = await dispatchClick("offline-external");
			assert.equal(externalEvent.defaultPrevented, false);
			const ctrlEvent = await dispatchClick("offline-home-link", { ctrlKey: true });
			assert.equal(ctrlEvent.defaultPrevented, false);
			assert.equal(env.assignedUrls.length, 4, "页内锚点、外链与修饰键点击不得被离线拦截");

			// 反例对照：恢复在线后子组件恢复正常客户端处理，不触发真实文档导航。
			env.setOnline(true);
			const onlineEvent = await dispatchClick("offline-home-link");
			assert.equal(onlineEvent.defaultPrevented, false);
			assert.deepEqual(childClicks, ["home"]);
			assert.equal(env.assignedUrls.length, 4);
		} finally {
			await env.cleanup();
		}
	});

	it("下载与新白板路径不挂载离线控制，旧三课白名单保持完整", () => {
		const shell = read("components/huoran/public-demo-shell.tsx");
		assert.match(shell, /const isDownloadsPage = normalizedPath === PUBLIC_DEMO_DOWNLOADS_PATH/);
		assert.match(shell, /\{!isDownloadsPage\s*&&\s*!isBoardPage\s*&&\s*<PublicDemoOfflineControl\s*\/>\}/);
		assert.match(shell, /const isBoardPage = normalizedPath === "\/demo\/whiteboard"/);
		for (const route of ["/demo/downloads","/demo/whiteboard"]) {
			const html = renderToStaticMarkup(
				<PathnameContext.Provider value={route}>
					<PublicDemoShell themeBoots={THEME_BOOTS}>
						<div>公开正文</div>
					</PublicDemoShell>
				</PathnameContext.Provider>,
			);
			assert.equal(html.includes("public-demo-offline-control"), false, route);
		}
		// Old lesson paths and accepted queries remain unchanged; the new
		// interactive board and downloads are not promised for offline caching.
		assert.deepEqual(PUBLIC_DEMO_OFFLINE_PAGES, [
			"/demo", "/demo?step=predict", "/demo?step=explore", "/demo?step=practice", "/demo?step=summary",
			"/demo/lab", "/demo/lab?lesson=ohms-law", "/demo/lab?lesson=binary-search",
		]);
	});
});

describe("公开示范课 webmanifest 路由与仅公开入口", () => {
	const ENV_KEYS = ["LH_PUBLIC_DEMO", "VERCEL", "VERCEL_ENV"] as const;
	const originalEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
	const restoreEnv = () => {
		for (const key of ENV_KEYS) {
			const value = originalEnv.get(key);
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};

	it("公开模式返回可添加到主屏幕的 manifest，复用已有图标与中文品牌", async () => {
		try {
			for (const key of ENV_KEYS) delete process.env[key];
			process.env.LH_PUBLIC_DEMO = "1";
			const response = await getPublicDemoManifest();
			assert.equal(response.status, 200);
			assert.match(response.headers.get("content-type") ?? "", /^application\/manifest\+json/);
			const manifest = await response.json() as Record<string, unknown>;
			assert.match(String(manifest.name), /豁然/);
			assert.equal(manifest.short_name, "豁然");
			assert.equal(manifest.lang, "zh-CN");
			assert.equal(manifest.start_url, "/demo");
			assert.equal(manifest.scope, "/demo");
			assert.equal(manifest.display, "standalone");
			assert.equal(manifest.permissions, undefined, "manifest 不得声明权限");
			const icons = manifest.icons as Array<{ src: string; sizes?: string; type?: string }>;
			assert.ok(Array.isArray(icons));
			assert.ok(icons.some((icon) => icon.src === "/icon.svg" && icon.type === "image/svg+xml"));
			assert.ok(icons.some((icon) => icon.src === "/apple-icon.png" && icon.sizes === "180x180"));
			assert.ok(fs.existsSync(path.join(ROOT, "app/icon.svg")), "复用已有 icon.svg");
			assert.ok(fs.existsSync(path.join(ROOT, "app/apple-icon.png")), "复用已有 apple-icon.png");
		} finally {
			restoreEnv();
		}
	});

	it("非公开模式不提供 manifest（404），且路由强制动态读取运行期公开模式", async () => {
		try {
			for (const key of ENV_KEYS) delete process.env[key];
			const response = await getPublicDemoManifest();
			assert.equal(response.status, 404);
			assert.doesNotMatch(await response.text(), /start_url|scope/);
			const source = read("app/demo/manifest.webmanifest/route.ts");
			assert.match(source, /export const dynamic = "force-dynamic"/);
			assert.match(source, /import\s*\{\s*isPublicDemo\s*\}\s*from\s*["']@\/src\/server["']/);
		} finally {
			restoreEnv();
		}
	});

	it("根布局只在公开模式为元数据加入 manifest 入口，不写入静态 metadata", () => {
		const layout = read("app/layout.tsx");
		assert.match(layout, /export async function generateMetadata\(\): Promise<Metadata>/);
		const fnStart = layout.indexOf("export async function generateMetadata");
		const fnBody = layout.slice(fnStart, layout.indexOf("\n}", fnStart) + 2);
		assert.match(fnBody, /isPublicDemo\(\)/);
		assert.match(fnBody, /manifest:\s*["']\/demo\/manifest\.webmanifest["']/);
		const beforeFn = layout.slice(0, fnStart);
		assert.doesNotMatch(beforeFn, /manifest\s*:/, "私有模式静态 metadata 不得包含 manifest 入口");
		assert.match(read("app/demo/manifest.webmanifest/route.ts"), /["']\/demo["']/s);
	});
});
