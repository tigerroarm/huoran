import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";
import { deflateRawSync } from "node:zlib";
import { tinyPdf } from "./helpers/tiny-pdf.ts";

// 必须在导入 route / server 之前隔离数据目录与认证文件。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-learning-materials-"));
const dataDir = path.join(root, "data");
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
let networkCalls = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => {
	networkCalls++;
	throw new Error("Unexpected network in learning materials tests");
};

const { GET, POST, DELETE } = await import("../app/api/huoran/materials/route.ts");
const {
	MAX_MATERIAL_BODY_BYTES,
	MAX_MATERIAL_FILE_BYTES,
	materialRevision,
	readLearningMaterial,
} = await import("../src/server/learning-materials.ts");

after(() => {
	globalThis.fetch = originalFetch;
	fs.rmSync(root, { recursive: true, force: true });
});

function uploadRequest(name: string, bytes: Uint8Array | string, field = "file") {
	const form = new FormData();
	const binary = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
	form.append(field, new File([new Uint8Array(binary)], name));
	return new Request("http://localhost/api/huoran/materials", { method: "POST", body: form });
}

async function upload(name: string, bytes: Uint8Array | string) {
	const response = await POST(uploadRequest(name, bytes));
	const body = await response.json() as { material?: { id: string; title: string; sections: Array<{ title: string; line: number; page?: number }>; size: number }; error?: string };
	return { response, body };
}

function get(query: string) {
	return GET(new Request(`http://localhost/api/huoran/materials${query}`));
}

function del(id: string) {
	return DELETE(new Request(`http://localhost/api/huoran/materials?id=${encodeURIComponent(id)}`, { method: "DELETE" }));
}

