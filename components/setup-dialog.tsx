"use client";
/**
 * The first-run setup flow (model-slots wave, 2026-09-20, owner design
 * "A — composer CTA + send interception"): chats cannot start until the
 * user has a strong model — there are no defaults for 33 providers.
 * Cheap and vision are optional and fall back / activate on demand; a
 * text-only strong model is enough to start. The graph view's
 * new-session dock (the app's home, where chats start) shows a "Set up
 * your models" CTA while unconfigured; submitting a topic — or sending
 * on /chat/new — opens THIS dialog with the draft preserved; Save stores
 * the slots — the draft WAITS in the composer, the learner sends it
 * themselves (owner ruling 2026-10-09: saving models must never send the
 * message).
 *
 * STAGED BY DEPENDENCY (owner, 2026-09-20: "first keys, then models —
 * there's no point presenting the model picker before the user has set a
 * key because there are no models to pick then"):
 *   Unknown catalog — neutral loading (or error/Retry), never a key screen.
 *   Stage 1 — no keyed provider or saved selection: a SELF-CONTAINED first-key screen
 *     (zero-keys wave, owner 2026-09-25): provider picker + one key
 *     input + save via PUT /api/keys/:id. The dialog STAYS MOUNTED —
 *     saving dispatches the "keys" signal, the fetch effect re-runs on
 *     it, and the stage flips to the pickers on its own. No Settings
 *     round-trip anymore; the draft lives in the caller's state,
 *     untouched throughout.
 *   Stage 2 — Strong → Cheap → Vision pickers over the FEDERATED catalog
 *     (keyed providers only), the vision slot filtered to image-capable
 *     models, in the app's shared dropdown language (ModelMenuList).
 *     Saved disconnected selections and edits are retained internally in
 *     the exclusive provider stage. Connecting with a strong model already
 *     saved closes setup; otherwise the pickers require only strong.
 *     Save PUTs the models section and reports onDone(models).
 *     First-key screen: get key → paste → “验证并开始” (primary) or
 *     “仅保存并自动配置” (secondary, never verifies or bills). Connection
 *     verification is explicit: it never runs on open/save, discloses the
 *     tiny test message/quota cost before the click, saves unsaved models
 *     first, completes setup on success, and can be cancelled, retried or skipped.
 *
 * Closable without configuring (Esc/backdrop/✕) — browsing the app stays
 * possible; the GATE is the send interception, not the dialog. The
 * settings-dialog visual language: dim backdrop, border rounded-md card,
 * CMU title, z-50.
 */

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BookOpenIcon, ChevronDownIcon, ChevronRightIcon, ImageIcon, LaptopIcon, SearchIcon, XIcon } from "lucide-react";
import { ProviderIcon } from "@/components/settings/provider-icon";
import { HostDialog } from "@/components/host-dialog";
import { useInteractionLayers } from "@/components/interaction-layers";
import {
	type ModelCatalogEntry,
	type ModelSlotName,
	type ModelsSettings,
	CUSTOM_PROVIDER,
	MODEL_SLOTS,
	providerDisplayLabel,
	providerDocsUrl,
	providerQuickLabel,
	providerQuickPicks,
} from "@/src/core";
import { prettyModel } from "@/components/usage-format";
import { ModelMenuList } from "@/components/settings/model-menu";
import { MenuShell } from "@/components/menu-shell";
import { CONNECTION_VERIFY_DISCLOSURE, ConnectionVerification } from "@/components/settings/agent-section";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { useModelCatalog } from "@/components/model-catalog";
import { savedSlotsConfigured } from "@/components/setup-cta";
import { buildSavedModelsPayload, resolveSetupRecommendation } from "@/components/setup-helpers";
import { LocalModelsPanel } from "@/components/setup-local-models";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { type ProviderKeyInfo, CUSTOM_PROVIDER_INFO, CustomEndpointSetup } from "@/components/settings/keys-section";
import { ProviderMenuList, providerMenuResults } from "@/components/settings/model-menu";
import { ChatGPTBackgroundAccess } from "@/components/settings/chatgpt-connection";
import { NativeSubscriptionBackgroundAccess } from "@/components/settings/subscription-connections";
import { populateLevel } from "@/components/thinking-default";
import { ThinkingMenuList } from "@/components/settings/model-menu";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

/** 槽位说明：主力模型即可完成提问、讲解、刷题；轻量自动回退主力；视觉槽按需启用。 */
const SLOT_META: Record<ModelSlotName, { label: string; roster: string; required: boolean }> = {
	strong: { label: "主力模型", roster: "探查、讲解、刷题（必需）", required: true },
	cheap: { label: "轻量模型", roster: "调研、示例制作、信息提取、审核（未选时自动复用主力模型）", required: false },
	vision: { label: "视觉模型", roster: "看图、视觉创作、阅读 PDF（可选，发送图片时再启用）", required: false },
};
const SLOT_ORDER: readonly ModelSlotName[] = ["strong", "cheap", "vision"];

const THINKING_LABEL_ZH: Record<string, string> = {
	off: "关闭",
	minimal: "最少",
	low: "低",
	medium: "中",
	high: "高",
	xhigh: "极高",
	max: "最高",
};

function thinkingLabel(level: string): string {
	return THINKING_LABEL_ZH[level] ?? level;
}

const DEMO_HREF = "/demo";

/** 向导内「免费示范课」入口链接：
 *  浏览器与 SSR 均使用标准 Next.js Link（prefetch=false 避免未点击时预取）；
 *  仅在无全局 self 的 linkedom 测试环境中回退为语义等价的锚点，避免 Next 16 useIntersection 的 self 引用异常。 */
function SetupDemoLink({
	testId,
	onClick,
	className,
	children,
}: {
	testId: string;
	onClick?: () => void;
	className: string;
	children: React.ReactNode;
}) {
	if (typeof window !== "undefined" && typeof self === "undefined") {
		return React.createElement("a", { href: DEMO_HREF, "data-testid": testId, onClick, className }, children);
	}
	return (
		<Link href={DEMO_HREF} prefetch={false} data-testid={testId} onClick={onClick} className={className}>
			{children}
		</Link>
	);
}

