"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { InfoIcon, PauseIcon, PlayIcon } from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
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

	const W = 580;
	const H = 262;
	const P = { top: 28, right: 24, bottom: 42, left: 54 };
	const pw = W - P.left - P.right;
	const ph = H - P.top - P.bottom;
	const xOf = (t: number) => P.left + (t / FLUX_TIME_MAX) * pw;
	const yMax = 2.15;
	const yOf = (v: number) => P.top + ph / 2 - (v / yMax) * (ph / 2 - 6);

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
									"w-full min-w-0 whitespace-nowrap font-mono text-xs lh-tabular sm:w-auto",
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

			<div className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
				<svg
					viewBox={`0 0 ${W} ${H}`}
					className="block h-auto w-full select-none"
					role="img"
					aria-label={`电磁感应双曲线：t = ${state.timeText}，ω = ${omega} rad/s，有符号外磁通 Φ 为 ${state.fluxText}，感应电动势 E 为 ${state.emfText}`}
				>
					<line x1={P.left} y1={yOf(0)} x2={P.left + pw} y2={yOf(0)} stroke="var(--border-strong)" strokeWidth="1.2" />
					<line x1={P.left} y1={P.top} x2={P.left} y2={P.top + ph} stroke="var(--border-strong)" strokeWidth="1.2" />
					{FLUX_Y_TICKS.map((v) => (
						<g key={v}>
							{v !== 0 && (
								<line x1={P.left} y1={yOf(v)} x2={P.left + pw} y2={yOf(v)} stroke="var(--border-hairline)" strokeDasharray="3 4" />
							)}
							<text
								x={P.left - 10}
								y={yOf(v) + 4}
								textAnchor="end"
								fontSize="11.5"
								fill="var(--text-muted)"
								fontFamily="var(--font-jetbrains), ui-monospace, monospace"
								className="lh-tabular"
							>
								{v}
							</text>
						</g>
					))}
					<text
						x={P.left - 8}
						y={P.top - 10}
						textAnchor="start"
						fontSize="11.5"
						fill="var(--text-secondary)"
						fontFamily="var(--font-jetbrains), ui-monospace, monospace"
					>
						Φ (Wb) / E (V)
					</text>
					{FLUX_X_TICKS.map((t) => (
						<text
							key={t}
							x={xOf(t)}
							y={P.top + ph + 19}
							textAnchor="middle"
							fontSize="11.5"
							fill="var(--text-muted)"
							fontFamily="var(--font-jetbrains), ui-monospace, monospace"
							className="lh-tabular"
						>
							{t === 0 ? "0" : t.toFixed(2)}
						</text>
					))}
					<text
						x={P.left + pw}
						y={P.top + ph + 35}
						textAnchor="end"
						fontSize="11.5"
						fill="var(--text-secondary)"
						fontFamily="var(--font-jetbrains), ui-monospace, monospace"
					>
						t (s)
					</text>
					<path d={fluxPath} fill="none" stroke="var(--accent-primary)" strokeWidth="2.2" strokeLinecap="round" />
					<path d={emfPath} fill="none" stroke="var(--semantic-stuck)" strokeWidth="2.2" strokeDasharray="6 4" strokeLinecap="round" />
					<line x1={cx} y1={P.top} x2={cx} y2={P.top + ph} stroke="var(--text-muted)" strokeWidth="1.2" strokeDasharray="3 3" />
					<circle cx={cx} cy={yOf(state.flux)} r="5.5" fill="var(--accent-primary)" stroke="var(--bg-canvas)" strokeWidth="2" />
					<circle cx={cx} cy={yOf(state.emf)} r="5.5" fill="var(--semantic-stuck)" stroke="var(--bg-canvas)" strokeWidth="2" />
				</svg>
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
					模型约定：单匝固定闭合电阻回路（忽略自感），固定正法向 +n̂ 与右手正绕向；有符号外磁通 Φ(t) = cos(ωt) Wb，感应电动势 E(t) = −dΦ/dt = ω sin(ωt) V。方向由 dΦ/dt 相对正法向的正负直接决定，播放按真实时间推进。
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
							"w-full min-w-0 whitespace-nowrap text-xs sm:w-auto",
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
							"w-full min-w-0 whitespace-nowrap text-xs sm:w-auto",
							scaled
								? "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--semantic-mastered)]"
								: "text-[var(--text-secondary)]",
						)}
					>
						除以 √d_k
					</Button>
				</div>
			</div>

			<div className="space-y-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5">
				<div
					data-testid="attention-bars-header"
					className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2 text-xs text-[var(--text-muted)]"
				>
					<span>词元 · 真实比例 Softmax 权重</span>
					<span className="font-mono lh-tabular">{scoreColumnLabel} / 权重</span>
				</div>
				<div role="list" aria-label="各词元缩放对比分数与 Softmax 权重" className="space-y-2.5">
					{state.rows.map((row, idx) => (
						<div
							key={row.token}
							role="listitem"
							data-testid={`attention-row-${idx}`}
							aria-label={`${row.token}：${scoreColumnLabel} ${formatNum(row.activeScore, 2)}，权重 ${row.percentLabel}`}
							className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3"
						>
							<div className="flex items-baseline justify-between gap-2 sm:w-12 sm:shrink-0">
								<span className="text-sm font-medium text-[var(--text-primary)]">{row.token}</span>
								<div className="flex items-baseline gap-2 lh-tabular sm:hidden">
									<span className="font-mono text-xs text-[var(--text-muted)]">{formatNum(row.activeScore, 2)}</span>
									<span className="font-mono text-xs font-semibold text-[var(--text-primary)]">{row.percentLabel}</span>
								</div>
							</div>
							<div className="h-5 w-full min-w-0 flex-1 overflow-hidden rounded-md bg-[var(--bg-elevated)]">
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
							<div className="hidden items-baseline justify-end gap-2 lh-tabular sm:flex sm:w-32 sm:shrink-0">
								<span data-testid={`attention-score-${idx}`} className="font-mono text-xs text-[var(--text-muted)]">
									{formatNum(row.activeScore, 2)}
								</span>
								<span
									data-testid={`attention-weight-${idx}`}
									className="min-w-16 text-right font-mono text-xs font-semibold text-[var(--text-primary)]"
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
					样例说明：本图使用教学构造的合成内积（假定未缩放分数随 √d_k 成比例放大），并非真实模型观测。因本例按 √d_k 构造内积，除以 √d_k 后缩放因子恰好抵消，故缩放模式下拖动 d_k 权重保持不变。有限分数下权重严格位于 (0, 1)、熵严格大于 0（上限 ln 4 ≈ 1.39 nat）；仅凭单个权重无法直接断定训练会出现“梯度消失”或“平滑可训”。
				</span>
			</p>

			{block.caption && <ExplorerCaption text={block.caption} />}
		</div>
	);
}
