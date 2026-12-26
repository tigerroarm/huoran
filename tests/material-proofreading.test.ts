import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { after, it } from "node:test";

// 在加载服务端模块前隔离数据目录与配置；测试全程离线，不启动真实 OCR/转写工具。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-material-proofreading-"));
const dataDir = path.join(root, "data");
const materialsDir = path.join(dataDir, "huoran", "materials");
const previousEnv = new Map<string, string | undefined>();
for (const key of ["LH_DATA_DIR", "LH_AUTH_FILE", "LH_PUBLIC_DEMO"]) {
	previousEnv.set(key, process.env[key]);
}
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
delete process.env.LH_PUBLIC_DEMO;

let networkCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
	networkCalls++;
	throw new Error("Unexpected network in material proofreading tests");
};

const { GET, PATCH, DELETE } = await import("../app/api/huoran/materials/route.ts");
const { POST: outlinePOST } = await import("../app/api/huoran/materials/outline/route.ts");
const {
	MAX_MATERIAL_PATCH_BODY_BYTES,
	MAX_MATERIAL_TEXT_BYTES,
	importLearningMaterial,
	listLearningMaterials,
	readLearningMaterial,
} = await import("../src/server/learning-materials.ts");
const { OCR_REVIEW_NOTICE, TRANSCRIPT_REVIEW_NOTICE } = await import("../src/server/material-media.ts");
const {
	invalidateKnowledgeIndex,
	knowledgePrompt,
	knowledgeStats,
	searchKnowledge,
} = await import("../src/server/huoran-knowledge.ts");
const { generateMaterialOutline, MaterialOutlineError } = await import("../src/server/material-outline.ts");
const { generatePracticeQuestion, questionSource } = await import("../src/server/learning-generation.ts");
const { LearningError } = await import("../src/server/learning-session.ts");
const { LearningLedger, learningFile } = await import("../src/store/learning.ts");
import type { LearningCourse, LearningTopic } from "../src/core/learning.ts";
const { learningPost } = await import("../src/server/learning-http.ts");

after(() => {
	globalThis.fetch = originalFetch;
	invalidateKnowledgeIndex();
	for (const [key, value] of previousEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

interface PublicMaterial {
	id: string;
	title: string;
	size: number;
	sections: Array<{ title: string; line: number; page?: number }>;
	kind?: "image" | "video" | "pdf";
	revision?: string;
	needsReview?: boolean;
}

interface MaterialResponse {
	sourceRevision?: string;
	material?: PublicMaterial;
	text?: string;
	error?: string;
}

let idCounter = 0;
function nextId(): string {
	idCounter += 1;
	return `mat_${idCounter.toString(16).padStart(24, "0")}`;
}

function seedMedia(options: {
	kind: "image" | "video";
	text: string;
	original?: Buffer;
	revision?: string;
	title?: string;
	id?: string;
}): { id: string; directory: string; original: Buffer; revision: string } {
	const id = options.id ?? nextId();
	const directory = path.join(materialsDir, id);
	fs.mkdirSync(directory, { recursive: true });
	const original = options.original ?? Buffer.from("original-media-bytes");
	const title = options.title ?? (options.kind === "image" ? "板书照片" : "课程视频");
	const revision = options.revision ?? `rev_${"a".repeat(24)}`;
	const meta = {
		version: 1,
		id,
		title,
		fileName: options.kind === "image" ? "板书.png" : "课程.mp4",
		kind: options.kind,
		size: original.length,
		createdAt: "2026-12-01T00:00:00.000Z",
		sections: [{ title, line: 1 }],
		revision,
	};
	fs.writeFileSync(path.join(directory, "meta.json"), JSON.stringify(meta, null, "\t"));
	fs.writeFileSync(path.join(directory, "text.md"), options.text);
	fs.writeFileSync(path.join(directory, "original"), original);
	return { id, directory, original, revision };
}

function seedScannedPdf(options: { text: string; title?: string }): { id: string; revision: string } {
	const id = nextId();
	const directory = path.join(materialsDir, id);
	fs.mkdirSync(directory, { recursive: true });
	const original = Buffer.from("%PDF-fixture");
	const title = options.title ?? "扫描讲义";
	const revision = `rev_${id.slice(4, 28)}`;
	const meta = {
		version: 1,
		id,
		title,
		fileName: "扫描讲义.pdf",
		kind: "pdf",
		size: original.length,
		createdAt: "2026-12-01T00:00:00.000Z",
		sections: [{ title, line: 1 }],
		pdfOcr: { pageCount: 2 },
		revision,
	};
	fs.writeFileSync(path.join(directory, "meta.json"), JSON.stringify(meta, null, "\t"));
	fs.writeFileSync(path.join(directory, "text.md"), options.text);
	fs.writeFileSync(path.join(directory, "original"), original);
	return { id, revision };
}

function patchRequest(body: unknown, raw?: string): Request {
	return new Request("http://localhost/api/huoran/materials", {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: raw ?? JSON.stringify(body),
	});
}

async function callPatch(body: unknown, raw?: string) {
	const response = await PATCH(patchRequest(body, raw));
	let parsed: MaterialResponse;
	try {
		parsed = await response.json() as MaterialResponse;
	} catch {
		parsed = {};
	}
	return { response, body: parsed };
}

function getMaterials(query = ""): Promise<Response> {
	return GET(new Request(`http://localhost/api/huoran/materials${query}`));
}

async function getDetail(id: string) {
	const response = await getMaterials(`?id=${encodeURIComponent(id)}`);
	return { response, body: await response.json() as MaterialResponse };
}

async function createCourse(sourceId: string, topics: string[]) {
	const response = await learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			action: "create",
			course: { title: "校对测试课程", goal: "核对资料", minutes: 25, sourceId, topics },
		}),
	}));
	const body = await response.json() as { courseId?: string; error?: string };
	assert.equal(response.status, 200, body.error);
	assert.ok(body.courseId);
	return body.courseId;
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

