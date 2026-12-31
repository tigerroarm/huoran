"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useContext, useEffect, useId, useMemo, useState } from "react";
import {
	AlertCircleIcon,
	ArrowRightIcon,
	BarChart3Icon,
	BookOpenIcon,
	CheckCircle2Icon,
	CheckIcon,
	CircleHelpIcon,
	EyeIcon,
	EyeOffIcon,
	GitBranchIcon,
	Layers3Icon,
	LightbulbIcon,
	Loader2Icon,
	QuoteIcon,
	RotateCcwIcon,
	SlidersHorizontalIcon,
	SparklesIcon,
	TargetIcon,
	XCircleIcon,
} from "lucide-react";
import type { ArtifactPartProps, StudyUiBlock, StudyUiSpec } from "@/src/core";
import { normalizeStudyUi } from "@/src/core";
import { HostMarkdown } from "@/components/host-markdown";
import { ChatActionsContext } from "@/components/chat";
import { WhiteboardLesson } from "@/components/artifacts/whiteboard-lesson";
import { ExplorerWidget } from "@/components/artifacts/explorer-widget";
import {
	MISTAKES_ENTRY_HREF,
	PRACTICE_ENTRY_HREF,
	buildChatQuizTarget,
	formatOptionLabel,
	resolveOfflineOptionIndex,
	resolveRealChatId,
	submitQuizEvidence,
	useQuizEvidenceController,
} from "@/components/huoran/quiz-evidence";
import { GuessCheckbox } from "@/components/huoran/guess-checkbox";
import { Button } from "@/components/ui/button";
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

const TITLE_CLASS = "mt-2.5 max-w-[38rem] font-title text-[22px] font-semibold leading-[1.32] tracking-[-0.02em] text-[var(--text-primary)] sm:text-[26px]";

function InlineRichText({ text, className }: { text: string; className?: string }) {
	if (!text.includes("$")) return <span className={className}>{text}</span>;
	// Markdown 会输出 div/p 块；这里用流式容器承接并压成行内排版，避免塞进 p、标题或按钮导致非法嵌套。
	return (
		<div className={cn("inline [&_div]:inline [&_p]:inline [&_p]:m-0", className)}>
			<HostMarkdown text={text} />
		</div>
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
						<div className="min-w-0 max-w-[72%] truncate font-ui text-[13px] font-medium text-[var(--text-secondary)]">
							<InlineRichText text={block.title} />
						</div>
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
			{block.note && <div className="mt-3 text-[13.5px] leading-6 text-[var(--text-secondary)]"><InlineRichText text={block.note} /></div>}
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
				{block.title && <div className="min-w-0 font-medium text-[var(--text-secondary)]">· <InlineRichText text={block.title} /></div>}
			</div>
			{block.body && <MarkdownBody text={block.body} />}
			{block.note && <div className="mt-2 text-[13px] leading-6 text-[var(--text-secondary)]"><InlineRichText text={block.note} /></div>}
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
			{block.caption && <div className="mt-3 text-[13.5px] leading-6 text-[var(--text-secondary)]"><InlineRichText text={block.caption} /></div>}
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
								<div className="min-w-0 text-[14px] font-medium text-[var(--text-primary)]"><InlineRichText text={item.label} /></div>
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
							{item.note && <div className="text-[12.5px] leading-5 text-[var(--text-secondary)]"><InlineRichText text={item.note} /></div>}
						</div>
					);
				})}
			</div>
			{block.note && <div className="mt-4 text-[13px] leading-6 text-[var(--text-muted)]"><InlineRichText text={block.note} /></div>}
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
			{block.note && <div className="mt-3 text-center text-[13.5px] leading-6 text-[var(--text-secondary)]"><InlineRichText text={block.note} /></div>}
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
	const idBase = useId();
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
					const contentId = `${idBase}-card-${index}`;
					return (
						<div key={`${index}-${card.front.slice(0, 12)}`}
							className="group relative min-h-32 rounded-[12px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4.5 text-left transition-colors hover:border-[var(--border-strong)] focus-within:border-[var(--border-strong)]">
							{/* 卡片正文是块级 Markdown，原生按钮只做覆盖层，避免 button 内含 div/p。 */}
							<button type="button" aria-pressed={isFlipped} aria-labelledby={contentId} onClick={() => toggle(index)}
								className="absolute inset-0 z-10 cursor-pointer rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring">
								<span className="sr-only" aria-hidden="true">{`${isFlipped ? "背面" : "正面"} ${String(index + 1).padStart(2, "0")} ${isFlipped ? card.back : card.front} ${isFlipped ? "点一下翻回正面" : "想好了就翻开"}`}</span>
							</button>
							<div className="flex items-center justify-between font-mono text-[12px] text-[var(--text-muted)] lh-tabular">
								<span>{isFlipped ? "背面" : "正面"}</span>
								<span>{String(index + 1).padStart(2, "0")}</span>
							</div>
							<div id={contentId} className="mt-3 text-[15.5px] font-medium leading-[1.6] text-[var(--text-primary)]"><InlineRichText text={isFlipped ? card.back : card.front} /></div>
							<div className="mt-3 text-[12px] text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]">{isFlipped ? "点一下翻回正面" : "想好了就翻开"}</div>
						</div>
					);
				})}
			</div>
		</BlockFrame>
	);
}

