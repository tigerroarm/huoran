"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeftIcon } from "lucide-react";
import { HuoranBrand } from "./brand";
import { HuoranSettingsButton } from "./settings-button";
import { HuoranThemeToggle } from "./theme-toggle";
import { SidebarToggle, useSidebar } from "@/components/sidebar";

const SECTION_LABEL: Record<"/handbooks" | "/memory", string> = {
	"/handbooks": "智能讲义",
	"/memory": "学习记忆",
};

/** 子页面共用的实底哑光外壳：侧栏展开时保持极简面包屑顶栏，折叠或窄屏时自动露出紧凑品牌与主题切换。 */
export function HuoranPageShell({
	active,
	rightSlot,
	children,
}: {
	active: "/handbooks" | "/memory";
	rightSlot?: ReactNode;
	children: ReactNode;
}) {
	const { open, overlay } = useSidebar();
	const showCompactChrome = !open || overlay;

	return (
		<div className="min-h-dvh overflow-x-hidden bg-[var(--bg-shell)]">
			<header className="border-b border-[var(--border-hairline)] bg-[var(--bg-shell)]">
				<div className="mx-auto flex h-13 w-full max-w-[1360px] items-center justify-between gap-3 px-5 md:px-8">
					<div className="flex min-w-0 items-center gap-3">
						<SidebarToggle />
						{showCompactChrome && (
							<>
								<HuoranBrand compact />
								<span aria-hidden="true" className="h-4 w-px bg-[var(--border-hairline)]" />
							</>
						)}
						<span className="truncate text-[14.5px] font-medium text-[var(--text-primary)]">
							{SECTION_LABEL[active]}
						</span>
					</div>
					<div className="flex shrink-0 items-center gap-2">
						{rightSlot}
						{showCompactChrome && (
							<>
								<HuoranThemeToggle compact />
								<HuoranSettingsButton />
							</>
						)}
					</div>
				</div>
			</header>

			<main className="mx-auto w-full max-w-[1360px] px-5 pb-20 pt-8 md:px-8 md:pt-12">{children}</main>

			<footer className="mx-auto flex w-full max-w-[1360px] items-center justify-between border-t border-[var(--border-hairline)] px-5 py-6 text-[13px] text-[var(--text-muted)] md:px-8">
				<span>豁然 · 把不会的地方，讲到豁然开朗。</span>
				<Link href="/" className="inline-flex items-center gap-1.5 transition-colors hover:text-[var(--text-primary)]">
					<ArrowLeftIcon className="size-3.5" /> 返回工作台
				</Link>
			</footer>
		</div>
	);
}

/** 页面标题区：小标签 + 中文衬线大标题 + 一句人话说明。 */
export function HuoranPageHeader({
	kicker,
	title,
	description,
	actions,
}: {
	kicker: string;
	title: string;
	description: string;
	actions?: ReactNode;
}) {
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
