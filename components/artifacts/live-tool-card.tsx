"use client";

import { ChevronRight } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { streamedBoardSteps, type ArtifactPartProps } from "@/src/core";
import { PlainMathText, renderPlainMathTex } from "@/components/plain-math-text";
import { rememberLearnerOutcome } from "./tool-call-card";

/**
 * The LIVE tool-input card (owner, streaming round 2026-10-01): what a
 * tool call looks like while the agent WRITES it. A tool part sits in
 * `input-streaming` for its whole execution (the bridge defers
 * input-available to tool_execution_end), so this card IS the working
 * state — spinner + shimmered activity label in the header (the retired
 * transcript bottom line's text, same recipe as the thinking row), and
 * the streaming input itself watchable on expand. The moment the call
 * settles, the part re-renders through the artifact registry and the
 * quiet settled card replaces this one.
 *
 * The one working-state grammar everywhere (owner): Braille spinner +
 * Shimmer(duration 1) — the thinking row, this card, the sidebar row.
 */
interface StreamingToolPart {
	type: string;
	state: string;
	toolCallId: string;
	input?: unknown;
}

const ACTIVITY_LABELS: Record<string, string> = {
	read: "正在读取文件…",
	ls: "正在列出目录…",
	find: "正在查找文件…",
	grep: "正在搜索文件内容…",
	research: "正在派发调研…",
	demo: "正在生成演示…",
	visual: "正在生成图表…",
	pdf: "正在阅读 PDF…",
	plan_init: "正在绘制学习计划…",
	probe_done: "正在整理评估…",
	quiz: "正在出题…",
	probe: "正在出题…",
	ask_user_question: "正在出题…",
	explain: "正在出题…",
	recall: "正在出题…",
	study_ui: "正在整理图文讲解…",
	show_image: "正在打开图片…",
	problem: "正在出练习题…",
	conclude: "正在揭晓这道题…",
	remember_learner: "正在记下学习记忆…",
	study_plan: "正在查看学习计划…",
	calculate: "正在计算验算…",
	search_knowledge: "正在查你的资料…",
	list_sessions: "正在查看学习记录…",
	list_propositions: "正在查看知识地图…",
};

function activityLabel(tool: string): string {
	return ACTIVITY_LABELS[tool] ?? `正在运行 ${tool}`;
}

export function LiveToolCard({ part }: ArtifactPartProps) {
	const p = part as StreamingToolPart;
	const tool = p.type.replace(/^tool-/, "");
	const inp = (p.input ?? {}) as Record<string, unknown>;
	// The headline argument (ToolCallCard's rule, shown as given): path for
	// read/ls, pattern for find/grep, session for list_propositions.
	let arg = "";
	if (typeof inp.path === "string" && inp.path) arg = inp.path;
	else if (typeof inp.pattern === "string" && inp.pattern) arg = inp.pattern;
	else if (typeof inp.session === "string" && inp.session) arg = inp.session;

	const hasInput = p.input != null && Object.keys(inp).length > 0;
	const activity = activityLabel(tool);
	// Unlike other trace cards, a live study_ui input can contain unpublished
	// assessment keys. Do not expose the raw JSON even on expansion.
	if (tool === "study_ui") return <section data-testid="live-whiteboard" role="status" aria-label="正在生成板书"
		className="mx-auto my-3 w-full max-w-2xl space-y-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
		<p className="flex items-center gap-2 text-sm text-[var(--text-secondary)]"><BrailleSpinner label="正在生成板书" />正在生成板书…</p>
		{streamedBoardSteps(p.input).map((step, index) => {
			const formula = step.formula?.replace(/^\$+|\$+$/g, "").trim();
			return <div key={index} data-testid="live-whiteboard-step" className="min-w-0 space-y-2 rounded-lg bg-[var(--bg-elevated)] p-3">
				{step.title && <div className="font-medium text-sm"><PlainMathText text={step.title} /></div>}
				{step.body && <div className="whitespace-pre-wrap break-words text-sm leading-relaxed"><PlainMathText text={step.body} /></div>}
				{formula && renderPlainMathTex(formula, true) && <div className="overflow-x-auto"><PlainMathText text={"$$" + formula + "$$"} /></div>}
				{step.items.length > 0 && <ol className="list-decimal space-y-1 pl-5 text-sm">{step.items.map((item,i)=><li key={i}><PlainMathText text={item} /></li>)}</ol>}
			</div>;
		})}
		<p className="text-xs text-[var(--text-muted)]">讲解完成后即可逐页查看和圈选追问。</p>
	</section>;
	const memoryStatus = tool === "remember_learner" ? rememberLearnerOutcome(p) : null;

	return (
		<details
			data-testid="live-tool-card"
			data-tool={tool}
			data-status={memoryStatus?.status}
			className="group mx-auto my-1 w-full max-w-2xl select-none"
		>
			<summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
				<BrailleSpinner label={`${activity} · 实时`} />
				<Shimmer duration={1} className="text-xs">
					{activity}
				</Shimmer>
				{memoryStatus && (
					<span data-testid="remember-learner-status" className={`shrink-0 ${memoryStatus.className}`}>
						{memoryStatus.label}
					</span>
				)}
				{arg && <span className="truncate">{arg}</span>}
				<ChevronRight className="size-3 shrink-0 opacity-50 transition-transform group-open:rotate-90" />
			</summary>
			<div className="mt-2 rounded-[10px] border bg-card p-3 text-xs">
				<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">输入（生成中）</div>
				<pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[12px] leading-relaxed">
					{hasInput ? JSON.stringify(p.input, null, 2) : "…"}
				</pre>
			</div>
		</details>
	);
}
