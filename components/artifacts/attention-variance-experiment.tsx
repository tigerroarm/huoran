"use client";

import { useId, useMemo, useState } from "react";
import { CheckIcon, ChevronRightIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MetricCell } from "@/components/artifacts/explorer-primitives";
import { cn } from "@/lib/utils";

// 窄屏保持 44px 触控目标。
const TOUCH = "min-h-11 sm:min-h-9";

export const ATTENTION_VARIANCE_DIMENSIONS = [1, 2] as const;
export type AttentionVarianceDimension = (typeof ATTENTION_VARIANCE_DIMENSIONS)[number];

export interface AttentionVarianceOutcome {
	value: number;
	valueLabel: string;
	probability: number;
	fraction: string;
}

export interface AttentionVarianceDistribution {
	dimension: AttentionVarianceDimension;
	sampleCount: number;
	outcomes: readonly AttentionVarianceOutcome[];
	mean: number;
	variance: number;
}

export const ATTENTION_VARIANCE_GUESS_OPTIONS = [
	{ id: "zero", label: "0" },
	{ id: "quarter", label: "1/4" },
	{ id: "half", label: "1/2" },
] as const;

export type AttentionVarianceGuessId = (typeof ATTENTION_VARIANCE_GUESS_OPTIONS)[number]["id"];
export const ATTENTION_VARIANCE_ANSWER: AttentionVarianceGuessId = "half";

export interface AttentionVarianceGuessFeedback {
	tone: "mastered" | "stuck";
	title: string;
	detail: string;
}

// 直接枚举 2^d 种等可能的乘积符号组合，避免手写分布漂移。
export function computeAttentionVarianceDistribution(dimension: AttentionVarianceDimension): AttentionVarianceDistribution {
	const dim: AttentionVarianceDimension = dimension === 2 ? 2 : 1;
	const sampleCount = 2 ** dim;
	const counts = new Map<number, number>();
	for (let mask = 0; mask < sampleCount; mask += 1) {
		let sum = 0;
		for (let i = 0; i < dim; i += 1) {
			sum += (mask >> i) & 1 ? 1 : -1;
		}
		counts.set(sum, (counts.get(sum) ?? 0) + 1);
	}
	const outcomes: AttentionVarianceOutcome[] = [...counts.keys()]
		.sort((a, b) => a - b)
		.map((sum) => {
			const probability = counts.get(sum)! / sampleCount;
			return {
				value: sum / Math.sqrt(dim),
				valueLabel: outcomeValueLabel(sum, dim),
				probability,
				fraction: fractionLabel(counts.get(sum)!, sampleCount),
			};
		});
	const mean = outcomes.reduce((acc, item) => acc + item.value * item.probability, 0);
	const variance =
		outcomes.reduce((acc, item) => acc + item.value * item.value * item.probability, 0) - mean * mean;
	return {
		dimension: dim,
		sampleCount,
		outcomes,
		mean: Math.abs(mean) < 1e-12 ? 0 : mean,
		variance: Math.abs(variance - 1) < 1e-12 ? 1 : variance,
	};
}

function outcomeValueLabel(sum: number, dimension: AttentionVarianceDimension): string {
	if (sum === 0) return "0";
	const magnitude = Math.abs(sum) / Math.sqrt(dimension);
	const sign = sum < 0 ? "−" : dimension === 2 ? "" : "+";
	if (Math.abs(magnitude - 1) < 1e-9) return `${sign}1`;
	if (Math.abs(magnitude - Math.SQRT2) < 1e-9) return `${sign}√2`;
	return `${sign}${magnitude.toFixed(2)}`;
}

function fractionLabel(numerator: number, denominator: number): string {
	if (numerator === 0) return "0";
	let a = numerator;
	let b = denominator;
	while (b !== 0) {
		const next = a % b;
		a = b;
		b = next;
	}
	const n = numerator / a;
	const d = denominator / a;
	return d === 1 ? String(n) : `${n}/${d}`;
}

function formatMetric(value: number): string {
	if (Math.abs(value) < 1e-9) return "0";
	if (Math.abs(value - 1) < 1e-9) return "1";
	return value.toFixed(2);
}

