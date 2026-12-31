"use client";
/**
 * The zero-keys surfaces (zero-keys wave, 2026-09-25, owner-locked over
 * Platform's 66dbea9 key-presence gate): when NO model-provider key
 * exists, chat / home / /chat/new hoist a composer pill — "Add a
 * provider key" — that takes PRECEDENCE over the models setup CTA
 * (keys come first in the chain: the model pickers list only what
 * keys unlock). Click opens the SetupDialog, whose stage derives to
 * the first-key screen on its own.
 *
 * Truth: GET /api/keys — a PROVIDER key present (env or file; tool keys
 * like Deepgram do not count — they unlock no models). Live updates ride
 * the lh:settings-saved "keys" signal (keys-section dispatches after
 * save AND delete; the setup dialog's first-key screen dispatches on
 * its own save), the same re-read pattern chat.tsx uses for "models".
 */

import { useEffect, useState } from "react";
import { ImageIcon } from "lucide-react";
import { CUSTOM_PROVIDER, type AuthKeyStatus, type ModelCatalogEntry, type ModelCatalogResponse } from "@/src/core";
import { classifyKeys, type ProviderKeyInfo } from "@/components/settings/keys-section";
import { useModelCatalog } from "@/components/model-catalog";
import { Button } from "@/components/ui/button";

/** Pure: does a MODEL-PROVIDER key exist among the statuses? Reuses
 *  classifyKeys (the keys section's own classification — no drift):
 *  a status whose id is a provider env-var (or the pre-interlude
 *  fallback shape) with present=true counts, present or file-sourced,
 *  env-owned included (env wins but it EXISTS). Exported for pins. */
export function hasProviderKey(
	statuses: readonly AuthKeyStatus[],
	providers: readonly ProviderKeyInfo[] | undefined,
): boolean {
	// A stored custom-endpoint key counts too: classifyKeys drops it from
	// providerRows (it has its own dedicated row), but a connected custom
	// endpoint IS a way to run inference, so it clears the zero-keys gate.
	return (
		classifyKeys(statuses, providers).providerRows.some((s) => s.present) ||
		statuses.some((s) => s.id === CUSTOM_PROVIDER.envVar && s.present)
	);
}

/** 与后端 slotsConfigured 保持一致：只需已保存主力模型（strong.model），即可完成提问、讲解、刷题；
 *  轻量模型未单独指定时自动回退主力模型，视觉模型按需启用。 */
export function savedSlotsConfigured(slots: ModelCatalogResponse["slots"] | undefined): boolean {
	return Boolean(slots?.strong?.model);
}

/** 仅当目录条目明确声明支持 image 输入时返回 true，不为未知或纯文字模型假报视觉能力。 */
export function modelSupportsImage(
	models: readonly ModelCatalogEntry[] | undefined,
	selection: { provider: string; id: string } | null | undefined,
): boolean {
	if (!models || !selection) return false;
	const entry = models.find((m) => m.provider === selection.provider && m.id === selection.id);
	return Boolean(entry?.input?.includes("image"));
}

/** 当前模型配置是否已具备看图/读 PDF 能力：
 *  - 目录尚未加载时返回 true，避免加载中误报提示；
 *  - 已显式配置视觉槽（vision.model），或主力模型本身声明支持图片输入。 */
export function hasVisionCapability(catalog: ModelCatalogResponse | undefined): boolean {
	if (!catalog) return true;
	if (catalog.slots.vision?.model) return true;
	return modelSupportsImage(catalog.models, catalog.slots.strong?.model);
}

/** 按需提示：只有实际携带图片（needsImage=true）且当前为纯文字配置时才返回提示文案；
 *  纯文字提问、讲解与刷题绝不弹出视觉提示。 */
export function visionCapabilityHint(
	catalog: ModelCatalogResponse | undefined,
	needsImage: boolean,
): string | null {
	if (!needsImage || !catalog) return null;
	if (!savedSlotsConfigured(catalog.slots)) return null;
	if (hasVisionCapability(catalog)) return null;
	return "当前配置为纯文字模型，发送图片或阅读 PDF 时请先启用视觉模型。";
}

/** Keep the last known completeness during connection invalidation, but
 * follow ordinary slot repairs as soon as their shared snapshot arrives. */
export function useModelSetup(initialConfigured: boolean) {
	const { catalog, failed } = useModelCatalog();
	const [lastConfigured, setLastConfigured] = useState(initialConfigured);
	const configured = catalog ? savedSlotsConfigured(catalog.slots) : lastConfigured;
	useEffect(() => { if (catalog) setLastConfigured(savedSlotsConfigured(catalog.slots)); }, [catalog]);
	return {
		catalog,
		catalogFailed: failed,
		configured,
		zeroKeys: catalog ? !catalog.providers.some((p) => p.keyPresent) : false,
		visionReady: hasVisionCapability(catalog),
	};
}

