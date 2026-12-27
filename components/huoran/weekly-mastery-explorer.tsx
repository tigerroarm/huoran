"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	ArrowRightIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	Loader2Icon,
	RefreshCwIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	LEARNING_STAGE_LABEL,
	isLearningReviewDue,
	scheduledReviewAt,
	type LearningStage,
	type WeeklyMasteryItem,
	type WeeklyMasteryReport,
} from "@/src/core";
import {
	detectLocalTimeZone,
	parseCalendarDateUtcMs,
	reviewTopicHref,
} from "./home-state";

export const WEEKLY_MASTERY_API_PATH = "/api/huoran/learning/mastery";
export const WEEKLY_MASTERY_PAGE_LIMIT = 10;
export const WEEKLY_MASTERY_REQUEST_TIMEOUT_MS = 12_000;

export const WEEKLY_MASTERY_PANEL_ID = "weekly-mastery-panel";
export const WEEKLY_MASTERY_ZERO_HELP_ID = "weekly-mastery-zero-help";

const LEARNING_STAGES = new Set(Object.keys(LEARNING_STAGE_LABEL));

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isCalendarDate(value: unknown): value is string {
	return typeof value === "string"
		&& /^\d{4}-\d{2}-\d{2}$/.test(value)
		&& parseCalendarDateUtcMs(value) !== null;
}

