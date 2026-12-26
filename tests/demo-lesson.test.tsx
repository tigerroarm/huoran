import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRoot } from "react-dom/client";
import { parseHTML } from "linkedom";
import {
	DEMO_ANCHOR_T0,
	DEMO_EXPLORER_BLOCK,
	DEMO_PRACTICE_QUESTIONS,
	demoAverageVelocity,
	demoDisplacement,
	demoInstantVelocity,
	isDemoDtConverged,
} from "../components/huoran/demo-lesson-data.ts";
import {
	DEMO_STORAGE_KEY,
	clearLocalDemoState,
	computeDemoSummary,
	createInitialDemoState,
	deserializeDemoState,
	getAttemptOutcome,
	parseDemoStep,
	readLocalDemoState,
	selectPrediction,
	selectQuestionOption,
	selectRetryOption,
	setDemoStep,
	submitQuestion,
	submitRetryQuestion,
	toggleQuestionAnswer,
	toggleQuestionHint,
	toggleRetryAnswer,
	toggleRetryHint,
	writeLocalDemoState,
	type StorageLike,
} from "../components/huoran/demo-lesson-state.ts";
import { DemoLesson } from "../components/huoran/demo-lesson.tsx";
import DemoPage from "../app/demo/page.tsx";
import { normalizeStudyUi } from "../src/core/study-ui.ts";

class MemoryStorage implements StorageLike {
	private store = new Map<string, string>();
	getItem(key: string): string | null {
		return this.store.get(key) ?? null;
	}
	setItem(key: string, value: string): void {
		this.store.set(key, value);
	}
	removeItem(key: string): void {
		this.store.delete(key);
	}
	size(): number {
		return this.store.size;
	}
}

