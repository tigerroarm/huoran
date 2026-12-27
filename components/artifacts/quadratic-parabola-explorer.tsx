"use client";

import { useEffect, useId, useMemo, useState, type ComponentType } from "react";
import { InfoIcon, RotateCcwIcon } from "lucide-react";
import type { StudyUiBlock } from "@/src/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CoordinateChartFrame } from "./explorer-primitives";

/** 二次函数图解参数契约：a 固定 [-2.5, 2.5]（步长 0.1，默认 1），h 固定 [-3, 3]、k 固定 [-4, 4]（步长 0.25）。 */
export const PARABOLA_A_MIN = -2.5;
export const PARABOLA_A_MAX = 2.5;
export const PARABOLA_A_STEP = 0.1;
export const PARABOLA_DEFAULT_A = 1;

export const PARABOLA_H_MIN = -3;
export const PARABOLA_H_MAX = 3;
export const PARABOLA_H_STEP = 0.25;
export const PARABOLA_DEFAULT_H = 0.5;

export const PARABOLA_K_MIN = -4;
export const PARABOLA_K_MAX = 4;
export const PARABOLA_K_STEP = 0.25;
export const PARABOLA_DEFAULT_K = -1.5;

export const PARABOLA_VIEW_X_MIN = -5;
export const PARABOLA_VIEW_X_MAX = 5;
export const PARABOLA_VIEW_Y_MIN = -5;
export const PARABOLA_VIEW_Y_MAX = 5;

export type ParabolaRootKind = "all-reals" | "none" | "double" | "two";

export interface ParabolaRootItem {
	value: number;
	text: string;
	inView: boolean;
	side: "left" | "in" | "right";
}

export interface QuadraticParabolaAnalysis {
	a: number;
	h: number;
	k: number;
	isConstant: boolean;
	formula: string;
	modeLabel: string;
	vertex: { x: number; y: number } | null;
	axisOfSymmetry: number | null;
	rootKind: ParabolaRootKind;
	roots: readonly ParabolaRootItem[];
	rootsApproximate: boolean;
	rootsSummary: string;
	rootsDetail: string;
	outOfViewRoots: readonly ParabolaRootItem[];
	outOfViewNote: string | null;
	shapeSummary: string;
	shapeDetail: string;
	constantNotice: string | null;
}

/** 消除 IEEE 754 负零（-0），确保数值运算与格式化文本中永不出现 -0。 */
export function normalizeZero(value: number): number {
	return Object.is(value, -0) || value === 0 ? 0 : value;
}

/**
 * 与 HTML <input type="range"> 对齐的步长吸附：先裁入 [min, max]，再取最近格点；
 * 正好落在两个格点正中间时向数值较大侧（+∞）取整，并用整数缩放规避浮点除法误差（如 2.55 / 0.1）。
 */
function snapToExactStep(value: number, min: number, max: number, invStep: 10 | 4): number {
	const clamped = Math.min(max, Math.max(min, value));
	const index = Math.floor(clamped * invStep + 0.5);
	const decimals = invStep === 10 ? 1 : 2;
	const snapped = Number((index / invStep).toFixed(decimals));
	return normalizeZero(Math.min(max, Math.max(min, snapped)));
}

/** 规范化开口系数 a：保留显式 0，非法值回退默认 1，范围固定 [-2.5, 2.5]、步长 0.1。 */
export function normalizeParabolaA(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return PARABOLA_DEFAULT_A;
	return snapToExactStep(raw, PARABOLA_A_MIN, PARABOLA_A_MAX, 10);
}

/** 规范化水平平移参数 h：范围固定 [-3, 3]、步长 0.25，默认 0.5。 */
export function normalizeParabolaH(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return PARABOLA_DEFAULT_H;
	return snapToExactStep(raw, PARABOLA_H_MIN, PARABOLA_H_MAX, 4);
}

/** 规范化纵坐标/常数值 k：范围固定 [-4, 4]、步长 0.25，默认 -1.5。 */
export function normalizeParabolaK(raw: unknown): number {
	if (typeof raw !== "number" || !Number.isFinite(raw)) return PARABOLA_DEFAULT_K;
	return snapToExactStep(raw, PARABOLA_K_MIN, PARABOLA_K_MAX, 4);
}

/** 干净格式化数值：按指定精度四舍五入后去除尾随 0，并消除 -0（如 -0.0038 约等于 0 而非 -0）。 */
export function formatCleanNumber(value: number, maxDecimals = 2): string {
	if (!Number.isFinite(value)) return "—";
	const factor = 10 ** maxDecimals;
	const rounded = normalizeZero(Math.round(value * factor) / factor);
	return Number(rounded.toFixed(maxDecimals)).toString();
}

function gcd(x: number, y: number): number {
	let a = Math.abs(x);
	let b = Math.abs(y);
	while (b !== 0) {
		const next = a % b;
		a = b;
		b = next;
	}
	return a || 1;
}

