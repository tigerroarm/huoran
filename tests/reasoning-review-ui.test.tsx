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
	PracticeQuestion,
} from "../src/core/index.ts";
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
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { ReviewPracticeCard } = await import("../components/huoran/review-practice-card.tsx");
const { MistakeCard } = await import("../components/huoran/mistake-card.tsx");
const { ReviewExam } = await import("../components/huoran/review-exam.tsx");
const { ReasoningReview } = await import("../components/huoran/reasoning-review.tsx");

type AttemptWithReview = GradedAttempt & { reasoningReview?: unknown };

const REASONING_PATH = "/api/huoran/learning/reasoning";
const LEARNING_PATH = "/api/huoran/learning";

let root: Root | undefined;
let host: HTMLDivElement | undefined;

function wait(ms = 15) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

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

async function rerender(element: React.ReactNode) {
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

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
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

const question: PracticeQuestion = {
	id: "q1",
	topicId: "t1",
	prompt: "函数 f(x) 在 x=0 可导，则下列哪项一定成立？",
	options: [
		"f(x) 在 x=0 连续",
		"f'(x) 在 x=0 连续",
		"f(x) 在 x=0 取极值",
		"f(x) 在 x=0 单调递增",
	],
	source: "course",
	citation: "微积分第 2 章",
	hasHint: true,
};

const secondQuestion: PracticeQuestion = {
	id: "q2",
	topicId: "t2",
	prompt: "矩阵可逆的充要条件是什么？",
	options: ["行列式为 0", "行列式非 0", "主对角线全为 1", "矩阵对称"],
	source: "course",
	hasHint: false,
};

const SECRET_EXPLANATION = "保密解析_可导必连续但导函数不一定连续";
const SECRET_REASONING = "我写下的思路_因为可导定义先推出连续";
const REFERENCE_LABEL = "题目或参考答案待核对";
const REFERENCE_NOTE = "成绩暂按题库记录，请对照原题或教材。评语仅作参考，不改成绩和掌握度。";

function countOccurrences(text: string, needle: string): number {
	return text.split(needle).length - 1;
}

function makeAttempt(overrides: Partial<AttemptWithReview> = {}): AttemptWithReview {
	return {
		id: "att-1",
		at: 1700000000000,
		questionId: "q1",
		topicId: "t1",
		choice: 1,
		answer: 0,
		correct: false,
		assistance: "none",
		kind: "practice",
		reasoning: SECRET_REASONING,
		error: "混淆了导函数连续与原函数连续。",
		explanation: SECRET_EXPLANATION,
		...overrides,
	};
}

function makeSnapshot(options: {
	questions?: PracticeQuestion[];
	mistakes?: LearningSnapshot["mistakes"];
} = {}): LearningSnapshot {
	return {
		courses: [{ id: "c1", title: "高等数学", goal: "期末复习", minutes: 10, createdAt: 1700000000000 }],
		topics: [
			{
				id: "t1",
				courseId: "c1",
				title: "可导与连续",
				stage: "guided",
				attempts: 1,
				independentCorrect: 0,
				activeErrors: 1,
				reason: "易混淆可导与导函数连续",
				prerequisites: [],
			},
			{
				id: "t2",
				courseId: "c1",
				title: "矩阵可逆",
				stage: "exploring",
				attempts: 1,
				independentCorrect: 0,
				activeErrors: 0,
				reason: "基础梳理",
				prerequisites: [],
			},
		],
		questions: options.questions ?? [question, secondQuestion],
		mistakes: options.mistakes ?? [],
		plan: [],
		minutes: 10,
		date: "2026-12-27",
		stats: {
			masteredToday: 0,
			masteredWeek: 0,
			correctedToday: 0,
			due: 0,
			openErrors: options.mistakes?.length ?? 0,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

function basePracticeFetch(options: {
	attempt?: AttemptWithReview;
	reasoning?: (request: { body: Record<string, unknown>; init?: RequestInit }) => Promise<Response>;
} = {}) {
	const commands: Array<Record<string, unknown>> = [];
	const reasoningRequests: Array<{ body: Record<string, unknown>; init?: RequestInit }> = [];
	const fetchMock: typeof fetch = async (input, init) => {
		const url = requestUrlOf(input);
		const body = parseBody(init);
		if (url === REASONING_PATH) {
			assert.ok(body, "思路批阅请求必须是 JSON");
			reasoningRequests.push({ body, init });
			if (options.reasoning) return options.reasoning({ body, init });
			return Response.json({
				review: {
					judgment: "sound",
					feedback: "关键条件抓得清楚。",
					nextStep: "再独立复述一次推导。",
				},
				cached: false,
			});
		}
		assert.equal(url, LEARNING_PATH);
		assert.ok(body, "学习命令必须是 JSON");
		commands.push(body);
		if (body.action === "start") return Response.json({ sessionId: "sess-q1" });
		if (body.action === "answer") {
			const choice = typeof body.choice === "number" ? body.choice : -1;
			const reasoning = typeof body.reasoning === "string" ? body.reasoning : undefined;
			return Response.json({
				attempt: options.attempt ?? makeAttempt({
					id: "att-1",
					questionId: "q1",
					topicId: "t1",
					choice,
					correct: choice === 0,
					reasoning,
				}),
			});
		}
		if (body.action === "view-mistake") return Response.json({ viewed: true });
		throw new Error(`未预期的学习命令：${String(body.action)}`);
	};
	return { fetchMock, commands, reasoningRequests };
}

describe("ReasoningReview 练习反馈接入", () => {
	it("仅提交且有思路时显示按钮；首次点击先确认，取消不发请求并归还焦点", async () => {
		const { fetchMock, reasoningRequests } = basePracticeFetch();
		await mount(<ReviewPracticeCard question={question} topicTitle="可导与连续" fetchImpl={fetchMock} />);

		assert.equal(document.querySelector('[data-testid^="reason-review-open-"]'), null);
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', SECRET_REASONING);
		assert.equal(document.querySelector('[data-testid^="reason-review-open-"]'), null, "提交前不得出现检查入口");

		await click('[data-testid="practice-submit-btn"]');
		const openButton = document.querySelector<HTMLButtonElement>('[data-testid="reason-review-open-att-1"]');
		assert.ok(openButton, "提交且有思路后应显示检查入口");
		assert.ok(openButton.className.includes("min-h-11"), "移动端按钮保留 44px 触控高度");
		assert.match(
			document.querySelector('[data-testid="practice-feedback-error"]')?.textContent ?? "",
			/可能的原因：/,
		);
		assert.doesNotMatch(
			document.querySelector('[data-testid="practice-feedback-error"]')?.textContent ?? "",
			/错因提示/,
		);
		assert.equal(reasoningRequests.length, 0, "未确认前不得自动请求模型");

		await click('[data-testid="reason-review-open-att-1"]');
		assert.equal(reasoningRequests.length, 0, "打开确认也不得提前发送请求");
		const confirmGroup = document.querySelector<HTMLElement>('[aria-label="确认检查我的思路"]');
		assert.ok(confirmGroup, "首次点击应显示内联中文确认");
		const confirmText = confirmGroup.textContent ?? "";
		assert.match(confirmText, /本题/);
		assert.match(confirmText, /选项/);
		assert.match(confirmText, /所选答案/);
		assert.match(confirmText, /思路、参考答案与解析/);
		assert.match(confirmText, /参考答案/);
		assert.match(confirmText, /当前连接的模型/);
		assert.match(confirmText, /可能消耗额度/);
		assert.match(confirmText, /发送后无法撤销已产生的费用/);
		assert.match(confirmText, /不改成绩/);
		assert.doesNotMatch(confirmText, /[;；]/, "确认文案使用自然短句，不用分号");
		assert.ok(!confirmText.includes(SECRET_EXPLANATION), "确认阶段不得泄露解析正文");
		assert.ok(!confirmText.includes(SECRET_REASONING), "确认阶段不得把思路正文提前当成批阅结果");
		assert.ok(
			!confirmGroup.querySelector(".rounded-xl"),
			"确认区只做紧凑内联提示，不嵌套卡片",
		);
		const confirmButton = document.querySelector<HTMLButtonElement>('[data-testid="reason-review-confirm-att-1"]');
		const cancelButton = document.querySelector<HTMLButtonElement>('[data-testid="reason-review-cancel-att-1"]');
		assert.ok(confirmButton && cancelButton);
		assert.ok(confirmButton.className.includes("min-h-11"));
		assert.ok(cancelButton.className.includes("min-h-11"));

		await click('[data-testid="reason-review-cancel-att-1"]');
		assert.equal(reasoningRequests.length, 0, "取消不得发送请求");
		assert.equal(document.querySelector('[data-testid="reason-review-confirm-att-1"]'), null);
		const reopened = document.querySelector<HTMLButtonElement>('[data-testid="reason-review-open-att-1"]');
		assert.ok(reopened, "取消后恢复检查入口");
		assert.equal(document.activeElement, reopened, "取消后焦点回到检查入口");
	});

	it("确认后只 POST attemptId、防双击，纯文本呈现判断与自查建议，且不丢已提交作答", async () => {
		const pending = deferred<Response>();
		const { fetchMock, reasoningRequests } = basePracticeFetch({
			reasoning: () => pending.promise,
		});
		await mount(<ReviewPracticeCard question={question} topicTitle="可导与连续" fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', SECRET_REASONING);
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="reason-review-open-att-1"]');

		const confirmButton = document.querySelector<HTMLButtonElement>('[data-testid="reason-review-confirm-att-1"]');
		assert.ok(confirmButton);
		await act(async () => {
			confirmButton.click();
			confirmButton.click();
			await wait();
		});
		assert.equal(reasoningRequests.length, 1, "快速双击确认只应发出一次请求");
		assert.equal(reasoningRequests[0]!.body.attemptId, "att-1");
		assert.deepEqual(Object.keys(reasoningRequests[0]!.body), ["attemptId"], "请求体严格只带 attemptId");
		assert.equal(reasoningRequests[0]!.init?.method, "POST");
		const loadingButton = document.querySelector<HTMLButtonElement>('[data-testid="reason-review-confirm-att-1"]');
		assert.equal(loadingButton?.disabled, true, "请求中确认按钮必须禁用");
		assert.match(document.querySelector('[data-reasoning-review-for="att-1"] [role="status"]')?.textContent ?? "", /正在检查/);

		await act(async () => {
			pending.resolve(Response.json({
				review: {
					judgment: "sound",
					feedback: "先核对边界条件 <img src=x onerror=alert(1)> 再下结论。",
					nextStep: "用自己的话重述关键一步 <script>alert(2)</script>。",
				},
				cached: true,
			}));
			await wait();
		});
		const feedback = document.querySelector<HTMLElement>('[data-testid="reason-review-feedback-att-1"]');
		assert.ok(feedback, "批阅成功后应直接显示反馈");
		assert.equal(document.querySelector('[data-testid="reason-review-open-att-1"]'), null);
		assert.equal(document.querySelector('[data-testid="reason-review-confirm-att-1"]'), null);
		const feedbackText = feedback.textContent ?? "";
		assert.match(feedbackText, /思路检查/);
		assert.match(feedbackText, /思路基本成立/);
		assert.match(feedbackText, /自查建议：/);
		assert.match(feedbackText, /先核对边界条件 <img src=x onerror=alert\(1\)> 再下结论。/);
		assert.match(feedbackText, /不改成绩/);
		assert.doesNotMatch(feedbackText, /完全正确|答案一定正确/);
		assert.equal(feedback.querySelector("img, script"), null, "批阅文本必须按纯文本渲染");
		assert.ok(feedback.textContent!.includes("<img src=x"), "HTML 标签应按字面文本展示");
		assert.equal(reasoningRequests.length, 1, "已返回缓存结果后不得再次调用");
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			SECRET_REASONING,
			"提交后的思路记录必须保留",
		);
		assert.ok((document.querySelector('[data-testid="practice-feedback-explanation"]')?.textContent ?? "").includes(SECRET_EXPLANATION));
	});

	it("失败时展示错误、模型设置入口与重试；重试成功后显示反馈且保留已提交作答", async () => {
		let reasoningCall = 0;
		const { fetchMock, reasoningRequests } = basePracticeFetch({
			reasoning: async () => {
				reasoningCall += 1;
				if (reasoningCall === 1) {
					return Response.json({ error: "尚未配置可用模型，请先连接模型。" }, { status: 503 });
				}
				return Response.json({
					review: {
						judgment: "concept",
						feedback: "概念表述需要核对。",
						nextStep: "对照定义再检查一次。",
					},
					cached: false,
				});
			},
		});
		await mount(<ReviewPracticeCard question={question} topicTitle="可导与连续" fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', SECRET_REASONING);
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="reason-review-open-att-1"]');
		await click('[data-testid="reason-review-confirm-att-1"]');

		assert.match(
			document.querySelector('[data-testid="reason-review-error-att-1"]')?.textContent ?? "",
			/尚未配置可用模型/,
		);
		const settingsLink = document.querySelector<HTMLAnchorElement>('[data-reasoning-review-for="att-1"] a[href="/settings"]');
		assert.ok(settingsLink, "无模型配置错误应提供设置入口");
		assert.match(settingsLink.textContent ?? "", /检查模型设置/);
		assert.ok(settingsLink.className.includes("min-h-11"));
		const retryButton = document.querySelector<HTMLButtonElement>('[data-testid="reason-review-retry-att-1"]');
		assert.ok(retryButton, "失败后应提供重试");
		assert.ok(retryButton.className.includes("min-h-11"));
		assert.equal(document.querySelector('[data-testid="reason-review-feedback-att-1"]'), null);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			SECRET_REASONING,
		);
		assert.ok((document.querySelector('[data-testid="practice-feedback-explanation"]')?.textContent ?? "").includes(SECRET_EXPLANATION));

		await click('[data-testid="reason-review-retry-att-1"]');
		assert.equal(reasoningRequests.length, 2);
		assert.deepEqual(reasoningRequests[1]!.body, { attemptId: "att-1" });
		const feedback = document.querySelector<HTMLElement>('[data-testid="reason-review-feedback-att-1"]');
		assert.ok(feedback);
		assert.match(feedback.textContent ?? "", /概念需核对/);
		assert.match(feedback.textContent ?? "", /概念表述需要核对。/);
		assert.match(feedback.textContent ?? "", /自查建议：/);
		assert.match(feedback.textContent ?? "", /对照定义再检查一次。/);
		assert.equal(document.querySelector('[data-testid="reason-review-error-att-1"]'), null);
	});

	it("请求中取消会中止并丢弃迟到响应，再次打开确认只展示新请求结果", async () => {
		const first = deferred<Response>();
		let call = 0;
		const { fetchMock, reasoningRequests } = basePracticeFetch({
			reasoning: async () => {
				call += 1;
				if (call === 1) return first.promise;
				return Response.json({
					review: {
						judgment: "insufficient",
						feedback: "新请求的反馈",
						nextStep: "补充关键一步。",
					},
					cached: false,
				});
			},
		});
		await mount(<ReviewPracticeCard question={question} topicTitle="可导与连续" fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', SECRET_REASONING);
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="reason-review-open-att-1"]');
		await click('[data-testid="reason-review-confirm-att-1"]');
		assert.equal(reasoningRequests.length, 1);
		const firstSignal = reasoningRequests[0]!.init?.signal;
		assert.ok(firstSignal);

		await click('[data-testid="reason-review-cancel-att-1"]');
		assert.equal(firstSignal.aborted, true, "取消请求中任务应中止 fetch");
		assert.ok(document.querySelector('[data-testid="reason-review-open-att-1"]'));
		await act(async () => {
			first.resolve(Response.json({
				review: {
					judgment: "calculation",
					feedback: "旧请求的迟到反馈",
					nextStep: "不应出现。",
				},
				cached: false,
			}));
			await wait();
		});
		assert.equal(document.querySelector('[data-testid="reason-review-feedback-att-1"]'), null, "迟到响应不得展示");
		assert.ok(!(document.body.textContent ?? "").includes("旧请求的迟到反馈"));
		assert.ok(document.querySelector('[data-testid="reason-review-open-att-1"]'));

		await click('[data-testid="reason-review-open-att-1"]');
		await click('[data-testid="reason-review-confirm-att-1"]');
		assert.equal(reasoningRequests.length, 2);
		const feedback = document.querySelector<HTMLElement>('[data-testid="reason-review-feedback-att-1"]');
		assert.ok(feedback);
		assert.match(feedback.textContent ?? "", /新请求的反馈/);
		assert.match(feedback.textContent ?? "", /思路信息不足/);
		assert.ok(!(feedback.textContent ?? "").includes("旧请求的迟到反馈"));
	});

	it("切到另一份作答时旧确认与在途响应都不串题", async () => {
		const pendingA = deferred<Response>();
		const calls: Array<{ body: Record<string, unknown>; init?: RequestInit }> = [];
		const fetchMock: typeof fetch = async (input, init) => {
			assert.equal(requestUrlOf(input), REASONING_PATH);
			const body = parseBody(init);
			assert.ok(body);
			calls.push({ body, init });
			if (body.attemptId === "att-a") return pendingA.promise;
			return Response.json({
				review: {
					judgment: "sound",
					feedback: "B 的反馈",
					nextStep: "B 的建议",
				},
				cached: false,
			});
		};
		const attemptA = { id: "att-a", reasoning: "A 的思路" };
		const attemptB = { id: "att-b", reasoning: "B 的思路" };
		await mount(<ReasoningReview attempt={attemptA} fetchImpl={fetchMock} />);
		await click('[data-testid="reason-review-open-att-a"]');
		await click('[data-testid="reason-review-confirm-att-a"]');
		assert.equal(calls.length, 1);
		const signalA = calls[0]!.init?.signal;
		assert.ok(signalA);

		await rerender(<ReasoningReview attempt={attemptB} fetchImpl={fetchMock} />);
		assert.equal(signalA.aborted, true, "切题/切换作答应取消旧请求");
		assert.equal(document.querySelector('[data-testid="reason-review-confirm-att-a"]'), null);
		assert.ok(document.querySelector('[data-testid="reason-review-open-att-b"]'));
		await act(async () => {
			pendingA.resolve(Response.json({
				review: { judgment: "concept", feedback: "A 的迟到反馈", nextStep: "不应串题。" },
				cached: false,
			}));
			await wait();
		});
		assert.equal(document.querySelector('[data-testid="reason-review-feedback-att-a"]'), null);
		assert.ok(!(document.body.textContent ?? "").includes("A 的迟到反馈"));
		assert.ok(document.querySelector('[data-testid="reason-review-open-att-b"]'));

		await click('[data-testid="reason-review-open-att-b"]');
		await click('[data-testid="reason-review-confirm-att-b"]');
		assert.equal(calls.length, 2);
		assert.deepEqual(calls[1]!.body, { attemptId: "att-b" });
		const feedbackB = document.querySelector<HTMLElement>('[data-testid="reason-review-feedback-att-b"]');
		assert.ok(feedbackB);
		assert.match(feedbackB.textContent ?? "", /B 的反馈/);
		assert.equal(document.querySelector('[data-testid="reason-review-feedback-att-a"]'), null);
	});
});

describe("ReasoningReview 错题本与已交卷报告接入", () => {
	it("错题本仅在主动展开解法后显示入口，并沿用 fetchImpl 完成批阅", async () => {
		const wrong = makeAttempt({
			id: "att-mistake-1",
			questionId: "mq1",
			topicId: "t1",
			choice: 2,
			answer: 0,
			reasoning: SECRET_REASONING,
			explanation: SECRET_EXPLANATION,
		});
		const mistakeQuestion: PracticeQuestion = { ...question, id: "mq1" };
		const snapshot = makeSnapshot({
			questions: [mistakeQuestion],
			mistakes: [{ question: mistakeQuestion, attempt: wrong, history: [wrong] }],
		});
		const [item] = buildMistakeViewItems(snapshot);
		assert.ok(item);
		const reasoningRequests: Array<Record<string, unknown>> = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = requestUrlOf(input);
			const body = parseBody(init);
			if (url === REASONING_PATH) {
				assert.ok(body);
				reasoningRequests.push(body);
				return Response.json({
					review: {
						judgment: "calculation",
						feedback: "计算步骤需要再核对。",
						nextStep: "检查一次符号。",
					},
					cached: false,
				});
			}
			assert.equal(url, LEARNING_PATH);
			if (body?.action === "view-mistake") return Response.json({ viewed: true });
			throw new Error(`未预期请求：${String(body?.action)}`);
		};
		await mount(
			<MistakeCard
				item={item}
				onGenerateVariant={async () => null}
				onPracticeAnswered={() => undefined}
				fetchImpl={fetchMock}
			/>,
		);
		assert.equal(document.querySelector('[data-testid="reason-review-open-att-mistake-1"]'), null, "未展开前不得泄露检查入口");
		await click('[data-testid="mistake-toggle-solution-mq1"]');
		const panel = document.querySelector<HTMLElement>('[data-testid="mistake-solution-panel-mq1"]');
		assert.ok(panel);
		assert.match(panel.textContent ?? "", /当时的选择/);
		assert.match(panel.textContent ?? "", /可能的原因/);
		assert.doesNotMatch(panel.textContent ?? "", /上次答错选择|错误原因/);
		const openButton = document.querySelector<HTMLButtonElement>('[data-testid="reason-review-open-att-mistake-1"]');
		assert.ok(openButton, "显式展开解法后应显示检查入口");
		assert.equal(reasoningRequests.length, 0);
		await click('[data-testid="reason-review-open-att-mistake-1"]');
		await click('[data-testid="reason-review-confirm-att-mistake-1"]');
		assert.deepEqual(reasoningRequests, [{ attemptId: "att-mistake-1" }]);
		assert.match(
			document.querySelector('[data-testid="reason-review-feedback-att-mistake-1"]')?.textContent ?? "",
			/计算需核对/,
		);
	});

	it("错题本已有批阅直接渲染且不二次调用；未写思路不猜想法也不显示入口", async () => {
		const cachedWrong = makeAttempt({
			id: "att-cached",
			questionId: "mq1",
			topicId: "t1",
			choice: 2,
			answer: 0,
			reasoning: SECRET_REASONING,
			reasoningReview: {
				judgment: "concept",
				feedback: "已缓存的批阅反馈",
				nextStep: "复习定义。",
			},
		});
		const noReasoningWrong = makeAttempt({
			id: "att-no-reasoning",
			questionId: "mq2",
			topicId: "t2",
			choice: 1,
			answer: 0,
			reasoning: undefined,
		});
		const q1: PracticeQuestion = { ...question, id: "mq1" };
		const q2: PracticeQuestion = { ...secondQuestion, id: "mq2" };
		const snapshot = makeSnapshot({
			questions: [q1, q2],
			mistakes: [
				{ question: q1, attempt: cachedWrong, history: [cachedWrong] },
				{ question: q2, attempt: noReasoningWrong, history: [noReasoningWrong] },
			],
		});
		const items = buildMistakeViewItems(snapshot);
		const cachedItem = items.find((entry) => entry.mistake.question.id === "mq1");
		const noReasoningItem = items.find((entry) => entry.mistake.question.id === "mq2");
		assert.ok(cachedItem && noReasoningItem);
		const reasoningRequests: unknown[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = requestUrlOf(input);
			const body = parseBody(init);
			if (url === REASONING_PATH) {
				reasoningRequests.push(body);
				throw new Error("已有批阅不得再次请求");
			}
			assert.equal(url, LEARNING_PATH);
			if (body?.action === "view-mistake") return Response.json({ viewed: true });
			throw new Error(`未预期请求：${String(body?.action)}`);
		};
		await mount(
			<>
				<MistakeCard
					item={cachedItem}
					onGenerateVariant={async () => null}
					onPracticeAnswered={() => undefined}
					fetchImpl={fetchMock}
				/>
				<MistakeCard
					item={noReasoningItem}
					onGenerateVariant={async () => null}
					onPracticeAnswered={() => undefined}
					fetchImpl={fetchMock}
				/>
			</>,
		);
		await click('[data-testid="mistake-toggle-solution-mq1"]');
		const cachedFeedback = document.querySelector<HTMLElement>('[data-testid="reason-review-feedback-att-cached"]');
		assert.ok(cachedFeedback, "已有 reasoningReview 时展开即直接渲染");
		assert.match(cachedFeedback.textContent ?? "", /已缓存的批阅反馈/);
		assert.match(cachedFeedback.textContent ?? "", /概念需核对/);
		assert.equal(document.querySelector('[data-testid="reason-review-open-att-cached"]'), null);
		assert.equal(reasoningRequests.length, 0, "已批阅结果来自快照，不得二次调用");

		await click('[data-testid="mistake-toggle-solution-mq2"]');
		assert.match(
			document.querySelector('[data-testid="mistake-reasoning-mq2"]')?.textContent ?? "",
			/当时未填写思路/,
		);
		assert.equal(document.querySelector('[data-testid="reason-review-open-att-no-reasoning"]'), null);
		assert.equal(document.querySelector('[data-testid="reason-review-feedback-att-no-reasoning"]'), null);
		assert.equal(reasoningRequests.length, 0);
	});

	it("已交卷报告只给写了思路的题显示入口，沿用 fetchImpl 并同步自然文案", async () => {
		const attemptWithReasoning = makeAttempt({
			id: "att-exam-1",
			questionId: "q1",
			topicId: "t1",
			kind: "review",
			reasoning: SECRET_REASONING,
			error: "报告里的具体错因提示",
			explanation: SECRET_EXPLANATION,
		});
		const attemptWithoutReasoning = makeAttempt({
			id: "att-exam-2",
			questionId: "q2",
			topicId: "t2",
			kind: "review",
			reasoning: undefined,
			correct: true,
			choice: 0,
			answer: 0,
			explanation: "矩阵可逆当且仅当行列式非 0。",
		});
		const exam: LearningExam = {
			id: "exam-report",
			courseId: "c1",
			startedAt: 1700000000000,
			submittedAt: 1700000100000,
			questionIds: ["q1", "q2"],
			answers: [
				{ questionId: "q1", choice: 1, reasoning: SECRET_REASONING },
				{ questionId: "q2", choice: 0 },
			],
			attempts: [attemptWithReasoning, attemptWithoutReasoning],
		};
		const snapshot = makeSnapshot({
			questions: [question, secondQuestion],
		});
		const commands: Array<Record<string, unknown>> = [];
		const reasoningRequests: Array<Record<string, unknown>> = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = requestUrlOf(input);
			const body = parseBody(init);
			if (url === REASONING_PATH) {
				assert.ok(body);
				reasoningRequests.push(body);
				return Response.json({
					review: {
						judgment: "sound",
						feedback: "报告内批阅成功",
						nextStep: "补写一步理由。",
					},
					cached: false,
				});
			}
			assert.equal(url, LEARNING_PATH);
			assert.ok(body);
			commands.push(body);
			if (body.action === "exam-get") return Response.json({ exam });
			throw new Error(`未预期命令：${String(body.action)}`);
		};
		await mount(
			<ReviewExam
				snapshot={snapshot}
				initialExamId="exam-report"
				onExamLocationChange={() => undefined}
				onExitToReview={() => undefined}
				onSelectCourse={() => undefined}
				onRedoWrong={() => undefined}
				fetchImpl={fetchMock}
			/>,
		);
		const report = document.querySelector<HTMLElement>('[data-testid="exam-report-panel"]');
		assert.ok(report, "已交卷报告应展示");
		assert.deepEqual(commands[0], { action: "exam-get", examId: "exam-report", openReport: true });
		assert.match(
			document.querySelector('[data-testid="exam-report-redo-note"]')?.textContent ?? "",
			/24 小时内重做本卷已答题不算独立作答；错题复做或重新开考不受影响/,
		);
		assert.match(report.textContent ?? "", /可能的原因：报告里的具体错因提示/);
		assert.doesNotMatch(report.textContent ?? "", /错误原因/);
		assert.ok(document.querySelector('[data-testid="reason-review-open-att-exam-1"]'));
		assert.equal(document.querySelector('[data-testid="reason-review-open-att-exam-2"]'), null);
		const q2Item = report.querySelector<HTMLElement>('[data-testid="exam-report-item-1"]');
		assert.match(q2Item?.textContent ?? "", /当时未填写思路/);
		assert.equal(reasoningRequests.length, 0);

		await click('[data-testid="reason-review-open-att-exam-1"]');
		await click('[data-testid="reason-review-confirm-att-exam-1"]');
		assert.deepEqual(reasoningRequests, [{ attemptId: "att-exam-1" }]);
		assert.match(
			document.querySelector('[data-testid="reason-review-feedback-att-exam-1"]')?.textContent ?? "",
			/报告内批阅成功/,
		);
	});

	it("未交卷的模拟考试锁定态不出现思路检查入口或解析泄露", async () => {
		const draftExam: LearningExam = {
			id: "exam-draft",
			courseId: "c1",
			startedAt: 1700000000000,
			questionIds: ["q1"],
			answers: [{ questionId: "q1", choice: 1, reasoning: SECRET_REASONING }],
		};
		const commands: Array<Record<string, unknown>> = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = requestUrlOf(input);
			const body = parseBody(init);
			if (url === REASONING_PATH) {
				throw new Error("未交卷不得请求思路批阅");
			}
			assert.equal(url, LEARNING_PATH);
			assert.ok(body);
			commands.push(body);
			if (body.action === "exam-get") return Response.json({ exam: draftExam });
			throw new Error(`未预期命令：${String(body.action)}`);
		};
		await mount(
			<ReviewExam
				snapshot={makeSnapshot({ questions: [question] })}
				initialExamId="exam-draft"
				onExamLocationChange={() => undefined}
				onExitToReview={() => undefined}
				onSelectCourse={() => undefined}
				onRedoWrong={() => undefined}
				fetchImpl={fetchMock}
			/>,
		);
		assert.ok(document.querySelector('[data-testid="exam-locked-notice"]'));
		assert.equal(document.querySelector('[data-testid^="reason-review-open-"]'), null);
		assert.equal(document.querySelector('[data-testid^="reason-review-confirm-"]'), null);
		assert.ok(!(document.body.textContent ?? "").includes("检查我的思路"));
		assert.ok(!(document.body.textContent ?? "").includes("题目或参考答案待核对"));
		assert.ok(!(document.body.textContent ?? "").includes(SECRET_EXPLANATION));
		assert.equal(
			document.querySelector('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
			"已保存的选择必须保留",
		);
		const lockedReasoning = document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]');
		assert.ok(lockedReasoning, "已保存的思路记录仍应保留");
		assert.equal(lockedReasoning.disabled, true);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-get").length, 1);
	});

	it("单独 ReasoningReview 遇到 reference 时仍自足展示判定与完整说明", async () => {
		const standaloneAttempt = makeAttempt({
			id: "att-standalone-ref",
			reasoning: SECRET_REASONING,
			reasoningReview: {
				judgment: "reference",
				feedback: "独立批阅反馈。",
				nextStep: "对照教材核对。",
			},
		});
		const fetchImpl: typeof fetch = async () => {
			throw new Error("已有快照不应发起网络请求");
		};
		await mount(<ReasoningReview attempt={standaloneAttempt} fetchImpl={fetchImpl} />);
		const feedback = document.querySelector<HTMLElement>('[data-testid="reason-review-feedback-att-standalone-ref"]');
		assert.ok(feedback);
		const text = feedback.textContent ?? "";
		assert.equal(feedback.getAttribute("data-judgment"), "reference");
		assert.equal(countOccurrences(text, REFERENCE_LABEL), 1);
		assert.equal(countOccurrences(text, REFERENCE_NOTE), 1);
		assert.match(text, /思路检查/);
		assert.match(text, /独立批阅反馈。/);
		assert.match(text, /自查建议：/);
	});

	it("练习首次批阅返回 reference 时实时取消红绿断言，中性展示分歧项且不改成绩", async () => {
		const { fetchMock, commands, reasoningRequests } = basePracticeFetch({
			reasoning: async () => Response.json({
				review: {
					judgment: "reference",
					feedback: "题目参考答案可能有误，你的思路需要对照原题核对。",
					nextStep: "对照教材例题确认参考答案。",
				},
				cached: false,
			}),
		});
		await mount(<ReviewPracticeCard question={question} topicTitle="可导与连续" fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', SECRET_REASONING);
		await click('[data-testid="practice-submit-btn"]');
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /这题答错了/);
		assert.equal(document.querySelector('[data-testid="practice-feedback"]')?.getAttribute("data-judgment"), "none");

		await click('[data-testid="reason-review-open-att-1"]');
		await click('[data-testid="reason-review-confirm-att-1"]');
		assert.equal(reasoningRequests.length, 1);
		const feedback = document.querySelector<HTMLElement>('[data-testid="practice-feedback"]');
		assert.ok(feedback);
		assert.equal(feedback.getAttribute("data-judgment"), "reference");
		const feedbackText = feedback.textContent ?? "";
		assert.match(feedbackText, /题目或参考答案待核对/);
		assert.match(feedbackText, /你的选择： B/);
		assert.match(feedbackText, /题库答案： A/);
		assert.match(feedbackText, /题库解析：/);
		assert.equal(countOccurrences(feedbackText, REFERENCE_LABEL), 1, "同一题上下文只保留一次 reference 判定");
		assert.equal(countOccurrences(feedbackText, REFERENCE_NOTE), 1, "同一题上下文只保留一次完整说明");
		assert.doesNotMatch(feedbackText, /题库错因提示|混淆了导函数连续与原函数连续/);
		assert.equal(document.querySelector('[data-testid="practice-feedback-error"]'), null, "reference 时隐藏误导性错因");
		assert.match(feedbackText, /题目参考答案可能有误/);
		assert.doesNotMatch(feedbackText, /这题答错了|回答正确|正确答案是/);
		assert.ok(!feedback.className.includes("semantic-stuck"));
		assert.ok(!feedback.className.includes("semantic-mastered"));
		assert.equal(document.querySelector('[aria-label="正确答案"]'), null);
		assert.equal(document.querySelector('[aria-label="你的错误选择"]'), null);
		const optionButtons = Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="practice-option-"]'));
		assert.equal(optionButtons.length, 4);
		for (const option of optionButtons) {
			assert.ok(!option.className.includes("semantic-mastered"), "分歧项选项不得保留绿色断言");
			assert.ok(!option.className.includes("semantic-stuck"), "分歧项选项不得保留红色断言");
		}
		const reviewText = document.querySelector('[data-testid="reason-review-feedback-att-1"]')?.textContent ?? "";
		assert.match(reviewText, /思路检查/);
		assert.match(reviewText, /题目参考答案可能有误/);
		assert.doesNotMatch(reviewText, /题目或参考答案待核对|成绩暂按题库记录/, "嵌套批阅区不重复外层判定与说明");
		assert.equal(commands.filter((cmd) => cmd.action === "answer").length, 1, "思路批阅不得改写提交记录");
	});

	it("练习已有快照 reference 重载即中性展示且不二次请求；concept 选对改为思路待核对", async () => {
		const referenceAttempt = makeAttempt({
			id: "att-ref-snapshot",
			choice: 2,
			answer: 0,
			correct: false,
			reasoningReview: {
				judgment: "reference",
				feedback: "题库参考答案待核对。",
				nextStep: "对照原题重新计算。",
			} as unknown as AttemptWithReview["reasoningReview"],
		});
		let fetchCalls = 0;
		const fetchImpl: typeof fetch = async () => {
			fetchCalls += 1;
			throw new Error("已有快照不应发起网络请求");
		};
		await mount(
			<ReviewPracticeCard
				question={question}
				topicTitle="可导与连续"
				lockedAttempt={referenceAttempt}
				fetchImpl={fetchImpl}
			/>,
		);
		assert.equal(fetchCalls, 0);
		const feedback = document.querySelector<HTMLElement>('[data-testid="practice-feedback"]');
		assert.ok(feedback);
		assert.equal(feedback.getAttribute("data-judgment"), "reference");
		const snapshotFeedbackText = feedback.textContent ?? "";
		assert.equal(countOccurrences(snapshotFeedbackText, REFERENCE_LABEL), 1);
		assert.equal(countOccurrences(snapshotFeedbackText, REFERENCE_NOTE), 1);
		assert.match(snapshotFeedbackText, /你的选择： C/);
		assert.match(snapshotFeedbackText, /题库答案： A/);
		assert.match(snapshotFeedbackText, /题库解析：/);
		assert.doesNotMatch(snapshotFeedbackText, /题库错因提示|混淆了导函数连续与原函数连续/);
		assert.equal(document.querySelector('[data-testid="practice-feedback-error"]'), null);
		assert.doesNotMatch(snapshotFeedbackText, /这题答错了/);
		assert.equal(document.querySelector('[aria-label="正确答案"]'), null);
		assert.equal(document.querySelector('[aria-label="你的错误选择"]'), null);

		const conceptAttempt = makeAttempt({
			id: "att-concept",
			choice: 0,
			answer: 0,
			correct: true,
			reasoningReview: {
				judgment: "concept",
				feedback: "关键概念还需对照定义。",
				nextStep: "复述一次定义。",
			},
		});
		await rerender(
			<ReviewPracticeCard
				question={question}
				topicTitle="可导与连续"
				lockedAttempt={conceptAttempt}
				fetchImpl={fetchImpl}
			/>,
		);
		const conceptFeedback = document.querySelector<HTMLElement>('[data-testid="practice-feedback"]');
		assert.ok(conceptFeedback);
		assert.equal(conceptFeedback.getAttribute("data-judgment"), "concept");
		assert.match(conceptFeedback.textContent ?? "", /选项正确，思路还需核对/);
		assert.doesNotMatch(conceptFeedback.textContent ?? "", /回答正确|题目或参考答案待核对/);
		assert.match(conceptFeedback.className, /semantic-mastered/);
		assert.match(conceptFeedback.textContent ?? "", /正确答案是/);

		const soundAttempt = makeAttempt({
			id: "att-sound",
			choice: 0,
			answer: 0,
			correct: true,
			reasoningReview: {
				judgment: "sound",
				feedback: "思路成立。",
				nextStep: "保持。",
			},
		});
		await rerender(
			<ReviewPracticeCard
				question={question}
				topicTitle="可导与连续"
				lockedAttempt={soundAttempt}
				fetchImpl={fetchImpl}
			/>,
		);
		const soundFeedback = document.querySelector<HTMLElement>('[data-testid="practice-feedback"]');
		assert.ok(soundFeedback);
		assert.match(soundFeedback.textContent ?? "", /回答正确/);
		assert.doesNotMatch(soundFeedback.textContent ?? "", /题目或参考答案待核对|选项正确，思路还需核对/);
		assert.equal(fetchCalls, 0);
	});

	it("在途 reference 响应遇到更换作答后作废，不把新作答改成中性分歧态", async () => {
		const pending = deferred<Response>();
		const attemptA = makeAttempt({
			id: "att-live-a",
			choice: 1,
			answer: 0,
			correct: false,
		});
		const attemptB = makeAttempt({
			id: "att-live-b",
			choice: 0,
			answer: 0,
			correct: true,
			reasoning: SECRET_REASONING,
			reasoningReview: {
				judgment: "sound",
				feedback: "B 的思路成立。",
				nextStep: "继续保持。",
			},
		});
		const fetchMock: typeof fetch = async (input, init) => {
			const url = requestUrlOf(input);
			const body = parseBody(init);
			if (url === REASONING_PATH) {
				assert.deepEqual(body, { attemptId: "att-live-a" });
				return pending.promise;
			}
			assert.equal(url, LEARNING_PATH);
			if (body?.action === "start") return Response.json({ sessionId: "sess-a" });
			if (body?.action === "answer") return Response.json({ attempt: attemptA });
			throw new Error(`未预期命令：${String(body?.action)}`);
		};
		await mount(<ReviewPracticeCard question={question} topicTitle="可导与连续" fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', SECRET_REASONING);
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="reason-review-open-att-live-a"]');
		await click('[data-testid="reason-review-confirm-att-live-a"]');

		await rerender(
			<ReviewPracticeCard
				question={question}
				topicTitle="可导与连续"
				lockedAttempt={attemptB}
				fetchImpl={fetchMock}
			/>,
		);
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /回答正确/);
		await act(async () => {
			pending.resolve(Response.json({
				review: {
					judgment: "reference",
					feedback: "迟到的 A 结果不应串到 B。",
					nextStep: "忽略。",
				},
				cached: false,
			}));
			await wait();
		});
		const feedback = document.querySelector<HTMLElement>('[data-testid="practice-feedback"]');
		assert.ok(feedback);
		assert.equal(feedback.getAttribute("data-judgment"), "sound");
		assert.match(feedback.textContent ?? "", /回答正确/);
		assert.doesNotMatch(feedback.textContent ?? "", /题目或参考答案待核对|迟到的 A 结果/);
	});
});

