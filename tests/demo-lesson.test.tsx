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
	DEMO_PREDICTION_OPTIONS,
	DEMO_TAKEAWAYS,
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
import {
	courseDetailHref,
	courseReviewHref,
	parseContinueCalculusPayload,
} from "../components/huoran/continue-calculus.ts";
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

	it("states the derivative as a two-layer limit and separates 0.05 s approximation from instantaneous velocity", () => {
		const q1 = DEMO_PRACTICE_QUESTIONS.find((question) => question.id === "q1")!;
		const q1Retry = q1.retry;
		// 反例：不得再把导数概括成「先消去公因子」，也不得把 0/0 当成可代入的值。
		assert.doesNotMatch(q1.explanation, /导数的本质是在 Δt ≠ 0 时先消去公因子/);
		assert.match(q1.explanation, /Δt = 0 时分母为 0/);
		assert.match(q1.explanation, /不能直接代入/);
		assert.match(q1.explanation, /Δt ≠ 0 时约分得到 Δs \/ Δt = 2 \+ Δt/);
		assert.match(q1.explanation, /趋近同一个有限值，这个极限才是导数/);
		assert.match(q1Retry.explanation, /2\.05 m\/s 只是近似/);
		assert.match(q1Retry.explanation, /极限 2\.00 m\/s 才是瞬时速度/);

		// 图中只画正 Δt，负 Δt 从另一侧检验，两侧差商都趋近有限值 2。
		assert.equal(Number(demoAverageVelocity(DEMO_ANCHOR_T0, -0.05).toFixed(2)), 1.95);
		assert.ok(Math.abs(demoAverageVelocity(DEMO_ANCHOR_T0, -0.05) - demoInstantVelocity(DEMO_ANCHOR_T0)) < 0.1);
		assert.ok(Math.abs(demoAverageVelocity(DEMO_ANCHOR_T0, 0.05) - demoInstantVelocity(DEMO_ANCHOR_T0)) < 0.1);
		assert.ok(Number.isNaN(demoAverageVelocity(DEMO_ANCHOR_T0, 0)));

		const p2 = DEMO_PREDICTION_OPTIONS.find((option) => option.id === "p2")!;
		assert.match(p2.reflection, /2\.05 m\/s/);
		assert.match(p2.reflection, /极限 2\.00 m\/s/);
		assert.doesNotMatch(p2.reflection, /收敛到 2\.00 m\/s/);

		const takeaways = DEMO_TAKEAWAYS.join("\n");
		assert.match(takeaways, /Δs 是位移，不是路程/);
		assert.match(takeaways, /趋近同一个有限值，这个极限才是导数/);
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

	it("regression: audits every summary branch copy for accuracy, non-repetition, phrasing rules, and real action names", () => {
		const incompleteZero = createInitialDemoState("practice");
		const incompleteClean = submitQuestion(selectQuestionOption(createInitialDemoState("practice"), "q1", "a"), "q1");
		const incompleteWithWrong = submitQuestion(selectQuestionOption(createInitialDemoState("practice"), "q2", "d"), "q2");

		let needsReviewOpen = createInitialDemoState("practice");
		needsReviewOpen = submitQuestion(selectQuestionOption(needsReviewOpen, "q1", "a"), "q1");
		needsReviewOpen = submitQuestion(selectQuestionOption(needsReviewOpen, "q2", "d"), "q2");
		needsReviewOpen = submitQuestion(selectQuestionOption(needsReviewOpen, "q3", "b"), "q3");

		let needsReviewMixed = createInitialDemoState("practice");
		needsReviewMixed = submitQuestion(selectQuestionOption(needsReviewMixed, "q1", "b"), "q1"); // 错选
		needsReviewMixed = submitQuestion(selectQuestionOption(needsReviewMixed, "q2", "d"), "q2"); // 错选
		needsReviewMixed = submitQuestion(selectQuestionOption(needsReviewMixed, "q3", "b"), "q3");
		needsReviewMixed = submitRetryQuestion(selectRetryOption(needsReviewMixed, "q1", "b"), "q1"); // q1 复练答错锁定，q2 复练未交

		const needsReviewLockedHint = submitRetryQuestion(
			selectRetryOption(toggleRetryHint(needsReviewOpen, "q2"), "q2", "c"),
			"q2",
		);
		const needsReviewLockedAnswer = submitRetryQuestion(
			selectRetryOption(toggleRetryAnswer(needsReviewOpen, "q2"), "q2", "c"),
			"q2",
		);
		const needsReviewLockedBoth = submitRetryQuestion(
			selectRetryOption(toggleRetryAnswer(toggleRetryHint(needsReviewOpen, "q2"), "q2"), "q2", "c"),
			"q2",
		);
		const needsReviewLockedWrong = submitRetryQuestion(selectRetryOption(needsReviewOpen, "q2", "a"), "q2");

		const recoveredClean = submitRetryQuestion(selectRetryOption(needsReviewOpen, "q2", "c"), "q2");
		let recoveredWithMainHint = createInitialDemoState("practice");
		recoveredWithMainHint = submitQuestion(selectQuestionOption(toggleQuestionHint(recoveredWithMainHint, "q1"), "q1", "a"), "q1");
		recoveredWithMainHint = submitQuestion(selectQuestionOption(recoveredWithMainHint, "q2", "d"), "q2");
		recoveredWithMainHint = submitQuestion(selectQuestionOption(recoveredWithMainHint, "q3", "b"), "q3");
		recoveredWithMainHint = submitRetryQuestion(selectRetryOption(recoveredWithMainHint, "q2", "c"), "q2");

		let assistedHintOnly = createInitialDemoState("practice");
		assistedHintOnly = submitQuestion(selectQuestionOption(toggleQuestionHint(assistedHintOnly, "q1"), "q1", "a"), "q1");
		assistedHintOnly = submitQuestion(selectQuestionOption(assistedHintOnly, "q2", "b"), "q2");
		assistedHintOnly = submitQuestion(selectQuestionOption(assistedHintOnly, "q3", "b"), "q3");

		let assistedAnswerOnly = createInitialDemoState("practice");
		assistedAnswerOnly = submitQuestion(selectQuestionOption(assistedAnswerOnly, "q1", "a"), "q1");
		assistedAnswerOnly = submitQuestion(selectQuestionOption(toggleQuestionAnswer(assistedAnswerOnly, "q2"), "q2", "b"), "q2");
		assistedAnswerOnly = submitQuestion(selectQuestionOption(assistedAnswerOnly, "q3", "b"), "q3");

		let assistedBoth = createInitialDemoState("practice");
		assistedBoth = submitQuestion(selectQuestionOption(toggleQuestionHint(assistedBoth, "q1"), "q1", "a"), "q1");
		assistedBoth = submitQuestion(selectQuestionOption(toggleQuestionAnswer(assistedBoth, "q2"), "q2", "b"), "q2");
		assistedBoth = submitQuestion(selectQuestionOption(assistedBoth, "q3", "b"), "q3");

		let independent = createInitialDemoState("practice");
		independent = submitQuestion(selectQuestionOption(independent, "q1", "a"), "q1");
		independent = submitQuestion(selectQuestionOption(independent, "q2", "b"), "q2");
		independent = submitQuestion(selectQuestionOption(independent, "q3", "b"), "q3");

		const cases = [
			{ name: "incomplete-zero", state: incompleteZero, status: "incomplete" },
			{ name: "incomplete-clean", state: incompleteClean, status: "incomplete" },
			{ name: "incomplete-with-wrong", state: incompleteWithWrong, status: "incomplete" },
			{ name: "needs-review-open", state: needsReviewOpen, status: "needs_review" },
			{ name: "needs-review-mixed", state: needsReviewMixed, status: "needs_review" },
			{ name: "needs-review-locked-hint", state: needsReviewLockedHint, status: "needs_review" },
			{ name: "needs-review-locked-answer", state: needsReviewLockedAnswer, status: "needs_review" },
			{ name: "needs-review-locked-both", state: needsReviewLockedBoth, status: "needs_review" },
			{ name: "needs-review-locked-wrong", state: needsReviewLockedWrong, status: "needs_review" },
			{ name: "recovered-clean", state: recoveredClean, status: "recovered_needs_fresh_run" },
			{ name: "recovered-with-main-hint", state: recoveredWithMainHint, status: "recovered_needs_fresh_run" },
			{ name: "assisted-hint-only", state: assistedHintOnly, status: "assisted_only" },
			{ name: "assisted-answer-only", state: assistedAnswerOnly, status: "assisted_only" },
			{ name: "assisted-both", state: assistedBoth, status: "assisted_only" },
			{ name: "independent", state: independent, status: "independent_completed" },
		] as const;

		const allowedActionNames = new Set(["继续本节练习", "重做三道题", "重学整节课"]);
		for (const item of cases) {
			const summary = computeDemoSummary(item.state);
			assert.equal(summary.status, item.status, item.name);
			assert.equal(summary.claimsLongTermMastery, false, item.name);
			const fullCopy = `${summary.headline}${summary.detail}`;

			// 反例：禁止旧按钮引用与公开模式不存在的私人控件名。
			assert.doesNotMatch(
				fullCopy,
				/再来一次|只重做练习题|返回工作台|去课程页选课|接着学导数|去选课/,
				`${item.name} 不得引用废弃按钮或仅私人环境存在的控件`,
			);
			// 反例：禁止冒号与「不是……而是……」句式。
			assert.doesNotMatch(fullCopy, /[:：]/, `${item.name} 小结不得使用冒号`);
			assert.doesNotMatch(fullCopy, /不是.*而是|并非.*而是/, `${item.name} 小结不得使用「不是……而是……」`);
			// 反例：禁止声称长期掌握或已写入正式个人档案。
			assert.doesNotMatch(
				fullCopy,
				/已掌握|已独立掌握|一次掌握|写入正式|正式档案|个人档案|同步到课程|延迟复习证据|本节完成摘要|不含延迟复习/,
				`${item.name} 小结不得声称掌握或写入正式档案`,
			);
			// 反例：detail 不重复下方统计条数字。
			assert.doesNotMatch(
				summary.detail,
				/\d+\s*\/\s*\d+|看了提示\s*\d+|看了参考答案\s*\d+|还有\s*\d+\s*道|全部\s*3\s*道/,
				`${item.name} detail 不应重复下方统计条数字`,
			);
			// 所有「...」动作名必须属于当前页面真实且全模式存在的控件集合。
			for (const match of fullCopy.matchAll(/「([^」]+)」/g)) {
				assert.ok(allowedActionNames.has(match[1]!), `${item.name} 引用了未知控件「${match[1]}」`);
			}
		}

		// 各分支语义准确性核对：
		// 1. incomplete 明确指向「继续本节练习」，有错题时同步提示下方错因。
		assert.match(computeDemoSummary(incompleteZero).detail, /「继续本节练习」/);
		assert.match(computeDemoSummary(incompleteWithWrong).detail, /错因/);

		// 2. needs_review 区分未提交复练题与已锁定未通过复练题，不引导学生操作已锁定题卡。
		assert.match(computeDemoSummary(needsReviewOpen).detail, /错因/);
		assert.match(computeDemoSummary(needsReviewOpen).detail, /同类变式题/);
		assert.match(computeDemoSummary(needsReviewLockedHint).headline, /提示/);
		assert.doesNotMatch(computeDemoSummary(needsReviewLockedHint).headline, /参考答案/);
		assert.match(computeDemoSummary(needsReviewLockedHint).detail, /已锁定/);
		assert.match(computeDemoSummary(needsReviewLockedHint).detail, /「重做三道题」/);
		assert.match(computeDemoSummary(needsReviewLockedHint).detail, /「重学整节课」/);
		assert.match(computeDemoSummary(needsReviewLockedAnswer).headline, /参考答案/);
		assert.doesNotMatch(computeDemoSummary(needsReviewLockedAnswer).headline, /提示/);
		assert.match(computeDemoSummary(needsReviewLockedBoth).headline, /提示和参考答案/);
		assert.match(computeDemoSummary(needsReviewLockedWrong).detail, /已锁定/);
		assert.match(computeDemoSummary(needsReviewLockedWrong).detail, /错因和解析/);
		assert.match(computeDemoSummary(needsReviewLockedWrong).detail, /「重做三道题」/);

		// 3. recovered_needs_fresh_run 明确错因、解析、不算独立答对与新按钮动作。
		const recoveredSummary = computeDemoSummary(recoveredClean);
		assert.match(recoveredSummary.detail, /错因和解析/);
		assert.match(recoveredSummary.detail, /不算独立答对/);
		assert.match(recoveredSummary.detail, /「重做三道题」/);
		assert.match(recoveredSummary.detail, /「重学整节课」/);
		assert.match(computeDemoSummary(recoveredWithMainHint).detail, /看过提示/);

		// 4. assisted_only 按实际辅助方式精准提示，区分仅提示 / 仅参考答案 / 两者皆看。
		const hintOnlySummary = computeDemoSummary(assistedHintOnly);
		assert.match(hintOnlySummary.headline, /看过提示/);
		assert.doesNotMatch(hintOnlySummary.headline, /参考答案/);
		assert.match(hintOnlySummary.detail, /不算独立答对/);
		assert.match(hintOnlySummary.detail, /「重做三道题」/);
		assert.match(hintOnlySummary.detail, /「重学整节课」/);

		const answerOnlySummary = computeDemoSummary(assistedAnswerOnly);
		assert.match(answerOnlySummary.headline, /看过参考答案/);
		assert.doesNotMatch(answerOnlySummary.headline, /提示/);
		assert.match(answerOnlySummary.detail, /解析/);
		assert.match(answerOnlySummary.detail, /「重做三道题」/);

		const bothSummary = computeDemoSummary(assistedBoth);
		assert.match(bothSummary.headline, /提示和参考答案/);
		assert.match(bothSummary.detail, /解析/);

		// 5. independent_completed 明确独立完成、不代表长期掌握与下一步真实动作。
		const independentSummary = computeDemoSummary(independent);
		assert.equal(independentSummary.headline, "本节 3 题均独立答对");
		assert.match(independentSummary.detail, /不代表长期掌握/);
		assert.match(independentSummary.detail, /「重学整节课」/);
		assert.match(independentSummary.detail, /「重做三道题」/);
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

			// 全部提交后，错题回顾与再试一次区出现。
			const wrongReview = host.querySelector('[data-testid="demo-wrong-review"]')!;
			assert.ok(wrongReview);
			assert.ok(host.querySelector('[data-testid="demo-wrong-item-q2"]'));
			assert.match(wrongReview.querySelector("#demo-practice-wrong-heading")?.textContent ?? "", /错题回顾与再试一次/);
			assert.doesNotMatch(wrongReview.querySelector("#demo-practice-wrong-heading")?.textContent ?? "", /复练/);
			assert.match(wrongReview.textContent ?? "", /已做对同类题 0 \/ 1/);
			assert.match(wrongReview.textContent ?? "", /再试一次 #1/);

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
			assert.doesNotMatch(
				host.textContent ?? "",
				/离线可跑|零模型调用|进度仅存于当前浏览器本地|示范数据仅保存在当前浏览器本地|示范记录仅存当前浏览器/,
			);
			assert.doesNotMatch(host.textContent ?? "", /返回工作台/);
			// 四个阶段按钮保持可触控（min-h-11）并提供完整无障碍名称。
			const stepNav = host.querySelector('nav[aria-label="示范课步骤"]')!;
			assert.equal(stepNav.querySelectorAll("button").length, 4);
			assert.match(host.querySelector('[data-testid="demo-step-tab-predict"]')?.className ?? "", /min-h-11/);
			assert.match(host.querySelector('[data-testid="demo-step-tab-explore"]')?.getAttribute("aria-label") ?? "", /第 2 步/);
			const summaryTab = host.querySelector('[data-testid="demo-step-tab-summary"]')!;
			assert.match(summaryTab.getAttribute("aria-label") ?? "", /第 4 步：4\. 回顾与小结/);
			assert.match(summaryTab.textContent ?? "", /4 回顾/);
			assert.doesNotMatch(summaryTab.textContent ?? "", /复练/);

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

	it("opens explore with an observation prompt when no prediction was made and keeps the derivation collapsed", async () => {
		setupDom();
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(<DemoLesson initialStep="explore" showHeader={false} homeHref={null} />);
			});
			const stage = host.querySelector('[data-testid="demo-stage-explore"]')!;
			assert.match(stage.textContent ?? "", /第 2 步 · 拖动观察平均速度与割线/);
			assert.doesNotMatch(stage.textContent ?? "", /先预测再拖动观察|先猜一猜/);
			const heading = stage.querySelector("#demo-explore-heading");
			assert.match(heading?.textContent ?? "", /拖动滑块或点「逼近」观察平均速度与割线变化/);
			const prompt = stage.querySelector('[data-testid="demo-explore-prompt"]');
			assert.ok(prompt);
			assert.match(prompt.textContent ?? "", /把 Δt 从 1\.00 s 拖向 0\.05 s/);
			assert.match(prompt.textContent ?? "", /平均速度的数值和割线的变化/);
			assert.doesNotMatch(`${heading?.textContent ?? ""}${prompt.textContent ?? ""}`, /2(?:\.\d+)?\s*m\/s|2\.00|2\.05/);
			assert.ok(stage.querySelector('[data-testid="explorer-widget"]'));

			const derivation = stage.querySelector('[data-testid="demo-explore-derivation"]');
			assert.ok(derivation);
			assert.equal(derivation.tagName, "DETAILS");
			assert.equal(derivation.hasAttribute("open"), false, "一打开观察步骤不得直接展开推导答案");
			const summary = derivation.querySelector("summary");
			assert.ok(summary);
			assert.match(summary.textContent ?? "", /拖动后再看一句话推导/);
			assert.match(summary.className, /min-h-11/, "移动端摘要触控目标保持 44px");
			const derivationText = derivation.textContent ?? "";
			assert.match(derivationText, /是位移，不是路程/);
			assert.match(derivationText, /图中用正 Δt 往后看，用负 Δt 检查另一侧，两侧都趋近 2 m\/s/);
			assert.match(derivationText, /Δt = 0\.05 s 时平均速度是 2\.05 m\/s，只是近似/);
			assert.match(derivationText, /两者不能混同/);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("shows prediction comparison copy in explore after a prediction is selected", async () => {
		setupDom();
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(<DemoLesson initialStep="predict" showHeader={false} homeHref={null} />);
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-predict-option-p2"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-explore"]')?.click();
			});

			const stage = host.querySelector('[data-testid="demo-stage-explore"]')!;
			const heading = stage.querySelector("#demo-explore-heading");
			assert.match(heading?.textContent ?? "", /对照刚才的预测，拖动滑块或点「逼近」验证/);
			const prompt = stage.querySelector('[data-testid="demo-explore-prompt"]');
			assert.ok(prompt);
			assert.match(prompt.textContent ?? "", /看你刚才的预测是否被支持/);
			assert.doesNotMatch(`${heading?.textContent ?? ""}${prompt.textContent ?? ""}`, /先猜一猜|先预测，再拖动|2(?:\.\d+)?\s*m\/s|2\.00|2\.05/);
			assert.ok(stage.querySelector('[data-testid="demo-prediction-reflection"]'));
			const derivation = stage.querySelector('[data-testid="demo-explore-derivation"]');
			assert.ok(derivation);
			assert.equal(derivation.hasAttribute("open"), false, "进入观察步骤不得直接展开推导答案");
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

		// DemoPageChrome 负责在私人模式注入 Next.js 路由跳转与 /courses 入口，不污染公开版。
		const chromeSource = readFileSync(new URL("../components/huoran/demo-page-chrome.tsx", import.meta.url), "utf8");
		assert.match(chromeSource, /useRouter/);
		assert.match(chromeSource, /coursesHref="\/courses"/);
		assert.match(chromeSource, /onNavigate=\{navigate\}/);
	});
});