function isNonNegativeInteger(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isTimestamp(value: unknown): value is number {
	return typeof value === "number"
		&& Number.isFinite(value)
		&& value >= 0
		&& !Number.isNaN(new Date(value).getTime());
}

function isOptionalTimestamp(value: unknown): value is number | undefined {
	return value === undefined || isTimestamp(value);
}

/** 严格校验服务端 7 天新增掌握契约；坏字段整体拒绝，绝不用空值或 0 补齐。 */
export function parseWeeklyMasteryReport(raw: unknown): WeeklyMasteryReport | null {
	if (!isRecord(raw)) return null;
	const { date, from, total, nextOffset, items } = raw;
	if (!isCalendarDate(date) || !isCalendarDate(from)) return null;
	if (!isNonNegativeInteger(total)) return null;
	if (nextOffset !== null && !isNonNegativeInteger(nextOffset)) return null;
	if (!Array.isArray(items)) return null;
	const parsedItems: WeeklyMasteryItem[] = [];
	for (const entry of items) {
		if (!isRecord(entry)) return null;
		const {
			topicId,
			topicTitle,
			courseId,
			courseTitle,
			archived,
			stage,
			activeErrors,
			firstMasteredAt,
			independentAt,
			variantAt,
			dueAt,
		} = entry;
		if (
			typeof topicId !== "string"
			|| topicId.trim().length === 0
			|| typeof topicTitle !== "string"
			|| topicTitle.trim().length === 0
			|| typeof courseId !== "string"
			|| courseId.trim().length === 0
			|| typeof courseTitle !== "string"
			|| courseTitle.trim().length === 0
			|| typeof archived !== "boolean"
			|| typeof stage !== "string"
			|| !LEARNING_STAGES.has(stage)
			|| !isNonNegativeInteger(activeErrors)
			|| !isTimestamp(firstMasteredAt)
			|| !isOptionalTimestamp(independentAt)
			|| !isOptionalTimestamp(variantAt)
			|| !isOptionalTimestamp(dueAt)
		) {
			return null;
		}
		const item: WeeklyMasteryItem = {
			topicId,
			topicTitle,
			courseId,
			courseTitle,
			archived,
			stage: stage as LearningStage,
			activeErrors,
			firstMasteredAt,
		};
		if (independentAt !== undefined) item.independentAt = independentAt;
		if (variantAt !== undefined) item.variantAt = variantAt;
		if (dueAt !== undefined) item.dueAt = dueAt;
		parsedItems.push(item);
	}
	return {
		date,
		from,
		total,
		nextOffset: nextOffset as number | null,
		items: parsedItems,
	};
}

export interface WeeklyMasteryUrlOptions {
	timeZone?: string | null;
	courseId?: string | null;
	offset?: number;
	limit?: number;
}

/** 构造统一接口地址：普通范围不传 courseId，考试范围必须由调用方传入唯一正确课程。 */
export function buildWeeklyMasteryUrl(options: WeeklyMasteryUrlOptions = {}): string {
	const params = new URLSearchParams();
	const timeZone = typeof options.timeZone === "string" ? options.timeZone.trim() : "";
	if (timeZone) params.set("timeZone", timeZone);
	const courseId = typeof options.courseId === "string" ? options.courseId.trim() : "";
	if (courseId) params.set("courseId", courseId);
	const offset = typeof options.offset === "number" && Number.isFinite(options.offset)
		? Math.max(0, Math.trunc(options.offset))
		: 0;
	const limit = typeof options.limit === "number" && Number.isFinite(options.limit) && options.limit > 0
		? Math.trunc(options.limit)
		: WEEKLY_MASTERY_PAGE_LIMIT;
	params.set("offset", String(offset));
	params.set("limit", String(limit));
	return `${WEEKLY_MASTERY_API_PATH}?${params.toString()}`;
}

/** 考试范围响应必须全部属于当前考试课程，防止其他课程混入核对面板。 */
export function weeklyMasteryReportMatchesCourse(
	report: WeeklyMasteryReport,
	courseId: string | null,
): boolean {
	if (!courseId) return true;
	return report.items.every((item) => item.courseId === courseId);
}

export type WeeklyMasteryConflictCode = "upgrade_ledger" | "upgrade_app";

/** 仅信任服务端声明的 409 升级码；未知 code 与任意服务端文案一律不进入界面。 */
const CONFLICT_ERROR_MESSAGES: Record<WeeklyMasteryConflictCode, string> = {
	upgrade_ledger: "学习档案需要先升级，请先打开课程页完成升级后再查看。",
	upgrade_app: "当前豁然版本过旧，请先升级豁然后再查看。",
};

const NON_RETRYABLE_HTTP_MESSAGES: Partial<Record<number, string>> = {
	400: "暂时无法读取掌握明细，请检查时间和当前课程。",
	403: "当前环境不可查看个人掌握明细。",
	404: "这门课程已归档或不可用，暂时无法查看掌握明细。",
};

function parseTrustedConflictCode(raw: unknown): WeeklyMasteryConflictCode | undefined {
	if (!isRecord(raw) || typeof raw.code !== "string") return undefined;
	const code = raw.code.trim();
	return Object.prototype.hasOwnProperty.call(CONFLICT_ERROR_MESSAGES, code)
		? (code as WeeklyMasteryConflictCode)
		: undefined;
}

export type WeeklyMasteryFetchResult =
	| { ok: true; report: WeeklyMasteryReport }
	| {
			ok: false;
			kind: "aborted" | "timeout" | "network" | "http" | "invalid";
			status?: number;
			code?: WeeklyMasteryConflictCode;
	  };

export interface WeeklyMasteryErrorNotice {
	message: string;
	retryable: boolean;
}

function isAbortLike(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const name = "name" in error ? String((error as { name?: unknown }).name) : "";
	return name === "AbortError" || name === "TimeoutError";
}

/** 单次读取明细：显式超时与外部取消分离，坏 JSON/坏契约不进入界面状态；仅在 409 下读取受信升级码。 */
export async function fetchWeeklyMasteryPage(
	url: string,
	options: {
		signal?: AbortSignal;
		fetchImpl?: typeof fetch;
		timeoutMs?: number;
	} = {},
): Promise<WeeklyMasteryFetchResult> {
	const { signal, fetchImpl = fetch, timeoutMs = WEEKLY_MASTERY_REQUEST_TIMEOUT_MS } = options;
	if (signal?.aborted) return { ok: false, kind: "aborted" };
	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort(new DOMException("请求超时", "AbortError"));
	}, timeoutMs);
	const handleExternalAbort = () => controller.abort();
	signal?.addEventListener("abort", handleExternalAbort);
	try {
		const response = await fetchImpl(url, {
			method: "GET",
			cache: "no-store",
			signal: controller.signal,
		});
		if (signal?.aborted) return { ok: false, kind: "aborted" };
		if (timedOut) return { ok: false, kind: "timeout" };
		if (!response.ok) {
			let code: WeeklyMasteryConflictCode | undefined;
			if (response.status === 409) {
				try {
					code = parseTrustedConflictCode(await response.json());
				} catch {
					/* 非 JSON 错误体按无受信码处理，绝不透传服务端原文。 */
				}
				if (signal?.aborted) return { ok: false, kind: "aborted" };
				if (timedOut) return { ok: false, kind: "timeout" };
			}
			return code
				? { ok: false, kind: "http", status: response.status, code }
				: { ok: false, kind: "http", status: response.status };
		}
		let raw: unknown;
		try {
			raw = await response.json();
		} catch {
			if (signal?.aborted) return { ok: false, kind: "aborted" };
			if (timedOut) return { ok: false, kind: "timeout" };
			return { ok: false, kind: "invalid" };
		}
		if (signal?.aborted) return { ok: false, kind: "aborted" };
		if (timedOut) return { ok: false, kind: "timeout" };
		const report = parseWeeklyMasteryReport(raw);
		return report ? { ok: true, report } : { ok: false, kind: "invalid" };
	} catch (error) {
		if (signal?.aborted) return { ok: false, kind: "aborted" };
		if (timedOut || isAbortLike(error)) return { ok: false, kind: "timeout" };
		return { ok: false, kind: "network" };
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", handleExternalAbort);
	}
}

