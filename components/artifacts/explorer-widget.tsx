"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { InfoIcon, PauseIcon, PlayIcon } from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { AttentionVarianceExperiment } from "@/components/artifacts/attention-variance-experiment";
import { BinarySearchExplorer } from "@/components/artifacts/binary-search-explorer";
import { OhmsLawExplorer } from "@/components/artifacts/ohms-law-explorer";
import { QuadraticParabolaExplorer } from "@/components/artifacts/quadratic-parabola-explorer";
import { SecantTangentExplorer } from "@/components/artifacts/secant-tangent-explorer";
import { MetricCell, formatNum, prefersReducedMotion } from "@/components/artifacts/explorer-primitives";
import {
	ATTN_DK_MAX,
	ATTN_DK_MIN,
	ATTN_DK_PRESETS,
	ATTN_DK_STEP,
	FLUX_OMEGA_OPTIONS,
	FLUX_TIME_MAX,
	FLUX_TIME_MIN,
	FLUX_TIME_STEP,
	advanceFluxTime,
	computeAttentionWeightsState,
	computeFluxInductionState,
	normalizeAttentionDk,
	normalizeFluxTime,
	type FluxOmega,
} from "@/components/artifacts/flux-attention-math";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

function ExplorerCaption({ text }: { text: string }) {
	if (!text.includes("$")) {
		return <p className="text-[13.5px] leading-6 text-[var(--text-secondary)]">{text}</p>;
	}
	return (
		<div className="text-[13.5px] leading-6 text-[var(--text-secondary)] [&_p]:m-0">
			<HostMarkdown text={text} />
		</div>
	);
}

/**
 * Dispatcher for all interactive study_ui explorer presets.
 * Pure inline SVG + semantic CSS custom properties so every chart adapts
 * crisply across Light & Dark themes with zero external chart dependencies.
 */
export function ExplorerWidget({ block }: { block: StudyUiBlock }) {
	switch (block.preset) {
		case "ohms-law":
			return <OhmsLawExplorer block={block} captionRenderer={ExplorerCaption} />;
		case "binary-search":
			return <BinarySearchExplorer block={block} />;
		case "flux-induction":
			return <FluxInductionExplorer block={block} />;
		case "attention-weights":
			return <AttentionWeightsExplorer block={block} />;
		case "quadratic-parabola":
			return <QuadraticParabolaExplorer block={block} captionRenderer={ExplorerCaption} />;
		default:
			return <SecantTangentExplorer block={block} captionRenderer={ExplorerCaption} />;
	}
}

/* ── 2. Flux & Electromagnetic Induction (Faraday / Lenz, single-turn fixed loop) ─ */

// 移动端保持 44px 触控高度，桌面端收敛为 36px。
const EXPLORER_TOUCH = "min-h-11 sm:min-h-9";
const FLUX_X_TICKS = [0, 1.57, 3.14, 4.71, 6.28] as const;
const FLUX_Y_TICKS = [-2, -1, 0, 1, 2] as const;

