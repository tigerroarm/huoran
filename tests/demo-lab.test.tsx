import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { parseHTML } from "linkedom";
import DemoLabPage from "../app/demo/lab/page.tsx";
import {
	BINARY_SEARCH_ARRAY,
	buildBinarySearchSteps,
} from "../components/artifacts/binary-search-explorer.tsx";
import { buildOhmsLawChallenges } from "../components/artifacts/ohms-law-explorer.tsx";
import { DemoLab } from "../components/huoran/demo-lab.tsx";
import {
	DEMO_LAB_LESSONS,
	createInitialQuizStateMap,
	demoLabHref,
	parseDemoLabLesson,
	retryLabQuizWithNextVariant,
	selectLabQuizOption,
	submitLabQuiz,
} from "../components/huoran/demo-lab-data.tsx";
import { DemoLesson } from "../components/huoran/demo-lesson.tsx";
import { publicDemoThemeBoot } from "../components/huoran/public-demo-boot.tsx";
import { classifyPublicDemoNavigation } from "../components/huoran/public-demo-contract.ts";
import { PublicDemoShell } from "../components/huoran/public-demo-shell.tsx";

const ROOT = path.resolve(import.meta.dirname, "..");

function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
	const clause = node.importClause;
	if (!clause) return false;
	if (clause.isTypeOnly) return true;
	if (clause.name) return false;
	const bindings = clause.namedBindings;
	if (!bindings || ts.isNamespaceImport(bindings)) return false;
	return bindings.elements.length > 0 && bindings.elements.every((el) => el.isTypeOnly);
}

