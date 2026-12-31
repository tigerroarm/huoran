"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
	ArrowLeftIcon,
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
	PUBLIC_DEMO_DOWNLOADS_PATH,
	PUBLIC_DEMO_SELF_HOST_URL,
	type PublicDemoThemeBoots,
} from "./public-demo-contract";
import { PublicDemoThemeToggle } from "./public-demo-theme";
import { PublicDemoOfflineControl } from "./public-demo-offline-control";
import { stopPublicDemoPreload } from "./public-demo-preload";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
export const WebThemeContext = createContext<PublicDemoThemeBoots | null>(null);

interface NavigationNotice {
	kind: "home" | "blocked-private";
	message: string;
}

const HOME_NOTICE: NavigationNotice = {
	kind: "home",
	message: "已回到公开示范课顶部；桌面版与完整功能见「下载豁然」或自托管指南。",
};

const BLOCKED_PRIVATE_NOTICE: NavigationNotice = {
	kind: "blocked-private",
	message: "公开示范课只开放当前体验内容，不提供个人页面与后台 API；桌面版与完整功能见「下载豁然」或自托管指南。",
};

/**
 * 公开示范课隔离外壳：
 * - 零个人上下文依赖（不连接 SSE、不挂载 Sidebar/Plugins/Appearance/UpdateBanner）；
 * - 清晰呈现「公开示范课」、不收密钥与个人数据、学习记录保存在本机，并提供站内「下载豁然」入口；
 * - 下载入口使用普通锚点不预取，仅在显式点击后打开 /demo/downloads；下载页顶部回到示范课且不指回本页；
 * - GitHub 发布页与自托管指南保留为页脚兜底；
 * - 对 children（如独立实现的 DemoLesson）中的「返回首页」及私有路径提供受控导航处理；
 * - 兼顾桌面宽屏与 390px 手机端阅读，所有交互控件满足移动端 44px 触控目标与键盘焦点规范。
 */
