"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	BookMarkedIcon,
	CheckCircle2Icon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	DownloadIcon,
	Loader2Icon,
	PrinterIcon,
	RefreshCwIcon,
	SparklesIcon,
	TargetIcon,
	XCircleIcon,
} from "lucide-react";
import { HostMarkdown } from "@/components/host-markdown";
import { ConfirmInline } from "@/components/huoran/confirm-inline";
import {
	MEMORY_KIND_LABEL,
	type HandbookBlock,
	type HandbookRecord,
	type LearnerMemory,
	type LearnerMemoryEntry,
	type LearnerMemoryKind,
} from "@/src/core";

const KIND_ACCENT: Record<LearnerMemoryKind, { bar: string; badgeBg: string; badgeText: string }> = {
	misconception: {
		bar: "var(--semantic-stuck)",
		badgeBg: "var(--semantic-stuck-bg)",
		badgeText: "var(--semantic-stuck)",
	},
	weakness: {
		bar: "var(--semantic-stuck)",
		badgeBg: "var(--semantic-stuck-bg)",
		badgeText: "var(--semantic-stuck)",
	},
	strength: {
		bar: "var(--semantic-mastered)",
		badgeBg: "var(--semantic-mastered-bg)",
		badgeText: "var(--semantic-mastered)",
	},
	goal: {
		bar: "var(--accent-primary)",
		badgeBg: "var(--bg-elevated)",
		badgeText: "var(--accent-primary)",
	},
	preference: {
		bar: "var(--accent-primary)",
		badgeBg: "var(--bg-elevated)",
		badgeText: "var(--accent-primary)",
	},
	episode: {
		bar: "var(--border-strong)",
		badgeBg: "var(--bg-elevated)",
		badgeText: "var(--text-secondary)",
	},
};

function tokenizeText(input: string): string[] {
	const cleaned = input.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
	if (!cleaned) return [];
	const tokens = new Set<string>();
	for (const part of cleaned.split(/\s+/)) {
		if (!part) continue;
		if (part.length >= 2) tokens.add(part);
		// Add 2-char bigrams for CJK phrases without whitespace.
		if (/[\u4e00-\u9fff]{3,}/.test(part)) {
			for (let i = 0; i < part.length - 1; i++) {
				tokens.add(part.slice(i, i + 2));
			}
		}
	}
	return [...tokens];
}

function rankMemoryEntries(entries: LearnerMemoryEntry[], topicText: string): {
	items: Array<{ entry: LearnerMemoryEntry; related: boolean }>;
	stuckCount: number;
} {
	const topicTokens = tokenizeText(topicText);
	const scored = entries.map((entry) => {
		const isStuck = entry.kind === "weakness" || entry.kind === "misconception";
		const haystack = `${entry.title} ${entry.detail} ${(entry.tags ?? []).join(" ")}`.toLowerCase();
		let overlap = 0;
		for (const token of topicTokens) {
			if (haystack.includes(token)) overlap++;
		}
		const updatedMs = Date.parse(entry.updatedAt) || 0;
		return {
			entry,
			isStuck,
			overlap,
			related: overlap > 0,
			updatedMs,
		};
	});
	scored.sort((a, b) => {
		if (a.isStuck !== b.isStuck) return a.isStuck ? -1 : 1;
		if (a.overlap !== b.overlap) return b.overlap - a.overlap;
		return b.updatedMs - a.updatedMs;
	});
	return {
		items: scored.map(({ entry, related }) => ({ entry, related })),
		stuckCount: scored.filter((item) => item.isStuck).length,
	};
}

function normalizeAnswerKey(answer?: string): string | null {
	if (!answer) return null;
	const match = answer.trim().toUpperCase().match(/^([A-Z])/);
	return match ? match[1]! : answer.trim().toUpperCase();
}

