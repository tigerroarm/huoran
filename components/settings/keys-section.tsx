"use client";
/**
 * The Keys section (wave-5 polish, 2026-09-21 — owner design): a MINIMAL
 * key-value table. Provider left, masked key right, no description hints
 * (they took too much space), the "Get a key ↗" link a tiny muted guest.
 * Clicking a writable row unfolds a paste field + Save (+ Delete for a
 * file-sourced value) beneath it; Esc or a second click folds it away.
 * The Add-provider control is the LAST ROW of the table and uses the
 * app's shared dropdown look (ProviderMenuList — fuzzy search over the
 * 33 pi-ai providers).
 *
 * Owner rulings carried in:
 *  - Env-owned rows (a real environment variable owns the name — dev
 *    .env.local or launch env) render READ-ONLY + dimmed, no paste field:
 *    a paste box on a key the UI cannot make live would mislead.
 *  - OpenRouter is NOT special: one provider among 33, a row only when
 *    stored, otherwise it lives in the Add dropdown like everyone else.
 *  - Providers groups API keys, subscriptions, dictation and search.
 *    Unknown variables stay masked/read-only at the end of Model API keys.
 *
 * API: GET /api/keys (masked statuses + the providers array), PUT
 * /api/keys/:id (shape-gated 400s land inline), DELETE. Saves take
 * effect immediately. Plaintext never returns from the store.
 */

