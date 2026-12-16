"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowRightIcon, BookOpenIcon, Loader2Icon, SparklesIcon, Trash2Icon } from "lucide-react";
import type { HandbookSummary } from "@/src/core";

const IDEAS = [
	"导数为什么能表示瞬时速度",
	"电磁感应里的楞次定律怎么判断",
	"函数单调性和导数符号的关系",
	"英语定语从句什么时候必须用 which",
	"宏观经济学里的乘数效应",
];

export function HandbookStudio({ initial, modelConfigured }: { initial: HandbookSummary[]; modelConfigured: boolean }) {
	const router = useRouter();
	const [handbooks, setHandbooks] = useState(initial);
	const [topic, setTopic] = useState("");
	const [audience, setAudience] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const create = async () => {
		const value = topic.trim();
		if (value.length < 2 || busy) return;
		setBusy(true);
		setError(null);
		try {
			const response = await fetch("/api/huoran/handbooks", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ topic: value, audience: audience.trim() || undefined }),
			});
			const data = await response.json() as { handbook?: { id: string }; error?: string };
			if (!response.ok || !data.handbook) {
				setError(data.error ?? "讲义没建成，再试一次。");
				setBusy(false);
				return;
			}
			router.push(`/handbooks/${data.handbook.id}`);
		} catch {
			setError("网络断了，讲义没建成。");
			setBusy(false);
		}
	};

	const remove = async (id: string) => {
		if (!window.confirm("删掉这本讲义？已经导出的 Markdown 不受影响。")) return;
		setHandbooks((current) => current.filter((item) => item.id !== id));
		await fetch(`/api/huoran/handbooks/${id}`, { method: "DELETE" });
	};

	return (
		<>
			<section className="grid gap-10 pt-12 lg:grid-cols-[minmax(0,1fr)_300px]">
				<div>
					<div className="lh-ask p-2">
						<div className="flex items-center gap-2 px-3 pt-2">
							<SparklesIcon className="size-3.5 text-[var(--lh-clay)]" />
							<span className="lh-kicker">新讲义</span>
						</div>
						<textarea
							value={topic}
							onChange={(event) => setTopic(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
									event.preventDefault();
									void create();
								}
							}}
							rows={3}
							placeholder="想弄懂哪一章？写具体一点，比如：导数为什么能表示瞬时速度。"
							className="mt-2 w-full resize-none bg-transparent px-3 py-2 text-[16px] leading-7 text-foreground outline-none placeholder:text-muted-foreground/60"
						/>
						<div className="flex flex-wrap items-center gap-2 px-2 pb-2">
							<input
								value={audience}
								onChange={(event) => setAudience(event.target.value)}
								placeholder="给谁看？（可留空）高二 / 大一 / 考研"
								className="min-w-[180px] flex-1 rounded-xl border border-border/70 bg-background/50 px-3 py-2 text-[12.5px] outline-none placeholder:text-muted-foreground/60 focus:border-[var(--lh-clay)]"
							/>
							<button
								type="button"
								onClick={() => void create()}
								disabled={busy || topic.trim().length < 2}
								className="inline-flex items-center gap-2 rounded-xl bg-foreground px-4 py-2 text-[13px] text-background transition-opacity hover:opacity-90 disabled:opacity-35"
							>
								{busy ? <Loader2Icon className="size-3.5 animate-spin" /> : null}
								{busy ? "先排目录…" : modelConfigured ? "生成讲义" : "生成离线底稿"}
								{!busy && <ArrowRightIcon className="size-3.5" />}
							</button>
						</div>
					</div>
					{!modelConfigured && <p className="mt-2 px-2 text-sm text-muted-foreground">还没连接讲义模型。免密钥可生成通用目录和练习框架，不会按主题写正文。</p>}
					{error && <p role="alert" className="mt-2 px-2 text-[12.5px] text-[var(--lh-error)]">{error}</p>}
					<div className="mt-4 flex flex-wrap gap-2">
						{IDEAS.map((idea) => (
							<button
								key={idea}
								type="button"
								onClick={() => setTopic(idea)}
								className="rounded-full border border-border/70 bg-card/40 px-3 py-1.5 text-[11.5px] text-muted-foreground transition-colors hover:border-[var(--lh-clay)] hover:text-foreground"
							>
								{idea}
							</button>
						))}
					</div>
				</div>

				<aside className="rounded-2xl border border-border/70 bg-card/40 p-5">
					<h2 className="lh-display-soft text-[17px] text-foreground">讲义怎么长出来</h2>
					<ol className="mt-4 space-y-3 text-[12.5px] leading-6 text-muted-foreground">
						<li className="flex gap-2.5"><span className="lh-clay">01</span><span>先排目录：五到七章，只解决具体困惑。</span></li>
						<li className="flex gap-2.5"><span className="lh-clay">02</span><span>一章一章写，每章落盘，中途退出也能接着来。</span></li>
						<li className="flex gap-2.5"><span className="lh-clay">03</span><span>每章带检查题和记忆卡，最后可以导出 Markdown。</span></li>
					</ol>
					<p className="mt-5 border-t border-border/70 pt-4 text-[11.5px] leading-5 text-muted-foreground">
						{handbooks.length > 0 ? `已经有 ${handbooks.length} 本讲义。` : "还没有讲义，从上面写一个主题开始。"}
					</p>
				</aside>
			</section>

			<section className="pt-16">
				<div className="flex items-end justify-between">
					<div>
						<h2 className="lh-display-soft text-[22px] text-foreground">我的讲义</h2>
						<p className="mt-1 text-[12.5px] text-muted-foreground">按最近修改排序。</p>
					</div>
				</div>
				{handbooks.length === 0 ? (
					<div className="mt-7 rounded-2xl border border-dashed border-border/80 px-6 py-16 text-center">
						<BookOpenIcon className="mx-auto size-5 text-muted-foreground/60" />
						<p className="mt-3 text-[13px] text-muted-foreground">第一本讲义，会从你刚写的那句话开始。</p>
					</div>
				) : (
					<div className="mt-7 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
						{handbooks.map((handbook, index) => {
							const ratio = handbook.totalChapters > 0 ? handbook.chapterCount / handbook.totalChapters : 0;
							return (
								<article key={handbook.id} className="lh-card lh-card-lift group relative overflow-hidden p-5">
									<div
										className="absolute left-0 top-0 h-1 w-full"
										style={{ background: `linear-gradient(90deg, var(--lh-clay), color-mix(in srgb, var(--lh-gold) 60%, transparent))`, opacity: 0.25 + ratio * 0.6 }}
									/>
									<div className="flex items-start justify-between gap-3">
										<span className="lh-kicker">{String(index + 1).padStart(2, "0")} / 讲义</span>
										<button
											type="button"
											aria-label={`删除 ${handbook.title}`}
											onClick={() => void remove(handbook.id)}
											className="rounded-md p-1 text-muted-foreground/40 opacity-0 transition-opacity hover:text-[var(--lh-error)] group-hover:opacity-100"
										>
											<Trash2Icon className="size-3.5" />
										</button>
									</div>
									<h3 className="lh-display-soft mt-3 line-clamp-2 text-[18px] text-foreground">{handbook.title}</h3>
									<p className="mt-2 line-clamp-2 text-[12px] leading-5 text-muted-foreground">{handbook.topic}</p>
									<div className="mt-5 flex items-center gap-3">
										<div className="h-1 flex-1 overflow-hidden rounded-full bg-border/60">
											<div className="h-full rounded-full bg-[var(--lh-clay)] transition-all" style={{ width: `${Math.round(ratio * 100)}%` }} />
										</div>
										<span className="text-[10.5px] tabular-nums text-muted-foreground">
											{handbook.chapterCount}/{handbook.totalChapters} 章
										</span>
									</div>
									<a href={`/handbooks/${handbook.id}`} className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] text-foreground/85 transition-colors hover:text-[var(--lh-clay)]">
										{handbook.status === "ready" ? "打开讲义" : "接着写"} <ArrowRightIcon className="size-3.5" />
									</a>
								</article>
							);
						})}
					</div>
				)}
			</section>
		</>
	);
}
