"use client";

import {
	DEMO_ANCHOR_T0,
	DEMO_INITIAL_DT,
	demoAverageVelocity,
	demoDisplacement,
	demoInstantVelocity,
	isDemoDtConverged,
} from "./demo-lesson-data";
import { cn } from "@/lib/utils";

/**
 * 加速小车直道示意图（与 ExplorerWidget 的 secant-tangent 共享同一函数 s(t) = t²）。
 *
 * 关键约束：
 * 1. 纯内联 SVG + 语义 CSS 变量，自动适配浅色（纸墨）与深色（石墨）主题，无硬编码色值。
 * 2. 展示 t = 0, 1, 2 s 的等时距位移跨度，并实时投影 [1, 1 + Δt] 区间位移 Δs 与平均速度。
 */

const TRACK_W = 580;
const TRACK_H = 112;
const TRACK_LEFT = 36;
const TRACK_RIGHT = 544;
const TRACK_SPAN = TRACK_RIGHT - TRACK_LEFT;
const S_MAX = 6.5;
const ROAD_Y = 58;
const MONO_FONT = "var(--font-jetbrains), ui-monospace, monospace";

const DISTANCE_TICKS = [0, 1, 2, 3, 4, 5, 6] as const;
const TIME_GHOSTS = [
	{ t: 0, s: 0, label: "t=0s" },
	{ t: 1, s: 1, label: "t=1s" },
	{ t: 2, s: 4, label: "t=2s" },
] as const;

function mapDistanceX(s: number): number {
	const clamped = Math.min(S_MAX, Math.max(0, s));
	return TRACK_LEFT + (clamped / S_MAX) * TRACK_SPAN;
}

function fmt(value: number): string {
	return Number.isFinite(value) ? value.toFixed(2) : "—";
}

