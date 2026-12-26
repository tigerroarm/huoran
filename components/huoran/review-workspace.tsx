"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	ClockIcon,
	FileCheck2Icon,
	Loader2Icon,
	LockIcon,
	RefreshCwIcon,
	RotateCcwIcon,
	SparklesIcon,
	XCircleIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import type { GradedAttempt, LearningSnapshot, PracticeQuestion } from "@/src/core";
import { cn } from "@/lib/utils";
import {
	fetchLearningSnapshot,
	resolveClientTimeZone,
	sendLearningCommand,
} from "./review-api";
import {
	ASSISTANCE_LABEL,
	DURATION_PRESETS,
	TASK_KIND_LABEL,
	buildRedoQueue,
	buildReviewQueue,
	formatOptionLetter,
	isTrulyEmptySnapshot,
	summarizeCompletedRecords,
	type CompletedRecord,
	type ReviewMode,
	type ReviewQuery,
	type ReviewQueueItem,
} from "./review-model";
import { ReviewPracticeCard } from "./review-practice-card";

export interface ReviewWorkspaceProps {
	initialQuery?: ReviewQuery;
	/** 便于测试注入初始快照或跳过首屏网络等待；生产页面默认走实时 GET /api/huoran/learning。 */
	initialSnapshot?: LearningSnapshot;
	fetchImpl?: typeof fetch;
}

interface ReviewRound {
	id: number;
	queue: ReviewQueueItem[];
	isRedo: boolean;
	examCourseId?: string;
}

interface ReviewQueueContext {
	mode: ReviewMode;
	courseId: string;
	topicId?: string;
	questionId?: string;
}

/** 模拟考试始终绑定一门具体课程；课程列表变化时回退到首门课，避免跨课混题。 */
function resolveExamCourseId(snapshot: LearningSnapshot | null, courseId: string): string | undefined {
	if (!snapshot) return courseId || undefined;
	if (courseId && snapshot.courses.some((course) => course.id === courseId)) return courseId;
	return snapshot.courses[0]?.id;
}

function buildQueueForContext(snapshot: LearningSnapshot, context: ReviewQueueContext) {
	const examCourseId = context.mode === "exam" ? resolveExamCourseId(snapshot, context.courseId) : undefined;
	const queue = buildReviewQueue(snapshot, {
		mode: context.mode,
		courseId: context.mode === "exam" ? examCourseId : context.courseId || undefined,
		topicId: context.mode === "exam" ? undefined : context.topicId,
		questionId: context.mode === "exam" ? undefined : context.questionId,
	});
	return { queue, examCourseId };
}

