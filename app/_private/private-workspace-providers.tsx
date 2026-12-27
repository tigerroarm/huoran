"use client";

import type { ReactNode } from "react";
import type { AppearanceSettings, Theme } from "@/src/core";
import { ServerEventsProvider } from "@/components/server-events";
import { PluginsProvider } from "@/components/plugins";
import { AppearanceProvider } from "@/components/settings/appearance";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import UpdateBanner from "@/components/update-banner";

/**
 * 私人工作台 Provider 树（独立客户端 chunk）：
 * 保持原来的层叠顺序与更新横幅位置；公开示范课不会加载本模块及其依赖。
 */
export function PrivateWorkspaceProviders({
	appearance,
	theme,
	children,
}: {
	appearance: AppearanceSettings | undefined;
	theme: Theme;
	children: ReactNode;
}) {
	return (
		<>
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
		</>
	);
}
