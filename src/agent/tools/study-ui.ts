import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import {
	STUDY_UI_TOOL,
	normalizeStudyUi,
	studyUiFallbackTitle,
	type StudyUiExplorerPreset,
	type StudyUiSpec,
} from "../../core/study-ui.ts";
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

const attentionExample = "主图把固定的四个分数同乘 √d_k，除回 √d_k 后权重不随维度变化。这是人为构造。对随机输入，稳定方差不能保证分数分布或权重不变。可展开下方独立的方差实验，先猜再切换一维和二维。";
const secantLimit = "本例 Δt≠0 时差商 Δs/Δt=2+Δt。Δt→0 时，差商的极限是导数 2，斜率误差 |Δt| 的极限是 0。";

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
		description:
			"explorer 交互图解预设（参数与控件以真实能力为准）：\n" +
			"- secant-tangent：割线逼近切线/导数瞬时速度；min/max/step/initial/paramLabel 控制 Δt 滑块。\n" +
			"- flux-induction：磁通量与感应电动势/楞次定律；initial 为时间 t（0..6.28 秒，每格 0.04 秒）。\n" +
			"- attention-weights：Transformer 缩放点积注意力，仅 initial 控制 d_k（1..512）。" + attentionExample + "\n" +
			"- quadratic-parabola：二次函数顶点与根；initial 为初始 a（显式 0 保留），默认 a=1、h=0.5、k=-1.5。\n" +
			"- binary-search：固定有序数组二分查找/不存在的目标；仅 title/caption 展示内容，没有滑块或可拖动边界。\n" +
			"- ohms-law：欧姆定律：理想直流电源与定值电阻，电阻 R=5/10/20/30/60 Ω，初始 10 Ω，滑块为电压 U 0..12 V，initial 为初始电压（默认 6，显式 0 保留）；只在给定工作范围内近似为通过原点直线、温度等条件不变的欧姆元件上用 I=U/R，不能笼统说金属或电解液满足，R=U/I 是定义式不能当作电压决定电阻，I=0 时不可相除。",
	})),
	caption: Type.Optional(Type.String()),
	paramLabel: Type.Optional(Type.String({ description: "时间间隔滑块标签，仅 secant-tangent 使用。" })),
	min: Type.Optional(Type.Number({ description: "explorer 滑块最小值；仅 secant-tangent 的 Δt 滑块实际使用。" })),
	max: Type.Optional(Type.Number({ description: "explorer 滑块最大值；仅 secant-tangent 的 Δt 滑块实际使用。" })),
	step: Type.Optional(Type.Number({ description: "explorer 滑块步长；仅 secant-tangent 的 Δt 滑块实际使用。" })),
	initial: Type.Optional(Type.Number({ description: "explorer 初始值：secant-tangent 的 Δt、flux-induction 的时间 t、attention-weights 的 d_k、quadratic-parabola 的 a、ohms-law 的初始电压；范围内显式 0 保留；binary-search 不使用。" })),
});

