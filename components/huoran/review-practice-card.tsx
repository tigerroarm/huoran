"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	ArrowRightIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	ChevronRightIcon,
	EyeIcon,
	LightbulbIcon,
	Loader2Icon,
	LockIcon,
	RefreshCwIcon,
	SparklesIcon,
	XCircleIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlainMathText } from "@/components/plain-math-text";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { materialLineExcerpt, type GradedAttempt, type PracticeQuestion } from "@/src/core";
import { cn } from "@/lib/utils";
import { MaterialSourceLink } from "./material-source-link";
import {
	buildMaterialRefUrl,
	materialLineFocus,
	type MaterialLineFocus,
	isMaterialRevisionTrusted,
	parseMaterialDocument,
	readMaterialRef,
	withResolvedMaterialRevision,
	type MaterialDetailResponse,
	type MaterialReference,
} from "./material-types";
import { isSessionClosedConflict, sendLearningCommand } from "./review-api";
import { clearPracticeDraft, readPracticeDraft, savePracticeDraft } from "./practice-drafts";
import { GuessCheckbox } from "./guess-checkbox";
import { ReviewPausedNotice } from "./review-paused-notice";
import {
	attemptLabel,
	QUESTION_SOURCE_LABEL,
	formatOptionLetter,
} from "./review-model";
import {
	REASONING_REVIEW_JUDGMENT_LABEL,
	REASONING_REVIEW_REFERENCE_NOTE,
	ReasoningReview,
	parseReasoningReview,
	type ReasoningReviewJudgment,
} from "./reasoning-review";

function isSameMaterialReference(a: MaterialReference, b: MaterialReference): boolean {
	return a.id === b.id
		&& a.line === b.line
		&& a.revision === b.revision
		&& a.focus?.start === b.focus?.start
		&& a.focus?.end === b.focus?.end
		&& (a.page ?? null) === (b.page ?? null);
}

function formatMaterialLocation(reference: MaterialReference): string {
	return reference.page !== undefined
		? `第 ${reference.page} 页，第 ${reference.line} 行`
		: `第 ${reference.line} 行`;
}

interface ReferenceExcerpt {
	title: string;
	focus?: MaterialLineFocus;
	lines: Array<{ lineNo: number; content: string }>;
	truncated: boolean;
}

type ConflictTrigger = "answer" | "hint" | "solution" | "reference";

interface SessionConflictState {
	message: string;
	trigger: ConflictTrigger;
	retryError: string | null;
}

const SESSION_CLOSED_FEEDBACK =
	"这道题已在其他窗口提交，当前作答已结束。已保留你的选项和思路，请重新开始后再提交。";

export interface ReviewPracticeCardProps {
	question: PracticeQuestion;
	topicTitle: string;
	courseTitle?: string;
	stageLabel?: string;
	taskLabel?: string;
	reason?: string;
	/** 模拟考试模式：隐藏提示与看解法，提交后仅锁定并保密正误，等待整场交卷后再揭晓解析。 */
	examMode?: boolean;
	/** 若该题在本轮已提交过，直接回显锁定状态，防止重复作答。 */
	lockedAttempt?: GradedAttempt;
	/** 队列中是否存在下一题，用于主按钮文案。 */
	hasNext?: boolean;
	/** 自定义“继续/下一题”文案（例如考试末题显示“交卷并查看解析”）。 */
	continueLabel?: string;
	/** 提交成功后回调，由父组件记录作答历史与刷新快照。 */
	onAnswered?: (attempt: GradedAttempt) => void;
	onReviewed?: (attemptId: string, review: NonNullable<GradedAttempt["reasoningReview"]>) => void;
	/** 点击继续下一题（或完成本轮）。 */
	onContinue?: () => void;
	/** 请求生成当前题目的变式题（由父组件执行先 generate 再 start）；显式确认按自查建议出题时传入本次 attemptId。 */
	onGenerateVariant?: (question: PracticeQuestion, selfCheckAttemptId?: string) => Promise<void> | void;
	/** 正在生成变式题时禁用重复触发。 */
	generatingVariant?: boolean;
	variantNotice?: ReactNode;
	/** 允许测试注入自定义 fetch，默认使用全局 fetch。 */
	fetchImpl?: typeof fetch;
	/** 嵌入已有卡片（如错题本条目）时去掉自身边框与内边距，避免卡片套卡片。 */
	embedded?: boolean;
	/** 本题已在其他页面暂停：保留当前选择与思路草稿，不标为已提交，并阻止继续提交。 */
	paused?: boolean;
	/** 返回所属课程恢复暂停题。 */
	courseId?: string;
}

/**
 * 单题真实作答卡片：完整串联 start -> (可选 hint / solution) -> answer。
 * 关键约束：
 * 1. 已有题目直接调用后端 start/answer，零密钥可答；
 * 2. 提交 answer 时只传会话、选项、可选思路与猜测标记，绝不伪造分数或掌握状态；
 * 3. 提交成功后立即锁定选项与思路，防止改答；
 * 4. 模拟考试模式下不展示提示、解法与即时对错，直到整场交卷后才揭晓解析。
 */
