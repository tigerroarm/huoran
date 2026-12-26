import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
	GradedAttempt,
	LearningCourse,
	LearningTopic,
	PracticeQuestion,
} from "../src/core/learning.ts";
import {
	assessLearning,
	learningGuidance,
	planLearning,
} from "../src/core/learning-strategy.ts";

const DAY = 86_400_000;

const makeTopic = (patch: Partial<LearningTopic> = {}): LearningTopic => ({
	id: "topic-a",
	courseId: "course-a",
	title: "知识点",
	stage: "new",
	attempts: 0,
	independentCorrect: 0,
	activeErrors: 0,
	reason: "",
	prerequisites: [],
	...patch,
});

let attemptSeq = 0;
const makeAttempt = (patch: Partial<GradedAttempt> = {}): GradedAttempt => {
	attemptSeq += 1;
	return {
		id: `attempt-${attemptSeq}`,
		at: attemptSeq,
		questionId: "q1",
		topicId: "topic-a",
		choice: 0,
		answer: 0,
		correct: true,
		assistance: "none",
		kind: "practice",
		explanation: "",
		...patch,
	};
};

const makeCourse = (id: string, patch: Partial<LearningCourse> = {}): LearningCourse => ({
	id,
	title: id,
	goal: "",
	minutes: 60,
	createdAt: 0,
	...patch,
});

const makeQuestion = (id: string, topicId: string, patch: Partial<PracticeQuestion> = {}): PracticeQuestion => ({
	id,
	topicId,
	prompt: id,
	options: ["A", "B"],
	source: "course",
	hasHint: true,
	...patch,
});

