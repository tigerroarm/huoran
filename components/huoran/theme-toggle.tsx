"use client";

import { useState } from "react";
import { MoonIcon, SunIcon } from "lucide-react";
import { useAppearance } from "@/components/settings/appearance";
import { cn } from "@/lib/utils";

const LIGHT_THEME_ID = "ivory";
const DARK_THEME_ID = "default";

/** 一键浅色（暖白哑光）/ 深色（黑曜石哑光）双模式切换器，实时更新并持久化到外观设置。 */
export function HuoranThemeToggle({ compact = false, className }: { compact?: boolean; className?: string }) {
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

	return (
		<div
			role="group"
			aria-label="外观模式"
			data-testid="huoran-theme-toggle"
			className={cn(
				"inline-flex items-center rounded-lg border border-border bg-background/70 p-0.5 text-[11.5px]",
				className,
			)}
		>
			<button
				type="button"
				aria-pressed={resolvedMode === "light"}
				title="浅色模式（暖白哑光）"
				disabled={pending}
				onClick={() => void selectMode("light")}
				className={cn(
					"inline-flex items-center justify-center gap-1 rounded-[6px] transition-colors",
					compact ? "px-2 py-1" : "px-2.5 py-1",
					resolvedMode === "light"
						? "bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
						: "text-muted-foreground hover:text-foreground",
				)}
			>
				<SunIcon className="size-3.5" />
				{!compact && <span>浅色</span>}
			</button>
			<button
				type="button"
				aria-pressed={resolvedMode === "dark"}
				title="深色模式（黑曜石哑光）"
				disabled={pending}
				onClick={() => void selectMode("dark")}
				className={cn(
					"inline-flex items-center justify-center gap-1 rounded-[6px] transition-colors",
					compact ? "px-2 py-1" : "px-2.5 py-1",
					resolvedMode === "dark"
						? "bg-card text-foreground shadow-[0_1px_2px_rgba(0,0,0,0.28)]"
						: "text-muted-foreground hover:text-foreground",
				)}
			>
				<MoonIcon className="size-3.5" />
				{!compact && <span>深色</span>}
			</button>
		</div>
	);
}
