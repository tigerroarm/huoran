import {
	DEMO_INITIAL_DT,
	DEMO_PRACTICE_QUESTIONS,
	DEMO_PREDICTION_OPTIONS,
	isDemoDtConverged,
	type DemoQuestionItem,
} from "./demo-lesson-data";

/**
 * 离线示范课状态机与本地存储序列化逻辑（纯函数，无 React/服务端依赖）。
 *
 * 关键约束：
 * 1. 逐题提交即锁定：submitted === true 后不可更改所选答案，防止看解析后悄悄改答案。
 * 2. 提示与参考答案严格分离：展开提示不泄露答案，展开答案有独立状态位；且一旦展开即永久记账，
 *    收起面板不会抹除 usedHint / usedAnswer。
 * 3. 严格区分「完成本课」与「长期掌握」：本示范课仅有单次即时练习，不含延迟复习证据，
 *    绝不宣称「已掌握」（claimsLongTermMastery 恒为 false）；三题无辅助独立答对时仅给出
 *    `independent_completed` 与「本节 3 题均独立答对」的诚实反馈。
 * 4. 数据仅存于当前浏览器 localStorage，支持显式清空，绝不写入服务器或真实学习记录。
 */

export const DEMO_STEPS = ["predict", "explore", "practice", "summary"] as const;
export type DemoStep = (typeof DEMO_STEPS)[number];

export const DEMO_STEP_LABELS: Record<DemoStep, string> = {
	predict: "1. 预测",
	explore: "2. 拖动观察",
	practice: "3. 独立练习",
	summary: "4. 复练与摘要",
};

export const DEMO_STORAGE_KEY = "huoran:demo:secant-tangent:v1";

export interface DemoQuestionAttempt {
	selectedOptionId: string | null;
	submitted: boolean;
	isCorrect: boolean;
	/** 提示面板当前是否展开。 */
	hintOpen: boolean;
	/** 参考答案面板当前是否展开（与 hintOpen 严格独立）。 */
	answerOpen: boolean;
	/** 一旦看过提示即锁定为 true，收起也不会抹除。 */
	usedHint: boolean;
	/** 一旦看过参考答案即锁定为 true，收起也不会抹除。 */
	usedAnswer: boolean;
}

export type DemoQuestionOutcome =
	| "unanswered"
	| "independent_correct"
	| "assisted_correct"
	| "answer_revealed"
	| "incorrect";

export interface DemoLessonState {
	version: 1;
	currentStep: DemoStep;
	predictionId: string | null;
	observedDt: number;
	hasAdjustedExplorer: boolean;
	hasObservedConvergence: boolean;
	attempts: Record<string, DemoQuestionAttempt>;
	retryAttempts: Record<string, DemoQuestionAttempt>;
}

/**
 * 示范课完成状态（仅刻画本节即时练习情况，绝不使用「mastered」暗示长期掌握）。
 */
export type DemoCompletionStatus =
	| "incomplete"
	| "needs_review"
	| "assisted_only"
	| "recovered_needs_fresh_run"
	| "independent_completed";

export interface DemoLessonSummary {
	totalQuestions: number;
	submittedCount: number;
	correctCount: number;
	independentCorrectCount: number;
	hintAssistedCount: number;
	answerRevealedCount: number;
	wrongQuestionIds: string[];
	retryIndependentPassedIds: string[];
	unresolvedWrongIds: string[];
	/** 仅当全部主测题无提示、无参考答案独立答对时为 true（只代表本节即时完成）。 */
	completedIndependently: boolean;
	/** 示范课不含延迟复习证据，永远不得宣称长期掌握。 */
	claimsLongTermMastery: false;
	status: DemoCompletionStatus;
	headline: string;
	detail: string;
}

export interface StorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export function parseDemoStep(raw: string | string[] | null | undefined): DemoStep | undefined {
	const value = Array.isArray(raw) ? raw[0] : raw;
	if (!value) return undefined;
	const normalized = value.trim().toLowerCase();
	return (DEMO_STEPS as readonly string[]).includes(normalized) ? (normalized as DemoStep) : undefined;
}

export function createEmptyAttempt(): DemoQuestionAttempt {
	return {
		selectedOptionId: null,
		submitted: false,
		isCorrect: false,
		hintOpen: false,
		answerOpen: false,
		usedHint: false,
		usedAnswer: false,
	};
}

