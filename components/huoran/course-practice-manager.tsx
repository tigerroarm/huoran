"use client";

import { useId, useState } from "react";
import { ChevronDownIcon, ChevronUpIcon, PauseIcon } from "lucide-react";
import { InlineHostMarkdown } from "@/components/host-markdown";
import type { LearningTopic, PracticeQuestion } from "@/src/core";
import {
	groupCoursePracticeQuestions,
	isQuestionPaused,
} from "./course-helpers";
import { QuestionPause } from "./question-pause";

/**
 * 课程练习题管理折叠区：
 * 有题（含全部暂停）即显示；按知识点与完整题面管理，暂停/恢复成功后由外层刷新快照，
 * 不改动课程表单草稿，也不让长题面在窄屏被截断。
 */
export function CoursePracticeManager({
	topics,
	questions,
	onChanged,
}: {
	topics: readonly LearningTopic[];
	questions: readonly PracticeQuestion[];
	onChanged: (questionId: string, paused: boolean) => void | Promise<void>;
}) {
	const panelId = useId();
	const [open, setOpen] = useState(false);
	const groups = groupCoursePracticeQuestions(topics, questions);
	const totalCount = groups.reduce((sum, group) => sum + group.questions.length, 0);
	const pausedCount = groups.reduce((sum, group) => sum + group.pausedCount, 0);
	const activeCount = totalCount - pausedCount;

	if (totalCount === 0) return null;

	return (
		<section aria-label="管理练习题" data-testid="course-practice-manager" className="mt-6">
			<div className="overflow-hidden rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] shadow-[var(--shadow-card)]">
				<button
					type="button"
					data-testid="course-practice-manager-toggle"
					aria-expanded={open}
					aria-controls={open ? panelId : undefined}
					onClick={() => setOpen((value) => !value)}
					className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--bg-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)] md:px-5"
				>
					<span className="min-w-0">
						<span className="block font-ui text-lg font-semibold text-[var(--text-primary)]">
							管理练习题
						</span>
						<span
							data-testid="course-practice-summary"
							className="lh-tabular mt-1 block text-sm text-[var(--text-secondary)]"
						>
							共 <span className="font-mono">{totalCount}</span> 道 · 可用{" "}
							<span className="font-mono">{activeCount}</span> 道 · 已暂停{" "}
							<span data-testid="course-practice-paused-count" className="font-mono">
								{pausedCount}
							</span>{" "}
							道
						</span>
					</span>
					{open ? (
						<ChevronUpIcon
							aria-hidden="true"
							className="size-4 shrink-0 text-[var(--text-muted)]"
						/>
					) : (
						<ChevronDownIcon
							aria-hidden="true"
							className="size-4 shrink-0 text-[var(--text-muted)]"
						/>
					)}
				</button>

				{open && (
					<div
						id={panelId}
						data-testid="course-practice-manager-panel"
						className="space-y-4 border-t border-[var(--border-hairline)] p-4 md:p-5"
					>
						{groups.map((group) => (
							<section
								key={group.topic.id}
								aria-label={group.topic.title}
								data-testid={`course-practice-topic-${group.topic.id}`}
								className="min-w-0"
							>
								<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
									<h3 className="min-w-0 break-words font-ui text-base font-semibold text-[var(--text-primary)]">
										{group.topic.title}
									</h3>
									<span className="lh-tabular shrink-0 font-mono text-xs text-[var(--text-muted)]">
										可用 {group.activeCount} · 已暂停 {group.pausedCount}
									</span>
								</div>

								<ul className="mt-2 space-y-2">
									{group.questions.map((question) => {
										const paused = isQuestionPaused(question);
										return (
											<li
												key={question.id}
												data-testid={`course-practice-question-${question.id}`}
												className="min-w-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5"
											>
												<div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
													<div className="min-w-0 flex-1 space-y-1.5">
														<div className="flex flex-wrap items-center gap-2 text-xs">
															{paused ? (
																<span
																	data-testid={`course-practice-paused-${question.id}`}
																	className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-0.5 font-medium text-[var(--text-secondary)]"
																>
																	<PauseIcon
																		aria-hidden="true"
																		className="size-3"
																	/>
																	<span>已暂停</span>
																</span>
															) : (
																<span className="text-[var(--text-muted)]">可用</span>
															)}
														</div>
														<div
															data-testid={`course-practice-prompt-${question.id}`}
															className="min-w-0 whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--text-primary)]"
														>
															<InlineHostMarkdown text={question.prompt} plainMath />
														</div>
													</div>
													<div
														data-testid={`course-practice-action-${question.id}`}
														className="flex shrink-0 items-start sm:justify-end"
													>
														<QuestionPause question={question} onChanged={onChanged} />
													</div>
												</div>
											</li>
										);
									})}
								</ul>
							</section>
						))}
					</div>
				)}
			</div>
		</section>
	);
}
