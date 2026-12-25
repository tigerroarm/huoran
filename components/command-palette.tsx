"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Command } from "cmdk";
import {
	BookOpenIcon,
	BrainIcon,
	ClipboardCheckIcon,
	FileTextIcon,
	HomeIcon,
	MoonIcon,
	NetworkIcon,
	PenLineIcon,
	SearchIcon,
	SettingsIcon,
	SlidersHorizontalIcon,
	SparklesIcon,
	SunIcon,
} from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { useAppearance } from "@/components/settings/appearance";
import { useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { formatBinding, kbdEventForAction, MEMORY_KIND_LABEL, type ChatListItem, type HandbookSummary, type LearnerMemory } from "@/src/core";

export const OPEN_COMMAND_PALETTE_EVENT = "lh:open-command-palette";

export function openCommandPalette(): void {
	window.dispatchEvent(new CustomEvent(OPEN_COMMAND_PALETTE_EVENT));
}

const LIGHT_THEME_ID = "ivory";
const DARK_THEME_ID = "default";

interface PaletteData {
	chats: ChatListItem[];
	handbooks: HandbookSummary[];
	memory: LearnerMemory | null;
}

function relativeShort(iso: string): string {
	const ms = Date.now() - new Date(iso).getTime();
	if (Number.isNaN(ms) || ms < 60_000) return "刚刚";
	const min = Math.floor(ms / 60_000);
	if (min < 60) return `${min}m`;
	const h = Math.floor(min / 60);
	if (h < 24) return `${h}h`;
	const d = Math.floor(h / 24);
	if (d < 7) return `${d}d`;
	const date = new Date(iso);
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function CommandPalette() {
	const router = useRouter();
	const { delta, resolvedMode, onAppearanceChange } = useAppearance();
	const { open: openSettings } = useSettingsDialog();
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [loading, setLoading] = useState(false);
	const [data, setData] = useState<PaletteData>({ chats: [], handbooks: [], memory: null });

	const loadData = useCallback(async () => {
		setLoading(true);
		try {
			const [chatsRes, handbooksRes, memoryRes] = await Promise.allSettled([
				fetch("/api/chats", { cache: "no-store" }),
				fetch("/api/huoran/handbooks", { cache: "no-store" }),
				fetch("/api/huoran/memory", { cache: "no-store" }),
			]);
			const chats =
				chatsRes.status === "fulfilled" && chatsRes.value.ok
					? ((await chatsRes.value.json()) as { chats?: ChatListItem[] }).chats ?? []
					: [];
			const handbooks =
				handbooksRes.status === "fulfilled" && handbooksRes.value.ok
					? ((await handbooksRes.value.json()) as { handbooks?: HandbookSummary[] }).handbooks ?? []
					: [];
			const memory =
				memoryRes.status === "fulfilled" && memoryRes.value.ok
					? ((await memoryRes.value.json()) as { memory?: LearnerMemory }).memory ?? null
					: null;
			setData({ chats, handbooks, memory });
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		const toggleFromKbd = () => {
			setOpen((prev) => {
				const next = !prev;
				if (next) {
					setQuery("");
					void loadData();
				}
				return next;
			});
		};
		const openExplicit = () => {
			setQuery("");
			setOpen(true);
			void loadData();
		};
		const kbdEvent = kbdEventForAction("open-command-palette");
		window.addEventListener(kbdEvent, toggleFromKbd);
		window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, openExplicit);
		return () => {
			window.removeEventListener(kbdEvent, toggleFromKbd);
			window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, openExplicit);
		};
	}, [loadData]);

	const close = useCallback(() => {
		setOpen(false);
		setQuery("");
	}, []);

	const run = useCallback(
		(fn: () => void) => {
			close();
			fn();
		},
		[close],
	);

	const toggleTheme = useCallback(async () => {
		const target = resolvedMode === "dark" ? "light" : "dark";
		const previous = delta;
		const nextDelta = { ...(delta ?? {}), theme: target === "light" ? LIGHT_THEME_ID : DARK_THEME_ID };
		onAppearanceChange(nextDelta);
		try {
			const res = await fetch("/api/settings/appearance", {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(nextDelta),
			});
			if (!res.ok) onAppearanceChange(previous);
		} catch {
			onAppearanceChange(previous);
		}
	}, [delta, onAppearanceChange, resolvedMode]);

	const openModelSelector = useCallback(() => {
		const hasPicker = typeof document !== "undefined" && document.querySelector('[data-testid="stats-model"]') !== null;
		if (hasPicker) {
			// Defer one tick so the closing palette releases interaction focus first.
			setTimeout(() => {
				window.dispatchEvent(new CustomEvent(kbdEventForAction("open-model-picker")));
			}, 40);
		} else {
			openSettings("models");
		}
	}, [openSettings]);

	const stuckEntries = (data.memory?.entries ?? [])
		.filter((e) => e.kind === "misconception" || e.kind === "weakness")
		.sort((a, b) => b.confidence - a.confidence || b.updatedAt.localeCompare(a.updatedAt));
	const otherMemoryEntries = (data.memory?.entries ?? []).filter(
		(e) => e.kind !== "misconception" && e.kind !== "weakness",
	);

	// Limit only the default suggestions. During search, cmdk must see the full collection.
	const searching = query.trim().length > 0;
	const memoryEntries = [...stuckEntries, ...otherMemoryEntries];

	return (
		<HostDialog
			open={open}
			onClose={() => {
				close();
				return "closed";
			}}
			aria-label="全局搜索与命令面板"
			backdropProps={{
				"data-testid": "command-palette-backdrop",
				className: "fixed inset-0 z-50 flex items-start justify-center bg-black/25 px-4 pt-[12vh] dark:bg-black/50",
			}}
			frame={
				<div
					data-testid="command-palette"
					className="w-full max-w-[580px] overflow-hidden rounded-[12px] border border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-[var(--shadow-capsule)]"
					onClick={(e) => e.stopPropagation()}
				/>
			}
		>
			<Command label="全局搜索与命令面板" loop className="flex max-h-[68vh] flex-col">
				<div className="flex items-center gap-2.5 border-b border-[var(--border-hairline)] px-4 py-3">
					<SearchIcon className="size-4 shrink-0 text-[var(--text-muted)]" />
					<Command.Input
						value={query}
						onValueChange={setQuery}
						placeholder="搜索画布、讲义、卡点，或输入命令…"
						data-testid="command-palette-input"
						className="w-full bg-transparent text-[14px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
					/>
					<kbd className="lh-tabular shrink-0 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
						ESC
					</kbd>
				</div>

				<Command.List className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
					<Command.Empty className="px-3 py-8 text-center text-[13px] text-[var(--text-muted)]">
						{loading ? "正在检索学习空间…" : "没有找到匹配的画布、讲义或命令。"}
					</Command.Empty>

					<Command.Group
						heading="快捷操作"
						className="[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
					>
						<PaletteItem
							value="新建讲解画布 学新知识 new teach"
							onSelect={() => run(() => router.push("/chat/new"))}
							icon={<SparklesIcon className="size-4" />}
							label="新建讲解画布"
							shortcut={formatBinding("mod+n")}
						/>
						<PaletteItem
							value="开始刷题巩固 练习 practice quiz"
							onSelect={() => run(() => router.push("/chat/new?mode=practice"))}
							icon={<ClipboardCheckIcon className="size-4" />}
							label="开始刷题巩固"
						/>
						<PaletteItem
							value="切换浅色深色主题 外观 theme light dark"
							onSelect={() => run(() => void toggleTheme())}
							icon={resolvedMode === "dark" ? <SunIcon className="size-4" /> : <MoonIcon className="size-4" />}
							label={resolvedMode === "dark" ? "切换至浅色模式（暖白哑光）" : "切换至深色模式（黑曜石哑光）"}
						/>
						<PaletteItem
							value="切换模型 选择模型 model picker"
							onSelect={() => run(openModelSelector)}
							icon={<SlidersHorizontalIcon className="size-4" />}
							label="切换模型"
							shortcut={formatBinding("mod+shift+m")}
						/>
						<PaletteItem
							value="打开设置 settings preferences keys"
							onSelect={() => run(() => openSettings())}
							icon={<SettingsIcon className="size-4" />}
							label="打开设置"
							shortcut={formatBinding("mod+,")}
						/>
					</Command.Group>

					<Command.Group
						heading="页面导航"
						className="mt-1 border-t border-[var(--border-hairline)] pt-1 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
					>
						<PaletteItem
							value="工作台 首页 home dashboard"
							onSelect={() => run(() => router.push("/"))}
							icon={<HomeIcon className="size-4" />}
							label="前往工作台"
						/>
						<PaletteItem
							value="知识地图 图谱 atlas graph"
							onSelect={() => run(() => router.push("/atlas"))}
							icon={<NetworkIcon className="size-4" />}
							label="前往知识地图"
							shortcut={formatBinding("mod+g")}
						/>
						<PaletteItem
							value="智能讲义 讲义 handbook"
							onSelect={() => run(() => router.push("/handbooks"))}
							icon={<FileTextIcon className="size-4" />}
							label="前往智能讲义"
						/>
						<PaletteItem
							value="学习记忆 卡点 memory"
							onSelect={() => run(() => router.push("/memory"))}
							icon={<BrainIcon className="size-4" />}
							label="前往学习记忆"
						/>
					</Command.Group>

					{data.chats.length > 0 && (
						<Command.Group
							heading="学习画布"
							className="mt-1 border-t border-[var(--border-hairline)] pt-1 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
						>
							{(searching ? data.chats : data.chats.slice(0, 12)).map((chat) => (
								<PaletteItem
									key={chat.id}
									value={`画布 ${chat.title} ${chat.kind ?? "teach"}`}
									onSelect={() => run(() => router.push(`/chat/${chat.id}`))}
									icon={chat.kind === "practice" ? <PenLineIcon className="size-4" /> : <BookOpenIcon className="size-4" />}
									label={chat.title}
									meta={`${chat.kind === "practice" ? "刷题" : "讲解"} · ${relativeShort(chat.updatedAt)}`}
								/>
							))}
						</Command.Group>
					)}

					{data.handbooks.length > 0 && (
						<Command.Group
							heading="智能讲义"
							className="mt-1 border-t border-[var(--border-hairline)] pt-1 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
						>
							{(searching ? data.handbooks : data.handbooks.slice(0, 8)).map((hb) => (
								<PaletteItem
									key={hb.id}
									value={`讲义 ${hb.title} ${hb.topic}`}
									onSelect={() => run(() => router.push(`/handbooks/${hb.id}`))}
									icon={<FileTextIcon className="size-4" />}
									label={hb.title}
									meta={`${hb.chapterCount}/${hb.totalChapters} 章`}
								/>
							))}
						</Command.Group>
					)}

					{(stuckEntries.length > 0 || otherMemoryEntries.length > 0) && (
						<Command.Group
							heading="卡点与学习记忆"
							className="mt-1 border-t border-[var(--border-hairline)] pt-1 [&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:tracking-[0.06em] [&_[cmdk-group-heading]]:text-[var(--text-muted)]"
						>
							{(searching ? memoryEntries : memoryEntries.slice(0, 8)).map((entry) => {
								const isStuck = entry.kind === "misconception" || entry.kind === "weakness";
								return (
									<PaletteItem
										key={entry.id}
										value={`记忆 ${entry.title} ${entry.detail} ${MEMORY_KIND_LABEL[entry.kind]}`}
										onSelect={() => run(() => router.push("/memory"))}
										icon={
											<span
												className="size-2 rounded-full"
												style={{
													background: isStuck
														? "var(--semantic-stuck)"
														: entry.kind === "strength"
															? "var(--semantic-mastered)"
															: "var(--text-muted)",
												}}
											/>
										}
										label={entry.title}
										meta={`${MEMORY_KIND_LABEL[entry.kind]} · ${Math.round(entry.confidence * 100)}%`}
									/>
								);
							})}
						</Command.Group>
					)}
				</Command.List>

				<div className="flex items-center justify-between border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-4 py-2 text-[11px] text-[var(--text-muted)]">
					<span>↑↓ 移动 · Enter 打开 · Esc 关闭</span>
					<span className="lh-tabular font-mono">{loading ? "同步中…" : `${data.chats.length} 画布 · ${stuckEntries.length} 卡点`}</span>
				</div>
			</Command>
		</HostDialog>
	);
}

function PaletteItem({
	value,
	onSelect,
	icon,
	label,
	meta,
	shortcut,
}: {
	value: string;
	onSelect: () => void;
	icon: React.ReactNode;
	label: string;
	meta?: string;
	shortcut?: string;
}) {
	return (
		<Command.Item
			value={value}
			onSelect={onSelect}
			className="flex cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-[13px] text-[var(--text-secondary)] transition-colors aria-selected:bg-[var(--bg-hover)] aria-selected:text-[var(--text-primary)]"
		>
			<span className="flex size-5 shrink-0 items-center justify-center text-[var(--text-muted)]">{icon}</span>
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{meta && (
				<span className="lh-tabular shrink-0 font-mono text-[11px] text-[var(--text-muted)]">{meta}</span>
			)}
			{shortcut && (
				<kbd className="lh-tabular shrink-0 rounded-[5px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
					{shortcut}
				</kbd>
			)}
		</Command.Item>
	);
}
