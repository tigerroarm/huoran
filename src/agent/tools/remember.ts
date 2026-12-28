import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { LearnerMemoryEntry, LearnerMemoryKind } from "../../core/learner-memory.ts";
import { LEARNER_MEMORY_KINDS } from "../../core/learner-memory.ts";
import { invalidInputResult, toToolResult } from "../tool-execute.ts";
import type { PlanMemoryTurnState } from "./study-plan.ts";

/**
 * 显式记忆作用范围（没有默认值，旧式省略 scope 的调用必须被拒绝）。
 * - durable：稳定、跨会话可复用的长期事实。
 * - ephemeral：只属于当前轮/当天的临时预算、相对日期、计划查询结果或当前档案状态；永不落盘。
 * - learner_explicit：学生本轮明确要求“记住/记下来”的内容；计划相关轮次也可写入。
 */
export const REMEMBER_LEARNER_SCOPES = ["durable", "ephemeral", "learner_explicit"] as const;
export type RememberLearnerScope = (typeof REMEMBER_LEARNER_SCOPES)[number];

/** 计划相关本轮默认保护的长期记忆类型：临时预算/相对日期/计划结果不能写成这些。 */
export const PLAN_TURN_PROTECTED_MEMORY_KINDS: readonly LearnerMemoryKind[] = ["goal", "episode", "preference"];

export type RememberLearnerRejectionReason = "ephemeral_scope" | "plan_turn_protected_memory" | "evidence_conflict";

export interface RememberLearnerRejection {
	saved: false;
	reason: RememberLearnerRejectionReason;
	message: string;
}

export interface RememberLearnerInput {
	kind: LearnerMemoryKind;
	scope: RememberLearnerScope;
	conceptId?: string;
	title: string;
	detail: string;
	confidence?: number;
	tags?: string[];
}

export type RememberLearnerResult = LearnerMemoryEntry | RememberLearnerRejection;

export type RememberLearner = (input: RememberLearnerInput) => RememberLearnerResult;

const schema = Type.Object({
	kind: Type.Union(LEARNER_MEMORY_KINDS.map((kind) => Type.Literal(kind))),
	scope: Type.Union(REMEMBER_LEARNER_SCOPES.map((scope) => Type.Literal(scope)), {
		description:
			"REQUIRED（没有默认值，省略会被拒绝）：durable=稳定长期事实；ephemeral=只用于当轮/当天的临时预算、相对日期、计划查询结果或当前档案状态（不会保存，返回未保存）；learner_explicit=学生本轮明确要求记住的内容。",
	}),
	conceptId: Type.Optional(Type.String({
		maxLength: 160,
		description: "已有学习记忆里同一知识点的概念标识（conceptId），原样复用（即使换了标题也复用）；新概念可留空或给稳定短标识。",
	})),
	title: Type.String({ minLength: 1, description: "一句短标题，例如“复合函数求导容易漏内层”。" }),
	detail: Type.String({ minLength: 1, description: "具体、可执行的事实。写清在什么题里、怎么错、下次怎么提醒。" }),
	confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
	tags: Type.Optional(Type.Array(Type.String())),
});

export function isRememberLearnerScope(value: unknown): value is RememberLearnerScope {
	return typeof value === "string" && (REMEMBER_LEARNER_SCOPES as readonly string[]).includes(value);
}

function isRememberLearnerRejection(value: RememberLearnerResult): value is RememberLearnerRejection {
	return typeof value === "object" && value !== null && "saved" in value && value.saved === false;
}

const EPHEMERAL_NOT_SAVED_MESSAGE =
	"未保存：scope=ephemeral 的临时预算（例如今天只有十五分钟）、相对考试日期（例如下周三）、计划查询结果或课程/学习档案当前状态只用于当轮或当天，不写入长期学习记忆。不要声称已经记住或已经保存。";

const PLAN_TURN_NOT_SAVED_MESSAGE =
	"未保存：本轮已经调用 study_plan，计划查询得到的临时预算、相对日期、课程尚未设置考试日期等当前档案状态，默认不写成长目标、学习经历或讲法偏好。只有学生明确要求记住时才可用 scope=learner_explicit；否则请如实说未保存，不要声称已经记住或已经保存。";

