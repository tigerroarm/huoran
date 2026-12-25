"use client";
/**
 * The first-run setup flow (model-slots wave, 2026-09-20, owner design
 * "A — composer CTA + send interception"): chats cannot start until the
 * user has picked all three model slots — there are no defaults for 33
 * providers. The graph view's new-session dock (the app's home, where
 * chats start) shows a "Set up your models" CTA while unconfigured;
 * submitting a topic — or sending on /chat/new — opens THIS dialog with
 * the draft preserved; Save stores the slots — the draft WAITS in the
 * composer, the learner sends it themselves (owner ruling 2026-10-09:
 * saving models must never send the message).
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
 *     the exclusive provider stage. Connecting with all slots already saved
 *     closes setup; otherwise the pickers require only the missing slots.
 *     All three required (owner: no skip, no defaults); Save PUTs the
 *     models section and reports onDone(models).
 *
 * Closable without configuring (Esc/backdrop/✕) — browsing the app stays
 * possible; the GATE is the send interception, not the dialog. The
 * settings-dialog visual language: dim backdrop, border rounded-md card,
 * CMU title, z-50.
 */

import { useEffect, useRef, useState } from "react";
import { ChevronRightIcon, ChevronDownIcon, SearchIcon } from "lucide-react";
import { ProviderIcon } from "@/components/settings/provider-icon";
import { HostDialog } from "@/components/host-dialog";
import { useInteractionLayers } from "@/components/interaction-layers";
import type React from "react";
import { type ModelCatalogEntry, type ModelSlotName, type ModelsSettings, CUSTOM_PROVIDER } from "@/src/core";
import { prettyModel } from "@/components/usage-format";
import { ModelMenuList } from "@/components/settings/model-menu";
import { MenuShell } from "@/components/menu-shell";
import { notifySettingsSaved, useSettingsSaved } from "@/components/settings-signal";
import { useModelCatalog } from "@/components/model-catalog";
import { savedSlotsConfigured } from "@/components/setup-cta";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { type ProviderKeyInfo, CUSTOM_PROVIDER_INFO, CustomEndpointSetup } from "@/components/settings/keys-section";
import { ProviderMenuList, providerMenuResults } from "@/components/settings/model-menu";
import { ChatGPTBackgroundAccess } from "@/components/settings/chatgpt-connection";
import { NativeSubscriptionBackgroundAccess, SubscriptionConnections } from "@/components/settings/subscription-connections";
import { defaultOrderLevel, populateLevel } from "@/components/thinking-default";
import { ThinkingMenuList } from "@/components/settings/model-menu";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

/** The pickers' slot identity — same roster language as the Agent
 *  section's slot rows. */
