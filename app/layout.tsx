import type { Metadata } from "next";
import { JetBrains_Mono, Noto_Sans_SC, Noto_Serif_SC, Source_Sans_3 } from "next/font/google";
import { connection } from "next/server";
import "katex/dist/katex.min.css";
import "./globals.css";
import { PublicDemoShell } from "@/components/huoran/public-demo-shell";
import { publicDemoThemeBoot } from "@/components/huoran/public-demo-boot";
import { PUBLIC_DEMO_PRELOAD_SCRIPT } from "@/components/huoran/public-demo-preload";
import { isPublicDemo, readThemeBoot } from "@/src/server";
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

const BASE_METADATA: Metadata = {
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

// 仅公开示范模式输出主屏幕 manifest 入口；私人部署不暴露公开站点安装信息。
export async function generateMetadata(): Promise<Metadata> {
	await connection();
	return isPublicDemo()
		? { ...BASE_METADATA, manifest: "/demo/manifest.webmanifest" }
		: BASE_METADATA;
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
	if (isPublicDemo()) {
		// 公开首屏仅按内置主题动态生成浅/深两组 CSS vars：服务端渲染浅色首帧，
		// 同时把两组可序列化数据传给客户端壳，供主题按钮零运行时 core 依赖切换。
		const themeBoots = {
			light: publicDemoThemeBoot("light"),
			dark: publicDemoThemeBoot("dark"),
		};
		const { theme, vars } = themeBoots.light;
		return (
			<html
				lang="zh-CN"
				className={`${theme.mode} ${fontClasses}`}
				style={vars as React.CSSProperties}
				suppressHydrationWarning
			>
				<body className="min-h-dvh antialiased">
					{/* 静态受控预加载监听先于公开壳解析：仅用固定白名单语义属性，不拼接服务端数据。 */}
					<script
						data-public-demo-preload="true"
						dangerouslySetInnerHTML={{ __html: PUBLIC_DEMO_PRELOAD_SCRIPT }}
					/>
					<PublicDemoShell themeBoots={themeBoots}>{children}</PublicDemoShell>
				</body>
			</html>
		);
	}

	// 公开模式已在上方返回；私人主题记录与专属服务端包装仅在私人分支按需加载，
	// 公开示范首屏不解析或初始化任何个人工作区模块。
	const { appearance, theme, vars } = readThemeBoot();
	const { PrivateWorkspaceLayout } = await import("./_private/private-workspace-layout");
	return (
		<html
			lang="zh-CN"
			className={`${theme.mode} ${fontClasses}`}
			style={vars as React.CSSProperties}
			suppressHydrationWarning
		>
			<body className="min-h-dvh antialiased">
				<PrivateWorkspaceLayout appearance={appearance} theme={theme}>
					{children}
				</PrivateWorkspaceLayout>
			</body>
		</html>
	);
}
