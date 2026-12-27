import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { GradedAttempt, LearningCommand, LearningSnapshot, PracticeQuestion } from "../src/core/index.ts";
import { MistakeBook } from "../components/huoran/mistake-book.tsx";
import { QuestionPause } from "../components/huoran/question-pause.tsx";
import {
	buildMistakeViewItems,
	countMistakeStatuses,
	countRepeatedErrorReason,
	deriveMistakeStatus,
	filterMistakeItems,
	parseMistakeQuery,
	type GradedAttemptWithErrorPattern,
} from "../components/huoran/mistake-model.ts";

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

async function setTextareaValue(selector: string, value: string) {
	const el = document.querySelector<HTMLTextAreaElement>(selector);
	assert.ok(el, `期望找到输入框: ${selector}`);
	await act(async () => {
		const protoSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
		if (protoSetter) protoSetter.call(el, value);
		else el.value = value;
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
}

/** 从请求体读取动作名；测试用它区分查看记录与原有学习命令。 */
function learningActionOf(init?: RequestInit): string | undefined {
	if (!init?.body) return undefined;
	try {
		const parsed = JSON.parse(String(init.body)) as { action?: unknown };
		return typeof parsed.action === "string" ? parsed.action : undefined;
	} catch {
		return undefined;
	}
}

function requestUrlOf(input: RequestInfo | URL): string {
	return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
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


function makeThreeStateSnapshot(): LearningSnapshot {
	const base = makeMistakeSnapshot();
	const [q1, q2] = base.questions;
	const q3: PracticeQuestion = {
		id: "mq3",
		topicId: "t3",
		prompt: "定积分与不定积分的关系是什么？",
		options: ["定积分是一个数", "两者完全相同", "定积分没有几何意义", "不定积分一定存在"],
		source: "course",
		hasHint: false,
	};
	const wrongOld: GradedAttempt = {
		id: "att-q1-old",
		at: 1700000001000,
		questionId: "mq1",
		topicId: "t1",
		choice: 1,
		answer: 0,
		correct: false,
		assistance: "none",
		kind: "practice",
		error: "混淆了极限定义与连续定义，保号性只看去心邻域。",
		explanation: "解析",
	};
	const wrongLatest: GradedAttempt = {
		...wrongOld,
		id: "att-q1-latest",
		at: 1700000002000,
		choice: 2,
	};
	const hintCorrect: GradedAttempt = {
		id: "att-q1-hint",
		at: 1700000003000,
		questionId: "mq1",
		topicId: "t1",
		choice: 0,
		answer: 0,
		correct: true,
		assistance: "hint",
		kind: "practice",
		explanation: "看提示后答对",
	};
	const q2Wrong: GradedAttempt = {
		id: "att-q2-wrong",
		at: 1700000001000,
		questionId: "mq2",
		topicId: "t2",
		choice: 0,
		answer: 1,
		correct: false,
		assistance: "none",
		kind: "practice",
		error: "把奇异矩阵和非奇异矩阵说反了。",
		explanation: "解析",
	};
	const q2Independent: GradedAttempt = {
		id: "att-q2-independent",
		at: 1700000004000,
		questionId: "mq2",
		topicId: "t2",
		choice: 1,
		answer: 1,
		correct: true,
		assistance: "none",
		kind: "practice",
		explanation: "独立答对",
	};
	const q3Wrong: GradedAttempt = {
		id: "att-q3-wrong",
		at: 1700000001000,
		questionId: "mq3",
		topicId: "t3",
		choice: 0,
		answer: 1,
		correct: false,
		assistance: "none",
		kind: "practice",
		error: "混淆定积分与不定积分。",
		explanation: "解析",
	};
	const q3Correct: GradedAttempt = {
		id: "att-q3-correct",
		at: 1700000005000,
		questionId: "mq3",
		topicId: "t3",
		choice: 1,
		answer: 1,
		correct: true,
		assistance: "none",
		kind: "review",
		explanation: "独立答对",
	};
	return {
		...base,
		questions: [q1!, q2!, q3],
		topics: [
			...base.topics,
			{
				id: "t3",
				courseId: "c2",
				title: "定积分",
				stage: "mastered",
				attempts: 2,
				independentCorrect: 1,
				activeErrors: 0,
				reason: "稳定掌握",
				prerequisites: [],
			},
		],
		mistakes: [
			{
				question: q1!,
				attempt: wrongLatest,
				history: [wrongOld, wrongLatest, hintCorrect],
			},
			{
				question: q2!,
				attempt: q2Wrong,
				history: [q2Wrong, q2Independent],
			},
			{
				question: q3,
				attempt: q3Wrong,
				history: [q3Wrong, q3Correct],
				resolvedAt: 1700000006000,
			},
		],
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

	it("未主动展开前严格不泄题；点击展开后呈现我的答案/思路、可能的原因、正确解法与复习历史", async () => {
		const snapshot = makeMistakeSnapshot();
		const fetchMock: typeof fetch = async (_input, init) =>
			learningActionOf(init) === "view-mistake" ? Response.json({ viewed: true }) : Response.json(snapshot);
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		// 待解决排在已解决前面
		const cards = [...document.querySelectorAll<HTMLElement>('[data-testid^="mistake-card-"]')];
		assert.deepEqual(
			cards.map((card) => card.getAttribute("data-testid")),
			["mistake-card-mq1", "mistake-card-mq2"],
		);
		assert.match(document.querySelector('[data-testid="mistake-status-mq1"]')?.textContent ?? "", /待订正/);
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
			"可能的原因使用正文可读字号",
		);
		assert.match(solutionPanel.textContent ?? "", /当时的选择/);
		assert.doesNotMatch(solutionPanel.textContent ?? "", /上次答错选择|上次选择/);
		assert.match(solutionPanel.textContent ?? "", /可能的原因/);
		assert.doesNotMatch(solutionPanel.textContent ?? "", /错误原因|错因提示/);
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

	it("错题卡仅凭可信 materialRef 显示看原文链接并保留原纯文本出处，旧数据不猜 citation", async () => {
		const snapshot = makeMistakeSnapshot();
		Object.assign(snapshot.mistakes[0]!.question, {
			materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
		});
		Object.assign(snapshot.mistakes[1]!.question, {
			citation: "线性代数第 2 章",
			materialRef: { id: "mat-la", line: 2 },
		});
		const fetchMock: typeof fetch = async () => Response.json(snapshot);
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		const link = document.querySelector<HTMLAnchorElement>('[data-testid="mistake-material-link-mq1"]');
		assert.ok(link, "错题应提供可点击的看原文入口");
		assert.equal(link.tagName, "A");
		assert.match(link.textContent ?? "", /看原文/);
		assert.equal(link.getAttribute("href"), "/materials?id=mat-calc&line=6&page=2&revision=rev_calc_2");
		assert.notEqual(link.getAttribute("tabindex"), "-1", "原文入口必须可键盘聚焦");
		assert.match(
			document.querySelector('[data-testid="mistake-card-mq1"]')!.textContent ?? "",
			/出处：高等数学第 1 章/,
			"原纯文本出处必须保留",
		);

		assert.equal(document.querySelector('[data-testid="mistake-material-link-mq2"]'), null);
		const card2Text = document.querySelector('[data-testid="mistake-card-mq2"]')!.textContent ?? "";
		assert.match(card2Text, /出处：线性代数第 2 章/);
		assert.ok(!card2Text.includes("看原文"), "缺 revision 或仅 citation 不得生成链接");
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

	it("按待订正 / 已解决状态筛选正常工作", async () => {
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
			if (learningActionOf(init) === "view-mistake") return Response.json({ viewed: true });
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

describe("错题查看记录与 24 小时内重练防误判", () => {
	it("默认与收起不发查看请求；明确展开先记录成功再显示并提示 24 小时内重练不算独立", async () => {
		const snapshot = makeMistakeSnapshot();
		const viewRequests: Array<{
			url: string;
			method: string;
			body: unknown;
			contentType: string | undefined;
		}> = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (learningActionOf(init) === "view-mistake") {
				viewRequests.push({
					url: requestUrlOf(input),
					method: init?.method ?? "GET",
					body: JSON.parse(String(init?.body)),
					contentType: (init?.headers as Record<string, string> | undefined)?.["content-type"],
				});
				return Response.json({ viewed: true });
			}
			return Response.json(snapshot);
		};
		await mount(<MistakeBook fetchImpl={fetchMock} />);
		assert.equal(viewRequests.length, 0, "默认不记录查看");
		assert.equal(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'), null);

		await click('[data-testid="mistake-toggle-solution-mq1"]');
		assert.deepEqual(viewRequests, [{
			url: "/api/huoran/learning",
			method: "POST",
			body: { action: "view-mistake", questionId: "mq1", section: "solution" },
			contentType: "application/json",
		}]);
		assert.ok(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'));
		assert.match(
			document.querySelector('[data-testid="mistake-view-notice-mq1"]')?.textContent ?? "",
			/接下来 24 小时内重练这道题，不算独立作答/,
		);

		await click('[data-testid="mistake-toggle-solution-mq1"]');
		assert.equal(viewRequests.length, 1, "收起不发请求");
		assert.equal(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'), null);
		assert.equal(document.querySelector('[data-testid="mistake-view-notice-mq1"]'), null);

		await click('[data-testid="mistake-toggle-history-mq2"]');
		assert.equal(viewRequests.length, 2);
		assert.deepEqual(viewRequests[1]?.body, {
			action: "view-mistake",
			questionId: "mq2",
			section: "history",
		});
		assert.ok(document.querySelector('[data-testid="mistake-history-panel-mq2"]'));
		assert.match(
			document.querySelector('[data-testid="mistake-view-notice-mq2"]')?.textContent ?? "",
			/接下来 24 小时内重练这道题，不算独立作答/,
		);
	});

	it("查看记录成功前不静默展开，也不提前泄露解析与错因标签", async () => {
		const snapshot = makeMistakeSnapshot();
		Object.assign(snapshot.mistakes[0]!.attempt, { errorPattern: "私有错因标签" });
		let resolveView!: (response: Response) => void;
		const pendingView = new Promise<Response>((resolve) => {
			resolveView = resolve;
		});
		const fetchMock: typeof fetch = async (_input, init) =>
			learningActionOf(init) === "view-mistake" ? pendingView : Response.json(snapshot);
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		await click('[data-testid="mistake-toggle-solution-mq1"]');
		assert.equal(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'), null);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="mistake-toggle-solution-mq1"]')?.disabled,
			true,
		);
		assert.ok(!document.body.innerHTML.includes("保密解析_保号性依据极限"));
		assert.ok(!document.body.innerHTML.includes("私有错因标签"));

		await act(async () => {
			resolveView(Response.json({ viewed: true }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.ok(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'));
		assert.match(
			document.querySelector('[data-testid="mistake-error-pattern-mq1"]')?.textContent ?? "",
			/私有错因标签/,
		);
	});

	it("HTTP/网络/响应异常均给中文短提示与重试入口，不展开、不丢草稿，重试成功后才展开", async () => {
		const snapshot = makeMistakeSnapshot();
		let viewAttempts = 0;
		const fetchMock: typeof fetch = async (_input, init) => {
			const action = learningActionOf(init);
			if (action === "view-mistake") {
				viewAttempts += 1;
				if (viewAttempts === 1) return Response.json({ error: "服务端内部敏感错误" }, { status: 500 });
				if (viewAttempts === 2) throw new TypeError("network down");
				if (viewAttempts === 3) return Response.json({ viewed: false });
				return Response.json({ viewed: true });
			}
			if (action === "start") return Response.json({ sessionId: "retry-draft" });
			return Response.json(snapshot);
		};
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		await click('[data-testid="mistake-retry-btn-mq1"]');
		await click('[data-testid="practice-option-2"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "保留我的推导草稿");

		for (const expectedAttempts of [1, 2, 3]) {
			await click('[data-testid="mistake-toggle-solution-mq1"]');
			assert.equal(viewAttempts, expectedAttempts);
			assert.equal(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'), null);
			const alert = document.querySelector<HTMLElement>('[data-testid="mistake-view-error-mq1"]');
			assert.ok(alert, "失败时必须出现可感知的错误提示");
			assert.match(alert.textContent ?? "", /暂时无法记录查看，内容未展开，请重试/);
			assert.ok(!(alert.textContent ?? "").includes("内部敏感错误"), "不得透出服务端原始错误");
			assert.ok(document.querySelector('[data-testid="mistake-view-retry-mq1"]'), "必须提供重试入口");
			assert.equal(
				document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
				"保留我的推导草稿",
				"查看失败或重试不得丢掉重练草稿",
			);
			assert.equal(
				document.querySelector('[data-testid="practice-option-2"]')?.getAttribute("aria-checked"),
				"true",
			);
		}

		await click('[data-testid="mistake-view-retry-mq1"]');
		assert.equal(viewAttempts, 4);
		assert.ok(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'));
		assert.equal(document.querySelector('[data-testid="mistake-view-error-mq1"]'), null);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"保留我的推导草稿",
		);
	});

	it("防双击与异步串题：请求中锁定按钮，开始重练后迟到响应不展开，各题互不影响", async () => {
		const snapshot = makeMistakeSnapshot();
		const viewResolvers = new Map<string, (response: Response) => void>();
		const viewCalls: Array<{ questionId: string; section: string }> = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			const action = learningActionOf(init);
			if (action === "view-mistake") {
				const body = JSON.parse(String(init?.body)) as { questionId: string; section: string };
				viewCalls.push({ questionId: body.questionId, section: body.section });
				return new Promise<Response>((resolve) => {
					viewResolvers.set(`${body.questionId}:${body.section}`, resolve);
				});
			}
			if (action === "start") return Response.json({ sessionId: "retry-pending" });
			return Response.json(snapshot);
		};
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		const toggle = document.querySelector<HTMLButtonElement>('[data-testid="mistake-toggle-solution-mq1"]');
		assert.ok(toggle);
		await act(async () => {
			toggle.click();
			toggle.click();
		});
		assert.equal(viewCalls.length, 1, "双击只发一次查看请求");
		assert.equal(toggle.disabled, true);
		assert.equal(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'), null);

		await click('[data-testid="mistake-retry-btn-mq1"]');
		assert.ok(document.querySelector('[data-testid="mistake-inline-practice-mq1"]'));
		await act(async () => {
			viewResolvers.get("mq1:solution")!(Response.json({ viewed: true }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(
			document.querySelector('[data-testid="mistake-solution-panel-mq1"]'),
			null,
			"已开始重练后迟到的成功响应不得重新展开解析",
		);
		assert.ok(document.querySelector('[data-testid="mistake-inline-practice-mq1"]'));

		await click('[data-testid="mistake-toggle-history-mq2"]');
		assert.deepEqual(viewCalls.at(-1), { questionId: "mq2", section: "history" });
		assert.equal(document.querySelector('[data-testid="mistake-history-panel-mq2"]'), null);
		await act(async () => {
			viewResolvers.get("mq2:history")!(Response.json({ viewed: true }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.ok(document.querySelector('[data-testid="mistake-history-panel-mq2"]'));
		assert.equal(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'), null);
	});

	it("借助帮助答对后保留原误区与标签，明确提示还需独立订正且不声称又答错", async () => {
		const base = makeMistakeSnapshot();
		const wrong: GradedAttemptWithErrorPattern = {
			...base.mistakes[0]!.attempt,
			errorPattern: "漏乘内层导数",
		};
		const helped: GradedAttempt = {
			...wrong,
			id: "att-helped-hint",
			at: wrong.at + 1000,
			choice: 0,
			correct: true,
			assistance: "hint",
			reasoning: "看提示后答对",
		};
		const snapshot: LearningSnapshot = {
			...base,
			mistakes: [{
				question: base.mistakes[0]!.question,
				attempt: wrong,
				history: [wrong, helped],
			}],
		};
		const fetchMock: typeof fetch = async (_input, init) =>
			learningActionOf(init) === "view-mistake" ? Response.json({ viewed: true }) : Response.json(snapshot);
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		assert.match(document.querySelector('[data-testid="mistake-status-mq1"]')?.textContent ?? "", /待订正/);
		const cardText = document.querySelector('[data-testid="mistake-card-mq1"]')?.textContent ?? "";
		assert.ok(!cardText.includes("又答错"));
		const helpedNote = document.querySelector('[data-testid="mistake-helped-note-mq1"]')?.textContent ?? "";
		assert.match(helpedNote, /借助提示、解法或 24 小时内重做后答对/);
		assert.match(helpedNote, /之后还需独立答对一次才算订正/);
		assert.doesNotMatch(helpedNote, /帮助下/);

		await click('[data-testid="mistake-toggle-solution-mq1"]');
		const panelText = document.querySelector('[data-testid="mistake-solution-panel-mq1"]')?.textContent ?? "";
		assert.match(panelText, /当时的选择/);
		assert.doesNotMatch(panelText, /上次答错选择|上次选择/);
		assert.match(panelText, /错因标签：漏乘内层导数/);
		assert.match(panelText, /混淆了极限定义与连续定义/);
	});
});

describe("错题三态与重复错因契约", () => {
	it("按 history 推导待订正 / 已订正·待复习 / 已解决，提示与看答案不算独立", () => {
		const snapshot = makeThreeStateSnapshot();
		const items = buildMistakeViewItems(snapshot);
		assert.deepEqual(
			items.map((item) => [item.mistake.question.id, item.status]),
			[
				["mq1", "pending"],
				["mq2", "reviewing"],
				["mq3", "resolved"],
			],
		);
		assert.equal(items[0]?.repeatedErrorCount, 2, "同一错因出现两次应计数");
		assert.equal(items[1]?.repeatedErrorCount, 1, "单次错因不重复计数");
		assert.deepEqual(countMistakeStatuses(items), {
			all: 3,
			open: 1,
			reviewing: 1,
			resolved: 1,
			paused: 0,
		});

		const filterBase = { courseId: "", topicId: "", query: "" };
		assert.deepEqual(
			filterMistakeItems(items, { ...filterBase, status: "open" }).map((item) => item.mistake.question.id),
			["mq1"],
		);
		assert.deepEqual(
			filterMistakeItems(items, { ...filterBase, status: "reviewing" }).map((item) => item.mistake.question.id),
			["mq2"],
		);
		assert.deepEqual(
			filterMistakeItems(items, { ...filterBase, status: "resolved" }).map((item) => item.mistake.question.id),
			["mq3"],
		);
		assert.equal(parseMistakeQuery({ status: "reviewing" }).status, "reviewing");
		assert.equal(parseMistakeQuery({ status: "pending" }).status, "open");
	});

	it("只有一道题时反复看答案答对仍属待订正，不被当成独立通过", () => {
		const base = makeMistakeSnapshot();
		const wrong = base.mistakes[0]!.attempt;
		const solutionCorrect: GradedAttempt = {
			id: "att-solution-1",
			at: wrong.at + 1000,
			questionId: "mq1",
			topicId: "t1",
			choice: 0,
			answer: 0,
			correct: true,
			assistance: "solution",
			kind: "practice",
			explanation: "看答案后答对",
		};
		const repeatedSolution: GradedAttempt = {
			...solutionCorrect,
			id: "att-solution-2",
			at: wrong.at + 2000,
		};
		const mistake = {
			question: base.mistakes[0]!.question,
			attempt: wrong,
			history: [wrong, solutionCorrect, repeatedSolution],
		};
		assert.equal(deriveMistakeStatus(mistake), "pending");
		assert.equal(
			deriveMistakeStatus({
				...mistake,
				history: [...mistake.history, { ...solutionCorrect, id: "att-hint", assistance: "hint" }],
			}),
			"pending",
		);
		assert.equal(
			deriveMistakeStatus({
				...mistake,
				history: [wrong, { ...solutionCorrect, id: "att-repeat", assistance: "repeat" }],
			}),
			"pending",
			"24 小时内重做即使答对也不算独立订正",
		);
		assert.equal(countRepeatedErrorReason(mistake.history, wrong.error), 1);
	});

	it("24 小时内重做在错题本中标为重做，不冒充查看解法或使用提示", async () => {
		const base = makeMistakeSnapshot();
		const wrong = base.mistakes[0]!.attempt;
		const repeatCorrect: GradedAttempt = {
			...wrong,
			id: "att-repeat-correct",
			at: wrong.at + 2000,
			choice: 0,
			answer: 0,
			correct: true,
			assistance: "repeat",
			reasoning: "重做时独立推导",
			explanation: "重做后答对。",
		};
		const snapshot: LearningSnapshot = {
			...base,
			mistakes: [
				{
					question: base.mistakes[0]!.question,
					attempt: wrong,
					history: [wrong, repeatCorrect],
				},
			],
		};
		const fetchMock: typeof fetch = async (_input, init) =>
			learningActionOf(init) === "view-mistake" ? Response.json({ viewed: true }) : Response.json(snapshot);
		await mount(<MistakeBook fetchImpl={fetchMock} />);
		assert.match(document.querySelector('[data-testid="mistake-status-mq1"]')?.textContent ?? "", /待订正/);
		await click('[data-testid="mistake-toggle-history-mq1"]');
		const historyPanel = document.querySelector<HTMLElement>('[data-testid="mistake-history-panel-mq1"]');
		assert.ok(historyPanel);
		assert.match(historyPanel.textContent ?? "", /24 小时内重做/);
		assert.doesNotMatch(historyPanel.textContent ?? "", /查看过解法|使用过提示/);
	});

	it("错题卡片展示三态、重复错因次数与一键变式入口，并可按待复习筛选", async () => {
		const fetchMock: typeof fetch = async () => Response.json(makeThreeStateSnapshot());
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		assert.equal(document.querySelector('[data-testid="mistake-card-mq1"]')?.getAttribute("data-status"), "pending");
		assert.equal(document.querySelector('[data-testid="mistake-card-mq2"]')?.getAttribute("data-status"), "reviewing");
		assert.equal(document.querySelector('[data-testid="mistake-card-mq3"]')?.getAttribute("data-status"), "resolved");
		assert.match(document.querySelector('[data-testid="mistake-status-mq1"]')?.textContent ?? "", /待订正/);
		assert.match(document.querySelector('[data-testid="mistake-status-mq2"]')?.textContent ?? "", /已订正·待复习/);
		assert.match(document.querySelector('[data-testid="mistake-status-mq3"]')?.textContent ?? "", /已解决/);
		assert.match(
			document.querySelector('[data-testid="mistake-repeat-error-mq1"]')?.textContent ?? "",
			/同一错因已出现 2 次/,
		);
		assert.equal(document.querySelector('[data-testid="mistake-repeat-error-mq2"]'), null);
		// 重复错因仍不泄题：展开前不出现错因正文
		assert.ok(!document.body.textContent!.includes("混淆了极限定义与连续定义"));
		const variantButton = document.querySelector<HTMLButtonElement>('[data-testid="mistake-variant-btn-mq1"]');
		assert.ok(variantButton, "每条错题保留一键变式入口");
		assert.match(variantButton.textContent ?? "", /练一道变式/);

		await click('[data-testid="mistakes-filter-reviewing"]');
		assert.equal(document.querySelectorAll('[data-testid^="mistake-card-"]').length, 1);
		assert.ok(document.querySelector('[data-testid="mistake-card-mq2"]'));
		await click('[data-testid="mistakes-filter-open"]');
		assert.equal(document.querySelectorAll('[data-testid^="mistake-card-"]').length, 1);
		assert.ok(document.querySelector('[data-testid="mistake-card-mq1"]'));
	});

	it("单题重练看过解法后答对刷新快照仍保持待订正", async () => {
		const base = makeMistakeSnapshot();
		const wrong = base.mistakes[0]!.attempt;
		let solutionHistory: GradedAttempt[] = [wrong];
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				const snapshot = makeMistakeSnapshot();
				snapshot.mistakes = [
					{
						question: base.mistakes[0]!.question,
						attempt: wrong,
						history: solutionHistory,
					},
				];
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "solution") {
				return Response.json({ solution: { answer: 0, explanation: "看答案。" } });
			}
			if (cmd.action === "answer") {
				const attempt: GradedAttempt = {
					id: "att-inline-solution",
					at: wrong.at + 3000,
					questionId: "mq1",
					topicId: "t1",
					choice: cmd.choice,
					answer: 0,
					correct: true,
					assistance: "solution",
					kind: "practice",
					explanation: "看答案后答对",
				};
				solutionHistory = [wrong, attempt];
				return Response.json({ attempt });
			}
			return Response.json({});
		};

		await mount(<MistakeBook fetchImpl={fetchMock} />);
		for (let round = 0; round < 2; round += 1) {
			await click('[data-testid="mistake-retry-btn-mq1"]');
			await click('[data-testid="practice-solution-btn"]');
			await click('[data-testid="practice-option-0"]');
			await click('[data-testid="practice-submit-btn"]');
			assert.match(
				document.querySelector('[data-testid="mistake-status-mq1"]')?.textContent ?? "",
				/待订正/,
				"看过答案的重复作答不得变成已订正或已解决",
			);
			assert.equal(
				document.querySelector('[data-testid="mistake-card-mq1"]')?.getAttribute("data-status"),
				"pending",
			);
		}
	});
});

describe("错题本同知识点跨题错因标签", () => {
	const chainCourse = { id: "course-calc", title: "高等数学", goal: "", minutes: 10, createdAt: 1 };

	function makeTopic(id = "topic-chain", courseId = "course-calc", title = "链式法则") {
		return {
			id,
			courseId,
			title,
			stage: "guided" as const,
			attempts: 1,
			independentCorrect: 0,
			activeErrors: 1,
			reason: "",
			prerequisites: [],
		};
	}

	function makeQuestion(id: string, topicId = "topic-chain"): PracticeQuestion {
		return {
			id,
			topicId,
			prompt: `求复合函数的导数（题目 ${id}）`,
			options: ["正确选项", "第一干扰项", "第二干扰项", "第三干扰项"],
			source: "course",
			hasHint: false,
		};
	}

	function makeAttempt(input: {
		id: string;
		questionId: string;
		topicId?: string;
		at: number;
		choice?: number;
		error?: string;
		errorPattern?: string;
		correct?: boolean;
		assistance?: GradedAttempt["assistance"];
	}): GradedAttemptWithErrorPattern {
		return {
			id: input.id,
			at: input.at,
			questionId: input.questionId,
			topicId: input.topicId ?? "topic-chain",
			choice: input.choice ?? 1,
			answer: 0,
			correct: input.correct ?? false,
			assistance: input.assistance ?? "none",
			kind: "practice",
			...(input.error !== undefined ? { error: input.error } : {}),
			...(input.errorPattern !== undefined ? { errorPattern: input.errorPattern } : {}),
			explanation: `解析_${input.id}`,
		};
	}

	function makePatternSnapshot(options: {
		mistakes: Array<{
			question: PracticeQuestion;
			attempt: GradedAttemptWithErrorPattern;
			history: GradedAttemptWithErrorPattern[];
			resolvedAt?: number;
		}>;
		topics?: ReturnType<typeof makeTopic>[];
		courses?: Array<typeof chainCourse>;
		questions?: PracticeQuestion[];
	}): LearningSnapshot {
		return {
			courses: options.courses ?? [chainCourse],
			topics: options.topics ?? [makeTopic()],
			questions: options.questions ?? options.mistakes.map((entry) => entry.question),
			mistakes: options.mistakes,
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

	it("实测：3 道不同待订正原题同标签只在最近一题提示，去外部空白完全等值且不猜相似描述", () => {
		const q1 = makeQuestion("chain-1");
		const q2 = makeQuestion("chain-2");
		const q3 = makeQuestion("chain-3");
		const q4 = makeQuestion("chain-4");
		const oldQ1 = makeAttempt({ id: "att-chain-1-old", questionId: q1.id, at: 400, errorPattern: "符号错误" });
		const w1 = makeAttempt({ id: "att-chain-1", questionId: q1.id, at: 1000, errorPattern: "漏乘内层导数" });
		const oldQ2 = makeAttempt({ id: "att-chain-2-old", questionId: q2.id, at: 500, errorPattern: "漏乘内层导" });
		const w2 = makeAttempt({ id: "att-chain-2", questionId: q2.id, at: 2000, errorPattern: "  漏乘内层导数 \n" });
		const w3 = makeAttempt({ id: "att-chain-3", questionId: q3.id, at: 3000, errorPattern: "漏乘内层导数" });
		const w4 = makeAttempt({ id: "att-chain-4", questionId: q4.id, at: 4000, errorPattern: "漏乘内层导数。" });
		const snapshot = makePatternSnapshot({
			mistakes: [
				{ question: q1, attempt: w1, history: [oldQ1, w1] },
				{ question: q2, attempt: w2, history: [oldQ2, w2] },
				{ question: q3, attempt: w3, history: [w3] },
				{ question: q4, attempt: w4, history: [w4] },
			],
		});

		const items = buildMistakeViewItems(snapshot);
		const byId = new Map(items.map((item) => [item.mistake.question.id, item]));
		assert.deepEqual(
			byId.get("chain-3")?.sharedErrorPattern,
			{ pattern: "漏乘内层导数", questionCount: 3 },
			"3 道不同题完全等值时仅在最近一题给出数量提示",
		);
		assert.equal(byId.get("chain-1")?.sharedErrorPattern, undefined);
		assert.equal(byId.get("chain-2")?.sharedErrorPattern, undefined);
		assert.equal(
			byId.get("chain-4")?.sharedErrorPattern,
			undefined,
			"多一个句号也必须是不同标签，绝不能按相似描述猜测",
		);
		assert.equal(byId.get("chain-2")?.errorPattern, "漏乘内层导数", "只去外部空白");
		assert.equal(
			byId.get("chain-1")?.errorPattern,
			"漏乘内层导数",
			"每题只看最新一次选择，不沿用更早的旧错因",
		);
	});

	it("过滤：只统计仍待独立订正的原题，排除已订正待复习/已解决/跨课/其它知识点/同题重复，且按标签可检索", () => {
		const q1 = makeQuestion("filter-1", "topic-chain");
		const q2 = makeQuestion("filter-2", "topic-chain");
		const q3 = makeQuestion("filter-3", "topic-chain");
		const q4 = makeQuestion("filter-4", "topic-chain");
		const q5 = makeQuestion("filter-5", "topic-other");
		const q6 = makeQuestion("filter-6", "topic-chain-c2");
		const w1 = makeAttempt({ id: "att-f1", questionId: q1.id, at: 1000, errorPattern: "漏乘内层导数" });
		const w2 = makeAttempt({ id: "att-f2", questionId: q2.id, at: 2000, errorPattern: "漏乘内层导数" });
		const w3 = makeAttempt({ id: "att-f3", questionId: q3.id, at: 3000, errorPattern: "漏乘内层导数" });
		const ok3 = makeAttempt({
			id: "att-f3-ok",
			questionId: q3.id,
			at: 3500,
			choice: 0,
			correct: true,
		});
		const w4 = makeAttempt({ id: "att-f4", questionId: q4.id, at: 4000, errorPattern: "漏乘内层导数" });
		const w5 = makeAttempt({ id: "att-f5", questionId: q5.id, topicId: "topic-other", at: 5000, errorPattern: "漏乘内层导数" });
		const w6 = makeAttempt({ id: "att-f6", questionId: q6.id, topicId: "topic-chain-c2", at: 6000, errorPattern: "漏乘内层导数" });
		const q7 = makeQuestion("filter-7", "topic-chain");
		const w7 = makeAttempt({ id: "att-f7", questionId: q7.id, at: 3700, errorPattern: "漏乘内层导数" });
		const hintCorrect7 = makeAttempt({
			id: "att-f7-hint",
			questionId: q7.id,
			at: 3800,
			choice: 0,
			correct: true,
			assistance: "hint",
		});
		const snapshot = makePatternSnapshot({
			topics: [
				makeTopic("topic-chain", "course-calc", "链式法则"),
				makeTopic("topic-other", "course-calc", "乘积法则"),
				makeTopic("topic-chain-c2", "course-algebra", "链式法则"),
			],
			courses: [
				chainCourse,
				{ id: "course-algebra", title: "线性代数", goal: "", minutes: 10, createdAt: 2 },
			],
			mistakes: [
				{ question: q1, attempt: w1, history: [w1] },
				{ question: q2, attempt: w2, history: [w2] },
				{ question: q3, attempt: w3, history: [w3, ok3] },
				{ question: q4, attempt: w4, history: [w4], resolvedAt: 4500 },
				{ question: q5, attempt: w5, history: [w5] },
				{ question: q6, attempt: w6, history: [w6] },
				{ question: q7, attempt: w7, history: [w7, hintCorrect7] },
			],
		});

		const items = buildMistakeViewItems(snapshot);
		const byId = new Map(items.map((item) => [item.mistake.question.id, item]));
		assert.equal(byId.get("filter-3")?.status, "reviewing");
		assert.equal(byId.get("filter-4")?.status, "resolved");
		assert.equal(byId.get("filter-7")?.status, "pending");
		assert.equal(
			byId.get("filter-7")?.errorPattern,
			"漏乘内层导数",
			"仅看提示答对仍待订正：以最近一次答错的原题及其标签为准，原误区不消失",
		);
		assert.equal(byId.get("filter-7")?.helpedCorrect, true);
		assert.equal(byId.get("filter-1")?.helpedCorrect, false);
		assert.equal(byId.get("filter-3")?.helpedCorrect, false, "已独立订正的题不再提示借助帮助");
		assert.deepEqual(
			byId.get("filter-7")?.sharedErrorPattern,
			{ pattern: "漏乘内层导数", questionCount: 3 },
			"filter-1/2/7 仍待独立订正且同标签，最近答错的 filter-7 为代表",
		);
		for (const excluded of ["filter-1", "filter-2", "filter-3", "filter-4", "filter-5", "filter-6"]) {
			assert.equal(
				byId.get(excluded)?.sharedErrorPattern,
				undefined,
				`${excluded} 不得成为跨题提醒代表或混入其它分组`,
			);
		}

		const filtered = filterMistakeItems(items, {
			status: "open",
			courseId: "",
			topicId: "",
			query: "漏乘内层导数",
		});
		assert.deepEqual(
			filtered.map((item) => item.mistake.question.id).sort(),
			["filter-1", "filter-2", "filter-5", "filter-6", "filter-7"],
			"按标签可检索到所有待订正同标签原题（含仅靠提示答对的 filter-7）",
		);
		const scoped = filterMistakeItems(items, {
			status: "open",
			courseId: "course-calc",
			topicId: "topic-chain",
			query: "漏乘内层导数",
		});
		assert.deepEqual(
			scoped.map((item) => item.mistake.question.id),
			["filter-7", "filter-2", "filter-1"],
			"课程与知识点筛选仍按原契约收窄",
		);

		const duplicateAttempt = makeAttempt({
			id: "att-f1-dup",
			questionId: q1.id,
			at: 1500,
			errorPattern: "漏乘内层导数",
		});
		const duplicateSnapshot = makePatternSnapshot({
			mistakes: [
				{ question: q1, attempt: w1, history: [w1] },
				{ question: q1, attempt: duplicateAttempt, history: [w1, duplicateAttempt] },
				{ question: q2, attempt: w2, history: [w2] },
			],
		});
		const duplicateItems = buildMistakeViewItems(duplicateSnapshot);
		const duplicateRepresentative = duplicateItems.find((item) => item.mistake.question.id === "filter-2");
		assert.equal(
			duplicateRepresentative?.sharedErrorPattern?.questionCount,
			2,
			"同题重复记录只算一道原题",
		);
	});

	it("最新错误优先：新错无标签不沿用旧标签；提示/解法/重做答对后误区保留且不声称又答错", () => {
		const q = makeQuestion("latest-1", "topic-chain");
		const oldWrong = makeAttempt({ id: "att-l-old", questionId: q.id, at: 1000, errorPattern: "漏乘内层导数" });
		const newWrong = makeAttempt({ id: "att-l-new", questionId: q.id, at: 2000, error: "新的具体误区" });
		const helped = (id: string, at: number, assistance: GradedAttempt["assistance"]) =>
			makeAttempt({ id, questionId: q.id, at, choice: 0, correct: true, assistance });
		const snapshot = makePatternSnapshot({
			// 刻意给出过期的 mistake.attempt（旧错），模型仍应以 history 中最近一次答错为准。
			mistakes: [{
				question: q,
				attempt: oldWrong,
				history: [oldWrong, newWrong, helped("h1", 3000, "hint"), helped("h2", 3100, "solution"), helped("h3", 3200, "repeat")],
			}],
		});
		const [item] = buildMistakeViewItems(snapshot);
		assert.equal(item!.latestWrong.id, "att-l-new");
		assert.equal(item!.errorPattern, undefined, "更新的答错没有标签时不沿用更早的旧标签");
		assert.equal(item!.status, "pending");
		assert.equal(item!.helpedCorrect, true);

		const [repeatOnly] = buildMistakeViewItems(makePatternSnapshot({
			mistakes: [{ question: q, attempt: newWrong, history: [newWrong, helped("h-repeat", 2500, "repeat")] }],
		}));
		assert.equal(repeatOnly!.status, "pending");
		assert.equal(repeatOnly!.helpedCorrect, true, "24 小时内重做答对仍属借助帮助，不算独立订正");

		const independent = helped("h4", 4000, "none");
		const [done] = buildMistakeViewItems(makePatternSnapshot({
			mistakes: [{ question: q, attempt: newWrong, history: [oldWrong, newWrong, independent] }],
		}));
		assert.equal(done!.status, "reviewing");
		assert.equal(done!.helpedCorrect, false);
	});

	it("隐私：未主动展开错因与解法前 DOM 不出现具体标签，展开后可见、收起后消失", async () => {
		const q1 = makeQuestion("private-1");
		const q2 = makeQuestion("private-2");
		const w1 = makeAttempt({
			id: "att-p1",
			questionId: q1.id,
			at: 1000,
			errorPattern: "漏乘内层导数",
			error: "答错但未写具体标签",
		});
		const w2 = makeAttempt({
			id: "att-p2",
			questionId: q2.id,
			at: 2000,
			errorPattern: "漏乘内层导数",
			error: "答错但未写具体标签",
		});
		const snapshot = makePatternSnapshot({
			mistakes: [
				{ question: q1, attempt: w1, history: [w1] },
				{ question: q2, attempt: w2, history: [w2] },
			],
		});
		const fetchMock: typeof fetch = async (_input, init) =>
			learningActionOf(init) === "view-mistake" ? Response.json({ viewed: true }) : Response.json(snapshot);
		await mount(<MistakeBook fetchImpl={fetchMock} />);

		const reminder = document.querySelector<HTMLElement>('[data-testid="mistake-shared-pattern-private-2"]');
		assert.ok(reminder, "最近一题展示跨题卡点提醒");
		assert.match(reminder.textContent ?? "", /有 2 道题可能卡在同一步/);
		assert.match(reminder.textContent ?? "", /展开“查看错因与解法”可看标签/);
		assert.equal(document.querySelector('[data-testid="mistake-shared-pattern-private-1"]'), null);
		assert.ok(
			!document.body.innerHTML.includes("漏乘内层导数"),
			"未主动展开前 DOM 文本与属性均不得出现具体标签",
		);
		assert.equal(document.querySelector('[data-testid="mistake-error-pattern-private-2"]'), null);

		await click('[data-testid="mistake-toggle-history-private-2"]');
		assert.ok(
			!document.body.innerHTML.includes("漏乘内层导数"),
			"只展开复习历史不得提前泄露结构化标签",
		);

		await click('[data-testid="mistake-toggle-solution-private-2"]');
		assert.match(
			document.querySelector('[data-testid="mistake-error-pattern-private-2"]')?.textContent ?? "",
			/错因标签：漏乘内层导数/,
		);
		assert.match(
			document.querySelector('[data-testid="mistake-shared-pattern-private-2"]')?.textContent ?? "",
			/可点“练一道变式”直接练这一处/,
		);

		await click('[data-testid="mistake-toggle-solution-private-2"]');
		assert.ok(
			!document.body.innerHTML.includes("漏乘内层导数"),
			"收起错因与解法后标签必须再次从 DOM 消失",
		);
	});

	it("动作：复用已有“练一道变式”直接练代表题这一处，不新增按钮或请求类型", async () => {
		const q1 = makeQuestion("action-1");
		const q2 = makeQuestion("action-2");
		const q3 = makeQuestion("action-3");
		const variant: PracticeQuestion = {
			id: "action-variant",
			topicId: "topic-chain",
			prompt: "变式：链式法则专项",
			options: ["正确选项", "干扰项"],
			source: "generated",
			hasHint: true,
		};
		const w1 = makeAttempt({ id: "att-a1", questionId: q1.id, at: 1000, errorPattern: "漏乘内层导数" });
		const w2 = makeAttempt({ id: "att-a2", questionId: q2.id, at: 2000, errorPattern: "漏乘内层导数" });
		const w3 = makeAttempt({ id: "att-a3", questionId: q3.id, at: 3000, errorPattern: "漏乘内层导数" });
		const makeSnapshot = (withVariant: boolean) => makePatternSnapshot({
			mistakes: [
				{ question: q1, attempt: w1, history: [w1] },
				{ question: q2, attempt: w2, history: [w2] },
				{ question: q3, attempt: w3, history: [w3] },
			],
			questions: withVariant ? [q1, q2, q3, variant] : [q1, q2, q3],
		});

		let created = false;
		const commands: LearningCommand[] = [];
		const requests: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			requests.push(`${init?.method ?? "GET"} ${url}`);
			if (!init?.method || init.method === "GET") {
				return Response.json(makeSnapshot(created));
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			commands.push(cmd);
			if (cmd.action === "generate") {
				assert.equal(cmd.topicId, "topic-chain");
				assert.equal(cmd.variantOf, "action-3", "变式围绕最近代表题直接练这一处");
				created = true;
				return Response.json({ questionId: variant.id });
			}
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};

		await mount(<MistakeBook fetchImpl={fetchMock} />);
		const reminder = document.querySelector<HTMLElement>('[data-testid="mistake-shared-pattern-action-3"]');
		assert.ok(reminder);
		assert.equal(reminder.querySelector("button, a"), null, "提醒内不重复堆叠动作按钮");
		assert.equal(
			document.querySelectorAll('[data-testid="mistake-variant-btn-action-3"]').length,
			1,
			"复用卡片已有“练一道变式”按钮",
		);

		await click('[data-testid="mistake-variant-btn-action-3"]');
		assert.match(
			document.querySelector('[data-testid="mistake-inline-practice-action-3"]')?.textContent ?? "",
			/变式：链式法则专项/,
		);
		assert.deepEqual(commands.map((cmd) => cmd.action), ["generate", "start"]);
		assert.equal(requests.filter((line) => line.startsWith("POST")).length, 2);
		assert.ok(
			requests.every((line) => line.includes("/api/huoran/learning")),
			"只复用既有 learning 接口，不新增模型或其它请求",
		);
	});

	it("回退：旧后端缺 errorPattern 不猜跨题提醒，通用占位错因不谎报同一错因且空/非字符串标签忽略", async () => {
		const q1 = makeQuestion("fallback-1");
		const q2 = makeQuestion("fallback-2");
		const q3 = makeQuestion("fallback-3");
		const genericError = "所选答案与题目给出的解法不符。";
		const specificError = "漏乘内层导数";
		const genericOld = makeAttempt({ id: "att-fb1-old", questionId: q1.id, at: 500, error: genericError });
		const genericLatest = makeAttempt({ id: "att-fb1", questionId: q1.id, at: 1000, error: genericError });
		const specificOld = makeAttempt({ id: "att-fb2-old", questionId: q2.id, at: 600, error: specificError });
		const specificLatest = makeAttempt({ id: "att-fb2", questionId: q2.id, at: 2000, error: specificError });
		const blankPattern = makeAttempt({ id: "att-fb3", questionId: q3.id, at: 3000, error: specificError, errorPattern: "   " });
		const malformedPattern = {
			...makeAttempt({ id: "att-fb4", questionId: "fallback-4", at: 4000, error: specificError }),
			errorPattern: 42 as unknown as string,
		};
		const q4 = makeQuestion("fallback-4");
		const snapshot = makePatternSnapshot({
			mistakes: [
				{ question: q1, attempt: genericLatest, history: [genericOld, genericLatest] },
				{ question: q2, attempt: specificLatest, history: [specificOld, specificLatest] },
				{ question: q3, attempt: blankPattern, history: [blankPattern] },
				{ question: q4, attempt: malformedPattern, history: [malformedPattern] },
			],
		});

		const items = buildMistakeViewItems(snapshot);
		const byId = new Map(items.map((item) => [item.mistake.question.id, item]));
		assert.equal(byId.get("fallback-1")?.repeatedErrorCount, 0, "通用占位错因不得统计为同一错因");
		assert.equal(byId.get("fallback-2")?.repeatedErrorCount, 2, "原有具体错因单题统计必须保留");
		for (const id of ["fallback-1", "fallback-2", "fallback-3", "fallback-4"]) {
			assert.equal(byId.get(id)?.sharedErrorPattern, undefined, "缺省、空白或非字符串标签都不得臆造跨题提醒");
		}
		assert.equal(byId.get("fallback-3")?.errorPattern, undefined);
		assert.equal(byId.get("fallback-4")?.errorPattern, undefined);

		const fetchMock: typeof fetch = async () => Response.json(snapshot);
		await mount(<MistakeBook fetchImpl={fetchMock} />);
		assert.equal(document.querySelector('[data-testid^="mistake-shared-pattern-"]'), null);
		assert.equal(document.querySelector('[data-testid="mistake-repeat-error-fallback-1"]'), null);
		assert.match(
			document.querySelector('[data-testid="mistake-repeat-error-fallback-2"]')?.textContent ?? "",
			/同一错因已出现 2 次/,
		);
		assert.ok(
			!document.body.textContent!.includes("有 2 道题可能卡在同一步"),
			"旧接口缺少结构化标签时绝不能按自由文本猜同一错因",
		);
	});
});

describe("主动暂停错题与共用暂停按钮契约", () => {
	function withPausedAt(question: PracticeQuestion, pausedAt: number | undefined): PracticeQuestion {
		const next = { ...question };
		if (pausedAt === undefined) delete next.pausedAt;
		else next.pausedAt = pausedAt;
		return next;
	}

	function setSnapshotPaused(
		snapshot: LearningSnapshot,
		questionId: string,
		pausedAt: number | undefined,
	): LearningSnapshot {
		return {
			...snapshot,
			questions: snapshot.questions.map((question) =>
				question.id === questionId ? withPausedAt(question, pausedAt) : question,
			),
			mistakes: snapshot.mistakes.map((mistake) =>
				mistake.question.id === questionId
					? { ...mistake, question: withPausedAt(mistake.question, pausedAt) }
					: mistake,
			),
		};
	}

	function makeTwoPendingSnapshot(): LearningSnapshot {
		const base = makeMistakeSnapshot();
		const m1 = base.mistakes[0]!;
		const m2 = base.mistakes[1]!;
		const q1 = { ...m1.question };
		const q2 = { ...m2.question };
		return {
			...base,
			questions: [q1, q2],
			mistakes: [
				{ question: q1, attempt: m1.attempt, history: [...m1.history] },
				{ question: q2, attempt: m2.attempt, history: [m2.attempt] },
			],
		};
	}

	it("pausedAt 用 !== undefined 判定（含 0），暂停优先于历史三态且不计入待订正与重复错因簇", () => {
		const base = makeThreeStateSnapshot();
		const pausedQ1 = { ...base.mistakes[0]!.question, pausedAt: 0 };
		const snapshot: LearningSnapshot = {
			...base,
			questions: [pausedQ1, base.questions[1]!, base.questions[2]!],
			mistakes: [
				{ ...base.mistakes[0]!, question: pausedQ1 },
				base.mistakes[1]!,
				base.mistakes[2]!,
			],
		};
		const items = buildMistakeViewItems(snapshot);
		const pausedItem = items.find((item) => item.mistake.question.id === "mq1");
		assert.equal(pausedItem?.status, "paused");
		assert.equal(pausedItem?.repeatedErrorCount, 0, "暂停项不计入有效重复错因数");
		assert.deepEqual(countMistakeStatuses(items), {
			all: 3,
			open: 0,
			reviewing: 1,
			resolved: 1,
			paused: 1,
		});
		const filterBase = { courseId: "", topicId: "", query: "" };
		assert.deepEqual(
			filterMistakeItems(items, { ...filterBase, status: "open" }).map((item) => item.mistake.question.id),
			[],
			"暂停项不得出现在待订正中",
		);
		assert.deepEqual(
			filterMistakeItems(items, { ...filterBase, status: "paused" }).map((item) => item.mistake.question.id),
			["mq1"],
		);
		assert.equal(parseMistakeQuery({ status: "paused" }).status, "paused");
		const resolvedPaused = {
			...base.mistakes[2]!,
			question: { ...base.mistakes[2]!.question, pausedAt: 1700009000000 },
		};
		assert.equal(deriveMistakeStatus(resolvedPaused), "paused", "主动暂停优先于已解决");

		const makeClusterQuestion = (id: string, pausedAt?: number): PracticeQuestion => ({
			id,
			topicId: "t1",
			prompt: `题 ${id}`,
			options: ["A", "B"],
			source: "course",
			hasHint: false,
			...(pausedAt !== undefined ? { pausedAt } : {}),
		});
		const wrong = (id: string, questionId: string, at: number): GradedAttemptWithErrorPattern => ({
			id,
			at,
			questionId,
			topicId: "t1",
			choice: 1,
			answer: 0,
			correct: false,
			assistance: "none",
			kind: "practice",
			error: "同一错因",
			errorPattern: "漏乘内层导数",
			explanation: "解析",
		});
		const active1 = makeClusterQuestion("cluster-active-1");
		const active2 = makeClusterQuestion("cluster-active-2");
		const pausedClusterQuestion = makeClusterQuestion("cluster-paused", 123);
		const w1 = wrong("att-c1", active1.id, 1000);
		const w2 = wrong("att-c2", active2.id, 2000);
		const w3 = wrong("att-c3", pausedClusterQuestion.id, 3000);
		const clusterSnapshot: LearningSnapshot = {
			...base,
			courses: base.courses.slice(0, 1),
			topics: base.topics.slice(0, 1),
			questions: [active1, active2, pausedClusterQuestion],
			mistakes: [
				{ question: active1, attempt: w1, history: [w1] },
				{ question: active2, attempt: w2, history: [w2] },
				{ question: pausedClusterQuestion, attempt: w3, history: [w3] },
			],
			plan: [],
		};
		const clusterItems = buildMistakeViewItems(clusterSnapshot);
		const clusterPaused = clusterItems.find((item) => item.mistake.question.id === "cluster-paused");
		assert.equal(clusterPaused?.sharedErrorPattern, undefined, "暂停项不得进入重复错因簇");
		const clusterRepresentative = clusterItems.find((item) => item.mistake.question.id === "cluster-active-2");
		assert.deepEqual(
			clusterRepresentative?.sharedErrorPattern,
			{ pattern: "漏乘内层导数", questionCount: 2 },
			"重复错因簇只统计仍待订正的原题",
		);
	});

	it("QuestionPause：未确认不请求，确认后才 POST 并由 onChanged 更新，pausedAt=0 显示恢复练习", async () => {
		const requests: Array<{ url: string; method?: string; body: unknown }> = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const body = JSON.parse(String(init?.body)) as { questionId: string; paused: boolean };
			requests.push({
				url: requestUrlOf(input),
				method: init?.method,
				body,
			});
			return Response.json({ questionId: body.questionId, paused: body.paused });
		};
		const changed: Array<[string, boolean]> = [];
		const question: PracticeQuestion = {
			id: "qp-1",
			topicId: "t1",
			prompt: "共用暂停题",
			options: ["A", "B"],
			source: "course",
			hasHint: false,
		};
		await mount(
			<QuestionPause
				question={question}
				fetchImpl={fetchMock}
				onChanged={(id, paused) => {
					changed.push([id, paused]);
				}}
			/>,
		);
		const trigger = () => document.querySelector<HTMLButtonElement>('[data-testid="question-pause-qp-1"]');
		assert.match(trigger()?.textContent ?? "", /暂停这道题/);
		assert.ok(trigger()?.className.includes("min-h-11"), "暂停按钮保留移动端 44px 触控高度");
		await click('[data-testid="question-pause-qp-1"]');
		assert.equal(requests.length, 0, "只打开行内确认时不得发送请求");
		const confirmGroup = document.querySelector<HTMLElement>('[data-testid="question-pause-confirm-qp-1"]');
		assert.ok(confirmGroup);
		assert.match(confirmGroup.textContent ?? "", /暂停后/);
		assert.match(confirmGroup.textContent ?? "", /不再安排/);
		assert.match(confirmGroup.textContent ?? "", /原卷成绩不变/);
		assert.doesNotMatch(confirmGroup.textContent ?? "", /掌握与排期/);
		assert.ok(confirmGroup.className.includes("min-w-0") && confirmGroup.className.includes("flex-wrap"));
		const acceptBtn = document.querySelector<HTMLButtonElement>('[data-testid="question-pause-accept-qp-1"]');
		const cancelBtn = document.querySelector<HTMLButtonElement>('[data-testid="question-pause-cancel-qp-1"]');
		assert.ok(acceptBtn?.className.includes("min-h-11"), "确认按钮保留移动端 44px 触控高度");
		assert.ok(cancelBtn?.className.includes("min-h-11"), "取消按钮保留移动端 44px 触控高度");
		await click('[data-testid="question-pause-cancel-qp-1"]');
		assert.equal(requests.length, 0, "取消确认不得发送请求");
		assert.match(trigger()?.textContent ?? "", /暂停这道题/);

		await click('[data-testid="question-pause-qp-1"]');
		await click('[data-testid="question-pause-accept-qp-1"]');
		assert.equal(requests.length, 1);
		assert.deepEqual(requests[0], {
			url: "/api/huoran/learning",
			method: "POST",
			body: { action: "pause-question", questionId: "qp-1", paused: true },
		});
		assert.deepEqual(changed, [["qp-1", true]]);
		assert.equal(document.querySelector('[data-testid="question-pause-confirm-qp-1"]'), null);
		assert.match(trigger()?.textContent ?? "", /暂停这道题/);

		// 恢复：pausedAt 为 0 也必须当作已暂停
		await act(async () => {
			root!.render(
				<QuestionPause
					question={{ ...question, pausedAt: 0 }}
					fetchImpl={fetchMock}
					onChanged={(id, paused) => {
						changed.push([id, paused]);
					}}
				/>,
			);
		});
		assert.match(trigger()?.textContent ?? "", /恢复练习/);
		await click('[data-testid="question-pause-qp-1"]');
		const resumeGroup = document.querySelector<HTMLElement>('[data-testid="question-pause-confirm-qp-1"]');
		assert.match(resumeGroup?.textContent ?? "", /恢复后/);
		assert.match(resumeGroup?.textContent ?? "", /重新安排/);
		assert.match(resumeGroup?.textContent ?? "", /原卷成绩不变/);
		assert.doesNotMatch(resumeGroup?.textContent ?? "", /按原始时间重算/);
		await click('[data-testid="question-pause-accept-qp-1"]');
		assert.equal(requests.length, 2);
		assert.deepEqual(requests[1]?.body, { action: "pause-question", questionId: "qp-1", paused: false });
		assert.deepEqual(changed, [["qp-1", true], ["qp-1", false]]);
	});

	it("QuestionPause：并发双击只提交一次，请求中锁定确认与取消", async () => {
		let postCount = 0;
		let resolvePost!: (response: Response) => void;
		const fetchMock: typeof fetch = async () => {
			postCount += 1;
			return new Promise<Response>((resolve) => {
				resolvePost = resolve;
			});
		};
		const changed: Array<[string, boolean]> = [];
		const question: PracticeQuestion = {
			id: "qp-2",
			topicId: "t1",
			prompt: "并发保护题",
			options: ["A", "B"],
			source: "course",
			hasHint: false,
		};
		await mount(
			<QuestionPause
				question={question}
				fetchImpl={fetchMock}
				onChanged={(id, paused) => {
					changed.push([id, paused]);
				}}
			/>,
		);
		await click('[data-testid="question-pause-qp-2"]');
		const accept = document.querySelector<HTMLButtonElement>('[data-testid="question-pause-accept-qp-2"]');
		const cancel = document.querySelector<HTMLButtonElement>('[data-testid="question-pause-cancel-qp-2"]');
		assert.ok(accept && cancel);
		await act(async () => {
			accept.click();
			accept.click();
		});
		assert.equal(postCount, 1, "同一确认按钮并发双击只能提交一次");
		assert.equal(accept.disabled, true);
		assert.equal(cancel.disabled, true);
		assert.match(accept.textContent ?? "", /处理中/);
		await act(async () => {
			resolvePost(Response.json({ questionId: "qp-2", paused: true }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.deepEqual(changed, [["qp-2", true]]);
		assert.equal(document.querySelector('[data-testid="question-pause-confirm-qp-2"]'), null);
	});

	it("QuestionPause：跨窗口切到暂停后自动关闭旧确认，焦点回到按钮且不反向执行", async () => {
		const requests: Array<{ body: unknown }> = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			const body = JSON.parse(String(init?.body)) as { questionId: string; paused: boolean };
			requests.push({ body });
			return Response.json({ questionId: body.questionId, paused: body.paused });
		};
		const changed: Array<[string, boolean]> = [];
		const baseQuestion: PracticeQuestion = {
			id: "qp-4",
			topicId: "t1",
			prompt: "跨窗口状态题",
			options: ["A", "B"],
			source: "course",
			hasHint: false,
		};
		const renderQuestion = (question: PracticeQuestion) => (
			<QuestionPause
				question={question}
				fetchImpl={fetchMock}
				onChanged={(id, paused) => {
					changed.push([id, paused]);
				}}
			/>
		);
		const focusedTestIds: string[] = [];
		const proto = dom.window.HTMLElement.prototype;
		const originalFocus = proto.focus;
		proto.focus = function (this: HTMLElement) {
			focusedTestIds.push(this.getAttribute("data-testid") ?? "");
		};
		try {
			await mount(renderQuestion(baseQuestion));
			await click('[data-testid="question-pause-qp-4"]');
			assert.ok(document.querySelector('[data-testid="question-pause-confirm-qp-4"]'));
			assert.equal(focusedTestIds.at(-1), "question-pause-accept-qp-4", "确认打开后焦点在确认按钮");

			// 另一窗口已暂停：父组件拿到新快照后，旧暂停确认必须自动关闭，不能变成确认恢复。
			await act(async () => {
				root!.render(renderQuestion({ ...baseQuestion, pausedAt: 1700020000000 }));
				await new Promise((resolve) => setTimeout(resolve, 15));
			});
			assert.equal(document.querySelector('[data-testid="question-pause-confirm-qp-4"]'), null);
			assert.match(document.querySelector('[data-testid="question-pause-qp-4"]')?.textContent ?? "", /恢复练习/);
			assert.equal(focusedTestIds.at(-1), "question-pause-qp-4", "自动关闭后焦点回到触发按钮");
			assert.equal(requests.length, 0, "跨窗口切换后不得自动提交或反向请求");

			// 反向同理：打开恢复确认后另一窗口已恢复，旧确认自动关闭，不能反向执行暂停。
			await click('[data-testid="question-pause-qp-4"]');
			assert.match(
				document.querySelector('[data-testid="question-pause-confirm-qp-4"]')?.textContent ?? "",
				/原卷成绩不变/,
			);
			await act(async () => {
				root!.render(renderQuestion(baseQuestion));
				await new Promise((resolve) => setTimeout(resolve, 15));
			});
			assert.equal(document.querySelector('[data-testid="question-pause-confirm-qp-4"]'), null);
			assert.match(document.querySelector('[data-testid="question-pause-qp-4"]')?.textContent ?? "", /暂停这道题/);
			assert.equal(focusedTestIds.at(-1), "question-pause-qp-4");
			assert.equal(requests.length, 0);
			assert.deepEqual(changed, []);
		} finally {
			proto.focus = originalFocus;
		}
	});

	it("QuestionPause：网络失败、服务端错误与异常响应均保留错误供重试，重试成功后才回调", async () => {
		let attempts = 0;
		const fetchMock: typeof fetch = async (_input, init) => {
			attempts += 1;
			const body = JSON.parse(String(init?.body)) as { questionId: string; paused: boolean };
			if (attempts === 1) throw new TypeError("network down");
			if (attempts === 2) return Response.json({ error: "服务端暂时不可用" }, { status: 500 });
			if (attempts === 3) return Response.json({ questionId: body.questionId, paused: false });
			return Response.json({ questionId: body.questionId, paused: body.paused });
		};
		const changed: Array<[string, boolean]> = [];
		const question: PracticeQuestion = {
			id: "qp-3",
			topicId: "t1",
			prompt: "失败重试题",
			options: ["A", "B"],
			source: "course",
			hasHint: false,
		};
		await mount(
			<QuestionPause
				question={question}
				fetchImpl={fetchMock}
				onChanged={(id, paused) => {
					changed.push([id, paused]);
				}}
			/>,
		);
		await click('[data-testid="question-pause-qp-3"]');
		const expectedMessages = [/网络异常/, /服务端暂时不可用/, /暂停状态返回格式异常/];
		for (let index = 0; index < expectedMessages.length; index += 1) {
			await click('[data-testid="question-pause-accept-qp-3"]');
			assert.equal(attempts, index + 1);
			const alert = document.querySelector('[data-testid="question-pause-error-qp-3"]');
			assert.ok(alert, "失败必须显示可感知错误");
			assert.match(alert.textContent ?? "", expectedMessages[index]!);
			assert.doesNotMatch(alert.textContent ?? "", /network down|服务端未确认/);
			assert.ok(
				document.querySelector('[data-testid="question-pause-confirm-qp-3"]'),
				"失败保留行内确认区以便直接重试",
			);
			assert.equal(
				document.querySelector<HTMLButtonElement>('[data-testid="question-pause-accept-qp-3"]')?.disabled,
				false,
			);
			assert.equal(changed.length, 0, "失败不得通知 onChanged 假装成功");
		}
		await click('[data-testid="question-pause-accept-qp-3"]');
		assert.equal(attempts, 4);
		assert.deepEqual(changed, [["qp-3", true]]);
		assert.equal(document.querySelector('[data-testid="question-pause-error-qp-3"]'), null);
		assert.equal(document.querySelector('[data-testid="question-pause-confirm-qp-3"]'), null);
	});

	it("错题本：已暂停项单独可查，不计入待订正，不可重练/变式但可看原解、历史并恢复", async () => {
		const snapshot = setSnapshotPaused(makeTwoPendingSnapshot(), "mq1", 1700009000000);
		const requests: Array<Record<string, unknown>> = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const body = JSON.parse(String(init.body)) as Record<string, unknown>;
			requests.push(body);
			if (body.action === "view-mistake") return Response.json({ viewed: true });
			return Response.json({});
		};
		await mount(<MistakeBook fetchImpl={fetchMock} />);
		assert.equal(document.querySelector('[data-testid="mistake-card-mq1"]')?.getAttribute("data-status"), "paused");
		assert.match(document.querySelector('[data-testid="mistake-status-mq1"]')?.textContent ?? "", /已暂停/);
		assert.equal(document.querySelector('[data-testid="mistake-retry-btn-mq1"]'), null);
		assert.equal(document.querySelector('[data-testid="mistake-variant-btn-mq1"]'), null);
		assert.equal(
			document.querySelector('[data-testid="mistake-card-mq1"] a[href*="question=mq1"]'),
			null,
			"暂停项不得再进入复习页专练",
		);
		assert.match(document.querySelector('[data-testid="question-pause-mq1"]')?.textContent ?? "", /恢复练习/);
		const pausedNote = document.querySelector('[data-testid="mistake-paused-note-mq1"]')?.textContent ?? "";
		assert.match(pausedNote, /原卷成绩保留/);
		assert.match(pausedNote, /掌握与排期/);
		assert.match(document.querySelector('[data-testid="mistake-status-mq2"]')?.textContent ?? "", /待订正/);
		assert.ok(document.querySelector('[data-testid="mistake-retry-btn-mq2"]'));
		assert.match(document.querySelector('[data-testid="mistakes-filter-open"]')?.textContent ?? "", /1/);
		assert.match(document.querySelector('[data-testid="mistakes-filter-paused"]')?.textContent ?? "", /已暂停/);
		assert.match(document.querySelector('[data-testid="mistakes-filter-paused"]')?.textContent ?? "", /1/);
		assert.equal(requests.length, 0, "打开错题本不得自动触发暂停请求");

		await click('[data-testid="mistake-toggle-solution-mq1"]');
		assert.ok(document.querySelector('[data-testid="mistake-solution-panel-mq1"]'), "暂停项仍可看原解");
		await click('[data-testid="mistake-toggle-history-mq1"]');
		assert.ok(document.querySelector('[data-testid="mistake-history-panel-mq1"]'), "暂停项仍可查看历史");
		assert.ok(requests.every((body) => body.action === "view-mistake"));

		await click('[data-testid="mistakes-filter-paused"]');
		assert.equal(document.querySelectorAll('[data-testid^="mistake-card-"]').length, 1);
		assert.ok(document.querySelector('[data-testid="mistake-card-mq1"]'));
		await click('[data-testid="mistakes-filter-open"]');
		assert.equal(document.querySelectorAll('[data-testid^="mistake-card-"]').length, 1);
		assert.ok(document.querySelector('[data-testid="mistake-card-mq2"]'));
	});

	it("错题本：暂停/恢复确认后显式刷新，保留其它题草稿且不产生多余请求", async () => {
		let snapshot = makeTwoPendingSnapshot();
		const trace: string[] = [];
		const pauseCommands: Array<Record<string, unknown>> = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			const method = init?.method ?? "GET";
			if (method === "GET") {
				trace.push("GET");
				return Response.json(snapshot);
			}
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			const action = String(body.action);
			trace.push(action);
			if (action === "pause-question") {
				pauseCommands.push(body);
				const questionId = String(body.questionId);
				const paused = body.paused === true;
				snapshot = setSnapshotPaused(snapshot, questionId, paused ? 1700010000000 : undefined);
				return Response.json({ questionId, paused });
			}
			if (action === "start") return Response.json({ sessionId: `sess-${String(body.questionId)}` });
			if (action === "view-mistake") return Response.json({ viewed: true });
			return Response.json({});
		};
		await mount(<MistakeBook fetchImpl={fetchMock} />);
		await click('[data-testid="mistake-retry-btn-mq1"]');
		await click('[data-testid="practice-option-2"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "未提交草稿-1");
		const getCountBefore = trace.filter((entry) => entry === "GET").length;

		await click('[data-testid="question-pause-mq2"]');
		assert.equal(pauseCommands.length, 0, "打开确认不得提前暂停");
		const pausePrompt = document.querySelector('[data-testid="question-pause-confirm-mq2"]')?.textContent ?? "";
		assert.match(pausePrompt, /暂停后/);
		assert.match(pausePrompt, /不再安排/);
		assert.match(pausePrompt, /原卷成绩不变/);
		assert.doesNotMatch(pausePrompt, /掌握与排期/);
		await click('[data-testid="question-pause-cancel-mq2"]');
		assert.equal(pauseCommands.length, 0);
		assert.equal(trace.filter((entry) => entry === "GET").length, getCountBefore, "取消确认不得刷新快照");

		await click('[data-testid="question-pause-mq2"]');
		await click('[data-testid="question-pause-accept-mq2"]');
		assert.deepEqual(pauseCommands, [
			{ action: "pause-question", questionId: "mq2", paused: true },
		]);
		const firstPauseIndex = trace.indexOf("pause-question");
		assert.ok(firstPauseIndex >= 0);
		assert.equal(trace[firstPauseIndex + 1], "GET", "暂停成功后必须显式刷新快照");
		assert.equal(document.querySelector('[data-testid="mistake-card-mq2"]')?.getAttribute("data-status"), "paused");
		assert.match(document.querySelector('[data-testid="question-pause-mq2"]')?.textContent ?? "", /恢复练习/);
		assert.equal(document.querySelector('[data-testid="mistake-retry-btn-mq2"]'), null);
		assert.ok(document.querySelector('[data-testid="mistake-inline-practice-mq1"]'), "其它题重练区不得被刷新卸载");
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"未提交草稿-1",
			"刷新不得丢失其它题已填未交草稿",
		);
		assert.equal(
			document.querySelector('[data-testid="practice-option-2"]')?.getAttribute("aria-checked"),
			"true",
		);

		const getCountBeforeResume = trace.filter((entry) => entry === "GET").length;
		await click('[data-testid="question-pause-mq2"]');
		assert.match(
			document.querySelector('[data-testid="question-pause-confirm-mq2"]')?.textContent ?? "",
			/恢复后/,
		);
		assert.match(
			document.querySelector('[data-testid="question-pause-confirm-mq2"]')?.textContent ?? "",
			/原卷成绩不变/,
		);
		await click('[data-testid="question-pause-accept-mq2"]');
		assert.deepEqual(pauseCommands[1], { action: "pause-question", questionId: "mq2", paused: false });
		assert.equal(trace.filter((entry) => entry === "GET").length, getCountBeforeResume + 1);
		assert.equal(document.querySelector('[data-testid="mistake-card-mq2"]')?.getAttribute("data-status"), "pending");
		assert.ok(document.querySelector('[data-testid="mistake-retry-btn-mq2"]'));
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"未提交草稿-1",
		);
		assert.equal(
			document.querySelector('[data-testid="practice-option-2"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(pauseCommands.length, 2);
	});

	it("模型思路批阅返回 reference 只提示核对，绝不自动暂停", async () => {
		const base = makeTwoPendingSnapshot();
		const m1 = base.mistakes[0]!;
		const referenceAttempt: GradedAttempt = {
			...m1.attempt,
			reasoningReview: {
				judgment: "reference",
				feedback: "参考答案待核对。",
				nextStep: "对照原题核对。",
			},
		};
		const snapshot: LearningSnapshot = {
			...base,
			mistakes: [
				{ ...m1, attempt: referenceAttempt, history: [referenceAttempt] },
				base.mistakes[1]!,
			],
		};
		const actions: string[] = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const body = JSON.parse(String(init.body)) as { action?: string };
			actions.push(body.action ?? "");
			if (body.action === "view-mistake") return Response.json({ viewed: true });
			return Response.json({});
		};
		await mount(<MistakeBook fetchImpl={fetchMock} />);
		await click('[data-testid="mistake-toggle-solution-mq1"]');
		assert.ok(document.querySelector('[data-testid="mistake-disputed-note-mq1"]'));
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.ok(!actions.includes("pause-question"), "reference 判定绝不能自动触发暂停");
		assert.equal(document.querySelector('[data-testid="mistake-status-mq1"]')?.getAttribute("data-status"), "pending");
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
