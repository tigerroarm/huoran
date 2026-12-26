"use client";

import { useEffect, useId, useMemo, useRef, useState, type ComponentType } from "react";
import { PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MetricCell, formatNum, prefersReducedMotion, roundToStep } from "./explorer-primitives";

/* ── Secant → Tangent (Derivative / Instantaneous Velocity) ──────────────── */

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

function PlainCaption({ text }: { text: string }) {
	return <p className="text-sm leading-6 text-[var(--text-secondary)]">{text}</p>;
}

export interface SecantTangentExplorerProps {
	block: StudyUiBlock;
	/** 正式 ExplorerWidget 注入公式说明渲染器；未注入时只渲染纯文本。 */
	captionRenderer?: ComponentType<{ text: string }>;
}

export function SecantTangentExplorer({ block, captionRenderer: Caption = PlainCaption }: SecantTangentExplorerProps) {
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
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs">
				<div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[var(--text-secondary)]">
					<span className="inline-flex items-center gap-2">
						<span className="h-0.5 w-4 rounded-full bg-[var(--accent-primary)]" aria-hidden="true" />
						<span className="font-mono text-xs lh-tabular">切线 · v(1) = {formatNum(tangentSlope)}</span>
					</span>
					<span className="inline-flex items-center gap-2">
						<span
							className={cn(
								"h-0.5 w-4 rounded-full transition-colors",
								converged ? "bg-[var(--semantic-mastered)]" : "bg-[var(--semantic-stuck)]",
							)}
							aria-hidden="true"
						/>
						<span className="font-mono text-xs lh-tabular">割线 · Δs/Δt = {formatNum(secantSlope)}</span>
					</span>
				</div>
				<span className="font-mono text-xs text-[var(--text-muted)] lh-tabular">
					s(t) = t², t₀ = 1.00
				</span>
			</div>

			<div className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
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

			<div className="flex flex-col gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3.5">
				<div className="flex flex-wrap items-center gap-3">
					<label htmlFor={sliderId} className="shrink-0 font-mono text-xs font-medium text-[var(--text-primary)] lh-tabular">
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
						className="lh-slider min-w-36 flex-1"
					/>
					<span
						data-testid="explorer-dt-value"
						className="min-w-22 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-center font-mono text-xs font-medium text-[var(--text-primary)] lh-tabular"
					>
						Δt = {formatNum(dt)}
					</span>
					<div className="flex items-center gap-1.5">
						<Button
							type="button"
							variant="secondary"
							size="sm"
							onClick={() => {
								if (playing) {
									setPlaying(false);
									return;
								}
								if (dt <= min + 0.005) setDt(max);
								setPlaying(true);
							}}
							aria-label={playing ? "暂停逼近动画" : "播放 Δt 趋近 0.05 动画"}
							className="min-h-11 text-xs hover:bg-[var(--bg-hover)] sm:min-h-0"
						>
							{playing ? <PauseIcon className="size-3.5" aria-hidden="true" /> : <PlayIcon className="size-3.5" aria-hidden="true" />}
							{playing ? "暂停" : "逼近"}
						</Button>
						<Button
							type="button"
							variant="secondary"
							size="icon-sm"
							onClick={() => {
								setPlaying(false);
								setDt(initial);
							}}
							aria-label="重置 Δt"
							title="重置"
							className="size-11 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] sm:size-8"
						>
							<RotateCcwIcon className="size-3.5" aria-hidden="true" />
						</Button>
					</div>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<span className="mr-1 text-xs font-medium text-[var(--text-muted)]">快照</span>
					{presetValues.map((preset) => {
						const active = Math.abs(dt - preset) < 0.005;
						return (
							<Button
								key={preset}
								type="button"
								variant="secondary"
								size="sm"
								onClick={() => {
									setPlaying(false);
									setDt(roundToStep(preset, step, min, max));
								}}
								aria-pressed={active}
								className={cn(
									"h-auto min-h-11 rounded-full px-3 py-1 font-mono text-xs font-normal lh-tabular sm:min-h-0",
									active
										? "border-[var(--accent-primary)] bg-[var(--accent-primary)]/10 font-medium text-[var(--accent-primary)] hover:border-[var(--accent-primary)] hover:bg-[var(--accent-primary)]/10 hover:text-[var(--accent-primary)]"
										: "text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]",
								)}
							>
								Δt = {formatNum(preset)}
							</Button>
						);
					})}
				</div>
			</div>

			<div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-4">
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

			{displayCaption && <Caption text={displayCaption} />}
		</div>
	);
}