it("图片校对：返回媒体元数据，PATCH 只去结构化提示行，保留原件/初始提取/课程关联并允许再次编辑", async () => {
	const initialRevision = `rev_${"b".repeat(24)}`;
	const initialText = `${OCR_REVIEW_NOTICE}\n\n原始 OCR 正文`;
	const original = Buffer.from([0, 1, 2, 255, 7]);
	const seeded = seedMedia({ kind: "image", text: initialText, original, revision: initialRevision });

	const list = await (await getMaterials()).json() as { materials: PublicMaterial[] };
	const listed = list.materials.find((item) => item.id === seeded.id);
	assert.ok(listed);
	assert.equal(listed.kind, "image");
	assert.equal(listed.revision, initialRevision);
	assert.equal(listed.needsReview, true);
	assert.equal(listed.revision?.includes(dataDir), false, "revision 不得暴露路径");
	const detail = await getDetail(seeded.id);
	assert.equal(detail.response.status, 200);
	assert.equal(detail.body.material?.kind, "image");
	assert.equal(detail.body.material?.revision, initialRevision);
	assert.equal(detail.body.sourceRevision, initialRevision);
	assert.equal(detail.body.material?.needsReview, true);
	assert.equal(detail.body.text, initialText);

	const courseId = await createCourse(seeded.id, ["第一版核对正文"]);
	const metaBefore = fs.readFileSync(path.join(seeded.directory, "meta.json"), "utf8");
	const initialExtractionBefore = fs.readFileSync(path.join(seeded.directory, "text.md"), "utf8");

	const firstText = "第一版核对正文\n\n> 待核对：这是正文引用而不是系统提示\n\n保留第二段。";
	const first = await callPatch({
		id: seeded.id,
		revision: initialRevision,
		text: `${OCR_REVIEW_NOTICE}\n\n${firstText}`,
	});
	assert.equal(first.response.status, 200, first.body.error);
	assert.equal(first.body.text, firstText, "只移除结构化提示行，正文与引用式正文完整保留");
	assert.equal(first.body.material?.kind, "image");
	assert.equal(first.body.material?.needsReview, false);
	assert.ok(first.body.material?.revision);
	assert.notEqual(first.body.material.revision, initialRevision);
	assert.equal(fs.readFileSync(path.join(seeded.directory, "text.md"), "utf8"), initialExtractionBefore);
	assert.equal(fs.readFileSync(path.join(seeded.directory, "meta.json"), "utf8"), metaBefore);
	const originalDownload = await getMaterials(`?id=${seeded.id}&original=1`);
	assert.deepEqual(new Uint8Array(await originalDownload.arrayBuffer()), new Uint8Array(original));

	const ledger = new LearningLedger(learningFile());
	try {
		const course = ledger.course(courseId);
		assert.ok(course);
		assert.equal(course.sourceId, seeded.id, "旧课程关联必须保留");
	} finally {
		ledger.close();
	}

	const afterFirst = await getDetail(seeded.id);
	assert.equal(afterFirst.body.text, firstText);
	assert.equal(afterFirst.body.material?.revision, first.body.material.revision);
	assert.equal(afterFirst.body.material?.needsReview, false);
	const listedAfterFirst = await (await getMaterials()).json() as { materials: PublicMaterial[] };
	assert.equal(listedAfterFirst.materials.find((item) => item.id === seeded.id)?.revision, first.body.material.revision);
	assert.equal(listedAfterFirst.materials.find((item) => item.id === seeded.id)?.needsReview, false);

	const secondText = "第二版核对正文\n继续编辑。";
	const second = await callPatch({
		id: seeded.id,
		revision: first.body.material!.revision!,
		text: secondText,
	});
	assert.equal(second.response.status, 200, second.body.error);
	assert.equal(second.body.text, secondText);
	assert.equal(second.body.material?.needsReview, false, "needsReview=false 后仍可继续编辑");
	assert.notEqual(second.body.material?.revision, first.body.material?.revision);

	for (const stale of [initialRevision, first.body.material!.revision!]) {
		const conflict = await callPatch({ id: seeded.id, revision: stale, text: "不应覆盖的新内容" });
		assert.equal(conflict.response.status, 409, conflict.body.error);
		assert.match(conflict.body.error ?? "", /更新|刷新/);
	}
	const finalDetail = await getDetail(seeded.id);
	assert.equal(finalDetail.body.text, secondText, "冲突请求不得覆盖当前正文");
	assert.equal(finalDetail.body.material?.revision, second.body.material?.revision);

	const deleted = await DELETE(new Request(`http://localhost/api/huoran/materials?id=${seeded.id}`, { method: "DELETE" }));
	assert.equal(deleted.status, 200);
	assert.equal(fs.existsSync(seeded.directory), false, "删除包含校对文件的整个资料目录");
	assert.equal((await getDetail(seeded.id)).response.status, 404);
});