function FluxInductionExplorer({ block }: { block: StudyUiBlock }) {
	const sliderId = useId();
	const initial = normalizeFluxTime(block.initial);

	const [time, setTime] = useState(initial);
	const [omega, setOmega] = useState<FluxOmega>(1);
	const [playing, setPlaying] = useState(false);
	const [reducedMotionHint, setReducedMotionHint] = useState(false);
	const rafRef = useRef<number | null>(null);
	const lastTsRef = useRef<number | null>(null);

	useEffect(() => {
		setTime(initial);
		setPlaying(false);
	}, [initial]);

	useEffect(() => {
		if (!playing) {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
			lastTsRef.current = null;
			return;
		}
		// 尊重系统减少动态效果设置：不启动连续动画，提示用户用滑块手动观察。
		if (prefersReducedMotion()) {
			setReducedMotionHint(true);
			setPlaying(false);
			return;
		}
		const tick = (ts: number) => {
			if (lastTsRef.current === null) lastTsRef.current = ts;
			const elapsedSec = (ts - lastTsRef.current) / 1000;
			lastTsRef.current = ts;
			// 按真实时间推进 t，ω 只在 cos(ωt) 与 ω sin(ωt) 中作用一次。
			setTime((prev) => advanceFluxTime(prev, elapsedSec));
			rafRef.current = requestAnimationFrame(tick);
		};
		rafRef.current = requestAnimationFrame(tick);
		return () => {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
			lastTsRef.current = null;
		};
	}, [playing]);

	const W = 480;
	const H = 200;
	// 仅保留曲线与端点圆环的内边距；坐标轴刻度改为 HTML 12px 文本，避免窄屏等比缩至 5px 以下。
	const P = { top: 14, right: 10, bottom: 14, left: 10 };
	const pw = W - P.left - P.right;
	const ph = H - P.top - P.bottom;
	const xOf = (t: number) => P.left + (t / FLUX_TIME_MAX) * pw;
	const yMax = 2;
	const yOf = (v: number) => P.top + ph / 2 - (v / yMax) * (ph / 2);

	const fluxPath = useMemo(() => {
		const pts: string[] = [];
		for (let i = 0; i <= 160; i++) {
			const t = (FLUX_TIME_MAX * i) / 160;
			pts.push(`${i === 0 ? "M" : "L"}${xOf(t).toFixed(1)},${yOf(Math.cos(omega * t)).toFixed(1)}`);
		}
		return pts.join(" ");
	}, [omega]);

	const emfPath = useMemo(() => {
		const pts: string[] = [];
		for (let i = 0; i <= 160; i++) {
			const t = (FLUX_TIME_MAX * i) / 160;
			pts.push(`${i === 0 ? "M" : "L"}${xOf(t).toFixed(1)},${yOf(omega * Math.sin(omega * t)).toFixed(1)}`);
		}
		return pts.join(" ");
	}, [omega]);

	const state = computeFluxInductionState(time, omega);
	const cx = xOf(state.time);

	return (
		<div data-testid="explorer-widget" data-preset="flux-induction" className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
				<div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-[var(--text-secondary)]">
					<span className="inline-flex items-center gap-2">
						<span className="h-0.5 w-4 rounded-full bg-[var(--accent-primary)]" aria-hidden="true" />
						<span className="font-mono text-xs lh-tabular">外磁通 Φ(t) = cos(ωt) (Wb)</span>
					</span>
					<span className="inline-flex items-center gap-2">
						<span className="h-0.5 w-4 rounded-full bg-[var(--semantic-stuck)]" aria-hidden="true" />
						<span className="font-mono text-xs lh-tabular">电动势 E(t) = −dΦ/dt (V)</span>
					</span>
				</div>
				<div
					role="group"
					aria-label="选择角频率 ω"
					className="grid w-full grid-cols-2 gap-1.5 sm:inline-flex sm:w-auto sm:items-center"
				>
					{FLUX_OMEGA_OPTIONS.map((w) => {
						const active = omega === w;
						return (
							<Button
								key={w}
								type="button"
								variant="outline"
								size="sm"
								aria-pressed={active}
								data-testid={`flux-omega-${w}`}
								onClick={() => setOmega(w)}
								className={cn(
									EXPLORER_TOUCH,
									"w-full min-w-0 whitespace-nowrap px-1.5 font-mono text-xs lh-tabular sm:w-auto sm:px-3",
									active
										? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]"
										: "text-[var(--text-secondary)]",
								)}
							>
								ω = {w} rad/s
							</Button>
						);
					})}
				</div>
			</div>

			{/* 按图表容器自身宽度（@sm = 384px）控制刻度密度，且用 HTML 12px 文本避免 320px 手机端缩放后字号过小或叠字裁切。 */}
			<div
				data-testid="flux-chart-card"
				className="@container overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 @sm:p-3.5"
			>
				<div
					data-testid="flux-axis-header"
					className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 font-mono text-xs text-[var(--text-secondary)]"
				>
					<span>Φ (Wb) / E (V)</span>
					<span>t (s)</span>
				</div>
				<div className="grid grid-cols-[1.75rem_minmax(0,1fr)] items-stretch gap-x-1.5">
					<div
						data-testid="flux-y-ticks"
						aria-hidden="true"
						className="relative select-none font-mono text-xs leading-none text-[var(--text-muted)] lh-tabular"
					>
						{FLUX_Y_TICKS.map((v) => {
							const topPct = (yOf(v) / H) * 100;
							// 窄容器绘图高度较矮，隐藏 ±1 仅留 2 / 0 / -2 避免纵向贴字；宽容器展示全部 5 个刻度。
							const hideOnNarrow = Math.abs(v) === 1;
							return (
								<span
									key={v}
									style={{ top: `${topPct}%` }}
									className={cn(
										"absolute right-0 -translate-y-1/2 whitespace-nowrap",
										hideOnNarrow && "hidden @sm:inline",
									)}
								>
									{v}
								</span>
							);
						})}
					</div>
					<svg
						data-testid="flux-chart-svg"
						viewBox={`0 0 ${W} ${H}`}
						className="block h-auto w-full select-none"
						role="img"
						aria-label={`外磁通量与感应电动势随时间变化：t = ${state.timeText}，ω = ${omega} rad/s，有符号外磁通 Φ 为 ${state.fluxText}，感应电动势 E 为 ${state.emfText}`}
					>
						<line x1={P.left} y1={yOf(0)} x2={P.left + pw} y2={yOf(0)} stroke="var(--border-strong)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
						<line x1={P.left} y1={P.top} x2={P.left} y2={P.top + ph} stroke="var(--border-strong)" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
						{FLUX_Y_TICKS.map((v) =>
							v === 0 ? null : (
								<line
									key={v}
									x1={P.left}
									y1={yOf(v)}
									x2={P.left + pw}
									y2={yOf(v)}
									stroke="var(--border-hairline)"
									strokeDasharray="3 4"
									vectorEffect="non-scaling-stroke"
								/>
							),
						)}
						{FLUX_X_TICKS.map((t) => (
							<line
								key={`xtick-${t}`}
								x1={xOf(t)}
								y1={P.top + ph - 4}
								x2={xOf(t)}
								y2={P.top + ph}
								stroke="var(--border-strong)"
								strokeWidth="1"
								vectorEffect="non-scaling-stroke"
							/>
						))}
						<path d={fluxPath} fill="none" stroke="var(--accent-primary)" strokeWidth="2.2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
						<path d={emfPath} fill="none" stroke="var(--semantic-stuck)" strokeWidth="2.2" strokeDasharray="6 4" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
						<line x1={cx} y1={P.top} x2={cx} y2={P.top + ph} stroke="var(--text-muted)" strokeWidth="1.2" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
						<circle cx={cx} cy={yOf(state.flux)} r="5" fill="var(--accent-primary)" stroke="var(--bg-canvas)" strokeWidth="1.8" />
						<circle cx={cx} cy={yOf(state.emf)} r="5" fill="var(--semantic-stuck)" stroke="var(--bg-canvas)" strokeWidth="1.8" />
					</svg>
					<div
						data-testid="flux-x-ticks"
						aria-hidden="true"
						className="relative col-start-2 mt-1.5 h-4 select-none font-mono text-xs leading-none text-[var(--text-muted)] lh-tabular"
					>
						{FLUX_X_TICKS.map((t) => {
							const leftPct = (xOf(t) / W) * 100;
							const isFirst = t === 0;
							const isLast = t === FLUX_TIME_MAX;
							// 窄容器仅留 0 / 3.14 / 6.28，首尾贴边防止 320px 手机端横向叠字或裁切。
							const hideOnNarrow = !isFirst && !isLast && t !== 3.14;
							return (
								<span
									key={t}
									style={isFirst || isLast ? undefined : { left: `${leftPct}%` }}
									className={cn(
										"absolute top-0 whitespace-nowrap",
										isFirst && "left-0",
										isLast && "right-0",
										!isFirst && !isLast && "-translate-x-1/2",
										hideOnNarrow && "hidden @sm:inline",
									)}
								>
									{isFirst ? "0" : t.toFixed(2)}
								</span>
							);
						})}
					</div>
				</div>
			</div>

			<div className="space-y-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
				<div className="flex flex-wrap items-center gap-3">
					<label htmlFor={sliderId} className="shrink-0 font-mono text-xs font-medium text-[var(--text-primary)] lh-tabular">
						{block.paramLabel ?? "时间 t"}
					</label>
					<input
						id={sliderId}
						type="range"
						data-testid="explorer-slider"
						min={FLUX_TIME_MIN}
						max={FLUX_TIME_MAX}
						step={FLUX_TIME_STEP}
						value={state.time}
						aria-label={`调节时间 t，范围 ${FLUX_TIME_MIN} 到 ${FLUX_TIME_MAX} 秒`}
						aria-valuetext={state.timeText}
						onChange={(e) => {
							setPlaying(false);
							setTime(normalizeFluxTime(Number(e.target.value)));
						}}
						className="lh-slider min-h-11 min-w-36 flex-1 sm:min-h-6"
					/>
					<span
						data-testid="flux-time-value"
						className="min-w-20 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-center font-mono text-xs font-medium text-[var(--text-primary)] lh-tabular"
					>
						t = {state.timeText}
					</span>
					<Button
						type="button"
						variant="secondary"
						size="sm"
						data-testid="flux-play-toggle"
						aria-pressed={playing}
						aria-label={playing ? "暂停按真实时间播放" : "按真实时间播放"}
						onClick={() => {
							if (playing) {
								setPlaying(false);
								return;
							}
							if (prefersReducedMotion()) {
								setReducedMotionHint(true);
								return;
							}
							setReducedMotionHint(false);
							setPlaying(true);
						}}
						className={cn(EXPLORER_TOUCH, "text-xs")}
					>
						{playing ? <PauseIcon className="size-3.5" aria-hidden="true" /> : <PlayIcon className="size-3.5" aria-hidden="true" />}
						{playing ? "暂停" : "播放"}
					</Button>
				</div>
				{reducedMotionHint && (
					<p role="status" data-testid="flux-reduced-motion-hint" className="text-xs leading-5 text-[var(--text-muted)]">
						已检测到系统偏好减少动态效果，自动播放已停用，请拖动时间滑块逐步观察。
					</p>
				)}
			</div>

			<div
				role="status"
				aria-live="polite"
				data-testid="flux-direction-banner"
				className={cn(
					"space-y-1 rounded-md border-l-2 px-3.5 py-2.5 text-sm leading-6",
					state.bannerTone === "stuck" && "border-l-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)] text-[var(--text-primary)]",
					state.bannerTone === "mastered" && "border-l-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--text-primary)]",
					state.bannerTone === "accent" && "border-l-[var(--accent-primary)] bg-[var(--bg-canvas)] text-[var(--text-primary)]",
				)}
			>
				<div className="font-medium">
					方向判定（相对正法向 +n̂）：{state.emfDirectionText}
				</div>
				<p className="text-xs leading-5 text-[var(--text-secondary)]">{state.directionSummary}</p>
			</div>

			<div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-3">
				<MetricCell label="有符号外磁通 Φ(t)" value={state.fluxText} tone="accent" testId="flux-phi-readout" />
				<MetricCell label="磁通变化率 dΦ/dt" value={state.dFluxText} testId="flux-dphi-readout" />
				<MetricCell label="感应电动势 E = −dΦ/dt" value={state.emfText} tone="stuck" testId="flux-emf-readout" />
			</div>

			<p
				data-testid="flux-model-note"
				className="flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs leading-5 text-[var(--text-secondary)]"
			>
				<InfoIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
				<span>
					条件：单匝固定闭合电阻回路（忽略自感），外磁场均匀且垂直回路平面；以固定正法向 +n̂ 与右手定则定正负，E = ω sin(ωt) V，按真实时间播放。
				</span>
			</p>

			{block.caption && <ExplorerCaption text={block.caption} />}
		</div>
	);
}

