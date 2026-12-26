/**
 * 资料检索：无向量、标题感知 BM25 + 中文二元组 + 数学符号归一化 + LLM Wiki 概念页。
 *
 * 刻意不引入向量库或原生 embedding 运行时：
 * - 学生课程资料在 5–200 篇规模内，纯 TypeScript BM25 毫秒级召回、零 API 成本、
 *   零打包负担；
 * - 对公式和教材术语（如「割线斜率」「楞次定律增反减同」「根号dk」↔ `\sqrt{d_k}`）
 *   精确词汇与短语加权比通用向量更稳；
 * - 每条命中均携带真实文件名、标题路径、行号与（仅存在分页标记时的）真实页码；
 *   找不到时明说“资料里没有”，绝不编造出处。
 */

import type { GraphNode, NotesSource } from "../core/contracts.ts";
import {
	createKbIndex,
	searchKbIndex,
	type KbDocKind,
	type KbIndex,
	type KbPropositionInput,
	type KbRawSource,
	type KbSearchResult,
	type KbStats,
	type KbWikiPageInput,
} from "../core/kb-search.ts";
import { listNoteTexts, readNoteText } from "./huoran-note-text.ts";
import { getWikiManifest, invalidateWikiCache } from "./huoran-wiki.ts";
import { stores } from "./stores.ts";

export interface KnowledgeHit extends KbSearchResult {}

export interface KnowledgeIndexStats extends KbStats {
	indexedAt: string;
	lastBuildMs: number;
}

let cachedSignature: string | null = null;
let cachedIndex: KbIndex | null = null;
let cachedStats: KnowledgeIndexStats | null = null;

function buildSignature(): string {
	const noteMetas = listNoteTexts();
	const graphSources = stores.graphStore.readSources();
	const nodes = stores.graphStore.readNodes();
	const noteSig = noteMetas.map((m) => `${m.sourceId}:${Math.round(m.mtimeMs)}:${m.size}`).join("|");
	const srcSig = graphSources.map((s) => `${s.id}:${s.filePath}`).sort().join("|");
	const nodeSig = nodes.map((n) => `${n.id}:${n.name}:${n.provenance.length}`).sort().join("|");
	return `${noteSig}#${srcSig}#${nodeSig}`;
}

export function invalidateKnowledgeIndex(): void {
	cachedSignature = null;
	cachedIndex = null;
	cachedStats = null;
	invalidateWikiCache();
}

function getIndex(): { index: KbIndex; stats: KnowledgeIndexStats } {
	const sig = buildSignature();
	if (cachedIndex && cachedStats && cachedSignature === sig) {
		return { index: cachedIndex, stats: cachedStats };
	}

	const start = performance.now();
	const graphSources = stores.graphStore.readSources();
	const sourceById = new Map(graphSources.map((s) => [s.id, s]));
	const noteMetas = listNoteTexts();

	const rawSources: KbRawSource[] = [];
	for (const meta of noteMetas) {
		const text = readNoteText(meta.sourceId);
		if (!text || !text.trim()) continue;
		const record = sourceById.get(meta.sourceId);
		rawSources.push({
			sourceId: meta.sourceId,
			filePath: record?.filePath ?? `${meta.sourceId}.md`,
			text,
			...(record?.importedAt ? { importedAt: record.importedAt } : {}),
		});
	}

	const propositions: KbPropositionInput[] = stores.graphStore.readNodes().map((node) => ({
		id: node.id,
		name: node.name || node.statement.slice(0, 40),
		statement: node.statement,
		aliases: node.aliases,
		provenanceCount: node.provenance.length,
		sourceIds: [...new Set(node.provenance.map((p) => p.chatId))],
	}));

	const wikiPages: KbWikiPageInput[] = (() => {
		try {
			return getWikiManifest().concepts.map((concept) => ({
				slug: concept.slug,
				title: concept.title,
				summary: concept.summary,
				aliases: concept.aliases,
				sourceCount: concept.sourceCount,
				backlinkCount: concept.backlinks.length,
				relatedTitles: concept.relatedConcepts,
			}));
		} catch {
			return [];
		}
	})();

	const index = createKbIndex({ sources: rawSources, propositions, wikiPages });
	const lastBuildMs = Number((performance.now() - start).toFixed(2));
	const stats: KnowledgeIndexStats = {
		...index.stats,
		indexedAt: new Date().toISOString(),
		lastBuildMs,
	};

	cachedSignature = sig;
	cachedIndex = index;
	cachedStats = stats;
	return { index, stats };
}

export function knowledgeStats(): KnowledgeIndexStats {
	return getIndex().stats;
}

export function searchKnowledge(
	query: string,
	limit = 6,
	options?: { kinds?: readonly KbDocKind[]; maxPerSource?: number },
): KnowledgeHit[] {
	const q = query.trim();
	if (q.length < 1) return [];
	const { index } = getIndex();
	return searchKbIndex(index, q, {
		limit: Math.max(1, Math.min(limit, 12)),
		kinds: options?.kinds,
		maxPerSource: options?.maxPerSource ?? 2,
	});
}

/** 给模型读的压缩上下文：带真实出处、小节路径与摘录，绝不编造页码。 */
export function knowledgePrompt(query: string): string {
	const hits = searchKnowledge(query, 5);
	if (hits.length === 0) {
		return "资料库检索：没有找到直接相关的材料。回答时要说明这是通用讲解；如果学生问了具体页码或原文，先请他把那一段贴上来。";
	}
	return [
		"资料库检索结果（优先用这些材料回答；引用时带真实文件名和小节名，不要编造未出现的页码）：",
		...hits.map((hit, index) => {
			const cite = hit.citation ? `〔${hit.citation}〕` : "";
			const excerpt = (hit.excerpt ?? hit.statement).slice(0, 260);
			return `${index + 1}. [${hit.kind}] ${hit.title}${cite}：${excerpt}`;
		}),
	].join("\n");
}

export type KnowledgeNode = GraphNode;
export type KnowledgeSource = NotesSource;