export function createInitialDemoState(initialStep: DemoStep = "predict"): DemoLessonState {
	const attempts: Record<string, DemoQuestionAttempt> = {};
	const retryAttempts: Record<string, DemoQuestionAttempt> = {};
	for (const question of DEMO_PRACTICE_QUESTIONS) {
		attempts[question.id] = createEmptyAttempt();
		retryAttempts[question.id] = createEmptyAttempt();
	}
	return {
		version: 1,
		currentStep: initialStep,
		predictionId: null,
		observedDt: DEMO_INITIAL_DT,
		hasAdjustedExplorer: false,
		hasObservedConvergence: false,
		attempts,
		retryAttempts,
	};
}

export function getAttemptOutcome(attempt: DemoQuestionAttempt): DemoQuestionOutcome {
	if (!attempt.submitted) return "unanswered";
	if (!attempt.isCorrect) return "incorrect";
	if (attempt.usedAnswer) return "answer_revealed";
	if (attempt.usedHint) return "assisted_correct";
	return "independent_correct";
}

type AttemptBucket = "attempts" | "retryAttempts";

function findQuestion(bucket: AttemptBucket, questionId: string): DemoQuestionItem | undefined {
	const item = DEMO_PRACTICE_QUESTIONS.find((q) => q.id === questionId);
	return bucket === "attempts" ? item : item?.retry;
}

function patchAttempt(
	state: DemoLessonState,
	bucket: AttemptBucket,
	questionId: string,
	updater: (current: DemoQuestionAttempt, question: DemoQuestionItem) => DemoQuestionAttempt,
): DemoLessonState {
	const question = findQuestion(bucket, questionId);
	if (!question) return state;
	const map = state[bucket];
	const current = map[questionId] ?? createEmptyAttempt();
	const next = updater(current, question);
	if (next === current) return state;
	return { ...state, [bucket]: { ...map, [questionId]: next } };
}

export function setDemoStep(state: DemoLessonState, step: DemoStep): DemoLessonState {
	return state.currentStep === step ? state : { ...state, currentStep: step };
}

export function selectPrediction(state: DemoLessonState, predictionId: string): DemoLessonState {
	return DEMO_PREDICTION_OPTIONS.some((o) => o.id === predictionId) ? { ...state, predictionId } : state;
}

export function recordExplorerDt(state: DemoLessonState, dt: number): DemoLessonState {
	if (!Number.isFinite(dt) || dt <= 0) return state;
	const rounded = Number(dt.toFixed(4));
	const converged = state.hasObservedConvergence || isDemoDtConverged(rounded);
	if (state.observedDt === rounded && state.hasAdjustedExplorer && state.hasObservedConvergence === converged) {
		return state;
	}
	return { ...state, observedDt: rounded, hasAdjustedExplorer: true, hasObservedConvergence: converged };
}

function applySelect(attempt: DemoQuestionAttempt, question: DemoQuestionItem, optionId: string): DemoQuestionAttempt {
	// 提交后锁定：禁止更改选项。
	if (attempt.submitted || attempt.selectedOptionId === optionId) return attempt;
	if (!question.options.some((o) => o.id === optionId)) return attempt;
	return { ...attempt, selectedOptionId: optionId };
}

function applyToggle(attempt: DemoQuestionAttempt, field: "hint" | "answer"): DemoQuestionAttempt {
	// 提交后已展示完整解析，不再变更提交前辅助记账；提示与参考答案严格独立且永久记账。
	if (attempt.submitted) return attempt;
	if (field === "hint") {
		const hintOpen = !attempt.hintOpen;
		return { ...attempt, hintOpen, usedHint: attempt.usedHint || hintOpen };
	}
	const answerOpen = !attempt.answerOpen;
	return { ...attempt, answerOpen, usedAnswer: attempt.usedAnswer || answerOpen };
}

function applySubmit(attempt: DemoQuestionAttempt, question: DemoQuestionItem): DemoQuestionAttempt {
	if (attempt.submitted || !attempt.selectedOptionId) return attempt;
	return { ...attempt, submitted: true, isCorrect: attempt.selectedOptionId === question.correctOptionId };
}

export const selectQuestionOption = (state: DemoLessonState, questionId: string, optionId: string) =>
	patchAttempt(state, "attempts", questionId, (a, q) => applySelect(a, q, optionId));
export const toggleQuestionHint = (state: DemoLessonState, questionId: string) =>
	patchAttempt(state, "attempts", questionId, (a) => applyToggle(a, "hint"));
export const toggleQuestionAnswer = (state: DemoLessonState, questionId: string) =>
	patchAttempt(state, "attempts", questionId, (a) => applyToggle(a, "answer"));
export const submitQuestion = (state: DemoLessonState, questionId: string) =>
	patchAttempt(state, "attempts", questionId, applySubmit);

