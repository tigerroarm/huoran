/**
 * 资料检索：先在知识图谱里找，再退回资料文件名。
 *
 * 这里刻意不引入向量库。学生导入的课件、笔记和真题已经被 LearnHarness
 * 抽成一句句“可判断的命题”，导入时另存一份正文。中文查询用二元组
 * 给命题和原文打分；真的找不到时，模型应该明说“资料里没有”，而不是编。
 */

import type { GraphNode, NotesSource } from "../core/contracts.ts";
import { noteSnippet, readNoteText } from "./huoran-note-text.ts";
import { stores } from "./stores.ts";

export interface KnowledgeHit {
	id: string;
	title: string;
	statement: string;
	score: number;
	kind: "命题" | "资料";
	evidence: "proposition" | "source-text" | "source-name";
	detail?: string;
}

function tokens(query: string): string[] {
	const lower = query.toLowerCase();
	const out = new Set<string>();
	for (const word of lower.match(/[a-z0-9][a-z0-9+#.-]{1,}/g) ?? []) out.add(word);
	for (const run of lower.match(/[\u3400-\u9fff]+/g) ?? []) {
		if (run.length <= 2) out.add(run);
		else for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
	}
	return [...out].slice(0, 24);
}

function scoreText(text: string, parts: string[]): number {
	const haystack = text.toLowerCase();
	let score = 0;
	for (const part of parts) {
		const at = haystack.indexOf(part);
		if (at === -1) continue;
		score += 1 + 0.2 * Math.min(4, haystack.split(part).length - 1);
	}
	return score;
}

export function searchKnowledge(query: string, limit = 6): KnowledgeHit[] {
	const q = query.trim();
	if (q.length < 1) return [];
	const parts = tokens(q);
	if (parts.length === 0) return [];

	const nodes = stores.graphStore.readNodes();
	const sources = stores.graphStore.readSources();
	const hits: KnowledgeHit[] = [];

	for (const node of nodes) {
		const title = node.name || node.statement.slice(0, 40);
		const score = scoreText(`${node.name}\n${node.statement}\n${node.aliases.join("\n")}`, parts);
		if (score <= 0) continue;
		hits.push({
			id: node.id,
			title,
			statement: node.statement,
			score: score + Math.min(1.5, node.provenance.length * 0.3),
			kind: "命题",
			evidence: "proposition",
			detail: node.provenance.length > 0 ? `在 ${node.provenance.length} 次学习里出现过` : undefined,
		});
	}

	for (const source of sources) {
		const name = source.filePath.split(/[\\/]/).pop() ?? source.filePath;
		const body = readNoteText(source.id);
		const bodyScore = body ? scoreText(body, parts) : 0;
		const score = Math.max(scoreText(source.filePath, parts), bodyScore);
		if (score <= 0) continue;
		hits.push({
			id: source.id,
			title: name,
			statement: body && bodyScore > 0
				? noteSnippet(body, q, 180, parts) : name,
			score,
			kind: "资料",
			evidence: bodyScore > 0 ? "source-text" : "source-name",
			detail: bodyScore > 0 ? "你导入的资料原文" : "仅资料文件名或路径匹配，不能作为原文证据",
		});
	}

	return hits
		.sort((a, b) => b.score - a.score)
		.filter((hit, index, all) => all.findIndex((item) => item.id === hit.id) === index)
		.slice(0, Math.max(1, Math.min(limit, 12)));
}

/** 给模型读的压缩上下文。 */
export function knowledgePrompt(query: string): string {
	const hits = searchKnowledge(query, 5);
	if (hits.length === 0) {
		return "资料库检索：没有找到直接相关的材料。回答时要说明这是通用讲解；如果学生问了具体页码或原文，先请他把那一段贴上来。";
	}
	return [
		"资料库检索结果（命题并非原文；仅 source-text 是实际命中的正文片段；source-name 不能作为原文证据，不要编页码）：",
		...hits.map((hit, index) => `${index + 1}. [${hit.kind}/${hit.evidence}/${hit.id}] ${hit.title}：${hit.statement.slice(0, 260)}`),
	].join("\n");
}

export type KnowledgeNode = GraphNode;
export type KnowledgeSource = NotesSource;
