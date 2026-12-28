"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useNotifyHub } from "@/components/server-events";
import { formatLocalCalendarDate } from "./home-state";

/** 连续 learning-changed 事件的短窗合并时长（毫秒），兼顾实时性与防爆发重拉。 */
export const DEFAULT_LIVE_REFRESH_DEBOUNCE_MS = 60;

/** 窗口隐藏超过该时长后恢复可见时，视为可能错过被浏览器挂起的通知，补刷一次。 */
export const HIDDEN_RESYNC_THRESHOLD_MS = 30_000;

/**
 * 计算当前时间到下一个本地自然日 00:00:01 的毫秒数，用于一次性跨日刷新（非轮询）。
 * 多留 1 秒缓冲，避免时钟边界抖动导致仍在旧日期。
 */
export function msUntilNextLocalMidnight(now: Date = new Date()): number {
	const next = new Date(
		now.getFullYear(),
		now.getMonth(),
		now.getDate() + 1,
		0,
		0,
		1,
		0,
	);
	return Math.max(1_000, next.getTime() - now.getTime());
}

function isDocumentHidden(): boolean {
	return typeof document !== "undefined" && document.visibilityState === "hidden";
}

export interface UseLearningLiveRefreshOptions {
	/**
	 * 执行一次安静的后台刷新；调用方需保证失败静默保留当前数据且不闪烁 loading。
	 * 返回 false 表示本次后台刷新未成功（例如网络异常），不会推进已同步日期；
	 * hook 保证同一时刻最多执行一次，并在飞行中合并后续事件为至多一次串行补刷。
	 */
	onRefresh: () => Promise<boolean | void> | boolean | void;
	/** 是否启用实时订阅；默认 true。 */
	enabled?: boolean;
	/** learning-changed 短窗合并时长（毫秒），默认 60ms。 */
	debounceMs?: number;
	/**
	 * 标记首屏初始拉取是否正在飞行。
	 * 若为 true 时收到 SSE 首次建连的 onResync，跳过重复拉取，避免首屏重复读取；
	 * 若收到真实 learning-changed，记为待补刷，待首屏落定后通过 notifySettled 补刷一次。
	 */
	initialLoadInFlightRef?: RefObject<boolean>;
	/**
	 * 页面是否正处于不应被后台刷新打断的阶段（如正在前台切时长、提交会话或输入法组词）。
	 * 返回 true 时仅记录待补刷标记，待调用方在阶段结束后调用 notifySettled 立刻补刷。
	 */
	isDeferred?: () => boolean;
	/** 读取当前页面已同步对应的本地日期（YYYY-MM-DD）；未提供时由 hook 内部维护。 */
	getSyncedLocalDate?: () => string | null;
	/** 时钟注入，便于测试跨本地日与隐藏恢复。 */
	now?: () => Date;
}

export interface LearningLiveRefreshController {
	/** 主动发起一次受同一并发锁保护的安静刷新（例如本页提交重练后同步）。 */
	requestRefresh: (options?: { immediate?: boolean }) => void;
	/** 通知首屏或阻塞阶段已结束；若期间积攒了事件或跨日需求，立即合并补刷。 */
	notifySettled: () => void;
	/** 记录最近一次成功同步时的本地日期（YYYY-MM-DD）。 */
	markSyncedDate: (ymd?: string | null) => void;
}

/**
 * 首页与错题本共享的学习进展实时同步 hook：
 * - 复用既有 ServerEventsProvider 的 useNotifyHub，绝不再建 EventSource 或轮询；
 * - 独立测试没有 hub 时安全跳过订阅，但 requestRefresh 仍可供本地动作复用；
 * - 合并短窗内连发的 learning-changed，飞行中不并发叠发，结束后最多串行补刷一次；
 * - 隐藏窗口期间暂存未送达刷新并在恢复可见时补刷，同时支持跨本地日刷新，
 *   但普通 window.focus 绝不无条件重拉。
 */
