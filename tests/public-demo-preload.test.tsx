/**
 * 公开示范课水合前预加载监听测试：
 * - 静态脚本只认固定白名单语义属性，不使用 eval / 外部请求；
 * - 主题首帧恢复与提前点击在无存储时也能生效；
 * - 预测与步骤意图在恢复本机进度之后应用，绝不覆盖已有作答，且只消费一次；
 * - React 接管后监听与全局状态被移除；
 * - 提交、清空、重置等会改变数据的控件在水合前标为不可操作且不排队。
 */
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { PublicDemoShell } from "../components/huoran/public-demo-shell.tsx";
import { DemoLesson } from "../components/huoran/demo-lesson.tsx";
import { PUBLIC_DEMO_THEME_STORAGE_KEY, type PublicDemoThemeBoots } from "../components/huoran/public-demo-contract.ts";
import { publicDemoThemeBoot } from "../components/huoran/public-demo-boot.tsx";
import {
	PUBLIC_DEMO_PRELOAD_GLOBAL,
	PUBLIC_DEMO_PRELOAD_PREDICTION_ATTR,
	PUBLIC_DEMO_PRELOAD_SCRIPT,
	PUBLIC_DEMO_PRELOAD_STEP_ATTR,
	PUBLIC_DEMO_PRELOAD_THEME_ATTR,
	stopPublicDemoPreload,
} from "../components/huoran/public-demo-preload.ts";
import {
	DEMO_STORAGE_KEY,
	createInitialDemoState,
	deserializeDemoState,
	selectPrediction,
	selectQuestionOption,
	serializeDemoState,
	submitQuestion,
	type DemoLessonState,
	type StorageLike,
} from "../components/huoran/demo-lesson-state.ts";

class MemoryStorage implements StorageLike {
	readonly map = new Map<string, string>();
	getItem(key: string): string | null {
		return this.map.get(key) ?? null;
	}
	setItem(key: string, value: string): void {
		this.map.set(key, value);
	}
	removeItem(key: string): void {
		this.map.delete(key);
	}
}

interface DomEnv {
	dom: ReturnType<typeof parseHTML>;
	storage: MemoryStorage;
	originalStyle: string | null;
	restore(): void;
}