const SLOT_META: Record<ModelSlotName, { label: string; roster: string }> = {
	strong: { label: "主力模型", roster: "探查、讲解" },
	cheap: { label: "轻量模型", roster: "调研、示例制作、信息提取、审核" },
	vision: { label: "视觉模型", roster: "视觉创作、阅读 PDF" },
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
	menuAnchor,
	isCustom,
	onCustomSaved,
	onBack,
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
	/** The MenuShell anchor — wired by the wrapper (its triggerRef). */
	menuAnchor: React.RefObject<HTMLDivElement | null>;
	/** Chosen provider is the custom endpoint: a base URL field joins the key
	 *  field. All three optional so plain-key callers (and tests) stay unchanged. */
	isCustom?: boolean;
	onCustomSaved?: () => void;
	onBack?: () => void;
}) {
	const roster = providerMenuResults("", [CUSTOM_PROVIDER_INFO, ...(providers ?? []).filter((p) => p.id !== CUSTOM_PROVIDER.id)]);
	return (
		<div className="flex flex-col gap-5 px-7 py-6" data-testid="setup-stage-keys">
			<div>
				<p className="mb-1 font-ui text-xs font-medium tracking-wide text-muted-foreground">第一步 · 连接服务</p>
				<h3 className="font-ui text-xl font-semibold text-foreground">{provider ? `连接 ${isCustom ? "自定义接口" : provider.label}` : "选择你的模型服务"}</h3>
				<p className="mt-1 text-sm leading-relaxed text-muted-foreground">{provider ? "连接后，选择用于学习的模型。" : "已有 API 密钥或本地模型？选择一种方式连接，即可继续配置学习模型。"}</p>
			</div>
			{!provider && <div data-testid="setup-provider-grid" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
				{roster.slice(0, 8).map((p) => <button key={p.id} type="button" data-testid={`setup-provider-${p.id}`} onClick={() => onPick(p)}
					className="group flex min-h-13 w-full items-center gap-3 rounded-lg border border-border bg-background px-3 py-2 text-left font-ui text-sm font-medium text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
					<span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted/55"><ProviderIcon provider={p.id} /></span>
					<span className="min-w-0 flex-1 truncate">{p.id === CUSTOM_PROVIDER.id ? "自定义接口" : p.label}</span>
					<ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/70 transition-colors group-hover:text-foreground" />
				</button>)}
			</div>}
			<div className="flex flex-col gap-3">
				{!provider && <div ref={menuAnchor} className="relative">
					<button
						type="button"
						aria-label="选择服务商"
						data-testid="setup-key-provider"
						aria-expanded={menuOpen}
						onClick={onToggleMenu}
						className="flex min-h-10 w-full items-center gap-2 rounded-lg border border-border bg-background px-3 font-ui text-sm text-foreground transition-colors hover:border-muted-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
				{provider && (isCustom ? <div className="rounded-xl border border-border bg-background p-4"><CustomEndpointSetup onSaved={onCustomSaved ?? onSave} onCancel={onBack} /></div> : (
					<form className="flex flex-col gap-3 rounded-xl border border-border bg-background p-4" onSubmit={(e) => { e.preventDefault(); if (value.trim() && !saving) onSave(); }}>
						<label htmlFor="setup-api-key" className="font-ui text-sm font-medium text-foreground">API 密钥</label>
							<input
								id="setup-api-key"
								type="password"
								autoComplete="off"
								spellCheck={false}
								value={value}
								onChange={(e) => onValue(e.target.value)}
								placeholder="粘贴 API 密钥…"
								aria-label={`${provider.label} API 密钥`}
								data-testid="setup-key-input"
								disabled={saving}
								autoFocus
								className="h-11 w-full rounded-lg border border-border bg-card px-3 font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring"
							/>
							<p className="text-xs leading-relaxed text-muted-foreground">密钥不会以明文显示。请确认它属于你选择的服务商。</p>
						<div className="flex items-center justify-between gap-3 pt-2">
							<Button type="button" variant="ghost" onClick={onBack} disabled={saving}>返回选择</Button>
							<Button type="submit" disabled={saving || !value.trim()} data-testid="setup-key-save">
								{saving ? "保存中…" : "保存密钥，继续"}<span aria-hidden>→</span>
							</Button>
						</div>
					</form>
				))}
				{error && (
					<p role="alert" data-testid="setup-key-error" className="text-xs text-error">
						{error}
					</p>
				)}
			</div>
			{!provider && <details data-testid="setup-subscription-options" className="rounded-xl border border-border bg-background px-4 py-3">
				<summary className="cursor-pointer font-ui text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">使用已有订阅<span className="ml-2 text-xs font-normal text-muted-foreground">ChatGPT · Copilot · Grok</span></summary>
				<div className="mt-4 border-t border-border pt-3"><SubscriptionConnections setup /></div>
			</details>}
		</div>
	);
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
}

export function SetupDialog(props: SetupDialogProps) {
	// An open owns its draft. Mount-time cache seeding avoids a key-screen
	// first frame, and reopening cannot reuse a previous open's edits.
	return props.open ? <OpenSetupDialog {...props} /> : null;
}

function OpenSetupDialog({ onClose, onDone }: SetupDialogProps) {
	const controller = useInteractionLayers();
	const { catalog, failed, refresh } = useModelCatalog();
	const catalogFailure = failed
		? "模型目录加载失败，请检查网络连接。"
		: catalog?.providers.find((provider) => provider.catalogError)
			? "部分服务商的模型目录暂时无法加载。"
			: undefined;
	const providerStageSeen = useRef(false);
	const connectionCloseRequested = useRef(false);
	const [picked, setPicked] = useState(() => prefillFromSlots(catalog?.models ?? [], catalog?.slots));
	const [levels, setLevels] = useState(() => prefillLevels(catalog));
	const editedSlots = useRef(new Set<ModelSlotName>());
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [openMenu, setOpenMenu] = useState<{ slot: ModelSlotName; kind: "model" | "thinking" } | null>(null);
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
		// Fresh metadata is always used, but a response cannot reset an
		// edited slot, including a level chosen while the request was pending.
		setPicked((prev) => {
			const next = { ...prev };
			for (const slot of SLOT_ORDER) if (!editedSlots.current.has(slot)) {
				if (pre[slot]) next[slot] = pre[slot]; else delete next[slot];
			}
			return next;
		});
		setLevels((prev) => {
			const next = { ...prev };
			for (const slot of SLOT_ORDER) if (!editedSlots.current.has(slot)) {
				if (preLevels[slot] !== undefined) next[slot] = preLevels[slot]; else delete next[slot];
			}
			return next;
		});
	}, [catalog]);

	const stage = setupStage(catalog?.providers ?? null);
	const closeAfterConnection = stage === "pickers" && providerStageSeen.current && savedSlotsConfigured(catalog?.slots);
	useEffect(() => {
		if (stage === "keys") providerStageSeen.current = true;
		if (closeAfterConnection && !connectionCloseRequested.current) {
			connectionCloseRequested.current = true;
			onClose(); // Connection recovery is not a model-settings save.
		}
	}, [stage, closeAfterConnection, onClose]);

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

	const allPicked = SLOT_ORDER.every((s) => picked[s]);

	/** Stage 1's save: PUT the pasted key, dispatch the keys signal, and
	 *  CLEAN the local key field. The fresh catalog decides whether to
	 *  close recovery or advance to the missing model slots. Shape-gate
	 *  400s keep their user-facing line inline. */
	async function saveKey() {
		if (!keyProvider || keySaving) return;
		if (!keyValue.trim()) return;
		setKeySaving(true);
		setKeyError(null);
		const res = await fetch(`/api/keys/${encodeURIComponent(keyProvider.envVar)}`, {
						method: "PUT",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ value: keyValue }),
					}).catch(() => null);
		setKeySaving(false);
		if (!res || !res.ok) {
			const body = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
			setKeyError(res ? (body?.error ?? `保存失败（${res.status}）`) : "保存失败，请检查网络连接后重试。");
			return;
		}
		setKeyProvider(null);
		setKeyValue("");
		notifySettingsSaved("keys");
	}

	async function save() {
		if (!allPicked || saving) return;
		setSaving(true);
		setError(null);
		const models: ModelsSettings = {};
		for (const slot of SLOT_ORDER) {
			const level = levels[slot];
			models[slot] = {
				// Advanced controls stay out of setup; never erase their saved choice.
				...(catalog?.slots[slot]?.cacheRetention !== undefined ? { cacheRetention: catalog.slots[slot]!.cacheRetention } : {}),
				model: { provider: picked[slot]!.provider, id: picked[slot]!.id },
				...(level ? { thinkingLevel: level } : {}),
			};
		}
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
		notifySettingsSaved("models");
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
		onCustomSaved={() => { setKeyProvider(null); setKeyValue(""); notifySettingsSaved("keys"); }}
		onBack={() => { setKeyProvider(null); setKeyValue(""); setKeyError(null); }}
		onToggleMenu={() => setKeyMenuOpen((v) => !v)}
		onCloseMenu={() => setKeyMenuOpen(false)}
		onPick={(p) => { setKeyProvider(p); setKeyValue(""); setKeyMenuOpen(false); setKeyError(null); }}
		onValue={setKeyValue}
		onSave={() => void saveKey()}
	/>;

	return <HostDialog open onClose={() => { onClose(); return "closed"; }} aria-label="设置模型"
		backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center bg-black/25 backdrop-blur-[2px]", "data-testid": "setup-backdrop" }}
		frame={<div data-testid="setup-dialog"
			className="settings-dialog-pop flex max-h-[85vh] w-[680px] max-w-[90vw] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl"
			onClick={(e) => e.stopPropagation()} />}>
				<header className="flex h-15 shrink-0 items-center gap-3 border-b border-border px-7">
					<h2 className="font-ui text-2xl font-semibold tracking-normal">{stage === "keys" ? "连接模型服务" : "设置模型"}</h2>
					<span className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground">{stage === "pickers" ? "2 / 2" : "1 / 2"}</span>
					<Hint label="关闭" binding="escape" side="left">
<button
						type="button"
						aria-label="关闭设置"
						data-testid="setup-close"
						onClick={onClose}
						className="ml-auto flex size-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						✕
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
				) : (
					<div className="flex flex-col gap-4 overflow-y-auto px-7 py-6" data-testid="setup-stage-pickers">
						<p className="text-sm leading-relaxed text-muted-foreground">
							先选主力模型。轻量和视觉如果还空着，会先用同一个模型，之后可以改。三档都有模型后才能开始对话。
						</p>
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
								<div key={slot} data-testid={`setup-slot-${slot}`} className="flex flex-col gap-2 rounded-xl border border-border bg-background p-3.5">
									<span className="flex items-center gap-1.5">
										<span className="font-ui text-sm text-foreground">{SLOT_META[slot].label}</span>
										{!catalog?.slots?.[slot]?.model && !picked[slot] && (
											<span
												data-testid={`setup-needed-${slot}`}
												className="rounded-sm border border-border px-1 py-0.5 text-[10px] font-normal tracking-wide text-muted-foreground"
											>
												待选
											</span>
										)}
									</span>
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
												className="flex h-10 min-w-40 w-full items-center gap-2 rounded-lg border border-border bg-card px-3 font-ui text-sm text-foreground transition-colors hover:border-muted-foreground/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
											>
												<span className="min-w-0 flex-1 truncate">{entry ? prettyModel(entry.id) : "选择模型…"}</span>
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
															const canSee = m.input.includes("image") || m.provider === CUSTOM_PROVIDER.id;
															setPicked((prev) => {
																const next = { ...prev, [slot]: m };
																// First setup: one usable model is enough to start.
																// Empty cheap/vision slots follow the strong pick
																// until the student changes them.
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
														footer={slotCatalog && slotCatalog.length === 0 && slot === "vision" ? "暂无支持图片输入的模型。请先添加提供视觉模型的服务商密钥。" : undefined}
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
												className="flex h-10 w-24 shrink-0 items-center gap-2 rounded-lg border border-border bg-card px-3 font-ui text-sm text-foreground transition-colors hover:border-muted-foreground/50 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
						<div className="flex items-center justify-end gap-3">
							<Button
								type="button"
								data-testid="setup-save"
								disabled={!allPicked || saving}
								onClick={() => void save()}
							>
								{saving ? "保存中…" : "保存模型，返回学习"}
							</Button>
							{error && <p className="text-xs text-error">{error}</p>}
						</div>
					</div>
				)}
		</HostDialog>;
}
