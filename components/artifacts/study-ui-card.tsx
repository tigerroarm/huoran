"use client";

import { useContext, useState } from "react";
import {
	ArrowRightIcon,
	BarChart3Icon,
	BookOpenIcon,
	CheckIcon,
	CircleHelpIcon,
	GitBranchIcon,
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
	callout: "点拨",
	diagram: "图解",
	bars: "比例图",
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
		case "note":
		case "callout": return <LightbulbIcon className="size-3.5" />;
		case "diagram": return <GitBranchIcon className="size-3.5" />;
		case "bars": return <BarChart3Icon className="size-3.5" />;
		case "explorer": return <SlidersHorizontalIcon className="size-3.5" />;
		default: return <SparklesIcon className="size-3.5" />;
	}
}

const FULL_WIDTH_TYPES = new Set<StudyUiBlock["type"]>([
	"explorer",
	"diagram",
	"bars",
	"formula",
	"compare",
	"steps",
	"timeline",
	"table",
	"quiz",
	"explain",
]);

function InlineRichText({ text, className }: { text: string; className?: string }) {
	if (!text.includes("$")) return <span className={className}>{text}</span>;
	return (
		<span className={cn("[&_div]:inline [&_p]:inline [&_p]:m-0", className)}>
			<HostMarkdown text={text} />
		</span>
	);
}

/**
 * Normalize model-authored `formula` payloads:
 * - Pure LaTeX (even with outer `$` or `$$`) → single display `$$...$$` block
 * - Mixed Chinese prose + `$$` (even unmatched fences from fast models) →
 *   prose rendered as normal markdown and math segments wrapped as display `$$...$$`.
 */
function formatFormulaForMarkdown(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
	if (trimmed.includes("$$")) {
		const parts = trimmed.split("$$").map((p) => p.trim()).filter(Boolean);
		return parts
			.map((seg) => {
				const segHasCjk = /[\u4e00-\u9fff]/.test(seg);
				if (!segHasCjk && /[\\=^_]|frac|sum|lim|int|operatorname|sqrt/.test(seg)) {
					return `\n\n$$\n${seg}\n$$\n\n`;
				}
				return seg;
			})
			.join("\n\n")
			.trim();
	}
	if (hasCjk) return trimmed;
	const singleWrapped = trimmed.startsWith("$") && trimmed.endsWith("$") && trimmed.length > 2
		? trimmed.slice(1, -1).trim()
		: trimmed;
	return `$$\n${singleWrapped}\n$$`;
}

function BlockFrame({ block, children, className }: { block: StudyUiBlock; children: React.ReactNode; className?: string }) {
	const isExplain = block.type === "explain";
	const isNote = block.type === "note";
	const isCallout = block.type === "callout";
	const isVisual = FULL_WIDTH_TYPES.has(block.type);
	return (
		<section className={cn(
			"lh-canvas-block min-w-0 rounded-[12px] bg-[var(--bg-elevated)] p-5 sm:p-6",
			!isNote && !isCallout && "border border-[var(--border-hairline)]",
			isExplain && "border-l-2 border-l-[var(--accent-primary)]",
			isNote && "border-l-2 border-l-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)]",
			isVisual && "sm:col-span-full",
			className,
		)}>
			<div className="mb-3.5 flex items-center gap-2.5 font-ui text-[12px] font-medium tracking-[0.02em] text-[var(--text-muted)]">
				<span className={cn(
					"flex size-6 items-center justify-center rounded-[8px] bg-[var(--bg-canvas)] text-[var(--text-secondary)]",
					(isExplain || block.type === "explorer" || block.type === "diagram" || block.type === "bars") && "text-[var(--accent-primary)]",
					isNote && "text-[var(--semantic-stuck)]",
				)}>
					{blockIcon(block.type)}
				</span>
				<span className={cn(
					isExplain && "text-[var(--accent-primary)]",
					isNote && "text-[var(--semantic-stuck)]",
				)}>
					{BLOCK_LABEL[block.type]}
				</span>
				{block.title && (
					<>
						<span className="h-px min-w-4 flex-1 bg-[var(--border-hairline)]" />
						<span className="max-w-[72%] truncate font-ui text-[13px] font-medium text-[var(--text-secondary)]">
							<InlineRichText text={block.title} />
						</span>
					</>
				)}
			</div>
			{children}
		</section>
	);
}

