/**
 * 备考日历的纯逻辑层：把当前学习证据投影到今天到考试日的有限窗口。
 * 不读写存储、不依赖当前时间；只复排尚未处理的知识点，不推演尚未发生的通过。
 */
import { scheduledReviewAt } from "./learning.ts";
import type { LearningCourse, LearningTopic, PlanningAttempt, PlanningQuestion, StudyTask } from "./learning.ts";
import { planLearning, type LearningPolicy, type PlanLearningInput } from "./learning-strategy.ts";
import { DAY_MS, createDayKeyer, validStudyDate } from "./study-stats.ts";

/** 含今天在内最多展望 31 个自然日，避免一次请求展开无限长的未来。 */
export const EXAM_AGENDA_MAX_DAYS = 31;
const DEFAULT_DAILY_MINUTES = 25;
const DEFAULT_PREREQUISITE_STAGES: LearningTopic["stage"][] = ["independent", "transfer", "mastered"];

export interface ExamAgendaItem {
	topicId: string;
	title: string;
	kind: StudyTask["kind"];
	minutes: number;
	reason: string;
	questionId?: string;
	/** 未通过的前置知识点标题；为空表示可直接执行。 */
	conditionalOn: string[];
}

export interface ExamAgendaDay {
	date: string;
	budget: number;
	items: ExamAgendaItem[];
}

export interface ExamAgendaUnplaced {
	topicId: string;
	title: string;
	reason: string;
}

export interface ExamAgenda {
	courseId: string;
	today: string;
	examDate: string;
	status: "active" | "past";
	daysLeft: number;
	dailyMinutes: number;
	through: string;
	days: ExamAgendaDay[];
	unplaced: ExamAgendaUnplaced[];
	truncated: boolean;
}

export interface ExamAgendaInput {
	course: LearningCourse;
	topics: LearningTopic[];
	questions: PlanningQuestion[];
	attempts: PlanningAttempt[];
	questionViews?: PlanLearningInput["questionViews"];
	pendingHelpIds?: PlanLearningInput["pendingHelpIds"];
	fullyPausedTopicIds?: PlanLearningInput["fullyPausedTopicIds"];
	questionKeys?: PlanLearningInput["questionKeys"];
	now: number;
	timeZone?: string;
	/** 只缩短今天的临时预算；未来日期仍按课程日常时长。 */
	minutes?: number;
	/** 服务端单课程首页快照的今日计划；省略时用同样的输入重算以便纯函数单测。 */
	todayPlan?: StudyTask[];
}

type PendingStep =
	| { kind: "review"; overdue: boolean; dueDay?: string }
	| { kind: "repair" }
	| { kind: "variant" }
	| { kind: "learn" }
	| { kind: "check" };

type LearnEligibility =
	| { eligible: true; conditionalOn: string[] }
	| { eligible: false; missing: boolean; waitingTitles: string[] };

function dateStamp(date: string): number | undefined {
	if (!validStudyDate(date)) return undefined;
	const [year, month, day] = date.split("-").map(Number);
	return Math.floor(Date.UTC(year!, month! - 1, day!) / DAY_MS);
}

function dateFromStamp(stamp: number): string {
	return new Date(stamp * DAY_MS).toISOString().slice(0, 10);
}

function validMinutes(value: number | undefined): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function itemFromTask(task: StudyTask, conditionalOn: string[]): ExamAgendaItem {
	// 将来某日的前置任务只是预计安排，不能沿用今日可直接开课的理由。
	const reason = conditionalOn.length > 0
		? `先通过「${conditionalOn.join("」、「")}」的检查，再学这一节。`
		: task.reason;
	return {
		topicId: task.topicId,
		title: task.title,
		kind: task.kind,
		minutes: task.minutes,
		reason,
		...(task.questionId !== undefined ? { questionId: task.questionId } : {}),
		conditionalOn,
	};
}

function classifyTopic(topic: LearningTopic, now: number, dayKey: (ms: number) => string): PendingStep | undefined {
	if (topic.activeErrors > 0) return { kind: "repair" };
	const dueAt = scheduledReviewAt(topic);
	if (dueAt !== undefined) return { kind: "review", overdue: dueAt <= now, dueDay: dayKey(dueAt) };
	if (topic.stage === "independent") return { kind: "variant" };
	if (topic.stage === "new") return { kind: "learn" };
	if (topic.stage === "exploring" || topic.stage === "guided" || topic.stage === "transfer") return { kind: "check" };
	return undefined;
}