describe("assessLearning", () => {
	it("starts from new when there is no evidence and keeps dueAt untouched", () => {
		const result = assessLearning(makeTopic({ dueAt: 12345, attempts: 9, stage: "mastered" }), []);
		assert.equal(result.stage, "new");
		assert.equal(result.dueAt, 12345);
		assert.equal(result.attempts, 0);
		assert.equal(result.independentCorrect, 0);
		assert.equal(result.activeErrors, 0);
		assert.equal(result.lastAt, undefined);
		assert.equal(result.masteredAt, undefined);
		assert.match(result.reason, /还没有作答记录/);
	});

	it("does not count hinted or solution-assisted answers as independent", () => {
		const topic = makeTopic();
		const guided = assessLearning(topic, [
			makeAttempt({ at: 1, assistance: "hint" }),
			makeAttempt({ at: 2, assistance: "solution" }),
		]);
		assert.equal(guided.stage, "guided");
		assert.equal(guided.independentCorrect, 0);
		assert.equal(guided.attempts, 2);
		assert.match(guided.reason, /提示|答案/);

		// 24 小时内重做答对不计独立，但状态说明应写重做而不是提示/答案。
		const repeated = assessLearning(topic, [
			makeAttempt({ at: 1, assistance: "repeat" }),
			makeAttempt({ at: 2, assistance: "repeat" }),
		]);
		assert.equal(repeated.stage, "guided");
		assert.equal(repeated.independentCorrect, 0);
		assert.match(repeated.reason, /重做/);
		assert.doesNotMatch(repeated.reason, /提示|答案|解法/);
	});

	it("requires different questions for transfer, not repeated answers to one question", () => {
		const topic = makeTopic();
		const repeated = assessLearning(topic, [
			makeAttempt({ at: 1, questionId: "q1" }),
			makeAttempt({ at: 2, questionId: "q1" }),
		]);
		assert.equal(repeated.stage, "independent");
		assert.equal(repeated.independentCorrect, 2);

		const transfer = assessLearning(topic, [
			makeAttempt({ at: 1, questionId: "q1" }),
			makeAttempt({ at: 2, questionId: "q2" }),
		]);
		assert.equal(transfer.stage, "transfer");
		assert.equal(transfer.masteredAt, undefined);
	});

	it("keeps caller-supplied practice kinds instead of reclassifying distinct practices as variants", () => {
		const topic = makeTopic();
		const result = assessLearning(topic, [
			makeAttempt({ at: 1, questionId: "q1", kind: "practice" }),
			makeAttempt({ at: 2, questionId: "q2", kind: "practice" }),
		]);
		assert.equal(result.stage, "transfer");
		assert.equal(result.transferAt, undefined);
		assert.equal(result.masteredAt, undefined);
	});

	it("recomputes evidence in real chronological order and ignores other topics", () => {
		const topic = makeTopic();
		const history = [
			makeAttempt({ at: 3 * DAY, questionId: "q2", kind: "variant" }),
			makeAttempt({ at: 1 * DAY, questionId: "q1" }),
			makeAttempt({ at: 1, topicId: "other-topic", questionId: "qx", assistance: "hint" }),
		];
		const result = assessLearning(topic, history);
		assert.equal(result.attempts, 2);
		assert.equal(result.stage, "transfer");
		assert.equal(result.lastAt, 3 * DAY);
		assert.equal(result.dueAt, undefined);
	});

	it("requires independent practice, a later independent variant, and a 7-day delayed independent review to master", () => {
		const topic = makeTopic();
		const base = {
			topicId: "topic-a",
			assistance: "none" as const,
			correct: true,
		};
		const twoDaysReview = assessLearning(topic, [
			makeAttempt({ ...base, at: 0, questionId: "q1", kind: "practice" }),
			makeAttempt({ ...base, at: DAY, questionId: "q2", kind: "variant" }),
			makeAttempt({ ...base, at: DAY + 6 * DAY, questionId: "q1", kind: "review" }),
		]);
		assert.equal(twoDaysReview.stage, "transfer");
		assert.equal(twoDaysReview.masteredAt, undefined);

		const missingVariant = assessLearning(topic, [
			makeAttempt({ ...base, at: 0, questionId: "q1", kind: "practice" }),
			makeAttempt({ ...base, at: DAY, questionId: "q2", kind: "practice" }),
			makeAttempt({ ...base, at: DAY + 7 * DAY, questionId: "q1", kind: "review" }),
		]);
		assert.equal(missingVariant.stage, "transfer");
		assert.equal(missingVariant.masteredAt, undefined);

		const helpedReview = assessLearning(topic, [
			makeAttempt({ ...base, at: 0, questionId: "q1", kind: "practice" }),
			makeAttempt({ ...base, at: DAY, questionId: "q2", kind: "variant" }),
			makeAttempt({ ...base, at: DAY + 8 * DAY, questionId: "q1", kind: "review", assistance: "hint" }),
		]);
		assert.equal(helpedReview.stage, "transfer");
		assert.equal(helpedReview.masteredAt, undefined);

		const mastered = assessLearning(topic, [
			makeAttempt({ ...base, at: 0, questionId: "q1", kind: "practice" }),
			makeAttempt({ ...base, at: DAY, questionId: "q2", kind: "variant" }),
			makeAttempt({ ...base, at: DAY + 7 * DAY, questionId: "q1", kind: "review" }),
		]);
		assert.equal(mastered.stage, "mastered");
		assert.equal(mastered.masteredAt, DAY + 7 * DAY);
		assert.equal(mastered.activeErrors, 0);
		assert.match(mastered.reason, /掌握/);
	});

	it("keeps an uncorrected question in the plan after successful reviews of other questions", () => {
		const attempts = [
			makeAttempt({ at: 0, questionId: "wrong", correct: false }),
			makeAttempt({ at: DAY, questionId: "q2" }),
			makeAttempt({ at: DAY, questionId: "q3", kind: "variant" }),
			makeAttempt({ at: 8 * DAY, questionId: "q2", kind: "review" }),
		];
		const topic = assessLearning(makeTopic({ dueAt: 8 * DAY }), attempts);
		assert.equal(topic.stage, "transfer");
		assert.equal(topic.activeErrors, 1);
		assert.equal(topic.masteredAt, undefined);
		const plan = planLearning({ courses: [makeCourse(topic.courseId)], topics: [topic], attempts,
			questions: ["new", "wrong", "q3"].map(id => makeQuestion(id, topic.id)),
			now: 8 * DAY, date: "2026-01-09", minutes: 10 });
		assert.equal(plan[0]?.questionId, "wrong");
		assert.equal(assessLearning(topic, [...attempts, makeAttempt({ at: 9 * DAY, questionId: "wrong", kind: "review" })]).stage, "mastered");
	});

	it("regresses on mistakes, reopens distinct error questions, and only closes them with independent corrections", () => {
		const topic = makeTopic();
		const history = [
			makeAttempt({ at: 0, questionId: "q1", kind: "practice" }),
			makeAttempt({ at: DAY, questionId: "q2", kind: "variant" }),
			makeAttempt({ at: 8 * DAY, questionId: "q1", kind: "review" }),
		];
		assert.equal(assessLearning(topic, history).stage, "mastered");

		const regressed = assessLearning(topic, [
			...history,
			makeAttempt({ at: 9 * DAY, questionId: "q3", correct: false }),
			makeAttempt({ at: 10 * DAY, questionId: "q3", correct: false }),
			makeAttempt({ at: 11 * DAY, questionId: "q3", assistance: "hint" }),
		]);
		assert.equal(regressed.stage, "guided");
		assert.equal(regressed.masteredAt, undefined);
		assert.equal(regressed.activeErrors, 1);
		assert.match(regressed.reason, /错题/);

		const repaired = assessLearning(topic, [
			...history,
			makeAttempt({ at: 9 * DAY, questionId: "q3", correct: false }),
			makeAttempt({ at: 10 * DAY, questionId: "q3" }),
		]);
		assert.equal(repaired.activeErrors, 0);
		assert.equal(repaired.stage, "independent");
		assert.equal(repaired.masteredAt, undefined);
	});

	it("引导下失误回退不虚报提示答对或重做答对，并保留 guided 状态", () => {
		const topic = makeTopic();
		const independent = makeAttempt({ at: 1, questionId: "q1" });
		const wrong = makeAttempt({ at: 2, questionId: "q2", correct: false, assistance: "none" });
		const regressed = assessLearning(topic, [independent, wrong]);
		assert.equal(regressed.stage, "guided");
		assert.equal(regressed.activeErrors, 1);
		assert.match(regressed.reason, /答错/);
		assert.match(regressed.reason, /错题/);
		assert.doesNotMatch(regressed.reason, /答对|提示|答案/);
		const guidance = learningGuidance([regressed], "知识点");
		assert.doesNotMatch(guidance, /在提示或答案帮助下答对|重做原题答对/);
		assert.match(guidance, /下一步：先独立订正错题/);

		const repeatWrong = makeAttempt({ at: 3, questionId: "q2", correct: false, assistance: "repeat" });
		const repeated = assessLearning(topic, [independent, wrong, repeatWrong]);
		assert.equal(repeated.stage, "guided");
		assert.equal(repeated.activeErrors, 1);
		assert.match(repeated.reason, /答错/);
		assert.match(repeated.reason, /错题/);
		assert.doesNotMatch(repeated.reason, /答对|重做原题答对|在提示或答案帮助下答对/);
	});
});

