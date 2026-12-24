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
	sourceId?: string;
	filePath?: string;
	headingPath?: string[];
	page?: number;
	lineStart?: number;
	lineEnd?: number;
	citation?: string;
	excerpt?: string;
	wikiSlug?: string;
	matchedTerms?: string[];
}

export type SearchKnowledge = (query: string) => KnowledgeHitLike[];

export const SEARCH_KNOWLEDGE_TOOL = "search_knowledge";

const schema = Type.Object({
	query: Type.String({ description: "要查的概念、公式、题型或资料名；直接用学生原话里的关键词即可（支持中文口语和公式名，如「割线斜率怎么逼近切线」「Transformer为什么除以根号dk」）。" }),
});

export function searchKnowledgeTool(search: SearchKnowledge): AgentTool<typeof schema> {
	return {
		name: SEARCH_KNOWLEDGE_TOOL,
		label: SEARCH_KNOWLEDGE_TOOL,
		description:
			"在学生导入的知识库（标题感知分块 + BM25 + LLM Wiki 概念页）和知识图谱命题里检索。回答“我课件里怎么说的”“上次那份笔记”“这道真题考过什么”或任何对应学科概念之前，先查这里。\n\n" +
			"- 查到就用：优先复述学生自己的材料，并尽量引用返回里的真实 `citation`（文件名、小节名、行号；仅当返回含 `page` 字段时才提页码）。\n" +
			"- 没查到就直说“资料里没有”，不要编页码、编原文。\n" +
			"- 一次只查一个主题；查不到换个关键词再试一次，不要连续查五次。",
		parameters: schema,
		execute: serverExecute(SEARCH_KNOWLEDGE_TOOL, schema, (input) => {
			const query = (input as { query: string }).query;
			const results = search(query);
			const relatedConcepts = results
				.filter((hit) => hit.kind === "维基" && hit.wikiSlug)
				.map((hit) => ({ title: hit.title, slug: hit.wikiSlug!, citation: hit.citation }));

			return {
				query,
				count: results.length,
				results: results.map((hit) => ({
					title: hit.title,
					kind: hit.kind,
					score: hit.score,
					...(hit.citation ? { citation: hit.citation } : {}),
					...(hit.headingPath && hit.headingPath.length > 0 ? { headingPath: hit.headingPath } : {}),
					...(typeof hit.page === "number" ? { page: hit.page } : {}),
					...(hit.excerpt ? { excerpt: hit.excerpt.slice(0, 500) } : {}),
					statement: (hit.excerpt ?? hit.statement).slice(0, 500),
					...(hit.wikiSlug ? { wikiSlug: hit.wikiSlug } : {}),
					...(hit.matchedTerms && hit.matchedTerms.length > 0 ? { matchedTerms: hit.matchedTerms } : {}),
					detail: hit.detail,
				})),
				...(relatedConcepts.length > 0 ? { relatedConcepts } : {}),
				note: results.length === 0
					? "资料库没有直接相关的材料。说明这是通用讲解；如果学生问具体原文，请他把那一段贴上来。"
					: "优先引用这些原文摘录和真实 `citation`（文件名/小节名/行号）；仅当字段里有 `page` 时才引用页码，绝不编造。",
			};
		}),
	};
}