function learnEligibility(
	topic: LearningTopic,
	date: string,
	topicById: Map<string, LearningTopic>,
	stages: Set<LearningTopic["stage"]>,
	placedDayByTopic: Map<string, string>,
): LearnEligibility {
	const conditionalOn: string[] = [];
	const waitingTitles: string[] = [];
	let missing = false;
	for (const id of new Set(topic.prerequisites)) {
		if (id === topic.id) {
			missing = true;
			continue;
		}
		const prerequisite = topicById.get(id);
		if (!prerequisite) {
			missing = true;
			continue;
		}
		if (stages.has(prerequisite.stage)) continue;
		const placedDay = placedDayByTopic.get(id);
		// 前置必须在更早的自然日完成，不能和依赖它的新课排在同一天。
		if (placedDay !== undefined && placedDay < date) conditionalOn.push(prerequisite.title);
		else waitingTitles.push(prerequisite.title);
	}
	if (missing || waitingTitles.length > 0) return { eligible: false, missing, waitingTitles };
	return { eligible: true, conditionalOn: [...new Set(conditionalOn)] };
}

function syntheticTopic(topic: LearningTopic, step: PendingStep, syntheticNow: number): LearningTopic {
	const { dueAt: _dueAt, ...withoutDue } = topic;
	if (step.kind === "review") return { ...withoutDue, dueAt: syntheticNow };
	if (step.kind === "repair") return { ...withoutDue, activeErrors: Math.max(1, topic.activeErrors) };
	if (step.kind === "variant") return { ...withoutDue, stage: "independent", activeErrors: 0 };
	if (step.kind === "learn") return { ...withoutDue, stage: "new", activeErrors: 0, prerequisites: [] };
	return { ...withoutDue, activeErrors: 0 };
}

function unplacedReason(
	topic: LearningTopic,
	step: PendingStep,
	through: string,
	topicById: Map<string, LearningTopic>,
	stages: Set<LearningTopic["stage"]>,
	placedDayByTopic: Map<string, string>,
): string {
	if (step.kind === "review") {
		if (!step.overdue && step.dueDay !== undefined && step.dueDay > through) return "复习到期日超出展望窗口。";
		return "展望期内可用时间不足。";
	}
	if (step.kind === "learn") {
		for (const id of new Set(topic.prerequisites)) {
			if (id === topic.id || !topicById.has(id)) return "缺少前置知识点。";
		}
		const state = learnEligibility(topic, "9999-12-31", topicById, stages, placedDayByTopic);
		if (!state.eligible && state.waitingTitles.length > 0) {
			return `前置知识点尚未通过：${[...new Set(state.waitingTitles)].join("、")}。`;
		}
		const lastPrerequisiteDay = topic.prerequisites
			.map((id) => placedDayByTopic.get(id))
			.filter((day): day is string => day !== undefined)
			.sort()
			.at(-1);
		if (lastPrerequisiteDay === through) return "前置任务之后没有可用日期。";
		return "展望期内可用时间不足。";
	}
	return "展望期内可用时间不足。";
}

