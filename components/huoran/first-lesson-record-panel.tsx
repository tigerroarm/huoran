"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRightIcon, DownloadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { downloadFile } from "@/components/artifacts/download";
import {
	FIRST_LESSON_EXPORT_FILENAME,
	FIRST_LESSON_STORAGE_KEY,
	clearFirstLessonRecord,
	firstLessonRecordStatus,
	formatFirstLessonDuration,
	getFirstLessonStorage,
	readFirstLessonStorage,
	recordFirstLessonCompleted,
	recordFirstLessonOpened,
	recordFirstLessonStarted,
	toFirstLessonExport,
	type FirstLessonReadResult,
	type FirstLessonRecord,
} from "./first-lesson-record";

/**
 * 本机首课记录 hook 与折叠展示面板（仅私人模式接入）。
 *
 * 关键约束：
 * - 只在真实可见时写入首次打开/首节开始；仅在三道主练习题提交完成的状态跃迁时记录首次完成；
 * - 所有读写只在客户端 effect / 用户动作中发生，SSR 与首帧水合不碰 localStorage；
 * - 写入前总是重读 storage，只补缺失字段，永不覆盖已写入的首时间（双标签保守合并）；
 * - 清空本机示范记录后本页不再重建计时，直到重新挂载；
 * - 面板只展示耗时与状态；导出 JSON 严格只含契约字段，使用既有 downloadFile 手动下载，无上传。
 */

export type FirstLessonSnapshotStatus =
	| "loading"
	| "unavailable"
	| "corrupt"
	| "clock_rollback"
	| "legacy"
	| "empty"
	| "opened"
	| "started"
	| "completed";

export interface FirstLessonSnapshot {
	status: FirstLessonSnapshotStatus;
	record: FirstLessonRecord | null;
	now: number | null;
}

const INITIAL_SNAPSHOT: FirstLessonSnapshot = {
	status: "loading",
	record: null,
	now: null,
};

function snapshotFromRead(result: FirstLessonReadResult, now: number): FirstLessonSnapshot {
	switch (result.status) {
		case "valid":
			return {
				status: firstLessonRecordStatus(result.record),
				record: result.record,
				now,
			};
		case "invalid":
			return {
				status: result.reason === "clock_rollback" ? "clock_rollback" : "corrupt",
				record: null,
				now,
			};
		case "legacy":
		case "empty":
		case "unavailable":
			return { status: result.status, record: null, now };
	}
}

/**
 * 测试 DOM 可能不实现 visibilityState；只有明确 hidden/prerender 才视为不可见，
 * 真实浏览器隐藏/预渲染标签页因此不会提前记时。
 */
function isDocumentVisible(): boolean {
	if (typeof document === "undefined") return false;
	const visibility = document.visibilityState as string | undefined;
	return visibility !== "hidden" && visibility !== "prerender";
}

/**
 * 私人版首页挂载时记录本浏览器首次打开时间（无任何网络请求、无状态输出）。
 * 隐藏标签页等待 visibilitychange 变为可见后再记录；卸载时移除监听且不再写入。
 */
export function useFirstLessonOpened(): void {
	useEffect(() => {
		if (typeof document === "undefined") return;
		let active = true;
		let recorded = false;

		const tryRecord = (): boolean => {
			if (!active || recorded) return true;
			if (!isDocumentVisible()) return false;
			recorded = true;
			recordFirstLessonOpened(getFirstLessonStorage(), Date.now());
			return true;
		};

		if (tryRecord()) {
			return () => {
				active = false;
			};
		}

		const onVisibility = () => {
			if (!isDocumentVisible()) return;
			if (tryRecord()) {
				document.removeEventListener("visibilitychange", onVisibility);
			}
		};
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			active = false;
			document.removeEventListener("visibilitychange", onVisibility);
		};
	}, []);
}

export interface FirstLessonTrackerOptions {
	enabled: boolean;
	hydrated: boolean;
	submittedCount: number;
	totalQuestions: number;
}

export interface FirstLessonTracker {
	snapshot: FirstLessonSnapshot;
	clear: () => void;
}

