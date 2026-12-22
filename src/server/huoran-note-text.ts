/**
 * 导入资料的正文副本。图谱只保留路径和抽出来的命题；
 * 学生问“我的讲义怎么写的”时，检索需要能回到原文。
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";

const DIR = path.join(PATHS.data, "huoran", "note-text");
const MAX_CHARS = 200_000;
const SOURCE_ID = /^[A-Za-z0-9_-]+$/;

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

/** 从正文里截一段包含查询词的原文，找不到就返回开头。 */
export function noteSnippet(text: string, query: string, radius = 180, matchedTerms: string[] = []): string {
	const haystack = text.replace(/\s+/g, " ").trim();
	if (!haystack) return "";
	const needle = query.trim().slice(0, 40);
	const lower = haystack.toLowerCase();
	const full = needle ? lower.indexOf(needle.toLowerCase()) : -1;
	// Language questions often contain framing words. Prefer the full needle,
	// otherwise use the same terms that gave the body a positive search score.
	const termAt = matchedTerms.map((term) => lower.indexOf(term.toLowerCase())).find((position) => position >= 0);
	const at = full >= 0 ? full : termAt ?? -1;
	const start = at < 0 ? 0 : Math.max(0, at - 40);
	const snippet = haystack.slice(start, start + radius);
	return `${start > 0 ? "…" : ""}${snippet}${start + radius < haystack.length ? "…" : ""}`;
}
