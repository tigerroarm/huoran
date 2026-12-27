import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import type { LearningSnapshot } from "../src/core/index.ts";
import { MistakeBook } from "../components/huoran/mistake-book.tsx";
import {
	OpenQuestionReview,
	ReflectionCard,
	buildReflectionsUrl,
	type PracticeReflection,
} from "../components/huoran/open-question-review.tsx";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(dom.document, { oninput: null });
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
	HTMLDivElement: dom.window.HTMLDivElement,
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function flush(ms = 20) {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
}

async function mount(element: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(element);
	});
	await flush();
}

async function click(selector: string) {
	const el = document.querySelector<HTMLElement>(selector);
	assert.ok(el, `期望找到元素: ${selector}`);
	await act(async () => {
		el.click();
		await new Promise((resolve) => setTimeout(resolve, 10));
	});
	await flush();
}

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	host?.remove();
	root = undefined;
	host = undefined;
	document.body.innerHTML = "";
});

function makeEmptySnapshot(): LearningSnapshot {
	return {
		courses: [],
		topics: [],
		questions: [],
		mistakes: [],
		plan: [],
		minutes: 10,
		date: "2026-12-27",
		stats: {
			masteredToday: 0,
			masteredWeek: 0,
			correctedToday: 0,
			due: 0,
			openErrors: 0,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

function makeReflection(overrides: Partial<PracticeReflection> = {}): PracticeReflection {
	return {
		id: "rf1",
		chatId: "chat/2026 01",
		title: "函数与极限刷题",
		at: 1766808000000,
		statement: "设函数 $f(x)=x^2$，求 \\(f(2)\\)。",
		response: "我写成了 $2x$，后来发现要求函数值而不是导数。",
		verdict: "你抓住了平方关系，但需要区分**导函数**与原函数，建议先写清所求。",
		solution: "因为 $f(2)=2^2=4$，所以答案为 $4$。",
		outcome: "solvedWithHints",
		missClass: "discrimination",
		topics: ["函数求值", "极限"],
		...overrides,
	};
}

function reflectionResponse(items: PracticeReflection[], nextCursor?: string) {
	const payload: { items: PracticeReflection[]; nextCursor?: string } = { items };
	if (nextCursor !== undefined) payload.nextCursor = nextCursor;
	return Response.json(payload);
}

describe("开放题回顾视图", () => {
	it("真空态仍显示切换；默认保留原错题页，切换到开放题回顾才独立请求并呈现完整过程", async () => {
		const calls: string[] = [];
		const fetchMock: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input.toString();
			calls.push(url);
			if (url.startsWith("/api/huoran/learning/reflections")) {
				return reflectionResponse([makeReflection()]);
			}
			return Response.json(makeEmptySnapshot());
		};

		await mount(<MistakeBook fetchImpl={fetchMock} />);

		const mistakesTab = document.querySelector<HTMLButtonElement>(
			'[data-testid="mistakes-view-mistakes"]',
		);
		const reflectionsTab = document.querySelector<HTMLButtonElement>(
			'[data-testid="mistakes-view-reflections"]',
		);
		assert.ok(mistakesTab && reflectionsTab, "真空态下也必须能切换到开放题回顾");
		assert.equal(mistakesTab.getAttribute("aria-pressed"), "true");
		assert.equal(reflectionsTab.getAttribute("aria-pressed"), "false");
		assert.ok(reflectionsTab.className.includes("min-h-11"), "移动端切换按钮保留 44px 触控高度");
		assert.ok(document.querySelector('[data-testid="mistakes-empty-state"]'));
		assert.equal(
			calls.filter((url) => url.includes("/reflections")).length,
			0,
			"未切换到开放题回顾前不得提前请求回顾接口",
		);

		await click('[data-testid="mistakes-view-reflections"]');

		const reflectionCalls = calls.filter((url) => url.includes("/reflections"));
		assert.deepEqual(reflectionCalls, ["/api/huoran/learning/reflections?limit=20"]);
		assert.equal(
			document.querySelector('[data-testid="mistakes-empty-state"]'),
			null,
			"切换到开放题回顾后不再显示普通错题空态",
		);
		const card = document.querySelector<HTMLElement>('[data-testid="reflection-card-rf1"]');
		assert.ok(card);
		const text = card.textContent ?? "";
		assert.match(text, /函数与极限刷题/);
		assert.match(text, /原题/);
		assert.match(text, /我的作答/);
		assert.match(text, /老师评语/);
		assert.match(text, /已揭晓解法/);
		assert.match(text, /借助提示解出/);
		assert.match(text, /相近概念辨析出错/);
		assert.match(text, /函数求值/);
		assert.match(text, /极限/);
		assert.equal(card.querySelector(".katex") !== null, true, "数学公式应通过现有 Markdown 渲染");
		assert.ok(!text.includes("solvedWithHints"), "不得显示原始 outcome 英文值");
		assert.ok(!text.includes("discrimination"), "不得显示原始 missClass 英文值");
		assert.equal(
			card.querySelector<HTMLAnchorElement>('[data-testid="reflection-continue-rf1"]')?.getAttribute(
				"href",
			),
			"/chat/chat%2F2026%2001",
			"返回原对话必须安全编码 chatId",
		);
		const timeEl = card.querySelector<HTMLElement>('[data-testid="reflection-time-rf1"]');
		assert.ok(timeEl);
		assert.match(timeEl.textContent ?? "", /\d{1,2}:\d{2}|\d{4}/, "应显示记录时间");
		assert.ok(
			document.body.textContent?.includes("不作为选择题的客观掌握判定"),
			"老师评语与选择题客观掌握证据应明确区分",
		);
		assert.ok(
			card.querySelector<HTMLAnchorElement>('[data-testid="reflection-continue-rf1"]')?.className.includes(
				"min-h-11",
			),
			"继续练入口保留移动端触控高度",
		);

		await click('[data-testid="mistakes-view-mistakes"]');
		assert.ok(document.querySelector('[data-testid="mistakes-empty-state"]'));
		assert.equal(calls.filter((url) => url.includes("/reflections")).length, 1);
	});

	it("未知 outcome / missClass 不泄露英文枚举；空字段给出真实中文占位", async () => {
		const item = makeReflection({
			id: "rf-unknown",
			chatId: "chat-unknown",
			title: "",
			statement: "",
			response: "",
			verdict: "",
			solution: "",
			outcome: "experimentalOutcome",
			missClass: "mysteryClass",
			topics: [],
		});
		const fetchMock: typeof fetch = async () => reflectionResponse([item]);
		await mount(<OpenQuestionReview fetchImpl={fetchMock} />);

		const card = document.querySelector<HTMLElement>('[data-testid="reflection-card-rf-unknown"]');
		assert.ok(card);
		const text = card.textContent ?? "";
		assert.match(text, /开放题回顾/);
		assert.match(text, /原题内容暂缺/);
		assert.match(text, /当时没有留下文字作答/);
		assert.match(text, /老师没有留下文字评语/);
		assert.match(text, /这次回顾没有提供解法文本/);
		assert.ok(!text.includes("experimentalOutcome"));
		assert.ok(!text.includes("mysteryClass"));
		assert.equal(document.querySelector('[data-testid="reflection-outcome-rf-unknown"]'), null);
		assert.equal(document.querySelector('[data-testid="reflection-miss-rf-unknown"]'), null);
	});

	it("安全 Markdown 渲染公式并阻止原始 HTML/XSS，同时不产生非法 p 嵌套", () => {
		const item = makeReflection({
			id: "rf-safe",
			statement: [
				"原题：$x^2+y^2=1$，另有 \\\\(a<b\\\\)。",
				"",
				"<script>window.__pwned = true</script>",
				'<img src="https://evil.example/track.png" onerror="alert(1)">',
				"",
				"[危险链接](javascript:alert(1))",
			].join("\n"),
			response: "<iframe src=\"https://evil.example\"></iframe> 我的推导 $a+b$。",
			verdict: "**老师评语**：<b onclick=\"alert(1)\">注意条件</b>",
			solution: "解法：\n\n$$\n\\int_0^1 x^2\\,dx=\\frac{1}{3}\n$$",
		});
		const html = renderToStaticMarkup(<ReflectionCard item={item} />);
		const { document: doc } = parseHTML(`<html><body>${html}</body></html>`);

		assert.ok(doc.querySelector(".katex"), "行内公式应渲染");
		assert.ok(doc.querySelector(".katex-display"), "块级公式应渲染");
		assert.equal(doc.querySelector(".katex-error"), null);
		assert.equal(doc.querySelector("script, iframe, img, [onerror], [onclick]"), null);
		assert.equal(doc.querySelector("[href^='javascript:']"), null);
		assert.ok(!html.includes("evil.example"), "远程图片与 iframe 不得加载或保留外链");
		assert.ok(!html.includes("javascript:"), "javascript: 链接必须被清理");
		assert.doesNotMatch(
			html,
			/<p\b[^>]*>(?:(?!<\/p>)[\s\S])*?<(?:div|p|section|article|ul|ol|table|pre|blockquote|h[1-6])\b/,
			"Markdown 块不可嵌套在段落中",
		);
	});

	it("长文本默认收起并可展开、再次收起", async () => {
		const longText = Array.from({ length: 18 }, (_, index) => `第${index + 1}步推导需要仔细核对条件与符号。`).join("");
		const item = makeReflection({ id: "rf-long", statement: longText });
		const fetchMock: typeof fetch = async () => reflectionResponse([item]);
		await mount(<OpenQuestionReview fetchImpl={fetchMock} />);

		const toggle = document.querySelector<HTMLButtonElement>(
			'[data-testid="reflection-statement-rf-long-toggle"]',
		);
		const content = () => document.querySelector<HTMLElement>(
			'[data-testid="reflection-statement-rf-long-content"]',
		);
		assert.ok(toggle, "长文本应提供展开/收起");
		assert.equal(toggle.getAttribute("aria-expanded"), "false");
		assert.ok(content()?.className.includes("max-h-36"));
		assert.ok(toggle.className.includes("min-h-11"));

		await click('[data-testid="reflection-statement-rf-long-toggle"]');
		assert.equal(
			document.querySelector('[data-testid="reflection-statement-rf-long-toggle"]')?.getAttribute(
				"aria-expanded",
			),
			"true",
		);
		assert.ok(!content()?.className.includes("max-h-36"));
		assert.match(toggle.textContent ?? "", /收起/);

		await click('[data-testid="reflection-statement-rf-long-toggle"]');
		assert.equal(
			document.querySelector('[data-testid="reflection-statement-rf-long-toggle"]')?.getAttribute(
				"aria-expanded",
			),
			"false",
		);
		assert.ok(content()?.className.includes("max-h-36"));
	});

	it("空回顾显示下一步入口", async () => {
		const fetchMock: typeof fetch = async () => reflectionResponse([]);
		await mount(<OpenQuestionReview fetchImpl={fetchMock} />);
		assert.ok(document.querySelector('[data-testid="reflections-empty-state"]'));
		assert.equal(
			document.querySelector('[data-testid="reflections-goto-practice"]')?.getAttribute("href"),
			"/chat/new?mode=practice",
		);
		assert.equal(document.querySelector('[data-testid="reflections-load-more"]'), null);
	});

	it("首屏失败显示错误与重试，重试成功后展示真实数据", async () => {
		let attempt = 0;
		const calls: string[] = [];
		const fetchMock: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input.toString();
			calls.push(url);
			attempt += 1;
			if (attempt === 1) {
				return Response.json({ error: "回顾接口暂时不可用" }, { status: 503 });
			}
			return reflectionResponse([makeReflection()]);
		};
		await mount(<OpenQuestionReview fetchImpl={fetchMock} />);

		const alert = document.querySelector<HTMLElement>('[data-testid="reflections-load-error"]');
		assert.ok(alert);
		assert.equal(alert.getAttribute("role"), "alert");
		assert.match(alert.textContent ?? "", /回顾接口暂时不可用/);
		assert.ok(document.querySelector('[data-testid="reflections-retry"]'));

		await click('[data-testid="reflections-retry"]');
		assert.equal(document.querySelector('[data-testid="reflections-load-error"]'), null);
		assert.ok(document.querySelector('[data-testid="reflection-card-rf1"]'));
		assert.equal(calls.length, 2);
		assert.ok(calls.every((url) => url === "/api/huoran/learning/reflections?limit=20"));
	});

	it("分页按 cursor 追加并按 id 去重；加载更多失败保留现有数据并可重试", async () => {
		const calls: string[] = [];
		const rf1 = makeReflection({ id: "rf1", title: "第一题" });
		const rf2 = makeReflection({ id: "rf2", title: "第二题" });
		const rf3 = makeReflection({ id: "rf3", title: "第三题" });
		let page = 0;
		const fetchMock: typeof fetch = async (input) => {
			const url = typeof input === "string" ? input : input.toString();
			calls.push(url);
			page += 1;
			if (page === 1) return reflectionResponse([rf1, rf2], "cur/1 ?&");
			if (page === 2) return Response.json({ error: "分页失败" }, { status: 500 });
			return reflectionResponse([rf2, rf3]);
		};
		await mount(<OpenQuestionReview fetchImpl={fetchMock} />);

		assert.equal(document.querySelectorAll('[data-testid^="reflection-card-"]').length, 2);
		assert.ok(document.querySelector('[data-testid="reflections-load-more"]'));
		await click('[data-testid="reflections-load-more"]');

		assert.equal(document.querySelectorAll('[data-testid^="reflection-card-"]').length, 2);
		const moreError = document.querySelector<HTMLElement>('[data-testid="reflections-load-more-error"]');
		assert.ok(moreError);
		assert.equal(moreError.getAttribute("role"), "alert");
		assert.match(moreError.textContent ?? "", /分页失败/);
		assert.equal(
			document.querySelector('[data-testid="reflections-load-more"]'),
			null,
			"加载更多失败时避免重复触发同一分页按钮",
		);
		assert.deepEqual(calls, [
			"/api/huoran/learning/reflections?limit=20",
			"/api/huoran/learning/reflections?limit=20&cursor=cur%2F1+%3F%26",
		]);

		await click('[data-testid="reflections-load-more-retry"]');
		assert.equal(document.querySelector('[data-testid="reflections-load-more-error"]'), null);
		assert.deepEqual(
			[...document.querySelectorAll<HTMLElement>('[data-testid^="reflection-card-"]')].map((card) =>
				card.getAttribute("data-testid"),
			),
			["reflection-card-rf1", "reflection-card-rf2", "reflection-card-rf3"],
			"分页结果追加且同 id 不重复渲染",
		);
		assert.equal(document.querySelector('[data-testid="reflections-load-more"]'), null);
		assert.equal(calls.length, 3);
		assert.equal(calls[2], "/api/huoran/learning/reflections?limit=20&cursor=cur%2F1+%3F%26");
	});
});

describe("开放题回顾接口参数", () => {
	it("默认 limit=20、最大 50，并正确编码 cursor", () => {
		assert.equal(buildReflectionsUrl(), "/api/huoran/learning/reflections?limit=20");
		assert.equal(buildReflectionsUrl({ limit: 100 }), "/api/huoran/learning/reflections?limit=50");
		assert.equal(buildReflectionsUrl({ limit: 0 }), "/api/huoran/learning/reflections?limit=1");
		assert.equal(
			buildReflectionsUrl({ limit: 20, cursor: "next page/2?x=1&y=2" }),
			"/api/huoran/learning/reflections?limit=20&cursor=next+page%2F2%3Fx%3D1%26y%3D2",
		);
	});
});
