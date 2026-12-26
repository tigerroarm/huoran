"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { BinarySearchExplorer } from "@/components/artifacts/binary-search-explorer";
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

/**
 * Dispatcher for all interactive study_ui explorer presets.
 * Pure inline SVG + semantic CSS custom properties so every chart adapts
 * crisply across Light & Dark themes with zero external chart dependencies.
 */
export function ExplorerWidget({ block }: { block: StudyUiBlock }) {
	switch (block.preset) {
		case "binary-search":
			return <BinarySearchExplorer block={block} />;
		case "flux-induction":
			return <FluxInductionExplorer block={block} />;
		case "attention-weights":
			return <AttentionWeightsExplorer block={block} />;
		case "quadratic-parabola":
			return <QuadraticParabolaExplorer block={block} />;
		default:
			return <SecantTangentExplorer block={block} />;
	}
}

/* ── 1. Secant → Tangent (Derivative / Instantaneous Velocity) ──────────────── */

const SVG_W = 580;
const SVG_H = 278;
const PAD = { top: 28, right: 28, bottom: 42, left: 52 };
const PLOT_W = SVG_W - PAD.left - PAD.right;
const PLOT_H = SVG_H - PAD.top - PAD.bottom;

const T_MIN = 0;
const T_MAX = 2.75;
const S_MIN = 0;
const S_MAX = 7.6;
const T0 = 1.0;

function displacement(t: number): number {
	return t * t;
}
function derivative(t: number): number {
	return 2 * t;
}
function mapX(t: number): number {
	return PAD.left + ((t - T_MIN) / (T_MAX - T_MIN)) * PLOT_W;
}
function mapY(s: number): number {
	return PAD.top + PLOT_H - ((s - S_MIN) / (S_MAX - S_MIN)) * PLOT_H;
}

const DEFAULT_DT_PRESETS = [1.0, 0.5, 0.2, 0.05] as const;

