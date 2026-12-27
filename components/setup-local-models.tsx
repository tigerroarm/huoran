"use client";

import { useEffect, useRef, useState } from "react";
import { CheckIcon, Loader2Icon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { parseLocalModelsResponse, type LocalModelService } from "@/components/setup-helpers";

interface LocalModelChoice {
	serviceName: string;
	baseUrl: string;
	modelId: string;
}

/** 「本机模型」手动检测与连接面板：
 *  - 严格禁止挂载时自动探测，仅在用户主动点击检测后请求 GET /api/huoran/local-models；
 *  - 仅展示接口真实返回的服务与模型，不构造假结果；
 *  - 选定模型后通过既有 /api/custom-provider（先 GET 取 ETag，再 keyless POST）连接，
 *    任何检测或连接失败均保留当前状态并支持重试或改用自定义接口。 */
export function LocalModelsPanel({
	onConnected,
	onBack,
	onFallbackCustom,
}: {
	onConnected: (modelId: string) => void;
	onBack: () => void;
	onFallbackCustom: () => void;
}) {
	const [phase, setPhase] = useState<"idle" | "detecting" | "done" | "error">("idle");
	const [services, setServices] = useState<LocalModelService[]>([]);
	const [selected, setSelected] = useState<LocalModelChoice | null>(null);
	const [connecting, setConnecting] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const activeAbort = useRef<AbortController | null>(null);

	useEffect(() => () => { activeAbort.current?.abort(); }, []);

	async function detect() {
		if (phase === "detecting" || connecting) return;
		activeAbort.current?.abort();
		const controller = new AbortController();
		activeAbort.current = controller;
		setPhase("detecting");
		setError(null);
		const res = await fetch("/api/huoran/local-models", {
			method: "GET",
			signal: controller.signal,
		}).catch(() => null);
		if (controller.signal.aborted) return;
		if (!res || !res.ok) {
			const body = (await res?.json().catch(() => ({}))) as { error?: string } | undefined;
			setPhase("error");
			setError(
				res
					? (body?.error ?? `本机模型检测失败（${res.status}），请确认本机服务已启动后重试。`)
					: "无法检测本机模型服务，请确认应用与本地服务正常运行后重试。",
			);
			return;
		}
		const payload = await res.json().catch(() => null);
		if (controller.signal.aborted) return;
		const parsed = parseLocalModelsResponse(payload);
		if (!parsed) {
			setPhase("error");
			setError("本机模型检测返回格式异常，请重试或改用自定义接口。");
			return;
		}
		setServices(parsed);
		setSelected((prev) =>
			prev && parsed.some((service) => service.baseUrl === prev.baseUrl && service.models.includes(prev.modelId))
				? prev
				: null,
		);
		setPhase("done");
	}

	async function connectSelected() {
		if (!selected || connecting || phase === "detecting") return;
		activeAbort.current?.abort();
		const controller = new AbortController();
		activeAbort.current = controller;
		setConnecting(true);
		setError(null);

		// 先读取既有 /api/custom-provider 的 ETag，遵守服务端乐观锁契约。
		const statusRes = await fetch("/api/custom-provider", {
			method: "GET",
			signal: controller.signal,
		}).catch(() => null);
		if (controller.signal.aborted) return;
		if (!statusRes || !statusRes.ok) {
			setConnecting(false);
			setError(statusRes ? `读取自定义接口状态失败（${statusRes.status}），请重试。` : "无法读取自定义接口状态，请重试。");
			return;
		}
		const etag = statusRes.headers.get("etag") ?? "";
		const connectRes = await fetch("/api/custom-provider", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				...(etag ? { "if-match": etag } : {}),
			},
			body: JSON.stringify({
				baseUrl: selected.baseUrl,
				authMode: "keyless",
				reuseKey: false,
				manualModels: selected.modelId,
			}),
			signal: controller.signal,
		}).catch(() => null);
		if (controller.signal.aborted) return;
		if (!connectRes || !connectRes.ok) {
			const body = (await connectRes?.json().catch(() => ({}))) as { error?: string } | undefined;
			setConnecting(false);
			setError(
				connectRes
					? (body?.error ?? `连接本机模型失败（${connectRes.status}），请重试。`)
					: "连接本机模型失败，请检查本机服务是否仍在运行后重试。",
			);
			return;
		}
		setConnecting(false);
		onConnected(selected.modelId);
	}

	const busy = phase === "detecting" || connecting;

	return (
		<div data-testid="setup-local-models-panel" className="flex flex-col gap-4 rounded-xl border border-border bg-background p-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="min-w-0">
					<p className="font-ui text-sm font-medium text-foreground">手动检测本机模型</p>
					<p className="mt-1 text-xs leading-relaxed text-muted-foreground">
						点击后检测本机已运行的 Ollama、LM Studio 等兼容服务，选中模型后将通过自定义接口接入。
					</p>
				</div>
				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant={phase === "done" && services.length > 0 ? "outline" : "default"}
						onClick={() => void detect()}
						disabled={busy}
						data-testid="setup-local-models-detect"
						className="min-h-11 sm:min-h-9"
					>
						{phase === "detecting" ? (
							<Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
						) : (
							<RefreshCwIcon aria-hidden="true" className="size-4" />
						)}
						<span>{phase === "detecting" ? "检测中…" : phase === "idle" ? "检测本机模型" : "重新检测"}</span>
					</Button>
					<Button
						type="button"
						variant="ghost"
						onClick={onFallbackCustom}
						disabled={busy}
						data-testid="setup-local-models-fallback-custom"
						className="min-h-11 sm:min-h-9"
					>
						改用自定义接口
					</Button>
				</div>
			</div>

			{phase === "idle" && (
				<p role="status" data-testid="setup-local-models-idle" className="text-xs leading-relaxed text-muted-foreground">
					尚未执行检测。不会自动扫描本机端口，点击上方按钮即可开始。
				</p>
			)}

			{phase === "detecting" && (
				<p role="status" data-testid="setup-local-models-loading" className="text-xs text-muted-foreground">
					正在检测本机运行中的模型服务…
				</p>
			)}

			{phase === "done" && services.length === 0 && (
				<p role="status" data-testid="setup-local-models-empty" className="rounded-lg border border-border bg-card p-3 text-xs leading-relaxed text-muted-foreground">
					未检测到正在运行的本机模型服务。请先启动本地服务后点击「重新检测」，或改用自定义接口手动填写地址。
				</p>
			)}

			{services.length > 0 && (
				<div className="flex flex-col gap-3" data-testid="setup-local-models-list">
					{services.map((service, serviceIdx) => (
						<section
							key={`${service.name}-${service.baseUrl}`}
							data-testid={`setup-local-service-${serviceIdx}`}
							className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
						>
							<div className="flex flex-wrap items-baseline justify-between gap-2">
								<span className="font-ui text-sm font-medium text-foreground">{service.name}</span>
								<span className="max-w-full truncate font-mono text-xs text-muted-foreground">{service.baseUrl}</span>
							</div>
							{service.models.length === 0 ? (
								<p className="text-xs text-muted-foreground">该服务暂未返回可用模型，请加载模型后重新检测。</p>
							) : (
								<div role="radiogroup" aria-label={`${service.name} 可用模型`} className="flex flex-col gap-1.5">
									{service.models.map((modelId, modelIdx) => {
										const isSelected = selected?.baseUrl === service.baseUrl && selected.modelId === modelId;
										return (
											<button
												key={`${service.baseUrl}:${modelId}`}
												type="button"
												role="radio"
												aria-checked={isSelected}
												disabled={connecting}
												data-testid={`setup-local-model-${serviceIdx}-${modelIdx}`}
												data-local-model={modelId}
												onClick={() => {
													setError(null);
													setSelected({ serviceName: service.name, baseUrl: service.baseUrl, modelId });
												}}
												className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
													isSelected
														? "border-ring bg-accent/40 text-foreground"
														: "border-border bg-background text-foreground hover:border-muted-foreground/50 hover:bg-accent/25"
												}`}
											>
												<span className="min-w-0 flex-1 truncate font-mono text-sm">{modelId}</span>
												{isSelected ? (
													<CheckIcon aria-hidden="true" className="size-4 shrink-0 text-foreground" />
												) : (
													<span aria-hidden="true" className="text-xs text-muted-foreground">选择</span>
												)}
											</button>
										);
									})}
								</div>
							)}
						</section>
					))}
				</div>
			)}

			{error && (
				<p role="alert" data-testid="setup-local-models-error" className="text-xs text-error">
					{error}
				</p>
			)}

			<div className="flex items-center justify-between gap-3 pt-1">
				<Button type="button" variant="ghost" onClick={onBack} disabled={connecting} className="min-h-11 sm:min-h-9">
					返回选择
				</Button>
				<Button
					type="button"
					data-testid="setup-local-models-connect"
					disabled={!selected || busy}
					onClick={() => void connectSelected()}
					className="min-h-11 sm:min-h-9"
				>
					{connecting ? "连接中…" : "连接所选模型"}
				</Button>
			</div>
		</div>
	);
}
