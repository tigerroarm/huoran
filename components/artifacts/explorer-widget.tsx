"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { BinarySearchExplorer } from "@/components/artifacts/binary-search-explorer";
import { OhmsLawExplorer } from "@/components/artifacts/ohms-law-explorer";
import { SecantTangentExplorer } from "@/components/artifacts/secant-tangent-explorer";
import { MetricCell, formatNum, prefersReducedMotion, roundToStep } from "@/components/artifacts/explorer-primitives";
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
			return <QuadraticParabolaExplorer block={block} />;
		default:
			return <SecantTangentExplorer block={block} captionRenderer={ExplorerCaption} />;
	}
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
