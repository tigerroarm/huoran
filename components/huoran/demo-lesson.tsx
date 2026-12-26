"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckCircle2Icon,
	InfoIcon,
	RefreshCwIcon,
	RotateCcwIcon,
	Trash2Icon,
} from "lucide-react";
import { ExplorerWidget } from "@/components/artifacts/explorer-widget";
import { HuoranBrand } from "@/components/huoran/brand";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DemoCarTrack } from "./demo-car-track";
import { DemoQuestionCard } from "./demo-question-card";
import {
	DEMO_EXPLORER_BLOCK,
	DEMO_LESSON_SUBTITLE,
	DEMO_LESSON_TITLE,
	DEMO_PRACTICE_QUESTIONS,
	DEMO_PREDICTION_OPTIONS,
	DEMO_TAKEAWAYS,
} from "./demo-lesson-data";
import {
	DEMO_STEPS,
	DEMO_STEP_LABELS,
	DEMO_STORAGE_KEY,
	clearLocalDemoState,
	computeDemoSummary,
	createEmptyAttempt,
	createInitialDemoState,
	readLocalDemoState,
	recordExplorerDt,
	resetPracticeOnly,
	selectPrediction,
	selectQuestionOption,
	selectRetryOption,
	setDemoStep,
	submitQuestion,
	submitRetryQuestion,
	toggleQuestionAnswer,
	toggleQuestionHint,
	toggleRetryAnswer,
	toggleRetryHint,
	writeLocalDemoState,
	type DemoLessonState,
	type DemoStep,
} from "./demo-lesson-state";

export interface DemoLessonProps {
	/** 初始步骤（例如由 /demo?step=practice 传入 "practice"）。 */
	initialStep?: DemoStep;
	/** 页眉与页脚返回首页链接；公开独立版可传入自定义链接或 null 隐藏。 */
	homeHref?: string | null;
	/** 是否渲染内置页眉（含品牌与返回首页），默认 true。 */
	showHeader?: boolean;
	/** 是否在内置页眉中显示豁然字标，默认 true；当宿主侧栏已展开时可传 false 避免重复。 */
	showBrand?: boolean;
	/** 宿主可选插槽（例如应用内全局侧栏展开按钮），DemoLesson 本身不依赖任何全局上下文。 */
	headerLeading?: ReactNode;
	/** 本地保存键名，仅存于当前浏览器 localStorage。 */
	storageKey?: string;
}

function getBrowserStorage(): Storage | null {
	if (typeof window === "undefined") return null;
	try {
		return window.localStorage;
	} catch {
		return null;
	}
}

function parseExplorerDt(container: HTMLElement | null): number | null {
	if (!container) return null;
	const slider = container.querySelector<HTMLInputElement>('[data-testid="explorer-slider"]');
	if (slider) {
		const n = Number(slider.value);
		if (Number.isFinite(n) && n > 0) return n;
	}
	const badge = container.querySelector('[data-testid="explorer-dt-value"]');
	const match = badge?.textContent?.match(/([0-9]+(?:\.[0-9]+)?)/);
	if (match) {
		const n = Number(match[1]);
		if (Number.isFinite(n) && n > 0) return n;
	}
	return null;
}

/**
 * 离线示范课主组件：「为什么导数能表示瞬时速度？」。
 *
 * 对外契约：
 * - 命名导出 `DemoLesson`，不依赖 Sidebar / Settings / Appearance / ServerEvents 上下文，可直接用于公开版。
 * - 全程零模型调用、零网络请求；示范进度仅存当前浏览器 localStorage，支持显式清空。
 */