function MarkdownBody({ text, className }: { text: string; className?: string }) {
	return <div className={cn("lh-canvas-prose text-[15.5px] leading-[1.72]", className)}><HostMarkdown text={text} /></div>;
}

function ExplainBlock({ block }: { block: StudyUiBlock }) {
	return (
		<BlockFrame block={block}>
			{block.body && <MarkdownBody text={block.body} />}
			{block.items && <KeypointGrid items={block.items} />}
			{block.note && <p className="mt-3 text-[13.5px] leading-6 text-[var(--text-secondary)]"><InlineRichText text={block.note} /></p>}
		</BlockFrame>
	);
}

function CalloutBlock({ block }: { block: StudyUiBlock }) {
	const tone = block.tone ?? "info";
	const label = tone === "analogy" ? "生活类比" : tone === "warning" ? "易错提醒" : tone === "success" ? "核心结论" : "点拨";
	const style =
		tone === "warning"
			? "border-l-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)]"
			: tone === "success"
				? "border-l-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)]"
				: "border-l-[var(--accent-primary)] bg-[var(--bg-elevated)]";
	const labelTone =
		tone === "warning"
			? "text-[var(--semantic-stuck)]"
			: tone === "success"
				? "text-[var(--semantic-mastered)]"
				: "text-[var(--accent-primary)]";
	return (
		<aside className={cn("lh-canvas-block min-w-0 rounded-[12px] border-l-[3px] px-5 py-4 sm:col-span-full", style)}>
			<div className={cn("mb-2 flex items-center gap-2 text-[12.5px] font-semibold", labelTone)}>
				<LightbulbIcon className="size-3.5" />
				<span>{label}</span>
				{block.title && <span className="font-medium text-[var(--text-secondary)]">· <InlineRichText text={block.title} /></span>}
			</div>
			{block.body && <MarkdownBody text={block.body} />}
			{block.note && <p className="mt-2 text-[13px] leading-6 text-[var(--text-secondary)]"><InlineRichText text={block.note} /></p>}
		</aside>
	);
}

function DiagramBlock({ block }: { block: StudyUiBlock }) {
	const source = block.diagram ?? "";
	return (
		<BlockFrame block={block}>
			<div data-testid="study-ui-diagram" className="overflow-x-auto rounded-[10px] bg-[var(--bg-canvas)] px-4 py-5">
				<HostMarkdown text={`\`\`\`mermaid\n${source}\n\`\`\``} />
			</div>
			{block.caption && <p className="mt-3 text-[13.5px] leading-6 text-[var(--text-secondary)]"><InlineRichText text={block.caption} /></p>}
		</BlockFrame>
	);
}

