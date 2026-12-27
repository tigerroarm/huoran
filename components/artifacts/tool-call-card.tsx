"use client";

import { ChevronRight } from "lucide-react";
import type { ArtifactPartProps } from "@/src/core";

/**
 * The generic tool-call card (sources v1, 2026-09-19): a quiet, collapsed
 * one-liner per synchronous tool call — the tool name plus the headline
 * argument — expandable to the full input and output. The user's spec:
 * "at least the tool name; for read, the file name; everything collapsed
 * by default; not distracting — background stuff." Unregistered tools
 * still render nothing (chat.tsx's registry default); this card is only
 * for the learner-filesystem set (read/ls/find/grep) where the call IS
 * worth a trace in the transcript.
 */

interface ToolCallPart {
	type: string;
	state: string;
	toolCallId: string;
	input?: unknown;
	output?: unknown;
	errorText?: string;
}

/** The collapsed headline argument per tool: path for read/ls/show_image, pattern for
 *  find/grep — shown as given, never resolved (the absolute path lands in
 *  the expanded view when present in the output). */
function headlineArg(tool: string, input: unknown): string {
	const inp = (input ?? {}) as Record<string, unknown>;
	if (tool === "read" || tool === "ls" || tool === "show_image") {
		const p = typeof inp.path === "string" && inp.path.length > 0 ? inp.path : "~";
		return p;
	}
	if (typeof inp.pattern === "string") return inp.pattern;
	// list_propositions: the session id is the call's subject — the
	// collapsed line reads "list_propositions chat_…". Shown as given
	// (the id is exactly what list_sessions reported to the model).
	if (tool === "list_propositions" && typeof inp.session === "string" && inp.session.length > 0) {
		return inp.session;
	}
	return "";
}

/** Render a tool result body: plain strings verbatim, image-bearing read
 *  results show their text + an attachment note (the image itself is the
 *  model's — the learner sees only that it happened). */
function outputText(output: unknown): string | null {
	if (output == null) return null;
	if (typeof output === "string") return output;
	if (typeof output === "object" && "text" in (output as Record<string, unknown>)) {
		const o = output as { text?: unknown; images?: unknown[] };
		const text = typeof o.text === "string" ? o.text : null;
		const n = Array.isArray(o.images) ? o.images.length : 0;
		return n > 0 ? `${text ?? ""}\n[已向模型附加 ${n} 张图片]`.trim() : text;
	}
	try {
		return JSON.stringify(output, null, 2);
	} catch {
		return String(output);
	}
}

const TOOL_DISPLAY_LABELS: Record<string, string> = {
	list_sessions: "查阅历史学习记录",
	search_knowledge: "检索知识库",
	remember_learner: "记入学习记忆",
	list_propositions: "查看知识命题",
	study_plan: "查看学习计划",
	calculate: "计算验算",
	read: "读取资料",
	grep: "搜索内容",
	find: "查找文件",
	ls: "浏览目录",
	show_image: "查看图片",
};

export type RememberLearnerStatus = "saved" | "ephemeral" | "unsaved" | "failed" | "pending" | "unknown";

export interface RememberLearnerOutcome {
	status: RememberLearnerStatus;
	label: string;
	className: string;
}

const REMEMBER_LEARNER_STATUS: Record<RememberLearnerStatus, { label: string; className: string }> = {
	saved: { label: "已保存", className: "text-success" },
	ephemeral: { label: "仅本次（未保存）", className: "text-warning" },
	unsaved: { label: "未保存", className: "text-warning" },
	failed: { label: "失败", className: "text-error" },
	pending: { label: "进行中", className: "text-muted-foreground" },
	unknown: { label: "未知", className: "text-muted-foreground" },
};

function plainRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: null;
}

/** 只按结构化结果判断记忆写入状态；不解析 message 文本，避免把拒绝或未知结果说成成功。
 *  旧版成功结果只有 { ok: true, id, message }（没有 saved 字段），仍需识别为已保存。 */
export function rememberLearnerOutcome(part: {
	state?: unknown;
	output?: unknown;
	errorText?: unknown;
}): RememberLearnerOutcome {
	const state = typeof part.state === "string" ? part.state : "";
	const status: RememberLearnerStatus = (() => {
		if (state === "output-error" || typeof part.errorText === "string") return "failed";
		if (state === "input-streaming" || state === "input-available") return "pending";
		if (state !== "output-available") return "unknown";
		const output = plainRecord(part.output);
		if (!output) return "unknown";
		const ephemeral = output.reason === "ephemeral_scope" || output.scope === "ephemeral";
		// 先判否定结果：即使异常记录同时带 saved:true，也不能误报成功。
		if (output.saved === false || output.ok === false) return ephemeral ? "ephemeral" : "unsaved";
		if (output.saved === true) return "saved";
		if (output.ok === true) return "saved";
		return "unknown";
	})();
	return { status, ...REMEMBER_LEARNER_STATUS[status] };
}

export function ToolCallCard({ part }: ArtifactPartProps) {
	const p = part as ToolCallPart;
	const tool = p.type.replace(/^tool-/, "");
	const displayLabel = TOOL_DISPLAY_LABELS[tool];
	const memoryStatus = tool === "remember_learner" ? rememberLearnerOutcome(p) : null;
	const arg = headlineArg(tool, p.input);
	const out = outputText(p.output);
	const pending = p.state === "input-streaming" || p.state === "input-available";
	const failed = p.state === "output-error" || typeof p.errorText === "string";
	return (
		<details
			data-testid="tool-call-card"
			data-tool={tool}
			data-status={memoryStatus?.status}
			className="group mx-auto my-1 w-full max-w-2xl select-none"
		>
			<summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground [&::-webkit-details-marker]:hidden">
				<span className={`font-medium ${displayLabel ? "" : "uppercase tracking-wide"} ${failed ? "text-error" : ""}`}>
					{displayLabel ?? tool}
				</span>
				{memoryStatus && (
					<span data-testid="remember-learner-status" className={`shrink-0 ${memoryStatus.className}`}>
						· {memoryStatus.label}
					</span>
				)}
				{arg && <span className="truncate">{arg}</span>}
				<ChevronRight className="size-3 shrink-0 opacity-50 transition-transform group-open:rotate-90" />
			</summary>
			<div className="mt-2 space-y-2 rounded-[10px] border bg-card p-3 text-xs">
				{p.input != null && (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							输入
						</div>
						<pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-[12px] leading-relaxed">
							{JSON.stringify(p.input, null, 2)}
						</pre>
					</div>
				)}
				{typeof p.errorText === "string" ? (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							错误
						</div>
						<pre className="whitespace-pre-wrap break-all font-mono text-[12px] text-error">
							{p.errorText}
						</pre>
					</div>
				) : out != null ? (
					<div>
						<div className="mb-1 font-medium uppercase tracking-wide text-muted-foreground">
							输出
						</div>
						<pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all font-mono text-[12px] leading-relaxed">
							{out}
						</pre>
					</div>
				) : memoryStatus?.status === "failed" ? (
					<div className="text-error">工具执行失败。</div>
				) : memoryStatus?.status === "pending" || pending ? (
					<div className="text-muted-foreground italic">运行中…</div>
				) : memoryStatus?.status === "unknown" ? (
					<div className="text-muted-foreground">没有可识别的结果。</div>
				) : p.state !== "output-available" ? (
					<div className="text-muted-foreground italic">状态未知</div>
				) : null}
			</div>
		</details>
	);
}
