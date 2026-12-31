"use client";

import { useId, useMemo, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	AlertTriangleIcon,
	ArchiveIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	CircleDashedIcon,
	CircleDotIcon,
	ClockIcon,
	CompassIcon,
	GitBranchIcon,
	Loader2Icon,
	PlusIcon,
	TrendingUpIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudySelectionMarker } from "@/components/ui/study-motion";
import { cn } from "@/lib/utils";
import {
	isLearningReviewDue,
	LEARNING_STAGE_LABEL,
	scheduledReviewAt,
	type LearningStage,
	type LearningTopic,
	type PracticeQuestion,
} from "@/src/core";
import {
	formatShortDate,
	isQuestionPaused,
	stageTone,
	topicNextStepLabel,
	topicReviewHref,
} from "./course-helpers";
import { MaterialSourceLink } from "./material-source-link";
import { readMaterialRef } from "./material-types";

type TopicFilter = "all" | "attention" | "mastered";

function StageIcon({ stage }: { stage: LearningStage }) {
	switch (stage) {
		case "mastered":
			return <CheckCircle2Icon aria-hidden="true" className="size-3.5 shrink-0" />;
		case "transfer":
		case "independent":
			return <TrendingUpIcon aria-hidden="true" className="size-3.5 shrink-0" />;
		case "guided":
		case "exploring":
			return <CompassIcon aria-hidden="true" className="size-3.5 shrink-0" />;
		case "new":
		default:
			return <CircleDashedIcon aria-hidden="true" className="size-3.5 shrink-0" />;
	}
}