describe("DemoLesson private continue-course flow and public isolation", () => {
	const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

	async function answerDemoPractice(
		host: HTMLElement,
		choices: ReadonlyArray<{ qid: string; opt: string; hint?: boolean; answer?: boolean }>,
	) {
		for (const item of choices) {
			if (item.hint) {
				await act(async () => {
					host.querySelector<HTMLButtonElement>(`[data-testid="demo-q-${item.qid}-hint-btn"]`)?.click();
				});
			}
			if (item.answer) {
				await act(async () => {
					host.querySelector<HTMLButtonElement>(`[data-testid="demo-q-${item.qid}-answer-btn"]`)?.click();
				});
			}
			await act(async () => {
				host.querySelector<HTMLButtonElement>(`[data-testid="demo-q-${item.qid}-option-${item.opt}"]`)?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>(`[data-testid="demo-q-${item.qid}-submit"]`)?.click();
			});
		}
	}

	it("validates continue-course payloads and encodes review/course URLs safely", () => {
		assert.deepEqual(parseContinueCalculusPayload({ courseId: "calc-1", courseState: "created" }), {
			courseId: "calc-1",
			courseState: "created",
		});
		assert.deepEqual(parseContinueCalculusPayload({ courseId: " calc-2 ", courseState: "active" }), {
			courseId: "calc-2",
			courseState: "active",
		});
		assert.deepEqual(parseContinueCalculusPayload({ courseId: "calc-3", courseState: "archived" }), {
			courseId: "calc-3",
			courseState: "archived",
		});
		// 反例：缺失编号、空白编号、非法状态或非对象一律拒绝，防止跳入空白页。
		assert.equal(parseContinueCalculusPayload(null), null);
		assert.equal(parseContinueCalculusPayload([]), null);
		assert.equal(parseContinueCalculusPayload({ courseId: "", courseState: "active" }), null);
		assert.equal(parseContinueCalculusPayload({ courseId: "   ", courseState: "created" }), null);
		assert.equal(parseContinueCalculusPayload({ courseState: "active" }), null);
		assert.equal(parseContinueCalculusPayload({ courseId: "calc-1", courseState: "deleted" }), null);

		assert.equal(courseReviewHref("calc/1 2"), "/review?course=calc%2F1%202");
		assert.equal(courseDetailHref("calc/1", "/courses"), "/courses?id=calc%2F1");
		assert.equal(courseDetailHref("calc-1", "/courses?tab=all"), "/courses?tab=all&id=calc-1");
	});

	it("shows demo-continue-calculus only in private mode when all 3 submitted with zero unresolved wrong across score outcomes", async () => {
		const originalFetch = globalThis.fetch;
		let fetchCount = 0;
		globalThis.fetch = (async () => {
			fetchCount++;
			throw new Error("未主动点击接着学导数时严禁发请求");
		}) as typeof fetch;

		// 场景 1：未完成（仅交 2/3）→ 不显示「接着学导数」，引导继续本节练习。
		{
			setupDom();
			const host = document.createElement("div");
			document.body.append(host);
			const root = createRoot(host);
			try {
				await act(async () => {
					root.render(<DemoLesson initialStep="practice" homeHref="/" coursesHref="/courses" showHeader />);
				});
				await answerDemoPractice(host, [
					{ qid: "q1", opt: "a" },
					{ qid: "q2", opt: "b" },
				]);
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
				});
				assert.equal(host.querySelector('[data-testid="demo-continue-calculus"]'), null);
				assert.equal(host.querySelector('[data-testid="demo-continue-separation-note"]'), null);
				assert.ok(host.querySelector('[data-testid="demo-continue-practice"]'));
				assert.ok(host.querySelector('[data-testid="demo-continue-courses"]'));
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		}

		// 场景 2：有未复练错题 → 先复练，不显示「接着学导数」；独立复练通过后立即显示。
		{
			setupDom();
			const host = document.createElement("div");
			document.body.append(host);
			const root = createRoot(host);
			try {
				await act(async () => {
					root.render(<DemoLesson initialStep="practice" homeHref="/" coursesHref="/courses" showHeader />);
				});
				await answerDemoPractice(host, [
					{ qid: "q1", opt: "a" },
					{ qid: "q2", opt: "d" }, // 错选
					{ qid: "q3", opt: "b" },
				]);
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
				});
				assert.equal(host.querySelector('[data-testid="demo-continue-calculus"]'), null);
				const wrongReview = host.querySelector('[data-testid="demo-wrong-review"]')!;
				assert.ok(wrongReview);
				assert.match(wrongReview.querySelector("#demo-summary-wrong-heading")?.textContent ?? "", /错题回顾与再试一次/);
				assert.match(wrongReview.textContent ?? "", /已做对同类题 0 \/ 1/);

				// 不看提示与答案做对 q2 同类变式（正确项为 c）。
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-retry-q2-option-c"]')?.click();
				});
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-retry-q2-submit"]')?.click();
				});
				const passedReview = host.querySelector('[data-testid="demo-wrong-review"]')!;
				assert.match(passedReview.textContent ?? "", /已做对同类题 1 \/ 1/);
				assert.doesNotMatch(passedReview.textContent ?? "", /已独立复练通过/);
				const continueBtn = host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]');
				assert.ok(continueBtn, "错题全部做对后应展示「接着学导数」主按钮");
				assert.equal(continueBtn.getAttribute("data-variant"), "default");
				assert.match(continueBtn.textContent ?? "", /接着学导数/);
				assert.match(continueBtn.className, /min-h-11/);
				const sepNote = host.querySelector('[data-testid="demo-continue-separation-note"]');
				assert.ok(sepNote);
				assert.match(sepNote.textContent ?? "", /分开/);
				assert.match(sepNote.textContent ?? "", /不.*迁移/);
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		}

		// 场景 3：三题全交且借助提示/看答案答对（无错题）→ 同样允许接着学导数，且仍诚实不宣称独立完成。
		{
			setupDom();
			const host = document.createElement("div");
			document.body.append(host);
			const root = createRoot(host);
			try {
				await act(async () => {
					root.render(<DemoLesson initialStep="practice" homeHref="/" coursesHref="/courses" showHeader />);
				});
				await answerDemoPractice(host, [
					{ qid: "q1", opt: "a", hint: true },
					{ qid: "q2", opt: "b", answer: true },
					{ qid: "q3", opt: "b" },
				]);
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
				});
				const verdict = host.querySelector('[data-testid="demo-summary-verdict"]')!;
				assert.equal(verdict.getAttribute("data-status"), "assisted_only");
				assert.equal(verdict.getAttribute("data-completed-independently"), "false");
				const continueBtn = host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]');
				assert.ok(continueBtn);
				assert.equal(continueBtn.getAttribute("data-variant"), "default");
				// 保留原 /courses 选课和重练入口。
				const coursesLink = host.querySelector<HTMLAnchorElement>('[data-testid="demo-continue-courses"]');
				assert.equal(coursesLink?.getAttribute("href"), "/courses");
				assert.ok(host.querySelector('[data-testid="demo-restart-lesson"]'));
				assert.ok(host.querySelector('[data-testid="demo-retry-practice"]'));
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		}

		assert.equal(fetchCount, 0, "未主动点击「接着学导数」前必须零网络请求");
		globalThis.fetch = originalFetch;
	});

	it("posts continue-course on active click for created/active/repeated, handles archived without auto-restore, and falls back to location.assign", async () => {
		const { dom, storage } = setupDom();
		const originalFetch = globalThis.fetch;
		const requests: Array<{ url: string; method?: string; body: unknown }> = [];
		const responses = [
			Response.json({ courseId: "calc-01", courseState: "created" }),
			Response.json({ courseId: "calc-01", courseState: "active" }),
			Response.json({ courseId: "calc-arch/2", courseState: "archived" }),
		];
		globalThis.fetch = (async (input, init) => {
			requests.push({
				url: String(input),
				method: init?.method,
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
			});
			return responses.shift()!;
		}) as typeof fetch;

		const navigated: string[] = [];
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(
					<DemoLesson
						initialStep="practice"
						homeHref="/"
						coursesHref="/courses"
						onNavigate={(href) => navigated.push(href)}
						showHeader
					/>,
				);
			});
			await answerDemoPractice(host, [
				{ qid: "q1", opt: "a" },
				{ qid: "q2", opt: "b" },
				{ qid: "q3", opt: "b" },
			]);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
			});
			assert.equal(requests.length, 0);

			// 1. created → 进入 /review?course=calc-01。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]')?.click();
				await flush();
			});
			assert.deepEqual(requests[0], {
				url: "/api/huoran/learning",
				method: "POST",
				body: { action: "continue-course", pack: "calculus" },
			});
			assert.deepEqual(navigated, ["/review?course=calc-01"]);

			// 2. 重复点击返回 active → 仍打开同一课程 /review?course=calc-01。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]')?.click();
				await flush();
			});
			assert.deepEqual(navigated, ["/review?course=calc-01", "/review?course=calc-01"]);

			// 3. 返回 archived → 绝不跳转空白页、绝不自动恢复，显示明确已归档提示与 /courses?id= 恢复入口。
			const storedBeforeArchive = storage.getItem(DEMO_STORAGE_KEY);
			assert.ok(storedBeforeArchive);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]')?.click();
				await flush();
			});
			assert.equal(requests.length, 3, "归档态不得额外发起恢复请求");
			assert.equal(navigated.length, 2, "归档态不得跳转到 /review");
			const archivedBox = host.querySelector('[data-testid="demo-continue-archived"]');
			assert.ok(archivedBox);
			assert.match(archivedBox.textContent ?? "", /已归档/);
			assert.match(archivedBox.textContent ?? "", /不会自动恢复/);
			const restoreLink = host.querySelector<HTMLAnchorElement>('[data-testid="demo-continue-restore-link"]');
			assert.ok(restoreLink);
			assert.equal(restoreLink.getAttribute("href"), "/courses?id=calc-arch%2F2");
			assert.match(restoreLink.className, /min-h-11/);
			assert.equal(restoreLink.getAttribute("data-variant"), "default");
			// 归档反馈必须紧贴相关按钮旁（位于主流程组内、辅助复练组之前），且归档态绝不同屏出现两个竞争的主按钮。
			const primaryGroup = host.querySelector('[data-testid="demo-summary-primary-actions"]')!;
			const secondaryGroup = host.querySelector('[data-testid="demo-summary-secondary-actions"]')!;
			const summaryActions = host.querySelector('[data-testid="demo-summary-actions"]')!;
			assert.ok(primaryGroup.contains(archivedBox), "归档反馈必须紧邻在主操作组内");
			const orderedSummaryNodes = Array.from(summaryActions.querySelectorAll("[data-testid]"));
			assert.ok(
				orderedSummaryNodes.indexOf(archivedBox) >
					orderedSummaryNodes.indexOf(host.querySelector('[data-testid="demo-continue-calculus"]')!) &&
					orderedSummaryNodes.indexOf(archivedBox) < orderedSummaryNodes.indexOf(secondaryGroup),
				"归档反馈必须紧接在接着学导数之后、辅助复练组之前，方便学生原地看见",
			);
			const primaryButtonsInArchive = summaryActions.querySelectorAll('[data-variant="default"]');
			assert.equal(primaryButtonsInArchive.length, 1, "归档态总结操作区只允许一个主按钮，避免竞争");
			assert.equal(primaryButtonsInArchive[0], restoreLink);
			const continueBtnInArchive = host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]')!;
			assert.equal(continueBtnInArchive.getAttribute("data-variant"), "outline");
			assert.equal(continueBtnInArchive.disabled, false, "归档态保留接着学导数按钮的点击可达性");
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), storedBeforeArchive, "归档提示必须保留本机示范成绩");
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}

		// 验证未传 onNavigate 时回退到 window.location.assign。
		const assigned: string[] = [];
		Object.defineProperty(dom.window, "location", {
			configurable: true,
			value: { assign: (href: string) => assigned.push(href) },
		});
		globalThis.fetch = (async () =>
			Response.json({ courseId: "calc-fallback", courseState: "active" })) as typeof fetch;
		const host2 = document.createElement("div");
		document.body.append(host2);
		const root2 = createRoot(host2);
		try {
			await act(async () => {
				root2.render(<DemoLesson initialStep="summary" homeHref="/" coursesHref="/courses" showHeader />);
			});
			await act(async () => {
				host2.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]')?.click();
				await flush();
			});
			assert.deepEqual(assigned, ["/review?course=calc-fallback"]);
		} finally {
			globalThis.fetch = originalFetch;
			await act(async () => root2.unmount());
			host2.remove();
		}
	});

	it("preserves local score on network/HTTP/malformed errors, allows retry, guards double-click, and aborts on unmount", async () => {
		const { storage } = setupDom();
		const originalFetch = globalThis.fetch;
		const navigated: string[] = [];
		let callIndex = 0;

		globalThis.fetch = (async () => {
			callIndex += 1;
			if (callIndex === 1) throw new Error("network offline");
			if (callIndex === 2) return Response.json({ error: "本地课程库暂时被占用" }, { status: 503 });
			if (callIndex === 3) return Response.json({ courseState: "active" }); // 残缺回包反例
			return Response.json({ courseId: "calc-ok", courseState: "created" });
		}) as typeof fetch;

		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(
					<DemoLesson
						initialStep="practice"
						homeHref="/"
						coursesHref="/courses"
						onNavigate={(href) => navigated.push(href)}
						showHeader
					/>,
				);
			});
			await answerDemoPractice(host, [
				{ qid: "q1", opt: "a" },
				{ qid: "q2", opt: "b" },
				{ qid: "q3", opt: "b" },
			]);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
			});
			const savedBeforeError = storage.getItem(DEMO_STORAGE_KEY);
			assert.ok(savedBeforeError);

			// 1. 网络异常 → 报错、保留本地成绩与 3/3 评估、不跳转，且错误反馈紧邻按钮旁不竞争主按钮。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]')?.click();
				await flush();
			});
			const errorBox = host.querySelector('[data-testid="demo-continue-error"]')!;
			assert.match(errorBox.textContent ?? "", /网络连接失败/);
			assert.ok(
				host.querySelector('[data-testid="demo-summary-primary-actions"]')?.contains(errorBox),
				"错误反馈必须紧邻在主操作组内",
			);
			const orderedErrorNodes = Array.from(
				host.querySelectorAll('[data-testid="demo-summary-actions"] [data-testid]'),
			);
			assert.ok(
				orderedErrorNodes.indexOf(errorBox) >
					orderedErrorNodes.indexOf(host.querySelector('[data-testid="demo-continue-calculus"]')!) &&
					orderedErrorNodes.indexOf(errorBox) <
						orderedErrorNodes.indexOf(host.querySelector('[data-testid="demo-summary-secondary-actions"]')!),
				"错误反馈必须紧接在接着学导数之后、辅助复练组之前",
			);
			assert.equal(
				host.querySelectorAll('[data-testid="demo-summary-actions"] [data-variant="default"]').length,
				1,
				"错误态总结操作区保持唯一主按钮",
			);
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), savedBeforeError);
			assert.equal(host.querySelector('[data-testid="demo-summary-verdict"]')?.getAttribute("data-status"), "independent_completed");
			assert.equal(navigated.length, 0);

			// 2. HTTP 503 → 展示服务端错误、保留本地成绩。
			const retryBtn = host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-retry"]')!;
			assert.match(retryBtn.className, /min-h-11/);
			await act(async () => {
				retryBtn.click();
				await flush();
			});
			assert.match(host.querySelector('[data-testid="demo-continue-error"]')?.textContent ?? "", /本地课程库暂时被占用/);
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), savedBeforeError);
			assert.equal(navigated.length, 0);

			// 3. 200 但缺 courseId → 拒绝跳转空白页并提示错误。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-retry"]')?.click();
				await flush();
			});
			assert.match(host.querySelector('[data-testid="demo-continue-error"]')?.textContent ?? "", /不完整/);
			assert.equal(navigated.length, 0);

			// 4. 再次重试成功 → 跳转 /review?course=calc-ok。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-continue-retry"]')?.click();
				await flush();
			});
			assert.deepEqual(navigated, ["/review?course=calc-ok"]);
			assert.equal(host.querySelector('[data-testid="demo-continue-error"]'), null);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}

		// 防双击 + 卸载取消：在途请求期间连点只发 1 次 POST，卸载时立刻 abort 且迟到回包不触发跳转。
		let pendingCalls = 0;
		let capturedSignal: AbortSignal | undefined;
		let resolvePending!: (response: Response) => void;
		globalThis.fetch = ((_input, init) => {
			pendingCalls += 1;
			capturedSignal = init?.signal ?? undefined;
			return new Promise<Response>((resolve) => {
				resolvePending = resolve;
			});
		}) as typeof fetch;

		const navigatedAfterUnmount: string[] = [];
		const host2 = document.createElement("div");
		document.body.append(host2);
		const root2 = createRoot(host2);

		try {
			await act(async () => {
				root2.render(
					<DemoLesson
						initialStep="summary"
						homeHref="/"
						coursesHref="/courses"
						onNavigate={(href) => navigatedAfterUnmount.push(href)}
						showHeader
					/>,
				);
			});

			const btn = host2.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]')!;
			await act(async () => {
				// 同一 tick 连续触发两次点击，验证同步防双击锁。
				btn.click();
				btn.click();
			});
			assert.equal(pendingCalls, 1, "防双击：在途请求期间不得发送第二次 POST");
			assert.equal(btn.disabled, true);
			assert.equal(capturedSignal?.aborted, false);

			await act(async () => {
				root2.unmount();
			});
			assert.equal(capturedSignal?.aborted, true, "卸载时必须中止在途 continue-course 请求");

			resolvePending(Response.json({ courseId: "calc-late", courseState: "active" }));
			await flush();
			assert.equal(navigatedAfterUnmount.length, 0, "卸载后迟到回包绝不得触发跳转");
		} finally {
			globalThis.fetch = originalFetch;
			host2.remove();
		}
	});

	it("public mode never renders continue-calculus, personal links, or triggers any API calls even after 3/3 completion", async () => {
		setupDom();
		const originalFetch = globalThis.fetch;
		let fetchCalls = 0;
		globalThis.fetch = (async () => {
			fetchCalls++;
			throw new Error("公开站严禁调用任何个人 API");
		}) as typeof fetch;

		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(
					<DemoLesson
						initialStep="practice"
						showHeader={false}
						homeHref={null}
						coursesHref={null}
					/>,
				);
			});

			await answerDemoPractice(host, [
				{ qid: "q1", opt: "a" },
				{ qid: "q2", opt: "b" },
				{ qid: "q3", opt: "b" },
			]);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
			});

			assert.equal(host.querySelector('[data-testid="demo-summary-verdict"]')?.getAttribute("data-status"), "independent_completed");
			assert.equal(host.querySelector('[data-testid="demo-summary-primary-actions"]'), null);
			assert.equal(host.querySelector('[data-testid="demo-continue-calculus"]'), null);
			assert.equal(host.querySelector('[data-testid="demo-continue-courses"]'), null);
			assert.equal(host.querySelector('[data-testid="demo-continue-separation-note"]'), null);
			assert.equal(host.querySelector('[data-testid="demo-continue-archived"]'), null);
			assert.equal(host.querySelector('[data-testid="demo-continue-error"]'), null);
			assert.equal(host.querySelector('a[href^="/courses"]'), null);
			assert.equal(host.querySelector('a[href^="/review"]'), null);
			const restartBtn = host.querySelector<HTMLButtonElement>('[data-testid="demo-restart-lesson"]')!;
			const retryBtn = host.querySelector<HTMLButtonElement>('[data-testid="demo-retry-practice"]')!;
			assert.equal(restartBtn.textContent?.trim(), "重学整节课");
			assert.equal(retryBtn.textContent?.trim(), "重做三道题");
			assert.equal(restartBtn.getAttribute("data-variant"), "outline");
			assert.equal(retryBtn.getAttribute("data-variant"), "outline");
			assert.match(restartBtn.className, /min-h-11/);
			assert.match(retryBtn.className, /min-h-11/);
			assert.equal(fetchCalls, 0);
		} finally {
			globalThis.fetch = originalFetch;
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("streamlines summary actions: removes duplicate workbench back link, clarifies restart/retry labels, keeps header/footer home links and touch targets", async () => {
		setupDom();
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(<DemoLesson initialStep="predict" homeHref="/" coursesHref="/courses" showHeader />);
			});

			// 先选一个预测选项，再进入练习答对三题后查看小结，用于验证「重做三道题」与「重学整节课」的不同交互。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-predict-option-p2"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-practice"]')?.click();
			});
			await answerDemoPractice(host, [
				{ qid: "q1", opt: "a" },
				{ qid: "q2", opt: "b" },
				{ qid: "q3", opt: "b" },
			]);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
			});

			// 反例：总结区不再出现重复「返回工作台」，也不再使用易混淆的「再来一次」「只重做练习题」「去课程页选课」。
			const summarySection = host.querySelector('[data-testid="demo-stage-summary"]')!;
			assert.doesNotMatch(host.textContent ?? "", /返回工作台/);
			assert.doesNotMatch(summarySection.textContent ?? "", /去课程页选课|只重做练习题|本节复练|待复练错题/);
			assert.match(summarySection.textContent ?? "", /还没做对的错题/);
			assert.equal(summarySection.querySelector('a[href="/"]'), null, "总结操作区不重复渲染返回首页/工作台链接");

			// 页头与页尾均保留「返回首页」可达性且满足移动端 44px 触控高度（页头左侧另有品牌链接，故按文案精准定位）。
			const headerHomeLink = Array.from(host.querySelectorAll<HTMLAnchorElement>('header a[href="/"]')).find(
				(link) => /返回首页/.test(link.textContent ?? ""),
			);
			const footerHomeLink = host.querySelector<HTMLAnchorElement>('footer a[href="/"]');
			assert.ok(headerHomeLink);
			assert.ok(footerHomeLink);
			assert.match(headerHomeLink.textContent ?? "", /返回首页/);
			assert.match(footerHomeLink.textContent ?? "", /返回首页/);
			assert.match(headerHomeLink.className, /min-h-11/);
			assert.match(footerHomeLink.className, /min-h-11/);

			// 主操作「接着学导数」与次级「去选课」紧邻在同一主流程组，辅助复练分在次级组。
			const primaryGroup = host.querySelector('[data-testid="demo-summary-primary-actions"]')!;
			const secondaryGroup = host.querySelector('[data-testid="demo-summary-secondary-actions"]')!;
			const continueBtn = primaryGroup.querySelector<HTMLButtonElement>('[data-testid="demo-continue-calculus"]')!;
			const coursesLink = primaryGroup.querySelector<HTMLAnchorElement>('[data-testid="demo-continue-courses"]')!;
			assert.equal(continueBtn.getAttribute("data-variant"), "default");
			assert.equal(coursesLink.getAttribute("data-variant"), "outline");
			assert.equal(coursesLink.textContent?.trim(), "去选课");
			assert.equal(coursesLink.getAttribute("href"), "/courses");
			assert.match(continueBtn.className, /min-h-11/);
			assert.match(coursesLink.className, /min-h-11/);

			const restartBtn = secondaryGroup.querySelector<HTMLButtonElement>('[data-testid="demo-restart-lesson"]')!;
			const retryBtn = secondaryGroup.querySelector<HTMLButtonElement>('[data-testid="demo-retry-practice"]')!;
			assert.doesNotMatch(secondaryGroup.textContent ?? "", /本节复练/);
			assert.match(secondaryGroup.className, /flex-wrap/, "短屏下次级操作可换行不挤压按钮");
			assert.equal(restartBtn.textContent?.trim(), "重学整节课");
			assert.equal(retryBtn.textContent?.trim(), "重做三道题");
			assert.equal(restartBtn.getAttribute("data-variant"), "ghost");
			assert.equal(retryBtn.getAttribute("data-variant"), "ghost");
			assert.match(restartBtn.className, /min-h-11/);
			assert.match(retryBtn.className, /min-h-11/);

			// 私人模式页尾保留隐私与正式学习记录区分说明，同时保留本机首课记录面板。
			const footerText = host.querySelector("footer")?.textContent ?? "";
			assert.match(footerText, /示范记录.*当前浏览器/);
			assert.match(footerText, /不上传/);
			assert.match(footerText, /正式学习记录/);
			assert.ok(host.querySelector('[data-testid="first-lesson-record"]'));

			// 交互验证 1：「重做三道题」仅清空练习并回到第 3 步，不丢失第 1 步预测。
			await act(async () => {
				retryBtn.click();
			});
			assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "practice");
			assert.match(host.querySelector('[data-testid="demo-practice-progress"]')?.textContent ?? "", /0 \/ 3/);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-predict"]')?.click();
			});
			assert.equal(
				host.querySelector('[data-testid="demo-predict-option-p2"]')?.getAttribute("aria-checked"),
				"true",
				"重做三道题不应清除已有预测记录",
			);

			// 交互验证 2：「重学整节课」重置整课（含预测与练习）并回到第 1 步。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-summary"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-restart-lesson"]')?.click();
			});
			assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), "predict");
			assert.equal(
				host.querySelector('[data-testid="demo-predict-option-p2"]')?.getAttribute("aria-checked"),
				"false",
				"重学整节课应清空预测并从头开始",
			);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("counterexample: needs_review summary keeps summary actions secondary so they never compete with wrong-question retry submit", async () => {
		setupDom();
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);

		try {
			await act(async () => {
				root.render(<DemoLesson initialStep="practice" homeHref="/" coursesHref="/courses" showHeader />);
			});
			await answerDemoPractice(host, [
				{ qid: "q1", opt: "a" },
				{ qid: "q2", opt: "d" }, // 错选
				{ qid: "q3", opt: "b" },
			]);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
			});

			const summaryActions = host.querySelector('[data-testid="demo-summary-actions"]')!;
			assert.equal(summaryActions.querySelector('[data-testid="demo-continue-calculus"]'), null);
			assert.equal(
				summaryActions.querySelectorAll('[data-variant="default"]').length,
				0,
				"有待复练错题时，总结操作区不应出现主按钮与上方错题复练竞争",
			);
			assert.equal(
				summaryActions.querySelector('[data-testid="demo-continue-courses"]')?.getAttribute("data-variant"),
				"outline",
			);
			assert.equal(
				summaryActions.querySelector('[data-testid="demo-restart-lesson"]')?.getAttribute("data-variant"),
				"ghost",
			);
			assert.equal(
				summaryActions.querySelector('[data-testid="demo-retry-practice"]')?.getAttribute("data-variant"),
				"ghost",
			);
		} finally {
			await act(async () => root.unmount());
			host.remove();
		}
	});

	it("regression: every 「button」 referenced in summary copy matches a visible enabled control in both public and private modes", async () => {
		const scenarios = [
			{
				name: "incomplete",
				expectedStatus: "incomplete",
				prepare: async () => {},
			},
			{
				name: "needs_review_open",
				expectedStatus: "needs_review",
				prepare: async (host: HTMLElement) => {
					await answerDemoPractice(host, [
						{ qid: "q1", opt: "a" },
						{ qid: "q2", opt: "d" },
						{ qid: "q3", opt: "b" },
					]);
				},
			},
			{
				name: "needs_review_locked_hint",
				expectedStatus: "needs_review",
				prepare: async (host: HTMLElement) => {
					await answerDemoPractice(host, [
						{ qid: "q1", opt: "a" },
						{ qid: "q2", opt: "d" },
						{ qid: "q3", opt: "b" },
					]);
					await act(async () => {
						host.querySelector<HTMLButtonElement>('[data-testid="demo-retry-q2-hint-btn"]')?.click();
					});
					await act(async () => {
						host.querySelector<HTMLButtonElement>('[data-testid="demo-retry-q2-option-c"]')?.click();
					});
					await act(async () => {
						host.querySelector<HTMLButtonElement>('[data-testid="demo-retry-q2-submit"]')?.click();
					});
				},
			},
			{
				name: "recovered_needs_fresh_run",
				expectedStatus: "recovered_needs_fresh_run",
				prepare: async (host: HTMLElement) => {
					await answerDemoPractice(host, [
						{ qid: "q1", opt: "a" },
						{ qid: "q2", opt: "d" },
						{ qid: "q3", opt: "b" },
					]);
					await act(async () => {
						host.querySelector<HTMLButtonElement>('[data-testid="demo-retry-q2-option-c"]')?.click();
					});
					await act(async () => {
						host.querySelector<HTMLButtonElement>('[data-testid="demo-retry-q2-submit"]')?.click();
					});
				},
			},
			{
				name: "assisted_only",
				expectedStatus: "assisted_only",
				prepare: async (host: HTMLElement) => {
					await answerDemoPractice(host, [
						{ qid: "q1", opt: "a", hint: true },
						{ qid: "q2", opt: "b", answer: true },
						{ qid: "q3", opt: "b" },
					]);
				},
			},
			{
				name: "independent_completed",
				expectedStatus: "independent_completed",
				prepare: async (host: HTMLElement) => {
					await answerDemoPractice(host, [
						{ qid: "q1", opt: "a" },
						{ qid: "q2", opt: "b" },
						{ qid: "q3", opt: "b" },
					]);
				},
			},
		] as const;

		const modes = [
			{ name: "public", props: { showHeader: false, homeHref: null, coursesHref: null } },
			{ name: "private", props: { showHeader: true, homeHref: "/", coursesHref: "/courses" } },
		] as const;

		for (const mode of modes) {
			for (const scenario of scenarios) {
				setupDom();
				const host = document.createElement("div");
				document.body.append(host);
				const root = createRoot(host);
				try {
					await act(async () => {
						root.render(<DemoLesson initialStep="practice" {...mode.props} />);
					});
					await scenario.prepare(host);
					await act(async () => {
						host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
					});

					const verdict = host.querySelector('[data-testid="demo-summary-verdict"]')!;
					assert.equal(verdict.getAttribute("data-status"), scenario.expectedStatus, `${mode.name}/${scenario.name}`);
					const headingText = verdict.querySelector("h2")?.textContent ?? "";
					const detailText = verdict.querySelectorAll("p")[1]?.textContent ?? "";
					const summaryCopy = `${headingText}${detailText}`;

					// 反例：任何分支都不得再出现旧按钮「再来一次」或冒号、「不是……而是……」。
					assert.doesNotMatch(summaryCopy, /再来一次|只重做练习题|返回工作台|去课程页选课/, `${mode.name}/${scenario.name}`);
					assert.doesNotMatch(summaryCopy, /[:：]/, `${mode.name}/${scenario.name}`);
					assert.doesNotMatch(summaryCopy, /不是.*而是|并非.*而是/, `${mode.name}/${scenario.name}`);

					// 校验小结正文引用的每个「按钮名」都在下方真实可见且可点击。
					const actionButtons = Array.from(
						host.querySelectorAll<HTMLButtonElement>('[data-testid="demo-summary-actions"] button'),
					);
					const enabledLabels = new Set(
						actionButtons.filter((btn) => !btn.disabled).map((btn) => btn.textContent?.trim() ?? ""),
					);
					const referenced = Array.from(summaryCopy.matchAll(/「([^」]+)」/g), (m) => m[1]!);
					if (scenario.name !== "needs_review_open") {
						assert.ok(referenced.length > 0, `${mode.name}/${scenario.name} 应明确给出可执行按钮名`);
					}
					for (const label of referenced) {
						assert.ok(
							enabledLabels.has(label),
							`${mode.name}/${scenario.name} 小结引用了「${label}」，实际可见按钮为 [${Array.from(enabledLabels).join(", ")}]`,
						);
					}
				} finally {
					await act(async () => root.unmount());
					host.remove();
				}
			}
		}

		// 验证从 assisted_only 小结按正文指引点击「重做三道题」和「重学整节课」都能立即生效。
		for (const [label, expectedStep] of [
			["重做三道题", "practice"],
			["重学整节课", "predict"],
		] as const) {
			setupDom();
			const host = document.createElement("div");
			document.body.append(host);
			const root = createRoot(host);
			try {
				await act(async () => {
					root.render(<DemoLesson initialStep="practice" showHeader={false} homeHref={null} coursesHref={null} />);
				});
				await answerDemoPractice(host, [
					{ qid: "q1", opt: "a", hint: true },
					{ qid: "q2", opt: "b" },
					{ qid: "q3", opt: "b" },
				]);
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="demo-next-to-summary"]')?.click();
				});
				const targetBtn = Array.from(
					host.querySelectorAll<HTMLButtonElement>('[data-testid="demo-summary-actions"] button'),
				).find((btn) => btn.textContent?.trim() === label);
				assert.ok(targetBtn, `小结应提供「${label}」按钮`);
				await act(async () => {
					targetBtn.click();
				});
				assert.equal(host.querySelector('[data-testid="demo-lesson"]')?.getAttribute("data-step"), expectedStep);
			} finally {
				await act(async () => root.unmount());
				host.remove();
			}
		}
	});
});