export const selectRetryOption = (state: DemoLessonState, questionId: string, optionId: string) =>
	patchAttempt(state, "retryAttempts", questionId, (a, q) => applySelect(a, q, optionId));
export const toggleRetryHint = (state: DemoLessonState, questionId: string) =>
	patchAttempt(state, "retryAttempts", questionId, (a) => applyToggle(a, "hint"));
export const toggleRetryAnswer = (state: DemoLessonState, questionId: string) =>
	patchAttempt(state, "retryAttempts", questionId, (a) => applyToggle(a, "answer"));
export const submitRetryQuestion = (state: DemoLessonState, questionId: string) =>
	patchAttempt(state, "retryAttempts", questionId, applySubmit);

/** 仅重做练习与复练（保留预测与探索记录，方便「只重做练习题」）。 */
export function resetPracticeOnly(state: DemoLessonState): DemoLessonState {
	const fresh = createInitialDemoState("practice");
	return { ...state, currentStep: "practice", attempts: fresh.attempts, retryAttempts: fresh.retryAttempts };
}

/**
 * 诚实评估本轮示范课完成情况：
 * - 任何题目看过提示、看过参考答案或存在错题，都不能记为本节独立完成；
 * - 即使全部独立答对，也只反馈本节即时答对结果，明确说明无延迟复习证据，不宣称长期掌握。
 */
export function computeDemoSummary(state: DemoLessonState): DemoLessonSummary {
	const totalQuestions = DEMO_PRACTICE_QUESTIONS.length;
	let submittedCount = 0;
	let correctCount = 0;
	let independentCorrectCount = 0;
	let hintAssistedCount = 0;
	let answerRevealedCount = 0;
	const wrongQuestionIds: string[] = [];
	const retryIndependentPassedIds: string[] = [];
	const unresolvedWrongIds: string[] = [];

	for (const question of DEMO_PRACTICE_QUESTIONS) {
		const attempt = state.attempts[question.id] ?? createEmptyAttempt();
		const outcome = getAttemptOutcome(attempt);
		if (outcome === "unanswered") continue;
		submittedCount++;
		if (attempt.isCorrect) correctCount++;
		if (outcome === "independent_correct") independentCorrectCount++;
		else if (outcome === "assisted_correct") hintAssistedCount++;
		else if (outcome === "answer_revealed") answerRevealedCount++;
		else if (outcome === "incorrect") {
			wrongQuestionIds.push(question.id);
			const retryAttempt = state.retryAttempts[question.id] ?? createEmptyAttempt();
			if (getAttemptOutcome(retryAttempt) === "independent_correct") retryIndependentPassedIds.push(question.id);
			else unresolvedWrongIds.push(question.id);
		}
	}

	const base = {
		totalQuestions,
		submittedCount,
		correctCount,
		independentCorrectCount,
		hintAssistedCount,
		answerRevealedCount,
		wrongQuestionIds,
		retryIndependentPassedIds,
		unresolvedWrongIds,
		claimsLongTermMastery: false as const,
	};

	if (submittedCount < totalQuestions) {
		return {
			...base,
			completedIndependently: false,
			status: "incomplete",
			headline: `已完成 ${submittedCount} / ${totalQuestions} 题，继续完成本节练习`,
			detail: "每题提交后会锁定，对错都记入本节结果；看提示或参考答案可以继续，但不会算作独立答对。",
		};
	}

	if (unresolvedWrongIds.length > 0) {
		return {
			...base,
			completedIndependently: false,
			status: "needs_review",
			headline: `还有 ${unresolvedWrongIds.length} 道错题待独立复练`,
			detail: "先看清下面错在哪里，再不看提示、不翻答案，独立做对同类变式题。",
		};
	}

	if (wrongQuestionIds.length > 0) {
		return {
			...base,
			completedIndependently: false,
			status: "recovered_needs_fresh_run",
			headline: "错题已通过复练，但这次不算一次独立完成",
			detail: "你借着错因讲解做对了同类变式题。建议点「再来一次」合上提示独立重做整节；过几天再独立做一次，才能看出是否真的记住。",
		};
	}

	if (hintAssistedCount > 0 || answerRevealedCount > 0) {
		return {
			...base,
			completedIndependently: false,
			status: "assisted_only",
			headline: `本节 ${totalQuestions} 题均答对，但过程中看过提示或参考答案`,
			detail: `本轮独立答对 ${independentCorrectCount} / ${totalQuestions} 题（看了提示 ${hintAssistedCount} 题、看了参考答案 ${answerRevealedCount} 题）。看懂解析不等于能独立做题，建议点「再来一次」不看提示重做；过几天再独立做一次，才能看出是否真的记住。`,
		};
	}

	return {
		...base,
		completedIndependently: true,
		status: "independent_completed",
		headline: `本节 ${totalQuestions} 题均独立答对`,
		detail: `你这次没有看提示或参考答案，独立答对了本节全部 ${totalQuestions} 道概念与变式题。这只说明本节独立完成，不代表长期掌握——过几天再独立重做一次，才能看出是否真的记住。`,
	};
}

