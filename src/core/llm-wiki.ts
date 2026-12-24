/**
 * 轻量级 LLM Wiki 编译器（Karpathy 三层结构，纯 TypeScript，零幻觉）。
 *
 * 三层结构：
 * 1. Raw Sources（原始资料，只读）：`data/huoran/note-text/*.txt` + 图谱命题。
 * 2. Compiled Wiki（编译后的 Markdown 维基）：`data/huoran/wiki/`
 *    - `index.md`：总目录、概念索引、统计与导航
 *    - `log.md`：只追加的时间线日志（ingest / remove / compile）
 *    - `sources/<sourceId>.md`：单份资料的结构化大纲、公式、命题与双向链接
 *    - `concepts/<slug>.md`：跨资料聚合的概念页、原文摘录与反向链接
 *    - `manifest.json`：给 API / 工具 / UI 直接读取的结构化元数据与巡检结果
 * 3. Schema & Retrieval（检索引擎 + 巡检规则）：`src/core/kb-search.ts`
 *
 * 所有引用、摘录、公式和链接均严格来自真实源文件、真实标题路径和真实图谱命题，
 * 绝不编造页码或未出现在原文中的结论。
 */

import {
	chunkMarkdownDocument,
	cleanHeadingLabel,
	extractBestExcerpt,
	formatCitation,
	type KbPropositionInput,
	type KbRawSource,
	type KbSection,
} from "./kb-search.ts";

export const WIKI_VERSION = 1;

export interface WikiBacklink {
	fromKind: "source" | "concept";
	fromSlug: string;
	fromTitle: string;
	reason: "explicit" | "mention" | "shared-heading" | "proposition";
	citation?: string;
}

export interface WikiSourceEntry {
	slug: string;
	sourceId: string;
	filePath: string;
	fileName: string;
	title: string;
	importedAt?: string;
	sectionCount: number;
	pageCount: number;
	formulaCount: number;
	propositionCount: number;
	headings: string[];
	concepts: string[];
	explicitLinks: string[];
	summary: string;
	backlinks: WikiBacklink[];
}

export interface WikiConceptEvidence {
	sourceId?: string;
	fileName: string;
	headingPath?: string[];
	page?: number;
	lineStart?: number;
	lineEnd?: number;
	citation: string;
	excerpt: string;
	origin: "heading" | "wikilink" | "mention" | "proposition";
}

export interface WikiConceptEntry {
	slug: string;
	title: string;
	aliases: string[];
	summary: string;
	sourceCount: number;
	propositionCount: number;
	evidence: WikiConceptEvidence[];
	formulas: string[];
	relatedConcepts: string[];
	backlinks: WikiBacklink[];
}

export interface WikiLintReport {
	orphanPages: Array<{ kind: "source" | "concept"; slug: string; title: string }>;
	brokenLinks: Array<{ sourceSlug: string; sourceTitle: string; target: string }>;
	unlinkedMentions: Array<{ sourceSlug: string; sourceTitle: string; conceptSlug: string; conceptTitle: string }>;
}

export interface WikiManifest {
	version: number;
	compiledAt: string;
	stats: {
		sourceCount: number;
		sectionCount: number;
		conceptCount: number;
		propositionCount: number;
		linkCount: number;
		orphanCount: number;
		brokenLinkCount: number;
	};
	sources: WikiSourceEntry[];
	concepts: WikiConceptEntry[];
	lint: WikiLintReport;
}

export interface CompiledWiki {
	manifest: WikiManifest;
	indexMarkdown: string;
	sourcePages: Record<string, string>;
	conceptPages: Record<string, string>;
}

// ─── 概念规范化与安全 slug ───────────────────────────────────────────────────

/** 过滤没有独立知识意义的通用章节标题，避免把“小结”“常见误区”建成概念页。 */
const GENERIC_HEADINGS = new Set([
	"概述", "简介", "引言", "前言", "导言", "目录", "背景", "总结", "小结",
	"复习", "回顾", "练习", "习题", "例题", "典型例题", "经典例题", "典型易错题",
	"常见误区", "高频误区", "高频误区清单", "误区清单", "自检清单", "易错点", "易错题",
	"注意事项", "参考", "参考资料", "扩展阅读", "延伸阅读", "附录", "思考题", "自测",
	"自测题", "公式", "核心公式", "推导", "数学推导", "证明", "定义", "性质", "应用",
	"步骤", "标准步骤", "标准计算三步法", "对比", "区别", "结论", "概览", "要点",
	"核心要点", "知识结构", "学习目标", "目标", "直觉", "直觉理解", "前置直觉",
	"几何直觉", "几何画面", "物理意义", "几何意义", "场景", "示例", "例子", "案例",
	"说明", "补充", "备注", "解答", "答案", "解析", "提示", "相关链接", "关联概念",
	"跨主题链接", "跨学科链接", "完整例题", "经典类比", "原话表述", "一句话总结",
	"核心结论", "题型模板", "解题模板", "常用结论", "拓展", "进阶", "灵魂拷问", "核心追问", "关键问题",
	"overview", "introduction", "intro", "summary", "conclusion", "examples",
	"example", "exercises", "exercise", "practice", "references", "appendix",
	"notes", "mistakes", "common mistakes", "faq", "tl;dr",
]);

