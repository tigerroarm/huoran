import { regionsIntersect, type BoardRegion } from "../../src/core/whiteboard-lesson.ts";

export type BoardTarget = "figure" | "formula";
export const BOARD_STEPS = [
	{
		title: "从题图读出已知条件",
		formula: "s(t)=t^2",
		caption: "设时间以秒、位移以米计。求 t = 1 s 时的瞬时速度。",
		figureNote: "横坐标是时间，纵坐标是位移。点 P 的坐标为 (1, 1)，对应 1 秒时位移 1 米。",
		formulaNote: "位移函数给出任意时刻的位置。代入 t = 1 得到 1 米；求速度还需要研究位移随时间的变化率。",
	},
	{
		title: "构造平均速度",
		formula: String.raw`\frac{s(1+h)-s(1)}{h}=2+h`,
		caption: "取正的时间增量 h；平均速度是两时刻的位移差除以时间差。",
		figureNote: "P 与 Q 之间的割线斜率就是这段时间内的平均速度。图中取 h = 0.5 s，所以斜率是 2.5 m/s。",
		formulaNote: "将 (1+h)² 展开为 1+2h+h²，与 s(1)=1 相减，再除以 h（h ≠ 0），得到 2+h。",
	},
	{
		title: "取极限，得到瞬时速度",
		formula: String.raw`v(1)=\lim_{h\to0}(2+h)=2\,\mathrm{m/s}`,
		caption: "当 h 趋近于 0 时，平均速度趋近于 2 m/s。对可导函数，导数给出瞬时速度。",
		figureNote: "割线的极限是 P 点的切线，图中切线斜率为 2。函数曲线上的位置并不是速度坐标。",
		formulaNote: "极限只依赖 h 趋近 0 时的函数值。先约去 h，再令 h 趋近 0，避免直接把分母代成 0。",
	},
] as const;

export function findBoardTarget(mark: BoardRegion, candidates: readonly { id: BoardTarget; region: BoardRegion }[]): BoardTarget | null {
	let selected: BoardTarget | null = null;
	let best = 0;
	for (const { id, region } of candidates) {
		if (!regionsIntersect(mark, region)) continue;
		const width = Math.min(mark.right, region.right) - Math.max(mark.left, region.left);
		const height = Math.min(mark.bottom, region.bottom) - Math.max(mark.top, region.top);
		const area = (region.right - region.left) * (region.bottom - region.top);
		const ratio = area > 0 ? (width * height) / area : 0;
		// Avoid mistaking tiny border overlaps for a deliberate circle.
		if (ratio > best && ratio >= 0.04) { best = ratio; selected = id; }
	}
	return selected;
}

export const BOARD_QUESTION = "已知物体的位移函数如下，求第 2 秒末的瞬时速度。";
export const BOARD_OPTIONS = [
	{ value: "2", label: "2 m/s", feedback: "2 m/s 是 t = 1 s 时的瞬时速度。现在需要把 t = 2 代入导函数。" },
	{ value: "4", label: "4 m/s", feedback: "位移函数的导数为时刻的两倍，代入 2 秒得到 4 m/s。" },
	{ value: "0", label: "0 m/s", feedback: "位移函数随时间递增；在 t=2 s 时，切线斜率不为零。" },
] as const;
export type BoardAnswer = (typeof BOARD_OPTIONS)[number]["value"];
export type BoardQuiz = { selected: BoardAnswer | null; submitted: boolean; assisted: boolean };
export const EMPTY_BOARD_QUIZ: BoardQuiz = { selected: null, submitted: false, assisted: false };

export function chooseBoardAnswer(state: BoardQuiz, answer: BoardAnswer): BoardQuiz {
	return state.submitted ? state : { ...state, selected: answer };
}
export function submitBoardAnswer(state: BoardQuiz): BoardQuiz {
	return state.submitted || state.selected === null ? state : { ...state, submitted: true };
}
export function requestBoardHint(state: BoardQuiz): BoardQuiz {
	return state.submitted ? state : { ...state, assisted: true };
}
export function retryBoardAnswer(state: BoardQuiz): BoardQuiz {
	return { selected: null, submitted: false, assisted: state.assisted || state.submitted };
}
export function boardAnswerFeedback(state: BoardQuiz): string | null {
	if (!state.submitted) return null;
	const option = BOARD_OPTIONS.find(o => o.value === state.selected);
	if (!option) return null;
	if (state.selected === "4") return (state.assisted ? "参考提示或前次尝试后答对。" : "独立答对。") + option.feedback;
	return "再想一步。" + option.feedback;
}

export const RETELL_POINTS = [
	{ id: "difference", title: "先计算位移差", feedback: "说明平均速度应为两时刻的位移差除以时间差。" },
	{ id: "limit", title: "让时间增量趋近于 0", feedback: "说明平均速度的极限是瞬时速度，而分母不能直接等于 0。" },
	{ id: "slope", title: "联系切线斜率", feedback: "将物理上的瞬时速度与位移–时间图上切线的斜率联系起来。" },
] as const;