function sanitizeAttempt(raw: unknown, question: DemoQuestionItem): DemoQuestionAttempt {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return createEmptyAttempt();
	const r = raw as Record<string, unknown>;
	const selectedOptionId =
		typeof r.selectedOptionId === "string" && question.options.some((o) => o.id === r.selectedOptionId)
			? r.selectedOptionId
			: null;
	const submitted = r.submitted === true && selectedOptionId !== null;
	const hintOpen = r.hintOpen === true;
	const answerOpen = r.answerOpen === true;
	return {
		selectedOptionId,
		submitted,
		isCorrect: submitted && selectedOptionId === question.correctOptionId,
		hintOpen: submitted ? false : hintOpen,
		answerOpen: submitted ? false : answerOpen,
		usedHint: r.usedHint === true || hintOpen,
		usedAnswer: r.usedAnswer === true || answerOpen,
	};
}

export function serializeDemoState(state: DemoLessonState): string {
	return JSON.stringify(state);
}

export function deserializeDemoState(raw: string | null | undefined, overrideStep?: DemoStep): DemoLessonState {
	const fallback = createInitialDemoState(overrideStep ?? "predict");
	if (!raw) return fallback;
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fallback;
		const r = parsed as Record<string, unknown>;
		if (r.version !== 1) return fallback;

		const storedStep = parseDemoStep(typeof r.currentStep === "string" ? r.currentStep : undefined) ?? "predict";
		const predictionId =
			typeof r.predictionId === "string" && DEMO_PREDICTION_OPTIONS.some((o) => o.id === r.predictionId)
				? r.predictionId
				: null;
		const rawDt =
			typeof r.observedDt === "number" && Number.isFinite(r.observedDt) && r.observedDt >= 0.05 && r.observedDt <= 1.5
				? Number(r.observedDt.toFixed(4))
				: fallback.observedDt;
		const hasAdjustedExplorer = r.hasAdjustedExplorer === true;
		const hasObservedConvergence = r.hasObservedConvergence === true || (hasAdjustedExplorer && isDemoDtConverged(rawDt));

		const rawAttempts = r.attempts && typeof r.attempts === "object" ? (r.attempts as Record<string, unknown>) : {};
		const rawRetries = r.retryAttempts && typeof r.retryAttempts === "object" ? (r.retryAttempts as Record<string, unknown>) : {};
		const attempts: Record<string, DemoQuestionAttempt> = {};
		const retryAttempts: Record<string, DemoQuestionAttempt> = {};
		for (const question of DEMO_PRACTICE_QUESTIONS) {
			attempts[question.id] = sanitizeAttempt(rawAttempts[question.id], question);
			retryAttempts[question.id] = sanitizeAttempt(rawRetries[question.id], question.retry);
		}

		return {
			version: 1,
			// 显式 URL 参数（如 /demo?step=practice）优先于本地保存的步骤。
			currentStep: overrideStep ?? storedStep,
			predictionId,
			observedDt: rawDt,
			hasAdjustedExplorer,
			hasObservedConvergence,
			attempts,
			retryAttempts,
		};
	} catch {
		return fallback;
	}
}

export function readLocalDemoState(
	storage: StorageLike | null | undefined,
	overrideStep?: DemoStep,
	key: string = DEMO_STORAGE_KEY,
): DemoLessonState {
	if (!storage) return createInitialDemoState(overrideStep ?? "predict");
	try {
		return deserializeDemoState(storage.getItem(key), overrideStep);
	} catch {
		return createInitialDemoState(overrideStep ?? "predict");
	}
}

export function writeLocalDemoState(
	storage: StorageLike | null | undefined,
	state: DemoLessonState,
	key: string = DEMO_STORAGE_KEY,
): boolean {
	if (!storage) return false;
	try {
		storage.setItem(key, serializeDemoState(state));
		return true;
	} catch {
		return false;
	}
}

export function clearLocalDemoState(
	storage: StorageLike | null | undefined,
	key: string = DEMO_STORAGE_KEY,
): boolean {
	if (!storage) return false;
	try {
		storage.removeItem(key);
		return true;
	} catch {
		return false;
	}
}