/**
 * 豁然 · 今日复习与模拟考试工作台。
 * - 默认加载 GET /api/huoran/learning?timeZone=...&minutes=...&courseId=...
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
	const [focusedTopicId, setFocusedTopicId] = useState<string | undefined>(initialTopicId);
	const [focusedQuestionId, setFocusedQuestionId] = useState<string | undefined>(initialQuestionId);

	const [snapshot, setSnapshot] = useState<LearningSnapshot | null>(initialSnapshot ?? null);
	const [loading, setLoading] = useState<boolean>(!initialSnapshot);
	const [loadError, setLoadError] = useState<string | null>(null);

	const [activeIndex, setActiveIndex] = useState<number>(0);

	// 按 item.key 记录本轮或本场考试已提交的结果（锁定不再修改）
	const [recordsByKey, setRecordsByKey] = useState<Record<string, CompletedRecord>>({});
	const [roundFinished, setRoundFinished] = useState<boolean>(false);
	const [examSubmitted, setExamSubmitted] = useState<boolean>(false);

	const [generating, setGenerating] = useState<boolean>(false);
	const [generateError, setGenerateError] = useState<string | null>(null);

	const nextRoundIdRef = useRef(1);
	const roundRef = useRef<ReviewRound | null>(null);
	const snapshotRef = useRef<LearningSnapshot | null>(initialSnapshot ?? null);
	const recordsRef = useRef<Record<string, CompletedRecord>>({});
	const touchedRef = useRef(false);
	const contextVersionRef = useRef(0);
	const generationSeqRef = useRef(0);
	const generatingRef = useRef(false);
	const snapshotSeqRef = useRef(0);
	const loadingSeqRef = useRef(0);

	// 当前轮队列一旦建立就冻结；后台快照只更新统计或供显式下一轮使用。
	const [round, setRound] = useState<ReviewRound | null>(() => {
		if (!initialSnapshot) return null;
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
			examCourseId: built.examCourseId,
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
		setRoundFinished(false);
		setExamSubmitted(false);
		setGenerateError(null);
		return value;
	};

	const cancelPendingGenerate = () => {
		generationSeqRef.current += 1;
		generatingRef.current = false;
		setGenerating(false);
	};

	type SnapshotResult =
		| { status: "ok"; data: LearningSnapshot }
		| { status: "stale" }
		| { status: "error"; message: string };

	/**
	 * 读取最新快照并按请求序号应用，迟到响应直接丢弃。
	 * 约束：只更新 snapshot（统计与下一轮来源），不会改写已经冻结的当前轮队列。
	 */
	const fetchAndApplySnapshot = async (
		params: { minutes: number; courseId?: string },
		options?: { showLoading?: boolean; silentError?: boolean },
	): Promise<SnapshotResult> => {
		const seq = ++snapshotSeqRef.current;
		if (options?.showLoading) {
			loadingSeqRef.current = seq;
			setLoading(true);
		}
		if (!options?.silentError) setLoadError(null);
		try {
			const data = await fetchLearningSnapshot({
				timeZone,
				minutes: params.minutes,
				courseId: params.courseId || undefined,
				fetchImpl,
			});
			if (seq !== snapshotSeqRef.current) return { status: "stale" };
			snapshotRef.current = data;
			setSnapshot(data);
			setLoadError(null);
			return { status: "ok", data };
		} catch (error) {
			if (seq !== snapshotSeqRef.current) return { status: "stale" };
			const message = error instanceof Error ? error.message : "加载复习安排失败，请重试。";
			if (!options?.silentError) setLoadError(message);
			return { status: "error", message };
		} finally {
			if (options?.showLoading && loadingSeqRef.current === seq) {
				loadingSeqRef.current = 0;
				setLoading(false);
			}
		}
	};

	useEffect(() => {
		if (initialSnapshot) return;
		void (async () => {
			const result = await fetchAndApplySnapshot(
				{ minutes: initialMinutes, courseId: initialCourseId || undefined },
				{ showLoading: true },
			);
			if (result.status !== "ok") return;
			const built = buildQueueForContext(result.data, {
				mode: initialMode,
				courseId: initialCourseId,
				topicId: initialTopicId,
				questionId: initialQuestionId,
			});
			applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
		})();
		// 仅在首次挂载时按初始参数拉取，后续切换时间/课程由事件处理器显式触发，避免双请求
	}, []);

	// 冻结轮优先展示自己的课程范围，避免后台快照切换课程或清空列表时影响当前考试。
	const effectiveExamCourseId =
		mode === "exam" ? (round?.examCourseId ?? resolveExamCourseId(snapshot, courseId)) : undefined;

	const activeExamCourse = useMemo(() => {
		if (!effectiveExamCourseId || !snapshot) return undefined;
		return snapshot.courses.find((course) => course.id === effectiveExamCourseId);
	}, [effectiveExamCourseId, snapshot]);

	const activeExamCourseTitle =
		activeExamCourse?.title
		?? round?.queue.find((item) => item.courseTitle)?.courseTitle
		?? "当前课程";

	const queue = round?.queue ?? [];
	const isRedo = round?.isRedo ?? false;
	const currentRoundId = round?.id ?? -1;
	const safeIndex = queue.length > 0 ? Math.min(activeIndex, queue.length - 1) : 0;
	const currentItem = queue[safeIndex];

	const completedRecords = useMemo(
		() =>
			queue
				.map((item) => recordsByKey[item.key])
				.filter((record): record is CompletedRecord => Boolean(record)),
		[queue, recordsByKey],
	);

	const summary = useMemo(() => summarizeCompletedRecords(completedRecords), [completedRecords]);

	const examUnansweredCount =
		mode === "exam" ? queue.filter((item) => !recordsByKey[item.key]).length : 0;
	// 交卷即揭晓解析且不可再答：还有漏题时只引导去补答，全部答完才出现交卷动作。
	const examContinueLabel =
		mode !== "exam"
			? undefined
			: examUnansweredCount > 0
				? "继续下一道未答题"
				: "交卷并查看解析";

	const handleReload = async () => {
		cancelPendingGenerate();
		const version = ++contextVersionRef.current;
		const result = await fetchAndApplySnapshot(
			{ minutes, courseId: courseId || undefined },
			{ showLoading: true },
		);
		if (result.status !== "ok" || version !== contextVersionRef.current) return;
		const built = buildQueueForContext(result.data, {
			mode,
			courseId,
			topicId: focusedTopicId,
			questionId: focusedQuestionId,
		});
		applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
	};

	const handleSelectMinutes = async (nextMinutes: number) => {
		if (nextMinutes === minutes) return;
		cancelPendingGenerate();
		const version = ++contextVersionRef.current;
		setMinutes(nextMinutes);
		const refreshCourseId =
			mode === "exam" ? (roundRef.current?.examCourseId ?? (courseId || undefined)) : (courseId || undefined);
		const current = snapshotRef.current;
		if (current) {
			const built = buildQueueForContext(current, {
				mode,
				courseId: refreshCourseId ?? "",
				topicId: focusedTopicId,
				questionId: focusedQuestionId,
			});
			applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
		}
		const result = await fetchAndApplySnapshot(
			{ minutes: nextMinutes, courseId: refreshCourseId },
			{ silentError: false },
		);
		if (result.status !== "ok" || version !== contextVersionRef.current || touchedRef.current) return;
		const built = buildQueueForContext(result.data, {
			mode,
			courseId: refreshCourseId ?? "",
			topicId: focusedTopicId,
			questionId: focusedQuestionId,
		});
		applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
	};

	const handleSelectCourse = async (nextCourseId: string) => {
		cancelPendingGenerate();
		const version = ++contextVersionRef.current;
		setCourseId(nextCourseId);
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		const current = snapshotRef.current;
		if (current) {
			const built = buildQueueForContext(current, {
				mode,
				courseId: nextCourseId,
				topicId: undefined,
				questionId: undefined,
			});
			applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
		}
		const result = await fetchAndApplySnapshot(
			{ minutes, courseId: nextCourseId || undefined },
			{ silentError: false },
		);
		if (result.status !== "ok" || version !== contextVersionRef.current || touchedRef.current) return;
		const built = buildQueueForContext(result.data, {
			mode,
			courseId: nextCourseId,
			topicId: undefined,
			questionId: undefined,
		});
		applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
	};

	const handleSwitchMode = (nextMode: ReviewMode) => {
		if (nextMode === mode) return;
		cancelPendingGenerate();
		contextVersionRef.current += 1;
		const current = snapshotRef.current;
		let nextCourseId = courseId;
		if (nextMode === "exam") {
			const targetCourseId = resolveExamCourseId(current, courseId);
			if (targetCourseId && targetCourseId !== courseId) {
				nextCourseId = targetCourseId;
				setCourseId(targetCourseId);
			}
		}
		setMode(nextMode);
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		if (current) {
			const built = buildQueueForContext(current, {
				mode: nextMode,
				courseId: nextCourseId,
				topicId: undefined,
				questionId: undefined,
			});
			applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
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
		setRecordsByKey(recordsRef.current);
		// 后台刷新快照只用于统计或下一轮；当前轮队列与反馈保持冻结。
		const requestSeq = ++snapshotSeqRef.current;
		// 与初始筛选保持一致取快照；考试队列本身已冻结在本课程，不依赖这次响应过滤。
		const refreshCourseId = courseId || undefined;
		void fetchLearningSnapshot({
			timeZone,
			minutes,
			courseId: refreshCourseId,
			fetchImpl,
		})
			.then((fresh) => {
				if (requestSeq !== snapshotSeqRef.current) return;
				if (roundRef.current?.id !== roundId) return;
				snapshotRef.current = fresh;
				setSnapshot(fresh);
			})
			.catch(() => {
				// 静默忽略后台统计刷新失败，主流程已成功落库
			});
	};

	const handleContinue = () => {
		touchedRef.current = true;
		if (mode === "exam") {
			// 先去还没作答的题（先往后找，再回头找），避免前面有漏答时在最后一题被静默交卷。
			const firstUnanswered = (from: number, to: number) =>
				queue.findIndex((item, idx) => idx >= from && idx < to && !recordsByKey[item.key]);
			const nextUnansweredIndex = [
				firstUnanswered(safeIndex + 1, queue.length),
				firstUnanswered(0, safeIndex),
			].find((idx) => idx >= 0);
			if (nextUnansweredIndex !== undefined) {
				setActiveIndex(nextUnansweredIndex);
				return;
			}
			// 全部作答完毕 -> 直接交卷，不再穿过已锁定的题；交卷后揭晓整场成绩与逐题解析。
			setExamSubmitted(true);
			return;
		}

		if (safeIndex < queue.length - 1) {
			setActiveIndex(safeIndex + 1);
		} else {
			setRoundFinished(true);
		}
	};

	/**
	 * 无题时生成新题，或针对某题生成变式题：
	 * 严格遵循“先 POST generate -> 拿到 questionId -> 刷新快照获取题目详情 -> 切换焦点自动 start”流程。
	 */
	const handleGenerateQuestion = async (topicId: string, variantOf?: string) => {
		if (generatingRef.current) return;
		generatingRef.current = true;
		setGenerating(true);
		setGenerateError(null);
		const token = ++generationSeqRef.current;
		const version = contextVersionRef.current;
		const refreshCourseId =
			mode === "exam" ? (roundRef.current?.examCourseId ?? (courseId || undefined)) : (courseId || undefined);
		try {
			const result = await sendLearningCommand(
				{
					action: "generate",
					topicId,
					...(variantOf ? { variantOf } : {}),
				},
				fetchImpl,
			);
			if (token !== generationSeqRef.current) return;
			if (!result.questionId) {
				setGenerateError("题目生成返回为空，请重试。");
				return;
			}
			const fetched = await fetchAndApplySnapshot(
				{ minutes, courseId: refreshCourseId },
				{ silentError: true },
			);
			if (token !== generationSeqRef.current) return;
			if (fetched.status === "stale") return;
			if (fetched.status === "error") {
				setGenerateError(fetched.message || "题目已生成，但刷新题库失败，请重试。");
				return;
			}
			if (version !== contextVersionRef.current) return;
			setMode("review");
			setFocusedTopicId(undefined);
			setFocusedQuestionId(result.questionId);
			const built = buildQueueForContext(fetched.data, {
				mode: "review",
				courseId,
				topicId: undefined,
				questionId: result.questionId,
			});
			applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
		} catch (error) {
			if (token !== generationSeqRef.current) return;
			setGenerateError(error instanceof Error ? error.message : "生成练习题失败，请稍后重试。");
		} finally {
			if (token === generationSeqRef.current) {
				generatingRef.current = false;
				setGenerating(false);
			}
		}
	};

	const handleRefreshPlan = async () => {
		cancelPendingGenerate();
		const version = ++contextVersionRef.current;
		const refreshCourseId =
			mode === "exam" ? (roundRef.current?.examCourseId ?? (courseId || undefined)) : (courseId || undefined);
		const current = snapshotRef.current;
		if (current) {
			const built = buildQueueForContext(current, {
				mode,
				courseId: refreshCourseId ?? "",
				topicId: focusedTopicId,
				questionId: focusedQuestionId,
			});
			applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
		}
		const result = await fetchAndApplySnapshot(
			{ minutes, courseId: refreshCourseId },
			{ silentError: false },
		);
		if (result.status !== "ok" || version !== contextVersionRef.current || touchedRef.current) return;
		const built = buildQueueForContext(result.data, {
			mode,
			courseId: refreshCourseId ?? "",
			topicId: focusedTopicId,
			questionId: focusedQuestionId,
		});
		applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
	};

	const handleStartRedoWrong = () => {
		const latestSnapshot = snapshotRef.current;
		if (!latestSnapshot) return;
		const nextRedo = buildRedoQueue(completedRecords, latestSnapshot);
		if (nextRedo.length === 0) return;
		cancelPendingGenerate();
		contextVersionRef.current += 1;
		setMode("review");
		applyRound({ queue: nextRedo, isRedo: true, examCourseId: undefined });
	};

	const handleClearFocus = () => {
		cancelPendingGenerate();
		contextVersionRef.current += 1;
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		const current = snapshotRef.current;
		if (!current) return;
		const refreshCourseId =
			mode === "exam" ? (roundRef.current?.examCourseId ?? (courseId || undefined)) : (courseId || undefined);
		const built = buildQueueForContext(current, {
			mode,
			courseId: refreshCourseId ?? "",
			topicId: undefined,
			questionId: undefined,
		});
		applyRound({ queue: built.queue, isRedo: false, examCourseId: built.examCourseId });
	};

	const handleRetakeExam = () => {
		const activeRound = roundRef.current;
		if (!activeRound) return;
		cancelPendingGenerate();
		contextVersionRef.current += 1;
		applyRound({
			queue: activeRound.queue,
			isRedo: false,
			examCourseId: activeRound.examCourseId,
		});
	};

	// 首屏加载占位，保留页面框架不抖动
	if (loading && !snapshot) {
		return (
			<div className="mt-6 flex items-center gap-2 py-10 text-sm text-[var(--text-secondary)]" role="status">
				<Loader2Icon className="size-4 animate-spin text-[var(--text-muted)]" />
				<p>正在读取今日复习安排…</p>
			</div>
		);
	}

	if (loadError && !snapshot) {
		return (
			<div
				role="alert"
				data-testid="review-load-error"
				className="mt-6 max-w-xl py-6"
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
		);
	}

	// 真空态：尚无任何课程与题目，明确引导前往 /courses 或 /demo。
	// 当前轮含真实题目或已有作答记录时保留现场：后台快照变空或换题不能清掉反馈与小结。
	const hasFrozenWork =
		completedRecords.length > 0 || roundFinished || queue.some((item) => Boolean(item.question));
	if (snapshot && isTrulyEmptySnapshot(snapshot) && !hasFrozenWork) {
		return (
			<section
				data-testid="review-empty-state"
				className="mt-6 max-w-xl py-6"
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
		);
	}

	if (!snapshot) return null;

	const currentCourseTopics = snapshot.topics.filter((topic) => {
		if (mode === "exam") {
			return !effectiveExamCourseId || topic.courseId === effectiveExamCourseId;
		}
		return !courseId || topic.courseId === courseId;
	});

	return (
		<div className="mt-6 space-y-4">
			{/* 顶部控制条：模式切换、时间预算（可缩短）、课程筛选与今日进度；不再包一层卡片，让题目成为页面唯一的主表面。 */}
			<section
				aria-label="复习筛选与控制"
				className="flex flex-col gap-3 border-b border-[var(--border-hairline)] pb-4"
			>
				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					{/* 模式切换：今日复习 / 模拟考试 */}
					<div className="flex flex-wrap items-center gap-2" role="group" aria-label="复习模式">
						<Button
							type="button"
							size="sm"
							variant={mode === "review" ? "default" : "outline"}
							data-testid="mode-review-btn"
							className="min-h-11 sm:min-h-9"
							onClick={() => handleSwitchMode("review")}
						>
							今日复习
						</Button>
						<Button
							type="button"
							size="sm"
							variant={mode === "exam" ? "default" : "outline"}
							data-testid="mode-exam-btn"
							className="min-h-11 sm:min-h-9"
							disabled={snapshot.courses.length === 0}
							onClick={() => handleSwitchMode("exam")}
						>
							<FileCheck2Icon className="size-3.5" /> 本课模拟考试
						</Button>
						{(focusedTopicId || focusedQuestionId || isRedo) && (
							<Button
								type="button"
								size="sm"
								variant="ghost"
								data-testid="clear-focus-btn"
								className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
								onClick={handleClearFocus}
							>
								<RotateCcwIcon className="size-3.5" /> 回到今日全部安排
							</Button>
						)}
					</div>

					{/* 考试期间不显示：后台刷新的“未解决错题/今日订正”会随作答变化，等于提前泄露对错。 */}
					{mode === "review" && <ReviewStatsStrip stats={snapshot.stats} />}
				</div>

				<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
					{/* 时间预算：允许随时缩短今日安排 */}
					{mode === "review" ? (
						<div className="flex flex-wrap items-center gap-2" role="group" aria-label="今日可用时长">
							<span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
								<ClockIcon className="size-3.5" /> 今日时长
							</span>
							{DURATION_PRESETS.map((preset) => {
								const active = minutes === preset;
								return (
									<Button
										key={preset}
										type="button"
										size="sm"
										variant={active ? "secondary" : "ghost"}
										aria-pressed={active}
										data-testid={`minutes-${preset}`}
										className={cn(
											"min-h-11 lh-tabular sm:min-h-8",
											active
												? "border-[var(--border-strong)] bg-[var(--bg-canvas)] font-semibold text-[var(--text-primary)]"
												: "text-[var(--text-secondary)]",
										)}
										onClick={() => void handleSelectMinutes(preset)}
									>
										{preset} 分钟
									</Button>
								);
							})}
						</div>
					) : (
						<p className="lh-tabular text-xs text-[var(--text-secondary)]" data-testid="exam-scope-banner">
							<strong className="font-semibold text-[var(--text-primary)]">
								{activeExamCourseTitle}
							</strong>{" "}
							· 模拟考试 {queue.length} 道题 · 已答 {completedRecords.length}/{queue.length}
						</p>
					)}

					{/* 课程筛选 */}
					<div className="flex items-center gap-2">
						<label htmlFor="review-course-filter" className="text-xs font-medium text-[var(--text-secondary)]">
							{mode === "exam" ? "考试课程" : "按课程筛选"}
						</label>
						<select
							id="review-course-filter"
							data-testid="review-course-select"
							value={mode === "exam" ? effectiveExamCourseId ?? "" : courseId}
							onChange={(event) => void handleSelectCourse(event.target.value)}
							className="min-h-11 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-sm text-[var(--text-primary)] outline-none focus-visible:border-[var(--accent-primary)] sm:min-h-9"
						>
							{mode === "review" && <option value="">全部课程</option>}
							{mode === "exam" && effectiveExamCourseId && !snapshot.courses.some((course) => course.id === effectiveExamCourseId) && (
								<option value={effectiveExamCourseId}>{activeExamCourseTitle}</option>
							)}
							{snapshot.courses.map((course) => (
								<option key={course.id} value={course.id}>
									{course.title}
								</option>
							))}
						</select>
					</div>
				</div>

				{loadError && (
					<p role="alert" className="text-xs text-[var(--semantic-stuck)]">
						刷新安排时遇到问题：{loadError}（当前仍保留上次加载的内容）
					</p>
				)}
			</section>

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

			{/* 主体双栏：专注作答 + 执行队列 */}
			<div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
				{/* 主区：专注作答或结果小结 */}
				<section className="min-w-0 lg:col-start-2 lg:row-start-1">
					{/* 场景 A：模拟考试已交卷 -> 统一公布成绩与逐题解析 */}
					{mode === "exam" && examSubmitted ? (
						<ExamReportPanel
							courseTitle={activeExamCourseTitle}
							queue={queue}
							recordsByKey={recordsByKey}
							summary={summary}
							onRedoWrong={handleStartRedoWrong}
							onRetake={handleRetakeExam}
						/>
					) : roundFinished ? (
						/* 场景 B：本轮常规复习完成小结 */
						<RoundSummaryPanel
							summary={summary}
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
								stageLabel={currentItem.stageLabel}
								taskLabel={TASK_KIND_LABEL[currentItem.kind]}
								reason={currentItem.reason}
								examMode={mode === "exam"}
								lockedAttempt={recordsByKey[currentItem.key]?.attempt}
								hasNext={safeIndex < queue.length - 1}
								continueLabel={examContinueLabel}
								onAnswered={(attempt) => handleAnswered(currentRoundId, currentItem, attempt)}
								onContinue={handleContinue}
								onGenerateVariant={
									mode === "exam"
										? undefined
										: (question: PracticeQuestion) =>
												handleGenerateQuestion(question.topicId, question.id)
								}
								generatingVariant={generating}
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
								<div className="mt-5 flex flex-wrap items-center gap-3">
									<Button
										type="button"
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
									{safeIndex < queue.length - 1 && (
										<Button
											type="button"
											variant="outline"
											className="min-h-11 sm:min-h-9"
											onClick={handleContinue}
										>
											先跳过看下一项
										</Button>
									)}
								</div>
							</div>
						)
					) : (
						/* 场景 E：当前筛选下队列为空（但已有课程/知识点） */
						<div
							data-testid="review-queue-empty"
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
						>
							<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
								{mode === "exam" ? "当前课程没有可考题目" : "今天没有待复习任务"}
							</h2>
							<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
								{mode === "exam"
									? "先为知识点生成题目，或换一门有题库的课程。"
									: "可以挑一个知识点练习，或去错题本重做错题。"}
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
				<aside className="space-y-4 lg:col-start-1 lg:row-start-1 lg:sticky lg:top-6 lg:self-start">
					<section>
						<div className="flex items-center justify-between gap-2">
							<h2 className="font-ui text-sm font-semibold text-[var(--text-primary)]">
								{isRedo
									? "错题复做"
									: mode === "exam"
										? "考试题目"
										: `今日安排 · 约 ${snapshot.minutes} 分钟`}
							</h2>
							<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
								{completedRecords.length}/{queue.length}
							</span>
						</div>

						{queue.length === 0 ? (
							<p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
								{mode === "exam"
									? "当前课程题库暂无可考题目。"
									: "当前筛选条件下今日没有待执行任务。"}
							</p>
						) : (
							<ol className="mt-3 space-y-1.5" data-testid="review-queue-list">
								{queue.map((item, idx) => {
									const record = recordsByKey[item.key];
									const isCurrent = !roundFinished && !examSubmitted && idx === safeIndex;
									return (
										<li key={item.key}>
											<button
												type="button"
												data-testid={`queue-item-${idx}`}
												aria-current={isCurrent ? "step" : undefined}
												onClick={() => {
													setActiveIndex(idx);
													setRoundFinished(false);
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
															mode === "exam" && !examSubmitted ? (
																<LockIcon className="size-3.5 shrink-0 text-[var(--text-muted)]" aria-label="已锁定" />
															) : record.attempt.correct ? (
																<CheckCircle2Icon className="size-3.5 shrink-0 text-[var(--semantic-mastered)]" aria-label="已答对" />
															) : (
																<XCircleIcon className="size-3.5 shrink-0 text-[var(--semantic-stuck)]" aria-label="需复做" />
															)
														) : null}
													</div>
													<div className="mt-1 flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
														<span>{TASK_KIND_LABEL[item.kind]}</span>
														<span className="lh-tabular font-mono">{item.minutes}m</span>
													</div>
												</div>
											</button>
										</li>
									);
								})}
							</ol>
						)}

						{/* 模拟考试随时交卷按钮 */}
						{mode === "exam" && queue.length > 0 && !examSubmitted && (
							<div className="mt-4">
								<Button
									type="button"
									variant="outline"
									data-testid="exam-finish-btn"
									className="min-h-11 w-full sm:min-h-9"
									disabled={completedRecords.length === 0}
									onClick={() => setExamSubmitted(true)}
								>
									交卷（已答 {completedRecords.length}/{queue.length}）
								</Button>
							</div>
						)}
					</section>
				</aside>
			</div>
		</div>
	);
}

function RoundSummaryPanel({
	summary,
	isRedo,
	onRedoWrong,
	onRefreshPlan,
}: {
	summary: ReturnType<typeof summarizeCompletedRecords>;
	isRedo: boolean;
	onRedoWrong: () => void;
	onRefreshPlan: () => void;
}) {
	return (
		<section
			data-testid="review-round-summary"
			className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6"
		>
			<h2 className="font-ui text-xl font-semibold text-[var(--text-primary)]">
				{isRedo ? "本轮错题复做已完成" : "本轮复习完成"}
			</h2>
			<p className="mt-2 text-sm text-[var(--text-secondary)]">
				共提交 <span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">{summary.total}</span> 题，答对{" "}
				<span className="lh-tabular font-mono font-semibold text-[var(--semantic-mastered)]">{summary.correctCount}</span> 题，正确率{" "}
				<span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">{summary.accuracy}%</span>。
			</p>

			<div className="mt-5 flex flex-wrap items-center gap-3">
				{summary.wrongCount > 0 && (
					<Button
						type="button"
						data-testid="summary-redo-wrong-btn"
						className="min-h-11 sm:min-h-9"
						onClick={onRedoWrong}
					>
						<RotateCcwIcon className="size-4" /> 立即复做 {summary.wrongCount} 道错题
					</Button>
				)}
				<Button
					type="button"
					variant={summary.wrongCount > 0 ? "outline" : "default"}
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

function ExamReportPanel({
	courseTitle,
	queue,
	recordsByKey,
	summary,
	onRedoWrong,
	onRetake,
}: {
	courseTitle: string;
	queue: readonly ReviewQueueItem[];
	recordsByKey: Record<string, CompletedRecord>;
	summary: ReturnType<typeof summarizeCompletedRecords>;
	onRedoWrong: () => void;
	onRetake: () => void;
}) {
	const unansweredCount = queue.length - summary.total;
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
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{summary.wrongCount > 0 && (
						<Button
							type="button"
							data-testid="exam-redo-wrong-btn"
							className="min-h-11 sm:min-h-9"
							onClick={onRedoWrong}
						>
							<RotateCcwIcon className="size-4" /> 错题复做（{summary.wrongCount}）
						</Button>
					)}
					<Button
						type="button"
						variant="outline"
						data-testid="exam-retake-btn"
						className="min-h-11 sm:min-h-9"
						onClick={onRetake}
					>
						重新开考
					</Button>
				</div>
			</div>

			<ol className="divide-y divide-[var(--border-hairline)]">
				{queue.map((item, idx) => {
					const record = recordsByKey[item.key];
					if (!item.question) return null;
					const attempt = record?.attempt;
					return (
						<li
							key={item.key}
							data-testid={`exam-report-item-${idx}`}
							className="py-4 first:pt-0 last:pb-0"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="text-xs font-medium text-[var(--text-secondary)]">
									第 {idx + 1} 题 · {item.topicTitle}
								</span>
								{attempt ? (
									attempt.correct ? (
										<span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--semantic-mastered)]">
											<CheckCircle2Icon className="size-3.5" /> 回答正确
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
								{item.question.prompt}
							</p>

							{attempt ? (
								<div className="mt-3 space-y-1.5 text-sm text-[var(--text-secondary)]">
									<p>
										我的答案：
										<span className="font-mono font-semibold text-[var(--text-primary)]">
											{formatOptionLetter(attempt.choice)}
										</span>
										{item.question.options[attempt.choice] ? ` · ${item.question.options[attempt.choice]}` : ""}
										<span className="text-[var(--text-muted)]"> · {ASSISTANCE_LABEL[attempt.assistance]}</span>
									</p>
									<p>
										正确答案：
										<span className="font-mono font-semibold text-[var(--semantic-mastered)]">
											{formatOptionLetter(attempt.answer)}
										</span>
										{item.question.options[attempt.answer] ? ` · ${item.question.options[attempt.answer]}` : ""}
									</p>
									{attempt.reasoning && (
										<p>我的思路：{attempt.reasoning}</p>
									)}
									{attempt.error && (
										<p className="text-base leading-relaxed text-[var(--semantic-stuck)]">
											<span className="font-semibold">错误原因：</span>
											{attempt.error}
										</p>
									)}
									<p className="text-base leading-relaxed text-[var(--text-primary)]">
										<span className="font-semibold">正确解法：</span>
										{attempt.explanation}
									</p>
								</div>
							) : (
								<p className="mt-2 text-xs text-[var(--text-muted)]">
									本题交卷前未作答，未生成标准答案记录。
								</p>
							)}
						</li>
					);
				})}
			</ol>
		</section>
	);
}

function ReviewStatsStrip({ stats }: { stats: LearningSnapshot["stats"] }) {
	return (
		<dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)]">
			<div className="flex items-baseline gap-1.5">
				<dt>待复习</dt>
				<dd className="lh-tabular font-mono text-sm font-semibold text-[var(--text-primary)]">{stats.due}</dd>
			</div>
			<div className="flex items-baseline gap-1.5">
				<dt>今日掌握</dt>
				<dd className="lh-tabular font-mono text-sm font-semibold text-[var(--semantic-mastered)]">
					{stats.masteredToday}
				</dd>
			</div>
			<div className="flex items-baseline gap-1.5">
				<dt>今日订正</dt>
				<dd className="lh-tabular font-mono text-sm font-semibold text-[var(--text-primary)]">
					{stats.correctedToday}
				</dd>
			</div>
			<div className="flex items-baseline gap-1.5">
				<dt>未解决错题</dt>
				<dd className="lh-tabular font-mono text-sm font-semibold text-[var(--semantic-stuck)]">
					<Link href="/mistakes" className="hover:underline">
						{stats.openErrors}
					</Link>
				</dd>
			</div>
		</dl>
	);
}
