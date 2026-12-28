"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeftIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { HuoranBrand } from "./brand";
import { PAGE_SECTION_LABELS, type HuoranPageSection } from "./navigation";
import { HuoranSettingsButton } from "./settings-button";
import { HuoranThemeToggle } from "./theme-toggle";
import { SidebarToggle, useSidebar } from "@/components/sidebar";

export type { HuoranPageSection };

/**
 * 子页面共用的实底哑光外壳：
 * - 侧栏展开时保持极简面包屑顶栏；
 * - 折叠或窄屏（移动端）时露出紧凑品牌、主题切换与设置入口，并保证 44px 触控热区；
 * - 支持 /courses /materials /review /mistakes /demo /classroom /handbooks /memory，
 *   其中 /demo 明确标识为免密钥示范课。
 */
export function HuoranPageShell({
	active,
	rightSlot,
	children,
}: {
	active: HuoranPageSection;
	rightSlot?: ReactNode;
	children: ReactNode;
}) {
	const { open, overlay } = useSidebar();
	const showCompactChrome = !open || overlay;
	const sectionLabel = PAGE_SECTION_LABELS[active];

	return (
		<div data-page-section={active} className="min-h-dvh overflow-x-hidden bg-[var(--bg-shell)]">
			<header className="border-b border-[var(--border-hairline)] bg-[var(--bg-shell)]">
				<div
					className={cn(
						"mx-auto flex w-full max-w-[1360px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-4 md:h-13 md:px-8",
						overlay ? "min-h-14 py-1.5" : "h-13",
					)}
				>
					{/* 侧栏展开时 SidebarToggle 自带 -mr-3，保留 gap-3 与其抵消；窄屏收起态收紧间距并隐藏竖线，保证 320px 页名不截断为「复…」。 */}
					<div className={cn("flex min-w-0 items-center", open ? "gap-3" : "gap-1.5 sm:gap-3")}>
						<SidebarToggle />
						{showCompactChrome && (
							<>
								<HuoranBrand compact />
								<span aria-hidden="true" className="hidden h-4 w-px bg-[var(--border-hairline)] sm:block" />
							</>
						)}
						<span data-testid="page-shell-section" className="truncate text-sm font-medium text-[var(--text-primary)] sm:text-base">
							{sectionLabel}
						</span>
						{active === "/demo" && (
							<span
								data-testid="page-shell-demo-note"
								className="hidden shrink-0 text-xs text-[var(--text-muted)] sm:inline"
							>
								无需配置密钥
							</span>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-1 sm:gap-2">
						{rightSlot}
						{showCompactChrome && (
							<>
								<HuoranThemeToggle compact className={overlay ? "[&_button]:size-11" : undefined} />
								<span className={overlay ? "inline-flex [&_button]:size-11" : "inline-flex"}>
									<HuoranSettingsButton />
								</span>
							</>
						)}
					</div>
				</div>
			</header>

			{/* /review 采用更紧凑的主区留白，让手机开页尽快进入题干与选项，其余页面维持既有节奏。 */}
			<main
				className={cn(
					"mx-auto w-full max-w-[1360px]",
					active === "/review"
						? "px-4 pb-16 pt-3 sm:px-5 md:px-8 md:pt-5"
						: "px-5 pb-20 pt-8 md:px-8 md:pt-12",
				)}
			>
				{children}
			</main>

			<footer className="mx-auto flex w-full max-w-[1360px] flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] px-5 py-6 text-xs text-[var(--text-muted)] md:px-8">
				<span>豁然 · 把不会的地方，讲到豁然开朗。</span>
				<Link
					href="/"
					className={cn(
						"inline-flex items-center gap-1.5 transition-colors hover:text-[var(--text-primary)]",
						overlay && "min-h-11 px-2",
					)}
				>
					<ArrowLeftIcon className="size-3.5" /> 返回首页
				</Link>
			</footer>
		</div>
	);
}

/** 页面标题区：小标签 + 中文衬线大标题 + 一句人话说明。 */
export function HuoranPageHeader({
	compact = false,
	kicker,
	title,
	description,
	actions,
}: {
	compact?: boolean;
	kicker: string;
	title: string;
	description: string;
	actions?: ReactNode;
}) {
	if (compact) return (
		<header className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2">
			<h1 className="font-ui text-2xl font-semibold text-balance md:text-3xl">{title}</h1>
			{actions}
			<p className="lh-reading col-span-full text-sm text-[var(--text-secondary)]">{description}</p>
		</header>
	);
	return (
		<div className="flex flex-col gap-6 border-b border-[var(--border-hairline)] pb-8 md:flex-row md:items-end md:justify-between">
			<div className="max-w-[680px]">
				<p className="lh-kicker">{kicker}</p>
				<h1 className="lh-display mt-2.5 text-[32px] text-foreground md:text-[38px]">{title}</h1>
				<p className="mt-3 text-[15px] leading-[1.72] text-muted-foreground">{description}</p>
			</div>
			{actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
		</div>
	);
}