/**
 * 精确判定给定格点参数 (a, k) 下 sqrt(-k / a) 是否为精确有限小数（至多两位小数）。
 * 因为 a = A/10、k = K/4，有 -k/a = (-5K)/(2A)；仅当约分后分子分母均为完全平方数且分母开方整除 4 时，
 * 与 0.25 步长的 h 加减后才不产生截断误差。
 */
function exactRootDelta(a: number, k: number): number | null {
	const scaledA = Math.round(a * 10);
	const scaledK = Math.round(k * 4);
	const num = -5 * scaledK;
	const den = 2 * scaledA;
	if (num === 0 || den === 0 || (num > 0) !== (den > 0)) return null;
	const absNum = Math.abs(num);
	const absDen = Math.abs(den);
	const divisor = gcd(absNum, absDen);
	const rn = absNum / divisor;
	const rd = absDen / divisor;
	const sn = Math.round(Math.sqrt(rn));
	const sd = Math.round(Math.sqrt(rd));
	if (sn * sn !== rn || sd * sd !== rd) return null;
	if (sd !== 1 && sd !== 2 && sd !== 4) return null;
	return sn / sd;
}

function formatFormula(a: number, h: number, k: number): string {
	if (a === 0) return `f(x) = ${formatCleanNumber(k, 2)}`;
	const aText = a === 1 ? "" : a === -1 ? "-" : formatCleanNumber(a, 1);
	const squareTerm = h === 0
		? "x²"
		: h > 0
			? `(x − ${formatCleanNumber(h, 2)})²`
			: `(x + ${formatCleanNumber(Math.abs(h), 2)})²`;
	const kTerm = k === 0
		? ""
		: k > 0
			? ` + ${formatCleanNumber(k, 2)}`
			: ` − ${formatCleanNumber(Math.abs(k), 2)}`;
	return `f(x) = ${aText}${squareTerm}${kTerm}`;
}

/** 格式化近似数值：先消除负零再固定保留两位小数，保证与“保留两位小数”文案及无负零约束一致。 */
function formatApproxNumber(value: number): string {
	if (!Number.isFinite(value)) return "—";
	const rounded = normalizeZero(Math.round(value * 100) / 100);
	return rounded.toFixed(2);
}

function classifyRoot(value: number, approximate: boolean): ParabolaRootItem {
	const clean = normalizeZero(value);
	const inView = clean >= PARABOLA_VIEW_X_MIN - 1e-9 && clean <= PARABOLA_VIEW_X_MAX + 1e-9;
	const side: "left" | "in" | "right" = inView ? "in" : clean < PARABOLA_VIEW_X_MIN ? "left" : "right";
	return {
		value: clean,
		text: approximate ? formatApproxNumber(clean) : formatCleanNumber(clean, 2),
		inView,
		side,
	};
}