const LEADING_INDEX_RE = /^(?:第[一二三四五六七八九十百0-9]+[章节讲课部分篇][：:、.\s]*|\d+(?:\.\d+)*[、.)）:：\s]+|[一二三四五六七八九十]+[、.．:：\s]+|[（(][一二三四五六七八九十0-9]+[)）]\s*)/;

function fnv1aHex(input: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return (hash >>> 0).toString(16).padStart(8, "0");
}

/** 生成稳定、文件系统安全且跨概念不碰撞的 slug。 */
export function wikiSlug(title: string): string {
	const cleaned = title.normalize("NFKC").trim().toLowerCase();
	const ascii = cleaned
		.replace(/[\s/\\:：()（）\[\]【】$·•,，。！？!?]+/g, "-")
		.replace(/[^a-z0-9\u3400-\u9fff_-]/g, "")
		.replace(/-+/g, "-")
		.replace(/^-+|-+$/g, "");
	// 对纯 ASCII 使用可读短名；含中文时加 6 位哈希避免截断或编码歧义。
	if (/^[a-z0-9][a-z0-9_-]*$/.test(ascii) && ascii.length <= 48) {
		return ascii;
	}
	const short = fnv1aHex(cleaned).slice(0, 8);
	const readableAscii = ascii.replace(/[^\x00-\x7f]/g, "").replace(/-+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
	return readableAscii ? `${readableAscii}-${short}` : `c-${short}`;
}

function cleanInlineLatex(text: string): string {
	return text
		.replace(/\$([^$]+)\$/g, (_m, inner: string) =>
			inner
				.replace(/\\sqrt\s*\{([^}]+)\}/g, "√$1")
				.replace(/\\sqrt\s+([a-zA-Z0-9_]+)/g, "√$1")
				.replace(/\\(?:text|mathrm|mathbf|mathbb|vec|hat|bar|tilde)\s*\{([^}]+)\}/g, "$1")
				.replace(/\\Delta\b/g, "Δ")
				.replace(/\\delta\b/g, "δ")
				.replace(/\\Phi\b/g, "Φ")
				.replace(/\\phi\b|\\varphi\b/g, "φ")
				.replace(/\\lambda\b/g, "λ")
				.replace(/\\theta\b/g, "θ")
				.replace(/\\omega\b/g, "ω")
				.replace(/\\sigma\b/g, "σ")
				.replace(/\\cdot\b/g, "·")
				.replace(/\\times\b/g, "×")
				.replace(/\\approx\b/g, "≈")
				.replace(/\\(?:neq|ne)\b/g, "≠")
				.replace(/\\(?:leq|le)\b/g, "≤")
				.replace(/\\(?:geq|ge)\b/g, "≥")
				.replace(/\\pm\b/g, "±")
				.replace(/\\infty\b/g, "∞")
				.replace(/\\partial\b/g, "∂")
				.replace(/\\nabla\b/g, "∇")
				.replace(/\\sum\b/g, "∑")
				.replace(/\\int\b/g, "∫")
				.replace(/\\to\b|\\rightarrow\b/g, "→")
				.replace(/[{}]/g, "")
				.replace(/\\([a-zA-Z]+)/g, "$1")
				.replace(/\s+/g, " ")
				.trim(),
		)
		.replace(/\$/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

export function normalizeConceptTitle(raw: string): string {
	let text = cleanInlineLatex(cleanHeadingLabel(raw));
	// 去除前置章节编号（如 "2.1 楞次定律" -> "楞次定律"）。
	text = text.replace(LEADING_INDEX_RE, "").trim();
	// 去除括号里的冗长副标题，保留核心术语（仅当主标题 >= 2 字）。
	const parenSplit = text.match(/^([^（(]{2,32})[（(]([^）)]{1,40})[）)]$/);
	if (parenSplit) {
		text = parenSplit[1]!.trim();
	}
	// 去除末尾冒号/标点。
	text = text.replace(/[：:；;。！？!?]+$/g, "").trim();
	return text;
}

function isUsefulConceptTitle(raw: string): boolean {
	const norm = normalizeConceptTitle(raw);
	if (norm.length < 2 || norm.length > 36) return false;
	if (GENERIC_HEADINGS.has(norm.toLowerCase())) return false;
	if (/^\d+$/.test(norm)) return false;
	if (/^[「『"'].{1,8}[」』"']$/.test(norm)) return false;
	// 跳过带明显问句标点或口语追问的标题（含冒号后的“为什么要/怎么/如何”），保持概念页像百科词条。
	if (/[？?！!]/.test(raw) && norm.length > 12) return false;
	if (/^(?:为什么|为何|怎么|如何|什么是|如果不)/.test(norm)) return false;
	if (/[：:]\s*(?:为什么|为何|怎么|如何|什么是|如果不)/.test(norm)) return false;
	if (/会发生什么$|怎么办$|怎么做$/.test(norm)) return false;
	// 跳过纯符号或纯公式块。
	if (!/[\p{L}\u3400-\u9fff]/u.test(norm)) return false;
	return true;
}

function safeSourceSlug(sourceId: string): string {
	const cleaned = sourceId.replace(/[^A-Za-z0-9_-]/g, "");
	return cleaned.length > 0 ? cleaned.slice(0, 64) : `src-${fnv1aHex(sourceId).slice(0, 8)}`;
}

function baseName(filePath: string): string {
	return filePath.split(/[\\/]/).pop() ?? filePath;
}

function yamlEscape(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function canonicalKey(text: string): string {
	return text.normalize("NFKC").toLowerCase().replace(/[\s·•_/-]+/g, "");
}

function splitConceptCandidates(heading: string): string[] {
	const normalized = normalizeConceptTitle(heading);
	if (!normalized) return [];
	// 支持如 "法拉第定律与楞次定律" 保持整条，同时对带中英文冒号的标题拆出前缀术语。
	const parts = [normalized];
	if (/[：:]/.test(heading)) {
		const left = normalizeConceptTitle(heading.split(/[：:]/)[0] ?? "");
		const right = normalizeConceptTitle(heading.split(/[：:]/).slice(1).join("："));
		if (left && isUsefulConceptTitle(left)) parts.push(left);
		if (right && right.length <= 20 && isUsefulConceptTitle(right)) parts.push(right);
	}
	return [...new Set(parts.filter(isUsefulConceptTitle))];
}

function conceptMatchesText(textLower: string, term: string): boolean {
	const needle = term.normalize("NFKC").toLowerCase();
	if (needle.length < 2) return false;
	// 纯 ASCII 短词用词边界检查，避免 "svd" 误命中 "asvdx" 或 "k" 误命中所有英文单词。
	if (/^[a-z0-9_+-]+$/.test(needle)) {
		if (needle.length <= 2) return false;
		const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i").test(textLower);
	}
	return textLower.includes(needle);
}

function extractSourceSummary(sections: readonly KbSection[], fallback: string): string {
	const metaLineRe = /^(?:>\s*(?:\*\*)?(?:标签|适用|难度|来源|作者|日期|更新|课程|科目|章节|前置|前置知识|关联笔记|相关笔记|关键词|tags?|date|author|course|level)(?:\*\*)?\s*[：:]|(?:\*\*)?(?:科目|前置知识|关联笔记|标签|关键词)(?:\*\*)?\s*[：:]|>\s*#|-\s*(?:\*\*)?[^：:\n]{1,12}(?:\*\*)?[：:].*\]\(\.\/|\s*#[^\s#]|-{3,}\s*$|={3,}\s*$|\*{3,}\s*$)/i;
	for (const section of sections) {
		const lines = section.text.replace(/\r\n/g, "\n").split("\n");
		const proseLines: string[] = [];
		for (const raw of lines) {
			const trimmed = raw.trim();
			if (!trimmed) {
				if (proseLines.length > 0) break;
				continue;
			}
			// 跳过开头引用块里的标签/元信息行、前置知识/关联笔记列表以及独立分割线。
			if (metaLineRe.test(trimmed)) continue;
			// 去掉纯引用前缀与 markdown 链接语法，保留真正的一句话摘要正文。
			const unquoted = trimmed
				.replace(/^>\s*/, "")
				.replace(/^(?:\*\*)?(?:一句话直觉|核心直觉|核心结论|导读|摘要)(?:\*\*)?\s*[：:]\s*/, "")
				.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
				.trim();
			if (/^科目[：:]/.test(unquoted) || /^[-*]\s/.test(unquoted)) continue;
			if (!unquoted || /^(?:#[^\s#]+\s*)+$/.test(unquoted)) continue;
			if (/^\|[\s|:-]+\|$/.test(unquoted) || /^\|/.test(unquoted)) continue;
			proseLines.push(unquoted);
			if (proseLines.join(" ").length >= 120) break;
		}
		const candidate = cleanInlineLatex(proseLines.join(" ").replace(/\*\*/g, "").replace(/\s+/g, " ").trim());
		if (candidate.length >= 12) {
			return candidate.length > 140 ? `${candidate.slice(0, 140).trim()}…` : candidate;
		}
	}
	return fallback;
}

// ─── 编译器主入口 ────────────────────────────────────────────────────────────

export function compileWiki(input: {
	sources: readonly KbRawSource[];
	propositions?: readonly KbPropositionInput[];
	compiledAt?: string;
}): CompiledWiki {
	const compiledAt = input.compiledAt ?? new Date().toISOString();
	const propositions = input.propositions ?? [];

	const sectionsBySource = new Map<string, KbSection[]>();
	const allSections: KbSection[] = [];
	for (const source of input.sources) {
		const sections = chunkMarkdownDocument(source);
		sectionsBySource.set(source.sourceId, sections);
		allSections.push(...sections);
	}

	// Step 1: 收集候选概念（来源：显式 [[wikilinks]]、H1–H3 标题、图谱命题名）。
	interface ConceptDraft {
		key: string;
		slug: string;
		title: string;
		aliases: Set<string>;
		evidence: WikiConceptEvidence[];
		formulas: Set<string>;
		sourceSlugs: Set<string>;
		propositionIds: Set<string>;
		explicitFromSources: Set<string>;
	}

	const conceptMap = new Map<string, ConceptDraft>();
	const aliasToKey = new Map<string, string>();
	const usedSlugs = new Map<string, string>();

	const ensureConcept = (rawTitle: string): ConceptDraft | null => {
		const title = normalizeConceptTitle(rawTitle);
		if (!title) return null;
		const key = canonicalKey(title);
		if (!key) return null;
		const existingKey = aliasToKey.get(key) ?? (conceptMap.has(key) ? key : undefined);
		if (existingKey) {
			const existing = conceptMap.get(existingKey)!;
			if (title !== existing.title) existing.aliases.add(title);
			return existing;
		}
		let slug = wikiSlug(title);
		const owner = usedSlugs.get(slug);
		if (owner && owner !== key) {
			slug = `${slug}-${fnv1aHex(title).slice(0, 4)}`;
		}
		usedSlugs.set(slug, key);
		const draft: ConceptDraft = {
			key,
			slug,
			title,
			aliases: new Set<string>(),
			evidence: [],
			formulas: new Set<string>(),
			sourceSlugs: new Set<string>(),
			propositionIds: new Set<string>(),
			explicitFromSources: new Set<string>(),
		};
		conceptMap.set(key, draft);
		aliasToKey.set(key, key);
		return draft;
	};

	const sourceMetaById = new Map<string, { slug: string; fileName: string; title: string }>();
	for (const source of input.sources) {
		const sections = sectionsBySource.get(source.sourceId) ?? [];
		const fileName = baseName(source.filePath);
		const docTitle = sections[0]?.docTitle ?? fileName.replace(/\.(md|markdown|mdx|txt|pdf)$/i, "");
		sourceMetaById.set(source.sourceId, { slug: safeSourceSlug(source.sourceId), fileName, title: docTitle });
	}

	// 从标题与显式 [[wikilinks]] 创建概念。
	for (const section of allSections) {
		const srcMeta = sourceMetaById.get(section.sourceId);
		if (!srcMeta) continue;
		const citation = formatCitation({
			fileName: section.fileName,
			headingPath: section.headingPath,
			page: section.page,
			lineStart: section.lineStart,
			lineEnd: section.lineEnd,
		});

		if (section.level >= 2 && section.level <= 3) {
			for (const candidate of splitConceptCandidates(section.heading)) {
				const concept = ensureConcept(candidate);
				if (!concept) continue;
				concept.sourceSlugs.add(srcMeta.slug);
				for (const f of section.formulas.slice(0, 6)) concept.formulas.add(f);
				concept.evidence.push({
					sourceId: section.sourceId,
					fileName: section.fileName,
					headingPath: section.headingPath,
					...(section.page !== undefined ? { page: section.page } : {}),
					lineStart: section.lineStart,
					lineEnd: section.lineEnd,
					citation,
					excerpt: extractBestExcerpt(section.text, candidate, 180),
					origin: "heading",
				});
			}
		}

		for (const rawLink of section.wikiLinks) {
			const cleaned = normalizeConceptTitle(rawLink);
			if (!cleaned || cleaned.length < 2) continue;
			const lk = canonicalKey(cleaned);
			const targetIsSource = [...sourceMetaById.values()].some(
				(m) => canonicalKey(m.fileName.replace(/\.(md|markdown|mdx|txt|pdf)$/i, "")) === lk
					|| canonicalKey(m.title) === lk,
			);
			if (targetIsSource) continue;
			// 先不凭空为悬空 [[link]] 建概念页；稍后若已由标题/命题建立则挂接证据，否则报为 brokenLinks。
		}
	}

	// 从图谱命题创建/补充概念。
	for (const prop of propositions) {
		if (!prop.name || !isUsefulConceptTitle(prop.name)) continue;
		const concept = ensureConcept(prop.name);
		if (!concept) continue;
		concept.propositionIds.add(prop.id);
		for (const alias of prop.aliases ?? []) {
			const trimmed = alias.trim();
			if (trimmed.length >= 2 && trimmed.length <= 36 && trimmed !== concept.title) {
				concept.aliases.add(trimmed);
				const ak = canonicalKey(trimmed);
				if (!aliasToKey.has(ak)) aliasToKey.set(ak, concept.key);
			}
		}
		for (const sid of prop.sourceIds ?? []) {
			const srcMeta = sourceMetaById.get(sid);
			if (srcMeta) concept.sourceSlugs.add(srcMeta.slug);
		}
		concept.evidence.push({
			fileName: "知识图谱",
			citation: `知识图谱 · ${prop.name}`,
			excerpt: prop.statement.slice(0, 220),
			origin: "proposition",
		});
	}

	// Step 2: 跨文档扫描概念提及（构建反向链接 & 发现 unlinked mentions）。
	const sourceConcepts = new Map<string, Set<string>>();
	const sourceBacklinks = new Map<string, WikiBacklink[]>();
	const conceptBacklinks = new Map<string, WikiBacklink[]>();
	const brokenLinks: WikiLintReport["brokenLinks"] = [];
	const unlinkedMentions: WikiLintReport["unlinkedMentions"] = [];
	const seenUnlinked = new Set<string>();

	const pushBacklink = (target: Map<string, WikiBacklink[]>, key: string, link: WikiBacklink) => {
		const list = target.get(key) ?? [];
		const exists = list.some((b) => b.fromKind === link.fromKind && b.fromSlug === link.fromSlug && b.reason === link.reason);
		if (!exists) {
			list.push(link);
			target.set(key, list);
		}
	};

	const knownSourceLookup = new Map<string, { slug: string; title: string }>();
	for (const meta of sourceMetaById.values()) {
		knownSourceLookup.set(canonicalKey(meta.fileName), { slug: meta.slug, title: meta.title });
		knownSourceLookup.set(canonicalKey(meta.fileName.replace(/\.(md|markdown|mdx|txt|pdf)$/i, "")), { slug: meta.slug, title: meta.title });
		knownSourceLookup.set(canonicalKey(meta.title), { slug: meta.slug, title: meta.title });
	}

	for (const source of input.sources) {
		const srcMeta = sourceMetaById.get(source.sourceId)!;
		const sections = sectionsBySource.get(source.sourceId) ?? [];
		const fullLower = source.text.normalize("NFKC").toLowerCase();
		const linkedConceptKeys = new Set<string>();
		const explicitLinks = new Set<string>();

		for (const section of sections) {
			for (const rawLink of section.wikiLinks) {
				explicitLinks.add(rawLink);
				const lk = canonicalKey(normalizeConceptTitle(rawLink));
				const srcTarget = knownSourceLookup.get(lk);
				if (srcTarget && srcTarget.slug !== srcMeta.slug) {
					pushBacklink(sourceBacklinks, srcTarget.slug, {
						fromKind: "source",
						fromSlug: srcMeta.slug,
						fromTitle: srcMeta.title,
						reason: "explicit",
						citation: formatCitation({
							fileName: section.fileName,
							headingPath: section.headingPath,
							page: section.page,
							lineStart: section.lineStart,
							lineEnd: section.lineEnd,
						}),
					});
					continue;
				}
				const conceptKey = aliasToKey.get(lk);
				if (conceptKey) {
					const targetConcept = conceptMap.get(conceptKey)!;
					targetConcept.sourceSlugs.add(srcMeta.slug);
					targetConcept.explicitFromSources.add(srcMeta.slug);
					for (const f of section.formulas.slice(0, 4)) targetConcept.formulas.add(f);
					targetConcept.evidence.push({
						sourceId: section.sourceId,
						fileName: section.fileName,
						headingPath: section.headingPath,
						...(section.page !== undefined ? { page: section.page } : {}),
						lineStart: section.lineStart,
						lineEnd: section.lineEnd,
						citation: formatCitation({
							fileName: section.fileName,
							headingPath: section.headingPath,
							page: section.page,
							lineStart: section.lineStart,
							lineEnd: section.lineEnd,
						}),
						excerpt: extractBestExcerpt(section.text, rawLink, 180),
						origin: "wikilink",
					});
					continue;
				}
				if (!srcTarget) {
					brokenLinks.push({ sourceSlug: srcMeta.slug, sourceTitle: srcMeta.title, target: rawLink });
				}
			}
		}

		for (const concept of conceptMap.values()) {
			const terms = [concept.title, ...concept.aliases];
			const matchedTerm = terms.find((t) => conceptMatchesText(fullLower, t));
			if (!matchedTerm) continue;

			const alreadyFromSource = concept.sourceSlugs.has(srcMeta.slug);
			const explicitlyLinked = concept.explicitFromSources.has(srcMeta.slug);
			linkedConceptKeys.add(concept.key);

			if (!alreadyFromSource) {
				concept.sourceSlugs.add(srcMeta.slug);
				const bestSection = sections.find((sec) => conceptMatchesText(sec.text.normalize("NFKC").toLowerCase(), matchedTerm));
				if (bestSection) {
					const citation = formatCitation({
						fileName: bestSection.fileName,
						headingPath: bestSection.headingPath,
						page: bestSection.page,
						lineStart: bestSection.lineStart,
						lineEnd: bestSection.lineEnd,
					});
					concept.evidence.push({
						sourceId: source.sourceId,
						fileName: bestSection.fileName,
						headingPath: bestSection.headingPath,
						...(bestSection.page !== undefined ? { page: bestSection.page } : {}),
						lineStart: bestSection.lineStart,
						lineEnd: bestSection.lineEnd,
						citation,
						excerpt: extractBestExcerpt(bestSection.text, matchedTerm, 180),
						origin: "mention",
					});
				}
			}

			pushBacklink(conceptBacklinks, concept.key, {
				fromKind: "source",
				fromSlug: srcMeta.slug,
				fromTitle: srcMeta.title,
				reason: explicitlyLinked ? "explicit" : alreadyFromSource ? "shared-heading" : "mention",
			});

			if (!explicitlyLinked && !alreadyFromSource) {
				const uKey = `${srcMeta.slug}->${concept.slug}`;
				if (!seenUnlinked.has(uKey)) {
					seenUnlinked.add(uKey);
					unlinkedMentions.push({
						sourceSlug: srcMeta.slug,
						sourceTitle: srcMeta.title,
						conceptSlug: concept.slug,
						conceptTitle: concept.title,
					});
				}
			}
		}

		sourceConcepts.set(srcMeta.slug, linkedConceptKeys);
	}

	// 计算概念与概念间的共现关系（同一源文档共现即可双向链接）及跨资料反向链接。
	const conceptRelated = new Map<string, Set<string>>();
	for (const concept of conceptMap.values()) {
		conceptRelated.set(concept.key, new Set<string>());
	}
	for (const [srcSlug, keys] of sourceConcepts.entries()) {
		const list = [...keys];
		for (let i = 0; i < list.length; i++) {
			for (let j = i + 1; j < list.length; j++) {
				const a = list[i]!;
				const b = list[j]!;
				conceptRelated.get(a)?.add(b);
				conceptRelated.get(b)?.add(a);
			}
		}
		// 若源文档共享概念，也记一条轻量的源间回链（最多避免完全图爆炸）。
		const srcMeta = [...sourceMetaById.values()].find((m) => m.slug === srcSlug);
		if (!srcMeta) continue;
		for (const other of input.sources) {
			const otherMeta = sourceMetaById.get(other.sourceId)!;
			if (otherMeta.slug === srcSlug) continue;
			const otherKeys = sourceConcepts.get(otherMeta.slug);
			if (!otherKeys) continue;
			const shared = list.find((k) => otherKeys.has(k) && (conceptMap.get(k)?.sourceSlugs.size ?? 0) >= 2);
			if (shared) {
				pushBacklink(sourceBacklinks, otherMeta.slug, {
					fromKind: "source",
					fromSlug: srcMeta.slug,
					fromTitle: srcMeta.title,
					reason: "mention",
				});
			}
		}
	}

	// 去重并排序每个概念的证据条目。
	const dedupeEvidence = (items: WikiConceptEvidence[]): WikiConceptEvidence[] => {
		const rank: Record<WikiConceptEvidence["origin"], number> = {
			wikilink: 0,
			heading: 1,
			proposition: 2,
			mention: 3,
		};
		const sorted = [...items].sort((a, b) => rank[a.origin] - rank[b.origin]);
		const out: WikiConceptEvidence[] = [];
		const seen = new Set<string>();
		for (const ev of sorted) {
			const key = `${ev.citation}:${ev.excerpt.slice(0, 48)}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(ev);
			if (out.length >= 10) break;
		}
		return out;
	};

	const concepts: WikiConceptEntry[] = [...conceptMap.values()]
		.map((draft) => {
			const evidence = dedupeEvidence(draft.evidence);
			const relatedSlugs = [...(conceptRelated.get(draft.key) ?? [])]
				.map((k) => conceptMap.get(k)!)
				.filter(Boolean)
				.sort((a, b) => b.sourceSlugs.size - a.sourceSlugs.size || a.title.localeCompare(b.title, "zh-CN"))
				.slice(0, 8)
				.map((c) => c.title);

			const summary = evidence[0]?.excerpt ?? `与「${draft.title}」相关的跨笔记概念汇总。`;
			return {
				slug: draft.slug,
				title: draft.title,
				aliases: [...draft.aliases].slice(0, 8),
				summary,
				sourceCount: draft.sourceSlugs.size,
				propositionCount: draft.propositionIds.size,
				evidence,
				formulas: [...draft.formulas].slice(0, 8),
				relatedConcepts: relatedSlugs,
				backlinks: conceptBacklinks.get(draft.key) ?? [],
			};
		})
		.sort((a, b) => b.sourceCount - a.sourceCount || b.propositionCount - a.propositionCount || a.title.localeCompare(b.title, "zh-CN"));

	// 生成源文档清单。
	const sources: WikiSourceEntry[] = input.sources.map((source) => {
		const meta = sourceMetaById.get(source.sourceId)!;
		const sections = sectionsBySource.get(source.sourceId) ?? [];
		const pageNums = new Set(sections.map((s) => s.page).filter((p): p is number => typeof p === "number"));
		const formulas = new Set<string>();
		const explicitLinks = new Set<string>();
		for (const s of sections) {
			for (const f of s.formulas) formulas.add(f);
			for (const l of s.wikiLinks) explicitLinks.add(l);
		}
		const conceptTitles = [...(sourceConcepts.get(meta.slug) ?? [])]
			.map((k) => conceptMap.get(k)?.title)
			.filter((t): t is string => Boolean(t));
		const propCount = propositions.filter((p) => p.sourceIds?.includes(source.sourceId)).length;
		const summary = extractSourceSummary(sections, meta.fileName);

		return {
			slug: meta.slug,
			sourceId: source.sourceId,
			filePath: source.filePath,
			fileName: meta.fileName,
			title: meta.title,
			...(source.importedAt ? { importedAt: source.importedAt } : {}),
			sectionCount: sections.length,
			pageCount: pageNums.size,
			formulaCount: formulas.size,
			propositionCount: propCount,
			headings: sections
				.filter((s) => s.level >= 1 && s.level <= 3)
				.map((s) => `${"  ".repeat(Math.max(0, s.level - 1))}${s.heading} (L${s.lineStart}–L${s.lineEnd})`)
				.slice(0, 40),
			concepts: conceptTitles.slice(0, 20),
			explicitLinks: [...explicitLinks].slice(0, 20),
			summary,
			backlinks: sourceBacklinks.get(meta.slug) ?? [],
		};
	}).sort((a, b) => a.fileName.localeCompare(b.fileName, "zh-CN"));

	// Step 3: 生成 Markdown 页面。
	const sourcePages: Record<string, string> = {};
	for (const entry of sources) {
		const sections = sectionsBySource.get(entry.sourceId) ?? [];
		const formulas = [...new Set(sections.flatMap((s) => s.formulas))].slice(0, 12);
		const linkedProps = propositions.filter((p) => p.sourceIds?.includes(entry.sourceId));

		const lines: string[] = [
			"---",
			`kind: source`,
			`id: ${yamlEscape(entry.sourceId)}`,
			`title: ${yamlEscape(entry.title)}`,
			`filePath: ${yamlEscape(entry.filePath)}`,
			...(entry.importedAt ? [`importedAt: ${yamlEscape(entry.importedAt)}`] : []),
			`sections: ${entry.sectionCount}`,
			...(entry.pageCount > 0 ? [`pages: ${entry.pageCount}`] : []),
			`compiledAt: ${yamlEscape(compiledAt)}`,
			"---",
			"",
			`# ${entry.title}`,
			"",
			`> 来源文件：\`${entry.fileName}\`${entry.pageCount > 0 ? ` · 共 ${entry.pageCount} 页` : ""} · ${entry.sectionCount} 个小节 · ${entry.formulaCount} 条公式`,
			"",
			entry.summary,
			"",
			"## 结构大纲",
			"",
		];
		if (entry.headings.length > 0) {
			for (const h of entry.headings) lines.push(`- ${h}`);
		} else {
			lines.push("- （无 Markdown 标题层级）");
		}
		if (formulas.length > 0) {
			lines.push("", "## 关键公式", "");
			for (const f of formulas) {
				const rendered = f.startsWith("$$") ? f : `$${f}$`;
				lines.push(`- ${rendered}`);
			}
		}
		if (linkedProps.length > 0) {
			lines.push("", "## 图谱命题", "");
			for (const p of linkedProps) {
				lines.push(`- **${p.name}**：${p.statement}`);
			}
		}
		if (entry.concepts.length > 0) {
			lines.push("", "## 关联概念", "");
			lines.push(entry.concepts.map((c) => `[[${c}]]`).join(" · "));
		}
		if (entry.backlinks.length > 0) {
			lines.push("", "## 反向链接", "");
			for (const bl of entry.backlinks) {
				lines.push(`- [[${bl.fromTitle}]]（${bl.reason === "explicit" ? "显式引用" : "共享概念"}）`);
			}
		}
		sourcePages[entry.slug] = lines.join("\n").trimEnd() + "\n";
	}

	const conceptPages: Record<string, string> = {};
	for (const concept of concepts) {
		const lines: string[] = [
			"---",
			`kind: concept`,
			`slug: ${yamlEscape(concept.slug)}`,
			`title: ${yamlEscape(concept.title)}`,
			`sources: ${concept.sourceCount}`,
			`propositions: ${concept.propositionCount}`,
			`compiledAt: ${yamlEscape(compiledAt)}`,
			"---",
			"",
			`# ${concept.title}`,
			"",
			...(concept.aliases.length > 0 ? [`> 别名：${concept.aliases.join(" / ")}`, ""] : []),
			concept.summary,
			"",
			"## 来源依据",
			"",
		];
		for (const ev of concept.evidence) {
			const tag = ev.origin === "wikilink" ? "显式引用" : ev.origin === "heading" ? "小节标题" : ev.origin === "proposition" ? "图谱命题" : "跨文提及";
			lines.push(`- **[${tag}] \`${ev.citation}\`**：${ev.excerpt}`);
		}
		if (concept.formulas.length > 0) {
			lines.push("", "## 相关公式", "");
			for (const f of concept.formulas) {
				const rendered = f.startsWith("$$") ? f : `$${f}$`;
				lines.push(`- ${rendered}`);
			}
		}
		if (concept.relatedConcepts.length > 0) {
			lines.push("", "## 相关概念", "");
			lines.push(concept.relatedConcepts.map((c) => `[[${c}]]`).join(" · "));
		}
		if (concept.backlinks.length > 0) {
			lines.push("", "## 反向链接", "");
			for (const bl of concept.backlinks) {
				lines.push(`- \`${bl.fromTitle}\`（${bl.reason === "explicit" ? "显式引用" : bl.reason === "shared-heading" ? "本节定义" : "正文提及"}）`);
			}
		}
		conceptPages[concept.slug] = lines.join("\n").trimEnd() + "\n";
	}

	// Step 4: Lint 报告。
	const orphanPages: WikiLintReport["orphanPages"] = [];
	for (const s of sources) {
		if (s.backlinks.length === 0 && s.concepts.length === 0) {
			orphanPages.push({ kind: "source", slug: s.slug, title: s.title });
		}
	}
	for (const c of concepts) {
		if (c.backlinks.length === 0 && c.propositionCount === 0) {
			orphanPages.push({ kind: "concept", slug: c.slug, title: c.title });
		}
	}

	const lint: WikiLintReport = {
		orphanPages,
		brokenLinks: brokenLinks.slice(0, 50),
		unlinkedMentions: unlinkedMentions.slice(0, 50),
	};

	const totalLinks = sources.reduce((acc, s) => acc + s.backlinks.length, 0)
		+ concepts.reduce((acc, c) => acc + c.backlinks.length, 0);

	const manifest: WikiManifest = {
		version: WIKI_VERSION,
		compiledAt,
		stats: {
			sourceCount: sources.length,
			sectionCount: allSections.length,
			conceptCount: concepts.length,
			propositionCount: propositions.length,
			linkCount: totalLinks,
			orphanCount: orphanPages.length,
			brokenLinkCount: lint.brokenLinks.length,
		},
		sources,
		concepts,
		lint,
	};

	// Step 5: 生成总索引 index.md。
	const indexLines: string[] = [
		"# 豁然知识维基（LLM Wiki Index）",
		"",
		`> 编译时间：${compiledAt.slice(0, 19).replace("T", " ")} UTC · 资料 ${manifest.stats.sourceCount} 份 · 小节 ${manifest.stats.sectionCount} 个 · 概念页 ${manifest.stats.conceptCount} 页 · 命题 ${manifest.stats.propositionCount} 条 · 链接 ${manifest.stats.linkCount} 条`,
		"",
		"## 资料索引",
		"",
	];
	if (sources.length === 0) {
		indexLines.push("_暂未导入资料。前往「知识地图」导入 Markdown / TXT / PDF 笔记后会自动编译。_");
	} else {
		for (const s of sources) {
			indexLines.push(`- [${s.title}](./sources/${s.slug}.md) — \`${s.fileName}\`（${s.sectionCount} 节${s.pageCount > 0 ? `，${s.pageCount} 页` : ""}，${s.concepts.length} 概念）：${s.summary.slice(0, 80)}`);
		}
	}
	indexLines.push("", "## 概念索引", "");
	if (concepts.length === 0) {
		indexLines.push("_暂无概念页。_");
	} else {
		for (const c of concepts.slice(0, 80)) {
			indexLines.push(`- [${c.title}](./concepts/${c.slug}.md)（${c.sourceCount} 份资料${c.propositionCount > 0 ? `，${c.propositionCount} 命题` : ""}）：${c.summary.slice(0, 80)}`);
		}
	}
	if (orphanPages.length > 0 || lint.brokenLinks.length > 0 || lint.unlinkedMentions.length > 0) {
		indexLines.push(
			"",
			"## 巡检摘要（Lint）",
			"",
			`- 孤立页面：${orphanPages.length}`,
			`- 悬空链接：${lint.brokenLinks.length}`,
			`- 可补双链提及：${lint.unlinkedMentions.length}`,
		);
	}

	return {
		manifest,
		indexMarkdown: indexLines.join("\n").trimEnd() + "\n",
		sourcePages,
		conceptPages,
	};
}
