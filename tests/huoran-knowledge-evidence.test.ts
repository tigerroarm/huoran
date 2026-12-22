import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-evidence-"));
const previousDataDir = process.env.LH_DATA_DIR;
process.env.LH_DATA_DIR = root;
const { graphStore } = await import("../src/store/graph.ts");
const { saveNoteText } = await import("../src/server/huoran-note-text.ts");
const { searchKnowledge, knowledgePrompt } = await import("../src/server/huoran-knowledge.ts");
const { searchKnowledgeTool } = await import("../src/agent/tools/knowledge.ts");

after(() => {
	if (previousDataDir === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = previousDataDir;
	fs.rmSync(root, { recursive: true, force: true });
});

const importedAt = "2026-12-22T00:00:00Z";
graphStore.upsertSource({ id: "src_a", filePath: "/synthetic/A/lecture.md", importedAt });
graphStore.upsertSource({ id: "src_b", filePath: "/synthetic/B/lecture.md", importedAt });
graphStore.upsertSource({ id: "src_c", filePath: "/synthetic/C/因果掩码.md", importedAt });
graphStore.upsertSource({ id: "src_d", filePath: "/synthetic/D/课程.md", importedAt });
graphStore.upsertSource({ id: "src_e", filePath: "/synthetic/E/因果掩码.md", importedAt });
saveNoteText("src_a", "课程简介".repeat(100) + "因果掩码只允许访问当前位置以及左侧位置。");
saveNoteText("src_b", "因果掩码在有缓存时需要考虑前缀长度。");
saveNoteText("src_d", "章节一：线性代数。");
saveNoteText("src_e", "这个版本仅是课程安排。");

describe("学习资料的真实证据", () => {
	it("保留同名但独立身份的资料，并返回真正命中的片段", () => {
		const hits = searchKnowledge("什么是因果掩码");
		assert.equal(hits.find((x) => x.id === "src_a")?.evidence, "source-text");
		assert.match(hits.find((x) => x.id === "src_a")?.statement ?? "", /因果掩码只允许/);
		assert.match(hits.find((x) => x.id === "src_b")?.statement ?? "", /考虑前缀长度/);
	});

	it("仅文件名或路径命中不能当原文，没有正文也不能泄露完整路径", () => {
		const hits = searchKnowledge("因果掩码");
		assert.equal(hits.find((x) => x.id === "src_c")?.evidence, "source-name");
		assert.equal(hits.find((x) => x.id === "src_e")?.evidence, "source-name");
		assert.equal(hits.find((x) => x.id === "src_c")?.statement, "因果掩码.md");
		assert.doesNotMatch(hits.find((x) => x.id === "src_e")?.statement ?? "", /课程安排/);
		assert.match(knowledgePrompt("因果掩码"), /不能作为原文证据/);
	});

	it("无相关材料时不伪造证据；真实工具不丢弃命中来源 id 与证据种类", async () => {
		assert.deepEqual(searchKnowledge("火星探测"), []);
		const result = await searchKnowledgeTool(searchKnowledge).execute("call_1", { query: "因果掩码" });
		const payload = result.details as { results: Array<{ id: string; evidence: string }> };
		assert.equal(payload.results.find((x) => x.id === "src_b")?.evidence, "source-text");
		assert.equal(payload.results.find((x) => x.id === "src_c")?.evidence, "source-name");
	});
});
