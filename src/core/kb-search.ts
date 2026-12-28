/**
 * 轻量级无向量知识库检索引擎（纯 TypeScript，浏览器与服务端共用，零重依赖）。
 *
 * 设计取舍：
 * - 学生个人课程资料通常在 5–200 篇文档、数百到数千个小节规模内，
 *   用「标题感知分块 + 中文二元组/单字 + 数学符号归一化 + BM25 + 短语/标题加权」
 *   在毫秒级内即可完成高精度召回，无需向量库、无 API 成本、无原生二进制依赖。
 * - 对公式和教材术语（如「楞次定律」「增反减同」「除以根号dk」↔ `\sqrt{d_k}`）
 *   精确词汇匹配往往优于通用 embedding。
 * - 引用严格基于真实文件名、真实 Markdown 标题路径、真实行号和（仅存在
 *   `--- Page N ---` 标记时的）真实页码，绝不编造出处。
 */

import { glossaryOffset, queryGlossary } from "./course-terms.ts";
import { sourceGlossary, type SourceGlossary } from "./kb-glossary.ts";
import type { MaterialReference } from "./learning.ts";

export type KbDocKind = "资料" | "命题" | "维基";

export interface KbRawSource {
	sourceId: string;
	filePath: string;
	text: string;
	importedAt?: string;
}

export interface KbPropositionInput {
	id: string;
	name: string;
	statement: string;
	aliases?: readonly string[];
	provenanceCount?: number;
	sourceIds?: readonly string[];
}

export interface KbWikiPageInput {
	slug: string;
	title: string;
	summary: string;
	aliases?: readonly string[];
	sourceCount?: number;
	backlinkCount?: number;
	relatedTitles?: readonly string[];
}

export interface KbSection {
	id: string;
	sourceId: string;
	filePath: string;
	/** 展示用文件名（不含目录）。 */
	fileName: string;
	/** 展示用标题（文件名去扩展名或首行 H1）。 */
	docTitle: string;
	heading: string;
	headingPath: string[];
	level: number;
	/** 仅当原文包含真实 `--- Page N ---` 分页标记时才会设置。 */
	page?: number;
	lineStart: number;
	lineEnd: number;
	/** 去掉标题及首尾空行后，正文在原文中的起始行。 */
	bodyLineStart?: number;
	text: string;
	formulas: string[];
	wikiLinks: string[];
}

export interface KbDocument {
	id: string;
	kind: KbDocKind;
	title: string;
	body: string;
	headingText: string;
	fileText: string;
	formulaText: string;
	sourceId?: string;
	filePath?: string;
	headingPath?: string[];
	page?: number;
	lineStart?: number;
	lineEnd?: number;
	bodyLineStart?: number;
	wikiSlug?: string;
	provenanceCount?: number;
}

export interface KbSearchResult {
	id: string;
	title: string;
	statement: string;
	score: number;
	kind: KbDocKind;
	detail?: string;
	sourceId?: string;
	filePath?: string;
	headingPath?: string[];
	page?: number;
	lineStart?: number;
	lineEnd?: number;
	/** 阅读器直接定位的正文行，引用仍保留整个小节的范围。 */
	matchLine?: number;
	/** 严格基于真实来源拼装的引用标注，例如：`01-calculus.md § 割线逼近切线 (L42–L68)`。 */
	citation?: string;
	/** 围绕命中词密度最高窗口截取的原文摘录。 */
	excerpt?: string;
	wikiSlug?: string;
	matchedTerms?: string[];
}

export interface KbSearchOptions {
	limit?: number;
	kinds?: readonly KbDocKind[];
	/** 单个源文件最多返回的相邻/不同小节数，防止一篇长文档霸占全部槽位。 */
	maxPerSource?: number;
	/** 只在指定源（笔记或学习资料的 sourceId）的候选文档内检索再排序。 */
	sourceId?: string;
}

export interface KbStats {
	sourceCount: number;
	sectionCount: number;
	propositionCount: number;
	conceptCount: number;
}

interface TokenizedQuery {
	/** BM25 主检索词：英文/公式/中文二元组，权重较高。 */
	primary: string[];
	/** 中文单字兜底词：权重较低，避免单字过度噪点。 */
	fallback: string[];
	/** 用于短语/邻近加权的连续内容片段。 */
	phrases: string[];
	/** 归一化后的公式关键词（如 sqrt, d_k, delta, phi）。 */
	mathTerms: string[];
	/** 去重后的原始可读命中词，用于返回 matchedTerms。 */
	allTerms: string[];
}

interface IndexedEntry {
	doc: KbDocument;
	bodyTf: Map<string, number>;
	assignedVariables: Set<string>;
	bodyLen: number;
	headingSet: Set<string>;
	headingLower: string;
	fileSet: Set<string>;
	fileLower: string;
	formulaSet: Set<string>;
	bodyLower: string;
}

export interface KbIndex {
	entries: IndexedEntry[];
	glossaries: ReadonlyMap<string, SourceGlossary>;
	df: Map<string, number>;
	avgBodyLen: number;
	stats: KbStats;
}

// ─── 停用词与数学别名归一化 ─────────────────────────────────────────────────

const EN_STOP_WORDS = new Set([
	"a", "an", "the", "and", "or", "of", "to", "in", "on", "at", "by", "for", "from",
	"with", "as", "is", "are", "was", "were", "be", "been", "being", "it", "its",
	"this", "that", "these", "those", "which", "who", "what", "how", "why", "when",
	"where", "can", "could", "should", "would", "will", "do", "does", "did", "has",
	"have", "had", "into", "about", "than", "then", "not", "no", "also", "very",
]);

/** 常见中文疑问/虚词短语（按长度降序匹配，先剔除再切二元组）。 */
const CN_STOP_PHRASES = [
	"请问一下", "能不能解释", "到底是什么", "是什么意思", "什么意思",
	"为什么会", "为什么", "为啥", "怎么判断", "怎么判", "怎么理解", "怎么算",
	"怎么求", "怎么做", "怎么样", "怎么办", "怎么用", "怎么", "如何理解",
	"如何判断", "如何", "是不是", "有没有", "可以吗", "解释一下", "介绍一下",
	"告诉我", "帮我看看", "帮我", "请问", "一下", "什么", "哪个", "哪些",
	"这个", "那个", "这些", "那些", "就是", "还是", "或者", "以及", "因为",
	"所以", "但是", "如果", "虽然", "然后", "而且", "不过", "关于", "一个",
	"一种", "这里", "那里", "我们", "你们", "他们", "自己", "可以", "需要",
	"应该", "可能", "已经", "正在", "里面", "当中", "之中", "时候", "之间",
	"分别", "以及", "到底", "其实", "一般",
];

