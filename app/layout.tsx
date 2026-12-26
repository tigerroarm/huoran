import type { Metadata } from "next";
import { JetBrains_Mono, Noto_Sans_SC, Noto_Serif_SC, Source_Sans_3 } from "next/font/google";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import { PublicDemoShell } from "@/components/huoran/public-demo-shell";
import { publicDemoThemeBoot } from "@/components/huoran/public-demo-boot";
import * as serverSurface from "@/src/server";
import {
	SITE_DESCRIPTION,
	SITE_KEYWORDS,
	SITE_NAME,
	SITE_TITLE,
	SITE_URL,
} from "@/src/core";

// Geist is served locally in globals.css; Source Sans 3 remains selectable.
// Noto Sans SC provides CJK glyphs, JetBrains Mono provides code, and the
// optional editorial title stack uses CMU Serif + Noto Serif SC.
// CJK faces use preload: false so Next emits unicode-range slices without
// stalling initial load or rejecting missing CJK-named preload subsets.
const ui = JetBrains_Mono({ subsets: ["latin"], variable: "--font-jetbrains" });
const prose = Source_Sans_3({ subsets: ["latin"], variable: "--font-sans3" });
const notoSerifSC = Noto_Serif_SC({
	subsets: ["latin"],
	weight: ["600", "700"],
	display: "swap",
	preload: false,
	variable: "--font-noto-serif-sc",
});
const notoSansSC = Noto_Sans_SC({
	subsets: ["latin"],
	weight: ["400", "500", "600", "700"],
	display: "swap",
	preload: false,
	variable: "--font-noto-sans-sc",
});

export const metadata: Metadata = {
	metadataBase: new URL(SITE_URL),
	title: {
		default: SITE_TITLE,
		template: `%s · ${SITE_NAME}`,
	},
	description: SITE_DESCRIPTION,
	keywords: SITE_KEYWORDS,
	applicationName: SITE_NAME,
	category: "education",
	alternates: { canonical: "/" },
	robots: {
		index: true,
		follow: true,
		googleBot: {
			index: true,
			follow: true,
			"max-image-preview": "large",
			"max-snippet": -1,
			"max-video-preview": -1,
		},
	},
	openGraph: {
		type: "website",
		locale: "zh_CN",
		siteName: SITE_NAME,
		url: "/",
		title: SITE_TITLE,
		description: SITE_DESCRIPTION,
		images: [{
			url: "/og.png",
			width: 1200,
			height: 630,
			alt: "豁然 Huoran · 开源学习 Harness 与 AI 教学平台",
		}],
	},
	twitter: {
		card: "summary_large_image",
		title: SITE_TITLE,
		description: SITE_DESCRIPTION,
		images: ["/og.png"],
	},
};

type PublicDemoServerSurface = typeof serverSurface & {
	isPublicDemo?: () => boolean;
};

/**
 * 判定当前请求是否处于公开示范模式：
 * 优先调用主代理在 `@/src/server` 导出的 `isPublicDemo()`；
 * 在后端分支尚未合并前的独立开发阶段，按同一环境变量契约回退判断。
 */
function isPublicDemoMode(): boolean {
	const candidate = (serverSurface as PublicDemoServerSurface)["isPublicDemo"];
	if (typeof candidate === "function") {
		return candidate();
	}
	return process.env.LH_PUBLIC_DEMO === "1" || process.env.VERCEL === "1";
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
	// The theme is server-rendered — its class AND its color variables —
	// so no first frame ever shows the wrong theme. connection(): the
	// record and the theme files are per-machine disk state — without it a
	// prerendered route (settings) would bake the BUILD machine's record.
	// 公开示范模式同样保留 connection()，避免运行期环境变量被静态预渲染固化。
	await connection();
	const fontClasses = `${ui.variable} ${prose.variable} ${notoSerifSC.variable} ${notoSansSC.variable}`;

	// 公开示范模式严格隔离：跳过 readThemeBoot() 与一切个人上下文 Provider、
	// 插件、侧栏、更新横幅和 SSE /api，仅复用既有主题 token 与 Noto/Geist 字体。
	if (isPublicDemoMode()) {
		const { theme, vars } = publicDemoThemeBoot("light");
		return (
			<html
				lang="zh-CN"
				className={`${theme.mode} ${fontClasses}`}
				style={vars as React.CSSProperties}
				suppressHydrationWarning
			>
				<body className="min-h-dvh antialiased">
					<PublicDemoShell>{children}</PublicDemoShell>
				</body>
			</html>
		);
	}

	const { appearance, theme, vars } = serverSurface.readThemeBoot();
	return (
		<html
			lang="zh-CN"
			className={`${theme.mode} ${fontClasses}`}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<body className="min-h-dvh antialiased">
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
		</body>
		</html>
	);
}
