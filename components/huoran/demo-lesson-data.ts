import type { StudyUiBlock } from "@/src/core";

/**
 * 离线示范课「为什么导数能表示瞬时速度？」的数据与数学真值定义。
 *
 * 关键约束：
 * 1. 所有函数表达式与数值严格对齐既有 ExplorerWidget（secant-tangent）：
 *    s(t) = t²，锚点 t₀ = 1.00，s(1) = 1.00，切线斜率 v(1) = s'(1) = 2.00。
 * 2. 题库完全内置离线，零模型调用，支持一分钟内走完「预测 → 探索 → 练习 → 复练/摘要」。
 */

export const DEMO_LESSON_TITLE = "为什么导数能表示瞬时速度？";
export const DEMO_LESSON_SUBTITLE =
	"看 Δt 越缩越小，平均速度怎样逼近 t = 1 s 的瞬时速度。";

/** 与 components/artifacts/explorer-widget.tsx 中 secant-tangent 保持同一函数真值。 */
export const DEMO_ANCHOR_T0 = 1.0;
export const DEMO_INITIAL_DT = 1.0;
export const DEMO_CONVERGENCE_EPSILON = 0.1;

export function demoDisplacement(t: number): number {
	return t * t;
}

export function demoInstantVelocity(t: number): number {
	return 2 * t;
}

export function demoAverageVelocity(t0: number, dt: number): number {
	if (dt === 0) return Number.NaN;
	return (demoDisplacement(t0 + dt) - demoDisplacement(t0)) / dt;
}

export function isDemoDtConverged(dt: number): boolean {
	return Math.abs(demoAverageVelocity(DEMO_ANCHOR_T0, dt) - demoInstantVelocity(DEMO_ANCHOR_T0)) <=
		DEMO_CONVERGENCE_EPSILON + 1e-6;
}

/**
 * 传给既有 ExplorerWidget 的标准 block：
 * 初始 Δt = 1.00（对应 [1, 2] 平均速度 3.00 m/s），与第 1 步预测情境直接衔接；
 * caption 与 ExplorerWidget 内置收敛替换句式对齐，且不含 $ 符号以保持纯文本零开销。
 */
export const DEMO_EXPLORER_BLOCK: StudyUiBlock = {
	type: "explorer",
	preset: "secant-tangent",
	title: "割线逼近切线：s(t) = t² 在 t₀ = 1.00 处",
	paramLabel: "拖动 Δt → 0.05",
	min: 0.05,
	max: 1.5,
	step: 0.05,
	initial: DEMO_INITIAL_DT,
	caption: "随着时间间隔 Δt 不断缩小，赤陶橙割线逐渐与钴蓝切线重合。想一想，Δt = 0.05 s 时的平均速度等于切线斜率吗？",
};

export interface DemoChoiceOption {
	id: string;
	letter: "A" | "B" | "C" | "D";
	label: string;
	detail?: string;
}

export interface DemoPredictionOption extends DemoChoiceOption {
	/** 选完后在探索页给出的对照反馈（非判错，仅帮助比对直觉与实测结果）。 */
	reflection: string;
}

export const DEMO_PREDICTION_OPTIONS: readonly DemoPredictionOption[] = [
	{
		id: "p1",
		letter: "A",
		label: "1 m/s",
		detail: "把前 1 秒的位移 1 m 直接除以 1 s",
		reflection: "你猜的是 1 m/s（0 到 1 s 的平均速度）。小车一直在加速，t = 1 s 这一刻的瞬时速度比前 1 秒平均速度更快，是极限 2.00 m/s。",
	},
	{
		id: "p2",
		letter: "B",
		label: "2 m/s",
		detail: "比前 1 秒平均速度 1 m/s 快，但比第 2 秒平均速度 3 m/s 慢",
		reflection: "你的直觉命中了。拖动滑块把 Δt 缩到 0.05 s，平均速度是 2.05 m/s，只是很接近 2.00 m/s。瞬时速度是 Δt 趋近 0 时的极限 2.00 m/s。",
	},
	{
		id: "p3",
		letter: "C",
		label: "3 m/s",
		detail: "直接取 t = 1 s 到 t = 2 s 的平均速度",
		reflection: "你猜的是 3 m/s（1 到 2 s 的平均速度）。缩小 Δt 后会发现，3 m/s 混进了 1 s 之后继续加速的部分。t = 1 s 的瞬时速度是极限 2.00 m/s。",
	},
	{
		id: "p4",
		letter: "D",
		label: "算不出来",
		detail: "某一瞬间没有时间间隔，Δs / Δt 会变成 0 / 0",
		reflection: "你注意到了关键：Δt = 0 时分母为 0，原式没有定义，不能直接代入。拖动滑块看看，Δt 越来越接近 0 时，平均速度 Δs / Δt 趋近一个确定的有限值 2.00 m/s，这个极限才是导数。",
	},
];