export function useFirstLessonTracker({
	enabled,
	hydrated,
	submittedCount,
	totalQuestions,
}: FirstLessonTrackerOptions): FirstLessonTracker {
	const [snapshot, setSnapshot] = useState<FirstLessonSnapshot>(INITIAL_SNAPSHOT);
	const [cleared, setCleared] = useState(false);
	const previousSubmittedRef = useRef<number | null>(null);

	// 开始计时：仅在水合完成后、启用且未清空时运行；隐藏标签页等真实可见后再写 startedAt。
	useEffect(() => {
		if (!enabled || !hydrated || cleared) return;
		let cancelled = false;
		let startedAttempted = false;

		const commit = (now: number, result: FirstLessonReadResult) => {
			if (!cancelled) setSnapshot(snapshotFromRead(result, now));
		};

		const startNow = () => {
			if (cancelled || startedAttempted) return;
			startedAttempted = true;
			const now = Date.now();
			commit(now, recordFirstLessonStarted(getFirstLessonStorage(), now));
		};

		if (isDocumentVisible()) {
			startNow();
		} else {
			// 先只读展示已有记录；首节开始必须等真实可见后才写入。
			const now = Date.now();
			commit(now, readFirstLessonStorage(getFirstLessonStorage(), now));
		}

		const onVisibility = () => {
			if (!isDocumentVisible()) return;
			startNow();
			if (startedAttempted) document.removeEventListener("visibilitychange", onVisibility);
		};
		if (!startedAttempted && typeof document !== "undefined") {
			document.addEventListener("visibilitychange", onVisibility);
		}

		// 双标签保守同步：其他标签改动/清空后只刷新展示，绝不在此处重写首时间。
		const onStorage = (event: StorageEvent) => {
			if (cancelled) return;
			if (event.key !== null && event.key !== FIRST_LESSON_STORAGE_KEY) return;
			const now = Date.now();
			commit(now, readFirstLessonStorage(getFirstLessonStorage(), now));
		};
		if (typeof window !== "undefined") {
			window.addEventListener("storage", onStorage);
		}

		return () => {
			cancelled = true;
			if (typeof document !== "undefined") {
				document.removeEventListener("visibilitychange", onVisibility);
			}
			if (typeof window !== "undefined") {
				window.removeEventListener("storage", onStorage);
			}
		};
	}, [enabled, hydrated, cleared]);

	// 首次完成：只认「提交数从不足 3 题跃迁到 3 题」的实时动作；
	// 刷新/直达摘要恢复出的 3/3、重做或复练都不会触发首次完成补写。
	useEffect(() => {
		if (!enabled || !hydrated || cleared) return;
		if (previousSubmittedRef.current === null) {
			previousSubmittedRef.current = submittedCount;
			return;
		}
		const previous = previousSubmittedRef.current;
		previousSubmittedRef.current = submittedCount;
		if (previous < totalQuestions && submittedCount >= totalQuestions) {
			const now = Date.now();
			const result = recordFirstLessonCompleted(getFirstLessonStorage(), now);
			setSnapshot(snapshotFromRead(result, now));
		}
	}, [enabled, hydrated, cleared, submittedCount, totalQuestions]);

	const clear = useCallback(() => {
		clearFirstLessonRecord(getFirstLessonStorage());
		setCleared(true);
		setSnapshot({ status: "empty", record: null, now: Date.now() });
		previousSubmittedRef.current = null;
	}, []);

	return { snapshot, clear };
}

function formatFirstLessonClock(ms: number): string {
	const date = new Date(ms);
	try {
		return new Intl.DateTimeFormat("zh-CN", {
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hour12: false,
		}).format(date);
	} catch {
		return date.toISOString().replace("T", " ").slice(0, 19);
	}
}

