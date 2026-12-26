"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
	DownloadIcon,
	ExternalLinkIcon,
	InfoIcon,
	ServerIcon,
	ShieldCheckIcon,
	XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	classifyPublicDemoNavigation,
	PUBLIC_DEMO_DESKTOP_RELEASE_URL,
	PUBLIC_DEMO_SELF_HOST_URL,
} from "./public-demo-boot";
import { PublicDemoThemeToggle } from "./public-demo-theme";

interface NavigationNotice {
	kind: "home" | "blocked-private";
	message: string;
}

const HOME_NOTICE: NavigationNotice = {
	kind: "home",
	message: "当前为公开示范课，已回到示范课顶部；个人工作台与完整功能请下载桌面版或自托管使用。",
};

const BLOCKED_PRIVATE_NOTICE: NavigationNotice = {
	kind: "blocked-private",
	message: "公开示范课仅开放当前示范内容，不提供个人页面与后台 API；完整工作台请下载桌面版或自托管。",
};

/**
 * 公开示范课隔离外壳：
 * - 零个人上下文依赖（不连接 SSE、不挂载 Sidebar/Plugins/Appearance/UpdateBanner）；
 * - 清晰呈现「公开示范课」、不收密钥与个人数据、学习数据保存在本机，并提供桌面版下载与自托管入口；
 * - 对 children（如独立实现的 DemoLesson）中的「返回首页」及私有路径提供受控导航处理；
 * - 兼顾桌面宽屏与 390px 手机端阅读，所有交互控件满足移动端 44px 触控目标与键盘焦点规范。
 */
