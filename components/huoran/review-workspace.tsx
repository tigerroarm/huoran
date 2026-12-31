"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	ArrowRightIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	ClockIcon,
	FileCheck2Icon,
	Loader2Icon,
	RefreshCwIcon,
	RotateCcwIcon,
	SparklesIcon,
	XCircleIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudyCompletionTrack, StudySelectionMarker } from "@/components/ui/study-motion";
import { StatusBadge } from "@/components/ui/status-badge";
import { validStudyDate, type GradedAttempt, type PracticeQuestion } from "@/src/core";
import { cn } from "@/lib/utils";
import { isCourseArchived } from "./course-helpers";
import { ExamAgenda, ExamAgendaToggle } from "./exam-agenda";
import {
	fetchReviewLearningSnapshot,
	LearningApiError,
	resolveClientTimeZone,
	sendLearningCommand,
} from "./review-api";
import {
	DURATION_PRESETS,
	TASK_KIND_LABEL,
	buildRedoQueue,
	buildReviewQueue,
	findPausedQuestionsInScope,
	isKnownReviewCourse,
	isQuestionPaused,
	isTrulyEmptySnapshot,
	resolveExamCourseId,
	resolveQuestionCourseId,
	resolveReviewCourseOptions,
	resolveReviewFocusTopicId,
	summarizeCompletedRecords,
	type CompletedRecord,
	type ReviewMode,
	type ReviewQuery,
	type ReviewQueueItem,
	type ReviewSnapshot,
} from "./review-model";
import { ReviewExam } from "./review-exam";
import { buildExamReviewUrl, buildReviewUrl, replaceReviewUrl } from "./review-exam-model";
import { formatLocalCalendarDate } from "./home-state";
import { readMaterialRef } from "./material-types";
import { ReviewPausedNotice } from "./review-paused-notice";
import { parseReasoningReview, REASONING_REVIEW_JUDGMENT_LABEL } from "./reasoning-review";
import { ReviewPracticeCard } from "./review-practice-card";
import { ReviewTopicReading } from "./review-topic-reading";
import { useLearningLiveRefresh, type LearningLiveRefreshController } from "./use-learning-live-refresh";

export interface ReviewWorkspaceProps {
	initialQuery?: ReviewQuery;
	/** 便于测试注入初始快照或跳过首屏网络等待；兼容新版复习投影与旧版全量快照。 */
	initialSnapshot?: ReviewSnapshot;
	fetchImpl?: typeof fetch;
}

interface ReviewRound {
	id: number;
	queue: ReviewQueueItem[];
	isRedo: boolean;
}

interface ReviewQueueContext {
	mode: ReviewMode;
	courseId: string;
	topicId?: string;
	questionId?: string;
}

/** 常规复习队列；模拟考试队列独立按服务端试卷的 questionIds 构建。 */
function buildQueueForContext(snapshot: ReviewSnapshot, context: ReviewQueueContext) {
	return {
		queue: buildReviewQueue(snapshot, {
			mode: "review",
			courseId: context.courseId || undefined,
			topicId: context.topicId,
			questionId: context.questionId,
		}),
	};
}

/**
 * 豁然 · 今日复习与模拟考试工作台。
 * - 默认加载 GET /api/huoran/learning?view=review&timeZone=...&minutes=...&courseId=...
 * - 支持缩短可用时间、按课程筛选、执行今日队列、单题/单知识点直达、模拟考试（限本课题库且交卷后再显示解析）
 * - 支持无题时点击生成或生成变式（严格先 generate 再刷新快照并 start）
 * - 支持本轮结束后的错题复做闭环
 */
