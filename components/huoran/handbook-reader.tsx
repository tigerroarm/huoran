"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	AlertCircleIcon,
	ArrowLeftIcon,
	ArrowRightIcon,
	BookMarkedIcon,
	CheckCircle2Icon,
	CheckIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	DownloadIcon,
	EyeIcon,
	EyeOffIcon,
	Loader2Icon,
	PauseIcon,
	PlayIcon,
	PrinterIcon,
	RefreshCwIcon,
	RotateCcwIcon,
	SparklesIcon,
	TargetIcon,
	XCircleIcon,
} from "lucide-react";
import { HostMarkdown, InlineHostMarkdown } from "@/components/host-markdown";
import { ConfirmInline } from "@/components/huoran/confirm-inline";
import {
	MISTAKES_ENTRY_HREF,
	PRACTICE_ENTRY_HREF,
	buildHandbookQuizTarget,
	formatOptionLabel,
	resolveOfflineOptionIndex,
	useQuizEvidenceController,
} from "@/components/huoran/quiz-evidence";
import { Button } from "@/components/ui/button";
import {
	LEARNING_STAGE_LABEL,
	MEMORY_KIND_LABEL,
	type HandbookBlock,
	type HandbookChapter,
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
	// 已被结构化练习推翻的旧结论只作此前记录展示，不参与当前卡点与记忆排序。
	const topicTokens = tokenizeText(topicText);
	const scored = entries.filter((entry) => !entry.supersededByPractice).map((entry) => {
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

export function HandbookReader({
	initial,
	memory,
}: {
	initial: HandbookRecord;
	memory?: LearnerMemory;
}) {
	// A reopened or different handbook never inherits consent to keep writing.
	return <HandbookReaderContent key={initial.id} initial={initial} memory={memory} />;
}

function HandbookReaderContent({ initial, memory }: { initial: HandbookRecord; memory?: LearnerMemory }) {
	const [record, setRecord] = useState(initial);
	const [working, setWorking] = useState(false);
	const [autoContinue, setAutoContinue] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [activeChapter, setActiveChapter] = useState(0);
	const running = useRef(false);
	const abortRef = useRef<AbortController | null>(null);

	const total = record.outline.length;
	const done = record.chapters.length;
	const ready = done >= total;
	const progressPct = total > 0 ? Math.round((done / total) * 100) : 0;
	const skeletonCount = record.chapters.filter((chapter) => chapter.generatedBy === "template").length;
	const failureMessage = error
		?? record.failure?.message
		?? record.error
		?? (record.status === "failed" ? "讲义生成没有完成，已完成的章节仍可阅读，请重试。" : null);
	// 生成中/自动续写中隐藏旧失败，重试开始后进度与按钮状态立即回到写作态。
	const displayError = working || autoContinue ? null : failureMessage;
	const failedCurrentChapter = !ready && !working && !autoContinue && Boolean(displayError);
	const statusText = autoContinue
		? "每章完成后保存"
		: working
			? "本章完成后暂停"
			: record.failure?.code === "cancelled"
				? "已取消本次生成，已完成章节仍可阅读"
				: record.status === "failed" || displayError
					? "上次未完成，已完成章节仍可阅读"
					: done === 0
						? "目录已就绪，开始后逐章生成"
						: "已暂停，已完成章节仍可阅读";

	const rankedMemory = useMemo(
		() => rankMemoryEntries(memory?.entries ?? [], `${record.topic} ${record.title}`),
		[memory?.entries, record.topic, record.title],
	);
	const previousMemory = useMemo(
		() => (memory?.entries ?? [])
			.filter((entry) => Boolean(entry.supersededByPractice))
			.sort((a, b) => (b.supersededByPractice?.at ?? 0) - (a.supersededByPractice?.at ?? 0)),
		[memory?.entries],
	);

	const generate = async () => {
		if (running.current) return;
		running.current = true;
		setWorking(true);
		setError(null);
		const controller = new AbortController();
		abortRef.current = controller;
		try {
			const response = await fetch(`/api/huoran/handbooks/${record.id}/chapters`, {
				method: "POST",
				signal: controller.signal,
			});
			const data = await response.json() as { handbook?: HandbookRecord; added?: boolean; pending?: boolean; error?: string };
			if (!response.ok || !data.handbook) {
				setAutoContinue(false);
				setError(data.error ?? "这一章没写出来。可以再试一次。");
				return;
			}
			if (data.handbook.status === "failed") {
				setAutoContinue(false);
				setRecord(data.handbook);
				setError(data.handbook.failure?.message ?? data.handbook.error ?? "这一章没写出来。可以再试一次。");
				return;
			}
			if (data.pending) {
				setAutoContinue(false);
				setRecord(data.handbook);
				setError("这一章还在写。稍等一下再试。");
				return;
			}
			setRecord(data.handbook);
		} catch {
			if (controller.signal.aborted) {
				const failure = {
					code: "cancelled" as const,
					stage: "chapter" as const,
					message: "已取消本次生成，已完成的章节仍然保留。",
					retryable: true,
					at: new Date().toISOString(),
				};
				setAutoContinue(false);
				setError(failure.message);
				setRecord((previous) => previous.status === "ready"
					? previous
					: { ...previous, status: "failed", failure, error: failure.message });
				return;
			}
			setAutoContinue(false);
			setError("网络断了，写到一半的内容还在。");
		} finally {
			if (abortRef.current === controller) abortRef.current = null;
			running.current = false;
			setWorking(false);
		}
	};

	const cancelGeneration = () => {
		setAutoContinue(false);
		const controller = abortRef.current;
		if (controller) controller.abort();
	};

	useEffect(() => {
		if (!autoContinue || ready || error || working) return;
		void generate();
		// Only explicit consent in the current reader allows another chapter.
	}, [record.chapters.length, ready, error, working, autoContinue]);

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
		if (running.current) return;
		running.current = true;
		setWorking(true);
		setAutoContinue(false);
		setError(null);
		const controller = new AbortController();
		abortRef.current = controller;
		try {
			const rewritten = await fetch(`/api/huoran/handbooks/${record.id}/chapters`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ index }),
				signal: controller.signal,
			});
			if (!rewritten.ok) {
				const failureBody = await rewritten.json().catch(() => null) as { error?: string } | null;
				setError(failureBody?.error ?? "没能从这一章重写。已经写好的内容还在。");
				return;
			}
			const response = await fetch(`/api/huoran/handbooks/${record.id}`, { signal: controller.signal });
			if (!response.ok) {
				setError("重写已经开始，但没能重新读到这本讲义。");
				return;
			}
			const data = await response.json() as { handbook?: HandbookRecord };
			if (data.handbook) {
				setRecord(data.handbook);
				if (data.handbook.status === "failed" || data.handbook.failure) {
					setAutoContinue(false);
					setError(data.handbook.failure?.message ?? data.handbook.error ?? "没能从这一章重写。已经写好的内容还在。");
					return;
				}
				setError(null);
				setAutoContinue(true);
			} else {
				setError("重写已经开始，但没能重新读到这本讲义。");
			}
		} catch {
			if (controller.signal.aborted) {
				setAutoContinue(false);
				setError("已取消本次生成，已完成的章节仍然保留。");
				return;
			}
			setError("网络断了，已保存的内容还在。");
		} finally {
			if (abortRef.current === controller) abortRef.current = null;
			running.current = false;
			setWorking(false);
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

					{!ready && (
						<div data-print-hidden="true" className="mt-4 flex flex-col gap-2">
							<Button
								type="button"
								variant={autoContinue ? "outline" : "default"}
								size="sm"
								disabled={!autoContinue && working}
								onClick={() => {
									if (autoContinue) setAutoContinue(false);
									else {
										setError(null);
										setAutoContinue(true);
									}
								}}
							>
								{autoContinue ? <PauseIcon /> : <PlayIcon />}
								{autoContinue ? "暂停写作" : done === 0 ? "开始写作" : "继续写作"}
							</Button>
							{(working || autoContinue) && (
								<Button type="button" variant="outline" size="sm" onClick={cancelGeneration}>
									<XCircleIcon />
									取消生成
								</Button>
							)}
							<span role="status" className="text-xs text-[var(--text-secondary)]">
								{statusText}
							</span>
						</div>
					)}

					<ol className="mt-4 space-y-1">
						{record.outline.map((item, index) => {
							const written = index < done;
							const generatingThis = index === done && working;
							const failedThis = !written && index === done && record.status === "failed" && !working;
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
									<InlineHostMarkdown text={item.title} className="min-w-0 flex-1 leading-[1.45]" />
									<span
										className="mt-1.5 size-1.5 shrink-0 rounded-full"
										style={{
											backgroundColor: isActive
												? "var(--accent-primary)"
												: written
													? "var(--semantic-mastered)"
													: generatingThis
														? "var(--accent-primary)"
														: failedThis
															? "var(--semantic-stuck)"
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
						<div
							role="heading"
							aria-level={1}
							className="font-title mt-3.5 text-[30px] font-semibold leading-[1.2] tracking-[-0.02em] text-[var(--text-primary)] md:text-[38px]"
						>
							<InlineHostMarkdown text={record.title} />
						</div>
						<div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13.5px] text-[var(--text-secondary)]">
							{record.audience && <span>适用读者：{record.audience}</span>}
							<span className="lh-tabular font-mono text-[13.5px] text-[var(--text-muted)]">
								{done} / {total} 章
							</span>
						</div>

					</header>

					{displayError && (
						<div
							role="alert"
							data-testid="handbook-failure"
							className="mt-6 rounded-[10px] border border-[var(--semantic-stuck)]/40 bg-[var(--semantic-stuck-bg)] px-4 py-3 text-[13.5px] text-[var(--text-primary)]"
						>
							<p className="text-[var(--semantic-stuck)]">{displayError}</p>
							{!ready && (
								<p className="mt-1 text-sm text-[var(--text-secondary)]">
									第 {done + 1} 章《{record.outline[done]?.title ?? ""}》尚未完成，已完成 {done} / {total} 章仍可阅读。
								</p>
							)}
							{!ready && (
								<button
									type="button"
									onClick={() => {
										setError(null);
										setAutoContinue(true);
									}}
									className="mt-2 text-[13px] font-medium text-[var(--accent-primary)] underline underline-offset-4"
								>
									重试本章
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
										<div
											role="heading"
											aria-level={2}
											className="font-title mt-2 text-[24px] font-semibold leading-[1.3] tracking-[-0.02em] text-[var(--text-primary)] md:text-[28px]"
										>
											<InlineHostMarkdown text={chapter.title} />
										</div>
										{chapter.goal && (
											<div className="mt-2.5 border-l-2 border-[var(--accent-primary)] pl-3 text-[15px] leading-[1.7] text-[var(--text-secondary)]">
												本章目标：<InlineHostMarkdown text={chapter.goal} />
											</div>
										)}
									</div>
								</div>

								<div className="mt-7 space-y-6">
									{chapter.blocks.map((block) => (
										<Block
											key={`${record.id}:${chapter.id}:${block.id}`}
											handbookId={record.id}
											chapter={chapter}
											block={block}
										/>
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
									{!working && (!autoContinue || ready) && <ConfirmInline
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
									/>}
								</footer>
							</section>
						))}

						{!ready && (
							<section data-print-hidden="true" className="rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-elevated)] px-6 py-8">
								<div className="flex items-center gap-2 text-[13px] font-medium text-[var(--text-primary)]">
									{working || autoContinue
										? <Loader2Icon className="size-4 animate-spin text-[var(--accent-primary)]" />
										: failedCurrentChapter
											? <AlertCircleIcon className="size-4 text-[var(--semantic-stuck)]" />
											: <PauseIcon className="size-4 text-[var(--text-muted)]" />}
									{working
										? `正在撰写第 ${done + 1} 章：${record.outline[done]?.title ?? ""}`
										: autoContinue
											? "准备撰写下一章…"
											: failedCurrentChapter
												? `第 ${done + 1} 章尚未完成：${record.outline[done]?.title ?? ""}`
												: "尚未生成的章节"}
								</div>
								<p className="mt-2 text-[13px] text-[var(--text-secondary)]">
									{working || autoContinue
										? "每写完一章会自动保存。暂停会在当前章写完后生效；取消生成会立即中止当前请求。"
										: failedCurrentChapter
											? "已完成的章节会保留；点击“重试本章”或“继续写作”会从这一章继续。"
											: "已完成的章节会保留；点击上方写作按钮才会继续生成。"}
								</p>
								{(working || autoContinue) && <div className="mt-5 space-y-2.5">
									<div className="h-2.5 w-3/4 rounded bg-[var(--border-hairline)]" />
									<div className="h-2.5 w-full rounded bg-[var(--border-hairline)]" />
									<div className="h-2.5 w-5/6 rounded bg-[var(--border-hairline)]" />
								</div>}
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
						<p className="lh-tabular mt-0.5 font-mono text-xs text-[var(--text-muted)]">
							{rankedMemory.stuckCount} 个当前卡点 · {rankedMemory.items.length} 条当前记忆
							{previousMemory.length > 0 ? ` · ${previousMemory.length} 条此前记录` : ""}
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
					previousMemory.length === 0 ? (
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
					) : null
				) : (
					<div className="space-y-3">
						{rankedMemory.items.map(({ entry, related }) => {
							const tone = KIND_ACCENT[entry.kind];
							const isStuck = entry.kind === "weakness" || entry.kind === "misconception";
							return (
								<article
									key={entry.id}
									data-testid="handbook-memory-card"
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

										<dl className="mt-3 space-y-1 border-t border-[var(--border-hairline)] pt-2.5 text-xs">
											<div className="flex items-start justify-between gap-2">
												<dt className="shrink-0 text-[var(--text-muted)]">来源</dt>
												<dd className="min-w-0 text-right font-medium text-[var(--text-primary)]">
													{memorySourceLabel(entry)}
													{entry.sourceChatId && (
														<Link
															href={`/chat/${entry.sourceChatId}`}
															className="ml-1.5 font-normal text-[var(--accent-primary)] hover:underline"
														>
															来自学习会话
														</Link>
													)}
												</dd>
											</div>
											<div className="flex items-start justify-between gap-2">
												<dt className="shrink-0 text-[var(--text-muted)]">我的确认</dt>
												<dd className="text-right font-medium text-[var(--text-primary)]">
													{isLearnerConfirmed(entry) ? "已确认" : "还没确认"}
												</dd>
											</div>
											<div className="flex items-start justify-between gap-2">
												<dt className="shrink-0 text-[var(--text-muted)]">练习表现</dt>
												<dd className="text-right font-medium text-[var(--text-primary)]">
													{practiceSummary(entry)}
												</dd>
											</div>
										</dl>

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

				{previousMemory.length > 0 && (
					<section
						data-testid="handbook-previous-section"
						className="mt-4 space-y-2.5 border-t border-[var(--border-hairline)] pt-4"
					>
						<div>
							<h3 className="text-sm font-semibold text-[var(--text-primary)]">此前记录</h3>
							<p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">
								已被最新练习推翻，不再作为当前记忆，也不会用于讲义；仍可在学习记忆查看、修改或删除。
							</p>
						</div>
						{previousMemory.map((entry) => {
							const practice = entry.supersededByPractice;
							return (
								<article
									key={entry.id}
									data-testid="handbook-previous-record"
									className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5"
								>
									<div className="flex items-center justify-between gap-2">
										<span
											className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium"
											style={{ backgroundColor: "var(--bg-canvas)", color: "var(--text-secondary)" }}
										>
											<span className="size-1.5 rounded-full" style={{ backgroundColor: "var(--border-strong)" }} />
											此前记录 · {MEMORY_KIND_LABEL[entry.kind]}
										</span>
										{entry.history && entry.history.length > 0 && (
											<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
												更早 {entry.history.length} 条
											</span>
										)}
									</div>
									<h4 className="mt-2 text-sm font-medium leading-5 text-[var(--text-primary)]">
										{entry.title}
									</h4>
									<p className="mt-1 line-clamp-2 text-xs leading-5 text-[var(--text-secondary)]">
										{entry.detail}
									</p>
									{practice && (
										<p className="mt-2 text-xs leading-5 text-[var(--text-secondary)]">
											最新练习：<span className="font-medium text-[var(--text-primary)]">{LEARNING_STAGE_LABEL[practice.stage]}</span>
											{" · "}
											<span className="lh-tabular font-mono text-[var(--text-muted)]">
												{formatTimestamp(practice.at)}
											</span>
										</p>
									)}
									{practice?.reason && (
										<p className="mt-1 text-xs leading-5 text-[var(--text-muted)]">{practice.reason}</p>
									)}
									<div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2">
										<span className="text-xs text-[var(--text-muted)]">
											来源：{memorySourceLabel(entry)} · 我的确认：{isLearnerConfirmed(entry) ? "此前确认过" : "还没确认"}
										</span>
										<Link href="/memory" className="text-xs font-medium text-[var(--accent-primary)] hover:underline">
											修改或删除
										</Link>
									</div>
								</article>
							);
						})}
					</section>
				)}
			</aside>
		</div>
	);
}

function HandbookQuizBlock({
	handbookId,
	chapter,
	block,
}: {
	handbookId: string;
	chapter: HandbookChapter;
	block: HandbookBlock;
}) {
	const options = useMemo(() => block.options ?? [], [block.options]);
	const hasOptions = options.length > 0;
	// 仅在有效章节与有效块下构建真实提交目标，防止向服务端提交空 ID 或占位章节。
	const target = useMemo(
		() => buildHandbookQuizTarget(handbookId, chapter, block.id),
		[handbookId, chapter, block.id],
	);
	const contextKey = `${handbookId}:${chapter.id}:${chapter.index}:${block.id}:${block.question ?? block.title ?? ""}:${options.length}`;
	const quiz = useQuizEvidenceController({
		contextKey,
		target,
		optionCount: options.length,
	});

	const offlineAnswerIndex = useMemo(
		() => resolveOfflineOptionIndex(block.answer, options),
		[block.answer, options],
	);
	const isOfflineChecked = quiz.attempt === null && (quiz.ungraded || quiz.offlineOnly) && quiz.explanationOpen;
	const offlineSelectedCorrect =
		isOfflineChecked && quiz.selectedIndex !== null && offlineAnswerIndex !== null
			? quiz.selectedIndex === offlineAnswerIndex
			: null;
	const authoritativeAnswerIndex = quiz.attempt !== null
		? quiz.attempt.answer
		: isOfflineChecked
			? offlineAnswerIndex
			: null;
	const resolvedAnswerText = quiz.attempt !== null
		? formatOptionLabel(quiz.attempt.answer, options[quiz.attempt.answer]?.label)
		: block.answer;
	const resolvedExplanation = quiz.attempt !== null
		? (quiz.attempt.explanation || block.explanation)
		: block.explanation;
	const hasAnyReference = Boolean(resolvedAnswerText || resolvedExplanation);
	const actionRetry = quiz.retryAction?.surface === "actions" ? quiz.retryAction : null;
	const alertRetry = quiz.retryAction?.surface === "alert" ? quiz.retryAction : null;

	return (
		<div
			data-testid="handbook-quiz-block"
			className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-xs font-semibold text-[var(--accent-primary)]">检查题</p>
				{quiz.attemptFeedback ? (
					<span
						data-testid="quiz-feedback-badge"
						className="inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs font-medium"
						style={{
							backgroundColor:
								quiz.attemptFeedback.tone === "mastered"
									? "var(--semantic-mastered-bg)"
									: quiz.attemptFeedback.tone === "stuck"
										? "var(--semantic-stuck-bg)"
										: "var(--bg-canvas)",
							color:
								quiz.attemptFeedback.tone === "mastered"
									? "var(--semantic-mastered)"
									: quiz.attemptFeedback.tone === "stuck"
										? "var(--semantic-stuck)"
										: "var(--accent-primary)",
						}}
					>
						{quiz.attemptFeedback.tone === "stuck" ? (
							<XCircleIcon className="size-3.5" aria-hidden="true" />
						) : (
							<CheckCircle2Icon className="size-3.5" aria-hidden="true" />
						)}
						{quiz.attemptFeedback.badge}
					</span>
				) : offlineSelectedCorrect !== null ? (
					<span
						data-testid="quiz-offline-badge"
						className="inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-xs font-medium"
						style={{
							backgroundColor: offlineSelectedCorrect ? "var(--semantic-mastered-bg)" : "var(--semantic-stuck-bg)",
							color: offlineSelectedCorrect ? "var(--semantic-mastered)" : "var(--semantic-stuck)",
						}}
					>
						{offlineSelectedCorrect ? (
							<CheckCircle2Icon className="size-3.5" aria-hidden="true" />
						) : (
							<XCircleIcon className="size-3.5" aria-hidden="true" />
						)}
						{offlineSelectedCorrect ? "本地核对：正确（未记入证据）" : "本地核对：需核对（未记入证据）"}
					</span>
				) : quiz.viewedRecorded ? (
					<span
						data-testid="quiz-viewed-badge"
						className="inline-flex items-center gap-1 rounded-sm border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]"
					>
						<EyeIcon className="size-3.5" aria-hidden="true" />
						已先看解析（再答不计独立）
					</span>
				) : null}
			</div>

			<div className="mt-2.5 text-lg font-medium text-[var(--text-primary)]">
				<InlineHostMarkdown text={block.question ?? block.title ?? ""} />
			</div>

			{hasOptions && (
				<div className="mt-4 space-y-2" role="group" aria-label="检查题选项">
					{options.map((option, index) => {
						const isSelected = quiz.selectedIndex === index;
						const optionIsRight = authoritativeAnswerIndex !== null && index === authoritativeAnswerIndex;
						const optionIsWrongPicked =
							(quiz.attempt !== null && !quiz.attempt.correct && index === quiz.attempt.choice)
							|| (isOfflineChecked && offlineSelectedCorrect === false && isSelected);
						let borderColor = "var(--border-hairline)";
						let bgColor = "var(--bg-canvas)";
						let badgeBg = "var(--bg-elevated)";
						let badgeColor = "var(--text-secondary)";

						if (optionIsRight) {
							borderColor = "var(--semantic-mastered)";
							bgColor = "var(--semantic-mastered-bg)";
							badgeBg = "var(--semantic-mastered)";
							badgeColor = "var(--bg-canvas)";
						} else if (optionIsWrongPicked) {
							borderColor = "var(--semantic-stuck)";
							bgColor = "var(--semantic-stuck-bg)";
							badgeBg = "var(--semantic-stuck)";
							badgeColor = "var(--bg-canvas)";
						} else if (isSelected) {
							borderColor = "var(--accent-primary)";
						}

						return (
							<button
								key={`${index}-${option.label}`}
								type="button"
								disabled={quiz.busy}
								onClick={() => quiz.selectOption(index)}
								aria-pressed={isSelected}
								className="flex min-h-11 w-full cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 text-left text-base text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-60"
								style={{ borderColor, backgroundColor: bgColor }}
							>
								<span
									className="lh-tabular mt-0.5 grid size-6 shrink-0 place-items-center rounded-sm font-mono text-xs font-medium"
									style={{ backgroundColor: badgeBg, color: badgeColor }}
								>
									{formatOptionLabel(index, option.label)}
								</span>
								<InlineHostMarkdown text={option.text} className="min-w-0 flex-1 leading-6" />
								{optionIsRight && (
									<CheckCircle2Icon className="mt-1 size-4 shrink-0 text-[var(--semantic-mastered)]" aria-hidden="true" />
								)}
								{optionIsWrongPicked && (
									<XCircleIcon className="mt-1 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
								)}
							</button>
						);
					})}
				</div>
			)}

			{hasOptions && (
				<div data-print-hidden="true" className="mt-3">
					<input
						type="text"
						value={quiz.reasoning}
						onChange={(event) => quiz.setReasoning(event.target.value)}
						disabled={quiz.busy}
						aria-label="作答思路（选填）"
						placeholder="写一句判断理由（选填），提交后便于复盘"
						className="min-h-11 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent-primary)] disabled:opacity-60 sm:min-h-9"
					/>
				</div>
			)}

			<div data-print-hidden="true" className="mt-4 flex flex-wrap items-center gap-2">
				{hasOptions && (
					<Button
						type="button"
						size="sm"
						className="min-h-11 sm:min-h-9"
						disabled={quiz.selectedIndex === null || quiz.busy || quiz.conflictLocked}
						onClick={() => void quiz.submitAnswer()}
					>
						{quiz.submitting && <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />}
						{quiz.submitting ? "提交中…" : quiz.attempt ? "重新提交" : "提交作答"}
					</Button>
				)}
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="min-h-11 sm:min-h-9"
					disabled={quiz.busy}
					onClick={() => void quiz.toggleExplanation()}
				>
					{quiz.viewingRequest ? (
						<Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
					) : quiz.explanationOpen ? (
						<EyeOffIcon className="size-4" aria-hidden="true" />
					) : (
						<EyeIcon className="size-4" aria-hidden="true" />
					)}
					{quiz.viewingRequest
						? "记录中…"
						: quiz.explanationOpen
							? "收起解析"
							: quiz.attempt || quiz.viewedSolution
								? "查看解析"
								: "先看解析"}
				</Button>
				{actionRetry && (
					actionRetry.kind === "review" ? (
						<Button
							asChild
							variant="ghost"
							size="sm"
							className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
						>
							<Link href={actionRetry.href}>
								<RotateCcwIcon className="size-4" aria-hidden="true" />
								重做本题
							</Link>
						</Button>
					) : (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
							disabled={quiz.busy}
							onClick={quiz.retry}
						>
							<RotateCcwIcon className="size-4" aria-hidden="true" />
							重做本题
						</Button>
					)
				)}
			</div>

			{quiz.submitError && (
				<div
					role="alert"
					className="mt-3 flex items-start gap-2 rounded-md border border-[var(--lh-error)] bg-[var(--semantic-stuck-bg)] px-3 py-2.5 text-sm text-[var(--text-primary)]"
				>
					<AlertCircleIcon className="mt-0.5 size-4 shrink-0 text-[var(--lh-error)]" aria-hidden="true" />
					<div className="min-w-0 space-y-2">
						<p>{quiz.submitError}</p>
						{alertRetry && (
							<Link
								href={alertRetry.href}
								className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] sm:min-h-8"
							>
								<RotateCcwIcon className="size-3.5" aria-hidden="true" />
								去复习页重做原题
							</Link>
						)}
					</div>
				</div>
			)}

			<div aria-live="polite" className="mt-3 space-y-3">
				{quiz.attemptFeedback && (
					<div
						data-testid="quiz-evidence-status"
						className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-3 text-sm text-[var(--text-primary)]"
					>
						<p className="font-medium">{quiz.attemptFeedback.summary}</p>
						{quiz.attempt?.error && (
							<p className="mt-1 text-sm text-[var(--semantic-stuck)]">{quiz.attempt.error}</p>
						)}
						<div data-print-hidden="true" className="mt-2.5 flex flex-wrap items-center gap-2">
							<Link
								href={PRACTICE_ENTRY_HREF}
								className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] sm:min-h-8"
							>
								<TargetIcon className="size-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
								去刷题巩固
							</Link>
							<Link
								href={MISTAKES_ENTRY_HREF}
								className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] sm:min-h-8"
							>
								查看错题本
								<ArrowRightIcon className="size-3.5" aria-hidden="true" />
							</Link>
						</div>
					</div>
				)}

				{!quiz.attemptFeedback && quiz.viewedRecorded && (
					<p
						data-testid="quiz-viewed-notice"
						className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
					>
						已记录查看解析；后续再次作答这道题时不会计为独立答对。
					</p>
				)}

				{!quiz.attemptFeedback && quiz.ungraded && (
					<div
						data-testid="quiz-ungraded-notice"
						className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
					>
						<p>此题暂不支持自动判分，未记入学习证据；以下仅展示本地参考内容。</p>
						<div data-print-hidden="true" className="mt-2 flex flex-wrap items-center gap-2">
							<Link
								href={PRACTICE_ENTRY_HREF}
								className="inline-flex min-h-11 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] sm:min-h-8"
							>
								<TargetIcon className="size-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
								去刷题巩固
							</Link>
							<Link
								href={MISTAKES_ENTRY_HREF}
								className="inline-flex min-h-11 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] sm:min-h-8"
							>
								查看错题本
							</Link>
						</div>
					</div>
				)}

				{!quiz.attemptFeedback && !quiz.ungraded && quiz.offlineOnly && quiz.explanationOpen && (
					<p
						data-testid="quiz-offline-notice"
						className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
					>
						当前讲义章节缺少有效题库定位，仅提供本地核对与解析，未记入学习证据。
					</p>
				)}

				{quiz.explanationOpen && (
					<div
						data-testid="quiz-explanation-panel"
						className="rounded-md border border-[var(--border-hairline)] border-l-2 border-l-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] px-3.5 py-3 text-base text-[var(--text-primary)]"
					>
						{hasAnyReference ? (
							<>
								{resolvedAnswerText && (
									<div>
										<strong className="font-semibold">参考答案：</strong>
										<InlineHostMarkdown text={resolvedAnswerText} className="lh-tabular font-mono" />
									</div>
								)}
								{resolvedExplanation && (
									<div className="lh-prose mt-1 text-[var(--text-primary)]">
										<HostMarkdown text={resolvedExplanation} />
									</div>
								)}
							</>
						) : (
							<p className="text-sm text-[var(--text-secondary)]">
								此题未附参考答案或解析，仅作自检参考，未记入学习证据。
							</p>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

function Block({
	handbookId,
	chapter,
	block,
}: {
	handbookId: string;
	chapter: HandbookChapter;
	block: HandbookBlock;
}) {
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
					<div className="mt-1.5 text-[15px] font-semibold text-[var(--text-primary)]">
						<InlineHostMarkdown text={block.title} />
					</div>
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
		return <HandbookQuizBlock handbookId={handbookId} chapter={chapter} block={block} />;
	}

	if (block.type === "flashcards") {
		const cards = block.cards ?? [];
		if (cards.length === 0) return null;
		const safeIndex = Math.min(cardIndex, cards.length - 1);
		const current = cards[safeIndex]!;

		return (
			<div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5">
				<div className="flex items-center justify-between gap-3">
					<div
						role="heading"
						aria-level={3}
						className="text-[13px] font-semibold tracking-[0.02em] text-[var(--text-secondary)]"
					>
						<InlineHostMarkdown text={block.title || "记忆卡片"} />
					</div>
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
					<div className="mt-3 text-[15.5px] leading-[1.75] text-[var(--text-primary)]">
						<InlineHostMarkdown text={cardFlipped ? current.back : current.front} />
					</div>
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
						<InlineHostMarkdown text={block.title} />
					</figcaption>
				)}
				<ol className="mt-4 flex flex-wrap items-center gap-2">
					{items.map((item, index) => (
						<li key={`${item}-${index}`} className="flex items-center gap-2">
							<div className="inline-flex items-center gap-2 rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] font-medium text-[var(--text-primary)]">
								<span className="lh-tabular font-mono text-[13px] text-[var(--text-muted)]">
									{String(index + 1).padStart(2, "0")}
								</span>
								<InlineHostMarkdown text={item} />
							</div>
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
				<div
					role="heading"
					aria-level={3}
					className="font-title text-[20px] font-semibold leading-[1.35] tracking-[-0.02em] text-[var(--text-primary)]"
				>
					<InlineHostMarkdown text={block.title} />
				</div>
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
							<InlineHostMarkdown text={item} className="min-w-0" />
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function isLearnerConfirmed(entry: LearnerMemoryEntry): boolean {
	return entry.confirmedByLearner === true || entry.source === "learner" || entry.evidence?.source === "learner";
}

function memorySourceLabel(entry: LearnerMemoryEntry): string {
	if (entry.source === "answer" || entry.evidence?.source === "answer") return "练习作答";
	if (isLearnerConfirmed(entry)) return "你记下的";
	return "模型观察";
}

function practiceSummary(entry: LearnerMemoryEntry): string {
	const practice = entry.supersededByPractice;
	if (practice) {
		return `最新练习：${LEARNING_STAGE_LABEL[practice.stage]} · ${formatTimestamp(practice.at)}`;
	}
	const evidence = entry.evidence;
	if (evidence) {
		const outcome = evidence.outcome === "correct" ? "答对" : evidence.outcome === "incorrect" ? "答错" : "有练习记录";
		const at = evidence.at ? formatTimestamp(Date.parse(evidence.at)) : "";
		return at ? `${outcome} · ${at}` : outcome;
	}
	if (entry.source === "answer") return "有练习记录";
	return "还没有练习记录";
}

function formatTimestamp(ms: number): string {
	if (!Number.isFinite(ms)) return "";
	const date = new Date(ms);
	if (Number.isNaN(date.getTime())) return "";
	try {
		return new Intl.DateTimeFormat("zh-CN", {
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).format(date);
	} catch {
		return date.toISOString().slice(0, 16).replace("T", " ");
	}
}