function BarsBlock({ block }: { block: StudyUiBlock }) {
	const items = block.bars ?? [];
	const maxVal = Math.max(
		...items.map((item) => item.max ?? item.value),
		1e-6,
	);
	const unit = block.unit ?? "";
	return (
		<BlockFrame block={block}>
			{block.body && <MarkdownBody text={block.body} className="mb-4 text-[14.5px] text-[var(--text-secondary)]" />}
			<div data-testid="study-ui-bars" className="space-y-3">
				{items.map((item, idx) => {
					const denom = item.max && item.max > 0 ? item.max : maxVal;
					const pct = Math.max(2, Math.min(100, (Math.max(0, item.value) / denom) * 100));
					const toneClass =
						item.tone === "stuck"
							? "bg-[var(--semantic-stuck)]"
							: item.tone === "mastered"
								? "bg-[var(--semantic-mastered)]"
								: item.tone === "muted"
									? "bg-[var(--text-muted)]/45"
									: "bg-[var(--accent-primary)]";
					return (
						<div key={`${idx}-${item.label}`} className="space-y-1.5">
							<div className="flex items-baseline justify-between gap-3">
								<span className="text-[14px] font-medium text-[var(--text-primary)]"><InlineRichText text={item.label} /></span>
								<span className="font-mono text-[13px] font-semibold text-[var(--text-primary)] lh-tabular">
									{Number.isInteger(item.value) ? item.value : item.value.toFixed(2)}{unit}
								</span>
							</div>
							<div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-canvas)]">
								<div
									className={cn("h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none", toneClass)}
									style={{ width: `${pct}%` }}
								/>
							</div>
							{item.note && <p className="text-[12.5px] leading-5 text-[var(--text-secondary)]"><InlineRichText text={item.note} /></p>}
						</div>
					);
				})}
			</div>
			{block.note && <p className="mt-4 text-[13px] leading-6 text-[var(--text-muted)]"><InlineRichText text={block.note} /></p>}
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
					<li key={`${index}-${item.slice(0, 12)}`} className="group/step relative grid grid-cols-[2.25rem_1fr] gap-3.5 pb-5 last:pb-0">
						<span className="relative flex size-8 items-center justify-center rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] font-mono text-[12px] font-semibold text-[var(--accent-primary)] lh-tabular">
							{String(index + 1).padStart(2, "0")}
						</span>
						{index < (block.items?.length ?? 0) - 1 && <span className="absolute left-4 top-8 h-full w-px bg-[var(--border-hairline)]" aria-hidden="true" />}
						<div className="pt-0.5"><MarkdownBody text={item} /></div>
					</li>
				))}
			</ol>
			{block.body && <div className="mt-4 border-t border-[var(--border-hairline)] pt-3.5"><MarkdownBody text={block.body} className="text-[14.5px] text-[var(--text-secondary)]" /></div>}
		</BlockFrame>
	);
}

function CompareBlock({ block }: { block: StudyUiBlock }) {
	const mid = Math.ceil((block.items?.length ?? 0) / 2);
	const left = block.leftItems ?? block.items?.slice(0, mid) ?? [];
	const right = block.rightItems ?? block.items?.slice(mid) ?? [];
	return (
		<BlockFrame block={block}>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="rounded-[12px] border-t-2 border-t-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)] p-4">
					<div className="font-ui text-[13.5px] font-semibold text-[var(--semantic-stuck)]"><InlineRichText text={block.leftTitle ?? "一种理解"} /></div>
					<ul className="mt-3 space-y-2.5">
						{left.map((item, index) => (
							<li key={`${index}-${item.slice(0, 10)}`} className="flex gap-2.5 text-[14.5px] leading-[1.65]">
								<span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-[var(--semantic-stuck)]" />
								<MarkdownBody text={item} className="text-[14.5px] leading-[1.65]" />
							</li>
						))}
					</ul>
				</div>
				<div className="rounded-[12px] border-t-2 border-t-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)] p-4">
					<div className="font-ui text-[13.5px] font-semibold text-[var(--semantic-mastered)]"><InlineRichText text={block.rightTitle ?? "另一种理解"} /></div>
					<ul className="mt-3 space-y-2.5">
						{right.map((item, index) => (
							<li key={`${index}-${item.slice(0, 10)}`} className="flex gap-2.5 text-[14.5px] leading-[1.65]">
								<span className="mt-2.5 size-1.5 shrink-0 rounded-full bg-[var(--semantic-mastered)]" />
								<MarkdownBody text={item} className="text-[14.5px] leading-[1.65]" />
							</li>
						))}
					</ul>
				</div>
			</div>
			{block.body && <div className="mt-4"><MarkdownBody text={block.body} className="text-[14.5px]" /></div>}
		</BlockFrame>
	);
}

function FormulaBlock({ block }: { block: StudyUiBlock }) {
	const markdown = block.formula ? formatFormulaForMarkdown(block.formula) : (block.body ?? "");
	return (
		<BlockFrame block={block}>
			<div className="overflow-x-auto rounded-[10px] bg-[var(--bg-canvas)] px-5 py-6 text-center text-[17px] leading-[1.8]">
				<HostMarkdown text={markdown} />
			</div>
			{block.note && <p className="mt-3 text-center text-[13.5px] leading-6 text-[var(--text-secondary)]"><InlineRichText text={block.note} /></p>}
		</BlockFrame>
	);
}

