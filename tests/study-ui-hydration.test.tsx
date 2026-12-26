import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { parseHTML } from "linkedom";
import { StudyUiCard } from "../components/artifacts/study-ui-card.tsx";
import type { ArtifactPartProps } from "../src/core/index.ts";

const tex = String.raw;
const PART_SPEC = {
	version: 1,
	title: tex`导数 $f'(x)$ 的直觉`,
	subtitle: tex`从割线 $\Delta y/\Delta x$ 到切线`,
	layout: "focus",
	blocks: [
		{
			type: "explain",
			title: tex`平均变化率 $\bar{v}$`,
			body: tex`变化率 $\Delta y/\Delta x$ 在 $h\to 0$ 时趋近瞬时变化率。`,
			items: [tex`割线斜率 $\Delta y/\Delta x$`, tex`切线斜率 $f'(x)$`],
			note: tex`注意：$f'(x)$ 不是 $f(x)$。`,
		},
		{
			type: "formula",
			formula: "s'(t)=2t",
			note: tex`当 $t=1$ 时速度为 $2$，并且 $s'(t)$ 始终为正。`,
		},
		{
			type: "explorer",
			preset: "secant-tangent",
			title: tex`拖动 $\Delta t$ 观察割线`,
			caption: tex`当 $\Delta t\to 0$ 时，割线斜率趋近切线斜率 $v(1)$。`,
		},
		{
			type: "quiz",
			question: tex`导数 $f'(x)$ 的几何意义是？`,
			options: [tex`切线斜率 $k$`, "割线长度", "**面积** $S$"],
			answer: "A",
			explanation: tex`导数 $f'(x)$ 就是切线斜率。`,
		},
		{
			type: "flashcards",
			cards: [
				{ front: tex`导数 $f'(x)$`, back: tex`切线斜率 $k$` },
				{ front: "平均速度", back: tex`$\Delta s/\Delta t$` },
			],
		},
		{
			type: "table",
			columns: ["概念", "表达式"],
			rows: [
				[tex`割线斜率 $\Delta y/\Delta x$`, "平均变化率"],
				["切线斜率", tex`$f'(x)$`],
			],
		},
		{
			type: "diagram",
			diagram: 'graph LR\n  A["起点 $x$"] --> B["终点 $y$"]',
			caption: tex`图解 $G$ 中的路径关系。`,
		},
		{
			type: "bars",
			unit: "%",
			bars: [
				{ label: tex`主语 $s$`, value: 46, max: 100, note: tex`占比 $46\%$` },
				{ label: "动词", value: 32, max: 100 },
			],
			note: tex`整体样本 $N$ 的分布。`,
		},
		{
			type: "callout",
			tone: "warning",
			title: tex`易错 $h\to 0$`,
			body: tex`不要把 $\Delta x$ 当成 $0$。`,
			note: tex`极限记号 $\\lim_{h\to 0}$ 不能省略。`,
		},
		{
			type: "keypoints",
			body: tex`要点围绕 $f'(x)$ 展开。`,
			items: [tex`斜率 $k$ 非负`, tex`速度 $v(t)$ 可正可负`],
		},
		{
			type: "steps",
			items: [tex`先求差商 $\frac{f(x+h)-f(x)}{h}$`, tex`再令 $h\to 0$`],
			body: tex`两步都依赖极限 $\lim_{h\to 0}$。`,
		},
		{
			type: "compare",
			leftTitle: tex`平均变化率 $\bar{v}$`,
			rightTitle: tex`瞬时变化率 $v$`,
			leftItems: [tex`割线斜率 $\Delta y/\Delta x$`],
			rightItems: [tex`切线斜率 $f'(x)$`],
			body: tex`两者通过 $h\to 0$ 联系。`,
		},
	],
};

const EXTRA_SPEC = {
	version: 1,
	title: "补充图解与时间线",
	layout: "focus",
	blocks: [
		{
			type: "timeline",
			items: [tex`$t=0$ 出发`, tex`$t=1$ 速度为 $2$`],
			body: tex`时间线说明 $s(t)=t^2$。`,
		},
		{
			type: "explorer",
			preset: "quadratic-parabola",
			caption: tex`抛物线 $y=ax^2+bx+c$ 的开口与顶点。`,
		},
	],
};