function createDomEnv(options?: {
	storedTheme?: string;
	storedDemo?: DemoLessonState;
	throwOnStorage?: boolean;
}): DomEnv {
	const dom = parseHTML(
		"<!doctype html><html lang='zh-CN' class='light' style='--background: #f3f2ee; --foreground: #1a1a18;'><body><div id='root'></div></body></html>",
	);
	const storage = new MemoryStorage();
	if (options?.storedTheme) storage.setItem(PUBLIC_DEMO_THEME_STORAGE_KEY, options.storedTheme);
	if (options?.storedDemo) storage.setItem(DEMO_STORAGE_KEY, serializeDemoState(options.storedDemo));
	const throwingStorage: StorageLike = {
		getItem() {
			throw new Error("storage blocked");
		},
		setItem() {
			throw new Error("storage blocked");
		},
		removeItem() {
			throw new Error("storage blocked");
		},
	};
	const localStorageMock = options?.throwOnStorage ? throwingStorage : storage;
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
		value: () => {},
	});
	Object.defineProperty(dom.window, "matchMedia", {
		configurable: true,
		value: () => ({ matches: false }),
	});

	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLAnchorElement: dom.window.HTMLAnchorElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLButtonElement: dom.window.HTMLButtonElement,
		HTMLFieldSetElement: dom.window.HTMLFieldSetElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		KeyboardEvent: dom.window.KeyboardEvent,
		localStorage: localStorageMock,
		IS_REACT_ACT_ENVIRONMENT: true,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const originalStyle = dom.document.documentElement.getAttribute("style");
	return {
		dom,
		storage,
		originalStyle,
		restore() {
			try {
				stopPublicDemoPreload();
			} catch {
				// 清理失败不遮蔽测试主失败。
			}
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

function runPreloadScript(windowObj: unknown, documentObj: unknown): void {
	// 测试内执行与浏览器同等的静态脚本；生产脚本本身不含 eval / Function。
	new Function("window", "document", PUBLIC_DEMO_PRELOAD_SCRIPT)(windowObj, documentObj);
}

const PUBLIC_DEMO_THEME_BOOTS: PublicDemoThemeBoots = {
	light: publicDemoThemeBoot("light"),
	dark: publicDemoThemeBoot("dark"),
};

function publicMarkup(initialStep: "predict" | "explore" | "practice" | "summary"): string {
	return renderToStaticMarkup(
		<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
			<DemoLesson initialStep={initialStep} showHeader={false} homeHref={null} coursesHref={null} />
		</PublicDemoShell>,
	);
}

function preloadState(env: DomEnv): Record<string, unknown> | undefined {
	return (env.dom.window as unknown as Record<string, unknown>)[PUBLIC_DEMO_PRELOAD_GLOBAL] as
		| Record<string, unknown>
		| undefined;
}

async function mountPublicDemo(
	env: DomEnv,
	initialStep: "predict" | "explore" | "practice" | "summary" = "predict",
): Promise<{ root: ReturnType<typeof import("react-dom/client").createRoot>; host: HTMLElement }> {
	const { createRoot } = await import("react-dom/client");
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	await act(async () => {
		root.render(
			<PublicDemoShell themeBoots={PUBLIC_DEMO_THEME_BOOTS}>
				<DemoLesson initialStep={initialStep} showHeader={false} homeHref={null} coursesHref={null} />
			</PublicDemoShell>,
		);
	});
	return { root, host };
}

function clickElement(el: Element | null): void {
	assert.ok(el, "预期的可点击元素不存在");
	const event = Object.assign(new Event("click", { bubbles: true, cancelable: true }), {
		button: 0,
		metaKey: false,
		ctrlKey: false,
		shiftKey: false,
		altKey: false,
	});
	el.dispatchEvent(event);
}

describe("公开示范课静态预加载脚本契约", () => {
	it("脚本为静态白名单且无 eval、外部请求或服务端拼接，仅在公开分支壳前注入", () => {
		assert.doesNotMatch(PUBLIC_DEMO_PRELOAD_SCRIPT, /\beval\s*\(|new\s+Function|fetch\s*\(|XMLHttpRequest|import\s*\(/);
		assert.doesNotMatch(PUBLIC_DEMO_PRELOAD_SCRIPT, /https?:\/\//);
		assert.doesNotMatch(PUBLIC_DEMO_PRELOAD_SCRIPT, /<\/script/i);
		assert.ok(PUBLIC_DEMO_PRELOAD_SCRIPT.includes(PUBLIC_DEMO_THEME_STORAGE_KEY));
		for (const attr of [
			PUBLIC_DEMO_PRELOAD_THEME_ATTR,
			PUBLIC_DEMO_PRELOAD_PREDICTION_ATTR,
			PUBLIC_DEMO_PRELOAD_STEP_ATTR,
		]) {
			assert.ok(PUBLIC_DEMO_PRELOAD_SCRIPT.includes(attr), `缺少白名单属性 ${attr}`);
		}
		for (const value of ["light", "dark", "p1", "p2", "p3", "p4", "predict", "explore", "practice", "summary"]) {
			assert.ok(PUBLIC_DEMO_PRELOAD_SCRIPT.includes(value), `缺少白名单值 ${value}`);
		}
		assert.doesNotMatch(PUBLIC_DEMO_PRELOAD_SCRIPT, /demo-clear|demo-restart|submit|download/);

		const layoutSource = fs.readFileSync(path.resolve(process.cwd(), "app/layout.tsx"), "utf8");
		const publicStart = layoutSource.indexOf("if (isPublicDemo())");
		const privateStart = layoutSource.indexOf("readThemeBoot();");
		assert.ok(publicStart > 0 && privateStart > publicStart);
		const publicBranch = layoutSource.slice(publicStart, privateStart);
		const privateBranch = layoutSource.slice(privateStart);
		const scriptIndex = publicBranch.indexOf("PUBLIC_DEMO_PRELOAD_SCRIPT");
		const shellIndex = publicBranch.indexOf("<PublicDemoShell");
		assert.ok(scriptIndex > 0, "公开分支必须输出静态预加载脚本");
		assert.ok(shellIndex > scriptIndex, "预加载脚本必须在公开壳之前输出");
		assert.match(publicBranch, /dangerouslySetInnerHTML=\{\{ __html: PUBLIC_DEMO_PRELOAD_SCRIPT \}\}/);
		assert.match(
			publicBranch,
			/<PublicDemoShell themeBoots=\{themeBoots\}>\{children\}<\/PublicDemoShell>/,
		);
		assert.equal(privateBranch.includes("PUBLIC_DEMO_PRELOAD_SCRIPT"), false, "私人分支不得注入公开预加载脚本");
	});
});

describe("首帧主题恢复与提前点击", () => {
	it("首帧按本机已选主题切换，提前点击只保留最后主题意图并在 React 接管后移除全局状态", async () => {
		const env = createDomEnv({ storedTheme: "dark" });
		env.dom.document.body.innerHTML = publicMarkup("predict");
		try {
			runPreloadScript(env.dom.window, env.dom.document);
			assert.equal(env.dom.document.documentElement.classList.contains("dark"), true);
			assert.equal(env.dom.document.documentElement.classList.contains("light"), false);
			assert.equal(env.dom.document.documentElement.getAttribute("style"), null);

			// 提前点击浅色再点深色：只保留最后主题，并立即写回本机存储。
			const lightButton = env.dom.document.querySelector(`[${PUBLIC_DEMO_PRELOAD_THEME_ATTR}="light"]`);
			const darkButton = env.dom.document.querySelector(`[${PUBLIC_DEMO_PRELOAD_THEME_ATTR}="dark"]`);
			clickElement(lightButton);
			assert.equal(env.dom.document.documentElement.classList.contains("light"), true);
			assert.equal(env.dom.document.documentElement.getAttribute("style"), env.originalStyle);
			clickElement(darkButton);
			assert.equal(env.dom.document.documentElement.classList.contains("dark"), true);
			assert.equal(env.storage.getItem(PUBLIC_DEMO_THEME_STORAGE_KEY), "dark");
			assert.equal(preloadState(env)?.theme, "dark");

			const { root, host } = await mountPublicDemo(env);
			try {
				assert.equal(env.dom.document.documentElement.classList.contains("dark"), true);
				assert.equal(
					env.dom.document.documentElement.style.getPropertyValue("--background"),
					"#111215",
				);
				const darkToggle = host.querySelector<HTMLButtonElement>('button[aria-label="切换至深色模式"]')!;
				const lightToggle = host.querySelector<HTMLButtonElement>('button[aria-label="切换至浅色模式"]')!;
				assert.equal(darkToggle.getAttribute("aria-checked"), "true");
				assert.equal(lightToggle.getAttribute("aria-checked"), "false");
				assert.equal(preloadState(env), undefined, "React 接管后应清空预加载全局状态");

				// 水合后监听已移除：再点 SSR 残留按钮不再改变主题。
				clickElement(lightButton);
				assert.equal(env.dom.document.documentElement.classList.contains("dark"), true);
				assert.equal(env.storage.getItem(PUBLIC_DEMO_THEME_STORAGE_KEY), "dark");

				// 水合后正常交互仍然有效。
				await act(async () => {
					lightToggle.click();
				});
				assert.equal(env.dom.document.documentElement.classList.contains("light"), true);
				assert.equal(env.dom.document.documentElement.style.getPropertyValue("--background"), "#f3f2ee");
				assert.equal(env.storage.getItem(PUBLIC_DEMO_THEME_STORAGE_KEY), "light");
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		} finally {
			env.restore();
		}
	});

	it("localStorage 不可用时提前点击主题仍生效并在水合后保持，不崩溃", async () => {
		const env = createDomEnv({ throwOnStorage: true });
		env.dom.document.body.innerHTML = publicMarkup("predict");
		try {
			runPreloadScript(env.dom.window, env.dom.document);
			const darkButton = env.dom.document.querySelector(`[${PUBLIC_DEMO_PRELOAD_THEME_ATTR}="dark"]`);
			clickElement(darkButton);
			assert.equal(env.dom.document.documentElement.classList.contains("dark"), true);
			assert.equal(preloadState(env)?.theme, "dark");

			const { root, host } = await mountPublicDemo(env);
			try {
				const darkToggle = host.querySelector<HTMLButtonElement>('button[aria-label="切换至深色模式"]')!;
				assert.equal(darkToggle.getAttribute("aria-checked"), "true");
				assert.equal(env.dom.document.documentElement.classList.contains("dark"), true);
				assert.equal(env.dom.document.documentElement.style.getPropertyValue("--background"), "#111215");
				assert.equal(preloadState(env), undefined);
				await act(async () => {
					host.querySelector<HTMLButtonElement>('button[aria-label="切换至浅色模式"]')!.click();
				});
				assert.equal(env.dom.document.documentElement.classList.contains("light"), true);
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		} finally {
			env.restore();
		}
	});
});

describe("提前点击恢复顺序与水合接管", () => {
	it("先恢复本机进度再应用预测/步骤意图，保留已答进度且只应用最后意图一次", async () => {
		const saved = submitQuestion(
			selectQuestionOption(selectPrediction(createInitialDemoState("practice"), "p1"), "q1", "a"),
			"q1",
		);
		const storedBefore = serializeDemoState(saved);
		const env = createDomEnv({ storedDemo: saved });
		env.dom.document.body.innerHTML = publicMarkup("predict");
		try {
			runPreloadScript(env.dom.window, env.dom.document);
			const parsed = env.dom.document;

			// 提前点预测选项 p2 -> p4（最后意图 p4），再点步骤标签到探索。
			clickElement(parsed.querySelector('[data-testid="demo-predict-option-p2"]'));
			clickElement(parsed.querySelector('[data-testid="demo-predict-option-p4"]'));
			clickElement(parsed.querySelector('[data-testid="demo-step-tab-explore"]'));
			assert.deepEqual(preloadState(env), {
				active: true,
				theme: null,
				prediction: "p4",
				step: "explore",
				stop: (preloadState(env) as { stop?: unknown }).stop,
			});
			assert.equal(env.storage.getItem(DEMO_STORAGE_KEY), storedBefore, "预加载监听不得改写示范进度");

			const { root, host } = await mountPublicDemo(env, "predict");
			try {
				assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "explore");
				assert.match(
					host.querySelector('[data-testid="demo-prediction-reflection"]')?.textContent ?? "",
					/D\. 算不出来/,
				);
				assert.equal(preloadState(env), undefined, "React 接管后清空预加载全局状态");

				const written = deserializeDemoState(env.storage.getItem(DEMO_STORAGE_KEY));
				assert.equal(written.currentStep, "explore");
				assert.equal(written.predictionId, "p4");
				assert.equal(written.attempts.q1?.submitted, true, "已有作答进度不得被 SSR 未恢复状态覆盖");
				assert.equal(written.attempts.q1?.isCorrect, true);

				// 水合后切回练习仍能看到已提交作答，证明进度恢复后意图叠加未破坏旧记录。
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-practice"]')?.click();
				});
				assert.equal(host.querySelector('[data-testid="demo-q-q1-card"]')?.getAttribute("data-locked"), "true");
				assert.equal(host.querySelector('[data-testid="demo-q-q1-card"]')?.getAttribute("data-outcome"), "independent_correct");

				// 水合后正常点击预测选项生效，且不会重复叠加旧意图。
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-predict"]')?.click();
				});
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-predict-option-p2"]')?.click();
				});
				assert.equal(
					host.querySelector('[data-testid="demo-predict-option-p2"]')?.getAttribute("aria-checked"),
					"true",
				);
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		} finally {
			env.restore();
		}
	});

	it("localStorage 不可用时提前预测与步骤点击仍在水合后生效", async () => {
		const env = createDomEnv({ throwOnStorage: true });
		env.dom.document.body.innerHTML = publicMarkup("predict");
		try {
			runPreloadScript(env.dom.window, env.dom.document);
			clickElement(env.dom.document.querySelector('[data-testid="demo-predict-option-p3"]'));
			clickElement(env.dom.document.querySelector('[data-testid="demo-next-to-explore"]'));
			assert.equal(preloadState(env)?.prediction, "p3");
			assert.equal(preloadState(env)?.step, "explore");

			const { root, host } = await mountPublicDemo(env, "predict");
			try {
				assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "explore");
				assert.match(
					host.querySelector('[data-testid="demo-prediction-reflection"]')?.textContent ?? "",
					/C\. 3 m\/s/,
				);
				assert.equal(preloadState(env), undefined);
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-practice"]')?.click();
				});
				assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "practice");
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		} finally {
			env.restore();
		}
	});

	it("白名单步骤跳转按钮（直接练习/继续练习）与步骤标签在加载前可排队且水合后生效", async () => {
		const predictEnv = createDomEnv();
		predictEnv.dom.document.body.innerHTML = publicMarkup("predict");
		try {
			runPreloadScript(predictEnv.dom.window, predictEnv.dom.document);
			const directPractice = Array.from(
				predictEnv.dom.document.querySelectorAll<HTMLButtonElement>("button"),
			).find((btn) => btn.textContent?.includes("直接去做题练习"));
			clickElement(directPractice ?? null);
			assert.equal(preloadState(predictEnv)?.step, "practice");
			const { root, host } = await mountPublicDemo(predictEnv, "predict");
			try {
				assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "practice");
				assert.equal(preloadState(predictEnv), undefined);
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		} finally {
			predictEnv.restore();
		}

		const summaryEnv = createDomEnv();
		summaryEnv.dom.document.body.innerHTML = publicMarkup("summary");
		try {
			runPreloadScript(summaryEnv.dom.window, summaryEnv.dom.document);
			clickElement(summaryEnv.dom.document.querySelector('[data-testid="demo-continue-practice"]'));
			clickElement(summaryEnv.dom.document.querySelector('[data-testid="demo-step-tab-explore"]'));
			assert.equal(preloadState(summaryEnv)?.step, "explore");
			const { root, host } = await mountPublicDemo(summaryEnv, "summary");
			try {
				assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "explore");
				assert.equal(preloadState(summaryEnv), undefined);
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		} finally {
			summaryEnv.restore();
		}
	});
});