function SecantTangentExplorer({ block }: { block: StudyUiBlock }) {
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
			pts.push(`${i === 0 ? "M" : "L"}${mapX(t).toFixed(2)},${mapY(displacement(t)).toFixed(2)}`);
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

	const buildLineSegment = (slope: number, extendLeft: number, extendRight: number) => {
		const ta = Math.max(T_MIN, T0 - extendLeft);
		const tb = Math.min(T_MAX, T0 + extendRight);
		return {
			x1: mapX(ta),
			y1: mapY(s0 + slope * (ta - T0)),
			x2: mapX(tb),
			y2: mapY(s0 + slope * (tb - T0)),
		};
	};

	const tangentSeg = buildLineSegment(tangentSlope, 0.72, 1.55);
	const secantSeg = buildLineSegment(secantSlope, 0.55, Math.min(1.65, dt + 0.58));

	const presetValues = useMemo(() => {
		const filtered = DEFAULT_DT_PRESETS.filter((v) => v >= min - 1e-6 && v <= max + 1e-6);
		return filtered.length > 0 ? filtered : [max, roundToStep((min + max) / 2, step, min, max), min];
	}, [min, max, step]);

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
		<div data-testid="explorer-widget" data-preset="secant-tangent" className="space-y-3.5">
			<div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[var(--text-secondary)]">
					<span className="inline-flex items-center gap-2">
						<span className="h-[2.5px] w-4 rounded-full bg-[var(--accent-primary)]" aria-hidden="true" />
						<span className="font-mono text-[12px] lh-tabular">切线 · v(1) = {formatNum(tangentSlope)}</span>
					</span>
					<span className="inline-flex items-center gap-2">
						<span
							className={cn(
								"h-[2.5px] w-4 rounded-full transition-colors",
								converged ? "bg-[var(--semantic-mastered)]" : "bg-[var(--semantic-stuck)]",
							)}
							aria-hidden="true"
						/>
						<span className="font-mono text-[12px] lh-tabular">割线 · Δs/Δt = {formatNum(secantSlope)}</span>
					</span>
				</div>
				<span className="font-mono text-[12px] text-[var(--text-muted)] lh-tabular">
					s(t) = t², t₀ = 1.00
				</span>
			</div>

			<div className="overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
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

					<g stroke="var(--border-hairline)" strokeWidth="1">
						{yTicks.map((y) => (
							<line key={`gy-${y}`} x1={PAD.left} y1={mapY(y)} x2={PAD.left + PLOT_W} y2={mapY(y)} strokeDasharray={y === 0 ? undefined : "3 4"} />
						))}
						{xTicks.map((x) => (
							<line key={`gx-${x}`} x1={mapX(x)} y1={PAD.top} x2={mapX(x)} y2={PAD.top + PLOT_H} strokeDasharray={x === 0 ? undefined : "3 4"} />
						))}
					</g>

					<g stroke="var(--border-strong)" strokeWidth="1.2">
						<line x1={PAD.left} y1={PAD.top + PLOT_H} x2={PAD.left + PLOT_W} y2={PAD.top + PLOT_H} />
						<line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={PAD.top + PLOT_H} />
					</g>

					<g fill="var(--text-muted)" fontSize="12" fontFamily="var(--font-jetbrains), ui-monospace, monospace" className="lh-tabular">
						{yTicks.map((y) => (
							<text key={`ly-${y}`} x={PAD.left - 10} y={mapY(y) + 4} textAnchor="end">{y}</text>
						))}
						{xTicks.map((x) => (
							<text key={`lx-${x}`} x={mapX(x)} y={PAD.top + PLOT_H + 19} textAnchor="middle">{x === 0 ? "0" : x.toFixed(1)}</text>
						))}
						<text x={PAD.left + PLOT_W} y={PAD.top + PLOT_H + 35} textAnchor="end" fill="var(--text-secondary)" fontSize="12">t (s)</text>
						<text x={PAD.left - 6} y={PAD.top - 10} textAnchor="start" fill="var(--text-secondary)" fontSize="12">s(t)</text>
					</g>

					<g clipPath={`url(#${sliderId}-clip)`}>
						<line x1={px} y1={py} x2={px} y2={PAD.top + PLOT_H} stroke="var(--accent-primary)" strokeOpacity="0.32" strokeWidth="1" strokeDasharray="3 3" />
						{dt > 0.08 && (
							<line x1={qx} y1={qy} x2={qx} y2={PAD.top + PLOT_H} stroke="var(--semantic-stuck)" strokeOpacity="0.35" strokeWidth="1" strokeDasharray="3 3" />
						)}
						{showTriangle && (
							<g>
								<polygon points={`${px},${py} ${qx},${py} ${qx},${qy}`} fill="var(--semantic-stuck)" fillOpacity="0.1" />
								<line x1={px} y1={py} x2={qx} y2={py} stroke="var(--text-secondary)" strokeWidth="1.25" strokeDasharray="3 2.5" />
								<line x1={qx} y1={py} x2={qx} y2={qy} stroke="var(--semantic-stuck)" strokeWidth="1.35" strokeDasharray="3 2.5" />
							</g>
						)}
						<path d={curvePath} fill="none" stroke="var(--text-primary)" strokeWidth="2.2" strokeLinecap="round" strokeOpacity="0.9" />
						<line x1={tangentSeg.x1} y1={tangentSeg.y1} x2={tangentSeg.x2} y2={tangentSeg.y2} stroke="var(--accent-primary)" strokeWidth="2.2" strokeLinecap="round" />
						<line
							x1={secantSeg.x1}
							y1={secantSeg.y1}
							x2={secantSeg.x2}
							y2={secantSeg.y2}
							stroke={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"}
							strokeWidth={converged ? "2.3" : "2"}
							strokeDasharray={dt > 0.16 ? "6 4" : undefined}
							strokeLinecap="round"
						/>
						<circle cx={qx} cy={qy} r="6" fill={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"} stroke="var(--bg-canvas)" strokeWidth="2" />
						<circle cx={px} cy={py} r="6" fill="var(--accent-primary)" stroke="var(--bg-canvas)" strokeWidth="2" />
					</g>

					{(showDtLabel || showDsLabel) && (
						<g fontFamily="var(--font-jetbrains), ui-monospace, monospace" fontSize="11.5" className="lh-tabular" style={{ paintOrder: "stroke" }} stroke="var(--bg-canvas)" strokeWidth="5" strokeLinejoin="round">
							{showDtLabel && (
								<text x={(px + qx) / 2} y={py + 18} textAnchor="middle" fill="var(--text-secondary)">Δt = {formatNum(dt)}</text>
							)}
							{showDsLabel && (
								<text
									x={flipDsLeft ? qx - 10 : qx + 10}
									y={flipDsLeft ? py - 12 : (py + qy) / 2 + 4}
									textAnchor={flipDsLeft ? "end" : "start"}
									fill={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"}
								>
									Δs = {formatNum(ds)}
								</text>
							)}
						</g>
					)}

					<g fontFamily="var(--font-jetbrains), ui-monospace, monospace" fontSize="12" fontWeight="600" className="lh-tabular" style={{ paintOrder: "stroke" }} stroke="var(--bg-canvas)" strokeWidth="5" strokeLinejoin="round">
						<text x={dt > 0.3 ? px - 10 : px + 10} y={dt > 0.3 ? py - 14 : py + 20} textAnchor={dt > 0.3 ? "end" : "start"} fill="var(--accent-primary)">
							P(1, 1)
						</text>
						<text x={qx - 10} y={Math.max(PAD.top + 14, qy - 16)} textAnchor="end" fill={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"}>
							Q({formatNum(t1)}, {formatNum(s1)})
						</text>
					</g>
				</svg>
			</div>

			<div className="flex flex-col gap-3 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3.5">
				<div className="flex flex-wrap items-center gap-3">
					<label htmlFor={sliderId} className="shrink-0 font-mono text-[12.5px] font-medium text-[var(--text-primary)] lh-tabular">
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
						className="min-w-[5.5rem] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-center font-mono text-[12.5px] font-medium text-[var(--text-primary)] lh-tabular"
					>
						Δt = {formatNum(dt)}
					</span>
					<div className="flex items-center gap-1.5">
						<button
							type="button"
							onClick={() => {
								if (playing) {
									setPlaying(false);
									return;
								}
								if (dt <= min + 0.005) setDt(max);
								setPlaying(true);
							}}
							aria-label={playing ? "暂停逼近动画" : "播放 Δt 趋近 0.05 动画"}
							className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
						>
							{playing ? <PauseIcon className="size-3.5" aria-hidden="true" /> : <PlayIcon className="size-3.5" aria-hidden="true" />}
							{playing ? "暂停" : "逼近"}
						</button>
						<button
							type="button"
							onClick={() => {
								setPlaying(false);
								setDt(initial);
							}}
							aria-label="重置 Δt"
							title="重置"
							className="inline-flex size-8 items-center justify-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
						>
							<RotateCcwIcon className="size-3.5" aria-hidden="true" />
						</button>
					</div>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<span className="mr-1 text-[12px] font-medium text-[var(--text-muted)]">快照</span>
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
									"rounded-full border px-3 py-1 font-mono text-[12px] lh-tabular transition-colors",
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

			<div className="grid grid-cols-2 gap-px overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-4">
				<MetricCell label="时间间隔 Δt" value={`${formatNum(dt)} s`} />
				<MetricCell
					label="割线斜率 Δs/Δt"
					value={formatNum(secantSlope)}
					testId="explorer-secant-slope"
					tone={converged ? "mastered" : "stuck"}
				/>
				<MetricCell label="切线斜率 v(1)" value={formatNum(tangentSlope)} tone="accent" />
				<MetricCell
					label="误差 |Δs/Δt − v(1)|"
					value={formatNum(error)}
					testId="explorer-error"
					badge={converged ? "已逼近" : undefined}
					highlight={converged}
					tone={converged ? "mastered" : undefined}
				/>
			</div>

			{displayCaption && <ExplorerCaption text={displayCaption} />}
		</div>
	);
}

/* ── 2. Flux & Electromagnetic Induction (Faraday / Lenz "增反减同") ────────── */

function FluxInductionExplorer({ block }: { block: StudyUiBlock }) {
	const sliderId = useId();
	const min = 0;
	const max = 6.28;
	const step = 0.04;
	const initial = typeof block.initial === "number" && Number.isFinite(block.initial)
		? roundToStep(block.initial, step, min, max)
		: 1.04;

	const [theta, setTheta] = useState(initial);
	const [omega, setOmega] = useState(1);
	const [playing, setPlaying] = useState(false);
	const rafRef = useRef<number | null>(null);
	const lastTsRef = useRef<number | null>(null);

	useEffect(() => {
		if (!playing) {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
			lastTsRef.current = null;
			return;
		}
		if (prefersReducedMotion()) {
			setPlaying(false);
			return;
		}
		const tick = (ts: number) => {
			if (lastTsRef.current === null) lastTsRef.current = ts;
			const elapsed = Math.min(0.06, (ts - lastTsRef.current) / 1000);
			lastTsRef.current = ts;
			setTheta((prev) => Number(((prev + elapsed * 1.15 * omega) % max).toFixed(3)));
			rafRef.current = requestAnimationFrame(tick);
		};
		rafRef.current = requestAnimationFrame(tick);
		return () => {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
			lastTsRef.current = null;
		};
	}, [playing, omega]);

	const W = 580;
	const H = 250;
	const P = { top: 26, right: 24, bottom: 38, left: 52 };
	const pw = W - P.left - P.right;
	const ph = H - P.top - P.bottom;
	const xOf = (t: number) => P.left + (t / max) * pw;
	const yMax = 2.05;
	const yOf = (v: number) => P.top + ph / 2 - (v / yMax) * (ph / 2 - 6);

	const fluxPath = useMemo(() => {
		const pts: string[] = [];
		for (let i = 0; i <= 120; i++) {
			const t = (max * i) / 120;
			pts.push(`${i === 0 ? "M" : "L"}${xOf(t).toFixed(1)},${yOf(Math.cos(omega * t)).toFixed(1)}`);
		}
		return pts.join(" ");
	}, [omega]);

	const emfPath = useMemo(() => {
		const pts: string[] = [];
		for (let i = 0; i <= 120; i++) {
			const t = (max * i) / 120;
			pts.push(`${i === 0 ? "M" : "L"}${xOf(t).toFixed(1)},${yOf(omega * Math.sin(omega * t)).toFixed(1)}`);
		}
		return pts.join(" ");
	}, [omega]);

	const flux = Math.cos(omega * theta);
	const dFlux = -omega * Math.sin(omega * theta);
	const emf = -dFlux;
	const fluxIncreasing = dFlux > 0.04;
	const fluxDecreasing = dFlux < -0.04;
	const lenzText = fluxIncreasing
		? "磁通量正在增大 → 感应磁场与原磁场反向（阻碍增加）"
		: fluxDecreasing
			? "磁通量正在减小 → 感应磁场与原磁场同向（阻碍减少）"
			: "磁通量到达极值 → 瞬时变化率 ΔΦ/Δt ≈ 0，感应电动势为 0";

	const cx = xOf(theta);

	return (
		<div data-testid="explorer-widget" data-preset="flux-induction" className="space-y-3.5">
			<div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[var(--text-secondary)]">
					<span className="inline-flex items-center gap-2">
						<span className="h-[2.5px] w-4 rounded-full bg-[var(--accent-primary)]" aria-hidden="true" />
						<span className="font-mono text-[12px] lh-tabular">磁通量 Φ(t) = cos(ωt)</span>
					</span>
					<span className="inline-flex items-center gap-2">
						<span className="h-[2.5px] w-4 rounded-full bg-[var(--semantic-stuck)]" aria-hidden="true" />
						<span className="font-mono text-[12px] lh-tabular">电动势 E(t) = −dΦ/dt</span>
					</span>
				</div>
				<div className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5">
					{[1, 2].map((w) => (
						<button
							key={w}
							type="button"
							onClick={() => setOmega(w)}
							className={cn(
								"rounded-full px-2.5 py-0.5 font-mono text-[12px] transition-colors",
								omega === w
									? "bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)]"
									: "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
							)}
						>
							ω = {w}
						</button>
					))}
				</div>
			</div>

			<div className="overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
				<svg
					viewBox={`0 0 ${W} ${H}`}
					className="block h-auto w-full select-none"
					role="img"
					aria-label={`电磁感应双曲线：当前 Φ 为 ${formatNum(flux)}，感应电动势 E 为 ${formatNum(emf)}`}
				>
					<line x1={P.left} y1={yOf(0)} x2={P.left + pw} y2={yOf(0)} stroke="var(--border-strong)" strokeWidth="1.2" />
					<line x1={P.left} y1={P.top} x2={P.left} y2={P.top + ph} stroke="var(--border-strong)" strokeWidth="1.2" />
					{[-1, 1].map((v) => (
						<g key={v}>
							<line x1={P.left} y1={yOf(v)} x2={P.left + pw} y2={yOf(v)} stroke="var(--border-hairline)" strokeDasharray="3 4" />
							<text x={P.left - 10} y={yOf(v) + 4} textAnchor="end" fontSize="12" fill="var(--text-muted)" fontFamily="var(--font-jetbrains), ui-monospace, monospace">{v}</text>
						</g>
					))}
					{[0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2, Math.PI * 2].map((t, i) => (
						<text key={i} x={xOf(t)} y={P.top + ph + 20} textAnchor="middle" fontSize="12" fill="var(--text-muted)" fontFamily="var(--font-jetbrains), ui-monospace, monospace">
							{["0", "π/2", "π", "3π/2", "2π"][i]}
						</text>
					))}
					<path d={fluxPath} fill="none" stroke="var(--accent-primary)" strokeWidth="2.2" strokeLinecap="round" />
					<path d={emfPath} fill="none" stroke="var(--semantic-stuck)" strokeWidth="2.2" strokeDasharray="6 4" strokeLinecap="round" />
					<line x1={cx} y1={P.top} x2={cx} y2={P.top + ph} stroke="var(--text-muted)" strokeWidth="1.2" strokeDasharray="3 3" />
					<circle cx={cx} cy={yOf(flux)} r="6" fill="var(--accent-primary)" stroke="var(--bg-canvas)" strokeWidth="2" />
					<circle cx={cx} cy={yOf(emf)} r="6" fill="var(--semantic-stuck)" stroke="var(--bg-canvas)" strokeWidth="2" />
				</svg>
			</div>

			<div className="flex flex-wrap items-center gap-3 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3">
				<label htmlFor={sliderId} className="shrink-0 font-mono text-[12.5px] font-medium text-[var(--text-primary)]">
					{block.paramLabel ?? "转动相位 t"}
				</label>
				<input
					id={sliderId}
					type="range"
					data-testid="explorer-slider"
					min={min}
					max={max}
					step={step}
					value={theta}
					onChange={(e) => {
						setPlaying(false);
						setTheta(roundToStep(Number(e.target.value), step, min, max));
					}}
					className="lh-slider min-w-[9rem] flex-1"
				/>
				<button
					type="button"
					onClick={() => setPlaying((p) => !p)}
					className="inline-flex h-8 items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
				>
					{playing ? <PauseIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
					{playing ? "暂停" : "转动"}
				</button>
			</div>

			<div
				className={cn(
					"rounded-[10px] border-l-2 px-4 py-2.5 text-[13.5px] font-medium leading-6",
					fluxIncreasing && "border-l-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)] text-[var(--text-primary)]",
					fluxDecreasing && "border-l-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] text-[var(--text-primary)]",
					!fluxIncreasing && !fluxDecreasing && "border-l-[var(--accent-primary)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]",
				)}
			>
				楞次定律判定（增反减同）：{lenzText}
			</div>

			<div className="grid grid-cols-3 gap-px overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--border-hairline)]">
				<MetricCell label="当前磁通量 Φ" value={formatNum(flux)} tone="accent" />
				<MetricCell label="变化率 dΦ/dt" value={formatNum(dFlux)} />
				<MetricCell label="感应电动势 E" value={formatNum(emf)} tone="stuck" />
			</div>

			{block.caption && <ExplorerCaption text={block.caption} />}
		</div>
	);
}

/* ── 3. Transformer Scaled Dot-Product Attention (Why ÷ √d_k) ──────────────── */

const ATTN_TOKENS = ["学生", "正在", "理解", "导数"] as const;
const RAW_UNIT_SCORES = [0.2, 0.9, 1.4, 2.3] as const;
const DK_PRESETS = [1, 4, 16, 64, 256, 512] as const;

function softmax(values: readonly number[]): number[] {
	const m = Math.max(...values);
	const exps = values.map((v) => Math.exp(v - m));
	const sum = exps.reduce((a, b) => a + b, 0);
	return exps.map((e) => e / sum);
}

function AttentionWeightsExplorer({ block }: { block: StudyUiBlock }) {
	const sliderId = useId();
	const [dk, setDk] = useState<number>(
		typeof block.initial === "number" && block.initial >= 1 ? Math.min(512, Math.round(block.initial)) : 64,
	);
	const [scaled, setScaled] = useState(true);

	const sqrtDk = Math.sqrt(dk);
	// Realistic variance growth: Var(q·k) ≈ d_k ⇒ std ≈ √d_k.
	const unscaledLogits = RAW_UNIT_SCORES.map((s) => s * (sqrtDk * 0.45));
	const activeLogits = scaled ? unscaledLogits.map((s) => s / sqrtDk) : unscaledLogits;
	const weights = softmax(activeLogits);
	const maxWeight = Math.max(...weights);
	const entropy = -weights.reduce((acc, w) => acc + (w > 1e-8 ? w * Math.log(w) : 0), 0);
	const saturated = maxWeight >= 0.85;

	return (
		<div data-testid="explorer-widget" data-preset="attention-weights" className="space-y-3.5">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-[13px] font-medium text-[var(--text-secondary)]">
					对比是否除以 <span className="font-mono text-[var(--text-primary)]">√d_k = {formatNum(sqrtDk, 1)}</span>
				</span>
				<div className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5">
					<button
						type="button"
						onClick={() => setScaled(false)}
						className={cn(
							"rounded-full px-3 py-1 text-[12px] font-medium transition-colors",
							!scaled ? "bg-[var(--semantic-stuck-bg)] text-[var(--semantic-stuck)]" : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
						)}
					>
						不缩放（Q·Kᵀ）
					</button>
					<button
						type="button"
						onClick={() => setScaled(true)}
						className={cn(
							"rounded-full px-3 py-1 text-[12px] font-medium transition-colors",
							scaled ? "bg-[var(--semantic-mastered-bg)] text-[var(--semantic-mastered)]" : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
						)}
					>
						除以 √d_k
					</button>
				</div>
			</div>

			<div className="space-y-2.5 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
				{ATTN_TOKENS.map((token, idx) => {
					const pct = weights[idx]! * 100;
					const logit = activeLogits[idx]!;
					const isPeak = weights[idx] === maxWeight;
					return (
						<div key={token} className="grid grid-cols-[3.5rem_1fr_7.25rem] items-center gap-3">
							<span className="text-[13.5px] font-medium text-[var(--text-primary)]">{token}</span>
							<div className="h-6 overflow-hidden rounded-[8px] bg-[var(--bg-elevated)]">
								<div
									className={cn(
										"h-full rounded-[8px] transition-[width,background-color] duration-200 motion-reduce:transition-none",
										isPeak
											? saturated ? "bg-[var(--semantic-stuck)]" : "bg-[var(--accent-primary)]"
											: "bg-[var(--text-muted)]/45",
									)}
									style={{ width: `${Math.max(3, pct)}%` }}
								/>
							</div>
							<div className="flex items-baseline justify-end gap-2 lh-tabular">
								<span className="font-mono text-[12px] text-[var(--text-muted)]">{formatNum(logit, 1)}</span>
								<span className="min-w-[3.25rem] text-right font-mono text-[13px] font-semibold text-[var(--text-primary)]">
									{pct.toFixed(1)}%
								</span>
							</div>
						</div>
					);
				})}
			</div>

			<div className="flex flex-col gap-3 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3">
				<div className="flex flex-wrap items-center gap-3">
					<label htmlFor={sliderId} className="shrink-0 font-mono text-[12.5px] font-medium text-[var(--text-primary)]">
						向量维度 d_k
					</label>
					<input
						id={sliderId}
						type="range"
						data-testid="explorer-slider"
						min={1}
						max={512}
						step={1}
						value={dk}
						onChange={(e) => setDk(Number(e.target.value))}
						className="lh-slider min-w-[9rem] flex-1"
					/>
					<span className="min-w-[5rem] rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-center font-mono text-[12.5px] font-medium text-[var(--text-primary)] lh-tabular">
						d_k = {dk}
					</span>
				</div>
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="mr-1 text-[12px] text-[var(--text-muted)]">常见维度</span>
					{DK_PRESETS.map((val) => (
						<button
							key={val}
							type="button"
							onClick={() => setDk(val)}
							className={cn(
								"rounded-full border px-2.5 py-0.5 font-mono text-[12px] lh-tabular transition-colors",
								dk === val
									? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 font-medium text-[var(--accent-primary)]"
									: "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]",
							)}
						>
							{val}
						</button>
					))}
				</div>
			</div>

			<div className="grid grid-cols-3 gap-px overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--border-hairline)]">
				<MetricCell label="最大权重" value={`${(maxWeight * 100).toFixed(1)}%`} tone={saturated ? "stuck" : "accent"} />
				<MetricCell label="分布熵 H" value={formatNum(entropy)} />
				<MetricCell
					label="梯度状态"
					value={saturated ? "易饱和/消失" : "平滑可训"}
					tone={saturated ? "stuck" : "mastered"}
					highlight={!saturated}
				/>
			</div>

			{block.caption && <ExplorerCaption text={block.caption} />}
		</div>
	);
}

/* ── 4. Quadratic Parabola f(x) = a(x − h)² + k ─────────────────────────────── */

function QuadraticParabolaExplorer({ block }: { block: StudyUiBlock }) {
	const aId = useId();
	const hId = useId();
	const kId = useId();
	const [a, setA] = useState(typeof block.initial === "number" && block.initial !== 0 ? Math.max(-2.5, Math.min(2.5, block.initial)) : 1);
	const [h, setH] = useState(0.5);
	const [k, setK] = useState(-1.5);

	const W = 580;
	const H = 250;
	const P = { top: 20, right: 24, bottom: 32, left: 44 };
	const pw = W - P.left - P.right;
	const ph = H - P.top - P.bottom;
	const xMin = -5;
	const xMax = 5;
	const yMin = -5;
	const yMax = 5;
	const xOf = (x: number) => P.left + ((x - xMin) / (xMax - xMin)) * pw;
	const yOf = (y: number) => P.top + ph - ((y - yMin) / (yMax - yMin)) * ph;

	const path = useMemo(() => {
		const pts: string[] = [];
		for (let i = 0; i <= 140; i++) {
			const x = xMin + ((xMax - xMin) * i) / 140;
			const y = a * (x - h) * (x - h) + k;
			const clampedY = Math.max(yMin - 2, Math.min(yMax + 2, y));
			pts.push(`${i === 0 ? "M" : "L"}${xOf(x).toFixed(1)},${yOf(clampedY).toFixed(1)}`);
		}
		return pts.join(" ");
	}, [a, h, k]);

	// Roots of a(x-h)^2 + k = 0 => (x-h)^2 = -k/a
	const rhs = a === 0 ? -1 : -k / a;
	const roots = a !== 0 && rhs >= 0 ? [h - Math.sqrt(rhs), h + Math.sqrt(rhs)] : [];

	return (
		<div data-testid="explorer-widget" data-preset="quadratic-parabola" className="space-y-3.5">
			<div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
				<span className="font-mono text-[13px] font-medium text-[var(--text-primary)] lh-tabular">
					f(x) = {formatNum(a, 1)}(x {h >= 0 ? "−" : "+"} {formatNum(Math.abs(h), 1)})² {k >= 0 ? "+" : "−"} {formatNum(Math.abs(k), 1)}
				</span>
				<button
					type="button"
					onClick={() => {
						setA(1);
						setH(0.5);
						setK(-1.5);
					}}
					className="inline-flex items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
				>
					<RotateCcwIcon className="size-3" /> 重置
				</button>
			</div>

			<div className="overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
				<svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full select-none" role="img" aria-label="二次函数抛物线交互图像">
					<defs>
						<clipPath id={`${aId}-clip`}>
							<rect x={P.left} y={P.top} width={pw} height={ph} />
						</clipPath>
					</defs>
					{[-4, -2, 0, 2, 4].map((v) => (
						<g key={v}>
							<line x1={xOf(v)} y1={P.top} x2={xOf(v)} y2={P.top + ph} stroke={v === 0 ? "var(--border-strong)" : "var(--border-hairline)"} strokeWidth={v === 0 ? 1.2 : 1} />
							<line x1={P.left} y1={yOf(v)} x2={P.left + pw} y2={yOf(v)} stroke={v === 0 ? "var(--border-strong)" : "var(--border-hairline)"} strokeWidth={v === 0 ? 1.2 : 1} />
							<text x={xOf(v)} y={P.top + ph + 18} textAnchor="middle" fontSize="11.5" fill="var(--text-muted)" fontFamily="var(--font-jetbrains), ui-monospace, monospace">{v}</text>
						</g>
					))}
					<g clipPath={`url(#${aId}-clip)`}>
						<line x1={xOf(h)} y1={P.top} x2={xOf(h)} y2={P.top + ph} stroke="var(--accent-primary)" strokeOpacity="0.4" strokeDasharray="4 4" strokeWidth="1.2" />
						<path d={path} fill="none" stroke="var(--text-primary)" strokeWidth="2.4" strokeLinecap="round" />
						{roots.map((r, i) => (
							<circle key={i} cx={xOf(r)} cy={yOf(0)} r="5.5" fill="var(--semantic-mastered)" stroke="var(--bg-canvas)" strokeWidth="2" />
						))}
						<circle cx={xOf(h)} cy={yOf(k)} r="6" fill="var(--accent-primary)" stroke="var(--bg-canvas)" strokeWidth="2" />
					</g>
				</svg>
			</div>

			<div className="grid gap-3 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 sm:grid-cols-3">
				<label htmlFor={aId} className="space-y-1.5">
					<span className="flex justify-between font-mono text-[12px]"><span className="text-[var(--text-secondary)]">开口 a</span><span>{formatNum(a, 1)}</span></span>
					<input id={aId} type="range" min={-2.5} max={2.5} step={0.1} value={a} onChange={(e) => setA(Number(e.target.value))} className="lh-slider w-full" />
				</label>
				<label htmlFor={hId} className="space-y-1.5">
					<span className="flex justify-between font-mono text-[12px]"><span className="text-[var(--text-secondary)]">对称轴 h</span><span>{formatNum(h, 1)}</span></span>
					<input id={hId} type="range" min={-3} max={3} step={0.25} value={h} onChange={(e) => setH(Number(e.target.value))} className="lh-slider w-full" />
				</label>
				<label htmlFor={kId} className="space-y-1.5">
					<span className="flex justify-between font-mono text-[12px]"><span className="text-[var(--text-secondary)]">顶点纵坐标 k</span><span>{formatNum(k, 1)}</span></span>
					<input id={kId} type="range" min={-4} max={4} step={0.25} value={k} onChange={(e) => setK(Number(e.target.value))} className="lh-slider w-full" />
				</label>
			</div>

			<div className="grid grid-cols-3 gap-px overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--border-hairline)]">
				<MetricCell label="顶点 (h, k)" value={`(${formatNum(h, 1)}, ${formatNum(k, 1)})`} tone="accent" />
				<MetricCell label="开口方向" value={a === 0 ? "退化为直线" : a > 0 ? "向上（有最小值）" : "向下（有最大值）"} />
				<MetricCell
					label="实根个数"
					value={roots.length === 0 ? "0 个实根" : Math.abs(roots[0]! - roots[1]!) < 1e-3 ? `1 个重根 (${formatNum(roots[0]!, 1)})` : `${formatNum(roots[0]!, 1)}, ${formatNum(roots[1]!, 1)}`}
					tone={roots.length > 0 ? "mastered" : "stuck"}
				/>
			</div>

			{block.caption && <ExplorerCaption text={block.caption} />}
		</div>
	);
}

/* ── Shared compact readout cell ────────────────────────────────────────────── */

function MetricCell({
	label,
	value,
	tone,
	badge,
	highlight,
	testId,
}: {
	label: string;
	value: string;
	tone?: "accent" | "stuck" | "mastered";
	badge?: string;
	highlight?: boolean;
	testId?: string;
}) {
	return (
		<div className={cn("px-3.5 py-2.5 transition-colors", highlight ? "bg-[var(--semantic-mastered-bg)]" : "bg-[var(--bg-canvas)]")}>
			<div className="text-[12px] text-[var(--text-muted)]">{label}</div>
			<div
				data-testid={testId}
				className={cn(
					"mt-0.5 font-mono text-[14px] font-semibold lh-tabular transition-colors",
					tone === "accent" && "text-[var(--accent-primary)]",
					tone === "stuck" && "text-[var(--semantic-stuck)]",
					tone === "mastered" && "text-[var(--semantic-mastered)]",
					!tone && "text-[var(--text-primary)]",
				)}
			>
				{value}
				{badge && <span className="ml-1.5 text-[12px] font-normal">{badge}</span>}
			</div>
		</div>
	);
}
