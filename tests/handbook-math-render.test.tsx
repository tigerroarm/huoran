import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { HandbookReader } from "../components/huoran/handbook-reader.tsx";
import type { HandbookRecord } from "../src/core/index.ts";

const RAW = String.raw;

interface MountedDom {
	rootEl: HTMLElement;
	render: (node: React.ReactNode) => Promise<void>;
	cleanup: () => Promise<void>;
}

const mounted: MountedDom[] = [];

async function mountInDom(options: { fetchImpl?: typeof fetch } = {}): Promise<MountedDom> {
	const dom = parseHTML("<!doctype html><html><body><div id='root'></div></body></html>");
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const win = dom.window as unknown as Record<string, unknown>;
	Object.defineProperty(win, "location", {
		configurable: true,
		value: { pathname: "/handbooks/hb_math_1", href: "http://localhost:3000/handbooks/hb_math_1" },
	});
	const globals: Record<string, unknown> = {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		MouseEvent: dom.window.MouseEvent,
		navigator: { maxTouchPoints: 0, userAgent: "fixture" },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: options.fetchImpl ?? (async () => Response.json({ viewed: true })),
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const rootEl = dom.document.getElementById("root")!;
	const root = createRoot(rootEl);
	let cleaned = false;
	const cleanup = async () => {
		if (cleaned) return;
		cleaned = true;
		await act(async () => root.unmount());
		for (const [key, descriptor] of saved) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
	const result: MountedDom = {
		rootEl,
		render: async (node) => {
			await act(async () => root.render(node));
		},
		cleanup,
	};
	mounted.push(result);
	return result;
}

afterEach(async () => {
	while (mounted.length > 0) await mounted.pop()!.cleanup();
});

async function click(el: HTMLElement): Promise<void> {
	await act(async () => {
		el.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function mathHandbook(): HandbookRecord {
	const chapter = {
		id: "ch_math_1",
		index: 0,
		title: RAW`二次方程 $ax^2+bx+c=0$`,
		goal: RAW`会把方程化为 $a\ne0$ 的标准形式`,
		blocks: [
			{
				id: "blk_section_math",
				type: "section" as const,
				title: RAW`核心：$ax^2+bx+c=0$`,
				body: "普通正文仍然按原样显示。",
				items: [
					RAW`先确认 $a\ne0$`,
					"再计算判别式",
					RAW`配方得到 $(x+\frac{b}{2a})^2$`,
				],
			},
			{
				id: "blk_callout_math",
				type: "callout" as const,
				title: RAW`注意 $a\ne0$`,
				body: "调用提示正文。",
				tone: "warning" as const,
			},
			{
				id: "blk_quiz_math",
				type: "quiz" as const,
				question: RAW`方程 $4x^2=3-2x$ 的解是什么？`,
				options: [
					{ label: "A", text: RAW`$x=\frac{-1\pm\sqrt{13}}{4}$` },
					{ label: "B", text: RAW`$x=2$` },
					{ label: "C", text: "无实数解" },
				],
				answer: RAW`$x=\frac{-1\pm\sqrt{13}}{4}$`,
				explanation: RAW`移项得 $4x^2+2x-3=0$，所以 $x=\frac{-1\pm\sqrt{13}}{4}$。`,
			},
			{
				id: "blk_cards_math",
				type: "flashcards" as const,
				title: RAW`记忆卡 $x^2$`,
				cards: [
					{
						front: RAW`判别式 $\Delta=b^2-4ac$ 决定什么？`,
						back: RAW`决定 $ax^2+bx+c=0$ 的实根个数。`,
					},
				],
			},
			{
				id: "blk_figure_math",
				type: "figure" as const,
				title: RAW`解题流程 $x^2$`,
				items: [RAW`先看 $a\ne0$`, RAW`再算 $b^2-4ac$`, "代入求根公式"],
				body: "流程图说明。",
			},
		],
		updatedAt: "2026-12-27T00:00:00.000Z",
		generatedBy: "model" as const,
	};
	return {
		version: 1,
		id: "hb_math_1",
		title: "二次方程讲义",
		topic: "二次方程",
		status: "ready",
		outline: [{ title: chapter.title, goal: chapter.goal }],
		chapters: [chapter],
		createdAt: "2026-12-27T00:00:00.000Z",
		updatedAt: "2026-12-27T00:00:00.000Z",
	};
}

function katexTex(root: ParentNode): string[] {
	return [...root.querySelectorAll(".katex[data-tex]")].map((node) => node.getAttribute("data-tex") ?? "");
}

function assertNoRawMath(root: ParentNode, label: string): void {
	const text = root.textContent ?? "";
	assert.equal(text.includes("$"), false, `${label} 仍包含原始 $...$ 源码：${text.slice(0, 300)}`);
}

describe("HandbookReader math rendering", () => {
	it("renders generated section items, quiz fields, cards and figure items through KaTeX", async () => {
		const dom = await mountInDom();
		await dom.render(<HandbookReader initial={mathHandbook()} />);

		const root = dom.rootEl;
		assert.ok(root.querySelectorAll(".katex").length > 0, "应渲染 KaTeX 节点");
		assert.equal(root.querySelector(".katex-error"), null, "不应出现 KaTeX 错误");
		assertNoRawMath(root, "整本讲义");

		const tex = katexTex(root);
		for (const expected of [
			"ax^2+bx+c=0",
			"a\\ne0",
			"4x^2=3-2x",
			"x=\\frac{-1\\pm\\sqrt{13}}{4}",
			"\\Delta=b^2-4ac",
			"b^2-4ac",
		]) {
			assert.ok(tex.includes(expected), `缺少公式 ${expected}，实际：${tex.join(" | ")}`);
		}

		const section = root.querySelector("section section")!;
		const items = [...section.querySelectorAll("ul > li")];
		assert.equal(items.length, 3);
		assert.ok(items[0]!.querySelector(".katex"), "section item 应渲染公式");
		assert.match(items[1]!.textContent ?? "", /再计算判别式/);
		assert.equal(items[1]!.querySelector(".katex"), null, "无公式条目不应被改写");
		assert.ok(items[2]!.querySelector(".katex"), "section item 公式应渲染");
		assert.ok(section.querySelector('[role="heading"][aria-level="3"] .katex'), "小节标题应渲染公式");
		assertNoRawMath(section, "section 区块");

		const callout = root.querySelector('aside[data-print-content="true"]')!;
		assert.ok(callout.querySelector(".katex"), "callout 标题应渲染公式");
		assertNoRawMath(callout, "callout 区块");

		const quiz = root.querySelector('[data-testid="handbook-quiz-block"]')!;
		assert.ok(quiz.querySelector(".katex"), "检查题题干应渲染公式");
		const optionButtons = [...quiz.querySelectorAll('[role="group"][aria-label="检查题选项"] button')] as HTMLButtonElement[];
		assert.equal(optionButtons.length, 3);
		for (const button of optionButtons) {
			assert.equal(button.getAttribute("type"), "button");
			assert.ok(button.querySelector(".katex") || /无实数解/.test(button.textContent ?? ""));
		}
		assert.equal(optionButtons[2]!.querySelector(".katex"), null);
		await click(optionButtons[1]!);
		assert.equal(optionButtons[1]!.getAttribute("aria-pressed"), "true");
		assert.equal(optionButtons[0]!.getAttribute("aria-pressed"), "false");
		assertNoRawMath(quiz, "检查题题干与选项");

		await click([...quiz.querySelectorAll("button")].find((button) => /先看解析/.test(button.textContent ?? ""))!);
		const explanation = root.querySelector('[data-testid="quiz-explanation-panel"]');
		assert.ok(explanation, "应展开参考答案与解析");
		assert.ok(katexTex(explanation!).some((value) => value.includes("4x^2+2x-3=0")), "解析应渲染公式");
		assert.ok(katexTex(explanation!).some((value) => value.includes("\\frac{-1\\pm\\sqrt{13}}{4}")), "参考答案应渲染公式");
		assertNoRawMath(explanation!, "参考答案与解析");

		const figure = root.querySelector("figure")!;
		assert.equal(figure.querySelectorAll("ol > li").length, 3);
		assert.ok([...figure.querySelectorAll("ol > li")].some((item) => item.querySelector(".katex")));
		assert.match(figure.textContent ?? "", /代入求根公式/);
		assertNoRawMath(figure, "figure 区块");

		const flip = [...root.querySelectorAll("button")].find((button) => /正面 · 提示/.test(button.textContent ?? ""));
		assert.ok(flip, "应找到记忆卡翻面按钮");
		assert.ok(flip!.querySelector(".katex"), "记忆卡正面应渲染公式");
		assertNoRawMath(flip!, "记忆卡正面");
		await click(flip!);
		const flipped = [...root.querySelectorAll("button")].find((button) => /背面 · 答案/.test(button.textContent ?? ""));
		assert.ok(flipped, "翻面后应显示背面");
		assert.ok(flipped!.querySelector(".katex"), "记忆卡背面应渲染公式");
		assert.ok(katexTex(flipped!).includes("ax^2+bx+c=0"));
		assertNoRawMath(flipped!, "记忆卡背面");
	});

	it("uses PlainMathText in TOC links, quiz options and clickable flashcards without nested div/a while keeping Markdown body", async () => {
		const handbook = mathHandbook();
		const chapter = handbook.chapters[0]!;
		chapter.title = RAW`目录 [外链](https://example.com) 与 $x^2$ 与 $5 and $10`;
		handbook.outline = [{ title: chapter.title, goal: chapter.goal }];
		chapter.blocks = [
			{
				id: "blk_section_md",
				type: "section",
				title: "普通讲义段落",
				body: "普通段落保留 **加粗**、[文档](https://example.com/doc) 与 $a^2+b^2=c^2$。",
			},
			{
				id: "blk_quiz_safe",
				type: "quiz",
				question: RAW`选择包含 $x^2$ 的项`,
				options: [
					{ label: "A", text: RAW`[链接](https://example.com/a^2) 与 $x^2$ 与 $5 and $10` },
					{ label: "B", text: "<b>不是标签</b> 且 mask^1" },
				],
				answer: "A",
				explanation: "解析保留 **加粗** 与 $x^2$。",
			},
			{
				id: "blk_cards_safe",
				type: "flashcards",
				title: "记忆卡",
				cards: [
					{
						front: RAW`正面 [链接](https://example.com) 与 $x^2$ 与 $5 and $10`,
						back: RAW`背面 <b>原文</b> 与 (3x^2+1)^4`,
					},
				],
			},
		];

		const dom = await mountInDom();
		await dom.render(<HandbookReader initial={handbook} />);
		const root = dom.rootEl;

		const tocLink = root.querySelector<HTMLAnchorElement>('aside a[href="#chapter-0"]');
		assert.ok(tocLink, "应渲染目录链接");
		assert.equal(tocLink.querySelector("div, p, pre, a, button"), null, "目录链接内不得嵌套块级元素或链接");
		assert.ok(tocLink.querySelector(".katex[data-tex]"), "目录链接公式应渲染 KaTeX");
		assert.ok(tocLink.querySelector(".katex-mathml math"), "目录链接公式应包含可访问 MathML");
		assert.ok((tocLink.textContent ?? "").includes("[外链](https://example.com)"));
		assert.ok((tocLink.textContent ?? "").includes("$5 and $10"));

		const quiz = root.querySelector('[data-testid="handbook-quiz-block"]')!;
		const optionButtons = [...quiz.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="检查题选项"] button')];
		assert.equal(optionButtons.length, 2);
		for (const button of optionButtons) {
			assert.equal(button.querySelector("div, p, pre, a, button, b"), null, "讲义选项按钮内不得嵌套块级元素、链接或 HTML");
		}
		assert.ok(optionButtons[0]!.querySelector(".katex[data-tex]")?.getAttribute("data-tex") === "x^2");
		assert.ok(optionButtons[0]!.querySelector(".katex-mathml math"), "讲义选项公式应可访问");
		assert.ok((optionButtons[0]!.textContent ?? "").includes("[链接](https://example.com/a^2)"));
		assert.ok((optionButtons[0]!.textContent ?? "").includes("$5 and $10"));
		assert.ok((optionButtons[1]!.textContent ?? "").includes("<b>不是标签</b> 且 mask^1"));

		const flip = [...root.querySelectorAll("button")].find((button) => /正面 · 提示/.test(button.textContent ?? ""));
		assert.ok(flip, "应找到可点击记忆卡按钮");
		assert.equal(flip!.querySelector("div, p, pre, a, button"), null, "可点击记忆卡按钮内不得嵌套 div 或链接");
		assert.ok(flip!.querySelector(".katex[data-tex]")?.getAttribute("data-tex") === "x^2");
		assert.ok(flip!.querySelector(".katex-mathml math"), "记忆卡公式应可访问");
		assert.ok((flip!.textContent ?? "").includes("[链接](https://example.com)"));
		assert.ok((flip!.textContent ?? "").includes("$5 and $10"));

		await click(flip!);
		const flipped = [...root.querySelectorAll("button")].find((button) => /背面 · 答案/.test(button.textContent ?? ""));
		assert.ok(flipped);
		assert.equal(flipped!.querySelector("div, p, pre, a, button, b"), null, "记忆卡背面按钮内不得嵌套 div/a/html");
		assert.ok((flipped!.textContent ?? "").includes("<b>原文</b> 与 (3x²+1)⁴"));

		const proseSection = root.querySelector("section section")!;
		assert.ok(proseSection.querySelector("strong"), "普通讲义段落仍应按 Markdown 渲染加粗");
		assert.ok(proseSection.querySelector('a[href="https://example.com/doc"]'), "普通讲义段落仍应按 Markdown 渲染链接");
		assert.ok(proseSection.querySelector(".katex[data-tex]"), "普通讲义段落仍应渲染公式");
	});
});