export function DemoLesson({
	initialStep,
	homeHref = "/",
	showHeader = true,
	showBrand = true,
	headerLeading,
	storageKey = DEMO_STORAGE_KEY,
}: DemoLessonProps) {
	// 首帧严格基于 initialStep 生成确定性状态，保证 SSR 与客户端水合一致；挂载后再读取 localStorage。
	const [state, setState] = useState<DemoLessonState>(() => createInitialDemoState(initialStep ?? "predict"));
	const [hydrated, setHydrated] = useState(false);
	const [explorerResetKey, setExplorerResetKey] = useState(0);
	const [confirmClearOpen, setConfirmClearOpen] = useState(false);
	const [clearNotice, setClearNotice] = useState<string | null>(null);
	const explorerWrapRef = useRef<HTMLDivElement | null>(null);
	// 显式清空后跳过紧随其后的一次持久化写入，确保 localStorage 中该键真正为空，直到用户再次交互。
	const skipNextPersistRef = useRef(true);

	useEffect(() => {
		const storage = getBrowserStorage();
		const hasExisting = Boolean(storage?.getItem(storageKey));
		const restored = readLocalDemoState(storage, initialStep, storageKey);
		skipNextPersistRef.current = !hasExisting;
		setState(restored);
		setHydrated(true);
	}, [initialStep, storageKey]);

	useEffect(() => {
		if (!hydrated) return;
		if (skipNextPersistRef.current) {
			skipNextPersistRef.current = false;
			return;
		}
		writeLocalDemoState(getBrowserStorage(), state, storageKey);
	}, [hydrated, state, storageKey]);

	useEffect(() => {
		if (!confirmClearOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.stopPropagation();
				setConfirmClearOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirmClearOpen]);

	// 与既有 ExplorerWidget（secant-tangent）保持实时同步：监听滑块变更与 Δt 文本节点变化（含动画与快照按钮）。
	const syncExplorerDt = useCallback(() => {
		const dt = parseExplorerDt(explorerWrapRef.current);
		if (dt !== null) {
			setState((prev) => recordExplorerDt(prev, dt));
		}
	}, []);

	useEffect(() => {
		if (state.currentStep !== "explore") return;
		const container = explorerWrapRef.current;
		if (!container || typeof MutationObserver === "undefined") return;
		const dtNode = container.querySelector('[data-testid="explorer-dt-value"]');
		if (!dtNode) return;
		const observer = new MutationObserver(() => {
			syncExplorerDt();
		});
		observer.observe(dtNode, { characterData: true, childList: true, subtree: true });
		return () => observer.disconnect();
	}, [state.currentStep, explorerResetKey, syncExplorerDt]);

	const summary = useMemo(() => computeDemoSummary(state), [state]);
	const selectedPrediction = useMemo(
		() => DEMO_PREDICTION_OPTIONS.find((option) => option.id === state.predictionId) ?? null,
		[state.predictionId],
	);
	const wrongQuestions = useMemo(
		() => DEMO_PRACTICE_QUESTIONS.filter((question) => summary.wrongQuestionIds.includes(question.id)),
		[summary.wrongQuestionIds],
	);

	const handleRestartLesson = () => {
		setConfirmClearOpen(false);
		setClearNotice(null);
		setExplorerResetKey((prev) => prev + 1);
		setState(createInitialDemoState("predict"));
	};

	const handleRetryPracticeOnly = () => {
		setConfirmClearOpen(false);
		setClearNotice(null);
		setState((prev) => resetPracticeOnly(prev));
	};

	const handleConfirmClearLocal = () => {
		skipNextPersistRef.current = true;
		clearLocalDemoState(getBrowserStorage(), storageKey);
		setConfirmClearOpen(false);
		setExplorerResetKey((prev) => prev + 1);
		setState(createInitialDemoState("predict"));
		setClearNotice("已清空当前浏览器的本地示范记录。");
	};

	const renderWrongReviewSection = (sectionId: string) => {
		if (wrongQuestions.length === 0) return null;
		return (
			<section
				aria-labelledby={sectionId}
				data-testid="demo-wrong-review"
				className="space-y-4 rounded-xl border border-[var(--semantic-stuck)]/40 bg-[var(--bg-canvas)] p-4 sm:p-5"
			>
				<div className="space-y-1">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 id={sectionId} className="text-lg font-semibold text-[var(--text-primary)]">
							错题回顾与同类复练（{wrongQuestions.length} 题）
						</h2>
						<span className="font-mono text-xs text-[var(--text-muted)] lh-tabular">
							已独立复练通过 {summary.retryIndependentPassedIds.length} / {wrongQuestions.length}
						</span>
					</div>
					<p className="text-sm text-[var(--text-secondary)]">
						先对照刚才的错选看清卡点，再用换了数值的同类变式题复练一次；复练同样遵守提交锁定与不看提示原则。
					</p>
				</div>

				<div className="space-y-4">
					{wrongQuestions.map((question, idx) => {
						const originalAttempt = state.attempts[question.id] ?? createEmptyAttempt();
						const originalChoice = question.options.find((o) => o.id === originalAttempt.selectedOptionId);
						const correctChoice = question.options.find((o) => o.id === question.correctOptionId);
						const retryAttempt = state.retryAttempts[question.id] ?? createEmptyAttempt();

						return (
							<div
								key={question.id}
								data-testid={`demo-wrong-item-${question.id}`}
								className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4"
							>
								<div className="space-y-1.5 text-sm">
									<div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
										<span className="font-medium text-[var(--lh-error)]">原错题 #{idx + 1}</span>
										<span aria-hidden="true">·</span>
										<span>{question.tag}</span>
									</div>
									<p className="font-medium text-[var(--text-primary)]">{question.stem}</p>
									<div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
										<span className="text-[var(--lh-error)]">
											你的原选：{originalChoice ? `${originalChoice.letter}. ${originalChoice.label}` : "未选"}
										</span>
										<span className="text-[var(--semantic-mastered)]">
											正确答案：{correctChoice ? `${correctChoice.letter}. ${correctChoice.label}` : ""}
										</span>
									</div>
									<p className="text-xs leading-relaxed text-[var(--text-secondary)]">
										错因回顾：{question.explanation}
									</p>
								</div>

								<DemoQuestionCard
									question={question.retry}
									indexLabel={`复练 #${idx + 1}`}
									attempt={retryAttempt}
									testIdPrefix={`demo-retry-${question.id}`}
									onSelect={(optionId) => setState((prev) => selectRetryOption(prev, question.id, optionId))}
									onToggleHint={() => setState((prev) => toggleRetryHint(prev, question.id))}
									onToggleAnswer={() => setState((prev) => toggleRetryAnswer(prev, question.id))}
									onSubmit={() => setState((prev) => submitRetryQuestion(prev, question.id))}
								/>
							</div>
						);
					})}
				</div>
			</section>
		);
	};

	const renderClearLocalControl = (compact = false) => {
		if (!confirmClearOpen) {
			return (
				<Button
					type="button"
					variant="ghost"
					size={compact ? "sm" : "default"}
					data-testid="demo-clear-local-trigger"
					onClick={() => {
						setClearNotice(null);
						setConfirmClearOpen(true);
					}}
					className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
				>
					<Trash2Icon className="size-4" aria-hidden="true" />
					<span>清空本地数据</span>
				</Button>
			);
		}
		return (
			<div
				role="group"
				aria-label="确认清空本地示范数据"
				data-testid="demo-clear-local-confirm"
				className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5"
			>
				<span className="text-xs text-[var(--text-secondary)]">清空本机示范进度？</span>
				<Button
					type="button"
					variant="destructive"
					size="sm"
					data-testid="demo-clear-local-accept"
					onClick={handleConfirmClearLocal}
					className="min-h-11 sm:min-h-8"
				>
					确认清空
				</Button>
				<Button
					type="button"
					variant="outline"
					size="sm"
					data-testid="demo-clear-local-cancel"
					onClick={() => setConfirmClearOpen(false)}
					className="min-h-11 sm:min-h-8"
				>
					取消
				</Button>
			</div>
		);
	};

	return (
		<div
			data-testid="demo-lesson"
			data-step={state.currentStep}
			className="min-h-dvh overflow-x-hidden bg-[var(--bg-shell)] text-[var(--text-primary)]"
		>
			{showHeader && (
				<header className="border-b border-[var(--border-hairline)] bg-[var(--bg-shell)]">
					<div className="mx-auto flex min-h-14 w-full max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
						<div className="flex min-w-0 items-center gap-3">
							{headerLeading}
							{showBrand && (
								<>
									<HuoranBrand compact />
									<span aria-hidden="true" className="h-4 w-px bg-[var(--border-hairline)]" />
								</>
							)}
							<span className="truncate text-sm font-medium text-[var(--text-primary)]">
								离线示范课
							</span>
						</div>
						<div className="flex shrink-0 items-center gap-2">
							{homeHref && (
								<Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-8">
									<Link href={homeHref}>
										<ArrowLeftIcon className="size-4" aria-hidden="true" />
										<span>返回首页</span>
									</Link>
								</Button>
							)}
						</div>
					</div>
				</header>
			)}

			<main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
				{/* 顶部标题与步骤条 */}
				<section className="space-y-4 border-b border-[var(--border-hairline)] pb-6">
					<div className="space-y-2">
						<div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
							<span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[var(--text-secondary)]">
								约 1 分钟 · 离线可跑 · 零模型调用
							</span>
							<span>进度仅存于当前浏览器本地</span>
						</div>
						<h1 className="lh-display text-2xl font-semibold text-[var(--text-primary)] sm:text-3xl">
							{DEMO_LESSON_TITLE}
						</h1>
						<p className="max-w-2xl text-sm leading-relaxed text-[var(--text-secondary)] sm:text-base">
							{DEMO_LESSON_SUBTITLE}
						</p>
					</div>

					<nav aria-label="示范课步骤" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
						{DEMO_STEPS.map((step) => {
							const active = state.currentStep === step;
							const completed =
								(step === "predict" && state.predictionId !== null) ||
								(step === "explore" && state.hasObservedConvergence) ||
								(step === "practice" && summary.submittedCount === summary.totalQuestions) ||
								(step === "summary" && summary.mastered);
							return (
								<button
									key={step}
									type="button"
									data-testid={`demo-step-tab-${step}`}
									aria-current={active ? "step" : undefined}
									onClick={() => {
										setClearNotice(null);
										setState((prev) => setDemoStep(prev, step));
									}}
									className={cn(
										"flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm font-medium transition-colors",
										active
											? "border-[var(--accent-primary)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
											: "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
									)}
								>
									<span className="truncate">{DEMO_STEP_LABELS[step]}</span>
									{completed && (
										<CheckCircle2Icon
											className="size-4 shrink-0 text-[var(--semantic-mastered)]"
											aria-label="已完成"
										/>
									)}
								</button>
							);
						})}
					</nav>

					{clearNotice && (
						<div
							role="status"
							aria-live="polite"
							data-testid="demo-clear-notice"
							className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
						>
							<InfoIcon className="size-4 shrink-0 text-[var(--accent-primary)]" aria-hidden="true" />
							<span>{clearNotice}</span>
						</div>
					)}
				</section>

				{/* 步骤 1：引导预测 */}
				{state.currentStep === "predict" && (
					<section
						data-testid="demo-stage-predict"
						aria-labelledby="demo-predict-heading"
						className="space-y-5"
					>
						<div className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 sm:p-6">
							<p className="text-xs font-medium text-[var(--text-muted)]">第 1 步 · 先凭直觉预测</p>
							<h2 id="demo-predict-heading" className="text-xl font-semibold text-[var(--text-primary)]">
								一辆匀加速小车，t = 1 s 那一刻的速度是多少？
							</h2>
							<p className="text-base leading-relaxed text-[var(--text-secondary)]">
								小车从静止出发，位置随时间满足 <span className="font-mono text-[var(--text-primary)]">s(t) = t²</span>（单位：米，秒）。
								先看三个整秒时刻的位置记录：
							</p>
							<div className="grid grid-cols-3 gap-2 font-mono text-xs sm:text-sm lh-tabular">
								<div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
									<div className="text-[var(--text-muted)]">t = 0 s</div>
									<div className="mt-0.5 font-semibold text-[var(--text-primary)]">s = 0 m</div>
								</div>
								<div className="rounded-lg border border-[var(--accent-primary)]/40 bg-[var(--accent-primary)]/10 px-3 py-2.5">
									<div className="text-[var(--accent-primary)]">t = 1 s（观察点）</div>
									<div className="mt-0.5 font-semibold text-[var(--text-primary)]">s = 1 m</div>
								</div>
								<div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2.5">
									<div className="text-[var(--text-muted)]">t = 2 s</div>
									<div className="mt-0.5 font-semibold text-[var(--text-primary)]">s = 4 m</div>
								</div>
							</div>
							<p className="text-sm leading-relaxed text-[var(--text-secondary)]">
								在 <span className="font-mono text-[var(--text-primary)]">t = 1 s</span> 到{" "}
								<span className="font-mono text-[var(--text-primary)]">t = 2 s</span> 这 1 秒内，小车跑了 3 m，平均速度是{" "}
								<span className="font-mono font-medium text-[var(--text-primary)]">3 m/s</span>。
								你觉得：在 <span className="font-mono text-[var(--text-primary)]">t = 1 s</span> 这一瞬间，仪表盘显示的瞬时速度最接近哪一项？（猜错不扣分，下一步拖动图解验证。）
							</p>

							<div role="radiogroup" aria-label="瞬时速度预测选项" className="space-y-2 pt-1">
								{DEMO_PREDICTION_OPTIONS.map((option) => {
									const active = state.predictionId === option.id;
									return (
										<button
											key={option.id}
											type="button"
											role="radio"
											aria-checked={active}
											data-testid={`demo-predict-option-${option.id}`}
											onClick={() => setState((prev) => selectPrediction(prev, option.id))}
											className={cn(
												"flex min-h-11 w-full cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors",
												active
													? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10"
													: "border-[var(--border-hairline)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]",
											)}
										>
											<span
												aria-hidden="true"
												className={cn(
													"mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border font-mono text-xs font-medium",
													active
														? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--bg-canvas)]"
														: "border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]",
												)}
											>
												{option.letter}
											</span>
											<span className="min-w-0 flex-1 space-y-0.5">
												<span className="block text-sm font-medium text-[var(--text-primary)]">
													{option.label}
												</span>
												{option.detail && (
													<span className="block text-xs text-[var(--text-secondary)]">
														{option.detail}
													</span>
												)}
											</span>
										</button>
									);
								})}
							</div>
						</div>

						<div className="flex flex-wrap items-center justify-between gap-3">
							<Button
								type="button"
								variant="ghost"
								onClick={() => setState((prev) => setDemoStep(prev, "practice"))}
								className="min-h-11 sm:min-h-9"
							>
								直接去做题练习
							</Button>
							<Button
								type="button"
								data-testid="demo-next-to-explore"
								onClick={() => setState((prev) => setDemoStep(prev, "explore"))}
								className="min-h-11 sm:min-h-9"
							>
								<span>{selectedPrediction ? "带着猜测去拖动验证" : "去拖动图解观察"}</span>
								<ArrowRightIcon className="size-4" aria-hidden="true" />
							</Button>
						</div>
					</section>
				)}

				{/* 步骤 2：拖动观察加速小车 + 割线逼近切线 */}
				{state.currentStep === "explore" && (
					<section
						data-testid="demo-stage-explore"
						aria-labelledby="demo-explore-heading"
						className="space-y-5"
					>
						<div className="space-y-2">
							<p className="text-xs font-medium text-[var(--text-muted)]">第 2 步 · 拖动滑块缩小时间间隔</p>
							<h2 id="demo-explore-heading" className="text-xl font-semibold text-[var(--text-primary)]">
								把 Δt 从 1.00 s 拖向 0.05 s，看割线怎样变成切线
							</h2>
							<p className="text-sm leading-relaxed text-[var(--text-secondary)]">
								直道上的小车与下方位移曲线联动：拖动滑块或点击「逼近」，观察时间间隔 Δt 缩小时，割线斜率（实时平均速度）如何稳定靠拢切线斜率 2.00 m/s。
							</p>
						</div>

						<DemoCarTrack dt={state.observedDt} />

						<div
							ref={explorerWrapRef}
							onChange={syncExplorerDt}
							onInput={syncExplorerDt}
							onClick={() => {
								queueMicrotask(syncExplorerDt);
							}}
							className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 sm:p-5"
						>
							<ExplorerWidget key={explorerResetKey} block={DEMO_EXPLORER_BLOCK} />
						</div>

						{selectedPrediction && (
							<div
								data-testid="demo-prediction-reflection"
								className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 text-sm leading-relaxed text-[var(--text-secondary)]"
							>
								<div className="text-xs font-medium text-[var(--text-primary)]">
									对照你刚才的预测：{selectedPrediction.letter}. {selectedPrediction.label}
								</div>
								<p className="mt-1">{selectedPrediction.reflection}</p>
							</div>
						)}

						<div className="space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
							<h3 className="text-sm font-semibold text-[var(--text-primary)]">一句话推导</h3>
							<ul className="space-y-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
								<li>
									<span className="font-mono text-[var(--text-primary)]">平均速度 = Δs / Δt = [(1 + Δt)² − 1] / Δt = 2 + Δt</span>
								</li>
								<li>
									当 <span className="font-mono text-[var(--text-primary)]">Δt → 0</span>，割线与切线重合，平均速度收敛到{" "}
									<span className="font-mono font-medium text-[var(--accent-primary)]">v(1) = 2.00 m/s</span>。
								</li>
								<li>
									推广到任意时刻 <span className="font-mono text-[var(--text-primary)]">t</span>：导数{" "}
									<span className="font-mono text-[var(--text-primary)]">s&apos;(t) = 2t</span> 就是该时刻的瞬时速度。
								</li>
							</ul>
						</div>

						<div className="flex flex-wrap items-center justify-between gap-3">
							<Button
								type="button"
								variant="outline"
								onClick={() => setState((prev) => setDemoStep(prev, "predict"))}
								className="min-h-11 sm:min-h-9"
							>
								<ArrowLeftIcon className="size-4" aria-hidden="true" />
								<span>回到预测</span>
							</Button>
							<Button
								type="button"
								data-testid="demo-next-to-practice"
								onClick={() => setState((prev) => setDemoStep(prev, "practice"))}
								className="min-h-11 sm:min-h-9"
							>
								<span>进入独立练习（{DEMO_PRACTICE_QUESTIONS.length} 题）</span>
								<ArrowRightIcon className="size-4" aria-hidden="true" />
							</Button>
						</div>
					</section>
				)}

				{/* 步骤 3：独立选择题与变式（逐题提交锁定 + 提示与答案分开） */}
				{state.currentStep === "practice" && (
					<section
						data-testid="demo-stage-practice"
						aria-labelledby="demo-practice-heading"
						className="space-y-5"
					>
						<div className="flex flex-wrap items-end justify-between gap-3">
							<div className="space-y-1">
								<p className="text-xs font-medium text-[var(--text-muted)]">第 3 步 · 概念与变式检验</p>
								<h2 id="demo-practice-heading" className="text-xl font-semibold text-[var(--text-primary)]">
									独立完成 {DEMO_PRACTICE_QUESTIONS.length} 道小题
								</h2>
								<p className="text-sm text-[var(--text-secondary)]">
									每题提交后立即批改并锁定。若卡住可先看提示或单独查看参考答案，但借助提示/答案的题目不会计入独立掌握。
								</p>
							</div>
							<span
								data-testid="demo-practice-progress"
								className="font-mono text-xs text-[var(--text-muted)] lh-tabular"
							>
								已提交 {summary.submittedCount} / {summary.totalQuestions}
							</span>
						</div>

						<div className="space-y-4">
							{DEMO_PRACTICE_QUESTIONS.map((question, idx) => (
								<DemoQuestionCard
									key={question.id}
									question={question}
									indexLabel={`第 ${idx + 1} 题`}
									attempt={state.attempts[question.id] ?? createEmptyAttempt()}
									testIdPrefix={`demo-q-${question.id}`}
									onSelect={(optionId) => setState((prev) => selectQuestionOption(prev, question.id, optionId))}
									onToggleHint={() => setState((prev) => toggleQuestionHint(prev, question.id))}
									onToggleAnswer={() => setState((prev) => toggleQuestionAnswer(prev, question.id))}
									onSubmit={() => setState((prev) => submitQuestion(prev, question.id))}
								/>
							))}
						</div>

						{summary.submittedCount === summary.totalQuestions && renderWrongReviewSection("demo-practice-wrong-heading")}

						<div className="flex flex-wrap items-center justify-between gap-3">
							<Button
								type="button"
								variant="outline"
								onClick={() => setState((prev) => setDemoStep(prev, "explore"))}
								className="min-h-11 sm:min-h-9"
							>
								<ArrowLeftIcon className="size-4" aria-hidden="true" />
								<span>回到拖动图解</span>
							</Button>
							<Button
								type="button"
								data-testid="demo-next-to-summary"
								onClick={() => setState((prev) => setDemoStep(prev, "summary"))}
								className="min-h-11 sm:min-h-9"
							>
								<span>查看结束摘要</span>
								<ArrowRightIcon className="size-4" aria-hidden="true" />
							</Button>
						</div>
					</section>
				)}

				{/* 步骤 4：错题复练与结束摘要 */}
				{state.currentStep === "summary" && (
					<section
						data-testid="demo-stage-summary"
						aria-labelledby="demo-summary-heading"
						className="space-y-5"
					>
						<div
							data-testid="demo-summary-verdict"
							data-mastered={summary.mastered ? "true" : "false"}
							data-status={summary.status}
							className={cn(
								"space-y-3 rounded-xl border p-5",
								summary.mastered
									? "border-[var(--semantic-mastered)]/40 bg-[var(--semantic-mastered-bg)]"
									: summary.status === "needs_review"
										? "border-destructive/40 bg-destructive/10"
										: "border-[var(--border-strong)] bg-[var(--bg-canvas)]",
							)}
						>
							<div className="flex items-start gap-3">
								{summary.mastered ? (
									<CheckCircle2Icon className="mt-0.5 size-5 shrink-0 text-[var(--semantic-mastered)]" aria-hidden="true" />
								) : summary.status === "needs_review" ? (
									<AlertCircleIcon className="mt-0.5 size-5 shrink-0 text-[var(--lh-error)]" aria-hidden="true" />
								) : (
									<InfoIcon className="mt-0.5 size-5 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
								)}
								<div className="min-w-0 flex-1 space-y-1">
									<p className="text-xs font-medium text-[var(--text-muted)]">本节完成摘要</p>
									<h2 id="demo-summary-heading" className="text-xl font-semibold text-[var(--text-primary)]">
										{summary.headline}
									</h2>
									<p className="text-sm leading-relaxed text-[var(--text-secondary)]">
										{summary.detail}
									</p>
								</div>
							</div>

							<div className="grid grid-cols-2 gap-2 pt-2 font-mono text-xs sm:grid-cols-4 lh-tabular">
								<div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5">
									<div className="font-sans text-[var(--text-muted)]">独立答对</div>
									<div className="mt-0.5 text-base font-semibold text-[var(--semantic-mastered)]">
										{summary.independentCorrectCount} / {summary.totalQuestions}
									</div>
								</div>
								<div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5">
									<div className="font-sans text-[var(--text-muted)]">借助提示</div>
									<div className="mt-0.5 text-base font-semibold text-[var(--semantic-stuck)]">
										{summary.hintAssistedCount} 题
									</div>
								</div>
								<div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5">
									<div className="font-sans text-[var(--text-muted)]">看过答案</div>
									<div className="mt-0.5 text-base font-semibold text-[var(--semantic-stuck)]">
										{summary.answerRevealedCount} 题
									</div>
								</div>
								<div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5">
									<div className="font-sans text-[var(--text-muted)]">待复练错题</div>
									<div className="mt-0.5 text-base font-semibold text-[var(--text-primary)]">
										{summary.unresolvedWrongIds.length} 题
									</div>
								</div>
							</div>
						</div>

						{renderWrongReviewSection("demo-summary-wrong-heading")}

						<div className="space-y-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 sm:p-5">
							<h3 className="text-sm font-semibold text-[var(--text-primary)]">带走三条核心要点</h3>
							<ol className="space-y-2 text-sm leading-relaxed text-[var(--text-secondary)]">
								{DEMO_TAKEAWAYS.map((point, index) => (
									<li key={point} className="flex gap-2.5">
										<span className="font-mono text-xs font-medium text-[var(--text-muted)] lh-tabular">
											0{index + 1}
										</span>
										<span>{point}</span>
									</li>
								))}
							</ol>
						</div>

						<div className="flex flex-wrap items-center justify-between gap-3">
							<div className="flex flex-wrap items-center gap-2">
								<Button
									type="button"
									data-testid="demo-restart-lesson"
									onClick={handleRestartLesson}
									className="min-h-11 sm:min-h-9"
								>
									<RotateCcwIcon className="size-4" aria-hidden="true" />
									<span>再来一次</span>
								</Button>
								<Button
									type="button"
									variant="outline"
									data-testid="demo-retry-practice"
									onClick={handleRetryPracticeOnly}
									className="min-h-11 sm:min-h-9"
								>
									<RefreshCwIcon className="size-4" aria-hidden="true" />
									<span>只重做练习题</span>
								</Button>
							</div>
							{homeHref && (
								<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
									<Link href={homeHref}>
										<ArrowLeftIcon className="size-4" aria-hidden="true" />
										<span>返回工作台</span>
									</Link>
								</Button>
							)}
						</div>
					</section>
				)}
			</main>

			<footer className="mx-auto flex w-full max-w-4xl flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] px-4 py-5 text-xs text-[var(--text-muted)] sm:px-6">
				<span>示范数据仅保存在当前浏览器本地，不会写入服务器或你的真实学习记录。</span>
				<div className="flex flex-wrap items-center gap-2">
					{renderClearLocalControl(true)}
					{homeHref && (
						<Link
							href={homeHref}
							className="inline-flex min-h-11 items-center gap-1.5 px-2 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] sm:min-h-9"
						>
							<ArrowLeftIcon className="size-3.5" aria-hidden="true" />
							<span>返回首页</span>
						</Link>
					)}
				</div>
			</footer>
		</div>
	);
}
