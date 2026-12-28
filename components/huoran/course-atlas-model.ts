import {
	isLearningReviewDue,
	LEARNING_STAGE_LABEL,
	type HomeLearningSnapshot,
	type LearningCourse,
	type LearningTopic,
	type StudyTask,
} from "@/src/core";
import { isCourseArchived } from "./course-helpers";
import { reviewTopicHref } from "./home-state";

/**
 * 课程知识地图的纯前端视图逻辑：
 * 只读 /api/huoran/learning?view=home 返回的精简快照，不接触题干、思路与作答明细。
 */

export const COURSE_ATLAS_TASK_KIND_LABEL: Record<StudyTask["kind"], string> = {
	review: "复习",
	repair: "订正",
	learn: "新学",
	variant: "变式",
	check: "检查",
};

/** 课程地图里跳回旧全局图谱的固定地址，避免被默认课程重定向劫持。 */
export const COURSE_ATLAS_GLOBAL_HREF = "/atlas?scope=global";

/** 课程工作台里的知识地图入口：选中课程时带课程 id，无课程时回到原全局图谱。 */
export function courseAtlasHref(courseId?: string | null): string {
	const normalized = typeof courseId === "string" ? courseId.trim() : "";
	return normalized ? `/atlas?course=${encodeURIComponent(normalized)}` : "/atlas";
}

/** 课程知识地图读取首页精简快照；scope=all 用于诚实区分“无效 id”与“已归档课程”。 */
export function courseAtlasApiUrl(courseId: string, timeZone?: string): string {
	const params = new URLSearchParams({ view: "home", courseId });
	const normalizedTimeZone = typeof timeZone === "string" ? timeZone.trim() : "";
	if (normalizedTimeZone) params.set("timeZone", normalizedTimeZone);
	params.set("scope", "all");
	return `/api/huoran/learning?${params.toString()}`;
}

/**
 * 服务端今日计划直达复习页：始终保留知识点上下文，有题时附带服务端指定题号，
 * 并按需带上时间预算与课程范围；避免只带 question 退化成“原题重做”或跨课程串题。
 */
export function courseAtlasTaskHref(
	task: Pick<StudyTask, "topicId" | "questionId">,
	options?: { minutes?: number | null; courseId?: string | null },
): string {
	const questionId = task.questionId?.trim();
	return reviewTopicHref(task.topicId, {
		questionId: questionId || undefined,
		minutes: options?.minutes,
		courseId: options?.courseId,
	});
}

export interface CourseAtlasResolution {
	kind: "ready" | "archived" | "missing";
	course: LearningCourse | null;
	topics: LearningTopic[];
}

/** 解析指定课程；只使用服务端返回的真实课程与知识点。 */
export function resolveCourseAtlas(
	snapshot: HomeLearningSnapshot,
	courseId: string,
): CourseAtlasResolution {
	const course = snapshot.courses.find((item) => item.id === courseId) ?? null;
	if (!course) return { kind: "missing", course: null, topics: [] };
	const topics = snapshot.topics.filter((topic) => topic.courseId === course.id);
	return {
		kind: isCourseArchived(course) ? "archived" : "ready",
		course,
		topics,
	};
}

export interface CourseAtlasRelation {
	prerequisites: LearningTopic[];
	missingPrerequisites: string[];
	successors: LearningTopic[];
}

/** 建立真实有向关系索引；未在本课主题中出现的 id 单列为缺失，绝不伪造节点。 */
export function buildCourseAtlasRelations(
	topics: readonly LearningTopic[],
): Map<string, CourseAtlasRelation> {
	const byId = new Map(topics.map((topic) => [topic.id, topic]));
	const successorsById = new Map<string, LearningTopic[]>();

	for (const topic of topics) {
		const seen = new Set<string>();
		for (const prerequisiteId of topic.prerequisites) {
			if (prerequisiteId === topic.id || seen.has(prerequisiteId)) continue;
			seen.add(prerequisiteId);
			if (!byId.has(prerequisiteId)) continue;
			const list = successorsById.get(prerequisiteId);
			if (list) list.push(topic);
			else successorsById.set(prerequisiteId, [topic]);
		}
	}

	const relations = new Map<string, CourseAtlasRelation>();
	for (const topic of topics) {
		const seen = new Set<string>();
		const prerequisites: LearningTopic[] = [];
		const missingPrerequisites: string[] = [];
		for (const prerequisiteId of topic.prerequisites) {
			if (prerequisiteId === topic.id || seen.has(prerequisiteId)) continue;
			seen.add(prerequisiteId);
			const resolved = byId.get(prerequisiteId);
			if (resolved) prerequisites.push(resolved);
			else missingPrerequisites.push(prerequisiteId);
		}
		relations.set(topic.id, {
			prerequisites,
			missingPrerequisites,
			successors: successorsById.get(topic.id) ?? [],
		});
	}
	return relations;
}

/** 默认聚焦服务端计划的第一个真实节点；没有计划时聚焦首个待处理或未掌握节点。 */
export function selectInitialCourseAtlasTopicId(
	topics: readonly LearningTopic[],
	plan: readonly StudyTask[],
): string | null {
	if (topics.length === 0) return null;
	const topicIds = new Set(topics.map((topic) => topic.id));
	for (const task of plan) {
		if (topicIds.has(task.topicId)) return task.topicId;
	}
	return (
		topics.find((topic) => topic.activeErrors > 0)?.id
		?? topics.find((topic) => topic.stage !== "mastered")?.id
		?? topics[0]!.id
	);
}

/** 搜索知识点标题、阶段与判断依据；空查询保留全部真实节点。 */
export function filterCourseAtlasTopics(
	topics: readonly LearningTopic[],
	query: string,
): LearningTopic[] {
	const normalized = query.trim().toLowerCase();
	if (!normalized) return [...topics];
	return topics.filter((topic) => {
		const haystack = [
			topic.title,
			topic.reason,
			LEARNING_STAGE_LABEL[topic.stage],
			topic.id,
		].join("\n").toLowerCase();
		return haystack.includes(normalized);
	});
}

/** 过滤出本课程的服务端计划任务，保持服务端优先级顺序。 */
export function courseAtlasPlanTasks(
	plan: readonly StudyTask[],
	topics: readonly LearningTopic[],
): StudyTask[] {
	const topicIds = new Set(topics.map((topic) => topic.id));
	return plan.filter((task) => topicIds.has(task.topicId));
}

export interface CourseAtlasSummary {
	totalTopics: number;
	masteredCount: number;
	dueCount: number;
	openErrors: number;
}

/** 汇总真实阶段、到期与未解决错题数量（含待订正和已订正待复习），与课程工作台保持一致。 */
export function summarizeCourseAtlas(
	courseId: string,
	topics: readonly LearningTopic[],
	openErrorsByCourse: Readonly<Record<string, number>>,
	nowMs: number,
): CourseAtlasSummary {
	const topicErrors = topics.reduce((sum, topic) => sum + topic.activeErrors, 0);
	const serverErrors = openErrorsByCourse[courseId];
	const openErrors = typeof serverErrors === "number" && Number.isFinite(serverErrors)
		? Math.max(topicErrors, serverErrors)
		: topicErrors;
	return {
		totalTopics: topics.length,
		masteredCount: topics.filter((topic) => topic.stage === "mastered").length,
		dueCount: topics.filter((topic) => isLearningReviewDue(topic, nowMs)).length,
		openErrors,
	};
}
