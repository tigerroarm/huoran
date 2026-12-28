import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { canonicalTerm, insertTerm } from "./course-terms.ts";

const CHINESE_HEADERS = new Set(["中文", "中文名", "中文术语", "chinese"]);
const ENGLISH_HEADERS = new Set(["英文", "英文名", "英文术语", "english"]);

export interface SourceGlossary {
	terms: ReadonlyMap<string, string | null>;
	rows: ReadonlySet<number>;
}

/** 只读取带双语表头的文档表格。代码块、普通对照表和不完整的行都不构成词义证据。 */
export function sourceGlossary(chunks: readonly { lines: string[]; lineStart: number }[]): SourceGlossary | undefined {
	const terms = new Map<string, string | null>();
	const rows = new Set<number>();
	// 复用分页分章的结果。超过预算时整份资料保留常规检索，避免只读到同名缩写的第一种含义。
	let budget = 128 * 1024;
	for (const chunk of chunks) {
		if (!chunk.lines.some(line => line.includes("|") && /(?:中文|chinese)/i.test(line) && /(?:英文|english)/i.test(line))) continue;
		const text = chunk.lines.join("\n");
		budget -= text.length;
		if (budget < 0) return;
		const root = fromMarkdown(text, { extensions: [gfmTable()], mdastExtensions: [gfmTableFromMarkdown()] });
		for (const node of root.children) {
			if (node.type !== "table" || node.children.length < 2) continue;
			const cells = (row: typeof node.children[number]) => row.children.map(cell => {
				const part = cell.children[0];
				return cell.children.length === 1 && part && (part.type === "text" || part.type === "inlineCode")
					? part.value.trim() : "";
			});
			const headers = cells(node.children[0]!).map(canonicalTerm);
			const zh = headers.findIndex(name => CHINESE_HEADERS.has(name));
			const en = headers.findIndex(name => ENGLISH_HEADERS.has(name));
			if (zh < 0 || en < 0) continue;
			if (node.position) {
				for (let line = node.position.start.line; line <= node.position.end.line; line++) rows.add(chunk.lineStart + line - 1);
			}
			for (const row of node.children.slice(1)) {
				const columns = cells(row);
				const chinese = columns[zh] ?? "";
				const english = columns[en] ?? "";
				if (!/^[\p{Script=Han}]{2,24}$/u.test(chinese) || !/^[A-Za-z][A-Za-z0-9 ’'-]{1,63}$/.test(english)) continue;
				insertTerm(terms, chinese, english);
				insertTerm(terms, english, chinese);
			}
		}
	}
	return terms.size ? { terms, rows } : undefined;
}
