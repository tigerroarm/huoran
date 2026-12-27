import { cn } from "@/lib/utils";

/** 交互图解共享的无状态工具与读数格，保持纯 UI、不引入 Markdown 或重型渲染依赖。 */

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
