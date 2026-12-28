"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import {
	CalendarDaysIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	ChevronUpIcon,
	Loader2Icon,
	RefreshCwIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ExamAgenda, ExamAgendaItem } from "@/src/core";
import { validStudyDate } from "@/src/core";
import { cn } from "@/lib/utils";
import {
	examAgendaTodayHref,
	fetchExamAgenda,
	formatExamAgendaCountdown,
	groupExamAgendaDays,
} from "./exam-agenda-model";
import { TASK_KIND_LABEL } from "./review-model";

export interface ExamAgendaProps {
	courseId: string;
	examDate?: string;
	/** 课程日常时长；未传今日临时预算时作为今天预算。 */
	courseMinutes: number;
	/** 今日临时预算（复习页缩短时长）；未来日期仍按课程日常时长。 */
	minutes?: number;
	timeZone: string;
	archived?: boolean;
	/** 答题、改日期等外部数据变化后递增；仅展开时按新值刷新。 */
	refreshKey?: number;
	/** 已过期目标日期的改期入口；未提供时跳转到课程页修改。 */
	onChangeTarget?: () => void;
	/** 可选受控展开态：外层把触发按钮放到筛选同行时，由外层控制并在下方全宽展开面板。 */
	expanded?: boolean;
	onExpandedChange?: (expanded: boolean) => void;
	/** 隐藏内置触发按钮（配合 ExamAgendaToggle 与 panelId 使用，切课不卸载同行控件）。 */
	hideTrigger?: boolean;
	panelId?: string;
	fetchImpl?: typeof fetch;
	className?: string;
}

export interface ExamAgendaToggleProps {
	panelId: string;
	expanded: boolean;
	archived?: boolean;
	onToggle: () => void;
	className?: string;
}

/** 考前安排展开按钮：可内嵌在 ExamAgenda，也可放进复习筛选同行并与下方全宽面板绑定同一 aria-controls。 */
export function ExamAgendaToggle({
	panelId,
	expanded,
	archived = false,
	onToggle,
	className,
}: ExamAgendaToggleProps) {
	const panelOpen = expanded && !archived;
	return (
		<Button
			type="button"
			variant="outline"
			size="sm"
			data-testid="exam-agenda-toggle"
			aria-expanded={panelOpen}
			aria-controls={panelOpen ? panelId : undefined}
			disabled={archived}
			title={archived ? "课程已归档，恢复后可查看考前安排" : undefined}
			onClick={onToggle}
			className={cn("min-h-11 shrink-0 sm:min-h-9", className)}
		>
			<CalendarDaysIcon aria-hidden="true" className="size-4" />
			<span>考前安排</span>
			{panelOpen ? (
				<ChevronUpIcon aria-hidden="true" className="size-3.5 text-[var(--text-muted)]" />
			) : (
				<ChevronDownIcon aria-hidden="true" className="size-3.5 text-[var(--text-muted)]" />
			)}
		</Button>
	);
}

type AgendaLoadState =
	| { key: string; status: "loading" }
	| { key: string; status: "ready"; agenda: ExamAgenda }
	| { key: string; status: "error"; message: string };

/**
 * 学生按需展开的「考前安排」：未展开时绝不请求接口。
 * 关键约束：切课/切预算/答题/改日期时按请求键清掉旧内容并忽略迟到响应，绝不展示上门课数据。
 */