function setupDom() {
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	const storage = new MemoryStorage();
	Object.assign(dom.window, { localStorage: storage });
	Object.assign(globalThis, {
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		Event: dom.window.Event,
		KeyboardEvent: dom.window.KeyboardEvent,
		Node: dom.window.Node,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return { dom, storage };
}

function setRangeValue(input: HTMLInputElement, value: string) {
	const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
	if (setter) setter.call(input, value);
	else input.value = value;
	input.dispatchEvent(new Event("input", { bubbles: true }));
	input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("demo lesson math and explorer alignment", () => {
	it("matches ExplorerWidget secant-tangent exact values for s(t) = t² at t₀ = 1", () => {
		assert.equal(DEMO_ANCHOR_T0, 1);
		assert.equal(demoDisplacement(1), 1);
		assert.equal(demoInstantVelocity(1), 2);
		assert.equal(Number(demoAverageVelocity(1, 1.0).toFixed(2)), 3.0);
		assert.equal(Number(demoAverageVelocity(1, 0.5).toFixed(2)), 2.5);
		assert.equal(Number(demoAverageVelocity(1, 0.2).toFixed(2)), 2.2);
		assert.equal(Number(demoAverageVelocity(1, 0.05).toFixed(2)), 2.05);
		assert.equal(isDemoDtConverged(0.2), false);
		assert.equal(isDemoDtConverged(0.1), true);
		assert.equal(isDemoDtConverged(0.05), true);

		const normalized = normalizeStudyUi({ title: "示范课", blocks: [DEMO_EXPLORER_BLOCK] });
		assert.equal(normalized.blocks[0]?.type, "explorer");
		assert.equal(normalized.blocks[0]?.preset, "secant-tangent");
		assert.equal(normalized.blocks[0]?.initial, 1.0);
		assert.equal(normalized.blocks[0]?.min, 0.05);
		assert.equal(normalized.blocks[0]?.max, 1.5);
	});

	it("ensures every practice and retry question has a valid correct option and non-leaking hint", () => {
		for (const question of DEMO_PRACTICE_QUESTIONS) {
			assert.ok(question.options.some((o) => o.id === question.correctOptionId));
			assert.ok(question.retry.options.some((o) => o.id === question.retry.correctOptionId));
			// 提示不得直接泄露「选 A/B/C/D」答案字母。
			assert.doesNotMatch(question.hint, /选\s*[ABCD]|参考答案/);
			assert.doesNotMatch(question.retry.hint, /选\s*[ABCD]|参考答案/);
		}
	});
});

describe("demo lesson state machine and honest mastery contract", () => {
	it("locks each question after submit and keeps hint and answer strictly separated", () => {
		let state = createInitialDemoState("practice");

		// 未选选项不能提交。
		const beforeSelect = submitQuestion(state, "q1");
		assert.equal(beforeSelect.attempts.q1?.submitted, false);

		// 展开提示不会展开参考答案，也不会标记 usedAnswer。
		state = toggleQuestionHint(state, "q1");
		assert.equal(state.attempts.q1?.hintOpen, true);
		assert.equal(state.attempts.q1?.usedHint, true);
		assert.equal(state.attempts.q1?.answerOpen, false);
		assert.equal(state.attempts.q1?.usedAnswer, false);

		// 收起提示后 usedHint 依然保留，防偷看后合上伪装独立掌握。
		state = toggleQuestionHint(state, "q1");
		assert.equal(state.attempts.q1?.hintOpen, false);
		assert.equal(state.attempts.q1?.usedHint, true);

		// 展开参考答案独立记录，且不触碰提示。
		state = toggleQuestionAnswer(state, "q2");
		assert.equal(state.attempts.q2?.answerOpen, true);
		assert.equal(state.attempts.q2?.usedAnswer, true);
		assert.equal(state.attempts.q2?.hintOpen, false);
		assert.equal(state.attempts.q2?.usedHint, false);

		// 提交后锁定：不能修改答案选项。
		state = selectQuestionOption(state, "q1", "a");
		state = submitQuestion(state, "q1");
		assert.equal(state.attempts.q1?.submitted, true);
		const afterLockAttempt = selectQuestionOption(state, "q1", "b");
		assert.equal(afterLockAttempt.attempts.q1?.selectedOptionId, "a");
	});

	it("counterexample: never claims mastery when any question used a hint", () => {
		let state = createInitialDemoState("practice");
		// q1 看提示后答对，q2/q3 独立答对。
		state = toggleQuestionHint(state, "q1");
		state = toggleQuestionHint(state, "q1"); // 即便收起提示也不得清除记账
		state = submitQuestion(selectQuestionOption(state, "q1", "a"), "q1");
		state = submitQuestion(selectQuestionOption(state, "q2", "b"), "q2");
		state = submitQuestion(selectQuestionOption(state, "q3", "b"), "q3");

		assert.equal(getAttemptOutcome(state.attempts.q1!), "assisted_correct");
		const summary = computeDemoSummary(state);
		assert.equal(summary.correctCount, 3);
		assert.equal(summary.independentCorrectCount, 2);
		assert.equal(summary.hintAssistedCount, 1);
		assert.equal(summary.mastered, false);
		assert.equal(summary.status, "assisted_only");
		assert.doesNotMatch(summary.headline, /已独立掌握/);
	});

	it("counterexample: never claims mastery when any question revealed the reference answer", () => {
		let state = createInitialDemoState("practice");
		state = toggleQuestionAnswer(state, "q3");
		state = submitQuestion(selectQuestionOption(state, "q1", "a"), "q1");
		state = submitQuestion(selectQuestionOption(state, "q2", "b"), "q2");
		state = submitQuestion(selectQuestionOption(state, "q3", "b"), "q3");

		assert.equal(getAttemptOutcome(state.attempts.q3!), "answer_revealed");
		const summary = computeDemoSummary(state);
		assert.equal(summary.answerRevealedCount, 1);
		assert.equal(summary.mastered, false);
		assert.equal(summary.status, "assisted_only");
	});

	it("tracks wrong questions, retry anti-cheating, and recovery without false first-pass mastery", () => {
		let state = createInitialDemoState("practice");
		state = submitQuestion(selectQuestionOption(state, "q1", "a"), "q1");
		state = submitQuestion(selectQuestionOption(state, "q2", "d"), "q2"); // 错选 2.25 m/s
		state = submitQuestion(selectQuestionOption(state, "q3", "b"), "q3");

		let summary = computeDemoSummary(state);
		assert.deepEqual(summary.wrongQuestionIds, ["q2"]);
		assert.deepEqual(summary.unresolvedWrongIds, ["q2"]);
		assert.equal(summary.mastered, false);
		assert.equal(summary.status, "needs_review");

		// 反例：复练题若看了参考答案再选对，不能算独立复练通过。
		let cheatedRetry = toggleRetryAnswer(state, "q2");
		cheatedRetry = submitRetryQuestion(selectRetryOption(cheatedRetry, "q2", "c"), "q2");
		assert.deepEqual(computeDemoSummary(cheatedRetry).unresolvedWrongIds, ["q2"]);

		// 反例：复练题若看了提示再选对，也不能算独立复练通过。
		let hintedRetry = toggleRetryHint(state, "q2");
		hintedRetry = submitRetryQuestion(selectRetryOption(hintedRetry, "q2", "c"), "q2");
		assert.deepEqual(computeDemoSummary(hintedRetry).unresolvedWrongIds, ["q2"]);

		// 正例：不看提示与答案独立答对复练题，进入 recovered_needs_fresh_run，仍不虚报 mastered。
		state = submitRetryQuestion(selectRetryOption(state, "q2", "c"), "q2");
		summary = computeDemoSummary(state);
		assert.deepEqual(summary.unresolvedWrongIds, []);
		assert.deepEqual(summary.retryIndependentPassedIds, ["q2"]);
		assert.equal(summary.status, "recovered_needs_fresh_run");
		assert.equal(summary.mastered, false);
	});

	it("awards mastery only when all primary questions are answered independently and correctly", () => {
		let state = createInitialDemoState("practice");
		state = submitQuestion(selectQuestionOption(state, "q1", "a"), "q1");
		state = submitQuestion(selectQuestionOption(state, "q2", "b"), "q2");
		state = submitQuestion(selectQuestionOption(state, "q3", "b"), "q3");

		const summary = computeDemoSummary(state);
		assert.equal(summary.independentCorrectCount, 3);
		assert.equal(summary.mastered, true);
		assert.equal(summary.status, "mastered");
	});

	it("persists to local storage only, honors URL step override, and clears cleanly", () => {
		const storage = new MemoryStorage();
		let state = createInitialDemoState("predict");
		state = selectPrediction(state, "p2");
		state = setDemoStep(state, "explore");
		state = submitQuestion(selectQuestionOption(state, "q1", "a"), "q1");

		assert.equal(writeLocalDemoState(storage, state), true);
		assert.equal(storage.size(), 1);

		// 普通恢复保留步骤与作答。
		const restored = readLocalDemoState(storage);
		assert.equal(restored.currentStep, "explore");
		assert.equal(restored.predictionId, "p2");
		assert.equal(restored.attempts.q1?.submitted, true);

		// 直接访问 /demo?step=practice 时，URL 参数优先于本地保存的步骤。
		const practiceDirect = readLocalDemoState(storage, parseDemoStep("practice"));
		assert.equal(practiceDirect.currentStep, "practice");
		assert.equal(practiceDirect.attempts.q1?.submitted, true);

		// 损坏 JSON 安全降级。
		assert.equal(deserializeDemoState("{broken-json", "practice").currentStep, "practice");

		// 显式清空。
		assert.equal(clearLocalDemoState(storage), true);
		assert.equal(storage.getItem(DEMO_STORAGE_KEY), null);
	});
});

describe("DemoLesson standalone UI and /demo route integration", () => {
	it("runs standalone without Sidebar/Settings providers, makes zero network calls, and supports full practice/retry/clear flow", async () => {
		const { storage } = setupDom();
		const originalFetch = globalThis.fetch;
		let fetchCalls = 0;
		globalThis.fetch = (async () => {
			fetchCalls++;
			throw new Error("Offline demo must never call fetch");
		}) as typeof fetch;

		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			// 直接以 /demo?step=practice 的等效参数挂载独立 DemoLesson（零上下文依赖）。
			await act(async () => {
				root.render(<DemoLesson initialStep="practice" />);
			});

			assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "practice");
			assert.ok(host.querySelector('[data-testid="demo-stage-practice"]'));

			// 第 1 题：只点「看提示」，验证提示可见而参考答案面板未展开。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q1-hint-btn"]')?.click();
			});
			assert.ok(host.querySelector('[data-testid="demo-q-q1-hint-panel"]'));
			assert.equal(host.querySelector('[data-testid="demo-q-q1-answer-panel"]'), null);

			// 选中正确项 A 并提交，验证锁定且不计为独立掌握。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q1-option-a"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q1-submit"]')?.click();
			});
			const q1Card = host.querySelector('[data-testid="demo-q-q1-card"]')!;
			assert.equal(q1Card.getAttribute("data-locked"), "true");
			assert.equal(q1Card.getAttribute("data-outcome"), "assisted_correct");
			assert.equal(host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q1-option-b"]')?.disabled, true);

			// 第 2 题：故意选错项 D 并提交，验证加入错题回顾与复练。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q2-option-d"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q2-submit"]')?.click();
			});

			// 第 3 题：只点「查看参考答案」，验证不触发提示面板；提交后记为 answer_revealed。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q3-answer-btn"]')?.click();
			});
			assert.ok(host.querySelector('[data-testid="demo-q-q3-answer-panel"]'));
			assert.equal(host.querySelector('[data-testid="demo-q-q3-hint-panel"]'), null);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q3-option-b"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q3-submit"]')?.click();
			});
			assert.equal(
				host.querySelector('[data-testid="demo-q-q3-card"]')?.getAttribute("data-outcome"),
				"answer_revealed",
			);

			// 全部提交后，错题回顾与复练区出现。
			assert.ok(host.querySelector('[data-testid="demo-wrong-review"]'));
			assert.ok(host.querySelector('[data-testid="demo-wrong-item-q2"]'));

			// 切换到摘要步骤，验证诚实评估绝不宣称已掌握。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
			});
			const verdict = host.querySelector('[data-testid="demo-summary-verdict"]')!;
			assert.equal(verdict.getAttribute("data-mastered"), "false");
			assert.equal(verdict.getAttribute("data-status"), "needs_review");

			// 切换到探索步骤，验证复用既有 ExplorerWidget（secant-tangent）并同步加速小车平均速度。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-explore"]')?.click();
			});
			assert.ok(host.querySelector('[data-testid="explorer-widget"][data-preset="secant-tangent"]'));
			assert.ok(host.querySelector('[data-testid="demo-car-track"]'));
			const slider = host.querySelector<HTMLInputElement>('[data-testid="explorer-slider"]')!;
			await act(async () => {
				setRangeValue(slider, "0.05");
			});
			assert.match(
				host.querySelector('[data-testid="demo-car-avg-speed"]')?.textContent ?? "",
				/2\.05 m\/s/,
			);

			// 显式清空本地数据：点击触发 → 确认清空 → localStorage 移除并回到预测步骤。
			assert.ok(storage.getItem(DEMO_STORAGE_KEY));
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-trigger"]')?.click();
			});
			assert.ok(host.querySelector('[data-testid="demo-clear-local-confirm"]'));
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-accept"]')?.click();
			});
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), null);
			assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "predict");
			assert.ok(host.querySelector('[data-testid="demo-clear-notice"]'));

			// 整个离线示范课零网络请求。
			assert.equal(fetchCalls, 0);
		} finally {
			globalThis.fetch = originalFetch;
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("app/demo/page.tsx resolves async searchParams for /demo?step=practice", async () => {
		const element = await DemoPage({ searchParams: Promise.resolve({ step: "practice" }) });
		assert.equal(element.props.initialStep, "practice");

		const fallbackElement = await DemoPage({ searchParams: Promise.resolve({ step: "unknown" }) });
		assert.equal(fallbackElement.props.initialStep, undefined);
	});
});