/** The GET /api/models response fields the flow consumes. */
interface ModelsBody {
	models: ModelCatalogEntry[];
	providers: { id: string; keyPresent: boolean }[];
	/** The three tiers' RESOLVED pins (BYOK: NULL per unset tier) — the
	 *  PREFILL + "needed" marks (owner, 2026-09-22): pinned tiers open
	 *  with their pick, unpinned tiers carry the mark. */
	slots?: Record<ModelSlotName, { model: { provider: string; id: string }; thinkingLevel?: ThinkingLevel } | null>;
}

/** Pure: which stage the flow opens at — no keyed provider = keys first
 *  (owner's dependency ordering). Exported for tests. */
export function setupStage(
	providers: { id: string; keyPresent: boolean }[] | null,
): "loading" | "keys" | "pickers" {
	if (providers === null) return "loading";
	return providers.some((p) => p.keyPresent) ? "pickers" : "keys";
}

type ModelSelection = Pick<ModelCatalogEntry, "provider" | "id">;

/** Saved identity is independent of selectable metadata. A disconnected
 * pin still prefills; only the menu is restricted to the live catalog. */
export function prefillFromSlots(
	models: ModelCatalogEntry[],
	slots: Record<ModelSlotName, { model: { provider: string; id: string } } | null> | undefined,
): Partial<Record<ModelSlotName, ModelSelection>> {
	const pre: Partial<Record<ModelSlotName, ModelSelection>> = {};
	for (const slot of SLOT_ORDER) {
		const pin = slots?.[slot];
		const entry = pin?.model
			? models.find((m) => m.provider === pin.model!.provider && m.id === pin.model!.id)
			: undefined;
		if (pin?.model) pre[slot] = entry ?? pin.model;
	}
	return pre;
}

/** Level prefill (chunk 2): a pinned tier opens with its STORED level
 *  as-is (Save clamps server-side if the ladder lapsed), else the
 *  ordering's level for that model — the level a fresh pick would
 *  populate (owner: the ordering's only purpose is first assignment).
 *  Exported pure for tests. */
export function prefillLevelFromPin(
	entry: ModelCatalogEntry,
	pin: { thinkingLevel?: ThinkingLevel } | null | undefined,
): ThinkingLevel {
	return populateLevel(pin?.thinkingLevel, entry.supportedLevels);
}

/** Stage 1's pure body — exported for SSR pins (the delete/settings
 *  body pattern). The wrapper owns state + effects + the portal.
 *
 * The first-key screen (owner, zero-keys wave): provider picker (the
 * app's shared dropdown language, ProviderMenuList), one paste input,
 * Save. A save that 400s keeps the line inline (the keys section's
 * shape-gates write user-facing error text). */
