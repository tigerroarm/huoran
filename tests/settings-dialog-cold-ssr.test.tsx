/**
 * 冷启动 SSR 与设置弹层无环依赖回归测试。
 *
 * 覆盖两类真实约束：
 * 1. 基于 TypeScript AST 的静态运行时导入图检查（非脆弱源码字符串匹配）：
 *    确保 `settings-dialog-context.tsx` 与 `settings-dialog-provider.tsx` 保持无环、
 *    不把重型 `settings-dialog.tsx` 静态拉回冷启动 SSR 模块图。
 * 2. 不提前导入 `settings-dialog.tsx` 的真实冷启动 SSR 与按需懒加载交互：
 *    验证首屏 SSR、点击入口打开设置、复用同一弹层实例切换分区以及跨关闭/重开的写序权威。
 */
import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { HuoranSettingsButton } from "../components/huoran/settings-button.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog-provider.tsx";
import { useSettingsDialog } from "../components/settings/settings-dialog-context.tsx";
import { AppearanceProvider, useAppearance } from "../components/settings/appearance.tsx";
import { DEFAULT_THEME, type UserSettings } from "../src/core/index.ts";
import { installModalDom } from "./modal-dom.ts";

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SOURCE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"] as const;

function resolveLocalModule(fromFile: string, specifier: string): string | null {
	let base: string;
	if (specifier.startsWith("@/")) {
		base = path.join(REPO_ROOT, specifier.slice(2));
	} else if (specifier.startsWith(".")) {
		base = path.resolve(path.dirname(fromFile), specifier);
	} else {
		return null;
	}
	const candidates = [base, ...SOURCE_EXTS.map((ext) => `${base}${ext}`), ...SOURCE_EXTS.map((ext) => path.join(base, `index${ext}`))];
	for (const candidate of candidates) {
		if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
			return path.relative(REPO_ROOT, candidate).replaceAll(path.sep, "/");
		}
	}
	return null;
}

function collectStaticRuntimeImports(relFile: string): string[] {
	const fullPath = path.join(REPO_ROOT, relFile);
	const sourceText = fs.readFileSync(fullPath, "utf8");
	const kind = relFile.endsWith(".tsx") || relFile.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
	const sf = ts.createSourceFile(fullPath, sourceText, ts.ScriptTarget.Latest, false, kind);
	const targets = new Set<string>();
	for (const stmt of sf.statements) {
		if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
			const clause = stmt.importClause;
			if (clause?.isTypeOnly) continue;
			if (clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
				if (clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((el) => el.isTypeOnly)) continue;
			}
			const resolved = resolveLocalModule(fullPath, stmt.moduleSpecifier.text);
			if (resolved) targets.add(resolved);
		} else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
			if (stmt.isTypeOnly) continue;
			if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
				if (stmt.exportClause.elements.length > 0 && stmt.exportClause.elements.every((el) => el.isTypeOnly)) continue;
			}
			const resolved = resolveLocalModule(fullPath, stmt.moduleSpecifier.text);
			if (resolved) targets.add(resolved);
		}
	}
	return [...targets];
}

function listRuntimeFiles(dir: string): string[] {
	const abs = path.join(REPO_ROOT, dir);
	if (!fs.existsSync(abs)) return [];
	const out: string[] = [];
	for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
		const rel = path.join(dir, entry.name).replaceAll(path.sep, "/");
		if (entry.isDirectory()) out.push(...listRuntimeFiles(rel));
		else if (SOURCE_EXTS.some((ext) => entry.name.endsWith(ext))) out.push(rel);
	}
	return out;
}

function buildStaticRuntimeGraph(): Map<string, string[]> {
	const files = ["app", "components", "src", "lib"].flatMap(listRuntimeFiles);
	const graph = new Map<string, string[]>();
	for (const file of files) graph.set(file, collectStaticRuntimeImports(file));
	return graph;
}

function reachableFrom(graph: ReadonlyMap<string, readonly string[]>, start: string): Set<string> {
	const seen = new Set<string>();
	const queue = [...(graph.get(start) ?? [])];
	while (queue.length > 0) {
		const cur = queue.shift()!;
		if (seen.has(cur)) continue;
		seen.add(cur);
		for (const next of graph.get(cur) ?? []) {
			if (!seen.has(next)) queue.push(next);
		}
	}
	return seen;
}

function findCycleThrough(graph: ReadonlyMap<string, readonly string[]>, start: string): string[] | null {
	const queue: string[][] = (graph.get(start) ?? []).map((dep) => [start, dep]);
	const seen = new Set<string>();
	while (queue.length > 0) {
		const chain = queue.shift()!;
		const tip = chain[chain.length - 1]!;
		if (tip === start) return chain;
		if (seen.has(tip)) continue;
		seen.add(tip);
		for (const next of graph.get(tip) ?? []) {
			if (next === start) return [...chain, start];
			if (!seen.has(next)) queue.push([...chain, next]);
		}
	}
	return null;
}