const SAME_VARIANCE_CONCLUSION =
	"1 维和 2 维的均值同为 0、方差同为 1，但取值不同：1 维取 ±1，2 维取 −√2、0、√2。相同方差不代表相同分布。";

export function getAttentionVarianceGuessFeedback(choice: AttentionVarianceGuessId): AttentionVarianceGuessFeedback {
	if (choice === "half") {
		return {
			tone: "mastered",
			title: "答对了：两种顺序都会抵消。",
			detail: `(+1, −1) 与 (−1, +1) 顺序相反，都会让和为 0，所以概率 P(S₂ = 0) = 2/4 = 1/2。${SAME_VARIANCE_CONCLUSION}`,
		};
	}
	if (choice === "zero") {
		return {
			tone: "stuck",
			title: "不对：两个乘积可以抵消。",
			detail: `单个乘积不会为 0；但 (+1, −1) 与 (−1, +1) 相加为 0，所以概率 P(S₂ = 0) = 2/4 = 1/2，不是 0。${SAME_VARIANCE_CONCLUSION}`,
		};
	}
	return {
		tone: "stuck",
		title: "不对：少算了一种顺序。",
		detail: `(+1, −1) 与 (−1, +1) 是两种相反顺序，都会抵消，所以概率 P(S₂ = 0) = 2/4 = 1/2，不是 1/4。${SAME_VARIANCE_CONCLUSION}`,
	};
}

const MAX_VARIANCE_PROBABILITY = 0.5;
const Y_TICKS = [
	{ label: "1/2", position: "top-0" },
	{ label: "1/4", position: "top-1/2" },
	{ label: "0", position: "bottom-0" },
] as const;

function plotSummary(distribution: AttentionVarianceDistribution): string {
	const values = distribution.outcomes.map((item) => `${item.valueLabel} 的概率为 ${item.fraction}`).join("，");
	return `d = ${distribution.dimension} 时 S_d 的概率质量：${values}；均值 ${formatMetric(distribution.mean)}，方差 ${formatMetric(distribution.variance)}。`;
}

function chartMetaLabel(distribution: AttentionVarianceDistribution): string {
	return `d = ${distribution.dimension} · ${distribution.sampleCount} 种等可能的乘积符号组合，只有 ${distribution.outcomes.length} 种可能的和`;
}

