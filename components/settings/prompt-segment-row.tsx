"use client";

import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Toggle } from "./controls";

const SEGMENT_NAMES: Record<string, string> = {
	Base: "基础",
	"System prompt": "系统提示词",
	Method: "方法",
	Doctrine: "教学准则",
	Planning: "规划",
	"Probe doctrine": "探查准则",
	Voice: "语气",
	Accuracy: "准确性",
	"Mental model": "心智模型",
	"Huoran cn": "豁然中文",
	"Question tools": "出题工具",
	Teaching: "授课",
	Confidence: "置信度",
	Predictions: "预测",
	"Learner files": "学习者资料",
	"Question principles": "出题原则",
	"Side conversations": "侧边对话",
	Formatting: "格式",
	Jobs: "后台任务",
	Demos: "演示",
	Images: "图片",
	Style: "文风",
	Readme: "说明",
};

export function promptSegmentName(path: string): string {
	const name = (path.split("/").at(-1) ?? "").replace(/\.[^.]+$/, "").replace(/^[\d-]+/, "").replace(/-+/g, " ");
	const display = name.charAt(0).toUpperCase() + name.slice(1);
	return SEGMENT_NAMES[display] ?? display;
}

export function PromptSegmentRow({ path, usageHint, hasOverride, enabled, busy, switching, error, onView, onEdit, onToggle }: {
	path: string;
	usageHint?: string;
	hasOverride: boolean;
	enabled: boolean;
	busy: boolean;
	switching: boolean;
	error?: string;
	onView: (row: HTMLDivElement) => void;
	onEdit: (row: HTMLDivElement) => void;
	onToggle: (enabled: boolean) => void;
}) {
	const name = promptSegmentName(path);
	const row = useRef<HTMLDivElement>(null);
	return <div ref={row} role="group" aria-label={name} tabIndex={-1} data-testid={`prompt-segment-${path}`} className="border-t border-border/50 py-2 font-ui focus-visible:outline-1 focus-visible:outline-ring">
		<div data-testid={`prompt-row-${path}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
			<div className="min-w-0 flex-1 basis-44">
				<p className="font-prose text-(length:--lh-prose-size) text-foreground">{name}</p>
				{usageHint && <p className="mt-0.5 text-xs text-muted-foreground">{usageHint}</p>}
			</div>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
				<Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => { if (row.current) onView(row.current); }}>查看默认版本</Button>
				<Button type="button" size="xs" variant="outline" className={cn("w-[17ch]", switching && !busy && "disabled:opacity-100")} disabled={busy || switching} onClick={() => { if (row.current) onEdit(row.current); }}>
					{hasOverride ? "编辑覆盖版本" : "+ 添加覆盖版本"}
				</Button>
				<div className="flex items-center gap-2 sm:ml-2">
					<span className="w-[20ch] text-xs text-muted-foreground">当前使用：<span className="text-foreground">{enabled ? "你的版本" : "默认版本"}</span></span>
					<span className={cn("flex", !hasOverride && "opacity-40")}>
						<Toggle label={`Use your override for ${name}`} ariaLabel={`为 ${name} 使用覆盖版本`} title="改用你的覆盖版本，不再使用默认版本" checked={enabled} disabled={!hasOverride || busy || switching} onChange={onToggle} />
					</span>
				</div>
			</div>
		</div>
		{error && <p role="alert" className="mt-1 text-xs text-error">{error}</p>}
	</div>;
}