/**
 * 统一映射周掌握明细请求错误：
 * - 400/403/404/409 及其他非超时 4xx 不可重试，不显示无效重试按钮；
 * - 仅超时、5xx、网络故障与异常响应允许重试；
 * - 全部文案均为受控口语，绝不展示状态码、任意服务端字符串或堆栈。
 */
export function classifyWeeklyMasteryRequestError(
	result: Exclude<WeeklyMasteryFetchResult, { ok: true }>,
): WeeklyMasteryErrorNotice {
	if (result.kind === "timeout") return { message: "读取掌握明细超时，请重试。", retryable: true };
	if (result.kind === "network") return { message: "暂时无法连接，请检查网络后重试。", retryable: true };
	if (result.kind === "invalid") return { message: "暂时无法读取掌握明细，请重试。", retryable: true };
	if (result.kind !== "http") return { message: "暂时无法读取掌握明细，请重试。", retryable: true };
	const { status, code } = result;
	if (status === 409) {
		return {
			message: code ? CONFLICT_ERROR_MESSAGES[code] : "学习档案状态已变化，暂时无法查看掌握明细。",
			retryable: false,
		};
	}
	if (status !== undefined && NON_RETRYABLE_HTTP_MESSAGES[status]) {
		return { message: NON_RETRYABLE_HTTP_MESSAGES[status]!, retryable: false };
	}
	if (status === 408) return { message: "读取掌握明细超时，请重试。", retryable: true };
	if (status !== undefined && status >= 400 && status < 500) {
		return { message: "暂时无法查看掌握明细。", retryable: false };
	}
	return { message: "暂时无法读取掌握明细，请稍后重试。", retryable: true };
}

export function describeWeeklyMasteryRequestError(
	result: Exclude<WeeklyMasteryFetchResult, { ok: true }>,
): string {
	return classifyWeeklyMasteryRequestError(result).message;
}

export interface WeeklyMasteryCurrentState {
	key: "mastered" | "needs-correction" | "unstable";
	label: string;
}

/** 当前状态只由真实阶段与未解错题推导：仍掌握 / 需要订正 / 尚未稳定掌握。 */
export function describeWeeklyMasteryState(
	item: Pick<WeeklyMasteryItem, "stage" | "activeErrors">,
): WeeklyMasteryCurrentState {
	if (item.activeErrors > 0) return { key: "needs-correction", label: "需要订正" };
	if (item.stage === "mastered") return { key: "mastered", label: "仍掌握" };
	return { key: "unstable", label: "尚未稳定掌握" };
}

/** 按请求所用的 IANA 时区显示毫秒时间戳，避免服务端日期与浏览器本地日期混用。 */
export function formatWeeklyMasteryTimestamp(ms: number, timeZone?: string | null): string {
	const date = new Date(ms);
	if (!Number.isFinite(date.getTime())) return "未记录";
	const options: Intl.DateTimeFormatOptions = {
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	};
	let parts: Intl.DateTimeFormatPart[];
	try {
		parts = new Intl.DateTimeFormat("en-GB", {
			...options,
			...(timeZone ? { timeZone } : {}),
		}).formatToParts(date);
	} catch {
		parts = new Intl.DateTimeFormat("en-GB", options).formatToParts(date);
	}
	const values: Record<string, string> = {};
	for (const part of parts) values[part.type] = part.value;
	const year = values.year;
	const month = values.month;
	const day = values.day;
	const hour = values.hour;
	const minute = values.minute;
	if (!year || !month || !day || !hour || !minute) return "未记录";
	return `${year}-${month}-${day} ${hour}:${minute}`;
}

/** 下次复习文案：有日期显示具体时间；有待订正错题时明确提示先订正，避免误以为系统漏记。 */
export function describeWeeklyMasteryNextReview(
	item: Pick<WeeklyMasteryItem, "dueAt" | "activeErrors">,
	timeZone?: string | null,
): { text: string; tone: "normal" | "stuck" | "muted" } {
	if (item.dueAt !== undefined) return { text: formatWeeklyMasteryTimestamp(item.dueAt, timeZone), tone: "normal" };
	if (item.activeErrors > 0) return { text: "先订正错题", tone: "stuck" };
	return { text: "暂未安排", tone: "muted" };
}

export interface WeeklyMasteryAction {
	kind: "mistakes" | "review" | "practice";
	label: "先订正错题" | "去复习" | "继续练习";
	href: string;
}

export interface WeeklyMasteryActionOptions {
	/** 客户端真实当前毫秒时间戳；SSR 或尚未完成客户端读取时传 null，保守不引导到期复习。 */
	nowMs?: number | null;
	minutes?: number | null;
}

/**
 * 构造错题本直达链接：严格对齐 parseMistakeQuery 的 status/course/topic 参数，
 * URL 中只携带课程与知识点标识，绝不携带标题、题干、答案或学生思路。
 */