describe("planLearning", () => {
	it("orders due reviews, unresolved errors, variants, eligible new lessons, then checks", () => {
		const courses = [makeCourse("course-a", { minutes: 120 })];
		const topics = [
			makeTopic({ id: "due", title: "到期复习", courseId: "course-a", stage: "mastered", dueAt: 50 }),
			makeTopic({ id: "repair", title: "错题订正", courseId: "course-a", stage: "guided", activeErrors: 2 }),
			makeTopic({ id: "variant", title: "变式训练", courseId: "course-a", stage: "independent" }),
			makeTopic({ id: "prereq", title: "前置知识", courseId: "course-a", stage: "mastered" }),
			makeTopic({ id: "learn", title: "新课", courseId: "course-a", stage: "new", prerequisites: ["prereq"] }),
			makeTopic({ id: "blocked", title: "前置未满足", courseId: "course-a", stage: "new", prerequisites: ["unlearned"] }),
			makeTopic({ id: "check", title: "检查", courseId: "course-a", stage: "transfer" }),
			makeTopic({ id: "stable", title: "已掌握未到期", courseId: "course-a", stage: "mastered" }),
		];
		// 变式需要题库中确实存在第二道题，避免单题被虚构成迁移变式。
		const questions = topics.map((topic) => makeQuestion(`q-${topic.id}`, topic.id));
		questions.push(makeQuestion("q-variant-extra", "variant"));
		const input = {
			courses,
			topics,
			questions,
			attempts: [],
			minutes: 100,
			now: 100,
			date: "2026-01-01",
		};
		const snapshot = JSON.stringify(input);
		const plan = planLearning(input);
		assert.deepEqual(plan.map((task) => task.topicId), ["due", "repair", "variant", "learn", "check"]);
		assert.deepEqual(plan.map((task) => task.kind), ["review", "repair", "variant", "learn", "check"]);
		assert.equal(new Set(plan.map((task) => task.topicId)).size, plan.length);
		assert.ok(plan.reduce((sum, task) => sum + task.minutes, 0) <= 100);
		assert.ok(plan.every((task) => task.reason.length > 0));
		assert.equal(JSON.stringify(input), snapshot);
		assert.deepEqual(planLearning(input), plan);
	});

	it("fits a 10-minute session by priority and never exceeds the budget", () => {
		const courses = [makeCourse("course-a")];
		const topics = [
			makeTopic({ id: "due", stage: "mastered", dueAt: 10 }),
			makeTopic({ id: "repair", stage: "guided", activeErrors: 1 }),
			makeTopic({ id: "variant", stage: "independent" }),
			makeTopic({ id: "learn", stage: "new" }),
		];
		const plan = planLearning({
			courses,
			topics,
			questions: [],
			attempts: [],
			minutes: 10,
			now: 100,
			date: "2026-01-01",
		});
		assert.deepEqual(plan.map((task) => task.topicId), ["due", "repair"]);
		assert.ok(plan.reduce((sum, task) => sum + task.minutes, 0) <= 10);
		assert.ok(plan.every((task) => task.questionId === undefined));
	});

	it("prefers unseen questions, repairs the missed question, and does not reuse question ids", () => {
		const courses = [makeCourse("course-a")];
		const topics = [
			makeTopic({ id: "variant", stage: "independent" }),
			makeTopic({ id: "repair", stage: "guided", activeErrors: 1 }),
		];
		const questions = [
			makeQuestion("seen-variant", "variant"),
			makeQuestion("new-variant", "variant"),
			makeQuestion("wrong-question", "repair"),
			makeQuestion("new-repair", "repair"),
		];
		const attempts = [
			makeAttempt({ topicId: "variant", questionId: "seen-variant" }),
			makeAttempt({ topicId: "repair", questionId: "wrong-question", correct: false, assistance: "none" }),
		];
		const fresh = planLearning({ courses, topics, questions, attempts, minutes: 30, now: 100, date: "2025-12-31" });
		assert.equal(fresh.find(task => task.kind === "repair")?.questionId, "new-repair");
		const plan = planLearning({
			courses,
			topics,
			questions,
			attempts,
			minutes: 30,
			now: DAY + 100,
			date: "2026-01-01",
		});
		const repair = plan.find((task) => task.kind === "repair");
		const variant = plan.find((task) => task.kind === "variant");
		assert.equal(repair?.questionId, "wrong-question");
		assert.equal(variant?.questionId, "new-variant");
		assert.equal(new Set(plan.map((task) => task.questionId)).size, plan.length);
	});

	it("prioritizes the exam course during exam sprint and respects custom policy days", () => {
		const courses = [
			makeCourse("exam", { examDate: "2026-01-03" }),
			makeCourse("other"),
		];
		const topics = [
			makeTopic({ id: "exam-topic", courseId: "exam", title: "考试重点", stage: "independent" }),
			makeTopic({ id: "other-topic", courseId: "other", title: "其他课程", stage: "mastered", dueAt: 1 }),
		];
		const input = {
			courses,
			topics,
			questions: [],
			attempts: [],
			minutes: 5,
			now: 100,
			date: "2026-01-01",
		};
		const sprint = planLearning(input);
		assert.equal(sprint.length, 1);
		assert.equal(sprint[0]?.topicId, "exam-topic");
		assert.match(sprint[0]?.reason ?? "", /冲刺/);

		const farInput = {
			...input,
			date: "2025-12-20",
		};
		const normal = planLearning(farInput);
		assert.equal(normal.length, 1);
		assert.equal(normal[0]?.topicId, "other-topic");

		const customSprint = planLearning(farInput, { examSprintDays: 30 });
		assert.equal(customSprint[0]?.topicId, "exam-topic");
	});

	it("skips topics whose course was filtered out by the caller", () => {
		const plan = planLearning({
			courses: [makeCourse("kept")],
			topics: [
				makeTopic({ id: "kept-topic", courseId: "kept", stage: "independent" }),
				makeTopic({ id: "removed-topic", courseId: "removed", stage: "independent" }),
			],
			questions: [],
			attempts: [],
			minutes: 30,
			now: 100,
			date: "2026-01-01",
		});
		assert.deepEqual(plan.map((task) => task.topicId), ["kept-topic"]);
	});

	it("24 小时边界前后区分原题独立订正与同知识点加练", () => {
		const courses = [makeCourse("course-a")];
		const wrongAt = 10 * DAY;
		const history = [
			makeAttempt({ at: wrongAt, questionId: "wrong", correct: false, assistance: "none" }),
		];
		const topic = assessLearning(makeTopic(), history);
		assert.equal(topic.activeErrors, 1);
		const questions = [makeQuestion("wrong", topic.id), makeQuestion("fresh", topic.id)];

		const before = planLearning({
			courses, topics: [topic], questions, attempts: history,
			minutes: 5, now: wrongAt + DAY - 1, date: "2026-01-01",
		});
		assert.equal(before[0]?.questionId, "fresh");
		assert.equal(before[0]?.kind, "repair");
		assert.match(before[0]?.reason ?? "", /同一知识点/);
		assert.match(before[0]?.reason ?? "", /24 小时/);
		assert.match(before[0]?.reason ?? "", /原题.*再独立订正/);
		assert.doesNotMatch(before[0]?.reason ?? "", /不计独立/);
		assert.doesNotMatch(before[0]?.reason ?? "", /先独立订正/);

		for (const now of [wrongAt + DAY, wrongAt + DAY + 1]) {
			const eligible = planLearning({
				courses, topics: [topic], questions, attempts: history,
				minutes: 5, now, date: "2026-01-01",
			});
			assert.equal(eligible[0]?.questionId, "wrong");
			assert.equal(eligible[0]?.kind, "repair");
			assert.match(eligible[0]?.reason ?? "", /已满 24 小时/);
			assert.match(eligible[0]?.reason ?? "", /独立订正原错题/);
		}
	});

	it("提示作答不关闭错题，刚错且无替代题时注明不计独立", () => {
		const courses = [makeCourse("course-a")];
		const wrongAt = 10 * DAY;
		const hintAt = wrongAt + 3_600_000;
		const history = [
			makeAttempt({ at: wrongAt, questionId: "wrong", correct: false, assistance: "none" }),
			makeAttempt({ at: hintAt, questionId: "wrong", correct: true, assistance: "hint" }),
		];
		const topic = assessLearning(makeTopic(), history);
		assert.equal(topic.activeErrors, 1);

		const mixed = planLearning({
			courses, topics: [topic],
			questions: [makeQuestion("wrong", topic.id), makeQuestion("fresh", topic.id)],
			attempts: history, minutes: 5, now: hintAt + 3_600_000, date: "2026-01-01",
		});
		assert.equal(mixed[0]?.questionId, "fresh");
		assert.match(mixed[0]?.reason ?? "", /同一知识点/);
		assert.doesNotMatch(mixed[0]?.reason ?? "", /先独立订正/);

		const onlyQuestion = [makeQuestion("wrong", topic.id)];
		const recent = planLearning({
			courses, topics: [topic], questions: onlyQuestion,
			attempts: history, minutes: 5, now: hintAt + 3_600_000, date: "2026-01-01",
		});
		assert.equal(recent[0]?.questionId, "wrong");
		assert.match(recent[0]?.reason ?? "", /24 小时/);
		assert.match(recent[0]?.reason ?? "", /不计独立/);
		assert.doesNotMatch(recent[0]?.reason ?? "", /先独立订正/);

		const eligible = planLearning({
			courses, topics: [topic], questions: onlyQuestion,
			attempts: history, minutes: 5, now: hintAt + DAY, date: "2026-01-01",
		});
		assert.equal(eligible[0]?.questionId, "wrong");
		assert.match(eligible[0]?.reason ?? "", /已满 24 小时/);
		assert.match(eligible[0]?.reason ?? "", /独立订正原错题/);

		const wrongOnlyHistory = [
			makeAttempt({ at: wrongAt, questionId: "wrong", correct: false, assistance: "none" }),
		];
		const wrongOnlyTopic = assessLearning(makeTopic(), wrongOnlyHistory);
		const justWrong = planLearning({
			courses, topics: [wrongOnlyTopic], questions: onlyQuestion, attempts: wrongOnlyHistory,
			minutes: 5, now: wrongAt + 3_600_000, date: "2026-01-01",
		});
		assert.equal(justWrong[0]?.questionId, "wrong");
		assert.equal(justWrong[0]?.kind, "repair");
		assert.match(justWrong[0]?.reason ?? "", /刚答错/);
		assert.match(justWrong[0]?.reason ?? "", /讲解|订正练习/);
		assert.match(justWrong[0]?.reason ?? "", /不计独立/);
	});

	it("有刚错题时先加练未见题并保留未订正原题", () => {
		const courses = [makeCourse("course-a")];
		const wrongAt = 10 * DAY;
		const questions = ["wrong", "fresh-1", "fresh-2"].map((id) => makeQuestion(id, "topic-a"));
		const history = [
			makeAttempt({ at: wrongAt, questionId: "wrong", correct: false, assistance: "none" }),
		];

		const firstTopic = assessLearning(makeTopic(), history);
		const first = planLearning({
			courses, topics: [firstTopic], questions, attempts: history,
			minutes: 5, now: wrongAt + 3_600_000, date: "2026-01-01",
		});
		assert.equal(first[0]?.questionId, "fresh-1");
		assert.match(first[0]?.reason ?? "", /同一知识点/);

		const secondHistory = [
			...history,
			makeAttempt({ at: wrongAt + 2 * 3_600_000, questionId: "fresh-1", correct: true }),
		];
		const secondTopic = assessLearning(makeTopic(), secondHistory);
		assert.equal(secondTopic.activeErrors, 1);
		assert.equal(secondTopic.independentCorrect, 1, "新题独立答对算一次证据，不能代替原题订正");
		const second = planLearning({
			courses, topics: [secondTopic], questions, attempts: secondHistory,
			minutes: 5, now: wrongAt + 3 * 3_600_000, date: "2026-01-01",
		});
		assert.equal(second[0]?.questionId, "fresh-2");
		assert.match(second[0]?.reason ?? "", /同一知识点/);

		const thirdHistory = [
			...secondHistory,
			makeAttempt({ at: wrongAt + 4 * 3_600_000, questionId: "fresh-2", correct: true }),
		];
		const thirdTopic = assessLearning(makeTopic(), thirdHistory);
		assert.equal(thirdTopic.activeErrors, 1);
		const third = planLearning({
			courses, topics: [thirdTopic], questions, attempts: thirdHistory,
			minutes: 5, now: wrongAt + 5 * 3_600_000, date: "2026-01-01",
		});
		assert.equal(third[0]?.questionId, "wrong");
		assert.match(third[0]?.reason ?? "", /刚答错/);
		assert.match(third[0]?.reason ?? "", /不计独立/);

		const nextDay = planLearning({
			courses, topics: [thirdTopic], questions, attempts: thirdHistory,
			minutes: 5, now: wrongAt + DAY, date: "2026-01-02",
		});
		assert.equal(nextDay[0]?.questionId, "wrong");
		assert.match(nextDay[0]?.reason ?? "", /独立订正原错题/);
		for (const assistance of ["hint", "solution", "repeat", "none"] as const) {
			const result = assessLearning(makeTopic(), [
				...thirdHistory,
				makeAttempt({ at: wrongAt + DAY, questionId: "wrong", correct: true, assistance }),
			]);
			assert.equal(result.activeErrors, assistance === "none" ? 0 : 1);
		}
	});

	it("只有同一道题时不谎称变式，刚答对且无新证据时让位给其他主题", () => {
		const courses = [makeCourse("course-a")];
		const now = 10 * DAY;
		const history = [
			makeAttempt({ at: now - DAY, questionId: "q-only", correct: true }),
			makeAttempt({ at: now - 2 * 3_600_000, questionId: "q-only", correct: true }),
		];
		const topic = assessLearning(makeTopic(), history);
		assert.equal(topic.stage, "independent");
		const questions = [makeQuestion("q-only", topic.id)];
		const other = makeTopic({ id: "topic-b", title: "其他主题", stage: "new" });
		const otherQuestion = makeQuestion("q-b", "topic-b");

		const plan = planLearning({
			courses, topics: [topic, other], questions: [...questions, otherQuestion],
			attempts: history, minutes: 5, now, date: "2026-01-01",
		});
		assert.deepEqual(plan.map((task) => task.topicId), ["topic-b"]);

		const alone = planLearning({
			courses, topics: [topic], questions, attempts: history,
			minutes: 5, now, date: "2026-01-01",
		});
		assert.equal(alone[0]?.kind, "check");
		assert.doesNotMatch(alone[0]?.reason ?? "", /变式/);
		assert.match(alone[0]?.reason ?? "", /同一道题/);
		assert.match(alone[0]?.reason ?? "", /24 小时/);
		assert.match(alone[0]?.reason ?? "", /补充新题/);
		assert.doesNotMatch(alone[0]?.reason ?? "", /反复/);

		const oldHistory = [
			makeAttempt({ at: now - 3 * DAY, questionId: "q-only", correct: true }),
			makeAttempt({ at: now - 2 * DAY, questionId: "q-only", correct: true }),
		];
		const oldTopic = assessLearning(makeTopic(), oldHistory);
		const oldPlan = planLearning({
			courses, topics: [oldTopic], questions, attempts: oldHistory,
			minutes: 5, now, date: "2026-01-01",
		});
		assert.equal(oldPlan[0]?.kind, "check");
		assert.doesNotMatch(oldPlan[0]?.reason ?? "", /变式/);
		assert.match(oldPlan[0]?.reason ?? "", /只有同一道题/);
		assert.match(oldPlan[0]?.reason ?? "", /补充新题/);

		const seenOtherHistory = [
			makeAttempt({ at: now - 3 * DAY, questionId: "q-only", correct: true }),
			makeAttempt({ at: now - 3 * DAY + 1, questionId: "q-only", correct: true }),
			makeAttempt({ at: now - 2 * DAY, questionId: "q-hint", correct: true, assistance: "hint" }),
		];
		const seenOtherTopic = assessLearning(makeTopic(), seenOtherHistory);
		const seenOtherPlan = planLearning({
			courses, topics: [seenOtherTopic],
			questions: [makeQuestion("q-only", seenOtherTopic.id), makeQuestion("q-hint", seenOtherTopic.id)],
			attempts: seenOtherHistory, minutes: 5, now, date: "2026-01-01",
		});
		assert.equal(seenOtherPlan[0]?.kind, "variant");
		assert.equal(seenOtherPlan[0]?.questionId, "q-hint");
	});

	it("独立订正后不再安排错题任务，并优先用未见题验证迁移", () => {
		const courses = [makeCourse("course-a")];
		const wrongAt = 10 * DAY;
		const correctedAt = wrongAt + DAY;
		const history = [
			makeAttempt({ at: wrongAt, questionId: "q1", correct: false, assistance: "none" }),
			makeAttempt({ at: correctedAt, questionId: "q1", correct: true, assistance: "none" }),
		];
		const topic = assessLearning(makeTopic(), history);
		assert.equal(topic.activeErrors, 0);
		assert.equal(topic.stage, "independent");
		const plan = planLearning({
			courses, topics: [topic],
			questions: [makeQuestion("q1", topic.id), makeQuestion("q2", topic.id)],
			attempts: history, minutes: 5, now: correctedAt + 3_600_000, date: "2026-01-01",
		});
		assert.equal(plan[0]?.kind, "variant");
		assert.equal(plan[0]?.questionId, "q2");
		assert.doesNotMatch(plan[0]?.reason ?? "", /错题|订正/);
	});

	it("考试冲刺下仍准确区分加练和独立订正并保留冲刺优先", () => {
		const courses = [
			makeCourse("exam", { examDate: "2026-01-03" }),
			makeCourse("other", { examDate: "2026-02-01" }),
		];
		const now = 10 * DAY;
		const history = [
			makeAttempt({ at: now - 3_600_000, topicId: "exam-topic", questionId: "wrong", correct: false, assistance: "none" }),
		];
		const examTopic = assessLearning(makeTopic({ id: "exam-topic", courseId: "exam" }), history);
		const otherTopic = makeTopic({ id: "other-topic", courseId: "other", stage: "mastered", dueAt: now - 100 });
		const plan = planLearning({
			courses, topics: [otherTopic, examTopic],
			questions: [
				makeQuestion("wrong", "exam-topic"), makeQuestion("fresh", "exam-topic"),
				makeQuestion("oq", "other-topic"),
			],
			attempts: history, minutes: 10, now, date: "2026-01-01",
		});
		assert.equal(plan[0]?.topicId, "exam-topic");
		assert.equal(plan[0]?.questionId, "fresh");
		assert.match(plan[0]?.reason ?? "", /同一知识点/);
		assert.match(plan[0]?.reason ?? "", /考试冲刺/);
		assert.equal(plan[1]?.topicId, "other-topic");

		const recentCorrect = [
			makeAttempt({ at: now - 3_600_000, topicId: "exam-topic", questionId: "eq", correct: true }),
		];
		const blockedExam = assessLearning(makeTopic({ id: "exam-topic", courseId: "exam" }), recentCorrect);
		const blockedPlan = planLearning({
			courses, topics: [otherTopic, blockedExam],
			questions: [makeQuestion("eq", "exam-topic"), makeQuestion("oq", "other-topic")],
			attempts: recentCorrect, minutes: 5, now, date: "2026-01-01",
		});
		assert.equal(blockedPlan[0]?.topicId, "other-topic");
		assert.equal(blockedPlan.some((task) => task.topicId === "exam-topic"), false);
	});

	it("新题缺失时给出可行下一步而不谎称变式", () => {
		const courses = [makeCourse("course-a")];
		const history = [makeAttempt({ at: DAY, questionId: "q1", correct: true })];
		const topic = assessLearning(makeTopic(), history);
		const plan = planLearning({
			courses, topics: [topic], questions: [], attempts: history,
			minutes: 5, now: DAY + 3_600_000, date: "2026-01-01",
		});
		assert.equal(plan[0]?.questionId, undefined);
		assert.equal(plan[0]?.kind, "check");
		assert.doesNotMatch(plan[0]?.reason ?? "", /变式/);
		assert.match(plan[0]?.reason ?? "", /新题/);
		assert.match(plan[0]?.reason ?? "", /补充|生成/);
	});

	it("学习步骤到期不覆盖错题订正、独立变式与引导检查，但保留真实复习", () => {
		const courses = [makeCourse("course-a", { minutes: 120 })];
		const now = 10 * DAY;
		const topics = [
			makeTopic({ id: "repair", title: "订正", stage: "guided", dueAt: now - 60_000, activeErrors: 1 }),
			makeTopic({ id: "transfer-repair", title: "迁移错题", stage: "transfer", dueAt: now - 60_000, activeErrors: 1 }),
			makeTopic({ id: "variant", title: "变式", stage: "independent", dueAt: now - 60_000 }),
			makeTopic({ id: "variant-missing", title: "缺题变式", stage: "independent", dueAt: now - 60_000 }),
			makeTopic({ id: "variant-recent", title: "当日重做", stage: "independent", dueAt: now - 60_000 }),
			makeTopic({ id: "check", title: "检查", stage: "guided", dueAt: now - 60_000 }),
			makeTopic({ id: "review-transfer", title: "到期迁移复习", stage: "transfer", dueAt: now - 60_000 }),
			makeTopic({ id: "review-mastered", title: "到期掌握复习", stage: "mastered", dueAt: now - 60_000 }),
		];
		const questions = [
			makeQuestion("wrong", "repair"), makeQuestion("fresh", "repair"),
			makeQuestion("transfer-wrong", "transfer-repair"),
			makeQuestion("q-base", "variant"), makeQuestion("q-next", "variant"),
			makeQuestion("q-recent", "variant-recent"),
			makeQuestion("check-1", "check"), makeQuestion("check-2", "check"),
			makeQuestion("review-1", "review-transfer"),
			makeQuestion("review-2", "review-mastered"),
		];
		const attempts = [
			makeAttempt({ at: now - 600_000, topicId: "repair", questionId: "wrong", correct: false, assistance: "none" }),
			makeAttempt({ at: now - 600_000, topicId: "transfer-repair", questionId: "transfer-wrong", correct: false, assistance: "none" }),
			makeAttempt({ at: now - 3 * DAY, topicId: "variant", questionId: "q-base", correct: true, assistance: "none" }),
			makeAttempt({ at: now - 3_600_000, topicId: "variant-recent", questionId: "q-recent", correct: true, assistance: "none" }),
			makeAttempt({ at: now - 2 * DAY, topicId: "check", questionId: "check-1", correct: true, assistance: "hint" }),
		];
		const plan = planLearning({ courses, topics, questions, attempts, minutes: 120, now, date: "2026-01-01" });
		const task = (topicId: string) => plan.find((item) => item.topicId === topicId);

		assert.equal(task("repair")?.kind, "repair");
		assert.equal(task("repair")?.questionId, "fresh");
		assert.equal(task("transfer-repair")?.kind, "repair");
		assert.equal(task("transfer-repair")?.questionId, "transfer-wrong");
		assert.equal(task("variant")?.kind, "variant");
		assert.equal(task("variant")?.questionId, "q-next");
		assert.equal(task("variant-missing")?.kind, "check");
		assert.doesNotMatch(task("variant-missing")?.reason ?? "", /变式/);
		assert.match(task("variant-missing")?.reason ?? "", /暂无现成题目|新题/);
		assert.equal(task("variant-recent")?.kind, "check");
		assert.match(task("variant-recent")?.reason ?? "", /同一道题/);
		assert.match(task("variant-recent")?.reason ?? "", /24 小时/);
		assert.equal(task("check")?.kind, "check");
		assert.notEqual(task("check")?.kind, "review");
		assert.equal(task("review-transfer")?.kind, "review");
		assert.equal(task("review-mastered")?.kind, "review");
		assert.equal(task("review-transfer")?.questionId, "review-1");
	});

	it("按独立证据判定变式差异：提示旧题可作合法变式并按策略给时长", () => {
		const now = 10 * DAY;
		const history = [
			makeAttempt({ at: now - 3 * DAY, questionId: "q1", correct: true, assistance: "hint" }),
			makeAttempt({ at: now - 60_000, questionId: "q0", correct: true, assistance: "none" }),
		];
		const topic = assessLearning(makeTopic(), history);
		assert.equal(topic.stage, "independent");
		const input = {
			courses: [makeCourse("course-a")],
			topics: [topic],
			questions: [makeQuestion("q0", topic.id), makeQuestion("q1", topic.id)],
			attempts: history,
			minutes: 60,
			now,
			date: "2026-01-01",
		};
		const policy = { taskMinutes: { variant: 30 } } as const;
		const plan = planLearning(input, policy);
		assert.equal(plan[0]?.kind, "variant");
		assert.equal(plan[0]?.questionId, "q1");
		assert.equal(plan[0]?.minutes, 30);
		assert.match(plan[0]?.reason ?? "", /变式/);
		assert.doesNotMatch(plan[0]?.reason ?? "", /同一道题/);

		const tight = planLearning({ ...input, minutes: 20 }, policy);
		assert.equal(tight[0]?.kind, "variant");
		assert.equal(tight[0]?.questionId, "q1");
		assert.equal(tight[0]?.minutes, 20);
	});

	it("已独立同一题而其他题近期重做时，不误称只有一题也不谎称变式", () => {
		const now = 10 * DAY;
		const history = [
			makeAttempt({ at: now - 3 * DAY, questionId: "q0", correct: true, assistance: "none" }),
			makeAttempt({ at: now - 3_600_000, questionId: "q1", correct: true, assistance: "repeat" }),
		];
		const topic = assessLearning(makeTopic(), history);
		assert.equal(topic.stage, "independent");
		const plan = planLearning({
			courses: [makeCourse("course-a")],
			topics: [topic],
			questions: [makeQuestion("q0", topic.id), makeQuestion("q1", topic.id)],
			attempts: history,
			minutes: 10,
			now,
			date: "2026-01-01",
		});
		assert.equal(plan[0]?.kind, "check");
		assert.equal(plan[0]?.questionId, "q0");
		assert.match(plan[0]?.reason ?? "", /同一道题/);
		assert.match(plan[0]?.reason ?? "", /其他题目/);
		assert.match(plan[0]?.reason ?? "", /24 小时/);
		assert.doesNotMatch(plan[0]?.reason ?? "", /只有同一道题|补充新题|变式/);
	});
});

