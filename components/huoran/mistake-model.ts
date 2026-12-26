import {
	LEARNING_STAGE_LABEL,
	type GradedAttempt,
	type LearningCourse,
	type LearningMistake,
	type LearningSnapshot,
	type LearningTopic,
} from "@/src/core";

/** 新后端在错选对应干扰项有结构化短标签时返回；当前分支先用局部交叉类型兼容。 */
export type GradedAttemptWithErrorPattern = GradedAttempt & { errorPattern?: string };

export type MistakeStatus = "pending" | "reviewing" | "resolved" | "paused";
export type MistakeStatusFilter = "all" | "open" | "reviewing" | "resolved" | "paused";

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
	/** 最近一次答错的记录（与服务端 findLast(!correct) 一致），错因、标签、检索都以它为准。 */
	latestWrong: GradedAttempt;
	/** 最近一次答错对应的结构化错因短标签；旧快照缺字段或该次答错无标签时缺省，不沿用更早的旧标签。 */
	errorPattern?: string;
	/** 最近答错之后仅在提示/看解法/24 小时内重做下答对过，尚未独立答对。 */
	helpedCorrect: boolean;
	/**
	 * 同课程同知识点内按 errorPattern 完全一致聚合出至少 2 道不同的待独立订正原题时，
	 * 仅该组最近一题携带，用于跨题卡点提醒。
	 */
	sharedErrorPattern?: {
		pattern: string;
		questionCount: number;
	};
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
			: rawStatus === "open" || rawStatus === "reviewing" || rawStatus === "resolved" || rawStatus === "paused" || rawStatus === "all"
				? rawStatus
				: "all";
	return {
		status,
		courseId: first("course") ?? "",
		topicId: first("topic") ?? "",
		query: first("q") ?? "",
	};
}

/** 后端或界面在缺少具体误区时写入的通用占位，不能当作“同一错因”统计或聚合。 */
const GENERIC_ERROR_REASONS = new Set([
	"所选答案与题目给出的解法不符。",
	"与标准推导路径存在偏差，建议对照下方正确解法复核关键条件。",
]);

/** 读取结构化错因短标签：只接受字符串并去除首尾空白，不接受通用占位文本。 */
export function readErrorPattern(attempt: GradedAttempt | undefined): string | undefined {
	if (!attempt || attempt.correct) return undefined;
	const raw = (attempt as GradedAttemptWithErrorPattern).errorPattern;
	if (typeof raw !== "string") return undefined;
	const pattern = raw.trim();
	if (!pattern || GENERIC_ERROR_REASONS.has(pattern)) return undefined;
	return pattern;
}

/**
 * 以最近一次答错的原题记录为准（与服务端一致）：之后仅借助提示/解法/重做答对，错因与标签仍保留；
 * 更新的答错记录没有标签时也不回退沿用旧标签。
 */
export function latestWrongOf(mistake: LearningMistake): GradedAttempt {
	let latest: GradedAttempt | undefined;
	const consider = (entry: GradedAttempt) => {
		if (entry.correct || entry.questionId !== mistake.question.id) return;
		// 同一时间戳以 history 中靠后的记录为准，保持稳定。
		if (!latest || entry.at >= latest.at) latest = entry;
	};
	consider(mistake.attempt);
	for (const entry of mistake.history) consider(entry);
	return latest ?? mistake.attempt;
}

/** 统计与最近一次答错原因相同的历史答错次数；原因为空或通用占位时返回 0。 */
export function countRepeatedErrorReason(
	history: readonly GradedAttempt[],
	latestError: string | undefined,
): number {
	const reason = latestError?.trim();
	if (!reason || GENERIC_ERROR_REASONS.has(reason)) return 0;
	return history.filter((entry) => !entry.correct && entry.error?.trim() === reason).length;
}

/**
 * 从现有 history 推导三态：
 * - resolvedAt 才算已解决；
 * - 最近一次答错之后出现 assistance=none 的答对记录才算独立订正，进入“已订正·待复习”；
 * - 提示、看答案、24 小时内重做（hint/solution/repeat）或只有答错都仍属“待订正”。
 */
export function deriveMistakeStatus(mistake: LearningMistake): MistakeStatus {
	// pausedAt 为 0 也是有效暂停时间戳，必须用 !== undefined 判断；主动暂停优先于历史三态。
	if (mistake.question.pausedAt !== undefined) return "paused";
	if (typeof mistake.resolvedAt === "number") return "resolved";
	const wrongAt = latestWrongOf(mistake).at;
	const independentCorrection = mistake.history.some(
		(entry) =>
			entry.questionId === mistake.question.id
			&& entry.at > wrongAt
			&& entry.correct
			&& entry.assistance === "none",
	);
	return independentCorrection ? "reviewing" : "pending";
}

const STATUS_ORDER: Record<MistakeStatus, number> = {
	pending: 0,
	reviewing: 1,
	paused: 2,
	resolved: 3,
};

