import { Type } from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { knowledgeEvidence } from "../../core/knowledge-evidence.ts";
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
	matchLine?: number;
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
			"- 只有 evidence=source-text 表示正文命中，可复述学生自己的材料，并引用返回中的真实 `citation`（文件名、小节名、行号；仅当返回含 `page` 字段时才提页码）。\n" +
			"- source-metadata 仅是文件名或章节等检索线索；derived 是维基汇总或图谱命题，不能当作原文。用 sourceId / id 区分同名资料。\n" +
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
				results: results.map((hit) => {
					const evidence = knowledgeEvidence(hit);
					const metadataOnly = evidence === "source-metadata";
					return {
						id: hit.id,
						...(hit.sourceId ? { sourceId: hit.sourceId } : {}),
						evidence,
						title: hit.title,
						kind: hit.kind,
						score: hit.score,
						...(!metadataOnly && hit.citation ? { citation: hit.citation } : {}),
						...(hit.headingPath && hit.headingPath.length > 0 ? { headingPath: hit.headingPath } : {}),
						...(!metadataOnly && typeof hit.page === "number" ? { page: hit.page } : {}),
						...(!metadataOnly && hit.excerpt ? { excerpt: hit.excerpt.slice(0, 500) } : {}),
						...(!metadataOnly ? { statement: (hit.excerpt ?? hit.statement).slice(0, 500) } : {}),
						...(hit.wikiSlug ? { wikiSlug: hit.wikiSlug } : {}),
						...(hit.matchedTerms && hit.matchedTerms.length > 0 ? { matchedTerms: hit.matchedTerms } : {}),
						detail: metadataOnly ? "只命中了资料名或章节等线索，未定位到匹配正文。" : hit.detail,
					};
				}),
				...(relatedConcepts.length > 0 ? { relatedConcepts } : {}),
				note: results.length === 0
					? "资料库没有直接相关的材料。说明这是通用讲解；如果学生问具体原文，请他把那一段贴上来。"
					: "只有 source-text 是正文命中，可引用原文摘录和真实 citation；source-metadata 和 derived 不能当作原文。没有正文命中时说明未找到原文。仅当正文命中含 page 时才引用页码，绝不编造。",
			};
		}),
	};
}