const CN_STOP_CHARS = new Set([
	"的", "了", "着", "过", "是", "在", "有", "和", "与", "或", "吗", "呢", "啊",
	"吧", "呀", "嘛", "啦", "很", "也", "都", "就", "而", "被", "把", "给", "从",
	"到", "对", "为", "之", "其", "会", "能", "要", "不", "没", "个", "些", "里",
	"上", "下", "中", "这", "那", "我", "你", "他", "她", "它", "么", "吗",
]);

/** 将中文口语数学表达与 LaTeX 命令统一到共享规范词。 */
const MATH_ALIASES: ReadonlyArray<[RegExp, string]> = [
	[/根号下|根号|\\sqrt\b|√/gi, " sqrt "],
	[/\\Delta\b|Δ|∆/g, " delta "],
	[/\\delta\b|δ/g, " delta "],
	[/\\Phi\b|Φ|ϕ|φ|\\phi\b|\\varphi\b/g, " phi "],
	[/\\lambda\b|\\Lambda\b|λ|Λ/g, " lambda "],
	[/\\theta\b|\\Theta\b|θ|Θ/g, " theta "],
	[/\\alpha\b|α/g, " alpha "],
	[/\\beta\b|β/g, " beta "],
	[/\\omega\b|\\Omega\b|ω|Ω/g, " omega "],
	[/\\sigma\b|\\Sigma\b|σ|Σ|∑/g, " sigma "],
	[/\\mu\b|μ/g, " mu "],
	[/\\pi\b|π/g, " pi "],
	[/\\lim\b/g, " lim "],
	[/\\frac\b/g, " frac "],
	[/\\partial\b|∂/g, " partial "],
	[/\\int\b|∫/g, " int "],
	[/\\nabla\b|∇/g, " nabla "],
	[/\\rightarrow\b|\\to\b|→/g, " to "],
	[/\\cdot\b|·|×/g, " dot "],
	[/\\infty\b|∞/g, " infty "],
	[/平方|²/g, " square "],
];