/** 统一计算二次函数（含 a = 0 退化为常值函数）的公式、顶点、形态与实根，保证文本与图像完全同源。 */
export function analyzeQuadraticParabola(rawA: unknown, rawH: unknown, rawK: unknown): QuadraticParabolaAnalysis {
	const a = normalizeParabolaA(rawA);
	const h = normalizeParabolaH(rawH);
	const k = normalizeParabolaK(rawK);
	const kText = formatCleanNumber(k, 2);
	const hText = formatCleanNumber(h, 2);
	const formula = formatFormula(a, h, k);

	if (a === 0) {
		const isZeroLine = k === 0;
		return {
			a,
			h,
			k,
			isConstant: true,
			formula,
			modeLabel: `水平常值函数 y = ${kText}`,
			vertex: null,
			axisOfSymmetry: null,
			rootKind: isZeroLine ? "all-reals" : "none",
			roots: [],
			rootsApproximate: false,
			rootsSummary: isZeroLine ? "所有实数都是根" : "无实根",
			rootsDetail: isZeroLine ? "直线 y = 0 与 x 轴完全重合" : `水平直线 y = ${kText} 与 x 轴平行`,
			outOfViewRoots: [],
			outOfViewNote: null,
			shapeSummary: `水平常值函数 y = ${kText}`,
			shapeDetail: "a = 0，不是二次函数",
			constantNotice: isZeroLine
				? "当前 a = 0 且 k = 0，函数退化为水平常值函数 y = 0（与 x 轴重合），没有唯一顶点和对称轴，所有实数都是方程 f(x) = 0 的根。"
				: `当前 a = 0，函数退化为水平常值函数 y = ${kText}，没有唯一顶点和对称轴；直线与 x 轴平行，因此无实根。`,
		};
	}

	const shapeSummary = a > 0 ? "开口向上" : "开口向下";
	const shapeDetail = a > 0 ? `最小值 y = ${kText}` : `最大值 y = ${kText}`;
	const rhs = -k / a;

	if (k === 0) {
		const root = classifyRoot(h, false);
		return {
			a,
			h,
			k,
			isConstant: false,
			formula,
			modeLabel: "顶点式 y = a(x − h)² + k",
			vertex: { x: h, y: 0 },
			axisOfSymmetry: h,
			rootKind: "double",
			roots: [root],
			rootsApproximate: false,
			rootsSummary: `1 个重根：x = ${hText}`,
			rootsDetail: "顶点恰在 x 轴上（与 x 轴相切）",
			outOfViewRoots: [],
			outOfViewNote: null,
			shapeSummary,
			shapeDetail,
			constantNotice: null,
		};
	}

	if (rhs < 0) {
		return {
			a,
			h,
			k,
			isConstant: false,
			formula,
			modeLabel: "顶点式 y = a(x − h)² + k",
			vertex: { x: h, y: k },
			axisOfSymmetry: h,
			rootKind: "none",
			roots: [],
			rootsApproximate: false,
			rootsSummary: "无实根",
			rootsDetail: a > 0 ? "图像整体位于 x 轴上方" : "图像整体位于 x 轴下方",
			outOfViewRoots: [],
			outOfViewNote: null,
			shapeSummary,
			shapeDetail,
			constantNotice: null,
		};
	}

	const exactDelta = exactRootDelta(a, k);
	const delta = exactDelta ?? Math.sqrt(rhs);
	const approximate = exactDelta === null;
	const eq = approximate ? "≈" : "=";
	const r1 = classifyRoot(h - delta, approximate);
	const r2 = classifyRoot(h + delta, approximate);
	const roots = [r1, r2] as const;
	const outOfViewRoots = roots.filter((root) => !root.inView);

	let outOfViewNote: string | null = null;
	if (outOfViewRoots.length === 2) {
		outOfViewNote = `当前图窗显示 x ∈ [${PARABOLA_VIEW_X_MIN}, ${PARABOLA_VIEW_X_MAX}]，两个实根（x₁ ${eq} ${r1.text}、x₂ ${eq} ${r2.text}）均超出图窗范围，图内仅显示该区间内的曲线段。`;
	} else if (outOfViewRoots.length === 1) {
		const outside = outOfViewRoots[0]!;
		const label = outside.side === "left" ? `左根 x₁ ${eq} ${outside.text}` : `右根 x₂ ${eq} ${outside.text}`;
		outOfViewNote = `当前图窗显示 x ∈ [${PARABOLA_VIEW_X_MIN}, ${PARABOLA_VIEW_X_MAX}]，${label} 超出图窗范围（已在边缘以箭头标出方向）。`;
	}

	const rootsDetail = outOfViewRoots.length === 2
		? `两根均在图窗 [${PARABOLA_VIEW_X_MIN}, ${PARABOLA_VIEW_X_MAX}] 外`
		: outOfViewRoots.length === 1
			? `${outOfViewRoots[0]!.side === "left" ? "左根" : "右根"}在图窗 [${PARABOLA_VIEW_X_MIN}, ${PARABOLA_VIEW_X_MAX}] 外`
			: approximate
				? "读数为保留两位小数的近似值"
				: "与 x 轴交点为精确值";

	return {
		a,
		h,
		k,
		isConstant: false,
		formula,
		modeLabel: "顶点式 y = a(x − h)² + k",
		vertex: { x: h, y: k },
		axisOfSymmetry: h,
		rootKind: "two",
		roots,
		rootsApproximate: approximate,
		rootsSummary: `2 个实根：x ${eq} ${r1.text}, ${r2.text}`,
		rootsDetail,
		outOfViewRoots,
		outOfViewNote,
		shapeSummary,
		shapeDetail,
		constantNotice: null,
	};
}

// 移动端保持 44px 触控高度，桌面端保持紧凑易读。
const TOUCH_BUTTON = "min-h-11 sm:min-h-8";
const TOUCH_SLIDER = "lh-slider min-h-11 w-full rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)] sm:min-h-6";

// 坐标轴刻度与标注交由 HTML 12px 层承载，SVG 只保留纯几何绘图与边界余量，避免 320px 窄对话内缩字成 3px。
const SVG_W = 480;
const SVG_H = 264;
const PAD = { top: 12, right: 12, bottom: 12, left: 12 };
const PLOT_W = SVG_W - PAD.left - PAD.right;
const PLOT_H = SVG_H - PAD.top - PAD.bottom;
const TICKS = [-4, -2, 0, 2, 4] as const;

const mapX = (x: number) => PAD.left + ((x - PARABOLA_VIEW_X_MIN) / (PARABOLA_VIEW_X_MAX - PARABOLA_VIEW_X_MIN)) * PLOT_W;
const mapY = (y: number) => PAD.top + PLOT_H - ((y - PARABOLA_VIEW_Y_MIN) / (PARABOLA_VIEW_Y_MAX - PARABOLA_VIEW_Y_MIN)) * PLOT_H;

