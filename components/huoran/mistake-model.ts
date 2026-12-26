import {
	LEARNING_STAGE_LABEL,
	type GradedAttempt,
	type LearningCourse,
	type LearningMistake,
	type LearningSnapshot,
	type LearningTopic,
} from "@/src/core";

export type MistakeStatus = "pending" | "reviewing" | "resolved";
export type MistakeStatusFilter = "all" | "open" | "reviewing" | "resolved";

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
	status: MistakeStatus;
	resolved: boolean;
	/** 同一错因（与最近一次答错原因一致）在历史中出现的次数。 */
	repeatedErrorCount: number;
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
		rawStatus === "pending"
			? "open"
			: rawStatus === "open" || rawStatus === "reviewing" || rawStatus === "resolved" || rawStatus === "all"
				? rawStatus
				: "all";
	return {
		status,
		courseId: first("course") ?? "",
		topicId: first("topic") ?? "",
		query: first("q") ?? "",
	};
}

/** 统计与最近一次答错原因相同的历史答错次数；原因为空时返回 0。 */
export function countRepeatedErrorReason(
	history: readonly GradedAttempt[],
	latestError: string | undefined,
): number {
	const reason = latestError?.trim();
	if (!reason) return 0;
	return history.filter((entry) => !entry.correct && entry.error?.trim() === reason).length;
}

/**
 * 从现有 history 推导三态：
 * - resolvedAt 才算已解决；
 * - 最近一次答错之后出现 assistance=none 的答对记录才算独立订正，进入“已订正·待复习”；
 * - 提示、看答案、24 小时内重做（hint/solution/repeat）或只有答错都仍属“待订正”。
 */
export function deriveMistakeStatus(mistake: LearningMistake): MistakeStatus {
	if (typeof mistake.resolvedAt === "number") return "resolved";
	const independentCorrection = mistake.history.some(
		(entry) =>
			entry.questionId === mistake.question.id
			&& entry.at > mistake.attempt.at
			&& entry.correct
			&& entry.assistance === "none",
	);
	return independentCorrection ? "reviewing" : "pending";
}

const STATUS_ORDER: Record<MistakeStatus, number> = {
	pending: 0,
	reviewing: 1,
	resolved: 2,
};

/** 将后端 LearningMistake 列表与课程/知识点索引组装为视图模型，待订正、待复习排在前。 */
export function buildMistakeViewItems(snapshot: LearningSnapshot): MistakeViewItem[] {
	const topicMap = new Map<string, LearningTopic>(snapshot.topics.map((t) => [t.id, t]));
	const courseMap = new Map<string, LearningCourse>(snapshot.courses.map((c) => [c.id, c]));

	return snapshot.mistakes
		.map((mistake) => {
			const topic = topicMap.get(mistake.question.topicId);
			const course = topic ? courseMap.get(topic.courseId) : undefined;
			const orderedHistory = [...mistake.history].sort((a, b) => b.at - a.at);
			const status = deriveMistakeStatus(mistake);
			return {
				mistake,
				topic,
				course,
				topicTitle: topic?.title ?? "未归类知识点",
				courseTitle: course?.title,
				stageLabel: topic ? LEARNING_STAGE_LABEL[topic.stage] : undefined,
				status,
				resolved: status === "resolved",
				repeatedErrorCount: countRepeatedErrorReason(mistake.history, mistake.attempt.error),
				orderedHistory,
			};
		})
		.sort((left, right) => {
			if (left.status !== right.status) {
				return STATUS_ORDER[left.status] - STATUS_ORDER[right.status];
			}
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
		if (filter.status === "open" && item.status !== "pending") return false;
		if (filter.status === "reviewing" && item.status !== "reviewing") return false;
		if (filter.status === "resolved" && item.status !== "resolved") return false;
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

/** 统计全部 / 待订正 / 已订正待复习 / 已解决错题数。 */
export function countMistakeStatuses(items: readonly MistakeViewItem[]) {
	let pending = 0;
	let reviewing = 0;
	let resolved = 0;
	for (const item of items) {
		if (item.status === "resolved") resolved += 1;
		else if (item.status === "reviewing") reviewing += 1;
		else pending += 1;
	}
	return { all: items.length, open: pending, reviewing, resolved };
}