it("视频仅本机转写需要核对；内嵌字幕与校对后为 false，非媒体保持原契约", async () => {
	const whisper = seedMedia({
		kind: "video",
		text: `${TRANSCRIPT_REVIEW_NOTICE}\n\n[00:00:01,000 --> 00:00:02,000]\n转写正文`,
		revision: `rev_${"c".repeat(24)}`,
	});
	const whisperDetail = await getDetail(whisper.id);
	assert.equal(whisperDetail.body.material?.kind, "video");
	assert.equal(whisperDetail.body.material?.needsReview, true);
	const patched = await callPatch({
		id: whisper.id,
		revision: whisper.revision,
		text: `${TRANSCRIPT_REVIEW_NOTICE}\n\n[00:00:01,000 --> 00:00:02,000]\n核对后的讲解`,
	});
	assert.equal(patched.response.status, 200, patched.body.error);
	assert.equal(patched.body.text, "[00:00:01,000 --> 00:00:02,000]\n核对后的讲解");
	assert.equal(patched.body.material?.kind, "video");
	assert.equal(patched.body.material?.needsReview, false);

	const embedded = seedMedia({
		kind: "video",
		text: "[00:00:03,000 --> 00:00:04,000]\n视频自带字幕",
		revision: `rev_${"d".repeat(24)}`,
	});
	const embeddedDetail = await getDetail(embedded.id);
	assert.equal(embeddedDetail.body.material?.kind, "video");
	assert.equal(embeddedDetail.body.material?.needsReview, false);
	assert.equal(embeddedDetail.body.text, "[00:00:03,000 --> 00:00:04,000]\n视频自带字幕");

	const markdown = await importLearningMaterial(new File([new TextEncoder().encode("# 笔记\n\n正文。")], "笔记.md"));
	assert.deepEqual(Object.keys(markdown).sort(), ["id", "sections", "size", "title"]);
	const markdownDetail = await getDetail(markdown.id);
	const localOutline = await generateMaterialOutline({ sourceId: markdown.id, mode: "local" });
	assert.match(markdownDetail.body.sourceRevision ?? "", /^rev_[a-f0-9]{24}$/);
	assert.equal(localOutline.sourceRevision, markdownDetail.body.sourceRevision);
	assert.deepEqual(Object.keys(markdownDetail.body.material ?? {}).sort(), ["id", "sections", "size", "title"]);
	const refused = await callPatch({ id: markdown.id, revision: "rev_any", text: "不应允许" });
	assert.equal(refused.response.status, 400);
	assert.equal((await getDetail(markdown.id)).body.text, "# 笔记\n\n正文。");
});