/** 同课程同知识点下，按去外部空白的 errorPattern 完全一致聚出跨题提醒，仅标记最近一题。 */
function attachSharedErrorPatterns(items: MistakeViewItem[]): void {
	const groups = new Map<string, {
		pattern: string;
		byQuestion: Map<string, { item: MistakeViewItem; at: number }>;
	}>();
	for (const item of items) {
		// 只统计当前仍待独立订正的原题，主动暂停、已订正待复习与已解决不参与重复错因簇。
		if (item.status !== "pending" || !item.errorPattern) continue;
		// 组键同时绑定课程与知识点，避免跨课、跨知识点或相似描述被混算。
		const key = JSON.stringify([item.course?.id ?? "", item.mistake.question.topicId, item.errorPattern]);
		let group = groups.get(key);
		if (!group) {
			group = { pattern: item.errorPattern, byQuestion: new Map() };
			groups.set(key, group);
		}
		const questionId = item.mistake.question.id;
		const at = item.latestWrong.at;
		const existing = group.byQuestion.get(questionId);
		// 同题重复记录只算一道；保留最近一条用于确定代表题。
		if (!existing || at >= existing.at) {
			group.byQuestion.set(questionId, { item, at });
		}
	}

	for (const group of groups.values()) {
		if (group.byQuestion.size < 2) continue;
		let representative: { item: MistakeViewItem; at: number } | undefined;
		for (const entry of group.byQuestion.values()) {
			if (
				!representative
				|| entry.at > representative.at
				|| (entry.at === representative.at
					&& entry.item.mistake.question.id < representative.item.mistake.question.id)
			) {
				representative = entry;
			}
		}
		if (!representative) continue;
		representative.item.sharedErrorPattern = {
			pattern: group.pattern,
			questionCount: group.byQuestion.size,
		};
	}
}

/** 将后端 LearningMistake 列表与课程/知识点索引组装为视图模型，待订正、待复习排在前。 */
export function buildMistakeViewItems(snapshot: LearningSnapshot): MistakeViewItem[] {
	const topicMap = new Map<string, LearningTopic>(snapshot.topics.map((t) => [t.id, t]));
	const courseMap = new Map<string, LearningCourse>(snapshot.courses.map((c) => [c.id, c]));

	const items = snapshot.mistakes
		.map((mistake) => {
			const topic = topicMap.get(mistake.question.topicId);
			const course = topic ? courseMap.get(topic.courseId) : undefined;
			const orderedHistory = [...mistake.history].sort((a, b) => b.at - a.at);
			const status = deriveMistakeStatus(mistake);
			const latestWrong = latestWrongOf(mistake);
			const errorPattern = readErrorPattern(latestWrong);
			const helpedCorrect = status === "pending"
				&& mistake.history.some(
					(entry) =>
						entry.questionId === mistake.question.id
						&& entry.correct
						&& entry.assistance !== "none"
						&& entry.at > latestWrong.at,
				);
			return {
				mistake,
				topic,
				course,
				topicTitle: topic?.title ?? "未归类知识点",
				courseTitle: course?.title,
				stageLabel: topic ? LEARNING_STAGE_LABEL[topic.stage] : undefined,
				status,
				resolved: status === "resolved",
				// 主动暂停的题保持历史可看，但不计入有效重复错因提醒。
				repeatedErrorCount: status === "paused" ? 0 : countRepeatedErrorReason(mistake.history, latestWrong.error),
				latestWrong,
				...(errorPattern ? { errorPattern } : {}),
				helpedCorrect,
				orderedHistory,
			} satisfies MistakeViewItem;
		})
		.sort((left, right) => {
			if (left.status !== right.status) {
				return STATUS_ORDER[left.status] - STATUS_ORDER[right.status];
			}
			return right.latestWrong.at - left.latestWrong.at;
		});
	attachSharedErrorPatterns(items);
	return items;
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
		if (filter.status === "paused" && item.status !== "paused") return false;
		if (filter.courseId && item.course?.id !== filter.courseId) return false;
		if (filter.topicId && item.mistake.question.topicId !== filter.topicId) return false;
		if (keyword) {
			const haystack = [
				item.mistake.question.prompt,
				item.topicTitle,
				item.courseTitle ?? "",
				item.latestWrong.error ?? "",
				item.latestWrong.reasoning ?? "",
				item.errorPattern ?? "",
			]
				.join("\n")
				.toLowerCase();
			if (!haystack.includes(keyword)) return false;
		}
		return true;
	});
}

/** 统计全部 / 待订正 / 已订正待复习 / 已解决 / 已暂停错题数；暂停项不计入待订正。 */
export function countMistakeStatuses(items: readonly MistakeViewItem[]) {
	let pending = 0;
	let reviewing = 0;
	let resolved = 0;
	let paused = 0;
	for (const item of items) {
		if (item.status === "paused") paused += 1;
		else if (item.status === "resolved") resolved += 1;
		else if (item.status === "reviewing") reviewing += 1;
		else pending += 1;
	}
	return { all: items.length, open: pending, reviewing, resolved, paused };
}
