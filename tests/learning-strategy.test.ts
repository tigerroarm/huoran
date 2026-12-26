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
		const questions = topics.map((topic) => makeQuestion(`q-${topic.id}`, topic.id));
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
