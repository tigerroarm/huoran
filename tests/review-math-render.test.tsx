import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type {
	GradedAttempt,
	LearningExam,
	LearningSnapshot,
	LearningTopic,
	PracticeQuestion,
} from "../src/core/index.ts";
import {
	convertPlainMathSuperscripts,
	readPlainMathSpans,
} from "../src/core/plain-math.ts";
import { buildMistakeViewItems } from "../components/huoran/mistake-model.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(dom.document, { oninput: null });
let focusedElement: Element | undefined;
dom.window.HTMLElement.prototype.focus = function () {
	if ("disabled" in this && (this as { disabled?: boolean }).disabled) return;
	focusedElement = this;
};
Object.defineProperty(dom.document, "activeElement", {
	configurable: true,
	get: () => {
		if (focusedElement && focusedElement.isConnected) return focusedElement;
		return dom.document.body;
	},
});
Object.assign(globalThis, {
	window: dom.window,
	self: dom.window,
	document: dom.document,
	Node: dom.window.Node,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLButtonElement: dom.window.HTMLButtonElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLSelectElement: dom.window.HTMLSelectElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	SVGElement: dom.window.SVGElement,
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { PlainMathText } = await import("../components/plain-math-text.tsx");
const { ReviewPracticeCard } = await import("../components/huoran/review-practice-card.tsx");
const { MistakeCard } = await import("../components/huoran/mistake-card.tsx");
const { ReviewExam } = await import("../components/huoran/review-exam.tsx");
const { CoursePracticeManager } = await import("../components/huoran/course-practice-manager.tsx");

function wait(ms = 20) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function mount(element: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(element);
	});
	await act(async () => {
		await wait();
	});
}

async function click(selector: string) {
	const el = document.querySelector<HTMLElement>(selector);
	assert.ok(el, `期望找到可点击元素: ${selector}`);
	await act(async () => {
		el.click();
		await wait();
	});
}

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	host?.remove();
	root = undefined;
	host = undefined;
	focusedElement = undefined;
});