const LATEX_CLEAN_COMMANDS = /\\(?:text|mathrm|mathbf|mathbb|mathcal|operatorname|left|right|big|Big|quad|qquad|displaystyle)\b/g;
const PAGE_MARKER = /^\s*---\s*Page\s+(\d+)\s*---\s*$/i;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const FENCE_RE = /^(\s*)(`{3,}|~{3,})/;
const WIKILINK_RE = /\[\[([^[\]|#]+)(?:#([^[\]|]+))?(?:\|([^[\]]+))?\]\]/g;
const DISPLAY_MATH_RE = /\$\$[\s\S]*?\$\$/g;
const INLINE_MATH_RE = /(?<!\$)\$(?!\$)([^$\n]+?)(?<!\$)\$(?!\$)/g;

const MAX_SECTION_CHARS = 1400;
const MIN_SECTION_SPLIT_CHARS = 350;
const BM25_K1 = 1.5;
const BM25_B = 0.75;

function baseName(filePath: string): string {
	return filePath.split(/[\\/]/).pop() ?? filePath;
}

function stripExtension(name: string): string {
	return name.replace(/\.(md|markdown|mdx|txt|pdf|rst|org)$/i, "");
}

function normalizeKangxiRadicals(text: string): string {
	// 仅归一化 PDF 字体子集常见康熙部首（如 ⽬/⼿/⼀/⼼），不碰 x² 等数学上标。
	return text.replace(/[\u2E80-\u2FDF]/g, (ch) => ch.normalize("NFKC"));
}

/** 去掉中文字符之间由 PDF 提取/排版产生的水平空白，保留英文词边界与换行。 */
function compactCjkSpaces(text: string): string {
	return text.replace(/(?<=[\u3400-\u9fff])[ \t\u00a0\u3000]+(?=[\u3400-\u9fff])/g, "");
}

function normalizeForMatch(text: string): string {
	return compactCjkSpaces(text.normalize("NFKC").toLowerCase()).replaceAll("’", "'").replace(/\s+/g, " ").trim();
}

/** 保留基础等式的运算顺序与幂次，避免单字母被停用词过滤，或将 x² 和 x2 当作同一个量。 */
function equationTerms(text: string): string[] {
	if (!text.includes("=") && !text.includes("＝")) return [];
	const superscripts = "⁰¹²³⁴⁵⁶⁷⁸⁹";
	const compact = text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu, digits => "^" + [...digits].map(d => superscripts.indexOf(d)).join(""))
		.normalize("NFKC").replace(/÷/gu, "/").replace(/×|·/gu, "*").replace(/−/gu, "-")
		.replace(/\\frac\{([a-zA-Z0-9]+)\}\{([a-zA-Z0-9]+)\}/g, "$1/$2")
		.replace(/\^\{(\d+)\}/g, "^$1").replace(/[ \t]+/g, " ").replace(/ ?([=+*/^-]) ?/g, "$1")
		.replace(/\( +/g, "(").replace(/ +\)/g, ")");
	const terms: string[] = [];
	for (const [raw] of compact.matchAll(/[a-zA-Z0-9_.=+*/^()-]+/g)) {
		if (raw.length > 160 || !raw.includes("=") || !/[a-zA-Z]/.test(raw)) continue;
		let token = raw.replace(/\.$/, "");
		// 只剥整体括号。像 (a+b)=(c+d) 这样左右各自成组的等式必须保留原来的运算顺序。
		while (token.startsWith("(") && token.endsWith(")")) {
			let depth = 1;
			for (let i = 1; i < token.length - 1 && depth > 0; i++) {
				if (token[i] === "(") depth++;
				if (token[i] === ")") depth--;
			}
			if (depth !== 1) break;
			token = token.slice(1, -1);
		}
		const [left, right, extra] = token.split("=");
		if (left && right && extra === undefined) terms.push(token);
	}
	return terms;
}

function assignedVariable(term: string): string | undefined {
	return /^([a-z](?:_?\d+)?)=[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?[a-z]*$/i.exec(term)?.[1];
}

function extractMathCanonicalTerms(text: string): string[] {
	const out = new Set<string>();
	for (const [pattern, replacement] of MATH_ALIASES) {
		pattern.lastIndex = 0;
		if (pattern.test(text)) out.add(replacement.trim());
	}
	// 处理 d_k / dk / q_i / x_0 之类下标紧凑写法互认。
	const norm = text.normalize("NFKC").toLowerCase();
	for (const match of norm.matchAll(/\b([a-z])_\{?([a-z0-9]{1,3})\}?\b/g)) {
		out.add(`${match[1]}_${match[2]}`);
		out.add(`${match[1]}${match[2]}`);
	}
	// 识别紧凑的双字母下标词如 dk（只在数学/英文上下文出现时有用，不会伤害普通词）。
	for (const match of norm.matchAll(/\b([a-z]{2})\b/g)) {
		const word = match[1]!;
		if (EN_STOP_WORDS.has(word)) continue;
		out.add(word);
	}
	return [...out];
}

function stripCnStopPhrases(run: string): string[] {
	let cleaned = run;
	for (const phrase of CN_STOP_PHRASES) {
		if (cleaned.includes(phrase)) {
			cleaned = cleaned.split(phrase).join("|");
		}
	}
	const segments: string[] = [];
	for (const raw of cleaned.split("|")) {
		let start = 0;
		let end = raw.length;
		while (start < end && CN_STOP_CHARS.has(raw[start]!)) start++;
		while (end > start && CN_STOP_CHARS.has(raw[end - 1]!)) end--;
		const trimmed = raw.slice(start, end);
		if (trimmed.length === 0) continue;
		// 再按内部单字停用词轻切，保留实词块用于二元组与短语加权。
		let buf = "";
		for (const ch of trimmed) {
			if (CN_STOP_CHARS.has(ch)) {
				if (buf.length > 0) segments.push(buf);
				buf = "";
			} else {
				buf += ch;
			}
		}
		if (buf.length > 0) segments.push(buf);
	}
	return segments;
}

function extractAsciiTokens(text: string): string[] {
	const cleaned = text
		.normalize("NFKC")
		.replace(LATEX_CLEAN_COMMANDS, " ")
		.replace(/\\[a-zA-Z]+/g, (cmd) => ` ${cmd.slice(1)} `)
		.toLowerCase();

	const out: string[] = [];
	for (const match of cleaned.matchAll(/[a-z0-9]+(?:[_+#.-][a-z0-9]+)*/g)) {
		const raw = match[0];
		if (!raw) continue;
		// 跳过纯数字单字符噪音（如 "1"、"2"），保留两位以上年份/编号与字母。
		if (/^\d$/.test(raw)) continue;
		if (EN_STOP_WORDS.has(raw)) continue;
		if (raw.length === 1 && !/[qkvxyznabfms]/.test(raw)) continue;
		out.push(raw);
		// 带下划线的符号同时输出去下划线形式，例如 d_k -> dk。
		if (raw.includes("_")) {
			const compact = raw.replace(/_/g, "");
			if (compact.length >= 2) out.push(compact);
			for (const part of raw.split("_")) {
				if (part.length >= 2 && !EN_STOP_WORDS.has(part)) out.push(part);
			}
		}
		// 拆分连字符或点号复合词（如 self-attention -> self, attention）。
		if (raw.includes("-") || raw.includes(".")) {
			for (const part of raw.split(/[-.]/)) {
				if (part.length >= 2 && !EN_STOP_WORDS.has(part)) out.push(part);
			}
		}
	}
	return out;
}

/** 为文档建索引时分词：保留英文/公式/中文二元组与实义单字（允许重复以计算 TF）。 */
export function tokenizeDocument(text: string): string[] {
	const normalized = compactCjkSpaces(text.normalize("NFKC"));
	const tokens: string[] = [];
	const mathTerms = [...equationTerms(text), ...extractMathCanonicalTerms(normalized)];
	tokens.push(...mathTerms);
	tokens.push(...extractAsciiTokens(normalized));

	const cjkRuns = normalized.match(/[\u3400-\u9fff]+/g) ?? [];
	for (const run of cjkRuns) {
		if (run.length === 1) {
			if (!CN_STOP_CHARS.has(run)) tokens.push(run);
			continue;
		}
		for (let i = 0; i < run.length - 1; i++) {
			const bg = run.slice(i, i + 2);
			tokens.push(bg);
		}
		// 同时收录去停用词后的单字（供短查询兜底）。
		for (const ch of run) {
			if (!CN_STOP_CHARS.has(ch)) tokens.push(ch);
		}
	}
	return tokens;
}

/** 为学生自然语言查询分词：去疑问词停用词，区分主词/兜底单字/短语/公式词。 */
export function tokenizeQuery(query: string): TokenizedQuery {
	const norm = compactCjkSpaces(query.normalize("NFKC").trim());
	const primary = new Set<string>();
	const fallback = new Set<string>();
	const phrases = new Set<string>();
	const mathTerms = new Set<string>([...equationTerms(query), ...extractMathCanonicalTerms(norm)]);

	for (const mt of mathTerms) {
		if (mt.length >= 2) primary.add(mt);
	}
	for (const token of extractAsciiTokens(norm)) {
		primary.add(token);
	}

	const lower = norm.toLowerCase();
	const cjkRuns = lower.match(/[\u3400-\u9fff]+/g) ?? [];
	const cleanedSegments: string[] = [];
	for (const run of cjkRuns) {
		const segments = stripCnStopPhrases(run);
		for (const seg of segments) {
			cleanedSegments.push(seg);
			// 如果片段包含中文数学词根（如 根号），它已经映射到 mathTerms（sqrt），避免噪点。
			if (seg.length >= 2) {
				phrases.add(seg);
				if (seg.length === 2) {
					primary.add(seg);
				} else {
					for (let i = 0; i < seg.length - 1; i++) {
						primary.add(seg.slice(i, i + 2));
					}
				}
			}
			for (const ch of seg) {
				if (!CN_STOP_CHARS.has(ch)) fallback.add(ch);
			}
		}
	}

	// 仅当仍有实义单字（如单字术语）但主词为空时，退回去停用词后的片段；
	// 全是疑问词/停用词（fallback 也为空）时保持空查询，避免误召回。
	if (primary.size === 0 && fallback.size > 0) {
		for (const seg of cleanedSegments) {
			if (seg.length <= 2) primary.add(seg);
			else {
				for (let i = 0; i < seg.length - 1; i++) primary.add(seg.slice(i, i + 2));
			}
		}
	}

	const primaryArr = [...primary].slice(0, 32);
	const fallbackArr = [...fallback].filter((ch) => !primary.has(ch)).slice(0, 20);
	const phrasesArr = [...phrases].filter((p) => p.length >= 2).sort((a, b) => b.length - a.length).slice(0, 12);
	const mathArr = [...mathTerms].slice(0, 12);
	const allTerms = [...new Set([...primaryArr, ...phrasesArr, ...mathArr])];
	return { primary: primaryArr, fallback: fallbackArr, phrases: phrasesArr, mathTerms: mathArr, allTerms };
}

/** 供外部或简单测试使用的扁平查询词列表。 */
export function tokenizeForKb(text: string): string[] {
	return tokenizeQuery(text).allTerms;
}

// ─── 标题感知 Markdown / PDF 分块 ─────────────────────────────────────────────

export function extractFormulas(text: string): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	const push = (raw: string) => {
		const cleaned = raw.replace(/\s+/g, " ").trim();
		if (cleaned.length < 2 || cleaned.length > 240 || seen.has(cleaned)) return;
		seen.add(cleaned);
		found.push(cleaned);
	};
	for (const match of text.matchAll(DISPLAY_MATH_RE)) push(match[0]);
	for (const match of text.matchAll(INLINE_MATH_RE)) push(match[1] ?? match[0]);
	return found.slice(0, 24);
}

export function extractWikiLinks(text: string): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	for (const match of text.matchAll(WIKILINK_RE)) {
		const target = (match[1] ?? "").trim();
		if (!target || seen.has(target.toLowerCase())) continue;
		seen.add(target.toLowerCase());
		found.push(target);
	}
	return found;
}

export function cleanHeadingLabel(raw: string): string {
	return raw
		.replace(/\*\*|__|\*|_|`/g, "")
		.replace(/\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g, (_m, target, alias) => String(alias ?? target))
		.replace(/\s+/g, " ")
		.trim();
}

