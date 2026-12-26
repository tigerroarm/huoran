import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, it } from "node:test";

// 必须在导入服务端模块前隔离数据目录、认证文件与所有媒体工具配置。
const root = fs.mkdtempSync(path.join(os.tmpdir(), "lh-material-media-test-"));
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
	"LH_FFMPEG_CMD",
	"LH_WHISPER_CMD",
	"LH_WHISPER_MODEL",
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
	throw new Error("Unexpected network in material media tests");
};

const media = await import("../src/server/material-media.ts");
const {
	importLearningMaterial,
	readLearningMaterial,
} = await import("../src/server/learning-materials.ts");

after(() => {
	globalThis.fetch = originalFetch;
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

function encode(input: string | Uint8Array): Uint8Array {
	return typeof input === "string" ? new TextEncoder().encode(input) : input;
}

async function upload(name: string, input: string | Uint8Array) {
	const bytes = encode(input);
	const material = await importLearningMaterial(new File([new Uint8Array(bytes)], name));
	return { material, bytes };
}

async function rejectUpload(name: string, input: string | Uint8Array) {
	try {
		await upload(name, input);
	} catch (error) {
		const failure = error as Error & { status?: number };
		return { message: failure.message, status: failure.status };
	}
	assert.fail(`expected upload of ${name} to fail`);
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

const PNG = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.from("fake-png-payload"),
]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("fake-jpeg-payload")]);
const WEBP = (() => {
	const bytes = Buffer.alloc(20);
	bytes.write("RIFF", 0, "ascii");
	bytes.writeUInt32LE(12, 4);
	bytes.write("WEBP", 8, "ascii");
	bytes.write("VP8 ", 12, "ascii");
	bytes.writeUInt32LE(4, 16);
	return bytes;
})();

function isoBmff(brand = "isom"): Buffer {
	const bytes = Buffer.alloc(24);
	bytes.writeUInt32BE(24, 0);
	bytes.write("ftyp", 4, "ascii");
	bytes.write(brand, 8, "ascii");
	return bytes;
}

function ebml(): Buffer {
	return Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04]);
}

const MP4 = isoBmff("isom");
const MOV = isoBmff("qt  ");
const WEBM = ebml();
const MKV = ebml();

function markerFor(name: string): string {
	const marker = path.join(fixtureDir, `${name}.jsonl`);
	try { fs.unlinkSync(marker); } catch { /* 初始不存在 */ }
	return marker;
}

