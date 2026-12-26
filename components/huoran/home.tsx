"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type ClipboardEvent, type ChangeEvent } from "react";
import {
	ArrowRightIcon,
	CpuIcon,
	ImagePlusIcon,
	Loader2Icon,
	MicIcon,
	SettingsIcon,
	XIcon,
} from "lucide-react";
import { SidebarToggle, useSidebar } from "@/components/sidebar";
import { openCommandPalette } from "@/components/command-palette";
import { HuoranThemeToggle } from "./theme-toggle";
import { SetupDialog } from "@/components/setup-dialog";
import { selectedModelUnavailable, useModelSetup, ZeroKeysPill } from "@/components/setup-cta";
import { SessionStarter } from "@/components/start-session";
import { prettyModel } from "@/components/usage-format";
import {
	HOME_IMAGE_MAX_COUNT,
	readHomeImageFile,
	stashOpeningImages,
	type HomeOpeningImage,
} from "./opening-prompt";
import { cn } from "@/lib/utils";
import { MEMORY_KIND_LABEL, type HomeDashboardData, type RecentCanvasItem } from "@/src/core";

const SUGGESTIONS: Record<"teach" | "practice", string[]> = {
	teach: [
		"为什么导数表示瞬时速度？",
		"注意力机制 QKV 在算什么",
		"讲透拉格朗日中值定理",
	],
	practice: [
		"三道电磁感应判断题",
		"两道函数单调性练习题",
		"三道链式法则自测题",
	],
};

