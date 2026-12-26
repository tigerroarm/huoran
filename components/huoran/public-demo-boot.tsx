import { resolveTheme, themeVars, type Theme, type ThemeMode } from "@/src/core";

/**
 * 公开示范课纯同构配置与纯函数（无 "use client"）：
 * 供 Server Component（app/layout.tsx）与 Client Component 共用，
 * 避免在服务端调用 client boundary 导出的函数。
 */

/** 公开示范课默认采用豁然纸墨浅色主题，深色采用石墨默认主题。 */
export const PUBLIC_DEMO_LIGHT_THEME_ID = "ivory";
export const PUBLIC_DEMO_DARK_THEME_ID = "default";
export const PUBLIC_DEMO_THEME_STORAGE_KEY = "huoran:public-demo-theme";

/** 公开示范课外链契约：指向仓库、最新桌面版发布页与自托管部署文档。 */
export const PUBLIC_DEMO_REPO_URL = "https://github.com/tigerroarm/huoran";
export const PUBLIC_DEMO_DESKTOP_RELEASE_URL = `${PUBLIC_DEMO_REPO_URL}/releases/latest`;
export const PUBLIC_DEMO_SELF_HOST_URL = `${PUBLIC_DEMO_REPO_URL}/blob/HEAD/docs/deploy.md`;

export interface PublicDemoThemeBoot {
	theme: Theme;
	vars: Record<string, string>;
}

/**
 * 纯内存计算公开示范课首屏主题与 CSS 变量：
 * 严禁调用 readThemeBoot() 或读取任何本机磁盘设置，
 * 直接复用 src/core/themes.ts 的内置主题与语义 token 映射。
 */
export function publicDemoThemeBoot(mode: ThemeMode = "light"): PublicDemoThemeBoot {
	const themeId = mode === "dark" ? PUBLIC_DEMO_DARK_THEME_ID : PUBLIC_DEMO_LIGHT_THEME_ID;
	const theme = resolveTheme(themeId);
	return {
		theme,
		vars: themeVars(theme.colors, theme.mode),
	};
}

export type PublicDemoNavigationDecision = "allow" | "home" | "blocked-private";

/**
 * 公开模式受控导航判定：
 * - 放行外部链接、页内锚点、mailto 与 /demo（含子路径与查询串）；
 * - 将根路径 / 识别为 "home"（例如 DemoLesson 自带的「返回首页」），避免触发代理重定向；
 * - 将其他站内私有路径识别为 "blocked-private"，避免落入代理层禁止的个人页面或 API。
 */
export function classifyPublicDemoNavigation(
	href: string,
	currentOrigin = "https://huoran.vercel.app",
): PublicDemoNavigationDecision {
	const trimmed = href.trim();
	if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("mailto:")) {
		return "allow";
	}

	let parsed: URL;
	try {
		parsed = new URL(trimmed, currentOrigin);
	} catch {
		return "allow";
	}

	if (parsed.origin !== currentOrigin) {
		return "allow";
	}

	const normalizedPath = parsed.pathname.replace(/\/+$/, "") || "/";
	if (normalizedPath === "/demo" || normalizedPath.startsWith("/demo/")) {
		return "allow";
	}
	if (normalizedPath === "/") {
		return "home";
	}
	return "blocked-private";
}
