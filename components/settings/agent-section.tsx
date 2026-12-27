"use client";
/**
 * The Agent section (settings-app wave): the THREE MODEL SLOTS (strong is
 * required; cheap/vision are optional), the tool toggles + the
 * search-engine preference, and the prompt override switches — three
 * GROUPS (owner, 2026-09-20: clear separation — Models / Tools / System
 * prompts).
 *
 * Model slots (model-slots wave, 2026-09-20, owner ruling: SLOTS ONLY —
 * the six per-role rows disappeared; per-role overrides remain in the
 * schema for a future advanced surface): Strong = Prober + Teacher, Cheap
 * = the five workhorse roles, Vision = Visual maker + PDF reader. Each
 * slot row carries the shared dropdown (fuzzy search, arrow-walk, Enter
 * pick — ModelMenuList/ThinkingMenuList from ./model-menu.tsx) over the
 * FEDERATED catalog (/api/models serves only keyed providers, fresh per
 * call — saving a key in Keys immediately widens this picker). The
 * vision slot filters to image-capable models (Model.input). The slots
 * live in the `models` settings section (PUT /api/settings/models — slot
 * pins are engine-level, not per-chat); the rest of the section writes
 * the `agent` section as before. Resolution per tier: slot override →
 * factory pin (GET /api/models' `slots` — resolved, cannot drift from
 * what runs). The Default row clears the slot override; a stored id stays
 * VISIBLE even when its provider's key lapsed out of the catalog — a
 * trigger showing "Default" over a live override would lie about the
 * record.
 *
 * Search engine (search wave, 2026-09-20, owner: no default — an engine
 * is live iff its key is present; with a key the engine AUTO-activates,
 * the explicit choice is only a preference between live engines): a row
 * in the Tools group, with the same shared-menu look and
 * the live reason line from /api/search. No engine key at all → the row
 * grays whole-row (a choice without a key would only BLOCK another
 * engine's auto-activation).
 *
 * Tools — the owner's final list (2026-09-19): research, demo, visual, pdf.
 * Absent key = enabled in the schema; the UI writes explicit booleans for
 * all four (simpler to reason about, sanitize-equivalent).
 *
 * Prompts: GET /api/settings/prompts segments — Teacher, Prober, Practice,
 * then Shared LAST. The server returns each agent's actual segments,
 * including its shared subset; sectionedSegments deduplicates shared
 * chunks and derives per-fragment usage from membership in those lists.
 * Each row can view the shipped text or edit its sole override. The
 * version switch requires an override file (route-enforced).
 * The segments view re-reads on the 'lh:settings-saved' signal for the
 * agent section — the view's enabled flags derive from the record's
 * switches, and the 2026-09-26 state-echo bug was exactly this reader
 * missing (the toggle painted its old state until a remount re-fetched).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CacheRetention } from "@earendil-works/pi-ai";
import { CacheRetentionMenu, cacheRetentionLabel } from "./cache-retention-menu.tsx";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { useSettingsSaved } from "@/components/settings-signal";
import { defaultOrderLevel, populateLevel } from "@/components/thinking-default";
import { RefreshCw } from "lucide-react";
import { refreshRemoteModelCatalog, useModelCatalog } from "@/components/model-catalog";
import type { ModelCatalogRefreshOutcome } from "@/src/core";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { PromptSegmentDialog, type PromptDeleteOutcome, type PromptSaveOutcome } from "./prompt-segment-dialog";
import { PromptSegmentRow, promptSegmentName } from "./prompt-segment-row";
import type React from "react";
import {
	COMPACTION_THRESHOLD_FLOOR,
	FREE_SEARCH_ENGINE,
	MODEL_SLOTS,
	SEARCH_ENGINES,
	searchEngineLabel,
	resolveSettings,
	isFileAccessFolder,
	type AgentSettings,
	type CompactionSettings,
	type GraphSettings,
	type ModelSlotName,
	type ModelsSettings,
	type SearchEngineId,
} from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { prettyModel } from "@/components/usage-format";
import { cn } from "@/lib/utils";
import { SettingsGroup, SettingsRow, SettingsMenuTrigger, SettingsSegmentedControl, Toggle, CommitInput } from "./controls.tsx";
import { ModelMenuList, ThinkingMenuList, thinkingLevelLabel } from "./model-menu";
import { ChatGPTBackgroundAccess } from "./chatgpt-connection";
import { NativeSubscriptionBackgroundAccess } from "./subscription-connections";

/** One slot's display identity — the tier's roster as the row hint rides
 *  with the resolved default (owner: the hint ALWAYS names the default). */
const SLOT_META: Record<ModelSlotName, { label: string; roster: string }> = {
	strong: { label: "主力模型", roster: "学习会话主要使用的模型" },
	cheap: { label: "轻量模型", roster: "负责调研、演示生成和批改的后台助手" },
	vision: { label: "视觉模型", roster: "负责绘图和读取 PDF 的后台助手" },
};

/** The owner's final toggleable-tool list (confirm with the user before
 *  changing — the Teacher stream settled this 2026-09-19). */
export const TOGGLE_TOOLS = ["research", "demo", "visual", "pdf"] as const;
const TOOL_LABELS: Record<(typeof TOGGLE_TOOLS)[number], string> = {
	research: "调研工具",
	demo: "演示工具",
	visual: "图示工具",
	pdf: "PDF 阅读工具",
};

const CATALOG_REFRESH_MESSAGES: Record<ModelCatalogRefreshOutcome | "pending" | "failed", string> = {
	pending: "正在刷新…",
	updated: "模型目录已更新。",
	unchanged: "模型目录没有变化。",
	"no-providers": "当前配置的服务商都不支持刷新目录。",
	failed: "刷新失败，当前模型目录仍可使用。",
};

function localizedSearchReason(reason: string | undefined): string | undefined {
	if (!reason) return reason;
	if (/^no search engine (?:is )?configured/i.test(reason)) {
		return "内置免费搜索暂时不可用，请检查网络后重试。";
	}
	const missingKey = /^search engine is set to "([^"]+)" but its API key is missing — set the (\S+) key$/.exec(reason);
	if (missingKey) {
		const label = searchEngineLabel(missingKey[1]);
		return `已指定 ${label} 为搜索引擎，但缺少 API 密钥。请配置 ${missingKey[2]}。`;
	}
	const live = /^search engine: (\S+) \((chosen|auto)\)$/.exec(reason);
	if (live) {
		const label = searchEngineLabel(live[1]);
		if (live[1] === FREE_SEARCH_ENGINE.id) {
			return `当前搜索引擎：${label}（免费，无需密钥，${live[2] === "chosen" ? "手动指定" : "自动选择"}）`;
		}
		return `当前搜索引擎：${label}（${live[2] === "chosen" ? "手动指定" : "自动选择"}）`;
	}
	return reason;
}