function TimelineBlock({ block }: { block: StudyUiBlock }) {
	const items = block.items ?? [];
	return (
		<BlockFrame block={block}>
			<div className="relative flex gap-4 overflow-x-auto pb-1">
				{items.map((item, index) => (
					<div key={`${index}-${item.slice(0, 10)}`} className="relative min-w-[10.5rem] flex-1 border-t border-[var(--border-strong)] pt-4">
						<span className="absolute -top-[4px] left-0 size-2 rounded-full bg-[var(--accent-primary)]" />
						<div className="font-mono text-[12px] text-[var(--text-muted)] lh-tabular">{String(index + 1).padStart(2, "0")}</div>
						<div className="mt-2"><MarkdownBody text={item} className="text-[14.5px] leading-[1.65]" /></div>
					</div>
				))}
			</div>
			{block.body && <div className="mt-4"><MarkdownBody text={block.body} className="text-[14.5px] text-[var(--text-secondary)]" /></div>}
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
							className="group min-h-32 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4.5 text-left transition-colors hover:border-[var(--border-strong)]">
							<div className="flex items-center justify-between font-mono text-[12px] text-[var(--text-muted)] lh-tabular">
								<span>{isFlipped ? "背面" : "正面"}</span>
								<span>{String(index + 1).padStart(2, "0")}</span>
							</div>
							<div className="mt-3 text-[15.5px] font-medium leading-[1.6] text-[var(--text-primary)]"><InlineRichText text={isFlipped ? card.back : card.front} /></div>
							<div className="mt-3 text-[12px] text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]">{isFlipped ? "点一下翻回正面" : "想好了就翻开"}</div>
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
			{block.question && <div className="text-[16px] font-medium leading-[1.7] text-[var(--text-primary)]"><MarkdownBody text={block.question} className="text-[16px]" /></div>}
			<div className="mt-4 space-y-2">
				{(block.options ?? []).map((option, index) => {
					const active = picked === index;
					const answer = block.answer?.trim().toLowerCase();
					const correct = revealed && (answer === String(index + 1) || answer === option.trim().toLowerCase() || answer === String.fromCharCode(65 + index).toLowerCase());
					return (
						<button type="button" key={`${index}-${option.slice(0, 12)}`} onClick={() => { setPicked(index); setRevealed(false); }}
							className={cn(
								"flex w-full items-start gap-3 rounded-[10px] border px-4 py-3 text-left text-[15px] leading-[1.6] transition-colors",
								active
									? "border-[var(--accent-primary)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
									: "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]",
								correct && "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)]",
							)}>
							<span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-[6px] bg-[var(--bg-elevated)] font-mono text-[12px] font-medium lh-tabular">{String.fromCharCode(65 + index)}</span>
							<span className="min-w-0 flex-1"><MarkdownBody text={option} className="text-[15px] leading-[1.6]" /></span>
							{correct && <CheckIcon className="mt-1 size-4 shrink-0 text-[var(--semantic-mastered)]" />}
						</button>
					);
				})}
			</div>
			<div className="mt-4 flex flex-wrap items-center gap-3">
				<button type="button" onClick={() => setRevealed(true)} disabled={picked === null}
					className="rounded-full bg-[var(--accent-ink)] px-4 py-2 font-ui text-[13px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-30">
					看答案
				</button>
				{revealed && <span className="font-mono text-[13px] text-[var(--text-secondary)] lh-tabular">答案：{block.answer ?? "见解析"}</span>}
			</div>
			{revealed && block.explanation && <div className="mt-3.5 rounded-[10px] border-l-2 border-l-[var(--semantic-mastered)] bg-[var(--bg-canvas)] p-4"><MarkdownBody text={block.explanation} className="text-[14.5px]" /></div>}
		</BlockFrame>
	);
}