function checksum(bytes: Buffer): number {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

interface ZipInput {
	name: string;
	data: Uint8Array | string;
	method?: 0 | 8;
	declaredSize?: number;
}

function makeZip(entries: ZipInput[]): Uint8Array {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const item of entries) {
		const raw = Buffer.from(typeof item.data === "string" ? Buffer.from(item.data, "utf8") : item.data);
		const method = item.method ?? 8;
		const compressed = method === 0 ? raw : deflateRawSync(raw);
		const size = item.declaredSize ?? raw.length;
		const name = Buffer.from(item.name, "utf8");
		const flags = 0x0800;
		const crc = checksum(raw);
		const local = Buffer.alloc(30 + name.length + compressed.length);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(flags, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(compressed.length, 18);
		local.writeUInt32LE(size, 22);
		local.writeUInt16LE(name.length, 26);
		name.copy(local, 30);
		compressed.copy(local, 30 + name.length);
		locals.push(local);
		const central = Buffer.alloc(46 + name.length);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(flags, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(crc, 16);
		central.writeUInt32LE(compressed.length, 20);
		central.writeUInt32LE(size, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(offset, 42);
		name.copy(central, 46);
		centrals.push(central);
		offset += local.length;
	}
	const centralDirectory = Buffer.concat(centrals);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralDirectory.length, 12);
	eocd.writeUInt32LE(offset, 16);
	return new Uint8Array(Buffer.concat([...locals, centralDirectory, eocd]));
}

it("Markdown 导入、目录行号、列表、阅读、原件下载与删除形成闭环，且不写 note-text", async () => {
	const markdown = [
		"# 微积分笔记",
		"",
		"导言第一行。",
		"",
		"## 导数",
		"",
		"导数描述瞬时变化率。",
		"",
		"```md",
		"# 代码块里的井号不是标题",
		"```",
		"",
		"## 极限",
		"",
		"极限是逼近的结果。",
	].join("\n");
	const bytes = new TextEncoder().encode(markdown);
	const { response, body } = await upload("微积分笔记.md", bytes);
	assert.equal(response.status, 200);
	const material = body.material!;
	assert.match(material.id, /^mat_[a-f0-9]{24}$/);
	assert.equal(material.title, "微积分笔记");
	assert.equal(material.size, bytes.byteLength);
	assert.deepEqual(material.sections, [
		{ title: "微积分笔记", line: 1 },
		{ title: "导数", line: 5 },
		{ title: "极限", line: 13 },
	]);
	for (const section of material.sections) {
		assert.ok(markdown.split("\n")[section.line - 1]!.includes(section.title));
		assert.equal(section.page, undefined);
	}

	const listed = await (await get("")).json() as { materials: Array<typeof material> };
	assert.deepEqual(listed.materials.find((item) => item.id === material.id), material);
	const detail = await get(`?id=${material.id}`);
	assert.equal(detail.status, 200);
	assert.deepEqual(await detail.json(), { material, text: markdown, sourceRevision: materialRevision(material, markdown) });
	assert.deepEqual(readLearningMaterial(material.id), { material, text: markdown });

	const original = await get(`?id=${material.id}&original=1`);
	assert.equal(original.status, 200);
	assert.match(original.headers.get("content-disposition") ?? "", /^attachment;/);
	assert.match(original.headers.get("content-disposition") ?? "", /filename\*=UTF-8''/);
	assert.equal(original.headers.get("x-content-type-options"), "nosniff");
	assert.deepEqual(new Uint8Array(await original.arrayBuffer()), bytes);
	assert.equal(fs.existsSync(path.join(dataDir, "huoran", "note-text")), false);
	assert.equal(fs.existsSync(path.join(dataDir, "graph")), false);

	const deleted = await del(material.id);
	assert.equal(deleted.status, 200);
	assert.deepEqual(await deleted.json(), { deleted: true });
	assert.equal((await get(`?id=${material.id}`)).status, 404);
	assert.equal((await get(`?id=${material.id}&original=1`)).status, 404);
	assert.equal((await get("?id=missing")).status, 404);
	assert.equal(readLearningMaterial(material.id), null);
	assert.equal((await del(material.id)).status, 404);
	assert.equal((await (await get("")).json() as { materials: unknown[] }).materials.some((item) => (item as { id: string }).id === material.id), false);
});

it("纯文本保留原始 UTF-8 与换行，识别中文教材章节行号", async () => {
	const text = "第一章 函数\r\n函数是把输入映射到输出。\r\n第二章 极限\r\n极限描述无限逼近。";
	const { response, body } = await upload("数学讲义.txt", text);
	assert.equal(response.status, 200);
	const material = body.material!;
	assert.equal(material.title, "数学讲义");
	assert.deepEqual(material.sections, [
		{ title: "第一章 函数", line: 1 },
		{ title: "第二章 极限", line: 3 },
	]);
	const detail = await (await get(`?id=${material.id}`)).json() as { text: string };
	assert.equal(detail.text, text);
});

it("PDF 使用真实分页标记和页码，原件字节原样保留", async () => {
	const pdf = tinyPdf([
		{ runs: [{ text: "Week 1", x: 72, y: 720, size: 20 }, { text: "Body one", x: 72, y: 680 }] },
		{ runs: [{ text: "Week 2", x: 72, y: 720, size: 20 }, { text: "Body two", x: 72, y: 680 }] },
	]);
	const { response, body } = await upload("lecture.pdf", pdf);
	assert.equal(response.status, 200);
	const material = body.material!;
	assert.match(material.title, /Week 1/);
	assert.deepEqual(material.sections.map((section) => [section.title, section.page]), [["Week 1", 1], ["Week 2", 2]]);
	const detail = await (await get(`?id=${material.id}`)).json() as { text: string };
	const lines = detail.text.split("\n");
	for (const section of material.sections) assert.ok(lines[section.line - 1]!.includes(section.title));
	assert.match(detail.text, /--- Page 1 ---/);
	assert.match(detail.text, /--- Page 2 ---/);
	const original = await get(`?id=${material.id}&original=1`);
	assert.deepEqual(new Uint8Array(await original.arrayBuffer()), pdf);

	const fixture = new Uint8Array(fs.readFileSync(new URL("./fixtures/sample-3page.pdf", import.meta.url)));
	const real = await upload("sample-3page.pdf", fixture);
	assert.equal(real.response.status, 200);
	assert.equal(real.body.material!.size, fixture.byteLength);
	const realText = (await (await get(`?id=${real.body.material!.id}`)).json() as { text: string }).text;
	assert.match(realText, /--- Page 1 ---/);
	assert.match(realText, /--- Page 3 ---/);
	const realOriginal = await get(`?id=${real.body.material!.id}&original=1`);
	assert.deepEqual(new Uint8Array(await realOriginal.arrayBuffer()), fixture);
});

it("PDF 损坏或无文字时拒绝导入", async () => {
	const broken = await upload("broken.pdf", "%PDF-1.4\nnot really a pdf");
	assert.equal(broken.response.status, 400);
	assert.equal(typeof broken.body.error, "string");
	const scan = await upload("scan.pdf", tinyPdf([{ image: true }, {}]));
	assert.equal(scan.response.status, 400);
	assert.match(scan.body.error ?? "", /OCR|文字/);
});

it("SRT、VTT 与 HTML 结构化提取，保留时间戳且不带上脚本/样式", async () => {
	const srt = "1\n00:00:01,000 --> 00:00:03,000\n你好\n世界\n\n2\n00:00:04,000 --> 00:00:05,000\n<i>第二句</i>\n";
	const srtResult = await upload("字幕.srt", srt);
	assert.equal(srtResult.response.status, 200);
	const srtText = (await (await get(`?id=${srtResult.body.material!.id}`)).json() as { text: string }).text;
	assert.match(srtText, /\[00:00:01,000 --> 00:00:03,000\]\n你好\n世界/);
	assert.match(srtText, /\[00:00:04,000 --> 00:00:05,000\]\n第二句/);
	assert.equal(srtResult.body.material!.title, "字幕");

	const vtt = "WEBVTT\n\nNOTE 这是注释\n\ncue-1\n00:00:01.000 --> 00:00:02.500 align:start\n<v>Hello &amp; <b>world</b></v>\n";
	const vttResult = await upload("captions.vtt", vtt);
	assert.equal(vttResult.response.status, 200);
	const vttText = (await (await get(`?id=${vttResult.body.material!.id}`)).json() as { text: string }).text;
	assert.match(vttText, /\[00:00:01\.000 --> 00:00:02\.500\]\nHello & world/);
	assert.doesNotMatch(vttText, /NOTE|align:start/);

	const html = `<!doctype html><html><head><title>函数讲义</title><style>.hidden{display:none}</style><script>alert("x")</script></head>
<body><h1>函数</h1><p>第一段 <strong>重点</strong>。</p><ul><li>要点一</li><li>要点二</li></ul></body></html>`;
	const htmlResult = await upload("函数.html", html);
	assert.equal(htmlResult.response.status, 200);
	const htmlMaterial = htmlResult.body.material!;
	assert.equal(htmlMaterial.title, "函数讲义");
	const htmlText = (await (await get(`?id=${htmlMaterial.id}`)).json() as { text: string }).text;
	assert.match(htmlText, /# 函数/);
	assert.match(htmlText, /第一段/);
	assert.match(htmlText, /要点一/);
	assert.doesNotMatch(htmlText, /alert|hidden|display/);
	const first = htmlMaterial.sections[0]!;
	assert.ok(htmlText.split("\n")[first.line - 1]!.includes("函数"));
});

it("DOCX 按标题样式/大纲级别生成 Markdown 目录，并拒绝损坏或穿越 ZIP", async () => {
	const documentXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>第一章 力学</w:t></w:r></w:p>
<w:p><w:r><w:t>速度是</w:t></w:r><w:r><w:t>位移的变化率。</w:t></w:r></w:p>
<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>第二节 加速度</w:t></w:r></w:p>
<w:p><w:r><w:t>加速度描述速度变化。</w:t></w:r></w:p>
</w:body></w:document>`;
	const stylesXml = `<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style></w:styles>`;
	const docx = makeZip([
		{ name: "[Content_Types].xml", data: "<Types/>", method: 0 },
		{ name: "word/document.xml", data: documentXml },
		{ name: "word/styles.xml", data: stylesXml },
	]);
	const { response, body } = await upload("物理.docx", docx);
	assert.equal(response.status, 200);
	const material = body.material!;
	assert.equal(material.title, "第一章 力学");
	const detail = (await (await get(`?id=${material.id}`)).json() as { text: string }).text;
	assert.equal(detail, "# 第一章 力学\n\n速度是位移的变化率。\n\n## 第二节 加速度\n\n加速度描述速度变化。");
	assert.deepEqual(material.sections, [
		{ title: "第一章 力学", line: 1 },
		{ title: "第二节 加速度", line: 5 },
	]);
	const original = await get(`?id=${material.id}&original=1`);
	assert.deepEqual(new Uint8Array(await original.arrayBuffer()), docx);

	const traversal = makeZip([
		{ name: "../evil.xml", data: "<x/>" },
		{ name: "word/document.xml", data: documentXml },
	]);
	const traversalResult = await upload("evil.docx", traversal);
	assert.equal(traversalResult.response.status, 400);
	assert.equal(typeof traversalResult.body.error, "string");

	const oversized = makeZip([
		{ name: "word/document.xml", data: documentXml, declaredSize: 65 * 1024 * 1024 },
	]);
	const oversizedResult = await upload("huge.docx", oversized);
	assert.equal(oversizedResult.response.status, 400);
	assert.equal((await upload("bad.docx", "not a zip")).response.status, 400);
});

it("PPTX 按演示关系顺序提取标题与正文，页码为真实幻灯片序号", async () => {
	const presentation = `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rIdB"/><p:sldId id="257" r:id="rIdA"/></p:sldIdLst></p:presentation>`;
	const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdA" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rIdB" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>`;
	function slide(title: string, body: string) {
		return `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>
<p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp>
<p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr><p:txBody><a:p><a:r><a:t>${body}</a:t></a:r></a:p></p:txBody></p:sp>
</p:spTree></p:cSld></p:sld>`;
	}
	const pptx = makeZip([
		{ name: "ppt/presentation.xml", data: presentation },
		{ name: "ppt/_rels/presentation.xml.rels", data: rels },
		{ name: "ppt/slides/slide1.xml", data: slide("幻灯片一", "第一页正文") },
		{ name: "ppt/slides/slide2.xml", data: slide("幻灯片二", "第二页正文") },
	]);
	const { response, body } = await upload("课件.pptx", pptx);
	assert.equal(response.status, 200);
	const material = body.material!;
	assert.equal(material.title, "幻灯片二");
	const detail = (await (await get(`?id=${material.id}`)).json() as { text: string }).text;
	const lines = detail.split("\n");
	assert.match(detail, /--- Page 1 ---\n\n# 幻灯片二/);
	assert.match(detail, /--- Page 2 ---\n\n# 幻灯片一/);
	assert.deepEqual(material.sections.map((section) => [section.title, section.page]), [["幻灯片二", 1], ["幻灯片一", 2]]);
	for (const section of material.sections) assert.ok(lines[section.line - 1]!.includes(section.title));
});

it("上传校验、请求上限与错误结构保持一致", async () => {
	const missing = await POST(new Request("http://localhost/api/huoran/materials", { method: "POST", body: new FormData() }));
	assert.equal(missing.status, 400);
	assert.equal(typeof ((await missing.json()) as { error: string }).error, "string");

	const wrongField = await POST(uploadRequest("notes.md", "# hi", "files"));
	assert.equal(wrongField.status, 400);
	assert.equal(typeof ((await wrongField.json()) as { error: string }).error, "string");

	const multiple = new FormData();
	multiple.append("file", new File(["a"], "a.md"));
	multiple.append("file", new File(["b"], "b.md"));
	const multipleResult = await POST(new Request("http://localhost/api/huoran/materials", { method: "POST", body: multiple }));
	assert.equal(multipleResult.status, 400);

	const unsupported = await upload("program.exe", "MZ");
	assert.equal(unsupported.response.status, 400);
	assert.match(unsupported.body.error ?? "", /不支持/);

	const binary = await upload("binary.txt", new Uint8Array([0x61, 0x00, 0x62]));
	assert.equal(binary.response.status, 400);
	assert.equal(typeof binary.body.error, "string");

	const invalidUtf8 = await upload("bad.txt", new Uint8Array([0xff, 0xfe]));
	assert.equal(invalidUtf8.response.status, 400);

	const declaredOversize = new Request("http://localhost/api/huoran/materials", {
		method: "POST",
		body: "x",
		headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(MAX_MATERIAL_BODY_BYTES + 1) },
	});
	const oversizeResult = await POST(declaredOversize);
	assert.equal(oversizeResult.status, 413);
	assert.equal(typeof ((await oversizeResult.json()) as { error: string }).error, "string");

	const hugeForm = new FormData();
	hugeForm.append("file", new File([new Uint8Array(MAX_MATERIAL_FILE_BYTES + 1)], "huge.txt"));
	const huge = await POST(new Request("http://localhost/api/huoran/materials", { method: "POST", body: hugeForm }));
	assert.equal(huge.status, 413);
	assert.equal(typeof ((await huge.json()) as { error: string }).error, "string");
});

it("原件下载头安全转义，非法 id/路径穿越不触碰外部文件，删除拒绝陌生内容", async () => {
	const sentinelDir = path.join(dataDir, "huoran");
	fs.mkdirSync(sentinelDir, { recursive: true });
	const sentinel = path.join(sentinelDir, "outside.txt");
	fs.writeFileSync(sentinel, "keep me");
	assert.equal((await get("?id=../outside.txt")).status, 400);
	assert.equal((await del("../outside.txt")).status, 400);
	assert.equal(fs.readFileSync(sentinel, "utf-8"), "keep me");

	const { body } = await upload("evil\"\r\nX-Test: yes.md", "# 安全\n\n正文");
	const material = body.material!;
	const original = await get(`?id=${material.id}&original=1`);
	const disposition = original.headers.get("content-disposition") ?? "";
	assert.match(disposition, /^attachment;/);
	assert.doesNotMatch(disposition, /[\r\n]/);
	assert.doesNotMatch(original.headers.keys().next().value ?? "", /x-test/);
	assert.equal(original.headers.get("x-test"), null);

	const directory = path.join(dataDir, "huoran", "materials", material.id);
	fs.writeFileSync(path.join(directory, "unexpected.txt"), "do not delete");
	const refused = await del(material.id);
	assert.equal(refused.status, 409);
	assert.equal(typeof ((await refused.json()) as { error: string }).error, "string");
	assert.equal(fs.readFileSync(path.join(directory, "unexpected.txt"), "utf-8"), "do not delete");
	assert.ok(fs.existsSync(path.join(directory, "meta.json")));
	fs.unlinkSync(path.join(directory, "unexpected.txt"));
	assert.equal((await del(material.id)).status, 200);
	assert.equal(fs.readFileSync(sentinel, "utf-8"), "keep me");
	assert.equal(fs.existsSync(sentinel), true);

	assert.equal(networkCalls, 0);
});
