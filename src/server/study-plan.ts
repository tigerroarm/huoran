import { existsSync } from "node:fs";
import { LEARNING_STAGE_LABEL, type LearningCourse } from "../core/learning.ts";
import { planLearning } from "../core/learning-strategy.ts";
import { createDayKeyer } from "../core/study-stats.ts";
import { LearningLedger, learningFile } from "../store/learning.ts";
import type {
	StudyPlanChoice,
	StudyPlanCourse,
	StudyPlanQuery,
	StudyPlanResult,
	StudyPlanTask,
} from "../agent/tools/study-plan.ts";
import { homeLearningSnapshot } from "./learning-snapshot.ts";

export interface StudyPlanOptions {
	now?: number;
	timeZone?: string;
}

const MAX_TASKS = 5;
const MAX_COURSES = 5;
const MAX_CHOICES = 5;
const MAX_COURSE_TEXT = 80;
const MAX_GOAL_TEXT = 120;
const MAX_TASK_TEXT = 100;
const MAX_REASON_TEXT = 120;

const READ_ONLY_NOTE =
	"只读查询：不能创建或修改课程、考试日期、学习计划或作答记录。";
const MASTERY_NOTE =
	"展示、复述或照抄本计划不代表验证掌握；掌握只认学习档案里的独立作答和延迟复习记录，不能替学生宣称已掌握。";
const GOAL_NOTE =
	"请用简短 Markdown 列出课程目标摘要和每项任务的标题、原因、分钟、阶段，并原样使用返回的 link 作为可点击链接；有题任务是 /review?question=...，无题任务是 /courses?id=...，禁止编造或改写路径。";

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

function normalizeDate(value: string | undefined): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed && validLocalDate(trimmed) ? trimmed : undefined;
}