describe("settings dialog cold-start module graph invariants", () => {
	it("cycle detector catches a synthetic cycle (counter-example self-check)", () => {
		const cyclic = new Map<string, string[]>([
			["a.tsx", ["b.tsx"]],
			["b.tsx", ["c.tsx"]],
			["c.tsx", ["a.tsx"]],
		]);
		assert.deepEqual(findCycleThrough(cyclic, "a.tsx"), ["a.tsx", "b.tsx", "c.tsx", "a.tsx"]);
	});

	it("keeps settings-dialog-context a zero-local-import leaf and settings-dialog-provider acyclic and decoupled from heavy dialog modules", () => {
		const graph = buildStaticRuntimeGraph();
		const contextFile = "components/settings/settings-dialog-context.tsx";
		const providerFile = "components/settings/settings-dialog-provider.tsx";
		const dialogFile = "components/settings/settings-dialog.tsx";

		assert.deepEqual(graph.get(contextFile), [], "context leaf must not statically import local runtime modules");
		assert.equal(findCycleThrough(graph, contextFile), null);
		assert.equal(findCycleThrough(graph, providerFile), null, "SettingsDialogProvider must stay outside every static runtime cycle");

		const providerReach = reachableFrom(graph, providerFile);
		for (const forbidden of [
			dialogFile,
			"components/sidebar.tsx",
			"components/plugins.tsx",
			"components/dictation.tsx",
			"components/settings/agent-section.tsx",
			"components/settings/plugins-section.tsx",
		]) {
			assert.equal(providerReach.has(forbidden), false, `provider must not statically pull ${forbidden}`);
		}

		// 所有生产运行期模块均不得静态导入重型 settings-dialog.tsx，避免再次把冷启动 SSR 拖入异步环。
		const staticImportersOfDialog = [...graph.entries()]
			.filter(([, deps]) => deps.includes(dialogFile))
			.map(([file]) => file);
		assert.deepEqual(staticImportersOfDialog, [], `unexpected static runtime importers of ${dialogFile}: ${staticImportersOfDialog.join(", ")}`);

		for (const entry of ["components/sidebar.tsx", "components/huoran/settings-button.tsx"]) {
			const reach = reachableFrom(graph, entry);
			assert.equal(reach.has(contextFile), true, `${entry} should resolve settings context`);
			assert.equal(reach.has(dialogFile), false, `${entry} must not statically pull ${dialogFile}`);
		}
	});
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => { resolve = done; });
	return { promise, resolve };
}

async function waitForSelector(selector: string, timeoutMs = 4000): Promise<HTMLElement> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const el = document.querySelector<HTMLElement>(selector);
		if (el) return el;
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
	}
	assert.fail(`timed out waiting for ${selector}`);
}

