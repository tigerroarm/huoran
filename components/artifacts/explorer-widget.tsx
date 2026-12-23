"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { cn } from "@/lib/utils";

const SVG_W = 560;
const SVG_H = 264;
const PAD = { top: 24, right: 26, bottom: 38, left: 48 };
const PLOT_W = SVG_W - PAD.left - PAD.right;
const PLOT_H = SVG_H - PAD.top - PAD.bottom;

const T_MIN = 0;
const T_MAX = 2.75;
const S_MIN = 0;
const S_MAX = 7.6;
const T0 = 1.0;

/** s(t) = t² — clean, immediately verifiable displacement curve. */
function displacement(t: number): number {
	return t * t;
}

/** Exact derivative s'(t) = 2t. */
function derivative(t: number): number {
	return 2 * t;
}

function mapX(t: number): number {
	return PAD.left + ((t - T_MIN) / (T_MAX - T_MIN)) * PLOT_W;
}

function mapY(s: number): number {
	return PAD.top + PLOT_H - ((s - S_MIN) / (S_MAX - S_MIN)) * PLOT_H;
}

function roundToStep(value: number, step: number, min: number, max: number): number {
	const safeStep = step > 0 ? step : 0.05;
	const clamped = Math.min(max, Math.max(min, value));
	const snapped = Math.round((clamped - min) / safeStep) * safeStep + min;
	return Number(Math.min(max, Math.max(min, snapped)).toFixed(4));
}

