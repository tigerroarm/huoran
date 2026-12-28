import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { CONFIDENCE_STOPS } from "@/src/core";

/**
 * The confidence RAIL — redesigned as a matte 3-segment capsule matching
 * DESIGN.md (需要重讲 / 有点模糊 / 完全掌握), while keeping the backend
 * CONFIDENCE_STOPS = [0, 30, 50, 70, 90, 100] schema completely untouched.
 *
 * Mapping:
 *   - 需要重讲 (value <= 30)       → stop index 1 (30%)  [--semantic-stuck]
 *   - 有点模糊 (31 <= value <= 70) → stop index 2 (50%)  [neutral matte]
 *   - 完全掌握 (value >= 80)       → stop index 5 (100%) [--semantic-mastered]
 */

export type ConfidenceSegmentKey = "stuck" | "fuzzy" | "mastered";

export interface ConfidenceSegment {
	key: ConfidenceSegmentKey;
	label: string;
	shortLabel: string;
	stopIndex: number;
	stopValue: number;
	description: string;
}

export const CONFIDENCE_SEGMENTS: readonly ConfidenceSegment[] = [
	{
		key: "stuck",
		label: "需要重讲",
		shortLabel: "需要重讲",
		stopIndex: 1,
		stopValue: CONFIDENCE_STOPS[1] ?? 30,
		description: "没太听懂或凭感觉蒙的（30%）",
	},
	{
		key: "fuzzy",
		label: "有点模糊",
		shortLabel: "有点模糊",
		stopIndex: 2,
		stopValue: CONFIDENCE_STOPS[2] ?? 50,
		description: "大概知道，但不够笃定（50%）",
	},
	{
		key: "mastered",
		label: "完全掌握",
		shortLabel: "完全掌握",
		stopIndex: 5,
		stopValue: CONFIDENCE_STOPS[5] ?? 100,
		description: "推理清晰，非常笃定（100%）",
	},
];

export function confidenceSegmentForValue(value: number): ConfidenceSegment {
	if (value <= 30) return CONFIDENCE_SEGMENTS[0]!;
	if (value >= 80) return CONFIDENCE_SEGMENTS[2]!;
	return CONFIDENCE_SEGMENTS[1]!;
}

/** Semantic accent tokens indexed by legacy 6-stop indices (no rainbow gradient). */
export const CONFIDENCE_COLORS: readonly string[] = [
	"var(--semantic-stuck)", // 0
	"var(--semantic-stuck)", // 30
	"var(--text-secondary)", // 50
	"var(--text-primary)", // 70
	"var(--semantic-mastered)", // 90
	"var(--semantic-mastered)", // 100
];

/** The stop ticks: the foreground ink at 35%. */
const RAIL_TICK = "color-mix(in oklab, var(--foreground) 35%, transparent)";

/** Backward-compatible rail paint helper (preserves tests/light-surfaces.test.tsx). */
export function confidenceRailStyle(value: number): CSSProperties {
	const segment = confidenceSegmentForValue(value);
	const fallback = segment.key === "stuck"
		? "var(--semantic-stuck)"
		: segment.key === "mastered"
			? "var(--semantic-mastered)"
			: "var(--text-secondary)";
	const color = CONFIDENCE_COLORS[CONFIDENCE_STOPS.indexOf(value)] ?? fallback;
	return {
		backgroundColor: "var(--background)",
		backgroundImage: [
			`linear-gradient(90deg, ${color} 0%, ${color} ${value}%, transparent ${value}%, transparent 100%)`,
			...[30, 50, 70, 90].map(() => `linear-gradient(90deg, ${RAIL_TICK}, ${RAIL_TICK})`),
		].join(", "),
		backgroundSize: ["100% 100%", "1px 100%", "1px 100%", "1px 100%", "1px 100%"].join(", "),
		backgroundPosition: ["0 0", ...[30, 50, 70, 90].map((p) => `${p}% 0`)].join(", "),
		backgroundRepeat: "no-repeat",
	};
}

/** Read-only 3-segment matte capsule used on AnsweredCard. */
export function ConfidenceRail({ value, className }: { value: number; className?: string }) {
	const active = confidenceSegmentForValue(value);
	return (
		<div
			data-testid="confidence-rail"
			data-confidence-segment={active.key}
			aria-label={`把握程度：${active.label}（${value}%）`}
			className={cn(
				"inline-flex w-full max-w-[20rem] items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-0.5",
				className,
			)}
		>
			{CONFIDENCE_SEGMENTS.map((segment) => {
				const isActive = segment.key === active.key;
				return (
					<span
						key={segment.key}
						data-active={isActive ? "true" : "false"}
						className={cn(
							"flex-1 rounded-full px-2.5 py-1 text-center font-ui text-[12.5px] leading-5 whitespace-nowrap transition-colors",
							!isActive && "text-[var(--text-muted)]",
							isActive && segment.key === "stuck" && "border border-[var(--semantic-stuck)]/30 bg-[var(--semantic-stuck-bg)] font-medium text-[var(--semantic-stuck)]",
							isActive && segment.key === "fuzzy" && "border border-[var(--border-strong)] bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)]",
							isActive && segment.key === "mastered" && "border border-[var(--semantic-mastered)]/30 bg-[var(--semantic-mastered-bg)] font-medium text-[var(--semantic-mastered)]",
						)}
					>
						{segment.shortLabel}
					</span>
				);
			})}
		</div>
	);
}