function FirstLessonTimeline({
	snapshot,
	exportPayload,
}: {
	snapshot: FirstLessonSnapshot;
	exportPayload: ReturnType<typeof toFirstLessonExport>;
}) {
	const { status, record, now } = snapshot;

	if (status === "loading") {
		return <p data-testid="first-lesson-status">正在读取本机记录…</p>;
	}
	if (status === "unavailable") {
		return (
			<p data-testid="first-lesson-status">
				本机存储不可用，无法读取或保存首课记录，不导出。
			</p>
		);
	}
	if (status === "corrupt") {
		return (
			<p data-testid="first-lesson-status">
				本机首课记录异常或已被改动，无法核验，不导出。
			</p>
		);
	}
	if (status === "clock_rollback") {
		return (
			<p data-testid="first-lesson-status">
				系统时间发生回退，首课记录无法核验，不导出。
			</p>
		);
	}
	if (status === "legacy") {
		return (
			<p data-testid="first-lesson-status">
				本机已有旧版示范练习记录，无法核验首次体验时间，不导出。
			</p>
		);
	}
	if (status === "empty") {
		return (
			<p data-testid="first-lesson-status">
				尚未开始首课，记录不完整，不导出。
			</p>
		);
	}
	if (!record || now === null) {
		return <p data-testid="first-lesson-status">正在读取本机记录…</p>;
	}

	const startedLabel = record.startedAt !== null
		? <span className="font-mono lh-tabular">{formatFirstLessonClock(record.startedAt)}</span>
		: <span>尚未开始</span>;
	const completedLabel = record.completedAt !== null
		? <span className="font-mono lh-tabular">{formatFirstLessonClock(record.completedAt)}</span>
		: <span>未完成</span>;

	return (
		<div data-testid="first-lesson-status" data-status={status} className="space-y-1.5">
			<div className="space-y-1">
				<p>
					<span className="text-[var(--text-muted)]">首次打开：</span>
					<span className="font-mono lh-tabular">{formatFirstLessonClock(record.openedAt)}</span>
				</p>
				<p>
					<span className="text-[var(--text-muted)]">首节开始：</span>
					{startedLabel}
				</p>
				<p>
					<span className="text-[var(--text-muted)]">首次完成：</span>
					{completedLabel}
				</p>
			</div>
			{record.startedAt === null && (
				<p>首节尚未开始，记录不完整，不导出。</p>
			)}
			{record.startedAt !== null && record.completedAt === null && (
				<p data-testid="first-lesson-duration">
					打开到开始{" "}
					<span className="font-mono lh-tabular">
						{formatFirstLessonDuration(record.startedAt - record.openedAt)}
					</span>
					，已进行{" "}
					<span className="font-mono lh-tabular">
						{formatFirstLessonDuration(now - record.startedAt)}
					</span>
					（尚未提交全部 3 题，未完成；导出时 completedAt 为 null）。
				</p>
			)}
			{record.startedAt !== null && record.completedAt !== null && (
				<p data-testid="first-lesson-duration">
					打开到开始{" "}
					<span className="font-mono lh-tabular">
						{formatFirstLessonDuration(record.startedAt - record.openedAt)}
					</span>
					，首节开始到完成{" "}
					<span className="font-mono lh-tabular">
						{formatFirstLessonDuration(record.completedAt - record.startedAt)}
					</span>
					，合计{" "}
					<span className="font-mono lh-tabular">
						{formatFirstLessonDuration(record.completedAt - record.openedAt)}
					</span>
					。首次体验已完成，不代表知识掌握。
				</p>
			)}
			{exportPayload && (
				<Button
					type="button"
					variant="outline"
					size="sm"
					data-testid="first-lesson-download"
					onClick={() =>
						downloadFile(
							FIRST_LESSON_EXPORT_FILENAME,
							`${JSON.stringify(exportPayload, null, 2)}\n`,
							"application/json",
						)
					}
					className="min-h-11 sm:min-h-8"
				>
					<DownloadIcon className="size-4" aria-hidden="true" />
					<span>下载本机脱敏 JSON</span>
				</Button>
			)}
		</div>
	);
}

/** 摘要下方的折叠次要入口：只展示耗时与未完成状态，不堆卡片。 */
export function FirstLessonRecordPanel({ snapshot }: { snapshot: FirstLessonSnapshot }) {
	const exportPayload = snapshot.record ? toFirstLessonExport(snapshot.record, snapshot.now ?? undefined) : null;
	return (
		<details
			data-testid="first-lesson-record"
			className="group border-t border-[var(--border-hairline)] pt-3 text-xs text-[var(--text-secondary)]"
		>
			<summary
				data-testid="first-lesson-record-toggle"
				className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 py-1 font-medium text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)] sm:min-h-8 [&::-webkit-details-marker]:hidden"
			>
				<ChevronRightIcon
					className="size-3.5 shrink-0 transition-transform duration-150 group-open:rotate-90"
					aria-hidden="true"
				/>
				<span>本机首课记录</span>
			</summary>
			<div
				data-testid="first-lesson-record-body"
				className="mt-1.5 max-w-prose space-y-2 pl-5 leading-relaxed"
			>
				<p className="text-[var(--text-muted)]">
					只记录本浏览器首次体验的时间，不代表知识掌握；仅保存在本机，不会上传。
				</p>
				<FirstLessonTimeline
					snapshot={snapshot}
					exportPayload={exportPayload}
				/>
			</div>
		</details>
	);
}