export function ReviewPracticeCard({
	question,
	topicTitle,
	courseTitle,
	stageLabel,
	taskLabel,
	reason,
	examMode = false,
	lockedAttempt,
	hasNext = false,
	continueLabel,
	onAnswered,
	onReviewed,
	onContinue,
	onGenerateVariant,
	generatingVariant = false,
	variantNotice,
	fetchImpl,
	embedded = false,
	paused = question.pausedAt !== undefined,
	courseId,
}: ReviewPracticeCardProps) {
	const [sessionId, setSessionId] = useState<string | null>(null);
	const [starting, setStarting] = useState<boolean>(() => !lockedAttempt && !paused);
	const [startError, setStartError] = useState<string | null>(null);

	const [selectedChoice, setSelectedChoice] = useState<number | null>(
		lockedAttempt ? lockedAttempt.choice : null,
	);
	const [reasoning, setReasoning] = useState<string>(lockedAttempt?.reasoning ?? "");
	const [guessed, setGuessed] = useState(!!lockedAttempt?.guessed);
	const [draftRestored, setDraftRestored] = useState(false);
	const [priorHelp, setPriorHelp] = useState<GradedAttempt["assistance"]>("none");

	const [hintText, setHintText] = useState<string | null>(null);
	const [loadingHint, setLoadingHint] = useState(false);

	const [solution, setSolution] = useState<{ answer: number; explanation: string } | null>(null);
	const [loadingSolution, setLoadingSolution] = useState(false);

	const [submitting, setSubmitting] = useState(false);
	const [attempt, setAttempt] = useState<GradedAttempt | null>(lockedAttempt ?? null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [sessionConflict, setSessionConflict] = useState<SessionConflictState | null>(null);
	const [reviewJudgments, setReviewJudgments] = useState<Record<string, ReasoningReviewJudgment>>({});
	const handleReviewJudgment = (attemptId: string, judgment: ReasoningReviewJudgment) => {
		setReviewJudgments((previous) =>
			previous[attemptId] === judgment ? previous : { ...previous, [attemptId]: judgment },
		);
	};
	// 按 attemptId 隔离自查练题确认态，避免切题或换作答记录时串用旧确认。
	const [selfCheckConfirmAttemptId, setSelfCheckConfirmAttemptId] = useState<string | null>(null);

	const [referenceLoading, setReferenceLoading] = useState(false);
	const [referenceRecorded, setReferenceRecorded] = useState(false);
	const [referenceError, setReferenceError] = useState<string | null>(null);
	const [referenceExcerpt, setReferenceExcerpt] = useState<ReferenceExcerpt | null>(null);
	const [referenceExcerptLoading, setReferenceExcerptLoading] = useState(false);
	const [referenceExcerptError, setReferenceExcerptError] = useState<string | null>(null);
	const [referencePanelOpen, setReferencePanelOpen] = useState(true);

	const startSeqRef = useRef(0);
	const sessionEpochRef = useRef(0);
	const startingRef = useRef(false);
	const submittingRef = useRef(false);
	const hintInFlightRef = useRef(false);
	const solutionInFlightRef = useRef(false);
	const usedHintRef = useRef(false);
	const viewedSolutionRef = useRef(false);
	const referenceSeqRef = useRef(0);
	const referenceInFlightRef = useRef(false);
	const referenceDoneRef = useRef(false);
	const restartButtonRef = useRef<HTMLButtonElement>(null);
	const submitButtonRef = useRef<HTMLButtonElement>(null);
	const hintButtonRef = useRef<HTMLButtonElement>(null);
	const solutionButtonRef = useRef<HTMLButtonElement>(null);
	const referenceButtonRef = useRef<HTMLButtonElement>(null);
	const firstOptionRef = useRef<HTMLButtonElement>(null);
	const selfCheckTriggerRef = useRef<HTMLButtonElement>(null);
	const selfCheckConfirmRef = useRef<HTMLButtonElement>(null);
	const pendingSelfCheckFocusRef = useRef<"confirm" | "trigger" | "retry" | null>(null);
	const pendingFocusTargetRef = useRef<"restart" | "recovered" | null>(null);
	const pendingFocusTriggerRef = useRef<ConflictTrigger | null>(null);
	const locked = attempt !== null;
	const questionRef = useRef(question);
	questionRef.current = question;
	const lockedRef = useRef(locked);
	lockedRef.current = locked;
	const pausedRef = useRef(paused);
	pausedRef.current = paused;
	// 未交卷模拟考试绝不添加原文入口，防止借出处提前核对答案。
	const materialRef = examMode ? null : readMaterialRef(question);

	// 题目切换或本轮重开时清空本地辅助标记；同题换轮由父组件 key 重新挂载。
	useEffect(() => {
		usedHintRef.current = false;
		viewedSolutionRef.current = false;
	}, [question.id]);

	// 进入跨窗口会话结束冲突态：保留草稿与本轮已显示的辅助内容，仅失效旧 sessionId 并阻止继续撞 409。
	const enterSessionConflict = (trigger: ConflictTrigger) => {
		sessionEpochRef.current += 1;
		submittingRef.current = false;
		hintInFlightRef.current = false;
		solutionInFlightRef.current = false;
		if (referenceInFlightRef.current) {
			referenceSeqRef.current += 1;
			referenceInFlightRef.current = false;
			setReferenceLoading(false);
		}
		setSubmitting(false);
		setLoadingHint(false);
		setLoadingSolution(false);
		setSessionId(null);
		setStartError(null);
		setActionError(null);
		setReferenceError(null);
		pendingFocusTargetRef.current = "restart";
		pendingFocusTriggerRef.current = trigger;
		setSessionConflict({
			message: SESSION_CLOSED_FEEDBACK,
			trigger,
			retryError: null,
		});
	};

	const startSession = async (questionId: string, mode: "initial" | "restart" = "initial") => {
		// 冲突重开时防连点；切题初始化仍允许用更高 seq 取代上一题在途 start。
		if (mode === "restart" && (startingRef.current || lockedRef.current)) return;
		const seq = ++startSeqRef.current;
		sessionEpochRef.current += 1;
		startingRef.current = true;
		submittingRef.current = false;
		hintInFlightRef.current = false;
		solutionInFlightRef.current = false;
		if (referenceInFlightRef.current) {
			referenceSeqRef.current += 1;
			referenceInFlightRef.current = false;
			setReferenceLoading(false);
		}
		setSubmitting(false);
		setLoadingHint(false);
		setLoadingSolution(false);
		setStarting(true);
		if (mode === "restart") {
			setSessionConflict((prev) => (prev ? { ...prev, retryError: null } : prev));
		} else {
			setStartError(null);
			setSessionConflict(null);
		}
		setActionError(null);
		setReferenceError(null);
		try {
			const result = await sendLearningCommand({ action: "start", questionId }, fetchImpl);
			if (seq !== startSeqRef.current || lockedRef.current || questionRef.current.id !== questionId) return;
			if (!result.sessionId) {
				setSessionId(null);
				if (mode === "restart") {
					pendingFocusTargetRef.current = "restart";
					setSessionConflict((prev) => ({
						message: prev?.message ?? SESSION_CLOSED_FEEDBACK,
						trigger: prev?.trigger ?? pendingFocusTriggerRef.current ?? "answer",
						retryError: "题目会话未建立，请重试。",
					}));
				} else {
					setStartError("题目会话未建立，请重试。");
				}
			} else {
				setSessionId(result.sessionId);
				if (!examMode) {
					setPriorHelp(result.priorAssistance ?? "none");
					if (mode === "restart") {
						savePracticeDraft(questionId, result.sessionId, selectedChoice, reasoning);
					} else {
						const draft = readPracticeDraft(questionId, result.sessionId, questionRef.current.options.length);
						if (draft) {
							setSelectedChoice(draft.choice);
							setReasoning(draft.reasoning);
							setGuessed(!!draft.guessed);
							setDraftRestored(true);
						}
					}
				}
				setStartError(null);
				setSessionConflict(null);
				if (mode === "restart") {
					pendingFocusTargetRef.current = "recovered";
				}
			}
		} catch (error) {
			if (seq !== startSeqRef.current || lockedRef.current || questionRef.current.id !== questionId) return;
			const message = error instanceof Error && error.message.trim().length > 0
				? error.message
				: "题目加载失败，请重试。";
			setSessionId(null);
			if (mode === "restart") {
				pendingFocusTargetRef.current = "restart";
				setSessionConflict((prev) => ({
					message: prev?.message ?? SESSION_CLOSED_FEEDBACK,
					trigger: prev?.trigger ?? pendingFocusTriggerRef.current ?? "answer",
					retryError: `重新开始失败：${message}`,
				}));
			} else {
				setStartError(message);
			}
		} finally {
			if (seq === startSeqRef.current) {
				startingRef.current = false;
				setStarting(false);
			}
		}
	};

	const handleRestartSession = async () => {
		if (lockedRef.current || startingRef.current || pausedRef.current) return;
		pendingFocusTriggerRef.current = sessionConflict?.trigger ?? "answer";
		await startSession(questionRef.current.id, "restart");
	};

	// 冲突进入、重启失败或重启成功后恢复键盘焦点，避免按钮禁用/卸载导致焦点掉回 body。
	useEffect(() => {
		const target = pendingFocusTargetRef.current;
		if (!target || locked || starting) return;
		if (target === "restart") {
			if (!sessionConflict) return;
			pendingFocusTargetRef.current = null;
			restartButtonRef.current?.focus();
			return;
		}
		if (!sessionId || sessionConflict) return;
		pendingFocusTargetRef.current = null;
		const trigger = pendingFocusTriggerRef.current;
		pendingFocusTriggerRef.current = null;
		const preferred =
			trigger === "hint"
				? hintButtonRef.current
				: trigger === "solution"
					? solutionButtonRef.current
					: trigger === "reference"
						? referenceButtonRef.current
						: submitButtonRef.current;
		if (preferred && !preferred.disabled) {
			preferred.focus();
		} else if (submitButtonRef.current && !submitButtonRef.current.disabled) {
			submitButtonRef.current.focus();
		} else if (firstOptionRef.current && !firstOptionRef.current.disabled) {
			firstOptionRef.current.focus();
		}
	}, [locked, starting, sessionId, sessionConflict]);

	// 切换题目时重置局部作答草稿与原文查阅状态，并按是否已锁定决定是否立刻发起 start
	useEffect(() => {
		setSelectedChoice(lockedAttempt ? lockedAttempt.choice : null);
		setReasoning(lockedAttempt?.reasoning ?? "");
		setGuessed(!!lockedAttempt?.guessed);
		setDraftRestored(false);
		setPriorHelp("none");
		setHintText(null);
		setSolution(null);
		setActionError(null);
		setSessionConflict(null);
		setAttempt(lockedAttempt ?? null);
		setSessionId(null);
		sessionEpochRef.current += 1;
		startingRef.current = false;
		submittingRef.current = false;
		hintInFlightRef.current = false;
		solutionInFlightRef.current = false;
		setSubmitting(false);
		setLoadingHint(false);
		setLoadingSolution(false);
		pendingFocusTargetRef.current = null;
		pendingFocusTriggerRef.current = null;
		referenceSeqRef.current += 1;
		referenceInFlightRef.current = false;
		referenceDoneRef.current = false;
		setReferenceLoading(false);
		setReferenceRecorded(false);
		setReferenceError(null);
		setReferenceExcerpt(null);
		setReferenceExcerptLoading(false);
		setReferenceExcerptError(null);
		setReferencePanelOpen(true);
		pendingSelfCheckFocusRef.current = null;
		setSelfCheckConfirmAttemptId(null);
		if (lockedAttempt) {
			startSeqRef.current += 1;
			setStarting(false);
			setStartError(null);
		} else if (pausedRef.current) {
			// 暂停题不建立新作答会话；若稍后恢复由页面重新进入，不自动提交任何草稿。
			startSeqRef.current += 1;
			startingRef.current = false;
			setStarting(false);
			setStartError(null);
		} else {
			void startSession(question.id, "initial");
		}
		return () => {
			// 卸载或题目/锁定状态切换后，迟到的会话与原文响应一律丢弃。
			startSeqRef.current += 1;
			sessionEpochRef.current += 1;
			startingRef.current = false;
			submittingRef.current = false;
			hintInFlightRef.current = false;
			solutionInFlightRef.current = false;
			referenceSeqRef.current += 1;
			referenceInFlightRef.current = false;
		};
	}, [question.id, lockedAttempt?.id]);

	// 本地提交成功后立即让仍在途的会话与原文请求失效，避免锁定后回填或误宣称已查原文。
	useEffect(() => {
		if (!locked) return;
		sessionEpochRef.current += 1;
		referenceSeqRef.current += 1;
		referenceInFlightRef.current = false;
		setReferenceLoading(false);
		setSessionConflict(null);
	}, [locked]);

	const handleHint = async () => {
		if (!sessionId || locked || pausedRef.current || hintInFlightRef.current || submittingRef.current || startingRef.current || examMode) return;
		const epoch = sessionEpochRef.current;
		hintInFlightRef.current = true;
		setLoadingHint(true);
		setActionError(null);
		try {
			const result = await sendLearningCommand({ action: "hint", sessionId }, fetchImpl);
			if (epoch !== sessionEpochRef.current || lockedRef.current) return;
			usedHintRef.current = true;
			setHintText(result.hint ?? "本题暂无更多提示。");
		} catch (error) {
			if (epoch !== sessionEpochRef.current || lockedRef.current) return;
			if (isSessionClosedConflict(error)) {
				enterSessionConflict("hint");
				return;
			}
			setActionError(error instanceof Error ? error.message : "获取提示失败。");
		} finally {
			if (epoch === sessionEpochRef.current) {
				hintInFlightRef.current = false;
				setLoadingHint(false);
			}
		}
	};

	const handleSolution = async () => {
		if (!sessionId || locked || pausedRef.current || solutionInFlightRef.current || submittingRef.current || startingRef.current || examMode) return;
		const epoch = sessionEpochRef.current;
		solutionInFlightRef.current = true;
		setLoadingSolution(true);
		setActionError(null);
		try {
			const result = await sendLearningCommand({ action: "solution", sessionId }, fetchImpl);
			if (epoch !== sessionEpochRef.current || lockedRef.current) return;
			if (result.solution) {
				viewedSolutionRef.current = true;
				setSolution(result.solution);
			} else {
				setActionError("服务端未返回本题解析。");
			}
		} catch (error) {
			if (epoch !== sessionEpochRef.current || lockedRef.current) return;
			if (isSessionClosedConflict(error)) {
				enterSessionConflict("solution");
				return;
			}
			setActionError(error instanceof Error ? error.message : "获取解法失败。");
		} finally {
			if (epoch === sessionEpochRef.current) {
				solutionInFlightRef.current = false;
				setLoadingSolution(false);
			}
		}
	};

	const loadReferenceExcerpt = async (seq: number, reference: MaterialReference) => {
		setReferenceExcerpt(null);
		setReferenceExcerptError(null);
		setReferenceExcerptLoading(true);
		try {
			const fetchFn = fetchImpl ?? fetch;
			const response = await fetchFn(`/api/huoran/materials?id=${encodeURIComponent(reference.id)}`);
			if (seq !== referenceSeqRef.current) return;
			const data = (await response.json().catch(() => null)) as
				| (Partial<MaterialDetailResponse> & { error?: unknown })
				| null;
			if (seq !== referenceSeqRef.current) return;
			if (!response.ok || !data?.material || data.material.id !== reference.id || typeof data.text !== "string") {
				const reason = typeof data?.error === "string" ? data.error.trim() : "";
				setReferenceExcerptError(reason ? `${reason} 可打开完整原文查看。` : "未能读取原文片段，可打开完整原文查看。");
				return;
			}
			// 普通文档的版本在详情顶层 sourceRevision，统一解析并保持媒体自身 revision 优先。
			const material = withResolvedMaterialRevision(data.material, data.sourceRevision);
			if (!isMaterialRevisionTrusted(material, reference.revision)) {
				setReferenceExcerptError("资料内容已更新，无法按当前引用显示原文片段，请打开完整原文核对。");
				return;
			}
			const parsed = parseMaterialDocument(data.text, material.sections ?? []);
			if (parsed.totalLines === 0) {
				setReferenceExcerptError("原文内容为空，请打开完整原文查看。");
				return;
			}
			// 越界不能再 clamp 到末行，否则会把无关的最后一行当成引用内容展示。
			if (reference.line < 1 || reference.line > parsed.totalLines) {
				setReferenceExcerptError("引用位置已超出当前原文范围，请打开完整原文核对。");
				return;
			}
			const targetLine = reference.line;
			const sectionLines = new Set(material.sections?.map(section => section.line));
			let startLine = targetLine;
			let endLine = targetLine;
			// 只展示同页、同节的相邻两行，不把分页标记及下一节内容混进解题提示。
			while (startLine > Math.max(1, targetLine - 2) && !sectionLines.has(startLine) && !parsed.pageBreakAtLine.has(startLine - 1)) startLine--;
			while (endLine < Math.min(parsed.totalLines, targetLine + 2) && !sectionLines.has(endLine + 1) && !parsed.pageBreakAtLine.has(endLine + 1)) endLine++;
			const lines: ReferenceExcerpt["lines"] = [];
			const focus = reference.focus ?? materialLineFocus(parsed.lines[targetLine - 1] ?? "", topicTitle);
			let truncated = false;
			for (let lineNo = startLine; lineNo <= endLine; lineNo += 1) {
				const raw = parsed.lines[lineNo - 1] ?? "";
				const content = materialLineExcerpt(raw, topicTitle, 160, lineNo === targetLine ? focus : undefined);
				if (content !== raw) truncated = true;
				lines.push({ lineNo, content });
			}
			setReferenceExcerpt({ title: material.title, lines, truncated, focus });
		} catch {
			if (seq !== referenceSeqRef.current) return;
			setReferenceExcerptError("读取原文片段失败，可打开完整原文查看。");
		} finally {
			if (seq === referenceSeqRef.current) setReferenceExcerptLoading(false);
		}
	};

	const handleReference = async () => {
		const expectedRef = materialRef;
		if (!expectedRef || !sessionId || lockedRef.current || pausedRef.current || examMode) return;
		if (submittingRef.current || startingRef.current || starting) return;
		if (referenceInFlightRef.current || referenceDoneRef.current) return;
		const epoch = sessionEpochRef.current;
		const seq = ++referenceSeqRef.current;
		referenceInFlightRef.current = true;
		setReferenceLoading(true);
		setReferenceError(null);
		try {
			const result = await sendLearningCommand({ action: "reference", sessionId }, fetchImpl);
			if (epoch !== sessionEpochRef.current || seq !== referenceSeqRef.current) return;
			// 只信任服务端回传且与当前题引用逐字段一致的原文锚点，结构非法或位置变化都不打开资料。
			const returnedRef = readMaterialRef(result);
			const currentRef = readMaterialRef(questionRef.current);
			if (
				!returnedRef
				|| !currentRef
				|| !isSameMaterialReference(returnedRef, expectedRef)
				|| !isSameMaterialReference(currentRef, expectedRef)
			) {
				setReferenceError("服务端返回的原文位置与当前题不一致，未打开原文。");
				return;
			}
			if (lockedRef.current) return;
			usedHintRef.current = true;
			referenceDoneRef.current = true;
			setReferenceRecorded(true);
			setReferencePanelOpen(true);
			void loadReferenceExcerpt(seq, returnedRef);
		} catch (error) {
			if (epoch !== sessionEpochRef.current || seq !== referenceSeqRef.current) return;
			if (isSessionClosedConflict(error)) {
				enterSessionConflict("reference");
				return;
			}
			// 资料版本失效、缺失或旧版未带 code 的 409 均保留服务端原文，不伪装为跨窗口重复交卷。
			setReferenceError(error instanceof Error ? error.message : "原文查阅未记录成功，请重试。");
		} finally {
			if (epoch === sessionEpochRef.current && seq === referenceSeqRef.current) {
				referenceInFlightRef.current = false;
				setReferenceLoading(false);
			}
		}
	};

	const handleSubmit = async () => {
		if (!sessionId || selectedChoice === null || locked || pausedRef.current || submittingRef.current || referenceInFlightRef.current || startingRef.current) return;
		const epoch = sessionEpochRef.current;
		submittingRef.current = true;
		setSubmitting(true);
		setActionError(null);
		const trimmedReasoning = reasoning.trim();
		try {
			const result = await sendLearningCommand(
				{
					action: "answer",
					sessionId,
					choice: selectedChoice,
					...(guessed && { guessed }),
					...(trimmedReasoning ? { reasoning: trimmedReasoning } : {}),
				},
				fetchImpl,
			);
			if (!examMode && result.attempt?.id === sessionId) clearPracticeDraft(question.id, sessionId);
			if (epoch !== sessionEpochRef.current || lockedRef.current) return;
			if (!result.attempt) {
				setActionError("提交已返回但缺少判题记录，请重试。");
				return;
			}
			setAttempt(result.attempt);
			onAnswered?.(result.attempt);
		} catch (error) {
			if (epoch !== sessionEpochRef.current || lockedRef.current) return;
			if (!examMode && isSessionClosedConflict(error)) {
				enterSessionConflict("answer");
				return;
			}
			// 提交失败必须保留学习者已选选项与思路草稿，不清空输入
			setActionError(error instanceof Error ? error.message : "提交失败，已保留你的答案和思路。");
		} finally {
			if (epoch === sessionEpochRef.current) {
				submittingRef.current = false;
				setSubmitting(false);
			}
		}
	};

	const showImmediateFeedback = locked && !examMode && attempt !== null;
	// 批阅判定优先取本卡实时回写，重载时再用服务端快照，按 attemptId 隔离避免串题。
	const attemptJudgment = attempt
		? (reviewJudgments[attempt.id] ?? parseReasoningReview(attempt.reasoningReview)?.judgment ?? null)
		: null;
	const referenceDisputed = showImmediateFeedback && attemptJudgment === "reference";
	const conceptNeedsCheck = showImmediateFeedback && attemptJudgment === "concept";
	const canPracticeSelfCheck = showImmediateFeedback && attempt.correct && conceptNeedsCheck && !!onGenerateVariant && !paused;
	const selfCheckConfirmOpen = canPracticeSelfCheck && selfCheckConfirmAttemptId === attempt.id;
	const isSelfCheckGenerating = generatingVariant && selfCheckConfirmOpen;

	const handleCancelSelfCheck = () => {
		if (generatingVariant) return;
		pendingSelfCheckFocusRef.current = "trigger";
		setSelfCheckConfirmAttemptId(null);
	};

	// 领取焦点时按钮必须已挂载且可用。请求失败不换题时，键盘可以原地重试。
	useEffect(() => {
		if (generatingVariant || !canPracticeSelfCheck) return;
		const focus = pendingSelfCheckFocusRef.current;
		pendingSelfCheckFocusRef.current = null;
		if (focus === "confirm" && selfCheckConfirmOpen) selfCheckConfirmRef.current?.focus();
		if (focus === "trigger" && !selfCheckConfirmOpen) selfCheckTriggerRef.current?.focus();
		if (focus === "retry" && selfCheckConfirmOpen && document.activeElement === document.body) {
			selfCheckConfirmRef.current?.focus();
		}
	}, [selfCheckConfirmOpen, generatingVariant, canPracticeSelfCheck]);

	// 辅助标记取本地查看记录与服务端判定的更强者：看过提示/解法后即使服务端漏标，也绝不显示为独立完成。
	const effectiveAssistance: GradedAttempt["assistance"] =
		attempt?.assistance === "solution" || viewedSolutionRef.current
			? "solution"
			: attempt?.assistance === "hint" || usedHintRef.current
				? "hint"
				: attempt?.assistance ?? "none";
	const nextButtonText = continueLabel ?? (hasNext ? "继续下一题" : "查看本轮小结");

	return (
		<article
			data-testid="review-practice-card"
			data-question-id={question.id}
			data-locked={locked ? "true" : "false"}
			data-paused={paused && !locked ? "true" : "false"}
			data-embedded={embedded ? "true" : "false"}
			className={cn(
				!embedded && "rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6",
			)}
		>
			{/* 题次元信息栏 */}
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					{taskLabel && (
						<StatusBadge
							text={taskLabel}
							color={examMode ? "var(--accent-primary)" : "var(--text-secondary)"}
						/>
					)}
					<span className="truncate text-sm font-semibold text-[var(--text-primary)]">{topicTitle}</span>
					{courseTitle && (
						<span className="text-xs text-[var(--text-muted)]">· {courseTitle}</span>
					)}
					{stageLabel && !examMode && !locked && (
						<span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">
							此前阶段 · {stageLabel}
						</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-2 text-xs text-[var(--text-muted)]">
					<span>{QUESTION_SOURCE_LABEL[question.source]}</span>
					{locked && (
						<span
							data-testid="practice-locked-badge"
							className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 font-medium text-[var(--text-secondary)]"
						>
							<LockIcon className="size-3" /> 已锁定
						</span>
					)}
				</div>
			</div>

			{reason && (!locked || examMode) && (
				<p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
					{reason}
				</p>
			)}

			{/* 题干区域 */}
			<div className="lh-prose mt-4 text-base text-[var(--text-primary)]" data-testid="practice-prompt">
				<PlainMathText text={question.prompt} />
			</div>
			{(question.citation || materialRef) && (
				<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
					{question.citation && (
						<p className="inline-flex min-w-0 items-start gap-1.5">
							<BookOpenIcon className="mt-0.5 size-3.5 shrink-0" />
							<span className="break-words">出处：{question.citation}</span>
						</p>
					)}
					{materialRef && (
						locked ? (
							<MaterialSourceLink
								materialRef={materialRef}
								testId={`practice-material-link-${question.id}`}
							/>
						) : (
							<Button
								ref={referenceButtonRef}
								type="button"
								variant="ghost"
								size="sm"
								data-testid={`practice-material-link-${question.id}`}
								title={`原文位置：${formatMaterialLocation(materialRef)}`}
								aria-busy={referenceLoading || undefined}
								disabled={!sessionId || starting || submitting || referenceLoading || referenceRecorded || paused}
								onClick={() => void handleReference()}
								className="min-h-11 gap-1 px-2 text-xs font-medium text-[var(--accent-primary)] sm:min-h-8"
							>
								{referenceLoading ? (
									<Loader2Icon className="size-3.5 animate-spin" />
								) : (
									<BookOpenIcon className="size-3.5" />
								)}
								{referenceLoading ? "正在查原文…" : referenceRecorded ? "已查原文（计为提示）" : "查原文（计为提示）"}
							</Button>
						)
					)}
				</div>
			)}

			{!locked && paused && (
				<ReviewPausedNotice
					testId="practice-paused-notice"
					courseLinkTestId="practice-paused-course-link"
					courseId={courseId}
					title="这道题已暂停"
					className="mt-4"
				>
					已在其他页面暂停，当前已选的选项和思路会保留，不会记为已提交；可从课程恢复后再继续作答。
				</ReviewPausedNotice>
			)}

			{!locked && materialRef && referenceError && (
				<div
					role="alert"
					data-testid={`practice-reference-error-${question.id}`}
					className="mt-2 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3.5 py-2 text-sm text-[var(--semantic-stuck)]"
				>
					{referenceError}
				</div>
			)}

			{!locked && materialRef && referenceRecorded && (
				<section
					aria-label="原文片段"
					data-testid={`practice-reference-panel-${question.id}`}
					className="mt-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
				>
					<div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
						<button
							type="button"
							data-testid={`practice-reference-toggle-${question.id}`}
							aria-expanded={referencePanelOpen}
							aria-controls={`practice-reference-excerpt-${question.id}`}
							onClick={() => setReferencePanelOpen((open) => !open)}
							className="inline-flex min-h-11 items-center gap-1.5 rounded-md text-left text-xs font-medium text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] sm:min-h-8"
						>
							{referencePanelOpen ? (
								<ChevronDownIcon className="size-3.5 shrink-0 text-[var(--text-muted)]" />
							) : (
								<ChevronRightIcon className="size-3.5 shrink-0 text-[var(--text-muted)]" />
							)}
							<BookOpenIcon className="size-3.5 shrink-0 text-[var(--accent-primary)]" />
							<span>原文片段</span>
							<span className="font-normal text-[var(--text-muted)]">
								{formatMaterialLocation(materialRef)}
							</span>
						</button>
						<Link
							href={buildMaterialRefUrl(materialRef, referenceExcerpt?.focus)}
							data-testid={`practice-reference-full-link-${question.id}`}
							className="inline-flex min-h-11 items-center text-xs font-medium text-[var(--accent-primary)] underline underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] sm:min-h-8"
						>
							查看完整原文
						</Link>
					</div>
					{referencePanelOpen && (
						<div
							id={`practice-reference-excerpt-${question.id}`}
							className="border-t border-[var(--border-hairline)] px-3 py-2.5"
						>
							{referenceExcerptLoading ? (
								<div className="flex items-center gap-2 text-xs text-[var(--text-secondary)]" role="status">
									<Loader2Icon className="size-3.5 animate-spin" />
									<span>正在读取原文片段…</span>
								</div>
							) : referenceExcerptError ? (
								<p
									role="alert"
									data-testid={`practice-reference-excerpt-error-${question.id}`}
									className="text-xs leading-relaxed text-[var(--semantic-stuck)]"
								>
									{referenceExcerptError}
								</p>
							) : referenceExcerpt ? (
								<>
									<p className="mb-1.5 text-xs wrap-anywhere text-[var(--text-muted)]">{referenceExcerpt.title}</p>
									<ol className="min-w-0 space-y-0.5 text-sm leading-relaxed">
										{referenceExcerpt.lines.map((line) => (
											<li
												key={line.lineNo}
												data-testid={`practice-reference-line-${line.lineNo}`}
												className={cn(
													"grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-2 rounded px-1 py-0.5",
													line.lineNo === materialRef.line
														? "bg-[var(--bg-canvas)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]"
														: "text-[var(--text-secondary)]",
												)}
											>
												<span className="select-none font-mono text-xs text-[var(--text-muted)]">
													{line.lineNo}
												</span>
												<span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{line.content || " "}</span>
											</li>
										))}
									</ol>
									{referenceExcerpt.truncated && (
										<p className="mt-1.5 text-xs text-[var(--text-muted)]">片段过长已截断，可查看完整原文。</p>
									)}
								</>
							) : null}
						</div>
					)}
				</section>
			)}

			{/* 启动作答会话状态提示 */}
			{starting && !locked && !sessionConflict && (
				<div className="mt-4 flex items-center gap-2 text-xs text-[var(--text-secondary)]" role="status">
					<Loader2Icon className="size-3.5 animate-spin" />
					<span>正在建立本题作答会话…</span>
				</div>
			)}

			{startError && !locked && !sessionConflict && (
				<div
					role="alert"
					data-testid="practice-start-error"
					className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					<span>{startError}</span>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={starting}
						className="min-h-11 sm:min-h-8"
						onClick={() => void startSession(question.id, "initial")}
					>
						<RefreshCwIcon className="size-3.5" /> 重新开始本题
					</Button>
				</div>
			)}

			{/* 选项区：移动端保证 44px 触控高度，提交后完全锁定 */}
			<div
				role="radiogroup"
				aria-label="选择答案"
				className="mt-5 space-y-2.5"
			>
				{question.options.map((optionText, index) => {
					const letter = formatOptionLetter(index);
					const isSelected = selectedChoice === index;
					const showGradedOption = showImmediateFeedback && !referenceDisputed;
					const isCorrectOption = showGradedOption && attempt.answer === index;
					const isWrongSelected = showGradedOption && isSelected && !attempt.correct;

					return (
						<button
							ref={index === 0 ? firstOptionRef : undefined}
							key={`${question.id}-opt-${index}`}
							type="button"
							role="radio"
							aria-checked={isSelected}
							data-testid={`practice-option-${index}`}
							disabled={locked || starting || submitting}
							onClick={() => {
								if (!locked) {
									setSelectedChoice(index);
									if (sessionId && !examMode) savePracticeDraft(question.id, sessionId, index, reasoning, guessed);
									setActionError(null);
								}
							}}
							className={cn(
								"flex min-h-11 w-full items-start gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors",
								"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
								"disabled:cursor-not-allowed",
								isCorrectOption
									? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--text-primary)]"
									: isWrongSelected
										? "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)] text-[var(--text-primary)]"
										: isSelected
											? "border-[var(--accent-primary)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
											: "border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:hover:border-[var(--border-hairline)] disabled:hover:bg-[var(--bg-canvas)]",
							)}
						>
							<span
								className={cn(
									"mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-semibold",
									isCorrectOption
										? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered)] text-[var(--bg-canvas)]"
										: isWrongSelected
											? "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck)] text-[var(--bg-canvas)]"
											: isSelected
												? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--bg-canvas)]"
												: "border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]",
								)}
							>
								{letter}
							</span>
							<PlainMathText text={optionText} className="min-w-0 flex-1 leading-relaxed" />
							{isCorrectOption && (
								<CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-mastered)]" aria-label="正确答案" />
							)}
							{isWrongSelected && (
								<XCircleIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-label="你的错误选择" />
							)}
						</button>
					);
				})}
			</div>

			{/* 可选思路输入框：帮助记录推导过程，错题本会回显；提交后若本来没写就不再占位 */}
			{(!locked || reasoning.trim().length > 0) && (
			<div className="mt-4">
				<label
					htmlFor={`reasoning-${question.id}`}
					className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]"
				>
					思路记录（可选）
				</label>
				<Textarea
					id={`reasoning-${question.id}`}
					data-testid="practice-reasoning"
					value={reasoning}
					disabled={locked || submitting || starting}
					maxLength={4000}
					onChange={(event) => {
						setReasoning(event.target.value);
						if (sessionId && !examMode) savePracticeDraft(question.id, sessionId, selectedChoice, event.target.value, guessed);
					}}
					placeholder="比如：我先排除了 A，因为题干条件限制了取值范围…"
					rows={2}
					className="min-h-16 text-sm"
				/>
				{!locked && (
					<GuessCheckbox checked={guessed} disabled={submitting || starting || paused} onChange={checked => {
						setGuessed(checked);
						if (sessionId && !examMode) savePracticeDraft(question.id, sessionId, selectedChoice, reasoning, checked);
					}} />
				)}
				{!locked && !examMode && sessionId && (selectedChoice !== null || reasoning || guessed) && (
					<div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 text-xs text-[var(--text-secondary)]">
						<span role="status" data-testid="practice-draft-status">
							{draftRestored ? "已恢复本题草稿，尚未提交" : "草稿仅在当前标签页暂存"}
						</span>
						<Button variant="ghost" type="button" size="sm" className="min-h-11 px-2 text-xs sm:min-h-8"
							data-testid="practice-clear-draft" disabled={submitting}
							onClick={() => {
								clearPracticeDraft(question.id, sessionId);
								setSelectedChoice(null);
								setReasoning("");
								setGuessed(false);
								setDraftRestored(false);
								firstOptionRef.current?.focus();
							}}>
							清空草稿
						</Button>
					</div>
				)}
				{!locked && !examMode && priorHelp !== "none" && !hintText && !solution && !referenceRecorded && (
					<p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]" data-testid="practice-prior-help">
						{priorHelp === "solution" ? "此前看过解法" : priorHelp === "hint" ? "此前用过提示或查过原文" : "近期做过这道题"}，当前练习不计独立通过。
					</p>
				)}
			</div>
			)}

			{/* 提示与解法展示区（仅常规模式可见，模拟考试模式严禁显示） */}
			{!examMode && hintText && (
				<div
					data-testid="practice-hint-box"
					className="mt-4 rounded-lg bg-[var(--bg-elevated)] p-4 text-sm text-[var(--text-primary)]"
				>
					<div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
						<LightbulbIcon className="size-3.5 text-[var(--accent-primary)]" />
						<span>分步提示</span>
					</div>
					<p className="mt-1.5 leading-relaxed text-[var(--text-primary)]">
						<PlainMathText text={hintText} />
					</p>
				</div>
			)}

			{!examMode && solution && !locked && (
				<div
					data-testid="practice-solution-box"
					className="mt-4 rounded-lg bg-[var(--bg-elevated)] p-4 text-sm text-[var(--text-primary)]"
				>
					<div className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--text-secondary)]">
						<span className="inline-flex items-center gap-1.5">
							<EyeIcon className="size-3.5 text-[var(--accent-primary)]" />
							<span>参考解法（已记为查看解法）</span>
						</span>
						<span className="font-mono text-[var(--text-primary)]">
							标准答案：{formatOptionLetter(solution.answer)}
						</span>
					</div>
					<p className="mt-2 leading-relaxed text-[var(--text-primary)]">
						<PlainMathText text={solution.explanation} />
					</p>
				</div>
			)}

			{/* 跨窗口会话已结束冲突恢复提示：保留草稿与辅助状态，绝不自动提交 */}
			{!locked && !examMode && sessionConflict && (
				<div
					role="alert"
					data-testid="practice-session-conflict"
					className="mt-4 flex flex-col gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)] sm:flex-row sm:items-center sm:justify-between"
				>
					<div className="flex min-w-0 items-start gap-2">
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
						<div className="min-w-0 space-y-1">
							<p className="leading-relaxed">{sessionConflict.message}</p>
							{sessionConflict.retryError && (
								<p
									data-testid="practice-session-conflict-retry-error"
									className="text-xs leading-relaxed"
								>
									{sessionConflict.retryError}
								</p>
							)}
						</div>
					</div>
					<Button
						ref={restartButtonRef}
						type="button"
						variant="outline"
						size="sm"
						data-testid="practice-restart-session-btn"
						aria-busy={starting || undefined}
						disabled={starting}
						className="min-h-11 w-full shrink-0 sm:min-h-9 sm:w-auto"
						onClick={() => void handleRestartSession()}
					>
						{starting ? (
							<Loader2Icon className="size-3.5 animate-spin" />
						) : (
							<RefreshCwIcon className="size-3.5" />
						)}
						{starting ? "正在重新开始…" : "重新开始这道题"}
					</Button>
				</div>
			)}

			{/* 错误提示（网络失败或服务端拒收，不清空草稿） */}
			{actionError && !sessionConflict && (
				<div
					role="alert"
					data-testid="practice-action-error"
					className="mt-4 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					{actionError}
				</div>
			)}

			{/* 未提交时的操作条 */}
			{!locked && (
				<div className="mt-5 flex flex-col-reverse gap-3 border-t border-[var(--border-hairline)] pt-4 sm:flex-row sm:items-center sm:justify-between">
					<div className="flex flex-wrap items-center gap-2">
						{!examMode && question.hasHint && (
							<Button
								ref={hintButtonRef}
								type="button"
								variant="outline"
								size="sm"
								data-testid="practice-hint-btn"
								className="min-h-11 sm:min-h-9"
								disabled={!sessionId || loadingHint || submitting || starting || Boolean(hintText) || paused}
								onClick={() => void handleHint()}
							>
								{loadingHint ? <Loader2Icon className="size-3.5 animate-spin" /> : <LightbulbIcon className="size-3.5" />}
								{hintText ? "已显示提示" : "获取提示"}
							</Button>
						)}
						{!examMode && (
							<Button
								ref={solutionButtonRef}
								type="button"
								variant="ghost"
								size="sm"
								data-testid="practice-solution-btn"
								className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
								disabled={!sessionId || loadingSolution || submitting || starting || Boolean(solution) || paused}
								onClick={() => void handleSolution()}
							>
								{loadingSolution ? <Loader2Icon className="size-3.5 animate-spin" /> : <EyeIcon className="size-3.5" />}
								{solution ? "已查看解法" : "直接看解法"}
							</Button>
						)}
					</div>
					<Button
						ref={submitButtonRef}
						type="button"
						data-testid="practice-submit-btn"
						className="min-h-11 w-full sm:min-h-9 sm:w-auto"
						disabled={!sessionId || selectedChoice === null || submitting || starting || referenceLoading || paused}
						onClick={() => void handleSubmit()}
					>
						{submitting && <Loader2Icon className="size-4 animate-spin" />}
						{examMode ? "提交并锁定本题" : "提交答案"}
					</Button>
				</div>
			)}

			{/* 常规模式：提交后的逐题即时反馈。用左侧语义色条而非再套一层卡片，正误同时由图标和文字表达。 */}
			{showImmediateFeedback && (
				<section
					data-testid="practice-feedback"
					data-judgment={attemptJudgment ?? "none"}
					aria-live="polite"
					className={cn(
						"mt-5 border-l-2 pl-4",
						referenceDisputed
							? "border-[var(--border-strong)]"
							: attempt.correct
								? "border-[var(--semantic-mastered)]"
								: "border-[var(--semantic-stuck)]",
					)}
				>
					<div className="flex flex-wrap items-center gap-2 text-base font-semibold">
						{referenceDisputed ? (
							<>
								<AlertCircleIcon className="size-4 shrink-0 text-[var(--text-secondary)]" aria-hidden="true" />
								<span className="min-w-0 break-words text-[var(--text-secondary)]">
									{REASONING_REVIEW_JUDGMENT_LABEL.reference}
								</span>
							</>
						) : attempt.correct ? (
							<>
								<CheckCircle2Icon className="size-4 text-[var(--semantic-mastered)]" />
								<span className="text-[var(--semantic-mastered)]">
									{attempt.guessed ? "猜对了，再试一道确认一下" : conceptNeedsCheck
										? "选项正确，思路还需核对"
										: effectiveAssistance === "solution"
											? "看过解法后答对"
											: effectiveAssistance === "hint"
												? "使用提示后答对"
												: effectiveAssistance === "repeat"
													? "重做后答对"
													: "回答正确"}
								</span>
							</>
						) : (
							<>
								<XCircleIcon className="size-4 text-[var(--semantic-stuck)]" />
								<span className="text-[var(--semantic-stuck)]">这题答错了</span>
							</>
						)}
					</div>
					{referenceDisputed ? (
						<>
							<p className="mt-1 text-sm text-[var(--text-secondary)]">
								你的选择：{" "}
								<span className="font-mono font-semibold text-[var(--text-primary)]">{formatOptionLetter(attempt.choice)}</span>
								，题库答案：{" "}
								<span className="font-mono font-semibold text-[var(--text-primary)]">{formatOptionLetter(attempt.answer)}</span>
								<span className="text-[var(--text-muted)]">
									{" "}· {attemptLabel(attempt, effectiveAssistance)}
								</span>
							</p>
							<p
								data-testid="practice-feedback-disputed-note"
								className="mt-2 break-words text-xs leading-relaxed text-[var(--text-secondary)]"
							>
								{REASONING_REVIEW_REFERENCE_NOTE}
							</p>
						</>
					) : (
						<p className="mt-1 text-sm text-[var(--text-secondary)]">
							你选了{" "}
							<span className="font-mono font-semibold text-[var(--text-primary)]">{formatOptionLetter(attempt.choice)}</span>
							，正确答案是{" "}
							<span className="font-mono font-semibold text-[var(--text-primary)]">{formatOptionLetter(attempt.answer)}</span>
							<span className="text-[var(--text-muted)]">
								{" "}· {attemptLabel(attempt, effectiveAssistance)}
								{attempt.correct && effectiveAssistance !== "none" ? "（不计为独立通过）" : ""}
							</span>
						</p>
					)}

					{!referenceDisputed && attempt.error && (
						<p className="mt-3 text-base leading-relaxed text-[var(--text-primary)]" data-testid="practice-feedback-error">
							<span className="font-semibold">可能的原因：</span>
							<PlainMathText text={attempt.error} />
						</p>
					)}

					<p className="mt-2 text-base leading-relaxed text-[var(--text-primary)]" data-testid="practice-feedback-explanation">
						<span className="font-semibold">{referenceDisputed ? "题库解析：" : "解析："}</span>
						<PlainMathText text={attempt.explanation} />
					</p>

					<ReasoningReview
						attempt={attempt}
						fetchImpl={fetchImpl}
						onJudgment={handleReviewJudgment}
						onReviewed={onReviewed}
						hideReferenceSummary={referenceDisputed}
						className="mt-3"
					/>

					{canPracticeSelfCheck && (
						<div className="mt-2 min-w-0">
							{selfCheckConfirmOpen ? (
								<div
									role="group"
									aria-label="确认按自查建议练一题"
									onKeyDown={(event) => {
										if (event.key === "Escape" && !generatingVariant) {
											event.preventDefault();
											event.stopPropagation();
											handleCancelSelfCheck();
										}
									}}
									className="flex min-w-0 flex-col gap-2 border-l-2 border-[var(--border-strong)] pl-3"
								>
									<p className="min-w-0 break-words text-xs leading-relaxed text-[var(--text-secondary)]">
										当前模型将收到上面的自查建议、原题题干、课程名、目标、知识点及相关教材摘录，可能消耗额度。不会另附你的作答或整段评语。
									</p>
									<div className="flex flex-wrap items-center gap-2">
										<Button
											ref={selfCheckConfirmRef}
											type="button"
											size="sm"
											data-testid="practice-self-check-confirm"
											className="min-h-11 sm:min-h-8"
											disabled={generatingVariant}
											aria-busy={isSelfCheckGenerating || undefined}
											onClick={() => {
												pendingSelfCheckFocusRef.current = "retry";
												void onGenerateVariant?.(question, attempt.id);
											}}
										>
											{isSelfCheckGenerating ? (
												<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
											) : (
												<SparklesIcon className="size-3.5" aria-hidden="true" />
											)}
											{isSelfCheckGenerating ? "正在生成…" : "确认生成"}
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											data-testid="practice-self-check-cancel"
											className="min-h-11 text-[var(--text-secondary)] sm:min-h-8"
											disabled={generatingVariant}
											onClick={handleCancelSelfCheck}
										>
											取消
										</Button>
									</div>
								</div>
							) : (
								<Button
									ref={selfCheckTriggerRef}
									type="button"
									variant="outline"
									size="sm"
									data-testid="practice-self-check-btn"
									className="h-auto min-h-11 max-w-full py-1.5 whitespace-normal text-xs sm:min-h-8 sm:py-1"
									disabled={generatingVariant}
									onClick={() => {
										pendingSelfCheckFocusRef.current = "confirm";
										setSelfCheckConfirmAttemptId(attempt.id);
									}}
								>
									<SparklesIcon className="size-3.5" aria-hidden="true" />
									按建议练一题
								</Button>
							)}
						</div>
					)}

					{variantNotice}
					{/* 手机上主操作排在最上、占满一行；桌面端左侧次要动作、右侧继续。 */}
					<div className="mt-4 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
						<div className="flex flex-wrap items-center gap-2">
							{onGenerateVariant && !paused && (
								<Button
									type="button"
									variant="outline"
									size="sm"
									data-testid="practice-variant-btn"
									className="min-h-11 sm:min-h-9"
									disabled={generatingVariant}
									aria-busy={(generatingVariant && !selfCheckConfirmOpen) || undefined}
									onClick={() => {
										pendingSelfCheckFocusRef.current = null;
										setSelfCheckConfirmAttemptId(null);
										void onGenerateVariant(question);
									}}
								>
									{generatingVariant && !selfCheckConfirmOpen ? (
										<Loader2Icon className="size-3.5 animate-spin" />
									) : (
										<SparklesIcon className="size-3.5" />
									)}
									生成一道变式
								</Button>
							)}
							{!attempt.correct && (
								<Link
									href="/mistakes"
									className="inline-flex min-h-11 items-center px-2 text-xs font-medium text-[var(--text-secondary)] underline underline-offset-4 hover:text-[var(--text-primary)] sm:min-h-9"
								>
									去错题本重练
								</Link>
							)}
						</div>
						{onContinue && (
							<Button
								type="button"
								data-testid="practice-continue-btn"
								disabled={generatingVariant}
								className="min-h-11 w-full sm:min-h-9 sm:w-auto"
								onClick={onContinue}
							>
								{nextButtonText} <ArrowRightIcon className="size-4" />
							</Button>
						)}
					</div>
				</section>
			)}

			{/* 模拟考试模式：提交后仅提示已锁定，绝不提前泄露正误或解析 */}
			{locked && examMode && (
				<section
					data-testid="exam-locked-notice"
					aria-live="polite"
					className="mt-5 flex flex-col gap-3 rounded-lg bg-[var(--bg-elevated)] p-4 sm:flex-row sm:items-center sm:justify-between"
				>
					<div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
						<LockIcon className="size-4 shrink-0 text-[var(--text-muted)]" />
						<span>
							本题答案（<span className="font-mono font-semibold text-[var(--text-primary)]">{formatOptionLetter(attempt.choice)}</span>）已提交并锁定，交卷后统一公布正误与解析。
						</span>
					</div>
					{onContinue && (
						<Button
							type="button"
							data-testid="exam-next-btn"
							className="min-h-11 w-full sm:min-h-9 sm:w-auto"
							onClick={onContinue}
						>
							{nextButtonText} <ArrowRightIcon className="size-4" />
						</Button>
					)}
				</section>
			)}
		</article>
	);
}