/** 客户端图片场景的按需视觉能力提示 hook。 */
export function useVisionCapability(needsImage: boolean) {
	const { catalog } = useModelCatalog();
	return {
		visionReady: hasVisionCapability(catalog),
		hint: visionCapabilityHint(catalog, needsImage),
	};
}

/** 仅在携带图片且当前缺少视觉能力时展示的轻量内联提示；支持传入 catalog 用于纯渲染/测试。 */
export function VisionCapabilityNotice({
	needsImage,
	onEnableVision,
	catalog: suppliedCatalog,
}: {
	needsImage: boolean;
	onEnableVision?: () => void;
	catalog?: ModelCatalogResponse;
}) {
	const { catalog: liveCatalog } = useModelCatalog();
	const hint = visionCapabilityHint(suppliedCatalog ?? liveCatalog, needsImage);
	if (!hint) return null;
	return (
		<div
			role="status"
			data-testid="vision-capability-notice"
			className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground"
		>
			<span className="flex min-w-0 items-center gap-2 text-foreground">
				<ImageIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
				<span>{hint}</span>
			</span>
			{onEnableVision && (
				<Button
					type="button"
					variant="outline"
					size="sm"
					data-testid="vision-capability-enable"
					onClick={onEnableVision}
					className="min-h-11 sm:min-h-8"
				>
					启用视觉模型
				</Button>
			)}
		</div>
	);
}

/** A known unavailable route needs an explicit replacement, never an
 * automatic provider/model substitution. Unknown metadata defers to the
 * server's admission gate instead of declaring a route disconnected. */
export function selectedModelUnavailable(catalog: ModelCatalogResponse | undefined, selected: string | undefined): boolean {
	return !!catalog && !!selected && !catalog.models.some((m) => `${m.provider}:${m.id}` === selected);
}

/** Reuse the ordinary control (also opened by the existing keyboard action). */
export function openModelPicker(): void {
	window.dispatchEvent(new CustomEvent("lh:kbd-open-model-picker"));
}

/** The zero-keys truth for the calling page: TRUE only after a
 *  successful read says no provider key exists (pending and failed
 *  reads render nothing — the pill must never flash on a gap, and a
 *  failed read claiming "zero keys" would be a lie the CTA flow then
 *  leans on). Re-reads on the keys signal. */
export function useZeroKeys(): boolean {
	const { catalog } = useModelCatalog();
	return catalog ? !catalog.providers.some((provider) => provider.keyPresent) : false;
}

/** The pill itself — the models CTA's chrome and placement, the keys
 *  chain's copy. testid "setup-cta-keys" (the models CTA keeps
 *  "setup-cta"; probes can tell them apart). */
export function ZeroKeysPill({ onOpen, inline = false }: { onOpen: () => void; inline?: boolean }) {
	const button = (
		<button
			type="button"
			data-testid="setup-cta-keys"
			onClick={onOpen}
			className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
		>
			添加模型服务密钥
		</button>
	);
	return inline ? button : <div className="pointer-events-auto mb-2 flex justify-center">{button}</div>;
}
/** Pure: the strong slot is pinned to a provider whose key is GONE (owner
 *  interlude, 2026-09-25 — the original deleted-key scenario). The catalog
 *  already knows both halves: slots.strong is the resolved pin, providers[]
 *  lists only PRESENT-key providers (keyless ones are absent, the same
 *  discipline as the search engines). False when the strong slot is unset
 *  (the models guard owns that case — this check only runs when slots ARE
 *  configured) or the catalog hasn't loaded (the server gate remains the
 *  belt). Exported for pins. */
export function strongKeyless(catalog: ModelCatalogResponse | undefined): boolean {
	const strong = catalog?.slots.strong;
	if (!strong) return false;
	return !catalog.providers.some((p) => p.id === strong.model.provider && p.keyPresent);
}

/** The strong-slot keyless truth for the PRE-SEND guard (home / /chat/new):
 *  the catalog seam with re-reads on BOTH signals that can flip it — "keys"
 *  (a provider key saved or deleted) and "models" (the strong slot
 *  re-pinned). Live-updates with the page, never mid-send. */
export function useStrongKeyless(): boolean {
	const { catalog } = useModelCatalog();
	return strongKeyless(catalog);
}
