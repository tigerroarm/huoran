"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	ArrowRightIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	ChevronUpIcon,
	FileCheck2Icon,
	HistoryIcon,
	Loader2Icon,
	LockIcon,
	RefreshCwIcon,
	RotateCcwIcon,
	SparklesIcon,
	XCircleIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlainMathText } from "@/components/plain-math-text";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import type { LearningExam, PracticeQuestion } from "@/src/core";
import { cn } from "@/lib/utils";
import {
	fetchLearningExam,
	isExamChangedConflict,
	refreshLearningExam,
	saveLearningExamAnswer,
	startLearningExam,
	submitLearningExam,
} from "./review-api";
import {
	attemptLabel,
	QUESTION_SOURCE_LABEL,
	TASK_KIND_LABEL,
	buildExamQueue,
	buildRedoQueue,
	formatOptionLetter,
	formatTimestamp,
	getCourseQuestions,
	isQuestionPaused,
	resolveExamCourseId,
	resolveReviewCourseOptions,
	summarizeCompletedRecords,
	type CompletedRecord,
	type ReviewQueueItem,
	type ReviewSnapshot,
} from "./review-model";
import {
	EMPTY_EXAM_DRAFT,
	buildExamRecords,
	buildExamReviewUrl,
	countPendingExamQuestions,
	fetchLearningExamHistory,
	firstUnansweredExamIndex,
	hasMissingExamQuestions,
	mergeSavedExamAnswer,
	nextUnansweredExamIndex,
	reconcileExamDrafts,
	replaceReviewUrl,
	resolveExamActiveIndex,
	type ExamDraft,
	type ExamDraftConflict,
	type LearningExamAnswer,
	type LearningExamHistoryItem,
} from "./review-exam-model";
import { ReviewPausedNotice } from "./review-paused-notice";
import {
	REASONING_REVIEW_JUDGMENT_LABEL,
	REASONING_REVIEW_REFERENCE_NOTE,
	ReasoningReview,
	parseReasoningReview,
	type ReasoningReviewJudgment,
} from "./reasoning-review";
import { GuessCheckbox } from "./guess-checkbox";

export interface ReviewExamProps {
	snapshot: ReviewSnapshot;
	initialCourseId?: string;
	/** URL 指定的考试编号（已交卷报告或待恢复进度）；只走 exam-get，不重复开考。 */
	initialExamId?: string;
	fetchImpl?: typeof fetch;
	/** 同步地址栏与父级保留的考试定位：进行中 examId 为 null，查看报告时带 examId。 */
	onExamLocationChange?: (location: { courseId: string; examId: string | null }) => void;
	/** 回到今日复习；考试未交卷的进度保留在服务端，下次进入会恢复。 */
	onExitToReview: () => void;
	/** 切换考试课程：父级更新筛选并拉取对应课程快照。 */
	onSelectCourse: (courseId: string) => void;
	/** 快照缺题时补拉完整题库（只读）。 */
	onEnsureSnapshot?: () => Promise<ReviewSnapshot | null> | void;
	/** 交卷后进入真实错题复做。 */
	onRedoWrong: (records: CompletedRecord[]) => void;
	/** 保留空题库时按知识点生成题目的既有入口。 */
	onGenerateQuestion?: (topicId: string) => void;
	generatingQuestion?: boolean;
	generateError?: string | null;
}

type ExamPhase = "loading" | "ready" | "error";

interface ExamChangedConflict {
	source: "refresh" | "save" | "submit";
	message: string;
	reloading: boolean;
	reloadError: string | null;
}

type ExamLoadRequest =
	| { kind: "start"; courseId: string; nonce: number }
	// openReport：仅用户主动打开历次成绩/深链恢复时为 true，才会向 exam-get 带 openReport；
	// 其余内部读取（刷新、冲突检查、交卷补读）不走 restore，故不会误标记查看解析。
	| { kind: "restore"; courseId: string; examId: string; nonce: number; openReport: boolean };

const EXAM_CHANGED_FEEDBACK =
	"本场试卷已在其他窗口更新。已保留你当前未提交的选择与思路，请先重新读取最新试卷并核对。";

/**
 * 模拟考试独立旅程：试卷与进度完全来自服务端 exam-start / exam-save / exam-submit。
 * 关键约束：
 * 1. 考试中绝不调用普通 start / hint / solution / answer 接口，也不提前创建 GradedAttempt；
 * 2. 题目严格按服务端 exam.questionIds 从快照过滤并保持顺序；
 * 3. 保存只锁定本人选择与思路，交卷前不显示正误或解析；
 * 4. 所有异步响应按请求序号与试卷 epoch 校验，迟到响应不得串到新试卷或新模式。
 */