function requestUrlOf(input: RequestInfo | URL): string {
	return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

function parseBody(init?: RequestInit): Record<string, unknown> | null {
	if (!init?.body) return null;
	try {
		return JSON.parse(String(init.body)) as Record<string, unknown>;
	} catch {
		return null;
	}
}

function mathQuestion(): PracticeQuestion {
	return {
		id: "q-math",
		topicId: "t-math",
		prompt: "函数 $y=(3x^2+1)^4$ 的导数；历史写法 (3x^2+1)^4 的导数",
		options: [
			"$24x(3x^2+1)^3$",
			"24x(3x^2+1)^3",
			"$8x(3x^2+1)^3$",
			"12x^2(3x^2+1)^3",
		],
		source: "course",
		hasHint: true,
	};
}

function mathAttempt(overrides: Partial<GradedAttempt> = {}): GradedAttempt {
	return {
		id: "att-math",
		at: 1_700_000_000_000,
		questionId: "q-math",
		topicId: "t-math",
		choice: 1,
		answer: 0,
		correct: false,
		assistance: "none",
		kind: "practice",
		reasoning: "我先求外层导数",
		error: "漏乘内层导数 $2x$ 与历史 (3x^2+1)^3",
		explanation: "由 $x^2$ 得 $2x$，正确写法 24x(3x^2+1)^3 与 $24x(3x^2+1)^3$",
		errorPattern: "漏乘内层导数 $x^2$ 与历史 (3x^2+1)^3",
		...overrides,
	};
}

function mathTopic(): LearningTopic {
	return {
		id: "t-math",
		courseId: "c1",
		title: "导数",
		stage: "guided",
		attempts: 1,
		independentCorrect: 0,
		activeErrors: 1,
		reason: "复合函数求导",
		prerequisites: [],
	};
}

function mathSnapshot(question: PracticeQuestion, mistakeAttempt?: GradedAttempt): LearningSnapshot {
	const topic = mathTopic();
	return {
		courses: [{ id: "c1", title: "高等数学", goal: "期末复习", minutes: 10, createdAt: 1 }],
		topics: [topic],
		questions: [question],
		mistakes: mistakeAttempt ? [{ question, attempt: mistakeAttempt, history: [mistakeAttempt] }] : [],
		plan: [],
		minutes: 10,
		date: "2026-12-27",
		stats: {
			masteredToday: 0,
			masteredWeek: 0,
			correctedToday: 0,
			due: 0,
			openErrors: mistakeAttempt ? 1 : 0,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

/** Collect rendered text excluding KaTeX's `<annotation>` TeX metadata. */
function renderedTextWithoutAnnotations(el: Element): string {
	let out = "";
	const walk = (node: Node) => {
		if (node.nodeType === 3) {
			out += node.nodeValue ?? "";
			return;
		}
		if (node.nodeType !== 1) return;
		const element = node as Element;
		if (element.tagName.toLowerCase() === "annotation") return;
		for (const child of Array.from(element.childNodes)) walk(child);
	};
	walk(el);
	return out;
}

/** Collect accessible text (excluding `aria-hidden="true"` and `<annotation>`). */
function accessibleTextOf(el: Element): string {
	let out = "";
	const walk = (node: Node) => {
		if (node.nodeType === 3) {
			out += node.nodeValue ?? "";
			return;
		}
		if (node.nodeType !== 1) return;
		const element = node as Element;
		if (element.getAttribute("aria-hidden") === "true") return;
		if (element.tagName.toLowerCase() === "annotation") return;
		for (const child of Array.from(element.childNodes)) walk(child);
	};
	walk(el);
	return out;
}

function assertRenderedMath(el: Element, label: string): void {
	const formulas = [...el.querySelectorAll(".katex")];
	assert.ok(formulas.length > 0, `${label}应渲染 KaTeX`);
	assert.equal(el.querySelector(".katex-error"), null, `${label}不应出现 KaTeX 错误`);
	for (const formula of formulas) {
		assert.ok(formula.getAttribute("data-tex"), `${label}公式应保留 data-tex`);
		const mathml = formula.querySelector(".katex-mathml math");
		assert.ok(mathml, `${label}公式应包含可访问 MathML`);
		assert.equal(mathml.closest('[aria-hidden="true"]'), null, `${label}MathML 不得被 aria-hidden 隐藏`);
	}
	const text = renderedTextWithoutAnnotations(el);
	assert.equal(text.includes("$"), false, `${label}不得残留原始 $ 定界符：${text.slice(0, 240)}`);
	assert.equal(text.includes("^"), false, `${label}不得残留裸 ^ 上标：${text.slice(0, 240)}`);
}

describe("convertPlainMathSuperscripts", () => {
	it("converts historical plain superscripts to Unicode without touching math or code", () => {
		assert.equal(
			convertPlainMathSuperscripts("函数 y = (3x^2+1)^4 的导数是（ ）"),
			"函数 y = (3x²+1)⁴ 的导数是（ ）",
		);
		assert.equal(convertPlainMathSuperscripts("24x(3x^2+1)^3"), "24x(3x²+1)³");
		assert.equal(convertPlainMathSuperscripts("x^{-1} 与 x^{n+1} 与 x^-1 与 x^10"), "x⁻¹ 与 xⁿ⁺¹ 与 x⁻¹ 与 x¹⁰");

		const source = String.raw`保留 $x^2$ 与 $$x^3$$ 与 \(y^2\) 与 ` + "`x^2`" + "\n\n```text\nx^3\n```\n\n历史 x^4";
		const out = convertPlainMathSuperscripts(source);
		assert.ok(out.startsWith(String.raw`保留 $x^2$ 与 $$x^3$$ 与 \(y^2\) 与 ` + "`x^2`"));
		assert.ok(out.includes("```text\nx^3\n```"));
		assert.ok(out.endsWith("历史 x⁴"));
		assert.equal(convertPlainMathSuperscripts("a * b / c，2/3，a ^ b，x^2y"), "a * b / c，2/3，a ^ b，x^2y");
		assert.equal(
			convertPlainMathSuperscripts("https://example.com/a^2 与 https://example.com/x^2"),
			"https://example.com/a^2 与 https://example.com/x^2",
		);
		assert.equal(convertPlainMathSuperscripts("2*3*4 与 a*b+c*d 与 x_1"), "2*3*4 与 a*b+c*d 与 x_1");
		assert.equal(
			convertPlainMathSuperscripts("[x](https://example.com/a_(b)^2)"),
			"[x](https://example.com/a_(b)^2)",
		);
		assert.equal(
			convertPlainMathSuperscripts("[x](https://example.com/a_(b)^2) 与 y^2"),
			"[x](https://example.com/a_(b)^2) 与 y²",
		);
		assert.equal(convertPlainMathSuperscripts("[ref]: /docs/x^2"), "[ref]: /docs/x^2");
		assert.equal(convertPlainMathSuperscripts("<mailto:a^2@b.com>"), "<mailto:a^2@b.com>");
		assert.equal(
			convertPlainMathSuperscripts('<span title="x^2">a^2</span>'),
			'<span title="x^2">a²</span>',
		);
		assert.equal(convertPlainMathSuperscripts("<b>不是标签</b>"), "<b>不是标签</b>");
		assert.equal(
			convertPlainMathSuperscripts("x^2\n[ref]: /docs/x^3\n<mailto:a^4@b.com>"),
			"x²\n[ref]: /docs/x^3\n<mailto:a^4@b.com>",
		);
		assert.equal(convertPlainMathSuperscripts("12x^2(3x^2+1)^3"), "12x²(3x²+1)³");
		assert.equal(convertPlainMathSuperscripts("sin^2(x) + cos^2(x) = 1"), "sin²(x) + cos²(x) = 1");
		assert.equal(convertPlainMathSuperscripts("f(x)^2 + (-1)^n + 2^n + [x+1]^2"), "f(x)² + (-1)ⁿ + 2ⁿ + [x+1]²");
	});

	it("preserves Python/JavaScript bitwise XOR expressions outside bare x^2", () => {
		const untouched = [
			"mask^1",
			"flag^1",
			"bits^0",
			"num^2",
			"res^i",
			"state^n",
			"bit_mask^1",
			"_x^1",
			"x_1^2",
			"x1^2",
			"a0^1",
			"obj.x^1",
			"this.x^2",
			"Math.sin(x)^2",
			"0xff^1",
			"0x10^2",
			"0b101^1",
			"0o77^1",
			"arr[i]^1",
			"nums[0]^1",
			"dp[i][j]^1",
			"fn()^1",
			"len(s)^1",
			"int(a)^1",
			"Math.floor(x)^1",
			"(a & b)^1",
			"(a | b)^1",
			"(x >> 1)^1",
			"(x << 2)^1",
			"(~x)^1",
			"(a ^ b)^1",
			"(a % 2)^1",
			"(a == b)^1",
			"(a ** 2)^1",
			"(a // 2)^1",
			"a^b^1",
			"1^0^1",
			"x^1^2",
			"a ^ b^1",
			"x^1 ^ y",
			"x^1 & 1",
			"1 & x^1",
			"x^1 | 2",
			"x^1 >> 1",
			"x^1 << 1",
			"~x^1",
			"x^1 == 0",
			"x^1 != 0",
			"x^1 === 1",
			"a^=1",
			"return x^1",
			"x => x^1",
			"print(x^1)",
			"console.log(x^1)",
			"x^1.5",
		];
		for (const sample of untouched) {
			assert.equal(convertPlainMathSuperscripts(sample), sample, `代码异或表达式不得被改写：${sample}`);
		}
	});

	it("keeps currency dollar pairs as prose and scans pathological inputs in linear time", () => {
		for (const currency of [
			"$5 and $10",
			"$5-$10",
			"$5~$10",
			"$5/$10",
			"$5,$10",
			"$5 to $10",
			"$5.50 and $10.00",
			"价格在 $5~$10 之间",
			"$5（含税）与$10（不含税）",
			"$PATH and $HOME",
			"${a} and ${b}",
		]) {
			const spans = readPlainMathSpans(currency);
			assert.equal(spans.length, 1, `金额/变量不应误判为公式：${currency}`);
			assert.equal(spans[0]!.kind, "prose");
			assert.equal(spans[0]!.raw, currency);
		}

		const mixed = readPlainMathSpans("$5 and $x^2$");
		assert.deepEqual(
			mixed.map((s) => (s.kind === "math" ? ["math", s.body] : [s.kind, s.raw])),
			[["prose", "$5 and "], ["math", "x^2"]],
		);

		const pathological = [
			"$ ".repeat(5000),
			"\\".repeat(20000),
			"<!--".repeat(5000),
			"[a](".repeat(5000),
			"` `` ``` ```` ".repeat(1000),
		];
		const start = performance.now();
		for (const input of pathological) {
			assert.equal(convertPlainMathSuperscripts(input), input);
		}
		const elapsed = performance.now() - start;
		assert.ok(elapsed < 500, `扫描应保持线性复杂度，实际耗时 ${elapsed.toFixed(1)}ms`);
	});
});

describe("PlainMathText 纯文本与数学展示", () => {
	it("keeps Markdown-like prose and literal HTML tags as text without injecting DOM or changing links", async () => {
		const text = [
			"2*3*4 与 a*b+c*d、x_1、[链接](https://example.com/a_(b)^2)、<b>不是标签</b>、<span title=\"x^2\">x^2</span>",
			"[ref]: /docs/x^2",
		].join("\n");
		await mount(
			<div data-testid="plain-math-root">
				<PlainMathText text={text} />
			</div>,
		);
		const root = document.querySelector<HTMLElement>('[data-testid="plain-math-root"]');
		assert.ok(root);
		const rendered = root.querySelector("span");
		assert.ok(rendered, "PlainMathText 应始终渲染 span");
		assert.equal(root.querySelector("em"), null);
		assert.equal(root.querySelector("b"), null);
		assert.equal(root.querySelector("span[title]"), null);
		assert.equal(root.querySelector("a"), null);
		assert.equal(root.querySelector("div"), null);
		assert.equal(root.querySelectorAll(".katex").length, 0);
		const content = root.textContent ?? "";
		assert.ok(content.includes("2*3*4 与 a*b+c*d、x_1"), `操作符应按原样显示：${content}`);
		assert.equal(content.includes("234"), false, "星号不得被 Markdown 当成强调吃掉");
		assert.ok(content.includes("[链接](https://example.com/a_(b)^2)"));
		assert.ok(content.includes("<b>不是标签</b>"));
		assert.ok(content.includes('<span title="x^2">x²</span>'), "标签按文本显示且属性不被改写");
		assert.ok(content.includes("[ref]: /docs/x^2"));
		assert.equal(content.includes("a_(b)²"), false, "链接目标不得被上标转换");
	});

	it("renders code spans and fences literally without KaTeX or block wrappers", async () => {
		const text = "代码 `x^2` 与\n\n```text\n(3x^2+1)^4\n```";
		await mount(
			<div data-testid="plain-math-root">
				<PlainMathText text={text} />
			</div>,
		);
		const root = document.querySelector<HTMLElement>('[data-testid="plain-math-root"]');
		assert.ok(root);
		assert.equal(root.querySelector("pre"), null);
		assert.equal(root.querySelector("div"), null);
		assert.equal(root.querySelector("a"), null);
		assert.equal(root.querySelectorAll(".katex").length, 0);
		const codes = [...root.querySelectorAll("code")];
		assert.equal(codes.length, 2);
		assert.equal(codes[0]!.textContent, "x^2");
		assert.equal(codes[1]!.textContent, "(3x^2+1)^4");
		assert.equal((root.textContent ?? "").includes("x²"), false, "代码中的 ^ 不得转换");
	});

	it("renders only parseable delimited math through KaTeX", async () => {
		const text = String.raw`行内 $x^2$、$$y^2$$、\(z^2\)、\[\begin{aligned}a&=b\end{aligned}\]`;
		await mount(
			<div data-testid="plain-math-root">
				<PlainMathText text={text} />
			</div>,
		);
		const root = document.querySelector<HTMLElement>('[data-testid="plain-math-root"]');
		assert.ok(root);
		assert.equal(root.querySelectorAll(".katex").length, 4);
		assert.equal(root.querySelector(".katex-error"), null);
		assert.ok(root.querySelector(".katex-display"), "display 数学应交给 KaTeX display 模式");
		assert.equal(root.querySelectorAll('[data-plain-math="inline"].lh-plain-math-inline').length, 3);
		assert.equal(root.querySelectorAll('[data-plain-math="display"].lh-plain-math-display').length, 1);
		assert.equal(root.querySelectorAll(".katex-mathml math").length, 4, "每个公式都应输出可访问 MathML");
		const content = renderedTextWithoutAnnotations(root);
		assert.equal(content.includes("$"), false);
		assert.equal(content.includes("^"), false);
		assert.equal(content.includes("\\("), false);
	});

	it("keeps currency $5 and $10 literal while still rendering valid delimited math after currency", async () => {
		await mount(
			<div data-testid="plain-math-root">
				<PlainMathText text="$5 and $10；共$5，求$x^2$；$5，面积 x^2，另一项 $10" />
			</div>,
		);
		const root = document.querySelector<HTMLElement>('[data-testid="plain-math-root"]');
		assert.ok(root);
		assert.equal(root.querySelectorAll(".katex").length, 1);
		assert.equal(root.querySelector(".katex[data-tex]")?.getAttribute("data-tex"), "x^2");
		assert.equal(root.querySelector(".katex-error"), null);
		const visible = renderedTextWithoutAnnotations(root);
		assert.ok(visible.startsWith("$5 and $10；共$5，求"), `金额应原样显示：${visible}`);
		assert.ok(visible.endsWith("；$5，面积 x²，另一项 $10"), `后续上标与金额应正确保留：${visible}`);
	});

	it("keeps pure currency $5 and $10 completely untouched without KaTeX", async () => {
		await mount(
			<div data-testid="plain-math-root">
				<PlainMathText text="$5 and $10" />
			</div>,
		);
		const root = document.querySelector<HTMLElement>('[data-testid="plain-math-root"]');
		assert.ok(root);
		assert.equal(root.querySelector(".katex"), null);
		assert.equal(root.querySelector(".katex-error"), null);
		assert.equal(root.textContent, "$5 and $10");
	});

	it("falls back to prose with superscripts when misread currency math cannot parse", async () => {
		await mount(
			<div data-testid="plain-math-root">
				<PlainMathText text="$5，面积 x^2，另一项 $10" />
			</div>,
		);
		const root = document.querySelector<HTMLElement>('[data-testid="plain-math-root"]');
		assert.ok(root);
		assert.equal(root.querySelector(".katex"), null);
		assert.equal(root.querySelector(".katex-error"), null);
		assert.equal(root.textContent, "$5，面积 x²，另一项 $10");
	});

	it("exposes accessible MathML names and local scroll wrappers for long formulas inside flex buttons", async () => {
		const longFormula = String.raw`$\sum_{k=1}^{20} \frac{a_k x^k + b_k x^{k+1}}{c_k + d_k} = \int_0^\infty e^{-tx} f(t)\,dt$`;
		await mount(
			<button type="button" role="radio" aria-checked="false" className="flex w-full items-start gap-3">
				<span className="shrink-0">A</span>
				<PlainMathText text={longFormula} className="min-w-0 flex-1 leading-relaxed" />
			</button>,
		);
		const button = document.querySelector<HTMLButtonElement>('button[role="radio"]');
		assert.ok(button);
		assert.equal(button.querySelector("div, p, pre, a, button"), null, "按钮内不得嵌套块级元素或链接");
		const plainRoot = button.querySelector<HTMLElement>(".lh-plain-math");
		assert.ok(plainRoot);
		assert.match(plainRoot.className, /\bmin-w-0\b/);
		assert.match(plainRoot.className, /\bflex-1\b/);
		const scroller = button.querySelector<HTMLElement>('[data-plain-math="inline"].lh-plain-math-inline');
		assert.ok(scroller, "长行内公式应具备局部横向滚动包装");
		const a11yName = accessibleTextOf(button);
		assert.ok(a11yName.includes("A") && a11yName.includes("20") && a11yName.includes("dt"), `纯公式选项应有可访问名称：${a11yName}`);
	});
});

describe("ReviewPracticeCard 数学渲染", () => {
	it("renders prompt, options, hint, solution, error and explanation and keeps answering flow", async () => {
		const commands: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			assert.equal(requestUrlOf(input), "/api/huoran/learning");
			const body = parseBody(init);
			assert.ok(body, "学习命令必须是 JSON");
			const action = String(body.action);
			commands.push(action);
			if (action === "start") return Response.json({ sessionId: "sess-math" });
			if (action === "hint") return Response.json({ hint: "先看 $x^2$ 与历史 24x(3x^2+1)^3" });
			if (action === "solution") {
				return Response.json({
					solution: { answer: 0, explanation: "由 $x^2$ 得 $2x$，历史 (3x^2+1)^4" },
				});
			}
			if (action === "answer") return Response.json({ attempt: mathAttempt() });
			throw new Error(`未预期学习命令：${action}`);
		};
		await mount(<ReviewPracticeCard question={mathQuestion()} topicTitle="导数" fetchImpl={fetchMock} />);
		const card = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		assert.ok(card);
		assert.equal(card.getAttribute("data-locked"), "false");

		const prompt = document.querySelector<HTMLElement>('[data-testid="practice-prompt"]');
		assert.ok(prompt);
		assertRenderedMath(prompt, "复习题题干");
		assert.match(prompt.textContent ?? "", /\(3x²\+1\)⁴/);

		const option0 = document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]');
		const option1 = document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]');
		assert.ok(option0 && option1);
		assert.equal(option0.getAttribute("role"), "radio");
		assert.ok(option0.querySelector(".katex"), "含 $...$ 的选项应渲染 KaTeX");
		assert.ok(option0.querySelector(".katex-mathml math"), "纯公式选项应包含可访问 MathML");
		assert.ok(accessibleTextOf(option0).includes("24x(3x2+1)3"), `纯公式选项应具备可访问名称：${accessibleTextOf(option0)}`);
		assert.equal(renderedTextWithoutAnnotations(option0).includes("$"), false, "选项不得残留 $ 定界符");
		assert.equal(option1.querySelector(".katex"), null);
		assert.match(option1.textContent ?? "", /24x\(3x²\+1\)³/);
		assert.equal(option1.textContent?.includes("^"), false, "历史选项不得残留裸 ^");
		assert.equal(option1.getAttribute("aria-checked"), "false");

		await click('[data-testid="practice-option-1"]');
		assert.equal(option1.getAttribute("aria-checked"), "true");
		assert.equal(option0.getAttribute("aria-checked"), "false");
		const submit = document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]');
		assert.ok(submit);
		assert.equal(submit.disabled, false);

		await click('[data-testid="practice-hint-btn"]');
		const hint = document.querySelector<HTMLElement>('[data-testid="practice-hint-box"]');
		assert.ok(hint);
		assertRenderedMath(hint, "提示");
		assert.match(hint.textContent ?? "", /24x\(3x²\+1\)³/);

		await click('[data-testid="practice-solution-btn"]');
		const solution = document.querySelector<HTMLElement>('[data-testid="practice-solution-box"]');
		assert.ok(solution);
		assertRenderedMath(solution, "参考解法");
		assert.match(solution.textContent ?? "", /\(3x²\+1\)⁴/);

		await click('[data-testid="practice-submit-btn"]');
		assert.equal(card.getAttribute("data-locked"), "true");
		assert.equal(option1.getAttribute("aria-checked"), "true");
		assert.equal(option1.disabled, true);
		assert.ok(option0.querySelector('[aria-label="正确答案"]'), "锁定后正确选项仍高亮");
		assert.ok(option1.querySelector('[aria-label="你的错误选择"]'), "锁定后错误选择仍标记");

		const error = document.querySelector<HTMLElement>('[data-testid="practice-feedback-error"]');
		assert.ok(error);
		assertRenderedMath(error, "错因");
		assert.match(error.textContent ?? "", /\(3x²\+1\)³/);
		const explanation = document.querySelector<HTMLElement>('[data-testid="practice-feedback-explanation"]');
		assert.ok(explanation);
		assertRenderedMath(explanation, "解析");
		assert.match(explanation.textContent ?? "", /\(3x²\+1\)³/);
		assert.ok(commands.includes("start") && commands.includes("answer"));
	});

	it("keeps literal Markdown links, URLs, tags and operators in prompt and radio options", async () => {
		const question: PracticeQuestion = {
			...mathQuestion(),
			id: "q-literal",
			prompt: '求 $x^2$，注意 2*3*4 与 <b>不是标签</b> 和 <span title="x^2">x^2</span>',
			options: [
				"[链接](https://example.com/a_(b)^2)",
				"https://example.com/a^2",
				"2*3*4 与 a*b+c*d",
				"x_1",
			],
		};
		const commands: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			assert.equal(requestUrlOf(input), "/api/huoran/learning");
			const body = parseBody(init);
			assert.ok(body, "学习命令必须是 JSON");
			commands.push(String(body.action));
			if (body.action === "start") return Response.json({ sessionId: "sess-literal" });
			throw new Error(`未预期学习命令：${String(body.action)}`);
		};
		await mount(<ReviewPracticeCard question={question} topicTitle="导数" fetchImpl={fetchMock} />);
		const prompt = document.querySelector<HTMLElement>('[data-testid="practice-prompt"]');
		assert.ok(prompt);
		const promptText = prompt.textContent ?? "";
		assert.ok(prompt.querySelector(".katex"));
		assert.ok(promptText.includes("2*3*4"), `题干操作符应原样显示：${promptText}`);
		assert.equal(promptText.includes("234"), false);
		assert.ok(promptText.includes("<b>不是标签</b>"));
		assert.ok(promptText.includes('<span title="x^2">x²</span>'));
		assert.equal(prompt.querySelector("b"), null);
		assert.equal(prompt.querySelector("span[title]"), null);
		assert.equal(prompt.querySelector("em"), null);
		assert.equal(promptText.includes("$"), false);

		const expectedOptions = [
			"[链接](https://example.com/a_(b)^2)",
			"https://example.com/a^2",
			"2*3*4 与 a*b+c*d",
			"x_1",
		];
		for (const [index, expected] of expectedOptions.entries()) {
			const button = document.querySelector<HTMLButtonElement>(`[data-testid="practice-option-${index}"]`);
			assert.ok(button);
			assert.equal(button.getAttribute("role"), "radio");
			assert.equal(button.querySelector("a"), null, "选项内不得生成链接");
			assert.equal(button.querySelector("div"), null, "选项内不得生成块级包装");
			assert.equal(button.querySelector("button"), null);
			assert.equal(button.querySelector("em"), null);
			assert.equal(button.querySelectorAll(".katex").length, 0);
			assert.ok((button.textContent ?? "").includes(expected), `选项 ${index} 应原样显示：${button.textContent}`);
		}
		const option0 = document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]');
		const option1 = document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]');
		assert.ok(option0 && option1);
		await click('[data-testid="practice-option-0"]');
		assert.equal(option0.getAttribute("aria-checked"), "true");
		assert.equal(option1.getAttribute("aria-checked"), "false");
		await click('[data-testid="practice-option-1"]');
		assert.equal(option0.getAttribute("aria-checked"), "false");
		assert.equal(option1.getAttribute("aria-checked"), "true");
		assert.deepEqual(commands, ["start"], "点击选项只选择答案，不触发跳转或提交");
	});
});