export function SetupKeysBody({
	providers,
	provider,
	value,
	saving,
	error,
	menuOpen,
	onToggleMenu,
	onCloseMenu,
	onPick,
	onValue,
	onSave,
	onSaveAndVerify,
	menuAnchor,
	isCustom,
	onCustomSaved,
	onBack,
	localModelsOpen,
	onOpenLocalModels,
	onLocalModelConnected,
	onFallbackCustom,
	onClose,
	onReturnToPickers,
}: {
	/** The full provider roster (GET /api/keys providers) — undefined
	 *  while it loads; the picker renders an honest empty state then. */
	providers: ProviderKeyInfo[] | undefined;
	/** The chosen provider; null = the picker trigger reads "Pick a
	 *  provider…". */
	provider: ProviderKeyInfo | null;
	value: string;
	saving: boolean;
	error: string | null;
	menuOpen: boolean;
	onToggleMenu: () => void;
	onCloseMenu?: () => void;
	onPick: (p: ProviderKeyInfo) => void;
	onValue: (v: string) => void;
	onSave: () => void;
	/** 显式“验证并开始”：保存密钥并自动配置后继续验证已保存模型，成功即完成连接。 */
	onSaveAndVerify?: () => void;
	/** The MenuShell anchor — wired by the wrapper (its triggerRef). */
	menuAnchor: React.RefObject<HTMLDivElement | null>;
	/** Chosen provider is the custom endpoint: a base URL field joins the key
	 *  field. All three optional so plain-key callers (and tests) stay unchanged. */
	isCustom?: boolean;
	onCustomSaved?: () => void;
	onBack?: () => void;
	/** 「本机模型」手动检测子视图，仅在用户主动点击入口后打开，绝不自动探测。 */
	localModelsOpen?: boolean;
	onOpenLocalModels?: () => void;
	onLocalModelConnected?: (modelId: string) => void;
	onFallbackCustom?: () => void;
	onClose?: () => void;
	onReturnToPickers?: () => void;
}) {
	const roster = providerMenuResults("", [CUSTOM_PROVIDER_INFO, ...(providers ?? []).filter((p) => p.id !== CUSTOM_PROVIDER.id)]);
	const quickPicks = providerQuickPicks(roster, 8);
	const providerLabel = provider
		? provider.id === CUSTOM_PROVIDER.id ? "自定义接口" : providerDisplayLabel(provider)
		: "";
	const docsUrl = provider ? providerDocsUrl(provider.id) : undefined;
	const showGrid = !provider && !localModelsOpen;
	return (
		<div className="flex flex-col gap-4 px-4 py-4 sm:gap-5 sm:px-7 sm:py-6" data-testid="setup-stage-keys">
			<div>
				<p className="mb-1 font-ui text-xs font-medium tracking-wide text-muted-foreground">第一步 · 连接服务</p>
				<h3 className="font-ui text-xl font-semibold text-foreground text-balance">
					{localModelsOpen ? "连接本机模型" : provider ? `连接 ${providerLabel}` : "选择你的模型服务"}
				</h3>
				<p className="mt-1 text-sm leading-relaxed text-muted-foreground">
					{localModelsOpen
						? "手动检测本机运行的模型服务并选中模型；文字模型即可完成提问、讲解和刷题。"
						: provider
							? "粘贴密钥后自动选好常用模型，纯文字服务也能用；联网搜索已内置。"
							: "填一个服务的密钥即可开始，也可用本机模型或免费示范课；联网搜索已内置。"}
				</p>
			</div>
			<div className="flex flex-col gap-3">
				{/* 免密钥示范与使用本机模型放在服务列表之前，保证手机首屏三路都可见。 */}
				{showGrid && (
					<div className="grid grid-cols-2 gap-2" data-testid="setup-secondary-entries">
						<button
							type="button"
							data-testid="setup-local-models-entry"
							onClick={() => onOpenLocalModels?.()}
							className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-left font-ui text-sm text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent/40 sm:px-3 sm:py-2"
						>
							<LaptopIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
							<span className="flex min-w-0 flex-1 flex-col leading-tight">
								<span className="truncate">本机模型</span>
								<span className="truncate text-xs text-muted-foreground">手动检测</span>
							</span>
						</button>
						<SetupDemoLink
							testId="setup-demo-link"
							onClick={onClose}
							className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-left font-ui text-sm text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent/40 sm:px-3 sm:py-2"
						>
							<BookOpenIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
							<span className="flex min-w-0 flex-1 flex-col leading-tight">
								<span className="truncate">免费示范课</span>
								<span className="truncate text-xs text-muted-foreground">无需密钥</span>
							</span>
						</SetupDemoLink>
					</div>
				)}
				{showGrid && <div data-testid="setup-provider-grid" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
					{quickPicks.map((p) => <button key={p.id} type="button" data-testid={`setup-provider-${p.id}`} onClick={() => onPick(p)}
						className="group flex min-h-13 w-full items-center gap-3 rounded-lg border border-border bg-background px-3 py-2 text-left font-ui text-sm font-medium text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent/40">
						<span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted/55"><ProviderIcon provider={p.id} /></span>
						<span className="min-w-0 flex-1 truncate">{p.id === CUSTOM_PROVIDER.id ? "自定义接口" : providerQuickLabel(p)}</span>
						<ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/70 transition-colors group-hover:text-foreground" />
					</button>)}
				</div>}
				{showGrid && <div ref={menuAnchor} className="relative">
					<button
						type="button"
						aria-label="选择服务商"
						data-testid="setup-key-provider"
						aria-expanded={menuOpen}
						onClick={onToggleMenu}
						className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-border bg-background px-3 font-ui text-sm text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:bg-accent/40 sm:min-h-10"
					>
						<SearchIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
						<span className="min-w-0 flex-1 truncate text-left">查看全部服务商</span>
						<ChevronDownIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
					</button>
					{menuOpen && (
						<MenuShell
							anchorRef={menuAnchor}
							testid="setup-key-provider-menu"
							onClose={() => { onCloseMenu?.(); return "closed"; }}
							preferredSide="down"
							align="left"
							menuClass="flex w-[22rem] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
						>
							<ProviderMenuList providers={roster} onPick={onPick} />
						</MenuShell>
					)}
				</div>}
				{showGrid && onReturnToPickers && (
					<div className="flex justify-end">
						<Button type="button" variant="ghost" data-testid="setup-back-to-pickers" onClick={onReturnToPickers} className="min-h-11 sm:min-h-9">
							返回模型确认
						</Button>
					</div>
				)}
				{localModelsOpen && (
					<LocalModelsPanel
						onConnected={(modelId) => onLocalModelConnected?.(modelId)}
						onBack={() => onBack?.()}
						onFallbackCustom={() => onFallbackCustom?.()}
					/>
				)}
				{!localModelsOpen && provider && (isCustom ? <div className="rounded-xl border border-border bg-background p-4"><CustomEndpointSetup onSaved={onCustomSaved ?? onSave} onCancel={onBack} /></div> : (
					<form className="flex flex-col gap-3 rounded-xl border border-border bg-background p-4" onSubmit={(e) => { e.preventDefault(); if (!value.trim() || saving) return; if (onSaveAndVerify) onSaveAndVerify(); else onSave(); }}>
						<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
							<label htmlFor="setup-api-key" className="font-ui text-sm font-medium text-foreground">API 密钥</label>
							{docsUrl && (
								<a
									href={docsUrl}
									target="_blank"
									rel="noreferrer"
									data-testid="setup-provider-docs"
									className="inline-flex min-h-11 shrink-0 items-center text-xs font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground sm:min-h-8"
								>
									去 {providerLabel} 获取密钥 ↗
								</a>
							)}
						</div>
						<input
							id="setup-api-key"
							type="password"
							autoComplete="off"
							spellCheck={false}
							value={value}
							onChange={(e) => onValue(e.target.value)}
							placeholder="粘贴 API 密钥…"
							aria-label={`${providerLabel} API 密钥`}
							data-testid="setup-key-input"
							disabled={saving}
							autoFocus
							className="h-11 w-full rounded-lg border border-border bg-card px-3 font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring"
						/>
						<p className="text-xs leading-relaxed text-muted-foreground">密钥只保存在这台设备上，不会以明文显示。</p>
						{onSaveAndVerify && (
							<p data-testid="setup-key-verify-disclosure" className="text-xs leading-relaxed text-muted-foreground">
								验证连接{CONNECTION_VERIFY_DISCLOSURE}
							</p>
						)}
						<div className="flex flex-col gap-2 pt-2 sm:flex-row sm:items-center sm:justify-between">
							<Button type="button" variant="ghost" onClick={onBack} disabled={saving} className="min-h-11 justify-start sm:min-h-9">返回选择</Button>
							<div className="flex flex-col gap-2 sm:flex-row sm:items-center">
								<Button
									type="button"
									variant={onSaveAndVerify ? "outline" : "default"}
									disabled={saving || !value.trim()}
									onClick={onSave}
									data-testid="setup-key-save"
									title={onSaveAndVerify ? "只保存密钥并自动配置模型，不发送测试消息" : undefined}
									className="min-h-11 w-full sm:min-h-9 sm:w-auto"
								>
									{saving ? "保存中…" : onSaveAndVerify ? "仅保存并自动配置" : "保存并自动配置"}
								</Button>
								{onSaveAndVerify && (
									<Button type="button" data-testid="setup-key-save-verify" disabled={saving || !value.trim()} onClick={onSaveAndVerify} className="min-h-11 w-full sm:min-h-9 sm:w-auto">
										验证并开始<span aria-hidden>→</span>
									</Button>
								)}
							</div>
						</div>
					</form>
				))}
				{error && (
					<p role="alert" data-testid="setup-key-error" className="text-xs text-error">
						{error}
					</p>
				)}
			</div>
		</div>
	);
}

