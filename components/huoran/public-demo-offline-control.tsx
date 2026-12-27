"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	AlertCircleIcon,
	CheckCircle2Icon,
	HardDriveDownloadIcon,
	Loader2Icon,
	RefreshCwIcon,
	Trash2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
	isDemoOfflineSupported,
	demoOfflineStatus,
	saveDemoOffline,
	clearDemoOffline,
} from "./public-demo-offline";

/**
 * 离线模块的轻量契约。产品默认直接调用同目录 public-demo-offline 的真实实现，
 * 仅测试可注入替身，避免验证 UI 状态机时操作真实缓存。
 */
export interface PublicDemoOfflineApi {
	isSupported(): boolean;
	status(): Promise<boolean>;
	save(): Promise<void>;
	clear(): Promise<void>;
}

const DEFAULT_API: PublicDemoOfflineApi = {
	isSupported: isDemoOfflineSupported,
	status: demoOfflineStatus,
	save: saveDemoOffline,
	clear: clearDemoOffline,
};

type Busy = "save" | "update" | "clear" | null;
type Failure = "save" | "update" | "clear" | null;
type FocusTarget = "save" | "update" | "clear" | "clear-accept" | "clear-cancel" | null;

/**
 * 公开示范课三节示范课的自愿离线保存控制：
 * - 只通过独立离线模块契约保存/更新/清除离线副本，不直接碰缓存、配额、安装弹窗或本机答题进度；
 * - 静态引入契约小模块，保证本机断网重载后仍可读取已保存状态、更新或清除离线副本；
 * - 保存/更新/清除通过同步在途锁避免双击重复请求，状态查询在 StrictMode 重挂时也只发起一次；
 * - 清除采用内联确认并说明不影响本机答题进度，支持 Esc 取消、焦点进入与归还；
 * - 移动端 44px 触控目标，状态通过 aria-live / role=alert 暴露。
 */