/* ── 3. Transformer Scaled Dot-Product Attention (Why ÷ √d_k) ──────────────── */

function AttentionWeightsExplorer({ block }: { block: StudyUiBlock }) {
	const sliderId = useId();
	const initialDk = normalizeAttentionDk(block.initial);
	const [dk, setDk] = useState<number>(initialDk);
	const [scaled, setScaled] = useState(true);

	useEffect(() => {
		setDk(initialDk);
	}, [initialDk]);

	const state = computeAttentionWeightsState(dk, scaled);
	const scoreColumnLabel = scaled ? "缩放分数 s/√d_k" : "未缩放分数 s = q·k";

	return (
		<div data-testid="explorer-widget" data-preset="attention-weights" className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span data-testid="attention-mode-summary" className="text-xs font-medium text-[var(--text-secondary)]">
					缩放对比：{scaled ? "已除以 √d_k（s / √d_k）" : "未缩放（s = q·k）"} ·{" "}
					<span className="font-mono text-[var(--text-primary)] lh-tabular">√d_k = {formatNum(state.sqrtDk, 2)}</span>
				</span>
				<div
					role="group"
					aria-label="切换是否除以根号 d_k"
					className="grid w-full grid-cols-2 gap-1.5 sm:inline-flex sm:w-auto sm:items-center"
				>
					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-pressed={!scaled}
						data-testid="attention-mode-unscaled"
						onClick={() => setScaled(false)}
						className={cn(
							EXPLORER_TOUCH,
							"w-full min-w-0 whitespace-nowrap px-2 text-xs sm:w-auto sm:px-3",
							!scaled
								? "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)] text-[var(--semantic-stuck)]"
								: "text-[var(--text-secondary)]",
						)}
					>
						不缩放（q·k）
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						aria-pressed={scaled}
						data-testid="attention-mode-scaled"
						onClick={() => setScaled(true)}
						className={cn(
							EXPLORER_TOUCH,
							"w-full min-w-0 whitespace-nowrap px-2 text-xs sm:w-auto sm:px-3",
							scaled
								? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--semantic-mastered)]"
								: "text-[var(--text-secondary)]",
						)}
					>
						除以 √d_k
					</Button>
				</div>
			</div>

			{/* 按容器宽度（@sm = 384px）自适应，而不依赖视窗宽度：窄容器下词元/分数/权重与满宽轨道分行，宽容器保持紧凑单行；避免 flex-col 下 flex-1 压扁轨道高度。 */}
			<div
				data-testid="attention-bars-card"
				className="@container space-y-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5"
			>
				<div
					data-testid="attention-bars-header"
					className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2 text-xs text-[var(--text-muted)]"
				>
					<span>词元 · 真实比例 Softmax 权重</span>
					<span className="font-mono lh-tabular">{scoreColumnLabel} / 权重</span>
				</div>
				<div role="list" aria-label="各词元缩放对比分数与 Softmax 权重" className="space-y-3 @sm:space-y-2.5">
					{state.rows.map((row, idx) => (
						<div
							key={row.token}
							role="listitem"
							data-testid={`attention-row-${idx}`}
							aria-label={`${row.token}：${scoreColumnLabel} ${formatNum(row.activeScore, 2)}，权重 ${row.percentLabel}`}
							className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 @sm:grid-cols-[3rem_minmax(0,1fr)_8rem] @sm:gap-x-3 @sm:gap-y-0"
						>
							<span className="col-start-1 row-start-1 text-sm font-medium text-[var(--text-primary)]">{row.token}</span>
							<div
								data-testid={`attention-track-${idx}`}
								className="col-start-1 col-end-3 row-start-2 h-5 w-full min-w-0 overflow-hidden rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] @sm:col-start-2 @sm:col-end-3 @sm:row-start-1"
							>
								<div
									data-testid={`attention-bar-${idx}`}
									data-weight-pct={row.barWidthPct.toFixed(6)}
									className={cn(
										"h-full transition-[width,background-color] duration-200 motion-reduce:transition-none",
										row.isPeak
											? state.isHighlyConcentrated ? "bg-[var(--semantic-stuck)]" : "bg-[var(--accent-primary)]"
											: "bg-[var(--text-muted)]/45",
									)}
									style={{ width: `${row.barWidthPct}%` }}
								/>
							</div>
							<div className="col-start-2 row-start-1 flex min-w-0 flex-wrap items-baseline justify-end gap-x-2 gap-y-0.5 lh-tabular @sm:col-start-3 @sm:flex-nowrap">
								<span data-testid={`attention-score-${idx}`} className="font-mono text-xs text-[var(--text-muted)]">
									{formatNum(row.activeScore, 2)}
								</span>
								<span
									data-testid={`attention-weight-${idx}`}
									className="text-right font-mono text-xs font-semibold text-[var(--text-primary)] @sm:min-w-16"
								>
									{row.percentLabel}
								</span>
							</div>
						</div>
					))}
				</div>
			</div>

			<div className="flex flex-col gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
				<div className="flex flex-wrap items-center gap-3">
					<label htmlFor={sliderId} className="shrink-0 font-mono text-xs font-medium text-[var(--text-primary)] lh-tabular">
						{block.paramLabel ?? "向量维度 d_k"}
					</label>
					<input
						id={sliderId}
						type="range"
						data-testid="explorer-slider"
						min={ATTN_DK_MIN}
						max={ATTN_DK_MAX}
						step={ATTN_DK_STEP}
						value={dk}
						aria-label={`调节向量维度 d_k，范围 ${ATTN_DK_MIN} 到 ${ATTN_DK_MAX}`}
						aria-valuetext={`d_k = ${dk}，根号 d_k 约 ${formatNum(state.sqrtDk, 2)}`}
						onChange={(e) => setDk(normalizeAttentionDk(Number(e.target.value)))}
						className="lh-slider min-h-11 min-w-36 flex-1 sm:min-h-6"
					/>
					<span
						data-testid="attention-dk-value"
						className="min-w-20 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-center font-mono text-xs font-medium text-[var(--text-primary)] lh-tabular"
					>
						d_k = {dk}
					</span>
				</div>
				<div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center" role="group" aria-label="选择常见向量维度 d_k">
					<span className="text-xs text-[var(--text-muted)]">常见维度</span>
					<div
						data-testid="attention-dk-presets"
						className="grid w-full grid-cols-3 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center"
					>
						{ATTN_DK_PRESETS.map((val) => {
							const active = dk === val;
							return (
								<Button
									key={val}
									type="button"
									variant="outline"
									size="sm"
									aria-pressed={active}
									aria-label={`设置向量维度 d_k 为 ${val}`}
									data-testid={`attention-dk-${val}`}
									onClick={() => setDk(val)}
									className={cn(
										EXPLORER_TOUCH,
										"w-full min-w-0 whitespace-nowrap font-mono text-xs lh-tabular sm:w-auto sm:min-w-14",
										active
											? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 text-[var(--accent-primary)]"
											: "text-[var(--text-secondary)]",
									)}
								>
									{val}
								</Button>
							);
						})}
					</div>
				</div>
			</div>

			<div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-3">
				<MetricCell
					label="最大权重"
					value={state.maxWeightLabel}
					tone={state.isHighlyConcentrated ? "stuck" : "accent"}
					testId="attention-max-weight"
				/>
				<MetricCell label="分布熵 H (nat)" value={state.entropyLabel} testId="attention-entropy" />
				<MetricCell
					label="分布集中度"
					value={state.concentrationLabel}
					tone={state.concentrationTone}
					highlight={!state.isHighlyConcentrated}
					testId="attention-concentration"
				/>
			</div>

			<p
				data-testid="attention-model-note"
				className="flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs leading-5 text-[var(--text-secondary)]"
			>
				<InfoIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
				<span>
					演示数据，并非真实模型观测：分数按 √d_k 构造，除以 √d_k 抵消，故缩放模式下拖动 d_k 权重保持不变。有限分数下权重恒在 (0, 1)、熵 &gt; 0（上限 ln 4 ≈ 1.39 nat）；单看权重不能断定梯度消失或是否好训。
				</span>
			</p>

			{block.caption && <ExplorerCaption text={block.caption} />}

			{/* 另一个独立小实验：默认收起，不改变上方四词元图的任何操作。 */}
			<AttentionVarianceExperiment />
		</div>
	);
}