describe("settings dialog cold SSR and lazy-open lifecycle", () => {
	it("renders closed provider and HuoranSettingsButton cleanly under SSR without pre-importing settings-dialog", () => {
		const html = renderToStaticMarkup(
			<InteractionLayersProvider>
				<SettingsDialogProvider>
					<main>
						<HuoranSettingsButton />
						<span>review-shell</span>
					</main>
				</SettingsDialogProvider>
			</InteractionLayersProvider>,
		);
		assert.ok(html.includes("review-shell"));
		assert.ok(html.includes('aria-label="设置"'));
		assert.ok(!html.includes('data-testid="settings-dialog"'));
		assert.ok(!html.includes('data-testid="settings-backdrop"'));
	});

	it("lazily mounts SettingsDialog on click, retargets the same instance, and preserves write-order ACK authority across close/reopen", async (t) => {
		const dom = parseHTML("<!doctype html><html><head></head><body><div id='root'></div></body></html>");
		// LinkeDOM 默认不暴露 document.oninput，补齐后 React 走原生 input 事件路径而非旧版 polyfill。
		Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
		const globals = {
			React,
			window: dom.window,
			document: dom.document,
			Element: dom.window.Element,
			HTMLElement: dom.window.HTMLElement,
			HTMLInputElement: dom.window.HTMLInputElement,
			Event: dom.window.Event,
			CustomEvent: dom.window.CustomEvent,
			IS_REACT_ACT_ENVIRONMENT: true,
		};
		const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		const originalFetch = globalThis.fetch;
		Object.assign(globalThis, globals);
		const restoreModal = installModalDom(dom);
		const proto = dom.window.HTMLElement.prototype;
		const oldBlur = Object.getOwnPropertyDescriptor(proto, "blur");
		Object.defineProperty(proto, "blur", {
			configurable: true,
			writable: true,
			value(this: HTMLElement) {
				this.dispatchEvent(new dom.window.Event("focusout", { bubbles: true }));
			},
		});

		let stored: UserSettings = { version: 1, appearance: { proseFontSize: 14 } };
		const firstWrite = deferred<Response>();
		const secondWrite = deferred<Response>();
		let writeCount = 0;
		let settingsGets = 0;
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if (url === "/api/settings") {
				settingsGets++;
				return Response.json({ settings: stored });
			}
			if (url === "/api/settings/appearance" && init?.method === "PUT") {
				stored = { version: 1, appearance: JSON.parse(String(init.body)) };
				return ++writeCount === 1 ? firstWrite.promise : secondWrite.promise;
			}
			if (url === "/api/keys") return Response.json({ keys: [], providers: [] });
			if (url === "/api/models") return Response.json({ models: [], slots: {}, providers: [] });
			if (url === "/api/search") return Response.json({ available: false });
			return Response.json({});
		};

		let settings!: ReturnType<typeof useSettingsDialog>;
		let liveSize = 0;
		function Probe() {
			settings = useSettingsDialog();
			liveSize = useAppearance().appearance.proseFontSize;
			return <HuoranSettingsButton />;
		}

		const { createRoot } = await import("react-dom/client");
		let root: Root | undefined = createRoot(document.querySelector("#root")!);
		t.after(async () => {
			await act(async () => root?.unmount());
			root = undefined;
			await new Promise((resolve) => setTimeout(resolve, 5));
			restoreModal();
			if (oldBlur) Object.defineProperty(proto, "blur", oldBlur);
			else Reflect.deleteProperty(proto, "blur");
			globalThis.fetch = originalFetch;
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		});

		await act(async () => {
			root!.render(
				<InteractionLayersProvider>
					<AppearanceProvider initialAppearance={stored.appearance} initialTheme={DEFAULT_THEME}>
						<SettingsDialogProvider>
							<Probe />
						</SettingsDialogProvider>
					</AppearanceProvider>
				</InteractionLayersProvider>,
			);
		});
		assert.equal(document.querySelector('[data-testid="settings-dialog"]'), null);
		assert.equal(settingsGets, 0, "closed provider does not eagerly fetch /api/settings");

		// 通过页面上的实际入口按钮冷启动懒加载设置弹层。
		const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="设置"]');
		assert.ok(trigger);
		await act(async () => trigger.click());
		const frame = await waitForSelector('[data-testid="settings-dialog"]');
		// 打开默认「服务商」分区时，弹层主体与服务商子区块各自读取 /api/settings；
		// 切换到「外观」分区应复用同一弹层实例，不再重新发起 /api/settings 请求。
		const getsAfterOpen = settingsGets;
		assert.ok(getsAfterOpen >= 1, "opening Settings lazily loads the dialog and reads settings");

		// 同一弹层实例切换到外观页，发起第一次未完成保存后关闭再重开，验证 WriteOrderContext 跨开关生效。
		await act(async () => settings.open("appearance"));
		assert.equal(document.querySelector('[data-testid="settings-dialog"]'), frame, "retargeting keeps the same mounted dialog instance");
		assert.equal(settingsGets, getsAfterOpen, "retargeting must not remount SettingsDialogBody or refetch /api/settings");
		const sizeInput1 = await waitForSelector('[data-testid="input-prose-size"]') as HTMLInputElement;
		const valueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
		await act(async () => {
			valueSetter.call(sizeInput1, "16");
			sizeInput1.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		await act(async () => {
			const esc = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(esc, { key: "Escape" });
			sizeInput1.dispatchEvent(esc);
		});
		await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="settings-close"]')!.click());
		assert.equal(document.querySelector('[data-testid="settings-dialog"]'), null);

		await act(async () => settings.open("appearance"));
		const sizeInput2 = await waitForSelector('[data-testid="input-prose-size"]') as HTMLInputElement;
		await act(async () => {
			valueSetter.call(sizeInput2, "20");
			sizeInput2.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		await act(async () => {
			const esc = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.assign(esc, { key: "Escape" });
			sizeInput2.dispatchEvent(esc);
		});

		assert.equal(writeCount, 2, "both appearance PUT saves must be dispatched before out-of-order ACK resolution");
		// 后发的第二次保存先返回，早发的第一次保存滞后返回，不能回滚更新后的实时字号。
		await act(async () => secondWrite.resolve(Response.json({ settings: { version: 1, appearance: { proseFontSize: 20 } } })));
		assert.equal(liveSize, 20);
		await act(async () => firstWrite.resolve(Response.json({ settings: { version: 1, appearance: { proseFontSize: 16 } } })));
		assert.equal(liveSize, 20);
		assert.equal(sizeInput2.value, "20");
	});
});