function readMarker(marker: string): Array<Record<string, unknown>> {
	if (!fs.existsSync(marker)) return [];
	return fs.readFileSync(marker, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function waitForMarker(marker: string, count = 1, timeoutMs = 5000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (readMarker(marker).length < count && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.ok(readMarker(marker).length >= count, "假工具应已启动并写入标记");
}

function materialEntries(): string[] {
	const dir = path.join(dataDir, "huoran", "materials");
	try {
		return fs.readdirSync(dir).sort();
	} catch {
		return [];
	}
}

function snapshotSource(marker: string): string {
	return `
const fs = require("node:fs");
const path = require("node:path");
const markerPath = ${JSON.stringify(marker)};
const processArgs = process.argv.slice(2);
function snapshot() {
  const cwd = process.cwd();
  let files = [];
  try {
    files = fs.readdirSync(cwd).map((name) => {
      const stat = fs.lstatSync(path.join(cwd, name));
      return { name, mode: stat.mode & 0o777, size: stat.size };
    });
  } catch {}
  let cwdMode = null;
  try { cwdMode = fs.statSync(cwd).mode & 0o777; } catch {}
  let homeMode = null;
  try { homeMode = process.env.HOME ? fs.statSync(process.env.HOME).mode & 0o777 : null; } catch {}
  let homeReal = null;
  try { homeReal = process.env.HOME ? fs.realpathSync(process.env.HOME) : null; } catch {}
  let cwdReal = null;
  try { cwdReal = fs.realpathSync(cwd); } catch {}
  return {
    args: processArgs,
    env: { ...process.env },
    envKeys: Object.keys(process.env).sort(),
    cwd,
    cwdReal,
    cwdMode,
    homeMode,
    homeReal,
    files,
    pid: process.pid,
  };
}
function appendMarker(extra) {
  fs.appendFileSync(markerPath, JSON.stringify({ ...snapshot(), ...extra }) + "\\n");
}
`;
}

function writeFakeTool(name: string, body: string): string {
	const file = path.join(fixtureDir, `${name}.cjs`);
	fs.writeFileSync(file, `#!${process.execPath}\n${body}\n`, { encoding: "utf8", mode: 0o755 });
	fs.chmodSync(file, 0o755);
	return file;
}

function tesseractTool(name: string, mode: "success" | "missing-lang" | "partial-lang" | "empty" | "hang" | "large" | "gate", marker: string, gateDir?: string): string {
	const source = `${snapshotSource(marker)}
const input = fs.readFileSync(0);
const mode = ${JSON.stringify(mode)};
if (mode === "success") {
  appendMarker({ tool: "tesseract", stdinLength: input.length, stdinHead: input.subarray(0, 8).toString("hex") });
  process.stdout.write("板书第一行：极限的定义\\n第二行：导数表示瞬时变化率\\n\\f");
} else if (mode === "missing-lang") {
  appendMarker({ tool: "tesseract", stdinLength: input.length });
  process.stderr.write("Error opening data file /opt/homebrew/share/tessdata/chi_sim.traineddata\\nFailed loading language 'chi_sim'\\nTesseract couldn't load any languages!\\n");
  process.exit(1);
} else if (mode === "partial-lang") {
  appendMarker({ tool: "tesseract", stdinLength: input.length });
  process.stderr.write("Error opening data file /opt/homebrew/share/tessdata/chi_sim.traineddata\\nFailed loading language 'chi_sim'\\n");
  process.stdout.write("English fallback only\\n");
} else if (mode === "empty") {
  appendMarker({ tool: "tesseract", stdinLength: input.length });
  process.stdout.write("   \\n\\f\\n");
} else if (mode === "large") {
  appendMarker({ tool: "tesseract", stdinLength: input.length });
  process.stdout.write("x".repeat(4096));
} else if (mode === "hang") {
  appendMarker({ tool: "tesseract", stdinLength: input.length });
  setInterval(() => {}, 1000);
} else if (mode === "gate") {
  const gate = ${JSON.stringify(gateDir)};
  appendMarker({ tool: "tesseract", stdinLength: input.length });
  fs.writeFileSync(path.join(gate, "started-" + process.pid), "1");
  const deadline = Date.now() + 8000;
  const timer = setInterval(() => {
    if (fs.existsSync(path.join(gate, "release"))) {
      clearInterval(timer);
      process.stdout.write("并发识别结果");
    } else if (Date.now() > deadline) {
      clearInterval(timer);
      process.exit(2);
    }
  }, 20);
}
`;
	return writeFakeTool(name, source);
}

interface FakeFfmpegConfig {
	subtitle: "srt" | "no-track" | "empty" | "large" | "error" | "hang";
	audio?: "wav" | "no-audio";
	audioSeconds?: number;
	srt?: string;
}

function wavBuilderSource(): string {
	return `
function pcmWav(seconds) {
  const pcmBytes = Math.max(0, Math.round(seconds * 16000)) * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcmBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcmBytes, 40);
  return Buffer.concat([header, Buffer.alloc(pcmBytes)]);
}
`;
}

function ffmpegTool(name: string, config: FakeFfmpegConfig, marker: string): string {
	const source = `${snapshotSource(marker)}
${wavBuilderSource()}
const config = ${JSON.stringify(config)};
const args = processArgs;
let fd3Length = null;
let fd3Head = null;
let fd3Error = null;
try {
  const fd3 = fs.readFileSync(3);
  fd3Length = fd3.length;
  fd3Head = fd3.subarray(0, 8).toString("hex");
} catch (error) {
  fd3Error = error.code || String(error);
}
appendMarker({ tool: "ffmpeg", fd3Length, fd3Head, fd3Error });
const isSubtitle = args.includes("0:s:0");
const isAudio = args.includes("0:a:0");
if (isSubtitle) {
  if (config.subtitle === "srt") {
    process.stdout.write(config.srt || "1\\n00:00:01,000 --> 00:00:03,000\\n老师板书：极限\\n\\n2\\n00:00:04,500 --> 00:00:06,000\\n<i>导数</i>\\n");
  } else if (config.subtitle === "no-track") {
    process.stderr.write("Stream map '0:s:0' matches no streams.\\n");
    process.exit(1);
  } else if (config.subtitle === "empty") {
    process.stdout.write("");
  } else if (config.subtitle === "large") {
    process.stdout.write("1\\n00:00:01,000 --> 00:00:03,000\\n" + "x".repeat(4096));
  } else if (config.subtitle === "error") {
    process.stderr.write("Invalid data found when processing input\\n");
    process.exit(1);
  } else if (config.subtitle === "hang") {
    setInterval(() => {}, 1000);
  }
} else if (isAudio) {
  if (config.audio === "no-audio") {
    process.stderr.write("Stream map '0:a:0' matches no streams.\\n");
    process.exit(1);
  }
  process.stdout.write(pcmWav(config.audioSeconds ?? 0.5));
} else {
  process.stderr.write("unexpected ffmpeg invocation\\n");
  process.exit(3);
}
`;
	return writeFakeTool(name, source);
}

function whisperTool(name: string, mode: "success" | "missing-output" | "large" | "error" | "hang", marker: string): string {
	const source = `${snapshotSource(marker)}
const mode = ${JSON.stringify(mode)};
function option(name) {
  const index = processArgs.indexOf(name);
  return index >= 0 ? processArgs[index + 1] : undefined;
}
let audioSize = null;
let audioHead = null;
let modelExists = false;
try {
  const audioPath = option("-f");
  if (audioPath) {
    const audio = fs.readFileSync(audioPath);
    audioSize = audio.length;
    audioHead = audio.subarray(0, 4).toString("ascii");
  }
  const modelPath = option("-m");
  modelExists = Boolean(modelPath && fs.existsSync(modelPath));
} catch {}
appendMarker({ tool: "whisper", audioSize, audioHead, modelExists });
if (mode === "missing-output") process.exit(0);
if (mode === "error") {
  process.stderr.write("failed to load model\\n");
  process.exit(1);
}
if (mode === "hang") {
  setInterval(() => {}, 1000);
} else {
  const outBase = option("-of") || "transcript";
  if (mode === "large") {
    fs.writeFileSync(outBase + ".srt", "1\\n00:00:01,000 --> 00:00:02,000\\n" + "x".repeat(4096));
  } else {
    fs.writeFileSync(outBase + ".srt", "1\\n00:00:01,000 --> 00:00:02,000\\n老师讲解极限\\n\\n2\\n00:00:03,000 --> 00:00:04,000\\n导数与变化率\\n");
  }
}
`;
	return writeFakeTool(name, source);
}

it("PNG/JPG/WEBP 板书照片用本机 Tesseract 识别，结果标为待核对并保持环境与临时目录隔离", { skip: unsupportedShebang }, async () => {
	const marker = markerFor("tesseract-basic");
	const tool = tesseractTool("tesseract-basic", "success", marker);
	const tessdataDir = path.join(fixtureDir, "tessdata");
	await withEnv({
		LH_TESSERACT_CMD: tool,
		LH_TESSDATA_DIR: tessdataDir,
		OPENAI_API_KEY: "synthetic-secret-key",
		LH_DESKTOP_API_SECRET: "synthetic-desktop-secret",
	}, async () => {
		const formats: Array<[string, Buffer, string]> = [
			["板书.png", PNG, "png"],
			["板书.jpg", JPEG, "jpeg"],
			["板书.jpeg", JPEG, "jpeg"],
			["板书.webp", WEBP, "webp"],
		];
		for (const [name, bytes, format] of formats) {
			const { material } = await upload(name, bytes);
			assert.equal(material.kind, "image");
			assert.equal(typeof material.revision, "string");
			assert.equal(material.needsReview, true);
			const stored = readLearningMaterial(material.id);
			assert.ok(stored);
			assert.equal(stored.material.title, "板书");
			assert.equal(stored.material.kind, "image");
			assert.equal(stored.material.revision, material.revision);
			assert.equal(stored.material.needsReview, true);
			assert.match(stored.text, /^> 待核对：/);
			assert.match(stored.text, /待核对/);
			assert.match(stored.text, /板书第一行：极限的定义\n第二行：导数表示瞬时变化率/);
			const meta = JSON.parse(fs.readFileSync(path.join(dataDir, "huoran", "materials", material.id, "meta.json"), "utf8")) as { kind: string };
			assert.equal(meta.kind, "image");
			const entries = readMarker(marker);
			const last = entries.at(-1)!;
			assert.equal(last.stdinLength, bytes.length, `${format} 输入通过 stdin 传给 Tesseract`);
			assert.equal(last.stdinHead, bytes.subarray(0, 8).toString("hex"));
			assert.deepEqual((last.args as string[]).slice(0, 5), ["stdin", "stdout", "-l", "chi_sim+eng", "--tessdata-dir"]);
			assert.equal((last.args as string[])[5], tessdataDir);
			assert.deepEqual((last.args as string[]).slice(6), ["--psm", "6"]);
			assert.equal(last.cwdMode, 0o700);
			assert.equal(last.homeMode, 0o700);
			const env = last.env as Record<string, string>;
			assert.equal(last.homeReal, last.cwdReal);
			assert.equal(env.HOME, env.TMPDIR);
			assert.equal(path.basename(env.HOME!), path.basename(String(last.cwdReal)));
			assert.equal(env.PATH, "/opt/homebrew/bin:/opt/local/bin:/usr/local/bin:/usr/bin:/bin");
			assert.equal(env.OPENAI_API_KEY, undefined);
			assert.equal(env.LH_DESKTOP_API_SECRET, undefined);
			assert.equal(env.LH_AUTH_FILE, undefined);
			assert.equal(env.LH_TESSERACT_CMD, undefined);
			assert.equal(Object.keys(env).some((key) => key.startsWith("LH_")), false);
			assert.equal(fs.existsSync(last.cwd as string), false, "OCR 临时目录应在完成后清理");
		}
	});
});

it("管理员可调整 Tesseract 语言/语言包目录，命令路径含 shell 元字符仍直接 spawn", { skip: unsupportedShebang }, async () => {
	const marker = markerFor("tesseract-config");
	const tool = tesseractTool("tess ; $(echo pwned)", "success", marker);
	const tessdataDir = path.join(fixtureDir, "custom tessdata");
	await withEnv({
		LH_TESSERACT_CMD: tool,
		LH_TESSERACT_LANG: "eng",
		LH_TESSDATA_DIR: tessdataDir,
	}, async () => {
		const { material } = await upload("config.png", PNG);
		assert.ok(readLearningMaterial(material.id));
		const last = readMarker(marker).at(-1)!;
		assert.deepEqual((last.args as string[]).slice(0, 6), [
			"stdin", "stdout", "-l", "eng", "--tessdata-dir", tessdataDir,
		]);
	});
});

it("Tesseract 缺失、中文语言包缺失、空结果与配置非法时给出可行步骤", { skip: unsupportedShebang }, async () => {
	const missingTool = await withEnv({ LH_TESSERACT_CMD: path.join(fixtureDir, "no-tesseract") }, () => rejectUpload("missing.png", PNG));
	assert.equal(missingTool.status, 400);
	assert.match(missingTool.message, /未找到.*Tesseract/);
	assert.match(missingTool.message, /LH_TESSERACT_CMD/);
	assert.match(missingTool.message, /TXT\/Markdown/);

	const langMarker = markerFor("tesseract-lang");
	const langTool = tesseractTool("tesseract-lang", "missing-lang", langMarker);
	const missingLang = await withEnv({ LH_TESSERACT_CMD: langTool }, () => rejectUpload("lang.png", PNG));
	assert.equal(missingLang.status, 400);
	assert.match(missingLang.message, /chi_sim/);
	assert.match(missingLang.message, /LH_TESSDATA_DIR/);
	assert.match(missingLang.message, /TXT\/Markdown/);

	const partialMarker = markerFor("tesseract-partial-lang");
	const partialTool = tesseractTool("tesseract-partial-lang", "partial-lang", partialMarker);
	const partialLang = await withEnv({ LH_TESSERACT_CMD: partialTool }, () => rejectUpload("partial.png", PNG));
	assert.equal(partialLang.status, 400);
	assert.match(partialLang.message, /chi_sim/);
	assert.match(partialLang.message, /LH_TESSDATA_DIR/);
	assert.match(partialLang.message, /TXT\/Markdown/);

	const emptyMarker = markerFor("tesseract-empty");
	const emptyTool = tesseractTool("tesseract-empty", "empty", emptyMarker);
	const empty = await withEnv({ LH_TESSERACT_CMD: emptyTool }, () => rejectUpload("empty.png", PNG));
	assert.equal(empty.status, 400);
	assert.match(empty.message, /没有从图片中识别出可用文字/);

	const invalidMarker = markerFor("tesseract-invalid-lang");
	const invalidTool = tesseractTool("tesseract-invalid-lang", "success", invalidMarker);
	const invalid = await withEnv({
		LH_TESSERACT_CMD: invalidTool,
		LH_TESSERACT_LANG: "--help",
	}, () => rejectUpload("invalid.png", PNG));
	assert.equal(invalid.status, 400);
	assert.match(invalid.message, /LH_TESSERACT_LANG/);
	assert.equal(fs.existsSync(invalidMarker), false, "配置非法时不应启动子进程");
});

it("OCR 超时、输出过大与并发上限受控，超时子进程和临时目录被清理", { skip: unsupportedShebang, timeout: 20000 }, async () => {
	const hangMarker = markerFor("tesseract-hang");
	const hangTool = tesseractTool("tesseract-hang", "hang", hangMarker);
	await withEnv({ LH_TESSERACT_CMD: hangTool }, async () => {
		const started = Date.now();
		const timedOut = await rejectMedia(media.recognizeMaterialImage(PNG, "png", { timeoutMs: 800 }));
		assert.equal(timedOut.status, 400);
		assert.equal(timedOut.code, "timeout");
		assert.match(timedOut.message, /超时/);
		assert.ok(Date.now() - started < 5000);
		const entry = readMarker(hangMarker).at(-1)!;
		assert.throws(() => process.kill(entry.pid as number, 0), /ESRCH/, "超时后子进程应被 SIGKILL 结束");
		assert.equal(fs.existsSync(entry.cwd as string), false, "超时后临时目录也应清理");
	});

	const largeMarker = markerFor("tesseract-large");
	const largeTool = tesseractTool("tesseract-large", "large", largeMarker);
	const tooLarge = await withEnv({ LH_TESSERACT_CMD: largeTool }, () =>
		rejectMedia(media.recognizeMaterialImage(PNG, "png", { maxOutputBytes: 32, timeoutMs: 5000 })),
	);
	assert.equal(tooLarge.status, 413);
	assert.equal(tooLarge.code, "output-too-large");
	assert.match(tooLarge.message, /过大/);
	assert.equal(fs.existsSync(readMarker(largeMarker).at(-1)!.cwd as string), false);

	const gateDir = path.join(fixtureDir, "gate");
	fs.mkdirSync(gateDir, { recursive: true });
	fs.rmSync(path.join(gateDir, "release"), { force: true });
	for (const name of fs.readdirSync(gateDir)) fs.rmSync(path.join(gateDir, name), { force: true });
	const gateMarker = markerFor("tesseract-gate");
	const gateTool = tesseractTool("tesseract-gate", "gate", gateMarker, gateDir);
	await withEnv({ LH_TESSERACT_CMD: gateTool }, async () => {
		const first = media.recognizeMaterialImage(PNG, "png", { timeoutMs: 8000 });
		const second = media.recognizeMaterialImage(PNG, "png", { timeoutMs: 8000 });
		try {
			const deadline = Date.now() + 5000;
			while (Date.now() < deadline) {
				const started = fs.existsSync(gateDir)
					? fs.readdirSync(gateDir).filter((name) => name.startsWith("started-")).length
					: 0;
				if (started >= 2) break;
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			assert.equal(fs.readdirSync(gateDir).filter((name) => name.startsWith("started-")).length, 2);
			const busy = await rejectMedia(media.recognizeMaterialImage(PNG, "png", { timeoutMs: 8000 }));
			assert.equal(busy.status, 429);
			assert.equal(busy.code, "busy");
			assert.match(busy.message, /正忙/);
		} finally {
			fs.writeFileSync(path.join(gateDir, "release"), "1");
			const settled = await Promise.allSettled([first, second]);
			const fulfilled = settled.filter((result) => result.status === "fulfilled");
			// 若断言失败也要确保不遗留挂起子进程；成功路径下两个任务都应完成。
			if (fulfilled.length !== 2) throw new Error("并发测试子进程未正常结束");
		}
	});
});

it("本机图片 OCR 预取消不启动工具，运行中取消终止子进程、清理临时目录且不落半件资料", { skip: unsupportedShebang, timeout: 15000 }, async () => {
	const preMarker = markerFor("tesseract-pre-cancel");
	const preTool = tesseractTool("tesseract-pre-cancel", "success", preMarker);
	const ffmpegPreMarker = markerFor("ffmpeg-pre-cancel");
	const ffmpegPre = ffmpegTool("ffmpeg-pre-cancel", { subtitle: "srt" }, ffmpegPreMarker);
	const modelPath = path.join(fixtureDir, "pre-cancel-model.bin");
	fs.writeFileSync(modelPath, "model");
	try {
		await withEnv({
			LH_TESSERACT_CMD: preTool,
			LH_FFMPEG_CMD: ffmpegPre,
			LH_WHISPER_MODEL: modelPath,
		}, async () => {
			const before = materialEntries();
			const controller = new AbortController();
			const reason = new Error("pre cancelled import");
			controller.abort(reason);
			await assert.rejects(media.recognizeMaterialImage(PNG, "png", { signal: controller.signal }), (error) => error === reason);
			await assert.rejects(media.extractMaterialVideo(MP4, "mp4", { signal: controller.signal }), (error) => error === reason);
			await assert.rejects(
				importLearningMaterial(new File([new Uint8Array(PNG)], "预取消.png"), { signal: controller.signal }),
				(error) => error === reason,
			);
			await assert.rejects(
				importLearningMaterial(new File([new Uint8Array(MP4)], "预取消.mp4"), { signal: controller.signal }),
				(error) => error === reason,
			);
			assert.equal(fs.existsSync(preMarker), false, "预取消不应启动 OCR 工具");
			assert.equal(fs.existsSync(ffmpegPreMarker), false, "预取消不应启动视频工具");
			assert.deepEqual(materialEntries(), before, "预取消不得创建资料目录或临时目录");
		});
	} finally {
		fs.rmSync(modelPath, { force: true });
	}

	const directMarker = markerFor("tesseract-cancel-direct");
	const directTool = tesseractTool("tesseract-cancel-direct", "hang", directMarker);
	await withEnv({ LH_TESSERACT_CMD: directTool }, async () => {
		const controller = new AbortController();
		const reason = new Error("cancel active OCR");
		const pending = media.recognizeMaterialImage(PNG, "png", { timeoutMs: 8000, signal: controller.signal });
		await waitForMarker(directMarker);
		controller.abort(reason);
		await assert.rejects(pending, (error) => error === reason);
		const entry = readMarker(directMarker).at(-1)!;
		assert.throws(() => process.kill(entry.pid as number, 0), /ESRCH/, "取消后活动子进程应被终止");
		assert.equal(fs.existsSync(entry.cwd as string), false, "取消后临时目录应清理");
	});

	const importMarker = markerFor("tesseract-cancel-import");
	const importTool = tesseractTool("tesseract-cancel-import", "hang", importMarker);
	await withEnv({ LH_TESSERACT_CMD: importTool }, async () => {
		const before = materialEntries();
		const controller = new AbortController();
		const reason = new Error("cancel import image");
		const pending = importLearningMaterial(new File([new Uint8Array(PNG)], "取消导入.png"), {
			signal: controller.signal,
		});
		await waitForMarker(importMarker);
		controller.abort(reason);
		await assert.rejects(pending, (error) => error === reason);
		const entry = readMarker(importMarker).at(-1)!;
		assert.throws(() => process.kill(entry.pid as number, 0), /ESRCH/);
		assert.equal(fs.existsSync(entry.cwd as string), false);
		assert.deepEqual(materialEntries(), before, "运行中取消不得写入半份资料或残留临时目录");
	});
});

it("视频导入运行中取消终止字幕/音频/whisper 子进程，不再回退或写入资料", { skip: unsupportedShebang, timeout: 20000 }, async () => {
	const subtitleMarker = markerFor("ffmpeg-cancel-subtitle");
	const subtitleHang = ffmpegTool("ffmpeg-cancel-subtitle", { subtitle: "hang" }, subtitleMarker);
	const unusedWhisperMarker = markerFor("whisper-cancel-unused");
	const unusedWhisper = whisperTool("whisper-cancel-unused", "success", unusedWhisperMarker);
	const modelPath = path.join(fixtureDir, "cancel-model.bin");
	fs.writeFileSync(modelPath, "model");
	try {
		await withEnv({
			LH_FFMPEG_CMD: subtitleHang,
			LH_WHISPER_CMD: unusedWhisper,
			LH_WHISPER_MODEL: modelPath,
		}, async () => {
			const controller = new AbortController();
			const reason = new Error("cancel subtitle");
			const pending = media.extractMaterialVideo(MP4, "mp4", { timeoutMs: 8000, signal: controller.signal });
			await waitForMarker(subtitleMarker);
			controller.abort(reason);
			await assert.rejects(pending, (error) => error === reason);
			const entry = readMarker(subtitleMarker).at(-1)!;
			assert.throws(() => process.kill(entry.pid as number, 0), /ESRCH/);
			assert.equal(fs.existsSync(entry.cwd as string), false);
			assert.equal(fs.existsSync(unusedWhisperMarker), false, "取消后不得回退 whisper");
		});

		const ffmpegMarker = markerFor("ffmpeg-cancel-whisper");
		const ffmpeg = ffmpegTool("ffmpeg-cancel-whisper", { subtitle: "no-track", audio: "wav", audioSeconds: 0.5 }, ffmpegMarker);
		const whisperMarker = markerFor("whisper-cancel-hang");
		const whisper = whisperTool("whisper-cancel-hang", "hang", whisperMarker);
		await withEnv({
			LH_FFMPEG_CMD: ffmpeg,
			LH_WHISPER_CMD: whisper,
			LH_WHISPER_MODEL: modelPath,
		}, async () => {
			const controller = new AbortController();
			const reason = new Error("cancel whisper");
			const pending = media.extractMaterialVideo(MP4, "mp4", { timeoutMs: 8000, signal: controller.signal });
			await waitForMarker(whisperMarker);
			controller.abort(reason);
			await assert.rejects(pending, (error) => error === reason);
			const whisperEntry = readMarker(whisperMarker).at(-1)!;
			assert.throws(() => process.kill(whisperEntry.pid as number, 0), /ESRCH/);
			assert.equal(fs.existsSync(whisperEntry.cwd as string), false);
			const ffmpegEntries = readMarker(ffmpegMarker);
			assert.equal(ffmpegEntries.length, 2);
			for (const entry of ffmpegEntries) {
				assert.equal(fs.existsSync(entry.cwd as string), false, "字幕/音频临时目录应清理");
			}
		});

		const importFfmpegMarker = markerFor("ffmpeg-cancel-import");
		const importFfmpeg = ffmpegTool("ffmpeg-cancel-import", { subtitle: "hang" }, importFfmpegMarker);
		await withEnv({ LH_FFMPEG_CMD: importFfmpeg }, async () => {
			const before = materialEntries();
			const controller = new AbortController();
			const reason = new Error("cancel video import");
			const pending = importLearningMaterial(new File([new Uint8Array(MP4)], "取消视频.mp4"), {
				signal: controller.signal,
			});
			await waitForMarker(importFfmpegMarker);
			controller.abort(reason);
			await assert.rejects(pending, (error) => error === reason);
			const entry = readMarker(importFfmpegMarker).at(-1)!;
			assert.throws(() => process.kill(entry.pid as number, 0), /ESRCH/);
			assert.equal(fs.existsSync(entry.cwd as string), false);
			assert.deepEqual(materialEntries(), before);
		});
	} finally {
		fs.rmSync(modelPath, { force: true });
	}
});

it("公开示范课模式拒绝本机 OCR/视频工具且不 spawn 任何子进程", { skip: unsupportedShebang }, async () => {
	const ocrMarker = markerFor("public-ocr");
	const ocrTool = tesseractTool("public-ocr", "success", ocrMarker);
	const ffmpegMarker = markerFor("public-ffmpeg");
	const ffmpeg = ffmpegTool("public-ffmpeg", { subtitle: "srt" }, ffmpegMarker);
	const modelPath = path.join(fixtureDir, "public-model.bin");
	fs.writeFileSync(modelPath, "model");
	await withEnv({
		LH_PUBLIC_DEMO: "1",
		LH_TESSERACT_CMD: ocrTool,
		LH_FFMPEG_CMD: ffmpeg,
		LH_WHISPER_MODEL: modelPath,
	}, async () => {
		const png = await rejectUpload("public.png", PNG);
		assert.equal(png.status, 400);
		assert.match(png.message, /公开示范课/);
		assert.equal(fs.existsSync(ocrMarker), false);
		const video = await rejectUpload("public.mp4", MP4);
		assert.equal(video.status, 400);
		assert.match(video.message, /公开示范课/);
		assert.equal(fs.existsSync(ffmpegMarker), false);
	});
});

it("只处理受限格式签名：无效图片/视频和超限文件在启动工具前拒绝", { skip: unsupportedShebang }, async () => {
	const marker = markerFor("signature-check");
	const ffmpeg = ffmpegTool("signature-ffmpeg", { subtitle: "srt" }, marker);
	await withEnv({ LH_FFMPEG_CMD: ffmpeg }, async () => {
		const badImage = await rejectUpload("bad.png", "not a png");
		assert.equal(badImage.status, 400);
		assert.match(badImage.message, /图片/);
		const unsupported = await rejectUpload("bad.gif", "GIF89a");
		assert.equal(unsupported.status, 400);
		assert.match(unsupported.message, /不支持/);
		const wrongVideo = await rejectUpload("wrong.mp4", WEBM);
		assert.equal(wrongVideo.status, 400);
		assert.match(wrongVideo.message, /不是有效的.*视频/);
		const wrongWebm = await rejectUpload("wrong.webm", MP4);
		assert.equal(wrongWebm.status, 400);
		assert.match(wrongWebm.message, /不是有效的.*视频/);
		const truncated = Buffer.from(MP4);
		truncated.writeUInt32BE(4096, 0);
		const badBox = await rejectUpload("truncated.mp4", truncated);
		assert.equal(badBox.status, 400);
		assert.match(badBox.message, /不是有效的.*视频/);
		assert.equal(fs.existsSync(marker), false);
	});

	const oversized = new Uint8Array(25 * 1024 * 1024 + 1);
	const huge = await withEnv({ LH_TESSERACT_CMD: ffmpeg }, () => rejectUpload("huge.png", oversized));
	assert.equal(huge.status, 413);
	assert.match(huge.message, /25 MiB/);
});

it("MP4/MOV/WebM/MKV 首个文本字幕轨按时间定位提取，不触发 whisper", { skip: unsupportedShebang }, async () => {
	const ffmpegMarker = markerFor("ffmpeg-subtitle");
	const ffmpeg = ffmpegTool("ffmpeg-subtitle", { subtitle: "srt" }, ffmpegMarker);
	const whisperMarker = markerFor("whisper-unused");
	const whisper = whisperTool("whisper-unused", "success", whisperMarker);
	const modelPath = path.join(fixtureDir, "subtitle-model.bin");
	fs.writeFileSync(modelPath, "model");
	await withEnv({
		LH_FFMPEG_CMD: ffmpeg,
		LH_WHISPER_CMD: whisper,
		LH_WHISPER_MODEL: modelPath,
		OPENAI_API_KEY: "synthetic-secret-key",
	}, async () => {
		const cases: Array<[string, Buffer, string]> = [
			["lecture.mp4", MP4, "mov"],
			["lecture.mov", MOV, "mov"],
			["lecture.webm", WEBM, "matroska"],
			["lecture.mkv", MKV, "matroska"],
		];
		for (const [name, bytes, demuxer] of cases) {
			const { material } = await upload(name, bytes);
			assert.equal(material.title, "lecture");
			assert.equal(material.kind, "video");
			assert.equal(typeof material.revision, "string");
			assert.equal(material.needsReview, false);
			const stored = readLearningMaterial(material.id);
			assert.ok(stored);
			assert.equal(stored.material.needsReview, false);
			assert.equal(
				stored.text,
				"[00:00:01,000 --> 00:00:03,000]\n老师板书：极限\n\n[00:00:04,500 --> 00:00:06,000]\n导数",
			);
			assert.doesNotMatch(stored.text, /待核对/);
			const meta = JSON.parse(fs.readFileSync(path.join(dataDir, "huoran", "materials", material.id, "meta.json"), "utf8")) as { kind: string };
			assert.equal(meta.kind, "video");
			const last = readMarker(ffmpegMarker).at(-1)!;
			const args = last.args as string[];
			const whitelistIndex = args.indexOf("-protocol_whitelist");
			assert.ok(whitelistIndex >= 0);
			assert.equal(args[whitelistIndex + 1], "fd,pipe");
			assert.deepEqual(args.slice(-16), [
				"-fd", "3",
				"-f", demuxer,
				"-i", "fd:",
				"-map", "0:s:0",
				"-vn", "-an", "-dn",
				"-c:s", "srt",
				"-f", "srt",
				"pipe:1",
			]);
			assert.equal(args.some((arg) => arg.includes("file:") || arg.includes("http")), false);
			assert.equal(args.includes(bytes.length.toString()), false);
			assert.equal(last.fd3Length, bytes.length, "输入只通过继承 fd 3 提供");
			assert.equal(last.fd3Error, null);
			assert.equal(last.cwdMode, 0o700);
			assert.equal(last.homeMode, 0o700);
			const inputFile = (last.files as Array<{ name: string; mode: number }>).find((file) => file.name === `input.${name.split(".").pop()}`);
			assert.ok(inputFile);
			assert.equal(inputFile.mode, 0o600);
			const env = last.env as Record<string, string>;
			assert.equal(env.OPENAI_API_KEY, undefined);
			assert.equal(Object.keys(env).some((key) => key.startsWith("LH_")), false);
			assert.equal(fs.existsSync(last.cwd as string), false, "视频临时目录应清理");
		}
		assert.equal(readMarker(ffmpegMarker).length, 4);
		assert.equal(fs.existsSync(whisperMarker), false, "存在内嵌字幕时不应调用 whisper.cpp");
	});
});

it("FFmpeg 缺失、无字幕、损坏/超时/输出过大时给出可行步骤且不隐式调用模型", { skip: unsupportedShebang, timeout: 15000 }, async () => {
	const missing = await withEnv({ LH_FFMPEG_CMD: path.join(fixtureDir, "no-ffmpeg") }, () =>
		rejectUpload("missing.mp4", MP4),
	);
	assert.equal(missing.status, 400);
	assert.match(missing.message, /FFmpeg/);
	assert.match(missing.message, /LH_FFMPEG_CMD/);
	assert.match(missing.message, /SRT\/VTT/);

	const noTrackMarker = markerFor("ffmpeg-notrack");
	const noTrack = ffmpegTool("ffmpeg-notrack", { subtitle: "no-track" }, noTrackMarker);
	const noSubtitle = await withEnv({ LH_FFMPEG_CMD: noTrack }, () => rejectUpload("nosub.mp4", MP4));
	assert.equal(noSubtitle.status, 400);
	assert.match(noSubtitle.message, /SRT\/VTT/);
	assert.match(noSubtitle.message, /LH_WHISPER_MODEL/);
	assert.match(noSubtitle.message, /不会自动下载/);
	assert.equal(fs.existsSync(readMarker(noTrackMarker).at(-1)!.cwd as string), false);

	const emptyMarker = markerFor("ffmpeg-empty");
	const empty = ffmpegTool("ffmpeg-empty", { subtitle: "empty" }, emptyMarker);
	const emptySubtitle = await withEnv({ LH_FFMPEG_CMD: empty }, () => rejectUpload("empty.mp4", MP4));
	assert.match(emptySubtitle.message, /SRT\/VTT/);

	const whisperMarker = markerFor("ffmpeg-error-whisper");
	const whisper = whisperTool("ffmpeg-error-whisper", "success", whisperMarker);
	const modelPath = path.join(fixtureDir, "error-model.bin");
	fs.writeFileSync(modelPath, "model");
	const errorMarker = markerFor("ffmpeg-error");
	const errorFfmpeg = ffmpegTool("ffmpeg-error", { subtitle: "error", audio: "wav" }, errorMarker);
	const corrupt = await withEnv({
		LH_FFMPEG_CMD: errorFfmpeg,
		LH_WHISPER_CMD: whisper,
		LH_WHISPER_MODEL: modelPath,
	}, () => rejectUpload("corrupt.mp4", MP4));
	assert.equal(corrupt.status, 400);
	assert.match(corrupt.message, /无法读取|损坏/);
	assert.match(corrupt.message, /SRT\/VTT/);
	assert.equal(fs.existsSync(whisperMarker), false, "容器损坏时不应触发语音转写");

	const hangMarker = markerFor("ffmpeg-hang");
	const hang = ffmpegTool("ffmpeg-hang", { subtitle: "hang" }, hangMarker);
	const timedOut = await withEnv({ LH_FFMPEG_CMD: hang }, () =>
		rejectMedia(media.extractMaterialVideo(MP4, "mp4", { timeoutMs: 800 })),
	);
	assert.equal(timedOut.status, 400);
	assert.equal(timedOut.code, "timeout");
	assert.match(timedOut.message, /超时/);
	const hangEntry = readMarker(hangMarker).at(-1)!;
	assert.throws(() => process.kill(hangEntry.pid as number, 0), /ESRCH/);
	assert.equal(fs.existsSync(hangEntry.cwd as string), false);

	const largeMarker = markerFor("ffmpeg-large");
	const large = ffmpegTool("ffmpeg-large", { subtitle: "large" }, largeMarker);
	const tooLarge = await withEnv({ LH_FFMPEG_CMD: large }, () =>
		rejectMedia(media.extractMaterialVideo(MP4, "mp4", { maxOutputBytes: 32, timeoutMs: 5000 })),
	);
	assert.equal(tooLarge.status, 413);
	assert.equal(tooLarge.code, "output-too-large");
	assert.match(tooLarge.message, /过大/);
});

it("管理员显式配置本机 whisper.cpp 模型时，无字幕视频转写结果标为待核对并保留时间定位", { skip: unsupportedShebang, timeout: 15000 }, async () => {
	const ffmpegMarker = markerFor("ffmpeg-whisper");
	const ffmpeg = ffmpegTool("ffmpeg-whisper", { subtitle: "no-track", audio: "wav", audioSeconds: 0.5 }, ffmpegMarker);
	const whisperMarker = markerFor("whisper-success");
	const whisper = whisperTool("whisper-success", "success", whisperMarker);
	const modelPath = path.join(fixtureDir, "local-model.bin");
	fs.writeFileSync(modelPath, "local-model-bytes");
	try {
		await withEnv({
			LH_FFMPEG_CMD: ffmpeg,
			LH_WHISPER_CMD: whisper,
			LH_WHISPER_MODEL: modelPath,
			OPENAI_API_KEY: "synthetic-secret-key",
		}, async () => {
			const { material } = await upload("transcribe.mp4", MP4);
			assert.equal(material.kind, "video");
			assert.equal(typeof material.revision, "string");
			assert.equal(material.needsReview, true);
			const stored = readLearningMaterial(material.id);
			assert.ok(stored);
			assert.equal(stored.material.needsReview, true);
			assert.match(stored.text, /^> 待核对：/);
			assert.match(stored.text, /待核对/);
			assert.equal(
				stored.text,
				`${media.TRANSCRIPT_REVIEW_NOTICE}\n\n[00:00:01,000 --> 00:00:02,000]\n老师讲解极限\n\n[00:00:03,000 --> 00:00:04,000]\n导数与变化率`,
			);
			const meta = JSON.parse(fs.readFileSync(path.join(dataDir, "huoran", "materials", material.id, "meta.json"), "utf8")) as { kind: string };
			assert.equal(meta.kind, "video");

			const ffmpegEntries = readMarker(ffmpegMarker);
			assert.equal(ffmpegEntries.length, 2);
			const audioCall = ffmpegEntries[1]!;
			const audioArgs = audioCall.args as string[];
			assert.equal(audioArgs[audioArgs.indexOf("-protocol_whitelist") + 1], "fd,pipe");
			assert.deepEqual(audioArgs.slice(-22), [
				"-fd", "3",
				"-f", "mov",
				"-i", "fd:",
				"-map", "0:a:0",
				"-vn", "-sn", "-dn",
				"-ac", "1",
				"-ar", "16000",
				"-c:a", "pcm_s16le",
				"-t", "901",
				"-f", "wav",
				"pipe:1",
			]);
			assert.equal(audioCall.fd3Length, MP4.length);
			assert.equal(audioCall.fd3Error, null);
			assert.equal(fs.existsSync(audioCall.cwd as string), false);

			const whisperEntry = readMarker(whisperMarker).at(-1)!;
			const whisperArgs = whisperEntry.args as string[];
			assert.equal(whisperArgs[whisperArgs.indexOf("-m") + 1], modelPath);
			assert.equal(whisperArgs[whisperArgs.indexOf("-f") + 1], "audio.wav");
			assert.equal(whisperArgs[whisperArgs.indexOf("-of") + 1], "transcript");
			assert.ok(whisperArgs.includes("-osrt"));
			assert.equal(whisperArgs[whisperArgs.indexOf("-t") + 1], "1");
			assert.equal(whisperEntry.audioSize, 44 + 8000 * 2);
			assert.equal(whisperEntry.audioHead, "RIFF");
			assert.equal(whisperEntry.modelExists, true);
			const audioFile = (whisperEntry.files as Array<{ name: string; mode: number }>).find((file) => file.name === "audio.wav");
			assert.ok(audioFile);
			assert.equal(audioFile.mode, 0o600);
			const whisperEnv = whisperEntry.env as Record<string, string>;
			assert.equal(whisperEnv.OPENAI_API_KEY, undefined);
			assert.equal(Object.keys(whisperEnv).some((key) => key.startsWith("LH_")), false);
			assert.equal(fs.existsSync(whisperEntry.cwd as string), false);
		});
	} finally {
		fs.rmSync(modelPath, { force: true });
	}
});

it("whisper 模型/工具缺失、输出异常、超长与越限均明确拒绝并给出 SRT/VTT 步骤", { skip: unsupportedShebang, timeout: 15000 }, async () => {
	const ffmpegMarker = markerFor("ffmpeg-whisper-limits");
	const ffmpeg = ffmpegTool("ffmpeg-whisper-limits", { subtitle: "no-track", audio: "wav", audioSeconds: 2 }, ffmpegMarker);

	const missingModel = await withEnv({
		LH_FFMPEG_CMD: ffmpeg,
		LH_WHISPER_MODEL: path.join(fixtureDir, "missing-model.bin"),
	}, () => rejectUpload("missing-model.mp4", MP4));
	assert.equal(missingModel.status, 400);
	assert.match(missingModel.message, /LH_WHISPER_MODEL/);
	assert.match(missingModel.message, /不会自动下载/);
	assert.match(missingModel.message, /SRT\/VTT/);

	const modelPath = path.join(fixtureDir, "limits-model.bin");
	fs.writeFileSync(modelPath, "model");
	const missingWhisper = await withEnv({
		LH_FFMPEG_CMD: ffmpeg,
		LH_WHISPER_CMD: path.join(fixtureDir, "no-whisper"),
		LH_WHISPER_MODEL: modelPath,
	}, () => rejectUpload("missing-whisper.mp4", MP4));
	assert.equal(missingWhisper.status, 400);
	assert.match(missingWhisper.message, /whisper/);
	assert.match(missingWhisper.message, /LH_WHISPER_CMD/);
	assert.match(missingWhisper.message, /SRT\/VTT/);

	const noOutputMarker = markerFor("whisper-missing-output");
	const noOutput = whisperTool("whisper-missing-output", "missing-output", noOutputMarker);
	const missingOutput = await withEnv({
		LH_FFMPEG_CMD: ffmpeg,
		LH_WHISPER_CMD: noOutput,
		LH_WHISPER_MODEL: modelPath,
	}, () => rejectUpload("no-output.mp4", MP4));
	assert.equal(missingOutput.status, 400);
	assert.match(missingOutput.message, /没有生成可用的转写结果|无法识别/);
	assert.match(missingOutput.message, /SRT\/VTT/);

	const errorMarker = markerFor("whisper-error");
	const whisperError = whisperTool("whisper-error", "error", errorMarker);
	const failed = await withEnv({
		LH_FFMPEG_CMD: ffmpeg,
		LH_WHISPER_CMD: whisperError,
		LH_WHISPER_MODEL: modelPath,
	}, () => rejectUpload("whisper-error.mp4", MP4));
	assert.equal(failed.status, 400);
	assert.match(failed.message, /whisper\.cpp.*失败/);
	assert.match(failed.message, /SRT\/VTT/);

	const largeMarker = markerFor("whisper-large");
	const whisperLarge = whisperTool("whisper-large", "large", largeMarker);
	await withEnv({
		LH_FFMPEG_CMD: ffmpeg,
		LH_WHISPER_CMD: whisperLarge,
		LH_WHISPER_MODEL: modelPath,
	}, async () => {
		const oversized = await rejectMedia(
			media.extractMaterialVideo(MP4, "mp4", { maxOutputBytes: 128, timeoutMs: 5000 }),
		);
		assert.equal(oversized.status, 413);
		assert.equal(oversized.code, "output-too-large");
		assert.match(oversized.message, /过大/);

		const durationMarker = markerFor("whisper-duration-unused");
		const shortWhisper = whisperTool("whisper-duration-unused", "success", durationMarker);
		const tooLong = await withEnv({
			LH_FFMPEG_CMD: ffmpeg,
			LH_WHISPER_CMD: shortWhisper,
			LH_WHISPER_MODEL: modelPath,
		}, () => rejectMedia(media.extractMaterialVideo(MP4, "mp4", { maxDurationSeconds: 1, timeoutMs: 5000 })));
		assert.equal(tooLong.status, 400);
		assert.equal(tooLong.code, "duration-limit");
		assert.match(tooLong.message, /时长超过/);
		assert.match(tooLong.message, /SRT\/VTT/);
		assert.equal(fs.existsSync(durationMarker), false, "超长视频不应再启动 whisper 转写");
	});
	fs.rmSync(modelPath, { force: true });
});

it("整个媒体测试过程未发起任何网络请求", () => {
	assert.equal(networkCalls, 0);
});