export function HuoranHome({
	initialConfigured,
	dashboard,
	profileName,
}: {
	initialConfigured: boolean;
	dashboard: HomeDashboardData;
	profileName?: string;
}) {
	const router = useRouter();
	const { open: sidebarOpen, overlay: sidebarOverlay } = useSidebar();
	const showCompactThemeToggle = !sidebarOpen || sidebarOverlay;
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const [mode, setMode] = useState<"teach" | "practice">("teach");
	const [topic, setTopic] = useState("");
	const [images, setImages] = useState<HomeOpeningImage[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [micNotice, setMicNotice] = useState<string | null>(null);
	const [micChecking, setMicChecking] = useState(false);
	const [setupOpen, setSetupOpen] = useState(false);
	const starter = useRef(new SessionStarter());
	const fileInputRef = useRef<HTMLInputElement>(null);
	const isEmptyDashboard = dashboard.counts.totalSessions === 0
		&& dashboard.counts.stuckCount === 0
		&& dashboard.counts.handbookCount === 0;

	const strongModel = catalog?.slots.strong?.model;
	const strongModelLabel = useMemo(() => {
		if (!strongModel) return undefined;
		const entry = catalog?.models.find(
			(model) => model.provider === strongModel.provider && model.id === strongModel.id,
		);
		return entry?.name ?? prettyModel(strongModel.id);
	}, [catalog?.models, strongModel]);
	const modelBadgeLabel = useMemo(() => {
		if (zeroKeys) return "未配置密钥";
		if (!configured) return "选择模型";
		return strongModelLabel ?? "主力模型已就绪";
	}, [configured, strongModelLabel, zeroKeys]);

	const subtitleText = useMemo(() => {
		const { totalSessions, stuckCount, handbookCount } = dashboard.counts;
		if (totalSessions === 0 && stuckCount === 0 && handbookCount === 0) {
			return "从下方输入一道题或概念，开始第一次学习";
		}
		return `共 ${totalSessions} 次学习 · ${stuckCount} 个待攻克卡点 · ${handbookCount} 份智能讲义`;
	}, [dashboard.counts]);

	const addImageFiles = async (files: readonly File[]) => {
		const accepted = await Promise.all(files.slice(0, HOME_IMAGE_MAX_COUNT).map(readHomeImageFile));
		const valid = accepted.filter((item): item is HomeOpeningImage => item !== null);
		if (valid.length === 0) return;
		setImages((prev) => [...prev, ...valid].slice(0, HOME_IMAGE_MAX_COUNT));
		setError(null);
	};

	const onFileChange = (event: ChangeEvent<HTMLInputElement>) => {
		const files = event.target.files ? Array.from(event.target.files) : [];
		event.target.value = "";
		if (files.length > 0) void addImageFiles(files);
	};

	const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
		const files = Array.from(event.clipboardData.files ?? []).filter((f) => f.type.startsWith("image/"));
		if (files.length === 0) return;
		event.preventDefault();
		void addImageFiles(files);
	};

	const onMicClick = async () => {
		if (micChecking) return;
		setMicChecking(true);
		setMicNotice(null);
		try {
			const res = await fetch("/api/stt/token?probe=1");
			if (!res.ok) {
				setMicNotice("语音输入需先在设置中配置 Deepgram 密钥。");
			} else {
				const data = (await res.json()) as { available?: boolean };
				if (data.available) {
					// Live dictation lives inside the session composer.
					setMicNotice("语音服务已就绪，开始学习后即可使用语音输入。");
				} else {
					setMicNotice("语音输入需先在设置中配置 Deepgram 密钥。");
				}
			}
		} catch {
			setMicNotice("无法检测语音服务，开始学习后再试。");
		} finally {
			setMicChecking(false);
		}
	};

	const start = async (presetTopic?: string) => {
		const text = (presetTopic ?? topic).trim();
		if ((!text && images.length === 0) || busy) return;
		if (!configured || zeroKeys) {
			setSetupOpen(true);
			return;
		}
		const strong = catalog?.slots.strong?.model;
		if (selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) {
			setSetupOpen(true);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			const title = text || "图片题目讲解";
			const target = await starter.current.start(
				{ title, ...(mode === "practice" ? { kind: "practice" as const } : {}) },
				fetch,
				JSON.stringify(catalog?.slots.strong),
			);
			const match = /^\/chat\/([^/?#]+)/.exec(target);
			if (match?.[1] && images.length > 0 && !stashOpeningImages(match[1], images)) {
				setBusy(false);
				setError("图片没能保存到本次学习中（可能图片过大或存储空间不足）。请移除部分图片后重试，或开始学习后再上传。");
				return;
			}
			router.push(target);
		} catch {
			setBusy(false);
			setError("没有打开成功。再点一次，或检查一下模型连接。");
		}
	};

	return (
		<div className="min-h-dvh overflow-x-hidden bg-[var(--bg-shell)]">
			{/* Minimal top bar — calm hairline separation, zero boxy pills */}
			<header className="border-b border-[var(--border-hairline)] bg-[var(--bg-shell)]">
				<div className="mx-auto flex h-13 w-full max-w-[1160px] items-center justify-between gap-3 px-5 md:px-10">
					<div className="flex min-w-0 items-center gap-3">
						<SidebarToggle />
						<span className="truncate text-[14.5px] font-medium text-[var(--text-primary)]">
							工作台
						</span>
						{profileName && (
							<span className="hidden text-[13px] text-[var(--text-muted)] sm:inline">
								· {profileName}
							</span>
						)}
					</div>
					<div className="flex items-center gap-2">
						<button
							type="button"
							data-testid="home-model-status"
							onClick={() => setSetupOpen(true)}
							className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-full bg-[var(--bg-hover)] px-3 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--border-hairline)] hover:text-[var(--text-primary)]"
						>
							<span
								aria-hidden="true"
								className={cn(
									"size-2 rounded-full",
									configured && !zeroKeys
										? "bg-[var(--semantic-mastered)]"
										: "bg-[var(--semantic-stuck)]",
								)}
							/>
							<span className="lh-tabular max-w-[200px] truncate font-ui text-sm">
								{modelBadgeLabel}
							</span>
						</button>
						{showCompactThemeToggle && (
							<div className="hidden sm:block">
								<HuoranThemeToggle compact />
							</div>
						)}
					</div>
				</div>
			</header>

			<main className="mx-auto w-full max-w-[1060px] px-5 pb-12 pt-7 md:px-10 md:pt-10">
				{/* Editorial Hero */}
				<section className="mx-auto max-w-[740px] text-center">
					<h1
						className="font-ui text-2xl font-semibold text-[var(--text-primary)] text-balance md:text-3xl"
					>
						把不会的地方，讲到豁然开朗
					</h1>
					<p className="lh-tabular mt-3 text-base text-[var(--text-secondary)]">
						{subtitleText}
					</p>
				</section>

				{/* Elevated Claude/Codex AI Composer — no harsh internal wireframe dividers */}
				<section className="mx-auto mt-6 max-w-[740px]">
					<div className="rounded-[18px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] shadow-[var(--shadow-composer)] transition-[border-color,box-shadow] duration-200 focus-within:border-[color-mix(in_srgb,var(--accent-primary)_40%,var(--border-strong))] focus-within:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent-primary)_14%,transparent),var(--shadow-composer)]">
						{/* Mode toggle aligned to the writing edge, with a quiet send-key hint */}
						<div className="flex items-center justify-between gap-3 px-5 pt-3.5 pb-1">
							<div
								role="radiogroup"
								aria-label="学习方式"
								className="inline-flex items-center gap-0.5 rounded-full bg-[var(--bg-hover)] p-1"
							>
								{(["teach", "practice"] as const).map((item) => {
									const active = mode === item;
									return (
										<button
											key={item}
											type="button"
											role="radio"
											aria-checked={active}
											onClick={() => setMode(item)}
											className={cn(
												"cursor-pointer rounded-full px-4 py-1.5 text-[13px] font-medium transition-[color,background-color,box-shadow] duration-150",
												active
													? "bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
													: "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
											)}
										>
											{item === "teach" ? "学新知识" : "刷题巩固"}
										</button>
									);
								})}
							</div>
							<span
								aria-hidden="true"
								className="hidden font-ui text-xs text-[var(--text-muted)] sm:inline"
							>
								Enter 开始 · Shift+Enter 换行
							</span>
						</div>

						{/* Attached image previews */}
						{images.length > 0 && (
							<div className="flex flex-wrap gap-2 px-5 pt-2.5" data-testid="home-composer-images">
								{images.map((image, index) => (
									<div
										key={`${image.mimeType}-${index}`}
										className="group relative size-14 overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)]"
									>
										<img
											src={`data:${image.mimeType};base64,${image.data}`}
											alt={`已添加图片 ${index + 1}`}
											className="size-full object-cover"
										/>
										<button
											type="button"
											aria-label={`移除第 ${index + 1} 张图片`}
											onClick={() => setImages((prev) => prev.filter((_, i) => i !== index))}
											className="absolute right-1 top-1 grid size-5 cursor-pointer place-items-center rounded-full bg-[var(--accent-ink)] text-[var(--bg-canvas)] transition-transform hover:scale-105"
										>
											<XIcon className="size-3" />
										</button>
									</div>
								))}
							</div>
						)}

						{/* Borderless prompt textarea */}
						<textarea
							value={topic}
							onChange={(event) => {
								setTopic(event.target.value);
								if (error) setError(null);
							}}
							onPaste={onPaste}
							onKeyDown={(event) => {
								if (event.key === "Enter" && !event.shiftKey) {
									event.preventDefault();
									void start();
								}
							}}
							rows={3}
							aria-label="输入问题或课件片段"
							data-testid="home-composer-input"
							placeholder={
								mode === "practice"
									? "输入想练的章节或题型，或粘贴一道题目照片…"
									: "输入一道题、粘贴课件片段，或说说哪里卡住了…"
							}
							className="w-full resize-none bg-transparent px-5 py-3 text-[15.5px] leading-[1.68] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
						/>

						{/* Composer bottom toolbar */}
						<div className="flex flex-wrap items-center justify-between gap-2 px-3.5 pb-3 pt-1">
							<div className="flex items-center gap-1">
								<input
									ref={fileInputRef}
									type="file"
									accept="image/png,image/jpeg,image/webp,image/gif"
									multiple
									className="hidden"
									onChange={onFileChange}
								/>
								<button
									type="button"
									onClick={() => fileInputRef.current?.click()}
									aria-label="上传题目图片"
									className="inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-[9px] px-2.5 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
								>
									<ImagePlusIcon className="size-4" />
									<span>上传图片</span>
								</button>
								<button
									type="button"
									onClick={() => void onMicClick()}
									disabled={micChecking}
									aria-label="语音输入"
									className="inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-[9px] px-2.5 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
								>
									<MicIcon className="size-4" />
									<span>{micChecking ? "检测中…" : "语音输入"}</span>
								</button>
							</div>

							<div className="flex items-center gap-2">
								{zeroKeys ? (
									<ZeroKeysPill inline onOpen={() => setSetupOpen(true)} />
								) : !configured ? (
									<button
										type="button"
										data-testid="setup-cta"
										onClick={() => setSetupOpen(true)}
										className="inline-flex h-8.5 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-hover)] px-3 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--border-hairline)] hover:text-[var(--text-primary)]"
									>
										<SettingsIcon className="size-3.5" />
										连接模型
									</button>
								) : (
									<button
										type="button"
										onClick={() => setSetupOpen(true)}
										aria-label="查看或切换当前模型"
										className="hidden h-8.5 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-hover)] px-3 text-[12.5px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--border-hairline)] hover:text-[var(--text-primary)] sm:inline-flex"
									>
										<CpuIcon className="size-3.5 shrink-0" />
										<span className="lh-tabular max-w-[170px] truncate font-ui">
											{strongModelLabel ?? "主力模型"}
										</span>
									</button>
								)}

								<button
									type="button"
									data-testid="home-composer-submit"
									onClick={() => void start()}
									disabled={busy || (!topic.trim() && images.length === 0)}
									className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[10px] bg-[var(--accent-ink)] px-4 text-[13.5px] font-medium text-[var(--bg-canvas)] transition-[opacity,transform,background-color,color] duration-150 enabled:hover:opacity-90 enabled:active:scale-[0.97] disabled:cursor-default disabled:bg-[var(--bg-hover)] disabled:text-[var(--text-muted)] disabled:opacity-100"
								>
									{busy ? (
										<Loader2Icon className="size-4 animate-spin" />
									) : (
										<>
											<span>开始学习</span>
											<ArrowRightIcon className="size-4" />
										</>
									)}
								</button>
							</div>
						</div>
					</div>

					{micNotice && (
						<p role="status" className="mt-2.5 px-1 text-[13px] text-[var(--text-secondary)]">
							{micNotice}
						</p>
					)}
					{error && (
						<p role="alert" className="mt-2.5 px-1 text-[13px] text-[var(--semantic-stuck)]">
							{error}
						</p>
					)}

					{/* Quiet hairline prompt starters — secondary to the composer surface */}
					<div className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
						{SUGGESTIONS[mode].map((suggestion) => (
							<button
								key={suggestion}
								type="button"
								onClick={() => setTopic(suggestion)}
								className="cursor-pointer truncate rounded-lg border border-[var(--border-hairline)] bg-transparent px-3.5 py-2.5 text-left font-ui text-sm text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:bg-[var(--bg-canvas)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]"
								title={suggestion}
							>
								{suggestion}
							</button>
						))}
					</div>

					{isEmptyDashboard && (
						<section
							aria-label="第一次使用"
							data-testid="home-onboarding"
							className="mt-5 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-3.5 text-left"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<p className="font-ui text-sm font-medium text-[var(--text-primary)]">第一次使用，从这里开始</p>
								{(!configured || zeroKeys) && (
									<button
										type="button"
										data-testid="home-onboarding-setup"
										onClick={() => setSetupOpen(true)}
										className="group inline-flex cursor-pointer items-center gap-1 text-xs text-[var(--text-secondary)] underline-offset-4 transition-colors hover:text-[var(--text-primary)] hover:underline"
									>
										连接模型（只需一个密钥）
										<ArrowRightIcon
											aria-hidden="true"
											className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
										/>
									</button>
								)}
							</div>
							<ol className="mt-3 grid grid-cols-1 gap-3 text-xs leading-relaxed text-[var(--text-secondary)] sm:grid-cols-3">
								<li className="flex min-w-0 items-start gap-2">
									<span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-full border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-muted)]">1</span>
									<span>写下问题，或上传题目图片</span>
								</li>
								<li className="flex min-w-0 items-start gap-2">
									<span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-full border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-muted)]">2</span>
									<span>回答检查题，看图、公式和例子</span>
								</li>
								<li className="flex min-w-0 items-start gap-2">
									<span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-full border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-muted)]">3</span>
									<span>卡点、资料、讲义都在本机</span>
								</li>
							</ol>
						</section>
					)}
				</section>

				{/* 3-Column Elevated Quiet Dashboard — fits comfortably above 1280×800 fold */}
				<section
					aria-label="学习概览"
					className="mt-7 grid grid-cols-1 gap-4 lg:grid-cols-3"
				>
					{/* Col 1: 最近学习 */}
					<div className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 shadow-[var(--shadow-card)]">
						<div className="flex items-center justify-between gap-2 pb-3">
							<h2 className="text-base font-semibold text-[var(--text-primary)]">最近学习</h2>
							<button
								type="button"
								onClick={openCommandPalette}
								className="group inline-flex cursor-pointer items-center gap-1 text-[13px] text-[var(--text-muted)] transition-colors duration-150 hover:text-[var(--text-primary)]"
							>
								查看全部 <ArrowRightIcon className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
							</button>
						</div>

						{dashboard.recentCanvases.length === 0 ? (
							<div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-8 text-center">
								<p className="text-[14px] text-[var(--text-secondary)]">还没有学习记录</p>
								<p className="mt-1 text-[12.5px] text-[var(--text-muted)]">在上方输入问题后会自动记录</p>
							</div>
						) : (
							<div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
								{dashboard.recentCanvases.map((canvas) => (
									<Link
										key={canvas.id}
										href={`/chat/${canvas.id}`}
										className="group -mx-2 flex items-center justify-between gap-3 rounded-[10px] px-2 py-2.5 transition-colors duration-150 hover:bg-[var(--bg-hover)]"
									>
										<div className="min-w-0 flex-1">
											<h3 className="truncate text-[14.5px] font-medium leading-[1.4] text-[var(--text-primary)]">
												{canvas.title}
											</h3>
											<p suppressHydrationWarning className="lh-tabular mt-1 truncate font-mono text-[12px] text-[var(--text-muted)]">
												{canvas.kind === "practice" ? "刷题" : "讲解"} · {formatRelative(canvas.updatedAt)} · {canvas.messageCount} 条记录
											</p>
										</div>
										<CanvasMotif canvas={canvas} />
									</Link>
								))}
							</div>
						)}
					</div>

					{/* Col 2: 待攻克卡点 */}
					<div className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 shadow-[var(--shadow-card)]">
						<div className="flex items-center justify-between gap-2 pb-3">
							<h2 className="text-base font-semibold text-[var(--text-primary)]">待攻克卡点</h2>
							<Link
								href="/memory"
								className="group lh-tabular inline-flex items-center gap-1 text-[13px] text-[var(--text-muted)] transition-colors duration-150 hover:text-[var(--text-primary)]"
							>
								去记忆库 ({dashboard.counts.stuckCount}) <ArrowRightIcon className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
							</Link>
						</div>

						{dashboard.stuckPoints.length === 0 ? (
							<div className="flex flex-1 flex-col items-center justify-center rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-8 text-center">
								<p className="text-[14px] text-[var(--text-secondary)]">暂无已记录的卡点</p>
								<p className="mt-1 text-[12.5px] text-[var(--text-muted)]">对话中的易错点与薄弱点会沉淀到这里</p>
							</div>
						) : (
							<div className="divide-y divide-[var(--border-hairline)] border-t border-[var(--border-hairline)]">
								{dashboard.stuckPoints.map((item) => {
									const pct = Math.round(item.confidence * 100);
									return (
										<Link
											key={item.id}
											href="/memory"
											className="-mx-2 block rounded-[10px] px-2 py-2.5 transition-colors duration-150 hover:bg-[var(--bg-hover)]"
										>
											<div className="flex items-baseline justify-between gap-2">
												<span className="truncate text-[14px] font-medium text-[var(--text-primary)]">
													{item.title}
												</span>
												<span className="lh-tabular shrink-0 whitespace-nowrap text-[12px] text-[var(--semantic-stuck)]">
													记录置信度 <span className="font-mono">{pct}%</span>
												</span>
											</div>
											<div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
												<div
													className="h-full rounded-full bg-[var(--semantic-stuck)] transition-[width] duration-300"
													style={{ width: `${Math.max(4, pct)}%` }}
												/>
											</div>
											<p suppressHydrationWarning className="lh-tabular mt-1.5 font-mono text-[12px] text-[var(--text-muted)]">
												{MEMORY_KIND_LABEL[item.kind]} · {formatRelative(item.updatedAt)}
											</p>
										</Link>
									);
								})}
							</div>
						)}
					</div>

					{/* Col 3: 本周学习节奏 (Strictly derived from real timestamps) */}
					<div className="flex flex-col rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 shadow-[var(--shadow-card)]">
						<div className="flex items-center justify-between gap-2 pb-3">
							<h2 className="text-base font-semibold text-[var(--text-primary)]">本周学习节奏</h2>
							<span className="text-[12.5px] text-[var(--text-muted)]">
								{dashboard.rhythm.windowLabel}
							</span>
						</div>

						<div className="flex flex-1 flex-col justify-between border-t border-[var(--border-hairline)] pt-3">
							<RhythmChart days={dashboard.rhythm.days} />

							<div className="mt-3 grid grid-cols-3 gap-2 border-t border-[var(--border-hairline)] pt-3">
								<div>
									<p className="lh-tabular font-mono text-[22px] font-semibold leading-none text-[var(--text-primary)]">
										{dashboard.counts.totalSessions}
									</p>
									<p className="mt-1.5 text-[12.5px] text-[var(--text-muted)]">学习次数</p>
								</div>
								<div>
									<p className="lh-tabular font-mono text-[22px] font-semibold leading-none text-[var(--text-primary)]">
										{dashboard.counts.strengthCount}
									</p>
									<p className="mt-1.5 text-[12.5px] text-[var(--text-muted)]">已记录强项</p>
								</div>
								<div>
									<p className="lh-tabular font-mono text-[22px] font-semibold leading-none text-[var(--text-primary)]">
										{dashboard.counts.activeDaysCount}
									</p>
									<p className="mt-1.5 text-[12.5px] text-[var(--text-muted)]">活跃天数</p>
								</div>
							</div>

							<p data-testid="home-rhythm-summary" className="lh-tabular mt-2.5 font-ui text-xs text-[var(--text-muted)]">
								{dashboard.rhythm.totalEvents > 0
									? `窗口内 ${dashboard.rhythm.totalEvents} 次真实记录 · ${dashboard.counts.handbookCount} 份讲义`
									: "窗口内暂无新增记录"}
							</p>
						</div>
					</div>
				</section>
			</main>

			<SetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} onDone={() => setSetupOpen(false)} />
		</div>
	);
}

