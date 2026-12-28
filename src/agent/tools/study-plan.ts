import { Type } from "typebox";
import { validStudyDate } from "../../core/study-stats.ts";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";

export const STUDY_PLAN_TOOL = "study_plan";
export const STUDY_PLAN_MIN_MINUTES = 1;
export const STUDY_PLAN_MAX_MINUTES = 480;

/** 当轮聊天内的计划查询状态。由 chat-handler 每轮新建并共享给本轮的“记忆写入”端口；
 * 只用于当轮防护，不能跨轮复用或挂到模块全局，否则会误拦下一轮的长期记忆。 */
export interface PlanMemoryTurnState {
	planQueried: boolean;
}

export function createPlanMemoryTurnState(): PlanMemoryTurnState {
	return { planQueried: false };
}

export function markPlanMemoryTurn(state: PlanMemoryTurnState | undefined): void {
	if (state) state.planQueried = true;
}

/** 在 pi 的工具准备阶段按结构化 toolCall 名标记整批调用（并行/顺序均先于执行），
 * 避免模型把 remember_learner 排在 study_plan 前面时绕过当轮边界。 */
export function markPlanMemoryTurnFromMessage(state: PlanMemoryTurnState | undefined, message: unknown): void {
	if (!state) return;
	const content = (message as { content?: unknown } | null | undefined)?.content;
	if (!Array.isArray(content)) return;
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const item = block as { type?: unknown; name?: unknown };
		if (item.type === "toolCall" && item.name === STUDY_PLAN_TOOL) {
			state.planQueried = true;
			return;
		}
	}
}

/** 包装只读计划端口：真正查询前先把本轮标为计划相关，只读查询本身不变。 */
export function markStudyPlanPort<Q, R>(studyPlan: (query: Q) => R, state: PlanMemoryTurnState): (query: Q) => R {
	return (query) => {
		markPlanMemoryTurn(state);
		return studyPlan(query);
	};
}

/** 附加在 study_plan 结果 note 的边界说明；临时预算/相对日期/当前档案状态不是长期记忆。 */
export const STUDY_PLAN_MEMORY_NOTE =
	"本轮查询返回的计划、minutes 临时预算、相对日期和当前课程/档案状态只用于当轮，不写入长期学习记忆，也不要声称已记住或已保存。";

export interface StudyPlanQuery {
	minutes?: number;
	course?: string;
	/** 仅当学生明确说出自己当地今天的 YYYY-MM-DD 日期时传入。 */
	date?: string;
	/** 学生明确要求备考并说出绝对考试日期 YYYY-MM-DD；与相对日期字段互斥。 */
	examDate?: string;
	/** 相对考试日期：0 本周、1 下周，必须与 examWeekday 同时传入。 */
	examWeek?: 0 | 1;
	/** 相对考试日期的星期：1 周一..7 周日，必须与 examWeek 同时传入。 */
	examWeekday?: number;
	/** 相对考试日期：今天后的若干天，0..365；与其他考试日期字段互斥。 */
	examInDays?: number;
}

export interface StudyPlanChoice {
	title: string;
	link: string;
}

export interface StudyPlanCourse {
	title: string;
	goal: string;
	examDate: string | null;
	link: string;
}

export interface StudyPlanTask {
	course: string;
	title: string;
	reason: string;
	minutes: number;
	stage: string;
	link: string;
}

export interface StudyPlanLink {
	label: string;
	url: string;
}

export type StudyPlanStatus =
	| "ok"
	| "no_plan"
	| "no_courses"
	| "course_not_found"
	| "ambiguous_course"
	| "unavailable";

export interface StudyPlanResult {
	status: StudyPlanStatus;
	readOnly: true;
	date: string;
	dateSource: "student" | "browser" | "server_estimate";
	minutes: number;
	courses: StudyPlanCourse[];
	tasks: StudyPlanTask[];
	links: StudyPlanLink[];
	choices?: StudyPlanChoice[];
	/** 满足条件时额外返回的考试日期建议；只读，不改动实际课程记录。 */
	examSuggestion?: {
		date: string;
		link: string;
	};
	truncated?: true;
	note: string;
}

/** 服务端只读查询端口；具体实现由 chat-handler 注入，工具层不读存储。 */
export type StudyPlan = (input: StudyPlanQuery) => StudyPlanResult;

