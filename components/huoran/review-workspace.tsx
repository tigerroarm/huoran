"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	ClockIcon,
	CompassIcon,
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
	const [timeZone] = useState<string>(() => resolveClientTimeZone());
	const [minutes, setMinutes] = useState<number>(initialQuery.minutes ?? 10);
	const [mode, setMode] = useState<ReviewMode>(initialQuery.mode ?? "review");
	const [courseId, setCourseId] = useState<string>(initialQuery.course ?? "");
	const [focusedTopicId, setFocusedTopicId] = useState<string | undefined>(initialQuery.topic);
	const [focusedQuestionId, setFocusedQuestionId] = useState<string | undefined>(initialQuery.question);

	const [snapshot, setSnapshot] = useState<LearningSnapshot | null>(initialSnapshot ?? null);
	const [loading, setLoading] = useState<boolean>(!initialSnapshot);
	const [loadError, setLoadError] = useState<string | null>(null);

	// 当用户进入“错题复做”子队列时，优先使用该独立队列
	const [redoQueue, setRedoQueue] = useState<ReviewQueueItem[] | null>(null);
	const [activeIndex, setActiveIndex] = useState<number>(0);

	// 按 item.key 记录本轮或本场考试已提交的结果（锁定不再修改）
	const [recordsByKey, setRecordsByKey] = useState<Record<string, CompletedRecord>>({});
	const [roundFinished, setRoundFinished] = useState<boolean>(false);
	const [examSubmitted, setExamSubmitted] = useState<boolean>(false);

	const [generating, setGenerating] = useState<boolean>(false);
	const [generateError, setGenerateError] = useState<string | null>(null);

	const loadSnapshot = useCallback(
		async (opts?: { minutes?: number; courseId?: string }) => {
			const nextMinutes = opts?.minutes ?? minutes;
			const nextCourseId = opts?.courseId !== undefined ? opts.courseId : courseId;
			setLoading(true);
			setLoadError(null);
			try {
				const data = await fetchLearningSnapshot({
					timeZone,
					minutes: nextMinutes,
					courseId: nextCourseId || undefined,
					fetchImpl,
				});
				setSnapshot(data);
				return data;
			} catch (error) {
				setLoadError(error instanceof Error ? error.message : "加载复习安排失败，请重试。");
				return null;
			} finally {
				setLoading(false);
			}
		},
		[timeZone, minutes, courseId, fetchImpl],
	);

	useEffect(() => {
		if (initialSnapshot) return;
		void loadSnapshot();
		// 仅在首次挂载时按初始参数拉取，后续切换时间/课程由事件处理器显式触发，避免双请求
	}, []);

	// 模拟考试模式下确保始终绑定到具体课程，绝不跨课混题
	const effectiveExamCourseId = useMemo(() => {
		if (mode !== "exam" || !snapshot) return undefined;
		if (courseId && snapshot.courses.some((course) => course.id === courseId)) return courseId;
		return snapshot.courses[0]?.id;
	}, [mode, snapshot, courseId]);

	const activeExamCourse = useMemo(() => {
		if (!effectiveExamCourseId || !snapshot) return undefined;
		return snapshot.courses.find((course) => course.id === effectiveExamCourseId);
	}, [effectiveExamCourseId, snapshot]);

	const baseQueue = useMemo(() => {
		if (!snapshot) return [];
		return buildReviewQueue(snapshot, {
			mode,
			courseId: mode === "exam" ? effectiveExamCourseId : courseId || undefined,
			topicId: mode === "exam" ? undefined : focusedTopicId,
			questionId: mode === "exam" ? undefined : focusedQuestionId,
		});
	}, [snapshot, mode, effectiveExamCourseId, courseId, focusedTopicId, focusedQuestionId]);

	const queue = redoQueue ?? baseQueue;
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

	const resetSessionState = () => {
		setRedoQueue(null);
		setActiveIndex(0);
		setRecordsByKey({});
		setRoundFinished(false);
		setExamSubmitted(false);
		setGenerateError(null);
	};

	const handleSelectMinutes = async (nextMinutes: number) => {
		if (nextMinutes === minutes) return;
		setMinutes(nextMinutes);
		resetSessionState();
		await loadSnapshot({ minutes: nextMinutes });
	};

	const handleSelectCourse = async (nextCourseId: string) => {
		setCourseId(nextCourseId);
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		resetSessionState();
		await loadSnapshot({ courseId: nextCourseId });
	};

	const handleSwitchMode = (nextMode: ReviewMode) => {
		if (nextMode === mode) return;
		setMode(nextMode);
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		if (nextMode === "exam" && !courseId && snapshot?.courses[0]) {
			setCourseId(snapshot.courses[0].id);
		}
		resetSessionState();
	};

	const handleAnswered = (item: ReviewQueueItem, attempt: GradedAttempt) => {
		if (!item.question) return;
		setRecordsByKey((prev) => ({
			...prev,
			[item.key]: { itemKey: item.key, question: item.question!, attempt },
		}));
		// 后台刷新快照以同步统计与掌握度，不打断当前题反馈
		void fetchLearningSnapshot({
			timeZone,
			minutes,
			courseId: courseId || undefined,
			fetchImpl,
		})
			.then((fresh) => {
				setSnapshot(fresh);
			})
			.catch(() => {
				// 静默忽略后台统计刷新失败，主流程已成功落库
			});
	};

	const handleContinue = () => {
		if (mode === "exam") {
			const nextUnansweredIndex = queue.findIndex(
				(item, idx) => idx > safeIndex && !recordsByKey[item.key],
			);
			if (nextUnansweredIndex >= 0) {
				setActiveIndex(nextUnansweredIndex);
				return;
			}
			if (safeIndex < queue.length - 1) {
				setActiveIndex(safeIndex + 1);
				return;
			}
			// 最后一题提交并继续 -> 正式交卷，揭晓整场成绩与逐题解析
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
		setGenerating(true);
		setGenerateError(null);
		try {
			const result = await sendLearningCommand(
				{
					action: "generate",
					topicId,
					...(variantOf ? { variantOf } : {}),
				},
				fetchImpl,
			);
			if (!result.questionId) {
				setGenerateError("题目生成返回为空，请重试。");
				return;
			}
			const fresh = await loadSnapshot();
			if (!fresh) return;
			setMode("review");
			setRedoQueue(null);
			setFocusedTopicId(undefined);
			setFocusedQuestionId(result.questionId);
			setRoundFinished(false);
			setExamSubmitted(false);
			setActiveIndex(0);
		} catch (error) {
			setGenerateError(error instanceof Error ? error.message : "生成练习题失败，请稍后重试。");
		} finally {
			setGenerating(false);
		}
	};

	const handleStartRedoWrong = () => {
		if (!snapshot) return;
		const nextRedo = buildRedoQueue(completedRecords, snapshot);
		if (nextRedo.length === 0) return;
		setMode("review");
		setRedoQueue(nextRedo);
		setRecordsByKey({});
		setActiveIndex(0);
		setRoundFinished(false);
		setExamSubmitted(false);
		setGenerateError(null);
	};

	const handleClearFocus = () => {
		setFocusedTopicId(undefined);
		setFocusedQuestionId(undefined);
		resetSessionState();
	};

	// 首屏加载占位，保留页面框架不抖动
	if (loading && !snapshot) {
		return (
			<div className="mt-8 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-10 text-center" role="status">
				<Loader2Icon className="mx-auto size-5 animate-spin text-[var(--text-muted)]" />
				<p className="mt-3 text-sm text-[var(--text-secondary)]">正在读取今日复习安排…</p>
			</div>
		);
	}

	if (loadError && !snapshot) {
		return (
			<div
				role="alert"
				data-testid="review-load-error"
				className="mt-8 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-8 text-center"
			>
				<AlertCircleIcon className="mx-auto size-6 text-[var(--semantic-stuck)]" />
				<h2 className="mt-3 text-lg font-semibold text-[var(--text-primary)]">无法加载今日复习</h2>
				<p className="mx-auto mt-2 max-w-md text-sm text-[var(--text-secondary)]">{loadError}</p>
				<Button type="button" className="mt-5 min-h-11 sm:min-h-9" onClick={() => void loadSnapshot()}>
					<RefreshCwIcon className="size-4" /> 重新加载
				</Button>
			</div>
		);
	}

	// 真空态：尚无任何课程与题目，明确引导前往 /courses 或 /demo
	if (snapshot && isTrulyEmptySnapshot(snapshot)) {
		return (
			<section
				data-testid="review-empty-state"
				className="mt-8 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-6 py-12 text-center md:py-16"
			>
				<CompassIcon className="mx-auto size-7 text-[var(--text-muted)]" />
				<h2 className="font-title mt-4 text-xl font-semibold text-[var(--text-primary)]">
					还没有安排到复习队列里的课程或题目
				</h2>
				<p className="mx-auto mt-2.5 max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
					先新建一门课程并添加知识点，或者直接打开演示课程，不配置模型密钥也能体验完整做题与间隔复习。
				</p>
				<div className="mt-6 flex flex-wrap items-center justify-center gap-3">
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

	const currentCourseTopics = snapshot.topics.filter(
		(topic) => !courseId || topic.courseId === courseId,
	);

	return (
		<div className="mt-8 space-y-6">
			{/* 顶部控制条：模式切换、时间预算（可缩短）、课程筛选与今日进度 */}
			<section
				aria-label="复习筛选与控制"
				className="flex flex-col gap-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 md:p-5"
			>
				<div className="flex flex-wrap items-center justify-between gap-4">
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
						{(focusedTopicId || focusedQuestionId || redoQueue) && (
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

					{/* 紧凑数值摘要 */}
					<dl className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
						<div className="flex items-baseline gap-1.5">
							<dt>待复习</dt>
							<dd className="lh-tabular font-mono text-sm font-semibold text-[var(--text-primary)]">
								{snapshot.stats.due}
							</dd>
						</div>
						<div className="flex items-baseline gap-1.5">
							<dt>今日掌握</dt>
							<dd className="lh-tabular font-mono text-sm font-semibold text-[var(--semantic-mastered)]">
								{snapshot.stats.masteredToday}
							</dd>
						</div>
						<div className="flex items-baseline gap-1.5">
							<dt>今日订正</dt>
							<dd className="lh-tabular font-mono text-sm font-semibold text-[var(--text-primary)]">
								{snapshot.stats.correctedToday}
							</dd>
						</div>
						<div className="flex items-baseline gap-1.5">
							<dt>未解决错题</dt>
							<dd className="lh-tabular font-mono text-sm font-semibold text-[var(--semantic-stuck)]">
								<Link href="/mistakes" className="hover:underline">
									{snapshot.stats.openErrors}
								</Link>
							</dd>
						</div>
					</dl>
				</div>

				<div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border-hairline)] pt-4">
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
						<p className="text-xs text-[var(--text-secondary)]" data-testid="exam-scope-banner">
							模拟考试仅抽取{" "}
							<strong className="font-semibold text-[var(--text-primary)]">
								{activeExamCourse?.title ?? "当前课程"}
							</strong>{" "}
							题库，作答期间隐藏提示与解析，交卷后统一公布。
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

			{/* 主体双栏：左侧执行队列 + 右侧专注作答或结果小结 */}
			<div className="grid gap-6 lg:grid-cols-[300px_minmax(0,1fr)]">
				{/* 左侧队列栏 */}
				<aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
					<section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
						<div className="flex items-center justify-between gap-2">
							<h2 className="font-title text-base font-semibold text-[var(--text-primary)]">
								{redoQueue
									? "错题复做队列"
									: mode === "exam"
										? "考试题目列表"
										: `今日安排（约 ${snapshot.minutes} 分钟）`}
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
							<div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
								<Button
									type="button"
									variant="outline"
									data-testid="exam-finish-btn"
									className="min-h-11 w-full sm:min-h-9"
									disabled={completedRecords.length === 0}
									onClick={() => setExamSubmitted(true)}
								>
									交卷并查看解析（已答 {completedRecords.length}/{queue.length}）
								</Button>
							</div>
						)}
					</section>
				</aside>

				{/* 右侧主区 */}
				<section className="min-w-0">
					{/* 场景 A：模拟考试已交卷 -> 统一公布成绩与逐题解析 */}
					{mode === "exam" && examSubmitted ? (
						<ExamReportPanel
							courseTitle={activeExamCourse?.title ?? "本课模拟考试"}
							queue={queue}
							recordsByKey={recordsByKey}
							summary={summary}
							onRedoWrong={handleStartRedoWrong}
							onRetake={() => {
								setRecordsByKey({});
								setExamSubmitted(false);
								setActiveIndex(0);
							}}
						/>
					) : roundFinished ? (
						/* 场景 B：本轮常规复习完成小结 */
						<RoundSummaryPanel
							summary={summary}
							isRedo={Boolean(redoQueue)}
							onRedoWrong={handleStartRedoWrong}
							onRefreshPlan={() => {
								resetSessionState();
								void loadSnapshot();
							}}
						/>
					) : currentItem ? (
						currentItem.question ? (
							/* 场景 C：当前队列项已有题目 -> 零密钥直接 start + answer */
							<ReviewPracticeCard
								key={currentItem.key}
								question={currentItem.question}
								topicTitle={currentItem.topicTitle}
								courseTitle={currentItem.courseTitle}
								stageLabel={currentItem.stageLabel}
								taskLabel={TASK_KIND_LABEL[currentItem.kind]}
								reason={currentItem.reason}
								examMode={mode === "exam"}
								lockedAttempt={recordsByKey[currentItem.key]?.attempt}
								hasNext={safeIndex < queue.length - 1}
								continueLabel={
									mode === "exam" && safeIndex === queue.length - 1
										? "交卷并查看解析"
										: undefined
								}
								onAnswered={(attempt) => handleAnswered(currentItem, attempt)}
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
								className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6"
							>
								<StatusBadge text={TASK_KIND_LABEL[currentItem.kind]} color="var(--text-secondary)" />
								<h2 className="font-title mt-3 text-xl font-semibold text-[var(--text-primary)]">
									{currentItem.topicTitle}
								</h2>
								<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
									{currentItem.reason}
								</p>
								<p className="mt-4 text-sm text-[var(--text-secondary)]">
									这个知识点目前还没有现成题目。点击下方按钮将先生成一道针对性练习题，生成后自动进入作答。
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
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6"
						>
							<h2 className="font-title text-lg font-semibold text-[var(--text-primary)]">
								{mode === "exam" ? "当前课程暂时没有可考题目" : "今日安排已经清零"}
							</h2>
							<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
								{mode === "exam"
									? "你可以为本课程下的知识点生成练习题，或切换另一门已有题库的课程参加模拟考试。"
									: "现在没有到期的复习任务。可以挑一个知识点加练，或者去错题本复盘之前的卡点。"}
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
			<h2 className="font-title text-xl font-semibold text-[var(--text-primary)]">
				{isRedo ? "本轮错题复做已完成" : "这一轮复习完成了"}
			</h2>
			<p className="mt-2 text-sm text-[var(--text-secondary)]">
				本次共提交 <span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">{summary.total}</span> 题，答对{" "}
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
	return (
		<section
			data-testid="exam-report-panel"
			className="space-y-5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6"
		>
			<div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-hairline)] pb-5">
				<div>
					<StatusBadge text="模拟考试成绩单" color="var(--accent-primary)" />
					<h2 className="font-title mt-2.5 text-xl font-semibold text-[var(--text-primary)]">
						{courseTitle}
					</h2>
					<p className="mt-1.5 text-sm text-[var(--text-secondary)]">
						共 {queue.length} 题，已作答 {summary.total} 题，答对{" "}
						<span className="lh-tabular font-mono font-semibold text-[var(--semantic-mastered)]">
							{summary.correctCount}
						</span>{" "}
						题，正确率{" "}
						<span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">
							{summary.accuracy}%
						</span>
						。以下公布全部题目正误与解析。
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
						className="min-h-11 sm:min-h-9"
						onClick={onRetake}
					>
						重新开考
					</Button>
				</div>
			</div>

			<ol className="space-y-4">
				{queue.map((item, idx) => {
					const record = recordsByKey[item.key];
					if (!item.question) return null;
					const attempt = record?.attempt;
					return (
						<li
							key={item.key}
							data-testid={`exam-report-item-${idx}`}
							className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4"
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
								<div className="mt-3 space-y-1.5 border-t border-[var(--border-hairline)] pt-3 text-sm text-[var(--text-secondary)]">
									<p>
										我的答案：
										<span className="font-mono font-semibold text-[var(--text-primary)]">
											{formatOptionLetter(attempt.choice)}
										</span>{" "}
										{item.question.options[attempt.choice] ?? ""} · 正确答案：
										<span className="font-mono font-semibold text-[var(--semantic-mastered)]">
											{formatOptionLetter(attempt.answer)}
										</span>{" "}
										{item.question.options[attempt.answer] ?? ""}（{ASSISTANCE_LABEL[attempt.assistance]}）
									</p>
									{attempt.reasoning && (
										<p>我的思路：{attempt.reasoning}</p>
									)}
									{attempt.error && (
										<p className="text-[var(--semantic-stuck)]">错误原因：{attempt.error}</p>
									)}
									<p className="text-[var(--text-primary)]">正确解法：{attempt.explanation}</p>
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
