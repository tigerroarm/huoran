"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, CheckIcon, DownloadIcon, Loader2Icon, RefreshCwIcon, SparklesIcon } from "lucide-react";
import { HostMarkdown } from "@/components/host-markdown";
import { providerDisplayName, splitQualified, studentModelName, studentModelStamp } from "@/components/usage-format";
import { handbookOptionText, type HandbookBlock, type HandbookRecord } from "@/src/core";

export function HandbookReader({ initial }: { initial: HandbookRecord }) {
	const [record, setRecord] = useState(initial);
	const [working, setWorking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const running = useRef(false);
	const [modelLabel, setModelLabel] = useState(record.model ? studentModelStamp(record.model) : "");

	const total = record.outline.length;
	const done = record.chapters.length;
	const ready = done >= total;
	const skeletonCount = record.chapters.filter((chapter) => chapter.generatedBy === "template").length;

	const generate = async () => {
		if (running.current) return;
		running.current = true;
		setWorking(true);
		setError(null);
		try {
			const response = await fetch(`/api/huoran/handbooks/${record.id}/chapters`, { method: "POST" });
			const data = await response.json() as { handbook?: HandbookRecord; added?: boolean; pending?: boolean; error?: string };
			if (!response.ok || !data.handbook) {
				setError(data.error ?? "这一章没写出来。可以再试一次。");
				return;
			}
			if (data.handbook.status === "failed") {
				setRecord(data.handbook);
				setError(data.handbook.error || "这一章没写出来。可以再试一次。");
				return;
			}
			if (data.pending) {
				setRecord(data.handbook);
				setError("这一章还在写。稍等一下再试。");
				return;
			}
			setRecord(data.handbook);
		} catch {
			setError("网络断了，写到一半的内容还在。");
		} finally {
			running.current = false;
			setWorking(false);
		}
	};

	useEffect(() => {
		const stamp = record.model;
		if (!stamp) {
			setModelLabel("");
			return;
		}
		setModelLabel(studentModelStamp(stamp));
		let cancelled = false;
		void fetch("/api/models").then(async (response) => {
			if (!response.ok) return;
			const body = await response.json() as { models?: Array<{ provider: string; id: string; name: string }> };
			const { provider, id } = splitQualified(stamp);
			const hit = body.models?.find((model) => model.id === id && (!provider || model.provider === provider));
			if (!cancelled && hit) setModelLabel(`${providerDisplayName(hit.provider)} · ${studentModelName(hit.name)}`);
		}).catch(() => {});
		return () => { cancelled = true; };
	}, [record.model]);

	useEffect(() => {
		if (ready || error) return;
		void generate();
		// The loop is driven by the record length; generate reads the latest
		// id from state and is intentionally not a dependency.
	}, [record.chapters.length, ready, error]);

	const rewrite = async (index: number) => {
		if (!window.confirm(`从第 ${index + 1} 章开始重写？后面已经写好的章节会被清掉。`)) return;
		const rewritten = await fetch(`/api/huoran/handbooks/${record.id}/chapters`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ index }),
		});
		if (!rewritten.ok) {
			setError("没能从这一章重写。已经写好的内容还在。");
			return;
		}
		const response = await fetch(`/api/huoran/handbooks/${record.id}`);
		const data = await response.json() as { handbook?: HandbookRecord };
		if (data.handbook) {
			setError(null);
			setRecord(data.handbook);
		} else {
			setError("重写已经开始，但没能重新读到这本讲义。");
		}
	};

	return (
		<div className="grid gap-10 pt-10 lg:grid-cols-[240px_minmax(0,1fr)] xl:gap-16">
			<aside className="lg:sticky lg:top-8 lg:self-start">
				<Link href="/handbooks" className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground">
					<ArrowLeftIcon className="size-3.5" /> 所有讲义
				</Link>
				<div className="mt-6 rounded-2xl border border-border/70 bg-card/40 p-4">
					<div className="flex items-baseline justify-between">
						<span className="lh-kicker">写作进度</span>
						<span className="text-[11px] tabular-nums text-muted-foreground">{done}/{total}</span>
					</div>
					<div className="mt-3 h-1 overflow-hidden rounded-full bg-border/60">
						<div className="h-full rounded-full bg-[var(--lh-clay)] transition-all duration-500" style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} />
					</div>
					<ol className="mt-4 space-y-1.5">
						{record.outline.map((item, index) => {
							const written = index < done;
							const active = index === done && working;
							return (
								<li key={`${item.title}-${index}`} className="flex items-start gap-2 text-[12px] leading-5">
									<span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${written ? "bg-[var(--lh-green)]" : active ? "bg-[var(--lh-clay)]" : "bg-border"}`} />
									<span className={written ? "text-foreground/75" : active ? "text-foreground" : "text-muted-foreground/60"}>
										{item.title}
									</span>
								</li>
							);
						})}
					</ol>
				</div>
				<a
					href={`/api/huoran/handbooks/${record.id}/export`}
					className="mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-border bg-card/60 px-3 py-2 text-[12px] text-foreground transition-colors hover:border-[var(--lh-clay)]"
				>
					<DownloadIcon className="size-3.5" /> 导出 Markdown
				</a>
				{modelLabel && <p className="mt-3 px-1 text-[10.5px] leading-5 text-muted-foreground/70">模型：{modelLabel}</p>}
			</aside>

			<article className="min-w-0">
				<header className="border-b border-border/70 pb-8">
					<p className="lh-kicker">智能讲义 · {record.topic}</p>
					<h1 className="lh-display mt-4 text-[36px] leading-tight text-foreground md:text-[46px]">{record.title}</h1>
					{record.audience && <p className="mt-4 text-[13px] text-muted-foreground">写给：{record.audience}</p>}
				</header>

				{(error || record.error) && (
					<div className="mt-6 rounded-xl border border-[var(--lh-error)]/30 bg-[var(--lh-error)]/5 px-4 py-3 text-[12.5px] text-[var(--lh-error)]">
						<p>{error || record.error}</p>
						{!ready && (
							<button
								type="button"
								onClick={() => { setError(null); void generate(); }}
								className="mt-2 text-[12px] underline underline-offset-4"
							>
								再试一次
							</button>
						)}
					</div>
				)}

				<div className="mt-10 space-y-14">
					{record.chapters.map((chapter) => (
						<section key={chapter.id} id={chapter.id} className="lh-rise">
							<div className="flex items-start justify-between gap-4">
								<div>
									<p className="lh-kicker">第 {chapter.index + 1} 章</p>
									<div className="lh-prose mt-2 text-[26px] text-foreground md:text-[30px]"><HostMarkdown text={chapter.title} /></div>
									{chapter.goal && <div className="lh-prose mt-2 text-[13px] leading-6 text-muted-foreground"><HostMarkdown text={`这一章要解决：${chapter.goal}`} /></div>}
								</div>
								<button
									type="button"
									onClick={() => void rewrite(chapter.index)}
									title="从这一章重写"
									className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-card/50 px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
								>
									<RefreshCwIcon className="size-3" /> 重写
								</button>
							</div>
							<div className="mt-6 space-y-6">
								{chapter.blocks.map((block) => <Block key={block.id} block={block} />)}
							</div>
							{chapter.generatedBy === "template" && (
								<p className="mt-4 text-[10.5px] text-muted-foreground/60">
									这一章是离线骨架。配好模型后，点“重写”可以让它按你的主题写完整。
								</p>
							)}
						</section>
					))}

					{!ready && (
						<section className="rounded-2xl border border-dashed border-border/80 px-6 py-10">
							<div className="flex items-center gap-2 text-[13px] text-foreground">
								<Loader2Icon className="size-4 animate-spin text-[var(--lh-clay)]" />
								{working ? `正在写第 ${done + 1} 章：${record.outline[done]?.title ?? ""}` : "准备写下一章…"}
							</div>
							<p className="mt-2 text-[12px] text-muted-foreground">每写完一章就会立刻保存。你现在就可以往下读。</p>
							<div className="mt-5 space-y-2">
								<div className="h-2.5 w-3/4 animate-pulse rounded bg-border/50" />
								<div className="h-2.5 w-full animate-pulse rounded bg-border/40" />
								<div className="h-2.5 w-5/6 animate-pulse rounded bg-border/30" />
							</div>
						</section>
					)}

					{ready && (
						<section className="rounded-2xl border border-border/70 bg-card/50 p-6 text-center">
							<CheckIcon className="mx-auto size-5 text-[var(--lh-green)]" />
							<p className="lh-display-soft mt-3 text-[19px] text-foreground">{skeletonCount > 0 ? "目录写完了，还有章节是骨架" : "整本写完了"}</p>
							<p className="mt-1 text-[12.5px] text-muted-foreground">{skeletonCount > 0 ? `有 ${skeletonCount} 章还是离线骨架。配好模型后，点对应章节的“重写”。` : "回去做一遍检查题；卡住的地方，直接去工作台问。"}</p>
							<div className="mt-4 flex flex-wrap items-center justify-center gap-2">
								<a href={`/api/huoran/handbooks/${record.id}/export`} className="inline-flex items-center gap-1.5 rounded-full bg-foreground px-3.5 py-1.5 text-[12px] text-background">
									<DownloadIcon className="size-3.5" /> 导出 Markdown
								</a>
								<Link href="/" className="inline-flex items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 text-[12px] text-foreground">
									<SparklesIcon className="size-3.5" /> 去问一道题
								</Link>
							</div>
						</section>
					)}
				</div>
			</article>
		</div>
	);
}

function Block({ block }: { block: HandbookBlock }) {
	const [revealed, setRevealed] = useState(false);
	const [flipped, setFlipped] = useState<number | null>(null);

	if (block.type === "callout") {
		const tone = block.tone === "warning"
			? { border: "rgba(176,122,36,0.35)", bg: "rgba(246,235,206,0.55)", label: "容易错" }
			: block.tone === "success"
				? { border: "rgba(76,114,89,0.35)", bg: "rgba(225,235,228,0.55)", label: "记住了" }
				: { border: "rgba(191,91,65,0.28)", bg: "rgba(244,223,214,0.45)", label: "提示" };
		return (
			<aside className="rounded-xl border px-4 py-3.5" style={{ borderColor: tone.border, background: tone.bg }}>
				<div className="flex items-center gap-2 text-[10.5px] tracking-[0.12em] text-foreground/60">
					<span className="size-1.5 rounded-full" style={{ background: tone.border }} /> {tone.label}
				</div>
				{block.title && <div className="lh-prose mt-1.5 text-[13.5px] font-medium text-foreground"><HostMarkdown text={block.title} /></div>}
				{block.body && <div className="lh-prose mt-1 text-[13.5px] leading-7 text-foreground/85"><HostMarkdown text={block.body} /></div>}
			</aside>
		);
	}

	if (block.type === "quiz") {
		return (
			<div className="rounded-xl border border-border bg-card/50 p-5">
				<p className="lh-kicker">检查题</p>
				<div className="lh-prose mt-2 text-[14px] font-medium leading-6 text-foreground"><HostMarkdown text={block.question ?? block.title ?? ""} /></div>
				<div className="mt-4 space-y-2">
					{(block.options ?? []).map((option) => (
						<div key={option.label} className="flex items-start gap-2.5 rounded-lg border border-border/70 px-3 py-2 text-[13px] text-foreground/85">
							<span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border border-border text-[10.5px] text-muted-foreground">{option.label}</span>
							<div className="lh-prose leading-6"><HostMarkdown text={handbookOptionText(option.label, option.text)} /></div>
						</div>
					))}
				</div>
				{!revealed ? (
					<button type="button" onClick={() => setRevealed(true)} className="mt-4 rounded-lg border border-[var(--lh-clay)]/40 px-3 py-1.5 text-[12px] text-[var(--lh-clay)] transition-colors hover:bg-[var(--lh-clay)]/10">
						点开答案
					</button>
				) : (
					<div className="mt-4 rounded-lg bg-[var(--lh-green-soft)]/60 px-3.5 py-3 text-[12.5px] leading-6 text-foreground/85">
						<div className="lh-prose"><span className="font-medium">答案：</span><HostMarkdown text={block.answer ?? ""} /></div>
						{block.explanation && <div className="lh-prose mt-1"><HostMarkdown text={block.explanation} /></div>}
					</div>
				)}
			</div>
		);
	}

	if (block.type === "flashcards") {
		return (
			<div>
				{block.title && <div className="lh-prose mb-3 text-[13px] tracking-[0.1em] text-muted-foreground"><HostMarkdown text={block.title} /></div>}
				<div className="grid gap-2.5 sm:grid-cols-2">
					{(block.cards ?? []).map((card, index) => (
						<button
							key={`${card.front}-${index}`}
							type="button"
							onClick={() => setFlipped(flipped === index ? null : index)}
							className="min-h-[92px] rounded-xl border border-border bg-card/45 px-4 py-3 text-left transition-colors hover:border-[var(--lh-clay)]"
						>
							<p className="text-[10.5px] tracking-[0.12em] text-muted-foreground">记忆卡 · {flipped === index ? "背面" : "正面"}</p>
							<div className="lh-prose mt-2 text-[13px] leading-6 text-foreground/85"><HostMarkdown text={flipped === index ? card.back : card.front} /></div>
						</button>
					))}
				</div>
			</div>
		);
	}

	if (block.type === "figure") {
		return (
			<div className="rounded-xl border border-border/70 bg-card/35 p-5">
				{block.title && <div className="lh-prose text-[13px] font-medium text-foreground"><HostMarkdown text={block.title} /></div>}
				<ol className="mt-4 flex flex-wrap items-stretch gap-2">
					{(block.items ?? []).map((item, index) => (
						<li key={`${item}-${index}`} className="flex items-center gap-2">
							<div className="lh-prose rounded-lg border border-border bg-background/60 px-3 py-2 text-[12px] text-foreground/80"><HostMarkdown text={item} /></div>
							{index < (block.items?.length ?? 0) - 1 && <span className="text-muted-foreground/40">→</span>}
						</li>
					))}
				</ol>
				{block.body && <div className="lh-prose mt-3 text-[13px] leading-7 text-foreground/85"><HostMarkdown text={block.body} /></div>}
			</div>
		);
	}

	return (
		<section>
			{block.title && <div className="lh-prose text-[19px] text-foreground"><HostMarkdown text={block.title} /></div>}
			{block.body && (
				<div className="lh-prose mt-2 text-[14px] leading-8 text-foreground/88">
					<HostMarkdown text={block.body} />
				</div>
			)}
			{block.items && block.items.length > 0 && (
				<ul className="mt-3 space-y-1.5">
					{block.items.map((item, index) => (
						<li key={`${item}-${index}`} className="flex gap-2.5 text-[13.5px] leading-7 text-foreground/85">
							<span className="mt-[11px] size-1 shrink-0 rounded-full bg-[var(--lh-clay)]" />
							<div className="lh-prose min-w-0"><HostMarkdown text={item} /></div>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