function part(spec: unknown, toolCallId: string): ArtifactPartProps["part"] {
	return {
		type: "tool-study_ui",
		state: "output-available",
		toolCallId,
		output: JSON.parse(JSON.stringify(spec)) as unknown,
	};
}

const BLOCK_TAGS = new Set([
	"address", "article", "aside", "blockquote", "div", "dl", "fieldset", "figcaption", "figure",
	"footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "main", "menu",
	"nav", "ol", "p", "pre", "section", "table", "ul",
]);
const PHRASING_ONLY = "p, h1, h2, h3, h4, h5, h6, span, a, button, label";

function assertNoBlockInsidePhrasing(root: Element) {
	for (const container of root.querySelectorAll(PHRASING_ONLY)) {
		const blocks = [...container.querySelectorAll("*")]
			.filter((descendant) => BLOCK_TAGS.has(descendant.tagName.toLowerCase()))
			.map((descendant) => descendant.tagName.toLowerCase());
		assert.deepEqual(
			blocks,
			[],
			`<${container.tagName.toLowerCase()}> 内出现块级元素：${blocks.join(", ")}`,
		);
	}
}

describe("study_ui SSR + hydration", () => {
	it("公式说明、测验、表格、图解等块不产生非法嵌套或 React 418 水合错误", async () => {
		const tree = (
			<>
				<StudyUiCard part={part(PART_SPEC, "tc_study_main")} />
				<StudyUiCard part={part(EXTRA_SPEC, "tc_study_extra")} />
			</>
		);
		const html = renderToString(tree);
		const dom = parseHTML(`<!doctype html><html><body><div id="root">${html}</div></body></html>`);
		const rootEl = dom.document.getElementById("root") as HTMLElement;

		// 先校验解析后的 HTML 中没有把块级 Markdown（div/p 等）塞进 p、标题、span 或 button。
		assertNoBlockInsidePhrasing(rootEl);
		assert.equal(rootEl.querySelectorAll('[data-testid="study-ui-card"]').length, 2);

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
		};
		Object.defineProperty(dom.window, "location", {
			configurable: true,
			value: { pathname: "/chat/chat_study_ui", href: "http://localhost/chat/chat_study_ui" },
		});
		const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
		for (const [key, value] of Object.entries(globals)) {
			Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
		}
		const consoleErrors: string[] = [];
		const recoverableErrors: unknown[] = [];
		const originalError = console.error;
		console.error = (...args: unknown[]) => {
			consoleErrors.push(args.map(String).join(" "));
		};
		let root: Root | undefined;
		try {
			await act(async () => {
				root = hydrateRoot(rootEl, tree, {
					onRecoverableError: (error) => recoverableErrors.push(error),
				});
			});
			assert.deepEqual(recoverableErrors, [], "SSR HTML 不得触发可恢复水合错误（React #418）");
			assert.deepEqual(consoleErrors, [], "水合期间不得出现非法嵌套或属性不匹配警告");
			assert.match(rootEl.textContent ?? "", /导数/);
			assert.ok(rootEl.querySelectorAll(".katex").length > 10, "公式仍由 KaTeX 渲染");
			assert.ok(rootEl.querySelector('[data-testid="study-ui-diagram"] svg'), "图解仍渲染 SVG");
			assert.ok(rootEl.querySelector('[data-testid="study-ui-quiz-block"] button[aria-pressed]'), "测验选项仍可聚焦与选择");
			assert.ok(rootEl.querySelector('[data-testid="explorer-widget"][data-preset="secant-tangent"]'));
			assert.ok(rootEl.querySelector('[data-testid="explorer-widget"][data-preset="quadratic-parabola"]'));
			const flashcard = [...rootEl.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")]
				.find((button) => /导数/.test(button.textContent ?? ""));
			assert.ok(flashcard, "记忆卡仍由原生按钮触发翻开");
			await act(async () => flashcard.click());
			assert.equal(flashcard.getAttribute("aria-pressed"), "true");
			assert.match(flashcard.textContent ?? "", /切线斜率/);
		} finally {
			if (root) await act(async () => root!.unmount());
			console.error = originalError;
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		}
	});
});
