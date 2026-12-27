"use client";
/**
 * 轻量且严格无环的设置弹层上下文模块。
 *
 * 关键约束：
 * - 本文件只能依赖 `react` 以及纯类型导入（`import type`），禁止新增任何本地运行时依赖。
 * - `sidebar`、`dictation`、`command-palette`、`keyboard-shortcuts`、`plugin-view`
 *   以及 `huoran/settings-button` 都只需要调用 `useSettingsDialog()`；
 *   将这些上下文与写序权威（WriteOrderContext / DialogContext / createSettingsWriteOrder）
 *   独立为无环叶子模块后，冷启动 SSR 不会把重型 `settings-dialog.tsx` 拉进循环依赖，
 *   从根源杜绝异步模块环下的 TDZ ReferenceError。
 */

import { createContext, useContext, type RefObject } from "react";
import type { UserSettings } from "@/src/core";

export type SettingsSectionId =
	| "keys"
	| "agent"
	| "appearance"
	| "graph"
	| "keyboard"
	| "general"
	| "plugins"
	| "core-plugins"
	| `plugin:${string}`;

/** `open(section?, row?)` — the optional ROW deep-links into the Keys
 *  section with that row unfolded (zero-keys wave: the dictation error's
 *  click lands on the Deepgram row). `row` is the KEY ID (the env-var
 *  name, e.g. DEEPGRAM_API_KEY — KeysSection's openRow state), not the
 *  row's testid. */
export const DialogContext = createContext<{ open: (section?: string, row?: string) => void }>({ open: () => {} });

// Authority belongs to the persistent Settings host, not a particular field or
// open/close lifetime: a delayed response must not roll back a newer ACK.
export interface SettingsWriteOrder {
	issued: number;
	acknowledged: number;
	disclosureSave?: Promise<void>;
	record?: UserSettings;
	fileAccessError?: string | null;
	pendingWrites: number;
	promptDeletion?: Promise<void>;
	listeners: Set<(record: UserSettings, fileAccessError: string | null) => void>;
}

export function createSettingsWriteOrder(): SettingsWriteOrder {
	return { issued: 0, acknowledged: 0, pendingWrites: 0, listeners: new Set() };
}

export const WriteOrderContext = createContext<RefObject<SettingsWriteOrder> | null>(null);

export function useSettingsDialog() {
	return useContext(DialogContext);
}