function buildCurvePath(a: number, h: number, k: number): string {
	if (a === 0) {
		const y = mapY(k).toFixed(2);
		return `M${mapX(PARABOLA_VIEW_X_MIN).toFixed(2)},${y} L${mapX(PARABOLA_VIEW_X_MAX).toFixed(2)},${y}`;
	}
	// 解析求出函数进入绘图区（带少量越界余量以便 clipPath 平滑裁切）的 x 范围，避免暴力夹断 y 造成顶部平线失真。
	const yMargin = 0.6;
	const boundY = a > 0 ? PARABOLA_VIEW_Y_MAX + yMargin : PARABOLA_VIEW_Y_MIN - yMargin;
	const spanSq = Math.max(0, (boundY - k) / a);
	const dx = Math.sqrt(spanSq);
	const startX = Math.max(PARABOLA_VIEW_X_MIN, h - dx);
	const endX = Math.min(PARABOLA_VIEW_X_MAX, h + dx);
	if (endX <= startX) return "";

	const samples = 160;
	const pts: string[] = [];
	for (let i = 0; i <= samples; i++) {
		const x = startX + ((endX - startX) * i) / samples;
		const y = a * (x - h) * (x - h) + k;
		pts.push(`${i === 0 ? "M" : "L"}${mapX(x).toFixed(2)},${mapY(y).toFixed(2)}`);
	}
	return pts.join(" ");
}

function PlainCaption({ text }: { text: string }) {
	return <p className="text-sm leading-6 text-[var(--text-secondary)]">{text}</p>;
}

export interface QuadraticParabolaExplorerProps {
	block: StudyUiBlock;
	/** 正式 ExplorerWidget 注入公式说明渲染器；未注入时只渲染纯文本。 */
	captionRenderer?: ComponentType<{ text: string }>;
}

/**
 * 二次函数顶点式交互图解（preset: "quadratic-parabola"）：纯本地无网络计算。
 * 严谨处理 a = 0 退化为常值函数 y = k、重根、精确/近似两根、超视窗根及双主题/窄屏可读性。
 */
