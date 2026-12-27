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
import {
	BUILTIN_CONTINUE_PACK_LABELS,
	continueBuiltinCourse,
	continueCalculusCourse,
} from "../components/huoran/continue-calculus.ts";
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
	assignedUrls: string[];
	focusCalls: Element[];
	scrollCalls: Array<{ element: Element; options: unknown }>;
	fetchCalls: () => number;
	storageWrites: () => number;
	render: (node: React.ReactNode) => Promise<void>;
	click: (testId: string) => Promise<void>;
	triggerPopState: (url: string) => Promise<void>;
	cleanup: () => Promise<void>;
}

async function flushMicrotasks(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
	await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mountLabDom(
	initialUrl = "https://huoran.vercel.app/demo/lab",
	options?: {
		fetchImpl?: typeof fetch;
	},
): Promise<MountedLabEnv> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });

	let currentUrl = new URL(initialUrl);
	const pushedUrls: string[] = [];
	const assignedUrls: string[] = [];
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
		assign(url: string) {
			assignedUrls.push(url);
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
		fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
			fetchCalls += 1;
			if (options?.fetchImpl) {
				return options.fetchImpl(input, init);
			}
			throw new Error("/demo/lab must remain completely offline");
		}) as typeof fetch,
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
		assignedUrls,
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

		// 两道电路题错误选项 D 严禁把 U×I 直接写成 Ω：必须用 W 表示电功率并说明功率与电阻区别。
		const ohmsOptionD1 = ohmsQuestions[0].options.find((o) => o.id === "d")!;
		const ohmsOptionD2 = ohmsQuestions[1].options.find((o) => o.id === "d")!;
		assert.match(ohmsOptionD1.feedback, /U₁\s*×\s*I₁\s*=\s*9\s*V\s*×\s*0\.60\s*A\s*=\s*5\.4\s*W/);
		assert.match(ohmsOptionD1.feedback, /电功率/);
		assert.match(ohmsOptionD1.feedback, /不是电阻/);
		assert.doesNotMatch(ohmsOptionD1.feedback, /R\s*=\s*U[₁1]?\s*[×x*]\s*I[₁1]?/, "不得把 U×I 写成电阻公式");
		assert.doesNotMatch(ohmsOptionD1.feedback, /5\.4\s*Ω/);
		assert.match(ohmsOptionD2.feedback, /U₁\s*×\s*I₁\s*=\s*10\s*V\s*×\s*0\.40\s*A\s*=\s*4\.0\s*W/);
		assert.match(ohmsOptionD2.feedback, /电功率/);
		assert.match(ohmsOptionD2.feedback, /不是电阻/);
		assert.doesNotMatch(ohmsOptionD2.feedback, /R\s*=\s*U[₁1]?\s*[×x*]\s*I[₁1]?/, "不得把 U×I 写成电阻公式");
		assert.doesNotMatch(ohmsOptionD2.feedback, /4\.0\s*Ω/);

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
		assert.match(bsLesson.lead, /找到返回下标/);
		assert.match(bsLesson.lead, /未找到返回\s*-1/);
		assert.match(bsLesson.lead, /56.*可命中/);
		assert.match(bsLesson.lead, /30.*不存在/);
		assert.doesNotMatch(bsLesson.lead, /Math\.floor|arr\[3\]|第\s*1\s*步|换例检验/);

		const bsQuestions = bsLesson.questions;
		assert.equal(bsQuestions.length, 2);
		for (const q of bsQuestions) {
			assert.match(q.stem, /严格递增/);
			assert.match(q.stem, /下标从 0/);
			assert.match(q.stem, /闭区间/);
			assert.match(q.stem, /向下取整/);
			assert.match(q.stem, /找到返回下标/, "二分题干必须自包含找到返回下标的上下文");
			assert.match(q.stem, /未找到返回\s*-1/, "二分题干必须自包含未找到返回 -1 的上下文");
			assert.doesNotMatch(q.stem, /Math\.floor/, "换例题干使用简明教材表述而非 JS API 写法");
			assert.ok(q.options.some((o) => o.id === q.correctOptionId));
			assert.equal(q.options.length, 4);
		}

		// 短课数据面向学生口语，不得混入内部技术文档术语，也不在导语重复题区标题。
		for (const lesson of Object.values(DEMO_LAB_LESSONS)) {
			assert.doesNotMatch(lesson.lead, /换例检验|本地变式|自有课程专练|自己试一道/);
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
			assert.equal(privateDefault.props.coursesHref, "/courses");

			const privateBs = await DemoLabPage({ searchParams: Promise.resolve({ lesson: "binary-search" }) });
			assert.equal(privateBs.props.initialLesson, "binary-search");
			assert.equal(privateBs.props.showHeader, true);
			assert.equal(privateBs.props.homeHref, "/");
			assert.equal(privateBs.props.coursesHref, "/courses");

			process.env.LH_PUBLIC_DEMO = "1";
			const publicOhms = await DemoLabPage({ searchParams: Promise.resolve({ lesson: "ohms-law" }) });
			assert.equal(publicOhms.type, DemoLab);
			assert.equal(publicOhms.props.initialLesson, "ohms-law");
			assert.equal(publicOhms.props.showHeader, false);
			assert.equal(publicOhms.props.homeHref, null);
			assert.equal(publicOhms.props.coursesHref, null);

			const publicInvalid = await DemoLabPage({ searchParams: Promise.resolve({ lesson: "invalid" }) });
			assert.equal(publicInvalid.props.initialLesson, "ohms-law");
			assert.equal(publicInvalid.props.coursesHref, null);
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

			// 直接复用 OhmsLawExplorer，题区使用学生口语且不含技术文档术语。
			assert.ok(env.host.querySelector('[data-testid="explorer-widget"][data-preset="ohms-law"]'));
			const quizSection = env.host.querySelector('[data-testid="demo-lab-quiz"]')!;
			assert.equal(quizSection.getAttribute("data-question-id"), "ohms-variant-1");
			assert.match(quizSection.querySelector("h2")?.textContent ?? "", /^自己试一道$/);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-variant"]')?.textContent, "第 1 题");
			assert.doesNotMatch(env.host.textContent ?? "", /换例检验|本地变式|自有课程专练|12\s*道独立新题/);
			assert.equal((env.host.textContent ?? "").match(/自己试一道/g)?.length, 1, "题区标题只出现一次，导语不重复提示");

			// 未选前提交按钮禁用且绝不提前显示反馈或答案。
			const submitBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-quiz-submit"]')!;
			assert.equal(submitBtn.disabled, true);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]'), null);

			// 故意选错项 B 并提交，验证给出针对 B 错因的反馈、锁定选项，且完整解法放在默认收起的原生 details 中。
			await env.click("demo-lab-quiz-option-b");
			assert.equal(env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-quiz-submit"]')?.disabled, false);
			await env.click("demo-lab-quiz-submit");

			const feedback = env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]')!;
			assert.equal(feedback.getAttribute("data-result"), "incorrect");
			assert.match(feedback.textContent ?? "", /回答有误/);
			assert.match(feedback.textContent ?? "", /25 Ω/);
			assert.equal(env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-quiz-option-a"]')?.disabled, true);

			// 公开模式答错时：完整解法采用原生 <details>/<summary>，默认收起，可点击/键盘展开。
			const details = feedback.querySelector<HTMLDetailsElement>('[data-testid="demo-lab-quiz-explanation"]');
			assert.ok(details, "答错时必须提供原生 details 渐进展开完整解法");
			assert.equal(details.tagName.toLowerCase(), "details");
			assert.equal(details.hasAttribute("open"), false, "完整解法默认必须收起");
			const summaryEl = details.querySelector<HTMLElement>('[data-testid="demo-lab-quiz-explanation-toggle"]');
			assert.ok(summaryEl);
			assert.equal(summaryEl.tagName.toLowerCase(), "summary");
			assert.match(summaryEl.className, /min-h-11/);
			assert.match(summaryEl.textContent ?? "", /查看完整解法/);
			assert.match(
				details.querySelector('[data-testid="demo-lab-quiz-explanation-body"]')?.textContent ?? "",
				/15 V \/ 15 Ω = 1\.00 A/,
			);
			// 展开 details 后可阅读完整解法，且再点「再试一题」切到下一题后重新恢复收起。
			details.setAttribute("open", "");
			assert.equal(details.hasAttribute("open"), true);

			// 点击「再试一题」切换到第二道不同数字题，不提前显示答案。
			assert.match(env.host.querySelector('[data-testid="demo-lab-quiz-retry"]')?.textContent ?? "", /再试一题/);
			await env.click("demo-lab-quiz-retry");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz"]')?.getAttribute("data-question-id"), "ohms-retry-1");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-variant"]')?.textContent, "再试一题");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]'), null);
			assert.equal(env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-quiz-submit"]')?.disabled, true);

			// 在欧姆定律重试题选中 B（未提交）后，切换到二分查找：更新真实 URL、移动焦点、不串答案。
			await env.click("demo-lab-quiz-option-b");
			await env.click("demo-lab-tab-binary-search");

			assert.deepEqual(env.pushedUrls, ["/demo/lab?lesson=binary-search"]);
			assert.equal(env.host.querySelector('[data-testid="demo-lab"]')?.getAttribute("data-lesson"), "binary-search");
			assert.ok(env.host.querySelector('[data-testid="explorer-widget"][data-preset="binary-search"]'));
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz"]')?.getAttribute("data-question-id"), "bs-variant-1");
			assert.match(env.host.querySelector('[data-testid="demo-lab-quiz-stem"]')?.textContent ?? "", /找到返回下标.*未找到返回\s*-1/);
			assert.equal(
				env.host.querySelector('[data-testid="demo-lab-quiz-option-b"]')?.getAttribute("aria-checked"),
				"false",
				"切换短课后不得串入欧姆定律已选选项",
			);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]'), null);
			const bsSection = env.host.querySelector('[data-testid="demo-lab-lesson-binary-search"]');
			assert.equal(env.focusCalls[env.focusCalls.length - 1], bsSection, "切课后应把焦点交给新短课内容容器");

			// 二分查找选对 B 并提交，验证正确反馈与底部切回另一课按钮；反例：答对时不重复渲染折叠完整解法。
			await env.click("demo-lab-quiz-option-b");
			await env.click("demo-lab-quiz-submit");
			const bsFeedback = env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]')!;
			assert.equal(bsFeedback.getAttribute("data-result"), "correct");
			assert.match(bsFeedback.textContent ?? "", /判断正确/);
			assert.match(bsFeedback.textContent ?? "", /\[0, 2\]/);
			assert.equal(bsFeedback.querySelector('[data-testid="demo-lab-quiz-explanation"]'), null);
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

		// 反例对照：私人模式无 PublicDemoShell 包裹时，DemoLab 保留自身的试玩不计成绩告知与返回首页入口，不重复渲染技术文案。
		const privateHtml = renderToStaticMarkup(
			<DemoLab initialLesson="ohms-law" showHeader homeHref="/" />,
		);
		assert.match(privateHtml, /data-testid="demo-lab-private-notice"/);
		assert.match(privateHtml, /试玩不计成绩，不存档/);
		assert.match(privateHtml, /data-testid="demo-lab-home-link"/);
		assert.doesNotMatch(privateHtml, /换例检验|本地变式|自有课程专练/);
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
		for (const routerDep of ["next/navigation", "next/router"]) {
			assert.equal(
				labGraph.external.includes(routerDep),
				false,
				`DemoLab 静态模块图不得依赖路由上下文包 ${routerDep}`,
			);
		}
		const demoLabDirectImports = runtimeImportsOf(path.join(ROOT, "components/huoran/demo-lab.tsx"));
		for (const directRouterDep of ["next/navigation", "next/link", "next/router"]) {
			assert.equal(
				demoLabDirectImports.includes(directRouterDep),
				false,
				`DemoLab 本体不得直接导入 ${directRouterDep}`,
			);
		}

		// 验证 BinarySearchExplorer 改为按需动态加载 HostMarkdown。
		const bsSource = fs.readFileSync(path.join(ROOT, "components/artifacts/binary-search-explorer.tsx"), "utf8");
		assert.doesNotMatch(bsSource, /^\s*import\s+.*from\s+["']@\/components\/host-markdown["']/m);
		assert.match(bsSource, /dynamic\(\s*\(\)\s*=>\s*import\(["']@\/components\/host-markdown["']\)/);

		// 验证 continue-calculus 对齐后端 LearningBuiltinPack（仅 type import），且不保留多余重复类型；DemoLab 不在渲染体直接写 ref。
		const continueSource = fs.readFileSync(path.join(ROOT, "components/huoran/continue-calculus.ts"), "utf8");
		assert.match(continueSource, /import\s+type\s+\{[^}]*LearningBuiltinPack[^}]*\}\s+from\s+["']@\/src\/core["']/);
		assert.doesNotMatch(continueSource, /\btype\s+BuiltinContinuePack\b|\btype\s+ContinueBuiltinCourse/);
		const demoLabSource = fs.readFileSync(path.join(ROOT, "components/huoran/demo-lab.tsx"), "utf8");
		assert.doesNotMatch(demoLabSource, /^\tactiveLessonRef\.current\s*=\s*activeLesson;/m, "严禁在渲染阶段直接写 ref");
	});
});

describe("continueBuiltinCourse shared helper and DemoLab private continue-course flow", () => {
	it("supports calculus, ohms-law, and binary-search packs while preserving continueCalculusCourse legacy API", async () => {
		assert.deepEqual(BUILTIN_CONTINUE_PACK_LABELS, {
			calculus: "导数",
			"ohms-law": "欧姆定律",
			"binary-search": "二分查找",
		});

		const originalFetch = globalThis.fetch;
		const captured: Array<{ url: string; method?: string; body: unknown; signal?: AbortSignal | null }> = [];
		let handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = async () =>
			Response.json({ courseId: "c-1", courseState: "created" });

		globalThis.fetch = (async (input, init) => {
			captured.push({
				url: String(input),
				method: init?.method,
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
				signal: init?.signal ?? null,
			});
			return handler(input, init);
		}) as typeof fetch;

		try {
			const c1 = new AbortController();
			const legacyRes = await continueCalculusCourse(c1.signal);
			assert.deepEqual(legacyRes, { ok: true, courseId: "c-1", courseState: "created" });
			assert.deepEqual(captured[0], {
				url: "/api/huoran/learning",
				method: "POST",
				body: { action: "continue-course", pack: "calculus" },
				signal: c1.signal,
			});

			handler = async () => Response.json({ courseId: "ohms-1", courseState: "active" });
			const ohmsRes = await continueBuiltinCourse("ohms-law");
			assert.deepEqual(ohmsRes, { ok: true, courseId: "ohms-1", courseState: "active" });
			assert.deepEqual(captured[1]?.body, { action: "continue-course", pack: "ohms-law" });

			handler = async () => Response.json({ courseId: "bs-1", courseState: "archived" });
			const bsRes = await continueBuiltinCourse("binary-search");
			assert.deepEqual(bsRes, { ok: true, courseId: "bs-1", courseState: "archived" });
			assert.deepEqual(captured[2]?.body, { action: "continue-course", pack: "binary-search" });

			// 各学科失败提示准确对应课程名。
			handler = async () => new Response("server busy", { status: 503 });
			const ohms503 = await continueBuiltinCourse("ohms-law");
			assert.equal(ohms503.ok, false);
			if (!ohms503.ok) assert.match(ohms503.error, /欧姆定律.*503/);

			handler = async () => new Response("not-json", { status: 200 });
			const bsInvalidJson = await continueBuiltinCourse("binary-search");
			assert.equal(bsInvalidJson.ok, false);
			if (!bsInvalidJson.ok) assert.match(bsInvalidJson.error, /二分查找.*无法解析/);

			handler = async () => Response.json({ courseId: "   ", courseState: "active" });
			const calcIncomplete = await continueCalculusCourse();
			assert.equal(calcIncomplete.ok, false);
			if (!calcIncomplete.ok) assert.match(calcIncomplete.error, /导数.*不完整/);

			// 已中止的 signal 必须直接返回 aborted 且不再发起网络请求。
			const preAborted = new AbortController();
			preAborted.abort();
			const beforeCount = captured.length;
			const abortedRes = await continueBuiltinCourse("ohms-law", preAborted.signal);
			assert.deepEqual(abortedRes, { ok: false, error: "", aborted: true });
			assert.equal(captured.length, beforeCount);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("keeps default and public DemoLab completely free of personal continue controls or learning requests even after submitting", async () => {
		const env = await mountLabDom("https://huoran.vercel.app/demo/lab");
		try {
			// 默认无参组件：零个人入口、零学习请求。
			await env.render(<DemoLab />);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue"]'), null);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue-hint"]'), null);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue-note"]'), null);
			assert.equal(env.host.querySelector('a[href^="/courses"]'), null);
			assert.equal(env.host.querySelector('a[href^="/review"]'), null);
			assert.equal(env.host.querySelector('a[href="/"]'), null);

			await env.click("demo-lab-quiz-option-a");
			await env.click("demo-lab-quiz-submit");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue"]'), null);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue-note"]'), null);
			assert.equal(env.host.querySelector('a[href^="/courses"]'), null);
			assert.equal(env.host.querySelector('a[href^="/review"]'), null);

			// 切到二分查找并提交后同样保持零个人入口与零请求。
			await env.click("demo-lab-tab-binary-search");
			await env.click("demo-lab-quiz-option-b");
			await env.click("demo-lab-quiz-submit");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue"]'), null);
			assert.equal(env.host.querySelector('a[href^="/courses"]'), null);
			assert.equal(env.fetchCalls(), 0);
			assert.equal(env.storageWrites(), 0);
		} finally {
			await env.cleanup();
		}
	});

	it("unlocks demo-lab-continue in private mode after one submission (including wrong answer & retry), isolates across lessons, and routes created/active with fallback", async () => {
		const requests: Array<{ url: string; method?: string; body: unknown }> = [];
		const responses = [
			Response.json({ courseId: "bs-01", courseState: "created" }),
			Response.json({ courseId: "ohms/02", courseState: "active" }),
		];
		const env = await mountLabDom("http://127.0.0.1:3000/demo/lab", {
			fetchImpl: async (input, init) => {
				requests.push({
					url: String(input),
					method: init?.method,
					body: init?.body ? JSON.parse(String(init.body)) : undefined,
				});
				return responses.shift()!;
			},
		});

		try {
			await env.render(
				<DemoLab
					initialLesson="ohms-law"
					showHeader
					homeHref="/"
					coursesHref="/courses"
				/>,
			);

			// 提交前：顶部只提示一次试玩不计成绩，下方说明提交后可进入初始 12 题课程并记入错题和复习，不展示继续练习按钮，零请求。
			assert.equal(env.host.querySelector('[data-testid="demo-lab-private-notice"]')?.textContent, "试玩不计成绩，不存档");
			const preHint = env.host.querySelector('[data-testid="demo-lab-continue-hint"]');
			assert.ok(preHint);
			assert.match(preHint.textContent ?? "", /欧姆定律/);
			assert.match(preHint.textContent ?? "", /初始题库 12 题/);
			assert.match(preHint.textContent ?? "", /错题和复习/);
			assert.doesNotMatch(preHint.textContent ?? "", /试玩不计成绩|不计入个人记录|12\s*道独立新题|自有课程专练/);
			assert.equal((env.host.textContent ?? "").match(/试玩不计成绩/g)?.length, 1, "提交前同屏试玩不计成绩只出现一次");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue"]'), null);
			assert.equal(requests.length, 0);

			// 错答选项 D 提交：验证私人模式同样展示 W 功率辨析与默认收起的原生 details 完整解法，并解锁唯一主按钮，未点击前零 POST。
			await env.click("demo-lab-quiz-option-d");
			await env.click("demo-lab-quiz-submit");
			const privateWrongFeedback = env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]')!;
			assert.equal(privateWrongFeedback.getAttribute("data-result"), "incorrect");
			assert.match(privateWrongFeedback.textContent ?? "", /5\.4\s*W/);
			assert.match(privateWrongFeedback.textContent ?? "", /电功率/);
			assert.doesNotMatch(privateWrongFeedback.textContent ?? "", /5\.4\s*Ω/);
			const privateDetails = privateWrongFeedback.querySelector<HTMLDetailsElement>('[data-testid="demo-lab-quiz-explanation"]');
			assert.ok(privateDetails);
			assert.equal(privateDetails.hasAttribute("open"), false, "私人模式答错后完整解法同样默认收起");

			const ohmsContinueBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]');
			assert.ok(ohmsContinueBtn);
			assert.equal(ohmsContinueBtn.getAttribute("type"), "button");
			assert.equal(ohmsContinueBtn.getAttribute("data-variant"), "default");
			assert.match(ohmsContinueBtn.textContent ?? "", /继续练习.*欧姆定律/);
			assert.match(ohmsContinueBtn.className, /min-h-11/);
			const ohmsNote = env.host.querySelector('[data-testid="demo-lab-continue-note"]');
			assert.ok(ohmsNote);
			assert.match(ohmsNote.textContent ?? "", /错题和复习/);
			assert.match(ohmsNote.textContent ?? "", /初始题库 12 题/);
			assert.doesNotMatch(ohmsNote.textContent ?? "", /试玩不计成绩|不计入个人记录|12\s*道独立新题|自有课程专练/);
			assert.equal((env.host.textContent ?? "").match(/试玩不计成绩/g)?.length, 1, "同屏试玩不计成绩提示只出现一次");
			assert.equal(requests.length, 0, "未点击继续练习前绝不能提前 POST");

			// 点击「再试一题」：仍保留继续练习入口，但降级为 outline 不与「提交答案」竞争主操作。
			await env.click("demo-lab-quiz-retry");
			const submitVariant2 = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-quiz-submit"]')!;
			const retryContinueBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')!;
			assert.equal(submitVariant2.getAttribute("data-variant"), "default");
			assert.equal(retryContinueBtn.getAttribute("data-variant"), "outline");
			assert.equal(
				env.host.querySelectorAll('[data-testid="demo-lab-quiz"] [data-variant="default"]').length,
				1,
				"换题重试阶段只允许提交答案一个主按钮",
			);

			// 切换到未提交过的二分查找：严禁把欧姆定律的解锁状态串到二分查找。
			await env.click("demo-lab-tab-binary-search");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue"]'), null);
			assert.match(env.host.querySelector('[data-testid="demo-lab-continue-hint"]')?.textContent ?? "", /二分查找/);

			// 在二分查找提交正确选项，点击继续练习 -> POST binary-search（无试玩答案）-> created 跳转对应专练页。
			await env.click("demo-lab-quiz-option-b");
			await env.click("demo-lab-quiz-submit");
			const bsContinueBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')!;
			assert.match(bsContinueBtn.textContent ?? "", /继续练习.*二分查找/);
			await act(async () => {
				bsContinueBtn.click();
				await flushMicrotasks();
			});
			assert.deepEqual(requests[0], {
				url: "/api/huoran/learning",
				method: "POST",
				body: { action: "continue-course", pack: "binary-search" },
			});
			assert.deepEqual(env.assignedUrls, ["/review?course=bs-01"]);

			// 切回欧姆定律（仍保留已提交一次的解锁态），点击继续练习 -> POST ohms-law -> active 走编码后的专练地址。
			await env.click("demo-lab-tab-ohms-law");
			const ohmsRetryContinue = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')!;
			await act(async () => {
				ohmsRetryContinue.click();
				await flushMicrotasks();
			});
			assert.deepEqual(requests[1], {
				url: "/api/huoran/learning",
				method: "POST",
				body: { action: "continue-course", pack: "ohms-law" },
			});
			assert.deepEqual(env.assignedUrls, ["/review?course=bs-01", "/review?course=ohms%2F02"]);
			assert.equal(env.storageWrites(), 0);
			assert.doesNotMatch(env.host.textContent ?? "", /已掌握|已独立掌握/);
		} finally {
			await env.cleanup();
		}
	});

	it("handles archived course without auto-restore, isolates archived banner across lessons, and preserves single primary action", async () => {
		const requests: unknown[] = [];
		const navigated: string[] = [];
		const env = await mountLabDom("http://127.0.0.1:3000/demo/lab", {
			fetchImpl: async (_input, init) => {
				requests.push(init?.body ? JSON.parse(String(init.body)) : undefined);
				return Response.json({ courseId: "ohms/arch-9", courseState: "archived" });
			},
		});

		try {
			await env.render(
				<DemoLab
					initialLesson="ohms-law"
					showHeader
					homeHref="/"
					coursesHref="/courses"
					onNavigate={(href) => navigated.push(href)}
				/>,
			);

			await env.click("demo-lab-quiz-option-a");
			await env.click("demo-lab-quiz-submit");
			await act(async () => {
				env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')?.click();
				await flushMicrotasks();
			});

			assert.equal(requests.length, 1, "归档态绝不得自动补发恢复请求");
			assert.equal(navigated.length, 0, "归档态绝不得自动跳转到 /review");

			const archivedBox = env.host.querySelector('[data-testid="demo-lab-continue-archived"]')!;
			assert.ok(archivedBox);
			assert.match(archivedBox.textContent ?? "", /欧姆定律.*已归档/);
			assert.match(archivedBox.textContent ?? "", /不会自动恢复/);
			assert.doesNotMatch(archivedBox.textContent ?? "", /自有.*已归档|试玩答案/);
			assert.match(archivedBox.className, /flex-col/);
			assert.match(archivedBox.className, /sm:flex-row/);

			const detailLink = env.host.querySelector<HTMLAnchorElement>('[data-testid="demo-lab-continue-detail-link"]')!;
			assert.ok(detailLink);
			assert.equal(detailLink.getAttribute("href"), "/courses?id=ohms%2Farch-9");
			assert.equal(detailLink.getAttribute("data-variant"), "default");
			assert.match(detailLink.textContent ?? "", /去课程详情恢复/);
			assert.match(detailLink.className, /min-h-11/);

			// 已归档时必须移除无效的「继续练习」按钮与重复说明，只保留「去课程详情恢复」作为唯一课程行动。
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue"]'), null, "已归档态不得残留无效的继续练习按钮");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue-note"]'), null, "已归档态不得重复渲染常规继续说明");
			assert.doesNotMatch(env.host.querySelector('[data-testid="demo-lab-quiz"]')?.textContent ?? "", /继续练习「/, "已归档态不得残留继续练习文案");
			assert.equal(
				env.host.querySelectorAll('[data-testid="demo-lab-quiz"] [data-variant="default"]').length,
				1,
			);

			// 反例：已归档时点击「再试一题」，归档提示清空且第 2 题选错 D 仍展示 4.0 W 功率辨析与默认收起的完整解法。
			await env.click("demo-lab-quiz-retry");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue-archived"]'), null);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue"]')?.getAttribute("data-variant"), "outline");
			await env.click("demo-lab-quiz-option-d");
			await env.click("demo-lab-quiz-submit");
			const retryWrongFeedback = env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]')!;
			assert.match(retryWrongFeedback.textContent ?? "", /4\.0\s*W/);
			assert.doesNotMatch(retryWrongFeedback.textContent ?? "", /4\.0\s*Ω/);
			assert.equal(
				retryWrongFeedback.querySelector('[data-testid="demo-lab-quiz-explanation"]')?.hasAttribute("open"),
				false,
			);

			// 再次触发归档后切到另一课：归档提示立即消失，绝不串到二分查找。
			await act(async () => {
				env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')?.click();
				await flushMicrotasks();
			});
			assert.ok(env.host.querySelector('[data-testid="demo-lab-continue-archived"]'));
			await env.click("demo-lab-tab-binary-search");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue-archived"]'), null);
			assert.equal(env.storageWrites(), 0);
		} finally {
			await env.cleanup();
		}
	});

	it("shows actionable error with retry on network/HTTP/malformed failures and recovers cleanly on retry", async () => {
		const navigated: string[] = [];
		let attempt = 0;
		const env = await mountLabDom("http://127.0.0.1:3000/demo/lab?lesson=binary-search", {
			fetchImpl: async () => {
				attempt += 1;
				if (attempt === 1) throw new Error("offline");
				if (attempt === 2) return Response.json({ error: "本地课程库正忙" }, { status: 503 });
				if (attempt === 3) return Response.json({ courseState: "active" }); // 缺失 courseId 反例
				return Response.json({ courseId: "bs-recovered", courseState: "active" });
			},
		});

		try {
			await env.render(
				<DemoLab
					initialLesson="binary-search"
					showHeader
					homeHref="/"
					coursesHref="/courses"
					onNavigate={(href) => navigated.push(href)}
				/>,
			);

			await env.click("demo-lab-quiz-option-a"); // 错答提交同样支持继续练习与失败重试
			await env.click("demo-lab-quiz-submit");

			// 1. 网络失败：失败态只保留错误框内唯一重试按钮（复用 demo-lab-continue testid），无上方重复按钮、无重复说明。
			await act(async () => {
				env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')?.click();
				await flushMicrotasks();
			});
			const errorBox = env.host.querySelector('[data-testid="demo-lab-continue-error"]')!;
			assert.ok(errorBox);
			assert.equal(errorBox.getAttribute("role"), "alert");
			assert.match(errorBox.textContent ?? "", /网络连接失败.*二分查找/);
			assert.match(errorBox.className, /flex-col/);
			assert.match(errorBox.className, /sm:flex-row/);
			const retryButtons = env.host.querySelectorAll<HTMLButtonElement>('[data-testid="demo-lab-continue"]');
			assert.equal(retryButtons.length, 1, "失败态全页只允许一个重试/继续按钮");
			const retryBtn = retryButtons[0]!;
			assert.ok(errorBox.contains(retryBtn), "唯一 demo-lab-continue 重试按钮必须位于错误反馈区");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue-retry"]'), null, "不得同时存在第二套重试按钮");
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue-note"]'), null, "失败态不得重复渲染常规继续说明");
			assert.equal(retryBtn.getAttribute("type"), "button");
			assert.equal(retryBtn.getAttribute("data-variant"), "default");
			assert.match(retryBtn.textContent ?? "", /重试/);
			assert.match(retryBtn.className, /min-h-11/);
			assert.equal(
				env.host.querySelectorAll('[data-testid="demo-lab-quiz"] [data-variant="default"]').length,
				1,
			);
			assert.equal(navigated.length, 0);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-quiz-feedback"]')?.getAttribute("data-result"), "incorrect");

			// 2. 服务端 503（同时验证同一 tick 连点失败区重试按钮只发一次请求）
			await act(async () => {
				retryBtn.click();
				retryBtn.click();
				await flushMicrotasks();
			});
			assert.equal(attempt, 2, "失败区重试按钮同一 tick 连点不得发出重复 POST");
			assert.match(env.host.querySelector('[data-testid="demo-lab-continue-error"]')?.textContent ?? "", /本地课程库正忙/);
			assert.equal(env.host.querySelectorAll('[data-testid="demo-lab-continue"]').length, 1);
			assert.equal(navigated.length, 0);

			// 3. 残缺 200 回包
			await act(async () => {
				env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')?.click();
				await flushMicrotasks();
			});
			assert.match(env.host.querySelector('[data-testid="demo-lab-continue-error"]')?.textContent ?? "", /二分查找.*不完整/);
			assert.equal(env.host.querySelectorAll('[data-testid="demo-lab-continue"]').length, 1);
			assert.equal(navigated.length, 0);

			// 4. 重试成功 -> 跳转并清空错误提示
			await act(async () => {
				env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')?.click();
				await flushMicrotasks();
			});
			assert.deepEqual(navigated, ["/review?course=bs-recovered"]);
			assert.equal(env.host.querySelector('[data-testid="demo-lab-continue-error"]'), null);
		} finally {
			await env.cleanup();
		}
	});

	it("blocks double-click, aborts in-flight requests on lesson switch/popstate/unmount, and drops late slow responses to prevent cross-lesson jumps", async () => {
		const navigated: string[] = [];
		const pending: Array<{
			pack: string;
			signal?: AbortSignal | null;
			resolve: (response: Response) => void;
		}> = [];

		const env = await mountLabDom("http://127.0.0.1:3000/demo/lab?lesson=ohms-law", {
			fetchImpl: (_input, init) => {
				const body = init?.body ? (JSON.parse(String(init.body)) as { pack: string }) : { pack: "" };
				return new Promise<Response>((resolve) => {
					pending.push({ pack: body.pack, signal: init?.signal ?? null, resolve });
				});
			},
		});

		let cleanedUp = false;
		const cleanupOnce = async () => {
			if (cleanedUp) return;
			cleanedUp = true;
			await env.cleanup();
		};

		try {
			await env.render(
				<DemoLab
					initialLesson="ohms-law"
					showHeader
					homeHref="/"
					coursesHref="/courses"
					onNavigate={(href) => navigated.push(href)}
				/>,
			);

			await env.click("demo-lab-quiz-option-a");
			await env.click("demo-lab-quiz-submit");

			// 1. 防双击：同一 tick 连点两次只发出 1 次 POST，按钮进入禁用加载态。
			const ohmsBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')!;
			await act(async () => {
				ohmsBtn.click();
				ohmsBtn.click();
			});
			assert.equal(pending.length, 1, "同一 tick 连点不得发出第二次 POST");
			assert.equal(pending[0]?.pack, "ohms-law");
			assert.equal(ohmsBtn.disabled, true);
			assert.match(ohmsBtn.textContent ?? "", /正在打开「欧姆定律」课程/);
			assert.equal(pending[0]?.signal?.aborted, false);

			// 2. 在途期间切到二分查找：立刻中止旧请求；即使旧慢回包忽略 abort 迟到返回，也绝不串课跳转。
			await env.click("demo-lab-tab-binary-search");
			assert.equal(pending[0]?.signal?.aborted, true, "切课必须中止旧短课的在途请求");
			pending[0]?.resolve(Response.json({ courseId: "ohms-late-after-switch", courseState: "active" }));
			await act(async () => {
				await flushMicrotasks();
			});
			assert.equal(navigated.length, 0, "切课后旧课慢回包绝不得触发跳转");

			// 3. 在二分查找提交并发起 POST，随后触发浏览器后退（popstate 回到欧姆定律）：必须中止并丢弃慢回包。
			await env.click("demo-lab-quiz-option-b");
			await env.click("demo-lab-quiz-submit");
			const bsBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')!;
			assert.equal(bsBtn.disabled, false, "切课后新短课继续按钮不得被旧在途锁卡死");
			await act(async () => {
				bsBtn.click();
			});
			assert.equal(pending.length, 2);
			assert.equal(pending[1]?.pack, "binary-search");
			assert.equal(pending[1]?.signal?.aborted, false);

			await env.triggerPopState("http://127.0.0.1:3000/demo/lab?lesson=ohms-law");
			assert.equal(pending[1]?.signal?.aborted, true, "浏览器后退必须中止在途请求");
			pending[1]?.resolve(Response.json({ courseId: "bs-late-after-popstate", courseState: "active" }));
			await act(async () => {
				await flushMicrotasks();
			});
			assert.equal(navigated.length, 0, "后退后旧课慢回包绝不得触发跳转");

			// 4. 回到欧姆定律发起请求，切走又切回欧姆定律后让旧请求迟到返回：请求序号过期，同样不得误跳。
			const ohmsAgainBtn = env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')!;
			await act(async () => {
				ohmsAgainBtn.click();
			});
			assert.equal(pending.length, 3);
			await env.click("demo-lab-tab-binary-search");
			await env.click("demo-lab-tab-ohms-law");
			assert.equal(pending[2]?.signal?.aborted, true);
			pending[2]?.resolve(Response.json({ courseId: "ohms-late-roundtrip", courseState: "active" }));
			await act(async () => {
				await flushMicrotasks();
			});
			assert.equal(navigated.length, 0, "来回切课后旧序号慢回包绝不得触发跳转");

			// 5. 卸载取消：发起新请求后卸载组件，必须 abort 且迟到回包不触发跳转。
			await act(async () => {
				env.host.querySelector<HTMLButtonElement>('[data-testid="demo-lab-continue"]')?.click();
			});
			assert.equal(pending.length, 4);
			assert.equal(pending[3]?.signal?.aborted, false);

			// 顺带核对窄屏触控与按钮原生语义约束。
			for (const btn of env.host.querySelectorAll<HTMLButtonElement>("button")) {
				assert.equal(btn.getAttribute("type"), "button");
				assert.match(btn.className, /min-h-11/, `私人短课按钮 ${btn.textContent} 应满足 44px 触控高度`);
			}
			assert.match(env.host.querySelector('[data-testid="demo-lab"]')?.className ?? "", /overflow-x-hidden/);

			await cleanupOnce();
			assert.equal(pending[3]?.signal?.aborted, true, "卸载时必须中止在途请求");
			pending[3]?.resolve(Response.json({ courseId: "ohms-late-after-unmount", courseState: "active" }));
			await flushMicrotasks();
			assert.equal(navigated.length, 0, "卸载后迟到回包绝不得触发跳转");
		} finally {
			await cleanupOnce();
		}
	});
});