export function ReviewExam({
	snapshot,
	initialCourseId,
	initialExamId,
	fetchImpl,
	onExamLocationChange,
	onExitToReview,
	onSelectCourse,
	onEnsureSnapshot,
	onRedoWrong,
	onGenerateQuestion,
	generatingQuestion = false,
	generateError = null,
}: ReviewExamProps) {
	const rawInitialCourseId = initialCourseId?.trim() || "";
	const restoredExamId = initialExamId?.trim() || undefined;
	const [selectedCourseId, setSelectedCourseId] = useState<string>(() => {
		if (restoredExamId) return rawInitialCourseId;
		// 显式链接中的已归档/不存在课程保留为待恢复提示，不静默改选首门课。
		return resolveExamCourseId(snapshot, rawInitialCourseId) ?? rawInitialCourseId;
	});
	const [examRequest, setExamRequest] = useState<ExamLoadRequest>(() =>
		restoredExamId
			? { kind: "restore", courseId: rawInitialCourseId, examId: restoredExamId, nonce: 0, openReport: true }
			: { kind: "start", courseId: resolveExamCourseId(snapshot, rawInitialCourseId) ?? "", nonce: 0 },
	);
	const [phase, setPhase] = useState<ExamPhase>("loading");
	const [loadError, setLoadError] = useState<string | null>(null);
	const [loadErrorKind, setLoadErrorKind] = useState<"start" | "restore" | null>(null);
	const [exam, setExamState] = useState<LearningExam | null>(null);
	const [activeIndex, setActiveIndex] = useState(0);
	const [drafts, setDrafts] = useState<Record<string, ExamDraft>>({});
	const [preservedDrafts, setPreservedDrafts] = useState<Record<string, ExamDraftConflict>>({});
	const [refreshing, setRefreshing] = useState(false);
	const [refreshError, setRefreshError] = useState<string | null>(null);
	const [examConflict, setExamConflict] = useState<ExamChangedConflict | null>(null);
	const [syncedSnapshot, setSyncedSnapshot] = useState<{
		base: ReviewSnapshot;
		data: ReviewSnapshot;
	} | null>(null);
	const [savingQuestionId, setSavingQuestionId] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<{ questionId: string; message: string } | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [submitError, setSubmitError] = useState<string | null>(null);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [retaking, setRetaking] = useState(false);
	const [retakeError, setRetakeError] = useState<string | null>(null);
	const [historyOpen, setHistoryOpen] = useState(false);
	const [historyEntries, setHistoryEntries] = useState<LearningExamHistoryItem[]>([]);
	const [historyNextOffset, setHistoryNextOffset] = useState<number | null>(null);
	const [historyLoaded, setHistoryLoaded] = useState(false);
	const [historyLoading, setHistoryLoading] = useState(false);
	const [historyError, setHistoryError] = useState<string | null>(null);
	const [openingHistoryId, setOpeningHistoryId] = useState<string | null>(null);
	const [reviewJudgments, setReviewJudgments] = useState<Record<string, ReasoningReviewJudgment>>({});

	const examRef = useRef<LearningExam | null>(null);
	const examSeqRef = useRef(0);
	const epochRef = useRef(0);
	const saveSeqRef = useRef(0);
	const submitSeqRef = useRef(0);
	const refreshSeqRef = useRef(0);
	const conflictReloadSeqRef = useRef(0);
	const savingRef = useRef(false);
	const submittingRef = useRef(false);
	const refreshingRef = useRef(false);
	const conflictReloadingRef = useRef(false);
	const retakingRef = useRef(false);
	const draftsRef = useRef<Record<string, ExamDraft>>(drafts);
	draftsRef.current = drafts;
	const currentQuestionIdRef = useRef<string | undefined>(undefined);
	const selectedCourseIdRef = useRef(selectedCourseId);
	selectedCourseIdRef.current = selectedCourseId;
	const snapshotPropRef = useRef(snapshot);
	snapshotPropRef.current = snapshot;
	const historySeqRef = useRef(0);
	const historyLoadingRef = useRef(false);
	const historyLastRequestRef = useRef<{ offset: number; replace: boolean } | null>(null);
	const onExamLocationChangeRef = useRef(onExamLocationChange);
	onExamLocationChangeRef.current = onExamLocationChange;
	const onEnsureSnapshotRef = useRef(onEnsureSnapshot);
	onEnsureSnapshotRef.current = onEnsureSnapshot;
	const ensuringSnapshotPromiseRef = useRef<Promise<ReviewSnapshot | null> | null>(null);
	const ensuredSnapshotKeyRef = useRef<string | null>(null);
	const conflictReloadButtonRef = useRef<HTMLButtonElement>(null);
	const pendingConflictFocusRef = useRef(false);

	const ensureLatestSnapshot = useCallback((): Promise<ReviewSnapshot | null> => {
		const callback = onEnsureSnapshotRef.current;
		if (!callback) return Promise.resolve(null);
		if (ensuringSnapshotPromiseRef.current) return ensuringSnapshotPromiseRef.current;
		const base = snapshotPropRef.current;
		const request = Promise.resolve()
			.then(() => Promise.resolve(callback()))
			.then((fresh): ReviewSnapshot | null => {
				if (fresh && typeof fresh === "object" && Array.isArray(fresh.questions)) {
					setSyncedSnapshot({ base, data: fresh });
					return fresh;
				}
				return null;
			})
			.catch(() => null)
			.finally(() => {
				if (ensuringSnapshotPromiseRef.current === request) {
					ensuringSnapshotPromiseRef.current = null;
				}
			});
		ensuringSnapshotPromiseRef.current = request;
		return request;
	}, []);

	const enterExamChangedConflict = useCallback((source: ExamChangedConflict["source"]) => {
		setConfirmOpen(false);
		setSaveError(null);
		setSubmitError(null);
		setRefreshError(null);
		pendingConflictFocusRef.current = true;
		setExamConflict({
			source,
			message: EXAM_CHANGED_FEEDBACK,
			reloading: false,
			reloadError: null,
		});
	}, []);

	const syncExamLocation = useCallback((courseId: string, examId: string | null) => {
		const location = { courseId, examId };
		if (onExamLocationChangeRef.current) onExamLocationChangeRef.current(location);
		else replaceReviewUrl(buildExamReviewUrl(courseId, examId));
	}, []);

	const resetHistory = useCallback(() => {
		historySeqRef.current += 1;
		historyLoadingRef.current = false;
		historyLastRequestRef.current = null;
		setHistoryOpen(false);
		setHistoryEntries([]);
		setHistoryNextOffset(null);
		setHistoryLoaded(false);
		setHistoryLoading(false);
		setHistoryError(null);
		setOpeningHistoryId(null);
	}, []);

	const loadHistoryPage = useCallback(
		async (offset: number, replace: boolean) => {
			const targetCourseId = examRef.current?.courseId ?? selectedCourseIdRef.current;
			if (!targetCourseId) {
				setHistoryError("请先选择课程后再查看历次成绩。");
				historyLastRequestRef.current = null;
				return;
			}
			const seq = ++historySeqRef.current;
			historyLoadingRef.current = true;
			historyLastRequestRef.current = { offset, replace };
			setHistoryLoading(true);
			setHistoryError(null);
			try {
				const page = await fetchLearningExamHistory({
					courseId: targetCourseId,
					offset,
					fetchImpl,
				});
				if (seq !== historySeqRef.current) return;
				const currentCourseId = examRef.current?.courseId ?? selectedCourseIdRef.current;
				if (currentCourseId !== targetCourseId) return;
				setHistoryEntries((previous) => {
					if (replace) return page.exams;
					const seen = new Set(previous.map((item) => item.id));
					return [...previous, ...page.exams.filter((item) => !seen.has(item.id))];
				});
				setHistoryNextOffset(page.nextOffset);
				setHistoryLoaded(true);
			} catch (error) {
				if (seq !== historySeqRef.current) return;
				const message = error instanceof Error && error.message.trim().length > 0
					? error.message
					: "暂时无法读取历次成绩，请稍后重试。";
				setHistoryError(message);
			} finally {
				if (seq === historySeqRef.current) {
					historyLoadingRef.current = false;
					setHistoryLoading(false);
				}
			}
		},
		[fetchImpl],
	);

	const startExam = useCallback(
		async (courseId: string, mode: "load" | "retake") => {
			const seq = ++examSeqRef.current;
			epochRef.current += 1;
			saveSeqRef.current += 1;
			submitSeqRef.current += 1;
			refreshSeqRef.current += 1;
			conflictReloadSeqRef.current += 1;
			savingRef.current = false;
			submittingRef.current = false;
			refreshingRef.current = false;
			conflictReloadingRef.current = false;
			retakingRef.current = mode === "retake";
			setSavingQuestionId(null);
			setSaveError(null);
			setSubmitError(null);
			setRefreshing(false);
			setRefreshError(null);
			setExamConflict(null);
			setConfirmOpen(false);
			setDrafts({});
			setPreservedDrafts({});
			if (mode === "load") {
				setPhase("loading");
				setLoadError(null);
				setLoadErrorKind(null);
				setExamState(null);
				examRef.current = null;
				setActiveIndex(0);
				setRetaking(false);
				setRetakeError(null);
			} else {
				setRetaking(true);
				setRetakeError(null);
			}
			try {
				if (!courseId) {
					const requested = selectedCourseIdRef.current.trim();
					throw new Error(
						requested
							? "链接中的课程已归档或不存在，请选择一门仍在学习的课程后再开始模拟考试。"
							: "请选择一门课程后再开始模拟考试。",
					);
				}
				const result = await startLearningExam(courseId, fetchImpl);
				if (seq !== examSeqRef.current) return;
				let nextExam = result.exam;
				if (!nextExam || typeof nextExam.id !== "string" || !Array.isArray(nextExam.questionIds)) {
					throw new Error("未能获取模拟试卷，请稍后重试。");
				}
				nextExam = {
					...nextExam,
					courseId: nextExam.courseId || courseId,
					answers: Array.isArray(nextExam.answers) ? nextExam.answers : [],
				};
				if (nextExam.submittedAt !== undefined && !Array.isArray(nextExam.attempts)) {
					const detailed = await fetchLearningExam(nextExam.id, fetchImpl);
					if (seq !== examSeqRef.current) return;
					if (!detailed.exam || detailed.exam.id !== nextExam.id) {
						throw new Error("未能读取已交卷报告，请稍后重试。");
					}
					nextExam = {
						...nextExam,
						...detailed.exam,
						answers: Array.isArray(detailed.exam.answers) ? detailed.exam.answers : nextExam.answers,
					};
				}
				const nextCourseId = nextExam.courseId || courseId;
				examRef.current = nextExam;
				setExamState(nextExam);
				setSelectedCourseId(nextCourseId);
				setPhase("ready");
				setLoadError(null);
				setLoadErrorKind(null);
				setSaveError(null);
				setSubmitError(null);
				setConfirmOpen(false);
				setDrafts({});
				setActiveIndex(firstUnansweredExamIndex(nextExam));
				syncExamLocation(nextCourseId, nextExam.submittedAt !== undefined ? nextExam.id : null);
			} catch (error) {
				if (seq !== examSeqRef.current) return;
				const message = error instanceof Error ? error.message : "载入模拟考试失败，请重试。";
				if (mode === "retake") {
					setRetakeError(message);
				} else {
					setPhase("error");
					setLoadError(message);
					setLoadErrorKind("start");
				}
			} finally {
				if (seq === examSeqRef.current && mode === "retake") {
					retakingRef.current = false;
					setRetaking(false);
				}
			}
		},
		[fetchImpl, syncExamLocation],
	);

	const restoreExam = useCallback(
		async (examId: string, expectedCourseId?: string, openReport = false) => {
			const seq = ++examSeqRef.current;
			epochRef.current += 1;
			saveSeqRef.current += 1;
			submitSeqRef.current += 1;
			refreshSeqRef.current += 1;
			conflictReloadSeqRef.current += 1;
			savingRef.current = false;
			submittingRef.current = false;
			refreshingRef.current = false;
			conflictReloadingRef.current = false;
			retakingRef.current = false;
			setSavingQuestionId(null);
			setSaveError(null);
			setSubmitError(null);
			setRefreshing(false);
			setRefreshError(null);
			setExamConflict(null);
			setConfirmOpen(false);
			setDrafts({});
			setPreservedDrafts({});
			setPhase("loading");
			setLoadError(null);
			setLoadErrorKind(null);
			setExamState(null);
			examRef.current = null;
			setActiveIndex(0);
			setRetaking(false);
			setRetakeError(null);
			try {
				const result = await fetchLearningExam(examId, fetchImpl, { openReport });
				if (seq !== examSeqRef.current) return;
				// 未交卷即使响应误带 attempts 也只按进度恢复（下方 normalized 不取 attempts），不得展示答案解析。
				const restored = result.exam;
				if (!restored || restored.id !== examId || !Array.isArray(restored.questionIds)) {
					throw new Error("找不到这场模拟考试，链接可能已失效。");
				}
				if (expectedCourseId && restored.courseId !== expectedCourseId) {
					throw new Error("这场模拟考试不属于当前课程，请切换课程或返回本课考试。");
				}
				if (!restored.courseId) throw new Error("这场模拟考试缺少课程信息，无法打开。");
				if (restored.submittedAt !== undefined && !Array.isArray(restored.attempts)) {
					throw new Error("未能读取这场模拟考试的完整成绩单，请稍后重试。");
				}
				const normalized: LearningExam = {
					id: restored.id,
					courseId: restored.courseId,
					startedAt: restored.startedAt,
					questionIds: [...restored.questionIds],
					answers: Array.isArray(restored.answers) ? restored.answers : [],
					...(restored.submittedAt !== undefined
						? { submittedAt: restored.submittedAt, attempts: restored.attempts ?? [] }
						: {}),
				};
				examRef.current = normalized;
				setExamState(normalized);
				setSelectedCourseId(normalized.courseId);
				setPhase("ready");
				setLoadError(null);
				setLoadErrorKind(null);
				setActiveIndex(firstUnansweredExamIndex(normalized));
				syncExamLocation(
					normalized.courseId,
					normalized.submittedAt !== undefined ? normalized.id : null,
				);
			} catch (error) {
				if (seq !== examSeqRef.current) return;
				setPhase("error");
				setLoadErrorKind("restore");
				setLoadError(
					error instanceof Error && error.message.trim().length > 0
						? error.message
						: "无法打开指定考试，请稍后重试。",
				);
			} finally {
				if (seq === examSeqRef.current) setOpeningHistoryId(null);
			}
		},
		[fetchImpl, syncExamLocation],
	);

	useEffect(() => {
		if (examRequest.kind === "restore") {
			void restoreExam(examRequest.examId, examRequest.courseId || undefined, examRequest.openReport);
		} else {
			void startExam(examRequest.courseId, "load");
		}
	}, [examRequest, restoreExam, startExam]);

	useEffect(
		() => () => {
			// 卸载时作废全部在途响应，避免旧试卷或历史请求污染下一次进入。
			examSeqRef.current += 1;
			epochRef.current += 1;
			saveSeqRef.current += 1;
			submitSeqRef.current += 1;
			refreshSeqRef.current += 1;
			conflictReloadSeqRef.current += 1;
			historySeqRef.current += 1;
			historyLoadingRef.current = false;
		},
		[],
	);

	// 优先消费同一 snapshot prop 期间经 onEnsureSnapshot 取回的最新快照，父级传新 prop 时自动切换。
	const effectiveSnapshot = syncedSnapshot?.base === snapshot ? syncedSnapshot.data : snapshot;

	// 后台快照刷新（如旧复习轮的迟到响应）可能暂时变空；考试已见过的题目缓存保留，仍严格按 exam.questionIds 过滤。
	const knownQuestionsRef = useRef(new Map<string, ReviewSnapshot["questions"][number]>());
	const knownTopicsRef = useRef(new Map<string, ReviewSnapshot["topics"][number]>());
	const knownCoursesRef = useRef(new Map<string, ReviewSnapshot["courses"][number]>());
	for (const question of effectiveSnapshot.questions) knownQuestionsRef.current.set(question.id, question);
	for (const topic of effectiveSnapshot.topics) knownTopicsRef.current.set(topic.id, topic);
	for (const course of effectiveSnapshot.courses) knownCoursesRef.current.set(course.id, course);
	const stableSnapshot = useMemo<ReviewSnapshot>(
		() => ({
			...effectiveSnapshot,
			courses: [...knownCoursesRef.current.values()],
			topics: [...knownTopicsRef.current.values()],
			questions: [...knownQuestionsRef.current.values()],
		}),
		[effectiveSnapshot],
	);
	// 冻结卷仍用稳定缓存保留原题面；暂停状态和可复做范围只认当前快照里仍在的题。
	const availableSnapshot = useMemo<ReviewSnapshot>(
		() => ({ ...stableSnapshot, questions: effectiveSnapshot.questions }),
		[stableSnapshot, effectiveSnapshot.questions],
	);
	const pausedQuestionIds = useMemo(
		() => new Set(
			availableSnapshot.questions.filter((question) => isQuestionPaused(question)).map((question) => question.id),
		),
		[availableSnapshot.questions],
	);
	const courseOptions = useMemo(() => resolveReviewCourseOptions(stableSnapshot), [stableSnapshot]);
	const examCourseScopeId = exam?.courseId ?? selectedCourseId;
	const pausedOnlyCourse = useMemo(() => {
		if (!examCourseScopeId) return false;
		const topicIds = new Set(
			stableSnapshot.topics
				.filter((topic) => topic.courseId === examCourseScopeId)
				.map((topic) => topic.id),
		);
		const paused = availableSnapshot.questions.some(
			(question) => topicIds.has(question.topicId) && isQuestionPaused(question),
		);
		if (!paused) return false;
		return getCourseQuestions(availableSnapshot, examCourseScopeId).length === 0;
	}, [availableSnapshot, stableSnapshot.topics, examCourseScopeId]);

	const queue = useMemo(
		() => (exam ? buildExamQueue(stableSnapshot, exam.questionIds) : []),
		[stableSnapshot, exam],
	);
	const examSubmitted = Boolean(exam?.submittedAt);
	const records = useMemo(
		() => (exam && examSubmitted ? buildExamRecords(queue, exam.attempts) : []),
		[queue, exam, examSubmitted],
	);
	const recordsByKey = useMemo(() => {
		const map: Record<string, CompletedRecord> = {};
		for (const record of records) map[record.itemKey] = record;
		return map;
	}, [records]);
	const summary = useMemo(() => summarizeCompletedRecords(records), [records]);
	// 原始成绩仍按冻结卷 attempts 汇总；复做按钮数量只统计当前快照可用的错题。
	const redoableWrongCount = useMemo(
		() => buildRedoQueue(records, availableSnapshot).length,
		[records, availableSnapshot],
	);
	const reportPausedCount = useMemo(
		() => queue.filter((item) => item.question && pausedQuestionIds.has(item.question.id)).length,
		[queue, pausedQuestionIds],
	);
	const retakeBlocked = pausedOnlyCourse || (queue.length > 0 && reportPausedCount === queue.length);
	const answersByQuestionId = useMemo(
		() => new Map((exam?.answers ?? []).map((answer) => [answer.questionId, answer])),
		[exam],
	);
	const totalQuestions = exam?.questionIds.length ?? 0;
	const answeredCount = useMemo(
		() => (exam ? exam.questionIds.filter((id) => answersByQuestionId.has(id)).length : 0),
		[exam, answersByQuestionId],
	);
	const unansweredCount = Math.max(0, totalQuestions - answeredCount);
	const isBlankExam = Boolean(exam && !examSubmitted && answeredCount === 0);
	// 仅在未交卷且零锁定时统计本课已加载题库的新题数；存在锁定答案或已交卷一律不显示更新按钮。
	const pendingNewQuestionCount = useMemo(
		() => countPendingExamQuestions(effectiveSnapshot, exam),
		[effectiveSnapshot, exam],
	);
	const safeIndex = queue.length > 0 ? Math.min(activeIndex, queue.length - 1) : 0;
	const currentItem = queue[safeIndex];
	const currentQuestion = currentItem?.question;
	currentQuestionIdRef.current = currentQuestion?.id;
	const currentAnswer = currentQuestion ? answersByQuestionId.get(currentQuestion.id) : undefined;
	const currentDraft = currentQuestion
		? (drafts[currentQuestion.id] ?? EMPTY_EXAM_DRAFT)
		: EMPTY_EXAM_DRAFT;
	const currentPreservedDraft = currentQuestion
		? preservedDrafts[currentQuestion.id]
		: undefined;
	const otherPreservedDraftEntry = useMemo(() => {
		if (examSubmitted) return null;
		for (const [index, item] of queue.entries()) {
			const questionId = item.question?.id;
			if (!questionId || questionId === currentQuestion?.id) continue;
			if (preservedDrafts[questionId]) return { index, questionId };
		}
		return null;
	}, [examSubmitted, queue, currentQuestion?.id, preservedDrafts]);
	const submittedPreservedDrafts = useMemo(() => {
		if (!examSubmitted || !exam) return [];
		const order = new Map(exam.questionIds.map((id, index) => [id, index]));
		return Object.values(preservedDrafts).sort(
			(left, right) => (order.get(left.questionId) ?? 0) - (order.get(right.questionId) ?? 0),
		);
	}, [exam, examSubmitted, preservedDrafts]);
	const conflictReloading = Boolean(examConflict?.reloading);
	const interactionBusy = refreshing || conflictReloading;
	const selectedChoice = currentAnswer ? currentAnswer.choice : currentDraft.choice;
	const reasoningValue = currentAnswer ? (currentAnswer.reasoning ?? "") : currentDraft.reasoning;
	const saving = savingQuestionId !== null;
	const currentSaveError = currentQuestion && saveError?.questionId === currentQuestion.id
		? saveError.message
		: null;
	const continueLabel = unansweredCount > 0 ? "继续下一道未答题" : "交卷并查看解析";

	const snapshotQuestionIds = useMemo(
		() => new Set(stableSnapshot.questions.map((question) => question.id)),
		[stableSnapshot.questions],
	);
	const missingQuestions = exam ? hasMissingExamQuestions(snapshotQuestionIds, exam) : false;

	useEffect(() => {
		if (!exam || !missingQuestions) return;
		// 同卷追加新题时 questionIds 变长，按 id + 题序组合去重，确保新题面也能触发一次快照补拉。
		const ensureKey = `${exam.id}:${exam.questionIds.join(",")}`;
		if (ensuredSnapshotKeyRef.current === ensureKey) return;
		ensuredSnapshotKeyRef.current = ensureKey;
		void ensureLatestSnapshot();
	}, [exam, missingQuestions, ensureLatestSnapshot]);

	// 其它窗口新增题导致快照滞后时，仅在切回本空白卷窗口时复用既有刷新回调，不建立轮询或 SSE。
	useEffect(() => {
		if (!isBlankExam || examConflict) return;
		if (typeof window === "undefined" || typeof document === "undefined") return;
		const syncOnReturn = () => {
			if (document.visibilityState === "hidden") return;
			const currentExam = examRef.current;
			if (!currentExam || currentExam.submittedAt !== undefined || currentExam.answers.length > 0) return;
			if (
				refreshingRef.current
				|| savingRef.current
				|| submittingRef.current
				|| conflictReloadingRef.current
			) {
				return;
			}
			void ensureLatestSnapshot();
		};
		const onVisibilityChange = () => {
			if (document.visibilityState === "visible") syncOnReturn();
		};
		window.addEventListener("focus", syncOnReturn);
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			window.removeEventListener("focus", syncOnReturn);
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
	}, [isBlankExam, examConflict, ensureLatestSnapshot]);

	// 409 冲突或重取失败时把键盘焦点移到「重新读取最新试卷」按钮，便于直接按回车恢复。
	useEffect(() => {
		if (!pendingConflictFocusRef.current || !examConflict) return;
		pendingConflictFocusRef.current = false;
		conflictReloadButtonRef.current?.focus();
	}, [examConflict]);

	const examCourse = exam ? stableSnapshot.courses.find((course) => course.id === exam.courseId) : undefined;
	const selectedCourseOption = courseOptions.find((course) => course.id === selectedCourseId);
	const queueCourseTitle = queue.find((item) => item.courseTitle)?.courseTitle;
	const displayCourseTitle = exam
		? (examCourse?.title
			?? courseOptions.find((course) => course.id === exam.courseId)?.title
			?? queueCourseTitle
			?? "当前课程")
		: (selectedCourseOption?.title
			?? stableSnapshot.courses.find((course) => course.id === selectedCourseId)?.title
			?? (selectedCourseId ? "已归档或不存在" : "当前课程"));
	const courseSelectValue = exam?.courseId ?? selectedCourseId;
	const courseInList = courseOptions.some((course) => course.id === courseSelectValue);
	const currentCourseTopics = exam
		? stableSnapshot.topics.filter((topic) => topic.courseId === exam.courseId)
		: [];

	const updateDraft = (questionId: string, patch: Partial<ExamDraft>) => {
		setDrafts((previous) => ({
			...previous,
			[questionId]: { ...(previous[questionId] ?? EMPTY_EXAM_DRAFT), ...patch },
		}));
	};

	const dismissPreservedDraft = (questionId: string) => {
		setPreservedDrafts((previous) => {
			if (!(questionId in previous)) return previous;
			const next = { ...previous };
			delete next[questionId];
			return next;
		});
	};

	const handleSelectOption = (index: number) => {
		if (!currentQuestion || currentAnswer || saving || submitting || refreshing || examConflict?.reloading) return;
		updateDraft(currentQuestion.id, { choice: index });
	};

	const handleChangeReasoning = (value: string) => {
		if (!currentQuestion || currentAnswer || saving || submitting || refreshing || examConflict?.reloading) return;
		updateDraft(currentQuestion.id, { reasoning: value });
	};

	const handleChangeGuess = (guessed: boolean) => {
		if (!currentQuestion || currentAnswer || saving || submitting || refreshing || examConflict?.reloading) return;
		updateDraft(currentQuestion.id, { guessed });
	};

	const handleRefreshExam = async () => {
		const activeExam = examRef.current;
		if (!activeExam || activeExam.submittedAt !== undefined || activeExam.answers.length > 0) return;
		if (examConflict || refreshingRef.current || savingRef.current || submittingRef.current || conflictReloadingRef.current) return;
		const epoch = epochRef.current;
		const seq = ++refreshSeqRef.current;
		refreshingRef.current = true;
		setRefreshing(true);
		setRefreshError(null);
		try {
			const result = await refreshLearningExam(activeExam.id, fetchImpl);
			if (epoch !== epochRef.current || seq !== refreshSeqRef.current) return;
			const latestExam = examRef.current;
			if (!latestExam || latestExam.id !== activeExam.id) return;
			const updated = result.exam;
			if (!updated || updated.id !== activeExam.id || !Array.isArray(updated.questionIds)) {
				throw new Error("未能获取更新后的模拟试卷，请稍后重试。");
			}
			const refreshedExam: LearningExam = {
				...latestExam,
				...updated,
				id: latestExam.id,
				courseId: updated.courseId || latestExam.courseId,
				questionIds: [...updated.questionIds],
				answers: Array.isArray(updated.answers) ? updated.answers : latestExam.answers,
			};
			// 更新空白卷只追加新题，绝不清空本地已输入的草稿，也绝不代替学生提交。
			examRef.current = refreshedExam;
			setExamState(refreshedExam);
			setRefreshError(null);
			setActiveIndex(resolveExamActiveIndex(refreshedExam, currentQuestionIdRef.current));
			if (hasMissingExamQuestions(new Set(knownQuestionsRef.current.keys()), refreshedExam)) {
				void ensureLatestSnapshot();
			}
		} catch (error) {
			if (epoch !== epochRef.current || seq !== refreshSeqRef.current) return;
			if (examRef.current?.id !== activeExam.id) return;
			if (isExamChangedConflict(error)) {
				enterExamChangedConflict("refresh");
				return;
			}
			const message = error instanceof Error && error.message.trim().length > 0
				? error.message
				: "更新空白卷失败，已保留当前输入，请重试。";
			setRefreshError(message);
		} finally {
			if (epoch === epochRef.current && seq === refreshSeqRef.current) {
				refreshingRef.current = false;
				setRefreshing(false);
			}
		}
	};

	const handleReloadChangedExam = async () => {
		const activeExam = examRef.current;
		if (!activeExam || conflictReloadingRef.current) return;
		const epoch = epochRef.current;
		const seq = ++conflictReloadSeqRef.current;
		conflictReloadingRef.current = true;
		setExamConflict((previous) =>
			previous ? { ...previous, reloading: true, reloadError: null } : previous,
		);
		try {
			const [result] = await Promise.all([
				fetchLearningExam(activeExam.id, fetchImpl),
				ensureLatestSnapshot(),
			]);
			if (epoch !== epochRef.current || seq !== conflictReloadSeqRef.current) return;
			if (examRef.current?.id !== activeExam.id) return;
			const fetched = result.exam;
			if (!fetched || fetched.id !== activeExam.id || !Array.isArray(fetched.questionIds)) {
				throw new Error("未能读取最新试卷，请稍后重试。");
			}
			if (fetched.submittedAt !== undefined && !Array.isArray(fetched.attempts)) {
				throw new Error("未能读取本场最新成绩单，请稍后重试。");
			}
			const latestExam: LearningExam = {
				id: fetched.id,
				courseId: fetched.courseId || activeExam.courseId,
				startedAt: fetched.startedAt ?? activeExam.startedAt,
				questionIds: [...fetched.questionIds],
				answers: Array.isArray(fetched.answers) ? fetched.answers : [],
				...(fetched.submittedAt !== undefined
					? { submittedAt: fetched.submittedAt, attempts: fetched.attempts ?? [] }
					: {}),
			};
			// 重取最新试卷后分类保留草稿：仍可编辑的题原样保留，已在别处锁定/交卷且有差异的题保留原思路供核对。
			const { editableDrafts, conflicts } = reconcileExamDrafts(draftsRef.current, latestExam);
			examRef.current = latestExam;
			setExamState(latestExam);
			setDrafts(editableDrafts);
			setPreservedDrafts((previous) => ({ ...previous, ...conflicts }));
			setExamConflict(null);
			setSaveError(null);
			setSubmitError(null);
			setRefreshError(null);
			setConfirmOpen(false);
			if (latestExam.submittedAt !== undefined) {
				resetHistory();
				syncExamLocation(latestExam.courseId, latestExam.id);
			} else {
				setActiveIndex(resolveExamActiveIndex(latestExam, currentQuestionIdRef.current));
			}
		} catch (error) {
			if (epoch !== epochRef.current || seq !== conflictReloadSeqRef.current) return;
			if (examRef.current?.id !== activeExam.id) return;
			const message = error instanceof Error && error.message.trim().length > 0
				? error.message
				: "暂时无法读取最新试卷，请稍后重试。";
			pendingConflictFocusRef.current = true;
			setExamConflict((previous) =>
				previous
					? { ...previous, reloading: false, reloadError: `重新读取失败：${message}` }
					: {
						source: "save",
						message: EXAM_CHANGED_FEEDBACK,
						reloading: false,
						reloadError: `重新读取失败：${message}`,
					},
			);
		} finally {
			if (epoch === epochRef.current && seq === conflictReloadSeqRef.current) {
				conflictReloadingRef.current = false;
			}
		}
	};

	const handleSave = async () => {
		const activeExam = examRef.current;
		const question = currentQuestion;
		if (!activeExam || activeExam.submittedAt !== undefined || !question) return;
		if (
			savingRef.current
			|| submittingRef.current
			|| refreshingRef.current
			|| conflictReloadingRef.current
			|| examConflict
			|| selectedChoice === null
		) {
			return;
		}
		const savedChoice = selectedChoice;
		const trimmedReasoning = reasoningValue.trim();
		const savedAnswer: LearningExamAnswer = {
			questionId: question.id,
			choice: savedChoice,
			...(trimmedReasoning ? { reasoning: trimmedReasoning } : {}),
			...(currentDraft.guessed && { guessed: true }),
		};
		const epoch = epochRef.current;
		const seq = ++saveSeqRef.current;
		savingRef.current = true;
		setSavingQuestionId(question.id);
		setSaveError((previous) => (previous?.questionId === question.id ? null : previous));
		try {
			const result = await saveLearningExamAnswer(
				{
					examId: activeExam.id,
					...savedAnswer,
					expectedQuestionCount: activeExam.questionIds.length,
				},
				fetchImpl,
			);
			if (epoch !== epochRef.current || seq !== saveSeqRef.current) return;
			const latestExam = examRef.current;
			if (!latestExam || latestExam.id !== activeExam.id) return;
			const nextExam = mergeSavedExamAnswer(latestExam, result.exam, savedAnswer);
			examRef.current = nextExam;
			setExamState(nextExam);
			setDrafts((previous) => {
				if (!(question.id in previous)) return previous;
				const next = { ...previous };
				delete next[question.id];
				return next;
			});
			dismissPreservedDraft(question.id);
			setRefreshError(null);
			setSaveError((previous) => (previous?.questionId === question.id ? null : previous));
		} catch (error) {
			if (epoch !== epochRef.current || seq !== saveSeqRef.current) return;
			if (examRef.current?.id !== activeExam.id) return;
			if (isExamChangedConflict(error)) {
				enterExamChangedConflict("save");
				return;
			}
			setSaveError({
				questionId: question.id,
				message: error instanceof Error ? error.message : "保存本题失败，已保留你的选择，请重试。",
			});
		} finally {
			if (epoch === epochRef.current && seq === saveSeqRef.current) {
				savingRef.current = false;
				setSavingQuestionId(null);
			}
		}
	};

	const submitExam = async () => {
		const activeExam = examRef.current;
		if (!activeExam || activeExam.submittedAt !== undefined) return;
		if (
			submittingRef.current
			|| savingRef.current
			|| refreshingRef.current
			|| conflictReloadingRef.current
			|| examConflict
		) {
			return;
		}
		const answeredNow = activeExam.questionIds.filter((id) =>
			activeExam.answers.some((answer) => answer.questionId === id),
		).length;
		if (answeredNow === 0) return;
		const epoch = epochRef.current;
		const seq = ++submitSeqRef.current;
		submittingRef.current = true;
		setSubmitting(true);
		setSubmitError(null);
		try {
			const result = await submitLearningExam(activeExam.id, fetchImpl, {
				expectedQuestionCount: activeExam.questionIds.length,
			});
			if (epoch !== epochRef.current || seq !== submitSeqRef.current) return;
			if (examRef.current?.id !== activeExam.id) return;
			let submittedExam = result.exam && result.exam.id === activeExam.id ? result.exam : undefined;
			if (!submittedExam || !Array.isArray(submittedExam.attempts)) {
				const detailed = await fetchLearningExam(activeExam.id, fetchImpl);
				if (epoch !== epochRef.current || seq !== submitSeqRef.current) return;
				if (examRef.current?.id !== activeExam.id) return;
				if (detailed.exam && detailed.exam.id === activeExam.id) {
					submittedExam = submittedExam
						? {
							...submittedExam,
							...detailed.exam,
							attempts: Array.isArray(detailed.exam.attempts)
								? detailed.exam.attempts
								: submittedExam.attempts,
						}
						: detailed.exam;
				}
				if (!submittedExam || !Array.isArray(submittedExam.attempts)) {
					throw new Error("未能读取本场成绩单，请重试。");
				}
			}
			const reportExam: LearningExam = {
				...activeExam,
				...submittedExam,
				id: activeExam.id,
				courseId: submittedExam.courseId || activeExam.courseId,
				questionIds: Array.isArray(submittedExam.questionIds) && submittedExam.questionIds.length > 0
					? submittedExam.questionIds
					: activeExam.questionIds,
				answers: Array.isArray(submittedExam.answers) ? submittedExam.answers : activeExam.answers,
				submittedAt: submittedExam.submittedAt ?? Date.now(),
				attempts: submittedExam.attempts,
			};
			examRef.current = reportExam;
			setExamState(reportExam);
			setConfirmOpen(false);
			setSaveError(null);
			setRefreshError(null);
			setDrafts({});
			setPreservedDrafts({});
			resetHistory();
			syncExamLocation(reportExam.courseId, reportExam.id);
		} catch (error) {
			if (epoch !== epochRef.current || seq !== submitSeqRef.current) return;
			if (examRef.current?.id !== activeExam.id) return;
			if (isExamChangedConflict(error)) {
				enterExamChangedConflict("submit");
				return;
			}
			setSubmitError(error instanceof Error ? error.message : "交卷失败，已保留你的答案，请重试。");
		} finally {
			if (epoch === epochRef.current && seq === submitSeqRef.current) {
				submittingRef.current = false;
				setSubmitting(false);
			}
		}
	};

	const handleFinishClick = () => {
		const activeExam = examRef.current;
		if (!activeExam || activeExam.submittedAt !== undefined || submittingRef.current) return;
		if (answeredCount === 0) return;
		if (unansweredCount > 0) {
			setConfirmOpen(true);
			return;
		}
		setConfirmOpen(false);
		void submitExam();
	};

	const handleContinue = () => {
		const activeExam = examRef.current;
		if (!activeExam || activeExam.submittedAt !== undefined || submittingRef.current) return;
		const answeredIds = new Set(activeExam.answers.map((answer) => answer.questionId));
		const nextIndex = nextUnansweredExamIndex(queue, answeredIds, safeIndex);
		if (nextIndex >= 0) {
			setActiveIndex(nextIndex);
			setConfirmOpen(false);
			return;
		}
		setConfirmOpen(false);
		void submitExam();
	};

	useEffect(() => {
		if (!confirmOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || submitting) return;
			event.stopPropagation();
			setConfirmOpen(false);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirmOpen, submitting]);

	const handleRetake = () => {
		const activeExam = examRef.current;
		if (!activeExam || retakingRef.current || retakeBlocked) return;
		void startExam(activeExam.courseId, "retake");
	};

	const handleRedoWrong = () => {
		if (redoableWrongCount === 0) return;
		const wrongRecords = records.filter((record) => !record.attempt.correct);
		if (wrongRecords.length === 0) return;
		onRedoWrong(wrongRecords);
	};

	const handleReviewJudgment = useCallback((attemptId: string, judgment: ReasoningReviewJudgment) => {
		setReviewJudgments((previous) =>
			previous[attemptId] === judgment ? previous : { ...previous, [attemptId]: judgment },
		);
	}, []);

	const handleChangeCourse = (nextCourseId: string) => {
		if (!nextCourseId) return;
		if (nextCourseId === (exam?.courseId ?? selectedCourseId)) return;
		resetHistory();
		setSelectedCourseId(nextCourseId);
		syncExamLocation(nextCourseId, null);
		onSelectCourse(nextCourseId);
		setExamRequest((previous) => ({ kind: "start", courseId: nextCourseId, nonce: previous.nonce + 1 }));
	};

	const handleRetryLoad = () => {
		setOpeningHistoryId(null);
		setExamRequest((previous) => ({
			...previous,
			courseId: previous.courseId || selectedCourseIdRef.current,
			nonce: previous.nonce + 1,
		}));
	};

	const handleReturnToCurrentExam = () => {
		const fallbackCourseId = resolveExamCourseId(stableSnapshot, selectedCourseIdRef.current);
		setOpeningHistoryId(null);
		if (!fallbackCourseId) {
			// 陈旧课程链接不能借用「返回本课考试」暗中进入另一门课的考试。
			setPhase("error");
			setLoadErrorKind("restore");
			setLoadError("链接中的课程已归档或不存在，请选择一门仍在学习的课程后再开始模拟考试。");
			return;
		}
		setLoadError(null);
		setLoadErrorKind(null);
		syncExamLocation(fallbackCourseId, null);
		setExamRequest((previous) => ({
			kind: "start",
			courseId: fallbackCourseId,
			nonce: previous.nonce + 1,
		}));
	};

	const handleToggleHistory = () => {
		if (historyOpen) {
			setHistoryOpen(false);
			return;
		}
		setHistoryOpen(true);
		if (!historyLoaded && !historyLoadingRef.current) void loadHistoryPage(0, true);
	};

	const handleRetryHistory = () => {
		const last = historyLastRequestRef.current;
		void loadHistoryPage(last?.offset ?? 0, last?.replace ?? true);
	};

	const handleLoadMoreHistory = () => {
		if (historyNextOffset === null || historyLoadingRef.current) return;
		void loadHistoryPage(historyNextOffset, false);
	};

	const handleOpenHistoryEntry = (entry: LearningExamHistoryItem) => {
		if (entry.courseId !== (exam?.courseId ?? selectedCourseId)) {
			setHistoryError("这条成绩记录不属于当前课程，请重新打开历次成绩。");
			return;
		}
		setOpeningHistoryId(entry.id);
		syncExamLocation(entry.courseId, entry.id);
		setExamRequest((previous) => ({
			kind: "restore",
			courseId: entry.courseId,
			examId: entry.id,
			nonce: previous.nonce + 1,
			openReport: true,
		}));
	};

	const ensureSnapshot = () => {
		void ensureLatestSnapshot();
	};

	return (
		<div className="mt-6 space-y-4">
			{/* 顶部控制条：模式切换、考试范围与课程选择；考试期间不显示会泄露对错的动态统计。 */}
			<section
				aria-label="复习筛选与控制"
				className="flex flex-col gap-3 border-b border-[var(--border-hairline)] pb-4"
			>
				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					<div className="flex flex-wrap items-center gap-2" role="group" aria-label="复习模式">
						<Button
							type="button"
							size="sm"
							variant="outline"
							data-testid="mode-review-btn"
							className="min-h-11 sm:min-h-9"
							onClick={onExitToReview}
						>
							今日复习
						</Button>
						<Button
							type="button"
							size="sm"
							variant="default"
							data-testid="mode-exam-btn"
							className="min-h-11 sm:min-h-9"
							disabled={courseOptions.length === 0}
							onClick={() => undefined}
						>
							<FileCheck2Icon className="size-3.5" /> 本课模拟考试
						</Button>
					</div>
					<Button
						type="button"
						size="sm"
						variant="outline"
						data-testid="exam-history-toggle"
						aria-expanded={historyOpen}
						aria-controls="exam-history-panel"
						className="min-h-11 sm:min-h-9"
						onClick={handleToggleHistory}
					>
						<HistoryIcon className="size-3.5" /> 历次成绩
						{historyOpen ? (
							<ChevronUpIcon className="size-3.5 text-[var(--text-muted)]" />
						) : (
							<ChevronDownIcon className="size-3.5 text-[var(--text-muted)]" />
						)}
					</Button>
				</div>

				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					<p
						className="lh-tabular min-w-0 max-w-full break-words text-xs text-[var(--text-secondary)]"
						data-testid="exam-scope-banner"
					>
						<strong className="font-semibold text-[var(--text-primary)]">
							{displayCourseTitle}
						</strong>{" "}
						· 模拟考试 {totalQuestions} 道题 · 已答 {answeredCount}/{totalQuestions}
					</p>
					<div className="flex min-w-0 max-w-full items-center gap-2">
						<label htmlFor="review-course-filter" className="shrink-0 text-xs font-medium text-[var(--text-secondary)]">
							考试课程
						</label>
						<select
							id="review-course-filter"
							data-testid="review-course-select"
							value={courseSelectValue}
							onChange={(event) => handleChangeCourse(event.target.value)}
							className="min-h-11 min-w-0 max-w-full truncate rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-sm text-[var(--text-primary)] outline-none focus-visible:border-[var(--accent-primary)] sm:min-h-9"
						>
							{courseSelectValue && !courseInList && (
								<option value={courseSelectValue} disabled>
									{displayCourseTitle}
								</option>
							)}
							{courseOptions.map((course) => (
								<option key={course.id} value={course.id}>
									{course.title}
								</option>
							))}
						</select>
					</div>
				</div>
			</section>

			{historyOpen && (
				<section
					id="exam-history-panel"
					data-testid="exam-history-panel"
					aria-label="历次模拟考试成绩"
					className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4"
				>
					<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
						<p className="text-xs font-medium text-[var(--text-secondary)]">
							{displayCourseTitle} · 历次成绩
						</p>
						<span className="text-xs text-[var(--text-muted)]">仅显示已交卷记录</span>
					</div>

					{historyLoading && historyEntries.length === 0 ? (
						<div
							role="status"
							data-testid="exam-history-loading"
							className="flex items-center gap-2 py-3 text-xs text-[var(--text-secondary)]"
						>
							<Loader2Icon className="size-3.5 animate-spin text-[var(--text-muted)]" />
							正在读取历次成绩…
						</div>
					) : null}

					{historyError && (
						<div
							role="alert"
							data-testid="exam-history-error"
							className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3 py-2 text-xs text-[var(--semantic-stuck)]"
						>
							<span>{historyError}</span>
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="exam-history-retry-btn"
								className="min-h-11 sm:min-h-8"
								disabled={historyLoading}
								onClick={handleRetryHistory}
							>
								<RefreshCwIcon className="size-3.5" /> 重试
							</Button>
						</div>
					)}

					{historyLoaded && !historyLoading && historyEntries.length === 0 && !historyError && (
						<p data-testid="exam-history-empty" className="py-3 text-xs text-[var(--text-muted)]">
							本课还没有已交卷的模拟考试成绩。
						</p>
					)}

					{historyEntries.length > 0 && (
						<ol
							data-testid="exam-history-list"
							className="mt-2 max-h-72 divide-y divide-[var(--border-hairline)] overflow-y-auto"
						>
							{historyEntries.map((entry) => {
								const current = examSubmitted && exam?.id === entry.id;
								const accuracy = entry.answered > 0
									? Math.round((entry.correct / entry.answered) * 100)
									: 0;
								const opening = openingHistoryId === entry.id;
								return (
									<li key={entry.id}>
										<button
											type="button"
											data-testid={`exam-history-item-${entry.id}`}
											aria-current={current ? "true" : undefined}
											disabled={opening}
											onClick={() => handleOpenHistoryEntry(entry)}
											className={cn(
												"flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md px-2 py-2 text-left transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-60",
												current && "bg-[var(--bg-elevated)]",
											)}
										>
											<span className="flex min-w-0 items-center gap-2 text-sm font-medium text-[var(--text-primary)]">
												{opening && <Loader2Icon className="size-3.5 shrink-0 animate-spin text-[var(--text-muted)]" />}
												<span className="lh-tabular">{formatTimestamp(entry.submittedAt)}</span>
												{current && <StatusBadge text="当前" color="var(--accent-primary)" />}
											</span>
											<span className="lh-tabular font-mono text-xs text-[var(--text-secondary)]">
												已答 {entry.answered}/{entry.total} · 答对 {entry.correct} · 正确率 {accuracy}%
											</span>
										</button>
									</li>
								);
							})}
						</ol>
					)}

					{historyEntries.length > 0 && historyNextOffset !== null && (
						<div className="mt-3 flex justify-center">
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="exam-history-more-btn"
								className="min-h-11 sm:min-h-9"
								disabled={historyLoading}
								onClick={handleLoadMoreHistory}
							>
								{historyLoading && <Loader2Icon className="size-3.5 animate-spin" />}
								{historyLoading ? "正在加载…" : "加载更多成绩"}
							</Button>
						</div>
					)}
				</section>
			)}

			{generateError && (
				<div
					role="alert"
					data-testid="review-generate-error"
					className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					<span>{generateError}</span>
					<Link
						href="/settings"
						className="text-xs font-medium underline underline-offset-4 hover:opacity-80"
					>
						检查模型配置
					</Link>
				</div>
			)}

			{/* 主体双栏：专注作答/成绩单 + 考试题目队列 */}
			<div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
				<section className="min-w-0 space-y-4 lg:col-start-2 lg:row-start-1">
					{examConflict && (
						<div
							role="alert"
							data-testid="exam-conflict-notice"
							className="flex flex-col gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] p-4 text-sm text-[var(--semantic-stuck)] sm:flex-row sm:items-center sm:justify-between"
						>
							<div className="flex min-w-0 items-start gap-2">
								<AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
								<div className="min-w-0 space-y-1">
									<p className="text-sm font-medium text-[var(--text-primary)]">试卷已在其他窗口更新</p>
									<p className="text-xs leading-relaxed text-[var(--text-secondary)]">{examConflict.message}</p>
									{examConflict.reloadError && (
										<p
											role="alert"
											data-testid="exam-conflict-error"
											className="text-xs leading-relaxed text-[var(--semantic-stuck)]"
										>
											{examConflict.reloadError}
										</p>
									)}
								</div>
							</div>
							<Button
								ref={conflictReloadButtonRef}
								type="button"
								data-testid="exam-conflict-reload-btn"
								className="min-h-11 shrink-0 sm:min-h-9"
								disabled={conflictReloading}
								onClick={() => void handleReloadChangedExam()}
							>
								{conflictReloading ? (
									<Loader2Icon className="size-4 animate-spin" />
								) : (
									<RefreshCwIcon className="size-4" />
								)}
								{conflictReloading ? "正在读取…" : "重新读取最新试卷"}
							</Button>
						</div>
					)}

					{exam && !examSubmitted && isBlankExam && pendingNewQuestionCount > 0 && !examConflict && (
						<div
							role="status"
							data-testid="exam-refresh-notice"
							className="flex flex-col gap-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 sm:flex-row sm:items-center sm:justify-between"
						>
							<div className="min-w-0 space-y-1">
								<p className="lh-tabular text-sm font-medium text-[var(--text-primary)]">
									题库新增 {pendingNewQuestionCount} 道题，当前空白卷尚未包含
								</p>
								<p className="text-xs leading-relaxed text-[var(--text-secondary)]">
									更新只追加新题，已填写的选择与思路都会保留，也不会自动交卷。
								</p>
							</div>
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="exam-refresh-btn"
								className="min-h-11 shrink-0 sm:min-h-9"
								disabled={interactionBusy || saving || submitting}
								onClick={() => void handleRefreshExam()}
							>
								{refreshing ? (
									<Loader2Icon className="size-3.5 animate-spin" />
								) : (
									<RefreshCwIcon className="size-3.5" />
								)}
								{refreshing ? "正在更新…" : "更新空白卷"}
							</Button>
						</div>
					)}

					{refreshError && !examConflict && (
						<p
							role="alert"
							data-testid="exam-refresh-error"
							className="rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
						>
							{refreshError}
						</p>
					)}

					{!examSubmitted && otherPreservedDraftEntry && !examConflict && (
						<div
							role="status"
							data-testid="exam-preserved-draft-hint"
							className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-3 text-xs text-[var(--text-secondary)]"
						>
							<span>还有已锁定的题目保留了你在本窗口未提交的原作答，可逐题查看核对。</span>
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="exam-preserved-draft-jump-btn"
								className="min-h-11 shrink-0 sm:min-h-9"
								onClick={() => setActiveIndex(otherPreservedDraftEntry.index)}
							>
								查看第 {otherPreservedDraftEntry.index + 1} 题
							</Button>
						</div>
					)}

					{examSubmitted && exam && submittedPreservedDrafts.length > 0 && (
						<section
							data-testid="exam-preserved-drafts"
							className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-4"
						>
							<p className="text-sm font-medium text-[var(--text-primary)]">你在本窗口未提交的原作答</p>
							<p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
								本场考试已在其他窗口交卷；以下内容保留供你对照成绩单核对，不会改写服务端成绩。
							</p>
							<ul className="mt-3 space-y-3">
								{submittedPreservedDrafts.map((entry) => {
									const question = knownQuestionsRef.current.get(entry.questionId);
									const questionIndex = exam.questionIds.indexOf(entry.questionId);
									return (
										<li
											key={entry.questionId}
											data-testid={`exam-preserved-draft-${entry.questionId}`}
											className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3"
										>
											<div className="flex flex-wrap items-start justify-between gap-2">
												<p className="min-w-0 break-words text-xs font-medium text-[var(--text-secondary)]">
													第 {questionIndex >= 0 ? questionIndex + 1 : "?"} 题
													{question?.prompt && (
														<>
															{" · "}
															<PlainMathText text={question.prompt} />
														</>
													)}
												</p>
												<Button
													type="button"
													variant="ghost"
													size="sm"
													data-testid={`exam-preserved-draft-dismiss-${entry.questionId}`}
													className="min-h-11 shrink-0 text-[var(--text-secondary)] sm:min-h-9"
													onClick={() => dismissPreservedDraft(entry.questionId)}
												>
													已核对，关闭
												</Button>
											</div>
											<ExamPreservedDraftContent draft={entry.draft} question={question} />
										</li>
									);
								})}
							</ul>
						</section>
					)}

					{phase === "loading" && !exam ? (
						<div
							className="flex items-center gap-2 py-10 text-sm text-[var(--text-secondary)]"
							role="status"
							data-testid="exam-start-loading"
						>
							<Loader2Icon className="size-4 animate-spin text-[var(--text-muted)]" />
							<p>正在准备本课模拟考试…</p>
						</div>
					) : phase === "error" && !exam ? (
						<div role="alert" data-testid="exam-load-error" className="max-w-xl py-6">
							<h2 className="flex items-center gap-2 text-lg font-semibold text-[var(--text-primary)]">
								<AlertCircleIcon className="size-5 text-[var(--semantic-stuck)]" />
								{loadErrorKind === "restore" ? "无法打开指定考试" : "无法载入模拟考试"}
							</h2>
							<p className="mt-2 text-sm text-[var(--text-secondary)]">{loadError}</p>
							{loadErrorKind === "start" && pausedOnlyCourse && (
								<ReviewPausedNotice
									testId="exam-paused-notice"
									courseLinkTestId="exam-paused-course-link"
									courseId={examCourseScopeId}
									title="本课题目均已暂停"
									className="mt-4"
								>
									暂停题不进入新试卷；回课程恢复后再重新开考，历次成绩仍可在上方查看。
								</ReviewPausedNotice>
							)}
							<div className="mt-4 flex flex-wrap items-center gap-2">
								<Button
									type="button"
									data-testid="exam-retry-btn"
									className="min-h-11 sm:min-h-9"
									onClick={handleRetryLoad}
								>
									<RefreshCwIcon className="size-4" /> 重新加载
								</Button>
								{loadErrorKind === "restore" && (
									<Button
										type="button"
										variant="outline"
										data-testid="exam-return-current-btn"
										className="min-h-11 sm:min-h-9"
										onClick={handleReturnToCurrentExam}
									>
										返回本课考试
									</Button>
								)}
							</div>
						</div>
					) : examSubmitted && exam ? (
						<ExamReportPanel
							courseTitle={displayCourseTitle}
							queue={queue}
							recordsByKey={recordsByKey}
							summary={summary}
							unansweredCount={Math.max(0, totalQuestions - summary.total)}
							pausedQuestionIds={pausedQuestionIds}
							redoableWrongCount={redoableWrongCount}
							retakeBlocked={retakeBlocked}
							onRedoWrong={handleRedoWrong}
							onRetake={handleRetake}
							retaking={retaking}
							retakeError={retakeError}
							fetchImpl={fetchImpl}
							reviewJudgments={reviewJudgments}
							onReviewJudgment={handleReviewJudgment}
						/>
					) : currentQuestion && currentItem ? (
						<ExamQuestionCard
							question={currentQuestion}
							topicTitle={currentItem.topicTitle}
							courseTitle={currentItem.courseTitle}
							stageLabel={currentItem.stageLabel}
							taskLabel={TASK_KIND_LABEL[currentItem.kind]}
							reason={currentItem.reason}
							selectedChoice={selectedChoice}
							reasoning={reasoningValue}
							guessed={!!currentDraft.guessed}
							onChangeGuess={handleChangeGuess}
							saving={saving}
							errorMessage={currentSaveError}
							lockedAnswer={currentAnswer}
							continueLabel={continueLabel}
							submitting={submitting}
							interactionBusy={interactionBusy}
							saveBlocked={Boolean(examConflict)}
							preservedDraft={currentPreservedDraft}
							onDismissPreservedDraft={() => dismissPreservedDraft(currentQuestion.id)}
							onSelectOption={handleSelectOption}
							onChangeReasoning={handleChangeReasoning}
							onSave={() => void handleSave()}
							onContinue={handleContinue}
						/>
					) : exam && exam.questionIds.length > 0 ? (
						<div data-testid="exam-missing-questions" className="max-w-xl py-6">
							<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
								考试题目暂未载入
							</h2>
							<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
								试卷共有 {exam.questionIds.length} 道题，当前题库快照缺少对应题目。
							</p>
							<Button
								type="button"
								variant="outline"
								className="mt-4 min-h-11 sm:min-h-9"
								onClick={ensureSnapshot}
							>
								<RefreshCwIcon className="size-4" /> 重新读取题库
							</Button>
						</div>
					) : pausedOnlyCourse ? (
						<ReviewPausedNotice
							testId="exam-paused-notice"
							courseLinkTestId="exam-paused-course-link"
							courseId={examCourseScopeId}
							title="本课题目已全部暂停"
						>
							暂停题不进入新试卷，也不会被当成没题去生成新题；回课程恢复后再重新开考，历次成绩仍可在上方查看。
						</ReviewPausedNotice>
					) : (
						<div
							data-testid="review-queue-empty"
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
						>
							<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
								当前课程没有可考题目
							</h2>
							<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
								先为知识点生成题目，或换一门有题库的课程。
							</p>
							{onGenerateQuestion && currentCourseTopics.length > 0 && (
								<div className="mt-5 space-y-2 border-t border-[var(--border-hairline)] pt-4">
									<p className="text-xs font-medium text-[var(--text-muted)]">挑一个知识点出题练习</p>
									<div className="flex flex-wrap gap-2">
										{currentCourseTopics.slice(0, 6).map((topic) => (
											<Button
												key={topic.id}
												type="button"
												variant="outline"
												size="sm"
												data-testid={`generate-topic-${topic.id}`}
												className="min-h-11 sm:min-h-9"
												disabled={generatingQuestion}
												onClick={() => onGenerateQuestion(topic.id)}
											>
												<SparklesIcon className="size-3.5" /> {topic.title}
											</Button>
										))}
									</div>
								</div>
							)}
							<div className="mt-5 flex flex-wrap gap-3">
								<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
									<Link href="/mistakes">查看错题本</Link>
								</Button>
								<Button asChild variant="ghost" className="min-h-11 sm:min-h-9">
									<Link href="/courses">管理课程</Link>
								</Button>
							</div>
						</div>
					)}
				</section>

				{/* 队列栏：只展示服务器给定的试卷题目与已保存/已公布状态 */}
				<aside className="space-y-4 lg:col-start-1 lg:row-start-1 lg:sticky lg:top-6 lg:self-start">
					<section>
						<div className="flex items-center justify-between gap-2">
							<h2 className="font-ui text-sm font-semibold text-[var(--text-primary)]">
								考试题目
							</h2>
							<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
								{answeredCount}/{totalQuestions}
							</span>
						</div>

						{queue.length === 0 ? (
							<p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
								{phase === "loading"
									? "正在读取本课试卷…"
									: pausedOnlyCourse
										? "本课题目已暂停，新试卷暂不生成；仍可查看历次成绩或回课程恢复。"
										: "当前课程题库暂无可考题目。"}
							</p>
						) : (
							<ol className="mt-3 space-y-1.5" data-testid="review-queue-list">
								{queue.map((item, idx) => {
									const record = examSubmitted ? recordsByKey[item.key] : undefined;
									const savedAnswer = item.question
										? answersByQuestionId.get(item.question.id)
										: undefined;
									const recordJudgment = record
										? (reviewJudgments[record.attempt.id]
											?? parseReasoningReview(record.attempt.reasoningReview)?.judgment
											?? null)
										: null;
									const recordReference = recordJudgment === "reference";
									const recordConcept = recordJudgment === "concept";
									const isCurrent = !examSubmitted && idx === safeIndex;
									return (
										<li key={item.key}>
											<button
												type="button"
												data-testid={`queue-item-${idx}`}
												aria-current={isCurrent ? "step" : undefined}
												onClick={() => {
													setActiveIndex(idx);
													setConfirmOpen(false);
												}}
												className={cn(
													"flex min-h-11 w-full items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
													isCurrent
														? "border-[var(--accent-primary)] bg-[var(--bg-canvas)]"
														: "border-transparent bg-transparent hover:bg-[var(--bg-hover)]",
												)}
											>
												<span className="lh-tabular mt-0.5 font-mono text-xs text-[var(--text-muted)]">
													{idx + 1}.
												</span>
												<div className="min-w-0 flex-1">
													<div className="flex items-center justify-between gap-2">
														<span className="truncate text-sm font-medium text-[var(--text-primary)]">
															{item.topicTitle}
														</span>
														{record ? (
															recordReference ? (
																<AlertCircleIcon
																	className="size-3.5 shrink-0 text-[var(--text-muted)]"
																	aria-label="题目或参考答案待核对"
																/>
															) : record.attempt.correct ? (
																<CheckCircle2Icon
																	className="size-3.5 shrink-0 text-[var(--semantic-mastered)]"
																	aria-label={recordConcept ? "选项正确，思路还需核对" : "已答对"}
																/>
															) : (
																<XCircleIcon className="size-3.5 shrink-0 text-[var(--semantic-stuck)]" aria-label="需复做" />
															)
														) : savedAnswer && !examSubmitted ? (
															<LockIcon className="size-3.5 shrink-0 text-[var(--text-muted)]" aria-label="已锁定" />
														) : null}
													</div>
													<div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-[var(--text-muted)]">
														<span className="min-w-0 break-words">{TASK_KIND_LABEL[item.kind]}</span>
														<span className="lh-tabular shrink-0 font-mono whitespace-nowrap">
															{item.minutes} 分钟
														</span>
													</div>
												</div>
											</button>
										</li>
									);
								})}
							</ol>
						)}

						{exam && !examSubmitted && queue.length > 0 && (
							<div className="mt-4 space-y-3">
								<Button
									type="button"
									variant="outline"
									data-testid="exam-finish-btn"
									className="min-h-11 w-full sm:min-h-9"
									disabled={answeredCount === 0 || submitting || saving || interactionBusy || Boolean(examConflict)}
									onClick={handleFinishClick}
								>
									{submitting ? "交卷中…" : `交卷（已答 ${answeredCount}/${totalQuestions}）`}
								</Button>
								{confirmOpen && unansweredCount > 0 && (
									<div
										role="group"
										aria-label="确认提前交卷"
										data-testid="exam-confirm-panel"
										className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3"
									>
										<p className="text-xs leading-relaxed text-[var(--text-secondary)]">
											还有{" "}
											<span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">
												{unansweredCount}
											</span>{" "}
											题未作答，确认提前交卷？未作答的题目不会记为错题。
										</p>
										<div className="mt-2.5 flex flex-wrap gap-2">
											<Button
												type="button"
												size="sm"
												data-testid="exam-finish-confirm-btn"
												className="min-h-11 sm:min-h-9"
												disabled={submitting || saving || interactionBusy || Boolean(examConflict)}
												onClick={() => void submitExam()}
											>
												{submitting ? "交卷中…" : "确认交卷"}
											</Button>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												data-testid="exam-finish-cancel-btn"
												className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
												disabled={submitting}
												onClick={() => setConfirmOpen(false)}
											>
												取消，继续作答
											</Button>
										</div>
									</div>
								)}
								{submitError && (
									<p
										role="alert"
										data-testid="exam-submit-error"
										className="rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3 py-2 text-xs leading-relaxed text-[var(--semantic-stuck)]"
									>
										{submitError}
									</p>
								)}
							</div>
						)}
					</section>
				</aside>
			</div>
		</div>
	);
}

