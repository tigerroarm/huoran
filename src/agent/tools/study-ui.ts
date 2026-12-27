import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { STUDY_UI_TOOL, normalizeStudyUi, studyUiFallbackTitle } from "../../core/study-ui.ts";
import { serverExecute } from "../tool-execute.ts";

/**
 * 模型侧的图文讲解描述。字段刻意保持扁平、几乎全部可选：
 * 弱模型最常见的失败是漏字段、把数组写成字符串、或者只写一句标题。
 * 真正的修补在 core/study-ui.ts，工具边界只负责接收、解析、返回。
 */
const barItemSchema = Type.Object({
	label: Type.String({ description: "标签名，简短具体。" }),
	value: Type.Number({ description: "数值。" }),
	max: Type.Optional(Type.Number({ description: "可选上限，默认取数组最大值。" })),
	note: Type.Optional(Type.String({ description: "右侧或下方短说明。" })),
	tone: Type.Optional(Type.Union([
		Type.Literal("accent"),
		Type.Literal("stuck"),
		Type.Literal("mastered"),
		Type.Literal("muted"),
	])),
});

const blockSchema = Type.Object({
	type: Type.Optional(Type.String({
		description: "卡片类型：explain、steps、compare、formula、timeline、flashcards、quiz、table、keypoints、note、callout、diagram、bars、explorer。",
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
	formula: Type.Optional(Type.String({ description: "纯 LaTeX 公式内容（不要加 $$ 或 $ 围栏，不要混入中文说明；文字解释放 note 或 body）。" })),
	note: Type.Optional(Type.String()),
	tone: Type.Optional(Type.Union([
		Type.Literal("info"),
		Type.Literal("warning"),
		Type.Literal("success"),
		Type.Literal("analogy"),
	], { description: "callout 语气：info、warning、success、analogy。" })),
	diagram: Type.Optional(Type.String({ description: "diagram 类型的 Mermaid 源码（无需写 ```mermaid 围栏）。节点含空格或符号请用引号，如 B[\"u = x^3\"]。" })),
	bars: Type.Optional(Type.Array(barItemSchema, { description: "bars 类型的横向对比柱状图数据。" })),
	unit: Type.Optional(Type.String({ description: "bars 数值单位，如 % 或 s。" })),
	cards: Type.Optional(Type.Array(Type.Object({
		front: Type.String(),
		back: Type.String(),
	}))),
	question: Type.Optional(Type.String()),
	options: Type.Optional(Type.Union([Type.Array(Type.String()), Type.String()])),
	answer: Type.Optional(Type.String()),
	explanation: Type.Optional(Type.String()),
	preset: Type.Optional(Type.String({
		description: "explorer 交互图解预设：secant-tangent（割线逼近切线/导数瞬时速度）、flux-induction（磁通量与感应电动势/楞次定律）、attention-weights（Transformer 缩放点积注意力 softmax 随 d_k 变化）、quadratic-parabola（二次函数顶点与根）、binary-search（二分查找/有序数组中查目标数：真实二分步骤、上下界与中点、伪代码高亮、左/右预测与未找到边界）。",
	})),
	caption: Type.Optional(Type.String()),
	paramLabel: Type.Optional(Type.String()),
	min: Type.Optional(Type.Number()),
	max: Type.Optional(Type.Number()),
	step: Type.Optional(Type.Number()),
	initial: Type.Optional(Type.Number()),
});

export const studyUiInputSchema = Type.Object({
	title: Type.Optional(Type.String({ description: "图文讲解标题，短而具体。" })),
	subtitle: Type.Optional(Type.String({ description: "一句话说明这份讲解解决什么困惑。" })),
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
		"把讲解整理成一份『图文并茂、可交互』的图文讲解，直接显示在用户的问题下面。\n\n" +
		"适用场景：任何概念机制、公式推导、对比辨析、物理过程、算法原理、时间线、知识梳理、检查题。\n" +
		"不适用场景：一句话就能答完的简单事实、纯闲聊。\n\n" +
		"图文并茂原则（非常重要）：\n" +
		"- 讲解先用简短正文给结论，再调用本工具配图与结构化卡片，避免大段纯文字墙。\n" +
		"- 优先至少包含 1 个视觉/交互块：\n" +
		"  • 讲导数/瞬时速度/平均变化率 → 用 `explorer`（preset: \"secant-tangent\"）\n" +
		"  • 讲法拉第电磁感应/磁通量/楞次定律 → 用 `explorer`（preset: \"flux-induction\"）\n" +
		"  • 讲 Transformer Attention/为何除以 √d_k → 用 `explorer`（preset: \"attention-weights\"）\n" +
		"  • 讲二次函数图像/顶点/判别式 → 用 `explorer`（preset: \"quadratic-parabola\"）\n" +
		"  • 讲二分查找 / 有序数组查找 / 每次排除一半 → 用 `explorer`（preset: \"binary-search\"）\n" +
		"  • 其他流程、因果链、结构关系、概念地图 → 用 `diagram`（Mermaid graph LR / graph TD / sequenceDiagram）\n" +
		"  • 数值大小、权重占比、前后对比 → 用 `bars`（横向比例条）\n" +
		"- 至少写 2 个 blocks，最多 8 个；每个 block 都要有干货内容。\n" +
		"- 生活类比或核心洞见用 `callout`（tone: \"analogy\" | \"warning\" | \"success\" | \"info\"）。\n" +
		"- 中文像老师当面讲，短句，具体；公式用 $...$ 或 $$...$$；不要输出 HTML、React 或脚本。\n\n" +
		"参数结构（必须遵守，避免校验失败）：\n" +
		"- `blocks` 直接传对象数组（每个元素是 JSON 对象），`actions` 以及 `items`、`options`、`cards`、`bars`、`rows` 等所有嵌套数组、对象也都直接传数组/对象；不要把数组或对象用 `JSON.stringify` 包成 JSON 字符串，也不要双重字符串化。字符串里的引号、换行和反斜杠按正常 JSON 规则转义。\n" +
		"- 最小合法输入（`blocks` 与嵌套数据都是原生 JSON 数组/对象）：\n" +
		"```json\n" +
		JSON.stringify({
			title: "为什么会有四季",
			summary: "地轴倾斜让同一纬度在不同季节获得的太阳辐射不同。",
			blocks: [
				{ type: "explain", body: "地轴倾斜造成太阳高度角和昼长的季节变化。" },
				{ type: "bars", title: "示意占比", unit: "%", bars: [{ label: "甲", value: 60 }, { label: "乙", value: 40 }] },
			],
			actions: [{ label: "举个例子", prompt: "用本地气候再解释一次。" }],
		}, null, 2) +
		"\n```\n\n" +
		"示例 1（交互图解 + 公式 + 对比）：\n" +
		"```json\n" +
		JSON.stringify({
			title: "为什么导数表示瞬时速度",
			subtitle: "拖动 Δt，亲眼看割线逼近切线",
			summary: "平均速度是位移差除以时间差；把时间差缩到趋近 0，割线斜率就收敛成瞬时速度。",
			blocks: [
				{ type: "explorer", title: "拖动滑块看逼近", preset: "secant-tangent", caption: "把 Δt 往 0.05 拖，看割线和蓝色切线几乎重合。" },
				{ type: "formula", title: "定义式", formula: "v(t)=\\lim_{\\Delta t\\to 0}\\frac{s(t+\\Delta t)-s(t)}{\\Delta t}=s'(t)", note: "极限给出的就是那一瞬间的斜率。" },
				{ type: "compare", leftTitle: "平均速度", leftItems: ["对应一段时间 Δt", "几何上是割线斜率"], rightTitle: "瞬时速度", rightItems: ["对应一个时刻 t₀", "几何上是切线斜率"] },
			],
			actions: [
				{ label: "换个例子", prompt: "用一个地铁刹车或手机充电的例子再讲一遍导数。" },
				{ label: "出一道题", prompt: "出一道判断平均速度和瞬时速度的题，先别给答案。" },
			],
		}, null, 2) +
		"\n```\n\n" +
		"示例 2（流程图 + 比例条 + 类比）：\n" +
		"```json\n" +
		JSON.stringify({
			title: "Self-Attention 怎么决定重点看谁",
			subtitle: "打分 → 缩放 → 归一化 → 加权求和",
			blocks: [
				{ type: "diagram", title: "计算流程", diagram: "graph LR\n  Q[\"Query 找什么\"] --> S[\"点积打分 Q·Kᵀ\"]\n  K[\"Key 有什么\"] --> S\n  S --> N[\"除以 √d_k 再 Softmax\"]\n  N --> O[\"按权重汇总 Value\"]" },
				{ type: "bars", title: "缩放前后的权重示例", unit: "%", bars: [{ label: "当前词（主语）", value: 46, max: 100, tone: "accent" }, { label: "动词", value: 32, max: 100, tone: "mastered" }, { label: "其余词", value: 22, max: 100, tone: "muted" }] },
				{ type: "callout", tone: "analogy", title: "生活类比", body: "像在图书馆找书：Query 是你手里的主题词，Key 是每本书的索引标签，Value 是书里的正文。" },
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
			typeof raw.summary === "string" ? raw.summary : "图文讲解",
		);
		return normalizeStudyUi(input, fallback);
	}),
};
