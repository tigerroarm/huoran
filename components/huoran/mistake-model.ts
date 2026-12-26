import {
	LEARNING_STAGE_LABEL,
	type GradedAttempt,
	type LearningCourse,
	type LearningMistake,
	type LearningSnapshot,
	type LearningTopic,
} from "@/src/core";

export type MistakeStatusFilter = "all" | "open" | "resolved";

export interface MistakeFilterState {
	status: MistakeStatusFilter;
	courseId: string;
	topicId: string;
	query: string;
}

export interface MistakeViewItem {
	mistake: LearningMistake;
	topic?: LearningTopic;
	course?: LearningCourse;
	topicTitle: string;
	courseTitle?: string;
	stageLabel?: string;
	resolved: boolean;
	/** 复习历史按时间倒序排列，最近一次在最前。 */
	orderedHistory: GradedAttempt[];
}

export const ATTEMPT_KIND_LABEL: Record<GradedAttempt["kind"], string> = {
	practice: "常规练习",
	variant: "变式练习",
	review: "间隔复习",
};

/** 解析错题本 URL 初始筛选参数。 */
export function parseMistakeQuery(
	raw: Record<string, string | string[] | undefined>,
): Partial<MistakeFilterState> {
	const first = (key: string): string | undefined => {
		const value = raw[key];
		const picked = Array.isArray(value) ? value[0] : value;
		return picked && picked.trim().length > 0 ? picked.trim() : undefined;
	};
	const rawStatus = first("status");
	const status: MistakeStatusFilter =
		rawStatus === "open" || rawStatus === "resolved" || rawStatus === "all"
			? rawStatus
			: "all";
	return {
		status,
		courseId: first("course") ?? "",
		topicId: first("topic") ?? "",
		query: first("q") ?? "",
	};
}

/** 将后端 LearningMistake 列表与课程/知识点索引组装为视图模型，待解决排在前。 */
export function buildMistakeViewItems(snapshot: LearningSnapshot): MistakeViewItem[] {
	const topicMap = new Map<string, LearningTopic>(snapshot.topics.map((t) => [t.id, t]));
	const courseMap = new Map<string, LearningCourse>(snapshot.courses.map((c) => [c.id, c]));

	return snapshot.mistakes
		.map((mistake) => {
			const topic = topicMap.get(mistake.question.topicId);
			const course = topic ? courseMap.get(topic.courseId) : undefined;
			const orderedHistory = [...mistake.history].sort((a, b) => b.at - a.at);
			return {
				mistake,
				topic,
				course,
				topicTitle: topic?.title ?? "未归类知识点",
				courseTitle: course?.title,
				stageLabel: topic ? LEARNING_STAGE_LABEL[topic.stage] : undefined,
				resolved: typeof mistake.resolvedAt === "number",
				orderedHistory,
			};
		})
		.sort((left, right) => {
			// 未解决错题优先，方便学习者第一时间处理当前卡点
			if (left.resolved !== right.resolved) return left.resolved ? 1 : -1;
			return right.mistake.attempt.at - left.mistake.attempt.at;
		});
}

/** 按解决状态、课程、知识点与关键字过滤错题列表。 */
export function filterMistakeItems(
	items: readonly MistakeViewItem[],
	filter: MistakeFilterState,
): MistakeViewItem[] {
	const keyword = filter.query.trim().toLowerCase();
	return items.filter((item) => {
		if (filter.status === "open" && item.resolved) return false;
		if (filter.status === "resolved" && !item.resolved) return false;
		if (filter.courseId && item.course?.id !== filter.courseId) return false;
		if (filter.topicId && item.mistake.question.topicId !== filter.topicId) return false;
		if (keyword) {
			const haystack = [
				item.mistake.question.prompt,
				item.topicTitle,
				item.courseTitle ?? "",
				item.mistake.attempt.error ?? "",
				item.mistake.attempt.reasoning ?? "",
			]
				.join("\n")
				.toLowerCase();
			if (!haystack.includes(keyword)) return false;
		}
		return true;
	});
}

/** 统计全部 / 待解决 / 已解决错题数。 */
export function countMistakeStatuses(items: readonly MistakeViewItem[]) {
	let open = 0;
	let resolved = 0;
	for (const item of items) {
		if (item.resolved) resolved += 1;
		else open += 1;
	}
	return { all: items.length, open, resolved };
}