/** 当前课程的知识点列表：展示前置关系、作答记录、阶段理由与练习/按需出题入口。 */
export function CourseTopicList({
	topics,
	allTopics,
	questions,
	timeZone,
	nowMs,
	generatingIds,
	topicErrors,
	highlightedTopicId,
	archived = false,
	onGenerateQuestion,
	onJumpToTopic,
}: {
	topics: readonly LearningTopic[];
	allTopics: readonly LearningTopic[];
	questions: readonly PracticeQuestion[];
	timeZone: string;
	nowMs: number;
	generatingIds: ReadonlySet<string>;
	topicErrors: Readonly<Record<string, string>>;
	highlightedTopicId: string | null;
	archived?: boolean;
	onGenerateQuestion: (topicId: string) => Promise<void> | void;
	onJumpToTopic: (topic: LearningTopic) => void;
}) {
	const [filter, setFilter] = useState<TopicFilter>("all");
	const filterLayoutId = useId();

	const allTopicsById = useMemo(
		() => new Map(allTopics.map((topic) => [topic.id, topic])),
		[allTopics],
	);

	const questionCountsByTopic = useMemo(() => {
		const counts = new Map<string, { active: number; paused: number }>();
		for (const question of questions) {
			const current = counts.get(question.topicId) ?? { active: 0, paused: 0 };
			if (isQuestionPaused(question)) current.paused += 1;
			else current.active += 1;
			counts.set(question.topicId, current);
		}
		return counts;
	}, [questions]);

	const counts = useMemo(() => {
		let attention = 0;
		let mastered = 0;
		for (const topic of topics) {
			if (topic.stage === "mastered") mastered += 1;
			// 待处理集合保留单独的待订正；到期只认真实延迟复习。
			if (topic.activeErrors > 0 || isLearningReviewDue(topic, nowMs)) attention += 1;
		}
		return { all: topics.length, attention, mastered };
	}, [topics, nowMs]);

	const visibleTopics = useMemo(() => {
		if (filter === "attention") {
			return topics.filter((topic) => topic.activeErrors > 0 || isLearningReviewDue(topic, nowMs));
		}
		if (filter === "mastered") {
			return topics.filter((topic) => topic.stage === "mastered");
		}
		return topics;
	}, [filter, topics, nowMs]);

	const { totalQuestions, totalPausedQuestions } = useMemo(() => {
		let active = 0;
		let paused = 0;
		for (const topic of topics) {
			const counts = questionCountsByTopic.get(topic.id);
			active += counts?.active ?? 0;
			paused += counts?.paused ?? 0;
		}
		return { totalQuestions: active, totalPausedQuestions: paused };
	}, [topics, questionCountsByTopic]);

	const jumpToPrerequisite = (prereq: LearningTopic) => {
		// 若当前筛选隐藏了前置知识点，先切回“全部”确保目标行可定位聚焦。
		if (filter !== "all") setFilter("all");
		onJumpToTopic(prereq);
	};

	return (
		<section aria-label="知识点清单" className="mt-6">
			<div className="flex flex-wrap items-end justify-between gap-3 pb-4">
				<div>
					<h3 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
						知识点
					</h3>
					<p
						data-testid="course-topic-summary"
						className="lh-tabular mt-1 text-sm text-[var(--text-secondary)]"
					>
						<span className="font-mono">{topics.length}</span> 个知识点 ·{" "}
						<span className="font-mono">{totalQuestions}</span> 道练习题
						{totalPausedQuestions > 0 && (
							<>
								{" · "}
								<span data-testid="course-topic-paused-count">
									已暂停 <span className="font-mono">{totalPausedQuestions}</span> 道
								</span>
							</>
						)}
					</p>
				</div>

				{topics.length > 0 && (
					<div
						role="group"
						aria-label="筛选知识点状态"
						className="isolate inline-flex flex-wrap items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1"
					>
						{(
							[
								{ key: "all", label: "全部", count: counts.all },
								{ key: "attention", label: "待处理", count: counts.attention },
								{ key: "mastered", label: "已掌握", count: counts.mastered },
							] as const
						).map((tab) => {
							const active = filter === tab.key;
							return (
								<button
									key={tab.key}
									type="button"
									aria-pressed={active}
									title={tab.key === "attention" ? "包含待订正错题或已到期复习的知识点" : undefined}
									onClick={() => setFilter(tab.key)}
									className={cn(
										"relative inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] sm:min-h-8",
										active
											? "text-[var(--text-primary)]"
											: "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
									)}
								>
									{active && <StudySelectionMarker layoutId={filterLayoutId} className="shadow-[var(--shadow-card)]" />}
									<span className="relative z-10">{tab.label}</span>
									<span className="relative z-10 lh-tabular font-mono text-[var(--text-muted)]">{tab.count}</span>
								</button>
							);
						})}
					</div>
				)}
			</div>

			{archived && (
				<p
					role="note"
					data-testid="course-topic-archived-note"
					className="mb-4 flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]"
				>
					<ArchiveIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-[var(--text-muted)]" />
					<span>课程已归档，已暂停新练习与出题；请先恢复课程后再继续。</span>
				</p>
			)}

			{topics.length === 0 ? (
				<div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-6 py-10 text-center">
					<p className="text-sm font-medium text-[var(--text-primary)]">还没有知识点</p>
					<p className="mt-1.5 text-sm text-[var(--text-secondary)]">
						新建课程时按行录入，或导入带知识点的课程包。
					</p>
				</div>
			) : visibleTopics.length === 0 ? (
				<div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-6 py-10 text-center">
					<p className="text-sm font-medium text-[var(--text-primary)]">当前筛选下没有匹配的知识点</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => setFilter("all")}
						className="mt-4 min-h-11 sm:min-h-9"
					>
						查看全部知识点
					</Button>
				</div>
			) : (
				<ol
					data-testid="course-topic-list"
					className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] shadow-[var(--shadow-card)]"
				>
					{visibleTopics.map((topic, index) => {
						const topicQuestionCounts = questionCountsByTopic.get(topic.id);
						const questionCount = topicQuestionCounts?.active ?? 0;
						const pausedQuestionCount = topicQuestionCounts?.paused ?? 0;
						const reviewAt = scheduledReviewAt(topic);
						const due = isLearningReviewDue(topic, nowMs);
						const tone = stageTone(topic.stage);
						const generating = generatingIds.has(topic.id);
						const topicError = topicErrors[topic.id];
						const dueDate = formatShortDate(reviewAt, timeZone);
						const masteredDate = formatShortDate(topic.masteredAt, timeZone);
						const resolvedPrereqs = topic.prerequisites.map((id) => ({
							id,
							topic: allTopicsById.get(id) ?? null,
						}));
						const pendingPrereqCount = resolvedPrereqs.filter(
							(item) => item.topic && item.topic.stage !== "mastered",
						).length;
						const urgent = topic.activeErrors > 0 || due;
						const materialRef = readMaterialRef(topic);
						const reviewLabel = topicNextStepLabel(topic, nowMs);

						return (
							<li
								key={topic.id}
								id={`course-topic-${topic.id}`}
								tabIndex={-1}
								data-testid={`course-topic-row-${topic.id}`}
								className={cn(
									"p-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)] md:p-5",
									highlightedTopicId === topic.id && "bg-[var(--bg-elevated)]",
								)}
							>
								<div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
									<div className="min-w-0 flex-1">
										<div className="flex flex-wrap items-center gap-2">
											<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
												{String(index + 1).padStart(2, "0")}
											</span>
											<h4 className="break-words text-base font-semibold text-[var(--text-primary)]">
												{topic.title}
											</h4>
											<span
												data-testid={`topic-stage-${topic.id}`}
												className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] px-2.5 py-0.5 text-xs font-medium"
												style={{ color: tone.color, backgroundColor: tone.bg }}
											>
												<StageIcon stage={topic.stage} />
												<span>{LEARNING_STAGE_LABEL[topic.stage]}</span>
											</span>
											{due && (
												<span
													className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] px-2.5 py-0.5 text-xs font-medium"
													style={{
														color: "var(--semantic-stuck)",
														backgroundColor: "var(--semantic-stuck-bg)",
													}}
												>
													<ClockIcon aria-hidden="true" className="size-3" />
													<span>已到期复习</span>
												</span>
											)}
											{/* topic.activeErrors 仅代表尚未独立答对的原错题（待订正），不含已订正待复习的题。 */}
											{topic.activeErrors > 0 && (
												<span
													title="尚未独立答对的原错题，需先独立订正"
													className="lh-tabular inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] px-2.5 py-0.5 text-xs font-medium"
													style={{
														color: "var(--semantic-stuck)",
														backgroundColor: "var(--semantic-stuck-bg)",
													}}
												>
													<AlertTriangleIcon aria-hidden="true" className="size-3" />
													<span>待订正 {topic.activeErrors}</span>
												</span>
											)}
											{materialRef && (
												<MaterialSourceLink
													materialRef={materialRef}
													testId={`topic-material-link-${topic.id}`}
												/>
											)}
										</div>

										<p
											data-testid={`topic-reason-${topic.id}`}
											className="mt-2 break-words text-sm leading-relaxed text-[var(--text-secondary)]"
										>
											{topic.reason}
										</p>

										<div className="lh-tabular mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-[var(--text-muted)]">
											<span>已答 {topic.attempts} 次</span>
											<span>· 独立答对 {topic.independentCorrect} 次</span>
											<span>· {questionCount} 道题</span>
											{pausedQuestionCount > 0 && (
												<span
													data-testid={`topic-paused-${topic.id}`}
													className="text-[var(--text-secondary)]"
												>
													· 已暂停 {pausedQuestionCount} 道
												</span>
											)}
											{dueDate && !due && <span>· 下次复习 {dueDate}</span>}
											{masteredDate && <span>· 掌握于 {masteredDate}</span>}
										</div>

										{resolvedPrereqs.length > 0 && (
											<div
												data-testid={`topic-prerequisites-${topic.id}`}
												className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-3"
											>
												<span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)]">
													<GitBranchIcon aria-hidden="true" className="size-3.5" />
													前置知识：
												</span>
												{resolvedPrereqs.map((prereq) => {
													const prereqMastered = prereq.topic?.stage === "mastered";
													const label = prereq.topic
														? `${prereq.topic.title}（${LEARNING_STAGE_LABEL[prereq.topic.stage]}）`
														: prereq.id;
													if (prereq.topic) {
														const target = prereq.topic;
														return (
															<button
																key={prereq.id}
																type="button"
																onClick={() => jumpToPrerequisite(target)}
																className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] sm:min-h-7"
															>
																{prereqMastered ? (
																	<CheckCircle2Icon
																		aria-hidden="true"
																		className="size-3.5 shrink-0 text-[var(--semantic-mastered)]"
																	/>
																) : (
																	<CircleDotIcon
																		aria-hidden="true"
																		className="size-3.5 shrink-0 text-[var(--semantic-stuck)]"
																	/>
																)}
																<span>{label}</span>
															</button>
														);
													}
													return (
														<span
															key={prereq.id}
															className="inline-flex items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs text-[var(--text-muted)]"
														>
															{label}
														</span>
													);
												})}
												{pendingPrereqCount > 0 && (
													<span className="text-xs text-[var(--semantic-stuck)]">
														尚有 {pendingPrereqCount} 项前置未稳定掌握
													</span>
												)}
											</div>
										)}
									</div>

									<div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-col sm:items-end">
										{questionCount > 0 ? (
											<>
												{archived ? (
													<Button
														type="button"
														size="sm"
														variant="outline"
														disabled
														title="课程已归档，请先恢复课程再练习"
														data-testid={`topic-review-${topic.id}`}
														className="min-h-11 sm:min-h-9"
													>
														<span>{reviewLabel}</span>
														<ArrowRightIcon aria-hidden="true" className="size-3.5" />
													</Button>
												) : (
													<Button
														asChild
														size="sm"
														variant={urgent ? "default" : "outline"}
														className="min-h-11 sm:min-h-9"
													>
														<Link
															href={topicReviewHref(topic.id)}
															data-testid={`topic-review-${topic.id}`}
														>
															<span>{reviewLabel}</span>
															<ArrowRightIcon aria-hidden="true" className="size-3.5" />
														</Link>
													</Button>
												)}
												<Button
													type="button"
													size="sm"
													variant="ghost"
													disabled={generating || archived}
													title={archived ? "课程已归档，请先恢复课程再出题" : undefined}
													data-testid={`topic-generate-${topic.id}`}
													onClick={() => {
														if (!archived) void onGenerateQuestion(topic.id);
													}}
													className="min-h-11 text-[var(--text-secondary)] sm:min-h-8"
												>
													{generating ? (
														<Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
													) : (
														<PlusIcon aria-hidden="true" className="size-3.5" />
													)}
													<span>{generating ? "生成中…" : "补充一题"}</span>
												</Button>
											</>
										) : (
											<>
												<Button
													type="button"
													size="sm"
													variant="outline"
													disabled={generating || archived}
													title={archived ? "课程已归档，请先恢复课程再出题" : undefined}
													data-testid={`topic-generate-${topic.id}`}
													onClick={() => {
														if (!archived) void onGenerateQuestion(topic.id);
													}}
													className="min-h-11 sm:min-h-9"
												>
													{generating ? (
														<Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
													) : (
														<PlusIcon aria-hidden="true" className="size-3.5" />
													)}
													<span>{generating ? "正在生成题目…" : "按需生成题目"}</span>
												</Button>
												<span className="text-xs text-[var(--text-muted)]">
													{pausedQuestionCount > 0 ? "暂无可用题目" : "暂无题目"}
												</span>
											</>
										)}
									</div>
								</div>

								{topicError && (
									<div
										role="alert"
										data-testid={`topic-error-${topic.id}`}
										className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--lh-error)]"
									>
										<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
										<span>{topicError}</span>
									</div>
								)}
							</li>
						);
					})}
				</ol>
			)}
		</section>
	);
}