export function ReviewWorkspace({
	initialQuery = {},
	initialSnapshot,
	fetchImpl,
}: ReviewWorkspaceProps) {
	const initialMinutes = initialQuery.minutes ?? 10;
	const initialMode = initialQuery.mode ?? "review";
	const initialCourseId = initialQuery.course ?? "";
	const initialTopicId = initialQuery.topic;
	const initialQuestionId = initialQuery.question;

	const [timeZone] = useState<string>(() => resolveClientTimeZone());
	const [minutes, setMinutes] = useState<number>(initialMinutes);
	const [mode, setMode] = useState<ReviewMode>(initialMode);
	const [courseId, setCourseId] = useState<string>(initialCourseId);
	const [examId, setExamId] = useState<string | undefined>(() =>
		initialMode === "exam" ? initialQuery.exam : undefined,
	);
	const [focusedTopicId, setFocusedTopicId] = useState<string | undefined>(initialTopicId);
	const [focusedQuestionId, setFocusedQuestionId] = useState<string | undefined>(initialQuestionId);

	const [snapshot, setSnapshot] = useState<ReviewSnapshot | null>(initialSnapshot ?? null);
	const [loading, setLoading] = useState<boolean>(!initialSnapshot);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [agendaRefreshKey, setAgendaRefreshKey] = useState(0);
	const [agendaOpen, setAgendaOpen] = useState(false);
	const agendaPanelId = useId();
	const durationLayoutId = useId();

	const [activeIndex, setActiveIndex] = useState<number>(0);
	const activeIndexRef = useRef(activeIndex);
	activeIndexRef.current = activeIndex;

	// 按 item.key 记录本轮复习已提交的结果（锁定不再修改）
	const [recordsByKey, setRecordsByKey] = useState<Record<string, CompletedRecord>>({});
	const [showSummary, setShowSummary] = useState(false);
	const workPanel = useRef<HTMLElement>(null);
	const focusWorkPanel = useRef(false);
	useEffect(() => {
		if (!focusWorkPanel.current) return;
		focusWorkPanel.current = false;
		workPanel.current?.focus({ preventScroll: true });
		workPanel.current?.scrollIntoView?.({ block: "start" });
	}, [showSummary, activeIndex]);

	const [generating, setGenerating] = useState<boolean>(false);
	const [generateError, setGenerateError] = useState<{ message: string; settings?: boolean } | null>(null);

	const nextRoundIdRef = useRef(1);
	const roundRef = useRef<ReviewRound | null>(null);
	const snapshotRef = useRef<ReviewSnapshot | null>(initialSnapshot ?? null);
	const recordsRef = useRef<Record<string, CompletedRecord>>({});
	const touchedRef = useRef(false);
	const contextVersionRef = useRef(0);
	// 追踪本轮内用户实际作答/推进次数：切课请求在途时若用户继续作答，迟到响应不得抹去作答。
	const activitySeqRef = useRef(0);
	const generationSeqRef = useRef(0);
	const generatingRef = useRef(false);
	const snapshotSeqRef = useRef(0);
	const loadingSeqRef = useRef(0);
	// 记录最新已生效的复习时长、课程与模式，避免切课/退出考试/重做读到闭包旧值；
	// urlMinutesRef 仅保留显式指定或用户手动选过的复习时长，切去考试后再返回仍能恢复。
	const minutesRef = useRef<number>(initialMinutes);
	const urlMinutesRef = useRef<number | undefined>(initialQuery.minutes);
	const courseIdRef = useRef<string>(initialCourseId);
	const modeRef = useRef<ReviewMode>(initialMode);
	// 同步追踪显式专练焦点，确保刷新/调时长/实时同步与切课、切模式、清焦点一致，绝不残留旧焦点。
	const focusedTopicIdRef = useRef<string | undefined>(initialTopicId);
	const focusedQuestionIdRef = useRef<string | undefined>(initialQuestionId);
	const initialLoadInFlightRef = useRef<boolean>(!initialSnapshot);
	// 前台动作计数：后台静默刷新必须在前台请求/命令结束后再补刷，绝不能抢占其序号或结果。
	const foregroundInFlightRef = useRef(0);
	const backgroundAbortRef = useRef<AbortController | null>(null);
	const syncedLocalDateRef = useRef<string | null>(null);
	const liveRefreshRef = useRef<LearningLiveRefreshController | null>(null);
	// 考试进行中若后台快照暂时变空，仍保留当前考试组件与未交试卷，不提前卸载。
	const hasExamContentRef = useRef<boolean>(
		initialMode === "exam" && Boolean(initialSnapshot && !isTrulyEmptySnapshot(initialSnapshot)),
	);

	// 当前轮队列一旦建立就冻结；后台快照只更新统计或供显式下一轮使用。
	const [round, setRound] = useState<ReviewRound | null>(() => {
		if (!initialSnapshot || initialMode === "exam") return null;
		const built = buildQueueForContext(initialSnapshot, {
			mode: initialMode,
			courseId: initialCourseId,
			topicId: initialTopicId,
			questionId: initialQuestionId,
		});
		const value: ReviewRound = {
			id: 0,
			queue: built.queue,
			isRedo: false,
		};
		roundRef.current = value;
		return value;
	});

	const applyRound = (next: Omit<ReviewRound, "id">) => {
		const value: ReviewRound = { ...next, id: nextRoundIdRef.current++ };
		roundRef.current = value;
		recordsRef.current = {};
		touchedRef.current = false;
		setRound(value);
		setRecordsByKey({});
		setActiveIndex(0);
		setShowSummary(false);
		setGenerateError(null);
		return value;
	};

	const beginForegroundActivity = () => {
		if (foregroundInFlightRef.current === 0) {
			// 前台请求优先：取消在途后台刷新，避免它迟到后与用户动作争用快照。
			backgroundAbortRef.current?.abort();
		}
		foregroundInFlightRef.current += 1;
	};

	const endForegroundActivity = () => {
		foregroundInFlightRef.current = Math.max(0, foregroundInFlightRef.current - 1);
		if (foregroundInFlightRef.current === 0) {
			liveRefreshRef.current?.notifySettled();
		}
	};

	/**
	 * 收到 learning-changed / 重连 / 恢复可见后的静默刷新：
	 * - 只更新 snapshot（统计、暂停/恢复状态与下一轮来源），绝不重建当前冻结 round；
	 * - 不切换 loading、不弹错误，也不增加自己的 snapshotSeq，避免作废 answer/generate/考试的前台请求；
	 * - 请求期间上下文或前台序号变化时丢弃迟到结果，失败保留当前快照与学生草稿。
	 */
	const refreshSnapshotInBackground = async (): Promise<boolean> => {
		const requestSnapshotSeq = snapshotSeqRef.current;
		const requestContextVersion = contextVersionRef.current;
		const requestMinutes = minutesRef.current;
		const requestCourseId = courseIdRef.current || undefined;
		const requestMode = modeRef.current;
		const requestFocusTopicId = resolveReviewFocusTopicId({
			mode: requestMode,
			topicId: focusedTopicIdRef.current,
			questionId: focusedQuestionIdRef.current,
		});
		backgroundAbortRef.current?.abort();
		const controller = new AbortController();
		backgroundAbortRef.current = controller;
		try {
			const fresh = await fetchReviewLearningSnapshot({
				timeZone,
				minutes: requestMinutes,
				courseId: requestCourseId,
				focusTopicId: requestFocusTopicId,
				signal: controller.signal,
				fetchImpl,
			});
			const latestFocusTopicId = resolveReviewFocusTopicId({
				mode: modeRef.current,
				topicId: focusedTopicIdRef.current,
				questionId: focusedQuestionIdRef.current,
			});
			if (
				controller.signal.aborted
				|| foregroundInFlightRef.current > 0
				|| requestSnapshotSeq !== snapshotSeqRef.current
				|| requestContextVersion !== contextVersionRef.current
				|| requestMinutes !== minutesRef.current
				|| requestCourseId !== (courseIdRef.current || undefined)
				|| requestMode !== modeRef.current
				|| requestFocusTopicId !== latestFocusTopicId
			) {
				return false;
			}
			snapshotRef.current = fresh;
			if (requestMode === "exam" && !isTrulyEmptySnapshot(fresh)) {
				hasExamContentRef.current = true;
			}
			setSnapshot(fresh);
			setLoadError(null);
			const today = formatLocalCalendarDate();
			syncedLocalDateRef.current = today;
			liveRefreshRef.current?.markSyncedDate(today);
			return true;
		} catch {
			// 后台刷新失败静默保留当前快照与草稿，不打扰正在作答的学生。
			return false;
		} finally {
			if (backgroundAbortRef.current === controller) {
				backgroundAbortRef.current = null;
			}
		}
	};

	const liveRefresh = useLearningLiveRefresh({
		onRefresh: refreshSnapshotInBackground,
		initialLoadInFlightRef,
		isDeferred: () => foregroundInFlightRef.current > 0,
		getSyncedLocalDate: () => syncedLocalDateRef.current,
	});
	liveRefreshRef.current = liveRefresh;

	// 离开复习页后立即取消在途后台刷新；hook 自身清理订阅与定时器，绝不留轮询。
	useEffect(() => () => {
		backgroundAbortRef.current?.abort();
		backgroundAbortRef.current = null;
	}, []);

	/**
	 * 判断刷新后的快照是否刚把当前未提交题目标记暂停：
	 * 此时必须保留当前冻结卡片、选择与思路，不能重建队列导致草稿丢失或误显示为已提交。
	 */
	const shouldPreserveActivePaused = (nextSnapshot: ReviewSnapshot): boolean => {
		const activeRound = roundRef.current;
		if (!activeRound || activeRound.queue.length === 0) return false;
		const index = Math.min(activeIndexRef.current, activeRound.queue.length - 1);
		const item = activeRound.queue[index];
		const questionId = item?.question?.id;
		if (!item || !questionId) return false;
		if (recordsRef.current[item.key]) return false;
		const freshQuestion = nextSnapshot.questions.find((question) => question.id === questionId);
		return Boolean(freshQuestion && isQuestionPaused(freshQuestion));
	};

	const cancelPendingGenerate = () => {
		generationSeqRef.current += 1;
		generatingRef.current = false;
		setGenerating(false);
	};

	type SnapshotResult =
		| { status: "ok"; data: ReviewSnapshot }
		| { status: "stale" }
		| { status: "error"; message: string };

	/**
	 * 读取最新快照并按请求序号与调用方前置校验应用，迟到或已作废的响应直接丢弃。
	 * 约束：只更新 snapshot（统计与下一轮来源），不会改写已经冻结的当前轮队列。
	 */
	const fetchAndApplySnapshot = async (
		params: { minutes: number; courseId?: string; focusTopicId?: string },
		options?: { showLoading?: boolean; silentError?: boolean; shouldApply?: () => boolean },
	): Promise<SnapshotResult> => {
		beginForegroundActivity();
		const seq = ++snapshotSeqRef.current;
		if (options?.showLoading) {
			loadingSeqRef.current = seq;
			setLoading(true);
		}
		if (!options?.silentError) setLoadError(null);
		try {
			const data = await fetchReviewLearningSnapshot({
				timeZone,
				minutes: params.minutes,
				courseId: params.courseId || undefined,
				focusTopicId: params.focusTopicId,
				fetchImpl,
			});
			if (seq !== snapshotSeqRef.current || (options?.shouldApply && !options.shouldApply())) {
				return { status: "stale" };
			}
			snapshotRef.current = data;
			if (modeRef.current === "exam" && !isTrulyEmptySnapshot(data)) {
				hasExamContentRef.current = true;
			}
			setSnapshot(data);
			setLoadError(null);
			const today = formatLocalCalendarDate();
			syncedLocalDateRef.current = today;
			liveRefreshRef.current?.markSyncedDate(today);
			return { status: "ok", data };
		} catch (error) {
			if (seq !== snapshotSeqRef.current || (options?.shouldApply && !options.shouldApply())) {
				return { status: "stale" };
			}
			const message = error instanceof Error ? error.message : "加载复习安排失败，请重试。";
			if (!options?.silentError) setLoadError(message);
			return { status: "error", message };
		} finally {
			if (options?.showLoading && loadingSeqRef.current === seq) {
				loadingSeqRef.current = 0;
				setLoading(false);
			}
			endForegroundActivity();
		}
	};

	useEffect(() => {
		if (initialSnapshot) {
			initialLoadInFlightRef.current = false;
			return;
		}
		initialLoadInFlightRef.current = true;
		beginForegroundActivity();
		void (async () => {
			try {
				const initialFocusTopicId = resolveReviewFocusTopicId({
					mode: initialMode,
					topicId: initialTopicId,
					questionId: initialQuestionId,
				});
				const result = await fetchAndApplySnapshot(
					{
						minutes: initialMinutes,
						courseId: initialCourseId || undefined,
						focusTopicId: initialFocusTopicId,
					},
					{ showLoading: true },
				);
				if (result.status !== "ok") return;
				if (initialMode === "exam") return;
				const built = buildQueueForContext(result.data, {
					mode: initialMode,
					courseId: initialCourseId,
					topicId: initialTopicId,
					questionId: initialQuestionId,
				});
				applyRound({ queue: built.queue, isRedo: false });
			} finally {
				initialLoadInFlightRef.current = false;
				endForegroundActivity();
			}
		})();
		// 仅在首次挂载时按初始参数拉取，后续切换时间/课程由事件处理器显式触发，避免双请求
	}, []);

	const queue = round?.queue ?? [];
	// 非预设预算（如首页课程默认 25 分钟）也保留为当前选中项，不悄悄回落。
	const durationOptions = (DURATION_PRESETS as readonly number[]).includes(minutes)
		? DURATION_PRESETS
		: [...DURATION_PRESETS, minutes].sort((a, b) => a - b);
	const isRedo = round?.isRedo ?? false;
	const currentRoundId = round?.id ?? -1;
	const safeIndex = queue.length > 0 ? Math.min(activeIndex, queue.length - 1) : 0;
	const currentItem = queue[safeIndex];
	const currentItemLatestQuestion = currentItem?.question
		? snapshot?.questions.find((question) => question.id === currentItem.question?.id)
		: undefined;
	const activeQuestionPaused = isQuestionPaused(currentItemLatestQuestion);
	const pausedInScope = useMemo(() => {
		if (!snapshot) return [];
		return findPausedQuestionsInScope(snapshot, {
			...(focusedQuestionId ? { questionId: focusedQuestionId } : {}),
			...(!focusedQuestionId && focusedTopicId ? { topicId: focusedTopicId } : {}),
			...(!focusedQuestionId && !focusedTopicId && courseId ? { courseId } : {}),
		});
	}, [snapshot, focusedQuestionId, focusedTopicId, courseId]);
	const showPausedNotice =
		!showSummary
		&& queue.length === 0
		&& pausedInScope.length > 0;
	const pausedNoticeCourseId = snapshot
		? (resolveQuestionCourseId(snapshot, pausedInScope[0]) ?? (courseId || undefined))
		: undefined;

	const completedRecords = useMemo(
		() =>
			queue
				.map((item) => recordsByKey[item.key])
				.filter((record): record is CompletedRecord => Boolean(record)),
		[queue, recordsByKey],
	);

	// 可以先交最后一题。回看或补答时跳过后面已锁定的题，漏答的题从小结继续。
	const nextIndex = queue.findIndex((item, index) => index > safeIndex && !recordsByKey[item.key]);
	// 小结里的原始成绩保持不变；重做入口只统计当前快照中仍存在的可用错题。
	const redoableWrongCount = useMemo(
		() => (snapshot ? buildRedoQueue(completedRecords, snapshot).length : 0),
		[completedRecords, snapshot],
	);
	// 直达暂停题/知识点时主区已有完整提示，隐藏重复的空队列与说明，避免出现 0/0 和约 10 分钟的死队列。
	const hidePausedQueueAside = showPausedNotice && Boolean(focusedQuestionId || focusedTopicId);
	const courseOptions = useMemo(
		() => (snapshot ? resolveReviewCourseOptions(snapshot) : []),
		[snapshot],
	);
	const hasStaleCourse = Boolean(snapshot && courseId && !isKnownReviewCourse(snapshot, courseId));
	const agendaCourse = snapshot && courseId
		? snapshot.courses.find((course) => course.id === courseId) ?? null
		: null;
	const agendaExamDate = agendaCourse?.examDate;
	const agendaArchived = agendaCourse ? isCourseArchived(agendaCourse) : false;
	const hasExamAgenda = Boolean(agendaCourse && agendaExamDate && validStudyDate(agendaExamDate));

	// 切到无考试日期或已归档课程时自动收起考前安排，切回有考试日期课程时保持默认收起不自动请求。
	useEffect(() => {
		if (!hasExamAgenda || agendaArchived) setAgendaOpen(false);
	}, [hasExamAgenda, agendaArchived]);

	const handleReload = async () => {
		beginForegroundActivity();
		try {
			cancelPendingGenerate();
			const version = ++contextVersionRef.current;
			const currentMode = modeRef.current;
			const currentCourseId = courseIdRef.current;
			const currentTopicId = focusedTopicIdRef.current;
			const currentQuestionId = focusedQuestionIdRef.current;
			const focusTopicId = resolveReviewFocusTopicId({
				mode: currentMode,
				topicId: currentTopicId,
				questionId: currentQuestionId,
			});
			const result = await fetchAndApplySnapshot(
				{ minutes: minutesRef.current, courseId: currentCourseId || undefined, focusTopicId },
				{ showLoading: true },
			);
			if (result.status !== "ok" || version !== contextVersionRef.current) return;
			setAgendaRefreshKey((key) => key + 1);
			if (modeRef.current === "exam") return;
			if (shouldPreserveActivePaused(result.data)) return;
			const built = buildQueueForContext(result.data, {
				mode: modeRef.current,
				courseId: courseIdRef.current,
				topicId: focusedTopicIdRef.current,
				questionId: focusedQuestionIdRef.current,
			});
			applyRound({ queue: built.queue, isRedo: false });
		} finally {
			endForegroundActivity();
		}
	};

	const syncMinutesToUrl = (nextMinutes: number) => {
		if (typeof window === "undefined" || !window.location) return;
		try {
			const url = new URL(window.location.href);
			url.searchParams.set("minutes", String(nextMinutes));
			replaceReviewUrl(`${url.pathname}${url.search}${url.hash}`);
		} catch {
			// 受限环境下只保留内存中的选择，不影响复习流程。
		}
	};

	const handleSelectMinutes = async (nextMinutes: number) => {
		if (nextMinutes === minutesRef.current) return;
		beginForegroundActivity();
		try {
			cancelPendingGenerate();
			const version = ++contextVersionRef.current;
			minutesRef.current = nextMinutes;
			urlMinutesRef.current = nextMinutes;
			setMinutes(nextMinutes);
			syncMinutesToUrl(nextMinutes);
			const refreshCourseId = courseIdRef.current || undefined;
			const focusTopicId = resolveReviewFocusTopicId({
				mode: modeRef.current,
				topicId: focusedTopicIdRef.current,
				questionId: focusedQuestionIdRef.current,
			});
			// 等待最新快照再重建队列，避免在确认当前题是否已暂停前卸载卡片清掉草稿。
			const result = await fetchAndApplySnapshot(
				{ minutes: nextMinutes, courseId: refreshCourseId, focusTopicId },
				{ silentError: false, shouldApply: () => version === contextVersionRef.current },
			);
			if (result.status !== "ok" || version !== contextVersionRef.current || touchedRef.current) return;
			if (shouldPreserveActivePaused(result.data)) return;
			const built = buildQueueForContext(result.data, {
				mode: modeRef.current,
				courseId: refreshCourseId ?? "",
				topicId: focusedTopicIdRef.current,
				questionId: focusedQuestionIdRef.current,
			});
			applyRound({ queue: built.queue, isRedo: false });
		} finally {
			endForegroundActivity();
		}
	};

	const handleSelectCourse = async (nextCourseId: string) => {
		beginForegroundActivity();
		try {
			cancelPendingGenerate();
			const version = ++contextVersionRef.current;
			const activityAtStart = activitySeqRef.current;
			const targetMinutes = minutesRef.current;
			// 仅在新课程快照请求成功且期间无更新操作/作答时，才原子应用课程筛选、队列与地址栏：
			// 1. 切课在途或失败时绝不把旧课题目、上一门课统计或过时反馈挂在新课名下，防止误提交；
			// 2. 失败时下拉框与地址留在原课，用户可直接重新选择同一课程恢复；
			// 3. 请求晚到若期间已有作答或后一次选择，直接丢弃，不抹去作答也不覆盖后一次选择。
			const canCommit = () =>
				version === contextVersionRef.current
				&& activitySeqRef.current === activityAtStart
				&& modeRef.current === "review";
			const result = await fetchAndApplySnapshot(
				{ minutes: targetMinutes, courseId: nextCourseId || undefined },
				{ silentError: false, shouldApply: canCommit },
			);
			if (result.status !== "ok" || !canCommit()) return;
			courseIdRef.current = nextCourseId;
			setCourseId(nextCourseId);
			setExamId(undefined);
			focusedTopicIdRef.current = undefined;
			focusedQuestionIdRef.current = undefined;
			setFocusedTopicId(undefined);
			setFocusedQuestionId(undefined);
			replaceReviewUrl(buildReviewUrl(nextCourseId, urlMinutesRef.current));
			const built = buildQueueForContext(result.data, {
				mode: "review",
				courseId: nextCourseId,
				topicId: undefined,
				questionId: undefined,
			});
			applyRound({ queue: built.queue, isRedo: false });
		} finally {
			endForegroundActivity();
		}
	};

	const handleSwitchMode = (nextMode: ReviewMode) => {
		if (nextMode === modeRef.current) return;
		cancelPendingGenerate();
		contextVersionRef.current += 1;
		modeRef.current = nextMode;
		setMode(nextMode);
		if (nextMode === "exam") {
			const current = snapshotRef.current;
			hasExamContentRef.current = Boolean(current && !isTrulyEmptySnapshot(current));
		} else {
			hasExamContentRef.current = false;
		}
		focusedTopicIdRef.current = undefined;
		focusedQuestionIdRef.current = undefined;
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		if (nextMode === "exam") {
			let targetCourseId = courseIdRef.current;
			const currentSnapshot = snapshotRef.current;
			if (currentSnapshot) {
				const resolved = resolveExamCourseId(currentSnapshot, targetCourseId);
				if (resolved) {
					targetCourseId = resolved;
					courseIdRef.current = resolved;
					setCourseId(resolved);
				}
			}
			// 进入模拟考试默认恢复/开始当前进度，不沿用旧的报告 exam 参数；
			// 保持既有考试地址契约（不含 minutes），退出时再恢复上次复习时长。
			setExamId(undefined);
			replaceReviewUrl(buildExamReviewUrl(targetCourseId));
			return;
		}
		setExamId(undefined);
		replaceReviewUrl(buildReviewUrl(courseIdRef.current, urlMinutesRef.current));
		const current = snapshotRef.current;
		if (current) {
			const built = buildQueueForContext(current, {
				mode: "review",
				courseId: courseIdRef.current,
				topicId: undefined,
				questionId: undefined,
			});
			applyRound({ queue: built.queue, isRedo: false });
		}
	};

	const handleAnswered = (roundId: number, item: ReviewQueueItem, attempt: GradedAttempt) => {
		if (!item.question) return;
		const activeRound = roundRef.current;
		if (!activeRound || activeRound.id !== roundId) return;
		if (!activeRound.queue.some((entry) => entry.key === item.key)) return;
		// 同一轮同一题只接受第一次提交结果，杜绝重复提交或旧轮迟到响应污染新轮。
		if (recordsRef.current[item.key]) return;
		recordsRef.current = {
			...recordsRef.current,
			[item.key]: { itemKey: item.key, question: item.question, attempt },
		};
		touchedRef.current = true;
		activitySeqRef.current += 1;
		setRecordsByKey(recordsRef.current);
		// 答题证据已落库，展开中的考前安排按最新记录静默刷新，不移动焦点。
		setAgendaRefreshKey((key) => key + 1);
		// 复用共享合并刷新通道：只静默更新 snapshot 统计，不重建冻结本轮或覆盖草稿，
		// 也不与同一次作答触发的 learning-changed 并发抢序号。
		liveRefreshRef.current?.requestRefresh({ immediate: true });
	};

	// 同一轮切题后从锁定记录恢复完整评语，不重复提交答案或刷新成绩。
	const handleReviewed = (roundId: number, key: string, attemptId: string, review: NonNullable<GradedAttempt["reasoningReview"]>) => {
		const record = recordsRef.current[key];
		if (roundRef.current?.id !== roundId || record?.attempt.id !== attemptId) return;
		recordsRef.current = {
			...recordsRef.current,
			[key]: { ...record, attempt: { ...record.attempt, reasoningReview: review } },
		};
		setRecordsByKey(recordsRef.current);
	};

	const openRoundItem = (index: number) => {
		if (generatingRef.current) return;
		setGenerateError(null);
		touchedRef.current = true;
		activitySeqRef.current += 1;
		focusWorkPanel.current = index !== safeIndex || showSummary;
		if (index >= 0) setActiveIndex(index);
		setShowSummary(index < 0);
	};
	const handleContinue = () => openRoundItem(nextIndex);

	/**
	 * 无题时生成新题，或针对某题生成变式题：
	 * 严格遵循“先 POST generate -> 拿到 questionId -> 刷新快照获取题目详情 -> 切换焦点自动 start”流程。
	 */
	const handleGenerateQuestion = async (
		topicId: string,
		variantOf?: string,
		selfCheckAttemptId?: string,
	) => {
		if (generatingRef.current) return;
		beginForegroundActivity();
		generatingRef.current = true;
		setGenerating(true);
		setGenerateError(null);
		const token = ++generationSeqRef.current;
		const version = contextVersionRef.current;
		const refreshCourseId = courseIdRef.current || undefined;
		try {
			const result = await sendLearningCommand(
				{
					action: "generate",
					topicId,
					...(variantOf ? { variantOf } : {}),
					...(selfCheckAttemptId ? { selfCheckAttemptId } : {}),
				},
				fetchImpl,
			);
			if (token !== generationSeqRef.current) return;
			if (!result.questionId) {
				setGenerateError({ message: "题目生成返回为空，请重试。" });
				return;
			}
			const fetched = await fetchAndApplySnapshot(
				{ minutes: minutesRef.current, courseId: refreshCourseId },
				{ silentError: true },
			);
			if (token !== generationSeqRef.current) return;
			if (fetched.status === "stale") return;
			if (fetched.status === "error") {
				setGenerateError({ message: fetched.message || "题目已生成，但刷新题库失败，请刷新今日安排。" });
				return;
			}
			if (version !== contextVersionRef.current) return;
			modeRef.current = "review";
			setMode("review");
			focusedTopicIdRef.current = undefined;
			focusedQuestionIdRef.current = result.questionId;
			setFocusedTopicId(undefined);
			setFocusedQuestionId(result.questionId);
			const built = buildQueueForContext(fetched.data, {
				mode: "review",
				courseId: courseIdRef.current,
				topicId: undefined,
				questionId: result.questionId,
			});
			applyRound({ queue: built.queue, isRedo: false });
		} catch (error) {
			if (token !== generationSeqRef.current) return;
			setGenerateError(error instanceof LearningApiError
				? { message: error.message, settings: error.status === 503 || error.code === "auth" || error.code === "model_unavailable" }
				: { message: "没能连接到学习服务，请检查网络后重试。" });
		} finally {
			if (token === generationSeqRef.current) {
				generatingRef.current = false;
				setGenerating(false);
			}
			endForegroundActivity();
		}
	};

	const handleRefreshPlan = async () => {
		beginForegroundActivity();
		try {
			cancelPendingGenerate();
			const version = ++contextVersionRef.current;
			const refreshCourseId = courseIdRef.current || undefined;
			const currentTopicId = focusedTopicIdRef.current;
			const currentQuestionId = focusedQuestionIdRef.current;
			const focusTopicId = resolveReviewFocusTopicId({
				mode: modeRef.current,
				topicId: currentTopicId,
				questionId: currentQuestionId,
			});
			const current = snapshotRef.current;
			// 当前未提交题已被暂停时不得先用旧队列重建轮次，否则会卸载卡片清掉选择和思路草稿。
			const preservePausedDraft = Boolean(current && shouldPreserveActivePaused(current));
			if (current && !preservePausedDraft) {
				const built = buildQueueForContext(current, {
					mode: modeRef.current,
					courseId: refreshCourseId ?? "",
					topicId: currentTopicId,
					questionId: currentQuestionId,
				});
				applyRound({ queue: built.queue, isRedo: false });
			}
			const result = await fetchAndApplySnapshot(
				{ minutes: minutesRef.current, courseId: refreshCourseId, focusTopicId },
				{ silentError: false, shouldApply: () => version === contextVersionRef.current },
			);
			if (result.status !== "ok" || version !== contextVersionRef.current || touchedRef.current) return;
			setAgendaRefreshKey((key) => key + 1);
			if (preservePausedDraft || shouldPreserveActivePaused(result.data)) return;
			const built = buildQueueForContext(result.data, {
				mode: modeRef.current,
				courseId: refreshCourseId ?? "",
				topicId: focusedTopicIdRef.current,
				questionId: focusedQuestionIdRef.current,
			});
			applyRound({ queue: built.queue, isRedo: false });
		} finally {
			endForegroundActivity();
		}
	};

	const startRedoFromRecords = (records: readonly CompletedRecord[]) => {
		const latestSnapshot = snapshotRef.current;
		if (!latestSnapshot) return;
		const nextRedo = buildRedoQueue(records, latestSnapshot);
		if (nextRedo.length === 0) return;
		cancelPendingGenerate();
		contextVersionRef.current += 1;
		modeRef.current = "review";
		setMode("review");
		setExamId(undefined);
		focusedTopicIdRef.current = undefined;
		focusedQuestionIdRef.current = undefined;
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		// 错题复做回到日常复习地址，清除 mode/exam/topic/question，保留当前课程与上次复习时长。
		replaceReviewUrl(buildReviewUrl(courseIdRef.current, urlMinutesRef.current));
		applyRound({ queue: nextRedo, isRedo: true });
	};

	const handleStartRedoWrong = () => startRedoFromRecords(completedRecords);

	const handleClearFocus = () => {
		cancelPendingGenerate();
		contextVersionRef.current += 1;
		setExamId(undefined);
		focusedTopicIdRef.current = undefined;
		focusedQuestionIdRef.current = undefined;
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		// 清除指定题目/知识点焦点时同步清掉地址栏里的 topic/question/exam/mode，保留课程与复习时长。
		replaceReviewUrl(buildReviewUrl(courseIdRef.current, urlMinutesRef.current));
		const current = snapshotRef.current;
		if (!current) return;
		const refreshCourseId = courseIdRef.current || undefined;
		const built = buildQueueForContext(current, {
			mode: modeRef.current,
			courseId: refreshCourseId ?? "",
			topicId: undefined,
			questionId: undefined,
		});
		applyRound({ queue: built.queue, isRedo: false });
	};

	const handleExamSelectCourse = (nextCourseId: string) => {
		courseIdRef.current = nextCourseId;
		setCourseId(nextCourseId);
		setExamId(undefined);
		focusedTopicIdRef.current = undefined;
		focusedQuestionIdRef.current = undefined;
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		void fetchAndApplySnapshot(
			{ minutes: minutesRef.current, courseId: nextCourseId || undefined },
			{ silentError: true },
		);
	};

	const handleExamLocationChange = (location: { courseId: string; examId: string | null }) => {
		const normalizedCourseId = location.courseId.trim();
		if (normalizedCourseId) {
			courseIdRef.current = normalizedCourseId;
			setCourseId((previous) => (previous === normalizedCourseId ? previous : normalizedCourseId));
		}
		setExamId(location.examId ?? undefined);
		replaceReviewUrl(buildExamReviewUrl(normalizedCourseId, location.examId));
	};

	const handleEnsureSnapshot = async (): Promise<ReviewSnapshot | null> => {
		const result = await fetchAndApplySnapshot(
			{ minutes: minutesRef.current, courseId: undefined },
			{ silentError: true },
		);
		return result.status === "ok" ? result.data : null;
	};

	// 首屏加载占位，保留页面框架不抖动
	if (loading && !snapshot) {
		return (
			<div className="space-y-4">
				<ReviewCompactHeader />
				<div className="flex items-center gap-2 py-8 text-sm text-[var(--text-secondary)]" role="status">
					<Loader2Icon className="size-4 animate-spin text-[var(--text-muted)]" />
					<p>正在读取今日复习安排…</p>
				</div>
			</div>
		);
	}

	if (loadError && !snapshot) {
		return (
			<div className="space-y-4">
				<ReviewCompactHeader />
				<div
					role="alert"
					data-testid="review-load-error"
					className="max-w-xl py-4"
				>
					<h2 className="flex items-center gap-2 text-lg font-semibold text-[var(--text-primary)]">
						<AlertCircleIcon className="size-5 text-[var(--semantic-stuck)]" />
						无法加载今日复习
					</h2>
					<p className="mt-2 text-sm text-[var(--text-secondary)]">{loadError}</p>
					<Button type="button" className="mt-4 min-h-11 sm:min-h-9" onClick={() => void handleReload()}>
						<RefreshCwIcon className="size-4" /> 重新加载
					</Button>
				</div>
			</div>
		);
	}

	// 真空态：尚无任何课程与题目，明确引导前往 /courses 或 /demo。
	// 当前轮含真实题目或已有作答记录时保留现场：后台快照变空或换题不能清掉反馈与小结。
	const hasFrozenWork =
		completedRecords.length > 0 || showSummary || queue.some((item) => Boolean(item.question));
	// 考试已载入过内容时，后台快照即使暂时为空也不能卸载正在作答的试卷。
	const preserveExamContent = mode === "exam" && hasExamContentRef.current;
	if (snapshot && isTrulyEmptySnapshot(snapshot) && !hasFrozenWork && !preserveExamContent) {
		return (
			<div className="space-y-4">
				<ReviewCompactHeader />
				<section
					data-testid="review-empty-state"
					className="max-w-xl py-4"
				>
					<h2 className="font-ui text-xl font-semibold text-[var(--text-primary)]">还没有可复习的内容</h2>
					<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
						先新建课程并添加知识点，或打开演示课程。
					</p>
					<div className="mt-5 flex flex-wrap items-center gap-3">
						<Button asChild className="min-h-11 sm:min-h-9">
							<Link href="/courses" data-testid="empty-goto-courses">
								<BookOpenIcon className="size-4" /> 去创建课程
							</Link>
						</Button>
						<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
							<Link href="/demo" data-testid="empty-goto-demo">
								体验演示课程
							</Link>
						</Button>
					</div>
				</section>
			</div>
		);
	}

	if (!snapshot) return null;

	if (mode === "exam") {
		// 模拟考试独立使用 ReviewExam 内部切课与开考保护，顶栏仅保留标题与错题本入口，不渲染复习筛选避免误切课开考。
		return (
			<div>
				<ReviewCompactHeader />
				<ReviewExam
					snapshot={snapshot}
					initialCourseId={courseId || undefined}
					initialExamId={examId}
					fetchImpl={fetchImpl}
					onExamLocationChange={handleExamLocationChange}
					onExitToReview={() => handleSwitchMode("review")}
					onSelectCourse={handleExamSelectCourse}
					onEnsureSnapshot={handleEnsureSnapshot}
					onRedoWrong={startRedoFromRecords}
					onGenerateQuestion={(topicId) => void handleGenerateQuestion(topicId)}
					generatingQuestion={generating}
					generateError={generateError?.message}
				/>
			</div>
		);
	}

	const generateNotice = generateError && (
		<div role="alert" data-testid="review-generate-error"
			className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--semantic-stuck)]">
			<span className="min-w-0 break-words">{generateError.message}</span>
			{generateError.settings && (
				<Link href="/settings" className="inline-flex min-h-11 items-center text-xs font-medium underline underline-offset-4 sm:min-h-8">
					检查模型配置
				</Link>
			)}
		</div>
	);
	const generatingFromAnswer = currentItem?.question && recordsByKey[currentItem.key] && !showSummary;
	const currentCourseTopics = snapshot.topics.filter(
		(topic) => !courseId || topic.courseId === courseId,
	);
	// 只认可快照里真实存在、且与当前队列项课程一致的知识点；路由参数或引用文案不能充当教材绑定。
	const focusedTopic = currentItem
		? snapshot.topics.find(
			(topic) =>
				topic.id === currentItem.topicId
				&& (!currentItem.courseId || topic.courseId === currentItem.courseId)
				&& snapshot.courses.some((course) => course.id === topic.courseId),
		) ?? null
		: null;
	const focusedTopicMaterialRef = focusedTopic ? readMaterialRef(focusedTopic) : null;
	const totalQueueMinutes = queue.reduce(
		(sum, item) => sum + (Number.isFinite(item.minutes) && item.minutes > 0 ? item.minutes : 0),
		0,
	);
	// 单题队列保持单题标题，多条队列按实际条目合计显示时长，空队列不暗示实际时长。
	const queueHeading = isRedo
		? "重做错题"
		: queue.length === 0
			? "今日安排"
			: queue.length === 1
				? `本轮练习 · 约 ${queue[0]!.minutes} 分钟`
				: totalQueueMinutes > 0
					? `今日安排 · 约 ${totalQueueMinutes} 分钟`
					: "今日安排";

	return (
		<div className="space-y-3 md:space-y-4">
			{/* 顶部一体化标题与控制区：利用页头空间收敛 h1、模式、错题本、时长、切课与统计，手机首屏直达题干与选项。 */}
			<section
				aria-label="复习筛选与控制"
				className="space-y-2 border-b border-[var(--border-hairline)] pb-2.5 md:space-y-2.5 md:pb-3"
			>
				<header className="flex flex-wrap items-center justify-between gap-x-1.5 gap-y-1.5 sm:gap-x-3 sm:gap-y-2">
					<div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-2 sm:gap-x-3">
						<h1 className="font-ui shrink-0 text-lg font-semibold text-[var(--text-primary)] sm:text-xl md:text-2xl">
							今日复习
						</h1>
						{/* 模式切换采用紧凑分段控件，避免与 h1「今日复习」重复并保持 44px 移动端触控热区。 */}
						<div
							className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5"
							role="group"
							aria-label="复习模式"
						>
							<button
								type="button"
								aria-pressed={true}
								data-testid="mode-review-btn"
								className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-md bg-[var(--bg-canvas)] px-1.5 text-xs font-semibold whitespace-nowrap text-[var(--text-primary)] ring-1 ring-[var(--border-strong)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] sm:min-h-8 sm:px-3 sm:text-sm"
								onClick={() => handleSwitchMode("review")}
							>
								日常复习
							</button>
							<button
								type="button"
								aria-pressed={false}
								data-testid="mode-exam-btn"
								disabled={courseOptions.length === 0}
								className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium whitespace-nowrap text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] disabled:pointer-events-none disabled:opacity-50 sm:min-h-8 sm:px-3 sm:text-sm"
								onClick={() => handleSwitchMode("exam")}
							>
								<FileCheck2Icon aria-hidden="true" className="hidden size-3.5 shrink-0 sm:inline" />
								<span>模拟考试</span>
							</button>
						</div>
						{(focusedTopicId || focusedQuestionId || isRedo) && (
							<Button
								type="button"
								size="sm"
								variant="ghost"
								data-testid="clear-focus-btn"
								className="min-h-11 px-2 text-xs text-[var(--text-secondary)] sm:min-h-8 sm:px-2.5"
								onClick={handleClearFocus}
							>
								<RotateCcwIcon aria-hidden="true" className="size-3.5" /> 回到今日全部安排
							</Button>
						)}
					</div>

					{/* 统计条在 DOM 中仅渲染一次：大屏收入页头同行，中窄屏自动落在标题下方单行显示。 */}
					<div className="order-last w-full lg:order-none lg:ml-auto lg:w-auto">
						<ReviewStatsStrip stats={snapshot.stats} />
					</div>

					<Button
						asChild
						variant="ghost"
						size="sm"
						className="min-h-11 shrink-0 px-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:min-h-8 sm:border sm:border-[var(--border-hairline)] sm:bg-[var(--bg-canvas)] sm:px-3 sm:text-sm sm:text-[var(--text-primary)] sm:hover:border-[var(--border-strong)]"
					>
						<Link href="/mistakes">查看错题本</Link>
					</Button>
				</header>

				<div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center md:justify-between">
					{/* 时间预算：单行等分紧凑分段条，完整保留 data-testid、aria-pressed 与非预设值（如 15/25 分钟），不让单个选项孤立换行。 */}
					<div
						className="inline-flex w-full min-w-0 items-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5 md:w-auto"
						role="group"
						aria-label="今日可用时长"
					>
						<span
							aria-hidden="true"
							className="inline-flex shrink-0 items-center gap-1 px-1.5 text-xs text-[var(--text-muted)] sm:px-2"
						>
							<ClockIcon className="size-3.5" />
							<span className="hidden sm:inline">时长</span>
						</span>
						<div className="isolate flex min-w-0 flex-1 items-center gap-0.5 md:flex-initial">
							{durationOptions.map((preset) => {
								const active = minutes === preset;
								return (
									<button
										key={preset}
										type="button"
										aria-pressed={active}
										aria-label={`${preset} 分钟`}
										data-testid={`minutes-${preset}`}
										className={cn(
											"relative lh-tabular inline-flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-center rounded-md px-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] sm:min-h-8 sm:px-2.5 md:flex-initial",
											active
												? "text-[var(--text-primary)]"
												: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
										)}
										onClick={() => void handleSelectMinutes(preset)}
									>
										{active && <StudySelectionMarker layoutId={durationLayoutId} className="ring-1 ring-[var(--border-strong)]" />}
									<span className="relative z-10">{preset}分</span>
									</button>
								);
							})}
						</div>
					</div>

					{/* 课程筛选与按需展开入口同行：下拉框保持在固定树位置且在容器内截断长课名，切课不丢焦点。 */}
					<div className="flex min-w-0 items-center gap-2 md:flex-initial">
						<div className="flex min-w-0 flex-1 items-center gap-2 md:flex-initial">
							<label
								htmlFor="review-course-filter"
								className="sr-only shrink-0 text-xs font-medium text-[var(--text-secondary)] sm:not-sr-only"
							>
								按课程筛选
							</label>
							<select
								id="review-course-filter"
								data-testid="review-course-select"
								value={courseId}
								onChange={(event) => void handleSelectCourse(event.target.value)}
								className="min-h-11 w-full min-w-0 max-w-full truncate rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-sm text-[var(--text-primary)] outline-none focus-visible:border-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40 sm:min-h-9 sm:w-auto sm:max-w-64 sm:px-3"
							>
								{hasStaleCourse && (
									<option value={courseId} disabled>
										已归档或不存在
									</option>
								)}
								<option value="">全部课程</option>
								{courseOptions.map((course) => (
									<option key={course.id} value={course.id}>
										{course.title}
									</option>
								))}
							</select>
						</div>

						{hasExamAgenda && (
							<ExamAgendaToggle
								panelId={agendaPanelId}
								expanded={agendaOpen && !agendaArchived}
								archived={agendaArchived}
								onToggle={() => {
									if (agendaArchived) return;
									setAgendaOpen((open) => !open);
								}}
							/>
						)}
					</div>
				</div>

				{hasExamAgenda && agendaCourse && agendaExamDate && (
					<ExamAgenda
						courseId={agendaCourse.id}
						examDate={agendaExamDate}
						courseMinutes={agendaCourse.minutes}
						minutes={minutes}
						timeZone={timeZone}
						archived={agendaArchived}
						refreshKey={agendaRefreshKey}
						fetchImpl={fetchImpl}
						hideTrigger
						panelId={agendaPanelId}
						expanded={agendaOpen && !agendaArchived}
						onExpandedChange={setAgendaOpen}
					/>
				)}

				{hasStaleCourse && (
					<div
						role="alert"
						data-testid="review-stale-course"
						className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3 py-2 text-xs text-[var(--semantic-stuck)]"
					>
						<span className="min-w-0 break-words">
							所选课程已归档或不存在，请重新选择仍在学的课程。
						</span>
						<Button
							type="button"
							variant="outline"
							size="sm"
							data-testid="review-stale-all-btn"
							className="min-h-11 sm:min-h-8"
							onClick={() => void handleSelectCourse("")}
						>
							查看全部课程
						</Button>
					</div>
				)}

				{loadError && (
					<p role="alert" className="min-w-0 break-words text-xs text-[var(--semantic-stuck)]">
						刷新安排时遇到问题：{loadError}（当前仍保留上次加载的内容）
					</p>
				)}
			</section>

			{!generatingFromAnswer && generateNotice}

			{/* 主体双栏：专注作答 + 队列栏；直达暂停题时只保留主区提示 */}
			<div className={cn("grid gap-6", !hidePausedQueueAside && "lg:grid-cols-[260px_minmax(0,1fr)]")}>
				{/* 主区：专注作答或结果小结 */}
				<section ref={workPanel} tabIndex={-1} className={cn("min-w-0 scroll-mt-4", !hidePausedQueueAside && "lg:col-start-2 lg:row-start-1")}>
					{showSummary ? (
						<RoundSummaryPanel
							queue={queue}
							records={completedRecords}
							questions={snapshot.questions}
							onOpen={openRoundItem}
							redoableWrongCount={redoableWrongCount}
							isRedo={isRedo}
							onRedoWrong={handleStartRedoWrong}
							onRefreshPlan={() => void handleRefreshPlan()}
						/>
					) : currentItem ? (
						currentItem.question ? (
							/* 场景 C：当前队列项已有题目 -> 零密钥直接 start + answer */
							<ReviewPracticeCard
								key={`${currentRoundId}:${currentItem.key}`}
								question={currentItem.question}
								topicTitle={currentItem.topicTitle}
								courseTitle={currentItem.courseTitle}
								courseId={currentItem.courseId}
								paused={activeQuestionPaused}
								stageLabel={currentItem.stageLabel}
								taskLabel={TASK_KIND_LABEL[currentItem.kind]}
								reason={currentItem.reason}
								lockedAttempt={recordsByKey[currentItem.key]?.attempt}
								hasNext={nextIndex >= 0}
								onAnswered={(attempt) => handleAnswered(currentRoundId, currentItem, attempt)}
								onReviewed={(attemptId, review) => handleReviewed(currentRoundId, currentItem.key, attemptId, review)}
								onContinue={handleContinue}
								onGenerateVariant={(question: PracticeQuestion, selfCheckAttemptId?: string) =>
									handleGenerateQuestion(question.topicId, question.id, selfCheckAttemptId)
								}
								generatingVariant={generating}
								variantNotice={generatingFromAnswer ? generateNotice : undefined}
								fetchImpl={fetchImpl}
							/>
						) : (
							/* 场景 D：当前知识点暂无题 -> 点击先 generate 再 start */
							<div
								data-testid="review-no-question-card"
								className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
							>
								<StatusBadge text={TASK_KIND_LABEL[currentItem.kind]} color="var(--text-secondary)" />
								<h2 className="font-ui mt-3 text-xl font-semibold text-[var(--text-primary)]">
									{currentItem.topicTitle}
								</h2>
								<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
									{currentItem.reason}
								</p>
								{focusedTopic && focusedTopicMaterialRef && (
									<ReviewTopicReading
										key={`${currentRoundId}:${currentItem.key}:${focusedTopicMaterialRef.id}:${focusedTopicMaterialRef.revision}:${focusedTopicMaterialRef.line}:${focusedTopicMaterialRef.page ?? ""}`}
										topicId={focusedTopic.id}
											topicTitle={focusedTopic.title}
										materialRef={focusedTopicMaterialRef}
										generating={generating}
										fetchImpl={fetchImpl}
									/>
								)}
								<div className="mt-5 flex flex-wrap items-center gap-3">
									<Button
										type="button"
										variant={focusedTopicMaterialRef ? "outline" : "default"}
										data-testid="review-generate-btn"
										className="min-h-11 sm:min-h-9"
										disabled={generating}
										onClick={() => void handleGenerateQuestion(currentItem.topicId)}
									>
										{generating ? (
											<Loader2Icon className="size-4 animate-spin" />
										) : (
											<SparklesIcon className="size-4" />
										)}
										生成一道练习题
									</Button>
									{(nextIndex >= 0 || completedRecords.length > 0) && (
										<Button
											type="button"
											variant="outline"
											className="min-h-11 sm:min-h-9"
											onClick={handleContinue}
											disabled={generating}
										>
											{nextIndex >= 0 ? "先跳过看下一项" : "查看本轮小结"}
										</Button>
									)}
								</div>
							</div>
						)
					) : showPausedNotice ? (
						<ReviewPausedNotice
							testId="review-paused-notice"
							courseLinkTestId="review-paused-course-link"
							courseId={pausedNoticeCourseId}
							title={
								focusedQuestionId
									? "指定题目已暂停"
									: focusedTopicId
										? "这个知识点的题目已暂停"
										: "有题目已暂停"
							}
						>
							{focusedQuestionId
								? "这道题已暂停，不会自动换成其他题目，也不计入今日复习；回课程恢复后再继续。"
								: focusedTopicId
									? "这个知识点的题目已暂停，不会被当成没题去生成新题，也不算进今日复习；回课程恢复后再继续。"
									: "有题目已暂停，先不算进今日复习和掌握记录；回课程恢复后再继续。"}
						</ReviewPausedNotice>
					) : (
						/* 场景 E：当前筛选下队列为空（但已有课程/知识点） */
						<div
							data-testid="review-queue-empty"
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
						>
							<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
								今天没有待复习任务
							</h2>
							<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
								可以挑一个知识点练习，或去错题本重做错题。
							</p>
							{currentCourseTopics.length > 0 && (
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
												disabled={generating}
												onClick={() => void handleGenerateQuestion(topic.id)}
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
				{/* 队列栏：桌面端在左；DOM 上排在主区之后，手机上题目先出现 */}
				{!hidePausedQueueAside && (
				<aside className="space-y-4 lg:col-start-1 lg:row-start-1 lg:sticky lg:top-6 lg:self-start">
					<section>
						<div className="flex items-center justify-between gap-2">
							<h2 className="font-ui text-sm font-semibold text-[var(--text-primary)]">
								{queueHeading}
							</h2>
							<span aria-hidden={queue.length > 0 || undefined} className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
								{completedRecords.length}/{queue.length}
							</span>
						</div>
						<StudyCompletionTrack key={currentRoundId} completed={completedRecords.length} total={queue.length} label="本轮复习完成进度" />

						{queue.length === 0 ? (
							<p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
								{showPausedNotice
									? "暂停的题目先不计入今天的复习，回课程恢复后继续。"
									: "当前筛选下今天没有要练的题。"}
							</p>
						) : (
							<ol className="mt-3 space-y-1.5" data-testid="review-queue-list">
								{queue.map((item, idx) => {
									const record = recordsByKey[item.key];
									const isCurrent = !showSummary && idx === safeIndex;
									const check = pendingReview(record?.attempt);
									return (
										<li key={item.key}>
											<button
												type="button"
												data-testid={`queue-item-${idx}`}
												aria-current={isCurrent ? "step" : undefined}
												disabled={generating}
												onClick={() => openRoundItem(idx)}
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
													<div className="flex items-start justify-between gap-2">
														<span className="min-w-0 break-words text-sm font-medium text-[var(--text-primary)]">
															{item.topicTitle}
														</span>
														{check ? (
															<AlertCircleIcon className="size-3.5 shrink-0 text-[var(--semantic-stuck)]" aria-label={check} />
														) : record ? (
															record.attempt.correct ? (
																<CheckCircle2Icon className="size-3.5 shrink-0 text-[var(--semantic-mastered)]" aria-label="已答对" />
															) : (
																<XCircleIcon className="size-3.5 shrink-0 text-[var(--semantic-stuck)]" aria-label="需要重做" />
															)
														) : null}
													</div>
													<div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-[var(--text-muted)]">
														<span className="min-w-0 break-words">{TASK_KIND_LABEL[item.kind]}</span>
														<span className="lh-tabular shrink-0 font-mono whitespace-nowrap">{item.minutes} 分钟</span>
													</div>
												</div>
											</button>
										</li>
									);
								})}
							</ol>
						)}
					</section>
				</aside>
				)}
			</div>
		</div>
	);
}

function pendingReview(attempt?: GradedAttempt) {
	const review = parseReasoningReview(attempt?.reasoningReview);
	if (!review || review.judgment === "sound") return attempt?.guessed && attempt.correct ? "这题猜对了，再核对一下思路" : null;
	if (review.judgment === "concept" && attempt?.correct) return "选项正确，思路还需核对";
	return REASONING_REVIEW_JUDGMENT_LABEL[review.judgment];
}

function RoundSummaryPanel({
	queue,
	records,
	questions,
	onOpen,
	redoableWrongCount,
	isRedo,
	onRedoWrong,
	onRefreshPlan,
}: {
	queue: ReviewQueueItem[];
	records: CompletedRecord[];
	questions: readonly PracticeQuestion[];
	onOpen: (index: number) => void;
	redoableWrongCount: number;
	isRedo: boolean;
	onRedoWrong: () => void;
	onRefreshPlan: () => void;
}) {
	const summary = summarizeCompletedRecords(records);
	const byKey = new Map(records.map(record => [record.itemKey, record.attempt]));
	const latest = new Map(questions.map(question => [question.id, question]));
	const checks: { index: number; title: string; label: string }[] = [];
	const correct = { none: 0, hint: 0, solution: 0, repeat: 0, guess: 0 };
	const pending: number[] = [];
	let paused = 0;
	let missing = 0;
	let unavailable = 0;
	queue.forEach((item, index) => {
		const attempt = byKey.get(item.key);
		if (attempt) {
			if (attempt.correct) correct[attempt.guessed ? "guess" : attempt.assistance]++;
			const label = pendingReview(attempt);
			if (label) checks.push({ index, title: item.topicTitle, label });
		} else if (!item.question) missing++;
		else if (!latest.has(item.question.id)) unavailable++;
		else if (isQuestionPaused(latest.get(item.question.id))) paused++;
		else pending.push(index);
	});
	const remaining = [
		pending.length && `${pending.length} 题未提交`,
		missing && `${missing} 个知识点暂无题目`,
		paused && `${paused} 题已暂停`,
		unavailable && `${unavailable} 题暂不可用`,
	].filter(Boolean).join("，");
	const breakdown = [
		correct.none && `无帮助选对 ${correct.none} 题`,
		correct.guess && `猜对 ${correct.guess} 题，尚需独立验证`,
		correct.hint && `用提示或查原文后答对 ${correct.hint} 题`,
		correct.solution && `看解法后答对 ${correct.solution} 题`,
		correct.repeat && `24 小时内重做后答对 ${correct.repeat} 题`,
	].filter(Boolean);
	const disputed = records.some(record => record.attempt.reasoningReview?.judgment === "reference");
	return (
		<section
			data-testid="review-round-summary"
			className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6"
		>
			<h2 className="font-ui text-xl font-semibold text-[var(--text-primary)]">
				{remaining ? "本轮小结" : isRedo ? "本轮错题重做完成" : "本轮复习完成"}
			</h2>
			{remaining && <p className="mt-2 text-sm font-medium text-[var(--text-primary)]">{remaining}。</p>}
			<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
				共提交 <span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">{summary.total}</span> 题，答对{" "}
				<span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">{summary.correctCount}</span> 题，{remaining && "已提交题目"}正确率{" "}
				<span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">{summary.accuracy}%</span>。
			</p>
			{breakdown.length > 0 && (
				<ul className="lh-tabular mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-[var(--text-secondary)]">
					{breakdown.map(label => <li key={label}>{label}</li>)}
				</ul>
			)}
			{disputed && <p className="mt-2 text-sm text-[var(--text-secondary)]">成绩暂按题库记录，请对照原题或教材。</p>}
			{checks.length > 0 && (
				<ul className="mt-4 divide-y divide-[var(--border-hairline)] border-y border-[var(--border-hairline)]">
					{checks.map(({ index, title, label }) => (
						<li key={index}>
							<button type="button" data-testid={`summary-check-${index}`} onClick={() => onOpen(index)}
								className="flex min-h-11 w-full items-center gap-2 py-2.5 text-left text-sm hover:bg-[var(--bg-hover)]">
								<span className="min-w-0 flex-1 break-words">
									<span className="font-medium text-[var(--text-primary)]">第 {index + 1} 题 · {title}</span>
									<span className="mt-0.5 block text-[var(--text-secondary)]">{label}</span>
								</span>
								<span className="shrink-0 text-[var(--text-primary)]">回看</span>
								<ArrowRightIcon className="size-4 shrink-0" aria-hidden="true" />
							</button>
						</li>
					))}
				</ul>
			)}

			<div className="mt-5 flex flex-wrap items-center gap-3">
				{pending.length > 0 && (
					<Button type="button" data-testid="summary-resume-btn" className="min-h-11 sm:min-h-9" onClick={() => onOpen(pending[0]!)}>
						继续未答题 <ArrowRightIcon className="size-4" />
					</Button>
				)}
				{redoableWrongCount > 0 && (
					<Button
						type="button"
						variant={pending.length > 0 || disputed ? "outline" : "default"}
						data-testid="summary-redo-wrong-btn"
						className="min-h-11 sm:min-h-9"
						onClick={onRedoWrong}
					>
						<RotateCcwIcon className="size-4" /> 重做这 {redoableWrongCount} 道错题
					</Button>
				)}
				<Button
					type="button"
					variant={pending.length > 0 || redoableWrongCount > 0 || checks.length > 0 ? "outline" : "default"}
					className="min-h-11 sm:min-h-9"
					onClick={onRefreshPlan}
				>
					<RefreshCwIcon className="size-4" /> 刷新最新安排
				</Button>
				<Button asChild variant="ghost" className="min-h-11 sm:min-h-9">
					<Link href="/mistakes">前往错题本</Link>
				</Button>
			</div>
		</section>
	);
}

function ReviewCompactHeader() {
	return (
		<header className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-2.5 md:pb-3">
			<h1 className="font-ui text-lg font-semibold text-[var(--text-primary)] sm:text-xl md:text-2xl">
				今日复习
			</h1>
			<Button asChild variant="outline" size="sm" className="min-h-11 shrink-0 sm:min-h-8">
				<Link href="/mistakes">查看错题本</Link>
			</Button>
		</header>
	);
}

function ReviewStatsStrip({ stats }: { stats: ReviewSnapshot["stats"] }) {
	return (
		<dl className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--text-secondary)] sm:gap-x-4">
			<div className="flex items-baseline gap-1">
				<dt>待复习</dt>
				<dd className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">{stats.due}</dd>
			</div>
			<div className="flex items-baseline gap-1">
				<dt>今日掌握</dt>
				<dd className="lh-tabular font-mono font-semibold text-[var(--semantic-mastered)]">
					{stats.masteredToday}
				</dd>
			</div>
			<div
				className="flex items-baseline gap-1"
				title="今天独立答对原错题的题数；订正后仍需后续复习巩固才算解决"
			>
				<dt>今日订正</dt>
				<dd className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">
					{stats.correctedToday}
				</dd>
			</div>
			{/* stats.openErrors 统计所有未解决错题（含待订正和已订正待复习），刚独立订正后仍计入其中直到稳定掌握。 */}
			<div
				data-testid="review-stats-open-errors"
				className="flex items-baseline gap-1"
				title="含待订正和已订正待复习的错题，稳定掌握后才算解决"
			>
				<dt>
					未解决错题
					<span className="sr-only">（含待订正和已订正待复习）</span>
				</dt>
				<dd className="lh-tabular font-mono font-semibold text-[var(--semantic-stuck)]">
					<Link
						href="/mistakes"
						title="查看错题本（未解决错题含待订正和已订正待复习）"
						aria-label={`未解决错题 ${stats.openErrors} 道（含待订正和已订正待复习），查看错题本`}
						className="hover:underline"
					>
						{stats.openErrors}
					</Link>
				</dd>
			</div>
		</dl>
	);
}