export function DemoCarTrack({ dt }: { dt: number }) {
	const safeDt = Number.isFinite(dt) && dt > 0 ? dt : DEMO_INITIAL_DT;
	const t1 = DEMO_ANCHOR_T0 + safeDt;
	const s0 = demoDisplacement(DEMO_ANCHOR_T0);
	const s1 = demoDisplacement(t1);
	const ds = s1 - s0;
	const avgSpeed = demoAverageVelocity(DEMO_ANCHOR_T0, safeDt);
	const instantSpeed = demoInstantVelocity(DEMO_ANCHOR_T0);
	const converged = isDemoDtConverged(safeDt);

	const x0 = mapDistanceX(s0);
	const x1 = mapDistanceX(s1);
	const intervalTone = converged ? "var(--semantic-mastered)" : "var(--semantic-stuck)";

	const metrics = [
		{ label: "起点时刻", value: "t₀ = 1.00 s · 1.00 m", tone: "text-[var(--accent-primary)]" },
		{ label: "终点位置", value: `t₁ = ${fmt(t1)} s · ${fmt(s1)} m`, tone: "text-[var(--text-primary)]" },
		{
			label: "实时平均速度",
			value: `${fmt(ds)} / ${fmt(safeDt)} = ${fmt(avgSpeed)} m/s`,
			tone: converged ? "text-[var(--semantic-mastered)]" : "text-[var(--semantic-stuck)]",
		},
		{ label: "t = 1 s 瞬时速度", value: `v(1) = ${fmt(instantSpeed)} m/s`, tone: "text-[var(--accent-primary)]" },
	] as const;

	return (
		<div
			data-testid="demo-car-track"
			className="space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
					<span className="font-medium text-[var(--text-primary)]">加速小车直道视角</span>
					<span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
					<span className="font-mono lh-tabular">s(t) = t²</span>
					<span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
					<span>每多 1 秒，走过的距离越来越长</span>
				</div>
				<span
					data-testid="demo-car-avg-speed"
					className={cn(
						"inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-xs font-medium lh-tabular",
						converged
							? "border-[var(--semantic-mastered)]/40 bg-[var(--semantic-mastered-bg)] text-[var(--semantic-mastered)]"
							: "border-[var(--semantic-stuck)]/40 bg-[var(--semantic-stuck-bg)] text-[var(--semantic-stuck)]",
					)}
				>
					平均速度 {fmt(avgSpeed)} m/s
				</span>
			</div>

			<div className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
				<svg
					viewBox={`0 0 ${TRACK_W} ${TRACK_H}`}
					className="block h-auto w-full select-none"
					role="img"
					aria-label={`加速小车直道示意图：在 t₀ = 1.00 秒位置 1.00 米到 t₁ = ${fmt(t1)} 秒位置 ${fmt(s1)} 米之间，位移增量 ${fmt(ds)} 米，实时平均速度 ${fmt(avgSpeed)} 米每秒，t = 1 秒瞬时速度为 ${fmt(instantSpeed)} 米每秒`}
				>
					<line x1={TRACK_LEFT} y1={ROAD_Y} x2={TRACK_RIGHT} y2={ROAD_Y} stroke="var(--border-strong)" strokeWidth="2" strokeLinecap="round" />

					{DISTANCE_TICKS.map((m) => {
						const x = mapDistanceX(m);
						return (
							<g key={m}>
								<line x1={x} y1={ROAD_Y - 4} x2={x} y2={ROAD_Y + 6} stroke="var(--border-strong)" strokeWidth="1.2" />
								<text x={x} y={ROAD_Y + 21} textAnchor="middle" fill="var(--text-muted)" fontSize="11" fontFamily={MONO_FONT} className="lh-tabular">
									{m}m
								</text>
							</g>
						);
					})}

					{TIME_GHOSTS.map((ghost) => {
						const gx = mapDistanceX(ghost.s);
						return (
							<g key={ghost.t}>
								<circle cx={gx} cy={ROAD_Y} r="3" fill="var(--bg-canvas)" stroke="var(--text-muted)" strokeWidth="1.2" />
								<text x={gx} y={ROAD_Y + 37} textAnchor="middle" fill="var(--text-muted)" fontSize="10.5" fontFamily={MONO_FONT} className="lh-tabular">
									{ghost.label}
								</text>
							</g>
						);
					})}

					<line x1={x0} y1={ROAD_Y} x2={x1} y2={ROAD_Y} stroke={intervalTone} strokeWidth="4.5" strokeLinecap="round" />

					{x1 - x0 >= 38 ? (
						<g>
							<line x1={x0} y1={24} x2={x1} y2={24} stroke={intervalTone} strokeWidth="1.2" strokeDasharray="3 3" />
							<text x={(x0 + x1) / 2} y={18} textAnchor="middle" fill={intervalTone} fontSize="11" fontWeight="600" fontFamily={MONO_FONT} className="lh-tabular">
								Δs = {fmt(ds)} m
							</text>
						</g>
					) : (
						<text
							x={Math.min(TRACK_RIGHT - 4, Math.max(TRACK_LEFT + 72, x1))}
							y={18}
							textAnchor={x1 > TRACK_RIGHT - 84 ? "end" : "middle"}
							fill="var(--text-secondary)"
							fontSize="11"
							fontFamily={MONO_FONT}
							className="lh-tabular"
						>
							t₁={fmt(t1)}s · s={fmt(s1)}m
						</text>
					)}

					{/* 起点小车 P：t₀ = 1.00 s */}
					<g transform={`translate(${x0}, ${ROAD_Y - 14})`}>
						<rect x="-12" y="-7" width="24" height="11" rx="3" fill="var(--bg-canvas)" stroke="var(--accent-primary)" strokeWidth="1.6" />
						<circle cx="-6" cy="5.5" r="2.5" fill="var(--accent-primary)" />
						<circle cx="6" cy="5.5" r="2.5" fill="var(--accent-primary)" />
					</g>
					<circle cx={x0} cy={ROAD_Y} r="4.5" fill="var(--accent-primary)" stroke="var(--bg-canvas)" strokeWidth="1.5" />

					{/* 终点小车 Q：t₁ = 1 + Δt */}
					<g transform={`translate(${x1}, ${ROAD_Y - 14})`}>
						<rect x="-13" y="-8" width="26" height="12" rx="3.5" fill={intervalTone} fillOpacity="0.18" stroke={intervalTone} strokeWidth="1.8" />
						<path d="M -7 -8 L -3 -13 L 5 -13 L 9 -8" fill="none" stroke={intervalTone} strokeWidth="1.5" strokeLinejoin="round" />
						<circle cx="-6.5" cy="5.5" r="2.6" fill={intervalTone} />
						<circle cx="6.5" cy="5.5" r="2.6" fill={intervalTone} />
					</g>
					<circle cx={x1} cy={ROAD_Y} r="4.5" fill={intervalTone} stroke="var(--bg-canvas)" strokeWidth="1.5" />
				</svg>
			</div>

			<div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
				{metrics.map((item) => (
					<div key={item.label} className="min-w-0 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2">
						<div className="text-[var(--text-muted)]">{item.label}</div>
						<div className={cn("mt-0.5 truncate font-mono font-medium lh-tabular", item.tone)}>{item.value}</div>
					</div>
				))}
			</div>
		</div>
	);
}
