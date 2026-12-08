import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";

export interface KnowledgeHitLike {
	id: string;
	title: string;
	statement: string;
	score: number;
	kind: string;
	detail?: string;
}

export type SearchKnowledge = (query: string) => KnowledgeHitLike[];

export const SEARCH_KNOWLEDGE_TOOL = "search_knowledge";

const schema = Type.Object({
	query: Type.String({ description: "要查的概念、题型或资料名；用学生原话里的关键词。" }),
});

export function searchKnowledgeTool(search: SearchKnowledge): AgentTool<typeof schema> {
	return {
		name: SEARCH_KNOWLEDGE_TOOL,
		label: SEARCH_KNOWLEDGE_TOOL,
		description:
			"在学生导入的知识库和资料里检索。回答“我课件里怎么说的”“上次那份笔记”“这道真题考过什么”之前，先查这里。\n\n" +
			"- 查到就用：优先复述学生自己的材料，再补充通用讲解。\n" +
			"- 没查到就直说“资料里没有”，不要编页码、编原文。\n" +
			"- 一次只查一个主题；查不到换个关键词再试一次，不要连续查五次。",
		parameters: schema,
		execute: serverExecute(SEARCH_KNOWLEDGE_TOOL, schema, (input) => {
			const query = (input as { query: string }).query;
			const results = search(query);
			return {
				query,
				count: results.length,
				results: results.map((hit) => ({
					title: hit.title,
					statement: hit.statement.slice(0, 500),
					kind: hit.kind,
					detail: hit.detail,
				})),
				note: results.length === 0
					? "资料库没有直接相关的材料。说明这是通用讲解；如果学生问具体原文，请他把那一段贴上来。"
					: "优先引用这些内容，不要编造页码。",
			};
		}),
	};
}
