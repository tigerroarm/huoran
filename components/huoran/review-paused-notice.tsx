"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { BookOpenIcon, CirclePauseIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { buildCourseRecoveryUrl } from "./review-model";

export interface ReviewPausedNoticeProps {
	testId: string;
	courseLinkTestId?: string;
	courseId?: string;
	title: string;
	children: ReactNode;
	/** 内嵌在题目卡片中时去掉外层再次套卡片的边框。 */
	embedded?: boolean;
	className?: string;
}

/**
 * 复习/考试中的暂停题说明：只告知暂停状态与回课程恢复入口，
 * 实际暂停或恢复动作留在错题本或课程页，这里不新增写接口。
 */
export function ReviewPausedNotice({
	testId,
	courseLinkTestId,
	courseId,
	title,
	children,
	embedded = false,
	className,
}: ReviewPausedNoticeProps) {
	return (
		<div
			role="status"
			data-testid={testId}
			className={cn(
				"flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between",
				!embedded && "rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-4",
				className,
			)}
		>
			<div className="flex min-w-0 items-start gap-2">
				<CirclePauseIcon
					aria-hidden="true"
					className="mt-0.5 size-4 shrink-0 text-[var(--text-secondary)]"
				/>
				<div className="min-w-0 space-y-1">
					<p className="text-sm font-medium text-[var(--text-primary)]">{title}</p>
					<div className="min-w-0 break-words text-xs leading-relaxed text-[var(--text-secondary)]">
						{children}
					</div>
				</div>
			</div>
			<Button
				asChild
				variant="outline"
				size="sm"
				className="min-h-11 w-full min-w-0 shrink-0 sm:min-h-9 sm:w-auto"
			>
				<Link href={buildCourseRecoveryUrl(courseId)} data-testid={courseLinkTestId}>
					<BookOpenIcon aria-hidden="true" className="size-3.5" />
					<span className="min-w-0 break-words">回课程恢复</span>
				</Link>
			</Button>
		</div>
	);
}