export function HandbookReader({
	initial,
	memory,
}: {
	initial: HandbookRecord;
	memory?: LearnerMemory;
}) {
	const [record, setRecord] = useState(initial);
	const [working, setWorking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [activeChapter, setActiveChapter] = useState(0);
	const running = useRef(false);

	const total = record.outline.length;
	const done = record.chapters.length;
	const ready = done >= total;
	const progressPct = total > 0 ? Math.round((done / total) * 100) : 0;
	const skeletonCount = record.chapters.filter((chapter) => chapter.generatedBy === "template").length;

	const rankedMemory = useMemo(
		() => rankMemoryEntries(memory?.entries ?? [], `${record.topic} ${record.title}`),
		[memory?.entries, record.topic, record.title],
	);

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
		if (ready || error) return;
		void generate();
		// The loop is driven by the record length; generate reads the latest
		// id from state and is intentionally not a dependency.
	}, [record.chapters.length, ready, error]);

	useEffect(() => {
		if (typeof IntersectionObserver === "undefined" || record.chapters.length === 0) return;
		const elements = record.chapters
			.map((ch) => document.getElementById(`chapter-${ch.index}`))
			.filter((el): el is HTMLElement => el !== null);
		if (elements.length === 0) return;
		const observer = new IntersectionObserver(
			(entries) => {
				const visible = entries
					.filter((entry) => entry.isIntersecting)
					.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
				if (visible.length === 0) return;
				const idx = Number(visible[0]!.target.getAttribute("data-chapter-index"));
				if (Number.isInteger(idx)) setActiveChapter(idx);
			},
			{ rootMargin: "-15% 0px -65% 0px", threshold: 0 },
		);
		for (const el of elements) observer.observe(el);
		return () => observer.disconnect();
	}, [record.chapters]);

	const rewrite = async (index: number) => {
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
		<div className="overflow-x-clip rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] lg:grid lg:grid-cols-[224px_minmax(0,1fr)] 2xl:grid-cols-[232px_minmax(0,1fr)_292px] print:block print:border-0 print:rounded-none">
			{/* Left column: Sticky TOC + progress + export + print */}
			<aside
				data-print-hidden="true"
				className="flex flex-col border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:self-start lg:overflow-y-auto lg:border-b-0 lg:border-r"
			>
				<Link
					href="/handbooks"
					className="inline-flex items-center gap-1.5 rounded-[8px] px-1.5 py-1 text-[13px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
				>
					<ArrowLeftIcon className="size-3.5" /> 所有讲义
				</Link>

				<div className="mt-5 border-t border-[var(--border-hairline)] pt-4">
					<div className="flex items-baseline justify-between gap-2">
						<span className="text-[13px] font-medium tracking-[0.02em] text-[var(--text-muted)]">讲义目录</span>
						<span className="lh-tabular font-mono text-[13px] text-[var(--text-secondary)]">
							{done} / {total}
						</span>
					</div>
					<div
						className="mt-2.5 h-[2px] w-full overflow-hidden rounded-full bg-[var(--border-hairline)]"
						role="progressbar"
						aria-valuenow={progressPct}
						aria-valuemin={0}
						aria-valuemax={100}
						aria-label="讲义写作进度"
					>
						<div
							className="h-full transition-[width] duration-300"
							style={{
								width: `${progressPct}%`,
								backgroundColor: ready ? "var(--semantic-mastered)" : "var(--accent-primary)",
							}}
						/>
					</div>

					<ol className="mt-4 space-y-1">
						{record.outline.map((item, index) => {
							const written = index < done;
							const generatingThis = index === done && working;
							const isActive = activeChapter === index && written;
							const label = (
								<>
									<span
										className="lh-tabular mt-0.5 shrink-0 font-mono text-[13px]"
										style={{
											color: isActive
												? "var(--accent-primary)"
												: written
													? "var(--text-muted)"
													: "var(--text-muted)",
										}}
									>
										{String(index + 1).padStart(2, "0")}
									</span>
									<span className="min-w-0 flex-1 leading-[1.45]">{item.title}</span>
									<span
										className="mt-1.5 size-1.5 shrink-0 rounded-full"
										style={{
											backgroundColor: isActive
												? "var(--accent-primary)"
												: written
													? "var(--semantic-mastered)"
													: generatingThis
														? "var(--accent-primary)"
														: "var(--border-strong)",
										}}
									/>
								</>
							);

							return (
								<li key={`${item.title}-${index}`}>
									{written ? (
										<a
											href={`#chapter-${index}`}
											onClick={() => setActiveChapter(index)}
											className={`flex items-start gap-2 rounded-[8px] px-2 py-1.5 text-[13px] transition-colors ${
												isActive
													? "bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)] ring-1 ring-inset ring-[var(--border-hairline)]"
													: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
											}`}
										>
											{label}
										</a>
									) : (
										<div className="flex items-start gap-2 rounded-[8px] px-2 py-1.5 text-[13px] text-[var(--text-muted)]">
											{label}
										</div>
									)}
								</li>
							);
						})}
					</ol>
				</div>

				<div className="mt-6 space-y-2 border-t border-[var(--border-hairline)] pt-4">
					<a
						href={`/api/huoran/handbooks/${record.id}/export`}
						className="inline-flex w-full items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
					>
						<DownloadIcon className="size-3.5 text-[var(--text-secondary)]" /> 导出 Markdown
					</a>
					<button
						type="button"
						onClick={() => window.print()}
						className="inline-flex w-full items-center justify-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
					>
						<PrinterIcon className="size-3.5" /> 打印讲义
					</button>
					{record.model && (
						<p className="lh-tabular px-1 pt-1 font-mono text-[13px] leading-4 text-[var(--text-muted)]">
							model: {record.model}
						</p>
					)}
				</div>
			</aside>

			{/* Center column: Publication reading sheet */}
			<article className="min-w-0 bg-[var(--bg-canvas)] px-6 py-8 md:px-10 md:py-10 print:px-0 print:py-0">
				<div className="mx-auto max-w-[70ch]">
					<header className="border-b border-[var(--border-hairline)] pb-7">
						<div className="flex flex-wrap items-center gap-2 text-[13px] font-medium tracking-[0.02em] text-[var(--text-muted)]">
							<BookMarkedIcon className="size-3.5 text-[var(--accent-primary)]" />
							<span>智能讲义</span>
							<span aria-hidden="true">/</span>
							<span>{record.topic}</span>
						</div>
						<h1 className="font-title mt-3.5 text-[30px] font-semibold leading-[1.2] tracking-[-0.02em] text-[var(--text-primary)] md:text-[38px]">
							{record.title}
						</h1>
						<div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13.5px] text-[var(--text-secondary)]">
							{record.audience && <span>适用读者：{record.audience}</span>}
							<span className="lh-tabular font-mono text-[13.5px] text-[var(--text-muted)]">
								{done} / {total} 章
							</span>
						</div>
					</header>

					{(error || record.error) && (
						<div
							role="alert"
							className="mt-6 rounded-[10px] border border-[var(--semantic-stuck)]/40 bg-[var(--semantic-stuck-bg)] px-4 py-3 text-[13.5px] text-[var(--text-primary)]"
						>
							<p className="text-[var(--semantic-stuck)]">{error || record.error}</p>
							{!ready && (
								<button
									type="button"
									onClick={() => {
										setError(null);
										void generate();
									}}
									className="mt-2 text-[13px] font-medium text-[var(--accent-primary)] underline underline-offset-4"
								>
									再试一次
								</button>
							)}
						</div>
					)}

					<div className="mt-10 space-y-14">
						{record.chapters.map((chapter) => (
							<section
								key={chapter.id}
								id={`chapter-${chapter.index}`}
								data-chapter-index={chapter.index}
								className="scroll-mt-8 border-b border-[var(--border-hairline)] pb-12 last:border-b-0 last:pb-4"
							>
								<span id={chapter.id} className="sr-only" aria-hidden="true" />
								<div className="flex flex-wrap items-start justify-between gap-4">
									<div className="min-w-0 flex-1">
										<p className="lh-tabular font-mono text-[13px] font-medium tracking-[0.02em] text-[var(--text-muted)]">
											第 {String(chapter.index + 1).padStart(2, "0")} 章
										</p>
										<h2 className="font-title mt-2 text-[24px] font-semibold leading-[1.3] tracking-[-0.02em] text-[var(--text-primary)] md:text-[28px]">
											{chapter.title}
										</h2>
										{chapter.goal && (
											<p className="mt-2.5 border-l-2 border-[var(--accent-primary)] pl-3 text-[15px] leading-[1.7] text-[var(--text-secondary)]">
												本章目标：{chapter.goal}
											</p>
										)}
									</div>
								</div>

								<div className="mt-7 space-y-6">
									{chapter.blocks.map((block) => (
										<Block key={block.id} block={block} />
									))}
								</div>

								{chapter.generatedBy === "template" && (
									<p className="mt-5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[13.5px] text-[var(--text-muted)]">
										这一章当前是离线骨架。配置模型后，点击下方“重写本章”可按你的学习主题生成完整内容。
									</p>
								)}

								<footer
									data-print-hidden="true"
									className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-4"
								>
									<div className="flex flex-wrap items-center gap-2">
										<Link
											href="/"
											className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[14.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
										>
											<SparklesIcon className="size-3.5 text-[var(--accent-primary)]" /> 去问一道题
										</Link>
										<Link
											href="/chat/new?mode=practice"
											className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[13px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
										>
											<TargetIcon className="size-3.5" /> 出题检验
										</Link>
									</div>
									<ConfirmInline
										trigger={
											<span className="inline-flex items-center gap-1">
												<RefreshCwIcon className="size-3" /> 重写本章
											</span>
										}
										ariaLabel={`重写第 ${chapter.index + 1} 章`}
										prompt={`从第 ${chapter.index + 1} 章起重写？`}
										confirmLabel="确认重写"
										tone="default"
										triggerClassName="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[13.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
										onConfirm={() => rewrite(chapter.index)}
									/>
								</footer>
							</section>
						))}

						{!ready && (
							<section className="rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)] px-6 py-8">
								<div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
									<Loader2Icon className="size-4 animate-spin text-[var(--accent-primary)]" />
									{working
										? `正在撰写第 ${done + 1} 章：${record.outline[done]?.title ?? ""}`
										: "准备撰写下一章…"}
								</div>
								<p className="mt-2 text-[13px] text-[var(--text-secondary)]">
									每写完一章会自动落盘保存，你现在就可以先阅读已完成部分。
								</p>
								<div className="mt-5 space-y-2.5">
									<div className="h-2.5 w-3/4 rounded bg-[var(--border-hairline)]" />
									<div className="h-2.5 w-full rounded bg-[var(--border-hairline)]" />
									<div className="h-2.5 w-5/6 rounded bg-[var(--border-hairline)]" />
								</div>
							</section>
						)}

						{ready && (
							<section
								data-print-hidden="true"
								className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-6 text-center"
							>
								<CheckIcon className="mx-auto size-5 text-[var(--semantic-mastered)]" />
								<p className="font-title mt-3 text-[20px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
									{skeletonCount > 0 ? "目录已生成，部分章节仍为骨架" : "整本讲义已完成"}
								</p>
								<p className="mx-auto mt-1.5 max-w-[46ch] text-[15px] leading-[1.7] text-[var(--text-secondary)]">
									{skeletonCount > 0
										? `共有 ${skeletonCount} 章仍为离线骨架。配置模型后，点击对应章节底部的“重写本章”。`
										: "合上讲义先做一遍自检题；仍有模糊的地方，直接回到工作台或刷题巩固。"}
								</p>
								<div className="mt-5 flex flex-wrap items-center justify-center gap-2">
									<a
										href={`/api/huoran/handbooks/${record.id}/export`}
										className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--accent-ink)] px-3.5 py-2 text-[13px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90"
									>
										<DownloadIcon className="size-3.5" /> 导出 Markdown
									</a>
									<Link
										href="/chat/new?mode=practice"
										className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-[14.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
									>
										<TargetIcon className="size-3.5 text-[var(--accent-primary)]" /> 出题检验
									</Link>
									<Link
										href="/"
										className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-[13px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
									>
										<SparklesIcon className="size-3.5" /> 去问一道题
									</Link>
								</div>
							</section>
						)}
					</div>
				</div>
			</article>

			{/* Right column: Tiled learner memory & stuck-point cards (2xl+ so 1280/1440 reading width stays spacious) */}
			<aside
				data-print-hidden="true"
				className="hidden border-l border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5 2xl:sticky 2xl:top-6 2xl:block 2xl:max-h-[calc(100dvh-3rem)] 2xl:self-start 2xl:overflow-y-auto"
			>
				<div className="flex items-center justify-between gap-2 pb-3.5">
					<div>
						<h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
							学习记忆与卡点
						</h2>
						<p className="lh-tabular mt-0.5 font-mono text-[12px] text-[var(--text-muted)]">
							{rankedMemory.stuckCount} 个卡点 · {rankedMemory.items.length} 条记忆
						</p>
					</div>
					<Link
						href="/memory"
						className="rounded-full px-2.5 py-1 text-[12.5px] font-medium text-[var(--accent-primary)] transition-colors hover:bg-[var(--bg-hover)]"
					>
						全部
					</Link>
				</div>

				{rankedMemory.items.length === 0 ? (
					<div className="rounded-[12px] bg-[var(--bg-canvas)] px-4 py-6 text-center">
						<p className="text-[13.5px] font-medium text-[var(--text-primary)]">还没有记录的卡点</p>
						<p className="mt-1.5 text-[13px] leading-5 text-[var(--text-secondary)]">
							阅读时遇到模糊概念，可回到工作台追问，或前往学习记忆手动记录。
						</p>
						<Link
							href="/memory"
							className="mt-3 inline-flex items-center gap-1 rounded-full bg-[var(--bg-elevated)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
						>
							打开学习记忆 <ArrowRightIcon className="size-3.5" />
						</Link>
					</div>
				) : (
					<div className="space-y-3">
						{rankedMemory.items.map(({ entry, related }) => {
							const tone = KIND_ACCENT[entry.kind];
							const pct = Math.max(0, Math.min(100, Math.round(entry.confidence * 100)));
							const isStuck = entry.kind === "weakness" || entry.kind === "misconception";
							return (
								<article
									key={entry.id}
									className="overflow-hidden rounded-[12px] bg-[var(--bg-canvas)] transition-colors hover:bg-[var(--bg-hover)]"
								>
									<div className="p-4">
										<div className="flex items-center justify-between gap-2">
											<span
												className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium"
												style={{ backgroundColor: tone.badgeBg, color: tone.badgeText }}
											>
												<span className="size-1.5 rounded-full" style={{ backgroundColor: tone.bar }} />
												{MEMORY_KIND_LABEL[entry.kind]}
											</span>
											{related && (
												<span className="font-mono text-[12px] text-[var(--accent-primary)]">相关</span>
											)}
										</div>

										<h3 className="mt-2.5 text-[14px] font-medium leading-[1.5] text-[var(--text-primary)]">
											{entry.title}
										</h3>
										<p className="mt-1 line-clamp-3 text-[13.5px] leading-[1.55] text-[var(--text-secondary)]">
											{entry.detail}
										</p>

										<div className="mt-3">
											<div className="flex items-center justify-between text-[13px] text-[var(--text-muted)]">
												<span>{entry.kind === "strength" ? "把握程度" : "记录置信度"}</span>
												<span className="lh-tabular font-mono">{pct}%</span>
											</div>
											<div className="mt-1 h-[2px] w-full overflow-hidden rounded-full bg-[var(--border-hairline)]">
												<div
													className="h-full"
													style={{ width: `${pct}%`, backgroundColor: tone.bar }}
												/>
											</div>
										</div>

										<div className="mt-3 flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5 text-[13px]">
											<Link
												href="/memory"
												className="text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
											>
												查看记录
											</Link>
											<Link
												href={isStuck ? "/chat/new?mode=practice" : "/"}
												className="inline-flex items-center gap-0.5 font-medium text-[var(--accent-primary)] hover:underline"
											>
												{isStuck ? "去巩固" : "去提问"} <ArrowRightIcon className="size-3" />
											</Link>
										</div>
									</div>
								</article>
							);
						})}
					</div>
				)}
			</aside>
		</div>
	);
}

function Block({ block }: { block: HandbookBlock }) {
	const [revealed, setRevealed] = useState(false);
	const [selectedOption, setSelectedOption] = useState<string | null>(null);
	const [cardIndex, setCardIndex] = useState(0);
	const [cardFlipped, setCardFlipped] = useState(false);

	if (block.type === "callout") {
		const tone =
			block.tone === "warning"
				? {
						accent: "var(--semantic-stuck)",
						bg: "var(--semantic-stuck-bg)",
						label: "容易错",
					}
				: block.tone === "success"
					? {
							accent: "var(--semantic-mastered)",
							bg: "var(--semantic-mastered-bg)",
							label: "核心结论",
						}
					: {
							accent: "var(--accent-primary)",
							bg: "var(--bg-elevated)",
							label: "提示",
						};
		return (
			<aside
				data-print-content="true"
				className="rounded-[10px] border border-[var(--border-hairline)] px-4 py-3.5"
				style={{
					borderLeftWidth: "3px",
					borderLeftColor: tone.accent,
					backgroundColor: tone.bg,
				}}
			>
				<div
					className="flex items-center gap-2 text-[13px] font-semibold tracking-[0.02em]"
					style={{ color: tone.accent }}
				>
					<span className="size-1.5 rounded-full" style={{ backgroundColor: tone.accent }} />
					{tone.label}
				</div>
				{block.title && (
					<p className="mt-1.5 text-[15px] font-semibold text-[var(--text-primary)]">{block.title}</p>
				)}
				{block.body && (
					<div className="lh-prose mt-1 text-[15.5px] leading-[1.78] text-[var(--text-primary)]">
						<HostMarkdown text={block.body} />
					</div>
				)}
			</aside>
		);
	}

	if (block.type === "quiz") {
		const answerKey = normalizeAnswerKey(block.answer);
		const options = block.options ?? [];
		const picked = selectedOption !== null;
		const isCorrect = picked && answerKey !== null && selectedOption.toUpperCase() === answerKey;
		const showAnswer = revealed || picked;

		return (
			<div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5">
				<div className="flex items-center justify-between gap-2">
					<p className="text-[13px] font-semibold tracking-[0.02em] text-[var(--accent-primary)]">检查题</p>
					{picked && (
						<span
							className="inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[13px] font-medium"
							style={{
								backgroundColor: isCorrect ? "var(--semantic-mastered-bg)" : "var(--semantic-stuck-bg)",
								color: isCorrect ? "var(--semantic-mastered)" : "var(--semantic-stuck)",
							}}
						>
							{isCorrect ? <CheckCircle2Icon className="size-3.5" /> : <XCircleIcon className="size-3.5" />}
							{isCorrect ? "选对了" : "再核对一下"}
						</span>
					)}
				</div>

				<p className="mt-2.5 text-[16px] font-medium leading-[1.68] text-[var(--text-primary)]">
					{block.question ?? block.title}
				</p>

				<div className="mt-4 space-y-2" role="group" aria-label="检查题选项">
					{options.map((option) => {
						const key = option.label.trim().toUpperCase();
						const isSelected = selectedOption === key;
						const optionIsRight = answerKey !== null && key === answerKey;
						let borderColor = "var(--border-hairline)";
						let bgColor = "var(--bg-canvas)";
						let badgeBg = "var(--bg-elevated)";
						let badgeColor = "var(--text-secondary)";

						if (showAnswer && optionIsRight) {
							borderColor = "var(--semantic-mastered)";
							bgColor = "var(--semantic-mastered-bg)";
							badgeBg = "var(--semantic-mastered)";
							badgeColor = "var(--bg-canvas)";
						} else if (isSelected && !optionIsRight) {
							borderColor = "var(--semantic-stuck)";
							bgColor = "var(--semantic-stuck-bg)";
							badgeBg = "var(--semantic-stuck)";
							badgeColor = "var(--bg-canvas)";
						} else if (isSelected) {
							borderColor = "var(--accent-primary)";
						}

						return (
							<button
								key={option.label}
								type="button"
								onClick={() => setSelectedOption(key)}
								aria-pressed={isSelected}
								className="flex w-full items-start gap-2.5 rounded-[8px] border px-3 py-2.5 text-left text-[14.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
								style={{ borderColor, backgroundColor: bgColor }}
							>
								<span
									className="lh-tabular mt-0.5 grid size-5 shrink-0 place-items-center rounded-[6px] font-mono text-[13px] font-medium"
									style={{ backgroundColor: badgeBg, color: badgeColor }}
								>
									{option.label}
								</span>
								<span className="leading-6">{option.text}</span>
							</button>
						);
					})}
				</div>

				<div className="mt-4 flex flex-wrap items-center justify-between gap-2">
					<button
						type="button"
						onClick={() => setRevealed((open) => !open)}
						className="text-[13px] font-medium text-[var(--accent-primary)] transition-opacity hover:opacity-80"
					>
						{showAnswer ? "收起解析" : "先自己想，再点开答案"}
					</button>
					{picked && (
						<button
							type="button"
							onClick={() => {
								setSelectedOption(null);
								setRevealed(false);
							}}
							className="text-[13.5px] text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
						>
							重置作答
						</button>
					)}
				</div>

				{showAnswer && (
					<div
						className="mt-3 rounded-[8px] border border-[var(--border-hairline)] px-3.5 py-3 text-[15px] leading-[1.7] text-[var(--text-primary)]"
						style={{
							borderLeftWidth: "3px",
							borderLeftColor: "var(--semantic-mastered)",
							backgroundColor: "var(--semantic-mastered-bg)",
						}}
					>
						<p>
							<strong className="font-semibold">参考答案：</strong>
							<span className="lh-tabular font-mono">{block.answer}</span>
						</p>
						{block.explanation && (
							<div className="lh-prose mt-1 text-[var(--text-primary)]">
								<HostMarkdown text={block.explanation} />
							</div>
						)}
					</div>
				)}
			</div>
		);
	}

	if (block.type === "flashcards") {
		const cards = block.cards ?? [];
		if (cards.length === 0) return null;
		const safeIndex = Math.min(cardIndex, cards.length - 1);
		const current = cards[safeIndex]!;

		return (
			<div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5">
				<div className="flex items-center justify-between gap-3">
					<h3 className="text-[13px] font-semibold tracking-[0.02em] text-[var(--text-secondary)]">
						{block.title || "记忆卡片"}
					</h3>
					<span className="lh-tabular font-mono text-[13.5px] text-[var(--text-muted)]">
						{safeIndex + 1} / {cards.length}
					</span>
				</div>

				<button
					type="button"
					onClick={() => setCardFlipped((v) => !v)}
					className="mt-3.5 flex min-h-[124px] w-full flex-col justify-between rounded-[10px] border bg-[var(--bg-canvas)] p-5 text-left transition-colors hover:border-[var(--border-strong)]"
					style={{
						borderColor: cardFlipped ? "var(--accent-primary)" : "var(--border-hairline)",
						borderTopWidth: cardFlipped ? "2px" : "1px",
					}}
				>
					<div className="flex w-full items-center justify-between text-[13px] font-medium tracking-[0.02em] text-[var(--text-muted)]">
						<span>{cardFlipped ? "背面 · 答案" : "正面 · 提示"}</span>
						<span>点击翻面</span>
					</div>
					<p className="mt-3 text-[15.5px] leading-[1.75] text-[var(--text-primary)]">
						{cardFlipped ? current.back : current.front}
					</p>
				</button>

				{cards.length > 1 && (
					<div className="mt-3 flex items-center justify-between gap-2">
						<button
							type="button"
							onClick={() => {
								setCardIndex((prev) => (prev - 1 + cards.length) % cards.length);
								setCardFlipped(false);
							}}
							className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[13.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
						>
							<ChevronLeftIcon className="size-3.5" /> 上一张
						</button>
						<div className="flex items-center gap-1.5" role="tablist" aria-label="切换记忆卡片">
							{cards.map((card, i) => (
								<button
									key={`${card.front}-${i}`}
									type="button"
									role="tab"
									aria-selected={i === safeIndex}
									aria-label={`第 ${i + 1} 张卡片`}
									onClick={() => {
										setCardIndex(i);
										setCardFlipped(false);
									}}
									className="h-1.5 rounded-full transition-colors"
									style={{
										width: i === safeIndex ? "18px" : "6px",
										backgroundColor: i === safeIndex ? "var(--accent-primary)" : "var(--border-strong)",
									}}
								/>
							))}
						</div>
						<button
							type="button"
							onClick={() => {
								setCardIndex((prev) => (prev + 1) % cards.length);
								setCardFlipped(false);
							}}
							className="inline-flex items-center gap-1 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[13.5px] text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
						>
							下一张 <ChevronRightIcon className="size-3.5" />
						</button>
					</div>
				)}
			</div>
		);
	}

	if (block.type === "figure") {
		const items = block.items ?? [];
		return (
			<figure className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5">
				{block.title && (
					<figcaption className="text-[15px] font-semibold text-[var(--text-primary)]">
						{block.title}
					</figcaption>
				)}
				<ol className="mt-4 flex flex-wrap items-center gap-2">
					{items.map((item, index) => (
						<li key={`${item}-${index}`} className="flex items-center gap-2">
							<span className="inline-flex items-center gap-2 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] font-medium text-[var(--text-primary)]">
								<span className="lh-tabular font-mono text-[13px] text-[var(--text-muted)]">
									{String(index + 1).padStart(2, "0")}
								</span>
								<span>{item}</span>
							</span>
							{index < items.length - 1 && (
								<ArrowRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-[var(--text-muted)]" />
							)}
						</li>
					))}
				</ol>
				{block.body && (
					<div className="lh-prose mt-3.5 text-[15px] leading-[1.75] text-[var(--text-secondary)]">
						<HostMarkdown text={block.body} />
					</div>
				)}
			</figure>
		);
	}

	return (
		<section>
			{block.title && (
				<h3 className="font-title text-[20px] font-semibold leading-[1.35] tracking-[-0.02em] text-[var(--text-primary)]">
					{block.title}
				</h3>
			)}
			{block.body && (
				<div className="lh-prose mt-2.5 text-[16.5px] leading-[1.82] text-[var(--text-primary)]">
					<HostMarkdown text={block.body} />
				</div>
			)}
			{block.items && block.items.length > 0 && (
				<ul className="mt-3.5 space-y-2">
					{block.items.map((item, index) => (
						<li key={`${item}-${index}`} className="flex gap-2.5 text-[15.5px] leading-[1.78] text-[var(--text-primary)]">
							<span className="mt-[12px] size-1.5 shrink-0 rounded-full bg-[var(--accent-primary)]" />
							<span>{item}</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
