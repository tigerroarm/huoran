"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import {
	CheckCircle2Icon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	RotateCcwIcon,
	XCircleIcon,
	XIcon,
} from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// 仅当 caption 含公式记号（$）时按需加载 HostMarkdown，避免免密钥短课首屏静态打包 streamdown/katex。
const LazyHostMarkdown = dynamic(
	() => import("@/components/host-markdown").then((mod) => mod.HostMarkdown),
);

/** 固定演示数据：升序数组与两个目标数（56 存在，30 触发未找到边界）。 */
export const BINARY_SEARCH_ARRAY = [2, 5, 8, 12, 16, 23, 38, 56] as const;
export const BINARY_SEARCH_TARGETS = [56, 30] as const;
export type BinarySearchTarget = (typeof BINARY_SEARCH_TARGETS)[number];

export const BINARY_SEARCH_PSEUDOCODE = [
	"low = 0, high = n - 1",
	"while low <= high:",
	"  mid = (low + high) // 2",
	"  if arr[mid] == target: return mid",
	"  else if arr[mid] < target: low = mid + 1",
	"  else: high = mid - 1",
	"return -1  // 未找到",
] as const;

export interface BinarySearchStep {
	low: number;
	high: number;
	mid: number | null;
	value: number | null;
	/** 1-based line number in BINARY_SEARCH_PSEUDOCODE. */
	line: number;
	outcome: "left" | "right" | "found" | "not-found";
}

/** 按真实二分循环生成步骤；最后一步保留 low > high 的未找到边界状态。 */
export function buildBinarySearchSteps(values: readonly number[], target: number): BinarySearchStep[] {
	const steps: BinarySearchStep[] = [];
	let low = 0;
	let high = values.length - 1;
	while (low <= high) {
		const mid = Math.floor((low + high) / 2);
		const value = values[mid];
		if (value === undefined) break;
		if (value === target) {
			steps.push({ low, high, mid, value, line: 4, outcome: "found" });
			return steps;
		}
		if (value < target) {
			steps.push({ low, high, mid, value, line: 5, outcome: "right" });
			low = mid + 1;
		} else {
			steps.push({ low, high, mid, value, line: 6, outcome: "left" });
			high = mid - 1;
		}
	}
	steps.push({ low, high, mid: null, value: null, line: 7, outcome: "not-found" });
	return steps;
}

const TOUCH = "min-h-11 sm:min-h-9";

function BinarySearchCaption({ text }: { text: string }) {
	if (!text.includes("$")) {
		return <p className="text-sm leading-6 text-[var(--text-secondary)]">{text}</p>;
	}
	return (
		<div className="text-sm leading-6 text-[var(--text-secondary)] [&_p]:m-0">
			<LazyHostMarkdown text={text} />
		</div>
	);
}

function Readout({
	label,
	value,
	testId,
	tone,
}: {
	label: string;
	value: string;
	testId: string;
	tone?: "accent" | "mastered";
}) {
	return (
		<div className="bg-[var(--bg-canvas)] px-3 py-2.5">
			<div className="text-xs text-[var(--text-muted)]">{label}</div>
			<div
				data-testid={testId}
				className={cn(
					"mt-0.5 font-mono text-sm font-semibold lh-tabular",
					tone === "accent" && "text-[var(--accent-primary)]",
					tone === "mastered" && "text-[var(--semantic-mastered)]",
					!tone && "text-[var(--text-primary)]",
				)}
			>
				{value}
			</div>
		</div>
	);
}

/**
 * 二分查找交互演示：零网络、纯本地计算。
 * 步骤与伪代码行严格对应；预测仅做即时反馈，不阻塞下一步。
 */
