"use client";

import type { RefObject } from "react";
import {
	AlertCircleIcon,
	ArchiveIcon,
	ArchiveRestoreIcon,
	DownloadIcon,
	Loader2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { LearningCourse } from "@/src/core";
import { coursePackDownloadUrl, formatShortDate } from "./course-helpers";

/** 归档确认：只确认一次，说明保留记录与从计划隐藏，Esc 取消并由父级归还焦点。 */
export function ArchiveConfirmPanel({
	confirmRef,
	courseTitle,
	busy,
	error,
	onConfirm,
	onCancel,
}: {
	confirmRef: RefObject<HTMLButtonElement | null>;
	courseTitle: string;
	busy: boolean;
	error: string | null;
	onConfirm: () => void;
	onCancel: () => void;
}) {
	return (
		<div
			id="course-archive-confirm-panel"
			role="group"
			aria-label="确认归档课程"
			data-testid="course-archive-confirm"
			onKeyDown={(event) => {
				if (event.key === "Escape" && !busy) {
					event.stopPropagation();
					onCancel();
				}
			}}
			className="mt-5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-3 text-sm"
		>
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<div className="flex min-w-0 items-start gap-2">
					<ArchiveIcon
						aria-hidden="true"
						className="mt-0.5 size-4 shrink-0 text-[var(--text-muted)]"
					/>
					<div className="min-w-0">
						<p className="break-words font-medium text-[var(--text-primary)]">
							归档「{courseTitle}」？
						</p>
						<p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
							归档会保留课程与全部学习记录，仅从学习计划中隐藏；可随时在已归档课程中恢复。
						</p>
					</div>
				</div>
				<div className="flex shrink-0 flex-wrap items-center gap-2">
					<Button
						ref={confirmRef}
						type="button"
						variant="outline"
						data-testid="course-archive-confirm-button"
						disabled={busy}
						onClick={onConfirm}
						className="min-h-11 sm:min-h-9"
					>
						{busy ? (
							<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
						) : (
							<ArchiveIcon aria-hidden="true" className="size-4" />
						)}
						<span>{busy ? "归档中…" : "确认归档"}</span>
					</Button>
					<Button
						type="button"
						variant="ghost"
						data-testid="course-archive-cancel"
						disabled={busy}
						onClick={onCancel}
						className="min-h-11 sm:min-h-9"
					>
						取消
					</Button>
				</div>
			</div>
			{error && (
				<div
					role="alert"
					data-testid="course-archive-error"
					className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--lh-error)]"
				>
					<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
					<span>{error}</span>
				</div>
			)}
		</div>
	);
}

/** 紧凑的已归档课程列表：仅在存在归档课程时出现，支持选中、恢复与导出，保留可恢复入口。 */
export function ArchivedCourseList({
	courses,
	selectedId,
	timeZone,
	busyCourseId,
	errors,
	onSelect,
	onRestore,
}: {
	courses: readonly LearningCourse[];
	selectedId: string | null;
	timeZone: string;
	busyCourseId: string | null;
	errors: Readonly<Record<string, string>>;
	onSelect: (courseId: string) => void;
	onRestore: (course: LearningCourse) => Promise<void> | void;
}) {
	if (courses.length === 0) return null;

	return (
		<div
			data-testid="course-archived-list"
			className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3"
		>
			<div className="flex items-center justify-between px-2 pb-2">
				<h2 className="text-xs font-medium text-[var(--text-muted)]">已归档</h2>
				<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
					{courses.length}
				</span>
			</div>

			<ul className="space-y-1.5">
				{courses.map((course) => {
					const active = selectedId === course.id;
					const archivedDate = formatShortDate(course.archivedAt, timeZone);
					const busy = busyCourseId === course.id;
					const error = errors[course.id];
					return (
						<li
							key={course.id}
							data-testid={`course-archived-row-${course.id}`}
							className={cn(
								"rounded-lg border px-2 py-1.5",
								active
									? "border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-[var(--shadow-card)]"
									: "border-transparent",
							)}
						>
							<button
								type="button"
								data-testid={`course-archived-item-${course.id}`}
								aria-current={active ? "true" : undefined}
								onClick={() => onSelect(course.id)}
								className="flex min-h-11 w-full cursor-pointer flex-col gap-0.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
							>
								<span className="break-words text-sm font-medium leading-snug text-[var(--text-primary)]">
									{course.title}
								</span>
								{archivedDate && (
									<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
										归档于 {archivedDate}
									</span>
								)}
							</button>

							{!active && (
								<div className="mt-1 flex flex-wrap items-center gap-1.5 px-1.5 pb-1">
								<Button
									type="button"
									variant="outline"
									size="sm"
									data-testid={`course-archived-restore-${course.id}`}
									disabled={busyCourseId !== null}
									onClick={() => void onRestore(course)}
									className="min-h-11 sm:min-h-8"
								>
									{busy ? (
										<Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" />
									) : (
										<ArchiveRestoreIcon aria-hidden="true" className="size-3.5" />
									)}
									<span>{busy ? "恢复中…" : "恢复"}</span>
								</Button>
								<Button asChild variant="ghost" size="sm" className="min-h-11 sm:min-h-8">
									<a
										href={coursePackDownloadUrl(course.id)}
										download={`huoran-course-${course.id}.json`}
										data-testid={`course-archived-export-${course.id}`}
									>
										<DownloadIcon aria-hidden="true" className="size-3.5" />
										<span>导出</span>
									</a>
								</Button>
								</div>
							)}

							{!active && error && (
								<div
									role="alert"
									data-testid={`course-restore-error-${course.id}`}
									className="mx-1.5 mb-0.5 flex items-start gap-2 rounded-lg border border-[var(--lh-error)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs text-[var(--lh-error)]"
								>
									<AlertCircleIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
									<span>{error}</span>
								</div>
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}