export function formatCitation(parts: {
	fileName: string;
	headingPath?: readonly string[];
	page?: number;
	lineStart?: number;
	lineEnd?: number;
}): string {
	const segments: string[] = [parts.fileName];
	if (typeof parts.page === "number" && parts.page >= 1) {
		segments.push(`p.${parts.page}`);
	}
	const heading = parts.headingPath && parts.headingPath.length > 0
		? parts.headingPath[parts.headingPath.length - 1]
		: undefined;
	if (heading && heading !== stripExtension(parts.fileName)) {
		segments.push(`§ ${heading}`);
	}
	const range = typeof parts.lineStart === "number" && parts.lineStart >= 1
		? typeof parts.lineEnd === "number" && parts.lineEnd > parts.lineStart
			? ` (L${parts.lineStart}–L${parts.lineEnd})`
			: ` (L${parts.lineStart})`
		: "";
	return `${segments.join(" ")}${range}`;
}

interface RawChunk {
	heading: string;
	headingPath: string[];
	level: number;
	page?: number;
	lineStart: number;
	lineEnd: number;
	lines: string[];
}

function splitLongChunk(chunk: RawChunk): RawChunk[] {
	const body = chunk.lines.join("\n").trim();
	if (body.length <= MAX_SECTION_CHARS) return [chunk];
	const out: RawChunk[] = [];
	let buf: string[] = [];
	let bufStart = chunk.lineStart;
	let bufLen = 0;

	for (let i = 0; i < chunk.lines.length; i++) {
		const line = chunk.lines[i]!;
		const lineNo = chunk.lineStart + i;
		const isBreak = line.trim() === "";
		buf.push(line);
		bufLen += line.length + 1;
		if (bufLen >= MAX_SECTION_CHARS || (isBreak && bufLen >= MIN_SECTION_SPLIT_CHARS * 2.4)) {
			const trimmed = buf.join("\n").trim();
			if (trimmed.length > 0) {
				out.push({
					heading: chunk.heading,
					headingPath: chunk.headingPath,
					level: chunk.level,
					page: chunk.page,
					lineStart: bufStart,
					lineEnd: lineNo,
					lines: [...buf],
				});
			}
			buf = [];
			bufStart = lineNo + 1;
			bufLen = 0;
		}
	}
	if (buf.join("\n").trim().length > 0) {
		out.push({
			heading: chunk.heading,
			headingPath: chunk.headingPath,
			level: chunk.level,
			page: chunk.page,
			lineStart: bufStart,
			lineEnd: chunk.lineEnd,
			lines: buf,
		});
	}
	return out.length > 0 ? out : [chunk];
}

/** 将 Markdown 或 PDF 分页 Markdown 切分为带标题路径、真实页码与行号的结构化小节。 */
export function chunkMarkdownDocument(source: KbRawSource): KbSection[] {
	return splitSource(source);
}

function splitSource(source: KbRawSource, glossaries?: Map<string, SourceGlossary>): KbSection[] {
	const fileName = baseName(source.filePath);
	const fallbackTitle = stripExtension(fileName);
	const lines = normalizeKangxiRadicals(source.text.replace(/\r\n/g, "\n")).split("\n");

	let currentPage: number | undefined;
	let inFence = false;
	let fenceChar = "";
	let docTitle = fallbackTitle;
	let firstH1Seen = false;

	const headingStack: Array<{ level: number; text: string }> = [];
	const rawChunks: RawChunk[] = [];
	let current: RawChunk | null = null;

	const flush = (endLine: number) => {
		if (!current) return;
		current.lineEnd = Math.max(current.lineStart, endLine);
		const text = current.lines.join("\n").trim();
		if (text.length > 0) rawChunks.push(current);
		current = null;
	};

	const ensureChunk = (lineNo: number) => {
		if (!current) {
			const headingPath = headingStack.map((h) => h.text);
			const top = headingStack[headingStack.length - 1];
			current = {
				heading: top?.text ?? docTitle,
				headingPath: headingPath.length > 0 ? headingPath : [docTitle],
				level: top?.level ?? 0,
				page: currentPage,
				lineStart: lineNo,
				lineEnd: lineNo,
				lines: [],
			};
		}
	};

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const lineNo = i + 1;

		const fenceMatch = line.match(FENCE_RE);
		if (fenceMatch) {
			const marker = fenceMatch[2]![0]!;
			if (!inFence) {
				inFence = true;
				fenceChar = marker;
			} else if (marker === fenceChar) {
				inFence = false;
				fenceChar = "";
			}
			ensureChunk(lineNo);
			current!.lines.push(line);
			continue;
		}

		if (!inFence) {
			const pageMatch = line.match(PAGE_MARKER);
			if (pageMatch) {
				flush(lineNo - 1);
				const pageNum = Number(pageMatch[1]);
				currentPage = Number.isInteger(pageNum) && pageNum >= 1 ? pageNum : undefined;
				continue;
			}

			const headingMatch = line.match(HEADING_RE);
			if (headingMatch) {
				flush(lineNo - 1);
				const level = headingMatch[1]!.length;
				const label = cleanHeadingLabel(headingMatch[2]!);
				if (label) {
					if (level === 1 && !firstH1Seen) {
						docTitle = label;
						firstH1Seen = true;
					}
					while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= level) {
						headingStack.pop();
					}
					headingStack.push({ level, text: label });
					current = {
						heading: label,
						headingPath: headingStack.map((h) => h.text),
						level,
						page: currentPage,
						lineStart: lineNo,
						lineEnd: lineNo,
						// 标题单独保存在 headingPath，保留空行使后续长段切分与源文件行号一一对应。
						lines: [""],
					};
				}
				continue;
			}
		}

		if (current || line.trim().length > 0) {
			ensureChunk(lineNo);
			current!.lines.push(line);
		}
	}
	flush(lines.length);

	// 对极少见“只有标题没有正文”的文档保留标题块，避免零小节。
	if (rawChunks.length === 0 && source.text.trim().length > 0) {
		rawChunks.push({
			heading: docTitle,
			headingPath: [docTitle],
			level: 0,
			page: currentPage,
			lineStart: 1,
			lineEnd: lines.length,
			lines,
		});
	}

	if (glossaries) {
		const glossary = sourceGlossary(rawChunks);
		if (glossary) glossaries.set(source.sourceId, glossary);
	}
	const sections: KbSection[] = [];
	let seq = 0;
	for (const chunk of rawChunks) {
		for (const part of splitLongChunk(chunk)) {
			const text = part.lines.join("\n").trim();
			if (!text) continue;
			sections.push({
				id: `${source.sourceId}#s${seq++}`,
				sourceId: source.sourceId,
				filePath: source.filePath,
				fileName,
				docTitle,
				heading: part.heading,
				headingPath: part.headingPath,
				level: part.level,
				...(part.page !== undefined ? { page: part.page } : {}),
				lineStart: part.lineStart,
				lineEnd: part.lineEnd,
				bodyLineStart: part.lineStart + part.lines.findIndex(line => line.trim().length > 0),
				text,
				formulas: extractFormulas(text),
				wikiLinks: extractWikiLinks(text),
			});
		}
	}
	return sections;
}

