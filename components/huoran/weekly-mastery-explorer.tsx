"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	ChevronDownIcon,
	ChevronUpIcon,
	Loader2Icon,
	RefreshCwIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	LEARNING_STAGE_LABEL,
	type LearningStage,
	type WeeklyMasteryItem,
	type WeeklyMasteryReport,
} from "@/src/core";
import {
	detectLocalTimeZone,
	parseCalendarDateUtcMs,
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

function parseOptionalTimestamp(
	record: Record<string, unknown>,
	key: "independentAt" | "variantAt" | "dueAt",
): { ok: true; value?: number } | { ok: false } {
	if (!(key in record) || record[key] === undefined) return { ok: true };
	const value = record[key];
	if (
		typeof value !== "number"
		|| !Number.isFinite(value)
		|| value < 0
		|| Number.isNaN(new Date(value).getTime())
	) {
		return { ok: false };
	}
	return { ok: true, value };
}

/** 严格校验服务端 7 天新增掌握契约；坏字段整体拒绝，绝不用空值或 0 补齐。 */
export function parseWeeklyMasteryReport(raw: unknown): WeeklyMasteryReport | null {
	if (!isRecord(raw)) return null;
	const { date, from, total, nextOffset, items } = raw;
	if (!isCalendarDate(date) || !isCalendarDate(from)) return null;
	if (!isNonNegativeInteger(total)) return null;
	if (
		nextOffset !== null
		&& !isNonNegativeInteger(nextOffset)
	) {
		return null;
	}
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
			|| typeof firstMasteredAt !== "number"
			|| !Number.isFinite(firstMasteredAt)
			|| firstMasteredAt < 0
			|| Number.isNaN(new Date(firstMasteredAt).getTime())
		) {
			return null;
		}
		const independentAt = parseOptionalTimestamp(entry, "independentAt");
		const variantAt = parseOptionalTimestamp(entry, "variantAt");
		const dueAt = parseOptionalTimestamp(entry, "dueAt");
		if (!independentAt.ok || !variantAt.ok || !dueAt.ok) return null;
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
		if (independentAt.value !== undefined) item.independentAt = independentAt.value;
		if (variantAt.value !== undefined) item.variantAt = variantAt.value;
		if (dueAt.value !== undefined) item.dueAt = dueAt.value;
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

export type WeeklyMasteryFetchResult =
	| { ok: true; report: WeeklyMasteryReport }
	| {
			ok: false;
			kind: "aborted" | "timeout" | "network" | "http" | "invalid";
			status?: number;
			message?: string;
	  };

function isAbortLike(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const name = "name" in error ? String((error as { name?: unknown }).name) : "";
	return name === "AbortError" || name === "TimeoutError";
}

/** 单次读取明细：显式超时与外部取消分离，坏 JSON/坏契约不进入界面状态。 */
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
			let message: string | undefined;
			try {
				const body: unknown = await response.json();
				if (isRecord(body) && typeof body.error === "string" && body.error.trim()) {
					message = body.error.trim();
				}
			} catch {
				/* 非 JSON 错误体回退到统一中文提示。 */
			}
			return { ok: false, kind: "http", status: response.status, message };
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
		if (!report) return { ok: false, kind: "invalid" };
		return { ok: true, report };
	} catch (error) {
		if (signal?.aborted) return { ok: false, kind: "aborted" };
		if (timedOut || isAbortLike(error)) return { ok: false, kind: "timeout" };
		return { ok: false, kind: "network" };
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", handleExternalAbort);
	}
}

