"use client";

import { useState } from "react";
import {
	ArrowRightIcon,
	BookOpenIcon,
	CheckIcon,
	CircleHelpIcon,
	Layers3Icon,
	LightbulbIcon,
	QuoteIcon,
	SparklesIcon,
} from "lucide-react";
import type { ArtifactPartProps, StudyUiBlock, StudyUiSpec } from "@/src/core";
import { normalizeStudyUi } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { ChatActionsContext } from "@/components/chat";
import { useContext } from "react";
import { cn } from "@/lib/utils";

const BLOCK_LABEL: Record<StudyUiBlock["type"], string> = {
	explain: "讲解",
	steps: "拆步骤",
	compare: "对照",
	formula: "公式",
	timeline: "时间线",
	flashcards: "记忆卡",
	quiz: "检查一下",
	table: "整理",
	keypoints: "要点",
	note: "提醒",
};

function blockIcon(type: StudyUiBlock["type"]) {
	switch (type) {
		case "steps": return <Layers3Icon className="size-3.5" />;
		case "compare": return <QuoteIcon className="size-3.5" />;
		case "formula": return <SparklesIcon className="size-3.5" />;
		case "timeline": return <ArrowRightIcon className="size-3.5" />;
		case "flashcards": return <BookOpenIcon className="size-3.5" />;
		case "quiz": return <CircleHelpIcon className="size-3.5" />;
		case "keypoints": return <CheckIcon className="size-3.5" />;
		case "note": return <LightbulbIcon className="size-3.5" />;
		default: return <SparklesIcon className="size-3.5" />;
	}
}

function BlockFrame({ block, children }: { block: StudyUiBlock; children: React.ReactNode }) {
	return (
		<section className={cn(
			"lh-canvas-block min-w-0 rounded-[18px] border border-[color:var(--lh-rule)] bg-[color:var(--lh-paper)] p-4 sm:p-5",
			block.type === "note" && "bg-[color:var(--lh-gold-soft)]",
			block.type === "formula" && "bg-[color:var(--lh-ink)] text-[color:var(--lh-paper)]",
		)}>
			<div className={cn(
				"mb-3 flex items-center gap-2 font-ui text-[10px] uppercase tracking-[0.18em]",
				block.type === "formula" ? "text-white/55" : "text-[color:var(--lh-muted)]",
			)}>
				<span className="flex size-6 items-center justify-center rounded-full border border-current/15">{blockIcon(block.type)}</span>
				<span>{BLOCK_LABEL[block.type]}</span>
				{block.title && <>
					<span className="h-px min-w-4 flex-1 bg-current/15" />
					<span className="max-w-[70%] truncate normal-case tracking-normal text-current/80">{block.title}</span>
				</>}
			</div>
			{children}
		</section>
	);
}

function MarkdownBody({ text, className }: { text: string; className?: string }) {
	return <div className={cn("lh-canvas-prose", className)}><HostMarkdown text={text} /></div>;
}

function ExplainBlock({ block }: { block: StudyUiBlock }) {
	return (
		<BlockFrame block={block}>
			{block.body && <MarkdownBody text={block.body} />}
			{block.items && <KeypointGrid items={block.items} />}
			{block.note && <p className="mt-3 text-sm text-[color:var(--lh-muted)]">{block.note}</p>}
		</BlockFrame>
	);
}

function StepsBlock({ block }: { block: StudyUiBlock }) {
	return (
		<BlockFrame block={block}>
			<ol className="space-y-0">
				{(block.items ?? []).map((item, index) => (
					<li key={`${index}-${item.slice(0, 12)}`} className="group/step relative grid grid-cols-[2rem_1fr] gap-3 pb-4 last:pb-0">
						<span className="relative flex size-8 items-center justify-center rounded-full border border-[color:var(--lh-ink)] bg-[color:var(--lh-paper)] font-ui text-[11px] font-semibold">
							{String(index + 1).padStart(2, "0")}
						</span>
						{index < (block.items?.length ?? 0) - 1 && <span className="absolute left-4 top-8 h-full w-px bg-[color:var(--lh-rule)]" aria-hidden="true" />}
						<div className="pt-1 text-[15px] leading-7 text-[color:var(--lh-ink)]"><MarkdownBody text={item} /></div>
					</li>
				))}
			</ol>
			{block.body && <div className="mt-4 border-t border-[color:var(--lh-rule)] pt-3"><MarkdownBody text={block.body} className="text-sm text-[color:var(--lh-muted)]" /></div>}
		</BlockFrame>
	);
}