export function BinarySearchExplorer({ block }: { block: StudyUiBlock }) {
	const [target, setTarget] = useState<BinarySearchTarget>(BINARY_SEARCH_TARGETS[0]);
	const [stepIndex, setStepIndex] = useState(0);
	const [prediction, setPrediction] = useState<"left" | "right" | null>(null);

	const steps = useMemo(() => buildBinarySearchSteps(BINARY_SEARCH_ARRAY, target), [target]);
	const currentIndex = Math.min(stepIndex, steps.length - 1);
	const step = steps[currentIndex]!;
	const branch = step.outcome === "left" || step.outcome === "right" ? step.outcome : null;
	const terminal = step.outcome === "found" || step.outcome === "not-found";
	const predictionCorrect = prediction !== null && branch !== null && prediction === branch;

	const selectTarget = (next: BinarySearchTarget) => {
		setTarget(next);
		setStepIndex(0);
		setPrediction(null);
	};
	const goNext = () => {
		if (terminal) return;
		setPrediction(null);
		setStepIndex((index) => Math.min(steps.length - 1, index + 1));
	};
	const goPrev = () => {
		setPrediction(null);
		setStepIndex((index) => Math.max(0, index - 1));
	};
	const reset = () => {
		setTarget(BINARY_SEARCH_TARGETS[0]);
		setStepIndex(0);
		setPrediction(null);
	};

	const sideText = branch === "left" ? "左半区" : "右半区";
	const comparisonText = branch === "left" ? ">" : "<";
	const comparisonVerb = branch === "left" ? "比目标大" : "比目标小";
	const feedbackText = branch && step.mid !== null && step.value !== null
		? predictionCorrect
			? `判断正确：arr[${step.mid}] = ${step.value} ${comparisonText} 目标 ${target}，目标只能在${sideText}。`
			: `判断有误：arr[${step.mid}] = ${step.value} ${comparisonText} 目标 ${target}，${comparisonVerb}，应该去${sideText}。`
		: "";
	const resultText = step.outcome === "found"
		? `命中：arr[${step.mid}] = ${step.value} = 目标 ${target}，返回下标 ${step.mid}。`
		: `未找到：low = ${step.low} > high = ${step.high}，循环结束，返回 -1。`;

	return (
		<div data-testid="explorer-widget" data-preset="binary-search" className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-baseline gap-2">
					<span className="text-sm font-medium text-[var(--text-primary)]">二分查找</span>
					<span className="font-mono text-xs text-[var(--text-muted)] lh-tabular">有序数组 · 升序</span>
				</div>
				<div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="选择目标数">
					<span className="text-xs text-[var(--text-muted)]">目标数</span>
					{BINARY_SEARCH_TARGETS.map((value) => (
						<Button
							key={value}
							type="button"
							variant="outline"
							size="sm"
							aria-pressed={target === value}
							aria-label={`目标数 ${value}（${value === 30 ? "不存在的目标" : "可命中"}）`}
							onClick={() => selectTarget(value)}
							className={cn(
								TOUCH,
								"min-w-12 px-2.5",
								target === value && "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]",
							)}
							data-testid={`binary-search-target-${value}`}
						>
							{value}
						</Button>
					))}
				</div>
			</div>

			<div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
				<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
					<span>升序数组 arr（{BINARY_SEARCH_ARRAY.length} 项）</span>
					<span data-testid="binary-search-target-hint" className="font-mono lh-tabular">
						目标 = {target}（{target === 30 ? "不存在的目标" : "可命中"}）
					</span>
				</div>
				<div
					role="list"
					aria-label="升序数组元素与当前区间"
					data-testid="binary-search-array"
					className="mt-2.5 grid grid-cols-8 gap-1.5"
				>
					{BINARY_SEARCH_ARRAY.map((value, index) => {
						const inRange = step.low <= index && index <= step.high;
						const isMid = step.mid === index;
						const isFound = step.outcome === "found" && isMid;
						return (
							<div
								key={index}
								role="listitem"
								data-testid={`binary-search-cell-${index}`}
								data-in-range={inRange ? "true" : "false"}
								data-mid={isMid ? "true" : "false"}
								className="min-w-0 text-center"
							>
								<div
									className={cn(
										"flex min-h-9 items-center justify-center rounded-md border font-mono text-sm font-semibold lh-tabular transition-colors",
										isFound
											? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--semantic-mastered)]"
											: isMid
												? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]"
												: inRange
													? "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-primary)]"
													: "border-dashed border-[var(--border-hairline)] bg-transparent text-[var(--text-muted)]",
									)}
								>
									{value}
								</div>
								<div className="mt-0.5 font-mono text-xs text-[var(--text-muted)] lh-tabular">{index}</div>
								<div className="mt-1 flex min-h-4 flex-wrap items-center justify-center gap-0.5 font-mono text-xs leading-none lh-tabular">
									{index === step.low && (
										<span className="rounded-sm bg-[var(--accent-primary)]/10 px-1 text-[var(--accent-primary)]">low</span>
									)}
									{index === step.high && (
										<span className="rounded-sm border border-[var(--border-hairline)] px-1 text-[var(--text-secondary)]">high</span>
									)}
									{isMid && (
										<span className="rounded-sm bg-[var(--accent-primary)] px-1 text-[var(--bg-canvas)]">mid</span>
									)}
								</div>
							</div>
						);
					})}
				</div>
			</div>

			<div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-4">
				<Readout label="下界 low" value={String(step.low)} testId="binary-search-low" tone="accent" />
				<Readout label="上界 high" value={String(step.high)} testId="binary-search-high" />
				<Readout
					label="中点 mid"
					value={step.mid === null ? "—" : `${step.mid} → ${step.value}`}
					testId="binary-search-mid"
					tone={step.outcome === "found" ? "mastered" : step.mid !== null ? "accent" : undefined}
				/>
				<Readout label="目标 target" value={String(target)} testId="binary-search-target-value" />
			</div>

			<div className="space-y-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3">
				{terminal ? (
					<p
						role="status"
						aria-live="polite"
						data-testid="binary-search-result"
						className="flex items-start gap-2 text-sm font-medium leading-6"
					>
						{step.outcome === "found" ? (
							<CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-mastered)]" aria-hidden="true" />
						) : (
							<XCircleIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
						)}
						<span className="text-[var(--text-primary)]">{resultText}</span>
					</p>
				) : (
					<>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="text-sm font-medium text-[var(--text-primary)]">
								预测：arr[{step.mid}] = {step.value}，目标 {target}，下一步往哪边？
							</span>
							<div className="flex flex-wrap items-center gap-2" role="group" aria-label="预测目标所在半区">
								<Button
									type="button"
									variant="outline"
									size="sm"
									aria-pressed={prediction === "left"}
									aria-label="预测目标在左半区"
									onClick={() => setPrediction("left")}
									className={cn(
										TOUCH,
										"min-w-14",
										prediction === "left" && "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]",
									)}
									data-testid="binary-search-predict-left"
								>
									左
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									aria-pressed={prediction === "right"}
									aria-label="预测目标在右半区"
									onClick={() => setPrediction("right")}
									className={cn(
										TOUCH,
										"min-w-14",
										prediction === "right" && "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]",
									)}
									data-testid="binary-search-predict-right"
								>
									右
								</Button>
							</div>
						</div>
						<div aria-live="polite">
							{prediction && branch && (
								<p
									role="status"
									data-testid="binary-search-feedback"
									className={cn(
										"flex items-start gap-2 rounded-md border px-3 py-2 text-sm leading-6",
										predictionCorrect
											? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)]"
											: "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)]",
									)}
								>
									{predictionCorrect ? (
										<CheckIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-mastered)]" aria-hidden="true" />
									) : (
										<XIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
									)}
									<span className="text-[var(--text-primary)]">{feedbackText}</span>
								</p>
							)}
						</div>
					</>
				)}
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					variant="outline"
					size="sm"
					className={TOUCH}
					disabled={currentIndex === 0}
					onClick={goPrev}
					data-testid="binary-search-prev"
				>
					<ChevronLeftIcon className="size-4" aria-hidden="true" />
					上一步
				</Button>
				<Button
					type="button"
					size="sm"
					className={TOUCH}
					disabled={terminal}
					onClick={goNext}
					data-testid="binary-search-next"
				>
					下一步
					<ChevronRightIcon className="size-4" aria-hidden="true" />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className={cn(TOUCH, "text-[var(--text-secondary)]")}
					onClick={reset}
					data-testid="binary-search-reset"
				>
					<RotateCcwIcon className="size-4" aria-hidden="true" />
					重置
				</Button>
				<span
					data-testid="binary-search-step"
					className="ml-auto font-mono text-xs text-[var(--text-muted)] lh-tabular"
				>
					第 {currentIndex + 1} / {steps.length} 步
				</span>
			</div>

			<div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3">
				<div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
					<span className="font-medium text-[var(--text-secondary)]">伪代码 · 高亮当前执行行</span>
					<span className="font-mono text-[var(--text-muted)] lh-tabular">n = {BINARY_SEARCH_ARRAY.length}</span>
				</div>
				<ol aria-label="二分查找伪代码" data-testid="binary-search-pseudocode" className="space-y-0.5 font-mono text-xs">
					{BINARY_SEARCH_PSEUDOCODE.map((line, index) => {
						const lineNumber = index + 1;
						const active = lineNumber === step.line;
						return (
							<li
								key={lineNumber}
								data-line={lineNumber}
								data-active={active ? "true" : "false"}
								aria-current={active ? "step" : undefined}
								className={cn(
									"flex items-baseline gap-2 rounded-sm border-l-2 px-2 py-1 transition-colors",
									active
										? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--text-primary)]"
										: "border-transparent text-[var(--text-secondary)]",
								)}
							>
								<span
									className={cn(
										"w-4 shrink-0 text-right text-xs lh-tabular",
										active ? "text-[var(--accent-primary)]" : "text-[var(--text-muted)]",
									)}
								>
									{lineNumber}
								</span>
								<code className="whitespace-pre-wrap font-mono">{line}</code>
							</li>
						);
					})}
				</ol>
			</div>

			{block.caption && <BinarySearchCaption text={block.caption} />}
		</div>
	);
}
