"use client";

import { Trial } from "./trial";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import {
	ArrowRightIcon,
	BookOpenIcon,
	BrainIcon,
	ChevronDownIcon,
	CompassIcon,
	Loader2Icon,
	SettingsIcon,
} from "lucide-react";
import { HuoranBrand } from "./brand";
import { SidebarToggle, useSidebar } from "@/components/sidebar";
import { SetupDialog } from "@/components/setup-dialog";
import { openModelPicker, selectedModelUnavailable, useModelSetup } from "@/components/setup-cta";
import { SessionStarter } from "@/components/start-session";
import type { ChatSummary } from "@/src/core";
import { MEMORY_KIND_LABEL, type LearnerMemory } from "@/src/core";

const SUGGESTIONS: Record<"teach" | "practice", string[]> = {
	teach: [
		"导数为什么能表示瞬时速度？我只会算，不会想。",
		"楞次定律每次都判断反，有没有不靠背的办法？",
		"这个化学平衡移动，浓度和压强到底谁说了算？",
	],
	practice: [
		"给我三道电磁感应的判断题，先别给答案。",
		"出两道函数单调性的题，难度从易到难。",
		"用三道题检查我会不会定语从句。",
	],
};

export function HuoranHome({
	initialConfigured,
	recent,
	memory,
	handbookCount,
}: {
	initialConfigured: boolean;
	recent: ChatSummary[];
	memory: LearnerMemory;
	handbookCount: number;
}) {
	const router = useRouter();
	const { open: sidebarOpen } = useSidebar();
	const { catalog, configured, zeroKeys } = useModelSetup(initialConfigured);
	const [mode, setMode] = useState<"teach" | "practice">("teach");
	const [topic, setTopic] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(false);
	const [setupOpen, setSetupOpen] = useState(false);
	const needsSetup = !configured || zeroKeys;
	const empty = !recent.length && !memory.entries.length && !handbookCount;
	const starter = useRef(new SessionStarter());

	const topMemory = useMemo(() => {
		const rank = { misconception: 0, weakness: 1, goal: 2, preference: 3, strength: 4, episode: 5 };
		return [...memory.entries].sort((a, b) => rank[a.kind] - rank[b.kind]).slice(0, 3);
	}, [memory.entries]);

	const start = async () => {
		const text = topic.trim();
		if (!text || busy) return;
		if (!configured || zeroKeys) {
			setSetupOpen(true);
			return;
		}
		const strong = catalog?.slots.strong?.model;
		if (selectedModelUnavailable(catalog, strong ? `${strong.provider}:${strong.id}` : undefined)) {
			openModelPicker();
			return;
		}
		setBusy(true);
		setError(false);
		try {
			const target = await starter.current.start(
				{ title: text, ...(mode === "practice" ? { kind: "practice" as const } : {}) },
				fetch,
				JSON.stringify(catalog?.slots.strong),
			);
			router.push(target);
		} catch {
			setBusy(false);
			setError(true);
		}
	};

	return (
		<div className="lh-home relative min-h-dvh bg-background text-foreground">
			<div className="relative z-10">
				<header className="mx-auto flex w-full max-w-[1180px] items-center gap-3 px-4 py-2 sm:px-6 sm:py-4 md:px-10">
					<SidebarToggle />
					<HuoranBrand />
					{!sidebarOpen && <nav className="ml-6 hidden items-center gap-1 md:flex">
						<Link href="/handbooks" className="rounded-full px-3.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-card hover:text-foreground">
							智能讲义
						</Link>
						<Link href="/memory" className="rounded-full px-3.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-card hover:text-foreground">
							学习记忆
						</Link>
						<Link href="/atlas" className="rounded-full px-3.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-card hover:text-foreground">
							知识地图
						</Link>
					</nav>}
					<div className="ml-auto flex items-center gap-1">
						<Link
							href="/settings"
							aria-label="设置"
							className="grid size-11 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<SettingsIcon className="size-4" />
						</Link>
					</div>
				</header>

				<main className="mx-auto w-full max-w-[1180px] px-4 pb-10 sm:px-6 md:px-10">
					<section className={empty ? "mx-auto max-w-[640px] pt-5 md:pt-10" : "grid gap-10 pt-5 md:pt-10 xl:grid-cols-[minmax(0,1fr)_318px]"}>
						<div className="min-w-0 max-w-[640px]">
							{needsSetup ? <Trial /> : (
								<h1 className="lh-display text-[clamp(28px,8vw,44px)]">今天想弄懂什么？</h1>
							)}

							<div className="lh-question mt-6 rounded-lg border border-border bg-card px-3 pb-2 sm:mt-8 sm:px-4">
								<div className="flex flex-wrap items-center justify-between gap-x-2 border-b border-border">
									<div className="flex gap-4" role="group" aria-label="学习方式">
										<button type="button" aria-pressed={mode === "teach"} onClick={() => setMode("teach")}>
											学新知识
										</button>
										<button type="button" aria-pressed={mode === "practice"} onClick={() => setMode("practice")}>
											刷题巩固
										</button>
									</div>
									<Link href="/atlas" aria-label="从知识地图选" className="inline-flex items-center gap-1 text-base text-muted-foreground hover:text-foreground">
										<CompassIcon className="size-4" /> 知识地图
									</Link>
								</div>
								<textarea
									aria-label={mode === "practice" ? "练习要求" : "学习问题"}
									value={topic}
									onChange={(event) => setTopic(event.target.value)}
									onKeyDown={(event) => {
										if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
										if (event.key === "Enter" && !event.shiftKey) {
											event.preventDefault();
											void start();
										}
									}}
									rows={2}
									placeholder={mode === "practice" ? "想练什么？写下题型和难度。" : "写下你想弄懂的问题…"}
									className="my-2 block w-full resize-none bg-transparent text-lg leading-6"
								/>
								<div className="flex flex-wrap items-center justify-between gap-x-2">
									<span className="text-base text-muted-foreground">
										{needsSetup ? "自选问题需要模型" : <span className="hidden sm:inline">Enter 发送 · Shift + Enter 换行</span>}
									</span>
									<button
										type="button"
										data-testid={needsSetup ? "setup-cta" : undefined}
										onClick={() => needsSetup ? setSetupOpen(true) : void start()}
										disabled={busy || (!needsSetup && !topic.trim())}
										className={needsSetup ? "px-2 text-base font-medium underline underline-offset-4" : "inline-flex items-center gap-2 rounded-md bg-foreground px-4 text-base text-background disabled:opacity-35"}
									>
										{busy && <Loader2Icon className="size-4 motion-safe:animate-spin" />}
										{busy ? "正在创建学习记录…" : needsSetup ? "连接模型" : "开始"}
									</button>
								</div>
							</div>
							{error && <p role="alert" className="mt-2 text-base text-foreground">没能打开学习记录。请再点一次“开始”，或检查模型连接。</p>}

							<details className="lh-examples group mt-1 text-base">
								<summary className="flex min-h-11 w-fit cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground">
									<ChevronDownIcon className="size-4 group-open:rotate-180" /> 填入示例问题
								</summary>
								{SUGGESTIONS[mode].map((suggestion) => (
									<button
										key={suggestion}
										type="button"
										onClick={() => { setTopic(suggestion); setError(false); }}
										className="block w-full border-t border-border py-2 text-left leading-6 hover:underline"
									>
										{suggestion}
									</button>
								))}
							</details>
						</div>

						{!empty && <aside className="space-y-3">
							<div className="lh-card p-5">
								<div className="flex items-center justify-between">
									<div className="flex items-center gap-2">
										<BrainIcon className="size-4 text-[var(--lh-clay)]" />
										<h2 className="text-[13px] font-medium text-foreground">学习档案</h2>
									</div>
									<Link href="/memory" className="text-[11.5px] text-muted-foreground hover:text-foreground">查看</Link>
								</div>
								<p className="mt-1.5 text-[11.5px] leading-5 text-muted-foreground">只记和“怎么教你”有关的事。</p>

								<div className="mt-4 space-y-2.5">
									{topMemory.length > 0 ? topMemory.map((entry) => (
										<div key={entry.id} className="rounded-lg border border-border/60 bg-background/40 px-3 py-2.5">
											<p className="text-[10px] tracking-[0.1em] text-muted-foreground">{MEMORY_KIND_LABEL[entry.kind]}</p>
											<p className="mt-1 text-[12.5px] leading-5 text-foreground/85">{entry.title}</p>
										</div>
									)) : (
										<div className="rounded-lg border border-dashed border-border/70 px-3 py-5 text-center">
											<p className="text-[12px] leading-5 text-muted-foreground">还没有记住什么。<br />聊过一次后再回来。</p>
										</div>
									)}
								</div>

								<div className="mt-4 grid grid-cols-3 gap-2 border-t border-border/60 pt-4 text-center">
									<Stat value={recent.length} label="学习记录" />
									<Stat value={memory.entries.length} label="记忆" />
									<Stat value={handbookCount} label="讲义" />
								</div>
							</div>

							<Link href="/handbooks" className="lh-card lh-card-lift flex items-center gap-3 p-4">
								<span className="grid size-9 shrink-0 place-items-center rounded-full bg-[var(--lh-clay-soft)] text-[var(--lh-clay-deep)]">
									<BookOpenIcon className="size-4" />
								</span>
								<span className="min-w-0 flex-1">
									<span className="block text-[12.5px] text-foreground">把一章内容整理成讲义</span>
									<span className="mt-0.5 block text-[11px] text-muted-foreground">带步骤、检查题和记忆卡</span>
								</span>
								<ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
							</Link>
						</aside>}
					</section>

					{recent.length > 0 && <><div className="lh-hairline mt-14" />

					<section className="pt-10">
						<div className="flex items-end justify-between gap-4">
							<div>
								<p className="lh-kicker">接着学</p>
								<h2 className="lh-display-soft mt-2 text-[24px] text-foreground">上回讲到哪儿了</h2>
							</div>
							<Link href="/chat/new" className="inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground transition-colors hover:text-foreground">
								新开一页 <ArrowRightIcon className="size-3.5" />
							</Link>
						</div>
							<div className="mt-6 grid gap-3 md:grid-cols-3">
								{recent.slice(0, 3).map((chat, index) => (
									<Link key={chat.id} href={`/chat/${chat.id}`} className="lh-card lh-card-lift group flex flex-col justify-between p-5">
										<div>
											<div className="flex items-center justify-between">
												<span className="lh-kicker">{chat.kind === "practice" ? "练习" : "讲解"}</span>
												<span className="text-[10.5px] tabular-nums text-muted-foreground/60">{String(index + 1).padStart(2, "0")}</span>
											</div>
											<h3 className="lh-display-soft mt-3 line-clamp-2 text-[17px] leading-snug text-foreground">{chat.title}</h3>
										</div>
										<div className="mt-5 flex items-center justify-between text-[11px] text-muted-foreground">
											<span>{formatWhen(chat.updatedAt)}</span>
											<ArrowRightIcon className="size-3.5 transition-transform group-hover:translate-x-0.5" />
										</div>
									</Link>
								))}
							</div>
					</section></>}

					<nav aria-label="更多学习方式" className="mx-auto mt-8 grid max-w-[640px] grid-cols-2 gap-x-3 border-t border-border pt-3 text-base text-muted-foreground sm:flex sm:justify-between">
						<Link href="/chat/new">边讲边画</Link>
						<Link href="/memory">学习记忆</Link>
						<Link href="/atlas">用资料提问</Link>
						<Link href="/handbooks">生成讲义</Link>
					</nav>
				</main>
			</div>

			<SetupDialog open={setupOpen} onClose={() => setSetupOpen(false)} onDone={() => setSetupOpen(false)} />
		</div>
	);
}

function Stat({ value, label }: { value: number; label: string }) {
	return (
		<div>
			<p className="text-[18px] tabular-nums text-foreground">{value}</p>
			<p className="mt-0.5 text-[10px] tracking-[0.08em] text-muted-foreground">{label}</p>
		</div>
	);
}

function formatWhen(value: string): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	const diff = Date.now() - date.getTime();
	const day = 24 * 60 * 60 * 1000;
	if (diff < day) return "今天";
	if (diff < 2 * day) return "昨天";
	if (diff < 7 * day) return `${Math.floor(diff / day)} 天前`;
	return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(date);
}