export function PublicDemoOfflineControl({
	api = DEFAULT_API,
	className,
}: {
	api?: PublicDemoOfflineApi;
	className?: string;
}) {
	const [supported, setSupported] = useState(false);
	const [ready, setReady] = useState(false);
	const [saved, setSaved] = useState(false);
	const [busy, setBusy] = useState<Busy>(null);
	const [failure, setFailure] = useState<Failure>(null);
	const [confirmOpen, setConfirmOpen] = useState(false);

	const mountedRef = useRef(false);
	const inFlightRef = useRef(false);
	const statusPromiseRef = useRef<Promise<boolean> | null>(null);
	const lastApiRef = useRef(api);
	const pendingFocusRef = useRef<FocusTarget>(null);
	const saveButtonRef = useRef<HTMLButtonElement>(null);
	const updateButtonRef = useRef<HTMLButtonElement>(null);
	const clearButtonRef = useRef<HTMLButtonElement>(null);
	const clearAcceptRef = useRef<HTMLButtonElement>(null);
	const clearCancelRef = useRef<HTMLButtonElement>(null);

	// 挂载时只查询一次离线状态；把 Promise 存进 ref，StrictMode 清理后重挂也复用同一请求。
	useEffect(() => {
		mountedRef.current = true;
		let active = true;
		if (lastApiRef.current !== api) {
			lastApiRef.current = api;
			statusPromiseRef.current = null;
			setReady(false);
			setSaved(false);
			setBusy(null);
			setFailure(null);
			setConfirmOpen(false);
		}

		let supportedNow = false;
		try {
			supportedNow = Boolean(api.isSupported());
		} catch {
			supportedNow = false;
		}
		if (!supportedNow) {
			setSupported(false);
			setReady(true);
			return () => {
				active = false;
				mountedRef.current = false;
			};
		}

		setSupported(true);
		if (!statusPromiseRef.current) {
			statusPromiseRef.current = Promise.resolve().then(() => api.status());
		}
		statusPromiseRef.current
			.then((exists) => {
				if (!active) return;
				setSaved(Boolean(exists));
				setReady(true);
			})
			.catch(() => {
				// 读取状态失败不阻塞用户重新保存，按未保存展示以便手动重试。
				if (!active) return;
				setSaved(false);
				setReady(true);
			});

		return () => {
			active = false;
			mountedRef.current = false;
		};
	}, [api]);

	// 状态提交后处理焦点迁移（确认打开/关闭、保存成功、清除完成），不抢首屏焦点。
	useEffect(() => {
		const target = pendingFocusRef.current;
		if (!target || busy !== null) return;
		pendingFocusRef.current = null;
		const node =
			target === "save"
				? saveButtonRef.current
				: target === "update"
					? updateButtonRef.current
					: target === "clear"
						? clearButtonRef.current
						: target === "clear-accept"
							? clearAcceptRef.current
							: clearCancelRef.current;
		node?.focus();
	}, [saved, busy, failure, confirmOpen, ready, supported]);

	const closeClearConfirm = useCallback(() => {
		if (inFlightRef.current) return;
		setConfirmOpen(false);
		setFailure(null);
		pendingFocusRef.current = "clear";
	}, []);

	// 内联确认不是模态框，但 Esc 只关闭这一层并把焦点还给清除触发器。
	useEffect(() => {
		if (!confirmOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented || inFlightRef.current) return;
			event.preventDefault();
			event.stopPropagation();
			closeClearConfirm();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [confirmOpen, closeClearConfirm]);

	const runSave = useCallback(
		async (mode: "save" | "update") => {
			if (inFlightRef.current) return;
			inFlightRef.current = true;
			setBusy(mode);
			setFailure(null);
			try {
				await api.save();
				if (!mountedRef.current) return;
				setSaved(true);
				pendingFocusRef.current = "update";
			} catch {
				if (!mountedRef.current) return;
				setFailure(mode);
				pendingFocusRef.current = mode === "update" ? "update" : "save";
			} finally {
				inFlightRef.current = false;
				if (mountedRef.current) setBusy(null);
			}
		},
		[api],
	);

	const openClearConfirm = useCallback(() => {
		setFailure(null);
		pendingFocusRef.current = "clear-cancel";
		setConfirmOpen(true);
	}, []);

	const handleConfirmClear = useCallback(async () => {
		if (inFlightRef.current) return;
		inFlightRef.current = true;
		setBusy("clear");
		setFailure(null);
		try {
			await api.clear();
			if (!mountedRef.current) return;
			setSaved(false);
			setConfirmOpen(false);
			pendingFocusRef.current = "save";
		} catch {
			if (!mountedRef.current) return;
			setFailure("clear");
			pendingFocusRef.current = "clear-accept";
		} finally {
			inFlightRef.current = false;
			if (mountedRef.current) setBusy(null);
		}
	}, [api]);

	if (!supported || !ready) return null;

	const state =
		busy === "save"
			? "saving"
			: busy === "update"
				? "updating"
				: busy === "clear"
					? "clearing"
					: failure !== null
						? "error"
						: confirmOpen
							? "confirm-clear"
							: saved
								? "saved"
								: "idle";

	const statusText =
		busy === "save"
			? "保存中…"
			: busy === "update"
				? "更新中…"
				: busy === "clear"
					? "清除中…"
					: saved
						? "已保存"
						: "";
	const statusVisible = saved && !confirmOpen && busy !== "save" && busy !== "clear";

	return (
		<div
			data-testid="public-demo-offline-control"
			data-offline-state={state}
			data-offline-saved={saved ? "true" : "false"}
			role="group"
			aria-label="离线保存示范课"
			aria-busy={busy !== null ? "true" : undefined}
			className={cn(
				"flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-secondary)]",
				className,
			)}
		>
			<span
				role="status"
				aria-live="polite"
				data-testid="public-demo-offline-status"
				className={
					statusVisible
						? "inline-flex items-center gap-1 text-xs font-medium text-[var(--text-secondary)]"
						: "sr-only"
				}
			>
				{statusVisible &&
					(busy === "update" ? (
						<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
					) : (
						<CheckCircle2Icon className="size-3.5 shrink-0 text-[var(--semantic-mastered)]" aria-hidden="true" />
					))}
				<span>{statusText}</span>
			</span>

			{failure && (
				<span
					role="alert"
					data-testid="public-demo-offline-error"
					className="inline-flex items-center gap-1 text-xs font-medium text-[var(--lh-error)]"
				>
					<AlertCircleIcon className="size-3.5 shrink-0" aria-hidden="true" />
					<span>{failure === "save" ? "保存失败" : failure === "update" ? "更新失败" : "清除失败"}</span>
				</span>
			)}

			{saved && confirmOpen ? (
				<div
					role="group"
					aria-label="确认清除离线副本"
					data-testid="public-demo-offline-clear-confirm"
					className="flex min-w-0 max-w-full flex-wrap items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs leading-relaxed text-[var(--text-secondary)]"
				>
					<span className="min-w-0 text-pretty">清除此浏览器的离线副本？不会删除本机答题进度。</span>
					<Button
						ref={clearAcceptRef}
						type="button"
						variant="destructive"
						size="sm"
						data-testid="public-demo-offline-clear-accept"
						disabled={busy === "clear"}
						onClick={() => void handleConfirmClear()}
						className="min-h-11 sm:min-h-8"
					>
						{busy === "clear" && <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />}
						<span>{busy === "clear" ? "清除中…" : failure === "clear" ? "重试清除" : "确认清除"}</span>
					</Button>
					<Button
						ref={clearCancelRef}
						type="button"
						variant="outline"
						size="sm"
						data-testid="public-demo-offline-clear-cancel"
						disabled={busy === "clear"}
						onClick={closeClearConfirm}
						className="min-h-11 sm:min-h-8"
					>
						取消
					</Button>
				</div>
			) : saved ? (
				<>
					<Button
						ref={updateButtonRef}
						type="button"
						variant="outline"
						size="sm"
						data-testid="public-demo-offline-update"
						disabled={busy !== null}
						onClick={() => void runSave("update")}
						title="重新保存三节示范课到离线副本"
						className="min-h-11 sm:min-h-8"
					>
						{busy === "update" ? (
							<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
						) : (
							<RefreshCwIcon className="size-3.5 shrink-0" aria-hidden="true" />
						)}
						<span>{failure === "update" ? "重试更新" : "更新离线副本"}</span>
					</Button>
					<Button
						ref={clearButtonRef}
						type="button"
						variant="ghost"
						size="sm"
						data-testid="public-demo-offline-clear"
						disabled={busy !== null}
						onClick={openClearConfirm}
						title="只清除离线副本，不删除本机答题进度"
						className="min-h-11 text-[var(--text-secondary)] sm:min-h-8"
					>
						<Trash2Icon className="size-3.5 shrink-0" aria-hidden="true" />
						<span>{failure === "clear" ? "重试清除" : "清除离线副本"}</span>
					</Button>
				</>
			) : (
				<Button
					ref={saveButtonRef}
					type="button"
					variant="outline"
					size="sm"
					data-testid="public-demo-offline-save"
					disabled={busy !== null}
					onClick={() => void runSave("save")}
					title="保存三节示范课到此浏览器，断网也能打开"
					className="min-h-11 sm:min-h-8"
				>
					{busy === "save" ? (
						<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
					) : failure === "save" ? (
						<RefreshCwIcon className="size-3.5 shrink-0" aria-hidden="true" />
					) : (
						<HardDriveDownloadIcon className="size-3.5 shrink-0" aria-hidden="true" />
					)}
					<span>{busy === "save" ? "保存中…" : failure === "save" ? "重试保存" : "离线保存"}</span>
				</Button>
			)}
		</div>
	);
}