/** 生成本地自然日维度的备考日历；今日计划原样采用传入快照，未来只做不虚构证据的下一步预估。 */
export function planExamAgenda(input: ExamAgendaInput, policy: LearningPolicy = {}): ExamAgenda {
	const course = input.course;
	const today = createDayKeyer(input.timeZone)(input.now);
	const todayStamp = dateStamp(today);
	const examDate = course.examDate;
	if (!today || todayStamp === undefined) throw new Error("无法计算学习者当地日期。");
	if (!examDate) throw new Error("考试日期无效。");
	const examDayStamp = dateStamp(examDate);
	if (examDayStamp === undefined) throw new Error("考试日期无效。");

	const daysLeft = examDayStamp - todayStamp;
	const status: ExamAgenda["status"] = daysLeft < 0 ? "past" : "active";
	const courseDaily = validMinutes(course.minutes) ?? DEFAULT_DAILY_MINUTES;
	const todayMinutes = validMinutes(input.minutes) ?? courseDaily;
	const topics = input.topics.filter((topic) => topic.courseId === course.id);
	const topicById = new Map(topics.map((topic) => [topic.id, topic]));
	const topicIds = new Set(topics.map((topic) => topic.id));
	const questions = input.questions.filter((question) => topicIds.has(question.topicId));
	const attempts = input.attempts.filter((attempt) => topicIds.has(attempt.topicId));
	const dayKey = createDayKeyer(input.timeZone);
	const stages = new Set<LearningTopic["stage"]>(policy.prerequisiteStages ?? DEFAULT_PREREQUISITE_STAGES);

	const todayPlan = status === "active"
		? input.todayPlan?.filter(task => !input.fullyPausedTopicIds?.has(task.topicId)) ?? planLearning({
			courses: [course],
			topics,
			questions,
			attempts,
			questionViews: input.questionViews,
			pendingHelpIds: input.pendingHelpIds,
			fullyPausedTopicIds: input.fullyPausedTopicIds,
			questionKeys: input.questionKeys,
			minutes: todayMinutes,
			now: input.now,
			date: today,
		}, policy)
		: [];

	if (status === "past") {
		const unplaced = topics
			.map((topic) => ({ topic, step: classifyTopic(topic, input.now, dayKey) }))
			.filter((entry): entry is { topic: LearningTopic; step: PendingStep } => entry.step !== undefined)
			.map(({ topic }) => ({ topicId: topic.id, title: topic.title, reason: "考试日期已过。" }));
		return {
			courseId: course.id,
			today,
			examDate,
			status,
			daysLeft,
			dailyMinutes: courseDaily,
			through: today,
			days: [],
			unplaced,
			truncated: false,
		};
	}

	const horizonDays = Math.min(daysLeft + 1, EXAM_AGENDA_MAX_DAYS);
	const truncated = daysLeft + 1 > EXAM_AGENDA_MAX_DAYS;
	const futureDates = Array.from({ length: Math.max(0, horizonDays - 1) }, (_, index) => dateFromStamp(todayStamp + index + 1));
	const through = dateFromStamp(todayStamp + horizonDays - 1);
	const days: ExamAgendaDay[] = [{
		date: today,
		budget: todayMinutes,
		items: todayPlan.map((task) => itemFromTask(task, [])),
	}];

	const placedDayByTopic = new Map<string, string>();
	const plannedToday = new Set(todayPlan.map((task) => task.topicId));
	for (const task of todayPlan) placedDayByTopic.set(task.topicId, today);

	const pending = new Map<string, PendingStep>();
	for (const topic of topics) {
		if (plannedToday.has(topic.id)) continue;
		const step = classifyTopic(topic, input.now, dayKey);
		// 已稳定掌握、考后才复习的知识点无需挤占考前时间，也不构成计划缺口。
		if (step?.kind === "review" && topic.stage === "mastered" && step.dueDay && step.dueDay > examDate) continue;
		if (step) pending.set(topic.id, step);
	}

	for (const date of futureDates) {
		const dayIndex = dateStamp(date)! - todayStamp;
		const syntheticNow = input.now + dayIndex * DAY_MS;
		const eligible: LearningTopic[] = [];
		const conditionsByTopic = new Map<string, string[]>();

		for (const topic of topics) {
			const step = pending.get(topic.id);
			if (!step || input.fullyPausedTopicIds?.has(topic.id)) continue;
			if (step.kind === "review" && !step.overdue) {
				if (step.dueDay === undefined) continue;
				// 真实到期日之前绝不提前排复习；错过当天后可在后续日期按已到期补排。
				if (date < step.dueDay) continue;
			}
			if (step.kind === "learn") {
				const state = learnEligibility(topic, date, topicById, stages, placedDayByTopic);
				if (!state.eligible) continue;
				conditionsByTopic.set(topic.id, state.conditionalOn);
			}
			eligible.push(syntheticTopic(topic, step, syntheticNow));
		}

		if (eligible.length === 0) {
			days.push({ date, budget: courseDaily, items: [] });
			continue;
		}

		const tasks = planLearning({
			courses: [{ ...course, minutes: courseDaily }],
			topics: eligible,
			questions,
			attempts,
			questionKeys: input.questionKeys,
			minutes: courseDaily,
			pendingHelpIds: input.pendingHelpIds,
			now: syntheticNow,
			date,
		}, policy);
		const items: ExamAgendaItem[] = [];
		for (const task of tasks) {
			items.push(itemFromTask(task, conditionsByTopic.get(task.topicId) ?? []));
			pending.delete(task.topicId);
			placedDayByTopic.set(task.topicId, date);
		}
		days.push({ date, budget: courseDaily, items });
	}

	const unplaced: ExamAgendaUnplaced[] = [];
	for (const topic of topics) {
		const step = pending.get(topic.id);
		if (!step) continue;
		unplaced.push({
			topicId: topic.id,
			title: topic.title,
			reason: input.fullyPausedTopicIds?.has(topic.id)
				? "这个知识点的题目已全部暂停。可在课程里恢复或补充新题。"
				: unplacedReason(topic, step, through, topicById, stages, placedDayByTopic),
		});
	}

	return {
		courseId: course.id,
		today,
		examDate,
		status,
		daysLeft,
		dailyMinutes: courseDaily,
		through,
		days,
		unplaced,
		truncated,
	};
}

export const buildExamAgenda = planExamAgenda;