function TableBlock({ block }: { block: StudyUiBlock }) {
	const columns = block.columns ?? [];
	const rows = block.rows ?? [];
	return (
		<BlockFrame block={block}>
			<div className="overflow-x-auto">
				<table className="w-full min-w-[30rem] border-collapse">
					{columns.length > 0 && (
						<thead>
							<tr>
								{columns.map((column, index) => (
									<th key={`${index}-${column}`} className="border-b border-[var(--border-strong)] px-3.5 py-2.5 text-left font-ui text-[13px] font-semibold text-[var(--text-secondary)]">
										{column}
									</th>
								))}
							</tr>
						</thead>
					)}
					<tbody>
						{rows.map((row, rowIndex) => (
							<tr key={rowIndex} className="border-b border-[var(--border-hairline)] last:border-0">
								{row.map((cell, cellIndex) => (
									<td key={cellIndex} className="px-3.5 py-3 align-top text-[14.5px] leading-[1.65]">
										<MarkdownBody text={cell} className="text-[14.5px] leading-[1.65]" />
									</td>
								))}
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</BlockFrame>
	);
}

function KeypointGrid({ items }: { items: readonly string[] }) {
	return (
		<div className="mt-3.5 grid gap-2.5 sm:grid-cols-2">
			{items.map((item, index) => (
				<div key={`${index}-${item.slice(0, 10)}`} className="rounded-[10px] bg-[var(--bg-canvas)] px-4 py-3 text-[14.5px] leading-[1.65]">
					<MarkdownBody text={item} className="text-[14.5px] leading-[1.65]" />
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
		case "diagram": return <DiagramBlock key={index} block={block} />;
		case "bars": return <BarsBlock key={index} block={block} />;
		case "callout": return <CalloutBlock key={index} block={block} />;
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
			className="lh-study-ui mx-auto my-5 w-full max-w-[50rem] overflow-hidden rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
		>
			<header className="border-b border-[var(--border-hairline)] px-6 pb-5 pt-6 sm:px-8">
				<div className="flex items-center gap-2 font-ui text-[12px] font-medium text-[var(--text-muted)] lh-tabular">
					<span className="size-2 rounded-full bg-[var(--accent-primary)]" />
					<span>讲解画布</span>
					<span className="text-[var(--border-strong)]">·</span>
					<span>{spec.blocks.length} 个模块</span>
				</div>
				<h3 className="mt-2.5 max-w-[38rem] font-title text-[22px] font-semibold leading-[1.32] tracking-[-0.02em] text-[var(--text-primary)] sm:text-[26px]">
					<InlineRichText text={spec.title} />
				</h3>
				{spec.subtitle && <p className="mt-2 max-w-2xl text-[14.5px] leading-[1.65] text-[var(--text-secondary)]"><InlineRichText text={spec.subtitle} /></p>}
				{spec.sources && spec.sources.length > 0 && (
					<div className="mt-3.5 flex flex-wrap items-center gap-2">
						<span className="text-[12px] text-[var(--text-muted)]">依据</span>
						{spec.sources.map((source, index) => (
							<span key={`${index}-${source}`} className="rounded-full bg-[var(--bg-elevated)] px-2.5 py-0.5 text-[12px] text-[var(--text-secondary)]">
								{source}
							</span>
						))}
					</div>
				)}
			</header>
			<div className={cn("grid gap-4 p-4 sm:p-6", hasSplit && "sm:grid-cols-2")}>
				{spec.blocks.map(renderBlock)}
			</div>
			{spec.actions && spec.actions.length > 0 && (
				<footer className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-6 py-4 sm:px-8">
					<span className="mr-1 text-[12px] font-medium text-[var(--text-muted)]">接着问</span>
					{spec.actions.map((action, index) => (
						<button type="button" key={`${index}-${action.label}`} disabled={!actions}
							onClick={() => actions?.sendText(action.prompt)}
							className="group inline-flex items-center gap-1.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-60">
							{action.label}
							<ArrowRightIcon className="size-3.5 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5" />
						</button>
					))}
				</footer>
			)}
		</article>
	);
}
