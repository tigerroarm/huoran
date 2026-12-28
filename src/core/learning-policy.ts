/**
 * 学习策略的严格解析契约。
 *
 * 策略只允许调整计划时长、任务数量、考试冲刺窗口和允许开始新课的前置阶段；
 * 任何额外字段（例如试图改写掌握证据或 7 天延迟复习规则）都会被拒绝。
 */
import { z } from "zod";
import type { LearningPolicy } from "./learning-strategy.ts";

const taskMinute = z.number().int().min(1).max(120);

const taskMinutesSchema = z.strictObject({
	review: taskMinute.optional(),
	repair: taskMinute.optional(),
	learn: taskMinute.optional(),
	variant: taskMinute.optional(),
	check: taskMinute.optional(),
});

// "new" 不是可接受的前置达标阶段；重复值不能绕过显式优先级约束。
const prerequisiteStage = z.enum(["exploring", "guided", "independent", "transfer", "mastered"]);

const prerequisiteStagesSchema = z
	.array(prerequisiteStage)
	.min(1)
	.refine((stages) => new Set(stages).size === stages.length, {
		message: "prerequisiteStages 不能包含重复阶段",
	});

const learningPolicySchema = z.strictObject({
	taskMinutes: taskMinutesSchema.optional(),
	maxTasks: z.number().int().min(1).max(100).optional(),
	examSprintDays: z.number().int().min(0).max(180).optional(),
	prerequisiteStages: prerequisiteStagesSchema.optional(),
});

/** 校验并返回有界策略；未提供的字段保持未设置，由 planLearning 使用默认值。 */
export function parseLearningPolicy(value: unknown): LearningPolicy {
	const parsed = learningPolicySchema.parse(value);
	return {
		...(parsed.taskMinutes !== undefined && { taskMinutes: { ...parsed.taskMinutes } }),
		...(parsed.maxTasks !== undefined && { maxTasks: parsed.maxTasks }),
		...(parsed.examSprintDays !== undefined && { examSprintDays: parsed.examSprintDays }),
		...(parsed.prerequisiteStages !== undefined && {
			prerequisiteStages: [...parsed.prerequisiteStages],
		}),
	};
}
