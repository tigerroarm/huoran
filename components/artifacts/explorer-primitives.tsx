import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** 交互图解共享的无状态工具、响应式坐标系外壳与读数格，保持纯 UI、不引入 Markdown 或重型渲染依赖。 */

export interface ChartTickItem {
	key: string | number;
	label: string;
	/** 刻度在 SVG 对应轴向上的百分比位置（与绘图坐标 mapX/mapY 同源）。 */
	pct: number;
	/** 窄容器（< @sm）是否隐藏该中间刻度，以防 320px/390px 下贴字或重叠。 */
	narrowHidden?: boolean;
	/** 首尾贴边标记，避免最左/最右 X 刻度在窄容器边缘被裁切。 */
	edge?: "start" | "end";
}

export interface CoordinateChartFrameProps {
	cardTestId: string;
	axisHeaderTestId: string;
	yTicksTestId: string;
	xTicksTestId: string;
	yAxisLabel: string;
	xAxisLabel: string;
	yTicks: readonly ChartTickItem[];
	xTicks: readonly ChartTickItem[];
	/** Y 轴刻度列宽，按最大刻度字符数选择，避免窄屏浪费绘图宽度或换行。 */
	yAxisWidth?: "narrow" | "standard";
	/** 绘图区内容：纯几何 SVG 与定位在绘图区内的 HTML 标注层。 */
	children: ReactNode;
	/** 紧贴坐标轴下方的实时读数条或超视窗方向条（与 SVG 同卡）。 */
	footer?: ReactNode;
}

/**
 * 响应式坐标系外壳：用容器查询（@container / @sm = 384px）+ HTML 12px 刻度替代 SVG 内 <text>，
 * 确保 320px/390px 窄对话（约 194px/264px 图框）下刻度与轴名恒为清晰 12px，不随 SVG 等比缩至 3px。
 */
export function CoordinateChartFrame({
	cardTestId,
	axisHeaderTestId,
	yTicksTestId,
	xTicksTestId,
	yAxisLabel,
	xAxisLabel,
	yTicks,
	xTicks,
	yAxisWidth = "standard",
	children,
	footer,
}: CoordinateChartFrameProps) {
	return (
		<div
			data-testid={cardTestId}
			className="@container overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5 @sm:p-3.5"
		>
			<div
				data-testid={axisHeaderTestId}
				className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 font-mono text-xs text-[var(--text-secondary)]"
			>
				<span>{yAxisLabel}</span>
				<span>{xAxisLabel}</span>
			</div>
			<div
				className={cn(
					"grid items-stretch gap-x-1.5",
					yAxisWidth === "narrow"
						? "grid-cols-[1.25rem_minmax(0,1fr)] @sm:grid-cols-[1.75rem_minmax(0,1fr)]"
						: "grid-cols-[1.75rem_minmax(0,1fr)]",
				)}
			>
				<div
					data-testid={yTicksTestId}
					aria-hidden="true"
					className="relative select-none font-mono text-xs leading-none text-[var(--text-muted)] lh-tabular"
				>
					{yTicks.map((tick) => (
						<span
							key={tick.key}
							style={{ top: `${tick.pct.toFixed(2)}%` }}
							className={cn(
								"absolute right-0 -translate-y-1/2 whitespace-nowrap",
								tick.narrowHidden && "hidden @sm:inline",
							)}
						>
							{tick.label}
						</span>
					))}
				</div>
				<div className="relative min-w-0">{children}</div>
				<div
					data-testid={xTicksTestId}
					aria-hidden="true"
					className="relative col-start-2 mt-1.5 h-4 select-none font-mono text-xs leading-none text-[var(--text-muted)] lh-tabular"
				>
					{xTicks.map((tick) => (
						<span
							key={tick.key}
							style={tick.edge ? undefined : { left: `${tick.pct.toFixed(2)}%` }}
							className={cn(
								"absolute top-0 whitespace-nowrap",
								tick.edge === "start" && "left-0",
								tick.edge === "end" && "right-0",
								!tick.edge && "-translate-x-1/2",
								tick.narrowHidden && "hidden @sm:inline",
							)}
						>
							{tick.label}
						</span>
					))}
				</div>
			</div>
			{footer}
		</div>
	);
}

export function roundToStep(value: number, step: number, min: number, max: number): number {
	const safeStep = step > 0 ? step : 0.05;
	const clamped = Math.min(max, Math.max(min, value));
	const snapped = Math.round((clamped - min) / safeStep) * safeStep + min;
	return Number(Math.min(max, Math.max(min, snapped)).toFixed(4));
}

export function formatNum(value: number, digits = 2): string {
	return Number.isFinite(value) ? value.toFixed(digits) : "—";
}

export function prefersReducedMotion(): boolean {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
	return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function MetricCell({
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
			<div className="text-xs text-[var(--text-muted)]">{label}</div>
			<div
				data-testid={testId}
				className={cn(
					"mt-0.5 font-mono text-sm font-semibold lh-tabular transition-colors",
					tone === "accent" && "text-[var(--accent-primary)]",
					tone === "stuck" && "text-[var(--semantic-stuck)]",
					tone === "mastered" && "text-[var(--semantic-mastered)]",
					!tone && "text-[var(--text-primary)]",
				)}
			>
				{value}
				{badge && <span className="ml-1.5 text-xs font-normal">{badge}</span>}
			</div>
		</div>
	);
}