export function describeWeeklyMasteryRequestError(
	result: Exclude<WeeklyMasteryFetchResult, { ok: true }>,
): string {
	if (result.kind === "timeout") return "读取掌握明细超时，请重试。";
	if (result.kind === "network") return "暂时无法读取掌握明细，请检查连接后重试。";
	if (result.kind === "invalid") return "掌握明细数据格式异常，请重试。";
	if (result.kind === "http") {
		return result.status
			? `暂时无法读取掌握明细（服务器返回 ${result.status}），请重试。`
			: "暂时无法读取掌握明细，请重试。";
	}
	return "暂时无法读取掌握明细，请重试。";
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

/** 7 天新增掌握的计入条件：0 值时用不占空间的 title 与读屏说明保留口径。 */
export const WEEKLY_MASTERY_CRITERIA_TEXT =
	"先独立答对，再通过变式，并在至少 7 天后延迟复习首次通过；缺失的证据不计入。";

interface ExplorerState {
	status: "loading" | "ready" | "error";
	report: WeeklyMasteryReport | null;
	items: WeeklyMasteryItem[];
	currentOffset: number;
	timeZone: string | null;
	error: string | null;
	loadingMore: boolean;
	moreError: string | null;
}

function initialLoadingState(timeZone: string | null = null): ExplorerState {
	return {
		status: "loading",
		report: null,
		items: [],
		currentOffset: 0,
		timeZone,
		error: null,
		loadingMore: false,
		moreError: null,
	};
}

export interface WeeklyMasteryToggleProps {
	open: boolean;
	onToggle: () => void;
	controlsId?: string;
}

/** 紧贴「7 天新增掌握」数字的可发现展开/收起按钮；移动端保持 44px 触控高度。 */
export function WeeklyMasteryToggle({
	open,
	onToggle,
	controlsId = WEEKLY_MASTERY_PANEL_ID,
}: WeeklyMasteryToggleProps) {
	return (
		<Button
			type="button"
			variant="ghost"
			size="sm"
			data-testid="weekly-mastery-toggle"
			aria-expanded={open}
			aria-controls={controlsId}
			aria-label={open ? "收起 7 天新增掌握明细" : "展开 7 天新增掌握明细"}
			onClick={onToggle}
			className="min-h-11 px-2 text-xs text-[var(--text-secondary)] sm:min-h-7"
		>
			{open ? (
				<ChevronUpIcon className="size-3.5" aria-hidden="true" />
			) : (
				<ChevronDownIcon className="size-3.5" aria-hidden="true" />
			)}
			<span>{open ? "收起明细" : "展开明细"}</span>
		</Button>
	);
}

export interface WeeklyMasteryExplorerProps {
	open: boolean;
	panelId?: string;
	scope: "all" | "exam";
	courseId?: string | null;
	courseTitle?: string | null;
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
			setState({
				status: "error",
				report: null,
				items: [],
				currentOffset: 0,
				timeZone: null,
				error: "正在确认当前考试课程，暂时无法读取掌握明细。",
				loadingMore: false,
				moreError: null,
			});
			return;
		}

		const generation = ++generationRef.current;
		initialAbortRef.current?.abort();
		moreAbortRef.current?.abort();
		const controller = new AbortController();
		initialAbortRef.current = controller;
		const timeZone = detectLocalTimeZone();
		const url = buildWeeklyMasteryUrl({
			timeZone,
			courseId: requestCourseId,
			offset: 0,
			limit: WEEKLY_MASTERY_PAGE_LIMIT,
		});
		setState(initialLoadingState(timeZone));
		void (async () => {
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
				setState({
					status: "error",
					report: null,
					items: [],
					currentOffset: 0,
					timeZone,
					error: describeWeeklyMasteryRequestError(result),
					loadingMore: false,
					moreError: null,
				});
				return;
			}
			if (!weeklyMasteryReportMatchesCourse(result.report, requestCourseId)) {
				setState({
					status: "error",
					report: null,
					items: [],
					currentOffset: 0,
					timeZone,
					error: "返回的掌握明细不属于当前考试课程，已拒绝显示，请重试。",
					loadingMore: false,
					moreError: null,
				});
				return;
			}
			setState({
				status: "ready",
				report: result.report,
				items: result.report.items,
				currentOffset: 0,
				timeZone,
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
		const url = buildWeeklyMasteryUrl({
			timeZone,
			courseId: requestCourseId,
			offset: nextOffset,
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
			setState((previous) => (
				generation === generationRef.current
					? {
							...previous,
							loadingMore: false,
							moreError: describeWeeklyMasteryRequestError(result),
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
							moreError: "返回的掌握明细不属于当前考试课程，已保留当前内容。",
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
					<p className="font-ui text-xs text-[var(--text-muted)]">
						统计区间：{report.from} 至 {report.date}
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

			{state.status === "error" && (
				<div className="mt-3 flex flex-wrap items-center justify-between gap-2">
					<p
						role="alert"
						data-testid="weekly-mastery-error"
						className="min-w-0 font-ui text-xs text-[var(--semantic-stuck)]"
					>
						{state.error}
					</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						data-testid="weekly-mastery-retry"
						onClick={() => setRetryNonce((value) => value + 1)}
						className="min-h-11 sm:min-h-8"
					>
						<RefreshCwIcon className="size-3.5" aria-hidden="true" />
						重试
					</Button>
				</div>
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
						计入条件：{WEEKLY_MASTERY_CRITERIA_TEXT}
					</p>

					{state.items.length === 0 ? (
						<p
							role="status"
							data-testid="weekly-mastery-empty"
							className="mt-3 font-ui text-sm text-[var(--text-secondary)]"
						>
							{report.total === 0
								? "这 7 天内没有首次达到稳定掌握的知识点。"
								: "本页没有可展示的知识点记录。"}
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
								/>
							))}
						</ul>
					)}

					{state.moreError && (
						<div className="mt-3 flex flex-wrap items-center justify-between gap-2">
							<p
								role="alert"
								data-testid="weekly-mastery-more-error"
								className="min-w-0 font-ui text-xs text-[var(--semantic-stuck)]"
							>
								{state.moreError}
							</p>
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="weekly-mastery-more-retry"
								disabled={state.loadingMore}
								onClick={() => void loadMore()}
								className="min-h-11 sm:min-h-8"
							>
								<RefreshCwIcon className="size-3.5" aria-hidden="true" />
								重试
							</Button>
						</div>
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

function WeeklyMasteryItemRow({
	item,
	timeZone,
}: {
	item: WeeklyMasteryItem;
	timeZone: string | null;
}) {
	const current = describeWeeklyMasteryState(item);
	const statusClass = current.key === "mastered"
		? "text-[var(--semantic-mastered)]"
		: current.key === "needs-correction"
			? "text-[var(--semantic-stuck)]"
			: "text-[var(--text-secondary)]";
	const independentText = item.independentAt !== undefined
		? formatWeeklyMasteryTimestamp(item.independentAt, timeZone)
		: "未记录";
	const variantText = item.variantAt !== undefined
		? formatWeeklyMasteryTimestamp(item.variantAt, timeZone)
		: "未记录";
	const masteredText = formatWeeklyMasteryTimestamp(item.firstMasteredAt, timeZone);
	const dueText = item.dueAt !== undefined
		? formatWeeklyMasteryTimestamp(item.dueAt, timeZone)
		: "未记录";

	return (
		<li
			data-testid={`weekly-mastery-item-${item.topicId}`}
			className="min-w-0 py-3"
		>
			<div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
				<div className="min-w-0 flex-1">
					<h4 className="min-w-0 break-words font-ui text-sm font-medium text-[var(--text-primary)]">
						{item.topicTitle}
					</h4>
					<p className="mt-0.5 break-words font-ui text-xs text-[var(--text-muted)]">
						{item.courseTitle}
						{item.archived && (
							<span className="ml-2 rounded-sm bg-[var(--bg-hover)] px-1.5 py-0.5 text-[var(--text-secondary)]">
								已归档
							</span>
						)}
					</p>
				</div>
				<span className={cn("shrink-0 font-ui text-xs font-medium", statusClass)}>
					{current.label}
				</span>
			</div>

			<p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 font-ui text-xs">
				{item.activeErrors > 0 && (
					<span className="text-[var(--semantic-stuck)]">
						{item.activeErrors} 道待订正
					</span>
				)}
				{item.activeErrors > 0 && item.stage !== "mastered" && (
					<span className="text-[var(--text-muted)]">·</span>
				)}
				{item.stage !== "mastered" && (
					<span className="text-[var(--text-muted)]">
						当前阶段：{LEARNING_STAGE_LABEL[item.stage]}
					</span>
				)}
			</p>

			<dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 font-ui text-xs sm:grid-cols-2">
				<div className="flex min-w-0 flex-wrap items-baseline gap-x-1">
					<dt className="shrink-0 text-[var(--text-muted)]">独立答对：</dt>
					<dd className={cn("min-w-0 break-words", item.independentAt === undefined ? "text-[var(--text-muted)]" : "text-[var(--text-secondary)]")}>
						{independentText}
					</dd>
				</div>
				<div className="flex min-w-0 flex-wrap items-baseline gap-x-1">
					<dt className="shrink-0 text-[var(--text-muted)]">变式通过：</dt>
					<dd className={cn("min-w-0 break-words", item.variantAt === undefined ? "text-[var(--text-muted)]" : "text-[var(--text-secondary)]")}>
						{variantText}
					</dd>
				</div>
				<div className="flex min-w-0 flex-wrap items-baseline gap-x-1">
					<dt className="shrink-0 text-[var(--text-muted)]">至少 7 天后延迟复习首次通过：</dt>
					<dd className="min-w-0 break-words text-[var(--text-secondary)]">
						{masteredText}
					</dd>
				</div>
				<div className="flex min-w-0 flex-wrap items-baseline gap-x-1">
					<dt className="shrink-0 text-[var(--text-muted)]">下次复习：</dt>
					<dd className={cn("min-w-0 break-words", item.dueAt === undefined ? "text-[var(--text-muted)]" : "text-[var(--text-secondary)]")}>
						{dueText}
					</dd>
				</div>
			</dl>
		</li>
	);
}
