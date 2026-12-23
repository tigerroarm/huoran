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
	SlidersHorizontalIcon,
	SparklesIcon,
} from "lucide-react";
import type { ArtifactPartProps, StudyUiBlock, StudyUiSpec } from "@/src/core";
import { normalizeStudyUi } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { ChatActionsContext } from "@/components/chat";
import { ExplorerWidget } from "@/components/artifacts/explorer-widget";
import { useContext } from "react";
import { cn } from "@/lib/utils";

const BLOCK_LABEL: Record<StudyUiBlock["type"], string> = {
	explain: "核心直觉",
	steps: "拆步骤",
	compare: "对照",
	formula: "公式",
	timeline: "时间线",
	flashcards: "记忆卡",
	quiz: "检查一下",
	table: "整理",
	keypoints: "要点",
	note: "易错提醒",
	explorer: "交互图解",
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
		case "explorer": return <SlidersHorizontalIcon className="size-3.5" />;
		default: return <SparklesIcon className="size-3.5" />;
	}
}

function BlockFrame({ block, children, className }: { block: StudyUiBlock; children: React.ReactNode; className?: string }) {
	const isExplain = block.type === "explain";
	const isNote = block.type === "note";
	const isFormula = block.type === "formula";
	return (
		<section className={cn(
			"lh-canvas-block min-w-0 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 sm:p-5",
			isExplain && "border-l-2 border-l-[var(--accent-primary)]",
			isNote && "border-l-2 border-l-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)]",
			isFormula && "border-l-2 border-l-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]",
			block.type === "explorer" && "sm:col-span-full",
			className,
		)}>
			<div className="mb-3 flex items-center gap-2 font-ui text-[10px] uppercase tracking-[0.16em] text-[var(--text-muted)]">
				<span className={cn(
					"flex size-6 items-center justify-center rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]",
					(isExplain || block.type === "explorer") && "text-[var(--accent-primary)]",
					isNote && "text-[var(--semantic-stuck)]",
				)}>
					{blockIcon(block.type)}
				</span>
				<span className={cn(
					isExplain && "font-medium text-[var(--accent-primary)]",
					isNote && "font-medium text-[var(--semantic-stuck)]",
				)}>
					{BLOCK_LABEL[block.type]}
				</span>
				{block.title && <>
					<span className="h-px min-w-4 flex-1 bg-[var(--border-hairline)]" />
					<span className="max-w-[70%] truncate font-ui text-[11px] font-medium normal-case tracking-normal text-[var(--text-secondary)]">
						{block.title}
					</span>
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
			{block.note && <p className="mt-3 text-sm text-[var(--text-secondary)]">{block.note}</p>}
		</BlockFrame>
	);
}

function ExplorerBlock({ block }: { block: StudyUiBlock }) {
	return (
		<BlockFrame block={block}>
			<ExplorerWidget block={block} />
		</BlockFrame>
	);
}

function StepsBlock({ block }: { block: StudyUiBlock }) {
	return (
		<BlockFrame block={block}>
			<ol className="space-y-0">
				{(block.items ?? []).map((item, index) => (
					<li key={`${index}-${item.slice(0, 12)}`} className="group/step relative grid grid-cols-[2rem_1fr] gap-3 pb-4 last:pb-0">
						<span className="relative flex size-8 items-center justify-center rounded-[8px] border border-[var(--border-strong)] bg-[var(--bg-canvas)] font-mono text-[11px] font-semibold text-[var(--text-primary)] lh-tabular">
							{String(index + 1).padStart(2, "0")}
						</span>
						{index < (block.items?.length ?? 0) - 1 && <span className="absolute left-4 top-8 h-full w-px bg-[var(--border-hairline)]" aria-hidden="true" />}
						<div className="pt-1 text-[15px] leading-7 text-[var(--text-primary)]"><MarkdownBody text={item} /></div>
					</li>
				))}
			</ol>
			{block.body && <div className="mt-4 border-t border-[var(--border-hairline)] pt-3"><MarkdownBody text={block.body} className="text-sm text-[var(--text-secondary)]" /></div>}
		</BlockFrame>
	);
}

function CompareBlock({ block }: { block: StudyUiBlock }) {
	const left = block.leftItems ?? block.items?.slice(0, Math.ceil((block.items.length ?? 0) / 2)) ?? [];
	const right = block.rightItems ?? block.items?.slice(Math.ceil((block.items.length ?? 0) / 2)) ?? [];
	return (
		<BlockFrame block={block}>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="rounded-[10px] border border-[var(--border-hairline)] border-t-2 border-t-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)] p-4">
					<div className="font-ui text-xs font-semibold tracking-wide text-[var(--semantic-stuck)]">{block.leftTitle ?? "一种理解"}</div>
					<ul className="mt-3 space-y-2.5">{left.map((item, index) => <li key={`${index}-${item.slice(0, 10)}`} className="flex gap-2 text-sm leading-6"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--semantic-stuck)]" /><MarkdownBody text={item} /></li>)}</ul>
				</div>
				<div className="rounded-[10px] border border-[var(--border-hairline)] border-t-2 border-t-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] p-4">
					<div className="font-ui text-xs font-semibold tracking-wide text-[var(--semantic-mastered)]">{block.rightTitle ?? "另一种理解"}</div>
					<ul className="mt-3 space-y-2.5">{right.map((item, index) => <li key={`${index}-${item.slice(0, 10)}`} className="flex gap-2 text-sm leading-6"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-[var(--semantic-mastered)]" /><MarkdownBody text={item} /></li>)}</ul>
				</div>
			</div>
			{block.body && <div className="mt-4"><MarkdownBody text={block.body} className="text-sm" /></div>}
		</BlockFrame>
	);
}

function FormulaBlock({ block }: { block: StudyUiBlock }) {
	return (
		<BlockFrame block={block}>
			<div className="overflow-x-auto rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-5 text-center text-lg">
				<HostMarkdown text={block.formula ? `$$${block.formula}$$` : (block.body ?? "")} />
			</div>
			{block.note && <p className="mt-3 text-center text-xs leading-5 text-[var(--text-secondary)]">{block.note}</p>}
		</BlockFrame>
	);
}

function TimelineBlock({ block }: { block: StudyUiBlock }) {
	const items = block.items ?? [];
	return (
		<BlockFrame block={block}>
			<div className="relative flex gap-3 overflow-x-auto pb-1">
				{items.map((item, index) => (
					<div key={`${index}-${item.slice(0, 10)}`} className="relative min-w-[9rem] flex-1 border-t border-[var(--border-strong)] pt-4">
						<span className="absolute -top-[4px] left-0 size-2 rounded-full bg-[var(--accent-primary)]" />
						<div className="font-mono text-[10px] tracking-[0.12em] text-[var(--text-muted)] lh-tabular">{String(index + 1).padStart(2, "0")}</div>
						<div className="mt-2 text-sm leading-6"><MarkdownBody text={item} /></div>
					</div>
				))}
			</div>
			{block.body && <div className="mt-4"><MarkdownBody text={block.body} className="text-sm text-[var(--text-secondary)]" /></div>}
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
	const cards = block.cards ?? [];
	return (
		<BlockFrame block={block}>
			<div className={cn("grid gap-3", cards.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
				{cards.map((card, index) => {
					const isFlipped = flipped.has(index);
					return (
						<button type="button" key={`${index}-${card.front.slice(0, 12)}`} onClick={() => toggle(index)}
							className="group min-h-28 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 text-left transition-colors hover:border-[var(--border-strong)]">
							<div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-muted)] lh-tabular">
								<span>{isFlipped ? "背面" : "正面"}</span>
								<span>{String(index + 1).padStart(2, "0")}</span>
							</div>
							<div className="mt-3 text-[15px] font-medium leading-6 text-[var(--text-primary)]">{isFlipped ? card.back : card.front}</div>
							<div className="mt-3 text-[10px] text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]">{isFlipped ? "点一下翻回正面" : "想好了就翻开"}</div>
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
			{block.question && <div className="text-[15px] font-medium leading-7 text-[var(--text-primary)]"><MarkdownBody text={block.question} /></div>}
			<div className="mt-4 space-y-2">
				{(block.options ?? []).map((option, index) => {
					const active = picked === index;
					const answer = block.answer?.trim().toLowerCase();
					const correct = revealed && (answer === String(index + 1) || answer === option.trim().toLowerCase() || answer === String.fromCharCode(65 + index).toLowerCase());
					return (
						<button type="button" key={`${index}-${option.slice(0, 12)}`} onClick={() => { setPicked(index); setRevealed(false); }}
							className={cn(
								"flex w-full items-start gap-3 rounded-[8px] border px-3.5 py-2.5 text-left text-sm leading-6 transition-colors",
								active
									? "border-[var(--accent-primary)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
									: "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]",
								correct && "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)]",
							)}>
							<span className="flex size-6 shrink-0 items-center justify-center rounded-[6px] border border-[var(--border-hairline)] font-mono text-[10px] lh-tabular">{String.fromCharCode(65 + index)}</span>
							<span className="min-w-0 flex-1"><MarkdownBody text={option} /></span>
							{correct && <CheckIcon className="mt-1 size-4 shrink-0 text-[var(--semantic-mastered)]" />}
						</button>
					);
				})}
			</div>
			<div className="mt-4 flex flex-wrap items-center gap-2">
				<button type="button" onClick={() => setRevealed(true)} disabled={picked === null}
					className="rounded-[8px] bg-[var(--accent-ink)] px-3.5 py-1.5 font-ui text-xs font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-30">
					看答案
				</button>
				{revealed && <span className="font-mono text-xs text-[var(--text-secondary)] lh-tabular">答案：{block.answer ?? "见解析"}</span>}
			</div>
			{revealed && block.explanation && <div className="mt-3 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5"><MarkdownBody text={block.explanation} className="text-sm" /></div>}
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
					{columns.length > 0 && <thead><tr>{columns.map((column, index) => <th key={`${index}-${column}`} className="border-b border-[var(--border-strong)] px-3 py-2 text-left font-ui text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">{column}</th>)}</tr></thead>}
					<tbody>{rows.map((row, rowIndex) => <tr key={rowIndex} className="border-b border-[var(--border-hairline)] last:border-0">{row.map((cell, cellIndex) => <td key={cellIndex} className="px-3 py-3 align-top leading-6"><MarkdownBody text={cell} /></td>)}</tr>)}</tbody>
				</table>
			</div>
		</BlockFrame>
	);
}

function KeypointGrid({ items }: { items: readonly string[] }) {
	return (
		<div className="mt-3 grid gap-2 sm:grid-cols-2">
			{items.map((item, index) => (
				<div key={`${index}-${item.slice(0, 10)}`} className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 text-sm leading-6">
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
		case "explorer": return <ExplorerBlock key={index} block={block} />;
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
			className="lh-study-ui mx-auto my-4 w-full max-w-3xl overflow-hidden rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
		>
			<header className="relative border-b border-[var(--border-hairline)] px-5 pb-5 pt-5 sm:px-7 sm:pb-6 sm:pt-6">
				<div className="relative">
					<div className="flex items-center gap-2 font-mono text-[10px] font-medium uppercase tracking-[0.16em] text-[var(--text-muted)] lh-tabular">
						<span className="size-1.5 rounded-full bg-[var(--accent-primary)]" />
						边讲边画
						<span className="h-px w-6 bg-[var(--border-strong)]" />
						讲解画布 · {String(spec.blocks.length).padStart(2, "0")} 块
					</div>
					<h3 className="mt-3 max-w-[36rem] font-title text-2xl font-semibold leading-[1.3] tracking-[-0.02em] text-[var(--text-primary)] sm:text-[1.75rem]">
						{spec.title}
					</h3>
					{spec.subtitle && <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--text-secondary)]">{spec.subtitle}</p>}
					{spec.sources && spec.sources.length > 0 && (
						<div className="mt-4 flex flex-wrap items-center gap-1.5">
							<span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-muted)]">依据</span>
							{spec.sources.map((source, index) => <span key={`${index}-${source}`} className="rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[10px] text-[var(--text-secondary)]">{source}</span>)}
						</div>
					)}
				</div>
			</header>
			<div className={cn("grid gap-3 p-3 sm:p-5", hasSplit && "sm:grid-cols-2")}>
				{spec.blocks.map(renderBlock)}
			</div>
			{spec.actions && spec.actions.length > 0 && (
				<footer className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-5 py-3.5 sm:px-7">
					<span className="mr-1 font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--text-muted)]">继续</span>
					{spec.actions.map((action, index) => (
						<button type="button" key={`${index}-${action.label}`} disabled={!actions}
							onClick={() => actions?.sendText(action.prompt)}
							className="group inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-60">
							{action.label}
							<ArrowRightIcon className="size-3 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5" />
						</button>
					))}
				</footer>
			)}
		</article>
	);
}
