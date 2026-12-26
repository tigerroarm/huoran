import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";
import { createCanvas } from "@napi-rs/canvas";

// 必须在导入服务端模块前隔离数据目录与所有媒体工具配置。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-material-ocr-enhancement-test-"));
const fixtureDir = path.join(root, "fixtures");
fs.mkdirSync(fixtureDir, { recursive: true });

const ENV_KEYS = [
	"LH_TESSERACT_CMD",
	"LH_TESSERACT_LANG",
	"LH_TESSDATA_DIR",
	"LH_PUBLIC_DEMO",
	"VERCEL",
	"VERCEL_ENV",
] as const;
const initialEnv = new Map<string, string | undefined>();
for (const key of ENV_KEYS) {
	initialEnv.set(key, process.env[key]);
	delete process.env[key];
}

const media = await import("../src/server/material-media.ts");
const enhancement = await import("../src/server/material-ocr-enhancement.ts");

after(() => {
	for (const [key, value] of initialEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

const unsupportedShebang = process.platform === "win32" || /\s/.test(process.execPath);

async function withEnv<T>(values: Record<string, string | undefined>, work: () => Promise<T>): Promise<T> {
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

async function rejectMedia(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		const failure = error as Error & { status?: number; code?: string };
		return { message: failure.message, status: failure.status, code: failure.code };
	}
	assert.fail("expected media operation to fail");
}

interface FakeWord {
	text: string;
	conf: number;
}

interface FakeLine {
	left: number;
	top: number;
	width: number;
	height: number;
	words: FakeWord[];
}

const TSV_HEADER = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext";

function tsvOutput(
	lines: FakeLine[],
	textLines: string[],
	options: { reversed?: boolean; pageWidth?: number; pageHeight?: number } = {},
): string {
	const pageWidth = options.pageWidth ?? 1700;
	const pageHeight = options.pageHeight ?? 1000;
	const rows = [
		TSV_HEADER,
		`1\t1\t0\t0\t0\t0\t0\t0\t${pageWidth}\t${pageHeight}\t-1\t`,
		`2\t1\t1\t0\t0\t0\t0\t0\t${pageWidth}\t${pageHeight}\t-1\t`,
		`3\t1\t1\t1\t0\t0\t0\t0\t${pageWidth}\t${pageHeight}\t-1\t`,
	];
	lines.forEach((line, lineIndex) => {
		const lineNum = lineIndex + 1;
		rows.push(`4\t1\t1\t1\t${lineNum}\t0\t${line.left}\t${line.top}\t${line.width}\t${line.height}\t-1\t`);
		let wordLeft = line.left;
		const wordWidth = Math.max(1, Math.floor(line.width / line.words.length));
		line.words.forEach((word, wordIndex) => {
			rows.push(
				`5\t1\t1\t1\t${lineNum}\t${wordIndex + 1}\t${wordLeft}\t${line.top}\t${wordWidth}\t${line.height}\t${word.conf}\t${word.text}`,
			);
			wordLeft += wordWidth;
		});
	});
	const tsv = `${rows.join("\n")}\n`;
	const text = textLines.join("\n");
	return options.reversed ? `${text}${tsv}` : `${tsv}${text}`;
}

function firstLayout(options: { reversed?: boolean } = {}): string {
	return tsvOutput([
		{ left: 100, top: 100, width: 800, height: 80, words: [{ text: "旧词", conf: 30 }] },
		{ left: 100, top: 300, width: 400, height: 40, words: [{ text: "普通行", conf: 95 }] },
	], ["旧词", "", "普通行", ""], options);
}

function improvedLayout(options: { reversed?: boolean; lowConf?: number; normalText?: string } = {}): string {
	return tsvOutput([
		{ left: 75, top: 75, width: 600, height: 60, words: [{ text: "正确词", conf: options.lowConf ?? 88 }] },
		{
			left: 75,
			top: 225,
			width: 300,
			height: 30,
			words: [{ text: options.normalText ?? "被改写但不应替换", conf: 99 }],
		},
	], ["正确词", "", options.normalText ?? "被改写但不应替换", ""], options);
}

function pngWithChunks(width: number, height: number, animated = false): Buffer {
	const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const chunk = (type: string, payload: Buffer): Buffer => {
		const bytes = Buffer.alloc(12 + payload.length);
		bytes.writeUInt32BE(payload.length, 0);
		bytes.write(type, 4, "ascii");
		payload.copy(bytes, 8);
		return bytes;
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = 2;
	const parts = [signature, chunk("IHDR", header)];
	if (animated) {
		const animation = Buffer.alloc(8);
		animation.writeUInt32BE(2, 0);
		parts.push(chunk("acTL", animation));
	}
	parts.push(chunk("IDAT", Buffer.alloc(0)));
	return Buffer.concat(parts);
}

function webpWithFlags(width: number, height: number, flags = 0): Buffer {
	const payload = Buffer.alloc(10);
	payload[0] = flags;
	payload.writeUIntLE(width - 1, 4, 3);
	payload.writeUIntLE(height - 1, 7, 3);
	const chunk = Buffer.alloc(8 + payload.length);
	chunk.write("VP8X", 0, "ascii");
	chunk.writeUInt32LE(payload.length, 4);
	payload.copy(chunk, 8);
	const header = Buffer.alloc(12);
	header.write("RIFF", 0, "ascii");
	header.writeUInt32LE(chunk.length + 4, 4);
	header.write("WEBP", 8, "ascii");
	return Buffer.concat([header, chunk]);
}

function jpegWithDimensions(width: number, height: number): Buffer {
	const bytes = Buffer.alloc(21);
	bytes.set([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8], 0);
	bytes.writeUInt16BE(height, 7);
	bytes.writeUInt16BE(width, 9);
	return bytes;
}

it("仅对安全校验通过的非动画有限大图启用增强", () => {
	assert.deepEqual(enhancement.ocrEnhancementGeometry(pngWithChunks(1700, 1000), "png"), {
		width: 1700,
		height: 1000,
		mimeType: "image/png",
	});
	assert.equal(enhancement.ocrEnhancementGeometry(pngWithChunks(1200, 800), "png"), null);
	assert.equal(enhancement.ocrEnhancementGeometry(pngWithChunks(4000, 3000), "png"), null);
	assert.equal(enhancement.ocrEnhancementGeometry(pngWithChunks(1700, 1000, true), "png"), null);
	assert.equal(enhancement.ocrEnhancementGeometry(Buffer.from(pngWithChunks(1700, 1000).subarray(0, 24)), "png"), null);
	assert.deepEqual(enhancement.ocrEnhancementGeometry(webpWithFlags(1700, 1000, 0x10), "webp"), {
		width: 1700,
		height: 1000,
		mimeType: "image/webp",
	});
	assert.equal(enhancement.ocrEnhancementGeometry(webpWithFlags(1700, 1000, 0x02), "webp"), null);
	assert.deepEqual(enhancement.ocrEnhancementGeometry(jpegWithDimensions(1700, 1000), "jpeg"), {
		width: 1700,
		height: 1000,
		mimeType: "image/jpeg",
	});
	assert.equal(enhancement.ocrEnhancementGeometry(jpegWithDimensions(1200, 800), "jpeg"), null);
});

it("解析 TSV 在前后两种顺序，按字符数加权置信度并保留空白行映射", () => {
	const layout = tsvOutput([
		{ left: 10, top: 20, width: 200, height: 80, words: [{ text: "专", conf: 10 }, { text: "有名", conf: 40 }] },
		{ left: 10, top: 150, width: 120, height: 30, words: [{ text: "正常", conf: 95 }] },
	], ["专有名", "", "正常", ""]);
	const parsed = enhancement.parseOcrLayoutOutput(layout);
	assert.ok(parsed);
	assert.equal(parsed.lines.length, 2);
	assert.equal(parsed.lines[0]!.conf, 30);
	assert.equal(parsed.lines[0]!.height, 80);
	assert.equal(parsed.lines[1]!.conf, 95);
	assert.deepEqual(parsed.lineTextIndexes, [0, 2]);
	assert.equal(parsed.rawLines.length, 3);
	assert.equal(enhancement.hasLowConfidenceLargeLine(parsed), true);

	const reversed = enhancement.parseOcrLayoutOutput(tsvOutput([
		{ left: 10, top: 20, width: 200, height: 80, words: [{ text: "专", conf: 10 }, { text: "有名", conf: 40 }] },
		{ left: 10, top: 150, width: 120, height: 30, words: [{ text: "正常", conf: 95 }] },
	], ["专有名", "", "正常", ""], { reversed: true }));
	assert.ok(reversed);
	assert.equal(reversed.lines[0]!.conf, 30);
	assert.deepEqual(reversed.lineTextIndexes, [0, 2]);

	const normal = enhancement.parseOcrLayoutOutput(tsvOutput([
		{ left: 10, top: 20, width: 200, height: 80, words: [{ text: "正常", conf: 95 }] },
	], ["正常", ""]));
	assert.ok(normal);
	assert.equal(enhancement.hasLowConfidenceLargeLine(normal), false);

	const orphanRow = `${TSV_HEADER}\n5\t1\t1\t1\t1\t1\t10\t10\t20\t20\t90\t坏行\n正文\n`;
	assert.equal(enhancement.parseOcrLayoutOutput(orphanRow), null);
	assert.equal(enhancement.parseOcrLayoutOutput(`${TSV_HEADER}\n正文\n`), null);
	assert.equal(
		enhancement.parseOcrLayoutOutput(tsvOutput([
			{ left: 10, top: 20, width: 200, height: 80, words: [{ text: "正常", conf: 95 }] },
		], ["别的文字", ""])),
		null,
	);
	assert.equal(
		enhancement.parseOcrLayoutOutput(`${layout}${layout}`),
		null,
	);
	assert.equal(
		enhancement.parseOcrLayoutOutput(`前文\n${tsvOutput([
			{ left: 10, top: 20, width: 200, height: 80, words: [{ text: "正常", conf: 95 }] },
		], ["正常", ""])}后文\n`),
		null,
	);
});

it("仅替换结构对齐且置信度明显提升的大字低置信度行，保留其余内容与排版", () => {
	const original = enhancement.parseOcrLayoutOutput(firstLayout());
	const improved = enhancement.parseOcrLayoutOutput(improvedLayout());
	assert.ok(original && improved);
	assert.equal(
		enhancement.mergeEnhancedOcrText(original, improved, 0.75, 0.75),
		"正确词\n\n普通行",
	);

	for (const lowConf of [44, 69, 70]) {
		const candidate = enhancement.parseOcrLayoutOutput(improvedLayout({ lowConf }));
		assert.ok(candidate);
		const merged = enhancement.mergeEnhancedOcrText(original, candidate, 0.75, 0.75);
		const shouldReplace = lowConf === 70;
		assert.equal(
			merged,
			shouldReplace ? "正确词\n\n普通行" : original.rawText,
			`new conf ${lowConf} 只在增益>=15且新分>=70时替换`,
		);
	}

	const reversed = enhancement.parseOcrLayoutOutput(improvedLayout({ reversed: true }));
	assert.ok(reversed);
	assert.equal(enhancement.mergeEnhancedOcrText(original, reversed, 0.75, 0.75), "正确词\n\n普通行");

	const shifted = enhancement.parseOcrLayoutOutput(tsvOutput([
		{ left: 75, top: 75, width: 600, height: 60, words: [{ text: "正确词", conf: 88 }] },
		{ left: 75, top: 400, width: 300, height: 30, words: [{ text: "普通行", conf: 99 }] },
	], ["正确词", "", "普通行", ""]));
	assert.ok(shifted);
	assert.equal(enhancement.mergeEnhancedOcrText(original, shifted, 0.75, 0.75), null);

	const fewerLines = enhancement.parseOcrLayoutOutput(tsvOutput([
		{ left: 75, top: 75, width: 600, height: 60, words: [{ text: "正确词", conf: 88 }] },
	], ["正确词", ""]));
	assert.ok(fewerLines);
	assert.equal(enhancement.mergeEnhancedOcrText(original, fewerLines, 0.75, 0.75), null);

	const noBlank = enhancement.parseOcrLayoutOutput(tsvOutput([
		{ left: 75, top: 75, width: 600, height: 60, words: [{ text: "正确词", conf: 88 }] },
		{ left: 75, top: 225, width: 300, height: 30, words: [{ text: "普通行", conf: 99 }] },
	], ["正确词", "普通行", ""]));
	assert.ok(noBlank);
	assert.equal(enhancement.mergeEnhancedOcrText(original, noBlank, 0.75, 0.75), null);

	const smallOld = enhancement.parseOcrLayoutOutput(tsvOutput([
		{ left: 10, top: 20, width: 200, height: 55, words: [{ text: "旧词", conf: 30 }] },
	], ["旧词", ""]));
	const smallNew = enhancement.parseOcrLayoutOutput(tsvOutput([
		{ left: 8, top: 15, width: 150, height: 41, words: [{ text: "正确词", conf: 90 }] },
	], ["正确词", ""]));
	assert.ok(smallOld && smallNew);
	assert.equal(enhancement.mergeEnhancedOcrText(smallOld, smallNew, 0.75, 0.75), smallOld.rawText);
});

function readMarker(marker: string): Array<Record<string, unknown>> {
	if (!fs.existsSync(marker)) return [];
	return fs.readFileSync(marker, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

interface FakeToolConfig {
	mode: string;
	firstLayout?: string;
	secondLayout?: string;
	plainText?: string;
	largeBytes?: number;
}

function fakeTesseract(name: string, config: FakeToolConfig): { tool: string; marker: string } {
	const marker = path.join(fixtureDir, `${name}.jsonl`);
	fs.rmSync(marker, { force: true });
	const file = path.join(fixtureDir, `${name}.cjs`);
	const script = `#!${process.execPath}
const fs = require("node:fs");
const markerPath = ${JSON.stringify(marker)};
const config = ${JSON.stringify(config)};
const args = process.argv.slice(2);
const input = fs.readFileSync(0);
const isPng = input.length >= 24 && input[0] === 0x89 && input[1] === 0x50 && input[2] === 0x4e && input[3] === 0x47;
const stdinPng = isPng ? { width: input.readUInt32BE(16), height: input.readUInt32BE(20) } : null;
let previous = [];
try {
  previous = fs.readFileSync(markerPath, "utf8").split("\\n").filter(Boolean).map((line) => JSON.parse(line));
} catch {}
const layout = args.includes("tessedit_create_tsv=1");
const layoutCallIndex = previous.filter((entry) => entry.layout).length;
fs.appendFileSync(markerPath, JSON.stringify({
  args,
  layout,
  layoutCallIndex,
  stdinLength: input.length,
  stdinHead: input.subarray(0, 8).toString("hex"),
  stdinPng,
  cwd: process.cwd(),
  env: { ...process.env },
  pid: process.pid,
}) + "\\n");
if (config.mode === "layout-hang" && layout) {
  setInterval(() => {}, 1000);
} else if (config.mode === "layout-large" && layout) {
  process.stdout.write("x".repeat(config.largeBytes || 4096));
} else if (config.mode === "layout-malformed" && layout) {
  process.stdout.write(${JSON.stringify(`${TSV_HEADER}\n5\t1\t1\t1\t1\t1\t10\t10\t20\t20\t90\t漏网\n正文\n`)});
} else if (config.mode === "second-hang" && layout) {
  if (layoutCallIndex === 0) process.stdout.write(config.firstLayout);
  else setInterval(() => {}, 1000);
} else if (config.mode === "second-fail" && layout) {
  if (layoutCallIndex === 0) process.stdout.write(config.firstLayout);
  else process.exit(1);
} else if (config.mode === "second-malformed" && layout) {
  if (layoutCallIndex === 0) process.stdout.write(config.firstLayout);
  else process.stdout.write("broken\\n");
} else if (layout) {
  process.stdout.write(layoutCallIndex === 0 ? config.firstLayout : config.secondLayout);
} else {
  process.stdout.write(config.plainText || "");
}
`;
	fs.writeFileSync(file, script, { encoding: "utf8", mode: 0o755 });
	fs.chmodSync(file, 0o755);
	return { tool: file, marker };
}

function largePng(): Buffer {
	const canvas = createCanvas(1700, 1000);
	const context = canvas.getContext("2d");
	context.fillStyle = "#ffffff";
	context.fillRect(0, 0, 1700, 1000);
	return canvas.toBuffer("image/png");
}

const LARGE_PNG = largePng();

it("有限大图在低置信度大字行时缩至 75% 二次识别并只替换该行", { skip: unsupportedShebang, timeout: 15000 }, async () => {
	const original = Buffer.from(LARGE_PNG);
	const { tool, marker } = fakeTesseract("enhance-success", {
		mode: "success",
		firstLayout: firstLayout(),
		secondLayout: improvedLayout(),
		plainText: "不应走普通流程\n",
	});
	await withEnv({ LH_TESSERACT_CMD: tool }, async () => {
		const result = await media.recognizeMaterialImage(LARGE_PNG, "png");
		assert.equal(result.text, "正确词\n\n普通行");
		assert.doesNotMatch(result.text, /level\tpage_num|旧词|被改写/);
	});
	assert.deepEqual(LARGE_PNG, original, "原图字节保持不变");
	const entries = readMarker(marker);
	assert.equal(entries.length, 2);
	assert.ok(entries.every((entry) => entry.layout === true));
	assert.equal(entries[1]!.layoutCallIndex, 1);
	const args = entries[0]!.args as string[];
	const psmIndex = args.indexOf("--psm");
	assert.deepEqual(args.slice(psmIndex), [
		"--psm", "6",
		"-c", "tessedit_create_tsv=1",
		"-c", "tessedit_create_txt=1",
	]);
	assert.deepEqual(entries[1]!.args, args);
	assert.equal(entries[0]!.stdinLength, LARGE_PNG.length);
	assert.deepEqual(entries[0]!.stdinPng, { width: 1700, height: 1000 });
	assert.deepEqual(entries[1]!.stdinPng, { width: 1275, height: 750 }, "第二次使用缩至 75% 的图片副本");
	assert.equal(entries[0]!.cwd, entries[1]!.cwd);
	assert.equal(fs.existsSync(entries[0]!.cwd as string), false);
	assert.equal(Object.keys(entries[0]!.env as Record<string, string>).some((key) => key.startsWith("LH_")), false);
});

it("格式合法但无低置信度大字行时只识别一次并剥离 TSV", { skip: unsupportedShebang, timeout: 15000 }, async () => {
	const { tool, marker } = fakeTesseract("enhance-no-candidate", {
		mode: "success",
		firstLayout: tsvOutput([
			{ left: 100, top: 100, width: 600, height: 80, words: [{ text: "正常大字", conf: 92 }] },
		], ["正常大字", ""]),
		plainText: "不应走普通流程\n",
	});
	await withEnv({ LH_TESSERACT_CMD: tool }, async () => {
		const result = await media.recognizeMaterialImage(LARGE_PNG, "png");
		assert.equal(result.text, "正常大字");
		assert.doesNotMatch(result.text, /level\tpage_num/);
	});
	const entries = readMarker(marker);
	assert.equal(entries.length, 1);
	assert.equal(entries[0]!.layout, true);
});

it("布局输出格式不明或输出过大时回退原图普通 OCR，布局超时耗尽预算则失败且不泄露 TSV", { skip: unsupportedShebang, timeout: 15000 }, async () => {
	const malformed = fakeTesseract("enhance-malformed", { mode: "layout-malformed", plainText: "正常原图识别\n" });
	await withEnv({ LH_TESSERACT_CMD: malformed.tool }, async () => {
		const result = await media.recognizeMaterialImage(LARGE_PNG, "png");
		assert.equal(result.text, "正常原图识别");
	});
	let entries = readMarker(malformed.marker);
	assert.equal(entries.length, 2);
	assert.equal(entries[0]!.layout, true);
	assert.equal(entries[1]!.layout, false);
	assert.equal(entries[1]!.stdinLength, LARGE_PNG.length);
	assert.deepEqual((entries[1]!.args as string[]).slice(-2), ["--psm", "6"]);
	assert.equal(Object.keys(entries[0]!.env as Record<string, string>).some((key) => key.startsWith("LH_")), false);
	assert.equal(fs.existsSync(entries[0]!.cwd as string), false);

	const oversized = fakeTesseract("enhance-oversized", {
		mode: "layout-large",
		largeBytes: 4096,
		plainText: "输出上限后回退\n",
	});
	await withEnv({ LH_TESSERACT_CMD: oversized.tool }, async () => {
		const result = await media.recognizeMaterialImage(LARGE_PNG, "png", { maxOutputBytes: 128, timeoutMs: 5000 });
		assert.equal(result.text, "输出上限后回退");
	});
	entries = readMarker(oversized.marker);
	assert.equal(entries.length, 2);
	assert.equal(entries[0]!.layout, true);
	assert.equal(entries[1]!.layout, false);

	const hanging = fakeTesseract("enhance-hanging", { mode: "layout-hang", plainText: "超时后不应再回退\n" });
	const started = Date.now();
	const timedOut = await withEnv({ LH_TESSERACT_CMD: hanging.tool }, () =>
		rejectMedia(media.recognizeMaterialImage(LARGE_PNG, "png", { timeoutMs: 800 })),
	);
	assert.equal(timedOut.status, 400);
	assert.equal(timedOut.code, "timeout");
	assert.match(timedOut.message, /超时/);
	assert.ok(Date.now() - started < 2500, "布局超时后不得再占用第二份预算");
	entries = readMarker(hanging.marker);
	assert.equal(entries.length, 1, "总预算耗尽后不得再启动回退 OCR");
	assert.equal(entries[0]!.layout, true);
	assert.throws(() => process.kill(entries[0]!.pid as number, 0), /ESRCH/);
	assert.equal(fs.existsSync(entries[0]!.cwd as string), false);
});

it("OCR 重试与总时长共享同一预算，取消时终止重试子进程并清理临时目录", { skip: unsupportedShebang, timeout: 15000 }, async () => {
	const budget = fakeTesseract("enhance-retry-budget", {
		mode: "second-hang",
		firstLayout: firstLayout(),
		plainText: "不应走普通流程\n",
	});
	await withEnv({ LH_TESSERACT_CMD: budget.tool }, async () => {
		const started = Date.now();
		const result = await media.recognizeMaterialImage(LARGE_PNG, "png", { timeoutMs: 2000 });
		assert.equal(result.text, "旧词\n\n普通行", "重试耗尽预算时保留已识别的原图 OCR");
		assert.ok(Date.now() - started < 3200, "总时长不能按单次重试累加为两倍预算");
	});
	let entries = readMarker(budget.marker);
	assert.equal(entries.length, 2);
	assert.ok(entries.every((entry) => entry.layout === true));
	assert.throws(() => process.kill(entries[1]!.pid as number, 0), /ESRCH/);
	assert.equal(fs.existsSync(entries[0]!.cwd as string), false);

	const retryCancel = fakeTesseract("enhance-retry-cancel", {
		mode: "second-hang",
		firstLayout: firstLayout(),
		plainText: "不应走普通流程\n",
	});
	await withEnv({ LH_TESSERACT_CMD: retryCancel.tool }, async () => {
		const controller = new AbortController();
		const reason = new Error("cancel retry");
		const pending = media.recognizeMaterialImage(LARGE_PNG, "png", {
			timeoutMs: 8000,
			signal: controller.signal,
		});
		try {
			const deadline = Date.now() + 5000;
			while (readMarker(retryCancel.marker).length < 2 && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			assert.equal(readMarker(retryCancel.marker).length, 2, "二次识别应已启动");
			controller.abort(reason);
			await assert.rejects(pending, (error) => error === reason);
		} finally {
			controller.abort(reason);
			await pending.catch(() => undefined);
		}
	});
	entries = readMarker(retryCancel.marker);
	assert.equal(entries.length, 2, "取消后不得再启动新进程");
	assert.throws(() => process.kill(entries[1]!.pid as number, 0), /ESRCH/);
	assert.equal(fs.existsSync(entries[0]!.cwd as string), false);

	const preAbort = fakeTesseract("enhance-pre-abort", {
		mode: "success",
		firstLayout: firstLayout(),
		plainText: "不应启动进程\n",
	});
	const preController = new AbortController();
	const preReason = new Error("pre cancelled");
	preController.abort(preReason);
	await withEnv({ LH_TESSERACT_CMD: preAbort.tool }, async () => {
		await assert.rejects(
			media.recognizeMaterialImage(LARGE_PNG, "png", { signal: preController.signal }),
			(error) => error === preReason,
		);
	});
	assert.equal(readMarker(preAbort.marker).length, 0);
});

it("二次布局识别失败或格式异常时保留原图 OCR 结果", { skip: unsupportedShebang, timeout: 15000 }, async () => {
	for (const mode of ["second-fail", "second-malformed"]) {
		const { tool, marker } = fakeTesseract(`enhance-${mode}`, {
			mode,
			firstLayout: firstLayout(),
			plainText: "不应走普通流程\n",
		});
		await withEnv({ LH_TESSERACT_CMD: tool }, async () => {
			const result = await media.recognizeMaterialImage(LARGE_PNG, "png");
			assert.equal(result.text, "旧词\n\n普通行", mode);
			assert.doesNotMatch(result.text, /level\tpage_num|正确词|broken/);
		});
		const entries = readMarker(marker);
		assert.equal(entries.length, 2, mode);
		assert.ok(entries.every((entry) => entry.layout === true), mode);
		assert.equal(fs.existsSync(entries[0]!.cwd as string), false, mode);
	}
});