describe("ReasoningReview 分歧项在错题本与已交卷报告的中性展示", () => {
	it("错题本已有快照与实时批阅 reference 均取消红绿断言并保留原状态", async () => {
		const cachedWrong = makeAttempt({
			id: "att-m-cached",
			questionId: "mq1",
			topicId: "t1",
			choice: 2,
			answer: 0,
			correct: false,
			reasoning: SECRET_REASONING,
			error: "题库可能错因提示。",
			errorPattern: "自动错因标签",
			explanation: SECRET_EXPLANATION,
			reasoningReview: {
				judgment: "reference",
				feedback: "快照提示参考答案待核对。",
				nextStep: "对照教材核对。",
			} as unknown as AttemptWithReview["reasoningReview"],
		});
		const liveWrong = makeAttempt({
			id: "att-m-live",
			questionId: "mq2",
			topicId: "t2",
			choice: 1,
			answer: 0,
			correct: false,
			reasoning: SECRET_REASONING,
			error: "实时批阅前的错因提示。",
			errorPattern: "实时自动错因",
			explanation: SECRET_EXPLANATION,
		});
		const q1: PracticeQuestion = { ...question, id: "mq1" };
		const q2: PracticeQuestion = { ...secondQuestion, id: "mq2" };
		const snapshot = makeSnapshot({
			questions: [q1, q2],
			mistakes: [
				{ question: q1, attempt: cachedWrong, history: [cachedWrong] },
				{ question: q2, attempt: liveWrong, history: [liveWrong] },
			],
		});
		const items = buildMistakeViewItems(snapshot);
		const cachedItem = items.find((item) => item.mistake.question.id === "mq1");
		const liveItem = items.find((item) => item.mistake.question.id === "mq2");
		assert.ok(cachedItem && liveItem);
		const reasoningRequests: Array<Record<string, unknown>> = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = requestUrlOf(input);
			const body = parseBody(init);
			if (url === REASONING_PATH) {
				assert.ok(body);
				reasoningRequests.push(body);
				return Response.json({
					review: {
						judgment: "reference",
						feedback: "实时批阅提示参考答案待核对。",
						nextStep: "对照原题核对。",
					},
					cached: false,
				});
			}
			assert.equal(url, LEARNING_PATH);
			if (body?.action === "view-mistake") return Response.json({ viewed: true });
			throw new Error(`未预期请求：${String(body?.action)}`);
		};
		await mount(
			<>
				<MistakeCard
					item={cachedItem}
					onGenerateVariant={async () => null}
					onPracticeAnswered={() => undefined}
					fetchImpl={fetchMock}
				/>
				<MistakeCard
					item={liveItem}
					onGenerateVariant={async () => null}
					onPracticeAnswered={() => undefined}
					fetchImpl={fetchMock}
				/>
			</>,
		);

		await click('[data-testid="mistake-toggle-solution-mq1"]');
		assert.equal(reasoningRequests.length, 0, "已有快照不应再次请求批阅");
		const panel1 = document.querySelector<HTMLElement>('[data-testid="mistake-solution-panel-mq1"]');
		assert.ok(panel1);
		const panel1Text = panel1.textContent ?? "";
		assert.equal(countOccurrences(panel1Text, REFERENCE_LABEL), 1, "错题解法只保留一次 reference 判定");
		assert.equal(countOccurrences(panel1Text, REFERENCE_NOTE), 1, "错题解法只保留一次完整说明");
		assert.match(panel1Text, /你的选择：/);
		assert.match(panel1Text, /题库答案：/);
		assert.match(panel1Text, /题库解析/);
		assert.match(panel1Text, /快照提示参考答案待核对/);
		assert.doesNotMatch(panel1Text, /当时的选择|正确答案：|正确解法|可能的原因|题库错因提示|题库可能错因提示|错因标签|自动错因标签/);
		assert.equal(panel1.querySelector('[data-testid="mistake-error-reason-mq1"]'), null, "reference 时隐藏误导性错因");
		assert.equal(panel1.querySelector('[data-testid="mistake-error-pattern-mq1"]'), null, "reference 时隐藏自动错因归类");
		assert.equal(
			panel1.querySelector('[data-testid="mistake-disputed-note-mq1"]')?.textContent?.trim(),
			REFERENCE_NOTE,
		);
		const review1Text = panel1.querySelector('[data-testid="reason-review-feedback-att-m-cached"]')?.textContent ?? "";
		assert.match(review1Text, /思路检查/);
		assert.match(review1Text, /快照提示参考答案待核对/);
		assert.doesNotMatch(review1Text, /题目或参考答案待核对|成绩暂按题库记录/, "嵌套批阅区不重复外层判定与说明");
		assert.ok(!panel1.innerHTML.includes("semantic-stuck"), "分歧项详情不得保留红色断言");
		assert.ok(!panel1.innerHTML.includes("semantic-mastered"), "分歧项详情不得保留绿色断言");
		assert.equal(
			document.querySelector('[data-testid="mistake-status-mq1"]')?.getAttribute("data-status"),
			"pending",
			"已有错题记录状态保持原样，不伪造改分",
		);

		await click('[data-testid="mistake-toggle-history-mq1"]');
		const history1 = document.querySelector<HTMLElement>('[data-testid="mistake-history-panel-mq1"]');
		assert.ok(history1);
		const history1Text = history1.textContent ?? "";
		assert.equal(countOccurrences(history1Text, REFERENCE_LABEL), 1);
		assert.equal(countOccurrences(history1Text, REFERENCE_NOTE), 1);
		assert.doesNotMatch(history1Text, /题库错因提示|题库可能错因提示|自动错因标签/);

		await click('[data-testid="mistake-toggle-solution-mq2"]');
		const panel2Before = document.querySelector<HTMLElement>('[data-testid="mistake-solution-panel-mq2"]')?.textContent ?? "";
		assert.match(panel2Before, /正确解法/, "实时批阅返回前其他题仍按普通详情显示");
		assert.match(panel2Before, /可能的原因/);
		assert.match(panel2Before, /实时批阅前的错因提示/);
		assert.match(panel2Before, /错因标签：实时自动错因/);
		await click('[data-testid="reason-review-open-att-m-live"]');
		await click('[data-testid="reason-review-confirm-att-m-live"]');
		assert.deepEqual(reasoningRequests, [{ attemptId: "att-m-live" }]);
		const panel2 = document.querySelector<HTMLElement>('[data-testid="mistake-solution-panel-mq2"]');
		assert.ok(panel2);
		const panel2Text = panel2.textContent ?? "";
		assert.equal(countOccurrences(panel2Text, REFERENCE_LABEL), 1);
		assert.equal(countOccurrences(panel2Text, REFERENCE_NOTE), 1);
		assert.match(panel2Text, /你的选择：/);
		assert.match(panel2Text, /题库答案：/);
		assert.match(panel2Text, /题库解析/);
		assert.match(panel2Text, /实时批阅提示参考答案待核对/);
		assert.doesNotMatch(panel2Text, /当时的选择|正确答案：|正确解法|可能的原因|题库错因提示|实时批阅前的错因提示|错因标签|实时自动错因/);
		assert.equal(panel2.querySelector('[data-testid="mistake-error-reason-mq2"]'), null);
		assert.equal(panel2.querySelector('[data-testid="mistake-error-pattern-mq2"]'), null);
		assert.ok(!panel2.innerHTML.includes("semantic-stuck"));
		assert.ok(!panel2.innerHTML.includes("semantic-mastered"));
	});

	it("已交卷报告快照 reference 保持分数原样，concept 选对改为思路待核对", async () => {
		const referenceWrong = makeAttempt({
			id: "att-report-ref",
			questionId: "q1",
			topicId: "t1",
			kind: "review",
			choice: 1,
			answer: 0,
			correct: false,
			reasoning: SECRET_REASONING,
			error: "题库记录的具体错因提示",
			errorPattern: "报告自动错因",
			explanation: SECRET_EXPLANATION,
			reasoningReview: {
				judgment: "reference",
				feedback: "报告快照参考待核对。",
				nextStep: "对照原题。",
			} as unknown as AttemptWithReview["reasoningReview"],
		});
		const conceptCorrect = makeAttempt({
			id: "att-report-concept",
			questionId: "q2",
			topicId: "t2",
			kind: "review",
			choice: 0,
			answer: 0,
			correct: true,
			reasoning: "我按可逆定义推导。",
			explanation: "矩阵可逆当且仅当行列式非 0。",
			reasoningReview: {
				judgment: "concept",
				feedback: "关键概念还需核对。",
				nextStep: "复习定义。",
			},
		});
		const exam: LearningExam = {
			id: "exam-report-ref",
			courseId: "c1",
			startedAt: 1700000000000,
			submittedAt: 1700000100000,
			questionIds: ["q1", "q2"],
			answers: [
				{ questionId: "q1", choice: 1, reasoning: SECRET_REASONING },
				{ questionId: "q2", choice: 0, reasoning: "我按可逆定义推导。" },
			],
			attempts: [referenceWrong, conceptCorrect],
		};
		const fetchMock: typeof fetch = async (input, init) => {
			const url = requestUrlOf(input);
			const body = parseBody(init);
			if (url === REASONING_PATH) throw new Error("已有快照不得再次请求批阅");
			assert.equal(url, LEARNING_PATH);
			if (body?.action === "exam-get") return Response.json({ exam });
			throw new Error(`未预期命令：${String(body?.action)}`);
		};
		await mount(
			<ReviewExam
				snapshot={makeSnapshot({ questions: [question, secondQuestion] })}
				initialExamId="exam-report-ref"
				onExamLocationChange={() => undefined}
				onExitToReview={() => undefined}
				onSelectCourse={() => undefined}
				onRedoWrong={() => undefined}
				fetchImpl={fetchMock}
			/>,
		);
		const report = document.querySelector<HTMLElement>('[data-testid="exam-report-panel"]');
		assert.ok(report);
		assert.match(report.textContent ?? "", /答对 1 题 · 正确率 50%/);
		const item0 = report.querySelector<HTMLElement>('[data-testid="exam-report-item-0"]');
		assert.ok(item0);
		const item0Text = item0.textContent ?? "";
		assert.equal(countOccurrences(item0Text, REFERENCE_LABEL), 1, "考后报告同一题只保留一次 reference 判定");
		assert.equal(countOccurrences(item0Text, REFERENCE_NOTE), 1, "考后报告同一题只保留一次完整说明");
		assert.match(item0Text, /你的选择：/);
		assert.match(item0Text, /题库答案：/);
		assert.match(item0Text, /题库解析/);
		assert.match(item0Text, /报告快照参考待核对/);
		assert.doesNotMatch(item0Text, /回答错误|回答正确|我的答案：|正确答案：|正确解法|可能的原因|题库错因提示|题库记录的具体错因提示|报告自动错因/);
		assert.equal(
			item0.querySelector('[data-testid="exam-report-disputed-note-0"]')?.textContent?.trim(),
			REFERENCE_NOTE,
		);
		const reportReviewText = item0.querySelector('[data-testid="reason-review-feedback-att-report-ref"]')?.textContent ?? "";
		assert.match(reportReviewText, /思路检查/);
		assert.match(reportReviewText, /报告快照参考待核对/);
		assert.doesNotMatch(reportReviewText, /题目或参考答案待核对|成绩暂按题库记录/, "嵌套批阅区不重复外层判定与说明");
		assert.ok(!item0.innerHTML.includes("semantic-stuck"), "报告分歧项不得保留红色断言");
		assert.ok(!item0.innerHTML.includes("semantic-mastered"), "报告分歧项不得保留绿色断言");
		assert.ok(document.querySelector('[data-testid="queue-item-0"] [aria-label="题目或参考答案待核对"]'));
		assert.equal(document.querySelector('[data-testid="queue-item-0"] [aria-label="需复做"]'), null);

		const item1 = report.querySelector<HTMLElement>('[data-testid="exam-report-item-1"]');
		assert.ok(item1);
		assert.match(item1.textContent ?? "", /选项正确，思路还需核对/);
		assert.doesNotMatch(item1.textContent ?? "", /回答正确/);
		assert.match(item1.className + (item1.innerHTML ?? ""), /semantic-mastered/);
		assert.ok(document.querySelector('[data-testid="queue-item-1"] [aria-label="选项正确，思路还需核对"]'));
		assert.match(item1.textContent ?? "", /正确答案：/);
	});

	it("已交卷报告首次批阅返回 reference 实时中性化题目与队列且分数不变", async () => {
		const liveWrong = makeAttempt({
			id: "att-report-live",
			questionId: "q1",
			topicId: "t1",
			kind: "review",
			choice: 1,
			answer: 0,
			correct: false,
			reasoning: SECRET_REASONING,
			error: "报告里的错因提示",
			errorPattern: "实时报告自动错因",
			explanation: SECRET_EXPLANATION,
		});
		const exam: LearningExam = {
			id: "exam-report-live",
			courseId: "c1",
			startedAt: 1700000000000,
			submittedAt: 1700000100000,
			questionIds: ["q1"],
			answers: [{ questionId: "q1", choice: 1, reasoning: SECRET_REASONING }],
			attempts: [liveWrong],
		};
		const reasoningRequests: Array<Record<string, unknown>> = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = requestUrlOf(input);
			const body = parseBody(init);
			if (url === REASONING_PATH) {
				assert.ok(body);
				reasoningRequests.push(body);
				return Response.json({
					review: {
						judgment: "reference",
						feedback: "实时报告批阅提示参考待核对。",
						nextStep: "对照原题。",
					},
					cached: false,
				});
			}
			assert.equal(url, LEARNING_PATH);
			if (body?.action === "exam-get") return Response.json({ exam });
			throw new Error(`未预期命令：${String(body?.action)}`);
		};
		await mount(
			<ReviewExam
				snapshot={makeSnapshot({ questions: [question] })}
				initialExamId="exam-report-live"
				onExamLocationChange={() => undefined}
				onExitToReview={() => undefined}
				onSelectCourse={() => undefined}
				onRedoWrong={() => undefined}
				fetchImpl={fetchMock}
			/>,
		);
		const report = document.querySelector<HTMLElement>('[data-testid="exam-report-panel"]');
		assert.ok(report);
		const scoreBefore = report.querySelector('p.lh-tabular')?.textContent ?? "";
		assert.match(scoreBefore, /答对 0 题 · 正确率 0%/);
		const liveItemBefore = report.querySelector('[data-testid="exam-report-item-0"]')?.textContent ?? "";
		assert.match(liveItemBefore, /回答错误/);
		assert.match(liveItemBefore, /可能的原因：报告里的错因提示/);
		assert.ok(document.querySelector('[data-testid="queue-item-0"] [aria-label="需复做"]'));

		await click('[data-testid="reason-review-open-att-report-live"]');
		await click('[data-testid="reason-review-confirm-att-report-live"]');
		assert.deepEqual(reasoningRequests, [{ attemptId: "att-report-live" }]);
		const item = report.querySelector<HTMLElement>('[data-testid="exam-report-item-0"]');
		assert.ok(item);
		const itemText = item.textContent ?? "";
		assert.equal(countOccurrences(itemText, REFERENCE_LABEL), 1);
		assert.equal(countOccurrences(itemText, REFERENCE_NOTE), 1);
		assert.match(itemText, /你的选择：/);
		assert.match(itemText, /题库答案：/);
		assert.match(itemText, /题库解析/);
		assert.match(itemText, /实时报告批阅提示参考待核对/);
		assert.doesNotMatch(itemText, /回答错误|回答正确|我的答案：|正确答案：|正确解法|可能的原因|题库错因提示|报告里的错因提示|实时报告自动错因/);
		assert.equal(
			item.querySelector('[data-testid="exam-report-disputed-note-0"]')?.textContent?.trim(),
			REFERENCE_NOTE,
		);
		const liveReviewText = item.querySelector('[data-testid="reason-review-feedback-att-report-live"]')?.textContent ?? "";
		assert.match(liveReviewText, /思路检查/);
		assert.match(liveReviewText, /实时报告批阅提示参考待核对/);
		assert.doesNotMatch(liveReviewText, /题目或参考答案待核对|成绩暂按题库记录/, "嵌套批阅区不重复外层判定与说明");
		assert.ok(!item.innerHTML.includes("semantic-stuck"));
		assert.ok(!item.innerHTML.includes("semantic-mastered"));
		assert.ok(document.querySelector('[data-testid="queue-item-0"] [aria-label="题目或参考答案待核对"]'));
		assert.equal(document.querySelector('[data-testid="queue-item-0"] [aria-label="需复做"]'), null);
		assert.equal(report.querySelector('p.lh-tabular')?.textContent ?? "", scoreBefore, "分数保持原样，不误导已改分");
	});
});