export function ExamAgenda({
	courseId,
	examDate,
	courseMinutes,
	minutes,
	timeZone,
	archived = false,
	refreshKey = 0,
	onChangeTarget,
	expanded: controlledExpanded,
	onExpandedChange,
	hideTrigger = false,
	panelId: externalPanelId,
	fetchImpl,
	className,
}: ExamAgendaProps) {
	const generatedPanelId = useId();
	const panelId = externalPanelId ?? generatedPanelId;
	const [uncontrolledExpanded, setUncontrolledExpanded] = useState(false);
	const isControlled = controlledExpanded !== undefined;
	const expanded = isControlled ? controlledExpanded : uncontrolledExpanded;
	const [retryNonce, setRetryNonce] = useState(0);
	const [load, setLoad] = useState<AgendaLoadState | null>(null);
	const seqRef = useRef(0);

	const setExpandedState = (next: boolean) => {
		if (!isControlled) setUncontrolledExpanded(next);
		onExpandedChange?.(next);
	};

	const normalizedCourseId = courseId.trim();
	const validExamDate = typeof examDate === "string" && validStudyDate(examDate);
	const fallbackMinutes = Number.isFinite(courseMinutes) && courseMinutes > 0 ? Math.round(courseMinutes) : 25;
	const requestMinutes =
		typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0
			? Math.round(minutes)
			: fallbackMinutes;
	const requestKey = [
		normalizedCourseId,
		validExamDate ? examDate : "",
		timeZone,
		String(requestMinutes),
		String(refreshKey),
		String(retryNonce),
	].join("\n");

	useEffect(() => {
		if (archived || !validExamDate) {
			if (!isControlled) setUncontrolledExpanded(false);
			onExpandedChange?.(false);
		}
	}, [archived, validExamDate, isControlled, onExpandedChange]);

	useEffect(() => {
		if (!expanded || archived || !validExamDate || !normalizedCourseId) {
			setLoad(null);
			return;
		}
		const seq = ++seqRef.current;
		const controller = new AbortController();
		setLoad({ key: requestKey, status: "loading" });
		void fetchExamAgenda({
			courseId: normalizedCourseId,
			timeZone,
			minutes: requestMinutes,
			signal: controller.signal,
			fetchImpl,
		})
			.then((agenda) => {
				if (seq !== seqRef.current) return;
				setLoad({ key: requestKey, status: "ready", agenda });
			})
			.catch((error: unknown) => {
				if (controller.signal.aborted || seq !== seqRef.current) return;
				const message =
					error instanceof Error && error.message.trim().length > 0
						? error.message
						: "无法读取考前安排，请稍后重试。";
				setLoad({ key: requestKey, status: "error", message });
			});
		return () => {
			controller.abort();
			seqRef.current += 1;
		};
	}, [
		expanded,
		archived,
		validExamDate,
		normalizedCourseId,
		timeZone,
		requestMinutes,
		requestKey,
		fetchImpl,
	]);

	if (!normalizedCourseId || !validExamDate) return null;

	const panelOpen = expanded && !archived;
	if (hideTrigger && !panelOpen) return null;
	const activeLoad = panelOpen && load?.key === requestKey ? load : null;

	const handleToggle = () => {
		if (archived) return;
		if (expanded) {
			setExpandedState(false);
			setLoad(null);
			return;
		}
		setLoad(null);
		setExpandedState(true);
	};

	const handleRetry = () => {
		setLoad(null);
		setRetryNonce((nonce) => nonce + 1);
	};

	return (
		<div data-testid="exam-agenda" className={cn("min-w-0", className)}>
			{!hideTrigger && (
				<ExamAgendaToggle
					panelId={panelId}
					expanded={panelOpen}
					archived={archived}
					onToggle={handleToggle}
				/>
			)}

			{panelOpen && (
				<section
					id={panelId}
					data-testid="exam-agenda-panel"
					aria-label="考前安排"
					className={cn("border-t border-[var(--border-hairline)] pt-3", !hideTrigger && "mt-3")}
				>
					{activeLoad?.status === "ready" ? (
						<ExamAgendaContent
							agenda={activeLoad.agenda}
							courseId={normalizedCourseId}
							fallbackTodayBudget={requestMinutes}
							onChangeTarget={onChangeTarget}
						/>
					) : activeLoad?.status === "error" ? (
						<div
							role="alert"
							data-testid="exam-agenda-error"
							className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3 py-2 text-xs text-[var(--semantic-stuck)]"
						>
							<span className="min-w-0 break-words">{activeLoad.message}</span>
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="exam-agenda-retry"
								className="min-h-11 sm:min-h-8"
								onClick={handleRetry}
							>
								<RefreshCwIcon aria-hidden="true" className="size-3.5" /> 重试
							</Button>
						</div>
					) : (
						<div
							role="status"
							data-testid="exam-agenda-loading"
							className="flex items-center gap-2 py-2 text-xs text-[var(--text-secondary)]"
						>
							<Loader2Icon aria-hidden="true" className="size-3.5 animate-spin text-[var(--text-muted)]" />
							<span>正在读取考前安排…</span>
						</div>
					)}
				</section>
			)}
		</div>
	);
}

