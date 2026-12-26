import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

function setupDom(existingStorage?: MemoryStorage) {
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	const storage = existingStorage ?? new MemoryStorage();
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
			// 提示不得直接泄露「选 A/B/C/D」答案字母或参考答案。
			assert.doesNotMatch(question.hint, /选\s*[ABCD]|参考答案/);
			assert.doesNotMatch(question.retry.hint, /选\s*[ABCD]|参考答案/);
		}
	});
});

describe("demo lesson state machine and completion-vs-mastery contract", () => {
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

		// 收起提示后 usedHint 依然保留，防偷看后合上伪装独立答对。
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

	it("counterexample: never marks independent completion or mastery when any question used a hint", () => {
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
		assert.equal(summary.completedIndependently, false);
		assert.equal(summary.claimsLongTermMastery, false);
		assert.equal(summary.status, "assisted_only");
		assert.doesNotMatch(summary.headline, /均独立答对|已掌握|已独立掌握/);
	});

	it("counterexample: never marks independent completion or mastery when any question revealed the reference answer", () => {
		let state = createInitialDemoState("practice");
		state = toggleQuestionAnswer(state, "q3");
		state = submitQuestion(selectQuestionOption(state, "q1", "a"), "q1");
		state = submitQuestion(selectQuestionOption(state, "q2", "b"), "q2");
		state = submitQuestion(selectQuestionOption(state, "q3", "b"), "q3");

		assert.equal(getAttemptOutcome(state.attempts.q3!), "answer_revealed");
		const summary = computeDemoSummary(state);
		assert.equal(summary.answerRevealedCount, 1);
		assert.equal(summary.completedIndependently, false);
		assert.equal(summary.claimsLongTermMastery, false);
		assert.equal(summary.status, "assisted_only");
		assert.doesNotMatch(summary.headline, /均独立答对|已掌握|已独立掌握/);
	});

	it("tracks wrong questions, retry anti-cheating, and recovery without claiming first-pass completion or mastery", () => {
		let state = createInitialDemoState("practice");
		state = submitQuestion(selectQuestionOption(state, "q1", "a"), "q1");
		state = submitQuestion(selectQuestionOption(state, "q2", "d"), "q2"); // 错选 2.25 m/s
		state = submitQuestion(selectQuestionOption(state, "q3", "b"), "q3");

		let summary = computeDemoSummary(state);
		assert.deepEqual(summary.wrongQuestionIds, ["q2"]);
		assert.deepEqual(summary.unresolvedWrongIds, ["q2"]);
		assert.equal(summary.completedIndependently, false);
		assert.equal(summary.claimsLongTermMastery, false);
		assert.equal(summary.status, "needs_review");

		// 反例：复练题若看了参考答案再选对，不能算独立复练通过。
		let cheatedRetry = toggleRetryAnswer(state, "q2");
		cheatedRetry = submitRetryQuestion(selectRetryOption(cheatedRetry, "q2", "c"), "q2");
		assert.deepEqual(computeDemoSummary(cheatedRetry).unresolvedWrongIds, ["q2"]);

		// 反例：复练题若看了提示再选对，也不能算独立复练通过。
		let hintedRetry = toggleRetryHint(state, "q2");
		hintedRetry = submitRetryQuestion(selectRetryOption(hintedRetry, "q2", "c"), "q2");
		assert.deepEqual(computeDemoSummary(hintedRetry).unresolvedWrongIds, ["q2"]);

		// 正例：不看提示与答案独立答对复练题，进入 recovered_needs_fresh_run，仍不宣称独立完成或长期掌握。
		state = submitRetryQuestion(selectRetryOption(state, "q2", "c"), "q2");
		summary = computeDemoSummary(state);
		assert.deepEqual(summary.unresolvedWrongIds, []);
		assert.deepEqual(summary.retryIndependentPassedIds, ["q2"]);
		assert.equal(summary.status, "recovered_needs_fresh_run");
		assert.equal(summary.completedIndependently, false);
		assert.equal(summary.claimsLongTermMastery, false);
		assert.doesNotMatch(summary.headline, /已掌握|一次掌握/);
	});

	it("reports honest completion when all 3 questions are answered independently, and never claims long-term mastery", () => {
		let state = createInitialDemoState("practice");
		state = submitQuestion(selectQuestionOption(state, "q1", "a"), "q1");
		state = submitQuestion(selectQuestionOption(state, "q2", "b"), "q2");
		state = submitQuestion(selectQuestionOption(state, "q3", "b"), "q3");

		const summary = computeDemoSummary(state);
		assert.equal(summary.independentCorrectCount, 3);
		assert.equal(summary.completedIndependently, true);
		assert.equal(summary.claimsLongTermMastery, false);
		assert.equal(summary.status, "independent_completed");
		assert.equal(summary.headline, "本节 3 题均独立答对");
		// 保留「现在独立完成」与「过几天再独立做一次才知是否记住」的学生化区别，不出现工程话术。
		assert.match(summary.detail, /过几天/);
		assert.match(summary.detail, /不代表长期掌握/);
		assert.doesNotMatch(`${summary.headline}${summary.detail}`, /延迟复习证据|本节完成摘要|已独立掌握|已掌握/);
		// 反例约束：即便全部独立答对，示范课也不得宣称「已掌握」或「已独立掌握」。
		assert.doesNotMatch(summary.headline, /已独立掌握|已掌握/);
		assert.doesNotMatch(summary.detail, /已独立掌握|已掌握/);
	});

	it("keeps every student-facing summary free of engineering jargon across statuses", () => {
		let needsReview = createInitialDemoState("practice");
		needsReview = submitQuestion(selectQuestionOption(needsReview, "q1", "a"), "q1");
		needsReview = submitQuestion(selectQuestionOption(needsReview, "q2", "d"), "q2");
		needsReview = submitQuestion(selectQuestionOption(needsReview, "q3", "b"), "q3");

		let recovered = submitRetryQuestion(selectRetryOption(needsReview, "q2", "c"), "q2");

		let assisted = createInitialDemoState("practice");
		assisted = toggleQuestionHint(assisted, "q1");
		assisted = submitQuestion(selectQuestionOption(assisted, "q1", "a"), "q1");
		assisted = submitQuestion(selectQuestionOption(assisted, "q2", "b"), "q2");
		assisted = submitQuestion(selectQuestionOption(assisted, "q3", "b"), "q3");

		let independent = createInitialDemoState("practice");
		independent = submitQuestion(selectQuestionOption(independent, "q1", "a"), "q1");
		independent = submitQuestion(selectQuestionOption(independent, "q2", "b"), "q2");
		independent = submitQuestion(selectQuestionOption(independent, "q3", "b"), "q3");

		const summaries = [
			computeDemoSummary(createInitialDemoState("practice")),
			computeDemoSummary(needsReview),
			computeDemoSummary(recovered),
			computeDemoSummary(assisted),
			computeDemoSummary(independent),
		];
		for (const summary of summaries) {
			assert.doesNotMatch(`${summary.headline}${summary.detail}`, /延迟复习证据|本节完成摘要|不含延迟复习|已掌握/);
			assert.equal(summary.claimsLongTermMastery, false);
		}
		assert.match(computeDemoSummary(recovered).detail, /过几天/);
		assert.match(computeDemoSummary(assisted).detail, /过几天/);
		assert.match(computeDemoSummary(independent).detail, /过几天/);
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

describe("DemoLesson standalone UI, public/private modes, and /demo route contract", () => {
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

			// 选中正确项 A 并提交，验证锁定且未计入独立答对。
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

			// 切换到摘要步骤，验证诚实评估绝不宣称独立完成或已掌握。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
			});
			const verdict = host.querySelector('[data-testid="demo-summary-verdict"]')!;
			assert.equal(verdict.getAttribute("data-completed-independently"), "false");
			assert.equal(verdict.getAttribute("data-claims-mastery"), "false");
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
			assert.match(host.querySelector('[data-testid="demo-car-avg-speed"]')?.textContent ?? "", /2\.05 m\/s/);
			// 重点数值必须完整且能代回算式：Δt = 0.05 时 Δs 不得被截断或四舍五入成 0.10。
			const carTrack = host.querySelector('[data-testid="demo-car-track"]')!;
			const carText = carTrack.textContent ?? "";
			assert.match(carText, /t₁ = 1\.05 s/);
			assert.match(carText, /s₁ = 1\.1025 m/);
			assert.match(carText, /Δs \/ Δt = 0\.1025 \/ 0\.05 = 2\.05 m\/s/);
			assert.doesNotMatch(carTrack.innerHTML, /truncate/);

			// 清空确认支持 Esc 取消，不误删本地数据。
			assert.ok(storage.getItem(DEMO_STORAGE_KEY));
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-trigger"]')?.click();
			});
			assert.ok(host.querySelector('[data-testid="demo-clear-local-confirm"]'));
			await act(async () => {
				const esc = Object.assign(new Event("keydown", { bubbles: true }), { key: "Escape" });
				window.dispatchEvent(esc);
			});
			assert.equal(host.querySelector('[data-testid="demo-clear-local-confirm"]'), null);
			assert.ok(storage.getItem(DEMO_STORAGE_KEY));

			// 再次触发并确认清空 → localStorage 移除并回到预测步骤。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-trigger"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-accept"]')?.click();
			});
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), null);
			assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "predict");
			assert.ok(host.querySelector('[data-testid="demo-clear-notice"]'));

			assert.equal(fetchCalls, 0);
		} finally {
			globalThis.fetch = originalFetch;
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("shows honest 3/3 independent completion without claiming mastery and exposes /courses link in private mode", async () => {
		setupDom();
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(<DemoLesson initialStep="practice" homeHref="/" coursesHref="/courses" showHeader />);
			});

			for (const [qid, opt] of [
				["q1", "a"],
				["q2", "b"],
				["q3", "b"],
			] as const) {
				await act(async () => {
					host.querySelector<HTMLButtonElement>(`[data-testid="demo-q-${qid}-option-${opt}"]`)?.click();
				});
				await act(async () => {
					host.querySelector<HTMLButtonElement>(`[data-testid="demo-q-${qid}-submit"]`)?.click();
				});
			}

			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
			});

			const verdict = host.querySelector('[data-testid="demo-summary-verdict"]')!;
			assert.equal(verdict.getAttribute("data-completed-independently"), "true");
			assert.equal(verdict.getAttribute("data-claims-mastery"), "false");
			assert.equal(verdict.getAttribute("data-status"), "independent_completed");
			assert.match(verdict.textContent ?? "", /本节 3 题均独立答对/);
			assert.match(verdict.textContent ?? "", /过几天/);
			assert.match(verdict.textContent ?? "", /不代表长期掌握/);
			assert.doesNotMatch(host.textContent ?? "", /延迟复习证据|本节完成摘要/);
			// 反例：整页文本不得把本节独立答对宣称为「已掌握」。
			assert.doesNotMatch(host.textContent ?? "", /已独立掌握|已掌握/);

			// 私人环境演示结束后提供进入 /courses 的继续练习链接。
			const coursesLink = host.querySelector<HTMLAnchorElement>('[data-testid="demo-continue-courses"]');
			assert.ok(coursesLink);
			assert.equal(coursesLink.getAttribute("href"), "/courses");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("public mode renders without header, home link, or private /courses link while keeping local clear usable", async () => {
		const { storage } = setupDom();
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(
					<DemoLesson
						initialStep="summary"
						showHeader={false}
						homeHref={null}
						coursesHref={null}
					/>,
				);
			});

			// 公开版页眉由上层 layout 提供，DemoLesson 自身不渲染 header、返回首页或私有课程链接。
			assert.equal(host.querySelector("header"), null);
			assert.equal(host.querySelector('a[href="/"]'), null);
			assert.equal(host.querySelector('a[href="/courses"]'), null);
			assert.equal(host.querySelector('[data-testid="demo-continue-courses"]'), null);
			assert.ok(host.querySelector('[data-testid="demo-clear-local-trigger"]'));
			// 公开模式说明由上层外壳统一说一次，DemoLesson 内不再重复隐私/零模型/本地数据说明。
			assert.doesNotMatch(host.textContent ?? "", /离线可跑|零模型调用|进度仅存于当前浏览器本地|示范数据仅保存在当前浏览器本地/);
			// 四个阶段按钮保持可触控（min-h-11）并提供完整无障碍名称。
			const stepNav = host.querySelector('nav[aria-label="示范课步骤"]')!;
			assert.equal(stepNav.querySelectorAll("button").length, 4);
			assert.match(host.querySelector('[data-testid="demo-step-tab-predict"]')?.className ?? "", /min-h-11/);
			assert.match(host.querySelector('[data-testid="demo-step-tab-explore"]')?.getAttribute("aria-label") ?? "", /第 2 步/);

			// 验证在公开模式下依然可切换到探索步并持久化，再通过清空恢复初始状态。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-explore"]')?.click();
			});
			assert.ok(storage.getItem(DEMO_STORAGE_KEY));
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-trigger"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-accept"]')?.click();
			});
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), null);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("keeps DemoCarTrack and ExplorerWidget synchronized after reload", async () => {
		const storage = new MemoryStorage();
		setupDom(storage);

		const host1 = document.createElement("div");
		document.body.append(host1);
		const root1 = createRoot(host1);
		try {
			await act(async () => {
				root1.render(<DemoLesson initialStep="explore" showHeader={false} homeHref={null} />);
			});
			const slider1 = host1.querySelector<HTMLInputElement>('[data-testid="explorer-slider"]')!;
			await act(async () => {
				setRangeValue(slider1, "0.2");
			});
			assert.match(host1.querySelector('[data-testid="demo-car-avg-speed"]')?.textContent ?? "", /2\.20 m\/s/);
		} finally {
			await act(async () => root1.unmount());
			host1.remove();
		}

		// 模拟刷新页面：重新挂载后小车与下方 ExplorerWidget 必须保持同一 Δt = 0.20。
		const host2 = document.createElement("div");
		document.body.append(host2);
		const root2 = createRoot(host2);
		try {
			await act(async () => {
				root2.render(<DemoLesson showHeader={false} homeHref={null} />);
			});
			assert.equal(host2.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "explore");
			assert.match(host2.querySelector('[data-testid="demo-car-avg-speed"]')?.textContent ?? "", /2\.20 m\/s/);
			const slider2 = host2.querySelector<HTMLInputElement>('[data-testid="explorer-slider"]')!;
			assert.equal(Number(slider2.value), 0.2);
		} finally {
			await act(async () => root2.unmount());
			host2.remove();
		}
	});

	it("empty summary is honest about 0 / 3 progress and offers a direct continue action", async () => {
		setupDom();
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(<DemoLesson initialStep="summary" showHeader={false} homeHref={null} />);
			});
			const verdict = host.querySelector('[data-testid="demo-summary-verdict"]')!;
			assert.equal(verdict.getAttribute("data-status"), "incomplete");
			assert.equal(verdict.getAttribute("data-completed-independently"), "false");
			assert.match(verdict.textContent ?? "", /已完成 0 \/ 3 题/);
			assert.equal(host.querySelector('[data-testid="demo-wrong-review"]'), null);
			assert.doesNotMatch(host.textContent ?? "", /延迟复习证据|本节完成摘要/);

			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-practice"]')?.click();
			});
			assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "practice");
			assert.match(host.querySelector('[data-testid="demo-practice-progress"]')?.textContent ?? "", /0 \/ 3/);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("reveals the new stage after step navigation and focuses its content container", async () => {
		const { dom } = setupDom();
		const scrollCalls: Array<{ element: Element; options: unknown }> = [];
		const focusState: { element: Element | null } = { element: null };
		Object.defineProperty(dom.window.HTMLElement.prototype, "scrollIntoView", {
			configurable: true,
			value(this: Element, options: unknown) {
				scrollCalls.push({ element: this, options });
			},
		});
		const originalFocus = dom.window.HTMLElement.prototype.focus;
		dom.window.HTMLElement.prototype.focus = function (this: Element, ...args: unknown[]) {
			focusState.element = this;
			return originalFocus.apply(this, args as never);
		};

		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<DemoLesson initialStep="predict" showHeader={false} homeHref={null} />);
			});
			assert.equal(scrollCalls.length, 0, "首次渲染不得自动滚动");
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-explore"]')?.click();
			});
			assert.equal(scrollCalls.length, 1);
			assert.equal((scrollCalls[0]!.options as { block?: string }).block, "start");
			assert.ok(scrollCalls[0]!.element.querySelector('[data-testid="demo-stage-explore"]'));
			assert.equal(focusState.element, scrollCalls[0]!.element);
			assert.equal(focusState.element?.getAttribute("tabindex"), "-1");
			assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "explore");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("app/demo/page.tsx resolves async searchParams and isolates public mode from Sidebar/Appearance chrome", async () => {
		const savedEnv = {
			LH_PUBLIC_DEMO: process.env.LH_PUBLIC_DEMO,
			VERCEL: process.env.VERCEL,
			VERCEL_ENV: process.env.VERCEL_ENV,
		};
		const restoreEnv = () => {
			for (const [key, prev] of Object.entries(savedEnv)) {
				if (prev === undefined) delete process.env[key];
				else process.env[key] = prev;
			}
		};
		try {
			delete process.env.LH_PUBLIC_DEMO;
			delete process.env.VERCEL;
			delete process.env.VERCEL_ENV;
			const element = await DemoPage({ searchParams: Promise.resolve({ step: "practice" }) });
			assert.equal(element.props.initialStep, "practice");

			const fallbackElement = await DemoPage({ searchParams: Promise.resolve({ step: "unknown" }) });
			assert.equal(fallbackElement.props.initialStep, undefined);

			// 公开模式直接渲染 DemoLesson，并显式关闭私人页眉与私有路由入口。
			process.env.LH_PUBLIC_DEMO = "1";
			const publicElement = await DemoPage({ searchParams: Promise.resolve({ step: "practice" }) });
			assert.equal(publicElement.type, DemoLesson);
			assert.equal(publicElement.props.initialStep, "practice");
			assert.equal(publicElement.props.showHeader, false);
			assert.equal(publicElement.props.homeHref, null);
			assert.equal(publicElement.props.coursesHref, null);

			// 反例：VERCEL_ENV 存在时同样属于公开部署，不能误走私人 chrome。
			delete process.env.LH_PUBLIC_DEMO;
			process.env.VERCEL_ENV = "production";
			const vercelElement = await DemoPage({ searchParams: Promise.resolve({ step: "unknown" }) });
			assert.equal(vercelElement.type, DemoLesson);
			assert.equal(vercelElement.props.initialStep, undefined);
		} finally {
			restoreEnv();
		}

		// 源码隔离契约：直接使用真实的 @/src/server isPublicDemo，且顶层不静态引用依赖 Sidebar/Appearance 的 chrome。
		const source = readFileSync(new URL("../app/demo/page.tsx", import.meta.url), "utf8");
		assert.match(source, /import\s*\{\s*isPublicDemo\s*\}\s*from\s*["']@\/src\/server["']/);
		assert.doesNotMatch(source, /from\s+["']@\/src\/server\//);
		assert.doesNotMatch(source, /readIsPublicDemo|as\s*\{\s*isPublicDemo\??:|同事分支合并|兼容读取/);
		assert.doesNotMatch(source, /^\s*import\s+.*demo-page-chrome/m);
		assert.doesNotMatch(source, /components\/sidebar|components\/settings\/appearance/);
		assert.match(source, /showHeader=\{false\}/);
		assert.match(source, /homeHref=\{null\}/);
		assert.match(source, /coursesHref=\{null\}/);
	});
});