/** 规范化模型载荷，避免对象字段顺序差异造成重复保存。 */
function modelsPayloadKey(models: ModelsSettings | null | undefined): string | null {
	if (!models) return null;
	return JSON.stringify(MODEL_SLOTS.map((slot) => {
		const pin = models[slot];
		return pin?.model
			? [slot, pin.model.provider, pin.model.id, pin.thinkingLevel ?? null, pin.cacheRetention ?? null]
			: [slot, null];
	}));
}

function prefillLevels(body: ModelsBody | undefined): Partial<Record<ModelSlotName, ThinkingLevel>> {
	const levels: Partial<Record<ModelSlotName, ThinkingLevel>> = {};
	for (const slot of SLOT_ORDER) {
		const pin = body?.slots?.[slot];
		const entry = body?.models.find((m) => m.provider === pin?.model.provider && m.id === pin.model.id);
		if (pin?.thinkingLevel !== undefined) levels[slot] = pin.thinkingLevel;
		else if (entry) levels[slot] = prefillLevelFromPin(entry, pin);
	}
	return levels;
}

interface SetupDialogProps {
	open: boolean;
	onClose: () => void;
	/** Saving never sends the caller's draft. */
	onDone: (models: ModelsSettings) => void;
	/** 仅当由图片/看图场景唤起时传入 "vision"，在向导内高亮提示启用视觉模型。 */
	reason?: "vision";
}

export function SetupDialog(props: SetupDialogProps) {
	// An open owns its draft. Mount-time cache seeding avoids a key-screen
	// first frame, and reopening cannot reuse a previous open's edits.
	return props.open ? <OpenSetupDialog {...props} /> : null;
}

