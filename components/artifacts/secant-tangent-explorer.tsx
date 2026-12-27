"use client";

import { useEffect, useId, useMemo, useRef, useState, type ComponentType } from "react";
import { PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { Button } from "@/components/ui/button";
import { secantRange } from "@/lib/secant-range";
import { cn } from "@/lib/utils";
import { CoordinateChartFrame, MetricCell, formatNum, prefersReducedMotion } from "./explorer-primitives";

/* ── Secant → Tangent (Derivative / Instantaneous Velocity) ──────────────── */

// 坐标轴刻度与点标注移至 HTML 12px 层后，SVG 仅保留绘图几何与端点圆环内边距，
// 使 320px/390px 窄对话内曲线与三角形保留充足有效面积。
const SVG_W = 480;
const SVG_H = 270;
const PAD = { top: 14, right: 12, bottom: 14, left: 10 };
const PLOT_W = SVG_W - PAD.left - PAD.right;
const PLOT_H = SVG_H - PAD.top - PAD.bottom;

/** 导出割线图 SVG 有效绘图区边界，供边界测试校验 P/Q 点圆心不飞出画布。 */
export const SECANT_PLOT_BOUNDS = {
	width: SVG_W,
	height: SVG_H,
	xMin: PAD.left,
	xMax: PAD.left + PLOT_W,
	yMin: PAD.top,
	yMax: PAD.top + PLOT_H,
} as const;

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

/** 与 secantRange 共用百分之一秒整数刻度，避免浮点误差导致滑块、读数与快照错位。 */
function toSecantTicks(value: number): number {
	return Math.round(value * 100);
}

/** 将任意数值夹紧并对齐到 [min, max] 的真实 step 网格，保证受控滑块与读数一致。 */
function snapToSecantGrid(value: number, min: number, max: number, step: number): number {
	const minTicks = toSecantTicks(min);
	const maxTicks = toSecantTicks(max);
	const stepTicks = Math.max(1, toSecantTicks(step));
	const clamped = Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
	const steps = Math.round((clamped * 100 - minTicks) / stepTicks);
	const snappedTicks = Math.min(maxTicks, Math.max(minTicks, minTicks + steps * stepTicks));
	return snappedTicks / 100;
}

/** 仅认可与当前 [min, max] 和 step 精确对齐的刻度，防止默认快照生成不可达按钮。 */
function isOnSecantGrid(value: number, min: number, max: number, step: number): boolean {
	const valueTicks = toSecantTicks(value);
	if (Math.abs(value * 100 - valueTicks) > 1e-6) return false;
	const minTicks = toSecantTicks(min);
	const maxTicks = toSecantTicks(max);
	const stepTicks = Math.max(1, toSecantTicks(step));
	return valueTicks >= minTicks && valueTicks <= maxTicks && (valueTicks - minTicks) % stepTicks === 0;
}

/** 生成降序、去重且全部落在真实滑块网格上的快照；窄区间与细/粗步长均不重复。 */
function buildSecantPresets(min: number, max: number, step: number): number[] {
	const dedupeDesc = (values: number[]) => {
		const seen = new Set<number>();
		const out: number[] = [];
		for (const value of values) {
			const snapped = snapToSecantGrid(value, min, max, step);
			const ticks = toSecantTicks(snapped);
			if (seen.has(ticks)) continue;
			seen.add(ticks);
			out.push(snapped);
		}
		return out.sort((a, b) => b - a);
	};

	const onGridDefaults = DEFAULT_DT_PRESETS.filter((v) => isOnSecantGrid(v, min, max, step));
	if (onGridDefaults.length >= 2) {
		return dedupeDesc([...onGridDefaults, min]);
	}
	return dedupeDesc([max, (min + max) / 2, min]);
}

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
	// 统一用 secantRange 收敛历史或越界参数到 [0.05, 1.50] 且对齐两位网格。
	const { min, max, step, initial } = secantRange(block);
	const minText = formatNum(min);
	const paramLabel = block.paramLabel?.trim() || `拖动 Δt → ${minText}`;

	const [dt, setDt] = useState<number>(initial);
	const [playing, setPlaying] = useState(false);
	const rafRef = useRef<number | null>(null);
	const lastTsRef = useRef<number | null>(null);
	// 动画游标与已提交网格值均由 ref 追踪，避免依赖 React setState updater 副作用判定终止。
	const dtRef = useRef<number>(initial);
	const animDtRef = useRef<number>(initial);

	const commitDt = (next: number) => {
		const snapped = snapToSecantGrid(next, min, max, step);
		dtRef.current = snapped;
		animDtRef.current = snapped;
		setDt(snapped);
	};

	useEffect(() => {
		dtRef.current = initial;
		animDtRef.current = initial;
		setDt(initial);
		setPlaying(false);
	}, [min, max, step, initial]);

	useEffect(() => {
		if (!playing) {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
			lastTsRef.current = null;
			return;
		}
		if (prefersReducedMotion()) {
			dtRef.current = min;
			animDtRef.current = min;
			setDt(min);
			setPlaying(false);
			return;
		}
		// 每次启动/恢复都从当前已提交的真实网格刻度出发，保证严格模式重跑与暂停恢复一致。
		const startDt = dtRef.current <= min + 1e-6 ? max : dtRef.current;
		animDtRef.current = startDt;
		if (startDt !== dtRef.current) {
			dtRef.current = startDt;
			setDt(startDt);
		}
		let cancelled = false;
		const speed = (max - min) * 0.34;
		const tick = (ts: number) => {
			if (cancelled) return;
			if (lastTsRef.current === null) lastTsRef.current = ts;
			const elapsed = Math.min(0.06, Math.max(0, (ts - lastTsRef.current) / 1000));
			lastTsRef.current = ts;
			const nextContinuous = animDtRef.current - speed * elapsed;
			const nextGrid = snapToSecantGrid(nextContinuous, min, max, step);
			animDtRef.current = Math.max(min, nextContinuous);

			// 仅提交真实网格值，使滑块、读数格与示范课小车回调始终一致；落到 min 即刻收尾。
			if (nextContinuous <= min + 1e-6 || nextGrid <= min + 1e-6) {
				dtRef.current = min;
				animDtRef.current = min;
				setDt(min);
				setPlaying(false);
				rafRef.current = null;
				lastTsRef.current = null;
				return;
			}
			if (nextGrid !== dtRef.current) {
				dtRef.current = nextGrid;
				setDt(nextGrid);
			}
			rafRef.current = requestAnimationFrame(tick);
		};
		rafRef.current = requestAnimationFrame(tick);
		return () => {
			cancelled = true;
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
			lastTsRef.current = null;
		};
	}, [playing, min, max, step]);

	const curvePath = useMemo(() => {
		const pts: string[] = [];
		const samples = 96;
		for (let i = 0; i <= samples; i++) {
			const t = T_MIN + ((T_MAX - T_MIN) * i) / samples;
			pts.push(`${i === 0 ? "M" : "L"}${mapX(t).toFixed(2)},${mapY(displacement(t)).toFixed(2)}`);
		}
		return pts.join(" ");
	}, []);

	const activeDt = snapToSecantGrid(dt, min, max, step);
	const t1 = T0 + activeDt;
	const s0 = displacement(T0);
	const s1 = displacement(t1);
	const ds = s1 - s0;
	const secantSlope = ds / activeDt;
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
	const secantSeg = buildLineSegment(secantSlope, 0.55, Math.min(1.65, activeDt + 0.58));

	const presetValues = useMemo(() => buildSecantPresets(min, max, step), [min, max, step]);

	const yTicks = [0, 2, 4, 6];
	const xTicks = [0, 0.5, 1.0, 1.5, 2.0, 2.5];
	const showTriangle = activeDt >= 0.14;
	const showDtLabel = activeDt > 0.3;
	const showDsLabel = activeDt >= 0.24;
	const flipDsLeft = t1 >= 2.15;

	// 与 SVG mapX/mapY 同源的百分比定位，保证 HTML 12px 标注在任何容器宽度下都与点/三角形严格对齐且不缩字。
	const pxPct = (px / SVG_W) * 100;
	const pyPct = (py / SVG_H) * 100;
	const qxPct = (qx / SVG_W) * 100;
	const qyPct = (qy / SVG_H) * 100;
	// Q 标注按 Δt 分区避让：Δt 较小放右侧避开左侧 P 标注；Δt 较大且逼近顶边时改放左中避免裁顶。
	const qLabelRightSide = activeDt <= 0.5;
	const qLabelNearTop = activeDt >= 1.35;

	const yTickItems = yTicks.map((y) => ({
		key: y,
		label: String(y),
		pct: (mapY(y) / SVG_H) * 100,
		// 窄容器绘图高度较紧凑，隐藏中间 2/4 仅留 0 与 6（对应等距网格线）避免纵向贴字。
		narrowHidden: y === 2 || y === 4,
	}));
	const xTickItems = xTicks.map((x) => ({
		key: x,
		label: x === 0 ? "0" : x.toFixed(1),
		pct: (mapX(x) / SVG_W) * 100,
		edge: x === 0 ? ("start" as const) : undefined,
		// 窄容器仅留等步长 0 / 1.0 / 2.0，保证 320px 下横刻度间距充裕且不裁边。
		narrowHidden: x === 0.5 || x === 1.5 || x === 2.5,
	}));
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

			<CoordinateChartFrame
				cardTestId="secant-chart-card"
				axisHeaderTestId="secant-axis-header"
				yTicksTestId="secant-y-ticks"
				xTicksTestId="secant-x-ticks"
				yAxisLabel="s(t)"
				xAxisLabel="t (s)"
				yTicks={yTickItems}
				xTicks={xTickItems}
				yAxisWidth="narrow"
				footer={
					// 窄容器（< @sm）图内只留短 P/Q 标识，图下同步展示完整坐标与 Δt/Δs 实时读数，拖动即刻可读。
					<div
						data-testid="secant-plot-summary"
						className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border-hairline)] pt-2 font-mono text-xs lh-tabular @sm:hidden"
					>
						<span className="font-semibold text-[var(--accent-primary)]">P(1, 1)</span>
						<span className={cn("font-semibold", converged ? "text-[var(--semantic-mastered)]" : "text-[var(--semantic-stuck)]")}>
							Q({formatNum(t1)}, {formatNum(s1)})
						</span>
						<span className="text-[var(--text-secondary)]">Δt = {formatNum(activeDt)}</span>
						<span className={converged ? "text-[var(--semantic-mastered)]" : "text-[var(--semantic-stuck)]"}>
							Δs = {formatNum(ds)}
						</span>
					</div>
				}
			>
				<svg
					data-testid="secant-chart-svg"
					viewBox={`0 0 ${SVG_W} ${SVG_H}`}
					className="block h-auto w-full select-none"
					role="img"
					aria-label={`割线逼近切线交互图解：当前 Δt 为 ${formatNum(activeDt)}，割线斜率为 ${formatNum(secantSlope)}，切线斜率为 ${formatNum(tangentSlope)}`}
				>
					<defs>
						<clipPath id={`${sliderId}-clip`}>
							<rect x={PAD.left} y={PAD.top} width={PLOT_W} height={PLOT_H} />
						</clipPath>
					</defs>

					<g stroke="var(--border-hairline)" strokeWidth="1">
						{yTicks.map((y) => (
							<line
								key={`gy-${y}`}
								x1={PAD.left}
								y1={mapY(y)}
								x2={PAD.left + PLOT_W}
								y2={mapY(y)}
								strokeDasharray={y === 0 ? undefined : "3 4"}
								vectorEffect="non-scaling-stroke"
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
								vectorEffect="non-scaling-stroke"
							/>
						))}
					</g>

					<g stroke="var(--border-strong)" strokeWidth="1.2">
						<line x1={PAD.left} y1={PAD.top + PLOT_H} x2={PAD.left + PLOT_W} y2={PAD.top + PLOT_H} vectorEffect="non-scaling-stroke" />
						<line x1={PAD.left} y1={PAD.top} x2={PAD.left} y2={PAD.top + PLOT_H} vectorEffect="non-scaling-stroke" />
					</g>

					<g clipPath={`url(#${sliderId}-clip)`}>
						<line x1={px} y1={py} x2={px} y2={PAD.top + PLOT_H} stroke="var(--accent-primary)" strokeOpacity="0.32" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
						{activeDt > 0.08 && (
							<line x1={qx} y1={qy} x2={qx} y2={PAD.top + PLOT_H} stroke="var(--semantic-stuck)" strokeOpacity="0.35" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
						)}
						{showTriangle && (
							<g>
								<polygon points={`${px},${py} ${qx},${py} ${qx},${qy}`} fill="var(--semantic-stuck)" fillOpacity="0.1" />
								<line x1={px} y1={py} x2={qx} y2={py} stroke="var(--text-secondary)" strokeWidth="1.25" strokeDasharray="3 2.5" vectorEffect="non-scaling-stroke" />
								<line x1={qx} y1={py} x2={qx} y2={qy} stroke="var(--semantic-stuck)" strokeWidth="1.35" strokeDasharray="3 2.5" vectorEffect="non-scaling-stroke" />
							</g>
						)}
						<path d={curvePath} fill="none" stroke="var(--text-primary)" strokeWidth="2.2" strokeLinecap="round" strokeOpacity="0.9" vectorEffect="non-scaling-stroke" />
						<line x1={tangentSeg.x1} y1={tangentSeg.y1} x2={tangentSeg.x2} y2={tangentSeg.y2} stroke="var(--accent-primary)" strokeWidth="2.2" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
						<line
							x1={secantSeg.x1}
							y1={secantSeg.y1}
							x2={secantSeg.x2}
							y2={secantSeg.y2}
							stroke={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"}
							strokeWidth={converged ? "2.3" : "2"}
							strokeDasharray={activeDt > 0.16 ? "6 4" : undefined}
							strokeLinecap="round"
							vectorEffect="non-scaling-stroke"
						/>
						<circle cx={qx} cy={qy} r="6" fill={converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)"} stroke="var(--bg-canvas)" strokeWidth="2" />
						<circle cx={px} cy={py} r="6" fill="var(--accent-primary)" stroke="var(--bg-canvas)" strokeWidth="2" />
					</g>
				</svg>

				{/* 桌面端（@sm）保留图内 Δt / Δs 增量标注，窄容器移至图下同步文本，避免 194px 图框拥挤重叠。 */}
				{showDtLabel && (
					<span
						aria-hidden="true"
						style={{ left: `${((pxPct + qxPct) / 2).toFixed(2)}%`, top: `${Math.min(92, pyPct + 4).toFixed(2)}%` }}
						className="pointer-events-none absolute hidden -translate-x-1/2 whitespace-nowrap rounded-sm bg-[var(--bg-canvas)]/90 px-1 py-0.5 font-mono text-xs leading-none text-[var(--text-secondary)] lh-tabular @sm:inline"
					>
						Δt = {formatNum(activeDt)}
					</span>
				)}
				{showDsLabel && (
					<span
						aria-hidden="true"
						style={
							flipDsLeft
								? { right: `${(100 - qxPct).toFixed(2)}%`, top: `${Math.max(12, pyPct - 6).toFixed(2)}%` }
								: { left: `${qxPct.toFixed(2)}%`, top: `${((pyPct + qyPct) / 2).toFixed(2)}%` }
						}
						className={cn(
							"pointer-events-none absolute hidden -translate-y-1/2 whitespace-nowrap rounded-sm bg-[var(--bg-canvas)]/90 px-1 py-0.5 font-mono text-xs leading-none lh-tabular @sm:inline",
							flipDsLeft ? "mr-2" : "ml-2",
							converged ? "text-[var(--semantic-mastered)]" : "text-[var(--semantic-stuck)]",
						)}
					>
						Δs = {formatNum(ds)}
					</span>
				)}

				{/* P / Q 点标注：窄容器显示短标识 P / Q（恒为 12px 且绝不互撞），宽容器显示完整坐标。 */}
				<span
					data-testid="secant-point-p-label"
					aria-hidden="true"
					style={{ right: `${(100 - pxPct).toFixed(2)}%`, top: `${pyPct.toFixed(2)}%` }}
					className="pointer-events-none absolute mr-2 -translate-y-1/2 whitespace-nowrap rounded-sm bg-[var(--bg-canvas)]/90 px-1 py-0.5 font-mono text-xs font-semibold leading-none text-[var(--accent-primary)] lh-tabular"
				>
					<span className="@sm:hidden">P</span>
					<span className="hidden @sm:inline">P(1, 1)</span>
				</span>
				<span
					data-testid="secant-point-q-label"
					aria-hidden="true"
					style={
						qLabelRightSide
							? { left: `${qxPct.toFixed(2)}%`, top: `${qyPct.toFixed(2)}%` }
							: { right: `${(100 - qxPct).toFixed(2)}%`, top: `${qyPct.toFixed(2)}%` }
					}
					className={cn(
						"pointer-events-none absolute whitespace-nowrap rounded-sm bg-[var(--bg-canvas)]/90 px-1 py-0.5 font-mono text-xs font-semibold leading-none lh-tabular",
						qLabelRightSide
							? "ml-2 -translate-y-full"
							: qLabelNearTop
								? "mr-2 -translate-y-1/2"
								: "mr-1.5 -mt-1 -translate-y-full",
						converged ? "text-[var(--semantic-mastered)]" : "text-[var(--semantic-stuck)]",
					)}
				>
					<span className="@sm:hidden">Q</span>
					<span className="hidden @sm:inline">Q({formatNum(t1)}, {formatNum(s1)})</span>
				</span>
			</CoordinateChartFrame>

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
						value={activeDt}
						aria-label={`调整时间间隔 Δt，当前 ${formatNum(activeDt)}`}
						onChange={(e) => {
							setPlaying(false);
							commitDt(Number(e.target.value));
						}}
						// 移动端保持 44px 触控高度，桌面端收敛为 24px，与其他实验滑块一致。
						className="lh-slider min-h-11 min-w-36 flex-1 sm:min-h-6"
					/>
					<span
						data-testid="explorer-dt-value"
						className="min-w-22 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-center font-mono text-xs font-medium text-[var(--text-primary)] lh-tabular"
					>
						Δt = {formatNum(activeDt)}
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
								// 减少动态效果时直接落到确定终态 min，避免先跳到 max 再回落。
								if (prefersReducedMotion()) {
									commitDt(min);
									setPlaying(false);
									return;
								}
								if (dtRef.current <= min + 1e-6) commitDt(max);
								setPlaying(true);
							}}
							aria-label={playing ? "暂停逼近动画" : `播放 Δt 趋近 ${minText} 动画`}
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
								commitDt(initial);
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
						const active = toSecantTicks(activeDt) === toSecantTicks(preset);
						return (
							<Button
								key={preset}
								type="button"
								variant="secondary"
								size="sm"
								onClick={() => {
									setPlaying(false);
									commitDt(preset);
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
				<MetricCell label="时间间隔 Δt" value={`${formatNum(activeDt)} s`} />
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