export function useLearningLiveRefresh({
	onRefresh,
	enabled = true,
	debounceMs = DEFAULT_LIVE_REFRESH_DEBOUNCE_MS,
	initialLoadInFlightRef,
	isDeferred,
	getSyncedLocalDate,
	now,
}: UseLearningLiveRefreshOptions): LearningLiveRefreshController {
	const hub = useNotifyHub();

	const onRefreshRef = useRef(onRefresh);
	onRefreshRef.current = onRefresh;
	const enabledRef = useRef(enabled);
	enabledRef.current = enabled;
	const debounceMsRef = useRef(debounceMs);
	debounceMsRef.current = debounceMs;
	const isDeferredRef = useRef(isDeferred);
	isDeferredRef.current = isDeferred;
	const getSyncedLocalDateRef = useRef(getSyncedLocalDate);
	getSyncedLocalDateRef.current = getSyncedLocalDate;
	const nowRef = useRef<() => Date>(now ?? (() => new Date()));
	nowRef.current = now ?? (() => new Date());

	const mountedRef = useRef(true);
	const inFlightRef = useRef(false);
	const pendingRef = useRef(false);
	const missedWhileHiddenRef = useRef(false);
	const hiddenSinceRef = useRef<number | null>(isDocumentHidden() ? nowRef.current().getTime() : null);
	const wasOfflineRef = useRef(false);
	const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const midnightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const lastSyncedDateRef = useRef<string>(formatLocalCalendarDate(nowRef.current()));

	const clearDebounceTimer = useCallback(() => {
		if (debounceTimerRef.current !== null) {
			clearTimeout(debounceTimerRef.current);
			debounceTimerRef.current = null;
		}
	}, []);

	const markSyncedDate = useCallback((ymd?: string | null) => {
		const trimmed = typeof ymd === "string" ? ymd.trim() : "";
		lastSyncedDateRef.current = trimmed || formatLocalCalendarDate(nowRef.current());
	}, []);

	const hasLocalDateRolledOver = useCallback((): boolean => {
		const current = formatLocalCalendarDate(nowRef.current());
		const known = getSyncedLocalDateRef.current?.() ?? lastSyncedDateRef.current;
		return Boolean(known && current !== known);
	}, []);

	const runRefreshNow = useCallback(async (allowWhenHidden: boolean) => {
		if (!mountedRef.current || !enabledRef.current) return;
		clearDebounceTimer();
		if (!allowWhenHidden && isDocumentHidden()) {
			missedWhileHiddenRef.current = true;
			return;
		}
		if (initialLoadInFlightRef?.current || isDeferredRef.current?.() || inFlightRef.current) {
			pendingRef.current = true;
			return;
		}
		inFlightRef.current = true;
		pendingRef.current = false;
		missedWhileHiddenRef.current = false;
		const startedDate = formatLocalCalendarDate(nowRef.current());
		let succeeded = false;
		try {
			const result = await onRefreshRef.current();
			succeeded = result !== false;
		} catch {
			// 背景刷新由调用方静默兜底，此处再次拦截防止未捕获异常破坏订阅通道。
			succeeded = false;
		} finally {
			inFlightRef.current = false;
			// 仅在真正刷新成功且调用方未显式覆写日期时推进已同步本地日期，避免跨日失败后误判已同步。
			if (succeeded && !getSyncedLocalDateRef.current?.()) {
				lastSyncedDateRef.current = startedDate;
			}
			if (mountedRef.current && enabledRef.current && pendingRef.current) {
				pendingRef.current = false;
				if (isDocumentHidden()) {
					missedWhileHiddenRef.current = true;
				} else if (!initialLoadInFlightRef?.current && !isDeferredRef.current?.()) {
					void runRefreshNow(false);
				} else {
					pendingRef.current = true;
				}
			}
		}
	}, [clearDebounceTimer, initialLoadInFlightRef]);

	const scheduleRefresh = useCallback((immediate: boolean, allowWhenHidden = false) => {
		if (!mountedRef.current || !enabledRef.current) return;
		if (!allowWhenHidden && isDocumentHidden()) {
			clearDebounceTimer();
			missedWhileHiddenRef.current = true;
			return;
		}
		if (initialLoadInFlightRef?.current || isDeferredRef.current?.() || inFlightRef.current) {
			clearDebounceTimer();
			pendingRef.current = true;
			return;
		}
		if (immediate || debounceMsRef.current <= 0) {
			void runRefreshNow(allowWhenHidden);
			return;
		}
		clearDebounceTimer();
		debounceTimerRef.current = setTimeout(() => {
			debounceTimerRef.current = null;
			void runRefreshNow(false);
		}, debounceMsRef.current);
	}, [clearDebounceTimer, initialLoadInFlightRef, runRefreshNow]);

	const requestRefresh = useCallback((options?: { immediate?: boolean }) => {
		// 显式本地请求（如页内重练答完）不因无 hub 或测试环境隐藏态被拦掉。
		scheduleRefresh(options?.immediate ?? true, true);
	}, [scheduleRefresh]);

	const notifySettled = useCallback(() => {
		if (!mountedRef.current || !enabledRef.current) return;
		if (initialLoadInFlightRef?.current || isDeferredRef.current?.() || inFlightRef.current) return;
		if (pendingRef.current) {
			pendingRef.current = false;
			if (isDocumentHidden()) {
				missedWhileHiddenRef.current = true;
			} else {
				void runRefreshNow(false);
			}
			return;
		}
		if (!isDocumentHidden() && (missedWhileHiddenRef.current || hasLocalDateRolledOver())) {
			void runRefreshNow(false);
		}
	}, [hasLocalDateRolledOver, initialLoadInFlightRef, runRefreshNow]);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			clearDebounceTimer();
			if (midnightTimerRef.current !== null) {
				clearTimeout(midnightTimerRef.current);
				midnightTimerRef.current = null;
			}
		};
	}, [clearDebounceTimer]);

	// 仅在存在 ServerEventsProvider 注入的 hub 且启用时订阅 SSE 与窗口恢复；
	// 独立测试没有 hub 时不订阅，绝不抛错或另建 EventSource。
	useEffect(() => {
		if (!enabled || !hub) return;

		const offChanged = hub.subscribe("learning-changed", () => {
			scheduleRefresh(false);
		});
		const offResync = hub.onResync(() => {
			// 冷启动首次建立 SSE 时若首屏请求仍在途，跳过这次建连回调，避免首屏重复读取。
			if (initialLoadInFlightRef?.current) return;
			scheduleRefresh(true);
		});

		const scheduleMidnightCheck = () => {
			if (midnightTimerRef.current !== null) {
				clearTimeout(midnightTimerRef.current);
				midnightTimerRef.current = null;
			}
			const delay = msUntilNextLocalMidnight(nowRef.current());
			midnightTimerRef.current = setTimeout(() => {
				midnightTimerRef.current = null;
				if (!mountedRef.current || !enabledRef.current) return;
				if (isDocumentHidden()) {
					missedWhileHiddenRef.current = true;
				} else if (hasLocalDateRolledOver()) {
					scheduleRefresh(true);
				}
				scheduleMidnightCheck();
			}, delay);
			// Node 测试环境下避免长时间午夜定时器挂起进程。
			(midnightTimerRef.current as unknown as { unref?: () => void })?.unref?.();
		};
		scheduleMidnightCheck();

		const handleVisibilityChange = () => {
			if (isDocumentHidden()) {
				hiddenSinceRef.current = nowRef.current().getTime();
				// 若切走瞬间正处于短窗合并等待，保留待补刷标记，恢复可见时补发而非丢弃通知。
				if (debounceTimerRef.current !== null) {
					missedWhileHiddenRef.current = true;
				}
				clearDebounceTimer();
				return;
			}
			const hiddenDuration = hiddenSinceRef.current === null
				? 0
				: Math.max(0, nowRef.current().getTime() - hiddenSinceRef.current);
			hiddenSinceRef.current = null;
			// 仅在隐藏期间挂起过通知、隐藏超时可能被浏览器冻结丢通知、或跨本地日时才补刷。
			if (
				missedWhileHiddenRef.current
				|| hiddenDuration >= HIDDEN_RESYNC_THRESHOLD_MS
				|| hasLocalDateRolledOver()
			) {
				missedWhileHiddenRef.current = false;
				scheduleRefresh(true);
			}
		};

		const handleFocus = () => {
			// 获焦绝不无条件重拉：仅在存在未补刷通知或跨本地自然日时才触发一次安静刷新。
			if (isDocumentHidden()) return;
			if (missedWhileHiddenRef.current || hasLocalDateRolledOver()) {
				missedWhileHiddenRef.current = false;
				scheduleRefresh(true);
			}
		};

		const handlePageShow = (event: Event) => {
			if ((event as PageTransitionEvent).persisted) {
				scheduleRefresh(true);
			}
		};

		const handleOffline = () => {
			wasOfflineRef.current = true;
		};

		const handleOnline = () => {
			if (!wasOfflineRef.current) return;
			wasOfflineRef.current = false;
			scheduleRefresh(true);
		};

		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", handleVisibilityChange);
		}
		if (typeof window !== "undefined") {
			window.addEventListener("focus", handleFocus);
			window.addEventListener("pageshow", handlePageShow);
			window.addEventListener("offline", handleOffline);
			window.addEventListener("online", handleOnline);
		}

		return () => {
			offChanged();
			offResync();
			clearDebounceTimer();
			if (midnightTimerRef.current !== null) {
				clearTimeout(midnightTimerRef.current);
				midnightTimerRef.current = null;
			}
			if (typeof document !== "undefined") {
				document.removeEventListener("visibilitychange", handleVisibilityChange);
			}
			if (typeof window !== "undefined") {
				window.removeEventListener("focus", handleFocus);
				window.removeEventListener("pageshow", handlePageShow);
				window.removeEventListener("offline", handleOffline);
				window.removeEventListener("online", handleOnline);
			}
		};
	}, [clearDebounceTimer, enabled, hasLocalDateRolledOver, hub, initialLoadInFlightRef, scheduleRefresh]);

	return { requestRefresh, notifySettled, markSyncedDate };
}
