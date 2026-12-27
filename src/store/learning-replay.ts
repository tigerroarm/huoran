import scheduler from "../../plugins/flashcards/src/scheduler.cjs";
import { LearningAccumulator, LEARNING_DELAYED_REVIEW_DAYS } from "../core/learning-strategy.ts";
import { DAY_MS } from "../core/study-stats.ts";
import type { GradedAttempt, LearningTopic } from "../core/learning.ts";
import type { LearningLedger } from "./learning.ts";

const delayedMs = LEARNING_DELAYED_REVIEW_DAYS * DAY_MS;

/** 暂停后没有有效答题记录时，保留讲解进度，去掉答题产生的掌握与排期。 */
function resetTopicEvidence(store: LearningLedger, topic: LearningTopic): LearningTopic {
	store.syncMastered(topic.id, new Set());
	store.clearSchedule(topic.id);
	const { dueAt: _dueAt, ...retained } = topic;
	const reset = new LearningAccumulator(retained).snapshot();
	store.saveTopic(reset);
	return reset;
}

/**
 * 按作答时序重建单个知识点的派生状态：迟交插入会改变后续题的类别、证据、掌握标记和 FSRS 排期。
 * 输入已由数据库按 at,rowid 排序；单遍完成分类、评估、有效首掌握和 FSRS，不重复排序或扫前缀。
 * 只重写发生变化的类别与掌握标记；每次作答的选择、答案、时间、辅助强度和解析保持原样。
 */
export function replayTopic(store: LearningLedger, topicId: string, options: { deferBatch?: string } = {}): LearningTopic {
	const topic = store.topic(topicId);
	if (!topic) throw new Error("无法重算已删除的知识点。");
	const keys = store.topicEvidenceKeys(topicId);
	const paused = store.pausedQuestionIds();
	const stored = store.attempts(topicId).filter(attempt => !paused.has(attempt.questionId));
	if (stored.length === 0) return resetTopicEvidence(store, topic);

	// 一次交卷的作答作为原子批次：中间先对后错不能留下临时的首次掌握标记。
	const batches = store.attemptBatches(topicId);
	const batchOf = (attempt: GradedAttempt) => batches.get(attempt.id) ?? `attempt:${attempt.id}`;
	const lastByBatch = new Map<string, number>();
	stored.forEach((attempt, index) => lastByBatch.set(batchOf(attempt), index));
	const candidates = new Map<string, string>();
	const mastered = new Set<string>();

	// 初始去掉旧 dueAt，由单遍重放按真实时序重新推进 FSRS。
	const initial: LearningTopic = { ...topic };
	delete initial.dueAt;
	const accumulator = new LearningAccumulator(initial, keys);
	let schedule = scheduler.createSchedule(stored[0]!.at);
	let dueAt: number | undefined;

	stored.forEach((original, index) => {
		const batch = batchOf(original);
		const wasMastered = accumulator.stage === "mastered";
		const kind = accumulator.classify(original.questionId, original.at);
		const attempt = kind === original.kind ? original : { ...original, kind };
		if (attempt !== original) store.updateAttempt(attempt);
		const beforeDue = dueAt;
		accumulator.append(attempt);

		if (accumulator.stage === "mastered" && !wasMastered) candidates.set(batch, attempt.id);
		if (lastByBatch.get(batch) === index) {
			const candidate = candidates.get(batch);
			if (candidate && accumulator.stage === "mastered" && batch !== options.deferBatch) mastered.add(candidate);
			candidates.delete(batch);
		}

		if (!attempt.correct || attempt.assistance === "none" || beforeDue === undefined) {
			const rating = !attempt.correct ? 1 : attempt.assistance === "none" ? 3 : 2;
			schedule = scheduler.rate(schedule, rating, attempt.at);
			dueAt = accumulator.stage === "transfer"
				? (accumulator.transferAt ?? attempt.at) + delayedMs
				: schedule.due;
		}
	});

	store.syncMastered(topicId, mastered);
	store.saveSchedule(topicId, schedule);
	const current = accumulator.snapshot();
	if (dueAt !== undefined) current.dueAt = dueAt;
	store.saveTopic(current);
	return current;
}
