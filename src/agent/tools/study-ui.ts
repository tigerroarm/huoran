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
		description: "卡片类型：explain、steps、compare、formula、timeline、flashcards、quiz、table、keypoints、note。",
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
		"结构：\n" +
		"- 顶层按需填写 title（短而具体）、subtitle（一句话说明困惑）、summary（完整讲解的兜底）、blocks、actions、sources；" +
		"layout 可填 focus 或 split，省略时由 blocks 推断。\n" +
		"- 每个 block 必须有 type 与可读内容，按类型只填对应字段：" +
		"explain/note 用 body（note 可作补充）；steps/timeline/keypoints 用 items；" +
		"compare 用 leftTitle/leftItems 与 rightTitle/rightItems；formula 用 formula 与 note；" +
		"flashcards 用 cards（每张含 front、back）；quiz 用 question、options、answer 与 explanation；table 用 columns 与二维数组 rows。\n" +
		"- actions 每项含 label 与 prompt，写成能直接点击的下一步追问。\n\n" +
		"内容依据：\n" +
		"- 所有标题、正文、例子、公式、题目、选项和 actions 都必须紧扣学生这次的问题、当前主题、上面的讲解或本轮查到的材料，沿用同一套术语和具体语境。\n" +
		"- 不要照搬任何固定例题或模板内容，也不要为了填满结构编造与当前问题无关的事实、公式或题目；本轮材料不足以支撑某类卡片时就省略它，不要硬凑。\n" +
		"- sources 只列本轮实际依据的资料；没有就省略，不要编造来源。",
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
