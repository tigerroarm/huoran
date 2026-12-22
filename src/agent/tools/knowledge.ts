import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { serverExecute } from "../tool-execute.ts";

export interface KnowledgeHitLike {
	id: string;
	title: string;
	statement: string;
	score: number;
	kind: string;
	evidence?: "proposition" | "source-text" | "source-name";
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
			"- 查到原文片段再复述学生材料；命题是整理的内容，不是原文。仅匹配文件名或路径不能作为原文证据。\n" +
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
					id: hit.id,
					title: hit.title,
					statement: hit.statement.slice(0, 500),
					kind: hit.kind,
					evidence: hit.evidence,
					detail: hit.detail,
				})),
				note: results.length === 0
					? "资料库没有直接相关的材料。说明这是通用讲解；如果学生问具体原文，请他把那一段贴上来。"
					: "区分 source-text（命中正文）、proposition（整理的命题）和 source-name（仅文件名或路径命中，不能作为原文证据）。有同名材料时使用来源 ID 区分，不要编造页码。",
			};
		}),
	};
}