function cleanText(value: unknown, maxLength: number): string {
	if (typeof value !== "string") return "";
	const cleaned = value
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (cleaned.length <= maxLength) return cleaned;
	return `${cleaned.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function normalizeTitle(value: string): string {
	return value.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

type CourseResolution =
	| { kind: "omitted" }
	| { kind: "matched"; course: LearningCourse }
	| { kind: "ambiguous"; courses: LearningCourse[] }
	| { kind: "missing" };

function resolveCourse(courses: readonly LearningCourse[], query: string | undefined): CourseResolution {
	const normalizedQuery = typeof query === "string" ? normalizeTitle(query) : "";
	if (!normalizedQuery) return { kind: "omitted" };
	const exact = courses.filter((course) => normalizeTitle(course.title) === normalizedQuery);
	if (exact.length === 1) return { kind: "matched", course: exact[0]! };
	if (exact.length > 1) return { kind: "ambiguous", courses: exact };
	const partial = courses.filter((course) => normalizeTitle(course.title).includes(normalizedQuery));
	if (partial.length === 1) return { kind: "matched", course: partial[0]! };
	if (partial.length > 1) return { kind: "ambiguous", courses: partial };
	return { kind: "missing" };
}

function courseChoices(courses: readonly LearningCourse[]): StudyPlanChoice[] {
	return courses.slice(0, MAX_CHOICES).map((course) => ({
		title: cleanText(course.title, MAX_COURSE_TEXT),
		link: `/courses?id=${encodeURIComponent(course.id)}`,
	}));
}

function courseSummary(course: LearningCourse): StudyPlanCourse {
	const examDate = typeof course.examDate === "string" && validLocalDate(course.examDate) ? course.examDate : null;
	return {
		title: cleanText(course.title, MAX_COURSE_TEXT),
		goal: cleanText(course.goal, MAX_GOAL_TEXT),
		examDate,
		link: `/courses?id=${encodeURIComponent(course.id)}`,
	};
}

function dateNote(date: string, studentProvided: boolean): string {
	return studentProvided
		? `日期按学生明确提供的本地日期 ${date} 计算。`
		: `服务端按自身时区估计今天的本地日期为 ${date}，可能不等于学生当地日期；若学生明确说出当地日期，再用 date 传入，不要把该估计说成学生当地日期。`;
}

function resolvedMinutes(value: unknown): number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 480 ? value : 25;
}

/** 读取已有学习档案生成只读计划；未建档时不创建任何目录或数据库文件。 */
export function studyPlan(input: StudyPlanQuery = {}, options: StudyPlanOptions = {}): StudyPlanResult {
	const now = options.now ?? Date.now();
	const timeZone = options.timeZone;
	const requestedCourse = typeof input.course === "string" ? input.course.trim() : undefined;
	const studentDate = normalizeDate(input.date);
	const requestedMinutes = resolvedMinutes(input.minutes);
	const estimatedDate = createDayKeyer(timeZone)(now);
	const baseDate = studentDate ?? estimatedDate;
	const dateSource: StudyPlanResult["dateSource"] = studentDate ? "student" : "server_estimate";

	const emptyResult = (status: StudyPlanResult["status"], note: string, extra: Partial<StudyPlanResult> = {}): StudyPlanResult => ({
		status,
		readOnly: true,
		date: baseDate,
		dateSource,
		minutes: requestedMinutes,
		courses: [],
		tasks: [],
		links: [],
		note: `${dateNote(baseDate, Boolean(studentDate))}${note}`,
		...extra,
	});

	const file = learningFile();
	if (!existsSync(file)) {
		return emptyResult(
			"no_courses",
			"还没有在学课程或学习档案，不会创建空档案。只建议学生打开 /courses 创建或恢复课程后再安排；不要猜课程或任务。" +
				READ_ONLY_NOTE + MASTERY_NOTE,
			{ links: [{ label: "课程与学习计划", url: "/courses" }] },
		);
	}

	let store: LearningLedger | undefined;
	try {
		store = new LearningLedger(file);
		return store.transaction(() => {
			const activeCourses = store!.courses().filter((course) => course.archivedAt === undefined);
			const defaultMinutes = input.minutes !== undefined ? requestedMinutes : (activeCourses[0]?.minutes ?? 25);
			if (activeCourses.length === 0) {
				return emptyResult(
					"no_courses",
					"当前没有在学课程（已归档课程不会生成计划）。只建议学生打开 /courses 创建、恢复或查看真实课程；不要猜课程或任务。" +
						READ_ONLY_NOTE + MASTERY_NOTE,
					{ links: [{ label: "课程管理", url: "/courses" }] },
				);
			}

			const resolution = resolveCourse(activeCourses, requestedCourse);
			if (resolution.kind === "ambiguous") {
				const note =
					"指定课程匹配到多门在学课程，无法确定是哪一门，绝不能猜；请学生从 choices 里的真实课程标题中自行选择（最多五个），或打开课程页查看。" +
					READ_ONLY_NOTE + MASTERY_NOTE;
				return emptyResult("ambiguous_course", note, {
					minutes: defaultMinutes,
					choices: courseChoices(resolution.courses),
					links: [{ label: "课程管理", url: "/courses" }],
				});
			}
			if (resolution.kind === "missing") {
				const note =
					"在学课程里没有匹配到指定课程（不会猜同名或已归档课程）；可从 choices 里的已有课程标题中选择，或打开课程页查看。" +
					READ_ONLY_NOTE + MASTERY_NOTE;
				return emptyResult("course_not_found", note, {
					minutes: defaultMinutes,
					choices: courseChoices(activeCourses),
					links: [{ label: "课程管理", url: "/courses" }],
				});
			}

			const matched = resolution.kind === "matched" ? resolution.course : undefined;
			const snapshot = homeLearningSnapshot(store!, {
				now,
				...(timeZone ? { timeZone } : {}),
				...(input.minutes !== undefined ? { minutes: requestedMinutes } : {}),
				...(matched ? { courseId: matched.id } : {}),
			});
			const effectiveDate = studentDate ?? snapshot.date;
			let plan = snapshot.plan;
			if (studentDate) {
				// 只有学生明确给出当地日期时才按该日期重算考试冲刺排序；到期仍按服务端当前时刻。
				const visibleTopicIds = new Set(snapshot.topics.map((topic) => topic.id));
				const questions = store!.questionIndex(matched?.id).filter((question) => visibleTopicIds.has(question.topicId));
				const attempts = store!.attemptIndex(matched?.id).filter((attempt) => visibleTopicIds.has(attempt.topicId));
				plan = planLearning(
					{
						courses: snapshot.courses,
						topics: snapshot.topics,
						questions,
						attempts,
						minutes: snapshot.minutes,
						now,
						date: effectiveDate,
					},
					store!.policy(),
				);
			}

			const topicById = new Map(snapshot.topics.map((topic) => [topic.id, topic]));
			const courseById = new Map(snapshot.courses.map((course) => [course.id, course]));
			const taskCourseIds: string[] = [];
			const tasks: StudyPlanTask[] = [];
			for (const task of plan.slice(0, MAX_TASKS)) {
				const topic = topicById.get(task.topicId);
				const course = topic ? courseById.get(topic.courseId) : undefined;
				if (!topic || !course) continue;
				if (!taskCourseIds.includes(course.id)) taskCourseIds.push(course.id);
				tasks.push({
					course: cleanText(course.title, MAX_COURSE_TEXT),
					title: cleanText(task.title, MAX_TASK_TEXT),
					reason: cleanText(task.reason, MAX_REASON_TEXT),
					minutes: task.minutes,
					stage: LEARNING_STAGE_LABEL[topic.stage] ?? "尚未学习",
					link: task.questionId
						? `/review?question=${encodeURIComponent(task.questionId)}`
						: `/courses?id=${encodeURIComponent(course.id)}`,
				});
			}

			const summaryIds = matched
				? [matched.id]
				: taskCourseIds.length > 0
					? taskCourseIds.slice(0, MAX_COURSES)
					: snapshot.courses.slice(0, MAX_COURSES).map((course) => course.id);
			const courses = summaryIds
				.map((id) => courseById.get(id))
				.filter((course): course is LearningCourse => course !== undefined)
				.map(courseSummary);
			const missingExamDate = courses.some((course) => course.examDate === null);
			const examNote = missingExamDate
				? "有课程尚未设置考试日：请提示学生打开对应课程的 link 自行编辑考试日期，不能替学生修改学习档案。"
				: "";
			const truncated = plan.length > MAX_TASKS;
			const truncatedNote = truncated ? `今天的完整安排超过 ${MAX_TASKS} 项，这里只展示前 ${tasks.length} 项，不要补写未返回的任务。` : "";
			const status: StudyPlanResult["status"] = tasks.length > 0 ? "ok" : "no_plan";
			const links = tasks.length > 0
				? []
				: matched
					? [
							{ label: "打开该课程", url: `/courses?id=${encodeURIComponent(matched.id)}` },
							{ label: "今日复习", url: "/review" },
						]
					: [
							{ label: "今日复习", url: "/review" },
							{ label: "课程管理", url: "/courses" },
						];
			const noPlanNote = status === "no_plan"
				? "今天没有可安排的到期复习、待订正错题或可开始的任务，不要编造任务；只引导打开返回的真实入口。"
				: "";
			return {
				status,
				readOnly: true,
				date: effectiveDate,
				dateSource,
				minutes: input.minutes !== undefined ? requestedMinutes : snapshot.minutes,
				courses,
				tasks,
				links,
				...(truncated ? { truncated: true as const } : {}),
				note: `${dateNote(effectiveDate, Boolean(studentDate))}${GOAL_NOTE}${examNote}${noPlanNote}${truncatedNote}${READ_ONLY_NOTE}${MASTERY_NOTE}`,
			};
		}, true);
	} catch {
		return emptyResult(
			"unavailable",
			"暂时无法读取学习档案，未生成计划；请学生稍后查看真实的 /review 或 /courses，不要猜测或编造任务与链接。" +
				READ_ONLY_NOTE + MASTERY_NOTE,
			{ links: [{ label: "课程管理", url: "/courses" }] },
		);
	} finally {
		try {
			store?.close();
		} catch {
			// 只读工具关闭失败不影响已生成的响应。
		}
	}
}
