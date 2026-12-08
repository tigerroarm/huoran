import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeftIcon, BookOpenIcon, BrainIcon, SettingsIcon } from "lucide-react";
import { HuoranBrand } from "./brand";
import { SidebarToggle } from "@/components/sidebar";

const TABS = [
	{ href: "/", label: "工作台" },
	{ href: "/handbooks", label: "智能讲义" },
	{ href: "/memory", label: "学习记忆" },
] as const;

/** 子页面共用的纸面外壳：左侧是全局侧栏开关，右侧是三个主入口。 */
export function HuoranPageShell({
	active,
	children,
}: {
	active: "/handbooks" | "/memory";
	children: ReactNode;
}) {
	return (
		<div className="lh-paper lh-grain relative min-h-dvh overflow-x-hidden">
			<div className="relative z-10">
				<header className="mx-auto flex w-full max-w-[1180px] items-center gap-4 px-6 py-6 md:px-10">
					<SidebarToggle />
					<HuoranBrand />
					<nav aria-label="主导航" className="ml-6 hidden items-center gap-1 md:flex">
						{TABS.map((tab) => (
							<Link
								key={tab.href}
								href={tab.href}
								className={`rounded-full px-3.5 py-1.5 text-[13px] transition-colors ${
									tab.href === active
										? "bg-card text-foreground shadow-sm"
										: "text-muted-foreground hover:text-foreground"
								}`}
							>
								{tab.label}
							</Link>
						))}
					</nav>
					<div className="ml-auto flex items-center gap-1">
						<Link
							href="/handbooks"
							className="hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
						>
							<BookOpenIcon className="size-3.5" /> 讲义
						</Link>
						<Link
							href="/memory"
							className="hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-[12.5px] text-muted-foreground transition-colors hover:text-foreground sm:inline-flex"
						>
							<BrainIcon className="size-3.5" /> 记忆
						</Link>
						<Link
							href="/settings"
							aria-label="设置"
							className="grid size-8 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<SettingsIcon className="size-4" />
						</Link>
					</div>
				</header>

				<main className="mx-auto w-full max-w-[1180px] px-6 pb-24 pt-10 md:px-10 md:pt-16">{children}</main>

				<footer className="mx-auto flex w-full max-w-[1180px] items-center justify-between px-6 pb-10 text-[11.5px] text-muted-foreground md:px-10">
					<span>豁然 · 把不会的地方，讲到豁然开朗。</span>
					<Link href="/atlas" className="inline-flex items-center gap-1.5 hover:text-foreground">
						<ArrowLeftIcon className="size-3" /> 知识地图
					</Link>
				</footer>
			</div>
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
		<div className="flex flex-col gap-6 border-b border-border/70 pb-8 md:flex-row md:items-end md:justify-between">
			<div className="max-w-[640px]">
				<p className="lh-kicker">{kicker}</p>
				<h1 className="lh-display mt-3 text-[34px] text-foreground md:text-[42px]">{title}</h1>
				<p className="mt-3 text-[14px] leading-7 text-muted-foreground">{description}</p>
			</div>
			{actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
		</div>
	);
}