export function buildWeeklyMasteryMistakesHref(courseId: string, topicId: string): string {
	const params = new URLSearchParams({
		status: "open",
		course: courseId.trim(),
		topic: topicId.trim(),
	});
	return `/mistakes?${params.toString()}`;
}

/**
 * 推导单条 7 天掌握明细的唯一下一步直达操作（严格优先级）：
 * 1. 已归档课程或缺少有效课程/知识点标识：一律不给操作入口；
 * 2. 有待订正错题（activeErrors > 0）：最高优先级，保留“先订正错题”并直达该课该知识点的待订正错题；
 * 3. 无错且存在真实延迟复习排期（scheduledReviewAt）：仅在当前时间确认已到期时直达复习，未到期或时间未知不引导提前刷；
 * 4. 无错、无延迟复习排期且当前尚未稳定掌握（stage !== "mastered"）：提供“继续练习”直达该课该知识点；
 * 5. 已稳定掌握且无错无到期复习：不额外打扰。
 */
export function resolveWeeklyMasteryAction(
	item: Pick<WeeklyMasteryItem, "topicId" | "courseId" | "archived" | "stage" | "activeErrors" | "dueAt">,
	options: WeeklyMasteryActionOptions = {},
): WeeklyMasteryAction | null {
	if (item.archived) return null;
	const courseId = item.courseId.trim();
	const topicId = item.topicId.trim();
	if (!courseId || !topicId) return null;

	if (item.activeErrors > 0) {
		return {
			kind: "mistakes",
			label: "先订正错题",
			href: buildWeeklyMasteryMistakesHref(courseId, topicId),
		};
	}

	const reviewAt = scheduledReviewAt(item);
	if (reviewAt !== undefined) {
		// 仅在客户端取得真实当前时间且确实到期时才提供复习入口，避免 SSR 水合不一致或提前刷题。
		if (
			typeof options.nowMs === "number"
			&& Number.isFinite(options.nowMs)
			&& isLearningReviewDue(item, options.nowMs)
		) {
			return {
				kind: "review",
				label: "去复习",
				href: reviewTopicHref(topicId, { courseId, minutes: options.minutes }),
			};
		}
		return null;
	}

	if (item.stage !== "mastered") {
		return {
			kind: "practice",
			label: "继续练习",
			href: reviewTopicHref(topicId, { courseId, minutes: options.minutes }),
		};
	}

	return null;
}

/** 7 天新增掌握的计算条件：供顶部与 0 值说明复用，老档可能缺失部分细节，不写“缺失的证据不计入”。 */
export const WEEKLY_MASTERY_CRITERIA_TEXT =
	"先独立答对，再通过变式题，间隔至少 7 天后首次通过复习才计入。";

interface ExplorerState {
	status: "loading" | "ready" | "error";
	report: WeeklyMasteryReport | null;
	items: WeeklyMasteryItem[];
	currentOffset: number;
	timeZone: string | null;
	/** 仅在客户端成功取得明细响应后记录当前时间，避免渲染阶段调用 Date.now() 引发 SSR 水合不一致。 */
	evaluatedAt: number | null;
	error: WeeklyMasteryErrorNotice | null;
	loadingMore: boolean;
	moreError: WeeklyMasteryErrorNotice | null;
}

function initialLoadingState(timeZone: string | null = null): ExplorerState {
	return {
		status: "loading",
		report: null,
		items: [],
		currentOffset: 0,
		timeZone,
		evaluatedAt: null,
		error: null,
		loadingMore: false,
		moreError: null,
	};
}

function errorState(timeZone: string | null, error: WeeklyMasteryErrorNotice): ExplorerState {
	return { ...initialLoadingState(timeZone), status: "error", error };
}

function WeeklyMasteryErrorRow({
	testId,
	error,
	retryTestId,
	retryDisabled = false,
	onRetry,
}: {
	testId: string;
	error: WeeklyMasteryErrorNotice;
	retryTestId: string;
	retryDisabled?: boolean;
	onRetry: () => void;
}) {
	return (
		<div className="mt-3 flex flex-wrap items-center justify-between gap-2">
			<p role="alert" data-testid={testId} className="min-w-0 font-ui text-xs text-[var(--semantic-stuck)]">
				{error.message}
			</p>
			{error.retryable && (
				<Button
					type="button"
					variant="outline"
					size="sm"
					data-testid={retryTestId}
					disabled={retryDisabled}
					onClick={onRetry}
					className="min-h-11 sm:min-h-8"
				>
					<RefreshCwIcon className="size-3.5" aria-hidden="true" />
					重试
				</Button>
			)}
		</div>
	);
}

export interface WeeklyMasteryToggleProps {
	open: boolean;
	onToggle: () => void;
	controlsId?: string;
}