function OpenSetupDialog({ onClose, onDone, reason }: SetupDialogProps) {
	const controller = useInteractionLayers();
	const { catalog, failed, refresh } = useModelCatalog();
	const catalogFailure = failed
		? "模型目录加载失败，请检查网络连接。"
		: catalog?.providers.find((provider) => provider.catalogError)
			? "部分服务商的模型目录暂时无法加载。"
			: undefined;
	const providerStageSeen = useRef(false);
	const connectionCloseRequested = useRef(false);
	const connectAnotherTriggered = useRef(false);
	const [picked, setPicked] = useState(() => prefillFromSlots(catalog?.models ?? [], catalog?.slots));
	const [levels, setLevels] = useState(() => prefillLevels(catalog));
	const editedSlots = useRef(new Set<ModelSlotName>());
	const [saving, setSaving] = useState(false);
	const [verifyingConnection, setVerifyingConnection] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [openMenu, setOpenMenu] = useState<{ slot: ModelSlotName; kind: "model" | "thinking" } | null>(null);
	const [autoConfiguring, setAutoConfiguring] = useState(false);
	const [connectAnother, setConnectAnother] = useState(false);
	const [localModelsOpen, setLocalModelsOpen] = useState(false);
	const freshConnection = useRef(false);
	const preferredProvider = useRef<string | undefined>(undefined);
	const preferredModelId = useRef<string | undefined>(undefined);
	const autoSaveAttempted = useRef(false);
	const autoConfigAbort = useRef<AbortController | null>(null);
	// 记录最近一次成功持久化的模型载荷：验证失败后可跳过而不重复写盘，也避免未保存模型被误验证。
	const persistedModelsRef = useRef<string | null>(null);
	const verifyAfterConnect = useRef(false);
	const autoVerifySaved = useRef(false);
	const autoVerifySequence = useRef(0);
	// 密钥页“验证并开始”：仅本次显式验证成功后才自动完成，普通模型确认页的验证仍只作反馈。
	const keyVerifyStart = useRef(false);
	const pendingVerifyModels = useRef<ModelsSettings | null>(null);
	// 显式“验证并开始”后保持向导打开直到验证返回，避免目录刷新触发“恢复已配置连接”的自动关闭。
	const holdOpenForVerification = useRef(false);
	const [autoVerifyRequest, setAutoVerifyRequest] = useState<number | undefined>(undefined);
	const onDoneRef = useRef(onDone);
	onDoneRef.current = onDone;
	// Stage 1's first-key screen (zero-keys wave): the provider roster,
	// the chosen provider + pasted value, its busy/error pair, and its own
	// menu-open bit (the slot menus' dismissal machinery covers it too —
	// see the trigger testid branch below).
	const [keyProviders, setKeyProviders] = useState<ProviderKeyInfo[] | undefined>(undefined);
	const [keyProvider, setKeyProvider] = useState<ProviderKeyInfo | null>(null);
	const [keyValue, setKeyValue] = useState("");
	const [keySaving, setKeySaving] = useState(false);
	const [keyError, setKeyError] = useState<string | null>(null);
	const [keyMenuOpen, setKeyMenuOpen] = useState(false);
	// Stage 1's provider-picker trigger wrapper — the shared shell's anchor.
	// Stage 2's slot menus anchor by anchorTestid instead — see the slot
	// MenuShell below for why a freshly attached ref cannot work there.
	const keyTriggerRef = useRef<HTMLDivElement>(null);

	// The keys signal (zero-keys wave): keys-section saves/deletes AND
	// THIS dialog's own first-key save dispatch it; the fetch effect below
	// re-runs on it, so saving a key widens the catalog. Incomplete saved
	// slots advance to pickers; complete saved slots just close setup.
	const [keysTick, setKeysTick] = useState(0);
	useSettingsSaved((section) => {
		if (section === "keys") setKeysTick((t) => t + 1);
	});

	useEffect(() => {
		let cancelled = false;
		fetch("/api/keys")
			.then((r) => r.json())
			.then((b: { providers?: ProviderKeyInfo[] }) => { if (!cancelled) setKeyProviders(b.providers ?? []); })
			.catch(() => { if (!cancelled) setKeyProviders([]); });
		return () => { cancelled = true; };
	}, [keysTick]);

	useEffect(() => {
		if (!catalog) return;
		const pre = prefillFromSlots(catalog.models, catalog.slots);
		const preLevels = prefillLevels(catalog);
		const recommended = resolveSetupRecommendation(
			catalog.models,
			catalog.slots,
			preferredProvider.current,
			preferredModelId.current,
		);
		setPicked((prev) => {
			const next = { ...prev };
			for (const slot of SLOT_ORDER) if (!editedSlots.current.has(slot)) {
				const pickedSlot = pre[slot] ?? recommended?.[slot]?.model;
				if (pickedSlot) next[slot] = pickedSlot; else delete next[slot];
			}
			return next;
		});
		setLevels((prev) => {
			const next = { ...prev };
			for (const slot of SLOT_ORDER) if (!editedSlots.current.has(slot)) {
				const level = preLevels[slot] ?? recommended?.[slot]?.thinkingLevel;
				if (level !== undefined) next[slot] = level; else delete next[slot];
			}
			return next;
		});
	}, [catalog]);

	const derivedStage = setupStage(catalog?.providers ?? null);
	const stage = connectAnother ? "keys" : derivedStage;
	// 仅在无未保存手动编辑、非从“连接其他服务”切换、且已满足最低配置（strong.model）时，重连密钥后自动关闭恢复。
	const closeAfterConnection = stage === "pickers"
		&& providerStageSeen.current
		&& !connectAnotherTriggered.current
		&& !holdOpenForVerification.current
		&& editedSlots.current.size === 0
		&& savedSlotsConfigured(catalog?.slots);
	useEffect(() => () => { autoConfigAbort.current?.abort(); }, []);
	useEffect(() => {
		if (derivedStage === "keys") providerStageSeen.current = true;
		if (closeAfterConnection && !connectionCloseRequested.current) {
			connectionCloseRequested.current = true;
			onClose(); // Connection recovery is not a model-settings save.
		}
	}, [derivedStage, closeAfterConnection, onClose]);

	useEffect(() => {
		if (!freshConnection.current || autoSaveAttempted.current) return;
		if (stage !== "pickers" || !catalog || catalog.models.length === 0) return;
		const models = resolveSetupRecommendation(
			catalog.models,
			catalog.slots,
			preferredProvider.current,
			preferredModelId.current,
		);
		// 只需主力模型即可自动保存完成配置；纯文字服务绝不卡在视觉槽，也不分配虚假视觉。
		if (!models?.strong?.model) return;
		autoSaveAttempted.current = true;
		setAutoConfiguring(true);
		setError(null);
		const abort = new AbortController();
		autoConfigAbort.current = abort;
		void (async () => {
			const res = await fetch("/api/settings/models", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(models),
				signal: abort.signal,
			}).catch(() => null);
			if (abort.signal.aborted) return;
			if (!res || !res.ok) {
				verifyAfterConnect.current = false;
				setAutoConfiguring(false);
				setError(res ? `自动配置失败：${(await res.json().catch(() => ({}))).error ?? res.status}` : "自动配置失败，请检查网络连接后重试。");
				return;
			}
			notifySettingsSaved("models");
			setAutoConfiguring(false);
			if (verifyAfterConnect.current) {
				// 用户显式点了“验证并开始”：先保存自动配置，再发送一次已披露的验证；成功后直接完成连接。
				verifyAfterConnect.current = false;
				autoVerifySaved.current = true;
				holdOpenForVerification.current = true;
				keyVerifyStart.current = true;
				pendingVerifyModels.current = models;
				persistedModelsRef.current = modelsPayloadKey(models);
				editedSlots.current.clear();
				setPicked(() => {
					const next: Partial<Record<ModelSlotName, ModelSelection>> = {};
					for (const slot of SLOT_ORDER) if (models[slot]?.model) next[slot] = models[slot]!.model!;
					return next;
				});
				setLevels(() => {
					const next: Partial<Record<ModelSlotName, ThinkingLevel>> = {};
					for (const slot of SLOT_ORDER) if (models[slot]?.thinkingLevel) next[slot] = models[slot]!.thinkingLevel;
					return next;
				});
				setAutoVerifyRequest(++autoVerifySequence.current);
				return;
			}
			onDoneRef.current(models);
		})();
	}, [catalog, stage]);

	// Keep setup's existing outside-pointer policy; MenuShell and HostDialog
	// own leaf-first Escape, including while a connection dialog covers setup.
	useEffect(() => {
		const onPointerDown = (e: PointerEvent) => {
			if (!(e.target instanceof Element)) return;
			const t = e.target;
			if (keyMenuOpen && controller.isElementEligible(document.querySelector('[data-testid="setup-key-provider-menu"]'))) {
				if (t.closest("[data-lh-menu]") || t.closest('[data-testid="setup-key-provider"]')) return;
				setKeyMenuOpen(false);
			}
			if (openMenu === null) return;
			const menuTestid = openMenu.kind === "model" ? `setup-menu-${openMenu.slot}` : `setup-thinking-menu-${openMenu.slot}`;
			if (!controller.isElementEligible(document.querySelector(`[data-testid="${menuTestid}"]`))) return;
			const triggerTestid =
				openMenu.kind === "model" ? `setup-trigger-${openMenu.slot}` : `setup-thinking-${openMenu.slot}`;
			if (t.closest("[data-lh-menu]") || t.closest(`[data-testid="${triggerTestid}"]`)) return;
			setOpenMenu(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [controller, openMenu, keyMenuOpen]);

	// Do not briefly paint model pickers between successful connection and
	// closing an already-configured setup. No saved model/thinking writes.
	if (closeAfterConnection) return null;

	// 只需主力模型（strong）即可保存并开始学习；轻量与视觉槽按需可选。
	const canSave = Boolean(picked.strong);
	const autoConfigPending = autoConfiguring || (
		freshConnection.current
		&& !autoSaveAttempted.current
		&& stage === "pickers"
		&& Boolean(catalog?.models.length && resolveSetupRecommendation(
			catalog.models,
			catalog.slots,
			preferredProvider.current,
			preferredModelId.current,
		)?.strong?.model)
	);
	const pickerGuidance = !picked.strong
		? "请选择主力模型，选好后即可开始提问、讲解和刷题。视觉模型可按需启用。"
		: picked.vision
			? "已按当前服务自动选好模型，可直接开始学习，也可以在这里随时更换。"
			: "已选好主力模型，现在即可提问、讲解和刷题。视觉模型为可选项，需要看图或读 PDF 时再启用。";

	function finishProviderConnection(providerId: string, modelId?: string) {
		const hadSavedSlot = MODEL_SLOTS.some((slot) => Boolean(catalog?.slots?.[slot]?.model));
		freshConnection.current = !hadSavedSlot;
		preferredProvider.current = providerId;
		preferredModelId.current = modelId;
		setConnectAnother(false);
		setLocalModelsOpen(false);
		setKeyProvider(null);
		setKeyValue("");
		notifySettingsSaved("keys");
	}

	/** Stage 1's save: PUT the pasted key, dispatch the keys signal, and
	 *  CLEAN the local key field. The fresh catalog decides whether to
	 *  close recovery or advance to the missing model slots. Shape-gate
	 *  400s keep their user-facing line inline. */
	async function saveKey(options?: { verify?: boolean }) {
		if (!keyProvider || keySaving) return;
		if (!keyValue.trim()) return;
		setKeySaving(true);
		setKeyError(null);
		verifyAfterConnect.current = options?.verify === true;
		const res = await fetch(`/api/keys/${encodeURIComponent(keyProvider.envVar)}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ value: keyValue }),
		}).catch(() => null);
		setKeySaving(false);
		if (!res || !res.ok) {
			verifyAfterConnect.current = false;
			const body = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
			setKeyError(res ? (body?.error ?? `保存失败（${res.status}）`) : "保存失败，请检查网络连接后重试。");
			return;
		}
		finishProviderConnection(keyProvider.id);
	}

	/** 向导验证连接前先保存当前选中的模型；后端只验证已保存的主力模型。 */
	async function saveBeforeVerification(): Promise<boolean> {
		if (autoVerifySaved.current) {
			autoVerifySaved.current = false;
			return true;
		}
		const models = buildSavedModelsPayload(picked, levels, catalog?.slots);
		if (!models || !picked.strong || saving) return false;
		const key = modelsPayloadKey(models);
		if (!key) return false;
		if (persistedModelsRef.current === key) return true;
		const savedStrong = catalog?.slots?.strong;
		const needsSave = !savedStrong?.model
			|| savedStrong.model.provider !== picked.strong.provider
			|| savedStrong.model.id !== picked.strong.id
			|| editedSlots.current.size > 0;
		if (!needsSave) {
			persistedModelsRef.current = key;
			pendingVerifyModels.current = models;
			return true;
		}
		setSaving(true);
		setError(null);
		const res = await fetch("/api/settings/models", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(models),
		}).catch(() => null);
		if (!res || !res.ok) {
			setSaving(false);
			setError(res ? `保存失败：${(await res.json().catch(() => ({}))).error ?? res.status}` : "保存失败，请检查网络连接后重试。");
			return false;
		}
		editedSlots.current.clear();
		notifySettingsSaved("models");
		setSaving(false);
		persistedModelsRef.current = key;
		pendingVerifyModels.current = models;
		return true;
	}

	/** 密钥页显式验证成功后直接完成连接；普通模型确认页的验证仍只作反馈。 */
	function completeKeyVerification() {
		if (!keyVerifyStart.current) return;
		const models = pendingVerifyModels.current;
		keyVerifyStart.current = false;
		pendingVerifyModels.current = null;
		if (!models) return;
		onDoneRef.current(models);
	}

	/** 验证失败后跳过验证：已保存则直接开始，否则走既有保存并开始流程；绝不清空草稿或凭据。 */
	function skipVerificationAndStart() {
		keyVerifyStart.current = false;
		pendingVerifyModels.current = null;
		const models = buildSavedModelsPayload(picked, levels, catalog?.slots);
		if (!models) return;
		if (persistedModelsRef.current === modelsPayloadKey(models)) {
			onDone(models);
			return;
		}
		void save();
	}

	async function save() {
		const models = buildSavedModelsPayload(picked, levels, catalog?.slots);
		if (!models || saving || verifyingConnection) return;
		setSaving(true);
		setError(null);
		const res = await fetch("/api/settings/models", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(models),
		}).catch(() => null);
		if (!res || !res.ok) {
			setSaving(false);
			setError(res ? `保存失败：${(await res.json().catch(() => ({}))).error ?? res.status}` : "保存失败，请检查网络连接后重试。");
			return;
		}
		keyVerifyStart.current = false;
		pendingVerifyModels.current = null;
		notifySettingsSaved("models");
		setSaving(false);
		onDone(models);
	}

	const keysBody = <SetupKeysBody
		providers={keyProviders ? [...keyProviders, CUSTOM_PROVIDER_INFO] : undefined}
		provider={keyProvider}
		value={keyValue}
		saving={keySaving}
		error={keyError}
		menuOpen={keyMenuOpen}
		menuAnchor={keyTriggerRef}
		isCustom={keyProvider?.id === CUSTOM_PROVIDER.id}
		localModelsOpen={localModelsOpen}
		onOpenLocalModels={() => {
			setKeyMenuOpen(false);
			setKeyProvider(null);
			setKeyValue("");
			setKeyError(null);
			setLocalModelsOpen(true);
		}}
		onLocalModelConnected={(modelId) => finishProviderConnection(CUSTOM_PROVIDER.id, modelId)}
		onFallbackCustom={() => {
			setLocalModelsOpen(false);
			setKeyProvider(CUSTOM_PROVIDER_INFO);
			setKeyValue("");
			setKeyError(null);
		}}
		onCustomSaved={() => finishProviderConnection(CUSTOM_PROVIDER.id)}
		onBack={() => { setLocalModelsOpen(false); setKeyProvider(null); setKeyValue(""); setKeyError(null); }}
		onClose={onClose}
		onReturnToPickers={connectAnother && derivedStage === "pickers" ? () => { setConnectAnother(false); setLocalModelsOpen(false); setKeyProvider(null); setKeyError(null); } : undefined}
		onToggleMenu={() => setKeyMenuOpen((v) => !v)}
		onCloseMenu={() => setKeyMenuOpen(false)}
		onPick={(p) => { setLocalModelsOpen(false); setKeyProvider(p); setKeyValue(""); setKeyMenuOpen(false); setKeyError(null); }}
		onValue={setKeyValue}
		onSave={() => void saveKey()}
		onSaveAndVerify={() => void saveKey({ verify: true })}
	/>;

	return <HostDialog open onClose={() => { onClose(); return "closed"; }} aria-label="设置模型"
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-[2px]", "data-testid": "setup-backdrop" }}
		frame={<div data-testid="setup-dialog"
			className="settings-dialog-pop flex max-h-[85vh] w-[680px] max-w-[90vw] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl"
			onClick={(e) => e.stopPropagation()} />}>
				<header className="flex min-h-15 shrink-0 items-center gap-2 border-b border-border px-4 py-2 sm:h-15 sm:gap-3 sm:px-7 sm:py-0">
					<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 sm:flex-nowrap sm:gap-3">
						<h2 className="min-w-0 font-ui text-xl font-semibold tracking-normal text-balance sm:text-2xl">{stage === "keys" ? "连接模型服务" : "确认模型"}</h2>
						<span className="shrink-0 whitespace-nowrap rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground sm:px-2.5 sm:py-1">{stage === "pickers" ? "可随时调整" : "只需 1 个密钥"}</span>
					</div>
					<Hint label="关闭" binding="escape" side="left">
<button
						type="button"
						aria-label="关闭设置"
						data-testid="setup-close"
						onClick={onClose}
							className="ml-auto flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:size-9"
					>
							<XIcon className="size-4" aria-hidden="true" />
					</button>
</Hint>
				</header>

				{catalogFailure && (failed || stage !== "keys") && (
					<p role="alert" data-testid="setup-catalog-error" className="px-6 py-3 text-sm text-foreground">
						{catalogFailure} <button type="button" data-testid="setup-retry" className="underline" onClick={refresh}>重试</button>
					</p>
				)}
				{stage === "loading" ? (
					!failed && <p data-testid="setup-stage-loading" role="status" className="px-6 py-5 text-xs text-muted-foreground">正在加载模型…</p>
				) : stage === "keys" ? (
					<div className="min-h-0 overflow-y-auto">{keysBody}</div>
				) : autoConfigPending ? (
					<p data-testid="setup-auto-config" role="status" className="px-4 py-6 text-sm text-muted-foreground sm:px-7 sm:py-8">
						正在自动配置模型并保存…
					</p>
				) : (
					<div className="flex flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-7 sm:py-6" data-testid="setup-stage-pickers">
						<p className="text-sm leading-relaxed text-muted-foreground">
							{pickerGuidance}
						</p>
						{reason === "vision" && !picked.vision && (
							<div
								role="status"
								data-testid="setup-vision-prompt"
								className="flex items-start gap-2.5 rounded-lg border border-border bg-background px-3.5 py-2.5 text-xs leading-relaxed text-foreground"
							>
								<ImageIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
								<span>发送图片题或阅读 PDF 需要视觉模型。请在下方「视觉模型」中选择支持图片的模型，或点击「连接其他服务」补充支持视觉的服务。</span>
							</div>
						)}
						{SLOT_ORDER.map((slot) => {
							const entry = picked[slot];
							const level = levels[slot];
							const metadata = catalog?.models.find((m) => m.id === entry?.id && m.provider === entry.provider);
							// Unavailable metadata cannot erase or clamp a saved preference.
							const levelsForEntry = metadata?.supportedLevels ?? (entry ? Object.keys(THINKING_LABEL_ZH) : []);
							const available = catalog?.models ?? (failed ? [] : undefined);
							const slotCatalog = slot === "vision"
								? available?.filter((m) => m.input.includes("image") || m.provider === CUSTOM_PROVIDER.id)
								: available;
							return (
								<div key={slot} data-testid={`setup-slot-${slot}`} className="flex flex-col gap-2 rounded-xl border border-border bg-background p-4">
									<div className="flex items-center justify-between gap-2">
										<span className="flex items-center gap-1.5">
											<span className="font-ui text-sm text-foreground">{SLOT_META[slot].label}</span>
											{!entry && (
												SLOT_META[slot].required ? (
													<span
														data-testid={`setup-needed-${slot}`}
														className="rounded-sm border border-border px-1.5 py-0.5 text-xs font-normal tracking-wide text-muted-foreground"
													>
														待选
													</span>
												) : (
													<span
														data-testid={`setup-optional-${slot}`}
														className="rounded-sm border border-border px-1.5 py-0.5 text-xs font-normal tracking-wide text-muted-foreground"
													>
														可选
													</span>
												)
											)}
										</span>
										{slot === "vision" && entry && (
											<button
												type="button"
												data-testid="setup-clear-vision"
												aria-label="清除视觉模型"
												onClick={() => {
													editedSlots.current.add("vision");
													setPicked((prev) => {
														const next = { ...prev };
														delete next.vision;
														return next;
													});
													setLevels((prev) => {
														const next = { ...prev };
														delete next.vision;
														return next;
													});
													if (openMenu?.slot === "vision") setOpenMenu(null);
												}}
												className="rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
											>
												清除
											</button>
										)}
									</div>
									<span className="text-xs text-muted-foreground/70">{SLOT_META[slot].roster}</span>
									{slot !== "strong" && <><ChatGPTBackgroundAccess provider={entry?.provider} /><NativeSubscriptionBackgroundAccess provider={entry?.provider} /></>}
									<div className="flex items-center gap-2">
										<div className="relative flex-1">
											<Hint label={entry ? `${entry.provider}:${entry.id}` : "选择模型…"}>
											<button
												type="button"
												aria-label={`选择${SLOT_META[slot].label}`}
												data-testid={`setup-trigger-${slot}`}
												aria-expanded={openMenu?.slot === slot && openMenu.kind === "model"}
												onClick={() => setOpenMenu(openMenu?.slot === slot && openMenu.kind === "model" ? null : { slot, kind: "model" })}
												className="flex h-11 min-w-40 w-full items-center gap-2 rounded-lg border border-border bg-card px-3 font-ui text-sm text-foreground transition-colors hover:border-muted-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-10"
											>
												<span className="min-w-0 flex-1 truncate text-left">{entry ? metadata?.name ?? prettyModel(entry.id) : "选择模型…"}</span>
												<span aria-hidden className="text-muted-foreground">
													▾
												</span>
											</button>
											</Hint>
											{/* Anchor by TESTID, not a ref (the settings-section pattern):
											    React attaches a host element's ref AFTER its descendants'
											    layout effects run, so a ref freshly attached in this same
											    commit (menu opening = the ref condition turning true) is
											    still null when MenuShell measures — place() gives up, the
											    menu stays invisible, and only a window resize (which re-runs
											    place()) shows it. querySelector at place time has no such
											    ordering hazard. Live-caught by the owner 2026-10-09: every
											    setup picker opened dead until a window resize. */}
											{openMenu?.slot === slot && openMenu.kind === "model" && (
												<MenuShell
													anchorTestid={`setup-trigger-${slot}`}
													testid={`setup-menu-${slot}`}
													onClose={() => { setOpenMenu(null); return "closed"; }}
													preferredSide="down"
													align="left"
													menuClass="flex w-[22rem] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<ModelMenuList
														models={slotCatalog}
														effectiveId={entry?.id}
														effectiveProvider={entry?.provider}
														vision={slot === "vision"}
														onPick={(m) => {
															editedSlots.current.add(slot);
															// 仅当目录明确声明支持图片输入时才自动联动填充视觉槽，不为纯文字模型伪造视觉。
															const canSee = m.input.includes("image");
															setPicked((prev) => {
																const next = { ...prev, [slot]: m };
																if (slot === "strong") {
																	if (!prev.cheap) next.cheap = m;
																	if (!prev.vision && canSee) next.vision = m;
																}
																return next;
															});
															// Auto-populate (chunk 2, owner: "populate
															// everywhere"): no explicit level → the
															// ordering's level for the fresh pick; an
															// explicit one rides (Save clamps server-side).
															setLevels((prev) => {
																const next = { ...prev, [slot]: populateLevel(prev[slot], m.supportedLevels) };
																if (slot === "strong") {
																	if (!picked.cheap) next.cheap = populateLevel(prev.cheap, m.supportedLevels);
																	if (!picked.vision && canSee) next.vision = populateLevel(prev.vision, m.supportedLevels);
																}
																return next;
															});
															setOpenMenu(null);
														}}
														footer={slotCatalog && slotCatalog.length === 0 && slot === "vision" ? "暂无支持图片输入的模型。视觉槽为可选项，仅在看图或读 PDF 时需要。" : undefined}
													/>
												</MenuShell>
											)}
										</div>
										{/* Thinking selector (chunk 2): editable, pre-populated from
										    the ordering per picked model — no model, no levels. */}
										<div className="relative">
											<button
												type="button"
												aria-label={`选择${SLOT_META[slot].label}的思考强度`}
												data-testid={`setup-thinking-${slot}`}
												aria-expanded={openMenu?.slot === slot && openMenu.kind === "thinking"}
												disabled={!entry}
												onClick={() => setOpenMenu(openMenu?.slot === slot && openMenu.kind === "thinking" ? null : { slot, kind: "thinking" })}
												className="flex h-11 w-24 shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 font-ui text-sm text-foreground transition-colors hover:border-muted-foreground/50 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-10"
											>
												<span className="min-w-0 flex-1 truncate text-left">
													{entry ? (level ? thinkingLabel(level) : "…") : "—"}
												</span>
												<span aria-hidden className="text-muted-foreground">
													▾
												</span>
											</button>
											{openMenu?.slot === slot && openMenu.kind === "thinking" && (
												<MenuShell
													anchorTestid={`setup-thinking-${slot}`}
													testid={`setup-thinking-menu-${slot}`}
													onClose={() => { setOpenMenu(null); return "closed"; }}
													preferredSide="down"
													align="left"
													menuClass="flex w-44 flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<ThinkingMenuList
														levels={levelsForEntry}
														effectiveLevel={level}
														onPick={(pickedLevel) => {
															editedSlots.current.add(slot);
															setLevels((prev) => ({ ...prev, [slot]: pickedLevel as ThinkingLevel }));
															setOpenMenu(null);
														}}
													/>
												</MenuShell>
											)}
										</div>
									</div>
								</div>
							);
						})}
						<ConnectionVerification
							testIdPrefix="setup"
							layout="setup"
							targetKey={`${picked.strong?.provider ?? ""}:${picked.strong?.id ?? ""}:${levels.strong ?? ""}`}
							disabled={!canSave || saving || autoConfigPending}
							onBeforeVerify={saveBeforeVerification}
							onSkip={skipVerificationAndStart}
							onVerified={completeKeyVerification}
							onBusyChange={setVerifyingConnection}
							verifyRequest={autoVerifyRequest}
							onVerifyRequestHandled={() => setAutoVerifyRequest(undefined)}
						/>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<SetupDemoLink
								testId="setup-pickers-demo-link"
								onClick={onClose}
								className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9"
							>
								<BookOpenIcon aria-hidden="true" className="size-3.5 shrink-0" />
								<span>免费示范课</span>
							</SetupDemoLink>
							<div className="flex items-center gap-3">
								<Button
									type="button"
									variant="ghost"
									data-testid="setup-connect-another"
									disabled={verifyingConnection}
									onClick={() => {
										setError(null);
										connectAnotherTriggered.current = true;
										setConnectAnother(true);
									}}
									className="min-h-11 sm:min-h-9"
								>
									连接其他服务
								</Button>
								<Button
									type="button"
									data-testid="setup-save"
									disabled={!canSave || saving || verifyingConnection}
									onClick={() => void save()}
									className="min-h-11 sm:min-h-9"
								>
									{saving ? "保存中…" : "保存并开始学习"}
								</Button>
							</div>
						</div>
						{error && <p role="alert" data-testid="setup-save-error" className="text-right text-xs text-error">{error}</p>}
					</div>
				)}
		</HostDialog>;
}
