"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	ChevronDownIcon,
	ChevronUpIcon,
	ClockIcon,
	HistoryIcon,
	Loader2Icon,
	PauseCircleIcon,
	PlayIcon,
	ShuffleIcon,
	Repeat2Icon,
	SparklesIcon,
	WaypointsIcon,
	XCircleIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlainMathText } from "@/components/plain-math-text";
import { StatusBadge } from "@/components/ui/status-badge";
import type { GradedAttempt, PracticeQuestion } from "@/src/core";
import { cn } from "@/lib/utils";
import { MaterialSourceLink } from "./material-source-link";
import { readMaterialRef } from "./material-types";
import { attemptLabel, formatOptionLetter, formatTimestamp } from "./review-model";
import { ReviewPracticeCard } from "./review-practice-card";
import {
	REASONING_REVIEW_JUDGMENT_LABEL,
	REASONING_REVIEW_REFERENCE_NOTE,
	ReasoningReview,
	parseReasoningReview,
	type ReasoningReviewJudgment,
} from "./reasoning-review";
import { ATTEMPT_KIND_LABEL, type MistakeViewItem } from "./mistake-model";
import { MISTAKE_VIEW_ERROR, recordMistakeView, type MistakeViewSection } from "./mistake-view-record";
import { QuestionPause } from "./question-pause";

export interface MistakeCardProps {
	item: MistakeViewItem;
	/** 点击“生成变式”后由父组件先 POST generate 并刷新快照，返回生成的新题目供立即作答。 */
	onGenerateVariant: (question: PracticeQuestion) => Promise<PracticeQuestion | null>;
	onLocalPractice?: (question: PracticeQuestion) => Promise<PracticeQuestion>;
	/** 重练或变式提交成功后通知父组件刷新错题本快照（例如自动更新“已解决”状态）。 */
	onPracticeAnswered: (attempt: GradedAttempt) => void;
	/**
	 * 卡片是否处于需要受实时刷新保护的活跃态（正在重练/查看答案反馈/生成变式/已展开解法或历史）。
	 * 父组件据此在后台刷新期间保留该卡片不卸载，避免撤掉重练草稿或已展开反馈。
	 */
	onPinnedChange?: (questionId: string, pinned: boolean) => void;
	/** 学生显式暂停或恢复成功后，由父组件刷新错题本快照。 */
	onPauseChanged?: (questionId: string, paused: boolean) => void | Promise<void>;
	fetchImpl?: typeof fetch;
}

/**
 * 错题本单条卡片。
 * 防泄题约束（关键）：
 * - 默认状态下（detailsOpen=false, historyOpen=false），DOM 中严禁输出标准答案标识、正确解法正文、
 *   可能含答案的错因诊断以及含答对记录的复习历史；
 * - 只有用户主动点击“展开错因与解法”或“复习历史”后才渲染对应区域；
 * - 点击“立即重练”时自动收起已展开的解法，防止重练时泄题；重练复用 ReviewPracticeCard，已有题目零密钥可答。
 */
