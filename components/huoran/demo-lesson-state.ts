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

/** 仅重做练习与复练（保留预测与探索记录，对应摘要页「重做三道题」）。 */
export function resetPracticeOnly(state: DemoLessonState): DemoLessonState {
	const fresh = createInitialDemoState("practice");
	return { ...state, currentStep: "practice", attempts: fresh.attempts, retryAttempts: fresh.retryAttempts };
}

/** 按实际触发过的辅助类型生成简短中文短语，与下方统计条保持一致。 */
function formatAssistanceLabel(usedHint: boolean, usedAnswer: boolean): string | null {
	if (usedHint && usedAnswer) return "提示和参考答案";
	if (usedHint) return "提示";
	if (usedAnswer) return "参考答案";
	return null;
}

/**
 * 诚实评估本轮示范课完成情况（不改判题逻辑，仅生成状态统计与学生可读小结）：
 * - 任何题目看过提示、看过参考答案或存在错题，都不能记为本节独立完成；
 * - 小结文案与当前界面真实可见控件严格一致，只引导公开与私人模式均存在的按钮
 *   （「继续本节练习」「重做三道题」「重学整节课」）及下方错题复练区，禁止引用旧按钮或无效控件；
 * - 下方统计条已展示各项题数，正文不重复罗列统计，不使用冒号与「不是……而是……」句式；
 * - 即使全部独立答对，也只反馈本节独立完成，绝不宣称长期掌握或已写入正式个人档案。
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
		const hasOpenRetry = unresolvedWrongIds.some((id) => !(state.retryAttempts[id]?.submitted));
		const incompleteDetail =
			submittedCount === 0
				? "点「继续本节练习」开始做题。每题提交后会锁定，看提示或参考答案不算独立答对。"
				: hasOpenRetry
					? "点「继续本节练习」做完剩下的题，下方错题可先看错因并独立复练。看提示或参考答案不算独立答对。"
					: unresolvedWrongIds.length > 0
						? "点「继续本节练习」做完剩下的题，下方错题可先看错因。看提示或参考答案不算独立答对。"
						: "点「继续本节练习」做完剩下的题。每题提交后会锁定，看提示或参考答案不算独立答对。";
		return {
			...base,
			completedIndependently: false,
			status: "incomplete",
			headline: `已完成 ${submittedCount} / ${totalQuestions} 题，先做完本节练习`,
			detail: incompleteDetail,
		};
	}

	if (unresolvedWrongIds.length > 0) {
		// 复练题提交即锁定；区分「仍有未提交复练题」与「复练题已全部锁定但未独立通过」，避免引导学生操作已锁定题卡。
		let hasUnsubmittedRetry = false;
		let hasWrongRetry = false;
		let retryUsedHint = false;
		let retryUsedAnswer = false;
		for (const id of unresolvedWrongIds) {
			const retryAttempt = state.retryAttempts[id] ?? createEmptyAttempt();
			const retryOutcome = getAttemptOutcome(retryAttempt);
			if (retryOutcome === "unanswered") hasUnsubmittedRetry = true;
			else if (retryOutcome === "incorrect") hasWrongRetry = true;
			else if (retryOutcome === "assisted_correct") retryUsedHint = true;
			else if (retryOutcome === "answer_revealed") {
				retryUsedAnswer = true;
				if (retryAttempt.usedHint) retryUsedHint = true;
			}
		}

		if (hasUnsubmittedRetry) {
			const hasLockedRetry = hasWrongRetry || retryUsedHint || retryUsedAnswer;
			return {
				...base,
				completedIndependently: false,
				status: "needs_review",
				headline: "还有错题待独立复练",
				detail: hasLockedRetry
					? "先完成下方未提交的同类变式题，不看提示和参考答案。已锁定未通过的题看清错因后，点「重做三道题」再独立检验。"
					: "先看下方错因回顾，再不看提示和参考答案，独立做对同类变式题。",
			};
		}

		const retryAssistLabel = formatAssistanceLabel(retryUsedHint, retryUsedAnswer);
		if (!hasWrongRetry && retryAssistLabel) {
			return {
				...base,
				completedIndependently: false,
				status: "needs_review",
				headline: `错题复练看过${retryAssistLabel}，还需独立重做`,
				detail: `复练题提交前看过${retryAssistLabel}，不算独立通过且已锁定。先看清下方错因，点「重做三道题」不看提示和答案重测，或点「重学整节课」重看图解。`,
			};
		}

		return {
			...base,
			completedIndependently: false,
			status: "needs_review",
			headline: "错题复练未独立通过，还需重新练习",
			detail: "下方同类变式题已锁定。先对照错因和解析理顺思路，再点「重做三道题」独立检验，或点「重学整节课」重看图解。",
		};
	}

	const mainAssistLabel = formatAssistanceLabel(hintAssistedCount > 0, answerRevealedCount > 0);

	if (wrongQuestionIds.length > 0) {
		return {
			...base,
			completedIndependently: false,
			status: "recovered_needs_fresh_run",
			headline: "错题已通过复练，但本轮不算独立完成",
			detail: mainAssistLabel
				? `你对照错因和解析做对了同类变式题，但原题出过错且有题看过${mainAssistLabel}，还不算独立答对。点「重做三道题」不看提示和答案重测，或点「重学整节课」重看图解。过几天再独立做一次，才看得出是否记住。`
				: "你对照错因和解析做对了同类变式题，但原题出过错，还不算独立答对。点「重做三道题」不看提示和答案重测，或点「重学整节课」重看图解。过几天再独立做一次，才看得出是否记住。",
		};
	}

	if (mainAssistLabel) {
		const assistedDetail =
			hintAssistedCount > 0 && answerRevealedCount > 0
				? "看过提示、参考答案和解析，还不算独立答对。点「重做三道题」不看提示和答案重测，或点「重学整节课」重看图解。过几天再独立做一次，才看得出是否记住。"
				: hintAssistedCount > 0
					? "借助提示答对还不算独立答对。点「重做三道题」不看提示重测，或点「重学整节课」重看图解。过几天再独立做一次，才看得出是否记住。"
					: "看过参考答案和解析，还不算独立答对。点「重做三道题」不看答案重测，或点「重学整节课」重看图解。过几天再独立做一次，才看得出是否记住。";
		return {
			...base,
			completedIndependently: false,
			status: "assisted_only",
			headline: `本节题目都答对了，但过程里看过${mainAssistLabel}`,
			detail: assistedDetail,
		};
	}

	return {
		...base,
		completedIndependently: true,
		status: "independent_completed",
		headline: `本节 ${totalQuestions} 题均独立答对`,
		detail: "这次没看提示和参考答案，本节算独立完成，但不代表长期掌握。想回看推导可点「重学整节课」，过几天再点「重做三道题」检验是否真记住。",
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
