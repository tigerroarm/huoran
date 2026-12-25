/**
 * 豁然 LLM Wiki 服务端存储（`data/huoran/wiki/`）。
 *
 * 将原始笔记（`note-text/*.txt`）与图谱命题编译为结构化、带双向链接与真实引用的
 * Markdown 维基页面（`index.md`, `sources/*.md`, `concepts/*.md`, `log.md`, `manifest.json`）。
 * 采用签名指纹懒编译 + 原子写入，读取毫秒级且不留过期文件。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { KbPropositionInput, KbRawSource } from "../core/kb-search.ts";
import {
	compileWiki,
	type WikiBacklink,
	type WikiConceptEntry,
	type WikiLintReport,
	type WikiManifest,
	type WikiSourceEntry,
} from "../core/llm-wiki.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import { listNoteTexts, readNoteText } from "./huoran-note-text.ts";
import { stores } from "./stores.ts";

const WIKI_DIR = path.join(PATHS.data, "huoran", "wiki");
const SOURCES_DIR = path.join(WIKI_DIR, "sources");
const CONCEPTS_DIR = path.join(WIKI_DIR, "concepts");
const INDEX_FILE = path.join(WIKI_DIR, "index.md");
const LOG_FILE = path.join(WIKI_DIR, "log.md");
const MANIFEST_FILE = path.join(WIKI_DIR, "manifest.json");
const SAFE_SLUG = /^[A-Za-z0-9_-]{1,80}$/;

let cachedSignature: string | null = null;
let cachedManifest: WikiManifest | null = null;

function ensureDirs(): void {
	fs.mkdirSync(SOURCES_DIR, { recursive: true });
	fs.mkdirSync(CONCEPTS_DIR, { recursive: true });
}

function computeSignature(sources: ReturnType<typeof listNoteTexts>): { sig: string; graphCount: number; nodeSig: string } {
	const graphSources = stores.graphStore.readSources();
	const nodes = stores.graphStore.readNodes();
	const noteSig = sources.map((m) => `${m.sourceId}:${Math.round(m.mtimeMs)}:${m.size}`).join("|");
	const srcMetaSig = graphSources
		.map((s) => `${s.id}:${s.filePath}:${s.importedAt}`)
		.sort()
		.join("|");
	const nodeSig = nodes
		.map((n) => `${n.id}:${n.name}:${n.provenance.length}`)
		.sort()
		.join("|");
	return {
		sig: `${noteSig}#${srcMetaSig}#${nodeSig}`,
		graphCount: nodes.length,
		nodeSig,
	};
}

function collectInputs(): { rawSources: KbRawSource[]; propositions: KbPropositionInput[] } {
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

	return { rawSources, propositions };
}

function syncMarkdownDir(dir: string, pages: Record<string, string>): void {
	fs.mkdirSync(dir, { recursive: true });
	const expected = new Set(Object.keys(pages).map((slug) => `${slug}.md`));
	for (const [slug, content] of Object.entries(pages)) {
		if (!SAFE_SLUG.test(slug)) continue;
		writeFileAtomicSync(path.join(dir, `${slug}.md`), content, { allowInPlaceFallback: true });
	}
	// 删除已失效的旧维基页，避免删除源资料后残留幽灵页面。
	try {
		for (const file of fs.readdirSync(dir)) {
			if (!file.endsWith(".md")) continue;
			if (!expected.has(file)) {
				fs.unlinkSync(path.join(dir, file));
			}
		}
	} catch {
		/* 目录清理非致命 */
	}
}

export function appendWikiLog(event: "ingest" | "remove" | "compile", detail: string): void {
	try {
		ensureDirs();
		const stamp = new Date().toISOString().slice(0, 10);
		const safeDetail = detail.replace(/\r?\n/g, " ").trim().slice(0, 240);
		const line = `## [${stamp}] ${event} | ${safeDetail}\n`;
		if (!fs.existsSync(LOG_FILE)) {
			writeFileAtomicSync(LOG_FILE, `# LLM Wiki 变更日志\n\n${line}`, { allowInPlaceFallback: true });
		} else {
			fs.appendFileSync(LOG_FILE, line, "utf-8");
		}
	} catch {
		/* 日志写入失败不阻塞主流程 */
	}
}

export function readWikiLog(limit = 40): string[] {
	try {
		const raw = fs.readFileSync(LOG_FILE, "utf-8");
		return raw
			.split(/\r?\n/)
			.filter((line) => line.startsWith("## ["))
			.slice(-Math.max(1, Math.min(limit, 200)))
			.reverse();
	} catch {
		return [];
	}
}

/** 强制或按需重新编译整个 LLM Wiki，返回最新 manifest。 */
export function rebuildWiki(event: "ingest" | "remove" | "compile" = "compile", detail?: string): WikiManifest {
	const metas = listNoteTexts();
	const { sig } = computeSignature(metas);
	const { rawSources, propositions } = collectInputs();
	const compiled = compileWiki({ sources: rawSources, propositions });

	ensureDirs();
	writeFileAtomicSync(INDEX_FILE, compiled.indexMarkdown, { allowInPlaceFallback: true });
	writeFileAtomicSync(MANIFEST_FILE, JSON.stringify(compiled.manifest, null, "\t"), { allowInPlaceFallback: true });
	syncMarkdownDir(SOURCES_DIR, compiled.sourcePages);
	syncMarkdownDir(CONCEPTS_DIR, compiled.conceptPages);

	if (detail) {
		appendWikiLog(event, detail);
	} else if (event === "compile") {
		appendWikiLog(
			"compile",
			`编译 ${compiled.manifest.stats.sourceCount} 份资料、${compiled.manifest.stats.conceptCount} 个概念页、${compiled.manifest.stats.propositionCount} 条命题`,
		);
	}

	cachedSignature = sig;
	cachedManifest = compiled.manifest;
	return compiled.manifest;
}

/** 确保内存与磁盘上的 Wiki 与当前原始资料/图谱保持同步。 */
export function getWikiManifest(): WikiManifest {
	const metas = listNoteTexts();
	const { sig } = computeSignature(metas);
	if (cachedManifest && cachedSignature === sig) {
		return cachedManifest;
	}
	return rebuildWiki("compile");
}

export function invalidateWikiCache(): void {
	cachedSignature = null;
	cachedManifest = null;
}

export function getWikiIndexMarkdown(): string {
	getWikiManifest();
	try {
		return fs.readFileSync(INDEX_FILE, "utf-8");
	} catch {
		return "# 豁然知识维基\n\n_暂未编译。_\n";
	}
}

export interface WikiPagePayload {
	kind: "source" | "concept";
	slug: string;
	markdown: string;
	meta: WikiSourceEntry | WikiConceptEntry;
	backlinks: WikiBacklink[];
}

export function getWikiPage(kind: "source" | "concept", slug: string): WikiPagePayload | null {
	if (!SAFE_SLUG.test(slug)) return null;
	const manifest = getWikiManifest();
	const meta = kind === "source"
		? manifest.sources.find((s) => s.slug === slug)
		: manifest.concepts.find((c) => c.slug === slug);
	if (!meta) return null;
	const file = path.join(kind === "source" ? SOURCES_DIR : CONCEPTS_DIR, `${slug}.md`);
	try {
		const markdown = fs.readFileSync(file, "utf-8");
		return { kind, slug, markdown, meta, backlinks: meta.backlinks };
	} catch {
		return null;
	}
}

export function getWikiLint(): WikiLintReport {
	return getWikiManifest().lint;
}

export function wikiDirectoryPath(): string {
	return WIKI_DIR;
}