import { useEffect, useRef, useState } from "react";
import {
	AUTH_KEYS,
	CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW,
	CUSTOM_MODEL_DEFAULT_MAX_TOKENS,
	CUSTOM_PROVIDER,
	normalizeBaseUrl,
	providerDisplayLabel,
	providerDocsUrl,
	type AuthKeyStatus,
	type AuthProviderInfo,
	type CustomModel,
	type CustomModelOverride,
} from "@/src/core";
import { SettingsGroup } from "./controls.tsx";
import { SubscriptionConnections } from "./subscription-connections.tsx";
import { ClaudeCodeInstallationStatus } from "./claude-code-status.tsx";
import { ProviderMenuList, providerMenuResults } from "./model-menu.tsx";
import { useInteractionLayer, useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { MenuShell } from "@/components/menu-shell";
import { notifySettingsSaved } from "@/components/settings-signal";
import { LocalVoiceSetting } from "@/components/settings/local-voice-setting";
import { DictationLanguageSetting } from "@/components/dictation-language";

/** One pi-ai provider with plain API-key auth (the Platform seam —
 *  derived from pi-ai's own env-key table; no drift possible). */
export type ProviderKeyInfo = AuthProviderInfo;

interface KeysResponse {
	keys: AuthKeyStatus[];
	providers?: ProviderKeyInfo[];
}

/** The custom endpoint's non-secret status (GET /api/custom-provider). */
interface CustomStatus {
	keyReuseRequired: boolean;
	revision: string;
	authMode: "keyless" | "apiKey";
	keySource: "env" | "file" | "none";
	baseUrl: string;
	models: CustomModel[];
	/** User pins by model id (context / max output / thinking). */
	overrides: Record<string, CustomModelOverride>;
	manualModels: string[];
	keyPresent: boolean;
}

async function readCustomStatus(inspectKey = false): Promise<CustomStatus> {
	const response = await fetch(`/api/custom-provider${inspectKey ? "?authMode=apiKey" : ""}`);
	if (!response.ok) throw new Error("无法加载自定义接口配置。");
	const cp = await response.json() as Partial<CustomStatus>;
	return { keyReuseRequired: Boolean(cp.keyReuseRequired), revision: response.headers.get("etag") ?? "", authMode: cp.authMode ?? "keyless", keySource: cp.keySource ?? "none", baseUrl: cp.baseUrl ?? "", models: cp.models ?? [], overrides: cp.overrides ?? {}, manualModels: cp.manualModels ?? [], keyPresent: Boolean(cp.keyPresent) };
}

/** The curated tools group, pinned by id (the catalog owns the copy;
 *  these ids are the contract). Derived from the catalog (search wave,
 *  2026-09-20: the Google CSE pair retired, Tavily + Brave joined) — the
 *  section can never drift from core/auth-keys.ts again. */
const TOOL_IDS = AUTH_KEYS.map((k) => k.id) as readonly string[];

/** The custom endpoint's synthetic Add-provider entry (offered only while unconfigured). */
export const CUSTOM_PROVIDER_INFO: ProviderKeyInfo = {
	id: CUSTOM_PROVIDER.id,
	envVar: CUSTOM_PROVIDER.envVar,
	label: CUSTOM_PROVIDER.label,
};

/** The classification driving the table groups. Pure — exported for
 *  tests. OpenRouter is un-pinned (wave-5 owner ruling): no synthesis,
 *  no special row — it rides the same provider classification. */
export function classifyKeys(
	statuses: readonly AuthKeyStatus[],
	providers: readonly ProviderKeyInfo[] | undefined,
): {
	/** Stored provider keys (env or file), in GET order. */
	providerRows: AuthKeyStatus[];
	/** The curated tools rows (synthesized when absent — always shown,
	 *  they carry the docs links a first boot needs). */
	toolRows: AuthKeyStatus[];
	/** Unknown file vars — preserved, read-only. */
	unknownRows: AuthKeyStatus[];
	/** Providers without a stored key — the Add dropdown's options. */
	addable: ProviderKeyInfo[];
} {
	const byId = new Map(statuses.map((s) => [s.id, s]));
	const isTool = (id: string) => (TOOL_IDS as readonly string[]).includes(id);
	const providerEnv = new Set((providers ?? []).flatMap(({ envVar, legacyEnvVar }) =>
		legacyEnvVar ? [envVar, legacyEnvVar] : [envVar]));
	const synth = (id: string): AuthKeyStatus => ({
		id,
		info: null,
		present: false,
		masked: null,
		source: "none",
		shadowedByEnv: false,
	});
	const providerRows: AuthKeyStatus[] = [];
	const unknownRows: AuthKeyStatus[] = [];
	for (const s of statuses) {
		if (isTool(s.id)) continue;
		// The custom endpoint's key has its OWN home (the Custom endpoint
		// section), so it never shows here — not as a provider row, not as an
		// "other stored variable".
		if (s.id === CUSTOM_PROVIDER.envVar) continue;
		if (providerEnv.has(s.id) || (!s.info && providers === undefined)) providerRows.push(s);
		else if (!s.info) unknownRows.push(s);
		// (pre-interlude catalogs: a curated-but-unclassified status still
		// renders as a provider row so nothing disappears)
		else providerRows.push(s);
	}
	return {
		providerRows,
		toolRows: TOOL_IDS.map((id) => byId.get(id) ?? synth(id)),
		unknownRows,
		addable: (providers ?? []).filter((p) => !byId.has(p.envVar)),
	};
}

/** A key row names its credential, not whichever provider sorts first.
 * Pi exposes Zen and Go separately but both read OPENCODE_API_KEY; this app's
 * default setup binds OpenCode Go, so the shared row names Go explicitly. */
export function providerKeyLabel(id: string, providers: readonly ProviderKeyInfo[] | undefined): string | undefined {
	const matches = providers?.filter((p) => p.envVar === id);
	if (matches?.some((p) => p.id === "opencode") && matches.some((p) => p.id === "opencode-go")) return "OpenCode Go（与 Zen 共用 Key）";
	if (providers?.some((p) => p.legacyEnvVar === id)) {
		if (id === "QWEN_TOKEN_PLAN_API_KEY") return "Qwen Token Plan";
		if (id === "QWEN_TOKEN_PLAN_CN_API_KEY") return "Qwen Token Plan CN";
	}
	const first = matches?.[0];
	return first ? providerDisplayLabel(first) : undefined;
}

function providerDocsForEnv(
	envVar: string,
	providers: readonly ProviderKeyInfo[] | undefined,
): string | undefined {
	const matches = providers?.filter((provider) => provider.envVar === envVar) ?? [];
	const preferred = matches.find((provider) => provider.id === "opencode-go") ?? matches[0];
	return preferred ? providerDocsUrl(preferred.id) : undefined;
}

function localizedMask(masked: string): string {
	const suffix = masked.match(/^(.*) \((\d+) chars\)$/);
	return suffix ? `${suffix[1]} · ${suffix[2]} 个字符` : masked;
}

/** The minimal status line, e.g. "…ab12 · 64 个字符" (" · 环境变量" marks
 *  an environment-owned value — the row itself is read-only then). Pure. */
export function keyStatusLine(status: AuthKeyStatus): string {
	if (!status.present || !status.masked) return "未设置";
	return `${localizedMask(status.masked)}${status.source === "env" ? " · 环境变量" : ""}`;
}

/** One table row: label left, tiny docs link + status right. Writable
 *  rows click-unfold an editor beneath (owner interaction); env-owned
 *  rows are dimmed and read-only (a paste box there would mislead). */
function KeyTableRow({
	label,
	docsUrl,
	status,
	expanded,
	onToggle,
	onSave,
	onDelete,
	onCancel,
	testid,
}: {
	label: string;
	/** The "Get a key ↗" target — curated keys carry one. */
	docsUrl?: string;
	status: AuthKeyStatus;
	expanded: boolean;
	onToggle: () => void;
	onSave: (value: string) => Promise<string | null>;
	onDelete?: () => Promise<string | null>;
	/** Folds the editor (owner, fix wave: the way OUT of a paste prompt
	 *  must be visible — Cancel beside Save/Delete, not only Esc). */
	onCancel: () => void;
	testid: string;
}) {
	const envOwned = status.source === "env";
	const [value, setValue] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function save() {
		if (!value.trim() || busy) return;
		setBusy(true);
		setError(null);
		const err = await onSave(value);
		if (err) setError(err);
		else setValue("");
		setBusy(false);
	}

	async function remove() {
		if (busy || !onDelete) return;
		setBusy(true);
		setError(null);
		const err = await onDelete();
		if (err) setError(err);
		setBusy(false);
	}

	// INLINE editing (owner, fix wave: "type the keys in line — more
	// table-like"): the expanded row becomes the editor itself — label
	// left, the paste field filling the middle, Save | Cancel (| Delete)
	// right — instead of a second line beneath the row.
	if (expanded && !envOwned) {
		return (
			<div data-testid={testid}>
				{/* 移动端(<md)将服务名、全宽 44px 输入框与操作按钮折行排布，防止长服务名与密钥输入互相挤压；md 起恢复单行内联表格。 */}
				<div className="flex flex-wrap items-center gap-2 rounded-sm px-1 py-1.5 md:flex-nowrap" data-testid={`${testid}-editor`}>
					<span className="w-full min-w-0 break-words font-ui text-xs text-foreground md:w-auto md:shrink-0">{label}</span>
					<input
						type="text"
						value={value}
						onChange={(e) => setValue(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") void save();
						}}
						placeholder="粘贴密钥…"
						aria-label={`${label} 密钥`}
						data-testid={`${testid}-input`}
						disabled={busy}
						autoFocus
						className="h-7 min-h-11 min-w-0 flex-1 basis-full rounded-sm border border-border bg-background px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50 md:min-h-0 md:basis-auto md:px-1.5"
					/>
					<button
						type="button"
						onClick={() => void save()}
						disabled={busy || !value.trim()}
						data-testid={`${testid}-save`}
						className="inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline md:min-h-0 md:px-0"
					>
						保存
					</button>
					<button
						type="button"
						onClick={onCancel}
						disabled={busy}
						data-testid={`${testid}-cancel`}
						className="inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline md:min-h-0 md:px-0"
					>
						取消
					</button>
					{status.present && status.source === "file" && onDelete && (
						<button
							type="button"
							onClick={() => void remove()}
							disabled={busy}
							data-testid={`${testid}-delete`}
							className="inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-muted-foreground/70 underline-offset-2 hover:text-error hover:underline md:min-h-0 md:px-0"
						>
							删除
						</button>
					)}
				</div>
				{error && (
					<p role="alert" data-testid={`${testid}-error`} className="px-1 text-xs text-error">
						{error}
					</p>
				)}
			</div>
		);
	}

	const statusText = keyStatusLine(status);
	return (
		<div data-testid={testid} className={envOwned ? "opacity-40" : undefined}>
			<button
				type="button"
				aria-expanded={expanded}
				data-testid={`${testid}-row`}
				onClick={() => !envOwned && onToggle()}
				className={`flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-sm px-1 py-2 text-left md:min-h-0 md:flex-nowrap md:py-1.5 ${
					envOwned ? "cursor-default" : "cursor-pointer transition-colors hover:bg-accent/50"
				}`}
			>
				<span className="min-w-0 break-words font-ui text-xs text-foreground">{label}</span>
				<span className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1 md:shrink-0 md:flex-nowrap">
					{docsUrl && (
						<a
							href={docsUrl}
							target="_blank"
							rel="noreferrer"
							onClick={(e) => e.stopPropagation()}
							className="shrink-0 whitespace-nowrap text-xs text-muted-foreground/75 underline-offset-2 hover:text-foreground hover:underline md:text-[10px] md:text-muted-foreground/60"
						>
							获取密钥 ↗
						</a>
					)}
					<span
						data-testid={`${testid}-status`}
						title={statusText}
						className="min-w-0 max-w-full truncate font-mono text-[11px] text-muted-foreground"
					>
						{statusText}
					</span>
				</span>
			</button>
			{error && (
				<p role="alert" data-testid={`${testid}-error`} className="pl-1 text-xs text-error md:pl-6">
					{error}
				</p>
			)}
		</div>
	);
}

/** The Add-provider control — the table's last row, the app's shared
 *  dropdown look (portaled menu, the search + arrow-walk machine). */
function AddProviderRow({
	addable,
	onPick,
}: {
	addable: ProviderKeyInfo[];
	onPick: (p: ProviderKeyInfo) => void;
}) {
	const [open, setOpen] = useState(false);
	const anchorRef = useRef<HTMLDivElement>(null);
	const interactions = useInteractionLayers();

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="add-provider-menu"]'))) return;
			const target = e.target as Node;
			if (anchorRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) setOpen(false);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [open, interactions]);

	return (
		<div ref={anchorRef} className="relative">
			<button
				type="button"
				aria-expanded={open}
				data-testid="add-provider"
				onClick={() => setOpen((v) => !v)}
				className="flex min-h-11 w-full items-center justify-between gap-3 rounded-sm px-1 py-2 text-left font-ui text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground md:min-h-0 md:py-1.5"
			>
				<span>+ 添加服务商</span>
			</button>
			{open && (
				<MenuShell
					anchorRef={anchorRef}
					testid="add-provider-menu"
					onClose={() => { setOpen(false); return "closed"; }}
					preferredSide="down"
					menuClass="flex w-72 max-w-[calc(100vw-1rem)] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
				>
					{/* Close on pick (owner, fix wave): a chosen provider ends
					    the dropdown — the paste row is the next step. */}
					<ProviderMenuList
						providers={providerMenuResults("", addable)}
						onPick={(p) => {
							setOpen(false);
							onPick(p);
						}}
					/>
				</MenuShell>
			)}
		</div>
	);
}

