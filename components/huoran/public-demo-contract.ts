import type { Theme, ThemeMode } from "@/src/core";

export type { Theme, ThemeMode };

/**
 * 公开示范课轻量纯契约模块：
 * 外链常量、主题存储键、可序列化启动类型与受控导航判定会被客户端壳、主题按钮
 * 以及服务端布局共同消费；这里禁止任何运行时 core 导入，避免把 core 通配
 * 入口连带的服务目录与公式库拖入公开首屏客户端包。
 */

/** 公开示范课默认采用豁然纸墨浅色主题，深色采用石墨默认主题。 */
export const PUBLIC_DEMO_LIGHT_THEME_ID = "ivory";
export const PUBLIC_DEMO_DARK_THEME_ID = "default";
export const PUBLIC_DEMO_THEME_STORAGE_KEY = "huoran:public-demo-theme";

/** 公开示范课站内入口与外链契约：下载页、仓库、GitHub 发布页兜底与自托管部署文档。 */
export const PUBLIC_DEMO_REPO_URL = "https://github.com/tigerroarm/huoran";
export const PUBLIC_DEMO_DOWNLOADS_PATH = "/demo/downloads";
export const PUBLIC_DEMO_DESKTOP_RELEASE_URL = `${PUBLIC_DEMO_REPO_URL}/releases/latest`;
export const PUBLIC_DEMO_SELF_HOST_URL = `${PUBLIC_DEMO_REPO_URL}/blob/HEAD/docs/deploy.md`;

export interface PublicDemoThemeBoot {
	theme: Theme;
	vars: Record<string, string>;
}

/** 服务端公共分支动态生成的两组内置主题启动数据，作为可序列化 props 下传给客户端。 */
export interface PublicDemoThemeBoots {
	light: PublicDemoThemeBoot;
	dark: PublicDemoThemeBoot;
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