describe("learningGuidance", () => {
	it("不会把代数符号、编号片段和通用评语当作知识点", () => {
		const topics = [makeTopic({ id: "topic-a1", courseId: "course-a", title: "概率论的基本概念", reason: "已独立答对" })];
		for (const query of ["求 a 的值", "1", "已独立答对"]) {
			assert.doesNotMatch(learningGuidance(topics, query), /概率论/);
		}
		for (const query of ["topic-a1", "course-a", "概率论", "复习概率论的基本概念"]) {
			assert.match(learningGuidance(topics, query), /下一步/);
			assert.doesNotMatch(learningGuidance(topics, query), /没有找到/);
		}
	});

	it("returns relevant evidence and next steps without allowing unverified mastery claims", () => {
		const topics = [
			makeTopic({
				id: "math",
				title: "一元二次方程",
				stage: "independent",
				attempts: 3,
				independentCorrect: 1,
				reason: "已独立答对，下一步用不同题目或变式验证迁移",
			}),
			makeTopic({
				id: "physics",
				title: "牛顿定律",
				stage: "mastered",
				attempts: 6,
				independentCorrect: 4,
				reason: "已独立答对并通过变式与至少7天后的独立延迟复习，稳定掌握",
			}),
		];
		const guidance = learningGuidance(topics, "一元二次方程");
		assert.match(guidance, /一元二次方程/);
		assert.match(guidance, /独立答对/);
		assert.match(guidance, /变式/);
		assert.match(guidance, /不得宣称未经验证的掌握/);
		assert.ok(guidance.split("\n").length <= 5);
		assert.doesNotMatch(guidance, /牛顿定律/);

		const missing = learningGuidance(topics, "化学平衡");
		assert.match(missing, /没有找到/);
		assert.match(missing, /不得宣称未经验证的掌握/);
	});
});