describe("MistakeCard 数学渲染", () => {
	it("renders prompt, options, choice echo, error, errorPattern and explanation on expand", async () => {
		const question = mathQuestion();
		const attempt = mathAttempt();
		const [item] = buildMistakeViewItems(mathSnapshot(question, attempt));
		assert.ok(item);
		const fetchMock: typeof fetch = async (input, init) => {
			assert.equal(requestUrlOf(input), "/api/huoran/learning");
			const body = parseBody(init);
			assert.ok(body, "错题查看命令必须是 JSON");
			if (body.action === "view-mistake") return Response.json({ viewed: true });
			throw new Error(`未预期学习命令：${String(body.action)}`);
		};
		await mount(
			<MistakeCard
				item={item}
				onGenerateVariant={async () => null}
				onPracticeAnswered={() => undefined}
				fetchImpl={fetchMock}
			/>,
		);

		const prompt = document.querySelector<HTMLElement>('[data-testid="mistake-prompt-q-math"]');
		assert.ok(prompt);
		assertRenderedMath(prompt, "错题题干");
		assert.match(prompt.textContent ?? "", /\(3x²\+1\)⁴/);
		const options = document.querySelector<HTMLElement>('ul[aria-label="原题选项"]');
		assert.ok(options);
		assert.ok(options.querySelectorAll(".katex").length >= 2, "含 $...$ 的原题选项应渲染 KaTeX");
		assertRenderedMath(options, "错题原题选项");
		assert.match(renderedTextWithoutAnnotations(options), /24x\(3x²\+1\)³/);

		assert.equal(document.querySelector('[data-testid="mistake-solution-panel-q-math"]'), null);
		assert.equal(document.body.textContent?.includes("漏乘内层导数"), false, "展开前不得泄露错因");

		await click('[data-testid="mistake-toggle-solution-q-math"]');
		const panel = document.querySelector<HTMLElement>('[data-testid="mistake-solution-panel-q-math"]');
		assert.ok(panel);
		assertRenderedMath(panel, "错题解析面板");
		const reason = document.querySelector<HTMLElement>('[data-testid="mistake-error-reason-q-math"]');
		assert.ok(reason);
		assertRenderedMath(reason, "错因说明");
		assert.match(reason.textContent ?? "", /\(3x²\+1\)³/);
		const pattern = document.querySelector<HTMLElement>('[data-testid="mistake-error-pattern-q-math"]');
		assert.ok(pattern);
		assertRenderedMath(pattern, "错因标签");
		assert.match(pattern.textContent ?? "", /\(3x²\+1\)³/);
		const explanation = document.querySelector<HTMLElement>('[data-testid="mistake-explanation-q-math"]');
		assert.ok(explanation);
		assertRenderedMath(explanation, "错题解析");
		assert.match(explanation.textContent ?? "", /\(3x²\+1\)³/);

		await click('[data-testid="mistake-toggle-history-q-math"]');
		const history = document.querySelector<HTMLElement>('[data-testid="mistake-history-panel-q-math"]');
		assert.ok(history);
		assertRenderedMath(history, "错题复习历史");
		assert.match(history.textContent ?? "", /\(3x²\+1\)³/);
		const historyError = [...history.querySelectorAll<HTMLElement>("p")].find((node) =>
			(node.textContent ?? "").includes("错因："),
		);
		assert.ok(historyError, "历史记录应展示错因");
		assertRenderedMath(historyError, "错题历史错因");
		assert.match(historyError.textContent ?? "", /\(3x²\+1\)³/);
	});
});

