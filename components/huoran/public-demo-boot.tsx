import { resolveTheme, themeVars } from "@/src/core";
import {
	PUBLIC_DEMO_DARK_THEME_ID,
	PUBLIC_DEMO_LIGHT_THEME_ID,
	type PublicDemoThemeBoot,
	type ThemeMode,
} from "./public-demo-contract";

/**
 * 公开示范课服务端主题启动计算：
 * 仅保留给服务端布局（app/layout.tsx）导入，客户端壳只消费布局下传的两组可序列化主题数据，
 * 避免 @/src/core 通配入口被带入公开首屏客户端包。
 * 纯内存复用 src/core/themes.ts 的内置主题与语义 token 映射，
 * 严禁调用 readThemeBoot() 或读取任何本机磁盘设置。
 */
export function publicDemoThemeBoot(mode: ThemeMode = "light"): PublicDemoThemeBoot {
	const themeId = mode === "dark" ? PUBLIC_DEMO_DARK_THEME_ID : PUBLIC_DEMO_LIGHT_THEME_ID;
	const theme = resolveTheme(themeId);
	return {
		theme,
		vars: themeVars(theme.colors, theme.mode),
	};
}
