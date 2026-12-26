"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
	ArrowRightIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	EyeIcon,
	LightbulbIcon,
	Loader2Icon,
	LockIcon,
	RefreshCwIcon,
	SparklesIcon,
	XCircleIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import type { GradedAttempt, PracticeQuestion } from "@/src/core";
import { cn } from "@/lib/utils";
import { MaterialSourceLink } from "./material-source-link";
import { readMaterialRef } from "./material-types";
import { sendLearningCommand } from "./review-api";
import {
	ASSISTANCE_LABEL,
	QUESTION_SOURCE_LABEL,
	formatOptionLetter,
} from "./review-model";

export interface ReviewPracticeCardProps {
	question: PracticeQuestion;
	topicTitle: string;
	courseTitle?: string;
	stageLabel?: string;
	taskLabel?: string;
	reason?: string;
	/** 模拟考试模式：隐藏提示与看解法，提交后仅锁定并保密正误，等待整场交卷后再揭晓解析。 */
	examMode?: boolean;
	/** 若该题在本轮已提交过，直接回显锁定状态，防止重复作答。 */
	lockedAttempt?: GradedAttempt;
	/** 队列中是否存在下一题，用于主按钮文案。 */
	hasNext?: boolean;
	/** 自定义“继续/下一题”文案（例如考试末题显示“交卷并查看解析”）。 */
	continueLabel?: string;
	/** 提交成功后回调，由父组件记录作答历史与刷新快照。 */
	onAnswered?: (attempt: GradedAttempt) => void;
	/** 点击继续下一题（或完成本轮）。 */
	onContinue?: () => void;
	/** 请求生成当前题目的变式题（由父组件执行先 generate 再 start）。 */
	onGenerateVariant?: (question: PracticeQuestion) => Promise<void> | void;
	/** 正在生成变式题时禁用重复触发。 */
	generatingVariant?: boolean;
	/** 允许测试注入自定义 fetch，默认使用全局 fetch。 */
	fetchImpl?: typeof fetch;
	/** 嵌入已有卡片（如错题本条目）时去掉自身边框与内边距，避免卡片套卡片。 */
	embedded?: boolean;
}

/**
 * 单题真实作答卡片：完整串联 start -> (可选 hint / solution) -> answer。
 * 关键约束：
 * 1. 已有题目直接调用后端 start/answer，零密钥可答；
 * 2. 提交 answer 时只传 sessionId、choice、可选 reasoning，绝不伪造分数或掌握状态；
 * 3. 提交成功后立即锁定选项与思路，防止改答；
 * 4. 模拟考试模式下不展示提示、解法与即时对错，直到整场交卷后才揭晓解析。
 */
