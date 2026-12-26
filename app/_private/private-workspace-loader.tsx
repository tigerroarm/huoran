"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";
import type { AppearanceSettings, Theme } from "@/src/core";

// next/dynamic 必须位于 Client Component 内才会生成独立客户端 chunk；
// 保持默认 SSR，私人页面首屏仍由服务端完整渲染 Provider 树。
const PrivateWorkspaceProviders = dynamic(() =>
	import("./private-workspace-providers").then((mod) => mod.PrivateWorkspaceProviders),
);

export function PrivateWorkspaceLoader({
	appearance,
	theme,
	children,
}: {
	appearance: AppearanceSettings | undefined;
	theme: Theme;
	children: ReactNode;
}) {
	return (
		<PrivateWorkspaceProviders appearance={appearance} theme={theme}>
			{children}
		</PrivateWorkspaceProviders>
	);
}
