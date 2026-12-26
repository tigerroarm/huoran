"use client";

import {
	AlertCircleIcon,
	CheckCircle2Icon,
	EyeIcon,
	LightbulbIcon,
	LockIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { DemoQuestionItem } from "./demo-lesson-data";
import { getAttemptOutcome, type DemoQuestionAttempt } from "./demo-lesson-state";

/**
 * 示范课单题卡片（同时服务主练习题与错题复练变式题）。
 *
 * 关键约束：
 * 1. 逐题提交即锁定：提交后所有选项按钮置为 disabled，且不可再通过切换提示/答案改写提交记录。
 * 2. 提示与参考答案严格拆为两个独立按钮与两个独立折叠区域；看提示不泄露答案，看答案有诚实提示。
 * 3. 状态同时用图标 + 文字表达，不只靠颜色区分；移动端交互热区统一保持 >= 44px（min-h-11）。
 */
export function DemoQuestionCard({
	question,
	indexLabel,
	attempt,
	onSelect,
	onToggleHint,
	onToggleAnswer,
	onSubmit,
	testIdPrefix,
}: {
	question: DemoQuestionItem;
	indexLabel: string;
	attempt: DemoQuestionAttempt;
	onSelect: (optionId: string) => void;
	onToggleHint: () => void;
	onToggleAnswer: () => void;
	onSubmit: () => void;
	testIdPrefix: string;
}) {
	const outcome = getAttemptOutcome(attempt);

	const outcomeBadge = (() => {
		switch (outcome) {
			case "independent_correct":
				return {
					icon: CheckCircle2Icon,
					label: "独立答对",
					className:
						"border-[var(--semantic-mastered)]/40 bg-[var(--semantic-mastered-bg)] text-[var(--semantic-mastered)]",
				};
			case "assisted_correct":
				return {
					icon: LightbulbIcon,
					label: "借助提示答对（未计入独立掌握）",
					className:
						"border-[var(--semantic-stuck)]/40 bg-[var(--semantic-stuck-bg)] text-[var(--semantic-stuck)]",
				};
			case "answer_revealed":
				return {
					icon: EyeIcon,
					label: "看过参考答案（不计入掌握）",
					className:
						"border-[var(--semantic-stuck)]/40 bg-[var(--semantic-stuck-bg)] text-[var(--semantic-stuck)]",
				};
			case "incorrect":
				return {
					icon: AlertCircleIcon,
					label: "回答有误",
					className: "border-destructive/40 bg-destructive/10 text-[var(--lh-error)]",
				};
			default:
				return null;
		}
	})();

	return (
		<article
			data-testid={`${testIdPrefix}-card`}
			data-outcome={outcome}
			data-locked={attempt.submitted ? "true" : "false"}
			className="space-y-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 sm:p-5"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2">
					<span className="font-mono text-xs font-medium text-[var(--text-muted)] lh-tabular">
						{indexLabel}
					</span>
					<span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 text-xs text-[var(--text-secondary)]">
						{question.tag}
					</span>
				</div>
				{outcomeBadge ? (
					<span
						data-testid={`${testIdPrefix}-status`}
						className={cn(
							"inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
							outcomeBadge.className,
						)}
					>
						<outcomeBadge.icon className="size-3.5 shrink-0" aria-hidden="true" />
						<span>{outcomeBadge.label}</span>
					</span>
				) : (
					<span className="text-xs text-[var(--text-muted)]">提交后锁定本题</span>
				)}
			</div>

			<p className="text-base font-medium leading-relaxed text-[var(--text-primary)]">
				{question.stem}
			</p>

			<div
				role="radiogroup"
				aria-label={`${indexLabel}选项`}
				className="space-y-2"
			>
				{question.options.map((option) => {
					const selected = attempt.selectedOptionId === option.id;
					const isCorrectOption = option.id === question.correctOptionId;
					const showCorrectMark = attempt.submitted && isCorrectOption;
					const showWrongMark = attempt.submitted && selected && !isCorrectOption;

					return (
						<button
							key={option.id}
							type="button"
							role="radio"
							aria-checked={selected}
							disabled={attempt.submitted}
							data-testid={`${testIdPrefix}-option-${option.id}`}
							onClick={() => onSelect(option.id)}
							className={cn(
								"flex min-h-11 w-full cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-3 text-left text-sm leading-normal transition-colors disabled:cursor-default",
								showCorrectMark &&
									"border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--text-primary)]",
								showWrongMark &&
									"border-destructive/60 bg-destructive/10 text-[var(--text-primary)]",
								!attempt.submitted && selected &&
									"border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--text-primary)]",
								!attempt.submitted && !selected &&
									"border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]",
								attempt.submitted && !showCorrectMark && !showWrongMark &&
									"border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] opacity-75",
							)}
						>
							<span
								aria-hidden="true"
								className={cn(
									"mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-medium",
									showCorrectMark &&
										"border-[var(--semantic-mastered)] bg-[var(--semantic-mastered)] text-[var(--bg-canvas)]",
									showWrongMark &&
										"border-destructive bg-destructive text-white",
									!attempt.submitted && selected &&
										"border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--bg-canvas)]",
									!showCorrectMark && !showWrongMark && (!selected || attempt.submitted) &&
										"border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]",
								)}
							>
								{option.letter}
							</span>
							<span className="min-w-0 flex-1 break-words">{option.label}</span>
							{showCorrectMark && (
								<span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--semantic-mastered)]">
									<CheckCircle2Icon className="size-4" aria-hidden="true" />
									<span className="hidden sm:inline">正确答案</span>
								</span>
							)}
							{showWrongMark && (
								<span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--lh-error)]">
									<AlertCircleIcon className="size-4" aria-hidden="true" />
									<span className="hidden sm:inline">你的选择</span>
								</span>
							)}
						</button>
					);
				})}
			</div>

			{!attempt.submitted ? (
				<div className="space-y-3 pt-1">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<Button
							type="button"
							data-testid={`${testIdPrefix}-submit`}
							disabled={!attempt.selectedOptionId}
							onClick={onSubmit}
							className="min-h-11 sm:min-h-9"
						>
							提交本题
						</Button>
						<div className="flex flex-wrap items-center gap-2">
							<Button
								type="button"
								variant="outline"
								data-testid={`${testIdPrefix}-hint-btn`}
								aria-expanded={attempt.hintOpen}
								onClick={onToggleHint}
								className="min-h-11 sm:min-h-9"
							>
								<LightbulbIcon className="size-4" aria-hidden="true" />
								{attempt.hintOpen ? "收起提示" : "看提示"}
							</Button>
							<Button
								type="button"
								variant="ghost"
								data-testid={`${testIdPrefix}-answer-btn`}
								aria-expanded={attempt.answerOpen}
								onClick={onToggleAnswer}
								className="min-h-11 sm:min-h-9"
							>
								<EyeIcon className="size-4" aria-hidden="true" />
								{attempt.answerOpen ? "收起参考答案" : "查看参考答案"}
							</Button>
						</div>
					</div>

					{/* 提示区：仅展示思路，绝不混入参考答案。 */}
					{attempt.hintOpen && (
						<div
							data-testid={`${testIdPrefix}-hint-panel`}
							className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3.5 text-sm leading-relaxed text-[var(--text-secondary)]"
						>
							<div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
								<LightbulbIcon className="size-3.5 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
								<span>解题提示（不含答案）</span>
							</div>
							<p className="mt-1.5 text-[var(--text-primary)]">{question.hint}</p>
							<p className="mt-1.5 text-xs text-[var(--text-muted)]">
								查看提示后，本题即使答对也会标记为「借助提示」，不计入独立掌握。
							</p>
						</div>
					)}

					{/* 参考答案区：独立按钮触发，明确提示不计入掌握。 */}
					{attempt.answerOpen && (
						<div
							data-testid={`${testIdPrefix}-answer-panel`}
							className="rounded-lg border border-[var(--semantic-stuck)]/40 bg-[var(--semantic-stuck-bg)] p-3.5 text-sm leading-relaxed text-[var(--text-primary)]"
						>
							<div className="flex items-center gap-1.5 text-xs font-medium text-[var(--semantic-stuck)]">
								<EyeIcon className="size-3.5 shrink-0" aria-hidden="true" />
								<span>参考答案（已记录为看过答案）</span>
							</div>
							<p className="mt-1.5">{question.answerText}</p>
							<p className="mt-1.5 text-xs text-[var(--text-secondary)]">
								看过参考答案不等于独立会做，提交后本题不会计入独立掌握。
							</p>
						</div>
					)}
				</div>
			) : (
				<div
					data-testid={`${testIdPrefix}-feedback`}
					aria-live="polite"
					className={cn(
						"space-y-2 rounded-lg border p-3.5 text-sm leading-relaxed",
						outcome === "independent_correct" &&
							"border-[var(--semantic-mastered)]/40 bg-[var(--semantic-mastered-bg)]",
						(outcome === "assisted_correct" || outcome === "answer_revealed") &&
							"border-[var(--semantic-stuck)]/40 bg-[var(--semantic-stuck-bg)]",
						outcome === "incorrect" && "border-destructive/40 bg-destructive/10",
					)}
				>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]">
							<LockIcon className="size-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
							<span>
								{outcome === "independent_correct" && "回答正确，已计入独立掌握"}
								{outcome === "assisted_correct" && "回答正确，但因提交前看过提示，未计入独立掌握"}
								{outcome === "answer_revealed" && "回答与参考答案一致，但因提交前看过参考答案，不计入掌握"}
								{outcome === "incorrect" && "回答有误，本题已锁定并加入下方错题回顾与复练"}
							</span>
						</span>
					</div>
					<p className="text-[var(--text-primary)]">{question.explanation}</p>
				</div>
			)}
		</article>
	);
}