function CompareBlock({ block }: { block: StudyUiBlock }) {
	const left = block.leftItems ?? block.items?.slice(0, Math.ceil((block.items.length ?? 0) / 2)) ?? [];
	const right = block.rightItems ?? block.items?.slice(Math.ceil((block.items.length ?? 0) / 2)) ?? [];
	return (
		<BlockFrame block={block}>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="rounded-[14px] bg-[color:var(--lh-clay-soft)] p-4">
					<div className="font-ui text-xs font-semibold tracking-wide text-[color:var(--lh-clay-deep)]">{block.leftTitle ?? "一种理解"}</div>
					<ul className="mt-3 space-y-2.5">{left.map((item, index) => <li key={`${index}-${item.slice(0, 10)}`} className="flex gap-2 text-sm leading-6"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-[color:var(--lh-clay)]" /><MarkdownBody text={item} /></li>)}</ul>
				</div>
				<div className="rounded-[14px] bg-[color:var(--lh-green-soft)] p-4">
					<div className="font-ui text-xs font-semibold tracking-wide text-[color:var(--lh-green-deep)]">{block.rightTitle ?? "另一种理解"}</div>
					<ul className="mt-3 space-y-2.5">{right.map((item, index) => <li key={`${index}-${item.slice(0, 10)}`} className="flex gap-2 text-sm leading-6"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-[color:var(--lh-green)]" /><MarkdownBody text={item} /></li>)}</ul>
				</div>
			</div>
			{block.body && <div className="mt-4"><MarkdownBody text={block.body} className="text-sm" /></div>}
		</BlockFrame>
	);
}

function FormulaBlock({ block }: { block: StudyUiBlock }) {
	return (
		<BlockFrame block={block}>
			<div className="overflow-x-auto rounded-[12px] bg-white/[0.06] px-4 py-5 text-center text-lg">
				<HostMarkdown text={block.formula ? `$$${block.formula}$$` : (block.body ?? "")} />
			</div>
			{block.note && <p className="mt-3 text-center text-xs leading-5 text-white/60">{block.note}</p>}
		</BlockFrame>
	);
}

function TimelineBlock({ block }: { block: StudyUiBlock }) {
	const items = block.items ?? [];
	return (
		<BlockFrame block={block}>
			<div className="relative flex gap-3 overflow-x-auto pb-1">
				{items.map((item, index) => (
					<div key={`${index}-${item.slice(0, 10)}`} className="relative min-w-[9rem] flex-1 border-t border-[color:var(--lh-ink)] pt-4">
						<span className="absolute -top-[4px] left-0 size-2 rounded-full bg-[color:var(--lh-clay)]" />
						<div className="font-ui text-[10px] tracking-[0.16em] text-[color:var(--lh-muted)]">{String(index + 1).padStart(2, "0")}</div>
						<div className="mt-2 text-sm leading-6"><MarkdownBody text={item} /></div>
					</div>
				))}
			</div>
			{block.body && <div className="mt-4"><MarkdownBody text={block.body} className="text-sm text-[color:var(--lh-muted)]" /></div>}
		</BlockFrame>
	);
}

function FlashcardsBlock({ block }: { block: StudyUiBlock }) {
	const [flipped, setFlipped] = useState<ReadonlySet<number>>(new Set());
	const toggle = (index: number) => setFlipped((previous) => {
		const next = new Set(previous);
		if (next.has(index)) next.delete(index); else next.add(index);
		return next;
	});
	return (
		<BlockFrame block={block}>
			<div className="grid gap-3 sm:grid-cols-2">
				{(block.cards ?? []).map((card, index) => {
					const isFlipped = flipped.has(index);
					return (
						<button type="button" key={`${index}-${card.front.slice(0, 12)}`} onClick={() => toggle(index)}
							className="group min-h-28 rounded-[14px] border border-[color:var(--lh-rule)] bg-[color:var(--lh-paper-2)] p-4 text-left transition-colors hover:border-[color:var(--lh-ink)]">
							<div className="font-ui text-[9px] uppercase tracking-[0.18em] text-[color:var(--lh-muted)]">{isFlipped ? "背面" : "正面"}</div>
							<div className="mt-3 text-[15px] font-medium leading-6">{isFlipped ? card.back : card.front}</div>
							<div className="mt-3 text-[10px] text-[color:var(--lh-muted)] group-hover:text-[color:var(--lh-ink)]">{isFlipped ? "点一下翻回正面" : "想好了就翻开"}</div>
						</button>
					);
				})}
			</div>
		</BlockFrame>
	);
}

function QuizBlock({ block }: { block: StudyUiBlock }) {
	const [picked, setPicked] = useState<number | null>(null);
	const [revealed, setRevealed] = useState(false);
	return (
		<BlockFrame block={block}>
			{block.question && <div className="text-[15px] font-medium leading-7"><MarkdownBody text={block.question} /></div>}
			<div className="mt-4 space-y-2">
				{(block.options ?? []).map((option, index) => {
					const active = picked === index;
					const answer = block.answer?.trim().toLowerCase();
					const correct = revealed && (answer === String(index + 1) || answer === option.trim().toLowerCase() || answer === String.fromCharCode(65 + index).toLowerCase());
					return (
						<button type="button" key={`${index}-${option.slice(0, 12)}`} onClick={() => { setPicked(index); setRevealed(false); }}
							className={cn(
								"flex w-full items-start gap-3 rounded-[12px] border px-3.5 py-3 text-left text-sm leading-6 transition-colors",
								active ? "border-[color:var(--lh-ink)] bg-[color:var(--lh-paper-2)]" : "border-[color:var(--lh-rule)] hover:border-[color:var(--lh-ink)]",
								correct && "border-[color:var(--lh-green)] bg-[color:var(--lh-green-soft)]",
							)}>
							<span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-current/20 font-ui text-[10px]">{String.fromCharCode(65 + index)}</span>
							<span className="min-w-0 flex-1"><MarkdownBody text={option} /></span>
							{correct && <CheckIcon className="mt-1 size-4 shrink-0 text-[color:var(--lh-green-deep)]" />}
						</button>
					);
				})}
			</div>
			<div className="mt-4 flex flex-wrap items-center gap-2">
				<button type="button" onClick={() => setRevealed(true)} disabled={picked === null}
					className="rounded-full bg-[color:var(--lh-ink)] px-4 py-2 font-ui text-xs text-[color:var(--lh-paper)] disabled:opacity-30">
					看答案
				</button>
				{revealed && <span className="text-xs text-[color:var(--lh-muted)]">答案：{block.answer ?? "见解析"}</span>}
			</div>
			{revealed && block.explanation && <div className="mt-4 rounded-[12px] bg-[color:var(--lh-paper-2)] p-4"><MarkdownBody text={block.explanation} className="text-sm" /></div>}
		</BlockFrame>
	);
}

function TableBlock({ block }: { block: StudyUiBlock }) {
	const columns = block.columns ?? [];
	const rows = block.rows ?? [];
	return (
		<BlockFrame block={block}>
			<div className="overflow-x-auto">
				<table className="w-full min-w-[32rem] border-collapse text-sm">
					{columns.length > 0 && <thead><tr>{columns.map((column, index) => <th key={`${index}-${column}`} className="border-b border-[color:var(--lh-ink)] px-3 py-2 text-left font-ui text-[10px] uppercase tracking-[0.14em]">{column}</th>)}</tr></thead>}
					<tbody>{rows.map((row, rowIndex) => <tr key={rowIndex} className="border-b border-[color:var(--lh-rule)] last:border-0">{row.map((cell, cellIndex) => <td key={cellIndex} className="px-3 py-3 align-top leading-6"><MarkdownBody text={cell} /></td>)}</tr>)}</tbody>
				</table>
			</div>
		</BlockFrame>
	);
}

function KeypointGrid({ items }: { items: readonly string[] }) {
	return (
		<div className="mt-3 grid gap-2 sm:grid-cols-2">
			{items.map((item, index) => (
				<div key={`${index}-${item.slice(0, 10)}`} className="rounded-[12px] border border-[color:var(--lh-rule)] px-3 py-2.5 text-sm leading-6">
					<MarkdownBody text={item} />
				</div>
			))}
		</div>
	);
}

function KeypointsBlock({ block }: { block: StudyUiBlock }) {
	return (
		<BlockFrame block={block}>
			{block.body && <MarkdownBody text={block.body} />}
			<KeypointGrid items={block.items ?? []} />
		</BlockFrame>
	);
}

function renderBlock(block: StudyUiBlock, index: number) {
	switch (block.type) {
		case "steps": return <StepsBlock key={index} block={block} />;
		case "compare": return <CompareBlock key={index} block={block} />;
		case "formula": return <FormulaBlock key={index} block={block} />;
		case "timeline": return <TimelineBlock key={index} block={block} />;
		case "flashcards": return <FlashcardsBlock key={index} block={block} />;
		case "quiz": return <QuizBlock key={index} block={block} />;
		case "table": return <TableBlock key={index} block={block} />;
		case "keypoints": return <KeypointsBlock key={index} block={block} />;
		default: return <ExplainBlock key={index} block={block} />;
	}
}

export function StudyUiCard({ part }: ArtifactPartProps) {
	const actions = useContext(ChatActionsContext);
	if (part.state !== "output-available") return null;
	const spec: StudyUiSpec = normalizeStudyUi(part.output, "讲解画布");
	const hasSplit = spec.layout === "split";
	return (
		<article
			data-testid="study-ui-card"
			className="lh-study-ui my-4 w-full max-w-3xl overflow-hidden rounded-[24px] border border-[color:var(--lh-rule-strong)] bg-[color:var(--lh-paper-2)] text-[color:var(--lh-ink)] shadow-[0_24px_80px_-52px_rgba(29,20,12,.42)]"
		>
			<header className="relative border-b border-[color:var(--lh-rule)] px-5 pb-5 pt-5 sm:px-7 sm:pb-6 sm:pt-6">
				<div className="pointer-events-none absolute right-5 top-5 hidden size-24 rounded-full border border-[color:var(--lh-rule)] sm:block" aria-hidden="true" />
				<div className="pointer-events-none absolute right-9 top-9 hidden size-16 rounded-full border border-[color:var(--lh-clay)]/35 sm:block" aria-hidden="true" />
				<div className="relative">
					<div className="flex items-center gap-2 font-ui text-[10px] font-medium uppercase tracking-[0.22em] text-[color:var(--lh-muted)]">
						<span className="size-1.5 rounded-full bg-[color:var(--lh-clay)]" />
						边讲边画
						<span className="h-px w-8 bg-[color:var(--lh-rule)]" />
						讲解画布
					</div>
					<h3 className="mt-3 max-w-[32rem] font-title text-2xl leading-[1.35] tracking-[-0.02em] sm:text-[1.7rem]">{spec.title}</h3>
					{spec.subtitle && <p className="mt-2 max-w-xl text-sm leading-6 text-[color:var(--lh-muted)]">{spec.subtitle}</p>}
					{spec.sources && spec.sources.length > 0 && (
						<div className="mt-4 flex flex-wrap items-center gap-1.5">
							<span className="font-ui text-[9px] uppercase tracking-[0.16em] text-[color:var(--lh-muted)]">依据</span>
							{spec.sources.map((source, index) => <span key={`${index}-${source}`} className="rounded-full border border-[color:var(--lh-rule)] px-2 py-1 text-[10px] text-[color:var(--lh-muted)]">{source}</span>)}
						</div>
					)}
				</div>
			</header>
			<div className={cn("grid gap-3 p-3 sm:p-4", hasSplit && "sm:grid-cols-2")}>
				{spec.blocks.map(renderBlock)}
			</div>
			{spec.actions && spec.actions.length > 0 && (
				<footer className="flex flex-wrap items-center gap-2 border-t border-[color:var(--lh-rule)] px-5 py-4 sm:px-7">
					<span className="mr-1 font-ui text-[9px] uppercase tracking-[0.18em] text-[color:var(--lh-muted)]">继续</span>
					{spec.actions.map((action, index) => (
						<button type="button" key={`${index}-${action.label}`} disabled={!actions}
							onClick={() => actions?.sendText(action.prompt)}
							className="group inline-flex items-center gap-1.5 rounded-full border border-[color:var(--lh-rule)] bg-[color:var(--lh-paper)] px-3 py-1.5 text-xs transition-colors hover:border-[color:var(--lh-ink)] disabled:cursor-default disabled:opacity-60">
							{action.label}
							<ArrowRightIcon className="size-3 text-[color:var(--lh-muted)] transition-transform group-hover:translate-x-0.5" />
						</button>
					))}
				</footer>
			)}
		</article>
	);
}