function MasteryDisclosureButton({
	open,
	onToggle,
	controlsId,
	testId,
	collapsedLabel,
	expandedLabel,
	ariaLabel,
}: {
	open: boolean;
	onToggle: () => void;
	controlsId: string;
	testId: string;
	collapsedLabel: string;
	expandedLabel: string;
	ariaLabel: string;
}) {
	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			data-testid={testId}
			aria-expanded={open}
			aria-controls={controlsId}
			aria-label={ariaLabel}
			onClick={onToggle}
			className="min-h-11 px-2 text-xs text-[var(--text-secondary)] sm:min-h-7"
		>
			{open ? (
				<ChevronUpIcon className="size-3.5" aria-hidden="true" />
			) : (
				<ChevronDownIcon className="size-3.5" aria-hidden="true" />
			)}
			<span>{open ? expandedLabel : collapsedLabel}</span>
		</Button>
	);
}

/** 紧贴「7 天新增掌握」数字的可发现展开/收起按钮；移动端保持 44px 触控高度。 */
export function WeeklyMasteryToggle({
	open,
	onToggle,
	controlsId = WEEKLY_MASTERY_PANEL_ID,
}: WeeklyMasteryToggleProps) {
	return (
		<MasteryDisclosureButton
			open={open}
			onToggle={onToggle}
			controlsId={controlsId}
			testId="weekly-mastery-toggle"
			collapsedLabel="展开明细"
			expandedLabel="收起明细"
			ariaLabel={open ? "收起 7 天新增掌握明细" : "展开 7 天新增掌握明细"}
		/>
	);
}

/** 0 值时只解释达成条件：原生按钮支持键盘展开，移动端 44px 触控，不触发接口请求。 */
export function WeeklyMasteryZeroHelpToggle({
	open,
	onToggle,
	controlsId = WEEKLY_MASTERY_ZERO_HELP_ID,
}: WeeklyMasteryToggleProps) {
	return (
		<MasteryDisclosureButton
			open={open}
			onToggle={onToggle}
			controlsId={controlsId}
			testId="weekly-mastery-zero-help-toggle"
			collapsedLabel="如何达到掌握"
			expandedLabel="收起说明"
			ariaLabel={open ? "收起如何达到掌握条件" : "展开如何达到掌握条件"}
		/>
	);
}

export interface WeeklyMasteryExplorerProps {
	open: boolean;
	panelId?: string;
	scope: "all" | "exam";
	courseId?: string | null;
	courseTitle?: string | null;
	/** 复用首页当前选中的学习时长预算，透传到复习/练习直达链接。 */
	minutes?: number | null;
	/** 可选外部当前时间戳（测试或调用方显式指定）；缺省时仅在客户端响应后取 Date.now()。 */
	nowMs?: number;
	/** 父页面每次成功取得新学习快照时改变；用于复用其重连/跨日/后台刷新结果。 */
	refreshKey?: unknown;
	timeoutMs?: number;
}

/**
 * 7 天新增掌握核对面板：
 * - 仅在用户主动展开时请求 GET /api/huoran/learning/mastery；
 * - 考试态只允许携带当前唯一考试课程，普通态绝不传 courseId；
 * - 收起、切换课程、新快照或卸载时丢弃陈旧响应，绝不把错课程/旧日期结果写回界面。
 */