function ModelCatalogRefreshRow() {
	const [state, setState] = useState<keyof typeof CATALOG_REFRESH_MESSAGES>();
	const pending = state === "pending";
	async function refresh() {
		setState("pending");
		try { setState(await refreshRemoteModelCatalog()); }
		catch { setState("failed"); }
	}
	return <SettingsRow label="模型目录" testid="model-catalog-refresh-row" hint={
		<span role="status" className={state === "failed" ? "text-destructive" : undefined}>
			{state ? CATALOG_REFRESH_MESSAGES[state] : "向 Pi 查询是否有新模型"}
		</span>
	}>
		<Button type="button" variant="outline" size="icon-sm" aria-label="刷新模型目录" title="刷新模型目录" aria-busy={pending}
			disabled={pending} onClick={() => void refresh()}>
			<RefreshCw aria-hidden="true" className={pending ? "animate-spin" : undefined} />
		</Button>
	</SettingsRow>;
}

/** 显式验证连接前的固定告知：只发送极短测试消息，不携带学习者内容。 */
export const CONNECTION_VERIFY_DISCLOSURE = "会发送一条极短测试消息，可能消耗少量额度；不会发送你的问题或教材。";
export const CONNECTION_VERIFY_TIMEOUT_MS = 20_000;

export interface ConnectionVerificationSuccess {
	ok: true;
	provider: string;
	model: string;
	elapsedMs: number;
}

export interface ConnectionVerificationFailure {
	ok: false;
	code: string;
	error: string;
}

export type ConnectionVerificationResult = ConnectionVerificationSuccess | ConnectionVerificationFailure;

/** 解析 POST /api/huoran/connection 响应；字段不完整的 2xx 不得误报为连接成功。 */
export function parseConnectionVerification(ok: boolean, status: number, body: unknown): ConnectionVerificationResult {
	const record = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null;
	if (ok && record?.ok === true
		&& typeof record.provider === "string" && record.provider.trim()
		&& typeof record.model === "string" && record.model.trim()
		&& typeof record.elapsedMs === "number" && Number.isFinite(record.elapsedMs)) {
		return { ok: true, provider: record.provider, model: record.model, elapsedMs: record.elapsedMs };
	}
	if (ok && record?.ok === true) {
		return { ok: false, code: "invalid_response", error: "验证服务返回了无法识别的结果，请重试。" };
	}
	const error = typeof record?.error === "string" && record.error.trim()
		? record.error.trim()
		: ok ? "验证失败，请重试。" : `验证失败（${status}），请重试。`;
	const code = typeof record?.code === "string" && record.code.trim() ? record.code.trim() : "verify_failed";
	return { ok: false, code, error };
}

type ConnectionVerificationState =
	| { status: "idle" }
	| { status: "verifying" }
	| { status: "success"; result: ConnectionVerificationSuccess }
	| { status: "error"; message: string; code?: string };

/** 显式连接验证状态机：请求可取消、有超时、只接受最新请求的结果；失败保留所有本地草稿。 */
export function useConnectionVerification({
	onBeforeVerify,
	onVerified,
	targetKey,
	timeoutMs = CONNECTION_VERIFY_TIMEOUT_MS,
}: {
	onBeforeVerify?: () => boolean | Promise<boolean>;
	/** 仅在一次最新验证明确成功时触发；设置页不传，向导仅在显式“验证并开始”后用于完成连接。 */
	onVerified?: (result: ConnectionVerificationSuccess) => void;
	targetKey?: string;
	timeoutMs?: number;
} = {}) {
	const [state, setState] = useState<ConnectionVerificationState>({ status: "idle" });
	const requestIdRef = useRef(0);
	const inFlightRef = useRef(false);
	const abortRef = useRef<AbortController | null>(null);
	const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const beforeVerifyRef = useRef(onBeforeVerify);
	beforeVerifyRef.current = onBeforeVerify;
	const onVerifiedRef = useRef(onVerified);
	onVerifiedRef.current = onVerified;

	const clearPending = useCallback(() => {
		if (timeoutRef.current !== null) {
			clearTimeout(timeoutRef.current);
			timeoutRef.current = null;
		}
		abortRef.current?.abort();
		abortRef.current = null;
	}, []);

	const cancel = useCallback(() => {
		requestIdRef.current += 1;
		inFlightRef.current = false;
		clearPending();
		setState({ status: "idle" });
	}, [clearPending]);

	useEffect(() => () => {
		requestIdRef.current += 1;
		inFlightRef.current = false;
		clearPending();
	}, [clearPending]);

	// 切换目标模型时终止旧验证，避免旧模型的响应落到新模型上。
	const targetRef = useRef(targetKey);
	useEffect(() => {
		if (targetRef.current === targetKey) return;
		targetRef.current = targetKey;
		cancel();
	}, [cancel, targetKey]);

	const verify = useCallback(async () => {
		if (inFlightRef.current) return;
		inFlightRef.current = true;
		const requestId = ++requestIdRef.current;
		setState({ status: "verifying" });
		try {
			const proceed = await beforeVerifyRef.current?.();
			if (requestIdRef.current !== requestId) return;
			if (proceed === false) {
				inFlightRef.current = false;
				setState({ status: "idle" });
				return;
			}
			const controller = new AbortController();
			abortRef.current = controller;
			// 超时同时推进请求序号并中止请求；即使底层忽略 abort，晚到响应也不会覆盖已恢复的错误态。
			timeoutRef.current = setTimeout(() => {
				if (requestIdRef.current !== requestId) return;
				timeoutRef.current = null;
				abortRef.current = null;
				controller.abort();
				requestIdRef.current += 1;
				inFlightRef.current = false;
				setState({ status: "error", code: "timeout", message: "验证超时，请重试。" });
			}, timeoutMs);
			let response: Response;
			try {
				response = await fetch("/api/huoran/connection", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({}),
					signal: controller.signal,
				});
			} catch {
				if (requestIdRef.current !== requestId) return;
				clearPending();
				inFlightRef.current = false;
				setState({ status: "error", message: "无法完成验证，请检查网络后重试。" });
				return;
			}
			const body = await response.json().catch(() => null);
			if (requestIdRef.current !== requestId) return;
			clearPending();
			inFlightRef.current = false;
			const result = parseConnectionVerification(response.ok, response.status, body);
			if (result.ok) {
				setState({ status: "success", result });
				onVerifiedRef.current?.(result);
			} else {
				setState({ status: "error", message: result.error, code: result.code });
			}
		} catch {
			if (requestIdRef.current !== requestId) return;
			clearPending();
			inFlightRef.current = false;
			setState({ status: "error", message: "验证失败，请重试。" });
		}
	}, [clearPending, timeoutMs]);

	return { state, verifying: state.status === "verifying", verify, cancel, reset: cancel };
}