export function MistakeCard({
	item,
	onGenerateVariant,
	onLocalPractice,
	onPracticeAnswered,
	onPinnedChange,
	onPauseChanged,
	fetchImpl,
}: MistakeCardProps) {
	const {
		mistake,
		topicTitle,
		courseTitle,
		stageLabel,
		status,
		resolved,
		repeatedErrorCount,
		errorPattern,
		sharedErrorPattern,
		orderedHistory,
		latestWrong,
		helpedCorrect,
	} = item;
	// 错因、选择、解析一律以最近一次答错为准；之后借助提示/解法答对不会让原误区消失。
	const { question } = mistake;
	const attempt = latestWrong;
	// 暂停时间戳可能是 0，必须显式检查 !== undefined。
	const pausedAt = question.pausedAt;
	const paused = pausedAt !== undefined;

	// 防泄题：默认不展开正确解法、错因与复习历史
	const [detailsOpen, setDetailsOpen] = useState(false);
	const [historyOpen, setHistoryOpen] = useState(false);
	// 展开前必须先记“已查看”成功：请求中整卡锁定防双击；失败不展开、不动重练草稿，仅给重试入口。
	const [viewing, setViewing] = useState<MistakeViewSection | null>(null);
	const [viewError, setViewError] = useState<{ section: MistakeViewSection; message: string } | null>(null);
	const viewingRef = useRef(false);
	// 序号用于作废过期请求（开始重练/卸载后迟到的成功结果不得再展开答案）。
	const viewSeqRef = useRef(0);
	const aliveRef = useRef(true);
	const questionIdRef = useRef(question.id);
	questionIdRef.current = question.id;
	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	// 行内重练 / 变式作答状态
	const [activePractice, setActivePractice] = useState<{
		kind: "retry" | "variant" | "local";
		question: PracticeQuestion;
		runKey: number;
	} | null>(null);
	const [reviewJudgments, setReviewJudgments] = useState<Record<string, ReasoningReviewJudgment>>({});
	const handleReviewJudgment = (attemptId: string, judgment: ReasoningReviewJudgment) => {
		setReviewJudgments((previous) =>
			previous[attemptId] === judgment ? previous : { ...previous, [attemptId]: judgment },
		);
	};
	const [generatingVariant, setGeneratingVariant] = useState(false);
	const [loadingLocal, setLoadingLocal] = useState(false);
	const practiceRef = useRef<HTMLDivElement>(null);
	const preparing = generatingVariant || loadingLocal;
	useEffect(() => {
		if (!activePractice) return;
		practiceRef.current?.focus({ preventScroll: true });
		practiceRef.current?.scrollIntoView?.({ block: "nearest" });
	}, [activePractice]);
	const [variantError, setVariantError] = useState<{ message: string; local: boolean } | null>(null);

	const onPinnedChangeRef = useRef(onPinnedChange);
	onPinnedChangeRef.current = onPinnedChange;
	// 只要正在重练/看提交后反馈、生成变式，或主动展开了解法/历史，后台刷新都不得撤掉此卡片。
	const pinned = activePractice !== null || preparing || detailsOpen || historyOpen || viewing !== null || viewError !== null;
	useEffect(() => {
		onPinnedChangeRef.current?.(question.id, pinned);
	}, [question.id, pinned]);
	useEffect(() => {
		return () => {
			onPinnedChangeRef.current?.(question.id, false);
		};
	}, [question.id]);

	const cancelPendingView = () => {
		viewSeqRef.current += 1;
		viewingRef.current = false;
		setViewing(null);
	};

	const toggleSection = async (section: MistakeViewSection) => {
		const isOpen = section === "solution" ? detailsOpen : historyOpen;
		const setOpen = section === "solution" ? setDetailsOpen : setHistoryOpen;
		// 收起不发请求。
		if (isOpen) {
			setOpen(false);
			setViewError(null);
			return;
		}
		if (viewingRef.current) return;
		viewingRef.current = true;
		const seq = ++viewSeqRef.current;
		const requestQuestionId = question.id;
		setViewing(section);
		setViewError(null);
		try {
			await recordMistakeView(requestQuestionId, section, fetchImpl);
			if (aliveRef.current && seq === viewSeqRef.current && questionIdRef.current === requestQuestionId) {
				setOpen(true);
			}
		} catch (error) {
			if (aliveRef.current && seq === viewSeqRef.current && questionIdRef.current === requestQuestionId) {
				setViewError({ section, message: error instanceof Error ? error.message : MISTAKE_VIEW_ERROR });
			}
		} finally {
			// 已被取消或作废的旧请求不得改动后来请求的加载态。
			if (seq === viewSeqRef.current) {
				viewingRef.current = false;
				if (aliveRef.current) setViewing(null);
			}
		}
	};

	const openPractice = (kind: "retry" | "variant" | "local", selected: PracticeQuestion) => {
		cancelPendingView();
		setViewError(null);
		// 进入重练前自动收起解析与历史，避免界面上方泄题
		setDetailsOpen(false);
		setHistoryOpen(false);
		setVariantError(null);
		setActivePractice((prev) => ({
			kind,
			question: selected,
			runKey: (prev?.runKey ?? 0) + 1,
		}));
	};

	const handleLocalPractice = async () => {
		if (!onLocalPractice || preparing) return;
		setLoadingLocal(true);
		setVariantError(null);
		try {
			const next = await onLocalPractice(question);
			if (aliveRef.current) openPractice("local", next);
		} catch (error) {
			if (aliveRef.current) setVariantError({ local: true, message: error instanceof Error ? error.message : "暂时无法读取题库，请重试。" });
		} finally {
			if (aliveRef.current) setLoadingLocal(false);
		}
	};

	const handleTriggerVariant = async () => {
		setGeneratingVariant(true);
		setVariantError(null);
		try {
			const created = await onGenerateVariant(question);
			if (created && aliveRef.current) openPractice("variant", created);
		} catch (error) {
			setVariantError({ local: false, message: error instanceof Error ? error.message : "生成变式题失败，请稍后重试。" });
		} finally {
			setGeneratingVariant(false);
		}
	};

	const myChoiceLetter = formatOptionLetter(attempt.choice);
	const myChoiceText = question.options[attempt.choice] ?? "";
	const correctLetter = formatOptionLetter(attempt.answer);
	const correctText = question.options[attempt.answer] ?? "";
	const attemptJudgment = reviewJudgments[attempt.id]
		?? parseReasoningReview(attempt.reasoningReview)?.judgment
		?? null;
	const referenceDisputed = attemptJudgment === "reference";
	const materialRef = readMaterialRef(question);

	return (
		<article
			data-testid={`mistake-card-${question.id}`}
			data-status={status}
			data-resolved={resolved ? "true" : "false"}
			className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
		>
			{/* 顶部状态与对应知识点 */}
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3.5">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					{paused ? (
						<span
							data-testid={`mistake-status-${question.id}`}
							data-status="paused"
							className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]"
						>
							<PauseCircleIcon className="size-3.5" />
							已暂停{pausedAt !== undefined ? ` · ${formatTimestamp(pausedAt)}` : ""}
						</span>
					) : status === "resolved" ? (
						<span
							data-testid={`mistake-status-${question.id}`}
							data-status="resolved"
							className="inline-flex items-center gap-1 rounded-md bg-[var(--semantic-mastered-bg)] px-2 py-0.5 text-xs font-medium text-[var(--semantic-mastered)]"
						>
							<CheckCircle2Icon className="size-3.5" />
							已解决
							{mistake.resolvedAt ? ` · ${formatTimestamp(mistake.resolvedAt)}` : ""}
						</span>
					) : status === "reviewing" ? (
						<span
							data-testid={`mistake-status-${question.id}`}
							data-status="reviewing"
							className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--accent-primary)]"
						>
							<ClockIcon className="size-3.5" />
							已订正·待复习
						</span>
					) : (
						<span
							data-testid={`mistake-status-${question.id}`}
							data-status="pending"
							className="inline-flex items-center gap-1 rounded-md bg-[var(--semantic-stuck-bg)] px-2 py-0.5 text-xs font-medium text-[var(--semantic-stuck)]"
						>
							<AlertCircleIcon className="size-3.5" />
							待订正
						</span>
					)}

					{repeatedErrorCount > 1 && !referenceDisputed && !paused && (
						<span
							data-testid={`mistake-repeat-error-${question.id}`}
							className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]"
						>
							<Repeat2Icon className="size-3.5" />
							同一错因已出现 {repeatedErrorCount} 次
						</span>
					)}

					<Link
						href={`/review?topic=${encodeURIComponent(question.topicId)}`}
						data-testid={`mistake-topic-link-${question.id}`}
						className="truncate text-sm font-semibold text-[var(--text-primary)] underline-offset-4 hover:text-[var(--accent-primary)] hover:underline"
					>
						{topicTitle}
					</Link>
					{courseTitle && (
						<span className="text-xs text-[var(--text-muted)]">· {courseTitle}</span>
					)}
					{stageLabel && <StatusBadge text={"知识点进度 · " + stageLabel} />}
				</div>

				<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
					记录于 {formatTimestamp(attempt.at)}
				</span>
			</div>

			{/* 原题区：未展开前绝不高亮正确答案 */}
			<div className="mt-4">
				<p
					data-testid={`mistake-prompt-${question.id}`}
					className="lh-prose lh-reading text-[var(--text-primary)]"
				>
					<PlainMathText text={question.prompt} />
				</p>
				{(question.citation || materialRef) && (
					<div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
						{question.citation && (
							<p className="inline-flex min-w-0 items-start gap-1.5">
								<BookOpenIcon className="mt-0.5 size-3.5 shrink-0" />
								<span className="break-words">出处：{question.citation}</span>
							</p>
						)}
						{materialRef && (
							<MaterialSourceLink
								materialRef={materialRef}
								testId={`mistake-material-link-${question.id}`}
							/>
						)}
					</div>
				)}

				<ul className="mt-3 space-y-1.5" aria-label="原题选项">
					{question.options.map((optionText, idx) => (
						<li
							key={`${question.id}-preview-${idx}`}
							className="flex items-start gap-2.5 text-sm text-[var(--text-primary)]"
						>
							<span className="mt-0.5 w-4 shrink-0 font-mono text-xs font-semibold text-[var(--text-secondary)]">
								{formatOptionLetter(idx)}.
							</span>
							<PlainMathText text={optionText} className="lh-prose lh-reading min-w-0 flex-1" />
						</li>
					))}
				</ul>
			</div>

			{/* 未展开前的防泄题提示 */}
			{!detailsOpen && !historyOpen && (
				<p
					data-testid={`mistake-spoiler-guard-${question.id}`}
					className="mt-3 text-xs text-[var(--text-muted)]"
				>
					上次作答与解析已收起。
				</p>
			)}

			{helpedCorrect && !paused && (
				<p
					data-testid={`mistake-helped-note-${question.id}`}
					className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]"
				>
					{mistake.history.some(entry => entry.guessed && entry.correct && entry.at > attempt.at)
						? "猜对还不算订正，间隔 24 小时后再独立做一次。"
						: "这次借助提示、解法或 24 小时内重做后答对，之后还需独立答对一次才算订正。"}
				</p>
			)}

			{paused && (
				<p
					data-testid={`mistake-paused-note-${question.id}`}
					className="mt-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs leading-relaxed text-[var(--text-secondary)]"
				>
					已暂停，不参与后续安排、掌握证据与有效错题统计；原卷成绩保留，掌握与排期重算。仍可查看原解、历史，或随时恢复练习。
				</p>
			)}

			{/* 同知识点跨题提醒：展开前只给数量与查看提示，绝不在 DOM 中提前泄露具体标签 */}
			{sharedErrorPattern && !referenceDisputed && !paused && (
				<div
					data-testid={`mistake-shared-pattern-${question.id}`}
					className="mt-3 flex items-start gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-secondary)]"
				>
					<WaypointsIcon
						className="mt-0.5 size-3.5 shrink-0 text-[var(--semantic-stuck)]"
						aria-hidden="true"
					/>
					<p className="min-w-0 flex-1 leading-relaxed">
						<span className="font-medium text-[var(--text-primary)]">
							同知识点有 {sharedErrorPattern.questionCount} 道题可能卡在同一步
						</span>
						<span className="text-[var(--text-muted)]">
							{detailsOpen
								? " · 可点“练一道变式”直接练这一处"
								: " · 展开“查看错因与解法”可看标签"}
						</span>
					</p>
				</div>
			)}

			{/* 操作栏：未暂停可重练、变式与看提交记录；暂停项只保留原解、历史、恢复 */}
			<div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-4">
				<div className="flex flex-wrap items-center gap-2">
					{!paused && (
						<>
							<Button
								type="button"
								size="sm"
								data-testid={`mistake-retry-btn-${question.id}`}
								className="min-h-11 sm:min-h-9"
								disabled={preparing}
								onClick={() => openPractice("retry", question)}
							>
								<PlayIcon className="size-3.5" /> 立即重练
							</Button>
							{onLocalPractice && mistake.practiceQuestionId && activePractice?.question.id !== mistake.practiceQuestionId && (
								<Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-9"
									data-testid={`mistake-local-btn-${question.id}`} disabled={preparing}
									onClick={() => void handleLocalPractice()}>
									{loadingLocal ? <Loader2Icon className="size-3.5 animate-spin" /> : <ShuffleIcon className="size-3.5" />}
									换道题练
								</Button>
							)}
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid={`mistake-variant-btn-${question.id}`}
								title="用当前文字模型生成一道变式题"
								className="min-h-11 sm:min-h-9"
								disabled={preparing}
								onClick={() => void handleTriggerVariant()}
							>
								{generatingVariant ? (
									<Loader2Icon className="size-3.5 animate-spin" />
								) : (
									<SparklesIcon className="size-3.5" />
								)}
								练一道变式
							</Button>
							<Button asChild variant="ghost" size="sm" className="min-h-11 text-[var(--text-secondary)] sm:min-h-9">
								<Link href={`/review?question=${encodeURIComponent(question.id)}`}>去复习页专练</Link>
							</Button>
						</>
					)}
					<QuestionPause
						question={question}
						fetchImpl={fetchImpl}
						onChanged={onPauseChanged ?? (async () => {})}
					/>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-expanded={detailsOpen}
						data-testid={`mistake-toggle-solution-${question.id}`}
						className="min-h-11 sm:min-h-9"
						disabled={viewing !== null}
						onClick={() => void toggleSection("solution")}
					>
						{detailsOpen ? <ChevronUpIcon className="size-3.5" /> : <ChevronDownIcon className="size-3.5" />}
						{detailsOpen ? "收起错因与解法" : "查看错因与解法"}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-expanded={historyOpen}
						data-testid={`mistake-toggle-history-${question.id}`}
						className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
						disabled={viewing !== null}
						onClick={() => void toggleSection("history")}
					>
						<HistoryIcon className="size-3.5" />
						复习历史（{orderedHistory.length}）
					</Button>
				</div>
			</div>

			{viewError && (
				<div
					role="alert"
					data-testid={`mistake-view-error-${question.id}`}
					className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3.5 py-2.5 text-sm text-[var(--semantic-stuck)]"
				>
					<span>{viewError.message}</span>
					<Button
						type="button"
						variant="outline"
						size="sm"
						data-testid={`mistake-view-retry-${question.id}`}
						className="min-h-11 sm:min-h-9"
						onClick={() => void toggleSection(viewError.section)}
					>
						重试
					</Button>
				</div>
			)}

			{(detailsOpen || historyOpen) && (
				<p
					data-testid={`mistake-view-notice-${question.id}`}
					className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]"
				>
					已查看解法或复习历史：接下来 24 小时内重练这道题，不算独立作答。
				</p>
			)}

			{variantError && (
				<div
					role="alert"
					data-testid={`mistake-variant-error-${question.id}`}
					className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3.5 py-2.5 text-sm text-[var(--semantic-stuck)]"
				>
					<span>{variantError.message}</span>
					{!variantError.local && (
						<Link href="/settings" className="text-xs font-medium underline underline-offset-4">
							检查模型配置
						</Link>
					)}
				</div>
			)}

			{/* 主动展开后的完整复盘区：我的答案/思路、可能的原因、正确解法；直接展开在卡片内，不再套一层浮卡 */}
			{detailsOpen && (
				<section
					data-testid={`mistake-solution-panel-${question.id}`}
					aria-label={referenceDisputed ? "题库解析" : "错因与正确解法"}
					className="mt-4 space-y-3 border-t border-[var(--border-hairline)] pt-4 text-sm"
				>
					{referenceDisputed && (
						<p className="flex min-w-0 items-start gap-1.5 text-xs font-medium leading-relaxed text-[var(--text-secondary)]">
							<AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
							<span className="min-w-0 break-words">
								{REASONING_REVIEW_JUDGMENT_LABEL.reference}
							</span>
						</p>
					)}
					<div>
						<h3 className="text-sm font-semibold text-[var(--text-secondary)]">我的答案与思路</h3>
						<p className="mt-1 text-[var(--text-primary)]">
							{referenceDisputed ? "你的选择：" : "当时的选择："}
							<span
								className={cn(
									"font-mono font-semibold",
									referenceDisputed ? "text-[var(--text-primary)]" : "text-[var(--semantic-stuck)]",
								)}
							>
								{myChoiceLetter}
							</span>
							{myChoiceText && (
								<>
									{" · "}
									<PlainMathText text={myChoiceText} />
								</>
							)}
							<span className="ml-2 text-xs text-[var(--text-muted)]">
								（{attemptLabel(attempt)}）
							</span>
						</p>
						<p className="lh-prose lh-reading mt-1 text-[var(--text-secondary)]" data-testid={`mistake-reasoning-${question.id}`}>
							{attempt.reasoning ? `我的思路：${attempt.reasoning}` : "当时未填写思路。"}
						</p>
					</div>

					{!referenceDisputed && (
						<div className="border-t border-[var(--border-hairline)] pt-3">
							<h3 className="text-sm font-semibold text-[var(--text-secondary)]">可能的原因</h3>
							<p className="lh-prose lh-reading mt-1 text-base text-[var(--text-primary)]" data-testid={`mistake-error-reason-${question.id}`}>
								<PlainMathText text={attempt.error || "可能存在推导偏差，建议对照下方正确解法复核关键条件。"} />
							</p>
							{errorPattern && (
								<p
									data-testid={`mistake-error-pattern-${question.id}`}
									className="mt-1.5 text-xs text-[var(--text-secondary)]"
								>
									错因标签：
									<PlainMathText text={errorPattern} className="font-medium text-[var(--text-primary)]" />
								</p>
							)}
						</div>
					)}

					<div className="border-t border-[var(--border-hairline)] pt-3">
						<h3
							className={cn(
								"text-xs font-semibold",
								referenceDisputed ? "text-[var(--text-secondary)]" : "text-[var(--semantic-mastered)]",
							)}
						>
							{referenceDisputed ? "题库解析" : "正确解法"}
						</h3>
						<p className="mt-1.5 text-[var(--text-primary)]" data-testid={`mistake-correct-answer-${question.id}`}>
							{referenceDisputed ? "题库答案：" : "正确答案："}
							<span
								className={cn(
									"font-mono font-semibold",
									referenceDisputed ? "text-[var(--text-primary)]" : "text-[var(--semantic-mastered)]",
								)}
							>
								{correctLetter}
							</span>
							{correctText && (
								<>
									{" · "}
									<PlainMathText text={correctText} />
								</>
							)}
						</p>
						<p className="lh-prose lh-reading mt-2 text-[var(--text-primary)]" data-testid={`mistake-explanation-${question.id}`}>
							<PlainMathText text={attempt.explanation} />
						</p>
						{referenceDisputed && (
							<p
								data-testid={`mistake-disputed-note-${question.id}`}
								className="mt-2 break-words text-xs leading-relaxed text-[var(--text-secondary)]"
							>
								{REASONING_REVIEW_REFERENCE_NOTE}
							</p>
						)}
					</div>

					<ReasoningReview
						attempt={attempt}
						fetchImpl={fetchImpl}
						onJudgment={handleReviewJudgment}
						hideReferenceSummary={referenceDisputed}
						className="border-t border-[var(--border-hairline)] pt-3"
					/>
				</section>
			)}

			{/* 主动展开后的复习历史时间线 */}
			{historyOpen && (
				<section
					data-testid={`mistake-history-panel-${question.id}`}
					aria-label="复习历史"
					className="mt-4 border-t border-[var(--border-hairline)] pt-4"
				>
					<h3 className="text-xs font-semibold text-[var(--text-secondary)]">
						复习历史（共 {orderedHistory.length} 次记录）
					</h3>
					{orderedHistory.length === 0 ? (
						<p className="mt-2 text-xs text-[var(--text-muted)]">暂无历史记录。</p>
					) : (
						<ol className="mt-2 divide-y divide-[var(--border-hairline)]">
							{orderedHistory.map((entry) => {
								const entryJudgment = reviewJudgments[entry.id]
									?? parseReasoningReview(entry.reasoningReview)?.judgment
									?? null;
								const entryReference = entryJudgment === "reference";
								const entryConcept = entryJudgment === "concept";
								return (
									<li
										key={entry.id}
										className="py-2.5 text-xs first:pt-0 last:pb-0"
									>
										<div className="flex flex-wrap items-center justify-between gap-2">
											<div className="flex items-center gap-2">
												{entryReference ? (
													<span className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)]">
														<AlertCircleIcon className="size-3.5" /> 题目或参考答案待核对
													</span>
												) : entry.correct ? (
													<span className="inline-flex items-center gap-1 font-semibold text-[var(--semantic-mastered)]">
														<CheckCircle2Icon className="size-3.5" />
														{entryConcept ? "选项正确，思路还需核对" : "答对"}
													</span>
												) : (
													<span className="inline-flex items-center gap-1 font-semibold text-[var(--semantic-stuck)]">
														<XCircleIcon className="size-3.5" /> 答错
													</span>
												)}
												<span className="text-[var(--text-secondary)]">{ATTEMPT_KIND_LABEL[entry.kind]}</span>
												<span className="text-[var(--text-muted)]">· {attemptLabel(entry)}</span>
											</div>
											<span className="lh-tabular font-mono text-[var(--text-muted)]">
												{formatTimestamp(entry.at)}
											</span>
										</div>
										<p className="mt-1.5 text-[var(--text-primary)]">
											{entryReference ? "你的选择 " : "选择 "}
											<span className="font-mono font-semibold">{formatOptionLetter(entry.choice)}</span>
											{entry.reasoning ? ` · 思路：${entry.reasoning}` : ""}
										</p>
										{!entryReference && !entry.correct && entry.error && (
											<p className="mt-1 text-[var(--semantic-stuck)]">
												错因：
												<PlainMathText text={entry.error} />
											</p>
										)}
										{entryReference && (
											<p className="mt-1 break-words text-[var(--text-secondary)]">
												{REASONING_REVIEW_REFERENCE_NOTE}
											</p>
										)}
									</li>
								);
							})}
						</ol>
					)}
				</section>
			)}

			{/* 页内重练 / 变式练习区（复用真实 start/hint/solution/answer 卡片） */}
			{activePractice && (
				<div
					ref={practiceRef}
					tabIndex={-1}
					data-testid={`mistake-inline-practice-${question.id}`}
					className="mt-4 border-t border-[var(--border-hairline)] pt-4"
				>
					<div className="mb-2 flex items-center justify-between gap-2">
						<span className="text-xs font-semibold text-[var(--text-secondary)]">
							{activePractice.kind === "local" ? "同知识点 · 题库练习" : activePractice.kind === "variant" ? "变式题即时检验" : "原题立即重练"}
						</span>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							className="min-h-11 sm:min-h-7"
							onClick={() => setActivePractice(null)}
						>
							收起练习区
						</Button>
					</div>
					<ReviewPracticeCard
						key={`${activePractice.question.id}-${activePractice.runKey}`}
						question={activePractice.question}
						topicTitle={topicTitle}
						courseTitle={courseTitle}
						stageLabel={stageLabel}
						taskLabel={activePractice.kind === "local" ? "同类题" : activePractice.kind === "variant" ? "变式练习" : "错题重练"}
						onAnswered={(nextAttempt) => onPracticeAnswered(nextAttempt)}
						onContinue={() => setActivePractice(null)}
						continueLabel="完成并收起"
						fetchImpl={fetchImpl}
						embedded
					/>
				</div>
			)}
		</article>
	);
}