function ExamQuestionCard({
	question,
	topicTitle,
	courseTitle,
	stageLabel,
	taskLabel,
	reason,
	selectedChoice,
	reasoning,
	guessed,
	onChangeGuess,
	saving,
	errorMessage,
	lockedAnswer,
	continueLabel,
	submitting,
	interactionBusy,
	saveBlocked,
	preservedDraft,
	onDismissPreservedDraft,
	onSelectOption,
	onChangeReasoning,
	onSave,
	onContinue,
}: {
	question: PracticeQuestion;
	topicTitle: string;
	courseTitle?: string;
	stageLabel?: string;
	taskLabel: string;
	reason: string;
	selectedChoice: number | null;
	reasoning: string;
	guessed: boolean;
	onChangeGuess: (guessed: boolean) => void;
	saving: boolean;
	errorMessage: string | null;
	lockedAnswer?: LearningExamAnswer;
	continueLabel: string;
	submitting: boolean;
	interactionBusy: boolean;
	saveBlocked: boolean;
	preservedDraft?: ExamDraftConflict;
	onDismissPreservedDraft?: () => void;
	onSelectOption: (index: number) => void;
	onChangeReasoning: (value: string) => void;
	onSave: () => void;
	onContinue: () => void;
}) {
	const locked = Boolean(lockedAnswer);
	const answerChoice = lockedAnswer?.choice ?? null;
	const lockedReasoning = lockedAnswer?.reasoning ?? "";
	return (
		<article
			data-testid="review-practice-card"
			data-question-id={question.id}
			data-locked={locked ? "true" : "false"}
			className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
		>
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<StatusBadge text={taskLabel} color="var(--accent-primary)" />
					<span className="truncate text-sm font-semibold text-[var(--text-primary)]">{topicTitle}</span>
					{courseTitle && (
						<span className="text-xs text-[var(--text-muted)]">· {courseTitle}</span>
					)}
					{stageLabel && (
						<span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">
							{stageLabel}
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

			{reason && (
				<p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">{reason}</p>
			)}

			<div className="lh-prose mt-4 text-base text-[var(--text-primary)]" data-testid="practice-prompt">
				<PlainMathText text={question.prompt} />
			</div>
			{question.citation && (
				<p className="mt-2 inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
					<BookOpenIcon className="size-3.5 shrink-0" />
					<span>出处：{question.citation}</span>
				</p>
			)}

			{/* 选项区：只表达“我的选择”，交卷前绝不渲染正误或语义色。 */}
			<div role="radiogroup" aria-label="选择答案" className="mt-5 space-y-2.5">
				{question.options.map((optionText, index) => {
					const letter = formatOptionLetter(index);
					const isSelected = (locked ? answerChoice : selectedChoice) === index;
					return (
						<button
							key={`${question.id}-opt-${index}`}
							type="button"
							role="radio"
							aria-checked={isSelected}
							data-testid={`practice-option-${index}`}
							disabled={locked || saving || submitting || interactionBusy}
							onClick={() => onSelectOption(index)}
							className={cn(
								"flex min-h-11 w-full items-start gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors",
								"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
								"disabled:cursor-not-allowed",
								isSelected
									? "border-[var(--accent-primary)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
									: "border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:hover:border-[var(--border-hairline)] disabled:hover:bg-[var(--bg-canvas)]",
							)}
						>
							<span
								className={cn(
									"mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-semibold",
									isSelected
										? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--bg-canvas)]"
										: "border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]",
								)}
							>
								{letter}
							</span>
							<PlainMathText text={optionText} className="min-w-0 flex-1 leading-relaxed" />
						</button>
					);
				})}
			</div>

			{(!locked || reasoning.trim().length > 0 || lockedReasoning.trim().length > 0) && (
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
						value={locked ? lockedReasoning : reasoning}
						disabled={locked || saving || submitting || interactionBusy}
						onChange={(event) => onChangeReasoning(event.target.value)}
						placeholder="比如：我先排除了 A，因为题干条件限制了取值范围…"
						rows={2}
						className="min-h-16 text-sm"
					/>
				</div>
			)}

			{!locked && (
				<GuessCheckbox checked={guessed} onChange={onChangeGuess} disabled={saving || submitting || interactionBusy} />
			)}

			{preservedDraft && (
				<section
					data-testid="exam-preserved-draft"
					className="mt-4 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-4"
				>
					<div className="flex flex-wrap items-start justify-between gap-2">
						<div className="min-w-0 space-y-1">
							<p className="text-xs font-medium text-[var(--text-secondary)]">你在本窗口未提交的原作答</p>
							<p className="text-xs leading-relaxed text-[var(--text-muted)]">
								本题已在其他窗口锁定或交卷，请对照当前显示的作答主动核对。
							</p>
						</div>
						{onDismissPreservedDraft && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								data-testid="exam-preserved-draft-dismiss-btn"
								className="min-h-11 shrink-0 text-[var(--text-secondary)] sm:min-h-9"
								onClick={onDismissPreservedDraft}
							>
								已核对，关闭
							</Button>
						)}
					</div>
					<ExamPreservedDraftContent draft={preservedDraft.draft} question={question} />
				</section>
			)}

			{errorMessage && (
				<div
					role="alert"
					data-testid="practice-action-error"
					className="mt-4 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					{errorMessage}
				</div>
			)}

			{!locked && (
				<div className="mt-5 flex justify-end border-t border-[var(--border-hairline)] pt-4">
					<Button
						type="button"
						data-testid="practice-submit-btn"
						className="min-h-11 w-full sm:min-h-9 sm:w-auto"
						disabled={selectedChoice === null || saving || submitting || interactionBusy || saveBlocked}
						onClick={onSave}
					>
						{saving && <Loader2Icon className="size-4 animate-spin" />}
						{saving ? "保存中…" : "提交并锁定本题"}
					</Button>
				</div>
			)}

			{locked && (
				<section
					data-testid="exam-locked-notice"
					aria-live="polite"
					className="mt-5 flex flex-col gap-3 rounded-lg bg-[var(--bg-elevated)] p-4 sm:flex-row sm:items-center sm:justify-between"
				>
					<div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
						<LockIcon className="size-4 shrink-0 text-[var(--text-muted)]" />
						<span>
							本题答案（
							<span className="font-mono font-semibold text-[var(--text-primary)]">
								{formatOptionLetter(answerChoice ?? 0)}
							</span>
							）已保存并锁定。{lockedAnswer?.guessed && "已标记为猜测。"}交卷后统一公布正误与解析。
						</span>
					</div>
					<Button
						type="button"
						data-testid="exam-next-btn"
						className="min-h-11 w-full sm:min-h-9 sm:w-auto"
						disabled={submitting || interactionBusy || saveBlocked}
						onClick={onContinue}
					>
						{submitting ? "正在交卷…" : continueLabel} <ArrowRightIcon className="size-4" />
					</Button>
				</section>
			)}
		</article>
	);
}

