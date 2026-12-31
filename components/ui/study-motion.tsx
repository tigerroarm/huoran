"use client";

import { useSyncExternalStore } from "react";
import { motion } from "motion/react";
import { cn } from "@/lib/utils";

/**
 * Short deceleration for interaction feedback, not content or simulated waiting.
 * Match Huoran's existing desktop motion palette (120–200 ms).
 * The CSS and Motion forms intentionally share the same Bézier.
 */
export const STUDY_MOTION_DURATION_MS = 160;
export const STUDY_MOTION_EASE = [0.2, 0.8, 0.2, 1] as const;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function canAnimate() {
	// Fail closed when matchMedia is absent or inaccessible. No animations
	// are required to use the interface, including before hydration.
	try {
		return typeof window !== "undefined"
			&& typeof window.matchMedia === "function"
			&& !window.matchMedia(REDUCED_MOTION).matches;
	} catch {
		return false;
	}
}

function subscribeMotionPreference(onChange: () => void) {
	if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
	let query: MediaQueryList;
	try {
		query = window.matchMedia(REDUCED_MOTION);
	} catch {
		return () => {};
	}
	if (typeof query.addEventListener === "function") {
		query.addEventListener("change", onChange);
		return () => query.removeEventListener("change", onChange);
	}
	query.addListener?.(onChange);
	return () => query.removeListener?.(onChange);
}

function useStudyMotion() {
	return useSyncExternalStore(subscribeMotionPreference, canAnimate, () => false);
}

/**
 * Decorative selected-state surface. Its parent is a relative native
 * button in an isolated group; every button label remains above the
 * marker and update synchronously. Each group passes its own React useId
 * as layoutId, so separate groups never animate toward one another.
 */
export function StudySelectionMarker({
	layoutId,
	className,
}: {
	layoutId: string;
	className?: string;
}) {
	const animate = useStudyMotion();
	const classes = cn(
		"pointer-events-none absolute inset-0 z-0 rounded-md bg-[var(--bg-canvas)]",
		className,
	);
	if (!animate) {
		return <span aria-hidden="true" className={classes} data-study-selection-marker="static" />;
	}
	return (
		<motion.span
			aria-hidden="true"
			className={classes}
			data-study-selection-marker="motion"
			layoutId={layoutId}
			initial={false}
			transition={{ duration: STUDY_MOTION_DURATION_MS / 1000, ease: [...STUDY_MOTION_EASE] }}
		/>
	);
}

/**
 * The bar communicates confirmed completed items, not predicted progress or
 * correctness. The ARIA value and visible count are always authoritative;
 * only the decorative fill interpolates via a compositor transform.
 */
export function StudyCompletionTrack({
	completed,
	total,
	label,
}: {
	completed: number;
	total: number;
	label: string;
}) {
	if (!Number.isSafeInteger(total) || total <= 0) return null;
	const count = Number.isSafeInteger(completed) ? Math.max(0, Math.min(completed, total)) : 0;
	return (
		<div
			role="progressbar"
			aria-label={label}
			aria-valuemin={0}
			aria-valuenow={count}
			aria-valuemax={total}
			aria-valuetext={`已完成 ${count} / ${total}`}
			data-testid="review-completion-track"
			className="mt-2 h-1 overflow-hidden rounded-full bg-[var(--border-hairline)]"
		>
			<div
				aria-hidden="true"
				className="h-full origin-left rounded-full bg-[var(--accent-primary)] motion-safe:transition-transform motion-reduce:transition-none"
				style={{
					transform: `scaleX(${count / total})`,
					transitionDuration: `${STUDY_MOTION_DURATION_MS}ms`,
					transitionTimingFunction: `cubic-bezier(${STUDY_MOTION_EASE.join(", ")})`,
				}}
			/>
		</div>
	);
}
