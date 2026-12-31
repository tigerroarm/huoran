"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { resolveQuizAnswerIndex, type GradedAttempt, type HandbookChapter } from "@/src/core";

/** 选择题学习证据提交接口（由服务端实现，答案始终由服务端判定，客户端不得上传标准答案）。 */
export const QUIZ_EVIDENCE_ENDPOINT = "/api/huoran/learning/quiz";
/** 提交后引导继续刷题的既有路由。 */
export const PRACTICE_ENTRY_HREF = "/chat/new?mode=practice";
/** 提交后查看错题本的既有路由。 */
export const MISTAKES_ENTRY_HREF = "/mistakes";

/** 原题重练走复习工作台的单题队列，沿用 24 小时内 repeat 与提示/看解法的主规则。 */
export function buildReviewQuestionHref(questionId: string): string {
	return `/review?question=${encodeURIComponent(questionId)}`;
}

export interface HandbookQuizTarget {
	source: "handbook";
	handbookId: string;
	chapterId: string;
	blockId: string;
}

export interface ChatQuizTarget {
	source: "chat";
	chatId: string;
	toolCallId: string;
	blockIndex: number;
}

export type QuizEvidenceTarget = HandbookQuizTarget | ChatQuizTarget;

export type QuizEvidenceRequest =
	| (HandbookQuizTarget & { choice: number | null; reasoning?: string; guessed?: boolean })
	| (ChatQuizTarget & { choice: number | null; reasoning?: string; guessed?: boolean; hintRequested?: true });

export type QuizEvidenceOutcome =
	| { status: "graded"; attempt: GradedAttempt }
	| { status: "viewed" }
	| { status: "conflict"; error: string; questionId: string }
	| { status: "ungraded" }
	| { status: "error"; error: string }
	| { status: "aborted" };

export interface AttemptFeedback {
	tone: "mastered" | "guided" | "stuck";
	badge: string;
	summary: string;
	countsAsIndependent: boolean;
}

export interface OfflineOptionItem {
	label?: string;
	text: string;
}

function cleanIdSegment(value: string | null | undefined): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed === "." || trimmed === ".." || trimmed.includes("/") || trimmed.includes("\\")) {
		return null;
	}
	return trimmed;
}

/**
 * 从 /chat/[id] 路径中解析真实 chatId。
 * 关键约束：/chat/new 是尚未建档的草稿页，"new" 绝不是合法 chatId，禁止编造回退值。
 */
