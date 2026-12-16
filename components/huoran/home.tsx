"use client";

import { Trial } from "./trial";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
	ArrowRightIcon,
	BookOpenIcon,
	BrainIcon,
	CompassIcon,
	Loader2Icon,
	PenLineIcon,
	SettingsIcon,
	SparklesIcon,
} from "lucide-react";
import { HuoranBrand } from "./brand";
import { SidebarToggle } from "@/components/sidebar";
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
		<div className="lh-home lh-paper lh-grain relative min-h-dvh overflow-x-hidden">
			<div className="relative z-10">
				<header className="mx-auto flex w-full max-w-[1180px] items-center gap-3 px-6 py-6 md:px-10">
					<SidebarToggle />
					<HuoranBrand />
					<nav className="ml-6 hidden items-center gap-1 md:flex">
						<Link href="/handbooks" className="rounded-full px-3.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-card hover:text-foreground">
							智能讲义
						</Link>
						<Link href="/memory" className="rounded-full px-3.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-card hover:text-foreground">
							学习记忆
						</Link>
						<Link href="/atlas" className="rounded-full px-3.5 py-1.5 text-[13px] text-muted-foreground transition-colors hover:bg-card hover:text-foreground">
							知识地图
						</Link>
					</nav>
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

				<main className="mx-auto w-full max-w-[1180px] px-6 pb-16 md:px-10">
					<section className={empty ? "mx-auto max-w-[640px] pt-4 md:pt-10" : "grid gap-10 pt-10 lg:grid-cols-[minmax(0,1fr)_318px] lg:gap-16 lg:pt-16"}>
						<div className="min-w-0">
							<h1 className="lh-display mt-5 text-[36px] text-foreground sm:text-[54px] md:text-[52px]">
								今天想弄懂什么？
							</h1>
							{needsSetup && <Trial />}

							<div className="lh-ask mt-8 max-w-[640px] p-2">
								<div className="flex flex-wrap items-center justify-between px-2 pt-1.5">
									<div className="lh-seg" role="group" aria-label="学习方式">
										<button type="button" aria-pressed={mode === "teach"} data-active={mode === "teach"} onClick={() => setMode("teach")}>
											学新知识
										</button>
										<button type="button" aria-pressed={mode === "practice"} data-active={mode === "practice"} onClick={() => setMode("practice")}>
											刷题巩固
										</button>
									</div>
									<Link href="/atlas" className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground">
										<CompassIcon className="size-3.5" /> 从知识地图选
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
									rows={3}
									placeholder={mode === "practice" ? "比如：给我三道电磁感应的判断题，先别给答案。" : "比如：导数为什么能表示瞬时速度？我只会算，不会想。"}
									className="mt-2 w-full resize-none bg-transparent px-3 py-2.5 text-[16px] leading-7 text-foreground outline-none placeholder:text-foreground/75"
								/>
								<div className="flex items-center justify-between gap-3 px-1.5 pb-1.5">
									<div className="flex items-center gap-2">
										{needsSetup ? (<span className="text-sm">自选问题需要模型</span>
										) : (
											<span className="hidden text-[11.5px] text-muted-foreground/70 sm:inline">
												Enter 发送 · Shift + Enter 换行
											</span>
										)}
									</div>
									<button
										type="button"
										data-testid={needsSetup ? "setup-cta" : undefined} onClick={() => needsSetup ? setSetupOpen(true) : void start()}
										disabled={busy || (!needsSetup && !topic.trim())}
										className={needsSetup ? "inline-flex items-center gap-2 shrink-0 rounded-lg border border-foreground px-4 text-sm" : "inline-flex items-center gap-2 rounded-lg bg-foreground px-4 py-2.5 text-sm text-background disabled:opacity-35"}
									>
										{busy ? <Loader2Icon className="size-3.5 motion-safe:animate-spin" /> : <PenLineIcon className="size-3.5" />}
										{busy ? "正在开一个学习记录…" : needsSetup ? "连接模型" : "开始"}
									</button>
								</div>
							</div>
							{needsSetup && <p className="mt-3 text-sm leading-6">设置完成后，回到这里点“开始”。下方示例只填入问题。</p>}
							{error && <p role="alert" className="mt-2 px-2 text-[12.5px] text-[var(--lh-error)]">没有打开成功。再点一次，或检查一下模型连接。</p>}

							<div className="mt-4 flex max-w-[640px] flex-wrap gap-2">
								{SUGGESTIONS[mode].map((suggestion) => (
									<button
										key={suggestion}
										type="button"
										onClick={() => { setTopic(suggestion); setError(false); }}
										className="rounded-md border border-border bg-card/40 px-3 py-2 text-left text-sm text-foreground transition-colors hover:border-[var(--lh-clay)] hover:text-foreground"
									>
										{suggestion}
									</button>
								))}
							</div>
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

					<section className="pt-14">
						<p className="lh-kicker">四种用法</p>
						<div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
							<Feature
								icon={<SparklesIcon className="size-4" />}
								title="边讲边画"
								body="概念图、对比表、推导演示。一种讲法不通，就换一种。"
								href="/chat/new"
							/>
							<Feature
								icon={<BrainIcon className="size-4" />}
								title="记得你的卡点"
								body="上次没弄懂的地方，下次先补这里，不从第一页再讲一遍。"
								href="/memory"
							/>
							<Feature
								icon={<CompassIcon className="size-4" />}
								title="用你的资料回答"
								body="课件、笔记、真题拖进来；回答优先引用你自己的材料。"
								href="/atlas"
							/>
							<Feature
								icon={<BookOpenIcon className="size-4" />}
								title="生成整章讲义"
								body="写一个主题，排目录、逐章写，最后导出 Markdown。"
								href="/handbooks"
							/>
						</div>
					</section>

					<footer className="mt-20 flex flex-col gap-3 border-t border-border/60 pt-6 text-[11.5px] text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
						<span className="lh-display-soft text-[13px] text-foreground/70">把不会的地方，讲到豁然开朗。</span>
						<span className="flex items-center gap-4">
							<Link href="/handbooks" className="hover:text-foreground">智能讲义</Link>
							<Link href="/memory" className="hover:text-foreground">学习记忆</Link>
							<Link href="/settings" className="hover:text-foreground">设置</Link>
							<span>豁然 · 开源</span>
						</span>
					</footer>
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

function Feature({ icon, title, body, href }: { icon: ReactNode; title: string; body: string; href: string }) {
	return (
		<Link href={href} className="lh-card lh-card-lift group p-5">
			<span className="inline-flex size-8 items-center justify-center rounded-full border border-border/70 text-[var(--lh-clay)]">{icon}</span>
			<h3 className="mt-4 text-[13.5px] font-medium text-foreground">{title}</h3>
			<p className="mt-1.5 text-[11.5px] leading-5 text-muted-foreground">{body}</p>
			<span className="mt-3 inline-flex items-center gap-1 text-[11px] text-muted-foreground/70 transition-colors group-hover:text-foreground">
				去看看 <ArrowRightIcon className="size-3" />
			</span>
		</Link>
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