describe("ReviewExam 数学渲染", () => {
	it("renders report prompt, option echoes, error and explanation and keeps redo action", async () => {
		const question = mathQuestion();
		const attempt = mathAttempt({ id: "att-exam-math", kind: "review" });
		const exam: LearningExam = {
			id: "exam-math",
			courseId: "c1",
			startedAt: 1_700_000_000_000,
			submittedAt: 1_700_000_100_000,
			questionIds: [question.id],
			answers: [{ questionId: question.id, choice: 1, reasoning: "我先求外层导数" }],
			attempts: [attempt],
		};
		let redoCalled = 0;
		const fetchMock: typeof fetch = async (input, init) => {
			assert.equal(requestUrlOf(input), "/api/huoran/learning");
			const body = parseBody(init);
			assert.ok(body, "考试命令必须是 JSON");
			assert.equal(body.action, "exam-get");
			return Response.json({ exam });
		};
		await mount(
			<ReviewExam
				snapshot={mathSnapshot(question)}
				initialExamId="exam-math"
				onExamLocationChange={() => undefined}
				onExitToReview={() => undefined}
				onSelectCourse={() => undefined}
				onRedoWrong={() => {
					redoCalled += 1;
				}}
				fetchImpl={fetchMock}
			/>,
		);
		const report = document.querySelector<HTMLElement>('[data-testid="exam-report-panel"]');
		assert.ok(report);
		const item = report.querySelector<HTMLElement>('[data-testid="exam-report-item-0"]');
		assert.ok(item);
		assertRenderedMath(item, "模拟考试报告条目");
		assert.match(item.textContent ?? "", /\(3x²\+1\)⁴/);
		assert.match(item.textContent ?? "", /24x\(3x²\+1\)³/);
		assert.match(item.textContent ?? "", /可能的原因/);
		assert.match(item.textContent ?? "", /正确解法/);

		const redo = report.querySelector<HTMLButtonElement>('[data-testid="exam-redo-wrong-btn"]');
		assert.ok(redo);
		await click('[data-testid="exam-redo-wrong-btn"]');
		assert.equal(redoCalled, 1);
		const retake = report.querySelector<HTMLButtonElement>('[data-testid="exam-retake-btn"]');
		assert.ok(retake);
		assert.equal(retake.disabled, false);
	});
});