function QuizBlock({
	block,
	chatId,
	toolCallId,
	blockIndex,
}: {
	block: StudyUiBlock;
	chatId: string | null;
	toolCallId: string;
	blockIndex: number;
}) {
	const optionIdBase = useId();
	const rawOptions = useMemo(() => block.options ?? [], [block.options]);
	const hasOptions = rawOptions.length > 0;
	const offlineOptions = useMemo(
		() => rawOptions.map((text, index) => ({ label: formatOptionLabel(index), text })),
		[rawOptions],
	);
	// 仅在拥有真实 chatId 与有效 toolCallId 时向证据接口提交，绝不编造 chatId。
	const target = useMemo(
		() => buildChatQuizTarget(chatId, toolCallId, blockIndex),
		[chatId, toolCallId, blockIndex],
	);
	const contextKey = `${chatId ?? "no-chat"}:${toolCallId}:${blockIndex}:${block.question ?? ""}:${rawOptions.length}`;
	const quiz = useQuizEvidenceController({
		contextKey,
		target,
		optionCount: rawOptions.length,
	});

	const offlineAnswerIndex = useMemo(
		() => resolveOfflineOptionIndex(block.answer, offlineOptions),
		[block.answer, offlineOptions],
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
		? formatOptionLabel(quiz.attempt.answer)
		: block.answer;
	const resolvedExplanation = quiz.attempt !== null
		? (quiz.attempt.explanation || block.explanation)
		: !hasOptions
			? [...new Set([block.body === block.question ? undefined : block.body, block.explanation, block.note]
				.filter((text): text is string => Boolean(text)))].join("\n\n") || undefined
			: block.explanation;
	const hasAnyReference = Boolean(resolvedAnswerText || resolvedExplanation);
	const actionRetry = quiz.retryAction?.surface === "actions" ? quiz.retryAction : null;
	const alertRetry = quiz.retryAction?.surface === "alert" ? quiz.retryAction : null;

	return (
		<BlockFrame block={block}>
			<div data-testid="study-ui-quiz-block">
				<div className="flex flex-wrap items-start justify-between gap-2">
					{block.question ? (
						<div className="min-w-0 flex-1 text-lg font-medium text-[var(--text-primary)]">
							<MarkdownBody text={block.question} className="text-lg" />
						</div>
					) : (
						<span className="sr-only">检查题</span>
					)}
					{quiz.attemptFeedback ? (
						<span
							data-testid="study-ui-quiz-feedback-badge"
							className="inline-flex shrink-0 items-center gap-1 rounded-sm px-2 py-0.5 text-xs font-medium"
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
							data-testid="study-ui-quiz-offline-badge"
							className="inline-flex shrink-0 items-center gap-1 rounded-sm px-2 py-0.5 text-xs font-medium"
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
							data-testid="study-ui-quiz-viewed-badge"
							className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]"
						>
							<EyeIcon className="size-3.5" aria-hidden="true" />
							已先看解析（再答不计独立）
						</span>
					) : null}
				</div>

				{!hasOptions && (
					<p role="status" className="mt-3 text-sm text-[var(--text-secondary)]">
						{block.answer ? "本题为自查，不计入学习证据。" : "本题没有可判分的选项，不计入学习证据。"}
					</p>
				)}
				{hasOptions && (
					<div className="mt-4 space-y-2" role="group" aria-label="检查题选项">
						{rawOptions.map((option, index) => {
							const active = quiz.selectedIndex === index;
							const optionIsRight = authoritativeAnswerIndex !== null && index === authoritativeAnswerIndex;
							const optionIsWrongPicked =
								(quiz.attempt !== null && !quiz.attempt.correct && index === quiz.attempt.choice)
								|| (isOfflineChecked && offlineSelectedCorrect === false && active);
							const optionContentId = `${optionIdBase}-option-${index}`;
							return (
								<div
									key={`${index}-${option.slice(0, 12)}`}
									className={cn(
										"relative flex min-h-11 w-full items-start gap-3 rounded-lg border px-4 py-3 text-left text-base text-[var(--text-primary)] transition-colors",
										active
											? "border-[var(--accent-primary)] bg-[var(--bg-canvas)]"
											: "border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]",
										optionIsRight && "border-[var(--semantic-mastered)] bg-[var(--semantic-mastered-bg)]",
										optionIsWrongPicked && "border-[var(--semantic-stuck)] bg-[var(--semantic-stuck-bg)]",
										quiz.busy && "opacity-60",
									)}
								>
									{/* 选项正文是块级 Markdown，原生按钮只做覆盖层，避免 button 内含 div/p。 */}
									<button
										type="button"
										disabled={quiz.busy}
										aria-pressed={active}
										aria-labelledby={optionContentId}
										onClick={() => quiz.selectOption(index)}
										className="absolute inset-0 z-10 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed"
									>
										<span className="sr-only" aria-hidden="true">{`${formatOptionLabel(index)} ${option}`}</span>
									</button>
									<span
										className={cn(
											"mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-sm bg-[var(--bg-elevated)] font-mono text-xs font-medium text-[var(--text-secondary)] lh-tabular",
											optionIsRight && "bg-[var(--semantic-mastered)] text-[var(--bg-canvas)]",
											optionIsWrongPicked && "bg-[var(--semantic-stuck)] text-[var(--bg-canvas)]",
										)}
									>
										{formatOptionLabel(index)}
									</span>
									<div id={optionContentId} className="min-w-0 flex-1">
										<MarkdownBody text={option} className="text-base" />
									</div>
									{optionIsRight && (
										<CheckCircle2Icon className="mt-1 size-4 shrink-0 text-[var(--semantic-mastered)]" aria-hidden="true" />
									)}
									{optionIsWrongPicked && (
										<XCircleIcon className="mt-1 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
									)}
								</div>
							);
						})}
					</div>
				)}

				{hasOptions && (
					<div className="mt-3">
						<input
							type="text"
							value={quiz.reasoning}
							onChange={(event) => quiz.setReasoning(event.target.value)}
							disabled={quiz.busy}
							aria-label="作答思路（选填）"
							placeholder="写一句判断理由（选填），提交后便于复盘"
							className="min-h-11 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors focus:border-[var(--accent-primary)] disabled:opacity-60 sm:min-h-9"
						/>
						{!quiz.attempt && !quiz.offlineOnly && !quiz.conflictLocked && !quiz.ungraded && (
							<GuessCheckbox checked={quiz.guessed} disabled={quiz.busy} onChange={quiz.setGuessed} />
						)}
					</div>
				)}

				<div className="mt-4 flex flex-wrap items-center gap-2">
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
							data-testid="study-ui-quiz-evidence-status"
							className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-3 text-sm text-[var(--text-primary)]"
						>
							<p className="font-medium">{quiz.attemptFeedback.summary}</p>
							{quiz.attempt?.error && (
								<p className="mt-1 text-sm text-[var(--semantic-stuck)]">{quiz.attempt.error}</p>
							)}
							<div className="mt-2.5 flex flex-wrap items-center gap-2">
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
							data-testid="study-ui-quiz-viewed-notice"
							className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
						>
							已记录查看解析；后续再次作答这道题时不会计为独立答对。
						</p>
					)}

					{!quiz.attemptFeedback && quiz.ungraded && (
						<div
							data-testid="study-ui-quiz-ungraded-notice"
							className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
						>
							<p>此题暂不支持自动判分，未记入学习证据；以下仅展示本地参考内容。</p>
							<div className="mt-2 flex flex-wrap items-center gap-2">
								<Link
									href={PRACTICE_ENTRY_HREF}
									className="inline-flex min-h-11 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] sm:min-h-8"
								>
									<TargetIcon className="size-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
									去刷题巩固
								</Link>
								<Link
									href={MISTAKES_ENTRY_HREF}
									className="inline-flex min-h-11 items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] sm:min-h-8"
								>
									查看错题本
								</Link>
							</div>
						</div>
					)}

					{!quiz.attemptFeedback && !quiz.ungraded && quiz.offlineOnly && quiz.explanationOpen && (
						<p
							data-testid="study-ui-quiz-offline-notice"
							className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs text-[var(--text-secondary)]"
						>
							当前不在已保存会话中，仅提供本地核对与解析，未记入学习证据。
						</p>
					)}

					{quiz.explanationOpen && (
						<div
							data-testid="study-ui-quiz-explanation"
							className="rounded-lg border-l-2 border-l-[var(--semantic-mastered)] bg-[var(--bg-canvas)] p-4"
						>
							{hasAnyReference ? (
								<>
									{resolvedAnswerText && (
										<p className="font-mono text-sm text-[var(--text-secondary)] lh-tabular">
											参考答案：{resolvedAnswerText}
										</p>
									)}
									{resolvedExplanation && (
										<div className={cn(resolvedAnswerText && "mt-2")}>
											<MarkdownBody text={resolvedExplanation} className="text-base" />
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

function renderBlock(
	block: StudyUiBlock,
	index: number,
	quizContext: { chatId: string | null; toolCallId: string },
) {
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
		case "quiz":
			return (
				<QuizBlock
					key={`${quizContext.chatId ?? "offline"}:${quizContext.toolCallId}:${index}`}
					block={block}
					chatId={quizContext.chatId}
					toolCallId={quizContext.toolCallId}
					blockIndex={index}
				/>
			);
		case "table": return <TableBlock key={index} block={block} />;
		case "keypoints": return <KeypointsBlock key={index} block={block} />;
		default: return <ExplainBlock key={index} block={block} />;
	}
}

export function StudyUiCard({ part }: ArtifactPartProps) {
	const actions = useContext(ChatActionsContext);
	const routerPathname = usePathname();
	const [browserPathname, setBrowserPathname] = useState<string | null>(null);
	// 在无 Next Router 的客户端测试或降级挂载环境中，于挂载后读取当前 pathname 以解析 /chat/[id]，避免 SSR 水合不一致。
	useEffect(() => {
		if (!routerPathname && typeof window !== "undefined") {
			setBrowserPathname(window.location?.pathname ?? null);
		}
	}, [routerPathname]);
	if (part.state === "output-error" && actions?.whiteboard) {
		return <div role="status" data-testid="whiteboard-output-error" className="mx-auto my-3 w-full max-w-2xl rounded-lg border border-[var(--border-hairline)] p-3 text-sm text-[var(--text-secondary)]">这次板书未能生成。已收到的文字讲解仍可阅读，可以继续提问。</div>;
	}
	if (part.state !== "output-available") return null;
	const chatId = resolveRealChatId(actions?.chatId, routerPathname ?? browserPathname);
	const spec: StudyUiSpec = normalizeStudyUi(part.output, "图文讲解");
	return (
		<article
			data-testid="study-ui-card"
			className="lh-study-ui mx-auto my-5 w-full max-w-[50rem] overflow-hidden rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)]"
		>
			<WhiteboardLesson
				key={`${chatId ?? "offline"}:${part.toolCallId}`}
				spec={spec}
				initialMode={actions?.whiteboard ? "board" : "article"}
				stateKey={chatId ? `${chatId}:${part.toolCallId}` : undefined}
				submit={actions?.submitArtifactText}
				recordQuizHint={async index => {
					const target = buildChatQuizTarget(chatId, part.toolCallId, index);
					if (!target) return false;
					const outcome = await submitQuizEvidence({ ...target, choice: null, hintRequested: true });
					// An ungraded response may mean a temporary source-read failure.
					return outcome.status === "viewed";
				}}
				fullWidth={index => FULL_WIDTH_TYPES.has(spec.blocks[index]!.type) || spec.blocks[index]!.type === "callout"}
				renderBlock={index => renderBlock(spec.blocks[index]!, index, { chatId, toolCallId: part.toolCallId })}
				header={<header className="border-b border-[var(--border-hairline)] px-6 pb-5 pt-6 sm:px-8">
				<div className="flex items-center gap-2 font-ui text-[12px] font-medium text-[var(--text-muted)] lh-tabular">
					<span className="size-2 rounded-full bg-[var(--accent-primary)]" />
					<span>图文讲解</span>
					<span className="text-[var(--border-strong)]">·</span>
					<span>{spec.blocks.length} 个模块</span>
				</div>
				{spec.title.includes("$") ? (
					<div role="heading" aria-level={3} className={TITLE_CLASS}>
						<InlineRichText text={spec.title} />
					</div>
				) : (
					<h3 className={TITLE_CLASS}>
						<InlineRichText text={spec.title} />
					</h3>
				)}
				{spec.subtitle && <div className="mt-2 max-w-2xl text-[14.5px] leading-[1.65] text-[var(--text-secondary)]"><InlineRichText text={spec.subtitle} /></div>}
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
			</header>}
			footer={spec.actions && spec.actions.length > 0 && (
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
			/>
		</article>
	);
}
