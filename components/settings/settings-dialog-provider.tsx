"use client";
/**
 * 轻量且无环的全局设置弹层宿主 Provider。
 *
 * 关键约束：
 * - `AppShell`（位于 `components/sidebar.tsx`）在首屏 SSR 期间就会挂载本 Provider。
 * - 完整设置面板 `settings-dialog.tsx` 依赖插件系统、Markdown/提示词编辑器等重模块，
 *   与 `sidebar`/`plugins`/`dictation` 共同构成长环；因此本文件只保留运行期常驻的
 *   Context 与订阅 Provider，并通过 `React.lazy` 在用户实际打开设置后才按需加载
 *   `SettingsDialog`，彻底断开冷启动 SSR 静态环路与异步模块 TDZ，同时不禁用 SSR。
 */

import { Suspense, lazy, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useInteractionLayers, type CloseOutcome } from "@/components/interaction-layers";
import { ChatGPTUIProvider } from "./chatgpt-connection.tsx";
import { NativeSubscriptionUIProvider } from "./subscription-connections.tsx";
import {
	DialogContext,
	WriteOrderContext,
	createSettingsWriteOrder,
	type SettingsSectionId,
} from "./settings-dialog-context.tsx";

// 仅在 show 为 true（用户或宿主事件显式打开设置）后才触发动态加载，
// 不在首屏 SSR 或初始水合阶段静态求值重型设置面板及其插件/Markdown 依赖树。
const LazySettingsDialog = lazy(() =>
	import("./settings-dialog.tsx").then((mod) => ({ default: mod.SettingsDialog })),
);

/** AppShell-level mount: the sidebar row and the mod+, chord call this.
 *  `open(section)` lands the dialog on a specific section (the first-run
 *  setup flow deep-links to Keys when no provider key exists yet). */
export function SettingsDialogProvider({
	children,
}: {
	children: ReactNode;
}) {
	const interactions = useInteractionLayers();
	const layerId = useId();
	const writeOrder = useRef(createSettingsWriteOrder());
	const [show, setShow] = useState(false);
	const [landOn, setLandOn] = useState<SettingsSectionId>("keys");
	const [landOnRow, setLandOnRow] = useState<string | null>(null);
	const [navigationRequest, setNavigationRequest] = useState(0);
	const open = useCallback((section?: string, row?: string) => {
		// Returning to this singleton is a bounded request, not a forced pop.
		// Controlled layers may accept closure before React commits it.
		if (interactions.getLayer(layerId) && interactions.popTo(layerId) !== "closed") return;
		interactions.invalidateOpening();
		setNavigationRequest(request => request + 1);
		setLandOn(section ? section as SettingsSectionId : "keys");
		setLandOnRow(row ?? null);
		setShow(true);
	}, [interactions, layerId]);
	const close = useCallback((): CloseOutcome => { setShow(false); return "closed"; }, []);
	useEffect(() => window.lh?.onOpenSettings?.((section) => open(section)), [open]);
	useEffect(() => {
		// Linkedom test windows have no location. The real browser always does.
		const href = window.location?.href;
		if (!href) return;
		const url = new URL(href);
		if (url.searchParams.get("settings") !== "1") return;
		open();
		url.searchParams.delete("settings");
		const next = `${url.pathname}${url.search}${url.hash}`;
		window.history?.replaceState(null, "", next);
	}, [open]);
	useEffect(() => {
		const onPluginSettings = (event: Event) => {
			const pluginId: unknown = (event as CustomEvent<unknown>).detail;
			if (typeof pluginId === "string") open(`plugin:${pluginId}`);
		};
		window.addEventListener("lh:open-plugin-settings", onPluginSettings);
		return () => window.removeEventListener("lh:open-plugin-settings", onPluginSettings);
	}, [open]);
	return (
		<ChatGPTUIProvider><NativeSubscriptionUIProvider><WriteOrderContext.Provider value={writeOrder}><DialogContext.Provider value={{ open }}>
			{children}
			{show && (
				<Suspense fallback={null}>
					<LazySettingsDialog
						onClose={close}
						initialSection={landOn}
						initialRow={landOnRow}
						navigationRequest={navigationRequest}
						layerId={layerId}
					/>
				</Suspense>
			)}
		</DialogContext.Provider></WriteOrderContext.Provider></NativeSubscriptionUIProvider></ChatGPTUIProvider>
	);
}
