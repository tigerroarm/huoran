import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ZodError } from "zod";
import { parseLearningPolicy } from "../src/core/learning-policy.ts";

function assertRejects(value: unknown, pattern?: RegExp): void {
	assert.throws(
		() => parseLearningPolicy(value),
		(error: unknown) => {
			assert.ok(error instanceof ZodError, "策略必须由 zod 严格校验");
			if (pattern) assert.match(error.message, pattern);
			return true;
		},
	);
}

describe("parseLearningPolicy", () => {
	it("接受空策略与全部有界字段，并保留部分覆盖", () => {
		assert.deepEqual(parseLearningPolicy({}), {});
		assert.deepEqual(parseLearningPolicy({ taskMinutes: { review: 1 } }), {
			taskMinutes: { review: 1 },
		});
		assert.deepEqual(parseLearningPolicy({ maxTasks: 1 }), { maxTasks: 1 });
		assert.deepEqual(parseLearningPolicy({ examSprintDays: 0 }), { examSprintDays: 0 });
		assert.deepEqual(parseLearningPolicy({ prerequisiteStages: ["independent"] }), {
			prerequisiteStages: ["independent"],
		});

		assert.deepEqual(
			parseLearningPolicy({
				taskMinutes: { review: 120, repair: 1, learn: 15, variant: 30, check: 5 },
				maxTasks: 100,
				examSprintDays: 180,
				prerequisiteStages: ["exploring", "guided", "independent", "transfer", "mastered"],
			}),
			{
				taskMinutes: { review: 120, repair: 1, learn: 15, variant: 30, check: 5 },
				maxTasks: 100,
				examSprintDays: 180,
				prerequisiteStages: ["exploring", "guided", "independent", "transfer", "mastered"],
			},
		);
	});

	it("拒绝 taskMinutes 越界、非整数、非数字与未声明任务键", () => {
		for (const minutes of [0, -1, 121, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
			assertRejects({ taskMinutes: { learn: minutes } });
		}
		assertRejects({ taskMinutes: { review: "10" } });
		assertRejects({ taskMinutes: { unknown: 10 } });
		assertRejects({ taskMinutes: null });
		assertRejects({ taskMinutes: 5 });
		assertRejects({ taskMinutes: [] });
	});

	it("拒绝 maxTasks 与 examSprintDays 越界或非整数", () => {
		for (const maxTasks of [0, -1, 101, 2.5, "10"]) {
			assertRejects({ maxTasks });
		}
		for (const examSprintDays of [-1, 181, 3.5, "7"]) {
			assertRejects({ examSprintDays });
		}
	});

	it("拒绝空、重复、未知或包含 new 的前置阶段", () => {
		assertRejects({ prerequisiteStages: [] });
		assertRejects({ prerequisiteStages: ["new"] });
		assertRejects({ prerequisiteStages: ["independent", "new"] });
		assertRejects({ prerequisiteStages: ["independent", "independent"] }, /重复/);
		assertRejects({ prerequisiteStages: ["mastered", "unknown"] });
		assertRejects({ prerequisiteStages: "independent" });
		assertRejects({ prerequisiteStages: [1] });
	});

	it("拒绝未声明字段，不能覆盖证据规则或七天延迟复习", () => {
		assertRejects({ delayedReviewDays: 1 }, /Unrecognized key|unrecognized/i);
		assertRejects({ learningDelayDays: 7 });
		assertRejects({ evidence: "relaxed" });
		assertRejects({ mastery: true });
		assertRejects({ delayedReviewDays: 7, maxTasks: 5 });
		assertRejects({ taskMinutes: { review: 5, extra: 5 } });
		assertRejects(null);
		assertRejects([]);
		assertRejects("{}");
		assertRejects(7);
	});

	it("返回独立副本，不保留输入引用且不改变合法输入", () => {
		const input = {
			taskMinutes: { review: 12 },
			maxTasks: 3,
			examSprintDays: 10,
			prerequisiteStages: ["independent", "transfer"],
		};
		const snapshot = JSON.stringify(input);
		const parsed = parseLearningPolicy(input);
		assert.deepEqual(parsed, input);
		assert.equal(JSON.stringify(input), snapshot);
		assert.notEqual(parsed.taskMinutes, input.taskMinutes);
		assert.notEqual(parsed.prerequisiteStages, input.prerequisiteStages);
	});
});
