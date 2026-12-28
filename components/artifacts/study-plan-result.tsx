"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import type { ArtifactPartProps } from "@/src/core";
import { allowedStudyHref, readStudyPlanResultLinks, type StudyPlanResultLinks } from "@/components/ai-elements/study-link";
import { ToolCallCard } from "@/components/artifacts/tool-call-card";
import { Button } from "@/components/ui/button";

/** 计划结果里的可点入口始终再走一次 allowedStudyHref；即使结构化结果通过
 *  预检，也不会把未知协议或异常路径渲染成可点击链接。 */
function StudyResultLink({ href, testId, children }: { href: string; testId?: string; children: ReactNode }) {
	const safe = allowedStudyHref(href);
	if (!safe) return null;
	return (
		<Link
			href={safe}
			data-testid={testId}
			className="inline-flex min-h-11 min-w-0 max-w-full items-center rounded-sm text-sm font-medium text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary sm:min-h-9"
		>
			<span className="min-w-0 break-words">{children}</span>
		</Link>
	);
}

function fallbackEntries(plan: StudyPlanResultLinks) {
	const entries = [
		...plan.choices.map((choice) => ({ href: choice.href, title: choice.title, testId: "study-plan-choice-link" })),
		...plan.links.map((link) => ({ href: link.href, title: link.label, testId: "study-plan-link" })),
		...plan.courses.map((course) => ({ href: course.href, title: course.title, testId: "study-plan-course-link" })),
	];
	const seen = new Set<string>();
	return entries.filter((entry) => {
		if (seen.has(entry.href)) return false;
		seen.add(entry.href);
		return true;
	});
}

/** tool-study_plan 的紧凑结果：任务名 + 分钟、考试日期核对动作始终可见，
 *  模型正文漏写链接时学生仍有稳定入口；原始输入/输出继续折叠在既有 trace 中。 */
export function StudyPlanResultCard({ part }: ArtifactPartProps) {
	if (part.state !== "output-available") return <ToolCallCard part={part} />;
	const plan = readStudyPlanResultLinks(part.output);
	if (!plan) return <ToolCallCard part={part} />;
	const tasks = plan.tasks.flatMap((task) => {
		const href = allowedStudyHref(task.href);
		return href ? [{ ...task, href }] : [];
	});
	const examHref = plan.examSuggestion ? allowedStudyHref(plan.examSuggestion.href) : null;
	const exam = plan.examSuggestion && examHref ? { ...plan.examSuggestion, href: examHref } : null;
	const fallback = tasks.length === 0 && !exam ? fallbackEntries(plan) : [];
	const hasClickable = tasks.length > 0 || exam !== null || fallback.length > 0;
	if (!hasClickable) return <ToolCallCard part={part} />;

	return (
		<div data-testid="study-plan-result" className="mx-auto my-2 w-full max-w-2xl space-y-2">
			{tasks.length > 0 && (
				<ul className="space-y-0.5" aria-label="学习任务入口">
					{tasks.map((task, index) => (
						<li key={`${task.href}-${index}`} className="flex min-w-0 items-center justify-between gap-3">
							<StudyResultLink href={task.href} testId="study-plan-task-link">{task.title}</StudyResultLink>
							{task.minutes !== null && (
								<span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{task.minutes} 分钟</span>
							)}
						</li>
					))}
				</ul>
			)}
			{exam && (
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-9">
						<Link href={exam.href} data-testid="study-plan-exam-link">
							核对考试日期{exam.date ? ` ${exam.date}` : ""}
						</Link>
					</Button>
				</div>
			)}
			{fallback.length > 0 && (
				<ul className="space-y-0.5" aria-label="学习计划入口">
					{fallback.map((entry, index) => (
						<li key={`${entry.href}-${index}`} className="min-w-0">
							<StudyResultLink href={entry.href} testId={entry.testId}>{entry.title}</StudyResultLink>
						</li>
					))}
				</ul>
			)}
			<ToolCallCard part={part} />
		</div>
	);
}
