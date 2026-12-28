import type { ExamAgenda, ExamAgendaDay, ExamAgendaItem } from "@/src/core";
import { readApiError } from "./course-helpers";
import { reviewTaskHref } from "./home-state";

export const EXAM_AGENDA_PATH = "/api/huoran/learning/agenda";

/** 考前安排只读接口地址；参数顺序固定为课程、时区、今日预算。 */
export function buildExamAgendaUrl(courseId: string, timeZone: string, minutes: number): string {
	const params = new URLSearchParams();
	params.set("courseId", courseId.trim());
	params.set("timeZone", timeZone);
	params.set("minutes", String(minutes));
	return `${EXAM_AGENDA_PATH}?${params.toString()}`;
}

/** 今日任务沿用复习页的精确题目/知识点调用链；未来只展示文本，不生成链接。 */
export function examAgendaTodayHref(
	item: Pick<ExamAgendaItem, "topicId" | "questionId">,
	courseId: string,
	minutes: number,
): string {
	return reviewTaskHref(
		{
			topicId: item.topicId,
			...(item.questionId !== undefined ? { questionId: item.questionId } : {}),
		},
		minutes,
		courseId,
	);
}

export function formatExamAgendaCountdown(
	agenda: Pick<ExamAgenda, "status" | "daysLeft">,
): string {
	if (agenda.status === "past" || agenda.daysLeft < 0) {
		return `考试日期已过 ${Math.abs(agenda.daysLeft)} 天`;
	}
	if (agenda.daysLeft === 0) return "今天考试";
	return `离考试还有 ${agenda.daysLeft} 天`;
}

export type ExamAgendaDayGroup =
	| {
		kind: "today" | "day";
		date: string;
		budget: number;
		items: ExamAgendaItem[];
	}
	| {
		kind: "empty";
		startDate: string;
		endDate: string;
		dayCount: number;
	};

/** 把连续空白日压缩成一个日期区间，避免日历式大格子和重复空行；今天单独保留。 */
export function groupExamAgendaDays(
	days: readonly ExamAgendaDay[],
	today: string,
): ExamAgendaDayGroup[] {
	const groups: ExamAgendaDayGroup[] = [];
	let emptyStart: string | undefined;
	let emptyEnd: string | undefined;
	let emptyCount = 0;

	const flushEmpty = () => {
		if (!emptyStart || !emptyEnd) return;
		groups.push({ kind: "empty", startDate: emptyStart, endDate: emptyEnd, dayCount: emptyCount });
		emptyStart = undefined;
		emptyEnd = undefined;
		emptyCount = 0;
	};

	for (const day of days) {
		if (day.date === today) {
			flushEmpty();
			groups.push({ kind: "today", date: day.date, budget: day.budget, items: day.items });
			continue;
		}
		if (day.items.length === 0) {
			if (!emptyStart) emptyStart = day.date;
			emptyEnd = day.date;
			emptyCount += 1;
			continue;
		}
		flushEmpty();
		groups.push({ kind: "day", date: day.date, budget: day.budget, items: day.items });
	}
	flushEmpty();
	return groups;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExamAgendaPayload(value: unknown, courseId: string): value is ExamAgenda {
	if (!isRecord(value)) return false;
	if (value.courseId !== courseId) return false;
	if (value.status !== "active" && value.status !== "past") return false;
	if (typeof value.today !== "string" || typeof value.examDate !== "string" || typeof value.through !== "string") {
		return false;
	}
	if (typeof value.daysLeft !== "number" || !Number.isFinite(value.daysLeft)) return false;
	if (typeof value.dailyMinutes !== "number" || !Number.isFinite(value.dailyMinutes)) return false;
	if (typeof value.truncated !== "boolean") return false;
	if (
		!Array.isArray(value.days)
		|| !value.days.every(
			(day) => isRecord(day)
				&& typeof day.date === "string"
				&& typeof day.budget === "number"
				&& Array.isArray(day.items),
		)
	) {
		return false;
	}
	if (
		!Array.isArray(value.unplaced)
		|| !value.unplaced.every(
			(entry) => isRecord(entry)
				&& typeof entry.topicId === "string"
				&& typeof entry.title === "string"
				&& typeof entry.reason === "string",
		)
	) {
		return false;
	}
	return true;
}

export interface FetchExamAgendaOptions {
	courseId: string;
	timeZone: string;
	minutes: number;
	signal?: AbortSignal;
	fetchImpl?: typeof fetch;
}

export async function fetchExamAgenda({
	courseId,
	timeZone,
	minutes,
	signal,
	fetchImpl,
}: FetchExamAgendaOptions): Promise<ExamAgenda> {
	const url = buildExamAgendaUrl(courseId, timeZone, minutes);
	const request = fetchImpl ?? fetch;
	let response: Response;
	try {
		response = await request(url, { method: "GET", cache: "no-store", signal });
	} catch (error) {
		if (signal?.aborted) throw error;
		throw new Error("网络连接失败，暂时无法读取考前安排。");
	}
	if (!response.ok) {
		throw new Error(await readApiError(response, "暂时无法读取考前安排，请稍后重试。"));
	}
	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		throw new Error("考前安排返回格式异常，请重试。");
	}
	if (!isExamAgendaPayload(payload, courseId.trim())) {
		throw new Error("考前安排返回格式异常，请重试。");
	}
	return payload;
}