// ─── 智能多词窗口摘录 ────────────────────────────────────────────────────────

/** 只在原始行上定位。索引已折叠空白和全角字符，不能直接把索引中的位置用作阅读器坐标。 */
export function findMaterialFocus(raw: string, title: string, matchedTerms?: readonly string[]): MaterialReference["focus"] {
	const needle = title.trim();
	if (raw.length <= 160 || !needle || needle.length > 160) return;
	const exact = raw.indexOf(needle);
	if (exact >= 0) return { start: exact, end: exact + needle.length };
	// 只做等长替换，不让前面的 Unicode 字符改变后续位置。
	const fold = (s: string) => s.replace(/[A-Z]/g, c => c.toLowerCase()).replaceAll("’", "'");
	const text = fold(raw);
	const terms = matchedTerms ?? queryGlossary(needle).map(pair => pair.target);
	for (const term of [fold(needle), ...terms]) {
		if (term.length < 2 || term.length > 160) continue;
		const start = glossaryOffset(text, term);
		if (start >= 0) return { start, end: start + term.length };
	}
}

/** 教材阅读、查原文和出题共享的单行摘录。按原始字符截取，不改写公式和缩进。 */
export function materialLineExcerpt(raw: string, title: string, limit = 160, focus?: MaterialReference["focus"]): string {
	if (raw.length <= limit) return raw;
	const hit = (focus ?? findMaterialFocus(raw, title))?.start ?? -1;
	const width = Math.max(1, limit - 2);
	let start = Math.min(Math.max(0, hit - Math.floor(width / 3)), raw.length - width);
	let end = start + width;
	// 使用 UTF-16 索引与原文位置对齐，切片边缘不截断代理对。
	if (start > 0 && /[\uDC00-\uDFFF]/.test(raw[start]!)) start++;
	if (end < raw.length && /[\uD800-\uDBFF]/.test(raw[end - 1]!)) end--;
	return (start ? "…" : "") + raw.slice(start, end) + (end < raw.length ? "…" : "");
}

/** 围绕命中词覆盖率与密度最高的段落/窗口截取原文，绝不机械退回文档开头。 */
export function extractBestExcerpt(text: string, query: string, maxChars = 220): string {
	const clean = normalizeKangxiRadicals(text.replace(/\r\n/g, "\n")).trim();
	if (!clean) return "";
	if (clean.length <= maxChars) return clean.replace(/\s+/g, " ").trim();

	const q = tokenizeQuery(query);
	const flat = compactCjkSpaces(clean.replace(/\s+/g, " "));
	const flatLower = flat.toLowerCase();

	// 若整段命中原始短语，直接围绕它展开。
	const exactNeedle = compactCjkSpaces(query.normalize("NFKC").trim().toLowerCase()).slice(0, 40);
	if (exactNeedle.length >= 2) {
		const at = flatLower.indexOf(exactNeedle);
		if (at !== -1) {
			const start = Math.max(0, at - Math.floor((maxChars - exactNeedle.length) * 0.35));
			const end = Math.min(flat.length, start + maxChars);
			return `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`;
		}
	}

	const terms = q.allTerms.filter((t) => t.length >= 1);
	if (terms.length === 0) return `${flat.slice(0, maxChars).trim()}…`;

	// 先找所有候选行/句子中心点。
	const windowSize = maxChars;
	const stride = Math.max(40, Math.floor(windowSize / 3));
	let bestStart = 0;
	let bestScore = -1;

	// 优先围绕第一个命中位置和滑动窗口采样。
	const candidates = new Set<number>([0]);
	for (let pos = 0; pos < flat.length; pos += stride) candidates.add(pos);
	for (const phrase of q.phrases.slice(0, 4)) {
		let idx = flatLower.indexOf(phrase);
		let seen = 0;
		while (idx !== -1 && seen < 3) {
			candidates.add(Math.max(0, idx - 36));
			idx = flatLower.indexOf(phrase, idx + phrase.length);
			seen++;
		}
	}

	for (const start of candidates) {
		const slice = flatLower.slice(start, start + windowSize);
		let score = 0;
		for (const phrase of q.phrases) {
			if (slice.includes(phrase)) score += 3.5 + phrase.length * 0.4;
		}
		for (const term of q.primary) {
			if (slice.includes(term)) score += 1.6;
		}
		for (const mt of q.mathTerms) {
			if (slice.includes(mt)) score += 1.4;
		}
		for (const ch of q.fallback) {
			if (slice.includes(ch)) score += 0.25;
		}
		if (score > bestScore) {
			bestScore = score;
			bestStart = start;
		}
	}

	// 尝试把起点对齐到句界/空格，让摘录读起来自然。
	let start = bestStart;
	if (start > 0) {
		const lookback = flat.slice(Math.max(0, start - 20), start + 12);
		const boundary = Math.max(lookback.lastIndexOf("。"), lookback.lastIndexOf("；"), lookback.lastIndexOf(" "), lookback.lastIndexOf("："));
		if (boundary !== -1) start = Math.max(0, start - 20) + boundary + 1;
	}
	const end = Math.min(flat.length, start + maxChars);
	const snippet = flat.slice(start, end).trim();
	return `${start > 0 ? "…" : ""}${snippet}${end < flat.length ? "…" : ""}`;
}

