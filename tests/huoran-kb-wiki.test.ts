import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import {
	chunkMarkdownDocument,
	createKbIndex,
	extractBestExcerpt,
	extractFormulas,
	extractWikiLinks,
	formatCitation,
	searchKbIndex,
	tokenizeQuery,
	type KbRawSource,
} from "../src/core/kb-search.ts";
import { compileWiki, normalizeConceptTitle, wikiSlug } from "../src/core/llm-wiki.ts";
import { searchKnowledgeTool } from "../src/agent/tools/knowledge.ts";

const SAMPLE_SOURCES: KbRawSource[] = [
	{
		sourceId: "src_calc",
		filePath: "notes/01-calculus-derivatives.md",
		importedAt: "2026-12-20T00:00:00.000Z",
		text: [
			"# 微积分：导数与变化率",
			"",
			"## 导言",
			"这是一篇关于函数变化率的基础笔记，包含极限、平均速度与瞬时速度。",
			"",
			"## 割线逼近切线",
			"过点 $(x_0, f(x_0))$ 和 $(x_0+\\Delta x, f(x_0+\\Delta x))$ 的直线叫割线。",
			"割线斜率等于平均变化率：",
			"$$k_{\\text{sec}} = \\frac{f(x_0+\\Delta x)-f(x_0)}{\\Delta x}$$",
			"当 $\\Delta x \\to 0$ 时，割线绕定点转动并无限逼近切线，割线斜率的极限就是切线斜率 $f'(x_0)$。",
			"相关概念：[[线性近似]]。",
			"",
			"## 链式法则",
			"复合函数 $y=f(g(x))$ 求导时，外层对内层求导再乘以内层对 $x$ 的导数：$\\frac{dy}{dx}=f'(g(x))g'(x)$。",
		].join("\n"),
	},
	{
		sourceId: "src_em",
		filePath: "notes/02-electromagnetic-induction.md",
		importedAt: "2026-12-21T00:00:00.000Z",
		text: [
			"# 电磁感应",
			"",
			"## 法拉第电磁感应定律",
			"感应电动势大小与磁通量变化率成正比：",
			"$$E = n \\left|\\frac{\\Delta \\Phi}{\\Delta t}\\right|$$",
			"",
			"## 楞次定律",
			"感应电流的磁场总是要阻碍引起感应电流的磁通量的变化，口诀是「增反减同」。",
			"判断方向三步：1) 确定原磁场方向；2) 判断磁通量增加还是减少；3) 增反减同确定感应磁场方向，再用右手螺旋定则判电流。",
			"注意它和导数变化率一样都在看 $\\Delta \\Phi / \\Delta t$ 的快慢。",
		].join("\n"),
	},
	{
		sourceId: "src_la",
		filePath: "notes/03-linear-algebra-eigen.md",
		importedAt: "2026-12-22T00:00:00.000Z",
		text: [
			"# 线性代数：特征值与特征向量",
			"",
			"## 特征向量几何意义",
			"矩阵 $A$ 作用在普通向量上会同时改变方向和长度；但特征向量 $v$ 满足 $Av = \\lambda v$。",
			"几何上，特征向量在变换后只做拉伸或反向，不改变所在直线方向；特征值 $\\lambda$ 就是伸缩倍数。",
			"详见 [[不存在的页面]]。",
		].join("\n"),
	},
	{
		sourceId: "src_tf",
		filePath: "notes/04-transformer-attention.md",
		importedAt: "2026-12-23T00:00:00.000Z",
		text: [
			"# Transformer 与注意力机制",
			"",
			"## Scaled Dot-Product Attention",
			"缩放点积注意力的公式为：",
			"$$\\text{Attention}(Q,K,V) = \\text{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$",
			"### 为什么除以根号dk",
			"当维度 $d_k$ 很大时，点积 $Q \\cdot K$ 的方差会按 $d_k$ 线性放大，导致数值落入 softmax 饱和区、梯度趋近于零。",
			"除以 $\\sqrt{d_k}$ 可以把方差拉回约 1，让梯度保持稳定，特征向量缩放也便于理解。",
		].join("\n"),
	},
];

