import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

// 必须在加载服务端模块前隔离数据目录、认证文件与所有 OCR 配置；测试全程离线。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-material-pdf-ocr-test-"));
const fixtureDir = path.join(root, "fixtures");
const dataDir = path.join(root, "data");
fs.mkdirSync(fixtureDir, { recursive: true });

const ENV_KEYS = [
	"LH_DATA_DIR",
	"LH_AUTH_FILE",
	"LH_PUBLIC_DEMO",
	"LH_TESSERACT_CMD",
	"LH_TESSERACT_LANG",
	"LH_TESSDATA_DIR",
	"LH_PDF_OCR",
] as const;
const initialEnv = new Map<string, string | undefined>();
for (const key of ENV_KEYS) {
	initialEnv.set(key, process.env[key]);
	delete process.env[key];
}
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");

let networkCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
	networkCalls++;
	throw new Error("Unexpected network in PDF OCR tests");
};

const { GET, POST, PATCH } = await import("../app/api/huoran/materials/route.ts");
const {
	MAX_MATERIAL_TEXT_BYTES,
	readLearningMaterial,
} = await import("../src/server/learning-materials.ts");
const { OCR_REVIEW_NOTICE } = await import("../src/server/material-media.ts");
const {
	MAX_PDF_OCR_PAGES,
	PDF_OCR_DPI,
	PDF_OCR_MAX_PAGE_SIDE,
	PDF_OCR_UNRECOGNIZED_NOTICE,
} = await import("../src/server/learning-material-parse.ts");
const {
	invalidateKnowledgeIndex,
	knowledgePrompt,
	searchKnowledge,
} = await import("../src/server/huoran-knowledge.ts");
const { generateMaterialOutline, MaterialOutlineError } = await import("../src/server/material-outline.ts");
const { learningPost } = await import("../src/server/learning-http.ts");

