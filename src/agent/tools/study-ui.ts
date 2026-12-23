import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { STUDY_UI_TOOL, normalizeStudyUi, studyUiFallbackTitle } from "../../core/study-ui.ts";
import { serverExecute } from "../tool-execute.ts";

/**
 * 模型侧的画布描述。字段刻意保持扁平、几乎全部可选：
 * 弱模型最常见的失败是漏字段、把数组写成字符串、或者只写一句标题。
 * 真正的修补在 core/study-ui.ts，工具边界只负责接收、解析、返回。
 */
const blockSchema = Type.Object({
	type: Type.Optional(Type.String({
		description: "卡片类型：explain、steps、compare、formula、timeline、flashcards、quiz、table、keypoints、note、explorer。",
	})),
	title: Type.Optional(Type.String()),
	body: Type.Optional(Type.String()),
	items: Type.Optional(Type.Union([Type.Array(Type.String()), Type.String()])),
	leftTitle: Type.Optional(Type.String()),
	leftItems: Type.Optional(Type.Union([Type.Array(Type.String()), Type.String()])),
	rightTitle: Type.Optional(Type.String()),
	rightItems: Type.Optional(Type.Union([Type.Array(Type.String()), Type.String()])),
	columns: Type.Optional(Type.Union([Type.Array(Type.String()), Type.String()])),
	rows: Type.Optional(Type.Array(Type.Array(Type.String()))),
	formula: Type.Optional(Type.String()),
	note: Type.Optional(Type.String()),
	cards: Type.Optional(Type.Array(Type.Object({
		front: Type.String(),
		back: Type.String(),
	}))),
	question: Type.Optional(Type.String()),
	options: Type.Optional(Type.Union([Type.Array(Type.String()), Type.String()])),
	answer: Type.Optional(Type.String()),
	explanation: Type.Optional(Type.String()),
	preset: Type.Optional(Type.String({ description: "explorer 预设：secant-tangent。" })),
	caption: Type.Optional(Type.String()),
	paramLabel: Type.Optional(Type.String()),
	min: Type.Optional(Type.Number()),
	max: Type.Optional(Type.Number()),
	step: Type.Optional(Type.Number()),
	initial: Type.Optional(Type.Number()),
});

export const studyUiInputSchema = Type.Object({
	title: Type.Optional(Type.String({ description: "画布标题，短而具体。" })),
	subtitle: Type.Optional(Type.String({ description: "一句话说明这张画布解决什么困惑。" })),
	layout: Type.Optional(Type.Union([Type.Literal("focus"), Type.Literal("split")])),
	summary: Type.Optional(Type.String({ description: "完整讲解；即使卡片渲染失败也能读。" })),
	blocks: Type.Optional(Type.Array(blockSchema)),
	actions: Type.Optional(Type.Array(Type.Object({
		label: Type.String(),
		prompt: Type.String(),
	}))),
	sources: Type.Optional(Type.Array(Type.String())),
});

function parseStructuredString(value: unknown): unknown {
	if (typeof value !== "string") return value;
	const trimmed = value.trim();
	if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return value;
	try {
		return JSON.parse(trimmed) as unknown;
	} catch {
		return value;
	}
}

export const studyUiTool: AgentTool<typeof studyUiInputSchema> = {
	name: STUDY_UI_TOOL,
	label: STUDY_UI_TOOL,
	description:
		"把讲解组织成一张可交互的『讲解画布』，直接显示在学生的问题下面。\n\n" +
		"适合用画布的场景：对比两个概念、拆解推导步骤、展示时间线、解释公式、整理表格、做记忆卡、出检查题。\n" +
		"不适合的场景：一句就能答完的事实、纯闲聊、需要严格逐字引用的内容。\n\n" +
		"要求：\n" +
		"- 画布是补充，不能代替回答。先用普通文字给出结论，再调用本工具组织讲解。\n" +
		"- 至少写 2 个 blocks，最多 8 个；每个 block 必须有可读内容，不要把关键信息只放在标题里。\n" +
		"- 中文要像老师当面讲，短句，具体，不堆术语。\n" +
		"- 公式用 $...$ 或 $$...$$；不要输出 HTML、React 或脚本。\n" +
		"- 如果内容很长，画布只保留骨架，完整解释放在正文里。\n\n" +
		"示例：\n" +
		"```json\n" +
		JSON.stringify({
			title: "为什么导数表示瞬时速度",
			subtitle: "从平均速度逼近到瞬时速度",
			summary: "平均速度是位移差除以时间差。让时间差越来越小，平均速度就逼近某一刻的瞬时速度。",
			blocks: [
				{ type: "steps", title: "三步理解", items: ["先算一段时间内的平均速度", "把时间差缩短", "观察比值趋于哪个数"] },
				{ type: "formula", title: "核心式", formula: "v(t)=\\lim_{\\Delta t\\to 0}\\frac{s(t+\\Delta t)-s(t)}{\\Delta t}=s'(t)", note: "极限不是近似，它给出某一刻的速度。" },
				{ type: "compare", leftTitle: "平均速度", leftItems: ["对应一段时间", "用总位移除以总时间"], rightTitle: "瞬时速度", rightItems: ["对应一个时刻", "用导数"] },
			],
			actions: [
				{ label: "换个例子", prompt: "用一个生活里的例子再讲一遍导数和瞬时速度。" },
				{ label: "出一道题", prompt: "出一道判断平均速度和瞬时速度的题，先别给答案。" },
			],
		}, null, 2) +
		"\n```",
	parameters: studyUiInputSchema,
	prepareArguments: ((args: unknown) => {
		if (typeof args !== "object" || args === null || Array.isArray(args)) return args;
		const raw = args as Record<string, unknown>;
		return {
			...raw,
			blocks: parseStructuredString(raw.blocks),
			actions: parseStructuredString(raw.actions),
		};
	}) as AgentTool<typeof studyUiInputSchema>["prepareArguments"],
	execute: serverExecute(STUDY_UI_TOOL, studyUiInputSchema, (input) => {
		const raw = input as Record<string, unknown>;
		const fallback = typeof raw.title === "string" ? raw.title : studyUiFallbackTitle(
			typeof raw.summary === "string" ? raw.summary : "讲解画布",
		);
		return normalizeStudyUi(input, fallback);
	}),
};