const schema = Type.Object({
	minutes: Type.Optional(Type.Integer({
		minimum: STUDY_PLAN_MIN_MINUTES,
		maximum: STUDY_PLAN_MAX_MINUTES,
		description: "学生明确说出的可用总分钟数，整数 1..480；没提就不要传，服务端沿用课程默认时长。",
	})),
	course: Type.Optional(Type.String({
		description: "学生明确指出的课程精确标题，或唯一明确匹配的标题片段；不确定、同名或可能多门匹配时不要传或先问清。",
	})),
	date: Type.Optional(Type.String({
		description: "仅当学生明确说出自己当地今天的日期时传 YYYY-MM-DD；不要猜测或把服务端日期当学生本地日期。",
	})),
	examDate: Type.Optional(Type.String({
		description: "仅当学生明确要求备考并说出考试日期时传有效绝对日期 YYYY-MM-DD；不能与相对日期字段同时传。",
	})),
	examWeek: Type.Optional(Type.Integer({
		minimum: 0,
		maximum: 1,
		description: "仅当学生明确要求备考并用“本周/下周”说考试日期时传：0 本周、1 下周；必须与 examWeekday 同时传，且不能与 examDate 或 examInDays 同时传。",
	})),
	examWeekday: Type.Optional(Type.Integer({
		minimum: 1,
		maximum: 7,
		description: "上述相对考试日期的星期：1 周一..7 周日；必须与 examWeek 同时传。",
	})),
	examInDays: Type.Optional(Type.Integer({
		minimum: 0,
		maximum: 365,
		description: "仅当学生明确要求备考并说考试在若干天后时传 0..365 的整数；不能与 examDate、examWeek 或 examWeekday 同时传。",
	})),
});

function inputProblems(input: unknown): string[] {
	if (!input || typeof input !== "object" || Array.isArray(input)) return ["参数必须是对象。"];
	const raw = input as {
		minutes?: unknown;
		course?: unknown;
		date?: unknown;
		examDate?: unknown;
		examWeek?: unknown;
		examWeekday?: unknown;
		examInDays?: unknown;
	};
	const problems: string[] = [];
	if (raw.minutes !== undefined) {
		if (
			typeof raw.minutes !== "number" ||
			!Number.isInteger(raw.minutes) ||
			raw.minutes < STUDY_PLAN_MIN_MINUTES ||
			raw.minutes > STUDY_PLAN_MAX_MINUTES
		) {
			problems.push(`minutes 必须是 ${STUDY_PLAN_MIN_MINUTES} 到 ${STUDY_PLAN_MAX_MINUTES} 之间的整数。`);
		}
	}
	if (raw.course !== undefined && typeof raw.course !== "string") {
		problems.push("course 必须是字符串（课程标题或唯一明确匹配的标题片段）。");
	}
	if (raw.date !== undefined) {
		if (typeof raw.date !== "string") {
			problems.push("date 必须是学生明确提供的本地日期 YYYY-MM-DD。");
		} else if (raw.date.trim() && !validStudyDate(raw.date.trim())) {
			problems.push("date 必须是有效的本地日期 YYYY-MM-DD，且只用于学生明确说出的日期。");
		}
	}
	const hasExamDate = raw.examDate !== undefined;
	const hasExamWeek = raw.examWeek !== undefined;
	const hasExamWeekday = raw.examWeekday !== undefined;
	const hasExamInDays = raw.examInDays !== undefined;
	if (hasExamDate) {
		if (typeof raw.examDate !== "string" || !validStudyDate(raw.examDate.trim())) {
			problems.push("examDate 必须是有效的绝对日期 YYYY-MM-DD。");
		}
		if (hasExamWeek || hasExamWeekday || hasExamInDays) {
			problems.push("examDate 与相对考试日期字段互斥，只能选择一种表达。");
		}
	}
	if (hasExamInDays && (hasExamWeek || hasExamWeekday)) {
		problems.push("examInDays 与 examWeek/examWeekday 互斥，只能选择一种相对日期。");
	}
	if (hasExamWeek || hasExamWeekday) {
		if (!hasExamWeek || !hasExamWeekday) {
			problems.push("examWeek 与 examWeekday 必须同时提供。");
		}
		if (hasExamWeek && (
			typeof raw.examWeek !== "number" ||
			!Number.isInteger(raw.examWeek) ||
			(raw.examWeek !== 0 && raw.examWeek !== 1)
		)) {
			problems.push("examWeek 只能是 0（本周）或 1（下周）。");
		}
		if (hasExamWeekday && (
			typeof raw.examWeekday !== "number" ||
			!Number.isInteger(raw.examWeekday) ||
			raw.examWeekday < 1 ||
			raw.examWeekday > 7
		)) {
			problems.push("examWeekday 必须是 1 到 7 的整数（周一到周日）。");
		}
	}
	if (hasExamInDays && (
		typeof raw.examInDays !== "number" ||
		!Number.isInteger(raw.examInDays) ||
		raw.examInDays < 0 ||
		raw.examInDays > 365
	)) {
		problems.push("examInDays 必须是 0 到 365 之间的整数。");
	}
	return problems;
}