function ExamPreservedDraftContent({
	draft,
	question,
}: {
	draft: ExamDraft;
	question?: PracticeQuestion;
}) {
	const hasChoice = draft.choice !== null;
	const choiceText = hasChoice ? (question?.options[draft.choice!] ?? "") : "";
	return (
		<dl className="mt-3 space-y-2 text-sm text-[var(--text-secondary)]">
			{hasChoice && (
				<div className="flex flex-wrap gap-x-2 gap-y-0.5">
					<dt className="shrink-0 text-xs font-medium text-[var(--text-muted)]">原选择</dt>
					<dd className="min-w-0 break-words text-[var(--text-primary)]">
						<span className="font-mono">{formatOptionLetter(draft.choice!)}</span>
						{choiceText && (
							<>
								{" · "}
								<PlainMathText text={choiceText} />
							</>
						)}
					</dd>
				</div>
			)}
			{draft.guessed && <p className="text-sm text-[var(--text-secondary)]">这题是猜的</p>}
			{draft.reasoning.trim().length > 0 && (
				<div>
					<dt className="text-xs font-medium text-[var(--text-muted)]">原思路</dt>
					<dd className="mt-0.5 whitespace-pre-wrap break-words text-[var(--text-primary)]">
						{draft.reasoning}
					</dd>
				</div>
			)}
		</dl>
	);
}