describe("ReviewExam 作答与保留草稿数学渲染", () => {
	it("renders prompt/options in active answering state and preserved draft choice echo after conflict reload", async () => {
		const question = mathQuestion();
		const activeExam: LearningExam = {
			id: "exam-active-math",
			courseId: "c1",
			startedAt: 1_700_000_000_000,
			questionIds: [question.id],
			answers: [],
		};
		const lockedExam: LearningExam = {
			...activeExam,
			answers: [{ questionId: question.id, choice: 1, reasoning: "其他窗口已锁定" }],
		};
		let gets = 0;
		const fetchMock: typeof fetch = async (input, init) => {
			assert.equal(requestUrlOf(input), "/api/huoran/learning");
			const body = parseBody(init);
			assert.ok(body, "考试命令必须是 JSON");
			if (body.action === "exam-get") {
				gets += 1;
				return Response.json({ exam: gets === 1 ? activeExam : lockedExam });
			}
			if (body.action === "exam-save") {
				return Response.json({ error: "试卷已在其他窗口更新", code: "exam_changed" }, { status: 409 });
			}
			throw new Error(`未预期考试命令：${String(body.action)}`);
		};
		await mount(
			<ReviewExam
				snapshot={mathSnapshot(question)}
				initialExamId="exam-active-math"
				onExamLocationChange={() => undefined}
				onExitToReview={() => undefined}
				onSelectCourse={() => undefined}
				onRedoWrong={() => undefined}
				fetchImpl={fetchMock}
			/>,
		);
		const prompt = document.querySelector<HTMLElement>('[data-testid="practice-prompt"]');
		assert.ok(prompt);
		assertRenderedMath(prompt, "考试作答题干");
		assert.match(prompt.textContent ?? "", /\(3x²\+1\)⁴/);
		const option0 = document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]');
		const option1 = document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]');
		assert.ok(option0 && option1);
		assert.equal(option0.getAttribute("role"), "radio");
		assert.ok(option0.querySelector(".katex"), "考试选项中的 $...$ 应渲染 KaTeX");
		assert.equal(option0.querySelector("a, div, button"), null);
		assert.equal(option1.querySelector("a, div, button"), null);
		assert.match(option1.textContent ?? "", /24x\(3x²\+1\)³/);
		await click('[data-testid="practice-option-0"]');
		assert.equal(option0.getAttribute("aria-checked"), "true");
		assert.equal(option0.disabled, false);
		await click('[data-testid="practice-submit-btn"]');
		assert.ok(document.querySelector('[data-testid="exam-conflict-notice"]'));

		await click('[data-testid="exam-conflict-reload-btn"]');
		const preserved = document.querySelector<HTMLElement>('[data-testid="exam-preserved-draft"]');
		assert.ok(preserved, "应展示本窗口未提交的原作答");
		assertRenderedMath(preserved, "考试保留草稿选项回显");
		assert.match(preserved.textContent ?? "", /24x\(3x2\+1\)3/);
		assert.equal(document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"), "true");
		assert.equal(option0.disabled, true);
		assert.equal(option1.disabled, true);
		assert.equal(option1.getAttribute("aria-checked"), "true");
		assert.ok(option0.querySelector("a, div, button") === null);
	});
});

describe("CoursePracticeManager 数学渲染", () => {
	it("renders compact generated prompt with KaTeX and historical superscripts", async () => {
		await mount(
			<CoursePracticeManager
				topics={[mathTopic()]}
				questions={[mathQuestion()]}
				onChanged={() => undefined}
			/>,
		);
		const toggle = document.querySelector<HTMLButtonElement>('[data-testid="course-practice-manager-toggle"]');
		assert.ok(toggle);
		await click('[data-testid="course-practice-manager-toggle"]');
		assert.equal(toggle.getAttribute("aria-expanded"), "true");
		const prompt = document.querySelector<HTMLElement>('[data-testid="course-practice-prompt-q-math"]');
		assert.ok(prompt);
		assertRenderedMath(prompt, "课程练习题面");
		assert.match(prompt.textContent ?? "", /\(3x²\+1\)⁴/);
		assert.match(prompt.className, /whitespace-pre-wrap/);
		assert.match(prompt.className, /break-words/);
		assert.ok(document.querySelector('[data-testid="course-practice-action-q-math"]'));
	});
});
