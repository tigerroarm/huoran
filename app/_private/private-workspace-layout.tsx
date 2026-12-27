import type { ReactNode } from "react";
import type { AppearanceSettings, Theme } from "@/src/core";
import { PrivateWorkspaceLoader } from "./private-workspace-loader";

/**
 * 私人工作台专属聚合包装（仅服务端模块）：
 * 根布局在公开示范分支返回后才动态加载本文件，公开页面不会触达这里的客户端依赖。
 * 真正的按需客户端分块由下一层 thin client 的 next/dynamic 完成，
 * 因为 Server Component 动态 import Client Component 不会自动拆包。
 */
export function PrivateWorkspaceLayout({
	appearance,
	theme,
	children,
}: {
	appearance: AppearanceSettings | undefined;
	theme: Theme;
	children: ReactNode;
}) {
	return (
		<PrivateWorkspaceLoader appearance={appearance} theme={theme}>
			{children}
		</PrivateWorkspaceLoader>
	);
}
