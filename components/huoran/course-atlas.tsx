"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	ArchiveIcon,
	ArrowDownIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	CircleDashedIcon,
	ClockIcon,
	CompassIcon,
	GitBranchIcon,
	NetworkIcon,
	RefreshCwIcon,
	SearchIcon,
	TrendingUpIcon,
	XIcon,
	type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	isLearningReviewDue,
	LEARNING_STAGE_LABEL,
	scheduledReviewAt,
	type HomeLearningSnapshot,
	type LearningStage,
	type LearningTopic,
} from "@/src/core";
import {
	detectTimeZone,
	formatShortDate,
	readApiError,
	stageTone,
	topicNextStepHint,
	topicReviewHref,
} from "./course-helpers";
import { parseHomeLearningSnapshot } from "./home-state";
import {
	COURSE_ATLAS_GLOBAL_HREF,
	COURSE_ATLAS_TASK_KIND_LABEL,
	buildCourseAtlasRelations,
	courseAtlasApiUrl,
	courseAtlasPlanTasks,
	courseAtlasTaskHref,
	filterCourseAtlasTopics,
	resolveCourseAtlas,
	selectInitialCourseAtlasTopicId,
	summarizeCourseAtlas,
} from "./course-atlas-model";

const EMPTY_TOPICS: LearningTopic[] = [];

const STAGE_ICONS: Record<LearningStage, LucideIcon> = {
	new: CircleDashedIcon,
	exploring: CompassIcon,
	guided: CompassIcon,
	independent: TrendingUpIcon,
	transfer: TrendingUpIcon,
	mastered: CheckCircle2Icon,
};

function StageIcon({ stage, className }: { stage: LearningStage; className?: string }) {
	const Icon = STAGE_ICONS[stage];
	return <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", className)} />;
}

function RelationTopicButton({
	topic,
	testId,
	onSelect,
}: {
	topic: LearningTopic;
	testId: string;
	onSelect: (topicId: string) => void;
}) {
	return (
		<li className="max-w-full min-w-0">
			<button
				type="button"
				data-testid={testId}
				onClick={() => onSelect(topic.id)}
				className="inline-flex min-h-11 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-left text-xs leading-snug text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] sm:min-h-8"
			>
				<StageIcon stage={topic.stage} />
				<span className="break-words text-[var(--text-primary)]">{topic.title}</span>
				<span className="sr-only">，{LEARNING_STAGE_LABEL[topic.stage]}</span>
			</button>
		</li>
	);
}

function StageBadge({ stage }: { stage: LearningStage }) {
	const tone = stageTone(stage);
	return (
		<span
			className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-hairline)] px-2 py-0.5 text-xs font-medium"
			style={{ color: tone.color, backgroundColor: tone.bg }}
		>
			<StageIcon stage={stage} />
			<span>{LEARNING_STAGE_LABEL[stage]}</span>
		</span>
	);
}

function coursePageHref(courseId: string): string {
	return `/courses?id=${encodeURIComponent(courseId)}`;
}

