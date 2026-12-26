import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { GradedAttempt, LearningCommand, LearningSnapshot, PracticeQuestion } from "../src/core/index.ts";
import { MistakeBook } from "../components/huoran/mistake-book.tsx";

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
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { default: MistakesPage } = await import("../app/mistakes/page.tsx");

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
		await new Promise((resolve) => setTimeout(resolve, 15));
	});
}

async function click(selector: string) {
	const el = document.querySelector<HTMLElement>(selector);
	assert.ok(el, `期望找到元素: ${selector}`);
	await act(async () => {
		el.click();
		await new Promise((resolve) => setTimeout(resolve, 15));
	});
}

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	host?.remove();
	root = undefined;
	host = undefined;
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

function makeMistakeSnapshot(options?: { resolvedM1?: boolean; variant?: PracticeQuestion }): LearningSnapshot {
	const q1: PracticeQuestion = {
		id: "mq1",
		topicId: "t1",
		prompt: "关于函数极限的保号性，以下哪项表述最准确？",
		options: [
			"局部保号只在去心邻域成立",
			"在全局实数轴都成立",
			"必须要求函数在该点连续",
			"只在整数点成立",
		],
		source: "course",
		citation: "高等数学第 1 章",
		hasHint: true,
	};
	const q2: PracticeQuestion = {
		id: "mq2",
		topicId: "t2",
		prompt: "矩阵可逆的充要条件是什么？",
		options: ["行列式为零", "行列式非零", "主对角线全为 1", "矩阵对称"],
		source: "course",
		hasHint: false,
	};
	const a1Wrong: GradedAttempt = {
		id: "att-m1-1",
		at: 1700001000000,
		questionId: "mq1",
		topicId: "t1",
		choice: 2,
		answer: 0,
		correct: false,
		assistance: "none",
		kind: "practice",
		reasoning: "我觉得没连续就不能保证符号一致",
		error: "混淆了极限定义与连续定义，保号性只看去心邻域。",
		explanation: "保密解析_保号性依据极限的 ε-δ 定义只在去心邻域内成立。",
	};
	const a2Wrong: GradedAttempt = {
		id: "att-m2-1",
		at: 1700000100000,
		questionId: "mq2",
		topicId: "t2",
		choice: 0,
		answer: 1,
		correct: false,
		assistance: "none",
		kind: "practice",
		error: "把奇异矩阵和非奇异矩阵说反了。",
		explanation: "方阵可逆当且仅当行列式 det(A) ≠ 0。",
	};
	const a2Right: GradedAttempt = {
		id: "att-m2-2",
		at: 1700002000000,
		questionId: "mq2",
		topicId: "t2",
		choice: 1,
		answer: 1,
		correct: true,
		assistance: "none",
		kind: "review",
		reasoning: "可逆等价于满秩，即行列式非零",
		explanation: "方阵可逆当且仅当行列式 det(A) ≠ 0。",
	};

	const questions = options?.variant ? [q1, q2, options.variant] : [q1, q2];

	return {
		courses: [
			{ id: "c1", title: "高等数学", goal: "夯实基础", minutes: 10, createdAt: 1700000000000 },
			{ id: "c2", title: "线性代数", goal: "矩阵计算", minutes: 10, createdAt: 1700000000000 },
		],
		topics: [
			{
				id: "t1",
				courseId: "c1",
				title: "极限保号性",
				stage: "guided",
				attempts: 1,
				independentCorrect: 0,
				activeErrors: options?.resolvedM1 ? 0 : 1,
				reason: "易混淆去心邻域",
				prerequisites: [],
			},
			{
				id: "t2",
				courseId: "c2",
				title: "矩阵可逆条件",
				stage: "mastered",
				attempts: 2,
				independentCorrect: 1,
				activeErrors: 0,
				reason: "已订正掌握",
				prerequisites: [],
			},
		],
		questions,
		mistakes: [
			{
				question: q1,
				attempt: a1Wrong,
				history: [a1Wrong],
				resolvedAt: options?.resolvedM1 ? 1700003000000 : undefined,
			},
			{
				question: q2,
				attempt: a2Wrong,
				history: [a2Wrong, a2Right],
				resolvedAt: 1700002000000,
			},
		],
		plan: [],
		minutes: 10,
		date: "2026-12-27",
		stats: {
			masteredToday: 1,
			masteredWeek: 2,
			correctedToday: 1,
			due: 1,
			openErrors: options?.resolvedM1 ? 0 : 1,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

describe("MistakeBook 错题本防泄题与交互契约", () => {
	it("真空态引导前往 /courses 或 /demo", async () => {
		const fetchMock: typeof fetch = async () => Response.json(makeEmptySnapshot());
		await mount(<MistakeBook fetchImpl={fetchMock} />);
		assert.ok(document.querySelector('[data-testid="mistakes-empty-state"]'));
		assert.equal(
			document.querySelector('[data-testid="mistakes-goto-courses"]')?.getAttribute("href"),
			"/courses",
		);
		assert.equal(
			document.querySelector('[data-testid="mistakes-goto-demo"]')?.getAttribute("href"),
			"/demo",
		);
		assert.ok(!document.body.textContent!.includes("沉淀"), "空态不重复营销文案与功能教导");
		assert.ok(!document.body.textContent!.includes("每道答错的题都会带着"));
	});

	it("未主动展开前严格不泄题；点击展开后呈现我的答案/思路、错误原因、正确解法与复习历史", async () => {
		const snapshot = makeMistakeSnapshot();
		const fetchMock: typeof fetch = async () => Response.json(snapshot);
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		// 待解决排在已解决前面
		const cards = [...document.querySelectorAll<HTMLElement>('[data-testid^="mistake-card-"]')];
		assert.deepEqual(
			cards.map((card) => card.getAttribute("data-testid")),
			["mistake-card-mq1", "mistake-card-mq2"],
		);
		assert.match(document.querySelector('[data-testid="mistake-status-mq1"]')?.textContent ?? "", /待解决/);
		assert.match(document.querySelector('[data-testid="mistake-status-mq2"]')?.textContent ?? "", /已解决/);
		assert.equal(
			document.querySelector('[data-testid="mistake-topic-link-mq1"]')?.getAttribute("href"),
			"/review?topic=t1",
		);

		// 反例：未主动展开前，DOM 中严禁出现解析、错因、正确选项字母提示、我的思路和历史面板
		assert.equal(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'), null);
		assert.equal(document.querySelector('[data-testid="mistake-history-panel-mq1"]'), null);
		assert.match(
			document.querySelector('[data-testid="mistake-spoiler-guard-mq1"]')?.textContent ?? "",
			/已收起/,
		);
		assert.ok(
			!document.body.textContent!.includes("保密解析_保号性依据极限"),
			"未主动展开前绝不得在 DOM 中泄露正确解法",
		);
		assert.ok(
			!document.body.textContent!.includes("混淆了极限定义与连续定义"),
			"未主动展开前不得提前泄露错因提示",
		);
		assert.ok(
			!document.body.textContent!.includes("可逆等价于满秩，即行列式非零"),
			"未主动展开前不得通过复习历史泄露正确作答记录",
		);

		// 主动展开错因与解法
		await click('[data-testid="mistake-toggle-solution-mq1"]');
		const solutionPanel = document.querySelector<HTMLElement>('[data-testid="mistake-solution-panel-mq1"]');
		assert.ok(solutionPanel, "点击后应展开错因与正确解法");
		assert.ok(!solutionPanel.className.includes("rounded-xl"), "展开区直接附在卡片内，不再套一层浮卡");
		assert.ok(
			document.querySelector<HTMLElement>('[data-testid="mistake-error-reason-mq1"]')?.className.includes("text-base"),
			"错误原因使用正文可读字号",
		);
		assert.match(solutionPanel.textContent ?? "", /我觉得没连续就不能保证符号一致/);
		assert.match(solutionPanel.textContent ?? "", /混淆了极限定义与连续定义/);
		assert.match(solutionPanel.textContent ?? "", /正确答案：A/);
		assert.match(solutionPanel.textContent ?? "", /保密解析_保号性依据极限/);

		// 主动展开复习历史
		await click('[data-testid="mistake-toggle-history-mq2"]');
		const historyPanel = document.querySelector<HTMLElement>('[data-testid="mistake-history-panel-mq2"]');
		assert.ok(historyPanel, "点击后应展开复习历史");
		assert.ok(!historyPanel.className.includes("rounded-xl"), "历史记录平铺在卡片内，不堆叠嵌套卡片");
		assert.match(historyPanel.textContent ?? "", /共 2 次记录/);
		assert.match(historyPanel.textContent ?? "", /可逆等价于满秩/);
	});

	it("手机布局下错题列表先于筛选栏，关键操作保留 44px 触控高度", async () => {
		const fetchMock: typeof fetch = async () => Response.json(makeMistakeSnapshot());
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		const list = document.querySelector<HTMLElement>('[data-testid="mistakes-list"]');
		const filters = document.querySelector<HTMLElement>('aside[aria-label="错题筛选"]');
		assert.ok(list && filters);
		const grid = filters.parentElement;
		assert.ok(grid);
		assert.ok(
			grid.firstElementChild?.contains(list),
			"错题列表应在筛选栏之前，手机上先看到题目而不是筛选卡片",
		);
		assert.ok(
			document.querySelector<HTMLElement>('[data-testid="mistakes-filter-open"]')?.className.includes("min-h-11"),
			"状态筛选保留 44px 触控高度",
		);
		assert.ok(
			document.querySelector<HTMLElement>('[data-testid="mistake-retry-btn-mq1"]')?.className.includes("min-h-11"),
			"立即重练保留 44px 触控高度",
		);
	});

	it("按待解决 / 已解决状态筛选正常工作", async () => {
		const fetchMock: typeof fetch = async () => Response.json(makeMistakeSnapshot());
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		await click('[data-testid="mistakes-filter-open"]');
		assert.equal(document.querySelectorAll('[data-testid^="mistake-card-"]').length, 1);
		assert.ok(document.querySelector('[data-testid="mistake-card-mq1"]'));

		await click('[data-testid="mistakes-filter-resolved"]');
		assert.equal(document.querySelectorAll('[data-testid^="mistake-card-"]').length, 1);
		assert.ok(document.querySelector('[data-testid="mistake-card-mq2"]'));
	});

	it("点击立即重练自动收起解法防泄题，并零密钥完成 start -> answer 同步已解决状态", async () => {
		let resolvedM1 = false;
		const commands: LearningCommand[] = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				return Response.json(makeMistakeSnapshot({ resolvedM1 }));
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			commands.push(cmd);
			if (cmd.action === "start") {
				return Response.json({ sessionId: `retry-${cmd.questionId}` });
			}
			if (cmd.action === "answer") {
				resolvedM1 = true;
				return Response.json({
					attempt: {
						id: "att-m1-retry",
						at: 1700003000000,
						questionId: "mq1",
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: true,
						assistance: "none",
						kind: "review",
						explanation: "正确！去心邻域内成立。",
					},
				});
			}
			return Response.json({});
		};

		await mount(<MistakeBook fetchImpl={fetchMock} />);
		// 先展开解法，再点“立即重练”，解法必须被自动收起避免泄题
		await click('[data-testid="mistake-toggle-solution-mq1"]');
		assert.ok(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'));

		await click('[data-testid="mistake-retry-btn-mq1"]');
		assert.equal(
			document.querySelector('[data-testid="mistake-solution-panel-mq1"]'),
			null,
			"进入立即重练时应自动收起正确解法防止泄题",
		);
		assert.ok(document.querySelector('[data-testid="mistake-inline-practice-mq1"]'));
		const embeddedPractice = document.querySelector<HTMLElement>(
			'[data-testid="mistake-inline-practice-mq1"] [data-testid="review-practice-card"]',
		);
		assert.equal(embeddedPractice?.getAttribute("data-embedded"), "true");
		assert.ok(!embeddedPractice?.className.includes("rounded-xl"), "页内重练不再卡片套卡片");

		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');

		assert.deepEqual(
			commands.map((c) => c.action),
			["start", "answer"],
		);
		assert.match(
			document.querySelector('[data-testid="mistake-status-mq1"]')?.textContent ?? "",
			/已解决/,
			"重练答对后应刷新快照并将错题标记为已解决",
		);
	});

	it("点击练一道变式严格先 generate 再刷新再 start，失败时在卡片内报错", async () => {
		const trace: string[] = [];
		const variant: PracticeQuestion = {
			id: "mq1-var",
			topicId: "t1",
			prompt: "变式：若 x→0 时 f(x) 极限为 2，那么在 0 的某个去心邻域内 f(x) 必然大于 1 吗？",
			options: ["必然大于 1", "不一定"],
			source: "generated",
			hasHint: true,
		};
		let created = false;
		let failFirst = true;

		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				trace.push("GET");
				return Response.json(makeMistakeSnapshot({ variant: created ? variant : undefined }));
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			trace.push(cmd.action);
			if (cmd.action === "generate") {
				assert.equal(cmd.topicId, "t1");
				assert.equal(cmd.variantOf, "mq1");
				if (failFirst) {
					failFirst = false;
					return Response.json({ error: "生成变式需要配置模型密钥" }, { status: 400 });
				}
				created = true;
				return Response.json({ questionId: variant.id });
			}
			if (cmd.action === "start") {
				return Response.json({ sessionId: `sess-${cmd.questionId}` });
			}
			return Response.json({});
		};

		await mount(<MistakeBook fetchImpl={fetchMock} />);
		await click('[data-testid="mistake-variant-btn-mq1"]');
		assert.match(
			document.querySelector('[data-testid="mistake-variant-error-mq1"]')?.textContent ?? "",
			/生成变式需要配置模型密钥/,
		);

		await click('[data-testid="mistake-variant-btn-mq1"]');
		assert.match(
			document.querySelector('[data-testid="mistake-inline-practice-mq1"]')?.textContent ?? "",
			/变式：若 x→0/,
		);
		const genIdx = trace.lastIndexOf("generate");
		const startIdx = trace.lastIndexOf("start");
		assert.ok(genIdx >= 0 && startIdx > genIdx, `期望先 generate 再 start，实际: ${trace.join(" -> ")}`);
	});
});

describe("MistakesPage server route contract", () => {
	it("私有模式向 HuoranPageShell 传入 active=/mistakes 并透传筛选参数；公开模式重定向 /demo", async () => {
		const saved = {
			LH_PUBLIC_DEMO: process.env.LH_PUBLIC_DEMO,
			VERCEL: process.env.VERCEL,
			VERCEL_ENV: process.env.VERCEL_ENV,
		};
		try {
			delete process.env.LH_PUBLIC_DEMO;
			delete process.env.VERCEL;
			delete process.env.VERCEL_ENV;

			const element = await MistakesPage({
				searchParams: Promise.resolve({ status: "open", course: "c1", topic: "t1", q: "极限" }),
			});
			assert.equal((element.props as { active?: string }).active, "/mistakes");
			const children = React.Children.toArray((element.props as { children?: React.ReactNode }).children);
			const bookEl = children.find(
				(child) => React.isValidElement(child) && "initialFilter" in (child.props as Record<string, unknown>),
			) as React.ReactElement<{ initialFilter?: Record<string, unknown> }> | undefined;
			assert.ok(bookEl, "页面应渲染 MistakeBook");
			assert.deepEqual(bookEl.props.initialFilter, {
				status: "open",
				courseId: "c1",
				topicId: "t1",
				query: "极限",
			});

			process.env.LH_PUBLIC_DEMO = "1";
			let awaited = false;
			const guardedSearch = new Proxy(Promise.resolve({ status: "open" }), {
				get(target, prop, receiver) {
					if (prop === "then") awaited = true;
					const member = Reflect.get(target, prop, receiver);
					return typeof member === "function" ? member.bind(target) : member;
				},
			});
			await assert.rejects(
				() => MistakesPage({ searchParams: guardedSearch }),
				(error: unknown) => {
					assert.ok(error instanceof Error);
					assert.equal(error.message, "NEXT_REDIRECT");
					assert.equal((error as Error & { digest?: string }).digest, "NEXT_REDIRECT;replace;/demo;307;");
					return true;
				},
			);
			assert.equal(awaited, false, "公开示范模式下应在解析 searchParams 之前拦截重定向");
		} finally {
			for (const [key, prev] of Object.entries(saved)) {
				if (prev === undefined) delete process.env[key];
				else process.env[key] = prev;
			}
		}
	});
});