export function AttentionVarianceExperiment() {
	const panelId = useId();
	const [open, setOpen] = useState(false);
	const [dimension, setDimension] = useState<AttentionVarianceDimension>(1);
	const [selected, setSelected] = useState<AttentionVarianceGuessId | null>(null);
	const [submitted, setSubmitted] = useState(false);

	const distribution = useMemo(() => computeAttentionVarianceDistribution(dimension), [dimension]);
	const feedback = submitted && selected ? getAttentionVarianceGuessFeedback(selected) : null;
	const isCorrect = feedback?.tone === "mastered";

	const resetExperiment = () => {
		setDimension(1);
		setSelected(null);
		setSubmitted(false);
	};

	return (
		<section
			data-testid="attention-variance-experiment"
			className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
		>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				aria-expanded={open}
				aria-controls={open ? panelId : undefined}
				onClick={() => setOpen((value) => !value)}
				data-testid="attention-variance-toggle"
				className={cn(
					TOUCH,
					"h-auto w-full justify-start gap-2 whitespace-normal rounded-lg px-3 py-2 text-left text-sm text-[var(--text-primary)]",
				)}
			>
				<ChevronRightIcon
					className={cn(
						"size-4 shrink-0 text-[var(--text-muted)] transition-transform motion-reduce:transition-none",
						open && "rotate-90",
					)}
					aria-hidden="true"
				/>
				<span className="min-w-0">另一个实验：方差相同，分布也一样吗？</span>
			</Button>

			{open && (
				<div
					id={panelId}
					data-testid="attention-variance-panel"
					className="space-y-3 border-t border-[var(--border-hairline)] p-3.5"
				>
					<div className="space-y-2">
						<p
							data-testid="attention-variance-intro"
							className="text-xs leading-5 text-[var(--text-secondary)]"
						>
							此实验独立于上方四词元注意力图：下面研究随机向量 q、k 和随机变量 S<sub>d</sub>。q、k 的所有分量相互独立，等概率取 ±1。q·k 是各分量乘积之和；再除以 √d，得到缩放后的点积 S<sub>d</sub>：
						</p>
						<div
							data-testid="attention-variance-formula"
							className="space-y-1 font-mono text-xs leading-5 text-[var(--text-primary)] lh-tabular"
						>
							<div className="whitespace-nowrap">q·k = Σ q<sub>i</sub> k<sub>i</sub></div>
							<div className="whitespace-nowrap">S<sub>d</sub> = (q·k) / √d</div>
						</div>
					</div>

					<div className="space-y-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3">
						<p
							data-testid="attention-variance-guess-prompt"
							className="text-sm font-medium leading-6 text-[var(--text-primary)]"
						>
							先猜：二维时 S₂ 恰好为 0 的概率？
						</p>
						<div
							role="group"
							aria-label="选择二维时 S₂ 恰好为 0 的概率"
							className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap sm:items-center"
						>
							{ATTENTION_VARIANCE_GUESS_OPTIONS.map((option) => {
								const isSelected = selected === option.id;
								const isAnswer = option.id === ATTENTION_VARIANCE_ANSWER;
								return (
									<Button
										key={option.id}
										type="button"
										variant="outline"
										size="sm"
										aria-pressed={isSelected}
										disabled={submitted}
										onClick={() => setSelected(option.id)}
										data-testid={`attention-variance-option-${option.id}`}
										className={cn(
											TOUCH,
											"w-full min-w-0 whitespace-nowrap px-2 font-mono text-xs lh-tabular sm:w-auto sm:min-w-16 sm:px-3",
											!submitted &&
												isSelected &&
												"border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]",
											submitted &&
												isAnswer &&
												"border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--text-primary)] disabled:opacity-100",
											submitted &&
												isSelected &&
												!isAnswer &&
												"border-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)] text-[var(--text-primary)] disabled:opacity-100",
										)}
									>
										{option.label}
									</Button>
								);
							})}
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<Button
								type="button"
								size="sm"
								disabled={!selected || submitted}
								onClick={() => setSubmitted(true)}
								data-testid="attention-variance-submit"
								className={cn(TOUCH, "text-xs")}
							>
								提交猜想
							</Button>
							{submitted && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={resetExperiment}
									data-testid="attention-variance-reset"
									className={cn(TOUCH, "text-xs text-[var(--text-secondary)]")}
								>
									<RotateCcwIcon className="size-3.5" aria-hidden="true" />
									再猜一次
								</Button>
							)}
						</div>
						<div aria-live="polite">
							{feedback && (
								<div
									role="status"
									data-testid="attention-variance-feedback"
									className={cn(
										"flex items-start gap-2 rounded-md border px-3 py-2 text-sm leading-6",
										isCorrect
											? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)]"
											: "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)]",
									)}
								>
									{isCorrect ? (
										<CheckIcon
											className="mt-0.5 size-4 shrink-0 text-[var(--semantic-mastered)]"
											aria-hidden="true"
										/>
									) : (
										<XIcon
											className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]"
											aria-hidden="true"
										/>
									)}
									<span className="min-w-0 text-[var(--text-primary)]">
										<span className="font-medium">{feedback.title}</span> {feedback.detail}
									</span>
								</div>
							)}
						</div>
					</div>

					<div className="@container space-y-3">
						<div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
							<span className="text-xs font-medium text-[var(--text-secondary)]">
								概率质量 P(S<sub>d</sub> = x)
							</span>
							<span
								data-testid="attention-variance-chart-meta"
								className="min-w-0 break-words font-mono text-xs leading-5 text-[var(--text-muted)] lh-tabular"
							>
								{chartMetaLabel(distribution)}
							</span>
						</div>

						<div className="flex flex-wrap items-center gap-2" role="group" aria-label="选择维度对照概率分布">
							<span className="text-xs text-[var(--text-muted)]">对照维度</span>
							<div
								data-testid="attention-variance-dimensions"
								className="grid w-full grid-cols-2 gap-1.5 sm:flex sm:w-auto sm:items-center"
							>
								{ATTENTION_VARIANCE_DIMENSIONS.map((value) => {
									const active = dimension === value;
									return (
										<Button
											key={value}
											type="button"
											variant="outline"
											size="sm"
											aria-pressed={active}
											aria-label={`查看 ${value} 维分布`}
											onClick={() => setDimension(value)}
											data-testid={`attention-variance-dim-${value}`}
											className={cn(
												TOUCH,
												"w-full min-w-0 whitespace-nowrap px-2 text-xs sm:w-auto sm:min-w-16 sm:px-3",
												active
													? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]"
													: "text-[var(--text-secondary)]",
											)}
										>
											{value} 维
										</Button>
									);
								})}
							</div>
						</div>

						<div
							role="img"
							aria-label={plotSummary(distribution)}
							data-testid="attention-variance-plot"
							className="flex gap-2 py-1.5"
						>
							<div
								aria-hidden="true"
								className="relative h-36 w-8 shrink-0 font-mono text-xs leading-none text-[var(--text-muted)] lh-tabular"
							>
								{Y_TICKS.map((tick) => (
									<span
										key={tick.label}
										className={cn(
											"absolute right-0 whitespace-nowrap",
											tick.position === "top-0" && "top-0 -translate-y-1/2",
											tick.position === "top-1/2" && "top-1/2 -translate-y-1/2",
											tick.position === "bottom-0" && "bottom-0 translate-y-1/2",
										)}
									>
										{tick.label}
									</span>
								))}
							</div>
							<div className="min-w-0 flex-1">
								<div className="relative h-36">
									<div aria-hidden="true" className="pointer-events-none absolute inset-0">
										<div className="absolute inset-x-0 top-0 border-t border-[var(--border-hairline)]" />
										<div className="absolute inset-x-0 top-1/2 border-t border-dashed border-[var(--border-hairline)]" />
										<div className="absolute inset-x-0 bottom-0 border-t border-[var(--border-strong)]" />
									</div>
									<div
										aria-hidden="true"
										className={cn(
											"relative z-10 grid h-full items-end gap-2",
											distribution.dimension === 1 ? "grid-cols-2" : "grid-cols-3",
										)}
									>
										{distribution.outcomes.map((outcome, index) => {
											const heightPct = (outcome.probability / MAX_VARIANCE_PROBABILITY) * 100;
											return (
												<div
													key={outcome.valueLabel}
													className="flex h-full min-w-0 flex-col items-center justify-end"
												>
													<div
														data-testid={`attention-variance-bar-${index}`}
														data-probability={outcome.fraction}
														style={{ height: `${heightPct}%` }}
														className="flex w-full max-w-16 items-start justify-center rounded-t-md border border-b-0 border-[var(--accent-primary)] bg-[var(--accent-primary)]/15 pt-1 transition-[height] duration-200 motion-reduce:transition-none"
													>
														<span className="font-mono text-xs font-semibold text-[var(--text-primary)] lh-tabular">
															{outcome.fraction}
														</span>
													</div>
												</div>
											);
										})}
									</div>
								</div>
								<div
									aria-hidden="true"
									className={cn(
										"mt-1.5 grid gap-2 font-mono text-xs text-[var(--text-secondary)] lh-tabular",
										distribution.dimension === 1 ? "grid-cols-2" : "grid-cols-3",
									)}
								>
									{distribution.outcomes.map((outcome) => (
										<span key={outcome.valueLabel} className="text-center">
											{outcome.valueLabel}
										</span>
									))}
								</div>
							</div>
						</div>

						<div className="grid grid-cols-2 gap-px overflow-hidden rounded-md border border-[var(--border-hairline)] bg-[var(--border-hairline)]">
							<MetricCell
								label="均值 E[S_d]"
								value={formatMetric(distribution.mean)}
								testId="attention-variance-mean"
							/>
							<MetricCell
								label="方差 Var(S_d)"
								value={formatMetric(distribution.variance)}
								testId="attention-variance-variance"
							/>
						</div>
					</div>
				</div>
			)}
		</section>
	);
}