/** Tasteful inline SVG preview motif driven strictly by real chat metadata. */
function CanvasMotif({ canvas }: { canvas: RecentCanvasItem }) {
	const boxClass =
		"flex h-11 w-[68px] shrink-0 items-center justify-center rounded-[10px] bg-[var(--bg-elevated)]";
	if (canvas.hasStudyUi) {
		return (
			<div className={boxClass} aria-hidden="true">
				<svg viewBox="0 0 64 40" className="h-8.5 w-13" fill="none">
					<line x1="6" y1="34" x2="58" y2="34" stroke="var(--border-strong)" strokeWidth="1" />
					<line x1="10" y1="6" x2="10" y2="36" stroke="var(--border-strong)" strokeWidth="1" />
					<path
						d="M12 31 C 22 29, 34 20, 52 8"
						stroke="var(--text-secondary)"
						strokeWidth="1.4"
						strokeLinecap="round"
					/>
					<line
						x1="22"
						y1="30"
						x2="48"
						y2="11"
						stroke="var(--accent-primary)"
						strokeWidth="1.2"
						strokeDasharray="2 2"
					/>
					<circle cx="35" cy="20.5" r="2.2" fill="var(--accent-primary)" />
				</svg>
			</div>
		);
	}
	if (canvas.kind === "practice") {
		return (
			<div className={boxClass} aria-hidden="true">
				<svg viewBox="0 0 64 40" className="h-8.5 w-13" fill="none">
					<rect x="8" y="9" width="22" height="4" rx="2" fill="var(--border-strong)" />
					<rect x="8" y="18" width="44" height="4" rx="2" fill="var(--semantic-stuck)" opacity="0.7" />
					<rect x="8" y="27" width="34" height="4" rx="2" fill="var(--semantic-mastered)" opacity="0.75" />
				</svg>
			</div>
		);
	}
	return (
		<div className={boxClass} aria-hidden="true">
			<svg viewBox="0 0 64 40" className="h-8.5 w-13" fill="none">
				<line x1="10" y1="11" x2="40" y2="11" stroke="var(--text-secondary)" strokeWidth="1.6" strokeLinecap="round" />
				<line x1="10" y1="19" x2="54" y2="19" stroke="var(--border-strong)" strokeWidth="1.4" strokeLinecap="round" />
				<line x1="10" y1="27" x2="46" y2="27" stroke="var(--border-strong)" strokeWidth="1.4" strokeLinecap="round" />
			</svg>
		</div>
	);
}

