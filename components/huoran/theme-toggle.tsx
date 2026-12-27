"use client";

import { useState } from "react";
import { MoonIcon, SunIcon } from "lucide-react";
import { useAppearance } from "@/components/settings/appearance";
import { cn } from "@/lib/utils";

const LIGHT_THEME_ID = "ivory";
const DARK_THEME_ID = "default";

/** 一键浅色（暖白哑光）/ 深色（黑曜石哑光）双模式切换器，实时更新并持久化到外观设置。 */
export function HuoranThemeToggle({
	compact = false,
	fullWidth = false,
	className,
}: {
	compact?: boolean;
	fullWidth?: boolean;
	className?: string;
}) {
	const { delta, resolvedMode, onAppearanceChange } = useAppearance();
	const [pending, setPending] = useState(false);

	const selectMode = async (target: "light" | "dark") => {
		if (pending || resolvedMode === target) return;
		const nextTheme = target === "light" ? LIGHT_THEME_ID : DARK_THEME_ID;
		const previous = delta;
		const nextDelta = { ...(delta ?? {}), theme: nextTheme };
		onAppearanceChange(nextDelta);
		setPending(true);
		try {
			const res = await fetch("/api/settings/appearance", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(nextDelta),
			});
			if (!res.ok) onAppearanceChange(previous);
		} catch {
			onAppearanceChange(previous);
		} finally {
			setPending(false);
		}
	};

	const activePillClass =
		"bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-hairline)] shadow-[0_1px_2px_rgba(0,0,0,0.06)]";
	const inactivePillClass =
		"border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]";

	return (
		<div
			role="radiogroup"
			aria-label="外观模式"
			data-testid="huoran-theme-toggle"
			className={cn(
				"inline-flex items-center gap-0.5 rounded-[10px] bg-[var(--bg-hover)] p-0.5 text-[13px] font-medium",
				fullWidth && "flex w-full",
				className,
			)}
		>
			<button
				type="button"
				role="radio"
				aria-checked={resolvedMode === "light"}
				aria-label="切换至浅色模式"
				title="浅色模式（暖白哑光）"
				disabled={pending}
				onClick={() => void selectMode("light")}
				className={cn(
					"inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border transition-[color,background-color,border-color,box-shadow] duration-150 disabled:opacity-60",
					fullWidth ? "flex-1 py-1.5" : compact ? "size-8 p-0" : "px-3 py-1",
					resolvedMode === "light" ? activePillClass : inactivePillClass,
				)}
			>
				<SunIcon className="size-3.5 shrink-0" />
				{!compact && <span>浅色</span>}
			</button>
			<button
				type="button"
				role="radio"
				aria-checked={resolvedMode === "dark"}
				aria-label="切换至深色模式"
				title="深色模式（黑曜石哑光）"
				disabled={pending}
				onClick={() => void selectMode("dark")}
				className={cn(
					"inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[8px] border transition-[color,background-color,border-color,box-shadow] duration-150 disabled:opacity-60",
					fullWidth ? "flex-1 py-1.5" : compact ? "size-8 p-0" : "px-3 py-1",
					resolvedMode === "dark" ? activePillClass : inactivePillClass,
				)}
			>
				<MoonIcon className="size-3.5 shrink-0" />
				{!compact && <span>深色</span>}
			</button>
		</div>
	);
}