// ─── 统一 BM25 + 标题/公式/短语加权索引 ──────────────────────────────────────

function termFrequency(tokens: string[]): Map<string, number> {
	const tf = new Map<string, number>();
	for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
	return tf;
}

export function buildKbDocumentsFromSections(sections: readonly KbSection[]): KbDocument[] {
	return sections.map((s) => ({
		id: s.id,
		kind: "资料" as const,
		title: s.heading && s.heading !== s.docTitle ? `${s.fileName} · ${s.heading}` : s.fileName,
		body: s.text,
		headingText: s.headingPath.join(" "),
		fileText: `${s.fileName} ${s.docTitle}`,
		formulaText: s.formulas.join(" "),
		sourceId: s.sourceId,
		filePath: s.filePath,
		headingPath: s.headingPath,
		...(s.page !== undefined ? { page: s.page } : {}),
		lineStart: s.lineStart,
		lineEnd: s.lineEnd,
		bodyLineStart: s.bodyLineStart,
	}));
}

export function createKbIndex(input: {
	sources?: readonly KbRawSource[];
	sections?: readonly KbSection[];
	propositions?: readonly KbPropositionInput[];
	wikiPages?: readonly KbWikiPageInput[];
}): KbIndex {
	const glossaries = new Map<string, SourceGlossary>();
	const sections = input.sections
		? [...input.sections]
		: (input.sources ?? []).flatMap((src) => splitSource(src, glossaries));

	const docs: KbDocument[] = [...buildKbDocumentsFromSections(sections)];

	for (const prop of input.propositions ?? []) {
		const aliases = prop.aliases ?? [];
		docs.push({
			id: prop.id,
			kind: "命题",
			title: prop.name || prop.statement.slice(0, 40),
			body: `${prop.statement}\n${aliases.join("\n")}`.trim(),
			headingText: prop.name || "",
			fileText: "",
			formulaText: extractFormulas(prop.statement).join(" "),
			provenanceCount: prop.provenanceCount ?? 0,
		});
	}

	for (const page of input.wikiPages ?? []) {
		const aliases = page.aliases ?? [];
		docs.push({
			id: `wiki:${page.slug}`,
			kind: "维基",
			title: page.title,
			body: `${page.summary}\n${aliases.join(" ")}\n${(page.relatedTitles ?? []).join(" ")}`.trim(),
			headingText: `${page.title} ${aliases.join(" ")}`.trim(),
			fileText: page.slug,
			formulaText: extractFormulas(page.summary).join(" "),
			wikiSlug: page.slug,
			provenanceCount: (page.sourceCount ?? 0) + (page.backlinkCount ?? 0),
		});
	}

	const entries: IndexedEntry[] = [];
	const df = new Map<string, number>();
	let totalLen = 0;

	for (const doc of docs) {
		// 课件常把概念写作“术语：定义”，与 Markdown 标题使用相同的分词和权重。
		const lead = doc.kind === "资料" ? doc.body.slice(0, 80).trim() : "";
		const label = /^([^：:\n。！？]{2,32})[：:](?=\s*\S)/u.exec(lead)?.[1];
		const headings = label && !doc.headingText.includes(label) ? doc.headingText + " " + label : doc.headingText;
		const combinedBody = `${headings}\n${doc.body}`;
		const bodyTokens = tokenizeDocument(combinedBody);
		const bodyTf = termFrequency(bodyTokens);
		const bodyLen = bodyTokens.length || 1;
		totalLen += bodyLen;

		const headingSet = new Set(tokenizeDocument(headings));
		const fileSet = new Set(tokenizeDocument(doc.fileText));
		const formulaSet = new Set(tokenizeDocument(doc.formulaText));

		const uniqueDocTerms = new Set<string>([...bodyTf.keys(), ...headingSet, ...fileSet, ...formulaSet]);
		const assignedVariables = new Set<string>();
		for (const term of uniqueDocTerms) {
			df.set(term, (df.get(term) ?? 0) + 1);
			const variable = assignedVariable(term);
			if (variable) assignedVariables.add(variable);
		}

		entries.push({
			doc,
			bodyTf,
			assignedVariables,
			bodyLen,
			headingSet,
			headingLower: normalizeForMatch(headings),
			fileSet,
			fileLower: normalizeForMatch(doc.fileText),
			formulaSet,
			bodyLower: normalizeForMatch(`${doc.headingText} ${doc.body}`),
		});
	}

	const sourceIds = new Set(sections.map((s) => s.sourceId));
	return {
		entries,
		glossaries,
		df,
		avgBodyLen: entries.length > 0 ? totalLen / entries.length : 1,
		stats: {
			sourceCount: sourceIds.size,
			sectionCount: sections.length,
			propositionCount: (input.propositions ?? []).length,
			conceptCount: (input.wikiPages ?? []).length,
		},
	};
}

function idfScore(totalDocs: number, docFreq: number): number {
	return Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
}

function bm25Term(tf: number, idf: number, docLen: number, avgLen: number): number {
	const denom = tf + BM25_K1 * (1 - BM25_B + BM25_B * (docLen / avgLen));
	return (idf * (tf * (BM25_K1 + 1))) / denom;
}

/** 只定位最终命中的资料，正文没有实词命中时仍使用原来的章节定位。 */
function matchBodyLine(doc: KbDocument, q: TokenizedQuery, exactTokens: readonly string[]): number | undefined {
	if (doc.bodyLineStart === undefined || doc.lineStart === undefined || doc.lineEnd === undefined) return;
	const lines = doc.body.split("\n");
	let bestScore = 0;
	let match: number | undefined;
	for (const [i, line] of lines.entries()) {
		const lineNo = doc.bodyLineStart + i;
		if (!line.trim() || lineNo < doc.lineStart || lineNo > doc.lineEnd) continue;
		const terms = new Set(tokenizeDocument(line));
		if (exactTokens.length && !exactTokens.some(term => terms.has(term))) continue;
		const normalized = normalizeForMatch(line);
		let score = 0;
		for (const term of q.primary) if (terms.has(term)) score++;
		for (const phrase of q.phrases) if (normalized.includes(phrase)) score += phrase.length;
		if (score > bestScore) {
			bestScore = score;
			match = lineNo;
		}
	}
	return match;
}