function ExamReportPanel({
	courseTitle,
	queue,
	recordsByKey,
	summary,
	unansweredCount,
	pausedQuestionIds,
	redoableWrongCount,
	retakeBlocked,
	onRedoWrong,
	onRetake,
	retaking,
	retakeError,
	fetchImpl,
	reviewJudgments,
	onReviewJudgment,
}: {
	courseTitle: string;
	queue: readonly ReviewQueueItem[];
	recordsByKey: Record<string, CompletedRecord>;
	summary: ReturnType<typeof summarizeCompletedRecords>;
	unansweredCount: number;
	pausedQuestionIds: ReadonlySet<string>;
	redoableWrongCount: number;
	retakeBlocked: boolean;
	onRedoWrong: () => void;
	onRetake: () => void;
	retaking: boolean;
	retakeError: string | null;
	fetchImpl?: typeof fetch;
	reviewJudgments: Record<string, ReasoningReviewJudgment>;
	onReviewJudgment: (attemptId: string, judgment: ReasoningReviewJudgment) => void;
}) {
	const pausedCount = queue.filter((item) => item.question && pausedQuestionIds.has(item.question.id)).length;
	const guessedCorrect = Object.values(recordsByKey).filter(({ attempt }) => attempt.correct && attempt.guessed).length;
	return (
		<section
			data-testid="exam-report-panel"
			className="space-y-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6"
		>
			<div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
				<div>
					<StatusBadge text="模拟考试" color="var(--accent-primary)" />
					<h2 className="font-ui mt-2.5 text-xl font-semibold text-[var(--text-primary)]">
						{courseTitle}
					</h2>
					<p className="lh-tabular mt-1.5 text-sm text-[var(--text-secondary)]">
						共 {queue.length} 题 · 已答 {summary.total} 题 · 答对{" "}
						<span className="font-mono font-semibold text-[var(--semantic-mastered)]">
							{summary.correctCount}
						</span>{" "}
						题 · 正确率{" "}
						<span className="font-mono font-semibold text-[var(--text-primary)]">
							{summary.accuracy}%
						</span>
						{unansweredCount > 0 ? ` · 未作答 ${unansweredCount} 题` : null}
					</p>
					{guessedCorrect > 0 && (
						<p className="mt-1 text-sm text-[var(--text-secondary)]">其中猜对 {guessedCorrect} 题，已计入成绩，尚需独立验证。</p>
					)}
					<p data-testid="exam-report-redo-note" className="mt-1 text-xs text-[var(--text-muted)]">
						看过本报告后，24 小时内重做本卷已答题不算独立作答；错题复做或重新开考不受影响。
					</p>
					{(pausedCount > 0 || retakeBlocked) && (
						<p
							data-testid="exam-report-paused-note"
							className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]"
						>
							{pausedCount > 0
								? (pausedCount === queue.length
									? `本卷 ${pausedCount} 道题均已暂停，原卷成绩与解析照常保留；暂停题只计原卷成绩，之后的练习和新试卷会跳过它们。`
									: `本卷含 ${pausedCount} 道已暂停题目，原卷成绩与解析照常保留；暂停题只计原卷成绩，之后的练习和新试卷会跳过它们。`)
								: "本课题目已暂停，原卷成绩与解析照常保留。"}
							{retakeBlocked ? "回课程恢复后才能重新开考。" : ""}
						</p>
					)}
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{redoableWrongCount > 0 && (
						<Button
							type="button"
							data-testid="exam-redo-wrong-btn"
							className="min-h-11 sm:min-h-9"
							onClick={onRedoWrong}
						>
							<RotateCcwIcon className="size-4" /> 错题复做（{redoableWrongCount}）
						</Button>
					)}
					<Button
						type="button"
						variant="outline"
						data-testid="exam-retake-btn"
						className="min-h-11 sm:min-h-9"
						disabled={retaking || retakeBlocked}
						title={retakeBlocked ? "本课没有可考的题目，回课程恢复后才能重新开考" : undefined}
						onClick={onRetake}
					>
						{retaking ? (
							<>
								<Loader2Icon className="size-4 animate-spin" /> 正在重新开考…
							</>
						) : (
							"重新开考"
						)}
					</Button>
					<Button asChild variant="ghost" className="min-h-11 sm:min-h-9">
						<Link href="/mistakes">前往错题本</Link>
					</Button>
				</div>
			</div>

			{retakeError && (
				<p
					role="alert"
					data-testid="exam-retake-error"
					className="rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					重新开考失败：{retakeError}（当前成绩单仍保留）
				</p>
			)}

			<ol className="divide-y divide-[var(--border-hairline)]">
				{queue.map((item, idx) => {
					const record = recordsByKey[item.key];
					if (!item.question) return null;
					const attempt = record?.attempt;
					const attemptJudgment = attempt
						? (reviewJudgments[attempt.id]
							?? parseReasoningReview(attempt.reasoningReview)?.judgment
							?? null)
						: null;
					const referenceDisputed = attemptJudgment === "reference";
					const conceptNeedsCheck = attemptJudgment === "concept";
					return (
						<li
							key={item.key}
							data-testid={`exam-report-item-${idx}`}
							className="py-4 first:pt-0 last:pb-0"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<div className="flex min-w-0 flex-wrap items-center gap-2">
									<span className="min-w-0 text-xs font-medium text-[var(--text-secondary)]">
										第 {idx + 1} 题 · {item.topicTitle}
									</span>
									{pausedQuestionIds.has(item.question.id) && (
										<span
											data-testid={`exam-report-item-paused-${idx}`}
											className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs font-medium text-[var(--text-secondary)]"
										>
											已暂停 · 只计原卷成绩
										</span>
									)}
								</div>
								{attempt ? (
									referenceDisputed ? (
										<span className="inline-flex min-w-0 items-start gap-1 text-xs font-medium leading-relaxed text-[var(--text-secondary)]">
											<AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
											<span className="min-w-0 break-words">
												{REASONING_REVIEW_JUDGMENT_LABEL.reference}
											</span>
										</span>
									) : attempt.correct ? (
										<span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--semantic-mastered)]">
											<CheckCircle2Icon className="size-3.5" />
											{conceptNeedsCheck ? "选项正确，思路还需核对" : "回答正确"}
										</span>
									) : (
										<span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--semantic-stuck)]">
											<XCircleIcon className="size-3.5" /> 回答错误
										</span>
									)
								) : (
									<span className="text-xs text-[var(--text-muted)]">未作答</span>
								)}
							</div>

							<p className="mt-2 text-sm font-medium leading-relaxed text-[var(--text-primary)]">
								<PlainMathText text={item.question.prompt} />
							</p>

							{attempt ? (
								<div className="mt-3 space-y-1.5 text-sm text-[var(--text-secondary)]">
									<p>
										{referenceDisputed ? "你的选择：" : "我的答案："}
										<span className="font-mono font-semibold text-[var(--text-primary)]">
											{formatOptionLetter(attempt.choice)}
										</span>
										{item.question.options[attempt.choice] && (
											<>
												{" · "}
												<PlainMathText text={item.question.options[attempt.choice]!} />
											</>
										)}
										<span className="text-[var(--text-muted)]"> · {attemptLabel(attempt)}</span>
									</p>
									<p>
										{referenceDisputed ? "题库答案：" : "正确答案："}
										<span
											className={cn(
												"font-mono font-semibold",
												referenceDisputed
													? "text-[var(--text-primary)]"
													: "text-[var(--semantic-mastered)]",
											)}
										>
											{formatOptionLetter(attempt.answer)}
										</span>
										{item.question.options[attempt.answer] && (
											<>
												{" · "}
												<PlainMathText text={item.question.options[attempt.answer]!} />
											</>
										)}
									</p>
									<p>
										{attempt.reasoning ? `我的思路：${attempt.reasoning}` : "当时未填写思路。"}
									</p>
									{!referenceDisputed && attempt.error && (
										<p
											className={cn(
												"text-base leading-relaxed",
												referenceDisputed
													? "text-[var(--text-primary)]"
													: "text-[var(--semantic-stuck)]",
											)}
										>
											<span className="font-semibold">
												可能的原因：
											</span>
											<PlainMathText text={attempt.error} />
										</p>
									)}
									<p className="text-base leading-relaxed text-[var(--text-primary)]">
										<span className="font-semibold">
											{referenceDisputed ? "题库解析：" : "正确解法："}
										</span>
										<PlainMathText text={attempt.explanation} />
									</p>
									{referenceDisputed && (
										<p
											data-testid={`exam-report-disputed-note-${idx}`}
											className="text-xs leading-relaxed text-[var(--text-secondary)]"
										>
											{REASONING_REVIEW_REFERENCE_NOTE}
										</p>
									)}
									<ReasoningReview
										attempt={attempt}
										fetchImpl={fetchImpl}
										onJudgment={onReviewJudgment}
										hideReferenceSummary={referenceDisputed}
										className="border-t border-[var(--border-hairline)] pt-3"
									/>
								</div>
							) : (
								<p className="mt-2 text-xs text-[var(--text-muted)]">
									本题交卷前未作答，未计为错题。
								</p>
							)}
						</li>
					);
				})}
			</ol>
		</section>
	);
}