export function studyPlanTool(studyPlan: StudyPlan, turnState?: PlanMemoryTurnState): AgentTool<typeof schema> {
	return {
		name: STUDY_PLAN_TOOL,
		label: STUDY_PLAN_TOOL,
		description:
			"只读查看学生的真实学习档案，为今天生成可点击执行的学习计划（来自已记录的到期复习、未订正错题、变式/新课证据、考试冲刺排序、课程目标与考试日期）。" +
			"学生问今天怎么学、只剩多少分钟或怎样备考时，先调用这个只读工具查真实安排，再简洁给出可点击的下一步；当学生在直接答疑或系统教学里问“今天只有十分钟，先做什么”“这周三高数考试帮我安排”或需要安排当天学习时调用；不要用它探查隐私、刷题或代替作答。\n\n" +
			"- minutes：学生明确说出的可用总分钟数（整数 1..480）；没提就不传。这是当轮临时预算，不是长期目标。\n" +
			"- course：学生明确指出的课程精确标题或唯一明确匹配的标题片段；不确定、同名或可能多门匹配时不要猜，可先不传或问清。\n" +
			"- date：仅当学生明确说出自己当地今天的日期时传 YYYY-MM-DD。日期有歧义且会影响安排时，请学生核对具体日期，不要猜。\n" +
			"- 只读，不能改变学习档案。仅当学生明确要求备考并给出明确的考试日期时，传 examDate（YYYY-MM-DD）或互斥的相对日期字段（本周/下周：examWeek 0|1 + examWeekday 1..7，周一到周日；若干天后：examInDays 0..365），不要从模糊话语猜日期。仅在匹配唯一在学课程、日期非过去且不同于现有日期时返回 examSuggestion；称其为建议，使用其 link 引导学生核对保存，不能声称已安排、修改课程或覆盖原记录，保留原计划任务链接与时长。相对日期只按服务端估算时务必提醒学生核对当地日期。\n" +
			"- 记忆边界：计划查询结果、minutes 临时预算、相对考试日期、课程未设置考试日期等当前档案状态只用于当轮和当天，不能通过 remember_learner 写成长期目标、经历或偏好，也不要据此声称已记住或已保存。只有学生明确要求记住的稳定事实才可用 remember_learner 的 learner_explicit 范围；计划相关本轮默认拒绝把计划内容写成 goal/episode/preference。\n" +
			"- 开头直接给出 [练习名称](返回的 link) 和所需分钟，再用一两句话解释原因；答复简洁，不提内部编号。不要复述元数据、系统说明或内部编号，链接文字必须对学生有意义。原样使用 link，不能编造或改写路径。只查到多门候选时让学生选择。\n" +
			"- 计划只依据已记录证据；展示、复述或照抄本计划不能当作验证掌握，不得据此宣称学生已经掌握，掌握仍以学习档案中的独立作答与延迟复习记录为准。",
		parameters: schema,
		// 需要显式共享状态时，准备阶段就先标记，保证同批并行/顺序调用都看到计划轮次。
		...(turnState ? {
			prepareArguments: ((args: unknown) => {
				markPlanMemoryTurn(turnState);
				return args;
			}) as NonNullable<AgentTool<typeof schema>["prepareArguments"]>,
		} : {}),
		execute: async (_toolCallId, input) => {
			const problems = inputProblems(input);
			if (problems.length > 0) return invalidInputResult(STUDY_PLAN_TOOL, problems);
			markPlanMemoryTurn(turnState);
			const query: StudyPlanQuery = {};
			if (input.minutes !== undefined) query.minutes = input.minutes;
			const course = typeof input.course === "string" ? input.course.trim() : "";
			if (course) query.course = course;
			const date = typeof input.date === "string" ? input.date.trim() : "";
			if (date) query.date = date;
			if (input.examDate !== undefined) query.examDate = input.examDate.trim();
			if (input.examWeek !== undefined) query.examWeek = input.examWeek === 0 ? 0 : 1;
			if (input.examWeekday !== undefined) query.examWeekday = input.examWeekday;
			if (input.examInDays !== undefined) query.examInDays = input.examInDays;
			const result = studyPlan(query);
			return toToolResult({
				...result,
				note: `${result.note}${STUDY_PLAN_MEMORY_NOTE}`,
			});
		},
	};
}