/** Custom inline SVG rhythm sparkline + restrained bars (no chart library bloat). */
function RhythmChart({ days }: { days: HomeDashboardData["rhythm"]["days"] }) {
	const max = Math.max(1, ...days.map((d) => d.count));
	const width = 280;
	const height = 78;
	const padX = 20;
	const padTop = 10;
	const padBottom = 22;
	const plotW = width - padX * 2;
	const plotH = height - padTop - padBottom;
	const step = days.length > 1 ? plotW / (days.length - 1) : plotW;
	const baselineY = padTop + plotH;

	const points = days.map((day, idx) => {
		const x = padX + idx * step;
		const y = padTop + plotH - (day.count / max) * plotH;
		return { x, y, day };
	});

	const linePath = points
		.map((pt, i) => `${i === 0 ? "M" : "L"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
		.join(" ");
	const areaPath = `${linePath} L ${(padX + plotW).toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${padX.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;

	return (
		<svg
			viewBox={`0 0 ${width} ${height}`}
			className="h-[88px] w-full overflow-visible"
			role="img"
			aria-label="学习活动分布图"
		>
			<line
				x1={padX}
				y1={padTop + plotH}
				x2={padX + plotW}
				y2={padTop + plotH}
				stroke="var(--border-hairline)"
				strokeWidth="1"
			/>
			<line
				x1={padX}
				y1={padTop + plotH / 2}
				x2={padX + plotW}
				y2={padTop + plotH / 2}
				stroke="var(--border-hairline)"
				strokeWidth="1"
				strokeDasharray="2 4"
			/>
			<path d={areaPath} fill="var(--accent-primary)" opacity="0.08" />
			{points.map((pt) =>
				pt.day.count > 0 ? (
					<rect
						key={pt.day.dateKey}
						x={pt.x - 4.5}
						y={pt.y}
						width="9"
						height={Math.max(2, baselineY - pt.y)}
						rx="2.5"
						fill="var(--accent-primary)"
						opacity="0.22"
					/>
				) : null,
			)}
			<path
				d={linePath}
				fill="none"
				stroke="var(--accent-primary)"
				strokeWidth="1.85"
				strokeLinecap="round"
				strokeLinejoin="round"
			/>
			{points.map((pt, idx) => (
				<g key={`pt-${pt.day.dateKey}`}>
					{pt.day.count > 0 && (
						<circle cx={pt.x} cy={pt.y} r="3" fill="var(--bg-canvas)" stroke="var(--accent-primary)" strokeWidth="1.75" />
					)}
					<text
						x={pt.x}
						y={height - 4}
						textAnchor="middle"
						className={cn(
							"font-mono text-xs",
							idx === days.length - 1
								? "fill-[var(--text-secondary)] font-medium"
								: "fill-[var(--text-muted)]",
						)}
					>
						{pt.day.label}
					</text>
				</g>
			))}
		</svg>
	);
}

function formatRelative(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	const diff = Date.now() - date.getTime();
	if (diff < 60_000) return "刚刚";
	const min = Math.floor(diff / 60_000);
	if (min < 60) return `${min} 分钟前`;
	const hour = Math.floor(min / 60);
	if (hour < 24) return `${hour} 小时前`;
	const day = Math.floor(hour / 24);
	if (day < 7) return `${day} 天前`;
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