function ExamAgendaContent({
	agenda,
	courseId,
	fallbackTodayBudget,
	onChangeTarget,
}: {
	agenda: ExamAgenda;
	courseId: string;
	fallbackTodayBudget: number;
	onChangeTarget?: () => void;
}) {
	const past = agenda.status === "past";
	const todayDay = agenda.days.find((day) => day.date === agenda.today) ?? agenda.days[0];
	const todayBudget = todayDay?.budget ?? fallbackTodayBudget;
	const groups = groupExamAgendaDays(agenda.days, agenda.today);

	return (
		<div className="min-w-0">
			<div
				data-testid="exam-agenda-summary"
				className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"
			>
				<p className="font-ui inline-flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-sm font-semibold text-[var(--text-primary)]">
					<span>{formatExamAgendaCountdown(agenda)}</span>{" "}
					<span className="lh-tabular font-mono text-xs font-normal text-[var(--text-secondary)]">
						{agenda.examDate}
					</span>
				</p>
				{!past && (
					<p
						data-testid="exam-agenda-budget"
						className="lh-tabular text-xs text-[var(--text-muted)]"
					>
						今天 {todayBudget} 分钟 · 之后每天 {agenda.dailyMinutes} 分钟
					</p>
				)}
			</div>

			{!past && agenda.truncated && (
				<p
					data-testid="exam-agenda-truncated"
					className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]"
				>
					考试较远，最多展示含今天在内的 31 天，当前仅安排到{" "}
					<span className="lh-tabular font-mono">{agenda.through}</span>。
				</p>
			)}

			{past && (
				<div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-secondary)]">
					<span>考试日期已过，当前不再排任务。</span>
					<ExamAgendaChangeTarget
						courseId={courseId}
						onChangeTarget={onChangeTarget}
					/>
				</div>
			)}

			{!past && groups.length > 0 && (
				<div className="mt-3 divide-y divide-[var(--border-hairline)]">
					{groups.map((group) => {
						if (group.kind === "empty") {
							return (
								<p
									key={`${group.startDate}:${group.endDate}`}
									data-testid="exam-agenda-empty-range"
									className="lh-tabular py-2 text-xs text-[var(--text-muted)]"
								>
									<time dateTime={group.startDate}>{group.startDate}</time>
									{group.dayCount > 1 && (
										<>
											{" 至 "}
											<time dateTime={group.endDate}>{group.endDate}</time>
										</>
									)}
									{" · "}
									{group.dayCount > 1 ? `${group.dayCount} 天无安排` : "无安排"}
								</p>
							);
						}
						return (
							<div
								key={group.date}
								data-testid={`exam-agenda-day-${group.date}`}
								className="py-2.5 first:pt-1 last:pb-0"
							>
								<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
									<h3 className="font-ui inline-flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-[var(--text-primary)]">
										{group.kind === "today" && (
											<>
												<span className="text-xs font-medium text-[var(--text-secondary)]">今天</span>{" "}
											</>
										)}
										<time dateTime={group.date} className="lh-tabular">
											{group.date}
										</time>
									</h3>
									<span className="lh-tabular text-xs text-[var(--text-muted)]">
										可用 {group.budget} 分钟
									</span>
								</div>
								{group.items.length === 0 ? (
									<p className="mt-1.5 text-xs text-[var(--text-muted)]">
										{group.kind === "today" ? "今天没有待安排任务。" : "当天没有安排。"}
									</p>
								) : (
									<ul className="mt-1.5 divide-y divide-[var(--border-hairline)]">
										{group.items.map((item, index) => (
											<li key={`${item.topicId}:${item.questionId ?? index}`} className="min-w-0">
												{group.kind === "today" ? (
													/* 不使用负横向外边距（原 -mx-2 导致各宽度超出容器 8px）；用克制右箭头标明今日行可直达练习，不增加阴影。 */
													<Link
														href={examAgendaTodayHref(item, courseId, group.budget)}
														data-testid={`exam-agenda-today-item-${item.topicId}`}
														className="group flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-md px-2 py-2 transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:ring-inset"
													>
														<div className="flex min-w-0 flex-1 flex-col gap-1">
															<AgendaItemBody item={item} />
														</div>
														<ChevronRightIcon
															aria-hidden="true"
															data-testid="exam-agenda-today-arrow"
															className="size-4 shrink-0 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--text-primary)] motion-reduce:transition-none"
														/>
													</Link>
												) : (
													<div
														data-testid={`exam-agenda-future-item-${item.topicId}`}
														className="flex min-w-0 flex-col gap-1 px-2 py-2"
													>
														<AgendaItemBody item={item} />
													</div>
												)}
											</li>
										))}
									</ul>
								)}
							</div>
						);
					})}
				</div>
			)}

			{!past && groups.length === 0 && (
				<p className="mt-2 text-xs text-[var(--text-muted)]">当前没有可展示的安排。</p>
			)}

			{agenda.unplaced.length > 0 && (
				<section
					data-testid="exam-agenda-unplaced"
					className="mt-3 border-t border-[var(--border-hairline)] pt-2.5"
				>
					<h3 className="font-ui text-xs font-medium text-[var(--text-secondary)]">暂未排入</h3>
					<ul className="mt-1.5 space-y-1.5">
						{agenda.unplaced.map((entry) => (
							<li
								key={entry.topicId}
								className="min-w-0 break-words text-xs leading-relaxed text-[var(--text-secondary)]"
							>
								<span className="font-medium text-[var(--text-primary)]">{entry.title}</span>
								<span>：{entry.reason}</span>
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}

/** 仅在展示层把冗长的引擎说明润色为自然简短的中文，保留前置未通过与冲刺/无题等真实语义。 */
function formatAgendaItemReason(item: ExamAgendaItem): string {
	const conditions = Array.isArray(item.conditionalOn)
		? item.conditionalOn.map((title) => title.trim()).filter(Boolean)
		: [];
	const trimmedReason = item.reason.trim();
	if (conditions.length > 0) {
		const prereq = `需先通过「${conditions.join("」、「")}」`;
		if (!trimmedReason || /^先通过「.+」的检查，再学这一节。?$/.test(trimmedReason)) {
			return prereq;
		}
		return `${prereq} · ${trimmedReason}`;
	}
	const compactTemplates: Record<string, string> = {
		"前置知识已具备，开始学习新知识点（考试冲刺）": "可以开始学习（冲刺）",
		"前置知识已具备，开始学习新知识点": "可以开始学习",
		"前置知识已具备，但暂无现成题目，可先学习讲解或生成题目（考试冲刺）": "可以开始学习，暂无题目（冲刺）",
		"前置知识已具备，但暂无现成题目，可先学习讲解或生成题目": "可以开始学习，暂无题目",
		"已到复习时间，先完成到期复习（考试冲刺）": "该复习了（冲刺）",
		"已到复习时间，先完成到期复习": "该复习了",
	};
	return compactTemplates[trimmedReason] ?? trimmedReason;
}

function AgendaItemBody({ item }: { item: ExamAgendaItem }) {
	const reason = formatAgendaItemReason(item);
	return (
		<>
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
				<span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
					<span className="min-w-0 break-words text-sm font-medium text-[var(--text-primary)]">
						{item.title}
					</span>
					<span className="rounded-sm bg-[var(--bg-hover)] px-1.5 py-0.5 text-xs text-[var(--text-secondary)]">
						{TASK_KIND_LABEL[item.kind]}
					</span>
				</span>
				<span className="lh-tabular shrink-0 text-xs text-[var(--text-muted)]">
					{item.minutes} 分钟
				</span>
			</div>
			{reason && (
				<p className="min-w-0 break-words text-xs leading-relaxed text-[var(--text-secondary)]">
					{reason}
				</p>
			)}
		</>
	);
}

function ExamAgendaChangeTarget({
	courseId,
	onChangeTarget,
}: {
	courseId: string;
	onChangeTarget?: () => void;
}) {
	if (onChangeTarget) {
		return (
			<Button
				type="button"
				variant="outline"
				size="sm"
				data-testid="exam-agenda-change-target"
				className="min-h-11 sm:min-h-9"
				onClick={onChangeTarget}
			>
				去改目标日期
			</Button>
		);
	}
	return (
		<Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-9">
			<Link
				href={`/courses?id=${encodeURIComponent(courseId)}`}
				data-testid="exam-agenda-change-target"
			>
				去改目标日期
			</Link>
		</Button>
	);
}