export function PublicDemoShell({
	children,
	themeBoots,
}: {
	children: ReactNode;
	themeBoots: PublicDemoThemeBoots;
}) {
	const mainRef = useRef<HTMLElement>(null);
	const [notice, setNotice] = useState<NavigationNotice | null>(null);
	const pathname = usePathname();
	const normalizedPath = pathname?.replace(/\/+$/, "") ?? "";
	const isDownloadsPage = normalizedPath === PUBLIC_DEMO_DOWNLOADS_PATH;
	// 仅公开 /demo/lab 短课页将顶部告知统一为免密钥不存档说明，避免与短课内部重复，原 /demo 与下载页保持不变。
	const isLabPage = normalizedPath === "/demo/lab";
	const isBoardPage = normalizedPath === "/demo/whiteboard";

	// React 子组件已恢复并消费各自意图；外壳挂载时卸载首屏预加载监听并清空状态。
	useIsomorphicLayoutEffect(() => {
		stopPublicDemoPreload();
	}, []);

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

	// 在 <main> 原生捕获阶段处理示范课子树中的受控导航：
	// 早于目标 <a>/按钮与冒泡至根容器的 Next Link React onClick 触发，
	// 通过 preventDefault + stopPropagation 同时阻断浏览器默认跳转与客户端 router.push：
	// - 断网时切课（短课页签/底部切课按钮）与站内 /demo 链接改走整页真实导航，避免 RSC 导航；
	// - DemoLesson 自带的「返回首页」("/") 留在示范课并回到顶部；
	// - 其他私有路由（/settings、/memory 等）给出清晰提示，避免触发代理层拒绝页。
	useEffect(() => {
		const mainEl = mainRef.current;
		if (!mainEl) return;

		const navigateDocument = (href: string, origin: string) => {
			if (typeof window === "undefined") return;
			let targetUrl: string;
			try {
				targetUrl = new URL(href, origin).href;
			} catch {
				return;
			}
			if (typeof window.location?.assign === "function") {
				window.location.assign(targetUrl);
			} else {
				window.location.href = targetUrl;
			}
		};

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
			const origin = typeof window !== "undefined" && window.location?.origin
				? window.location.origin
				: "https://huoran.vercel.app";
			const offline = typeof navigator !== "undefined" && navigator.onLine === false;

			if (offline) {
				const lessonTab = target.closest(
					'[data-testid="demo-lab-tab-ohms-law"], [data-testid="demo-lab-tab-binary-search"]',
				);
				if (lessonTab) {
					const nextLesson = lessonTab.getAttribute("data-testid") === "demo-lab-tab-binary-search"
						? "binary-search"
						: "ohms-law";
					const currentLesson = lessonTab.closest('[data-testid="demo-lab"]')?.getAttribute("data-lesson");
					if (nextLesson === currentLesson) return;
					event.preventDefault();
					event.stopPropagation();
					navigateDocument(`/demo/lab?lesson=${nextLesson}`, origin);
					return;
				}
				const switchOther = target.closest('[data-testid="demo-lab-switch-other"]');
				if (switchOther) {
					const currentLesson = switchOther.closest('[data-testid="demo-lab"]')?.getAttribute("data-lesson");
					const nextLesson = currentLesson === "binary-search" ? "ohms-law" : "binary-search";
					event.preventDefault();
					event.stopPropagation();
					navigateDocument(`/demo/lab?lesson=${nextLesson}`, origin);
					return;
				}
			}

			const anchor = target.closest("a[href]");
			if (!(anchor instanceof HTMLAnchorElement)) return;
			if (anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) {
				return;
			}

			const href = anchor.getAttribute("href");
			if (!href) return;
			if (href === "/" && mainEl.querySelector("[data-web-home]")) return;

			const decision = classifyPublicDemoNavigation(href, origin);
			if (decision === "allow") {
				if (!offline || !href.trim() || href.trim().startsWith("#") || href.trim().startsWith("mailto:")) {
					return;
				}
				let parsed: URL;
				try {
					parsed = new URL(href, origin);
				} catch {
					return;
				}
				if (parsed.origin !== origin) return;
				const targetPath = parsed.pathname.replace(/\/+$/, "") || "/";
				if (targetPath !== "/demo" && !targetPath.startsWith("/demo/")) return;
				// 同一文档内的页内锚点继续交给浏览器与既有预加载逻辑处理。
				if (parsed.hash && typeof window !== "undefined" && window.location?.href) {
					try {
						const current = new URL(window.location.href, origin);
						if (
							current.origin === parsed.origin &&
							current.pathname === parsed.pathname &&
							current.search === parsed.search
						) {
							return;
						}
					} catch {
						// 位置解析失败时按真实导航处理即可。
					}
				}
				event.preventDefault();
				event.stopPropagation();
				navigateDocument(parsed.href, origin);
				return;
			}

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
	}, [scrollToLessonTop, pathname]);

	if (pathname === "/") return <WebThemeContext.Provider value={themeBoots}>{children}</WebThemeContext.Provider>;

	return (
		<div
			data-testid="public-demo-shell"
			className="flex min-h-dvh flex-col overflow-x-clip bg-[var(--bg-shell)] text-[var(--text-primary)]"
		>
			<a
				href="#public-demo-main"
				className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-md focus:border focus:border-[var(--border-strong)] focus:bg-[var(--bg-canvas)] focus:px-4 focus:text-sm focus:font-medium focus:text-[var(--text-primary)] focus:shadow-[var(--shadow-card)]"
			>
				{isDownloadsPage ? "跳至下载内容" : "跳至公开示范课内容"}
			</a>

			<header className="border-b border-[var(--border-hairline)] bg-[var(--bg-shell)]">
				<div className="mx-auto flex w-full max-w-6xl items-center gap-2 px-3 py-2 sm:gap-3 sm:px-6 lg:px-8">
					<div className="flex min-w-0 items-center gap-1.5 sm:gap-3">
						<a
							href="/demo"
							aria-label="豁然 Huoran · 公开示范课"
							className="group inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md text-[var(--text-primary)] sm:min-h-9 sm:gap-2.5"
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
								<span className="mt-1 hidden font-mono text-xs font-medium text-[var(--text-muted)] sm:block">
									Huoran
								</span>
							</span>
						</a>
						{!isDownloadsPage && (<>
							<span aria-hidden="true" className="hidden h-4 w-px shrink-0 bg-[var(--border-hairline)] md:block" />
							<span
								data-testid="public-demo-badge"
								className="hidden shrink-0 items-center rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] md:inline-flex"
							>
								公开示范课
							</span>
						</>)}
					</div>

					{/* 单一主题切换实例与站内下载入口同在首行；窄屏隐藏的次要操作在页脚保留。 */}
					<div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
						<PublicDemoThemeToggle themeBoots={themeBoots} />
						<nav aria-label={isDownloadsPage ? "下载页导航" : "公开示范课操作"} className="flex items-center gap-1.5 sm:gap-2">
							{isDownloadsPage ? (
								<Button
									asChild
									variant="outline"
									size="sm"
									className="min-h-11 gap-1 px-2 text-xs sm:min-h-9 sm:gap-1.5 sm:px-3 sm:text-sm"
								>
									<a
										href="/demo"
										data-testid="public-demo-back-link"
										aria-label="回到公开示范课"
									>
										<ArrowLeftIcon className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />
										<span>回到示范课</span>
									</a>
								</Button>
							) : (
								<>
									<Button
										asChild
										variant="outline"
										size="sm"
										className="hidden min-h-11 sm:inline-flex sm:min-h-9"
									>
										<a
											href={PUBLIC_DEMO_SELF_HOST_URL}
											target="_blank"
											rel="noopener noreferrer"
										>
											<ServerIcon className="size-4 shrink-0" aria-hidden="true" />
											<span>自托管部署</span>
											<ExternalLinkIcon className="size-3.5 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
										</a>
									</Button>
									{/* 站内下载入口使用普通锚点走整页跳转，避免 next/link 在首屏预取或额外请求。 */}
									<Button
										asChild
										variant="default"
										size="sm"
										className="min-h-11 gap-1 px-2 text-xs sm:min-h-9 sm:gap-1.5 sm:px-3 sm:text-sm"
									>
										<a
											href={PUBLIC_DEMO_DOWNLOADS_PATH}
											data-testid="public-demo-downloads-link"
											aria-label="下载豁然"
										>
											<DownloadIcon className="size-3.5 shrink-0 sm:size-4" aria-hidden="true" />
											<span>下载豁然</span>
										</a>
									</Button>
								</>
							)}
						</nav>
					</div>
				</div>
			</header>

			{!isDownloadsPage && <section
				aria-label="公开示范课与数据说明"
				data-testid="public-demo-notice-strip"
				className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
			>
				<div className="mx-auto flex w-full max-w-6xl items-center gap-2 px-3 py-1.5 text-xs leading-relaxed text-[var(--text-secondary)] sm:px-6 lg:px-8">
					<ShieldCheckIcon className="size-4 shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
					<p className="min-w-0 flex-1 text-pretty">
						{isBoardPage ? (
							<>固定例题 · 本页不调用模型、不保存练习记录</>
						) : isLabPage ? (
							<>
								<span className="font-medium text-[var(--text-primary)]">免密钥体验</span>
								{" · 本页练习不存档，不计入个人掌握"}
							</>
						) : (
							<>
								公开示范课：
								<span className="font-medium text-[var(--text-primary)]">不收集模型密钥与个人数据</span>
								，<span className="font-medium text-[var(--text-primary)]">学习记录保存在本机</span>。
							</>
						)}
					</p>
				</div>
			</section>}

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
				className="mx-auto flex w-full max-w-6xl flex-1 min-w-0 flex-col px-3 py-3 outline-none sm:px-6 sm:py-6 lg:px-8"
			>
				{children}
			</main>

			<footer className="border-t border-[var(--border-hairline)] bg-[var(--bg-shell)]">
				<div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2 text-xs text-[var(--text-muted)] sm:px-6 lg:px-8">
					{isDownloadsPage ? (
						<p data-testid="public-demo-notice-strip" className="flex items-start gap-2 py-2 text-[var(--text-secondary)]">
							<ShieldCheckIcon className="size-4 shrink-0" aria-hidden="true" />
							<span>下载页不收集模型密钥与个人数据。桌面版的学习记录保存在本机。</span>
						</p>
					) : <p>豁然 Huoran</p>}
					<div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-1">
						{/* 离线副本控制放在既有页脚，避免增加顶部密度；下载页不展示。 */}
						{!isDownloadsPage && !isBoardPage && <PublicDemoOfflineControl />}
						<div className="flex flex-wrap items-center gap-x-4">
							<a
								href={PUBLIC_DEMO_DESKTOP_RELEASE_URL}
								target="_blank"
								rel="noopener noreferrer"
								data-testid="public-demo-desktop-link"
								className="inline-flex min-h-11 items-center gap-1.5 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] sm:min-h-8"
							>
								<DownloadIcon className="size-3.5 shrink-0" aria-hidden="true" />
								<span>GitHub 发布页</span>
							</a>
							<a
								href={PUBLIC_DEMO_SELF_HOST_URL}
								target="_blank"
								rel="noopener noreferrer"
								data-testid="public-demo-self-host-link"
								className="inline-flex min-h-11 items-center gap-1.5 text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)] sm:min-h-8"
							>
								<ServerIcon className="size-3.5 shrink-0" aria-hidden="true" />
								<span>自托管指南</span>
							</a>
						</div>
					</div>
				</div>
			</footer>
		</div>
	);
}
