import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";

export const STUDY_PLAN_TOOL = "study_plan";
export const STUDY_PLAN_MIN_MINUTES = 1;
export const STUDY_PLAN_MAX_MINUTES = 480;

export interface StudyPlanQuery {
	minutes?: number;
	course?: string;
	/** 仅当学生明确说出自己当地今天的 YYYY-MM-DD 日期时传入。 */
	date?: string;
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
	dateSource: "student" | "server_estimate";
	minutes: number;
	courses: StudyPlanCourse[];
	tasks: StudyPlanTask[];
	links: StudyPlanLink[];
	choices?: StudyPlanChoice[];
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
});

function validLocalDate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return false;
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function inputProblems(input: unknown): string[] {
	if (!input || typeof input !== "object" || Array.isArray(input)) return ["参数必须是对象。"];
	const raw = input as { minutes?: unknown; course?: unknown; date?: unknown };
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
		} else if (raw.date.trim() && !validLocalDate(raw.date.trim())) {
			problems.push("date 必须是有效的本地日期 YYYY-MM-DD，且只用于学生明确说出的日期。");
		}
	}
	return problems;
}

export function studyPlanTool(studyPlan: StudyPlan): AgentTool<typeof schema> {
	return {
		name: STUDY_PLAN_TOOL,
		label: STUDY_PLAN_TOOL,
		description:
			"只读查看学生的真实学习档案，为今天生成可点击执行的学习计划（来自已记录的到期复习、未订正错题、变式/新课证据、考试冲刺排序、课程目标与考试日期）。" +
			"当学生在直接答疑或系统教学里问“今天只有十分钟，先做什么”“这周三高数考试帮我安排”或需要安排当天学习时调用；不要用它探查隐私、刷题或代替作答。\n\n" +
			"- minutes：学生明确说出的可用总分钟数（整数 1..480）；没提就不传。\n" +
			"- course：学生明确指出的课程精确标题或唯一明确匹配的标题片段；不确定、同名或可能多门匹配时不要猜，可先不传或问清。\n" +
			"- date：仅当学生明确说出自己当地今天的日期时传 YYYY-MM-DD；否则不要传。省略时服务端按自身时区估计日期，可能不等于学生当地日期，回复中要说明这个估计限制。\n" +
			"- 本工具严格只读：不能创建或修改课程、考试日期、计划、作答或任何档案；未设置考试日时，提示学生打开对应课程链接自行编辑，禁止替学生改档案。\n" +
			"- 返回后用简短 Markdown 展示课程目标摘要和每项任务（标题、原因、分钟、阶段），并原样使用返回的 link：有题任务是 /review?question=...，无题任务是 /courses?id=...；不得编造、改写或猜测任何路径。无课或课程有歧义时只使用返回的 links/choices（最多五个真实课程标题），不要自行选择。\n" +
			"- 计划只依据已记录证据；展示、复述或照抄本计划不能当作验证掌握，不得据此宣称学生已经掌握，掌握仍以学习档案中的独立作答与延迟复习记录为准。",
		parameters: schema,
		execute: async (_toolCallId, input) => {
			const problems = inputProblems(input);
			if (problems.length > 0) return invalidInputResult(STUDY_PLAN_TOOL, problems);
			const query: StudyPlanQuery = {};
			if (input.minutes !== undefined) query.minutes = input.minutes;
			const course = typeof input.course === "string" ? input.course.trim() : "";
			if (course) query.course = course;
			const date = typeof input.date === "string" ? input.date.trim() : "";
			if (date) query.date = date;
			return toToolResult(studyPlan(query));
		},
	};
}