after(() => {
	globalThis.fetch = originalFetch;
	invalidateKnowledgeIndex();
	for (const [key, value] of initialEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

const unsupportedShebang = process.platform === "win32" || /\s/.test(process.execPath);

async function withEnv<T>(
	values: Record<string, string | undefined>,
	work: () => Promise<T>,
): Promise<T> {
	const previous = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(values)) {
		previous.set(key, process.env[key]);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		return await work();
	} finally {
		for (const [key, value] of previous) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function writeFakeTesseract(name: string, outputs: Array<string | null>): { tool: string; marker: string } {
	const marker = path.join(fixtureDir, `${name}.jsonl`);
	fs.rmSync(marker, { force: true });
	const tool = path.join(fixtureDir, `${name}.cjs`);
	const script = `#!${process.execPath}
const fs = require("node:fs");
const markerPath = ${JSON.stringify(marker)};
const outputs = ${JSON.stringify(outputs)};
const args = process.argv.slice(2);
const input = fs.readFileSync(0);
const layout = args.includes("tessedit_create_tsv=1");
const isPng = input.length >= 24
  && input[0] === 0x89 && input[1] === 0x50 && input[2] === 0x4e && input[3] === 0x47
  && input[4] === 0x0d && input[5] === 0x0a && input[6] === 0x1a && input[7] === 0x0a;
let previous = [];
try {
  previous = fs.readFileSync(markerPath, "utf8").split("\\n").filter(Boolean).map((line) => JSON.parse(line));
} catch {}
const plainIndex = previous.filter((entry) => !entry.layout).length;
fs.appendFileSync(markerPath, JSON.stringify({
  layout,
  plainIndex,
  args,
  stdinLength: input.length,
  png: isPng ? { width: input.readUInt32BE(16), height: input.readUInt32BE(20) } : null,
  pid: process.pid,
  cwd: process.cwd(),
}) + "\\n");
if (layout) process.exit(1);
const output = outputs[Math.min(plainIndex, outputs.length - 1)];
if (output === null || output === undefined) {
  process.stderr.write("synthetic OCR failure\\n");
  process.exit(1);
}
if (output === "__HANG__") {
  process.stderr.write("synthetic-secret-stderr /private/tool-path/should-not-leak\\n");
  setInterval(() => {}, 1000);
} else if (output === "__EMPTY__") {
  process.stdout.write("   \\n\\f\\n");
} else {
  process.stdout.write(output + "\\n");
}
`;
	fs.writeFileSync(tool, script, { encoding: "utf8", mode: 0o755 });
	fs.chmodSync(tool, 0o755);
	return { tool, marker };
}

function readMarker(marker: string): Array<{
	layout: boolean;
	plainIndex: number;
	args: string[];
	stdinLength: number;
	png: { width: number; height: number } | null;
	pid: number;
	cwd: string;
}> {
	if (!fs.existsSync(marker)) return [];
	return fs.readFileSync(marker, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as {
			layout: boolean;
			plainIndex: number;
			args: string[];
			stdinLength: number;
			png: { width: number; height: number } | null;
			pid: number;
			cwd: string;
		});
}

async function waitForMarker(marker: string, count: number, timeoutMs = 5000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (readMarker(marker).length < count && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.ok(readMarker(marker).length >= count, "假 OCR 应已启动并写入标记");
}

function materialEntries(): string[] {
	const dir = path.join(dataDir, "huoran", "materials");
	try {
		return fs.readdirSync(dir).sort();
	} catch {
		return [];
	}
}

interface PublicMaterial {
	id: string;
	title: string;
	size: number;
	sections: Array<{ title: string; line: number; page?: number }>;
	kind?: "image" | "video" | "pdf";
	revision?: string;
	needsReview?: boolean;
}

interface MaterialDetail {
	material?: PublicMaterial;
	text?: string;
	sourceRevision?: string;
	error?: string;
}

async function upload(name: string, bytes: Uint8Array, signal?: AbortSignal) {
	const form = new FormData();
	form.append("file", new File([new Uint8Array(bytes)], name));
	const response = await POST(new Request("http://localhost/api/huoran/materials", {
		method: "POST",
		body: form,
		...(signal ? { signal } : {}),
	}));
	const body = await response.json() as { material?: PublicMaterial; error?: string };
	return { response, body };
}

async function getDetail(id: string): Promise<{ response: Response; body: MaterialDetail }> {
	const response = await GET(new Request(`http://localhost/api/huoran/materials?id=${encodeURIComponent(id)}`));
	return { response, body: await response.json() as MaterialDetail };
}

async function patchMaterial(body: { id: string; revision: string; text: string }) {
	const response = await PATCH(new Request("http://localhost/api/huoran/materials", {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}));
	return { response, body: await response.json() as MaterialDetail };
}

async function listMaterialIds(): Promise<string[]> {
	const response = await GET(new Request("http://localhost/api/huoran/materials"));
	const body = await response.json() as { materials: PublicMaterial[] };
	return body.materials.map((item) => item.id).sort();
}

async function createCourse(sourceId: string, topics: string[]) {
	return learningPost(new Request("http://localhost/api/huoran/learning", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			action: "create",
			course: { title: "扫描讲义课程", goal: "核对前不得建课", minutes: 25, sourceId, topics },
		}),
	}));
}

it("纯扫描 PDF 用真实渲染与本地假 OCR 导入，校对前禁止检索/大纲/建课，校对后可检索并保护页码与版本", { skip: unsupportedShebang, timeout: 30000 }, async () => {
	const { tool, marker } = writeFakeTesseract("scan-basic", [
		"# 函数极限\n\n扫描第一页独有的阿尔法术语。",
		"# 导数定义\n\n扫描第二页独有的贝塔术语。",
	]);
	const pdf = tinyPdf([{ image: true }, { image: "inline" }]);
	await withEnv({ LH_TESSERACT_CMD: tool }, async () => {
		const { response, body } = await upload("扫描讲义.pdf", pdf);
		assert.equal(response.status, 200, body.error);
		const material = body.material!;
		assert.equal(material.kind, "pdf");
		assert.match(material.revision ?? "", /^rev_[a-f0-9]{24}$/);
		assert.equal(material.needsReview, true);
		assert.equal(material.title, "函数极限");
		assert.deepEqual(material.sections.map((section) => section.page), [1, 2]);
		assert.equal(material.size, pdf.byteLength);

		const detail = await getDetail(material.id);
		assert.equal(detail.response.status, 200);
		const text = detail.body.text ?? "";
		assert.ok(text.startsWith(`${OCR_REVIEW_NOTICE}\n\n--- Page 1 ---`), text.slice(0, 160));
		assert.ok(text.includes("扫描第一页独有的阿尔法术语"));
		assert.ok(text.includes("--- Page 2 ---"));
		assert.ok(text.includes("扫描第二页独有的贝塔术语"));
		assert.ok(text.indexOf("--- Page 1 ---") < text.indexOf("--- Page 2 ---"));
		assert.equal(detail.body.material?.kind, "pdf");
		assert.equal(detail.body.material?.needsReview, true);
		assert.equal(detail.body.sourceRevision, material.revision);

		const calls = readMarker(marker).filter((entry) => !entry.layout);
		assert.equal(calls.length, 2, "两个扫描页各识别一次");
		for (const call of calls) {
			assert.ok(call.png, "OCR 输入是实际渲染的 PNG");
			assert.equal(call.png!.width, Math.ceil(612 * PDF_OCR_DPI / 72));
			assert.ok(call.png!.width <= PDF_OCR_MAX_PAGE_SIDE && call.png!.height <= PDF_OCR_MAX_PAGE_SIDE);
		}

		const original = await GET(new Request(`http://localhost/api/huoran/materials?id=${material.id}&original=1`));
		assert.equal(original.status, 200);
		assert.deepEqual(new Uint8Array(await original.arrayBuffer()), pdf, "原始 PDF 字节必须原样保留");
		const directory = path.join(dataDir, "huoran", "materials", material.id);
		const metaBefore = fs.readFileSync(path.join(directory, "meta.json"), "utf8");
		const storedMeta = JSON.parse(metaBefore) as { kind: string; pdfOcr?: { pageCount: number }; revision?: string };
		assert.equal(storedMeta.kind, "pdf");
		assert.deepEqual(storedMeta.pdfOcr, { pageCount: 2 });
		assert.equal(storedMeta.revision, material.revision);
		assert.equal(fs.readFileSync(path.join(directory, "text.md"), "utf8"), text);
		assert.equal(fs.existsSync(path.join(directory, "proofreading.json")), false);

		// 未核对扫描件不得进入搜索、大纲、课程或出题。
		invalidateKnowledgeIndex();
		assert.deepEqual(searchKnowledge("阿尔法术语", 5, { sourceId: material.id }), []);
		assert.equal(knowledgePrompt("阿尔法术语").includes("阿尔法术语"), false);
		let modelCalls = 0;
		for (const mode of ["local", "model"] as const) {
			await assert.rejects(
				generateMaterialOutline(
					{ sourceId: material.id, mode },
					undefined,
					{ resolveStrong: () => ({ provider: "fixture", id: "strong" }), completeStrong: async () => { modelCalls++; return "{}"; } },
				),
				(error: unknown) => error instanceof MaterialOutlineError && error.status === 409 && /核对/.test(error.message),
			);
		}
		assert.equal(modelCalls, 0);
		const blockedCourse = await createCourse(material.id, ["阿尔法术语"]);
		assert.equal(blockedCourse.status, 409);
		assert.match(((await blockedCourse.json()) as { error?: string }).error ?? "", /核对/);

		const reviewedText = [
			"--- Page 1 ---",
			"",
			"校对后的第一页：阿尔法术语与极限。",
			"",
			"--- Page 2 ---",
			"",
			"校对后的第二页：贝塔术语与导数。",
		].join("\n");
		const reviewed = await patchMaterial({ id: material.id, revision: material.revision!, text: reviewedText });
		assert.equal(reviewed.response.status, 200, reviewed.body.error);
		assert.equal(reviewed.body.text, reviewedText);
		assert.equal(reviewed.body.material?.kind, "pdf");
		assert.equal(reviewed.body.material?.needsReview, false);
		assert.notEqual(reviewed.body.material?.revision, material.revision);
		assert.equal(fs.readFileSync(path.join(directory, "text.md"), "utf8"), text, "初始 OCR 正文永不覆盖");
		assert.equal(fs.readFileSync(path.join(directory, "meta.json"), "utf8"), metaBefore, "公开修订号存于校对文件");
		const afterReview = await getDetail(material.id);
		assert.equal(afterReview.body.text, reviewedText);
		assert.equal(afterReview.body.material?.revision, reviewed.body.material?.revision);
		assert.equal(afterReview.body.sourceRevision, reviewed.body.material?.revision);

		invalidateKnowledgeIndex();
		const hits = searchKnowledge("阿尔法术语", 5, { sourceId: material.id });
		assert.ok(hits.length > 0, "校对后应立即进入检索");
		assert.match(hits[0]?.excerpt ?? "", /阿尔法术语/);
		assert.ok(hits[0]?.page === 1, "命中页码来自真实 --- Page 1 --- 标记");
		assert.match(knowledgePrompt("阿尔法术语"), /阿尔法术语/);
		const outline = await generateMaterialOutline({ sourceId: material.id, mode: "local" });
		assert.equal(outline.sourceRevision, reviewed.body.material?.revision);
		const course = await createCourse(material.id, ["阿尔法术语"]);
		assert.equal(course.status, 200);

		const currentRevision = reviewed.body.material!.revision!;
		const stale = await patchMaterial({ id: material.id, revision: material.revision!, text: "--- Page 1 ---\n\n过期\n\n--- Page 2 ---\n\n过期" });
		assert.equal(stale.response.status, 409);
		assert.match(stale.body.error ?? "", /刷新/);

		const invalidMarkers = [
			"--- Page 1 ---\n\n缺少第二页标记",
			"--- Page 1 ---\n\n改号\n\n--- Page 3 ---\n\n不应通过",
			"--- Page 2 ---\n\n调换顺序\n\n--- Page 1 ---\n\n不应通过",
			"--- Page 1 ---\n\n变体格式\n\n--- Page 2 --- \n\n不应通过",
			"--- Page 1 ---\n\n重复\n\n--- Page 2 ---\n\n第二页\n\n--- Page 2 ---\n\n多余",
		];
		for (const badText of invalidMarkers) {
			const rejected = await patchMaterial({ id: material.id, revision: currentRevision, text: badText });
			assert.equal(rejected.response.status, 400, badText);
			assert.match(rejected.body.error ?? "", /页码标记/);
		}
		const unchanged = await getDetail(material.id);
		assert.equal(unchanged.body.text, reviewedText);
		assert.equal(unchanged.body.material?.revision, currentRevision);

		const tooLong = await patchMaterial({
			id: material.id,
			revision: currentRevision,
			text: `--- Page 1 ---\n\n${"长".repeat(MAX_MATERIAL_TEXT_BYTES)}\n\n--- Page 2 ---\n\n尾`,
		});
		assert.equal(tooLong.response.status, 413);
		assert.equal((await getDetail(material.id)).body.text, reviewedText);

		const concurrent = await Promise.all([
			patchMaterial({
				id: material.id,
				revision: currentRevision,
				text: "--- Page 1 ---\n\n并发甲\n\n--- Page 2 ---\n\n并发乙",
			}),
			patchMaterial({
				id: material.id,
				revision: currentRevision,
				text: "--- Page 1 ---\n\n并发丙\n\n--- Page 2 ---\n\n并发丁",
			}),
		]);
		assert.deepEqual(concurrent.map((item) => item.response.status).sort(), [200, 409]);
		const finalDetail = await getDetail(material.id);
		const winner = concurrent.find((item) => item.response.status === 200)!;
		assert.equal(finalDetail.body.material?.revision, winner.body.material?.revision);
		assert.ok(finalDetail.body.text === "--- Page 1 ---\n\n并发甲\n\n--- Page 2 ---\n\n并发乙"
			|| finalDetail.body.text === "--- Page 1 ---\n\n并发丙\n\n--- Page 2 ---\n\n并发丁");
	});
});

it("混排 PDF 默认保持旧契约且不调用 OCR；显式 LH_PDF_OCR=1 只补识别扫描页并保留原文字页", { skip: unsupportedShebang, timeout: 30000 }, async () => {
	const { tool, marker } = writeFakeTesseract("mixed-ocr", ["补识别第二页扫描内容"]);
	const pdf = tinyPdf([
		{ runs: [
			{ text: "Original page one heading", x: 72, y: 720, size: 20 },
			{ text: "Original text kept intact", x: 72, y: 680 },
		] },
		{ image: true },
	]);

	await withEnv({ LH_TESSERACT_CMD: tool }, async () => {
		const { response, body } = await upload("混排讲义.pdf", pdf);
		assert.equal(response.status, 200, body.error);
		const material = body.material!;
		assert.deepEqual(Object.keys(material).sort(), ["id", "sections", "size", "title"]);
		assert.equal(material.kind, undefined);
		assert.equal(material.revision, undefined);
		assert.equal(material.needsReview, undefined);
		const detail = await getDetail(material.id);
		assert.match(detail.body.text ?? "", /Original text kept intact/);
		assert.doesNotMatch(detail.body.text ?? "", /--- Page 2 ---/);
		assert.deepEqual(readMarker(marker), [], "未显式开启时混排 PDF 不调用 OCR");
	});

	const explicit = await withEnv({ LH_TESSERACT_CMD: tool, LH_PDF_OCR: "1" }, async () => {
		const { response, body } = await upload("混排讲义显式.pdf", pdf);
		assert.equal(response.status, 200, body.error);
		return body.material!;
	});
	assert.equal(explicit.kind, "pdf");
	assert.equal(explicit.needsReview, true);
	assert.match(explicit.revision ?? "", /^rev_/);
	const explicitDetail = await getDetail(explicit.id);
	const text = explicitDetail.body.text ?? "";
	assert.ok(text.startsWith(`${OCR_REVIEW_NOTICE}\n\n--- Page 1 ---`));
	const pageOneIndex = text.indexOf("--- Page 1 ---");
	const originalIndex = text.indexOf("Original text kept intact");
	const pageTwoIndex = text.indexOf("--- Page 2 ---");
	const ocrIndex = text.indexOf("补识别第二页扫描内容");
	assert.ok(pageOneIndex >= 0 && originalIndex > pageOneIndex && pageTwoIndex > originalIndex && ocrIndex > pageTwoIndex);
	const plainCalls = readMarker(marker).filter((entry) => !entry.layout);
	assert.equal(plainCalls.length, 1, "只识别缺少文本的第二页");
	assert.ok(plainCalls[0]?.png);
	const original = await GET(new Request(`http://localhost/api/huoran/materials?id=${explicit.id}&original=1`));
	assert.deepEqual(new Uint8Array(await original.arrayBuffer()), pdf, "混排补识别也保留原 PDF 原件");
});

it("纯文字 PDF 与损坏 PDF 保持回归：普通 PDF 不带 kind/revision 且禁止校对", { skip: unsupportedShebang, timeout: 20000 }, async () => {
	const { tool, marker } = writeFakeTesseract("plain-pdf", ["不应被调用"]);
	const pdf = tinyPdf([{
		runs: [
			{ text: "Printed lecture", x: 72, y: 720, size: 20 },
			{ text: "Already readable text", x: 72, y: 680 },
		],
	}]);
	await withEnv({ LH_TESSERACT_CMD: tool, LH_PDF_OCR: "1" }, async () => {
		const { response, body } = await upload("纯文字讲义.pdf", pdf);
		assert.equal(response.status, 200, body.error);
		const material = body.material!;
		assert.deepEqual(Object.keys(material).sort(), ["id", "sections", "size", "title"]);
		assert.equal(material.kind, undefined);
		assert.equal(material.revision, undefined);
		const detail = await getDetail(material.id);
		assert.deepEqual(Object.keys(detail.body.material ?? {}).sort(), ["id", "sections", "size", "title"]);
		assert.match(detail.body.text ?? "", /--- Page 1 ---/);
		assert.match(detail.body.text ?? "", /Already readable text/);
		assert.doesNotMatch(detail.body.text ?? "", /待核对/);
		assert.equal(fs.existsSync(marker), false, "纯文字 PDF 不应触发 OCR");

		const refused = await patchMaterial({ id: material.id, revision: "rev_any", text: "--- Page 1 ---\n\n不应允许" });
		assert.equal(refused.response.status, 400);
		assert.match(refused.body.error ?? "", /只有图片、视频或扫描版 PDF/);
		assert.equal((await getDetail(material.id)).body.text, detail.body.text);

		const original = await GET(new Request(`http://localhost/api/huoran/materials?id=${material.id}&original=1`));
		assert.deepEqual(new Uint8Array(await original.arrayBuffer()), pdf);

		const before = await listMaterialIds();
		const broken = await upload("broken.pdf", new TextEncoder().encode("%PDF-1.4\nnot really a pdf"));
		assert.equal(broken.response.status, 400);
		assert.match(broken.body.error ?? "", /无法读取/);
		assert.deepEqual(await listMaterialIds(), before, "损坏文件失败后不落半份数据");
	});
});

it("扫描 PDF 缺失配置给出可解决提示，显式启用缺工具失败不落数据，空页标为未识别且超页数上限拒绝", { skip: unsupportedShebang, timeout: 30000 }, async () => {
	const scan = tinyPdf([{ image: true }]);
	const before = await listMaterialIds();
	const missingConfig = await withEnv({
		LH_TESSERACT_CMD: undefined,
		LH_TESSDATA_DIR: undefined,
		LH_PDF_OCR: undefined,
	}, () => upload("未配置扫描.pdf", scan));
	assert.equal(missingConfig.response.status, 400);
	assert.match(missingConfig.body.error ?? "", /LH_TESSERACT_CMD/);
	assert.match(missingConfig.body.error ?? "", /LH_TESSDATA_DIR/);
	assert.match(missingConfig.body.error ?? "", /LH_PDF_OCR=1/);
	assert.deepEqual(await listMaterialIds(), before);

	const missingTool = await withEnv({
		LH_PDF_OCR: "1",
		LH_TESSERACT_CMD: path.join(fixtureDir, "no-such-tesseract"),
		LH_TESSDATA_DIR: undefined,
	}, () => upload("缺工具扫描.pdf", scan));
	assert.equal(missingTool.response.status, 400);
	assert.match(missingTool.body.error ?? "", /未找到.*Tesseract|LH_TESSERACT_CMD/);
	assert.deepEqual(await listMaterialIds(), before, "工具缺失失败后不落半份数据");

	const partial = writeFakeTesseract("partial-empty", ["第一页成功文字", "__EMPTY__"]);
	const twoPageScan = tinyPdf([{ image: true }, { image: true }]);
	await withEnv({ LH_TESSERACT_CMD: partial.tool }, async () => {
		const { response, body } = await upload("含空白扫描页.pdf", twoPageScan);
		assert.equal(response.status, 200, body.error);
		assert.equal(body.material?.kind, "pdf");
		assert.equal(body.material?.needsReview, true);
		const detail = await getDetail(body.material!.id);
		const text = detail.body.text ?? "";
		assert.ok(text.includes("--- Page 1 ---\n\n第一页成功文字"));
		assert.ok(text.includes(`--- Page 2 ---\n\n${PDF_OCR_UNRECOGNIZED_NOTICE}`), "未识别页必须保留页码并明确标记");
		assert.doesNotMatch(text, /第一页成功文字[\s\S]*--- Page 2 ---[\s\S]*第一页成功文字/, "不得凭空复用或编造未识别页内容");
	});

	const failure = writeFakeTesseract("page-fail", ["第一页成功", null]);
	const beforeFailure = await listMaterialIds();
	await withEnv({ LH_TESSERACT_CMD: failure.tool }, async () => {
		const failed = await upload("识别失败.pdf", twoPageScan);
		assert.equal(failed.response.status, 400);
		assert.match(failed.body.error ?? "", /OCR 未能完成/);
	});
	assert.deepEqual(await listMaterialIds(), beforeFailure, "请求失败后不落半份数据");

	const tooMany = tinyPdf(Array.from({ length: MAX_PDF_OCR_PAGES + 1 }, () => ({ image: true })));
	const tooManyMarker = path.join(fixtureDir, "too-many-unused.jsonl");
	fs.rmSync(tooManyMarker, { force: true });
	await withEnv({ LH_TESSERACT_CMD: path.join(fixtureDir, "unused-tool") }, async () => {
		const rejected = await upload("超页数扫描.pdf", tooMany);
		assert.equal(rejected.response.status, 400);
		assert.match(rejected.body.error ?? "", new RegExp(`${MAX_PDF_OCR_PAGES}`));
	});
	assert.deepEqual(await listMaterialIds(), beforeFailure);
});

it("扫描 PDF 上传预取消不启动工具，运行中取消终止 OCR 子进程、不落半件且不泄露路径或 stderr", { skip: unsupportedShebang, timeout: 20000 }, async () => {
	const pdf = tinyPdf([{ image: true }, { image: true }]);
	const { tool: unusedTool, marker: unusedMarker } = writeFakeTesseract("cancel-unused", ["不应启动"]);
	const before = materialEntries();
	const preController = new AbortController();
	const preReason = new Error("pre cancelled upload /private/pre-path");
	preController.abort(preReason);
	await withEnv({ LH_TESSERACT_CMD: unusedTool }, async () => {
		const { response, body } = await upload("预取消扫描.pdf", pdf, preController.signal);
		assert.equal(response.status, 499);
		assert.match(body.error ?? "", /中止/);
		assert.doesNotMatch(body.error ?? "", /private\/pre-path|不能泄露/);
	});
	assert.equal(readMarker(unusedMarker).length, 0);
	assert.deepEqual(materialEntries(), before);

	const { tool, marker } = writeFakeTesseract("cancel-scan", ["第一页已识别", "__HANG__"]);
	await withEnv({ LH_TESSERACT_CMD: tool }, async () => {
		const controller = new AbortController();
		const reason = new Error("cancel active scan /private/tool-path/should-not-leak");
		const pending = upload("取消扫描.pdf", pdf, controller.signal);
		await waitForMarker(marker, 2);
		controller.abort(reason);
		const { response, body } = await pending;
		assert.equal(response.status, 499);
		assert.match(body.error ?? "", /中止/);
		assert.doesNotMatch(body.error ?? "", /private\/tool-path|synthetic-secret-stderr|synthetic OCR/);
		const entries = readMarker(marker);
		assert.equal(entries.length, 2, "取消后不得继续识别后续页面");
		for (const entry of entries) {
			assert.throws(() => process.kill(entry.pid, 0), /ESRCH/, "取消后 OCR 子进程应被终止");
			assert.equal(fs.existsSync(entry.cwd), false, "取消后临时目录应清理");
		}
	});
	assert.deepEqual(materialEntries(), before, "运行中取消不得写入资料目录或临时目录");
});

it("整个 PDF OCR 测试过程未发起任何网络请求", () => {
	assert.equal(networkCalls, 0);
});