it("PATCH 严格校验请求、限长、空/NUL、无效 ID、公开模式与符号链接，失败不修改任何文件", async () => {
	const seeded = seedMedia({
		kind: "image",
		text: `${OCR_REVIEW_NOTICE}\n\n待校验正文`,
		revision: `rev_${"e".repeat(24)}`,
	});
	const validRevision = seeded.revision;
	const textPath = path.join(seeded.directory, "text.md");
	const proofreadingPath = path.join(seeded.directory, "proofreading.json");
	const initialText = fs.readFileSync(textPath, "utf8");

	const malformed = await callPatch({ id: seeded.id, revision: validRevision, text: "x" }, "{not json");
	assert.equal(malformed.response.status, 400);

	const invalidBodies: Array<[unknown, string | undefined, number]> = [
		[{ id: seeded.id, revision: validRevision }, undefined, 400],
		[{ id: seeded.id, revision: validRevision, text: "x", extra: true }, undefined, 400],
		[{ id: seeded.id, revision: validRevision, text: 123 }, undefined, 400],
		[[seeded.id, validRevision, "x"], undefined, 400],
		[{ id: "", revision: validRevision, text: "x" }, undefined, 400],
		[{ id: "../outside", revision: validRevision, text: "x" }, undefined, 400],
		[{ id: "mat_missing", revision: validRevision, text: "x" }, undefined, 404],
		[{ id: seeded.id, revision: "", text: "x" }, undefined, 400],
		[{ id: seeded.id, revision: "bad/revision", text: "x" }, undefined, 400],
		[{ id: seeded.id, revision: validRevision, text: "" }, undefined, 400],
		[{ id: seeded.id, revision: validRevision, text: " \n\t " }, undefined, 400],
		[{ id: seeded.id, revision: validRevision, text: OCR_REVIEW_NOTICE }, undefined, 400],
		[{ id: seeded.id, revision: validRevision, text: "含\u0000空字符" }, undefined, 400],
		[{ id: seeded.id, revision: validRevision, text: "x".repeat(MAX_MATERIAL_TEXT_BYTES + 1) }, undefined, 413],
	];
	for (const [body, raw, status] of invalidBodies) {
		const result = await callPatch(body, raw);
		assert.equal(result.response.status, status, `${JSON.stringify(body).slice(0, 120)}: ${result.body.error}`);
		assert.equal(typeof result.body.error, "string");
	}
	assert.equal(fs.readFileSync(textPath, "utf8"), initialText);
	assert.equal(fs.existsSync(proofreadingPath), false);

	const oversized = await PATCH(new Request("http://localhost/api/huoran/materials", {
		method: "PATCH",
		headers: {
			"content-type": "application/json",
			"content-length": String(MAX_MATERIAL_PATCH_BODY_BYTES + 1),
		},
		body: "{}",
	}));
	assert.equal(oversized.status, 413);

	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const unavailable = await callPatch({ id: seeded.id, revision: validRevision, text: "公开模式不应写入" });
		assert.equal(unavailable.response.status, 403);
		assert.match(unavailable.body.error ?? "", /公开示范课/);
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
	}
	assert.equal(fs.readFileSync(textPath, "utf8"), initialText);
	assert.equal(fs.existsSync(proofreadingPath), false);

	const outside = path.join(root, "outside-proofreading-sentinel.txt");
	fs.writeFileSync(outside, "keep outside sentinel");
	const symlinkType = process.platform === "win32" ? "file" : undefined;
	fs.symlinkSync(outside, proofreadingPath, symlinkType);
	const blocked = await callPatch({ id: seeded.id, revision: validRevision, text: "符号链接不得写入" });
	assert.ok(blocked.response.status >= 400 && blocked.response.status < 500);
	assert.equal(fs.readFileSync(outside, "utf8"), "keep outside sentinel");
	assert.equal(fs.lstatSync(proofreadingPath).isSymbolicLink(), true);
	assert.equal((await (await getMaterials()).json() as { materials: PublicMaterial[] }).materials.some((item) => item.id === seeded.id), false);
	fs.unlinkSync(proofreadingPath);

	fs.unlinkSync(textPath);
	fs.symlinkSync(outside, textPath, symlinkType);
	const textLinkBlocked = await callPatch({ id: seeded.id, revision: validRevision, text: "不得跟随正文符号链接" });
	assert.ok(textLinkBlocked.response.status >= 400 && textLinkBlocked.response.status < 500);
	assert.equal(fs.readFileSync(outside, "utf8"), "keep outside sentinel");
	assert.equal(fs.existsSync(proofreadingPath), false);
	fs.unlinkSync(textPath);

	const second = seedMedia({
		kind: "image",
		text: `${OCR_REVIEW_NOTICE}\n\n第二份`,
		revision: `rev_${"f".repeat(24)}`,
	});
	const metaPath = path.join(second.directory, "meta.json");
	fs.unlinkSync(metaPath);
	fs.symlinkSync(outside, metaPath, symlinkType);
	const metaLinkBlocked = await callPatch({ id: second.id, revision: second.revision, text: "不得跟随元数据符号链接" });
	assert.ok(metaLinkBlocked.response.status >= 400 && metaLinkBlocked.response.status < 500);
	assert.equal(fs.readFileSync(outside, "utf8"), "keep outside sentinel");

	const externalDir = path.join(root, "external-material");
	fs.mkdirSync(externalDir, { recursive: true });
	const linkedId = nextId();
	const linkedMeta = {
		version: 1, id: linkedId, title: "外部", fileName: "x.png", kind: "image",
		size: 3, createdAt: "2026-12-01T00:00:00.000Z", sections: [{ title: "外部", line: 1 }],
		revision: `rev_${"1".repeat(24)}`,
	};
	fs.writeFileSync(path.join(externalDir, "meta.json"), JSON.stringify(linkedMeta));
	fs.writeFileSync(path.join(externalDir, "text.md"), `${OCR_REVIEW_NOTICE}\n\n外部正文`);
	fs.writeFileSync(path.join(externalDir, "original"), "ext");
	fs.symlinkSync(externalDir, path.join(materialsDir, linkedId), process.platform === "win32" ? "junction" : undefined);
	const dirLinkBlocked = await callPatch({ id: linkedId, revision: linkedMeta.revision, text: "不得写入外部目录" });
	assert.ok(dirLinkBlocked.response.status >= 400 && dirLinkBlocked.response.status < 500);
	assert.equal(fs.readFileSync(path.join(externalDir, "text.md"), "utf8"), `${OCR_REVIEW_NOTICE}\n\n外部正文`);
	assert.equal(fs.existsSync(path.join(externalDir, "proofreading.json")), false);
});