export interface DemoQuestionItem {
	id: string;
	tag: string;
	stem: string;
	options: readonly DemoChoiceOption[];
	correctOptionId: string;
	/** 仅给思路脚手架，绝不直接透露答案选项字母或最终答案。 */
	hint: string;
	/** 独立参考答案，与提示严格拆分为两个按钮。 */
	answerText: string;
	/** 提交锁定后的批改解释。 */
	explanation: string;
}

export interface DemoPracticeQuestion extends DemoQuestionItem {
	/** 错题回顾后的同类变式复练题，避免仅凭记忆重选原题字母。 */
	retry: DemoQuestionItem;
}

export const DEMO_PRACTICE_QUESTIONS: readonly DemoPracticeQuestion[] = [
	{
		id: "q1",
		tag: "概念辨析",
		stem: "小车位移为 s(t) = t²（米）。求 t = 1 s 的瞬时速度时，为什么不能直接把 Δt = 0 代入平均速度 Δs / Δt，而要观察 Δt → 0 的趋势？",
		options: [
			{ id: "a", letter: "A", label: "直接代 Δt = 0 会得到无意义的 0/0；先在 Δt ≠ 0 时化简为 2 + Δt，再让 Δt → 0 才能锁定 2 m/s" },
			{ id: "b", letter: "B", label: "因为 t = 1 s 那一刻小车暂时静止，只有经过一段时间后才有速度" },
			{ id: "c", letter: "C", label: "因为把位移 s(1) 除以 1 s 得 1 m/s 就已经是瞬时速度，不需要 Δt" },
			{ id: "d", letter: "D", label: "因为割线斜率永远固定不变，所以无论 Δt 取多少结果都相同" },
		],
		correctOptionId: "a",
		hint: "先想想分母为 0 时除法有没有意义，再把分子 (1 + Δt)² − 1 展开，看看消去 Δt 后平均速度变成了什么式子。",
		answerText:
			"参考答案：A。Δt ≠ 0 时，[(1 + Δt)² − 1] / Δt 约分得到 2 + Δt。当 Δt 趋近 0 时，差商若趋近同一个有限值，这个极限才是导数，即 2 m/s。",
		explanation:
			"Δt = 0 时分母为 0，Δs / Δt 没有定义，不能直接代入。本题在 Δt ≠ 0 时约分得到 Δs / Δt = 2 + Δt，这是区间上的平均速度。当 Δt 趋近 0 时，若差商从两侧都趋近同一个有限值，这个极限才是导数，也就是 t = 1 s 的瞬时速度 2 m/s。",
		retry: {
			id: "q1-retry",
			tag: "错题复练 · 概念",
			stem: "对 s(t) = t²，在 [1, 1 + Δt] 上的平均速度是 2 + Δt。当 Δt 依次缩小为 1.0、0.5、0.2、0.05 s 时，下面哪项描述正确？",
			options: [
				{ id: "a", letter: "A", label: "平均速度依次为 3.00、2.50、2.20、2.05 m/s，割线逐步逼近斜率为 2.00 的切线" },
				{ id: "b", letter: "B", label: "随着 Δt 越来越小，平均速度会一路降到 0 m/s" },
				{ id: "c", letter: "C", label: "平均速度始终保持 3.00 m/s，不会随 Δt 变化" },
				{ id: "d", letter: "D", label: "当 Δt = 0.05 s 时平均速度等于 1.05 m/s" },
			],
			correctOptionId: "a",
			hint: "把 Δt = 1.0、0.5、0.2、0.05 依次代入 2 + Δt，观察数列往哪个极限值靠拢。",
			answerText:
				"参考答案：A。代入 2 + Δt 依次得到 3.00、2.50、2.20、2.05 m/s。0.05 s 时的 2.05 m/s 只是近似，瞬时速度是极限 2.00 m/s。",
			explanation: "时间间隔 Δt 缩小时，位移 Δs 同步缩小，但比值 2 + Δt 趋近 2.00 m/s。Δt = 0.05 s 时平均速度 2.05 m/s 只是近似，极限 2.00 m/s 才是瞬时速度。",
		},
	},
	{
		id: "q2",
		tag: "数值变式",
		stem: "同一辆小车仍满足 s(t) = t²（米）。把观察时刻换到 t₀ = 2 s：它在 [2, 2.5] 这 0.5 s 内的平均速度，与 t = 2 s 时的瞬时速度分别是多少？",
		options: [
			{ id: "a", letter: "A", label: "平均速度 4.00 m/s，瞬时速度 4.00 m/s" },
			{ id: "b", letter: "B", label: "平均速度 4.50 m/s，瞬时速度 4.00 m/s" },
			{ id: "c", letter: "C", label: "平均速度 4.50 m/s，瞬时速度 2.00 m/s" },
			{ id: "d", letter: "D", label: "平均速度 2.25 m/s，瞬时速度 4.00 m/s" },
		],
		correctOptionId: "b",
		hint: "先算位移 Δs = s(2.5) − s(2)，别忘了除以 Δt = 0.5。瞬时速度则把 t = 2 代入导数 s'(t) = 2t，不要沿用 t = 1 的数值。",
		answerText: "参考答案：B。位移 Δs = 6.25 − 4 = 2.25 m，平均速度 2.25 / 0.5 = 4.50 m/s。瞬时速度 v(2) = 2 × 2 = 4.00 m/s。",
		explanation:
			"在 [2, 2.5] 上，位移 Δs = 2.5² − 2² = 2.25 m，除以时间间隔 Δt = 0.5 s 得到平均速度 4.50 m/s（注意 2.25 是位移，不是速度）。因为小车在这半秒内继续加速，区间平均速度高于起点 t = 2 s 的瞬时速度 v(2) = s'(2) = 4.00 m/s。",
		retry: {
			id: "q2-retry",
			tag: "错题复练 · 换时刻",
			stem: "仍对 s(t) = t²（米），把观察时刻换到 t₀ = 3 s：小车在 [3, 3.5] 内的平均速度与 t = 3 s 时的瞬时速度分别是多少？",
			options: [
				{ id: "a", letter: "A", label: "平均速度 3.25 m/s，瞬时速度 6.00 m/s" },
				{ id: "b", letter: "B", label: "平均速度 6.00 m/s，瞬时速度 6.00 m/s" },
				{ id: "c", letter: "C", label: "平均速度 6.50 m/s，瞬时速度 6.00 m/s" },
				{ id: "d", letter: "D", label: "平均速度 6.50 m/s，瞬时速度 9.00 m/s" },
			],
			correctOptionId: "c",
			hint: "先算 s(3.5) = 12.25 与 s(3) = 9 的差值，再除以 Δt = 0.5；瞬时速度用导数 s'(t) = 2t 在 t = 3 处求值。",
			answerText: "参考答案：C。平均速度 = (12.25 − 9) / 0.5 = 6.50 m/s；瞬时速度 v(3) = 2 × 3 = 6.00 m/s。",
			explanation: "Δs = 3.25 m，除以 Δt = 0.5 s 得平均速度 6.50 m/s；瞬时速度为 s'(3) = 6.00 m/s，注意不要把位移 s(3) = 9 m 当成速度。",
		},
	},
	{
		id: "q3",
		tag: "函数变式",
		stem: "现在换一辆加速度更大的小车，位移公式变为 s(t) = 3t²（米）。那么它在 t = 1 s 时的瞬时速度是多少？",
		options: [
			{ id: "a", letter: "A", label: "3 m/s" },
			{ id: "b", letter: "B", label: "6 m/s" },
			{ id: "c", letter: "C", label: "9 m/s" },
			{ id: "d", letter: "D", label: "12 m/s" },
		],
		correctOptionId: "b",
		hint: "照样写出区间 [1, 1 + Δt] 的平均速度 [3(1 + Δt)² − 3] / Δt，展开消去 Δt 后看 Δt → 0 的极限。",
		answerText: "参考答案：B。平均速度化简为 6 + 3Δt，令 Δt → 0 得 6 m/s（对应导数 s'(t) = 6t 在 t = 1 的值）。",
		explanation:
			"Δs = 3(1 + Δt)² − 3 = 6Δt + 3(Δt)²，除以 Δt 得平均速度 6 + 3Δt。当 Δt → 0 时极限为 6 m/s。位移变成原来的 3 倍，同一时刻的瞬时速度也同步变为原来的 3 倍。",
		retry: {
			id: "q3-retry",
			tag: "错题复练 · 换函数",
			stem: "如果小车位移公式改为 s(t) = 4t²（米），它在 t = 1 s 时的瞬时速度是多少？",
			options: [
				{ id: "a", letter: "A", label: "4 m/s" },
				{ id: "b", letter: "B", label: "6 m/s" },
				{ id: "c", letter: "C", label: "8 m/s" },
				{ id: "d", letter: "D", label: "16 m/s" },
			],
			correctOptionId: "c",
			hint: "化简 [4(1 + Δt)² − 4] / Δt，消去分母的 Δt 后再令 Δt → 0。",
			answerText: "参考答案：C。平均速度为 8 + 4Δt，当 Δt → 0 时瞬时速度为 8 m/s（即 s'(t) = 8t 在 t = 1 的值）。",
			explanation: "Δs / Δt = [4(1 + 2Δt + Δt²) − 4] / Δt = 8 + 4Δt，取 Δt → 0 得到 8 m/s。",
		},
	},
];

export const DEMO_TAKEAWAYS: readonly string[] = [
	"平均速度 = 位移 Δs / 时间 Δt = 割线斜率。在 [t₀, t₀ + Δt] 上，Δs 是位移，不是路程。",
	"瞬时速度 = 切线斜率 = 导数。Δt ≠ 0 时先化简差商，当 Δt 趋近 0 时，若差商趋近同一个有限值，这个极限才是导数。",
	"同一方法可迁移：对 s(t) = a·t²，化简后平均速度为 2at₀ + a·Δt，因此任意时刻瞬时速度为 s'(t) = 2at。",
];
