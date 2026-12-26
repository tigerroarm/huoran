"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { MoonIcon, SunIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
	PUBLIC_DEMO_THEME_STORAGE_KEY,
	type PublicDemoThemeBoots,
	type ThemeMode,
} from "./public-demo-contract";
import { takePublicDemoPreloadTheme } from "./public-demo-preload";

/** 将公开示范课选中的主题类与语义 CSS 变量同步到根元素 <html>。 */
export function applyPublicDemoTheme(
	root: HTMLElement,
	mode: ThemeMode,
	themeBoots: PublicDemoThemeBoots,
): void {
	const { theme, vars } = themeBoots[mode];
	root.classList.toggle("dark", theme.mode === "dark");
	root.classList.toggle("light", theme.mode === "light");
	for (const [name, value] of Object.entries(vars)) {
		root.style.setProperty(name, value);
	}
}

function readStoredMode(): ThemeMode | null {
	try {
		const raw = window.localStorage.getItem(PUBLIC_DEMO_THEME_STORAGE_KEY);
		return raw === "dark" || raw === "light" ? raw : null;
	} catch {
		return null;
	}
}

function writeStoredMode(mode: ThemeMode): void {
	try {
		window.localStorage.setItem(PUBLIC_DEMO_THEME_STORAGE_KEY, mode);
	} catch {
		// 无痕模式或禁用存储时静默退化为当次会话状态。
	}
}

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * 公开示范课专用双主题切换器：
 * - 不依赖 AppearanceProvider，不调用 /api/settings/appearance 或 /api/themes；
 * - 沿用既有 HuoranThemeToggle 的 radiogroup 无障碍契约与 data-testid；
 * - 移动端保证 44px（min-h-11）触控目标，桌面端保持紧凑工具栏高度。
 */
export function PublicDemoThemeToggle({
	initialMode = "light",
	themeBoots,
	className,
}: {
	initialMode?: ThemeMode;
	themeBoots: PublicDemoThemeBoots;
	className?: string;
}) {
	const [mode, setMode] = useState<ThemeMode>(initialMode);
	const lightButtonRef = useRef<HTMLButtonElement>(null);
	const darkButtonRef = useRef<HTMLButtonElement>(null);

	// 挂载后恢复主题：优先消费水合前的提前点击意图，再读浏览器本地选择；
	// 存储不可用时仍由内存意图与首屏脚本保证主题不丢。
	useIsomorphicLayoutEffect(() => {
		const pending = takePublicDemoPreloadTheme();
		const stored = pending ?? readStoredMode();
		if (!stored) return;
		if (stored !== initialMode) setMode(stored);
		applyPublicDemoTheme(document.documentElement, stored, themeBoots);
	}, [initialMode, themeBoots]);

	const selectMode = useCallback((target: ThemeMode) => {
		setMode(target);
		if (typeof document !== "undefined") {
			applyPublicDemoTheme(document.documentElement, target, themeBoots);
		}
		writeStoredMode(target);
	}, [themeBoots]);

	const onKeyDown = useCallback(
		(event: KeyboardEvent<HTMLDivElement>) => {
			if (
				event.key === "ArrowRight" ||
				event.key === "ArrowDown" ||
				event.key === "ArrowLeft" ||
				event.key === "ArrowUp"
			) {
				event.preventDefault();
				const next: ThemeMode = mode === "light" ? "dark" : "light";
				selectMode(next);
				(next === "light" ? lightButtonRef : darkButtonRef).current?.focus();
			}
		},
		[mode, selectMode],
	);

	const activePillClass =
		"bg-[var(--bg-canvas)] text-[var(--text-primary)] border-[var(--border-hairline)] shadow-[var(--shadow-card)]";
	const inactivePillClass =
		"border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]";

	return (
		<div
			role="radiogroup"
			aria-label="外观模式"
			data-testid="huoran-theme-toggle"
			onKeyDown={onKeyDown}
			className={cn(
				"inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-hover)] p-0.5 text-sm font-medium",
				className,
			)}
		>
			<button
				ref={lightButtonRef}
				type="button"
				role="radio"
				aria-checked={mode === "light"}
				data-public-demo-theme="light"
				aria-label="切换至浅色模式"
				title="浅色模式（纸墨）"
				onClick={() => selectMode("light")}
				className={cn(
					"inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1 rounded-md border px-1 text-xs font-medium transition-[color,background-color,border-color,box-shadow] duration-150 sm:min-h-8 sm:min-w-0 sm:gap-1.5 sm:px-3",
					mode === "light" ? activePillClass : inactivePillClass,
				)}
			>
				<SunIcon className="size-4 shrink-0 sm:size-3.5" aria-hidden="true" />
				<span>浅色</span>
			</button>
			<button
				ref={darkButtonRef}
				type="button"
				role="radio"
				aria-checked={mode === "dark"}
				data-public-demo-theme="dark"
				aria-label="切换至深色模式"
				title="深色模式（石墨）"
				onClick={() => selectMode("dark")}
				className={cn(
					"inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1 rounded-md border px-1 text-xs font-medium transition-[color,background-color,border-color,box-shadow] duration-150 sm:min-h-8 sm:min-w-0 sm:gap-1.5 sm:px-3",
					mode === "dark" ? activePillClass : inactivePillClass,
				)}
			>
				<MoonIcon className="size-4 shrink-0 sm:size-3.5" aria-hidden="true" />
				<span>深色</span>
			</button>
		</div>
	);
}