describe("无向量 KB 检索引擎：分词、分块与 BM25", () => {
	it("中文疑问词被剔除，数学别名根号与 \\sqrt / d_k 互通", () => {
		const q1 = tokenizeQuery("割线斜率怎么逼近切线");
		assert.ok(q1.primary.includes("割线"));
		assert.ok(q1.primary.includes("斜率"));
		assert.ok(q1.primary.includes("逼近"));
		assert.ok(q1.primary.includes("切线"));
		assert.ok(!q1.primary.includes("怎么"));

		const q2 = tokenizeQuery("Transformer为什么除以根号dk");
		assert.ok(q2.primary.includes("transformer"));
		assert.ok(q2.primary.includes("dk"));
		assert.ok(q2.mathTerms.includes("sqrt"));
		assert.ok(!q2.primary.includes("为什么"));
	});

	it("标题感知分块尊重代码块中的 #，仅在存在分页标记时记录真实页码", () => {
		const md = [
			"--- Page 2 ---",
			"# 第一章 电磁感应",
			"```python",
			"# 这是注释不是标题",
			"flux = 10",
			"```",
			"## 楞次定律",
			"口诀：增反减同。",
			"--- Page 3 ---",
			"### 常见误区",
			"不要把左手定则和右手定则搞混。",
		].join("\n");

		const sections = chunkMarkdownDocument({ sourceId: "src_pdf", filePath: "lecture.pdf", text: md });
		assert.equal(sections.length, 3);
		assert.equal(sections[0]?.page, 2);
		assert.deepEqual(sections[0]?.headingPath, ["第一章 电磁感应"]);
		assert.match(sections[0]?.text ?? "", /# 这是注释不是标题/);
		assert.equal(sections[1]?.page, 2);
		assert.deepEqual(sections[1]?.headingPath, ["第一章 电磁感应", "楞次定律"]);
		assert.equal(sections[2]?.page, 3);
		assert.deepEqual(sections[2]?.headingPath, ["第一章 电磁感应", "楞次定律", "常见误区"]);

		assert.match(
			formatCitation({ fileName: "lecture.pdf", page: 2, headingPath: sections[1]?.headingPath, lineStart: 7, lineEnd: 8 }),
			/lecture\.pdf p\.2 § 楞次定律 \(L7–L8\)/,
		);

		// 普通 Markdown 无分页标记时，绝对不能编造 page
		const plain = chunkMarkdownDocument(SAMPLE_SOURCES[0]!);
		assert.ok(plain.every((s) => s.page === undefined));
	});

	it("提取公式与 [[wikilinks]] 准确", () => {
		const sample = "公式 $\\sqrt{d_k}$ 与 $$E = mc^2$$，见 [[楞次定律]] 和 [[导数|瞬时变化率]]。";
		assert.ok(extractFormulas(sample).some((f) => f.includes("\\sqrt{d_k}")));
		assert.ok(extractFormulas(sample).some((f) => f.includes("E = mc^2")));
		assert.deepEqual(extractWikiLinks(sample), ["楞次定律", "导数"]);
	});

	it("长文本摘录围绕命中词窗口截取，不退回文档开头", () => {
		const text = `${"前面是无关的背景铺垫。".repeat(30)}核心结论：当时间间隔趋近零时，割线斜率无限逼近切线斜率。${"后面是补充练习说明。".repeat(20)}`;
		const excerpt = extractBestExcerpt(text, "割线斜率逼近切线", 120);
		assert.match(excerpt, /割线斜率/);
		assert.match(excerpt, /切线斜率/);
		assert.doesNotMatch(excerpt, /^前面是无关的背景铺垫/);
	});

	it("中文自然语言与公式查询精准命中对应笔记与小节", () => {
		const wiki = compileWiki({ sources: SAMPLE_SOURCES });
		const index = createKbIndex({
			sources: SAMPLE_SOURCES,
			wikiPages: wiki.manifest.concepts.map((c) => ({
				slug: c.slug,
				title: c.title,
				summary: c.summary,
				aliases: c.aliases,
				sourceCount: c.sourceCount,
				backlinkCount: c.backlinks.length,
				relatedTitles: c.relatedConcepts,
			})),
		});

		const cases: Array<{ query: string; file: string; heading: RegExp }> = [
			{ query: "割线斜率怎么逼近切线", file: "01-calculus-derivatives.md", heading: /割线逼近切线/ },
			{ query: "楞次定律增反减同怎么判方向", file: "02-electromagnetic-induction.md", heading: /楞次定律/ },
			{ query: "Transformer为什么除以根号dk", file: "04-transformer-attention.md", heading: /除以根号dk|Attention/ },
			{ query: "特征向量几何意义", file: "03-linear-algebra-eigen.md", heading: /特征向量几何意义/ },
		];

		for (const tc of cases) {
			const hits = searchKbIndex(index, tc.query, { limit: 5, kinds: ["资料"] });
			assert.ok(hits.length > 0, `查询「${tc.query}」应有命中`);
			const top = hits[0]!;
			assert.ok(top.filePath?.endsWith(tc.file), `查询「${tc.query}」top1 应为 ${tc.file}，实际 ${top.filePath}`);
			assert.match(top.citation ?? "", tc.heading, `引用「${top.citation}」应包含目标小节`);
			assert.ok((top.excerpt ?? "").length > 0, "应返回非空摘录");
			assert.equal(top.page, undefined, "无分页标记的 Markdown 不应出现页码");
		}
	});

	it("空语料、空白查询与纯标点查询安全返回空数组", () => {
		const empty = createKbIndex({});
		assert.deepEqual(searchKbIndex(empty, "割线斜率"), []);
		const populated = createKbIndex({ sources: SAMPLE_SOURCES });
		assert.deepEqual(searchKbIndex(populated, "   "), []);
		assert.deepEqual(searchKbIndex(populated, "？？？!!!"), []);
	});

	it("PDF 康熙部首字形在分块与摘录中被干净归一化，同时保留 x² 数学上标", () => {
		const pdfSample: KbRawSource = {
			sourceId: "src_kangxi",
			filePath: "em.pdf",
			text: "--- Page 1 ---\n## 楞次定律⼝诀法\n⽤右⼿螺旋判电流方向，核⼼公式含 x² 与 f(x)。",
		};
		const sections = chunkMarkdownDocument(pdfSample);
		assert.equal(sections[0]?.heading, "楞次定律口诀法");
		assert.match(sections[0]?.text ?? "", /用右手螺旋.*核心公式含 x²/);
		const idx = createKbIndex({ sources: [pdfSample] });
		const hits = searchKbIndex(idx, "楞次定律核心口诀右手", { limit: 3 });
		assert.equal(hits[0]?.page, 1);
		assert.match(hits[0]?.citation ?? "", /em\.pdf p\.1 § 楞次定律口诀法/);
	});
});

describe("LLM Wiki 编译器：索引、概念页、反向链接与 Lint", () => {
	it("编译生成 index.md、source 页、概念页、跨笔记反链与悬空链接报告", () => {
		const wiki = compileWiki({
			sources: SAMPLE_SOURCES,
			propositions: [
				{
					id: "n_1",
					name: "特征向量",
					statement: "特征向量在矩阵乘法下只缩放不旋转。",
					aliases: ["eigenvector"],
					provenanceCount: 3,
					sourceIds: ["src_la"],
				},
			],
			compiledAt: "2026-12-24T12:00:00.000Z",
		});

		assert.equal(wiki.manifest.stats.sourceCount, 4);
		assert.ok(wiki.manifest.stats.conceptCount >= 4);
		assert.match(wiki.indexMarkdown, /# 豁然知识维基/);
		assert.match(wiki.indexMarkdown, /01-calculus-derivatives\.md/);
		assert.ok(wiki.sourcePages.src_calc?.includes("[[链式法则]]") || wiki.sourcePages.src_calc?.includes("[[割线逼近切线]]"));

		// 跨文档提及：04-transformer-attention.md 提到“特征向量”，应建立跨笔记来源
		const eigen = wiki.manifest.concepts.find((c) => c.title === "特征向量");
		assert.ok(eigen, "应生成「特征向量」概念页");
		assert.ok(eigen.sourceCount >= 2, `「特征向量」应聚合多份资料，实际 ${eigen.sourceCount}`);
		assert.ok(eigen.aliases.includes("eigenvector"));
		assert.ok(wiki.conceptPages[eigen.slug]?.includes("来源依据"));

		// 悬空链接检出 [[不存在的页面]]
		assert.ok(wiki.manifest.lint.brokenLinks.some((b) => b.target === "不存在的页面"));
	});

	it("中文概念 slug 安全稳定且不碰撞", () => {
		assert.equal(wikiSlug("Scaled Dot-Product Attention"), "scaled-dot-product-attention");
		assert.match(wikiSlug("楞次定律"), /^c-[0-9a-f]{8}$/);
		assert.notEqual(wikiSlug("楞次定律"), wikiSlug("法拉第电磁感应定律"));
		assert.equal(normalizeConceptTitle("2.1 楞次定律（核心）"), "楞次定律");
		assert.equal(normalizeConceptTitle("为什么除以 $\\sqrt{dk}$"), "为什么除以 √dk");
	});

	it("摘要跳过引用块标签元数据，且过滤含公式追问类噪声概念标题", () => {
		const compiled = compileWiki({
			sources: [
				{
					sourceId: "src_meta",
					filePath: "notes/meta.md",
					text: [
						"# 导数直觉",
						"",
						"> **标签**：#微积分 #导数",
						"> **适用**：高二",
						"",
						"导数衡量的是函数在某一点的瞬时变化率；对于 $2 \\times 2$ 矩阵且 $\\Delta \\Phi \\neq 0$、$x \\approx 1$、$a \\leq b \\geq c$、$\\pm 1$ 都适用。",
						"",
						"## 灵魂拷问：为什么要除以 $\\sqrt{dk}$",
						"防止点积方差随维度线性增大导致 softmax 饱和。",
						"",
						"## 缩放点积注意力",
						"核心机制是将 Q 和 K 的点积按维度平方根缩放。",
					].join("\n"),
				},
			],
		});
		const src = compiled.manifest.sources[0]!;
		assert.doesNotMatch(src.summary, /#微积分|标签|\\(?:times|neq|approx|leq|geq|pm)\b|\b(?:times|neq|approx|leq|geq)\b/);
		assert.match(src.summary, /瞬时变化率/);
		assert.match(src.summary, /2 × 2/);
		assert.match(src.summary, /Δ Φ ≠ 0/);
		assert.match(src.summary, /x ≈ 1/);
		assert.match(src.summary, /a ≤ b ≥ c/);
		assert.match(src.summary, /± 1/);
		assert.ok(compiled.manifest.concepts.some((c) => c.title === "缩放点积注意力"));
		assert.ok(!compiled.manifest.concepts.some((c) => c.title.includes("$") || c.title.includes("灵魂拷问")));
	});
});

describe("Agent search_knowledge 工具：输出真实引用与空结果兜底", () => {
	it("返回 citation、headingPath、excerpt、relatedConcepts 且不编造页码", async () => {
		const tool = searchKnowledgeTool((query) => [
			{
				id: "src_em#s1",
				matchLine: 8,
				title: "02-electromagnetic-induction.md · 楞次定律",
				statement: "口诀是增反减同。",
				excerpt: "感应电流的磁场总是要阻碍引起感应电流的磁通量的变化，口诀是「增反减同」。",
				score: 12.4,
				kind: "资料",
				citation: "02-electromagnetic-induction.md § 楞次定律 (L7–L10)",
				headingPath: ["电磁感应", "楞次定律"],
				matchedTerms: ["楞次", "定律", "增反", "减同"],
				detail: "02-electromagnetic-induction.md § 楞次定律 (L7–L10)",
			},
			{
				id: "wiki:c-12345678",
				title: "楞次定律",
				statement: "跨资料概念汇总",
				score: 9.2,
				kind: "维基",
				wikiSlug: "c-12345678",
				citation: "wiki/concepts/c-12345678.md",
			},
		]);

		const res = await tool.execute("call_1", { query: "楞次定律增反减同" });
		const payload = (res.details as Record<string, unknown>);
		assert.equal(payload.count, 2);
		const results = payload.results as Array<Record<string, unknown>>;
		assert.equal(results[0]?.citation, "02-electromagnetic-induction.md § 楞次定律 (L7–L10)");
		assert.equal(results[0]?.page, undefined);
		const related = payload.relatedConcepts as Array<Record<string, unknown>>;
		assert.equal(related[0]?.slug, "c-12345678");
	});

	it("同名资料按来源区分，只有正文命中可作为原文证据", async () => {
		const index = createKbIndex({ sources: [
			{ sourceId: "title-only", filePath: "/synthetic/a/causal-mask.md", text: "# Chapter 1\n\nThe sky is blue and birds sing." },
			{ sourceId: "real-a", filePath: "/synthetic/b/causal-mask.md", text: "# Chapter 1\n\nA causal mask prevents attention to future tokens." },
			{ sourceId: "real-b", filePath: "/synthetic/c/causal-mask.md", text: "# Chapter 1\n\nA causal mask uses absolute positions." },
		], propositions: [{ id: "p1", name: "causal mask", statement: "A causal mask learning summary." }],
		wikiPages: [{ slug: "w1", title: "causal mask", summary: "Causal mask concept." }] });
		const hits = searchKbIndex(index, "causal mask", { limit: 10 });
		const titleHit = hits.find(hit => hit.sourceId === "title-only")!;
		assert.ok(titleHit, "资料名仍应可检索");
		assert.equal(titleHit.matchLine, undefined);
		assert.match(titleHit.excerpt ?? "", /birds sing/, "保留原有客户端预览");
		const response = await searchKnowledgeTool(() => hits).execute("call", { query: "causal mask" });
		const payload = response.details as { results: Record<string, unknown>[]; note: string };
		const bySource = (id: string) => payload.results.find(r => r.sourceId === id);
		assert.equal(bySource("real-a")?.evidence, "source-text");
		assert.equal(bySource("real-b")?.evidence, "source-text");
		assert.notEqual(bySource("real-a")?.id, bySource("real-b")?.id);
		assert.equal(bySource("title-only")?.evidence, "source-metadata");
		assert.equal(bySource("title-only")?.excerpt, undefined);
		assert.equal(bySource("title-only")?.statement, undefined);
		assert.equal(payload.results.find(r => r.kind === "命题")?.evidence, "derived");
		assert.equal(payload.results.find(r => r.kind === "维基")?.evidence, "derived");
		assert.doesNotMatch(JSON.stringify(payload), /birds sing|\/synthetic\//);
		assert.match(payload.note, /不能当作原文/);
	});

	it("查无结果时给出诚实的兜底提示", async () => {
		const tool = searchKnowledgeTool(() => []);
		const res = await tool.execute("call_2", { query: "量子色动力学渐近自由" });
		const payload = res.details as Record<string, unknown>;
		assert.equal(payload.count, 0);
		assert.match(String(payload.note), /没有直接相关/);
	});
});

describe("服务端集成：隔离 LH_DATA_DIR 下的持久化、Wiki 编译与清理", () => {
	it("保存笔记 → 编译 Wiki → 检索命中 → 删除笔记后自动清理旧页面", () => {
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-kb-test-"));
		try {
			const script = `
				import assert from "node:assert/strict";
				import { saveNoteText, deleteNoteText, searchKnowledge, getWikiManifest, getWikiPage, rebuildWiki, invalidateKnowledgeIndex, stores } from "./src/server/index.ts";

				const srcId = "src_test_em";
				stores.graphStore.upsertSource({
					id: srcId,
					filePath: "physics/02-em.md",
					importedAt: "2026-12-24T00:00:00.000Z",
				});
				saveNoteText(srcId, "# 电磁感应\\n\\n## 楞次定律\\n口诀：增反减同，先判原磁场方向。");
				invalidateKnowledgeIndex();
				const manifest = rebuildWiki("ingest", "physics/02-em.md");
				assert.equal(manifest.stats.sourceCount, 1);
				assert.ok(manifest.stats.conceptCount >= 1);

				const hits = searchKnowledge("楞次定律增反减同怎么判方向", 5);
				assert.ok(hits.length > 0);
				assert.equal(hits[0].filePath, "physics/02-em.md");
				assert.match(hits[0].citation, /02-em\\.md § 楞次定律/);

				const srcPage = getWikiPage("source", srcId);
				assert.ok(srcPage);
				assert.match(srcPage.markdown, /楞次定律/);

				// 路径穿越必须被拒绝
				assert.equal(getWikiPage("source", "../settings"), null);

				deleteNoteText([srcId]);
				stores.graphStore.deleteSources(new Set([srcId]));
				invalidateKnowledgeIndex();
				const after = rebuildWiki("remove", srcId);
				assert.equal(after.stats.sourceCount, 0);
				assert.equal(getWikiPage("source", srcId), null);
				console.log("INTEGRATION_OK");
			`;
			const out = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
				cwd: process.cwd(),
				env: { ...process.env, LH_DATA_DIR: tmpDir, NODE_ENV: "test" },
				encoding: "utf-8",
			});
			assert.match(out, /INTEGRATION_OK/);
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
	});
});
