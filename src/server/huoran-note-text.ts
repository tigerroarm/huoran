/**
 * 导入资料的正文副本。图谱只保留路径和抽出来的命题；
 * 学生问“我的讲义怎么写的”时，检索需要能回到原文。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { extractBestExcerpt } from "../core/kb-search.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

const DIR = path.join(PATHS.data, "huoran", "note-text");
const MAX_CHARS = 200_000;
const SOURCE_ID = /^[A-Za-z0-9_-]+$/;

export interface NoteTextMeta {
	sourceId: string;
	mtimeMs: number;
	size: number;
}

function fileFor(sourceId: string): string | null {
	if (!SOURCE_ID.test(sourceId)) return null;
	return path.join(DIR, `${sourceId}.txt`);
}

export function saveNoteText(sourceId: string, text: string): void {
	const file = fileFor(sourceId);
	if (!file) return;
	fs.mkdirSync(DIR, { recursive: true });
	writeFileAtomicSync(file, text.slice(0, MAX_CHARS), { allowInPlaceFallback: true });
}

export function readNoteText(sourceId: string): string | null {
	const file = fileFor(sourceId);
	if (!file) return null;
	try {
		return fs.readFileSync(file, "utf-8");
	} catch {
		return null;
	}
}

export function statNoteText(sourceId: string): NoteTextMeta | null {
	const file = fileFor(sourceId);
	if (!file) return null;
	try {
		const stat = fs.statSync(file);
		return { sourceId, mtimeMs: stat.mtimeMs, size: stat.size };
	} catch {
		return null;
	}
}

export function listNoteTexts(): NoteTextMeta[] {
	try {
		const entries = fs.readdirSync(DIR, { withFileTypes: true });
		const out: NoteTextMeta[] = [];
		for (const entry of entries) {
			if (!entry.isFile() || !entry.name.endsWith(".txt")) continue;
			const sourceId = entry.name.slice(0, -4);
			if (!SOURCE_ID.test(sourceId)) continue;
			const meta = statNoteText(sourceId);
			if (meta) out.push(meta);
		}
		return out.sort((a, b) => a.sourceId.localeCompare(b.sourceId));
	} catch {
		return [];
	}
}

export function deleteNoteText(sourceIds: Iterable<string>): void {
	for (const sourceId of sourceIds) {
		const file = fileFor(sourceId);
		if (!file) continue;
		try {
			fs.unlinkSync(file);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
}

/** 从正文里按多词密度截出最相关的原文片段（不再退回文档开头）。 */
export function noteSnippet(text: string, query: string, radius = 220): string {
	return extractBestExcerpt(text, query, radius);
}