function formatNum(value: number, digits = 2): string {
	return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

function prefersReducedMotion(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const DEFAULT_PRESETS = [1.0, 0.5, 0.2, 0.05] as const;

/**
 * Interactive secant-to-tangent explorer widget (Brilliant.org / 3Blue1Brown style).
 * Pure inline SVG + M1 semantic CSS custom properties so it renders crisply in both
 * Alabaster Light and Leica Matte Obsidian Dark with zero hardcoded theme hexes.
 */
export function ExplorerWidget({ block }: { block: StudyUiBlock }) {
	const sliderId = useId();
	const min = typeof block.min === "number" && Number.isFinite(block.min) ? block.min : 0.05;
	const max = typeof block.max === "number" && Number.isFinite(block.max) && block.max > min ? block.max : 1.5;
	const step = typeof block.step === "number" && Number.isFinite(block.step) && block.step > 0 ? block.step : 0.05;
	const initial = typeof block.initial === "number" && Number.isFinite(block.initial)
		? roundToStep(block.initial, step, min, max)
		: roundToStep(0.6, step, min, max);
	const paramLabel = block.paramLabel ?? "拖动 Δt → 0.05";

	const [dt, setDt] = useState<number>(initial);
	const [playing, setPlaying] = useState(false);
	const rafRef = useRef<number | null>(null);
	const lastTsRef = useRef<number | null>(null);

	useEffect(() => {
		setDt(initial);
		setPlaying(false);
	}, [initial]);

	useEffect(() => {
		if (!playing) {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
			lastTsRef.current = null;
			return;
		}
		if (prefersReducedMotion()) {
			setDt(min);
			setPlaying(false);
			return;
		}
		const tick = (ts: number) => {
			if (lastTsRef.current === null) lastTsRef.current = ts;
			const elapsed = Math.min(0.06, (ts - lastTsRef.current) / 1000);
			lastTsRef.current = ts;
			const speed = (max - min) * 0.34;
			let finished = false;
			setDt((prev) => {
				const next = prev - speed * elapsed;
				if (next <= min + 0.0005) {
					finished = true;
					return min;
				}
				return Number(next.toFixed(3));
			});
			if (finished) {
				setPlaying(false);
				rafRef.current = null;
				lastTsRef.current = null;
				return;
			}
			rafRef.current = requestAnimationFrame(tick);
		};
		rafRef.current = requestAnimationFrame(tick);
		return () => {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
			lastTsRef.current = null;
		};
	}, [playing, min, max]);

	const curvePath = useMemo(() => {
		const pts: string[] = [];
		const samples = 96;
		for (let i = 0; i <= samples; i++) {
			const t = T_MIN + ((T_MAX - T_MIN) * i) / samples;
			const s = displacement(t);
			pts.push(`${i === 0 ? "M" : "L"}${mapX(t).toFixed(2)},${mapY(s).toFixed(2)}`);
		}
		return pts.join(" ");
	}, []);

	const t1 = T0 + dt;
	const s0 = displacement(T0);
	const s1 = displacement(t1);
	const ds = s1 - s0;
	const secantSlope = ds / dt;
	const tangentSlope = derivative(T0);
	const error = Math.abs(secantSlope - tangentSlope);
	const converged = error <= 0.1 + 1e-6;

	const px = mapX(T0);
	const py = mapY(s0);
	const qx = mapX(t1);
	const qy = mapY(s1);
	const cornerX = qx;
	const cornerY = py;

	const buildLineSegment = (slope: number, extendLeft: number, extendRight: number) => {
		const ta = Math.max(T_MIN, T0 - extendLeft);
		const tb = Math.min(T_MAX, T0 + extendRight);
		const sa = s0 + slope * (ta - T0);
		const sb = s0 + slope * (tb - T0);
		return { x1: mapX(ta), y1: mapY(sa), x2: mapX(tb), y2: mapY(sb) };
	};

	const tangentSeg = buildLineSegment(tangentSlope, 0.72, 1.55);
	const secantSeg = buildLineSegment(secantSlope, 0.55, Math.min(1.65, dt + 0.58));

	const presetValues = useMemo(() => {
		const filtered = DEFAULT_PRESETS.filter((v) => v >= min - 1e-6 && v <= max + 1e-6);
		return filtered.length > 0 ? filtered : [max, roundToStep((min + max) / 2, step, min, max), min];
	}, [min, max, step]);

	const handleTogglePlay = () => {
		if (playing) {
			setPlaying(false);
			return;
		}
		if (dt <= min + 0.005) {
			setDt(max);
		}
		setPlaying(true);
	};

	const handleReset = () => {
		setPlaying(false);
		setDt(initial);
	};

	const yTicks = [0, 2, 4, 6];
	const xTicks = [0, 0.5, 1.0, 1.5, 2.0, 2.5];
	const showTriangle = dt >= 0.14;
	const showDtLabel = dt > 0.3;
	const showDsLabel = dt >= 0.24;
	const flipDsLeft = t1 >= 2.15;
	const displayCaption = useMemo(() => {
		if (!block.caption) return null;
		if (!converged) return block.caption;
		return block.caption
			.replace("随着时间间隔 Δt 不断缩小，赤陶橙割线逐渐与钴蓝切线重合", "当前 Δt 已足够小，割线已变为绿色并与钴蓝切线近乎重合")
			.replace("赤陶橙割线", "绿色割线");
	}, [block.caption, converged]);

	return (
		<div
			data-testid="explorer-widget"
			data-preset={block.preset ?? "secant-tangent"}
			className="space-y-3"
		>
			{/* Legend row */}
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[var(--text-secondary)]">
					<span className="inline-flex items-center gap-1.5">
						<span className="h-[2px] w-3.5 rounded-full bg-[var(--accent-primary)]" aria-hidden="true" />
						<span className="font-mono text-[11px] lh-tabular">切线 · v(1) = {formatNum(tangentSlope)}</span>
					</span>
					<span className="inline-flex items-center gap-1.5">
						<span
							className={cn(
								"h-[2px] w-3.5 rounded-full transition-colors",
								converged ? "bg-[var(--semantic-mastered)]" : "bg-[var(--semantic-stuck)]",
							)}
							aria-hidden="true"
						/>
						<span className="font-mono text-[11px] lh-tabular">割线 · Δs/Δt = {formatNum(secantSlope)}</span>
					</span>
				</div>
				<span className="font-mono text-[11px] text-[var(--text-muted)] lh-tabular">
					s(t) = t², t₀ = 1.00
				</span>
			</div>

			{/* Pure SVG coordinate plot */}
			<div className="overflow-hidden rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
				<svg
					viewBox={`0 0 ${SVG_W} ${SVG_H}`}
					className="block h-auto w-full select-none"
					role="img"
					aria-label={`割线逼近切线交互图解：当前 Δt 为 ${formatNum(dt)}，割线斜率为 ${formatNum(secantSlope)}，切线斜率为 ${formatNum(tangentSlope)}`}
				>
					<defs>
						<clipPath id={`${sliderId}-clip`}>
							<rect x={PAD.left} y={PAD.top - 8} width={PLOT_W} height={PLOT_H + 8} />
						</clipPath>
					</defs>

					{/* Subtle dashed coordinate grid */}
					<g stroke="var(--border-hairline)" strokeWidth="1">
						{yTicks.map((y) => (
							<line
								key={`gy-${y}`}
								x1={PAD.left}
								y1={mapY(y)}
								x2={PAD.left + PLOT_W}
								y2={mapY(y)}
								strokeDasharray={y === 0 ? undefined : "3 4"}
							/>
						))}
						{xTicks.map((x) => (
							<line
								key={`gx-${x}`}
								x1={mapX(x)}
								y1={PAD.top}
								x2={mapX(x)}
								y2={PAD.top + PLOT_H}
								strokeDasharray={x === 0 ? undefined : "3 4"}
							/>
						))}
					</g>

					{/* Main axes */}
					<g stroke="var(--border-strong)" strokeWidth="1.2">
						<line x1={PAD.left} y1={PAD.top + PLOT_H} x2={PAD.left + PLOT_W} y2={PAD.top + PLOT_H} />
						<line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={PAD.top + PLOT_H} />
					</g>

					{/* Axis tick labels */}
					<g fill="var(--text-muted)" fontSize="10" fontFamily="var(--font-jetbrains), ui-monospace, monospace" className="lh-tabular">
						{yTicks.map((y) => (
							<text key={`ly-${y}`} x={PAD.left - 8} y={mapY(y) + 3.5} textAnchor="end">
								{y}
							</text>
						))}
						{xTicks.map((x) => (
							<text key={`lx-${x}`} x={mapX(x)} y={PAD.top + PLOT_H + 16} textAnchor="middle">
								{x === 0 ? "0" : x.toFixed(1)}
							</text>
						))}
						<text x={PAD.left + PLOT_W} y={PAD.top + PLOT_H + 31} textAnchor="end" fill="var(--text-secondary)" fontSize="10.5">
							t (s)
						</text>
						<text x={PAD.left - 6} y={PAD.top - 9} textAnchor="start" fill="var(--text-secondary)" fontSize="10.5">
							s(t)
						</text>
					</g>

					{/* Clipped plot geometry */}
					<g clipPath={`url(#${sliderId}-clip)`}>
						{/* Projection guides to t-axis */}
						<line
							x1={px}
							y1={py}
							x2={px}
							y2={PAD.top + PLOT_H}
							stroke="var(--accent-primary)"
							strokeOpacity="0.32"
							strokeWidth="1"
							strokeDasharray="3 3"
						/>
						{dt > 0.08 && (
							<line
								x1={qx}
								y1={qy}
								x2={qx}
								y2={PAD.top + PLOT_H}
								stroke="var(--semantic-stuck)"
								strokeOpacity="0.35"
								strokeWidth="1"
								strokeDasharray="3 3"
							/>
						)}

						{/* Rise / run triangle */}
						{showTriangle && (
							<g>
								<polygon
									points={`${px},${py} ${cornerX},${cornerY} ${qx},${qy}`}
									fill="var(--semantic-stuck)"
									fillOpacity="0.09"
								/>
								<line
									x1={px}
									y1={py}
									x2={cornerX}
									y2={cornerY}
									stroke="var(--text-secondary)"
									strokeWidth="1.25"
									strokeDasharray="3 2.5"
								/>
								<line
									x1={cornerX}
									y1={cornerY}
									x2={qx}
									y2={qy}
									stroke="var(--semantic-stuck)"
									strokeWidth="1.35"
									strokeDasharray="3 2.5"
								/>
							</g>
						)}

						{/* Displacement curve s(t) = t² */}
						<path
							d={curvePath}
							fill="none"
							stroke="var(--text-primary)"
							strokeWidth="2"
							strokeLinecap="round"
							strokeOpacity="0.88"
						/>

						{/* Tangent line (cobalt) */}
						<line
							x1={tangentSeg.x1}
							y1={tangentSeg.y1}
							x2={tangentSeg.x2}
							y2={tangentSeg.y2}
							stroke="var(--accent-primary)"
							strokeWidth="2"
							strokeLinecap="round"
						/>

						{/* Secant line (terracotta / amber) */}
						<line
							x1={secantSeg.x1}
							y1={secantSeg.y1}
							x2={secantSeg.x2}
							y2={secantSeg.y2}
							stroke={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"}
							strokeWidth={converged ? "2.1" : "1.9"}
							strokeDasharray={dt > 0.16 ? "6 4" : undefined}
							strokeLinecap="round"
						/>

						{/* Moving point Q */}
						<circle
							cx={qx}
							cy={qy}
							r="5.5"
							fill={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"}
							stroke="var(--bg-canvas)"
							strokeWidth="2"
						/>

						{/* Anchor point P */}
						<circle
							cx={px}
							cy={py}
							r="5.5"
							fill="var(--accent-primary)"
							stroke="var(--bg-canvas)"
							strokeWidth="2"
						/>

					</g>

					{/* Δt / Δs callouts (outside clipPath so labels never clip at plot edges) */}
					{(showDtLabel || showDsLabel) && (
						<g
							fontFamily="var(--font-jetbrains), ui-monospace, monospace"
							fontSize="10"
							className="lh-tabular"
							style={{ paintOrder: "stroke" }}
							stroke="var(--bg-canvas)"
							strokeWidth="4.5"
							strokeLinejoin="round"
						>
							{showDtLabel && (
								<text
									x={(px + cornerX) / 2}
									y={py + 14}
									textAnchor="middle"
									fill="var(--text-secondary)"
								>
									Δt = {formatNum(dt)}
								</text>
							)}
							{showDsLabel && (
								<text
									x={flipDsLeft ? cornerX - 8 : cornerX + 8}
									y={flipDsLeft ? cornerY - 12 : (cornerY + qy) / 2 + 3.5}
									textAnchor={flipDsLeft ? "end" : "start"}
									fill={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"}
								>
									Δs = {formatNum(ds)}
								</text>
							)}
						</g>
					)}

					{/* P & Q point labels (outside clipPath so labels never clip or collide with curve) */}
					<g
						fontFamily="var(--font-jetbrains), ui-monospace, monospace"
						fontSize="10.5"
						fontWeight="600"
						className="lh-tabular"
						style={{ paintOrder: "stroke" }}
						stroke="var(--bg-canvas)"
						strokeWidth="4.5"
						strokeLinejoin="round"
					>
						<text
							x={dt > 0.3 ? px - 10 : px + 8}
							y={dt > 0.3 ? py - 12 : py + 18}
							textAnchor={dt > 0.3 ? "end" : "start"}
							fill="var(--accent-primary)"
						>
							P(1, 1)
						</text>
						<text
							x={dt <= 0.25 ? qx - 6 : qx - 10}
							y={dt <= 0.25 ? Math.max(PAD.top + 12, qy - 16) : Math.max(PAD.top + 12, qy - 14)}
							textAnchor="end"
							fill={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"}
						>
							Q({formatNum(t1)}, {formatNum(s1)})
						</text>
					</g>
				</svg>
			</div>

			{/* Interactive control bar */}
			<div className="flex flex-col gap-3 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-3">
				<div className="flex flex-wrap items-center gap-3">
					<label
						htmlFor={sliderId}
						className="shrink-0 font-mono text-[11px] font-medium text-[var(--text-primary)] lh-tabular"
					>
						{paramLabel}
					</label>
					<input
						id={sliderId}
						type="range"
						data-testid="explorer-slider"
						min={min}
						max={max}
						step={step}
						value={dt}
						aria-label={`调整时间间隔 Δt，当前 ${formatNum(dt)}`}
						onChange={(e) => {
							setPlaying(false);
							setDt(roundToStep(Number(e.target.value), step, min, max));
						}}
						className="lh-slider min-w-[9rem] flex-1"
					/>
					<span
						data-testid="explorer-dt-value"
						className="min-w-[4.75rem] rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 text-center font-mono text-[11px] font-medium text-[var(--text-primary)] lh-tabular"
					>
						Δt = {formatNum(dt)}
					</span>
					<div className="flex items-center gap-1">
						<button
							type="button"
							onClick={handleTogglePlay}
							aria-label={playing ? "暂停逼近动画" : "播放 Δt 趋近 0.05 动画"}
							className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[11px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
						>
							{playing ? <PauseIcon className="size-3" aria-hidden="true" /> : <PlayIcon className="size-3" aria-hidden="true" />}
							{playing ? "暂停" : "逼近"}
						</button>
						<button
							type="button"
							onClick={handleReset}
							aria-label="重置 Δt"
							title="重置"
							className="inline-flex size-7 items-center justify-center rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
						>
							<RotateCcwIcon className="size-3" aria-hidden="true" />
						</button>
					</div>
				</div>

				{/* Quick preset pills */}
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="mr-1 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--text-muted)]">
						快照
					</span>
					{presetValues.map((preset) => {
						const active = Math.abs(dt - preset) < 0.005;
						return (
							<button
								key={preset}
								type="button"
								onClick={() => {
									setPlaying(false);
									setDt(roundToStep(preset, step, min, max));
								}}
								aria-pressed={active}
								className={cn(
									"rounded-[6px] border px-2 py-0.5 font-mono text-[11px] lh-tabular transition-colors",
									active
										? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 font-medium text-[var(--accent-primary)]"
										: "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
								)}
							>
								Δt = {formatNum(preset)}
							</button>
						);
					})}
				</div>
			</div>

			{/* Telemetry readout strip */}
			<div className="grid grid-cols-2 gap-px overflow-hidden rounded-[8px] border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-4">
				<div className="bg-[var(--bg-canvas)] px-3 py-2">
					<div className="text-[10px] text-[var(--text-muted)]">时间间隔 Δt</div>
					<div className="mt-0.5 font-mono text-sm font-semibold text-[var(--text-primary)] lh-tabular">
						{formatNum(dt)} s
					</div>
				</div>
				<div className="bg-[var(--bg-canvas)] px-3 py-2">
					<div className="text-[10px] text-[var(--text-muted)]">割线斜率 Δs/Δt</div>
					<div
						data-testid="explorer-secant-slope"
						className={cn(
							"mt-0.5 font-mono text-sm font-semibold lh-tabular transition-colors",
							converged ? "text-[var(--semantic-mastered)]" : "text-[var(--semantic-stuck)]",
						)}
					>
						{formatNum(secantSlope)}
					</div>
				</div>
				<div className="bg-[var(--bg-canvas)] px-3 py-2">
					<div className="text-[10px] text-[var(--text-muted)]">切线斜率 v(1)</div>
					<div className="mt-0.5 font-mono text-sm font-semibold text-[var(--accent-primary)] lh-tabular">
						{formatNum(tangentSlope)}
					</div>
				</div>
				<div
					className={cn(
						"px-3 py-2 transition-colors",
						converged ? "bg-[var(--semantic-mastered-bg)]" : "bg-[var(--bg-canvas)]",
					)}
				>
					<div className="text-[10px] text-[var(--text-muted)]">误差 |Δs/Δt − v(1)|</div>
					<div
						data-testid="explorer-error"
						className={cn(
							"mt-0.5 font-mono text-sm font-semibold lh-tabular",
							converged ? "text-[var(--semantic-mastered)]" : "text-[var(--text-primary)]",
						)}
					>
						{formatNum(error)}
						{converged && <span className="ml-1.5 text-[10px] font-normal">已逼近</span>}
					</div>
				</div>
			</div>

			{displayCaption && (
				<p className="text-xs leading-5 text-[var(--text-secondary)]">{displayCaption}</p>
			)}
		</div>
	);
}