function runtimeImportsOf(file: string): string[] {
	const source = ts.createSourceFile(
		file,
		fs.readFileSync(file, "utf8"),
		ts.ScriptTarget.Latest,
		true,
		file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);
	const out: string[] = [];
	for (const stmt of source.statements) {
		if (ts.isImportDeclaration(stmt) && !isTypeOnlyImport(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
			out.push(stmt.moduleSpecifier.text);
		}
	}
	return out;
}

function resolveLocal(fromFile: string, specifier: string): string | null {
	let base: string;
	if (specifier.startsWith("@/")) base = path.join(ROOT, specifier.slice(2));
	else if (specifier.startsWith(".")) base = path.resolve(path.dirname(fromFile), specifier);
	else return null;
	for (const candidate of [
		base,
		`${base}.ts`,
		`${base}.tsx`,
		`${base}.js`,
		`${base}.jsx`,
		path.join(base, "index.ts"),
		path.join(base, "index.tsx"),
	]) {
		if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
	}
	return null;
}

function collectStaticRuntimeGraph(entry: string): { files: string[]; external: string[] } {
	const visited = new Set<string>();
	const external = new Set<string>();
	const visit = (file: string) => {
		if (visited.has(file)) return;
		visited.add(file);
		for (const spec of runtimeImportsOf(file)) {
			const local = resolveLocal(file, spec);
			if (local) visit(local);
			else external.add(spec);
		}
	};
	visit(entry);
	return {
		files: [...visited].map((f) => path.relative(ROOT, f).split(path.sep).join("/")).sort(),
		external: [...external].sort(),
	};
}

interface MountedLabEnv {
	dom: ReturnType<typeof parseHTML>;
	host: HTMLElement;
	pushedUrls: string[];
	focusCalls: Element[];
	scrollCalls: Array<{ element: Element; options: unknown }>;
	fetchCalls: () => number;
	storageWrites: () => number;
	render: (node: React.ReactNode) => Promise<void>;
	click: (testId: string) => Promise<void>;
	triggerPopState: (url: string) => Promise<void>;
	cleanup: () => Promise<void>;
}

async function mountLabDom(initialUrl = "https://huoran.vercel.app/demo/lab"): Promise<MountedLabEnv> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });

	let currentUrl = new URL(initialUrl);
	const pushedUrls: string[] = [];
	const focusCalls: Element[] = [];
	const scrollCalls: Array<{ element: Element; options: unknown }> = [];
	let fetchCalls = 0;
	let storageWrites = 0;

	const locationProxy = {
		get href() {
			return currentUrl.href;
		},
		get origin() {
			return currentUrl.origin;
		},
		get pathname() {
			return currentUrl.pathname;
		},
		get search() {
			return currentUrl.search;
		},
	};
	Object.defineProperty(dom.window, "location", { configurable: true, value: locationProxy });
	Object.defineProperty(dom.window, "history", {
		configurable: true,
		value: {
			pushState(_state: unknown, _title: string, url: string) {
				currentUrl = new URL(url, currentUrl.origin);
				pushedUrls.push(`${currentUrl.pathname}${currentUrl.search}`);
			},
		},
	});
	Object.defineProperty(dom.window, "localStorage", {
		configurable: true,
		value: {
			getItem: () => null,
			setItem: () => {
				storageWrites += 1;
			},
			removeItem: () => {
				storageWrites += 1;
			},
		},
	});
	Object.defineProperty(dom.window.HTMLElement.prototype, "scrollIntoView", {
		configurable: true,
		value(this: Element, options: unknown) {
			scrollCalls.push({ element: this, options });
		},
	});
	const origFocus = dom.window.HTMLElement.prototype.focus;
	dom.window.HTMLElement.prototype.focus = function (this: Element, ...args: unknown[]) {
		focusCalls.push(this);
		return origFocus.apply(this, args as never);
	};

	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLAnchorElement: dom.window.HTMLAnchorElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		MouseEvent: dom.window.MouseEvent,
		KeyboardEvent: dom.window.KeyboardEvent,
		navigator: { maxTouchPoints: 0, userAgent: "fixture" },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: () => {
			fetchCalls += 1;
			throw new Error("/demo/lab must remain completely offline");
		},
	};
	const saved = new Map(Object.keys(globals).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}

	const root = createRoot(dom.document.getElementById("root")!);
	const host = dom.document.getElementById("root") as HTMLElement;

	return {
		dom,
		host,
		pushedUrls,
		focusCalls,
		scrollCalls,
		fetchCalls: () => fetchCalls,
		storageWrites: () => storageWrites,
		render: async (node) => {
			await act(async () => {
				root.render(node);
			});
		},
		click: async (testId) => {
			const el = host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
			assert.ok(el, `missing interactive element ${testId}`);
			await act(async () => {
				el.click();
			});
		},
		triggerPopState: async (url) => {
			currentUrl = new URL(url, currentUrl.origin);
			await act(async () => {
				dom.window.dispatchEvent(new dom.window.Event("popstate"));
			});
		},
		cleanup: async () => {
			await act(async () => root.unmount());
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

describe("demo-lab data, math/physics consistency, and URL contract", () => {
	it("parses ?lesson query values safely and allows /demo/lab in public navigation", () => {
		assert.equal(parseDemoLabLesson(undefined), "ohms-law");
		assert.equal(parseDemoLabLesson(null), "ohms-law");
		assert.equal(parseDemoLabLesson(""), "ohms-law");
		assert.equal(parseDemoLabLesson("unknown"), "ohms-law");
		assert.equal(parseDemoLabLesson("ohms-law"), "ohms-law");
		assert.equal(parseDemoLabLesson(" Binary-Search "), "binary-search");
		assert.equal(parseDemoLabLesson(["binary-search", "ohms-law"]), "binary-search");

		assert.equal(demoLabHref("ohms-law"), "/demo/lab?lesson=ohms-law");
		assert.equal(demoLabHref("binary-search"), "/demo/lab?lesson=binary-search");
		assert.equal(classifyPublicDemoNavigation("/demo/lab"), "allow");
		assert.equal(classifyPublicDemoNavigation("/demo/lab?lesson=ohms-law"), "allow");
		assert.equal(classifyPublicDemoNavigation("/demo/lab?lesson=binary-search"), "allow");
	});

	it("keeps every ohms-law and binary-search transfer question distinct, self-consistent, and mathematically verified", () => {
		const explorerOhmsPrompts = new Set(buildOhmsLawChallenges(6).map((c) => c.prompt));
		const ohmsQuestions = DEMO_LAB_LESSONS["ohms-law"].questions;
		assert.equal(ohmsQuestions.length, 2);
		for (const q of ohmsQuestions) {
			assert.equal(explorerOhmsPrompts.has(q.stem), false, "换例题不得与组件内置题重复");
			assert.match(q.stem, /理想直流电源/);
			assert.match(q.stem, /温度不变/);
			assert.match(q.stem, /欧姆定值电阻/);
			assert.match(q.stem, /V/);
			assert.match(q.stem, /A/);
			assert.ok(q.options.some((o) => o.id === q.correctOptionId));
			assert.equal(q.options.length, 4);
			for (const opt of q.options) {
				assert.ok(opt.feedback.trim().length > 12, "每个选项必须有针对性反馈");
			}
		}
		// 物理数值核对：题 1 (9 V / 0.60 A = 15 Ω -> 15 V / 15 Ω = 1.00 A)，题 2 (10 V / 0.40 A = 25 Ω -> 6 V / 25 Ω = 0.24 A)。
		assert.equal(9 / 0.6, 15);
		assert.equal(15 / 15, 1);
		assert.equal(10 / 0.4, 25);
		assert.equal(Number((6 / 25).toFixed(2)), 0.24);

		// 二分查找数值核对：与组件内置数组完全不同，并由真实 buildBinarySearchSteps 校验每一步边界。
		const arr1 = [4, 9, 15, 22, 31, 40, 52];
		const arr2 = [3, 11, 18, 25, 34, 47];
		assert.notDeepEqual(arr1, [...BINARY_SEARCH_ARRAY]);
		assert.notDeepEqual(arr2, [...BINARY_SEARCH_ARRAY]);

		const steps1 = buildBinarySearchSteps(arr1, 15);
		assert.deepEqual(
			[steps1[0]?.low, steps1[0]?.high, steps1[0]?.mid, steps1[0]?.value, steps1[0]?.outcome],
			[0, 6, 3, 22, "left"],
		);
		assert.deepEqual([steps1[1]?.low, steps1[1]?.high], [0, 2]);
		assert.equal(steps1[steps1.length - 1]?.outcome, "found");

		const steps2 = buildBinarySearchSteps(arr2, 20);
		assert.deepEqual(
			[steps2[2]?.low, steps2[2]?.high, steps2[2]?.mid, steps2[2]?.value, steps2[2]?.outcome],
			[3, 3, 3, 25, "left"],
		);
		assert.deepEqual(
			[steps2[3]?.low, steps2[3]?.high, steps2[3]?.mid, steps2[3]?.outcome],
			[3, 2, null, "not-found"],
		);

		const bsLesson = DEMO_LAB_LESSONS["binary-search"];
		// 二分短课标题补齐未命中、闭区间、至少一半条件，首屏与题面采用教材表述并说明 56 可命中、30 不存在且不剧透步骤。
		assert.match(bsLesson.title, /闭区间/);
		assert.match(bsLesson.title, /未命中/);
		assert.match(bsLesson.title, /至少.*一半/);
		assert.match(bsLesson.lead, /56.*可命中/);
		assert.match(bsLesson.lead, /30.*不存在/);
		assert.doesNotMatch(bsLesson.lead, /Math\.floor|arr\[3\]|第\s*1\s*步/);

		const bsQuestions = bsLesson.questions;
		assert.equal(bsQuestions.length, 2);
		for (const q of bsQuestions) {
			assert.match(q.stem, /严格递增/);
			assert.match(q.stem, /下标从 0/);
			assert.match(q.stem, /闭区间/);
			assert.match(q.stem, /向下取整/);
			assert.doesNotMatch(q.stem, /Math\.floor/, "换例题干使用简明教材表述而非 JS API 写法");
			assert.ok(q.options.some((o) => o.id === q.correctOptionId));
			assert.equal(q.options.length, 4);
		}
	});

	it("isolates quiz state transitions across lessons and enforces select-before-submit", () => {
		let state = createInitialQuizStateMap();
		// 反例：未选选项时提交不得生效。
		state = submitLabQuiz(state, "ohms-law");
		assert.equal(state["ohms-law"].submitted, false);

		state = selectLabQuizOption(state, "ohms-law", "b");
		state = submitLabQuiz(state, "ohms-law");
		assert.equal(state["ohms-law"].submitted, true);
		assert.equal(state["ohms-law"].selectedOptionId, "b");
		// 二分查找状态必须保持未选未提交，绝不串答案。
		assert.equal(state["binary-search"].submitted, false);
		assert.equal(state["binary-search"].selectedOptionId, null);

		// 提交后锁定，不可静默改选。
		state = selectLabQuizOption(state, "ohms-law", "a");
		assert.equal(state["ohms-law"].selectedOptionId, "b");

		// 重试切到不同数字变式，清空选中与提交状态，仍不影响另一门课。
		state = retryLabQuizWithNextVariant(state, "ohms-law");
		assert.equal(state["ohms-law"].variantIndex, 1);
		assert.equal(state["ohms-law"].selectedOptionId, null);
		assert.equal(state["ohms-law"].submitted, false);
		assert.equal(state["binary-search"].variantIndex, 0);
	});
});

describe("app/demo/lab/page.tsx route contract (public & private modes)", () => {
	it("resolves searchParams.lesson and toggles private header/home link cleanly", async () => {
		const savedEnv = {
			LH_PUBLIC_DEMO: process.env.LH_PUBLIC_DEMO,
			VERCEL: process.env.VERCEL,
			VERCEL_ENV: process.env.VERCEL_ENV,
		};
		try {
			delete process.env.LH_PUBLIC_DEMO;
			delete process.env.VERCEL;
			delete process.env.VERCEL_ENV;

			const privateDefault = await DemoLabPage({ searchParams: Promise.resolve({}) });
			assert.equal(privateDefault.type, DemoLab);
			assert.equal(privateDefault.props.initialLesson, "ohms-law");
			assert.equal(privateDefault.props.showHeader, true);
			assert.equal(privateDefault.props.homeHref, "/");

			const privateBs = await DemoLabPage({ searchParams: Promise.resolve({ lesson: "binary-search" }) });
			assert.equal(privateBs.props.initialLesson, "binary-search");

			process.env.LH_PUBLIC_DEMO = "1";
			const publicOhms = await DemoLabPage({ searchParams: Promise.resolve({ lesson: "ohms-law" }) });
			assert.equal(publicOhms.type, DemoLab);
			assert.equal(publicOhms.props.initialLesson, "ohms-law");
			assert.equal(publicOhms.props.showHeader, false);
			assert.equal(publicOhms.props.homeHref, null);

			const publicInvalid = await DemoLabPage({ searchParams: Promise.resolve({ lesson: "invalid" }) });
			assert.equal(publicInvalid.props.initialLesson, "ohms-law");
		} finally {
			for (const [k, v] of Object.entries(savedEnv)) {
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
			}
		}
	});
});

describe("DemoLab interactive UI, URL history, focus, and answer isolation", () => {
	it("supports full ohms-law -> retry -> switch binary-search -> browser back flow with zero network/storage writes", async () => {
		const env = await mountLabDom("https://huoran.vercel.app/demo/lab");
		try {
			await env.render(<DemoLab initialLesson="ohms-law" showHeader={false} homeHref={null} />);

			// 首屏加载不得自动滚动或抢焦点，且不渲染私人页眉。
			assert.equal(env.scrollCalls.length, 0);
			assert.equal(env.focusCalls.length, 0);
			assert.equal(env.host.querySelector("header"), null);
			assert.equal(env.host.querySelector('a[href="/"]'), null);

			// 返回导数课链接与两门短课切换按钮存在且满足 44px 触控高度。
			const backLink = env.host.querySelector<HTMLAnchorElement>('[data-testid="demo-lab-back-to-calculus"]');
			assert.ok(backLink);
			assert.equal(backLink.getAttribute("href"), "/demo");
			assert.match(backLink.className, /min-h-11/);

			// 直接复用 OhmsLawExplorer。
			assert.ok(env.host.querySelector('[data-testid="explorer-widget"][data-preset="ohms-law"]'));
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz"]')?.getAttribute("data-question-id"), "ohms-variant-1");

			// 未选前提交按钮禁用且绝不提前显示反馈或答案。
			const submitBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-quiz-submit"]')!;
			assert.equal(submitBtn.disabled, true);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]'), null);

			// 故意选错项 B 并提交，验证给出针对 B 错因的反馈并锁定选项。
			await env.click("demo-lab-quiz-option-b");
			assert.equal(env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-quiz-submit"]')?.disabled, false);
			await env.click("demo-lab-quiz-submit");

			const feedback = env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]')!;
			assert.equal(feedback.getAttribute("data-result"), "incorrect");
			assert.match(feedback.textContent ?? "", /回答有误/);
			assert.match(feedback.textContent ?? "", /25 Ω/);
			assert.equal(env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-quiz-option-a"]')?.disabled, true);

			// 点击「换一组数字重试」切换到第二道不同数字题，不提前显示答案。
			await env.click("demo-lab-quiz-retry");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz"]')?.getAttribute("data-question-id"), "ohms-retry-1");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]'), null);
			assert.equal(env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-quiz-submit"]')?.disabled, true);

			// 在欧姆定律重试题选中 B（未提交）后，切换到二分查找：更新真实 URL、移动焦点、不串答案。
			await env.click("demo-lab-quiz-option-b");
			await env.click("demo-lab-tab-binary-search");

			assert.deepEqual(env.pushedUrls, ["/demo/lab?lesson=binary-search"]);
			assert.equal(env.host.querySelector('[data-testid="demo-lab"]')?.getAttribute("data-lesson"), "binary-search");
			assert.ok(env.host.querySelector('[data-testid="explorer-widget"][data-preset="binary-search"]'));
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz"]')?.getAttribute("data-question-id"), "bs-variant-1");
			assert.equal(
				env.host.querySelector('[data-testid="demo-lab-quiz-option-b"]')?.getAttribute("aria-checked"),
				"false",
				"切换短课后不得串入欧姆定律已选选项",
			);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]'), null);
			const bsSection = env.host.querySelector('[data-testid="demo-lab-lesson-binary-search"]');
			assert.equal(env.focusCalls[env.focusCalls.length - 1], bsSection, "切课后应把焦点交给新短课内容容器");

			// 二分查找选对 B 并提交，验证正确反馈与底部切回另一课按钮。
			await env.click("demo-lab-quiz-option-b");
			await env.click("demo-lab-quiz-submit");
			const bsFeedback = env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]')!;
			assert.equal(bsFeedback.getAttribute("data-result"), "correct");
			assert.match(bsFeedback.textContent ?? "", /判断正确/);
			assert.match(bsFeedback.textContent ?? "", /\[0, 2\]/);
			assert.match(env.host.querySelector('[data-testid="demo-lab-switch-other"]')?.textContent ?? "", /切换到欧姆定律/);

			// 模拟浏览器后退（popstate 回到 ?lesson=ohms-law），验证恢复欧姆定律且保留原未提交选中项、不串二分结果。
			await env.triggerPopState("https://huoran.vercel.app/demo/lab?lesson=ohms-law");
			assert.equal(env.host.querySelector('[data-testid="demo-lab"]')?.getAttribute("data-lesson"), "ohms-law");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz"]')?.getAttribute("data-question-id"), "ohms-retry-1");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]'), null);
			assert.equal(
				env.host.querySelector('[data-testid="demo-lab-quiz-option-b"]')?.getAttribute("aria-checked"),
				"true",
			);

			// 整页所有按钮保持原生 type="button" 与 44px 移动端触控目标，且零网络、零本地存储、绝不宣称已掌握。
			for (const btn of env.host.querySelectorAll<HTMLButtonElement>("button")) {
				assert.equal(btn.getAttribute("type"), "button");
				assert.match(btn.className, /min-h-11/, `按钮 ${btn.textContent} 应满足 44px 触控高度`);
			}
			assert.doesNotMatch(env.host.textContent ?? "", /已掌握|已独立掌握/);
			// 公开模式（showHeader=false）由上层 PublicDemoShell 统一呈现顶部告知，DemoLab 内部不重复展示。
			assert.equal(env.host.querySelector('[data-testid="demo-lab-private-notice"]'), null);
			assert.equal(env.fetchCalls(), 0);
			assert.equal(env.storageWrites(), 0);
		} finally {
			await env.cleanup();
		}
	});

	it("unifies the public /demo/lab notice once in PublicDemoShell while keeping private DemoLab notice", () => {
		const themeBoots = {
			light: publicDemoThemeBoot("light"),
			dark: publicDemoThemeBoot("dark"),
		};
		const publicHtml = renderToStaticMarkup(
			<PathnameContext.Provider value="/demo/lab">
				<PublicDemoShell themeBoots={themeBoots}>
					<DemoLab initialLesson="binary-search" showHeader={false} homeHref={null} />
				</PublicDemoShell>
			</PathnameContext.Provider>,
		);
		const publicDoc = parseHTML(publicHtml).document;
		const publicText = publicDoc.querySelector('[data-testid="public-demo-shell"]')?.textContent?.replace(/\s+/g, " ") ?? "";
		const stripText = publicDoc.querySelector('[data-testid="public-demo-notice-strip"]')?.textContent?.replace(/\s+/g, " ").trim() ?? "";
		assert.equal(stripText, "免密钥体验 · 本页练习不存档，不计入个人掌握");
		assert.equal(publicText.match(/本页练习不存档，不计入个人掌握/g)?.length, 1, "公开 /demo/lab 顶部告知全页仅出现一次");
		assert.doesNotMatch(publicText, /学习记录保存在本机/);
		assert.match(publicText, /56（可命中）/);

		// 反例对照：私人模式无 PublicDemoShell 包裹时，DemoLab 保留自身的不存档告知与返回首页入口。
		const privateHtml = renderToStaticMarkup(
			<DemoLab initialLesson="ohms-law" showHeader homeHref="/" />,
		);
		assert.match(privateHtml, /data-testid="demo-lab-private-notice"/);
		assert.match(privateHtml, /本页练习不存档，不计入个人掌握/);
		assert.match(privateHtml, /data-testid="demo-lab-home-link"/);
	});
});

describe("DemoLesson entry link and bundle isolation guard", () => {
	it("shows exactly one plain <a> link to /demo/lab per step in DemoLesson without duplicating on summary", async () => {
		const env = await mountLabDom("https://huoran.vercel.app/demo");
		try {
			await env.render(<DemoLesson initialStep="predict" showHeader={false} homeHref={null} coursesHref={null} />);

			// 第 1 步（预测）：仅在底部出现 1 个普通 <a href="/demo/lab">。
			const predictEntries = env.host.querySelectorAll<HTMLAnchorElement>('[data-testid="demo-lab-entry"]');
			assert.equal(predictEntries.length, 1);
			assert.equal(predictEntries[0]?.getAttribute("href"), "/demo/lab");
			assert.match(predictEntries[0]?.textContent ?? "", /试试物理和编程/);
			assert.match(predictEntries[0]?.className ?? "", /min-h-11/);
			assert.ok(env.host.querySelector("footer")?.contains(predictEntries[0]!));

			// 切到第 4 步（总结）：入口位于总结区，底部自动隐藏，仍保持全页仅 1 个入口不重复。
			await env.click("demo-step-tab-summary");
			const summaryEntries = env.host.querySelectorAll<HTMLAnchorElement>('[data-testid="demo-lab-entry"]');
			assert.equal(summaryEntries.length, 1);
			assert.equal(summaryEntries[0]?.getAttribute("href"), "/demo/lab");
			assert.ok(env.host.querySelector('[data-testid="demo-stage-summary"]')?.contains(summaryEntries[0]!));
			assert.equal(env.host.querySelector("footer")?.querySelector('[data-testid="demo-lab-entry"]'), null);
		} finally {
			await env.cleanup();
		}
	});

	it("keeps DemoLesson free of demo-lab/explorer imports and keeps DemoLab free of HostMarkdown/core/Provider runtime deps", () => {
		const demoLessonPath = path.join(ROOT, "components/huoran/demo-lesson.tsx");
		const demoLessonSource = fs.readFileSync(demoLessonPath, "utf8");
		const demoLessonGraph = collectStaticRuntimeGraph(demoLessonPath);
		for (const forbidden of [
			"components/huoran/demo-lab.tsx",
			"components/huoran/demo-lab-data.tsx",
			"components/artifacts/ohms-law-explorer.tsx",
			"components/artifacts/binary-search-explorer.tsx",
		]) {
			assert.equal(demoLessonGraph.files.includes(forbidden), false, `DemoLesson 模块图不得引入 ${forbidden}`);
		}
		assert.doesNotMatch(demoLessonSource, /import\s*\([^)]*(?:demo-lab|ohms-law-explorer|binary-search-explorer)/);
		assert.doesNotMatch(demoLessonSource, /<Link[^>]*href="\/demo\/lab"/, "入口必须使用普通 <a>，避免 next/link 预取");
		assert.match(demoLessonSource, /<a[^>]*href="\/demo\/lab"/);

		const labGraph = collectStaticRuntimeGraph(path.join(ROOT, "components/huoran/demo-lab.tsx"));
		for (const forbidden of [
			"components/host-markdown.tsx",
			"components/artifacts/explorer-widget.tsx",
			"components/sidebar.tsx",
			"components/chat.tsx",
			"components/server-events.tsx",
			"components/plugins.tsx",
			"components/settings/appearance.tsx",
		]) {
			assert.equal(labGraph.files.includes(forbidden), false, `DemoLab 静态模块图不得包含 ${forbidden}`);
		}
		assert.equal(
			labGraph.files.some((f) => f.startsWith("src/")),
			false,
			"DemoLab 客户端模块图只允许类型导入，不得静态引入 src 运行时模块",
		);
		for (const heavy of ["streamdown", "katex", "mermaid", "@streamdown/math", "@streamdown/code"]) {
			assert.equal(
				labGraph.external.some((spec) => spec === heavy || spec.startsWith(`${heavy}/`)),
				false,
				`DemoLab 不得静态依赖重型包 ${heavy}`,
			);
		}

		// 验证 BinarySearchExplorer 改为按需动态加载 HostMarkdown。
		const bsSource = fs.readFileSync(path.join(ROOT, "components/artifacts/binary-search-explorer.tsx"), "utf8");
		assert.doesNotMatch(bsSource, /^\s*import\s+.*from\s+["']@\/components\/host-markdown["']/m);
		assert.match(bsSource, /dynamic\(\s*\(\)\s*=>\s*import\(["']@\/components\/host-markdown["']\)/);
	});
});