export function extractChatIdFromPathname(pathname: string | null | undefined): string | null {
	if (typeof pathname !== "string") return null;
	const match = pathname.match(/^\/chat\/([^/?#]+)/);
	if (!match?.[1]) return null;
	let decoded = match[1];
	try {
		decoded = decodeURIComponent(match[1]);
	} catch {
		return null;
	}
	const cleaned = cleanIdSegment(decoded);
	if (!cleaned || cleaned === "new") return null;
	return cleaned;
}

/**
 * 优先从 ChatActionsContext 取真实 chatId，缺失时仅允许从当前 /chat/[id] 路径读取；
 * 两者均不可用时返回 null，绝不编造占位 chatId。
 */
export function resolveRealChatId(
	contextChatId?: string | null,
	pathname?: string | null,
): string | null {
	const fromContext = cleanIdSegment(contextChatId);
	if (fromContext && fromContext !== "new") return fromContext;
	return extractChatIdFromPathname(pathname);
}

/**
 * 校验讲义选择题上下文：必须指向已生成的有效章节与块，避免向服务端提交空 ID 或未生成大纲占位项。
 */
export function buildHandbookQuizTarget(
	handbookId: string | null | undefined,
	chapter: Pick<HandbookChapter, "id" | "index"> | null | undefined,
	blockId: string | null | undefined,
): HandbookQuizTarget | null {
	const cleanHandbookId = cleanIdSegment(handbookId);
	const cleanChapterId = cleanIdSegment(chapter?.id);
	const cleanBlockId = cleanIdSegment(blockId);
	if (!cleanHandbookId || !cleanChapterId || !cleanBlockId) return null;
	if (!chapter || !Number.isInteger(chapter.index) || chapter.index < 0) return null;
	return {
		source: "handbook",
		handbookId: cleanHandbookId,
		chapterId: cleanChapterId,
		blockId: cleanBlockId,
	};
}

/**
 * 校验图文讲解选择题上下文：必须具备真实 chatId、非空 toolCallId 与 0 起非负整数 blockIndex。
 */
export function buildChatQuizTarget(
	chatId: string | null | undefined,
	toolCallId: string | null | undefined,
	blockIndex: number,
): ChatQuizTarget | null {
	const realChatId = resolveRealChatId(chatId);
	const cleanToolCallId = typeof toolCallId === "string" ? toolCallId.trim() : "";
	if (!realChatId || !cleanToolCallId) return null;
	if (!Number.isInteger(blockIndex) || blockIndex < 0) return null;
	return {
		source: "chat",
		chatId: realChatId,
		toolCallId: cleanToolCallId,
		blockIndex,
	};
}

/**
 * 构造白名单请求体：只传定位字段、choice（0 起整数或 null）、可选思路和猜测标记，
 * 绝不随请求附带 answer / correct / assistance 等服务端真值字段。
 */
export function buildQuizEvidencePayload(
	target: QuizEvidenceTarget,
	choice: number | null,
	reasoning?: string,
	guessed = false,
): QuizEvidenceRequest {
	if (choice !== null && (!Number.isInteger(choice) || choice < 0)) {
		throw new RangeError("choice 必须为 null 或 0 起的非负整数");
	}
	const trimmedReasoning = choice !== null && typeof reasoning === "string" ? reasoning.trim() : "";
	const details = {
		...(trimmedReasoning && { reasoning: trimmedReasoning }),
		...(choice !== null && guessed && { guessed: true }),
	};
	if (target.source === "handbook") {
		return {
			source: "handbook",
			handbookId: target.handbookId,
			chapterId: target.chapterId,
			blockId: target.blockId,
			choice,
			...details,
		};
	}
	return {
		source: "chat",
		chatId: target.chatId,
		toolCallId: target.toolCallId,
		blockIndex: target.blockIndex,
		choice,
		...details,
	};
}

/** 校验服务端返回的 GradedAttempt 结构，防止畸形响应被误报为已记录。 */
export function isGradedAttempt(value: unknown): value is GradedAttempt {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const item = value as Record<string, unknown>;
	return (
		typeof item.id === "string"
		&& item.id.length > 0
		&& typeof item.at === "number"
		&& Number.isFinite(item.at)
		&& typeof item.questionId === "string"
		&& item.questionId.length > 0
		&& typeof item.topicId === "string"
		&& typeof item.choice === "number"
		&& Number.isInteger(item.choice)
		&& item.choice >= 0
		&& typeof item.answer === "number"
		&& Number.isInteger(item.answer)
		&& item.answer >= 0
		&& typeof item.correct === "boolean"
		&& (item.guessed === undefined || typeof item.guessed === "boolean")
		&& (item.assistance === "none" || item.assistance === "hint" || item.assistance === "solution" || item.assistance === "repeat" || item.assistance === "guess")
		&& (item.kind === "practice" || item.kind === "variant" || item.kind === "review")
		&& typeof item.explanation === "string"
	);
}

/**
 * 提交选择题作答或显式求助（choice: null）到真实证据接口。
 * 白板请求导师提示额外带 hintRequested:true，由服务端登记提示。
 */
export async function submitQuizEvidence(
	payload: QuizEvidenceRequest,
	options?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<QuizEvidenceOutcome> {
	const fetchImpl = options?.fetchImpl ?? fetch;
	let response: Response;
	try {
		response = await fetchImpl(QUIZ_EVIDENCE_ENDPOINT, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(payload),
			signal: options?.signal,
		});
	} catch (error) {
		if (options?.signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
			return { status: "aborted" };
		}
		return { status: "error", error: "网络请求失败，本次作答未记入学习证据，请稍后重试。" };
	}

	let data: Record<string, unknown> | null = null;
	try {
		const parsed = await response.json();
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			data = parsed as Record<string, unknown>;
		}
	} catch {
		data = null;
	}

	const serverError = typeof data?.error === "string" && data.error.trim() ? data.error.trim() : null;
	if (response.status === 409) {
		// 同题已提交后改选：服务端返回 409 + {error, questionId}，附带原题重练定位，绝不冒充新判分。
		const questionId = typeof data?.questionId === "string" ? data.questionId.trim() : "";
		if (questionId) {
			return {
				status: "conflict",
				error: serverError ?? "这道题此前已提交过，请到复习页重做原题。",
				questionId,
			};
		}
		return {
			status: "error",
			error: serverError ?? "提交失败，本次作答未记入学习证据，请稍后重试。",
		};
	}
	if (!response.ok) {
		return {
			status: "error",
			error: serverError ?? "提交失败，本次作答未记入学习证据，请稍后重试。",
		};
	}
	if (serverError) {
		return { status: "error", error: serverError };
	}
	if (payload.choice === null) {
		// 查看解析只认 viewed/ungraded；旧成绩 attempt 不能当作本次查看解析的结果展示。
		if (data?.viewed === true) {
			return { status: "viewed" };
		}
		if (data?.ungraded === true) {
			return { status: "ungraded" };
		}
		return { status: "error", error: "服务端返回格式异常，本次查看解析未记入学习证据。" };
	}
	if (isGradedAttempt(data?.attempt)) {
		return { status: "graded", attempt: data.attempt };
	}
	if (data?.ungraded === true) {
		return { status: "ungraded" };
	}
	return { status: "error", error: "服务端返回格式异常，本次作答未记入学习证据。" };
}

/**
 * 判分反馈分级：
 * 关键约束：即使服务端未标记 assistance，只要本题在提交前已查看解析/答案，
 * 重试答对也绝不能标为“独立答对”。
 */
export function classifyAttemptFeedback(
	attempt: GradedAttempt,
	options?: { viewedSolutionBeforeSubmit?: boolean },
): AttemptFeedback {
	if (!attempt.correct) {
		return {
			tone: "stuck",
			badge: "回答有误",
			summary: "已记入错题证据，核对解析后可去刷题巩固或查看错题记录。",
			countsAsIndependent: false,
		};
	}
	if (attempt.guessed || attempt.assistance === "guess") {
		return {
			tone: "guided",
			badge: "猜对了",
			summary: "本次照常计分，不算独立答对。对照解析，看看自己能不能说出理由。",
			countsAsIndependent: false,
		};
	}
	if (attempt.assistance === "solution" || options?.viewedSolutionBeforeSubmit) {
		return {
			tone: "guided",
			badge: "看过解析后答对",
			summary: "已记录本次作答；因本题已查看过答案或解析，不计为独立答对。",
			countsAsIndependent: false,
		};
	}
	if (attempt.assistance === "hint") {
		return {
			tone: "guided",
			badge: "提示下答对",
			summary: "已记录本次作答；因使用过提示，不计为独立答对。",
			countsAsIndependent: false,
		};
	}
	if (attempt.assistance === "repeat") {
		return {
			tone: "guided",
			badge: "重做后答对",
			summary: "已记录本次作答；因属于 24 小时内重做，不计为独立答对。",
			countsAsIndependent: false,
		};
	}
	return {
		tone: "mastered",
		badge: "独立答对",
		summary: "已作为独立作答记入学习证据。",
		countsAsIndependent: true,
	};
}

/**
 * 仅用于离线/ungraded 降级核对：与服务端共享同一个答案唯一匹配解析器。
 * 关键约束：无答案或无法唯一确定选项时返回 null，绝不猜答案。
 */
export function resolveOfflineOptionIndex(
	answer: string | undefined,
	options: readonly OfflineOptionItem[],
): number | null {
	return resolveQuizAnswerIndex(answer, options);
}

export function formatOptionLabel(index: number, customLabel?: string): string {
	const cleaned = customLabel?.trim();
	return cleaned || String.fromCharCode(65 + index);
}

export type QuizRetryAction =
	| { surface: "actions"; kind: "review"; questionId: string; href: string }
	| { surface: "actions"; kind: "local" }
	| { surface: "alert"; kind: "review"; questionId: string; href: string };

/**
 * 同一时刻只给出一个重练入口：
 * 409/错配且带错误文案时放在警告内（文案与恢复操作同处），错误清除后回到操作区；
 * 正常判分或未入档的本地重做仍走操作区。
 */
export function resolveQuizRetryAction(input: {
	attempt: GradedAttempt | null;
	conflictQuestionId: string | null;
	selectedIndex: number | null;
	ungraded: boolean;
	submitError: string | null;
}): QuizRetryAction | null {
	if (input.attempt) {
		const questionId = input.attempt.questionId;
		return { surface: "actions", kind: "review", questionId, href: buildReviewQuestionHref(questionId) };
	}
	if (input.conflictQuestionId) {
		const questionId = input.conflictQuestionId;
		return {
			surface: input.submitError ? "alert" : "actions",
			kind: "review",
			questionId,
			href: buildReviewQuestionHref(questionId),
		};
	}
	if (input.selectedIndex !== null || input.ungraded) {
		return { surface: "actions", kind: "local" };
	}
	return null;
}

export interface QuizEvidenceController {
	selectedIndex: number | null;
	reasoning: string;
	guessed: boolean;
	setGuessed: (value: boolean) => void;
	submitting: boolean;
	viewingRequest: boolean;
	busy: boolean;
	attempt: GradedAttempt | null;
	attemptFeedback: AttemptFeedback | null;
	/** 服务端确认本题已有提交记录（409 或返回错配旧记录）时的原题 ID，用于复习页重练。 */
	conflictQuestionId: string | null;
	/** 已知冲突后锁定提交，避免再次撞 409。 */
	conflictLocked: boolean;
	/** 当前唯一的原题重练/本地重做入口，见 resolveQuizRetryAction。 */
	retryAction: QuizRetryAction | null;
	viewedSolution: boolean;
	viewedRecorded: boolean;
	ungraded: boolean;
	offlineOnly: boolean;
	submitError: string | null;
	explanationOpen: boolean;
	selectOption: (index: number) => void;
	setReasoning: (value: string) => void;
	submitAnswer: () => Promise<void>;
	toggleExplanation: () => Promise<void>;
	retry: () => void;
}

/**
 * 共享选择题状态与提交控制器：
 * - 同步 ref 互斥锁防双提交
 * - 上下文 key 变更时立即中止旧请求、递增序号并重置状态，防止切换上下文锁死或结果串台
 * - 未选先看解析通过同一接口发送 choice: null 记录已看，并在本题生命周期内保留已看标记，重试绝不标独立
 */
export function useQuizEvidenceController(params: {
	contextKey: string;
	target: QuizEvidenceTarget | null;
	optionCount: number;
}): QuizEvidenceController {
	const { contextKey, target, optionCount } = params;
	const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
	const [reasoning, setReasoningState] = useState("");
	const [guessed, setGuessed] = useState(false);
	const [submitting, setSubmitting] = useState(false);
	const [viewingRequest, setViewingRequest] = useState(false);
	const [attempt, setAttempt] = useState<GradedAttempt | null>(null);
	const [attemptViewedBeforeSubmit, setAttemptViewedBeforeSubmit] = useState(false);
	const [viewedSolution, setViewedSolution] = useState(false);
	const [viewedRecorded, setViewedRecorded] = useState(false);
	const [ungraded, setUngraded] = useState(false);
	const [conflictQuestionId, setConflictQuestionId] = useState<string | null>(null);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [explanationOpen, setExplanationOpen] = useState(false);

	const inFlightRef = useRef(false);
	const requestSeqRef = useRef(0);
	const abortRef = useRef<AbortController | null>(null);
	const viewedSolutionRef = useRef(false);
	const conflictQuestionIdRef = useRef<string | null>(null);
	const contextKeyRef = useRef(contextKey);

	// 当上下文切换（换讲义/重写章节/换会话/换题块）或卸载时，立即取消在途请求并清锁复位。
	useEffect(() => {
		if (contextKeyRef.current !== contextKey) {
			contextKeyRef.current = contextKey;
			abortRef.current?.abort();
			abortRef.current = null;
			requestSeqRef.current += 1;
			inFlightRef.current = false;
			viewedSolutionRef.current = false;
			setSelectedIndex(null);
			setReasoningState("");
			setGuessed(false);
			setSubmitting(false);
			setViewingRequest(false);
			setAttempt(null);
			setAttemptViewedBeforeSubmit(false);
			setViewedSolution(false);
			setViewedRecorded(false);
			setUngraded(false);
			conflictQuestionIdRef.current = null;
			setConflictQuestionId(null);
			setSubmitError(null);
			setExplanationOpen(false);
		}
	}, [contextKey]);

	useEffect(() => () => {
		abortRef.current?.abort();
		abortRef.current = null;
		requestSeqRef.current += 1;
		inFlightRef.current = false;
	}, []);

	const selectOption = useCallback((index: number) => {
		if (inFlightRef.current) return;
		if (!Number.isInteger(index) || index < 0 || index >= optionCount) return;
		setSelectedIndex(index);
		// 已知冲突时保留错误文案与恢复入口，避免改选把冲突提示清掉。
		if (conflictQuestionIdRef.current === null) setSubmitError(null);
		// 若改选其他选项准备重新提交，清空上次判分卡片但绝不清除 viewedSolution 标记，
		// 保证已看过答案/解析后的重试永远不会被标为“独立答对”。
		setAttempt((prev) => (prev && prev.choice !== index ? null : prev));
		setUngraded(false);
	}, [optionCount]);

	const setReasoning = useCallback((value: string) => {
		if (inFlightRef.current) return;
		setReasoningState(value);
	}, []);

	const submitAnswer = useCallback(async () => {
		if (selectedIndex === null || selectedIndex < 0 || selectedIndex >= optionCount) return;
		if (inFlightRef.current) return;
		// 服务端已确认本题有不同选项的既有提交，任何重复提交都必然再次 409。
		if (conflictQuestionIdRef.current !== null) return;

		if (!target) {
			// 无真实会话/讲义上下文时绝不伪造请求，保留本地离线核对且诚实标明未记入证据。
			viewedSolutionRef.current = true;
			setViewedSolution(true);
			setAttempt(null);
			setUngraded(false);
			setSubmitError(null);
			setExplanationOpen(true);
			return;
		}

		inFlightRef.current = true;
		const seq = ++requestSeqRef.current;
		const controller = new AbortController();
		abortRef.current = controller;
		const hadViewedBefore = viewedSolutionRef.current;
		const submittedChoice = selectedIndex;
		setSubmitting(true);
		setSubmitError(null);

		try {
			const payload = buildQuizEvidencePayload(target, submittedChoice, reasoning, guessed);
			const outcome = await submitQuizEvidence(payload, { signal: controller.signal });
			if (seq !== requestSeqRef.current) return;

			if (outcome.status === "aborted") return;
			if (outcome.status === "graded") {
				// 返回记录与本次选择不一致时，绝不把旧成绩展示成新结果；转为原题重练提示。
				if (outcome.attempt.choice !== submittedChoice || !!outcome.attempt.guessed !== guessed) {
					setAttempt(null);
					setAttemptViewedBeforeSubmit(false);
					setUngraded(false);
					conflictQuestionIdRef.current = outcome.attempt.questionId;
					setConflictQuestionId(outcome.attempt.questionId);
					setSubmitError(outcome.attempt.choice !== submittedChoice
						? "这道题此前已按其他选项提交过，请到复习页重做原题。"
						: "这次的猜测标记与原记录不同，请到复习页重做原题。");
					return;
				}
				viewedSolutionRef.current = true;
				setViewedSolution(true);
				setAttempt(outcome.attempt);
				setAttemptViewedBeforeSubmit(hadViewedBefore);
				setUngraded(false);
				conflictQuestionIdRef.current = null;
				setConflictQuestionId(null);
				setSubmitError(null);
				setExplanationOpen(true);
				return;
			}
			if (outcome.status === "conflict") {
				setAttempt(null);
				setAttemptViewedBeforeSubmit(false);
				setUngraded(false);
				conflictQuestionIdRef.current = outcome.questionId;
				setConflictQuestionId(outcome.questionId);
				setSubmitError(outcome.error);
				return;
			}
			if (outcome.status === "ungraded") {
				viewedSolutionRef.current = true;
				setViewedSolution(true);
				setAttempt(null);
				setUngraded(true);
				setSubmitError(null);
				setExplanationOpen(true);
				return;
			}
			if (outcome.status === "error") {
				setSubmitError(outcome.error);
				return;
			}
			setSubmitError("未收到判分结果，本次作答未记入学习证据。");
		} finally {
			if (seq === requestSeqRef.current) {
				inFlightRef.current = false;
				abortRef.current = null;
				setSubmitting(false);
			}
		}
	}, [optionCount, reasoning, guessed, selectedIndex, target]);

	const toggleExplanation = useCallback(async () => {
		if (explanationOpen) {
			setExplanationOpen(false);
			return;
		}

		// 已判分、已登记看过解析、已判定 ungraded 或离线模式：直接展开本地解析，不重复发请求。
		if (attempt !== null || viewedRecorded || ungraded || !target) {
			viewedSolutionRef.current = true;
			setViewedSolution(true);
			setExplanationOpen(true);
			return;
		}

		if (inFlightRef.current) return;
		inFlightRef.current = true;
		const seq = ++requestSeqRef.current;
		const controller = new AbortController();
		abortRef.current = controller;
		// 只要主动点开解析，就立即在本题生命周期内记为已看，避免后续重试被标独立。
		viewedSolutionRef.current = true;
		setViewedSolution(true);
		setViewingRequest(true);
		setSubmitError(null);

		try {
			const payload = buildQuizEvidencePayload(target, null);
			const outcome = await submitQuizEvidence(payload, { signal: controller.signal });
			if (seq !== requestSeqRef.current) return;

			if (outcome.status === "aborted") return;
			if (outcome.status === "viewed") {
				setViewedRecorded(true);
				setUngraded(false);
				setSubmitError(null);
				setExplanationOpen(true);
				return;
			}
			if (outcome.status === "ungraded") {
				setUngraded(true);
				setSubmitError(null);
				setExplanationOpen(true);
				return;
			}
			if (outcome.status === "conflict") {
				conflictQuestionIdRef.current = outcome.questionId;
				setConflictQuestionId(outcome.questionId);
				setSubmitError(outcome.error);
				setExplanationOpen(true);
				return;
			}
			if (outcome.status === "graded") {
				// choice:null 的响应不能拿来展示旧判分。
				setSubmitError("服务端返回了已有判分记录，本次查看解析未记入学习证据。");
				setExplanationOpen(true);
				return;
			}
			setSubmitError(outcome.error);
			setExplanationOpen(true);
		} finally {
			if (seq === requestSeqRef.current) {
				inFlightRef.current = false;
				abortRef.current = null;
				setViewingRequest(false);
			}
		}
	}, [attempt, explanationOpen, target, ungraded, viewedRecorded]);

	const retry = useCallback(() => {
		if (inFlightRef.current) return;
		// 重置当前作答视图，但保留 viewedSolution / viewedRecorded，确保再次重试绝不标为独立答对。
		setSelectedIndex(null);
		setReasoningState("");
		setGuessed(false);
		setAttempt(null);
		setUngraded(false);
		setSubmitError(null);
		setExplanationOpen(false);
	}, []);

	const attemptFeedback = attempt
		? classifyAttemptFeedback(attempt, { viewedSolutionBeforeSubmit: attemptViewedBeforeSubmit })
		: null;
	const conflictLocked = conflictQuestionId !== null;
	const retryAction = resolveQuizRetryAction({
		attempt,
		conflictQuestionId,
		selectedIndex,
		ungraded,
		submitError,
	});

	return {
		selectedIndex,
		reasoning,
		guessed,
		setGuessed,
		submitting,
		viewingRequest,
		busy: submitting || viewingRequest,
		attempt,
		attemptFeedback,
		conflictQuestionId,
		conflictLocked,
		retryAction,
		viewedSolution,
		viewedRecorded,
		ungraded,
		offlineOnly: target === null,
		submitError,
		explanationOpen,
		selectOption,
		setReasoning,
		submitAnswer,
		toggleExplanation,
		retry,
	};
}