export function KeysSection({
	/** A deep-linked row to unfold on arrival (zero-keys wave): the
	 *  dictation error's click lands here on DEEPGRAM_API_KEY. Followed
	 *  while mounted too — the settings dialog's while-open retarget
	 *  pattern. undefined = nothing seeded. */
	initialRow,
}: {
	initialRow?: string;
}) {
	const [statuses, setStatuses] = useState<AuthKeyStatus[] | null>(null);
	const [providers, setProviders] = useState<ProviderKeyInfo[] | undefined>(undefined);
	const [loading, setLoading] = useState(true);
	/** The unfolded row (its id), null = all folded. Seeded by the
	 *  deep-link (initialRow) and re-followed when it retargets. */
	const [openRow, setOpenRow] = useState<string | null>(initialRow ?? null);
	/** The paste editor for a freshly chosen Add-provider target. */
	const [adding, setAdding] = useState<ProviderKeyInfo | null>(null);
	// Only previously opened providers are cached. Escape folds their editors
	// without destroying drafts; explicit Save/Cancel still discard them.
	const [addingEditors, setAddingEditors] = useState<ProviderKeyInfo[]>([]);
	const [addError, setAddError] = useState<string | null>(null);
	/** The custom endpoint's status + whether its connect editor is open. */
	const [custom, setCustom] = useState<CustomStatus | null>(null);
	const [addingCustom, setAddingCustom] = useState(false);
	const [customEditorMounted, setCustomEditorMounted] = useState(false);
	const editorScopeRef = useRef<HTMLDivElement>(null);
	useInteractionLayer({
		kind: "view", rootRef: editorScopeRef,
		enabled: openRow !== null || adding !== null || addingCustom,
		onClose: () => {
			setOpenRow(null);
			setAdding(null);
			setAddingCustom(false);
			return "closed";
		},
	});
	const discardCustomEditor = () => { setAddingCustom(false); setCustomEditorMounted(false); };
	const discardProviderEditor = (id: string) => {
		setAdding(null);
		setAddingEditors(editors => editors.filter(provider => provider.id !== id));
	};

	const reload = async () => {
		try {
			const body = (await fetch("/api/keys").then((r) => r.json())) as KeysResponse;
			setStatuses(body.keys ?? []);
			if (body.providers) setProviders(body.providers);
		} catch {
			setStatuses([]);
		} finally {
			setLoading(false);
		}
		// Best-effort and independent: the custom endpoint's status must never
		// blank the provider-key list above if its fetch fails.
		try {
			setCustom(await readCustomStatus());
		} catch {
			/* custom status unavailable — leave it unset */
		}
	};

	useEffect(() => {
		void reload();
	}, []);

	// The deep-link follow: a retarget while the section is open (the
	// same while-open pattern the dialog's section nav uses) unfolds the
	// named row; a fresh mount seeds it via the useState initializer.
	useEffect(() => {
		if (initialRow !== undefined) setOpenRow(initialRow);
	}, [initialRow]);

	async function saveKey(id: string, value: string): Promise<string | null> {
		const res = await fetch(`/api/keys/${id}`, {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ value }),
		}).catch(() => null);
		if (!res) return "无法确认保存结果，请检查网络后重试。";
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
			return typeof body?.error === "string" ? body.error : `保存失败（状态码 ${res.status}）`;
		}
		await reload();
		// The cross-surface keys signal (zero-keys wave): the zero-keys pill,
		// the setup dialog's stage advance, and any other keys reader hear
		// that a key landed — deletions included (see deleteKey below).
		notifySettingsSaved("keys");
		return null;
	}

	async function deleteKey(id: string): Promise<string | null> {
		const res = await fetch(`/api/keys/${id}`, { method: "DELETE" }).catch(() => null);
		if (!res) return "无法确认删除结果，请检查网络后重试。";
		if (!res.ok) {
			const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
			return typeof body?.error === "string" ? body.error : `删除失败（状态码 ${res.status}）`;
		}
		await reload();
		notifySettingsSaved("keys");
		return null;
	}

	/** Forget the custom endpoint (config + key server-side), same rhythm as
	 *  deleteKey: fire, re-read, broadcast so the catalog narrows everywhere. */
	async function disconnectCustom(revision: string): Promise<string | null> {
		const res = await fetch("/api/custom-provider", { method: "DELETE", headers: { "content-type": "application/json", "if-match": revision }, body: JSON.stringify({}) }).catch(() => null);
		if (!res?.ok) return res ? ((await res.json().catch(() => ({}))).error ?? "断开失败。") : "断开失败，请检查网络后重试。";
		discardCustomEditor();
		await reload();
		notifySettingsSaved("keys");
		return null;
	}

	if (loading || statuses === null) {
		return <p className="px-6 py-5 text-xs text-muted-foreground/70">正在加载密钥…</p>;
	}

	const { providerRows, toolRows, unknownRows, addable } = classifyKeys(statuses, providers);

	async function saveNewProvider(p: ProviderKeyInfo, value: string) {
		const err = await saveKey(p.envVar, value);
		if (err) setAddError(err);
		else {
			discardProviderEditor(p.id);
			setAddError(null);
		}
	}

	return (
		<div ref={editorScopeRef} className="contents">
			<SettingsGroup label="模型 API 密钥" testid="group-provider-keys">
				{providerRows.map((status) => (
					<KeyTableRow
						key={status.id}
						label={providerKeyLabel(status.id, providers) ?? status.info?.label ?? status.id}
						docsUrl={status.info?.docsUrl ?? providerDocsForEnv(status.id, providers)}
						status={status}
						expanded={openRow === status.id}
						onToggle={() => setOpenRow(openRow === status.id ? null : status.id)}
						onSave={async (v) => {
							const err = await saveKey(status.id, v);
							if (!err) setOpenRow(null); // fold on success — rest state
							return err;
						}}
						onCancel={() => setOpenRow(null)}
						onDelete={() => deleteKey(status.id)}
						testid={`key-${status.id.toLowerCase()}`}
					/>
				))}
				{custom?.baseUrl && (
					<CustomEndpointRow
						status={custom}
						expanded={addingCustom}
						onToggle={() => { setCustomEditorMounted(true); setAddingCustom((v) => !v); }}
					/>
				)}
				{customEditorMounted && (
					<div hidden={!addingCustom} inert={!addingCustom} style={{ display: addingCustom ? undefined : "none" }}>
					<CustomEndpointEditor
						active={addingCustom}
						revision0={custom?.revision ?? ""}
						authMode0={custom?.authMode ?? "keyless"}
						keySource0={custom?.keySource ?? "none"}
						keyReuseRequired0={custom?.keyReuseRequired ?? false}
						onReload={async () => { await reload(); discardCustomEditor(); }}
						baseUrl0={custom?.baseUrl ?? ""}
						keyPresent={custom?.keyPresent ?? false}
						models={custom?.models ?? []}
						overrides={custom?.overrides ?? {}}
						manualModels0={custom?.manualModels ?? []}
						onSaved={async () => {
							discardCustomEditor();
							await reload();
							notifySettingsSaved("keys");
						}}
						onPinsSaved={async () => {
							await reload();
							notifySettingsSaved("keys");
						}}
						onDelete={disconnectCustom}
						onCancel={discardCustomEditor}
					/>
					</div>
				)}
				{providers !== undefined && (
					<AddProviderRow
						addable={custom?.baseUrl ? addable : [...addable, CUSTOM_PROVIDER_INFO]}
						onPick={(p) => {
							setAddError(null);
							if (p.id === CUSTOM_PROVIDER.id) {
								setAdding(null);
								setCustomEditorMounted(true);
								setAddingCustom(true);
							} else {
								setAddingCustom(false);
								setAddingEditors(editors => editors.some(provider => provider.id === p.id) ? editors : [...editors, p]);
								setAdding(p);
							}
						}}
					/>
				)}
				{addingEditors.map(provider => (
					<div key={provider.id} hidden={adding?.id !== provider.id} inert={adding?.id !== provider.id}
						style={{ display: adding?.id === provider.id ? undefined : "none" }}
						className="flex flex-wrap items-center gap-2 rounded-sm px-1 py-1.5 md:flex-nowrap" data-testid={`key-${provider.id}-editor`}>
						<span className="min-w-0 break-words font-ui text-xs text-foreground md:shrink-0">{providerDisplayLabel(provider)}</span>
						<AddProviderEditor provider={provider} docsUrl={providerDocsUrl(provider.id)} active={adding?.id === provider.id} onSave={(v) => void saveNewProvider(provider, v)} onCancel={() => discardProviderEditor(provider.id)} error={addError} />
					</div>
				))}
				{unknownRows.length > 0 && <div data-testid="group-unknown-keys">
					{unknownRows.map((status) => <div key={status.id} data-testid={`unknown-${status.id}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 py-1.5 opacity-40 md:flex-nowrap">
						<span className="min-w-0 break-all font-mono text-xs text-foreground">{status.id}</span>
						<span className="min-w-0 max-w-full truncate font-mono text-[11px] text-muted-foreground md:shrink-0">{localizedMask(status.masked ?? "")}</span>
					</div>)}
				</div>}
			</SettingsGroup>

			<SettingsGroup label="订阅" testid="group-subscriptions">
				<details data-testid="subscription-connections-details" className="px-1">
					<summary className="min-h-11 cursor-pointer py-3 leading-5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-0 md:py-1.5 md:leading-normal">
						使用已有账号登录（可选）
					</summary>
					<div className="mt-2 border-t border-border pt-3">
						<SubscriptionConnections />
					</div>
				</details>
			</SettingsGroup>

			<SettingsGroup label="外部 CLI" testid="group-external-cli">
				<details data-testid="external-cli-details" className="px-1">
					<summary className="min-h-11 cursor-pointer py-3 leading-5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-0 md:py-1.5 md:leading-normal">
						使用本机命令行工具（可选）
					</summary>
					<div className="mt-2 border-t border-border pt-3">
						<ClaudeCodeInstallationStatus />
					</div>
				</details>
			</SettingsGroup>

			{(["Dictation", "Search"] as const).map((group) => <SettingsGroup key={group} label={group === "Dictation" ? "语音输入" : "搜索"} testid={group === "Dictation" ? "group-dictation" : "group-search"}>
				{group === "Dictation" && toolRows.filter((status) => status.id === "DEEPGRAM_API_KEY").map((status) => (
					<KeyTableRow
						key={status.id}
						label={status.info?.label ?? status.id}
						docsUrl={status.info?.docsUrl}
						status={status}
						expanded={openRow === status.id}
						onToggle={() => setOpenRow(openRow === status.id ? null : status.id)}
						onSave={async (v) => {
							const err = await saveKey(status.id, v);
							if (!err) setOpenRow(null);
							return err;
						}}
						onCancel={() => setOpenRow(null)}
						onDelete={() => deleteKey(status.id)}
						testid={`key-${status.id.toLowerCase()}`}
					/>
				))}
				{group === "Dictation" && <>
					<LocalVoiceSetting />
					<DictationLanguageSetting />
					<p data-testid="dictation-setup-hint" className="px-1 text-[11px] leading-relaxed text-muted-foreground/70">
						在 <a
							href="https://console.deepgram.com/"
							target="_blank"
							rel="noreferrer"
							className="underline underline-offset-2 hover:text-foreground"
						>Deepgram 控制台</a>创建一个权限不低于 Member 的 API 密钥，然后在上方添加。
					</p>
				</>}
				{group === "Search" && <>
					<p data-testid="free-search-note" className="px-1 pb-1 text-xs leading-relaxed text-muted-foreground">
						DuckDuckGo 免费联网搜索已默认启用，无需密钥。
					</p>
					<details data-testid="advanced-search-keys" className="px-1">
						<summary className="min-h-11 cursor-pointer py-3 leading-5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:min-h-0 md:py-1.5 md:leading-normal">
							可选：接入其他搜索 API
						</summary>
						<div className="pt-1">
							{toolRows.filter((status) => status.id !== "DEEPGRAM_API_KEY").map((status) => (
								<KeyTableRow
									key={status.id}
									label={status.info?.label ?? status.id}
									docsUrl={status.info?.docsUrl}
									status={status}
									expanded={openRow === status.id}
									onToggle={() => setOpenRow(openRow === status.id ? null : status.id)}
									onSave={async (v) => {
										const err = await saveKey(status.id, v);
										if (!err) setOpenRow(null);
										return err;
									}}
									onCancel={() => setOpenRow(null)}
									onDelete={() => deleteKey(status.id)}
									testid={`key-${status.id.toLowerCase()}`}
								/>
							))}
						</div>
					</details>
				</>}
			</SettingsGroup>)}

		</div>
	);
}

/** The paste field for a provider chosen in the Add dropdown — rendered
 *  beneath the Add row until saved or cancelled. */
function AddProviderEditor({
	provider,
	docsUrl,
	active,
	onSave,
	onCancel,
	error,
}: {
	provider: ProviderKeyInfo;
	docsUrl?: string;
	active: boolean;
	onSave: (value: string) => void;
	onCancel: () => void;
	error: string | null;
}) {
	const [value, setValue] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);
	const interactions = useInteractionLayers();
	useEffect(() => {
		if (active && isInteractionScopeEligible(inputRef.current, interactions)) inputRef.current?.focus();
	}, [active, interactions]);
	return (
		<>
			{docsUrl && (
				<a
					href={docsUrl}
					target="_blank"
					rel="noreferrer"
					className="shrink-0 whitespace-nowrap text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
					data-testid={`key-${provider.id}-docs`}
				>
					获取 Key ↗
				</a>
			)}
			<input
				ref={inputRef}
				type="text"
				value={value}
				onChange={(e) => setValue(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter" && value.trim()) onSave(value);
				}}
				placeholder="粘贴密钥…"
				aria-label={`${provider.label} 密钥`}
				data-testid={`key-${provider.id}-input`}
				autoFocus={active}
				className="h-7 min-h-11 min-w-0 flex-1 basis-full rounded-sm border border-border bg-background px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50 md:min-h-0 md:basis-auto md:px-1.5"
			/>
			<button
				type="button"
				onClick={() => value.trim() && onSave(value)}
				disabled={!value.trim()}
				data-testid={`key-${provider.id}-save`}
				className="inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline md:min-h-0 md:px-0"
			>
				保存
			</button>
			<button
				type="button"
				onClick={onCancel}
				data-testid={`key-${provider.id}-cancel`}
				className="inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline md:min-h-0 md:px-0"
			>
				取消
			</button>
			{error && (
				<p role="alert" className="w-full pl-0 text-xs text-error" data-testid={`key-${provider.id}-error`}>
					{error}
				</p>
			)}
		</>
	);
}

/** One donor editor for first setup and Settings; setup omits offline pin and
 * disconnect controls, while authentication/revisions/manual IDs stay identical. */
export function CustomEndpointSetup({ onSaved, onCancel }: { onSaved: () => void | Promise<void>; onCancel?: () => void }) {
	const [status, setStatus] = useState<CustomStatus | null>(null);
	const [error, setError] = useState(false);
	async function reload() {
		try { setStatus(await readCustomStatus()); setError(false); }
		catch { setError(true); }
	}
	useEffect(() => { void reload(); }, []);
	if (!status || error) return <div className="flex items-center gap-3 text-sm" role="status">{error ? "无法加载自定义接口配置。" : "正在加载自定义接口配置…"}{error && <button onClick={() => void reload()}>重试</button>}{onCancel && <button type="button" className="ml-auto text-muted-foreground hover:text-foreground" onClick={onCancel}>返回选择</button>}</div>;
	return <CustomEndpointEditor key={status.revision} setup revision0={status.revision} authMode0={status.authMode} keySource0={status.keySource} keyReuseRequired0={status.keyReuseRequired} baseUrl0={status.baseUrl} keyPresent={status.keyPresent} models={status.models} overrides={status.overrides} manualModels0={status.manualModels} onSaved={onSaved} onPinsSaved={reload} onReload={reload} onCancel={onCancel ?? reload} />;
}

/** The custom endpoint's status row (shown once configured); clicking re-opens the editor. */
function CustomEndpointRow({
	status,
	expanded,
	onToggle,
}: {
	status: CustomStatus;
	expanded: boolean;
	onToggle: () => void;
}) {
	const count = status.models.length;
	const line = `${status.baseUrl} · ${count} 个模型 · ${status.authMode === "keyless" ? "无需密钥" : status.keyPresent ? "API 密钥" : "缺少 API 密钥"}`;
	return (
		<div data-testid="custom-endpoint-row">
			<button
				type="button"
				data-testid="custom-endpoint-row-btn"
				aria-expanded={expanded}
				onClick={onToggle}
				className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-sm px-1 py-2 text-left cursor-pointer transition-colors hover:bg-accent/50 md:min-h-0 md:flex-nowrap md:py-1.5"
			>
				<span className="shrink-0 font-ui text-xs text-foreground">自定义接口</span>
				<span data-testid="custom-endpoint-status" title={line} className="min-w-0 max-w-full truncate font-mono text-[11px] text-muted-foreground md:max-w-[60%]">
					{line}
				</span>
			</button>
		</div>
	);
}

/** A pin row's raw input state — "" means "no pin": the endpoint's own value,
 *  then the compiled default, decides. `reasoning` is tri-state. */
interface PinDraft {
	context: string;
	maxTokens: string;
	reasoning: "" | "on" | "off";
}

const pinDraft = (pin: CustomModelOverride | undefined): PinDraft => ({
	context: pin?.context === undefined ? "" : String(pin.context),
	maxTokens: pin?.maxTokens === undefined ? "" : String(pin.maxTokens),
	reasoning: pin?.reasoning === undefined ? "" : pin.reasoning ? "on" : "off",
});

/** One draft row per discovered model, seeded from the stored pins. */
function draftsFor(
	models: readonly CustomModel[],
	overrides: Record<string, CustomModelOverride>,
): Record<string, PinDraft> {
	return Object.fromEntries(models.map((m) => [m.id, pinDraft(overrides[m.id])]));
}

/** Drafts → the PATCH payload (replace-whole): a blank field sends nothing and
 *  a fully blank model is absent — which IS the un-pin. */
function pinsPayload(drafts: Record<string, PinDraft>): Record<string, CustomModelOverride> {
	const out: Record<string, CustomModelOverride> = {};
	for (const [id, d] of Object.entries(drafts)) {
		const pin: CustomModelOverride = {};
		if (d.context.trim()) pin.context = Number(d.context);
		if (d.maxTokens.trim()) pin.maxTokens = Number(d.maxTokens);
		if (d.reasoning !== "") pin.reasoning = d.reasoning === "on";
		if (Object.keys(pin).length) Object.defineProperty(out, id, { value: pin, enumerable: true });
	}
	return out;
}

/** testids must survive ids carrying slashes, colons, dots. */
const pinTestid = (prefix: string, id: string) => `${prefix}-${id.replace(/[^a-z0-9-]/gi, "_")}`;

/** The custom endpoint's connect editor: base URL + key → POST /api/custom-provider
 *  (validate + discover + register), and the per-model limits form → PATCH (pins,
 *  no probe, so it works with the local server switched off). Image capability is
 *  detected automatically. */
function CustomEndpointEditor({
	setup = false,
	active = true,
	revision0, authMode0, keySource0, keyReuseRequired0, onReload,
	baseUrl0,
	keyPresent: initialKeyPresent,
	models,
	overrides,
	manualModels0,
	onSaved,
	onPinsSaved,
	onCancel,
	onDelete,
}: {
	setup?: boolean;
	active?: boolean;
	revision0: string;
	authMode0: "keyless" | "apiKey";
	keySource0: "env" | "file" | "none";
	keyReuseRequired0: boolean;
	onReload: () => void | Promise<void>;
	baseUrl0: string;
	keyPresent: boolean;
	/** The discovered models — one limits row each. */
	models: readonly CustomModel[];
	/** Their stored user pins. */
	overrides: Record<string, CustomModelOverride>;
	manualModels0: readonly string[];
	onSaved: () => void | Promise<void>;
	/** Pins saved — the editor stays open (a form, not a connect). */
	onPinsSaved: () => void | Promise<void>;
	onCancel: () => void;
	onDelete?: (revision: string) => Promise<string | null>;
}) {
	const baseUrlRef = useRef<HTMLInputElement>(null);
	const interactions = useOptionalInteractionLayers();
	useEffect(() => {
		if (active && isInteractionScopeEligible(baseUrlRef.current, interactions)) baseUrlRef.current?.focus();
	}, [active, interactions]);
	const [revision, setRevision] = useState(revision0);
	const [authMode, setAuthMode] = useState(authMode0);
	const [keySource, setKeySource] = useState(keySource0);
	const [keyPresent, setKeyPresent] = useState(initialKeyPresent);
	const [keyReuseRequired, setKeyReuseRequired] = useState(keyReuseRequired0);
	const [authLoading, setAuthLoading] = useState(false);
	const [reuseKey, setReuseKey] = useState(false);
	useEffect(() => {
		if (authMode !== "apiKey") return;
		let cancelled = false;
		setAuthLoading(true);
		readCustomStatus(true).then((status) => {
			if (cancelled) return;
			setKeySource(status.keySource);
			setKeyPresent(status.keyPresent);
			setKeyReuseRequired(status.keyReuseRequired);
			if (status.keySource === "env") setKey("");
		}).catch(() => { if (!cancelled) setError("无法检查当前生效的密钥。请重新加载配置后重试。"); })
			.finally(() => { if (!cancelled) setAuthLoading(false); });
		return () => { cancelled = true; };
	}, [authMode]);
	const [baseUrl, setBaseUrl] = useState(baseUrl0);
	const [key, setKey] = useState("");
	const [keyTouched, setKeyTouched] = useState(false);
	const [manualModels, setManualModels] = useState(manualModels0.join(", "));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// The limits form: edited drafts over the stored pins, plus the last saved
	// payload as the dirty baseline (the server's echo is what gets stored).
	const [drafts, setDrafts] = useState<Record<string, PinDraft>>(() => draftsFor(models, overrides));
	const [baseline, setBaseline] = useState(() => JSON.stringify(pinsPayload(draftsFor(models, overrides))));
	const [pinsBusy, setPinsBusy] = useState(false);
	const [pinsError, setPinsError] = useState<string | null>(null);
	const changedTarget = normalizeBaseUrl(baseUrl) !== normalizeBaseUrl(baseUrl0);
	const canConnect = Boolean(baseUrl.trim()) && (authMode === "keyless" || (!authLoading && ((Boolean(key.trim()) && keySource !== "env") || (keyPresent && (!(changedTarget || keyReuseRequired) || reuseKey)))));

	const draftOf = (m: CustomModel): PinDraft => drafts[m.id] ?? pinDraft(overrides[m.id]);
	const setDraft = (m: CustomModel, patch: Partial<PinDraft>) =>
		setDrafts((prev) => ({ ...prev, [m.id]: { ...draftOf(m), ...patch } }));
	const current = Object.fromEntries(models.map((m) => [m.id, draftOf(m)])) as Record<string, PinDraft>;
	const dirty = JSON.stringify(pinsPayload(current)) !== baseline;

	async function savePins() {
		if (pinsBusy || busy || !dirty) return;
		setPinsBusy(true);
		setPinsError(null);
		const res = await fetch("/api/custom-provider", {
			method: "PATCH",
			headers: { "content-type": "application/json", "if-match": revision },
			body: JSON.stringify({ overrides: pinsPayload(current) }),
		}).catch(() => null);
		if (!res || !res.ok) {
			const b = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
			setPinsError(res ? (b?.error ?? `保存失败（状态码 ${res.status}）`) : "保存失败，请检查网络后重试。");
			setPinsBusy(false);
			return;
		}
		setRevision(res.headers.get("etag") ?? revision);
		// The server's stored map is the truth — echo it back.
		const body = (await res.json().catch(() => null)) as { overrides?: Record<string, CustomModelOverride> } | null;
		const next = draftsFor(models, body?.overrides ?? pinsPayload(current));
		setDrafts(next);
		setBaseline(JSON.stringify(pinsPayload(next)));
		await onPinsSaved();
		setPinsBusy(false);
	}

	async function save() {
		if (busy || pinsBusy || !canConnect) return;
		setBusy(true);
		setError(null);
		const res = await fetch("/api/custom-provider", {
			method: "POST",
			headers: { "content-type": "application/json", "if-match": revision },
			body: JSON.stringify({ baseUrl, authMode, reuseKey, manualModels, ...(authMode === "apiKey" && keyTouched && key.trim() && keySource !== "env" ? { key } : {}) }),
		}).catch(() => null);
		if (!res || !res.ok) {
			const b = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
			setError(res ? (b?.error ?? `连接失败（状态码 ${res.status}）`) : "连接失败，请检查网络后重试。");
			setBusy(false);
			return;
		}
		await onSaved();
		setBusy(false);
	}

	return (
		<div data-testid="custom-endpoint-editor" className={setup ? "flex flex-col gap-3" : "flex flex-col gap-2 rounded-sm px-1 py-1.5"}>
			<div className={setup ? "flex flex-col gap-2" : "flex flex-wrap items-center gap-2 md:flex-nowrap"}>
				<span className={setup ? "font-ui text-sm font-medium text-foreground" : "shrink-0 font-ui text-xs text-foreground"}>{setup ? "接口地址（Base URL）" : "自定义接口"}</span>
				<input
					ref={baseUrlRef}
					type="text"
					value={baseUrl}
					onChange={(e) => setBaseUrl(e.target.value)}
					placeholder="基础 URL，例如 http://localhost:11434/v1"
					aria-label="自定义接口基础 URL"
					data-testid="custom-baseurl-input"
					disabled={busy}
					autoFocus={active}
					className={setup ? "h-11 w-full rounded-lg border border-border bg-card px-3 font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring" : "h-7 min-h-11 min-w-0 flex-1 basis-full rounded-sm border border-border bg-background px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50 md:min-h-0 md:basis-auto md:px-1.5"}
				/>
			</div>
			{setup && <label htmlFor="setup-custom-models" className="font-ui text-sm font-medium text-foreground">模型 ID（可选）</label>}
			<input
				id={setup ? "setup-custom-models" : undefined}
				type="text"
				value={manualModels}
				onChange={(e) => setManualModels(e.target.value)}
				placeholder="模型 ID，用逗号分隔；可选，接口没有 /models 列表时需要填写"
				aria-label="自定义接口模型 ID"
				data-testid="custom-models-input"
				disabled={busy}
				className={setup ? "h-11 w-full rounded-lg border border-border bg-card px-3 font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring" : "h-7 min-h-11 w-full min-w-0 rounded-sm border border-border bg-background px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50 md:min-h-0 md:px-1.5"}
			/>
			<label className={setup ? "flex items-center justify-between gap-2 text-sm" : "flex flex-wrap items-center gap-2 text-xs"}>认证方式
				<select className={setup ? "h-10 rounded-lg border border-border bg-card px-3 text-sm" : "min-h-11 max-w-full rounded-sm border border-border bg-background px-2 text-xs md:min-h-0 md:border-0 md:bg-transparent md:px-0"} aria-label="自定义接口认证方式" data-testid="custom-auth-mode" value={authMode} disabled={busy || pinsBusy} onChange={(e) => { setAuthMode(e.target.value as "keyless" | "apiKey"); setReuseKey(false); }}>
					<option value="keyless">无需密钥</option><option value="apiKey">API 密钥</option>
				</select>
			</label>
			{authMode === "apiKey" && keySource === "env" && <p className="text-[11px] text-muted-foreground" data-testid="custom-env-owned">当前密钥由环境变量提供。要更换，请修改环境变量。</p>}
			{authMode === "apiKey" && keyPresent && (changedTarget || keyReuseRequired) && <label className="text-[11px]"><input type="checkbox" data-testid="custom-reuse-key" checked={reuseKey} onChange={(e) => setReuseKey(e.target.checked)} /> 允许为此 URL 复用现有有效密钥</label>}
			<div className={setup ? "flex flex-wrap items-center gap-3" : "flex flex-wrap items-center gap-2 md:flex-nowrap"}>
				{authMode === "apiKey" && <input
					type="password"
					value={key}
					onChange={(e) => {
						setKey(e.target.value);
						setKeyTouched(true);
					}}
					placeholder={keyPresent ? "留空则继续使用当前密钥" : "API 密钥"}
					aria-label="自定义接口 API 密钥"
					data-testid="custom-key-input"
					disabled={busy || pinsBusy || keySource === "env"}
					className={setup ? "h-11 w-full rounded-lg border border-border bg-card px-3 font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring" : "h-7 min-h-11 min-w-0 flex-1 basis-full rounded-sm border border-border bg-background px-2 font-mono text-xs text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50 md:min-h-0 md:basis-auto md:px-1.5"}
				/>}
				{setup && <button type="button" onClick={onCancel} disabled={busy} data-testid="custom-cancel" className="min-h-10 rounded-lg px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">返回选择</button>}
				<button
					type="button"
					onClick={() => void save()}
					disabled={busy || pinsBusy || !canConnect}
					data-testid="custom-save"
					className={setup ? "ml-auto min-h-10 rounded-lg bg-primary px-4 font-ui text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" : "inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline md:min-h-0 md:px-0"}
				>
					{busy ? "正在连接…" : setup ? "连接，继续" : "连接"}
				</button>
				{!setup && <button
					type="button"
					onClick={onCancel}
					disabled={busy}
					data-testid="custom-cancel"
					className="inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-muted-foreground/70 underline-offset-2 hover:text-foreground hover:underline md:min-h-0 md:px-0"
				>
					取消
				</button>}
				{/* Disconnect rides beside Connect, exactly the stored-key rows' Delete:
				    quiet text, one click, no confirm — and only once there IS an
				    endpoint (a fresh add has nothing to delete). */}
				{onDelete && baseUrl0.trim() && (
					<button
						type="button"
						onClick={async () => { setBusy(true); const err = await onDelete(revision); if (err) setError(err); setBusy(false); }}
						disabled={busy || pinsBusy}
						data-testid="custom-delete"
						className="inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-muted-foreground/70 underline-offset-2 hover:text-error hover:underline md:min-h-0 md:px-0"
					>
						断开
					</button>
				)}
			</div>
			{!setup && models.length > 0 && (
				<div className="flex flex-col gap-1" data-testid="custom-pins">
					<div className="flex max-h-56 flex-col gap-2 overflow-y-auto pr-1 md:gap-1">
						{models.map((m) => {
							const d = draftOf(m);
							return (
								<div key={m.id} className="flex flex-wrap items-center gap-2 md:flex-nowrap" data-testid={pinTestid("custom-pin-row", m.id)}>
									<span className="w-full min-w-0 flex-1 basis-full truncate font-mono text-[11px] text-foreground md:w-auto md:basis-auto" title={m.id}>
										{m.id}
										<span className="block truncate text-[10px] text-muted-foreground">上下文：{d.context.trim() ? "手动设置" : m.context ? `上报值 ${m.context}` : `回退值 ${CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW}`} · 输出：{d.maxTokens.trim() ? "手动设置" : m.maxTokens ? `上报值 ${m.maxTokens}` : `回退值 ${CUSTOM_MODEL_DEFAULT_MAX_TOKENS}`}</span>
									</span>
									<input
										type="text"
										inputMode="numeric"
										value={d.context}
										onChange={(e) => setDraft(m, { context: e.target.value })}
										placeholder={String(m.context ?? CUSTOM_MODEL_DEFAULT_CONTEXT_WINDOW)}
										aria-label={`${m.id} 的上下文窗口（token 数）`}
										data-testid={pinTestid("custom-pin-context", m.id)}
										disabled={pinsBusy}
										className="h-7 min-h-11 w-20 shrink-0 rounded-sm border border-border bg-background px-1.5 text-right font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50 md:min-h-0"
									/>
									<input
										type="text"
										inputMode="numeric"
										value={d.maxTokens}
										onChange={(e) => setDraft(m, { maxTokens: e.target.value })}
										placeholder={String(m.maxTokens ?? CUSTOM_MODEL_DEFAULT_MAX_TOKENS)}
										aria-label={`${m.id} 的最大输出 token 数`}
										data-testid={pinTestid("custom-pin-maxtokens", m.id)}
										disabled={pinsBusy}
										className="h-7 min-h-11 w-20 shrink-0 rounded-sm border border-border bg-background px-1.5 text-right font-mono text-[11px] text-foreground outline-none placeholder:text-muted-foreground/60 focus:border-muted-foreground/50 md:min-h-0"
									/>
									<select
										value={d.reasoning}
										onChange={(e) => setDraft(m, { reasoning: e.target.value as PinDraft["reasoning"] })}
										aria-label={`${m.id} 是否支持推理强度`}
										data-testid={pinTestid("custom-pin-reasoning", m.id)}
										disabled={pinsBusy}
										className="h-7 min-h-11 min-w-0 max-w-full flex-1 rounded-sm border border-border bg-background px-1 font-ui text-[11px] text-foreground outline-none focus:border-muted-foreground/50 md:min-h-0 md:flex-none md:shrink-0"
									>
										<option value="">推理强度：采用上报值</option>
										<option value="on">推理强度：支持</option>
										<option value="off">推理强度：不支持</option>
									</select>
								</div>
							);
						})}
					</div>
					<div className="flex items-center gap-2">
						{pinsError && (
							<p role="alert" data-testid="custom-pins-error" className="text-[11px] text-error">
								{pinsError}
							</p>
						)}
						<button
							type="button"
							onClick={() => void savePins()}
							disabled={pinsBusy || !dirty}
							data-testid="custom-pins-save"
							className="ml-auto inline-flex min-h-11 shrink-0 items-center px-2 text-xs text-foreground underline-offset-2 hover:underline disabled:text-muted-foreground/40 disabled:no-underline md:min-h-0 md:px-0"
						>
							{pinsBusy ? "正在保存…" : "保存限制"}
						</button>
					</div>
				</div>
			)}
			{!setup && <div className="flex flex-col gap-1 text-[11px] text-muted-foreground" data-testid="custom-help">
				{models.length > 0 && <p data-testid="custom-budget-help">这里的上限不会改变后端的上下文大小。留空时会先采用上报的限制，再回退到默认值（上下文 8192 / 输出 4096）。自定义接口的价格未知。</p>}
				<p data-testid="custom-reasoning-help">这里的推理支持只是一项能力声明。即使选择“关闭”，也未必能停用自定义后端的默认思考。</p>
			</div>}
			{(error || pinsError) && <button type="button" data-testid="custom-reload" onClick={() => void onReload()} className="text-left text-xs underline">重新加载配置</button>}
			{error && (
				<p role="alert" data-testid="custom-error" className="text-xs text-error">
					{error}
				</p>
			)}
		</div>
	);
}
