import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { LearnerMemoryEntry, LearnerMemoryKind } from "../../core/learner-memory.ts";
import { LEARNER_MEMORY_KINDS } from "../../core/learner-memory.ts";
import { serverExecute } from "../tool-execute.ts";

const schema = Type.Object({
	kind: Type.Union(LEARNER_MEMORY_KINDS.map((kind) => Type.Literal(kind))),
	conceptId: Type.Optional(Type.String({
		maxLength: 160,
		description: "已有学习记忆里同一知识点的概念标识（conceptId），原样复用（即使换了标题也复用）；新概念可留空或给稳定短标识。",
	})),
	title: Type.String({ minLength: 1, description: "一句短标题，例如“复合函数求导容易漏内层”。" }),
	detail: Type.String({ minLength: 1, description: "具体、可执行的事实。写清在什么题里、怎么错、下次怎么提醒。" }),
	confidence: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
	tags: Type.Optional(Type.Array(Type.String())),
});

export type RememberLearner = (input: {
	kind: LearnerMemoryKind;
	conceptId?: string;
	title: string;
	detail: string;
	confidence?: number;
	tags?: string[];
}) => LearnerMemoryEntry;

export function rememberLearnerTool(remember: RememberLearner): AgentTool<typeof schema> {
	return {
		name: "remember_learner",
		label: "remember_learner",
		description:
			"把一条稳定的学习事实写进学生的长期学习记忆。只在已经明确观察到时调用：目标、讲法偏好、已经掌握的内容、反复卡住的点、纠正过的误解。\n\n" +
			"不要记录一次性的情绪、猜测、聊天摘要或题目原文；不要把“学生这次答对”或模型自己的推断写成“已掌握”。学习记忆里已经有同一知识点的 conceptId 时必须复用，即使这次标题换了也不要新建重复条目；没有 conceptId 时沿用原条目的精确标题，不要新建近义重复条目或跨课程猜合并。\n" +
			"模型调用写入的来源是“模型观察”，不算学习者确认或已验证掌握。title 写短，detail 写清证据和下次如何调整讲法。已经记过同一条时更新 detail 即可。",
		parameters: schema,
		execute: serverExecute("remember_learner", schema, (input) => {
			const entry = remember({
				kind: input.kind,
				conceptId: input.conceptId?.trim(),
				title: input.title.trim().slice(0, 80),
				detail: input.detail.trim().slice(0, 1200),
				confidence: input.confidence,
				tags: input.tags,
			});
			return {
				ok: true,
				id: entry.id,
				...(entry.conceptId ? { conceptId: entry.conceptId } : {}),
				message: `已记住：${entry.title}`,
			};
		}),
	};
}