export function WeeklyMasteryExplorer({
	open,
	panelId = WEEKLY_MASTERY_PANEL_ID,
	scope,
	courseId,
	courseTitle,
	minutes = null,
	nowMs,
	refreshKey,
	timeoutMs = WEEKLY_MASTERY_REQUEST_TIMEOUT_MS,
}: WeeklyMasteryExplorerProps) {
	const [state, setState] = useState<ExplorerState>(() => initialLoadingState());
	const [retryNonce, setRetryNonce] = useState(0);
	const [refreshNonce, setRefreshNonce] = useState(0);
	const openRef = useRef(open);
	openRef.current = open;
	const generationRef = useRef(0);
	const initialAbortRef = useRef<AbortController | null>(null);
	const moreAbortRef = useRef<AbortController | null>(null);

	const requestCourseId = scope === "exam" ? courseId?.trim() || null : null;
	const examCoursePending = scope === "exam" && !requestCourseId;

	useEffect(() => {
		if (!open) {
			generationRef.current += 1;
			initialAbortRef.current?.abort();
			moreAbortRef.current?.abort();
			initialAbortRef.current = null;
			moreAbortRef.current = null;
			setState((previous) => (
				previous.status === "loading"
				&& previous.report === null
				&& previous.items.length === 0
				&& previous.error === null
				&& !previous.loadingMore
				&& previous.moreError === null
					? previous
					: initialLoadingState(previous.timeZone)
			));
			return;
		}
		if (examCoursePending) {
			generationRef.current += 1;
			initialAbortRef.current?.abort();
			moreAbortRef.current?.abort();
			initialAbortRef.current = null;
			moreAbortRef.current = null;
			setState(errorState(null, { message: "正在确认当前考试课程，请稍候。", retryable: false }));
			return;
		}

		const generation = ++generationRef.current;
		initialAbortRef.current?.abort();
		moreAbortRef.current?.abort();
		const controller = new AbortController();
		initialAbortRef.current = controller;
		const timeZone = detectLocalTimeZone();
		setState(initialLoadingState(timeZone));
		void (async () => {
			const url = buildWeeklyMasteryUrl({
				timeZone,
				courseId: requestCourseId,
				offset: 0,
				limit: WEEKLY_MASTERY_PAGE_LIMIT,
			});
			const result = await fetchWeeklyMasteryPage(url, {
				signal: controller.signal,
				timeoutMs,
			});
			if (
				controller.signal.aborted
				|| generation !== generationRef.current
				|| !openRef.current
			) {
				return;
			}
			if (!result.ok) {
				if (result.kind === "aborted") return;
				setState(errorState(timeZone, classifyWeeklyMasteryRequestError(result)));
				return;
			}
			if (!weeklyMasteryReportMatchesCourse(result.report, requestCourseId)) {
				setState(errorState(timeZone, {
					message: "当前读到的明细不属于当前考试课程，请重试。",
					retryable: true,
				}));
				return;
			}
			setState({
				status: "ready",
				report: result.report,
				items: result.report.items,
				currentOffset: 0,
				timeZone,
				evaluatedAt: Date.now(),
				error: null,
				loadingMore: false,
				moreError: null,
			});
		})();
		return () => {
			controller.abort();
			moreAbortRef.current?.abort();
			if (initialAbortRef.current === controller) initialAbortRef.current = null;
		};
	}, [open, scope, requestCourseId, examCoursePending, refreshKey, retryNonce, refreshNonce, timeoutMs]);

	const loadMore = useCallback(async () => {
		if (
			!openRef.current
			|| state.status !== "ready"
			|| !state.report
			|| state.loadingMore
		) {
			return;
		}
		const nextOffset = state.report.nextOffset;
		if (
			nextOffset === null
			|| !Number.isInteger(nextOffset)
			|| nextOffset <= state.currentOffset
		) {
			return;
		}
		if (scope === "exam" && !requestCourseId) return;
		const generation = generationRef.current;
		const baseReport = state.report;
		const timeZone = state.timeZone ?? detectLocalTimeZone();
		const controller = new AbortController();
		moreAbortRef.current?.abort();
		moreAbortRef.current = controller;
		setState((previous) => ({ ...previous, loadingMore: true, moreError: null }));
		const result = await fetchWeeklyMasteryPage(buildWeeklyMasteryUrl({
			timeZone,
			courseId: requestCourseId,
			offset: nextOffset,
			limit: WEEKLY_MASTERY_PAGE_LIMIT,
		}), {
			signal: controller.signal,
			timeoutMs,
		});
		if (
			controller.signal.aborted
			|| generation !== generationRef.current
			|| !openRef.current
		) {
			return;
		}
		if (!result.ok) {
			if (result.kind === "aborted") return;
			setState((previous) => (
				generation === generationRef.current
					? {
							...previous,
							loadingMore: false,
							moreError: classifyWeeklyMasteryRequestError(result),
						}
					: previous
			));
			return;
		}
		if (!weeklyMasteryReportMatchesCourse(result.report, requestCourseId)) {
			setState((previous) => (
				generation === generationRef.current
					? {
							...previous,
							loadingMore: false,
							moreError: {
								message: "新读到的明细不属于当前考试课程，已保留当前内容。",
								retryable: true,
							},
						}
					: previous
			));
			return;
		}
		if (
			result.report.date !== baseReport.date
			|| result.report.from !== baseReport.from
		) {
			// 翻页期间跨日/统计区间变化：丢弃旧区间，从第一页重新读取新快照。
			setRefreshNonce((value) => value + 1);
			return;
		}
		setState((previous) => {
			if (generation !== generationRef.current) return previous;
			const seen = new Set(previous.items.map((item) => item.topicId));
			const merged = [...previous.items];
			for (const item of result.report.items) {
				if (seen.has(item.topicId)) continue;
				seen.add(item.topicId);
				merged.push(item);
			}
			return {
				...previous,
				status: "ready",
				report: result.report,
				items: merged,
				currentOffset: nextOffset,
				evaluatedAt: Date.now(),
				loadingMore: false,
				moreError: null,
			};
		});
	}, [requestCourseId, scope, state, timeoutMs]);

	if (!open) return null;

	const report = state.report;
	const resolvedCourseTitle = courseTitle?.trim()
		|| (scope === "exam" ? state.items[0]?.courseTitle : undefined);
	const scopeLabel = scope === "exam"
		? resolvedCourseTitle
			? `仅当前考试课程：${resolvedCourseTitle}`
			: "仅当前考试课程"
		: "全部课程";
	const canLoadMore = Boolean(
		report
		&& report.nextOffset !== null
		&& report.nextOffset > state.currentOffset
		&& !state.moreError,
	);
	const effectiveNowMs = typeof nowMs === "number" && Number.isFinite(nowMs)
		? nowMs
		: state.evaluatedAt;

	return (
		<section
			id={panelId}
			data-testid="weekly-mastery-panel"
			aria-label="7 天新增掌握明细"
			aria-busy={state.status === "loading" || state.loadingMore}
			className="mt-4 border-t border-[var(--border-hairline)] pt-3"
		>
			<div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
				<h3 className="font-ui text-sm font-medium text-[var(--text-primary)]">
					7 天新增掌握明细
				</h3>
				{report && (
					<p className="lh-tabular font-ui text-xs text-[var(--text-muted)]">
						统计时间：{report.from} 至 {report.date}
					</p>
				)}
			</div>

			{state.status === "loading" && (
				<div
					role="status"
					data-testid="weekly-mastery-loading"
					className="mt-3 flex items-center gap-2 font-ui text-xs text-[var(--text-muted)]"
				>
					<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
					正在读取 7 天新增掌握明细…
				</div>
			)}

			{state.status === "error" && state.error && (
				<WeeklyMasteryErrorRow
					testId="weekly-mastery-error"
					error={state.error}
					retryTestId="weekly-mastery-retry"
					onRetry={() => setRetryNonce((value) => value + 1)}
				/>
			)}

			{state.status === "ready" && report && (
				<>
					<p className="mt-2 font-ui text-xs text-[var(--text-secondary)]">
						{scopeLabel} · 共 {report.total} 个知识点
						{state.items.length < report.total
							? `，已显示 ${state.items.length} 个`
							: ""}
					</p>
					<p className="mt-1 font-ui text-xs text-[var(--text-muted)]">
						{WEEKLY_MASTERY_CRITERIA_TEXT}
					</p>

					{state.items.length === 0 ? (
						<p
							role="status"
							data-testid="weekly-mastery-empty"
							className="mt-3 font-ui text-sm text-[var(--text-secondary)]"
						>
							{report.total === 0
								? "这 7 天内没有首次达到稳定掌握的知识点。"
								: "当前没有更多可显示的知识点。"}
						</p>
					) : (
						<ul
							data-testid="weekly-mastery-list"
							aria-label="7 天新增掌握知识点"
							className="mt-3 divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]"
						>
							{state.items.map((item) => (
								<WeeklyMasteryItemRow
									key={item.topicId}
									item={item}
									timeZone={state.timeZone}
									nowMs={effectiveNowMs}
									minutes={minutes}
								/>
							))}
						</ul>
					)}

					{state.moreError && (
						<WeeklyMasteryErrorRow
							testId="weekly-mastery-more-error"
							error={state.moreError}
							retryTestId="weekly-mastery-more-retry"
							retryDisabled={state.loadingMore}
							onRetry={() => void loadMore()}
						/>
					)}

					{canLoadMore && (
						<div className="mt-3 flex flex-wrap items-center justify-between gap-2">
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="weekly-mastery-next"
								disabled={state.loadingMore}
								onClick={() => void loadMore()}
								className="min-h-11 sm:min-h-8"
							>
								{state.loadingMore && (
									<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
								)}
								{state.loadingMore ? "正在加载…" : "加载更多明细"}
							</Button>
							<span className="lh-tabular font-ui text-xs text-[var(--text-muted)]">
								已显示 {state.items.length} / {report.total}
							</span>
						</div>
					)}
				</>
			)}
		</section>
	);
}