describe("水合前不可操作控件与禁止清空", () => {
	it("提交/提示/作答/清空/重置/观察滑块等会改变数据的控件标记为不可操作且不排队", () => {
		const practiceEnv = createDomEnv();
		practiceEnv.dom.document.body.innerHTML = publicMarkup("practice");
		try {
			const practiceDoc = practiceEnv.dom.document;
			const disabledFieldsets = Array.from(practiceDoc.querySelectorAll("fieldset[disabled]"));
			assert.ok(disabledFieldsets.length > 0, "练习阶段应以禁用 fieldset 标记不可操作");
			const q1Option = practiceDoc.querySelector('[data-testid="demo-q-q1-option-a"]')!;
			const q1Hint = practiceDoc.querySelector('[data-testid="demo-q-q1-hint-btn"]')!;
			const q1Submit = practiceDoc.querySelector('[data-testid="demo-q-q1-submit"]')!;
			for (const control of [q1Option, q1Hint, q1Submit]) {
				assert.ok(disabledFieldsets.some((fieldset) => fieldset.contains(control)), "练习作答控件必须位于禁用区域内");
				assert.equal(control.hasAttribute(PUBLIC_DEMO_PRELOAD_PREDICTION_ATTR), false);
				assert.equal(control.hasAttribute(PUBLIC_DEMO_PRELOAD_STEP_ATTR), false);
			}
			const clearTrigger = practiceDoc.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-trigger"]')!;
			assert.equal(clearTrigger.disabled, true);
			assert.equal(practiceDoc.querySelector('[data-testid="demo-next-to-summary"]')?.hasAttribute("disabled"), false);

			runPreloadScript(practiceEnv.dom.window, practiceDoc);
			clickElement(clearTrigger);
			clickElement(q1Option);
			clickElement(q1Hint);
			clickElement(q1Submit);
			assert.equal(preloadState(practiceEnv)?.prediction, null);
			assert.equal(preloadState(practiceEnv)?.step, null);
			assert.equal(practiceEnv.storage.getItem(DEMO_STORAGE_KEY), null, "禁止清空/提交动作在加载前不得生效或排队");
		} finally {
			practiceEnv.restore();
		}

		const summaryEnv = createDomEnv();
		summaryEnv.dom.document.body.innerHTML = publicMarkup("summary");
		try {
			const summaryDoc = summaryEnv.dom.document;
			const restart = summaryDoc.querySelector<HTMLButtonElement>('[data-testid="demo-restart-lesson"]')!;
			const retry = summaryDoc.querySelector<HTMLButtonElement>('[data-testid="demo-retry-practice"]')!;
			const clearTrigger = summaryDoc.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-trigger"]')!;
			assert.equal(restart.disabled, true);
			assert.equal(retry.disabled, true);
			assert.equal(clearTrigger.disabled, true);
			runPreloadScript(summaryEnv.dom.window, summaryDoc);
			clickElement(restart);
			clickElement(retry);
			clickElement(clearTrigger);
			assert.equal(preloadState(summaryEnv)?.prediction, null);
			assert.equal(preloadState(summaryEnv)?.step, null);
			assert.equal(preloadState(summaryEnv)?.theme, null);
			assert.equal(summaryEnv.storage.getItem(DEMO_STORAGE_KEY), null);
		} finally {
			summaryEnv.restore();
		}

		const exploreEnv = createDomEnv();
		exploreEnv.dom.document.body.innerHTML = publicMarkup("explore");
		try {
			const exploreDoc = exploreEnv.dom.document;
			const slider = exploreDoc.querySelector('[data-testid="explorer-slider"]')!;
			const disabledFieldset = Array.from(exploreDoc.querySelectorAll("fieldset[disabled]")).find((fieldset) =>
				fieldset.contains(slider),
			);
			assert.ok(disabledFieldset, "观察阶段的滑块与按钮必须位于禁用区域内");
			assert.equal(disabledFieldset.getAttribute("inert"), "");
			assert.equal(disabledFieldset.getAttribute("aria-disabled"), "true");
			assert.equal(disabledFieldset.className.includes("[&_input]:opacity-60"), true);
		} finally {
			exploreEnv.restore();
		}
	});
});