/** 设置页与首次向导共用的显式连接验证控件；披露文案常驻在按钮之前。 */
export function ConnectionVerification({
	testIdPrefix = "connection",
	layout = "settings",
	onBeforeVerify,
	onVerified,
	onSkip,
	targetKey,
	disabled = false,
	timeoutMs,
	onBusyChange,
	verifyRequest,
	onVerifyRequestHandled,
}: {
	testIdPrefix?: string;
	layout?: "settings" | "setup";
	/** 向导验证未保存模型时先持久化；返回 false 表示保存失败，不应发送验证请求。 */
	onBeforeVerify?: () => boolean | Promise<boolean>;
	onVerified?: (result: ConnectionVerificationSuccess) => void;
	onSkip?: () => void | Promise<void>;
	targetKey?: string;
	disabled?: boolean;
	timeoutMs?: number;
	onBusyChange?: (busy: boolean) => void;
	/** 用户显式点击“保存并验证连接”后由向导递增，触发一次真实验证（绝不用于挂载自动调用）。 */
	verifyRequest?: number;
	onVerifyRequestHandled?: () => void;
}) {
	const { state, verifying, verify, cancel } = useConnectionVerification({ onBeforeVerify, onVerified, targetKey, timeoutMs });
	useEffect(() => {
		onBusyChange?.(verifying);
	}, [onBusyChange, verifying]);
	const handledVerifyRequest = useRef<number | undefined>(undefined);
	useEffect(() => {
		if (disabled || verifyRequest === undefined || verifyRequest === handledVerifyRequest.current) return;
		handledVerifyRequest.current = verifyRequest;
		void verify();
		onVerifyRequestHandled?.();
	}, [disabled, onVerifyRequestHandled, verify, verifyRequest]);
	const skip = () => {
		const next = onSkip;
		cancel();
		void next?.();
	};
	const buttonLabel = verifying ? "验证中…" : state.status === "error" ? "重试" : state.status === "success" ? "再次验证" : "验证连接";
	return (
		<div data-testid={`${testIdPrefix}-connection-verification`} className="flex flex-col gap-1.5 py-1">
			<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
				<span className="min-w-0">
					<span className={layout === "setup" ? "block font-ui text-sm text-foreground" : "block font-prose text-(length:--lh-prose-size)"}>连接验证</span>
					<span data-testid={`${testIdPrefix}-verify-disclosure`} className="block text-xs text-muted-foreground/70">{CONNECTION_VERIFY_DISCLOSURE}</span>
				</span>
				<span className="flex shrink-0 flex-wrap items-center gap-2">
					{state.status === "error" && (
						<Button type="button" variant="ghost" size="sm" data-testid={`${testIdPrefix}-verify-skip`}
							onClick={skip} className="min-h-11 sm:min-h-8">
							跳过验证
						</Button>
					)}
					{verifying && (
						<Button type="button" variant="ghost" size="sm" data-testid={`${testIdPrefix}-verify-cancel`}
							onClick={cancel} className="min-h-11 sm:min-h-8">
							取消
						</Button>
					)}
					<Button type="button" variant="outline" size="sm" data-testid={`${testIdPrefix}-verify`}
						disabled={disabled || verifying} aria-busy={verifying} onClick={() => void verify()}
						className="min-h-11 sm:min-h-8">
						{buttonLabel}
					</Button>
				</span>
			</div>
			{verifying && (
				<p role="status" data-testid={`${testIdPrefix}-verify-pending`} className="text-xs text-muted-foreground">
					正在验证当前主力模型…
				</p>
			)}
			{state.status === "success" && (
				<p role="status" data-testid={`${testIdPrefix}-verify-status`} className="min-w-0 wrap-anywhere text-xs text-[var(--semantic-mastered)]">
					连接正常：{state.result.provider} / {state.result.model} · {Math.max(0, Math.round(state.result.elapsedMs))} ms
				</p>
			)}
			{state.status === "error" && (
				<p role="alert" data-testid={`${testIdPrefix}-verify-error`} data-code={state.code} className="text-xs text-error">
					{state.message}
				</p>
			)}
		</div>
	);
}

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const FILE_ACCESS_ERROR_COPY: Record<string, string> = {
	"fileAccess must be an object": "文件访问设置格式不正确。",
	"fileAccess contains unsupported fields": "文件访问设置包含无法识别的项目。",
	"fileAccess.restricted must be a boolean": "文件访问的限制开关取值无效。",
	"fileAccess.folders must be an array": "文件夹列表格式不正确。",
	"fileAccess.folders entries must be absolute paths (or start with ~/), without NUL characters": "文件夹路径必须是绝对路径（或以 ~/ 开头），且不能包含空字符。",
};

/** SegmentInfo as GET /api/settings/prompts returns it. */
interface SegmentInfo {
	path: string;
	sourceText: string;
	overrideText: string | null;
	enabled: boolean;
	shared: boolean;
}

type PromptView = Record<"teacher" | "prober" | "practice", SegmentInfo[]>;
type PromptRow = SegmentInfo & { usageHint?: string };

/** Compose: one tool toggled, the rest of the section carried verbatim.
 *  Pure — exported for tests. */
export function composeTool(agent: AgentSettings | undefined, id: string, on: boolean): AgentSettings {
	return { ...agent, tools: { ...agent?.tools, [id]: on } };
}

/** A file-access folder entry the server will accept: absolute (POSIX or
 *  Windows drive/UNC) or "~"-anchored. Pure — exported for tests. */
export function isFolderEntry(folder: string): boolean { return isFileAccessFolder(folder); }

/** The switch changes ONLY restriction, never discards saved folders. */
export function composeFileRestriction(agent: AgentSettings | undefined, restricted: boolean): AgentSettings {
	return { ...agent, fileAccess: { restricted, folders: agent?.fileAccess?.folders ?? [] } };
}

/** Compose: add one allowed folder (trimmed; duplicates and invalid entries
 *  are no-ops). Pure — exported for tests. */
export function composeAddFolder(agent: AgentSettings | undefined, folder: string): AgentSettings {
	const next = folder.trim();
	const folders = agent?.fileAccess?.folders ?? [];
	const restricted = agent?.fileAccess?.restricted ?? false;
	if (!isFolderEntry(next) || folders.includes(next)) return { ...agent, fileAccess: { restricted, folders } };
	return { ...agent, fileAccess: { restricted, folders: [...folders, next] } };
}

/** Removing the last folder NEVER changes the restriction switch. */
export function composeRemoveFolder(agent: AgentSettings | undefined, folder: string): AgentSettings {
	return { ...agent, fileAccess: { restricted: agent?.fileAccess?.restricted ?? false, folders: (agent?.fileAccess?.folders ?? []).filter((f) => f !== folder) } };
}

/** Parse the numeric draft and compose the WHOLE agent section. Empty
 *  removes the override; invalid input never writes, rounds, or clamps.
 *  Pure — exported for tests. */