export function searchKbIndex(index: KbIndex, query: string, options: KbSearchOptions = {}): KbSearchResult[] {
	const rawQuery = query.trim();
	if (!rawQuery || index.entries.length === 0) return [];

	const limit = Math.max(1, Math.min(options.limit ?? 6, 20));
	const maxPerSource = Math.max(1, options.maxPerSource ?? 2);
	const allowedKinds = options.kinds ? new Set(options.kinds) : null;

	const q = tokenizeQuery(rawQuery);
	if (q.primary.length === 0 && q.fallback.length === 0 && q.phrases.length === 0) return [];
	// 编号与公式分别核对，不能让一条常见公式替一条查无此号的记录背书。
	const identifiers = q.primary.filter(term => /^[a-z][a-z0-9]*-\d{2,}(?:-[a-z0-9]+)*$/.test(term));
	const equations = q.primary.filter(term => term.includes("="));
	// 有独立检索词时，U=12V、x=-2.5 可能是题设。没有主题时仍须命中原值。
	const values = new Map<string, string>();
	const formulas: string[] = [];
	for (const equation of equations) {
		const variable = assignedVariable(equation);
		if (variable) values.set(equation, variable);
		else formulas.push(equation);
	}
	const assignments = [...values.keys()];
	const exactTokens = [...identifiers, ...formulas];
	const subjectTerms = assignments.length && !exactTokens.length
		? q.primary.filter(term => term.length > 1 && !assignments.some(value => value.toLowerCase().includes(term.toLowerCase())))
		: [];

	const totalDocs = index.entries.length;
	const rawLower = normalizeForMatch(rawQuery);
	const sourceFilter = options.sourceId?.trim() || undefined;
	function conceptsFor(glossary?: SourceGlossary) {
		const pairs = queryGlossary(rawQuery, glossary?.terms)
			.filter(({ key }) => !EN_STOP_WORDS.has(key));
		// 只有问题的实词全是已知术语时，才排除仅有零散重字的结果。
		const termsOnly = pairs.length > 0 && (pairs.some(({ key }) => key === rawLower)
			|| (pairs.every(({ key }) => /^[a-z]/.test(key)) && q.primary.every(term =>
				pairs.some(({ key }) => key.includes(term)))));
		return { pairs, termsOnly };
	}
	const courseTerms = conceptsFor();
	const localTerms = new Map<string, ReturnType<typeof conceptsFor>>();
	const scored: Array<{ hit: KbSearchResult; doc: KbDocument; equivalents: string[] }> = [];

	for (const entry of index.entries) {
		const { doc } = entry;
		if (sourceFilter && doc.sourceId !== sourceFilter) continue;
		if (allowedKinds && !allowedKinds.has(doc.kind)) continue;
		const contains = (term: string) => entry.bodyTf.has(term) || entry.fileSet.has(term);
		if (identifiers.length && !identifiers.some(contains)) continue;
		if (formulas.length && !formulas.some(contains)) continue;
		// 只使用当前资料自己声明的词义，不让同名缩写跨课件影响引用。
		let terms = courseTerms;
		const glossary = doc.sourceId ? index.glossaries.get(doc.sourceId) : undefined;
		if (doc.sourceId && glossary) {
			terms = localTerms.get(doc.sourceId) ?? conceptsFor(glossary);
			localTerms.set(doc.sourceId, terms);
		}
		const equivalents: string[] = [];
		let covered = 0;
		for (const { key, target } of terms.pairs) {
			const translated = glossaryOffset(entry.bodyLower, target) >= 0;
			if (translated) equivalents.push(target);
			if (translated || glossaryOffset(entry.bodyLower, key) >= 0 || glossaryOffset(entry.fileLower, key) >= 0) covered++;
		}
		if (terms.termsOnly && !covered) continue;
		// 可以召回通用定律，但不能用另一组参数的例题冒充题设。
		if (assignments.some(term => entry.assignedVariables.has(values.get(term)!) && !contains(term))) continue;
		const valueMatch = assignments.length > 0 && assignments.every(contains);
		if (assignments.length && !exactTokens.length && !valueMatch && !equivalents.length && !subjectTerms.some(contains)) continue;

		let score = valueMatch ? 4 : 0;
		const matched = new Set(equivalents);
		for (const term of equivalents) {
			score += 5;
			if (glossaryOffset(entry.headingLower, term) >= 0) score += 3;
			if (normalizeForMatch(doc.body.slice(0, 80)).startsWith(term)) score += 3;
		}
		let primaryMatches = 0;
		let currentPrimaryRun = 0;
		let maxPrimaryRun = 0;

		for (const term of q.primary) {
			const tf = entry.bodyTf.get(term) ?? 0;
			const docFreq = index.df.get(term) ?? 0;
			const idf = docFreq > 0 ? idfScore(totalDocs, docFreq) : 0;
			let hit = false;

			if (tf > 0) {
				score += bm25Term(tf, idf, entry.bodyLen, index.avgBodyLen);
				hit = true;
			}
			if (entry.headingSet.has(term)) {
				score += 1.65 * Math.max(0.6, idf);
				hit = true;
			}
			if (entry.fileSet.has(term)) {
				score += 1.15 * Math.max(0.6, idf);
				hit = true;
			}
			if (entry.formulaSet.has(term)) {
				score += 1.35 * Math.max(0.6, idf);
				hit = true;
			}
			if (hit) {
				matched.add(term);
				primaryMatches++;
				currentPrimaryRun++;
				if (currentPrimaryRun > maxPrimaryRun) maxPrimaryRun = currentPrimaryRun;
			} else {
				currentPrimaryRun = 0;
			}
		}

		// 中文单字仅作轻量补分，不让单字淹没精准二元组。
		for (const ch of q.fallback) {
			const tf = entry.bodyTf.get(ch) ?? 0;
			const docFreq = index.df.get(ch) ?? 0;
			if (tf > 0 && docFreq > 0) {
				score += 0.22 * bm25Term(tf, idfScore(totalDocs, docFreq), entry.bodyLen, index.avgBodyLen);
				if (entry.headingSet.has(ch)) score += 0.25;
			}
		}

		if (score <= 0) continue;
		// 长问题只有一个在语料中反复出现的二字词时，避免整本书的通用章节名成为引用。
		if (q.primary.length >= 4 && primaryMatches === 1 && !exactTokens.length && !equivalents.length) {
			const [single] = matched;
			if (single?.length === 2 && (index.df.get(single) ?? 0) >= Math.max(3, totalDocs / 4)) continue;
		}

		// 短语命中与标题短语加权。
		let phraseHits = 0;
		for (const phrase of q.phrases) {
			if (entry.headingLower.includes(phrase)) {
				score += 4.2 + phrase.length * 0.5;
				matched.add(phrase);
				phraseHits++;
			} else if (entry.fileLower.includes(phrase)) {
				score += 2.6 + phrase.length * 0.35;
				matched.add(phrase);
				phraseHits++;
			} else if (entry.bodyLower.includes(phrase)) {
				score += 2.2 + phrase.length * 0.35;
				matched.add(phrase);
				phraseHits++;
			}
		}

		// 同名章节中，正文开头直接解释术语的段落优先于仅在文中提及它的段落。
		if (phraseHits && doc.kind === "资料") {
			const lead = normalizeForMatch(doc.body.slice(0, 80));
			if (q.phrases.some(phrase => lead.startsWith(phrase))) score += 2;
		}

		// 完整查询串精确命中奖励。
		if (rawLower.length >= 3) {
			if (entry.headingLower.includes(rawLower)) score += 6.0;
			else if (entry.bodyLower.includes(rawLower)) score += 4.0;
		}

		// 覆盖率奖励：优先同时覆盖查询中多个实义词的小节。
		if (q.primary.length > 1) {
			const coverage = primaryMatches / q.primary.length;
			score *= 0.8 + 0.55 * coverage;
		}
		if (phraseHits > 1) {
			score += phraseHits * 1.1;
		}
		// 跨语言同样按完整概念计算覆盖率，防止只讲归并排序复杂度的段落挤掉二分查找的复杂度。
		if (terms.pairs.length > 1) score *= 0.5 + covered / terms.pairs.length;

		// 只有零散一个二元组/单字碰撞时视为不相关，返回空而不是给假引用；
		// 连续主词命中（完整中文术语）或较高覆盖率仍可正常召回。
		const primaryCoverage = q.primary.length > 0 ? primaryMatches / q.primary.length : 0;
		const hasSubstantialMatch = exactTokens.length > 0 || valueMatch || phraseHits > 0 || equivalents.length > 0
			|| primaryCoverage >= 0.5
			|| maxPrimaryRun >= 2
			|| (primaryMatches >= 3 && primaryCoverage >= 0.3);
		if (!hasSubstantialMatch) continue;
		// 术语对照表用于找词；另有正文时，优先展示能读到定义或例子的段落。
		const bodyStart = doc.bodyLineStart;
		if (covered && bodyStart && glossary?.rows.has(bodyStart)
			&& doc.body.split("\n").every((line, i) => !line.trim() || glossary.rows.has(bodyStart + i))) {
			score = Math.min(score, 1);
		}

		// 图谱命题出现次数 / 维基页链接数作为温和先验加权。
		if (doc.provenanceCount && doc.provenanceCount > 0) {
			score += Math.min(1.2, doc.provenanceCount * 0.25);
		}

		// 原始资料证据优先于同源派生的维基摘要，确保学生首先看到真实出处与原文摘录。
		if (doc.kind === "资料") score *= 1.25;
		else if (doc.kind === "维基") score *= 0.8;

		// 确定排名和每份资料的上限后再截取正文，避免为整本书的所有候选计算摘录。
		const excerpt = doc.kind === "资料" ? "" : doc.body.slice(0, 260);
		const fileName = doc.filePath ? baseName(doc.filePath) : doc.title;
		const citation = doc.kind === "资料"
			? formatCitation({
				fileName,
				headingPath: doc.headingPath,
				page: doc.page,
				lineStart: doc.lineStart,
				lineEnd: doc.lineEnd,
			})
			: doc.kind === "维基"
				? `wiki/concepts/${doc.wikiSlug}.md`
				: `知识图谱 · ${doc.title}`;

		const detail = doc.kind === "资料"
			? (doc.headingPath && doc.headingPath.length > 0
				? `${citation}`
				: "你导入的资料原文")
			: doc.kind === "维基"
				? "LLM Wiki 概念汇总页"
				: doc.provenanceCount && doc.provenanceCount > 0
					? `在 ${doc.provenanceCount} 次学习里出现过`
					: "知识图谱命题";

		const hit: KbSearchResult = {
			id: doc.id,
			title: doc.title,
			statement: excerpt,
			score: Number(score.toFixed(4)),
			kind: doc.kind,
			detail,
			...(doc.sourceId ? { sourceId: doc.sourceId } : {}),
			...(doc.filePath ? { filePath: doc.filePath } : {}),
			...(doc.headingPath ? { headingPath: doc.headingPath } : {}),
			...(doc.page !== undefined ? { page: doc.page } : {}),
			...(doc.lineStart !== undefined ? { lineStart: doc.lineStart } : {}),
			...(doc.lineEnd !== undefined ? { lineEnd: doc.lineEnd } : {}),
			citation,
			excerpt,
			...(doc.wikiSlug ? { wikiSlug: doc.wikiSlug } : {}),
			matchedTerms: [...matched].slice(0, 10),
		};
		scored.push({ hit, doc, equivalents });
	}

	scored.sort(({ hit: a }, { hit: b }) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

	const selected: KbSearchResult[] = [];
	const perSourceCount = new Map<string, number>();
	const seenTitles = new Set<string>();

	for (const { hit, doc, equivalents } of scored) {
		if (seenTitles.has(hit.id)) continue;
		if (hit.kind === "资料" && hit.sourceId) {
			const count = perSourceCount.get(hit.sourceId) ?? 0;
			if (count >= maxPerSource) continue;
			perSourceCount.set(hit.sourceId, count + 1);
			const terms = equivalents.length ? { ...q, phrases: [...q.phrases, ...equivalents] } : q;
			const line = matchBodyLine(doc, terms, exactTokens);
			if (line !== undefined) hit.matchLine = line;
		}
		if (hit.kind === "资料") {
			const offset = hit.matchLine !== undefined && doc.bodyLineStart !== undefined
				? hit.matchLine - doc.bodyLineStart : 0;
			// 长章节从命中行开始，避免手机上的三行预览被前文挤满。
			const body = offset > 0 && doc.body.length > 240 ? doc.body.split("\n").slice(offset).join("\n") : doc.body;
			hit.excerpt = extractBestExcerpt(body, equivalents.join(" ") || rawQuery, 240);
			hit.statement = hit.excerpt;
		}
		seenTitles.add(hit.id);
		selected.push(hit);
		if (selected.length >= limit) break;
	}

	return selected;
}