export function ReviewPracticeCard({
	question,
	topicTitle,
	courseTitle,
	stageLabel,
	taskLabel,
	reason,
	examMode = false,
	lockedAttempt,
	hasNext = false,
	continueLabel,
	onAnswered,
	onContinue,
	onGenerateVariant,
	generatingVariant = false,
	fetchImpl,
	embedded = false,
}: ReviewPracticeCardProps) {
	const [sessionId, setSessionId] = useState<string | null>(null);
	const [starting, setStarting] = useState<boolean>(!lockedAttempt);
	const [startError, setStartError] = useState<string | null>(null);

	const [selectedChoice, setSelectedChoice] = useState<number | null>(
		lockedAttempt ? lockedAttempt.choice : null,
	);
	const [reasoning, setReasoning] = useState<string>(lockedAttempt?.reasoning ?? "");

	const [hintText, setHintText] = useState<string | null>(null);
	const [loadingHint, setLoadingHint] = useState(false);

	const [solution, setSolution] = useState<{ answer: number; explanation: string } | null>(null);
	const [loadingSolution, setLoadingSolution] = useState(false);

	const [submitting, setSubmitting] = useState(false);
	const [attempt, setAttempt] = useState<GradedAttempt | null>(lockedAttempt ?? null);
	const [actionError, setActionError] = useState<string | null>(null);

	const startSeqRef = useRef(0);
	const submittingRef = useRef(false);
	const usedHintRef = useRef(false);
	const viewedSolutionRef = useRef(false);
	const locked = attempt !== null;

	// 题目切换或本轮重开时清空本地辅助标记；同题换轮由父组件 key 重新挂载。
	useEffect(() => {
		usedHintRef.current = false;
		viewedSolutionRef.current = false;
	}, [question.id]);

	const startSession = async (questionId: string) => {
		const seq = ++startSeqRef.current;
		setStarting(true);
		setStartError(null);
		setActionError(null);
		try {
			const result = await sendLearningCommand({ action: "start", questionId }, fetchImpl);
			if (seq !== startSeqRef.current) return;
			if (!result.sessionId) {
				setStartError("题目会话未建立，请重试。");
				setSessionId(null);
			} else {
				setSessionId(result.sessionId);
			}
		} catch (error) {
			if (seq !== startSeqRef.current) return;
			setSessionId(null);
			setStartError(error instanceof Error ? error.message : "题目加载失败，请重试。");
		} finally {
			if (seq === startSeqRef.current) setStarting(false);
		}
	};

	// 切换题目时重置局部作答草稿，并按是否已锁定决定是否立刻发起 start
	useEffect(() => {
		setSelectedChoice(lockedAttempt ? lockedAttempt.choice : null);
		setReasoning(lockedAttempt?.reasoning ?? "");
		setHintText(null);
		setSolution(null);
		setActionError(null);
		setAttempt(lockedAttempt ?? null);
		setSessionId(null);
		if (lockedAttempt) {
			startSeqRef.current += 1;
			setStarting(false);
			setStartError(null);
			return;
		}
		void startSession(question.id);
	}, [question.id, lockedAttempt?.id]);

	const handleHint = async () => {
		if (!sessionId || locked || loadingHint || examMode) return;
		setLoadingHint(true);
		setActionError(null);
		try {
			const result = await sendLearningCommand({ action: "hint", sessionId }, fetchImpl);
			usedHintRef.current = true;
			setHintText(result.hint ?? "本题暂无更多提示。");
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "获取提示失败。");
		} finally {
			setLoadingHint(false);
		}
	};

	const handleSolution = async () => {
		if (!sessionId || locked || loadingSolution || examMode) return;
		setLoadingSolution(true);
		setActionError(null);
		try {
			const result = await sendLearningCommand({ action: "solution", sessionId }, fetchImpl);
			if (result.solution) {
				viewedSolutionRef.current = true;
				setSolution(result.solution);
			} else {
				setActionError("服务端未返回本题解析。");
			}
		} catch (error) {
			setActionError(error instanceof Error ? error.message : "获取解法失败。");
		} finally {
			setLoadingSolution(false);
		}
	};

	const handleSubmit = async () => {
		if (!sessionId || selectedChoice === null || locked || submittingRef.current) return;
		submittingRef.current = true;
		setSubmitting(true);
		setActionError(null);
		const trimmedReasoning = reasoning.trim();
		try {
			const result = await sendLearningCommand(
				{
					action: "answer",
					sessionId,
					choice: selectedChoice,
					...(trimmedReasoning ? { reasoning: trimmedReasoning } : {}),
				},
				fetchImpl,
			);
			if (!result.attempt) {
				setActionError("提交已返回但缺少判题记录，请重试。");
				return;
			}
			setAttempt(result.attempt);
			onAnswered?.(result.attempt);
		} catch (error) {
			// 提交失败必须保留学习者已选选项与思路草稿，不清空输入
			setActionError(error instanceof Error ? error.message : "提交失败，已保留你的答案和思路。");
		} finally {
			submittingRef.current = false;
			setSubmitting(false);
		}
	};

	const showImmediateFeedback = locked && !examMode && attempt !== null;
	// 辅助标记取本地查看记录与服务端判定的更强者：看过提示/解法后即使服务端漏标，也绝不显示为独立完成。
	const effectiveAssistance: GradedAttempt["assistance"] =
		attempt?.assistance === "solution" || viewedSolutionRef.current
			? "solution"
			: attempt?.assistance === "hint" || usedHintRef.current
				? "hint"
				: attempt?.assistance === "repeat"
					? "repeat"
					: "none";
	const nextButtonText = continueLabel ?? (hasNext ? "继续下一题" : "查看本轮小结");
	// 未交卷模拟考试绝不添加原文入口，防止借出处提前核对答案。
	const materialRef = examMode ? null : readMaterialRef(question);

	return (
		<article
			data-testid="review-practice-card"
			data-question-id={question.id}
			data-locked={locked ? "true" : "false"}
			data-embedded={embedded ? "true" : "false"}
			className={cn(
				!embedded && "rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6",
			)}
		>
			{/* 题次元信息栏 */}
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-3">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					{taskLabel && (
						<StatusBadge
							text={taskLabel}
							color={examMode ? "var(--accent-primary)" : "var(--text-secondary)"}
						/>
					)}
					<span className="truncate text-sm font-semibold text-[var(--text-primary)]">{topicTitle}</span>
					{courseTitle && (
						<span className="text-xs text-[var(--text-muted)]">· {courseTitle}</span>
					)}
					{stageLabel && !examMode && (
						<span className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">
							{stageLabel}
						</span>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-2 text-xs text-[var(--text-muted)]">
					<span>{QUESTION_SOURCE_LABEL[question.source]}</span>
					{locked && (
						<span
							data-testid="practice-locked-badge"
							className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 font-medium text-[var(--text-secondary)]"
						>
							<LockIcon className="size-3" /> 已锁定
						</span>
					)}
				</div>
			</div>

			{reason && (
				<p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
					{reason}
				</p>
			)}

			{/* 题干区域 */}
			<div className="lh-prose mt-4 text-base text-[var(--text-primary)]" data-testid="practice-prompt">
				{question.prompt}
			</div>
			{(question.citation || materialRef) && (
				<div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
					{question.citation && (
						<p className="inline-flex min-w-0 items-start gap-1.5">
							<BookOpenIcon className="mt-0.5 size-3.5 shrink-0" />
							<span className="break-words">出处：{question.citation}</span>
						</p>
					)}
					{materialRef && (
						<MaterialSourceLink
							materialRef={materialRef}
							testId={`practice-material-link-${question.id}`}
						/>
					)}
				</div>
			)}

			{/* 启动作答会话状态提示 */}
			{starting && !locked && (
				<div className="mt-4 flex items-center gap-2 text-xs text-[var(--text-secondary)]" role="status">
					<Loader2Icon className="size-3.5 animate-spin" />
					<span>正在建立本题作答会话…</span>
				</div>
			)}

			{startError && !locked && (
				<div
					role="alert"
					data-testid="practice-start-error"
					className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					<span>{startError}</span>
					<Button
						type="button"
						variant="outline"
						size="sm"
						className="min-h-11 sm:min-h-8"
						onClick={() => void startSession(question.id)}
					>
						<RefreshCwIcon className="size-3.5" /> 重新开始本题
					</Button>
				</div>
			)}

			{/* 选项区：移动端保证 44px 触控高度，提交后完全锁定 */}
			<div
				role="radiogroup"
				aria-label="选择答案"
				className="mt-5 space-y-2.5"
			>
				{question.options.map((optionText, index) => {
					const letter = formatOptionLetter(index);
					const isSelected = selectedChoice === index;
					const isCorrectOption = showImmediateFeedback && attempt.answer === index;
					const isWrongSelected = showImmediateFeedback && isSelected && !attempt.correct;

					return (
						<button
							key={`${question.id}-opt-${index}`}
							type="button"
							role="radio"
							aria-checked={isSelected}
							data-testid={`practice-option-${index}`}
							disabled={locked || starting || submitting}
							onClick={() => {
								if (!locked) {
									setSelectedChoice(index);
									setActionError(null);
								}
							}}
							className={cn(
								"flex min-h-11 w-full items-start gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors",
								"focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]",
								"disabled:cursor-not-allowed",
								isCorrectOption
									? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--text-primary)]"
									: isWrongSelected
										? "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)] text-[var(--text-primary)]"
										: isSelected
											? "border-[var(--accent-primary)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
											: "border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:hover:border-[var(--border-hairline)] disabled:hover:bg-[var(--bg-canvas)]",
							)}
						>
							<span
								className={cn(
									"mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-semibold",
									isCorrectOption
										? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered)] text-[var(--bg-canvas)]"
										: isWrongSelected
											? "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck)] text-[var(--bg-canvas)]"
											: isSelected
												? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--bg-canvas)]"
												: "border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]",
								)}
							>
								{letter}
							</span>
							<span className="min-w-0 flex-1 leading-relaxed">{optionText}</span>
							{isCorrectOption && (
								<CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-mastered)]" aria-label="正确答案" />
							)}
							{isWrongSelected && (
								<XCircleIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-label="你的错误选择" />
							)}
						</button>
					);
				})}
			</div>

			{/* 可选思路输入框：帮助记录推导过程，错题本会回显；提交后若本来没写就不再占位 */}
			{(!locked || reasoning.trim().length > 0) && (
			<div className="mt-4">
				<label
					htmlFor={`reasoning-${question.id}`}
					className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]"
				>
					思路记录（可选）
				</label>
				<Textarea
					id={`reasoning-${question.id}`}
					data-testid="practice-reasoning"
					value={reasoning}
					disabled={locked || submitting}
					onChange={(event) => setReasoning(event.target.value)}
					placeholder="比如：我先排除了 A，因为题干条件限制了取值范围…"
					rows={2}
					className="min-h-16 text-sm"
				/>
			</div>
			)}

			{/* 提示与解法展示区（仅常规模式可见，模拟考试模式严禁显示） */}
			{!examMode && hintText && (
				<div
					data-testid="practice-hint-box"
					className="mt-4 rounded-lg bg-[var(--bg-elevated)] p-4 text-sm text-[var(--text-primary)]"
				>
					<div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
						<LightbulbIcon className="size-3.5 text-[var(--accent-primary)]" />
						<span>分步提示</span>
					</div>
					<p className="mt-1.5 leading-relaxed text-[var(--text-primary)]">{hintText}</p>
				</div>
			)}

			{!examMode && solution && !locked && (
				<div
					data-testid="practice-solution-box"
					className="mt-4 rounded-lg bg-[var(--bg-elevated)] p-4 text-sm text-[var(--text-primary)]"
				>
					<div className="flex items-center justify-between gap-2 text-xs font-semibold text-[var(--text-secondary)]">
						<span className="inline-flex items-center gap-1.5">
							<EyeIcon className="size-3.5 text-[var(--accent-primary)]" />
							<span>参考解法（已记为查看解法）</span>
						</span>
						<span className="font-mono text-[var(--text-primary)]">
							标准答案：{formatOptionLetter(solution.answer)}
						</span>
					</div>
					<p className="mt-2 leading-relaxed text-[var(--text-primary)]">{solution.explanation}</p>
				</div>
			)}

			{/* 错误提示（网络失败或服务端拒收，不清空草稿） */}
			{actionError && (
				<div
					role="alert"
					data-testid="practice-action-error"
					className="mt-4 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-4 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					{actionError}
				</div>
			)}

			{/* 未提交时的操作条 */}
			{!locked && (
				<div className="mt-5 flex flex-col-reverse gap-3 border-t border-[var(--border-hairline)] pt-4 sm:flex-row sm:items-center sm:justify-between">
					<div className="flex flex-wrap items-center gap-2">
						{!examMode && question.hasHint && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="practice-hint-btn"
								className="min-h-11 sm:min-h-9"
								disabled={!sessionId || loadingHint || submitting || Boolean(hintText)}
								onClick={() => void handleHint()}
							>
								{loadingHint ? <Loader2Icon className="size-3.5 animate-spin" /> : <LightbulbIcon className="size-3.5" />}
								{hintText ? "已显示提示" : "获取提示"}
							</Button>
						)}
						{!examMode && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								data-testid="practice-solution-btn"
								className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
								disabled={!sessionId || loadingSolution || submitting || Boolean(solution)}
								onClick={() => void handleSolution()}
							>
								{loadingSolution ? <Loader2Icon className="size-3.5 animate-spin" /> : <EyeIcon className="size-3.5" />}
								{solution ? "已查看解法" : "直接看解法"}
							</Button>
						)}
					</div>
					<Button
						type="button"
						data-testid="practice-submit-btn"
						className="min-h-11 w-full sm:min-h-9 sm:w-auto"
						disabled={!sessionId || selectedChoice === null || submitting || starting}
						onClick={() => void handleSubmit()}
					>
						{submitting && <Loader2Icon className="size-4 animate-spin" />}
						{examMode ? "提交并锁定本题" : "提交答案"}
					</Button>
				</div>
			)}

			{/* 常规模式：提交后的逐题即时反馈。用左侧语义色条而非再套一层卡片，正误同时由图标和文字表达。 */}
			{showImmediateFeedback && (
				<section
					data-testid="practice-feedback"
					aria-live="polite"
					className={cn(
						"mt-5 border-l-2 pl-4",
						attempt.correct ? "border-[var(--semantic-mastered)]" : "border-[var(--semantic-stuck)]",
					)}
				>
					<div className="flex items-center gap-2 text-base font-semibold">
						{attempt.correct ? (
							<>
								<CheckCircle2Icon className="size-4 text-[var(--semantic-mastered)]" />
								<span className="text-[var(--semantic-mastered)]">
									{effectiveAssistance === "solution"
										? "看过解法后答对"
										: effectiveAssistance === "hint"
											? "使用提示后答对"
											: effectiveAssistance === "repeat"
												? "重做后答对"
												: "回答正确"}
								</span>
							</>
						) : (
							<>
								<XCircleIcon className="size-4 text-[var(--semantic-stuck)]" />
								<span className="text-[var(--semantic-stuck)]">这题答错了</span>
							</>
						)}
					</div>
					<p className="mt-1 text-sm text-[var(--text-secondary)]">
						你选了{" "}
						<span className="font-mono font-semibold text-[var(--text-primary)]">{formatOptionLetter(attempt.choice)}</span>
						，正确答案是{" "}
						<span className="font-mono font-semibold text-[var(--text-primary)]">{formatOptionLetter(attempt.answer)}</span>
						<span className="text-[var(--text-muted)]">
							{" "}· {ASSISTANCE_LABEL[effectiveAssistance]}
							{attempt.correct && effectiveAssistance !== "none" ? "（不计为独立通过）" : ""}
						</span>
					</p>

					{attempt.error && (
						<p className="mt-3 text-base leading-relaxed text-[var(--text-primary)]" data-testid="practice-feedback-error">
							<span className="font-semibold">错因提示：</span>
							{attempt.error}
						</p>
					)}

					<p className="mt-2 text-base leading-relaxed text-[var(--text-primary)]" data-testid="practice-feedback-explanation">
						<span className="font-semibold">解析：</span>
						{attempt.explanation}
					</p>

					{/* 手机上主操作排在最上、占满一行；桌面端左侧次要动作、右侧继续。 */}
					<div className="mt-4 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
						<div className="flex flex-wrap items-center gap-2">
							{onGenerateVariant && (
								<Button
									type="button"
									variant="outline"
									size="sm"
									data-testid="practice-variant-btn"
									className="min-h-11 sm:min-h-9"
									disabled={generatingVariant}
									onClick={() => void onGenerateVariant(question)}
								>
									{generatingVariant ? (
										<Loader2Icon className="size-3.5 animate-spin" />
									) : (
										<SparklesIcon className="size-3.5" />
									)}
									生成一道变式
								</Button>
							)}
							{!attempt.correct && (
								<Link
									href="/mistakes"
									className="inline-flex min-h-11 items-center px-2 text-xs font-medium text-[var(--text-secondary)] underline underline-offset-4 hover:text-[var(--text-primary)] sm:min-h-9"
								>
									去错题本重练
								</Link>
							)}
						</div>
						{onContinue && (
							<Button
								type="button"
								data-testid="practice-continue-btn"
								className="min-h-11 w-full sm:min-h-9 sm:w-auto"
								onClick={onContinue}
							>
								{nextButtonText} <ArrowRightIcon className="size-4" />
							</Button>
						)}
					</div>
				</section>
			)}

			{/* 模拟考试模式：提交后仅提示已锁定，绝不提前泄露正误或解析 */}
			{locked && examMode && (
				<section
					data-testid="exam-locked-notice"
					aria-live="polite"
					className="mt-5 flex flex-col gap-3 rounded-lg bg-[var(--bg-elevated)] p-4 sm:flex-row sm:items-center sm:justify-between"
				>
					<div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
						<LockIcon className="size-4 shrink-0 text-[var(--text-muted)]" />
						<span>
							本题答案（<span className="font-mono font-semibold text-[var(--text-primary)]">{formatOptionLetter(attempt.choice)}</span>）已提交并锁定，交卷后统一公布正误与解析。
						</span>
					</div>
					{onContinue && (
						<Button
							type="button"
							data-testid="exam-next-btn"
							className="min-h-11 w-full sm:min-h-9 sm:w-auto"
							onClick={onContinue}
						>
							{nextButtonText} <ArrowRightIcon className="size-4" />
						</Button>
					)}
				</section>
			)}
		</article>
	);
}