export const studyUiInputSchema = Type.Object({
	title: Type.Optional(Type.String({ description: "图文讲解标题，短而具体。" })),
	subtitle: Type.Optional(Type.String({ description: "一句话说明这份讲解解决什么困惑。" })),
	layout: Type.Optional(Type.Union([Type.Literal("focus"), Type.Literal("split")])),
	summary: Type.Optional(Type.String({ description: "完整讲解；即使卡片渲染失败也能读。" })),
	blocks: Type.Optional(Type.Array(blockSchema)),
	actions: Type.Optional(Type.Array(Type.Object({
		label: Type.String({ description: "追问按钮文案，准确概括要发送的消息，题目数量要一致。" }),
		prompt: Type.String({ description: "学生点击时发送的完整追问。此按钮不能改变实验参数或执行其他操作。" }),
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

interface ExplorerToolMeta {
	preset: StudyUiExplorerPreset;
	initial: Record<string, number>;
	operations: string[];
	constraints: string[];
}

const EXPLORER_OPERATIONS: Record<StudyUiExplorerPreset, readonly string[]> = {
	"secant-tangent": [
		"拖动 Δt 滑块（min/max/step 生效）",
		"播放或暂停 Δt 逼近动画",
		"点击快照或重置 Δt",
	],
	"flux-induction": [
		"拖动时间 t 滑块",
		"切换 ω = 1 或 2",
		"播放或暂停",
	],
	"attention-weights": [
		"拖动 d_k 滑块（1..512）",
		"点击常见维度 1/4/16/64/256/512",
		"切换不缩放（Q·Kᵀ）或除以 √d_k",
		"展开“方差相同，分布也一样吗？”小实验，先预测二维缩放点积等于零的概率，提交后切换一维和二维看分布。此实验独立于主图的 d_k 滑块",
	],
	"quadratic-parabola": [
		"拖动 a、h、k 滑块",
		"重置为本题的初始参数",
	],
	"binary-search": [
		"选择目标数 56（命中）或 30（未找到）",
		"点击上一步/下一步查看 low、high、mid 与伪代码高亮",
		"点击重置回到第 1 步",
		"预测下一步去左半区或右半区并即时核对",
	],
	"ohms-law": [
		"拖动电压 U 滑块 0..12 V（步进 1 V）",
		"更换定值电阻 5/10/20/30/60 Ω（初始 10 Ω）",
		"先猜再试：选择预测、代入电路核对、再试一题或一键重置",
	],
};

const EXPLORER_CONSTRAINTS: Record<StudyUiExplorerPreset, readonly string[]> = {
	"secant-tangent": [
		"s(t)=t²，t₀=1，切线斜率 v(1)=2",
		"割线斜率 Δs/Δt=(s(1+Δt)−s(1))/Δt。" + secantLimit,
		"滑块只演示从右侧逼近。导数要求左右差商趋近同一有限值。学生想先试时，仅回答他问的概念，等他描述观察再揭示变化趋势和数值",
	],
	"flux-induction": [
		"Φ(t)=cos(ωt)，感应电动势 E(t)=−dΦ/dt=ω sin(ωt)，ω=1 或 2",
		"单匝闭合电阻回路，忽略自感。外磁通量的变化率为正时，感应磁场沿负法向；变化率为负时沿正法向。变化率为零时电动势为零",
		"时间 t 从 0 到 6.28 秒，步长 0.04 秒；6.28 只接近 2π",
	],
	"attention-weights": [
		"注意力权重为 softmax(Q·Kᵀ/√d_k)；不缩放时为 softmax(Q·Kᵀ)",
		attentionExample,
		"若 q、k 的所有分量相互独立、零均值、单位方差，则点积方差为 d_k，缩放后方差为 1。相同方差不推出相同分布，也不保证每次的权重相同。不能用最大权重断定梯度消失",
		"小实验中所有分量独立且等概率取 ±1。缩放点积在 d_k=1 时只取 ±1，在 d_k=2 时可取 −√2、0、√2，各自概率为 1/4、1/2、1/4，方差同为 1，分布却不同。学生要先自己试时，标题和正文都不要提前揭晓结果",
		"d_k 范围 1..512；使用固定的 4 个 token 示例分数",
	],
	"quadratic-parabola": [
		"f(x)=a(x−h)²+k，a≠0 时顶点 (h,k)；a>0 开口向上，a<0 开口向下",
		"a=0 时是常数函数 y=k，没有唯一顶点。此时 k=0 时所有实数都是根，k≠0 时无根",
		"仅在 a≠0 时考察 −k/a，负值无实根，零为重根 x=h，正值有两根 x=h±√(−k/a)",
		"未指定初值时 a=1、h=0.5、k=-1.5。重置恢复本题初值；滑块范围 a∈[-2.5,2.5]、h∈[-3,3]、k∈[-4,4]",
	],
	"binary-search": [
		"固定升序数组 [2,5,8,12,16,23,38,56]（下标 0..7）；目标 56 可命中，30 不存在",
		"闭区间 low ≤ high；mid=floor((low+high)/2)",
		"arr[mid]<target 时 low=mid+1，arr[mid]>target 时 high=mid−1（排除中点，避免区间不缩小）",
		"命中返回下标；low>high 时正常结束并报告未找到（返回 −1）",
		"没有滑块，不能手动拖动 low/high 边界；min/max/step/initial 不用于此预设",
	],
	"ohms-law": [
		"理想直流电源与定值电阻，I=U/R；U=0 时 I=0 A，电阻由元件决定",
		"只在给定工作范围内近似为通过原点直线、温度等条件不变的欧姆元件上用 I=U/R；不能笼统说金属或电解液满足",
		"R=U/I 是定义式，不能当作电压决定电阻；I=0 时不可相除（0/0 无意义）",
		"I–U 直线斜率 1/R 只由定值电阻决定；电压 0..12 V（步进 1 V），电阻档位 5/10/20/30/60 Ω，初始 10 Ω",
	],
};

function explorerInitial(
	preset: StudyUiExplorerPreset,
	initial: number | undefined,
): Record<string, number> {
	switch (preset) {
		case "ohms-law":
			return { voltage: initial ?? 6, resistor: 10 };
		case "binary-search":
			return { target: 56, stepIndex: 0 };
		case "flux-induction":
			return { time: initial ?? 1.04, omega: 1 };
		case "attention-weights":
			return { d_k: initial ?? 64 };
		case "quadratic-parabola":
			return { a: initial ?? 1, h: 0.5, k: -1.5 };
		default:
			return { deltaT: initial ?? 0.6 };
	}
}

/**
 * 只为本次规范化结果里真实出现的 explorer 块生成本次预设、初值、操作与数学约束。
 * 不读题面或标题/说明关键词，避免按案例或文字猜测能力；结果不写入 details/存档。
 */
function explorerToolMeta(spec: StudyUiSpec): ExplorerToolMeta[] | undefined {
	const out: ExplorerToolMeta[] = [];
	for (const block of spec.blocks) {
		if (block.type !== "explorer") continue;
		const preset = block.preset ?? "secant-tangent";
		out.push({
			preset,
			initial: explorerInitial(preset, block.initial),
			operations: [...EXPLORER_OPERATIONS[preset]],
			constraints: [...EXPLORER_CONSTRAINTS[preset]],
		});
	}
	return out.length > 0 ? out : undefined;
}

export const studyUiTool: AgentTool<typeof studyUiInputSchema> = {
	name: STUDY_UI_TOOL,
	label: STUDY_UI_TOOL,
	description:
		"把讲解整理成一份『图文并茂、可交互』的图文讲解，直接显示在用户的问题下面。\n\n" +
		"适用场景：任何概念机制、公式推导、对比辨析、物理过程、算法原理、时间线、知识梳理、检查题。\n" +
		"不适用场景：一句话就能答完的简单事实、纯闲聊。\n\n" +
		"图文并茂原则（非常重要）：\n" +
		"- 先看学生允许讲到哪一步。学生只要提示或只解释某一步时直接短答，不用此工具。需要交互实验时按学生指定的初值配置，操作留给他做。\n" +
		"- 优先至少包含 1 个视觉/交互块：\n" +
		"  • 讲导数/瞬时速度/平均变化率 → 用 `explorer`（preset: \"secant-tangent\"）\n" +
		"  • 讲法拉第电磁感应/磁通量/楞次定律 → 用 `explorer`（preset: \"flux-induction\"）\n" +
		"  • 讲 Transformer Attention/为何除以 √d_k → 用 `explorer`（preset: \"attention-weights\"）\n" +
		"  • 讲二次函数图像/顶点/判别式 → 用 `explorer`（preset: \"quadratic-parabola\"）\n" +
		"  • 讲二分查找 / 有序数组查找 / 每次排除一半 → 用 `explorer`（preset: \"binary-search\"）\n" +
		"  • 讲欧姆定律 / 电流与电压、电阻的关系 → 用 `explorer`（preset: \"ohms-law\"，理想直流电源与定值电阻，R=5/10/20/30/60 Ω，初始 10 Ω）\n" +
		"  • 其他流程、因果链、结构关系、概念地图 → 用 `diagram`（Mermaid graph LR / graph TD / sequenceDiagram）\n" +
		"  • 数值大小、权重占比、前后对比 → 用 `bars`（横向比例条）\n" +
		"- 一般写 2 到 8 个 blocks。学生只想试一下时可只用一个 explorer。一次调用完成一份讲解，正文不重复卡片，不能猜测学生屏幕上的状态。\n" +
		"explorer 预设真实能力（构造参数以此为准，不能虚构操作）：\n" +
		"- secant-tangent：拖动 Δt（min/max/step/initial/paramLabel 生效），播放/暂停逼近、快照与重置；s(t)=t²，t₀=1，0.05≤Δt≤1.50 秒。" + secantLimit + "学生要求先试时别提前揭示观察结果。\n" +
		"- flux-induction：拖动时间 t（initial 生效），切换 ω 为 1 或 2、播放或暂停；Φ=cos(ωt)，E=−dΦ/dt。\n" +
		"- attention-weights：拖动 d_k（仅 initial 生效，1..512），点常见维度、切换是否除以 √d_k。" + attentionExample + "\n" +
		"- quadratic-parabola：调 a/h/k 滑块与重置；initial 为初始 a（显式 0 保留），默认 a=1、h=0.5、k=-1.5，a=0 时是常数 y=k。\n" +
		"- binary-search：固定有序数组 [2,5,8,12,16,23,38,56]，选择目标 56/30、上一步/下一步、重置、预测左/右；没有滑块，不能手动拖动 low/high 边界（min/max/step/initial 不生效）。\n" +
		"- ohms-law：调电压滑块 0..12 V（步进 1，initial 为初始电压，默认 6，显式 0 保留）、更换定值电阻 5/10/20/30/60 Ω（默认 10 Ω）、先猜再试。\n" +
		"调用成功只表示服务端生成受控讲解结构，不代表客户端已渲染、学生已操作或已学会。以返回的初值和可用操作为准，不猜测屏幕状态；只请学生试一项并等他反馈。\n" +
		"- 用 `ohms-law` 时只在给定工作范围内近似为通过原点直线、温度等条件不变的欧姆元件上用 I=U/R：不能笼统说金属或电解液满足，R=U/I 是定义式不能当作电压决定电阻，I=0 时不可相除。\n" +
		"- 生活类比或核心洞见用 `callout`（tone: \"analogy\" | \"warning\" | \"success\" | \"info\"）。\n" +
		"- 中文像老师当面讲，短句，具体；公式用 $...$ 或 $$...$$；不要输出 HTML、React 或脚本。\n\n" +
		"参数结构（必须遵守，避免校验失败）：\n" +
		"- 追问按钮会发送一条消息。只可引用返回的 actions 中实际存在的 label 原文。别把标题、例题或建议当成按钮。\n" +
		"- `blocks` 直接传对象数组。actions、bars 等嵌套数组、对象保持原结构，别包成 JSON 字符串，避免双重字符串化。\n" +
		"- 简短示例：\n" +
		"```json\n" +
		JSON.stringify({
			title: "五本书里，小说占多少？",
			summary: "五本书中有三本小说，两本科普书。小说占 3 ÷ 5 = 60%。",
			blocks: [
				{ type: "explain", body: "用小说的本数除以总本数，3 ÷ 5 = 0.6，也就是 60%。" },
				{ type: "bars", title: "每类书占全部书的百分比", unit: "%", bars: [{ label: "小说", value: 60, max: 100 }, { label: "科普书", value: 40, max: 100 }] },
			],
			actions: [{ label: "换个数量", prompt: "再放进一本小说，占比会怎样变？先给我一个提示。" }],
		}) +
		"\n```\n\n" +
		"示例 1（交互图解 + 公式 + 对比）：\n" +
		"```json\n" +
		JSON.stringify({
			title: "为什么导数表示瞬时速度",
			subtitle: "拖动 Δt，亲眼看割线逼近切线",
			summary: "固定时刻 t，让非零时间间隔趋近 0。如果平均速度趋近同一个有限值，这个极限就是 t 时刻的瞬时速度。",
			blocks: [
				{ type: "explorer", title: "拖动滑块看逼近", preset: "secant-tangent", caption: "把 Δt 调小一次，比较割线和切线的斜率。" },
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
				{ type: "bars", title: "一个查询向量经过缩放和 Softmax 后的示例权重", unit: "%", bars: [{ label: "当前词（主语）", value: 46, max: 100, tone: "accent" }, { label: "动词", value: 32, max: 100, tone: "mastered" }, { label: "其余词", value: 22, max: 100, tone: "muted" }] },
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
		const spec = normalizeStudyUi(input, fallback);
		const explorer = explorerToolMeta(spec);
		if (!explorer) return spec;
		// 模型可见文本保留原 spec 顶层字段并附带精简 explorer 元数据；
		// details 保持原始合法 spec，避免元数据进入存档或改变前端契约。
		// toToolResult 的 { text, details } 分支会把 text 作为 content、details 原样保留。
		return {
			text: JSON.stringify({ ...spec, explorer }),
			details: spec,
		};
	}),
};