const MILESTONE_TONE_CLASS = {
	normal: "text-[var(--text-secondary)]",
	stuck: "text-[var(--semantic-stuck)]",
	muted: "text-[var(--text-muted)]",
} as const;

function WeeklyMasteryActionLink({
	action,
	topicId,
	topicTitle,
}: {
	action: WeeklyMasteryAction;
	topicId: string;
	topicTitle: string;
}) {
	// 统一使用 next/link 并显式关闭 prefetch，防止列表展开或悬停时对错题本/复习页产生额外预取请求。
	return (
		<Button
			asChild
			variant="outline"
			size="sm"
			className={cn(
				"group h-auto min-h-11 py-1 text-xs font-medium sm:min-h-7",
				action.kind === "mistakes"
					? "text-[var(--semantic-stuck)] hover:text-[var(--semantic-stuck)]"
					: "text-[var(--text-primary)]",
			)}
		>
			<Link
				href={action.href}
				prefetch={false}
				data-testid={`weekly-mastery-action-${topicId}`}
				data-action-kind={action.kind}
				aria-label={`${action.label}：${topicTitle}`}
			>
				<span>{action.label}</span>
				<ArrowRightIcon
					className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
					aria-hidden="true"
				/>
			</Link>
		</Button>
	);
}

function WeeklyMasteryItemRow({
	item,
	timeZone,
	nowMs,
	minutes,
}: {
	item: WeeklyMasteryItem;
	timeZone: string | null;
	nowMs: number | null;
	minutes: number | null;
}) {
	const current = describeWeeklyMasteryState(item);
	const statusClass = current.key === "mastered"
		? "text-[var(--semantic-mastered)]"
		: current.key === "needs-correction"
			? "text-[var(--semantic-stuck)]"
			: "text-[var(--text-secondary)]";
	// 用核心 scheduledReviewAt 过滤初学短时步骤与错题挂起态，保证显示日期与是否到期口径一致。
	const reviewAt = scheduledReviewAt(item);
	const nextReview = describeWeeklyMasteryNextReview(
		{ dueAt: reviewAt, activeErrors: item.activeErrors },
		timeZone,
	);
	const action = resolveWeeklyMasteryAction(item, { nowMs, minutes });
	const optionalTime = (ms: number | undefined) => (
		ms !== undefined
			? { value: formatWeeklyMasteryTimestamp(ms, timeZone), tone: "normal" as const }
			: { value: "未记录", tone: "muted" as const }
	);
	// 顶部已说明间隔至少 7 天的条件，行内标签统一精简，避免 320px 下重复折行拥挤。
	const milestones = [
		{ label: "独立答对：", ...optionalTime(item.independentAt) },
		{ label: "变式通过：", ...optionalTime(item.variantAt) },
		{ label: "首次通过复习：", value: formatWeeklyMasteryTimestamp(item.firstMasteredAt, timeZone), tone: "normal" as const },
	];

	return (
		<li data-testid={`weekly-mastery-item-${item.topicId}`} className="min-w-0 py-3">
			<div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
				<div className="min-w-0 flex-1">
					<h4 className="min-w-0 break-words font-ui text-sm font-medium text-[var(--text-primary)]">
						{item.topicTitle}
					</h4>
					<p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 break-words font-ui text-xs text-[var(--text-muted)]">
						<span className="min-w-0 break-words">{item.courseTitle}</span>
						{item.archived && (
							<span className="shrink-0 rounded-sm border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[var(--text-secondary)]">
								课程已归档
							</span>
						)}
					</p>
				</div>
				<span className={cn("shrink-0 font-ui text-xs font-medium", statusClass)}>
					{current.label}
				</span>
			</div>

			{(item.activeErrors > 0 || item.stage !== "mastered") && (
				<p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-ui text-xs">
					{item.activeErrors > 0 && (
						<span className="text-[var(--semantic-stuck)]">{item.activeErrors} 道待订正</span>
					)}
					{item.activeErrors > 0 && item.stage !== "mastered" && (
						<span className="text-[var(--text-muted)]">·</span>
					)}
					{item.stage !== "mastered" && (
						<span className="text-[var(--text-muted)]">当前阶段：{LEARNING_STAGE_LABEL[item.stage]}</span>
					)}
				</p>
			)}

			<div className="mt-2 grid grid-cols-1 items-center gap-x-4 gap-y-1 font-ui text-xs sm:grid-cols-2">
				{milestones.map((entry) => (
					<dl key={entry.label} className="flex min-w-0 flex-wrap items-baseline gap-x-1">
						<dt className="shrink-0 text-[var(--text-muted)]">{entry.label}</dt>
						<dd className={cn("lh-tabular min-w-0 break-words", MILESTONE_TONE_CLASS[entry.tone])}>
							{entry.value}
						</dd>
					</dl>
				))}
				<dl className={cn("flex min-w-0 flex-wrap gap-x-1 gap-y-1", action ? "items-center" : "items-baseline")}>
					<dt className="shrink-0 text-[var(--text-muted)]">下次复习：</dt>
					<dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
						{action?.kind === "mistakes" ? (
							<WeeklyMasteryActionLink
								action={action}
								topicId={item.topicId}
								topicTitle={item.topicTitle}
							/>
						) : action ? (
							<>
								<span className={cn("lh-tabular min-w-0 break-words", MILESTONE_TONE_CLASS[nextReview.tone])}>
									{nextReview.text}
								</span>
								<WeeklyMasteryActionLink
									action={action}
									topicId={item.topicId}
									topicTitle={item.topicTitle}
								/>
							</>
						) : (
							<span className={cn("lh-tabular min-w-0 break-words", MILESTONE_TONE_CLASS[nextReview.tone])}>
								{nextReview.text}
							</span>
						)}
					</dd>
				</dl>
			</div>
		</li>
	);
}