/** 计划相关本轮与显式 scope 的统一边界判断；不解析自然语言，不接触存储。 */
export function guardRememberLearnerInput(
	input: { kind: LearnerMemoryKind; scope?: unknown },
	turnState?: PlanMemoryTurnState,
): RememberLearnerRejection | undefined {
	if (input.scope === "ephemeral") {
		return { saved: false, reason: "ephemeral_scope", message: EPHEMERAL_NOT_SAVED_MESSAGE };
	}
	if (
		turnState?.planQueried &&
		input.scope !== "learner_explicit" &&
		PLAN_TURN_PROTECTED_MEMORY_KINDS.includes(input.kind)
	) {
		return { saved: false, reason: "plan_turn_protected_memory", message: PLAN_TURN_NOT_SAVED_MESSAGE };
	}
	return undefined;
}

/** 给聊天存储端口套上当轮计划边界：拒绝时不触碰存储，返回真实未保存结果。 */
export function createGuardedRememberLearner(
	remember: RememberLearner,
	turnState: PlanMemoryTurnState,
): RememberLearner {
	return (input) => {
		const rejection = guardRememberLearnerInput(input, turnState);
		if (rejection) return rejection;
		return remember(input);
	};
}

export function rememberLearnerTool(remember: RememberLearner): AgentTool<typeof schema> {
	return {
		name: "remember_learner",
		label: "remember_learner",
		description:
			"把一条学习事实写入学生的长期学习记忆。调用前必须显式给出 scope；没有默认值，旧式省略 scope 会被拒绝：\n" +
			"- scope=durable：稳定、跨会话可复用的长期事实，例如明确长期目标、讲法偏好、反复卡住的知识点、已纠正的误解、值得下次接着讲的学习经历。\n" +
			"- scope=learner_explicit：学生本轮明确要求“记住/记下来”的内容；即使本轮查过 study_plan，也可写长期目标、经历或偏好。不能把普通计划结果说成学生明确要求记住。\n" +
			"- scope=ephemeral：只属于当前轮/当天的临时信息，例如“今天只有15分钟”、相对考试日期（“下周三”“还有三天”）、计划查询结果、课程尚未设置考试日期等当前档案状态。工具不会保存，会返回真实未保存说明；不要把这些当长期事实，也不要声称已记住或已保存。\n\n" +
			"计划相关本轮（已调用 study_plan）中，scope=durable 写 goal/episode/preference 默认拒绝并返回未保存，防止把临时预算、相对日期、计划查询或当前档案状态写成长期目标、经历或偏好。计划场景先调用只读 study_plan，再简洁给出可点击的下一步；不要为了“记住计划”而调用本工具。普通长期学习经历、稳定偏好、明确长期目标、知识错误（misconception/weakness）和课程外问答仍按 scope=durable 记录，计划语境中的知识错误也可记录。\n\n" +
			"只在已经明确观察到时调用：目标、讲法偏好、已经掌握的内容、反复卡住的点、纠正过的误解。\n\n" +
			"不要记录一次性的情绪、猜测、聊天摘要或题目原文；不要把“学生这次答对”或模型自己的推断写成“已掌握”。学习记忆里已经有同一知识点的 conceptId 时必须复用，即使这次标题换了也不要新建重复条目；没有 conceptId 时沿用原条目的精确标题，不要新建近义重复条目或跨课程猜合并。\n" +
			"模型调用写入的来源是“模型观察”，不算学习者确认或已验证掌握。title 写短，detail 写清证据和下次如何调整讲法。已经记过同一条时更新 detail 即可。",
		parameters: schema,
		execute: async (_toolCallId, input) => {
			if (!isRememberLearnerScope(input.scope)) {
				return invalidInputResult("remember_learner", [
					"scope 必须显式提供，且只能是 durable、ephemeral 或 learner_explicit（没有默认值）。",
				]);
			}
			const rejection = guardRememberLearnerInput(input);
			if (rejection) {
				return toToolResult({
					ok: false,
					saved: false,
					scope: input.scope,
					reason: rejection.reason,
					message: rejection.message,
				});
			}
			if (!input.title.trim() || !input.detail.trim()) {
				return invalidInputResult("remember_learner", ["标题和具体记录都不能为空。"]);
			}
			const result = remember({
				kind: input.kind,
				scope: input.scope,
				conceptId: input.conceptId?.trim(),
				title: input.title.trim().slice(0, 80),
				detail: input.detail.trim().slice(0, 1200),
				confidence: input.confidence,
				tags: input.tags,
			});
			if (isRememberLearnerRejection(result)) {
				return toToolResult({
					ok: false,
					saved: false,
					scope: input.scope,
					reason: result.reason,
					message: result.message,
				});
			}
			return toToolResult({
				ok: true,
				saved: true,
				id: result.id,
				...(result.conceptId ? { conceptId: result.conceptId } : {}),
				message: `已记住：${result.title}`,
			});
		},
	};
}