it("未核对媒体不进入索引/模型大纲/按原文出题；校对及再次修订后检索、出题和预览立即使用新正文", async () => {
	invalidateKnowledgeIndex();
	const oldTerm = "旧板书内容阿而法";
	const image = seedMedia({
		kind: "image",
		text: `${OCR_REVIEW_NOTICE}\n\n${oldTerm}`,
		revision: `rev_${"2".repeat(24)}`,
	});
	const embedded = seedMedia({
		kind: "video",
		text: "[00:00:01,000 --> 00:00:02,000]\n视频字幕贝塔",
		revision: `rev_${"3".repeat(24)}`,
	});
	assert.deepEqual(searchKnowledge(oldTerm, 5, { sourceId: image.id }), []);
	assert.equal(knowledgePrompt(oldTerm).includes(oldTerm), false);
	assert.match(knowledgePrompt(oldTerm), /没有找到直接相关的材料/);
	const embeddedHits = searchKnowledge("视频字幕贝塔", 5, { sourceId: embedded.id });
	assert.ok(embeddedHits.length > 0, "不需要核对的内嵌字幕视频应正常可检索");

	let modelCalls = 0;
	await assert.rejects(
		generateMaterialOutline(
			{ sourceId: image.id, mode: "model" },
			undefined,
			{
				resolveStrong: () => ({ provider: "fixture", id: "strong" }),
				completeStrong: async () => {
					modelCalls += 1;
					return "{}";
				},
			},
		),
		(error: unknown) => error instanceof MaterialOutlineError && error.status === 409 && /核对/.test(error.message),
	);
	assert.equal(modelCalls, 0, "未核对媒体不得自动发送给模型");
	const outlineResponse = await outlinePOST(new Request("http://localhost/api/huoran/materials/outline", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ sourceId: image.id, mode: "model" }),
	}));
	assert.equal(outlineResponse.status, 409);
	assert.match(((await outlineResponse.json()) as { error?: string }).error ?? "", /核对/);
	const localOutline = await generateMaterialOutline({ sourceId: image.id, mode: "local" });
	assert.equal(localOutline.mode, "local");

	const courseId = await createCourse(image.id, [oldTerm]);
	const ledger = new LearningLedger(learningFile());
	let course!: LearningCourse;
	let topic!: LearningTopic;
	try {
		course = ledger.course(courseId)!;
		topic = ledger.topics(courseId)[0]!;
	} finally {
		ledger.close();
	}
	assert.throws(
		() => questionSource(course, { ...topic, title: oldTerm }),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /核对/.test(error.message),
	);
	await assert.rejects(
		generatePracticeQuestion(course, { ...topic, title: oldTerm }, undefined, new AbortController().signal),
		(error: unknown) => error instanceof LearningError && error.status === 409 && /核对/.test(error.message),
	);

	const newTerm = "新术语伽马";
	const newText = `# 新板书\n\n${newTerm}：这是核对后的正文。\n\n更多内容。`;
	const beforePatchStamp = knowledgeStats().indexedAt;
	await delay(5);
	const patched = await callPatch({ id: image.id, revision: image.revision, text: newText });
	assert.equal(patched.response.status, 200, patched.body.error);
	assert.notEqual(patched.body.material?.revision, image.revision);
	assert.notEqual(knowledgeStats().indexedAt, beforePatchStamp, "修订后检索签名必须变化");

	const oldHits = searchKnowledge(oldTerm, 5, { sourceId: image.id });
	assert.deepEqual(oldHits, []);
	const newHits = searchKnowledge(newTerm, 5, { sourceId: image.id });
	assert.ok(newHits.length > 0, "校对后立即检索到新正文");
	assert.match(newHits[0]?.excerpt ?? "", new RegExp(newTerm));
	assert.match(knowledgePrompt(newTerm), new RegExp(newTerm));

	const located = questionSource(course, { ...topic, title: newTerm });
	assert.ok(located);
	assert.match(located.excerpt, new RegExp(newTerm));

	let sentPayload = "";
	const outline = await generateMaterialOutline(
		{ sourceId: image.id, mode: "model" },
		undefined,
		{
			resolveStrong: () => ({ provider: "fixture", id: "strong" }),
			completeStrong: async (_spec, _system, userPayload) => {
				sentPayload = userPayload;
				const lines = newText.split("\n");
				const line = lines.findIndex((text) => text.includes(newTerm)) + 1;
				return JSON.stringify({ title: "新大纲", topics: [{ title: newTerm, line }] });
			},
		},
	);
	assert.equal(outline.title, "新大纲");
	assert.equal(outline.topics[0]?.title, newTerm);
	assert.match(sentPayload, new RegExp(newTerm));
	assert.doesNotMatch(sentPayload, /待核对|旧板书内容阿而法/);

	const stampAfterFirstReview = knowledgeStats().indexedAt;
	await delay(5);
	const secondTerm = "第二版术语德尔塔";
	const second = await callPatch({
		id: image.id,
		revision: patched.body.material!.revision!,
		text: `第二版正文：${secondTerm}。`,
	});
	assert.equal(second.response.status, 200, second.body.error);
	assert.notEqual(knowledgeStats().indexedAt, stampAfterFirstReview, "每次修订都应刷新检索索引");
	assert.deepEqual(searchKnowledge(newTerm, 5, { sourceId: image.id }), []);
	const secondHits = searchKnowledge(secondTerm, 5, { sourceId: image.id });
	assert.ok(secondHits.length > 0, "再次编辑后检索立即看到最新正文");
	assert.match(secondHits[0]?.excerpt ?? "", new RegExp(secondTerm));
});