export function composeWorkerRequestConcurrency(
	agent: AgentSettings | undefined,
	value: string,
): { ok: true; settings: AgentSettings } | { ok: false; error: string } {
	const next = { ...agent };
	const draft = value.trim();
	if (draft === "") {
		delete next.workerRequestConcurrency;
		return { ok: true, settings: next };
	}
	const invalid = { ok: false as const, error: "请输入一个大于 0、且不会超出安全整数范围的整数。" };
	const concurrency = Number(draft);
	if (!Number.isSafeInteger(concurrency) || concurrency <= 0) return invalid;
	// Preserve native decimal/exponent syntax, but check fractional digits
	// BEFORE accepting Number's result: e.g. 8.0000000000000001 rounds to 8.
	// Trailing coefficient zeroes cancel negative decimal places exactly;
	// this needs no arbitrary-precision arithmetic or unbounded powers.
	const decimal = draft.match(/^\+?(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i);
	if (!decimal) return invalid;
	const mantissa = decimal[1]!;
	const fractionalPlaces = mantissa.split(".")[1]?.length ?? 0;
	const coefficient = mantissa.replace(".", "");
	const trailingZeroes = coefficient.length - coefficient.replace(/0+$/, "").length;
	if (Number(decimal[2] ?? 0) - fractionalPlaces + trailingZeroes < 0) return invalid;
	next.workerRequestConcurrency = concurrency;
	return { ok: true, settings: next };
}

/** The quizzing mechanics (owner 2026-09-27): a segmented control, not a
 *  toggle — exactly one mechanic is ever active. `explain: true` arms
 *  free-recall (explain in, quiz out); anything else is multiple choice.
 *  `quiz` itself is never written (mechanics-managed — see quizMechanics
 *  in agent/tools.ts). Pure — exported for tests. */
export function composeQuizMechanics(agent: AgentSettings | undefined, mechanics: "choice" | "free"): AgentSettings {
	return { ...agent, tools: { ...agent?.tools, explain: mechanics === "free" } };
}

/** Compose the prober graph-tools toggle (wave 7): its own key in the
 *  agent section — never in the tool-toggles map (owner ruling). Absent =
 *  ON (the toggle discipline); the write is explicit either way, so an
 *  explicit-off record stays visible as stored. Pure — exported for tests. */
export function composeGraphTools(agent: AgentSettings | undefined, on: boolean): AgentSettings {
	return { ...agent, graphTools: { enabled: on } };
}

/** Compose: one slot's model/thinking override. Empty model = absent
 *  override (Default — falls to the factory pin); empty thinking = the
 *  tier keeps its resolved thinking budget. Per-field independence, same
 *  as the schema's ModelSlot. Pure — exported for tests. */
export function composeSlotModel(
	models: ModelsSettings | undefined,
	slot: ModelSlotName,
	provider: string,
	id: string,
	thinking: string,
): ModelsSettings {
	const prev = models?.[slot];
	const next = { ...models };
	if (!provider && !id && !thinking) {
		delete next[slot];
		return next;
	}
	next[slot] = {
		...(prev?.cacheRetention !== undefined ? { cacheRetention: prev.cacheRetention } : {}),
		...(provider && id ? { model: { provider, id } } : prev?.model ? { model: prev.model } : {}),
		...(thinking ? { thinkingLevel: thinking as ThinkingLevel } : {}),
	};
	return next;
}

/** Retention is slot-only; selecting Pi default removes the field entirely. */
export function composeSlotCacheRetention(models: ModelsSettings | undefined, slot: ModelSlotName, value: CacheRetention | undefined): ModelsSettings {
	const next = { ...models?.[slot] };
	if (value === undefined) delete next.cacheRetention;
	else next.cacheRetention = value;
	return { ...models, [slot]: next };
}

/** Compose: the search-engine preference. null = the explicit pin is
 *  REMOVED (auto-activation takes over — the schema's resting state).
 *  Pure — exported for tests. */
export function composeSearchEngine(
	agent: AgentSettings | undefined,
	engine: SearchEngineId | null,
): AgentSettings {
	if (engine === null) {
		if (!agent?.search) return { ...agent };
		const { search: _drop, ...rest } = agent;
		return { ...rest } as AgentSettings;
	}
	return { ...agent, search: { engine } };
}

/** Prompt sections in display order; Shared is deduplicated and last. */
export interface PromptSection {
	id: keyof PromptView | "shared";
	label: string;
	segments: PromptRow[];
}

/** Keep each agent's own assembly order, then list shared chunks once.
 *  Usage is derived from the API's actual per-agent membership, never a
 *  second copy of the runtime's Practice shared-fragment allowlist.
 *  Pure — exported for tests. */
export function sectionedSegments(view: PromptView): PromptSection[] {
	const agents = [
		{ id: "teacher", label: "教师" },
		{ id: "prober", label: "出题助手" },
		{ id: "practice", label: "练习" },
	] as const;
	const shared = new Map<string, SegmentInfo>();
	for (const { id } of agents) {
		for (const segment of view[id]) {
			if (segment.shared && !shared.has(segment.path)) shared.set(segment.path, segment);
		}
	}
	return [
		...agents.map(({ id, label }) => ({ id, label, segments: view[id].filter((s) => !s.shared) })),
		{
			id: "shared",
			label: "共享",
			segments: [...shared.values()].map((segment) => {
				const users = agents.filter(({ id }) => view[id].some((s) => s.path === segment.path)).map(({ label }) => label);
				const usage = users.length > 1 ? `${users.slice(0, -1).join("、")}和${users.at(-1)}` : users[0];
				return { ...segment, usageHint: `用于 ${usage}` };
			}),
		},
	];
}

/** Compose: one prompt switch. on = explicit true; off = key REMOVED
 *  (absent = off is the schema's resting state; explicit false is the
 *  same thing but noisier). Pure — tests. */
export function composePromptSwitch(agent: AgentSettings | undefined, path: string, on: boolean): AgentSettings {
	const prompts = { ...agent?.prompts };
	if (on) prompts[path] = true;
	else delete prompts[path];
	return { ...agent, prompts };
}

/** The collapsed select look (owner: "the look of the collapsed menu is
 *  good") — now a button that opens the shared model-picker dropdown. */
function MenuTrigger({
	value,
	emptyLabel,
	ariaLabel,
	testid,
	open,
	onClick,
	widthClass,
	disabled,
	hint,
}: {
	value: string;
	hint?: string;
	/** What the trigger shows when there is no override ("Default"). */
	emptyLabel: string;
	ariaLabel: string;
	testid: string;
	open: boolean;
	onClick: () => void;
	/** Owner (2026-09-20): the thinking trigger is FIXED at the width the
	 *  Default state needs (values shifting it mid-edit shifted the row);
	 *  the model trigger takes the same width as a MINIMUM — its values
	 *  genuinely vary in length. */
	widthClass: string;
	/** The no-key search state grays the whole row; the trigger follows. */
	disabled?: boolean;
}) {
	const button = (
		<SettingsMenuTrigger
			value={value || emptyLabel}
			aria-label={ariaLabel}
			aria-expanded={open}
			data-testid={testid}
			onClick={() => {
				if (!disabled) onClick();
			}}
			unavailable={disabled}
			className={widthClass}
		/>
	);
	return hint ? <Hint label={hint}>{button}</Hint> : button;
}

/* The section's dropdowns all mount the shared MenuShell (fix wave chunk
 * B): portaled to document.body, fixed-anchored to the open trigger by
 * testid (the section's one-ref pattern), opening DOWN with the shell's
 * viewport cap and auto-flip. data-lh-menu rides the shell — the
 * outside-click contract's exemption mark. */

export function AgentSection({
	agent,
	fileAccessError,
	models,
	graph,
	compaction,
	onSectionChange,
	onDeletePromptOverride,
	onModelsChange,
	onCompactionChange,
}: {
	agent: AgentSettings | undefined;
	fileAccessError?: string | null;
	/** The `models` section (slot pins — engine-level, PUT /api/settings/models). */
	models: ModelsSettings | undefined;
	/** The `graph` section — READ ONLY here: the graphTools row composes its
	 *  master switch (graph.enabled off dims + disables the row; the
	 *  effective gate is server-side, per-turn fresh). */
	graph: GraphSettings | undefined;
	/** The `compaction` section — its own PUT (the threshold is engine
	 *  behavior, not an agent-section key; owner round 14, Agent tab). */
	compaction: CompactionSettings | undefined;
	/** Writes the composed WHOLE agent section (replace-PUT discipline). */
	onSectionChange: (next: AgentSettings, confirms?: (stored: AgentSettings) => boolean) => boolean | Promise<boolean>;
	/** Order the override DELETE against Settings' full-record acknowledgements. */
	onDeletePromptOverride?: (path: string, remove: () => Promise<boolean>) => Promise<PromptDeleteOutcome>;
	/** Writes the composed models section (slots — replace-PUT discipline). */
	onModelsChange: (next: ModelsSettings) => void;
	/** Writes the whole compaction section (replace-PUT discipline). */
	onCompactionChange: (next: CompactionSettings) => boolean | Promise<boolean>;
}) {
	const { catalog: body, failed: catalogFailed, refresh: refreshCatalog } = useModelCatalog();
	const catalog = body?.models;
	const slots = body?.slots;
	/** The live search state (/api/search) — the row's reason line. */
	const [folderInput, setFolderInput] = useState("");
	const [folderError, setFolderError] = useState<string | null>(null);
	const [search, setSearch] = useState<{ available: boolean; engine: string | null; reason: string } | null>(null);
	/** Which search engines have a key (/api/keys) — the no-keys-anywhere
	 *  state grays the row; per-engine marks ride the menu rows. */
	const [engineKeys, setEngineKeys] = useState<Partial<Record<SearchEngineId, boolean>>>({});
	const [prompts, setPrompts] = useState<PromptView | null>(null);
	const [promptListStatus, setPromptListStatus] = useState<"loading" | "ready" | "failed">("loading");
	const promptRead = useRef<AbortController | null>(null);
	const latestAgent = useRef(agent);
	latestAgent.current = agent;
	const [openSegment, setOpenSegment] = useState<{ info: SegmentInfo; mode: "view" | "edit"; row: HTMLElement } | null>(null);
	const [switchPending, setSwitchPending] = useState(false);
	const switchingPrompt = useRef(false);
	const [switchError, setSwitchError] = useState<string | null>(null);
	/** One open dropdown for the whole section: which slot (or the search
	 *  row), which kind. */
	const [openMenu, setOpenMenu] = useState<{ target: ModelSlotName | "search"; kind: "model" | "thinking" | "engine" | "cache" } | null>(null);
	const [advancedModels, setAdvancedModels] = useState(false);
	const [workerConcurrencyError, setWorkerConcurrencyError] = useState<string | null>(null);
	const menuAnchorRef = useRef<HTMLSpanElement>(null);
	const interactions = useInteractionLayers();

	const refreshSearch = () =>
		fetch("/api/search")
			.then((r) => r.json())
			.then((body: { available: boolean; engine: string | null; reason: string }) => setSearch(body))
			.catch(() => setSearch(null));

	/** Re-read the prompt-segment view — the signal seam for the
	 *  2026-09-26 state-echo fix: the view's `enabled` flags DERIVE from
	 *  the settings record's agent switches (the toggle's truth lives
	 *  here, not in the `agent` prop), so an agent-section write must
	 *  re-read it or the toggle keeps painting its pre-write state until
	 *  a remount. Ignore out-of-order reads and retain the last good view
	 *  if a refresh fails. */
	const readPrompts = useCallback(async (background = false) => {
		promptRead.current?.abort();
		const request = new AbortController();
		promptRead.current = request;
		if (!background) setPromptListStatus("loading");
		try {
			const res = await fetch("/api/settings/prompts", { signal: request.signal });
			if (!res.ok) throw new Error(String(res.status));
			const body: PromptView = await res.json();
			if (request.signal.aborted) return;
			setPrompts(body);
			setPromptListStatus("ready");
		} catch {
			if (!request.signal.aborted && !background) setPromptListStatus("failed");
		}
	}, []);

	// The shared catalog seeds the first frame and refreshes per mount and
	// keys/models signal. Settings props still own saved selections/levels.
	useSettingsSaved((section) => {
		// THE state-echo root cause: the prompt switches write through the
		// agent section, but this view (the toggles' truth) never re-read —
		// the settings-saved law (every reader re-reads) was missing this
		// one reader.
		if (section === "agent" && !switchingPrompt.current) void readPrompts();
	});

	useEffect(() => {
		void readPrompts();
		fetch("/api/keys")
			.then((r) => r.json())
			.then((body: { keys: { id: string; present: boolean }[] }) => {
				const present: Partial<Record<SearchEngineId, boolean>> = {};
				for (const { id, envVar } of SEARCH_ENGINES) {
					present[id] = body.keys.some((k) => k.id === envVar && k.present);
				}
				setEngineKeys(present);
			})
			.catch(() => {});
		return () => promptRead.current?.abort();
	}, [readPrompts]);

	// The reason line re-reads /api/search AFTER an engine write lands —
	// the write updates the `agent` prop (the dialog's record mirror), so
	// keying on the pin avoids the race where the fetch beat the PUT and
	// the hint contradicted the trigger it sits under.
	useEffect(() => {
		refreshSearch();
	}, [agent?.search?.engine]);

	// The dropdown contract (the chat model selector's, mirrored): any
	// click outside the open menu — or an Esc — closes it. Esc is CLAIMED
	// with stopPropagation so the settings dialog behind does NOT also
	// close. A pointerdown on the backdrop is left for the dialog (its own
	// click closes everything); a click inside the dialog just closes us.
	useEffect(() => {
		if (openMenu === null) return;
		const onPointerDown = (e: PointerEvent) => {
			const testid = openMenu.target === "search" ? "search-engine-menu" : `slot-${openMenu.kind}-menu-${openMenu.target}`;
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>(`[data-testid="${testid}"]`))) return;
			const target = e.target as Node;
			if (menuAnchorRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) {
				setOpenMenu(null);
			}
			// else: outside the dialog — the dialog's own close handles it.
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [openMenu, interactions]);

	async function switchSegment(path: string, on: boolean) {
		if (switchingPrompt.current || promptListStatus !== "ready") return;
		switchingPrompt.current = true;
		setSwitchPending(true);
		setSwitchError(null);
		let saved = false;
		try {
			saved = await onSectionChange(composePromptSwitch(latestAgent.current, path, on), stored => (stored.prompts?.[path] === true) === on);
		} catch {
			// A rejected write is handled below just like a negative acknowledgement.
		} finally {
			if (saved) {
				// Only the acknowledged version changes; don't clear/dim the list
				// while its ordinary canonical refresh catches up.
				const update = (segments: SegmentInfo[]) => segments.map(s => s.path === path ? { ...s, enabled: on } : s);
				setPrompts(view => view && { teacher: update(view.teacher), prober: update(view.prober), practice: update(view.practice) });
			} else setSwitchError(path);
			switchingPrompt.current = false;
			void readPrompts(saved);
			setSwitchPending(false);
		}
	}

	async function saveSegment(path: string, text: string, writeText: boolean): Promise<PromptSaveOutcome> {
		try {
			if (writeText) {
				const res = await fetch(`/api/settings/prompts/${path}`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ text }),
				});
				if (!res.ok) return "save-failed";
			}
		} catch {
			return "save-failed";
		}
		// Keep save-and-activate: the switch write must follow the file write.
		// Report partial success separately so retry needn't rewrite the file.
		try {
			// A mirrored ON is not proof: the route can clear it (e.g. on
			// deletion). Require the switch in the actual write acknowledgement.
			const saved = await onSectionChange(composePromptSwitch(latestAgent.current, path, true), stored => stored.prompts?.[path] === true);
			return saved ? "saved" : "activation-failed";
		} catch {
			return "activation-failed";
		} finally {
			void readPrompts();
		}
	}

	async function deleteSegment(path: string): Promise<PromptDeleteOutcome> {
		let outcome: PromptDeleteOutcome = "delete-failed";
		try {
			const remove = async () => (await fetch(`/api/settings/prompts/${path}`, { method: "DELETE" })).ok;
			outcome = onDeletePromptOverride ? await onDeletePromptOverride(path, remove) : await remove() ? "deleted" : "delete-failed";
		} catch {
			// The same UI handles rejected requests and non-OK responses.
		}
		if (outcome !== "settings-busy") void readPrompts();
		return outcome;
	}

	/** The search-engine menu row — label + the quiet live-key mark. */
	const engineOption = (
		id: SearchEngineId | "auto",
		label: string,
		active: boolean,
		live: boolean | "free" | null,
		onPick: () => void,
	) => (
		<button
			key={id}
			type="button"
			data-testid={`engine-option-${id}`}
			onClick={onPick}
			className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted ${
				active ? "bg-muted/60 text-card-foreground" : "text-card-foreground"
			}`}
		>
			<span>{label}</span>
			<span className="text-muted-foreground">
				{live === null
					? (active && <span aria-hidden>✓</span>)
					: live === "free"
						? <span aria-hidden>{active ? "✓ 免费" : "免费"}</span>
						: live
							? <span aria-hidden>✓ 有密钥</span>
							: <span aria-hidden>· 无密钥</span>}
			</span>
		</button>
	);


	// Resolved through the SAME core resolver the server's effective
	// settings use (the GraphSection precedent): the hint and placeholder
	// report exactly the number the trigger waits for.
	const resolvedAgent = resolveSettings(agent === undefined ? null : { version: 1, agent }).agent;
	const resolvedCompaction = resolveSettings(
		compaction === undefined ? null : { version: 1, compaction },
	).compaction;

	return (
		<>
			<SettingsGroup label="模型" testid="group-models">
				<button
					type="button"
					data-testid="models-advanced"
					aria-expanded={advancedModels}
					onClick={() => { setAdvancedModels(!advancedModels); setOpenMenu(null); }}
					className="mb-1 self-start text-xs text-muted-foreground hover:text-foreground"
				>{advancedModels ? "收起高级设置" : "展开高级设置"}</button>
				{catalogFailed && <p role="alert" className="text-xs text-error">模型目录加载失败，请检查连接后重试。<button type="button" className="ml-1 underline" onClick={refreshCatalog}>重试</button></p>}
				{MODEL_SLOTS.map((slot) => {
					const override = models?.[slot];
					const modelId = override?.model?.id ?? "";
					const provider = override?.model?.provider ?? "";
					const thinking = override?.thinkingLevel ?? "";
					// The tier's resolved pin is machinery only now (owner, fix
					// wave): the UI never names the factory fallback — the hint
					// carries the roster, the triggers read "—" when unpicked — but
					// the pin still governs the thinking level LIST when no override
					// names a model to read levels from.
					const pin = slots?.[slot];
					// The model whose levels govern the thinking list: the
					// override, else the resolved pin (when it's in the federated
					// catalog); the standard ladder as the last fallback.
					const coord = override?.model ?? pin?.model;
					const chosen = coord ? catalog?.find((m) => m.id === coord.id && m.provider === coord.provider) : undefined;
					const levels = chosen ? chosen.supportedLevels : THINKING_LEVELS;
					const thisMenuOpen = openMenu?.target === slot ? openMenu.kind : null;
					return (
						<SettingsRow
							key={slot}
							label={SLOT_META[slot].label}
							hint={SLOT_META[slot].roster}
							testid={`slot-row-${slot}`}
						>
							{/* The anchor for the outside-click contract is the
							    span holding BOTH triggers of the open menu. */}
							<span
								ref={thisMenuOpen ? menuAnchorRef : undefined}
								className={`relative flex items-center gap-2 ${advancedModels ? "shrink-0" : ""}`}
							>
								{slot !== "strong" && <><ChatGPTBackgroundAccess provider={coord?.provider} /><NativeSubscriptionBackgroundAccess provider={coord?.provider} /></>}
								<MenuTrigger
									value={modelId ? chosen?.name ?? prettyModel(modelId) : ""}
									hint={modelId ? `${provider}:${modelId}` : undefined}
									emptyLabel="—"
									ariaLabel={`${SLOT_META[slot].label}的模型`}
									testid={`slot-model-${slot}`}
									open={thisMenuOpen === "model"}
									onClick={() => setOpenMenu(thisMenuOpen === "model" ? null : { target: slot, kind: "model" })}
									widthClass="min-w-20"
								/>
								<MenuTrigger
									// Legacy display (chunk 2 item 4): no stored level + a known
									// model → the RESOLVED level (the ordering's first supported —
									// what the engine build runs). Display-only until a pick writes.
									value={thinking ? thinkingLevelLabel(thinking) : (chosen ? thinkingLevelLabel(defaultOrderLevel(levels)) : "")}
									emptyLabel="—"
									ariaLabel={`${SLOT_META[slot].label}的思考强度`}
									testid={`slot-thinking-${slot}`}
									open={thisMenuOpen === "thinking"}
									onClick={() => setOpenMenu(thisMenuOpen === "thinking" ? null : { target: slot, kind: "thinking" })}
									widthClass="w-20"
								/>
								{advancedModels && <MenuTrigger
									value={cacheRetentionLabel(override?.cacheRetention)}
									emptyLabel="缓存：默认"
									ariaLabel={`${SLOT_META[slot].label}的缓存保留`}
									testid={`slot-cache-${slot}`}
									open={thisMenuOpen === "cache"}
									disabled={!override?.model}
									onClick={() => setOpenMenu(thisMenuOpen === "cache" ? null : { target: slot, kind: "cache" })}
									widthClass="w-40"
								/>}
								{advancedModels && thisMenuOpen === "cache" && <MenuShell
									preferredSide="down"
									anchorTestid={`slot-cache-${slot}`}
									testid={`slot-cache-menu-${slot}`}
									onClose={() => { setOpenMenu(null); return "closed"; }}
									menuClass="flex w-80 flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
								>
									<CacheRetentionMenu value={override?.cacheRetention} onPick={(value) => {
										onModelsChange(composeSlotCacheRetention(models, slot, value));
										setOpenMenu(null);
									}} />
								</MenuShell>}
								{thisMenuOpen === "model" && (
									<MenuShell
										preferredSide="down"
											anchorTestid={`slot-model-${slot}`}
										testid={`slot-model-menu-${slot}`}
										onClose={() => { setOpenMenu(null); return "closed"; }}
										menuClass="flex w-[22rem] flex-col rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
									>
										<ModelMenuList
											models={catalog ?? undefined}
											effectiveId={modelId}
											effectiveProvider={provider}
											vision={slot === "vision"}
											onPick={(entry) => {
												// Auto-populate (chunk 2, owner: "populate everywhere"): the
												// fresh pick writes a level — the stored one rides as-is
												// (the write clamps server-side), else the ordering's level.
												const next = populateLevel(thinking || undefined, entry.supportedLevels);
												onModelsChange(composeSlotModel(models, slot, entry.provider, entry.id, next));
												setOpenMenu(null);
											}}
											footer={
												catalog && catalog.length === 0
													? "没有可用模型，请先在「服务商」中添加密钥"
													: "此层级的所有助手都会使用"
											}
										/>
									</MenuShell>
								)}
								{thisMenuOpen === "thinking" && (
									<MenuShell
										preferredSide="down"
											anchorTestid={`slot-thinking-${slot}`}
										testid={`slot-thinking-menu-${slot}`}
										onClose={() => { setOpenMenu(null); return "closed"; }}
										menuClass="flex w-44 flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
									>
										<ThinkingMenuList
											levels={levels.map(String)}
											// The ✓ sits on the RESOLVED level for legacy unset records —
											// the same one the trigger shows.
											effectiveLevel={thinking || (chosen ? defaultOrderLevel(levels) : undefined)}
											onPick={(level) => {
												onModelsChange(composeSlotModel(models, slot, provider, modelId, level));
												setOpenMenu(null);
											}}
										/>
									</MenuShell>
								)}
							</span>
						</SettingsRow>
					);
				})}
				{models?.strong?.model && (
					<ConnectionVerification
						testIdPrefix="settings"
						targetKey={`${models.strong.model.provider}:${models.strong.model.id}:${models.strong.thinkingLevel ?? ""}:${models.strong.cacheRetention ?? ""}`}
					/>
				)}
				<ModelCatalogRefreshRow />
				<SettingsRow
					label="后台任务并发请求数"
					hint="后台任务同时向模型发起的最大请求数。直接对话不受此限制。"
					testid="worker-request-concurrency-row"
				>
					<div
						className="flex flex-col items-end gap-1"
						onChangeCapture={() => setWorkerConcurrencyError(null)}
						onBlurCapture={(event) => {
							// Browsers expose incomplete numeric input (e.g. "1e")
							// as an empty value. It is INVALID, not a blank reset.
							if (event.target instanceof HTMLInputElement && event.target.validity.badInput) {
								event.stopPropagation();
								setWorkerConcurrencyError("请输入一个大于 0、且不会超出安全整数范围的整数。");
							}
						}}
					>
						<CommitInput
							type="number"
							min={1}
							step={1}
							value={String(agent?.workerRequestConcurrency ?? "")}
							placeholder={String(resolvedAgent.workerRequestConcurrency)}
							ariaLabel="后台任务并发请求数"
							testid="input-worker-request-concurrency"
							onCommit={(value) => {
								const next = composeWorkerRequestConcurrency(agent, value);
								setWorkerConcurrencyError(next.ok ? null : next.error);
								return next.ok ? onSectionChange(next.settings) : false;
							}}
						/>
						{workerConcurrencyError && <p role="alert" className="text-xs text-error">{workerConcurrencyError}</p>}
					</div>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="工具" testid="group-tools">
				{/* The prober's graph tools (wave 7, owner ruling 2026-09-23):
				    FIRST row of the group — its subject is the map, its
				    mechanism is agent capability, so it lives in Tools but
				    NOT in the tool-toggles list. Its own agent-section key
				    (agent.graphTools), the search-row hint discipline: a
				    smaller line under it explaining what it is — this
				    connects prior sessions' knowledge into new ones. */}
				{(() => {
					const graphOn = graph?.enabled ?? true;
					return (
						<SettingsRow
							label="知识图谱工具"
							hint={graphOn ? "让助手在会话之间参考你的知识地图" : "知识图谱已关闭"}
							testid="graph-tools-row"
							dimmed={!graphOn}
						>
							<Toggle
								checked={agent?.graphTools?.enabled ?? true}
								disabled={!graphOn}
								label="graph tools"
								ariaLabel="知识图谱工具"
								onChange={(on) => onSectionChange(composeGraphTools(agent, on))}
							/>
						</SettingsRow>
					);
				})()}
				{/* The quizzing mechanic (owner 2026-09-27): segmented — exactly one
				    of Multiple choice / Free recall is active; the choice swaps which
				    quizzing tool BOTH agents carry (prober checks + teach checks).
				    Persisted as agent.tools.explain; absent = Multiple choice. */}
				{(() => {
					const free = agent?.tools?.explain === true;
					return (
						<SettingsRow
							label="练习方式"
							hint="两种助手检查你掌握情况的方式"
							testid="quiz-mechanics-row"
						>
							<SettingsSegmentedControl label="答题方式" testidPrefix="quiz-mechanics"
								options={[{ value: "choice", label: "选择题" }, { value: "free", label: "自由回忆" }]}
								value={free ? "free" : "choice"} onChange={(next) => onSectionChange(composeQuizMechanics(agent, next))} />
						</SettingsRow>
					);
				})()}
				{TOGGLE_TOOLS.map((id) => (
					<SettingsRow
						key={id}
						label={TOOL_LABELS[id]}
						testid={`tool-row-${id}`}
					>
						<Toggle
							checked={agent?.tools?.[id] ?? true}
							label={`tool ${id}`}
							ariaLabel={`启用${TOOL_LABELS[id]}`}
							onChange={(on) => onSectionChange(composeTool(agent, id, on))}
						/>
					</SettingsRow>
				))}
				{(() => {
					const folders = agent?.fileAccess?.folders ?? [];
					const restricted = Boolean(fileAccessError) || agent?.fileAccess?.restricted === true;
					const effectiveAgent = fileAccessError ? { ...agent, fileAccess: { restricted: true, folders } } : agent;
					const addFolder = () => {
						const next = folderInput.trim();
						if (!isFolderEntry(next)) { setFolderError("请输入绝对路径或 ~/文件夹。"); return; }
						if (!folders.includes(next)) onSectionChange(composeAddFolder(effectiveAgent, next));
						setFolderInput("");
						setFolderError(null);
					};
					return (
						<div data-testid="file-access-row" className="flex flex-col gap-2">
							<SettingsRow label="文件访问" hint={!restricted
								? "可以读取本机大部分资料，但会避开受保护的位置"
								: folders.length ? "只允许访问列出的文件夹及其子文件夹。"
									: "已限制为不可访问任何文件夹。添加文件夹后才会开放访问。"}>
								<div className="flex items-center gap-2 text-xs">
									<span>仅允许访问列出的文件夹</span>
									<Toggle checked={restricted} label="Restrict to listed folders" ariaLabel="仅允许访问列出的文件夹" onChange={(on) => onSectionChange(composeFileRestriction(effectiveAgent, on))} />
								</div>
							</SettingsRow>
							{fileAccessError && <p role="alert" data-testid="file-access-config-error" className="text-xs text-error">{FILE_ACCESS_ERROR_COPY[fileAccessError] ?? fileAccessError}</p>}
							<div className="flex gap-2 pl-3">
								<input value={folderInput} aria-label="允许访问的文件夹路径" data-testid="file-access-add" placeholder="绝对路径或 ~/文件夹"
									onChange={(event) => { setFolderInput(event.target.value); setFolderError(null); }}
									onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addFolder(); } }}
									className="min-w-0 flex-1 rounded-sm border border-border bg-background px-2 py-1 font-ui text-xs" />
								<button type="button" data-testid="file-access-add-button" disabled={!folderInput.trim()} onClick={addFolder} className="rounded-sm border border-border px-2 text-xs disabled:opacity-40">添加文件夹</button>
							</div>
							{folderError && <p role="alert" data-testid="file-access-input-error" className="pl-3 text-xs text-error">{folderError}</p>}
							{folders.map((folder) => (
								<div key={folder} data-testid="file-access-folder" className="flex items-center justify-between gap-4 pl-3 text-xs">
									<span title={folder} className="min-w-0 truncate font-ui text-muted-foreground">{folder}</span>
									<button type="button" aria-label={`移除 ${folder}`} data-testid="file-access-remove"
										onClick={() => onSectionChange(composeRemoveFolder(effectiveAgent, folder))}
										className="rounded-sm px-1.5 text-muted-foreground hover:text-foreground">移除</button>
								</div>
							))}
						</div>
					);
				})()}
				{(() => {
					const engine = agent?.search?.engine ?? null;
					const configuredEngines = SEARCH_ENGINES.filter(({ id }) => engineKeys[id] || engine === id);
					const open = openMenu?.target === "search";
					return (
						<SettingsRow
							label="搜索引擎"
							hint={localizedSearchReason(search?.reason)}
							testid="search-engine-row"
						>
							<span ref={open ? menuAnchorRef : undefined} className="relative flex items-center gap-2">
								<MenuTrigger
									value={searchEngineLabel(engine)}
									emptyLabel={search?.engine === FREE_SEARCH_ENGINE.id ? "自动 · 免费搜索" : "自动选择"}
									ariaLabel="搜索引擎"
									testid="search-engine-trigger"
									open={open}
									onClick={() => setOpenMenu(open ? null : { target: "search", kind: "engine" })}
									widthClass="min-w-20"
								/>
								{open && (
									<MenuShell
										preferredSide="down"
											anchorTestid="search-engine-trigger"
										testid="search-engine-menu"
										onClose={() => { setOpenMenu(null); return "closed"; }}
										menuClass="flex w-44 flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
									>
										{engineOption("auto", "自动选择（有密钥优先）", engine === null, null, () => {
											onSectionChange(composeSearchEngine(agent, null));
											setOpenMenu(null);
										})}
										{engineOption(FREE_SEARCH_ENGINE.id, `${FREE_SEARCH_ENGINE.label}（免费）`, engine === FREE_SEARCH_ENGINE.id, "free", () => {
											onSectionChange(composeSearchEngine(agent, FREE_SEARCH_ENGINE.id));
											setOpenMenu(null);
										})}
										{configuredEngines.map(({ id, label }) =>
											engineOption(id, label, engine === id, engineKeys[id] ?? false, () => {
												onSectionChange(composeSearchEngine(agent, id));
												setOpenMenu(null);
											}),
										)}
									</MenuShell>
								)}
							</span>
						</SettingsRow>
					);
				})()}
			</SettingsGroup>

			<SettingsGroup label="上下文" testid="group-context">
				<SettingsRow
					label="上下文压缩阈值"
					hint={`${resolvedCompaction.thresholdTokens} token`}
					testid="compaction-row-threshold"
				>
					<CommitInput
						type="number"
						value={String(compaction?.thresholdTokens ?? "")}
						placeholder={String(resolvedCompaction.thresholdTokens)}
						ariaLabel="上下文压缩阈值"
						testid="input-compaction-threshold"
						onCommit={(v) => {
							// Empty = factory default (the budget row's discipline):
							// absence is the unset for numbers.
							if (v === "") {
								return onCompactionChange({ ...compaction, thresholdTokens: undefined });
							}
							const n = Number(v);
							if (!Number.isFinite(n) || n <= 0) return false; // bad input: no write
							// Mirror the server floor (anti-churn: each compaction
							// keeps a ~20k-token tail); no ceiling — the effective
							// trigger is min(threshold, contextWindow − 16k) anyway.
							return onCompactionChange({
								...compaction,
								thresholdTokens: Math.max(COMPACTION_THRESHOLD_FLOOR, Math.round(n)),
							});
						}}
					/>
				</SettingsRow>
				<SettingsRow
					label="在 token 估算中包含推理内容（仅 OpenAI Responses）"
					hint="使用已保存的输出 token 用量，计入 OpenAI Responses 模型重放的推理内容。关闭后使用原先基于文本的估算。"
					testid="compaction-row-reasoning"
				>
					<Toggle
						label="Include reasoning in token estimates (OpenAI Responses only)"
						ariaLabel="在 token 估算中包含推理内容（仅 OpenAI Responses）"
						checked={resolvedCompaction.includeReasoning}
						onChange={(includeReasoning) => onCompactionChange({ ...compaction, includeReasoning })}
					/>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="系统提示词" testid="group-prompts">
				<p className="text-xs text-muted-foreground">用开关选择使用默认版本还是你保存的覆盖版本。</p>
				{promptListStatus !== "ready" && <div className="flex items-center gap-2">
					{promptListStatus === "failed" ? <p role="alert" className="text-xs text-error">提示词片段加载失败。</p> :
						<p role="status" className="text-xs text-muted-foreground">{prompts ? "正在刷新提示词片段…" : "正在加载提示词片段…"}</p>}
					<Button type="button" size="xs" variant="outline" onClick={() => void readPrompts()}>重试</Button>
				</div>}
				{prompts && (
					<div className="flex flex-col gap-4">
						{/* Teacher, Prober, Practice, Shared — shared chunks once,
						    each agent's own section in prompt-assembly order. */}
						{sectionedSegments(prompts).map((section) => (
							<div key={section.id} data-testid={`prompt-section-${section.id}`}>
								<p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/70">
									{section.label}
								</p>
								{section.segments.map((info) => <PromptSegmentRow key={info.path}
									path={info.path} usageHint={info.usageHint} hasOverride={info.overrideText !== null} enabled={info.enabled}
									busy={promptListStatus !== "ready"} switching={switchPending} error={switchError === info.path ? "切换提示词版本失败。" : undefined}
									onView={row => setOpenSegment({ info, mode: "view", row })}
									onEdit={row => setOpenSegment({ info, mode: "edit", row })}
									onToggle={(on) => void switchSegment(info.path, on)}
								/>)}
							</div>
						))}
					</div>
				)}
			</SettingsGroup>
			{openSegment && <PromptSegmentDialog
				name={promptSegmentName(openSegment.info.path)} returnFocusFallback={openSegment.row} source={openSegment.info.sourceText} override={openSegment.info.overrideText} mode={openSegment.mode}
				onSave={(text, writeText) => saveSegment(openSegment.info.path, text, writeText)}
				onDelete={() => deleteSegment(openSegment.info.path)}
				onClose={() => setOpenSegment(null)}
			/>}
		</>
	);
}