/** 课程知识地图：只请求精简首页快照，围绕真实计划、阶段与前后置关系组织视图。 */
export function CourseAtlas({
	courseId,
	timeZone,
}: {
	courseId: string;
	timeZone?: string;
}) {
	const normalizedCourseId = courseId.trim();
	const resolvedTimeZone = useMemo(
		() => (timeZone?.trim() ? timeZone.trim() : detectTimeZone()),
		[timeZone],
	);
	const [snapshot, setSnapshot] = useState<HomeLearningSnapshot | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [reloadToken, setReloadToken] = useState(0);
	const [selectedTopicId, setSelectedTopicId] = useState<string | null>(null);
	const [searchQuery, setSearchQuery] = useState("");
	const detailHeadingRef = useRef<HTMLHeadingElement>(null);
	const focusHeadingRef = useRef(false);
	const searchInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!normalizedCourseId) {
			setSnapshot(null);
			setLoading(false);
			setLoadError(null);
			return;
		}
		const controller = new AbortController();
		setSnapshot(null);
		setLoading(true);
		setLoadError(null);
		setSelectedTopicId(null);
		setSearchQuery("");
		const url = courseAtlasApiUrl(normalizedCourseId, resolvedTimeZone);
		void (async () => {
			try {
				const response = await fetch(url, { cache: "no-store", signal: controller.signal });
				if (controller.signal.aborted) return;
				if (!response.ok) {
					const message = await readApiError(response, "无法载入课程知识地图");
					if (!controller.signal.aborted) setLoadError(message);
					return;
				}
				const raw: unknown = await response.json();
				if (controller.signal.aborted) return;
				const parsed = parseHomeLearningSnapshot(raw);
				if (!parsed) {
					setLoadError("课程知识地图数据格式异常，请稍后重试。");
					return;
				}
				const resolved = resolveCourseAtlas(parsed, normalizedCourseId);
				const plan = courseAtlasPlanTasks(parsed.plan, resolved.topics);
				setSnapshot(parsed);
				setSelectedTopicId(selectInitialCourseAtlasTopicId(resolved.topics, plan));
			} catch {
				if (!controller.signal.aborted) {
					setLoadError("网络连接失败，暂时无法载入课程知识地图。");
				}
			} finally {
				if (!controller.signal.aborted) setLoading(false);
			}
		})();
		return () => controller.abort();
	}, [normalizedCourseId, resolvedTimeZone, reloadToken]);

	// 计划/关系节点被替换后把焦点交给当前知识点标题，避免键盘用户丢失焦点。
	useEffect(() => {
		if (!focusHeadingRef.current || !selectedTopicId) return;
		focusHeadingRef.current = false;
		detailHeadingRef.current?.focus();
	}, [selectedTopicId]);

	const resolution = useMemo(
		() => (snapshot ? resolveCourseAtlas(snapshot, normalizedCourseId) : null),
		[snapshot, normalizedCourseId],
	);
	const topics = resolution?.topics ?? EMPTY_TOPICS;
	const planTasks = useMemo(
		() => (snapshot ? courseAtlasPlanTasks(snapshot.plan, topics) : []),
		[snapshot, topics],
	);
	const relations = useMemo(() => buildCourseAtlasRelations(topics), [topics]);
	const topicsById = useMemo(() => new Map(topics.map((topic) => [topic.id, topic])), [topics]);
	const filteredTopics = useMemo(
		() => filterCourseAtlasTopics(topics, searchQuery),
		[topics, searchQuery],
	);
	const selectedTopic =
		(selectedTopicId ? topicsById.get(selectedTopicId) : null) ?? topics[0] ?? null;
	const selectedRelation = selectedTopic ? relations.get(selectedTopic.id) ?? null : null;
	const selectedPlanTask = selectedTopic
		? planTasks.find((task) => task.topicId === selectedTopic.id) ?? null
		: null;
	const selectedReviewAt = selectedTopic ? scheduledReviewAt(selectedTopic) : undefined;
	const nowMs = Date.now();
	const summary = resolution?.course
		? summarizeCourseAtlas(
				resolution.course.id,
				topics,
				snapshot?.openErrorsByCourse ?? {},
				nowMs,
			)
		: null;

	const selectTopic = (nextId: string, options?: { focusDetail?: boolean }) => {
		if (options?.focusDetail) focusHeadingRef.current = true;
		setSelectedTopicId(nextId);
	};

	const selectFromPlan = (topicId: string) => {
		setSearchQuery("");
		selectTopic(topicId);
	};

	const clearSearch = () => {
		setSearchQuery("");
		searchInputRef.current?.focus();
	};

	if (loading) {
		return (
			<div role="status" aria-live="polite" data-testid="course-atlas-loading" className="space-y-6">
				<div className="space-y-3 border-b border-[var(--border-hairline)] pb-6">
					<div className="h-3 w-24 rounded bg-[var(--bg-elevated)]" />
					<div className="h-8 w-72 max-w-full rounded bg-[var(--bg-elevated)]" />
					<div className="h-4 w-96 max-w-full rounded bg-[var(--bg-elevated)]" />
				</div>
				<div className="grid gap-6 lg:grid-cols-[296px_minmax(0,1fr)]">
					<div className="h-64 rounded-xl bg-[var(--bg-elevated)]" />
					<div className="h-96 rounded-xl bg-[var(--bg-elevated)]" />
				</div>
				<p className="sr-only">正在载入课程知识地图…</p>
			</div>
		);
	}

	if (loadError) {
		return (
			<section
				role="alert"
				data-testid="course-atlas-error"
				className="rounded-xl border border-[var(--lh-error)] bg-[var(--bg-canvas)] p-6"
			>
				<div className="flex items-start gap-2.5 text-[var(--lh-error)]">
					<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
					<div className="min-w-0">
						<h1 className="font-ui text-xl font-semibold">无法载入课程知识地图</h1>
						<p className="mt-1.5 break-words text-sm leading-relaxed">{loadError}</p>
					</div>
				</div>
				<div className="mt-4 flex flex-wrap items-center gap-2">
					<Button
						type="button"
						data-testid="course-atlas-retry"
						onClick={() => setReloadToken((value) => value + 1)}
						className="min-h-11 sm:min-h-9"
					>
						<RefreshCwIcon aria-hidden="true" className="size-4" />
						<span>重新载入</span>
					</Button>
					<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
						<Link href={coursePageHref(normalizedCourseId)}>返回课程</Link>
					</Button>
					<Button asChild variant="ghost" className="min-h-11 sm:min-h-9">
						<Link href={COURSE_ATLAS_GLOBAL_HREF}>全局知识地图</Link>
					</Button>
				</div>
			</section>
		);
	}

	if (!resolution) return null;

	if (resolution.kind === "missing" || !resolution.course) {
		return (
			<section
				data-testid="course-atlas-missing"
				className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-6 md:p-8"
			>
				<p className="lh-kicker">课程知识地图</p>
				<h1 className="mt-2 font-ui text-2xl font-semibold text-[var(--text-primary)]">
					未找到这门课程
				</h1>
				<p className="mt-2 break-words text-sm leading-relaxed text-[var(--text-secondary)]">
					没有找到编号为
					<code className="mx-1 break-all font-mono text-xs text-[var(--text-muted)]">
						{normalizedCourseId}
					</code>
					的课程，可能链接已失效或课程已不存在。
				</p>
				<div className="mt-4 flex flex-wrap items-center gap-2">
					<Button asChild className="min-h-11 sm:min-h-9">
						<Link href="/courses">查看我的课程</Link>
					</Button>
					<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
						<Link href={COURSE_ATLAS_GLOBAL_HREF}>查看全局知识地图</Link>
					</Button>
				</div>
			</section>
		);
	}

	const course = resolution.course;
	const archived = resolution.kind === "archived";
	const backToCourse = coursePageHref(course.id);
	// 今日计划入口统一带当前快照的时间预算与所选课程范围，防止跨课程串题。
	const planReviewOptions = { minutes: snapshot?.minutes, courseId: course.id };

	return (
		<div className="space-y-6">
			<header className="flex flex-col gap-5 border-b border-[var(--border-hairline)] pb-6 lg:flex-row lg:items-end lg:justify-between">
				<div className="min-w-0 max-w-3xl">
					<p className="lh-kicker">课程知识地图</p>
					<h1
						data-testid="course-atlas-title"
						className="mt-2 break-words font-ui text-2xl font-semibold text-[var(--text-primary)] text-balance md:text-3xl"
					>
						{course.title}
					</h1>
					{course.goal.trim() && (
						<p className="mt-2 break-words text-sm leading-relaxed text-[var(--text-secondary)]">
							{course.goal}
						</p>
					)}
					{summary && (
						<dl className="lh-tabular mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs text-[var(--text-muted)]">
							<div className="flex items-center gap-1">
								<dt>知识点</dt>
								<dd className="text-[var(--text-primary)]">{summary.totalTopics}</dd>
							</div>
							<div className="flex items-center gap-1">
								<dt>已掌握</dt>
								<dd className="text-[var(--semantic-mastered)]">
									{summary.masteredCount}/{summary.totalTopics}
								</dd>
							</div>
							<div className="flex items-center gap-1">
								<dt>到期</dt>
								<dd className={summary.dueCount > 0 ? "text-[var(--semantic-stuck)]" : undefined}>
									{summary.dueCount}
								</dd>
							</div>
							{/* summary.openErrors 来自 openErrorsByCourse，表示未解决错题（含待订正和已订正待复习）。 */}
							<div
								data-testid="course-atlas-open-errors"
								title="含待订正和已订正待复习的错题，稳定掌握后才算解决"
								className="flex items-center gap-1"
							>
								<dt>
									未解决错题
									<span className="sr-only">（含待订正和已订正待复习）</span>
								</dt>
								<dd className={summary.openErrors > 0 ? "text-[var(--semantic-stuck)]" : undefined}>
									{summary.openErrors}
								</dd>
							</div>
						</dl>
					)}
				</div>

				<div className="flex shrink-0 flex-wrap items-center gap-2">
					<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
						<Link href={backToCourse} data-testid="course-atlas-back-course">
							<ArrowLeftIcon aria-hidden="true" className="size-4" />
							<span>返回课程</span>
						</Link>
					</Button>
					<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
						<Link href={COURSE_ATLAS_GLOBAL_HREF} data-testid="course-atlas-global-link">
							<NetworkIcon aria-hidden="true" className="size-4" />
							<span>全局知识地图</span>
						</Link>
					</Button>
				</div>
			</header>

			{archived && (
				<div
					role="status"
					data-testid="course-atlas-archived"
					className="flex flex-col gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
				>
					<div className="flex min-w-0 items-start gap-2">
						<ArchiveIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-[var(--text-muted)]" />
						<div className="min-w-0">
							<p className="text-sm font-medium text-[var(--text-primary)]">课程已归档</p>
							<p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
								学习记录和知识关系仍保留，已从今日计划隐藏；恢复课程后才能继续新练习。
							</p>
						</div>
					</div>
					<Button asChild variant="outline" className="min-h-11 shrink-0 sm:min-h-9">
						<Link href={backToCourse}>到课程页恢复</Link>
					</Button>
				</div>
			)}

			{topics.length === 0 ? (
				<section
					data-testid="course-atlas-empty"
					className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
				>
					<h2 className="font-ui text-xl font-semibold text-[var(--text-primary)]">
						这门课程还没有知识点
					</h2>
					<p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)]">
						课程「{course.title}」里尚未录入知识点，所以还没有可展示的前后置关系。
						{archived ? "恢复课程后可在课程页补充知识点。" : "可以到课程页补充或导入带知识点的课程包。"}
					</p>
					<Button asChild className="mt-4 min-h-11 sm:min-h-9">
						<Link href={backToCourse}>{archived ? "到课程页恢复课程" : "到课程页补充知识点"}</Link>
					</Button>
				</section>
			) : (
				<>
					{!archived && (
						<section
							aria-labelledby="course-atlas-plan-heading"
							data-testid="course-atlas-plan"
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 shadow-[var(--shadow-card)] md:p-6"
						>
							<div className="flex flex-wrap items-end justify-between gap-2">
								<div>
									<p className="lh-kicker">今日安排</p>
									<h2
										id="course-atlas-plan-heading"
										className="mt-1 font-ui text-lg font-semibold text-[var(--text-primary)]"
									>
										接下来做什么
									</h2>
								</div>
								<p className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
									{planTasks.length > 0 ? `${planTasks.length} 项计划` : "暂无排期"}
								</p>
							</div>

							{planTasks.length === 0 ? (
								<div
									data-testid="course-atlas-plan-empty"
									className="mt-4 flex flex-col gap-3 border-t border-[var(--border-hairline)] pt-4 sm:flex-row sm:items-center sm:justify-between"
								>
									<p className="text-sm leading-relaxed text-[var(--text-secondary)]">
										服务端今日计划里暂时没有这门课程的任务。可以按知识点练习，或回到课程页调整计划。
									</p>
									<Button asChild variant="outline" className="min-h-11 shrink-0 sm:min-h-9">
										<Link href={backToCourse}>查看课程计划</Link>
									</Button>
								</div>
							) : (
								<div className="mt-4 border-t border-[var(--border-hairline)] pt-4">
									{planTasks[0] && (
										<div
											data-testid="course-atlas-next-task"
											className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
										>
											<div className="min-w-0 flex-1">
												<p className="text-xs text-[var(--text-muted)]">
													下一项 · {COURSE_ATLAS_TASK_KIND_LABEL[planTasks[0].kind]}
													{planTasks[0].minutes > 0 ? ` · ${planTasks[0].minutes} 分钟` : ""}
												</p>
												<button
													type="button"
													data-testid="course-atlas-next-task-title"
													onClick={() => selectFromPlan(planTasks[0]!.topicId)}
													className="mt-1 block min-h-11 w-full cursor-pointer rounded-md text-left font-ui text-xl font-semibold text-[var(--text-primary)] text-balance break-words hover:text-[var(--accent-primary)] sm:min-h-8"
												>
													{topicsById.get(planTasks[0].topicId)?.title ?? planTasks[0].title}
												</button>
												{planTasks[0].reason && (
													<p className="mt-1 break-words text-sm leading-relaxed text-[var(--text-secondary)]">
														{planTasks[0].reason}
													</p>
												)}
											</div>
											<Button asChild className="min-h-11 shrink-0 sm:min-h-9">
												<Link
													href={courseAtlasTaskHref(planTasks[0], planReviewOptions)}
													data-testid="course-atlas-next-task-link"
												>
													<span>
														{planTasks[0].questionId ? "开始计划题目" : "按知识点练习"}
													</span>
													<ArrowRightIcon aria-hidden="true" className="size-4" />
												</Link>
											</Button>
										</div>
									)}

									{planTasks.length > 1 && (
										<ol className="mt-4 divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
											{planTasks.slice(1).map((task, index) => (
												<li
													key={`${task.topicId}-${task.kind}-${index}`}
													className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
												>
													<div className="min-w-0 flex-1">
														<button
															type="button"
															onClick={() => selectFromPlan(task.topicId)}
															className="inline max-w-full min-h-11 cursor-pointer rounded-md text-left text-sm font-medium text-[var(--text-primary)] break-words hover:text-[var(--accent-primary)] sm:min-h-7"
														>
															{topicsById.get(task.topicId)?.title ?? task.title}
														</button>
														<div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-muted)]">
															<span>{COURSE_ATLAS_TASK_KIND_LABEL[task.kind]}</span>
															{task.minutes > 0 && <span>{task.minutes} 分钟</span>}
															{task.reason && (
																<span className="break-words text-[var(--text-secondary)]">
																	{task.reason}
																</span>
															)}
														</div>
													</div>
													<Button
														asChild
														variant="outline"
														size="sm"
														className="min-h-11 shrink-0 sm:min-h-9"
													>
														<Link href={courseAtlasTaskHref(task, planReviewOptions)}>
															<span>{task.questionId ? "做计划题" : "按知识点练习"}</span>
															<ArrowRightIcon aria-hidden="true" className="size-3.5" />
														</Link>
													</Button>
												</li>
											))}
										</ol>
									)}
								</div>
							)}
						</section>
					)}

					<section
						aria-labelledby="course-atlas-map-heading"
						data-testid="course-atlas-map"
						className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] shadow-[var(--shadow-card)]"
					>
						<div className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-4 md:px-6">
							<div className="min-w-0">
								<h2
									id="course-atlas-map-heading"
									className="font-ui text-lg font-semibold text-[var(--text-primary)]"
								>
									知识脉络
								</h2>
								<p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
									按真实前置关系定位知识点，选择节点查看判断依据与下一步。
								</p>
							</div>
							<p className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
								{topics.length} 个知识点
							</p>
						</div>

						<div className="grid lg:grid-cols-[296px_minmax(0,1fr)]">
							<div className="min-w-0 border-b border-[var(--border-hairline)] lg:border-r lg:border-b-0">
								<div className="space-y-3 p-4 md:p-5">
									<label htmlFor="course-atlas-search" className="block text-xs font-medium text-[var(--text-muted)]">
										搜索知识点
									</label>
									<div className="relative">
										<SearchIcon
											aria-hidden="true"
											className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-[var(--text-muted)]"
										/>
										<input
											ref={searchInputRef}
											id="course-atlas-search"
											type="search"
											value={searchQuery}
											onChange={(event) => setSearchQuery(event.target.value)}
											onKeyDown={(event) => {
												if (event.key === "Escape" && searchQuery) {
													event.preventDefault();
													clearSearch();
												}
											}}
											placeholder="标题、阶段或判断原因"
											data-testid="course-atlas-search"
											className="min-h-11 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] py-2 pr-11 pl-9 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--border-strong)] sm:min-h-10"
										/>
										{searchQuery && (
											<button
												type="button"
												aria-label="清空搜索"
												onClick={clearSearch}
												className="absolute top-1/2 right-0.5 inline-flex size-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:size-8"
											>
												<XIcon aria-hidden="true" className="size-4" />
											</button>
										)}
									</div>
									<p
										data-testid="course-atlas-filter-count"
										className="lh-tabular font-mono text-xs text-[var(--text-muted)]"
									>
										显示 {filteredTopics.length} / {topics.length}
									</p>
								</div>

								<div className="border-t border-[var(--border-hairline)] px-2 py-2">
									{filteredTopics.length === 0 ? (
										<div className="px-2 py-4">
											<p className="text-sm text-[var(--text-secondary)]">没有匹配的知识点。</p>
											<Button
												type="button"
												variant="outline"
												size="sm"
												onClick={clearSearch}
												className="mt-3 min-h-11 sm:min-h-9"
											>
												清空搜索
											</Button>
										</div>
									) : (
										<ul
											aria-label="知识点列表"
											data-testid="course-atlas-topic-list"
											className="max-h-96 space-y-1 overflow-y-auto pr-1 lg:max-h-[min(70vh,44rem)]"
										>
											{filteredTopics.map((topic) => {
												const active =
													selectedTopic?.id === topic.id;
												const due = isLearningReviewDue(topic, nowMs);
												const tone = stageTone(topic.stage);
												return (
													<li key={topic.id}>
														<button
															type="button"
															data-testid={`course-atlas-topic-${topic.id}`}
															aria-current={active ? "true" : undefined}
															onClick={() => selectTopic(topic.id)}
															className={cn(
																"flex min-h-11 w-full min-w-0 cursor-pointer flex-col gap-1 rounded-md border px-3 py-2 text-left transition-colors",
																active
																	? "border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
																	: "border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
															)}
														>
															<span className="line-clamp-2 break-words text-sm font-medium text-[var(--text-primary)]">
																{topic.title}
															</span>
															<span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
																<span
																	className="inline-flex items-center gap-1"
																	style={{ color: tone.color }}
																>
																	<StageIcon stage={topic.stage} />
																	<span>{LEARNING_STAGE_LABEL[topic.stage]}</span>
																</span>
																{due && (
																	<span className="inline-flex items-center gap-1 text-[var(--semantic-stuck)]">
																		<ClockIcon aria-hidden="true" className="size-3" />
																		<span>已到期</span>
																	</span>
																)}
																{topic.activeErrors > 0 && (
																	<span
																		title="尚未独立答对的原错题，需先独立订正"
																		className="lh-tabular text-[var(--semantic-stuck)]"
																	>
																		待订正 {topic.activeErrors}
																	</span>
																)}
															</span>
														</button>
													</li>
												);
											})}
										</ul>
									)}
								</div>
							</div>

							{selectedTopic && selectedRelation && (
								<div className="min-w-0 p-4 md:p-6">
									<div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1.25fr)_auto_minmax(0,1fr)] md:items-start">
										<section aria-label="前置知识点" className="min-w-0">
											<h3 className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
												<GitBranchIcon aria-hidden="true" className="size-3.5" />
												<span>前置</span>
											</h3>
											{selectedRelation.prerequisites.length === 0 ? (
												<p
													data-testid="course-atlas-no-prerequisites"
													className="mt-2 text-sm text-[var(--text-secondary)]"
												>
													无前置要求
												</p>
											) : (
												<ul className="mt-2 flex flex-col items-start gap-2">
													{selectedRelation.prerequisites.map((prerequisite) => (
														<RelationTopicButton
															key={prerequisite.id}
															topic={prerequisite}
															testId={`course-atlas-prereq-${prerequisite.id}`}
															onSelect={(topicId) => selectTopic(topicId, { focusDetail: true })}
														/>
													))}
												</ul>
											)}
											{selectedRelation.missingPrerequisites.length > 0 && (
												<p className="mt-2 break-all text-xs leading-relaxed text-[var(--text-muted)]">
													另有 {selectedRelation.missingPrerequisites.length} 个记录的前置未在本课中找到：
													{selectedRelation.missingPrerequisites.join("、")}
												</p>
											)}
										</section>

										<ArrowRightIcon
											aria-hidden="true"
											className="hidden size-4 shrink-0 text-[var(--text-muted)] md:mt-9 md:block"
										/>
										<ArrowDownIcon
											aria-hidden="true"
											className="mx-auto size-4 text-[var(--text-muted)] md:hidden"
										/>

										<div className="min-w-0 rounded-lg bg-[var(--bg-elevated)] px-4 py-3">
											<div className="flex flex-wrap items-center gap-2">
												<span className="text-xs text-[var(--text-muted)]">当前知识点</span>
												<StageBadge stage={selectedTopic.stage} />
												{isLearningReviewDue(selectedTopic, nowMs) && (
													<span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] px-2 py-0.5 text-xs font-medium text-[var(--semantic-stuck)]">
														<ClockIcon aria-hidden="true" className="size-3" />
														<span>已到期</span>
													</span>
												)}
												{selectedTopic.activeErrors > 0 && (
													<span
														title="尚未独立答对的原错题，需先独立订正"
														className="lh-tabular rounded-full border border-[var(--border-hairline)] px-2 py-0.5 text-xs font-medium text-[var(--semantic-stuck)]"
													>
														待订正 {selectedTopic.activeErrors}
													</span>
												)}
											</div>
											<h2
												ref={detailHeadingRef}
												tabIndex={-1}
												data-testid="course-atlas-selected-title"
												className="mt-2 break-words font-ui text-lg font-semibold text-[var(--text-primary)] text-balance"
											>
												{selectedTopic.title}
											</h2>
										</div>

										<ArrowRightIcon
											aria-hidden="true"
											className="hidden size-4 shrink-0 text-[var(--text-muted)] md:mt-9 md:block"
										/>
										<ArrowDownIcon
											aria-hidden="true"
											className="mx-auto size-4 text-[var(--text-muted)] md:hidden"
										/>

										<section aria-label="后继知识点" className="min-w-0">
											<h3 className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
												<GitBranchIcon aria-hidden="true" className="size-3.5" />
												<span>后续</span>
											</h3>
											{selectedRelation.successors.length === 0 ? (
												<p
													data-testid="course-atlas-no-successors"
													className="mt-2 text-sm text-[var(--text-secondary)]"
												>
													暂无后续节点
												</p>
											) : (
												<ul className="mt-2 flex flex-col items-start gap-2">
													{selectedRelation.successors.map((successor) => (
														<RelationTopicButton
															key={successor.id}
															topic={successor}
															testId={`course-atlas-successor-${successor.id}`}
															onSelect={(topicId) => selectTopic(topicId, { focusDetail: true })}
														/>
													))}
												</ul>
											)}
										</section>
									</div>

									<div className="mt-5 grid gap-5 border-t border-[var(--border-hairline)] pt-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
										<section aria-labelledby="course-atlas-reason-heading">
											<h3
												id="course-atlas-reason-heading"
												className="text-xs font-medium text-[var(--text-muted)]"
											>
												判断依据
											</h3>
											<p
												data-testid="course-atlas-selected-reason"
												className="mt-1.5 break-words text-sm leading-relaxed text-[var(--text-secondary)]"
											>
												{selectedTopic.reason.trim() || "暂无作答证据，尚无判断依据。"}
											</p>
											<div className="lh-tabular mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs text-[var(--text-muted)]">
												<span>已答 {selectedTopic.attempts} 次</span>
												<span>独立答对 {selectedTopic.independentCorrect} 次</span>
												{selectedReviewAt !== undefined && (
													<span>
														{isLearningReviewDue(selectedTopic, nowMs) ? "到期于 " : "下次复习 "}
														{formatShortDate(selectedReviewAt, resolvedTimeZone) ??
															selectedReviewAt}
													</span>
												)}
												{selectedTopic.masteredAt !== undefined && (
													<span>
														掌握于 {formatShortDate(selectedTopic.masteredAt, resolvedTimeZone) ?? selectedTopic.masteredAt}
													</span>
												)}
											</div>
										</section>

										<section
											aria-labelledby="course-atlas-next-heading"
											data-testid="course-atlas-selected-next"
										>
											<h3
												id="course-atlas-next-heading"
												className="text-xs font-medium text-[var(--text-muted)]"
											>
												下一步
											</h3>
											{archived ? (
												<p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
													课程已归档，练习入口已暂停；恢复课程后可继续这个知识点。
												</p>
											) : selectedPlanTask ? (
												<p className="mt-1.5 break-words text-sm leading-relaxed text-[var(--text-secondary)]">
													<span className="font-medium text-[var(--text-primary)]">
														今日计划 · {COURSE_ATLAS_TASK_KIND_LABEL[selectedPlanTask.kind]}
													</span>
													{selectedPlanTask.reason ? `：${selectedPlanTask.reason}` : ""}
												</p>
											) : (
												<p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
													今日服务端计划没有为这个知识点安排任务。下一步：
													{topicNextStepHint(selectedTopic, nowMs)}；也可先按知识点练习，或回到课程页调整计划。
												</p>
											)}

											<div className="mt-3 flex flex-wrap items-center gap-2">
												{archived ? (
													<Button asChild className="min-h-11 sm:min-h-9">
														<Link href={backToCourse}>到课程页恢复课程</Link>
													</Button>
												) : (
													<>
														<Button asChild className="min-h-11 sm:min-h-9">
															<Link
																href={
																	selectedPlanTask
																		? courseAtlasTaskHref(selectedPlanTask, planReviewOptions)
																		: topicReviewHref(selectedTopic.id)
																}
																data-testid="course-atlas-selected-action"
															>
																<span>
																	{selectedPlanTask?.questionId
																		? "开始计划题目"
																		: "按知识点练习"}
																</span>
																<ArrowRightIcon aria-hidden="true" className="size-4" />
															</Link>
														</Button>
														{selectedPlanTask?.questionId && (
															<Button
																asChild
																variant="outline"
																className="min-h-11 sm:min-h-9"
															>
																<Link
																	href={topicReviewHref(selectedTopic.id)}
																	data-testid="course-atlas-topic-review"
																>
																	按知识点练习
																</Link>
															</Button>
														)}
													</>
												)}
											</div>
										</section>
									</div>
								</div>
							)}
						</div>
					</section>
				</>
			)}
		</div>
	);
}