export function PublicDemoShell({ children }: { children: ReactNode }) {
	const mainRef = useRef<HTMLElement>(null);
	const [notice, setNotice] = useState<NavigationNotice | null>(null);

	useEffect(() => {
		if (!notice) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setNotice(null);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [notice]);

	const scrollToLessonTop = useCallback(() => {
		if (typeof window !== "undefined") {
			const reducedMotion =
				typeof window.matchMedia === "function" &&
				window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			window.scrollTo?.({ top: 0, behavior: reducedMotion ? "auto" : "smooth" });
		}
		mainRef.current?.focus({ preventScroll: true });
	}, []);

	// 在 <main> 原生捕获阶段拦截示范课子树中的受限站内链接：
	// 早于目标 <a> 与冒泡至根容器的 next/link React onClick 触发，
	// 通过 preventDefault + stopPropagation 同时阻断浏览器跳转与客户端 router.push：
	// - DemoLesson 自带的「返回首页」("/") 留在示范课并回到顶部；
	// - 其他私有路由（/settings、/memory 等）给出清晰提示，避免触发代理层拒绝页。
	useEffect(() => {
		const mainEl = mainRef.current;
		if (!mainEl) return;

		const handleCaptureClick = (rawEvent: Event) => {
			const event = rawEvent as MouseEvent;
			if (
				event.defaultPrevented ||
				event.button !== 0 ||
				event.metaKey ||
				event.ctrlKey ||
				event.shiftKey ||
				event.altKey
			) {
				return;
			}

			const target = event.target;
			if (!(target instanceof Element)) return;
			const anchor = target.closest("a[href]");
			if (!(anchor instanceof HTMLAnchorElement)) return;
			if (anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) {
				return;
			}

			const href = anchor.getAttribute("href");
			if (!href) return;

			const origin = typeof window !== "undefined" && window.location?.origin
				? window.location.origin
				: "https://huoran.vercel.app";
			const decision = classifyPublicDemoNavigation(href, origin);
			if (decision === "allow") return;

			event.preventDefault();
			event.stopPropagation();
			if (decision === "home") {
				setNotice(HOME_NOTICE);
				scrollToLessonTop();
				return;
			}
			setNotice(BLOCKED_PRIVATE_NOTICE);
		};

		mainEl.addEventListener("click", handleCaptureClick, true);
		return () => mainEl.removeEventListener("click", handleCaptureClick, true);
	}, [scrollToLessonTop]);

	return (
		<div
			data-testid="public-demo-shell"
			className="flex min-h-dvh flex-col overflow-x-clip bg-[var(--bg-shell)] text-[var(--text-primary)]"
		>
			<a
				href="#public-demo-main"
				className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:border focus:border-[var(--border-strong)] focus:bg-[var(--bg-canvas)] focus:px-4 focus:text-sm focus:font-medium focus:text-[var(--text-primary)] focus:shadow-[var(--shadow-card)]"
			>
				跳至公开示范课内容
			</a>

			<header className="border-b border-[var(--border-hairline)] bg-[var(--bg-shell)]">
				<div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-3 gap-y-2.5 px-4 py-3 sm:flex-nowrap sm:gap-4 sm:px-6 lg:px-8">
					<div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
						<Link
							href="/demo"
							aria-label="豁然 Huoran · 公开示范课"
							className="group inline-flex min-h-11 items-center gap-2.5 rounded-md text-[var(--text-primary)] sm:min-h-9"
						>
							<span
								aria-hidden="true"
								className="relative grid size-8 shrink-0 place-items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] font-title text-base font-semibold leading-none text-[var(--text-primary)] shadow-[var(--shadow-card)] transition-[border-color,color] duration-150 group-hover:border-[var(--accent-primary)] group-hover:text-[var(--accent-primary)]"
							>
								<span className="pointer-events-none absolute right-1 top-1 size-1.5 rounded-full bg-[var(--accent-primary)]" />
								<span>豁</span>
							</span>
							<span className="flex min-w-0 flex-col leading-none">
								<span className="font-title text-base font-semibold text-[var(--text-primary)]">
									豁然
								</span>
								<span className="mt-1 font-mono text-xs font-medium text-[var(--text-muted)]">
									Huoran
								</span>
							</span>
						</Link>
						<span aria-hidden="true" className="h-4 w-px shrink-0 bg-[var(--border-hairline)]" />
						<span
							data-testid="public-demo-badge"
							className="inline-flex shrink-0 items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)]"
						>
							公开示范课
						</span>
					</div>

					{/* 单一主题切换实例：窄屏位于首行右侧，桌面端自然排布在操作按钮左侧，避免重复控件与状态分叉。 */}
					<div className="flex shrink-0 items-center sm:ml-auto">
						<PublicDemoThemeToggle />
					</div>

					<nav
						aria-label="公开示范课操作"
						className="flex w-full items-center gap-2 sm:w-auto sm:shrink-0"
					>
						<Button
							asChild
							variant="outline"
							size="sm"
							className="min-h-11 flex-1 sm:min-h-9 sm:flex-none"
						>
							<a
								href={PUBLIC_DEMO_SELF_HOST_URL}
								target="_blank"
								rel="noopener noreferrer"
								data-testid="public-demo-self-host-link"
							>
								<ServerIcon className="size-4 shrink-0" aria-hidden="true" />
								<span>自托管部署</span>
								<ExternalLinkIcon className="size-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
							</a>
						</Button>
						<Button
							asChild
							variant="default"
							size="sm"
							className="min-h-11 flex-1 sm:min-h-9 sm:flex-none"
						>
							<a
								href={PUBLIC_DEMO_DESKTOP_RELEASE_URL}
								target="_blank"
								rel="noopener noreferrer"
								data-testid="public-demo-desktop-link"
							>
								<DownloadIcon className="size-4 shrink-0" aria-hidden="true" />
								<span>下载桌面版</span>
							</a>
						</Button>
					</nav>
				</div>
			</header>

			<section
				aria-label="公开示范课与数据说明"
				data-testid="public-demo-notice-strip"
				className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
			>
				<div className="mx-auto flex w-full max-w-6xl items-start gap-2.5 px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)] sm:items-center sm:px-6 lg:px-8">
					<ShieldCheckIcon
						className="mt-0.5 size-4 shrink-0 text-[var(--text-muted)] sm:mt-0"
						aria-hidden="true"
					/>
					<p className="min-w-0 flex-1 text-pretty">
						<span className="font-medium text-[var(--text-primary)]">公开示范课</span>
						：仅用于体验豁然的讲解与练习流程，
						<span className="font-medium text-[var(--text-primary)]">不收集模型密钥与个人数据</span>
						。正式使用时，笔记、卡点、讲义与学习记录均
						<span className="font-medium text-[var(--text-primary)]">保存在本机</span>
						，可下载桌面版或按文档自托管。
					</p>
				</div>
			</section>

			{notice && (
				<div
					role="status"
					aria-live="polite"
					data-testid="public-demo-nav-notice"
					data-notice-kind={notice.kind}
					className="border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
				>
					<div className="mx-auto flex w-full max-w-6xl items-start justify-between gap-3 px-4 py-2.5 text-sm text-[var(--text-secondary)] sm:items-center sm:px-6 lg:px-8">
						<div className="flex min-w-0 flex-1 items-start gap-2 sm:items-center">
							<InfoIcon
								className="mt-0.5 size-4 shrink-0 text-[var(--accent-primary)] sm:mt-0"
								aria-hidden="true"
							/>
							<p className="min-w-0 flex-1 text-pretty text-xs sm:text-sm">
								{notice.message}
							</p>
						</div>
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-label="关闭导航提示"
							onClick={() => setNotice(null)}
							className="min-h-11 min-w-11 shrink-0 sm:min-h-8 sm:min-w-8"
						>
							<XIcon className="size-4" aria-hidden="true" />
						</Button>
					</div>
				</div>
			)}

			<main
				id="public-demo-main"
				ref={mainRef}
				tabIndex={-1}
				className="mx-auto flex w-full max-w-6xl flex-1 min-w-0 flex-col px-4 py-6 outline-none sm:px-6 sm:py-8 lg:px-8"
			>
				{children}
			</main>

			<footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-shell)]">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-2 px-4 py-5 text-xs text-[var(--text-muted)] sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6 lg:px-8">
					<p className="text-pretty">
						豁然 Huoran · 公开示范课不收集密钥与个人数据，完整学习数据保存在本机。
					</p>
					<div className="flex flex-wrap items-center gap-4">
						<a
							href={PUBLIC_DEMO_DESKTOP_RELEASE_URL}
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex min-h-11 items-center gap-1.5 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] sm:min-h-8"
						>
							<DownloadIcon className="size-3.5 shrink-0" aria-hidden="true" />
							<span>桌面版下载</span>
						</a>
						<a
							href={PUBLIC_DEMO_SELF_HOST_URL}
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex min-h-11 items-center gap-1.5 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] sm:min-h-8"
						>
							<ServerIcon className="size-3.5 shrink-0" aria-hidden="true" />
							<span>自托管指南</span>
						</a>
					</div>
				</div>
			</footer>
		</div>
	);
}