export function QuadraticParabolaExplorer({ block, captionRenderer: Caption = PlainCaption }: QuadraticParabolaExplorerProps) {
	const aId = useId();
	const hId = useId();
	const kId = useId();
	const clipId = useId();

	const initialA = normalizeParabolaA(block.initial);
	const [a, setA] = useState<number>(initialA);
	const [h, setH] = useState<number>(PARABOLA_DEFAULT_H);
	const [k, setK] = useState<number>(PARABOLA_DEFAULT_K);

	// 外部 block.initial 更新时同步恢复对应传入初值（保留显式 0）。
	useEffect(() => {
		setA(initialA);
		setH(PARABOLA_DEFAULT_H);
		setK(PARABOLA_DEFAULT_K);
	}, [initialA]);

	const analysis = useMemo(() => analyzeQuadraticParabola(a, h, k), [a, h, k]);
	const curvePath = useMemo(() => buildCurvePath(analysis.a, analysis.h, analysis.k), [analysis.a, analysis.h, analysis.k]);

	const handleReset = () => {
		setA(initialA);
		setH(PARABOLA_DEFAULT_H);
		setK(PARABOLA_DEFAULT_K);
	};

	const aText = formatCleanNumber(analysis.a, 1);
	const hText = formatCleanNumber(analysis.h, 2);
	const kText = formatCleanNumber(analysis.k, 2);
	const eqSign = analysis.rootsApproximate ? "≈" : "=";

	const visibleRoots = analysis.roots.filter((root) => root.inView);
	const leftOutRoot = analysis.outOfViewRoots.find((root) => root.side === "left") ?? null;
	const rightOutRoot = analysis.outOfViewRoots.find((root) => root.side === "right") ?? null;

	// 顶点标注避开抛物线开口侧与图框上下边缘：优先放开口反侧，|k| >= 2.5 逼近上下边界时翻转到抛物线内部空闲区，
	// 保证 320px 窄容器（约 77px 绘图高）下全参数网格都不裁切也不压住 X 轴刻度。
	const vertexPoint = analysis.vertex ? { cx: mapX(analysis.vertex.x), cy: mapY(analysis.vertex.y) } : null;
	const vertexXPct = vertexPoint ? (vertexPoint.cx / SVG_W) * 100 : 50;
	const vertexYPct = vertexPoint ? (vertexPoint.cy / SVG_H) * 100 : 50;
	const vertexLabelAbove = analysis.a > 0 ? analysis.k <= -2.5 : analysis.k < 2.5;
	const vertexXAnchorClass = analysis.h <= -2
		? "-translate-x-1/4"
		: analysis.h >= 2
			? "-translate-x-3/4"
			: "-translate-x-1/2";
	// 常值函数直线标注放在直线空闲侧，避免靠近顶部边框裁切。
	const constantLineYPct = (mapY(analysis.k) / SVG_H) * 100;
	const constantLabelBelow = analysis.k >= 2.5;

	const yTickItems = TICKS.map((v) => ({
		key: v,
		label: String(v),
		pct: (mapY(v) / SVG_H) * 100,
		// 窄容器仅留对称关键刻度 -4 / 0 / 4，防止 320px 下 5 个纵刻度贴字。
		narrowHidden: Math.abs(v) === 2,
	}));
	const xTickItems = TICKS.map((v) => ({
		key: v,
		label: String(v),
		pct: (mapX(v) / SVG_W) * 100,
		// 窄容器仅留对称关键刻度 -4 / 0 / 4，保持精确位置与充裕横间距。
		narrowHidden: Math.abs(v) === 2,
	}));

	const noticeText = analysis.constantNotice ?? analysis.outOfViewNote;
	const svgAriaLabel = analysis.isConstant
		? `水平常值函数图像：${analysis.formula}，无唯一顶点和对称轴，${analysis.rootsSummary}`
		: `二次函数抛物线图像：${analysis.formula}，顶点 (${hText}, ${kText})，对称轴 x = ${hText}，${analysis.shapeSummary}，${analysis.rootsSummary}`;

	return (
		<div data-testid="explorer-widget" data-preset="quadratic-parabola" className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
					<span data-testid="parabola-formula" className="font-mono text-sm font-semibold text-[var(--text-primary)] lh-tabular">
						{analysis.formula}
					</span>
					<span data-testid="parabola-mode-label" className="text-xs text-[var(--text-muted)]">
						{analysis.modeLabel}
					</span>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={handleReset}
					data-testid="parabola-reset"
					aria-label="重置参数到初始值"
					className={cn(TOUCH_BUTTON, "text-xs text-[var(--text-secondary)]")}
				>
					<RotateCcwIcon className="size-3.5" aria-hidden="true" />
					重置
				</Button>
			</div>

			<div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[var(--text-secondary)]">
				{analysis.isConstant ? (
					analysis.rootKind === "all-reals" ? (
						<span className="inline-flex items-center gap-2">
							<span className="h-0.5 w-4 rounded-full bg-[var(--semantic-mastered)]" aria-hidden="true" />
							<span>水平直线 y = 0（与 x 轴重合，所有实数均为根）</span>
						</span>
					) : (
						<span className="inline-flex items-center gap-2">
							<span className="h-0.5 w-4 rounded-full bg-[var(--text-primary)]" aria-hidden="true" />
							<span>水平直线 y = {kText}（无唯一顶点与对称轴）</span>
						</span>
					)
				) : (
					<>
						<span className="inline-flex items-center gap-2">
							<span className="h-0.5 w-4 rounded-full bg-[var(--text-primary)]" aria-hidden="true" />
							<span>抛物线 f(x)</span>
						</span>
						<span className="inline-flex items-center gap-2">
							<span className="size-2.5 rounded-full bg-[var(--accent-primary)]" aria-hidden="true" />
							<span>
								顶点与对称轴 <span className="font-mono lh-tabular">x = {hText}</span>
							</span>
						</span>
						{analysis.roots.length > 0 && (
							<span className="inline-flex items-center gap-2">
								<span className="size-2.5 rounded-full bg-[var(--semantic-mastered)]" aria-hidden="true" />
								<span>{analysis.rootKind === "double" ? "重根（与 x 轴切点）" : "实根（x 轴交点）"}</span>
							</span>
						)}
					</>
				)}
			</div>

			<CoordinateChartFrame
				cardTestId="parabola-chart-card"
				axisHeaderTestId="parabola-axis-header"
				yTicksTestId="parabola-y-ticks"
				xTicksTestId="parabola-x-ticks"
				yAxisLabel="y"
				xAxisLabel="x"
				yTicks={yTickItems}
				xTicks={xTickItems}
				footer={
					<>
						{/* 超视窗实根采用弹性换行条承载 12px 真实读数，避免 320px 窄图框内左右根标注互撞或被裁切。 */}
						{(leftOutRoot || rightOutRoot) && (
							<div
								data-testid="parabola-out-of-view-bar"
								className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-[var(--border-hairline)] pt-2 font-mono text-xs font-semibold text-[var(--semantic-mastered)] lh-tabular"
							>
								{leftOutRoot ? (
									<span data-testid="parabola-out-of-view-left">
										← x₁ {eqSign} {leftOutRoot.text}
									</span>
								) : (
									<span aria-hidden="true" />
								)}
								{rightOutRoot && (
									<span data-testid="parabola-out-of-view-right" className="ml-auto">
										x₂ {eqSign} {rightOutRoot.text} →
									</span>
								)}
							</div>
						)}

						{/* 窄容器（< @sm）图内只留短 V / y=k 标识，图下同步实时坐标、对称轴与图内交点，拖动即时可读。 */}
						<div
							data-testid="parabola-plot-summary"
							className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border-hairline)] pt-2 font-mono text-xs lh-tabular @sm:hidden"
						>
							{analysis.isConstant ? (
								<span className={cn("font-semibold", analysis.rootKind === "all-reals" ? "text-[var(--semantic-mastered)]" : "text-[var(--text-primary)]")}>
									{analysis.rootKind === "all-reals" ? "y = 0（整条直线与 x 轴重合）" : `y = ${kText}（水平常值函数）`}
								</span>
							) : (
								<>
									<span className="font-semibold text-[var(--accent-primary)]">
										{analysis.rootKind === "double" ? `顶点/重根 V(${hText}, 0)` : `顶点 V(${hText}, ${kText})`}
									</span>
									<span className="text-[var(--text-secondary)]">对称轴 x = {hText}</span>
									{analysis.rootKind === "two" && visibleRoots.length > 0 && (
										<span className="font-semibold text-[var(--semantic-mastered)]">
											交点 x {eqSign} {visibleRoots.map((root) => root.text).join(", ")}
										</span>
									)}
								</>
							)}
						</div>
					</>
				}
			>
				<svg
					data-testid="parabola-svg"
					viewBox={`0 0 ${SVG_W} ${SVG_H}`}
					className="block h-auto w-full select-none"
					role="img"
					aria-label={svgAriaLabel}
				>
					<defs>
						<clipPath id={clipId}>
							<rect x={PAD.left} y={PAD.top} width={PLOT_W} height={PLOT_H} />
						</clipPath>
					</defs>

					{/* 绘图视窗边界：明确 x ∈ [-5, 5]、y ∈ [-5, 5] 范围 */}
					<rect x={PAD.left} y={PAD.top} width={PLOT_W} height={PLOT_H} fill="none" stroke="var(--border-hairline)" strokeWidth="1" vectorEffect="non-scaling-stroke" />

					{/* 坐标网格与主坐标轴 */}
					{TICKS.map((v) => (
						<g key={v}>
							<line
								x1={mapX(v)}
								y1={PAD.top}
								x2={mapX(v)}
								y2={PAD.top + PLOT_H}
								stroke={v === 0 ? "var(--border-strong)" : "var(--border-hairline)"}
								strokeWidth={v === 0 ? 1.4 : 1}
								strokeDasharray={v === 0 ? undefined : "3 4"}
								vectorEffect="non-scaling-stroke"
							/>
							<line
								x1={PAD.left}
								y1={mapY(v)}
								x2={PAD.left + PLOT_W}
								y2={mapY(v)}
								stroke={v === 0 ? "var(--border-strong)" : "var(--border-hairline)"}
								strokeWidth={v === 0 ? 1.4 : 1}
								strokeDasharray={v === 0 ? undefined : "3 4"}
								vectorEffect="non-scaling-stroke"
							/>
						</g>
					))}

					{/* 坐标轴正方向箭头 */}
					<g fill="var(--border-strong)" aria-hidden="true">
						<polygon points={`${PAD.left + PLOT_W},${mapY(0)} ${PAD.left + PLOT_W - 7},${mapY(0) - 3.5} ${PAD.left + PLOT_W - 7},${mapY(0) + 3.5}`} />
						<polygon points={`${mapX(0)},${PAD.top} ${mapX(0) - 3.5},${PAD.top + 7} ${mapX(0) + 3.5},${PAD.top + 7}`} />
					</g>

					{/* 曲线与对称轴（仅在 a ≠ 0 时绘制唯一对称轴，a = 0 时绝不画虚假对称轴） */}
					<g clipPath={`url(#${clipId})`}>
						{!analysis.isConstant && analysis.axisOfSymmetry !== null && (
							<line
								data-testid="parabola-axis-line"
								x1={mapX(analysis.axisOfSymmetry)}
								y1={PAD.top}
								x2={mapX(analysis.axisOfSymmetry)}
								y2={PAD.top + PLOT_H}
								stroke="var(--accent-primary)"
								strokeOpacity="0.48"
								strokeDasharray="4 4"
								strokeWidth="1.4"
								vectorEffect="non-scaling-stroke"
							/>
						)}
						{curvePath && (
							<path
								data-testid={analysis.isConstant && analysis.rootKind === "all-reals" ? "parabola-all-roots-line" : "parabola-curve"}
								d={curvePath}
								fill="none"
								stroke={analysis.isConstant && analysis.rootKind === "all-reals" ? "var(--semantic-mastered)" : "var(--text-primary)"}
								strokeWidth={analysis.isConstant && analysis.rootKind === "all-reals" ? 3 : 2.4}
								strokeLinecap="round"
								vectorEffect="non-scaling-stroke"
							/>
						)}
					</g>

					{/* 超视窗实根在 x 轴左右边界标出绿色方向箭头，具体数值由下方 12px 文本条承载 */}
					{leftOutRoot && (
						<polygon
							aria-hidden="true"
							points={`${PAD.left},${mapY(0)} ${PAD.left + 8},${mapY(0) - 4.5} ${PAD.left + 8},${mapY(0) + 4.5}`}
							fill="var(--semantic-mastered)"
						/>
					)}
					{rightOutRoot && (
						<polygon
							aria-hidden="true"
							points={`${PAD.left + PLOT_W},${mapY(0)} ${PAD.left + PLOT_W - 8},${mapY(0) - 4.5} ${PAD.left + PLOT_W - 8},${mapY(0) + 4.5}`}
							fill="var(--semantic-mastered)"
						/>
					)}

					{/* 离散实根点放在 clipPath 之外，确保恰好落在 x = ±5 边界上的根圆点不被裁半；a = 0 时不画散根 */}
					{analysis.rootKind === "two" && visibleRoots.map((root, idx) => (
						<circle
							key={`root-${idx}`}
							data-testid="parabola-root-point"
							cx={mapX(root.value)}
							cy={mapY(0)}
							r="5.5"
							fill="var(--semantic-mastered)"
							stroke="var(--bg-canvas)"
							strokeWidth="2"
						/>
					))}

					{/* 顶点（a ≠ 0 时绘制；重根时用单点双环合标顶点与重根，不叠加两个实根点） */}
					{!analysis.isConstant && vertexPoint && (
						<g data-testid="parabola-vertex-point">
							{analysis.rootKind === "double" && (
								<circle
									data-testid="parabola-root-point"
									cx={vertexPoint.cx}
									cy={vertexPoint.cy}
									r="8.5"
									fill="none"
									stroke="var(--semantic-mastered)"
									strokeWidth="2.2"
								/>
							)}
							<circle
								cx={vertexPoint.cx}
								cy={vertexPoint.cy}
								r="5.5"
								fill="var(--accent-primary)"
								stroke="var(--bg-canvas)"
								strokeWidth="2"
							/>
						</g>
					)}
				</svg>

				{/* a = 0 常值函数 12px HTML 图内标注：窄容器显示简短 y = k，桌面显示完整语义说明。 */}
				{analysis.isConstant && (
					<span
						data-testid="parabola-constant-label"
						aria-hidden="true"
						style={{ top: `${constantLineYPct.toFixed(2)}%` }}
						className={cn(
							"pointer-events-none absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-sm bg-[var(--bg-canvas)]/90 px-1.5 py-0.5 text-xs font-semibold leading-none lh-tabular",
							constantLabelBelow ? "mt-1.5" : "-mt-1.5 -translate-y-full",
							analysis.rootKind === "all-reals" ? "text-[var(--semantic-mastered)]" : "text-[var(--text-primary)]",
						)}
					>
						<span className="font-mono @sm:hidden">y = {kText}</span>
						<span className="hidden @sm:inline">
							{analysis.rootKind === "all-reals" ? "y = 0（整条直线与 x 轴重合）" : `y = ${kText}（水平常值函数）`}
						</span>
					</span>
				)}

				{/* 顶点 12px HTML 标注：窄容器显示短标识 V 配图下同步文本，桌面保持完整坐标标注。 */}
				{!analysis.isConstant && vertexPoint && (
					<span
						data-testid="parabola-vertex-label"
						aria-hidden="true"
						style={{ left: `${vertexXPct.toFixed(2)}%`, top: `${vertexYPct.toFixed(2)}%` }}
						className={cn(
							"pointer-events-none absolute whitespace-nowrap rounded-sm bg-[var(--bg-canvas)]/90 px-1 py-0.5 font-mono text-xs font-semibold leading-none text-[var(--accent-primary)] lh-tabular",
							vertexXAnchorClass,
							vertexLabelAbove ? "-mt-1.5 -translate-y-full" : "mt-1.5",
						)}
					>
						<span className="@sm:hidden">V</span>
						<span className="hidden @sm:inline">
							{analysis.rootKind === "double" ? `顶点/重根 (${hText}, 0)` : `(${hText}, ${kText})`}
						</span>
					</span>
				)}
			</CoordinateChartFrame>

			{/* 参数滑块区：移动端 44px 触控高度，窄屏单列，桌面三列对齐 */}
			<div className="grid gap-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 sm:grid-cols-3">
				<div className="space-y-1">
					<div className="flex items-center justify-between gap-2 text-xs">
						<label htmlFor={aId} className="font-medium text-[var(--text-secondary)]">
							{analysis.isConstant ? "系数 a（常值）" : "开口系数 a"}
						</label>
						<span data-testid="parabola-value-a" className="font-mono font-semibold text-[var(--text-primary)] lh-tabular">
							{aText}
						</span>
					</div>
					<input
						id={aId}
						type="range"
						data-testid="parabola-slider-a"
						min={PARABOLA_A_MIN}
						max={PARABOLA_A_MAX}
						step={PARABOLA_A_STEP}
						value={analysis.a}
						aria-label={`调节开口系数 a，范围 ${PARABOLA_A_MIN} 到 ${PARABOLA_A_MAX}，步长 ${PARABOLA_A_STEP}`}
						aria-valuetext={analysis.isConstant ? "0（水平常值函数）" : aText}
						onChange={(e) => setA(normalizeParabolaA(Number(e.target.value)))}
						className={TOUCH_SLIDER}
					/>
				</div>

				<div className="space-y-1">
					<div className="flex items-center justify-between gap-2 text-xs">
						<label htmlFor={hId} className="font-medium text-[var(--text-secondary)]">
							{analysis.isConstant ? "参数 h（a = 0 不生效）" : "对称轴 h"}
						</label>
						<span
							data-testid="parabola-value-h"
							className={cn(
								"font-mono font-semibold lh-tabular",
								analysis.isConstant ? "text-[var(--text-muted)]" : "text-[var(--text-primary)]",
							)}
						>
							{hText}
						</span>
					</div>
					<input
						id={hId}
						type="range"
						data-testid="parabola-slider-h"
						min={PARABOLA_H_MIN}
						max={PARABOLA_H_MAX}
						step={PARABOLA_H_STEP}
						value={analysis.h}
						aria-label={`调节水平参数 h，范围 ${PARABOLA_H_MIN} 到 ${PARABOLA_H_MAX}，步长 ${PARABOLA_H_STEP}`}
						aria-valuetext={analysis.isConstant ? `${hText}（当前 a 为 0，不影响函数值）` : hText}
						onChange={(e) => setH(normalizeParabolaH(Number(e.target.value)))}
						className={TOUCH_SLIDER}
					/>
				</div>

				<div className="space-y-1">
					<div className="flex items-center justify-between gap-2 text-xs">
						<label htmlFor={kId} className="font-medium text-[var(--text-secondary)]">
							{analysis.isConstant ? "常数值 k" : "顶点纵坐标 k"}
						</label>
						<span data-testid="parabola-value-k" className="font-mono font-semibold text-[var(--text-primary)] lh-tabular">
							{kText}
						</span>
					</div>
					<input
						id={kId}
						type="range"
						data-testid="parabola-slider-k"
						min={PARABOLA_K_MIN}
						max={PARABOLA_K_MAX}
						step={PARABOLA_K_STEP}
						value={analysis.k}
						aria-label={`调节纵坐标 k，范围 ${PARABOLA_K_MIN} 到 ${PARABOLA_K_MAX}，步长 ${PARABOLA_K_STEP}`}
						aria-valuetext={kText}
						onChange={(e) => setK(normalizeParabolaK(Number(e.target.value)))}
						className={TOUCH_SLIDER}
					/>
				</div>
			</div>

			{/* 读数条：窄屏单列避免挤压裁字，桌面三列等分；无实根使用中性样式，不视为错误 */}
			<div className="grid grid-cols-1 gap-px overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--border-hairline)] sm:grid-cols-3">
				<div className="bg-[var(--bg-canvas)] px-3.5 py-2.5">
					<div className="text-xs text-[var(--text-muted)]">
						{analysis.isConstant ? "顶点与对称轴" : "顶点 (h, k) · 对称轴"}
					</div>
					<div
						data-testid="parabola-vertex-readout"
						className={cn(
							"mt-0.5 text-sm font-semibold lh-tabular",
							analysis.isConstant ? "text-[var(--text-primary)]" : "font-mono text-[var(--accent-primary)]",
						)}
					>
						{analysis.isConstant ? "无唯一顶点与对称轴" : `(${hText}, ${kText})`}
					</div>
					<div className="mt-0.5 text-xs text-[var(--text-secondary)] lh-tabular">
						{analysis.isConstant ? "常值函数每点纵坐标相等" : <span className="font-mono">对称轴 x = {hText}</span>}
					</div>
				</div>

				<div className="bg-[var(--bg-canvas)] px-3.5 py-2.5">
					<div className="text-xs text-[var(--text-muted)]">{analysis.isConstant ? "函数形态" : "开口与极值"}</div>
					<div data-testid="parabola-shape-readout" className="mt-0.5 text-sm font-semibold text-[var(--text-primary)] lh-tabular">
						{analysis.shapeSummary}
					</div>
					<div className="mt-0.5 text-xs text-[var(--text-secondary)] lh-tabular">{analysis.shapeDetail}</div>
				</div>

				<div className="bg-[var(--bg-canvas)] px-3.5 py-2.5">
					<div className="text-xs text-[var(--text-muted)]">实根（f(x) = 0）</div>
					<div
						data-testid="parabola-roots-readout"
						className={cn(
							"mt-0.5 text-sm font-semibold lh-tabular",
							analysis.rootKind === "none" ? "text-[var(--text-primary)]" : "text-[var(--semantic-mastered)]",
						)}
					>
						{analysis.rootsSummary}
					</div>
					<div className="mt-0.5 text-xs text-[var(--text-secondary)] lh-tabular">{analysis.rootsDetail}</div>
				</div>
			</div>

			{noticeText && (
				<p
					role="status"
					aria-live="polite"
					data-testid="parabola-notice"
					className="flex items-start gap-2 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs leading-5 text-[var(--text-secondary)]"
				>
					<InfoIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
					<span>{noticeText}</span>
				</p>
			)}

			{block.caption && <Caption text={block.caption} />}
		</div>
	);
}
