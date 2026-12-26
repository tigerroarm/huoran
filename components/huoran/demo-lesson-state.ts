import {
	DEMO_EXPLORER_BLOCK,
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
 * 3. 诚实掌握判定：任何题目只要看过提示（usedHint）或看过参考答案（usedAnswer），或存在未独立通过的错题，
 *    均绝不能宣称「已掌握」（mastered === false）。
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

export type DemoMasteryStatus =
	| "incomplete"
	| "needs_review"
	| "assisted_only"
	| "recovered_needs_fresh_run"
	| "mastered";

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
	/** 仅当全部主测题均独立答对（未看提示、未看参考答案、零错题）时为 true。 */
	mastered: boolean;
	status: DemoMasteryStatus;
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
	const initialDt = typeof DEMO_EXPLORER_BLOCK.initial === "number" ? DEMO_EXPLORER_BLOCK.initial : 1.0;
	return {
		version: 1,
		currentStep: initialStep,
		predictionId: null,
		observedDt: initialDt,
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

function findPrimaryQuestion(questionId: string): DemoQuestionItem | undefined {
	return DEMO_PRACTICE_QUESTIONS.find((q) => q.id === questionId);
}

function findRetryQuestion(questionId: string): DemoQuestionItem | undefined {
	return DEMO_PRACTICE_QUESTIONS.find((q) => q.id === questionId)?.retry;
}

function updateAttemptMap(
	map: Record<string, DemoQuestionAttempt>,
	questionId: string,
	updater: (current: DemoQuestionAttempt) => DemoQuestionAttempt,
): Record<string, DemoQuestionAttempt> {
	const current = map[questionId] ?? createEmptyAttempt();
	const next = updater(current);
	if (next === current) return map;
	return { ...map, [questionId]: next };
}

export function setDemoStep(state: DemoLessonState, step: DemoStep): DemoLessonState {
	if (state.currentStep === step) return state;
	return { ...state, currentStep: step };
}

export function selectPrediction(state: DemoLessonState, predictionId: string): DemoLessonState {
	if (!DEMO_PREDICTION_OPTIONS.some((option) => option.id === predictionId)) return state;
	return { ...state, predictionId };
}

export function recordExplorerDt(state: DemoLessonState, dt: number): DemoLessonState {
	if (!Number.isFinite(dt) || dt <= 0) return state;
	const rounded = Number(dt.toFixed(4));
	const converged = state.hasObservedConvergence || isDemoDtConverged(rounded);
	if (state.observedDt === rounded && state.hasAdjustedExplorer && state.hasObservedConvergence === converged) {
		return state;
	}
	return {
		...state,
		observedDt: rounded,
		hasAdjustedExplorer: true,
		hasObservedConvergence: converged,
	};
}

function applySelectOption(
	attempt: DemoQuestionAttempt,
	question: DemoQuestionItem | undefined,
	optionId: string,
): DemoQuestionAttempt {
	// 提交后锁定：禁止更改选项。
	if (attempt.submitted || !question) return attempt;
	if (!question.options.some((option) => option.id === optionId)) return attempt;
	if (attempt.selectedOptionId === optionId) return attempt;
	return { ...attempt, selectedOptionId: optionId };
}

function applyToggleHint(attempt: DemoQuestionAttempt): DemoQuestionAttempt {
	// 提交后已展示完整批改解释，不再变更提交前提示记账；提交前打开提示即永久记录 usedHint。
	if (attempt.submitted) return attempt;
	const nextOpen = !attempt.hintOpen;
	return {
		...attempt,
		hintOpen: nextOpen,
		usedHint: attempt.usedHint || nextOpen,
	};
}

function applyToggleAnswer(attempt: DemoQuestionAttempt): DemoQuestionAttempt {
	// 与提示严格独立：打开参考答案不触碰 hintOpen/usedHint，并永久记录 usedAnswer。
	if (attempt.submitted) return attempt;
	const nextOpen = !attempt.answerOpen;
	return {
		...attempt,
		answerOpen: nextOpen,
		usedAnswer: attempt.usedAnswer || nextOpen,
	};
}

function applySubmit(attempt: DemoQuestionAttempt, question: DemoQuestionItem | undefined): DemoQuestionAttempt {
	if (attempt.submitted || !question || !attempt.selectedOptionId) return attempt;
	return {
		...attempt,
		submitted: true,
		isCorrect: attempt.selectedOptionId === question.correctOptionId,
	};
}

export function selectQuestionOption(state: DemoLessonState, questionId: string, optionId: string): DemoLessonState {
	const question = findPrimaryQuestion(questionId);
	const attempts = updateAttemptMap(state.attempts, questionId, (a) => applySelectOption(a, question, optionId));
	return attempts === state.attempts ? state : { ...state, attempts };
}

export function toggleQuestionHint(state: DemoLessonState, questionId: string): DemoLessonState {
	if (!findPrimaryQuestion(questionId)) return state;
	const attempts = updateAttemptMap(state.attempts, questionId, applyToggleHint);
	return attempts === state.attempts ? state : { ...state, attempts };
}

export function toggleQuestionAnswer(state: DemoLessonState, questionId: string): DemoLessonState {
	if (!findPrimaryQuestion(questionId)) return state;
	const attempts = updateAttemptMap(state.attempts, questionId, applyToggleAnswer);
	return attempts === state.attempts ? state : { ...state, attempts };
}

export function submitQuestion(state: DemoLessonState, questionId: string): DemoLessonState {
	const question = findPrimaryQuestion(questionId);
	const attempts = updateAttemptMap(state.attempts, questionId, (a) => applySubmit(a, question));
	return attempts === state.attempts ? state : { ...state, attempts };
}

export function selectRetryOption(state: DemoLessonState, questionId: string, optionId: string): DemoLessonState {
	const question = findRetryQuestion(questionId);
	const retryAttempts = updateAttemptMap(state.retryAttempts, questionId, (a) => applySelectOption(a, question, optionId));
	return retryAttempts === state.retryAttempts ? state : { ...state, retryAttempts };
}

export function toggleRetryHint(state: DemoLessonState, questionId: string): DemoLessonState {
	if (!findRetryQuestion(questionId)) return state;
	const retryAttempts = updateAttemptMap(state.retryAttempts, questionId, applyToggleHint);
	return retryAttempts === state.retryAttempts ? state : { ...state, retryAttempts };
}

export function toggleRetryAnswer(state: DemoLessonState, questionId: string): DemoLessonState {
	if (!findRetryQuestion(questionId)) return state;
	const retryAttempts = updateAttemptMap(state.retryAttempts, questionId, applyToggleAnswer);
	return retryAttempts === state.retryAttempts ? state : { ...state, retryAttempts };
}

export function submitRetryQuestion(state: DemoLessonState, questionId: string): DemoLessonState {
	const question = findRetryQuestion(questionId);
	const retryAttempts = updateAttemptMap(state.retryAttempts, questionId, (a) => applySubmit(a, question));
	return retryAttempts === state.retryAttempts ? state : { ...state, retryAttempts };
}

/** 仅重做练习与复练（保留预测与探索记录，方便「只重练题」）。 */
export function resetPracticeOnly(state: DemoLessonState): DemoLessonState {
	const fresh = createInitialDemoState("practice");
	return {
		...state,
		currentStep: "practice",
		attempts: fresh.attempts,
		retryAttempts: fresh.retryAttempts,
	};
}

/** 诚实评估本轮示范课结果：严禁因看过提示或参考答案就宣称已掌握。 */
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
		if (outcome === "independent_correct") {
			independentCorrectCount++;
		} else if (outcome === "assisted_correct") {
			hintAssistedCount++;
		} else if (outcome === "answer_revealed") {
			answerRevealedCount++;
		} else if (outcome === "incorrect") {
			wrongQuestionIds.push(question.id);
			const retryAttempt = state.retryAttempts[question.id] ?? createEmptyAttempt();
			if (getAttemptOutcome(retryAttempt) === "independent_correct") {
				retryIndependentPassedIds.push(question.id);
			} else {
				unresolvedWrongIds.push(question.id);
			}
		}
	}

	if (submittedCount < totalQuestions) {
		return {
			totalQuestions,
			submittedCount,
			correctCount,
			independentCorrectCount,
			hintAssistedCount,
			answerRevealedCount,
			wrongQuestionIds,
			retryIndependentPassedIds,
			unresolvedWrongIds,
			mastered: false,
			status: "incomplete",
			headline: `已完成 ${submittedCount} / ${totalQuestions} 题，继续完成全部练习`,
			detail: "每道题提交后才会锁定并计入本节小结；提示与参考答案都可按需查看，但不会算作独立掌握。",
		};
	}

	if (unresolvedWrongIds.length > 0) {
		return {
			totalQuestions,
			submittedCount,
			correctCount,
			independentCorrectCount,
			hintAssistedCount,
			answerRevealedCount,
			wrongQuestionIds,
			retryIndependentPassedIds,
			unresolvedWrongIds,
			mastered: false,
			status: "needs_review",
			headline: `还有 ${unresolvedWrongIds.length} 道错题待独立复练`,
			detail: "先在下方错题区看清错因，再独立完成同类变式复练（不看提示与参考答案），补齐卡点后再重测一遍。",
		};
	}

	if (wrongQuestionIds.length > 0) {
		return {
			totalQuestions,
			submittedCount,
			correctCount,
			independentCorrectCount,
			hintAssistedCount,
			answerRevealedCount,
			wrongQuestionIds,
			retryIndependentPassedIds,
			unresolvedWrongIds,
			mastered: false,
			status: "recovered_needs_fresh_run",
			headline: "错题复练已独立通过，暂不标记为一次掌握",
			detail: "你已经通过同类变式复练补上了刚暴露的卡点；因为本轮包含错题或借助辅助，建议点击「再来一次」不看提示独立通做一遍，确认真正掌握。",
		};
	}

	if (hintAssistedCount > 0 || answerRevealedCount > 0) {
		return {
			totalQuestions,
			submittedCount,
			correctCount,
			independentCorrectCount,
			hintAssistedCount,
			answerRevealedCount,
			wrongQuestionIds,
			retryIndependentPassedIds,
			unresolvedWrongIds,
			mastered: false,
			status: "assisted_only",
			headline: "全部答对，但过程中看过提示或参考答案，暂不记为已掌握",
			detail: `本轮独立答对 ${independentCorrectCount} / ${totalQuestions} 题（借助提示 ${hintAssistedCount} 题、看过参考答案 ${answerRevealedCount} 题）。看懂答案不等于独立会做，建议点「再来一次」合上提示独立完成。`,
		};
	}

	return {
		totalQuestions,
		submittedCount,
		correctCount,
		independentCorrectCount,
		hintAssistedCount,
		answerRevealedCount,
		wrongQuestionIds,
		retryIndependentPassedIds,
		unresolvedWrongIds,
		mastered: true,
		status: "mastered",
		headline: "已独立掌握本节核心",
		detail: `你未查看提示与参考答案，独立答对全部 ${totalQuestions} 道概念与变式题。`,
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
	const isCorrect = submitted && selectedOptionId === question.correctOptionId;
	const hintOpen = r.hintOpen === true;
	const answerOpen = r.answerOpen === true;
	const usedHint = r.usedHint === true || hintOpen;
	const usedAnswer = r.usedAnswer === true || answerOpen;
	return {
		selectedOptionId,
		submitted,
		isCorrect,
		hintOpen: submitted ? false : hintOpen,
		answerOpen: submitted ? false : answerOpen,
		usedHint,
		usedAnswer,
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
		const rawDt = typeof r.observedDt === "number" && Number.isFinite(r.observedDt) && r.observedDt >= 0.05 && r.observedDt <= 1.5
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