it("并发 PATCH（同进程与多 worker）只有一个写入成功，其余 409 且不覆盖", { timeout: 30000 }, async () => {
	const seeded = seedMedia({
		kind: "image",
		text: `${OCR_REVIEW_NOTICE}\n\n并发原稿`,
		revision: `rev_${"4".repeat(24)}`,
	});
	const sameProcess = await Promise.all([
		callPatch({ id: seeded.id, revision: seeded.revision, text: "同进程 A" }),
		callPatch({ id: seeded.id, revision: seeded.revision, text: "同进程 B" }),
	]);
	assert.deepEqual(sameProcess.map((item) => item.response.status).sort(), [200, 409]);
	const afterSame = await getDetail(seeded.id);
	assert.ok(afterSame.body.text === "同进程 A" || afterSame.body.text === "同进程 B");
	const winner = sameProcess.find((item) => item.response.status === 200)!;
	assert.equal(afterSame.body.material?.revision, winner.body.material?.revision);

	const workerScript = path.join(root, "patch-worker.mts");
	fs.writeFileSync(workerScript, `
import * as path from "node:path";
import { pathToFileURL } from "node:url";
async function main() {
	const { PATCH } = await import(pathToFileURL(path.resolve("app/api/huoran/materials/route.ts")).href);
	const args = JSON.parse(process.argv[2] ?? "{}") as { id: string; revision: string; text: string };
	const response = await PATCH(new Request("http://localhost/api/huoran/materials", {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(args),
	}));
	const body = await response.json();
	console.log(JSON.stringify({ status: response.status, body }));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
`);
	const runWorker = (text: string) => new Promise<{ status: number; body: MaterialResponse }>((resolve, reject) => {
		const child = spawn(
			process.execPath,
			[path.resolve("node_modules/tsx/dist/cli.mjs"), workerScript, JSON.stringify({
				id: seeded.id,
				revision: afterSame.body.material!.revision!,
				text,
			})],
			{
				cwd: process.cwd(),
				env: {
					...process.env,
					LH_DATA_DIR: dataDir,
					LH_AUTH_FILE: path.join(root, "auth.json"),
					LH_PUBLIC_DEMO: "",
				},
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
		child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
		child.on("error", reject);
		child.on("close", (code) => {
			if (code !== 0) {
				reject(new Error(`worker exited ${code}: ${stderr}`));
				return;
			}
			const line = stdout.trim().split(/\r?\n/).at(-1) ?? "";
			try {
				resolve(JSON.parse(line) as { status: number; body: MaterialResponse });
			} catch (error) {
				reject(new Error(`worker output invalid: ${stdout} ${stderr} ${String(error)}`));
			}
		});
	});
	const workers = await Promise.all([runWorker("多进程 A"), runWorker("多进程 B")]);
	assert.deepEqual(workers.map((item) => item.status).sort(), [200, 409]);
	const finalDetail = await getDetail(seeded.id);
	const workerWinner = workers.find((item) => item.status === 200)!;
	assert.equal(finalDetail.body.material?.revision, workerWinner.body.material?.revision);
	assert.ok(finalDetail.body.text === "多进程 A" || finalDetail.body.text === "多进程 B");
});

it("其他进程正在校对时立即返回冲突，保留原稿并允许过期锁恢复", async () => {
	const { id, revision } = seedMedia({ kind: "image", text: "未校对原文" });
	const lock = path.join(materialsDir, ".tmp-lock-" + id);
	fs.writeFileSync(lock, "another worker");
	const start = performance.now();
	const input = { id, revision, text: "核对后的文字" };
	assert.equal((await callPatch(input)).response.status, 409);
	assert.ok(performance.now() - start < 1000, "不能阻塞 Node 事件循环等待文件锁");
	assert.equal(readLearningMaterial(id)?.text, "未校对原文");
	assert.equal(fs.readFileSync(lock, "utf8"), "another worker");
	const stale = new Date(Date.now() - 60_000);
	fs.utimesSync(lock, stale, stale);
	assert.equal((await callPatch(input)).response.status, 200);
	assert.equal(readLearningMaterial(id)?.text, input.text);
	assert.ok(!fs.existsSync(lock));
});

it("扫描版 PDF 校对增删标题后 sections、本地大纲与课程锚点跟随当前正文", async () => {
	const seeded = seedScannedPdf({
		text: `${OCR_REVIEW_NOTICE}\n\n--- Page 1 ---\n\n旧识别内容。\n\n--- Page 2 ---\n\n旧识别内容二。`,
		title: "扫描讲义",
	});
	const reviewedText = [
		"--- Page 1 ---",
		"",
		"# 第一章 矩阵乘法",
		"",
		"计算两个矩阵的乘积",
		"",
		"先比较左边矩阵的列数和右边矩阵的行数。",
		"",
		"只有这两个数字相同，才可以相乘。",
		"",
		"例题",
		"",
		"甲矩阵有三行四列，乙矩阵有四行两列。",
		"",
		"相乘得到的矩阵有三行两列。",
		"",
		"--- Page 2 ---",
		"",
		"# 第二章 矩阵转置",
		"",
		"行和列互换位置",
		"",
		"原来第一行的数字，成为第一列的数字。",
		"",
		"两次转置后，矩阵恢复原样。",
		"",
		"例题",
		"",
		"一个矩阵有两行五列。",
		"",
		"它的转置有五行两列。",
	].join("\n");
	const patched = await callPatch({ id: seeded.id, revision: seeded.revision, text: reviewedText });
	assert.equal(patched.response.status, 200, patched.body.error);
	assert.equal(patched.body.material?.kind, "pdf");
	assert.equal(patched.body.material?.needsReview, false);
	const expectedSections = [
		{ title: "第一章 矩阵乘法", line: 3, page: 1 },
		{ title: "第二章 矩阵转置", line: 19, page: 2 },
	];
	assert.deepEqual(patched.body.material?.sections, expectedSections);
	const currentRevision = patched.body.material!.revision!;
	const detail = await getDetail(seeded.id);
	assert.equal(detail.body.material?.revision, currentRevision);
	assert.deepEqual(detail.body.material?.sections, expectedSections);
	const listed = await (await getMaterials()).json() as { materials: PublicMaterial[] };
	assert.deepEqual(listed.materials.find((item) => item.id === seeded.id)?.sections, expectedSections);
	assert.deepEqual(readLearningMaterial(seeded.id)?.material.sections, expectedSections);

	const outlineResponse = await outlinePOST(new Request("http://localhost/api/huoran/materials/outline", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ sourceId: seeded.id, mode: "local" }),
	}));
	assert.equal(outlineResponse.status, 200);
	const outline = await outlineResponse.json() as {
		sourceRevision?: string;
		topics?: Array<{ title: string; line: number; page?: number }>;
		partial?: boolean;
		error?: string;
	};
	assert.equal(outline.error, undefined);
	assert.equal(outline.sourceRevision, currentRevision);
	assert.equal(outline.partial, false);
	assert.deepEqual(outline.topics, expectedSections);

	const courseResponse = await learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			action: "create",
			course: {
				title: "矩阵课程",
				goal: "掌握矩阵运算",
				minutes: 25,
				sourceId: seeded.id,
				sourceRevision: outline.sourceRevision,
				topics: outline.topics!.map((topic) => topic.title),
				topicAnchors: outline.topics!.map(({ title, line }) => ({ title, line })),
			},
		}),
	}));
	const courseBody = await courseResponse.json() as { courseId?: string; error?: string };
	assert.equal(courseResponse.status, 200, courseBody.error);
	const ledger = new LearningLedger(learningFile());
	try {
		const course = ledger.course(courseBody.courseId!)!;
		const topics = ledger.topics(course.id);
		assert.deepEqual(topics.map((topic) => ({
			title: topic.title,
			line: topic.materialRef?.line,
			page: topic.materialRef?.page,
			revision: topic.materialRef?.revision,
		})), [
			{ title: "第一章 矩阵乘法", line: 3, page: 1, revision: currentRevision },
			{ title: "第二章 矩阵转置", line: 19, page: 2, revision: currentRevision },
		]);
		const firstSource = questionSource(course, topics[0]!);
		assert.ok(firstSource);
		assert.match(firstSource.excerpt, /^# 第一章 矩阵乘法/);
		assert.match(firstSource.excerpt, /相乘得到的矩阵有三行两列/);
		const secondSource = questionSource(course, topics[1]!);
		assert.ok(secondSource);
		assert.match(secondSource.excerpt, /^# 第二章 矩阵转置/);
		assert.equal(secondSource.materialRef?.page, 2);
	} finally {
		ledger.close();
	}

	const reducedText = [
		"--- Page 1 ---",
		"",
		"# 第一章 矩阵乘法",
		"",
		"只有第一章的内容。",
		"",
		"--- Page 2 ---",
		"",
		"只剩下正文句子，没有标题。",
	].join("\n");
	const reduced = await callPatch({ id: seeded.id, revision: currentRevision, text: reducedText });
	assert.equal(reduced.response.status, 200, reduced.body.error);
	assert.deepEqual(reduced.body.material?.sections, [{ title: "第一章 矩阵乘法", line: 3, page: 1 }]);
	const reducedOutline = await generateMaterialOutline({ sourceId: seeded.id, mode: "local" });
	assert.equal(reducedOutline.topics[0]?.title, "第一章 矩阵乘法");
	assert.equal(reducedOutline.topics.some((topic) => topic.title.includes("第二章")), false);
	assert.ok(reducedOutline.topics.some((topic) => topic.line === 9 && topic.page === 2), "无标题正文仍按正文回退切块");
});

it("整个校对测试过程未发起任何网络请求", () => {
	assert.equal(networkCalls, 0);
});
