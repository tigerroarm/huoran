/**
 * 本地学习资料的媒体识别：图片 OCR（Tesseract）、视频文本字幕提取（FFmpeg）
 * 与管理员显式启用时的本机 whisper.cpp 语音转写。
 *
 * 关键安全约束：
 * - 只处理调用方已按受限签名验证过的格式；不联网、不下载模型。
 * - 公开示范课（isPublicDemo）直接拒绝，避免共享实例调用本机工具或读取本机文件。
 * - 子进程一律直接 spawn（shell: false），环境变量是固定白名单：不传认证目录、
 *   模型 key、LH_* 配置或用户 HOME；每次调用的 HOME/TMPDIR 都指向独立临时目录。
 * - FFmpeg 只通过继承的 fd 3 读取临时输入（fd: 协议），stdout 走 pipe:1，
 *   协议白名单仅 fd,pipe，因此既禁网络也禁止按路径读取外部文件。
 * - 临时目录 0700、文件 0600，用完立即删除；超时、输出、解码时长与并发均有硬上限，
 *   调用方传入的 options 只能收紧上限，不能放宽。
 */

import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resizeImage } from "../agent/image-processing/resize.ts";
import {
	parseOcrLayoutOutput,
	hasLowConfidenceLargeLine,
	mergeEnhancedOcrText,
	ocrEnhancementGeometry,
	type OcrEnhancementGeometry,
	type ParsedOcrLayout,
} from "./material-ocr-enhancement.ts";
import { isPublicDemo } from "./public-demo.ts";

/** OCR 结果必须醒目标为待核对，避免自动识别文本被误当成老师原文。 */
export const OCR_REVIEW_NOTICE =
	"> 待核对：以下内容由本机 Tesseract OCR 自动识别，可能存在错字、缺字或公式误读，请对照原图核对。";
export const TRANSCRIPT_REVIEW_NOTICE =
	"> 待核对：以下内容由本机 whisper.cpp 语音转写，可能存在错漏，请结合视频核对。";

export const MAX_MEDIA_CONCURRENCY = 2;
export const MAX_OCR_OUTPUT_BYTES = 4 * 1024 * 1024;
export const MAX_SUBTITLE_OUTPUT_BYTES = 8 * 1024 * 1024;
export const MAX_WHISPER_AUDIO_BYTES = 32 * 1024 * 1024;
export const MAX_WHISPER_DURATION_SECONDS = 15 * 60;
export const DEFAULT_OCR_TIMEOUT_MS = 45_000;
export const DEFAULT_FFMPEG_SUBTITLE_TIMEOUT_MS = 30_000;
export const DEFAULT_FFMPEG_AUDIO_TIMEOUT_MS = 60_000;
export const DEFAULT_WHISPER_TIMEOUT_MS = 180_000;

const MAX_STDERR_BYTES = 64 * 1024;
const OCR_RESIZE_SCALE = 0.75;
const OCR_RESIZE_MAX_BASE64_BYTES = 4.5 * 1024 * 1024;
const MAX_FFMPEG_ALLOC_BYTES = 512 * 1024 * 1024;
const FFMPEG_PROBESIZE = 10 * 1024 * 1024;
const FFMPEG_ANALYZEDURATION_US = 5_000_000;
const WHISPER_SAMPLE_RATE = 16_000;
/** 16kHz 单声道 s16le：每秒 32,000 字节。 */
const WHISPER_BYTES_PER_SECOND = WHISPER_SAMPLE_RATE * 2;
const SAFE_TOOL_PATH = "/opt/homebrew/bin:/opt/local/bin:/usr/local/bin:/usr/bin:/bin";

const MISSING_LANGUAGE_PATTERN =
	/failed loading language|error opening data file|couldn't load any languages|traineddata|language .* not found|not a valid language/i;
const NO_SUBTITLE_PATTERN =
	/matches no streams|does not contain any stream|no subtitle streams|stream map .* matches no streams/i;
const UNSUPPORTED_SUBTITLE_PATTERN =
	/subtitle encoding currently not supported|only .* subtitles? (?:are|is) supported|decoder \(codec .*\) not found|could not find codec parameters for stream .* subtitle/i;

export type MaterialImageFormat = "png" | "jpeg" | "webp";
export type MaterialVideoFormat = "mp4" | "mov" | "webm" | "mkv";
export type MaterialMediaErrorCode =
	| "public-demo"
	| "config"
	| "invalid-media"
	| "tool-missing"
	| "tool-failed"
	| "timeout"
	| "output-too-large"
	| "busy"
	| "no-text"
	| "no-subtitle"
	| "duration-limit"
	| "whisper-model";

export class MaterialMediaError extends Error {
	constructor(
		message: string,
		public readonly status = 400,
		public readonly code: MaterialMediaErrorCode = "tool-failed",
	) {
		super(message);
		this.name = "MaterialMediaError";
	}
}

/** 仅供调用方（含测试）收紧单次限制；超出默认值的请求会被夹回默认上限。
 * signal 取消后立即停止后续 OCR/转写/重试并终止活动子进程，不写入资料。 */
export interface MaterialMediaOptions {
	timeoutMs?: number;
	maxOutputBytes?: number;
	maxAudioBytes?: number;
	maxDurationSeconds?: number;
	signal?: AbortSignal;
}

function clampLimit(value: number | undefined, fallback: number): number {
	if (value === undefined || !Number.isFinite(value)) return fallback;
	const rounded = Math.floor(value);
	return rounded <= 0 ? fallback : Math.min(rounded, fallback);
}

function matchesAscii(bytes: Uint8Array, offset: number, text: string): boolean {
	if (offset < 0 || offset + text.length > bytes.length) return false;
	for (let index = 0; index < text.length; index++) {
		if (bytes[offset + index] !== text.charCodeAt(index)) return false;
	}
	return true;
}

export function detectImageFormat(bytes: Uint8Array): MaterialImageFormat | null {
	if (bytes.length >= 8
		&& bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
		&& bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "png";
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
	if (bytes.length >= 12 && matchesAscii(bytes, 0, "RIFF") && matchesAscii(bytes, 8, "WEBP")) return "webp";
	return null;
}

export function isSupportedVideoSignature(format: MaterialVideoFormat, bytes: Uint8Array): boolean {
	if (format === "mp4" || format === "mov") {
		if (bytes.length < 12 || !matchesAscii(bytes, 4, "ftyp")) return false;
		const size = (((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0);
		return size >= 12 && size <= bytes.length;
	}
	return bytes.length >= 4
		&& bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
}

function assertLocalMediaAllowed(): void {
	if (isPublicDemo()) {
		throw new MaterialMediaError(
			"公开示范课模式不调用本机 OCR、FFmpeg 或 whisper.cpp 工具；请导入 TXT、Markdown、SRT 或 VTT 文本资料。",
			400,
			"public-demo",
		);
	}
}

function resolveToolCommand(raw: string | undefined, fallback: string): string {
	const value = (raw ?? "").trim();
	const command = value || fallback;
	if (command.includes("/") || command.includes("\\")) {
		return path.isAbsolute(command) ? command : path.resolve(process.cwd(), command);
	}
	return command;
}

function resolveAdminPath(raw: string): string {
	return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), raw);
}

type ToolEnvironment = Record<string, string>;

function toolEnvironment(scratchDir: string): ToolEnvironment {
	return {
		PATH: SAFE_TOOL_PATH,
		HOME: scratchDir,
		TMPDIR: scratchDir,
		TMP: scratchDir,
		TEMP: scratchDir,
		LC_ALL: "C",
		OMP_THREAD_LIMIT: "1",
		OMP_NUM_THREADS: "1",
		OPENBLAS_NUM_THREADS: "1",
		MKL_NUM_THREADS: "1",
		VECLIB_MAXIMUM_THREADS: "1",
		NUMEXPR_NUM_THREADS: "1",
	};
}

function createScratchDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-material-media-"));
	fs.chmodSync(dir, 0o700);
	return dir;
}

function removeScratchDir(dir: string): void {
	try {
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 });
	} catch {
		/* 清理失败不覆盖主错误 */
	}
}

function writeSecureFile(filePath: string, data: Uint8Array | string): void {
	fs.writeFileSync(filePath, data, { mode: 0o600, flag: "wx" });
	fs.chmodSync(filePath, 0o600);
}

let activeMediaTasks = 0;

async function withMediaSlot<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	signal?.throwIfAborted();
	if (activeMediaTasks >= MAX_MEDIA_CONCURRENCY) {
		throw new MaterialMediaError(
			"本机媒体识别任务正忙，请稍后重试，或直接导入 SRT/VTT/TXT 文件。",
			429,
			"busy",
		);
	}
	activeMediaTasks++;
	try {
		signal?.throwIfAborted();
		return await work();
	} finally {
		activeMediaTasks--;
	}
}

// ─── 受限子进程执行 ────────────────────────────────────────────────────────

type ProcessFailureReason = "spawn" | "timeout" | "stdout-limit" | "exit";

class ProcessFailure extends Error {
	constructor(
		public readonly reason: ProcessFailureReason,
		public readonly exitCode: number | null,
		public readonly signal: NodeJS.Signals | null,
		public readonly stdout: Buffer,
		public readonly stderr: string,
		public readonly spawnCode: string | null = null,
	) {
		super(`media process ${reason}`);
		this.name = "ProcessFailure";
	}
}

interface ProcessRequest {
	command: string;
	args: string[];
	cwd: string;
	env: ToolEnvironment;
	timeoutMs: number;
	maxStdoutBytes: number;
	stdin?: Uint8Array;
	/** 需要以继承 fd 3 传给子进程的输入文件（FFmpeg 用 fd: 协议读取）。 */
	inputFilePath?: string;
	/** 外部取消信号：取消即终止子进程并等待 close，再以原始取消原因结束。 */
	signal?: AbortSignal;
}

function runProcess(request: ProcessRequest): Promise<{ stdout: Buffer; stderr: string }> {
	const signal = request.signal;
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(signal.reason);
			return;
		}
		let inputFd: number | undefined;
		let child: ChildProcess;
		try {
			if (request.inputFilePath !== undefined) inputFd = fs.openSync(request.inputFilePath, "r");
			const stdio = [
				request.stdin === undefined ? "ignore" : "pipe",
				"pipe",
				"pipe",
				...(inputFd === undefined ? [] : [inputFd]),
			];
			child = spawn(request.command, request.args, {
				cwd: request.cwd,
				// spawn 只读取字符串键值；Next 的 ProcessEnv 声明额外要求 NODE_ENV，这里不向工具泄露它。
				env: request.env as unknown as NodeJS.ProcessEnv,
				shell: false,
				windowsHide: true,
				stdio: stdio as unknown as StdioOptions,
			});
		} catch (error) {
			if (inputFd !== undefined) {
				try { fs.closeSync(inputFd); } catch { /* ignore */ }
			}
			reject(new ProcessFailure(
				"spawn", null, null, Buffer.alloc(0), "",
				(error as NodeJS.ErrnoException).code ?? null,
			));
			return;
		}
		if (inputFd !== undefined) {
			try { fs.closeSync(inputFd); } catch { /* 子进程已继承副本 */ }
		}

		let settled = false;
		let aborted = false;
		let timedOut = false;
		let stdoutExceeded = false;
		let stdoutBytes = 0;
		const stdoutChunks: Buffer[] = [];
		let stderrBuffer: Buffer = Buffer.alloc(0);
		let timer: ReturnType<typeof setTimeout> | undefined;

		const kill = (): void => {
			try { child.kill("SIGKILL"); } catch { /* 已退出 */ }
		};
		const onAbort = (): void => {
			if (settled || aborted) return;
			aborted = true;
			kill();
		};
		const finish = (settle: () => void): void => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			try { child.stdin?.destroy(); } catch { /* ignore */ }
			settle();
		};

		child.stdout?.on("data", (chunk: Buffer) => {
			if (settled || aborted || stdoutExceeded) return;
			stdoutBytes += chunk.length;
			if (stdoutBytes > request.maxStdoutBytes) {
				stdoutExceeded = true;
				kill();
				return;
			}
			stdoutChunks.push(chunk);
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			if (settled || aborted) return;
			if (chunk.length >= MAX_STDERR_BYTES) {
				stderrBuffer = chunk.subarray(chunk.length - MAX_STDERR_BYTES);
				return;
			}
			const combined = Buffer.concat([stderrBuffer, chunk]);
			stderrBuffer = combined.length > MAX_STDERR_BYTES
				? combined.subarray(combined.length - MAX_STDERR_BYTES)
				: combined;
		});
		child.on("error", (error: NodeJS.ErrnoException) => {
			finish(() => reject(signal?.aborted
				? signal.reason
				: new ProcessFailure(
					"spawn", null, null, Buffer.alloc(0), stderrBuffer.toString("utf8"), error.code ?? null,
				)));
		});
		child.on("close", (code, childSignal) => {
			if (settled) return;
			const stdout = Buffer.concat(stdoutChunks);
			const stderr = stderrBuffer.toString("utf8");
			if (aborted || signal?.aborted) {
				finish(() => reject(signal?.reason));
			} else if (timedOut) {
				finish(() => reject(new ProcessFailure("timeout", code, childSignal, stdout, stderr)));
			} else if (stdoutExceeded) {
				finish(() => reject(new ProcessFailure("stdout-limit", code, childSignal, stdout, stderr)));
			} else if (code !== 0) {
				finish(() => reject(new ProcessFailure("exit", code, childSignal, stdout, stderr)));
			} else {
				finish(() => resolve({ stdout, stderr }));
			}
		});
		timer = setTimeout(() => {
			if (settled || timedOut || aborted) return;
			timedOut = true;
			kill();
		}, request.timeoutMs);
		signal?.addEventListener("abort", onAbort, { once: true });
		if (signal?.aborted) onAbort();
		if (request.stdin !== undefined && child.stdin) {
			child.stdin.on("error", () => { /* 子进程提前退出时忽略 EPIPE */ });
			child.stdin.end(Buffer.from(request.stdin.buffer, request.stdin.byteOffset, request.stdin.byteLength));
		}
	});
}

// ─── 图片 OCR ──────────────────────────────────────────────────────────────

interface TesseractConfig {
	command: string;
	lang: string;
	tessdataDir?: string;
}

function readTesseractConfig(): TesseractConfig {
	const lang = (process.env.LH_TESSERACT_LANG ?? "").trim() || "chi_sim+eng";
	if (lang.length > 128 || !/^[A-Za-z0-9_][A-Za-z0-9_-]*(?:\+[A-Za-z0-9_][A-Za-z0-9_-]*)*$/.test(lang)) {
		throw new MaterialMediaError(
			"LH_TESSERACT_LANG 配置无效。请使用语言代码并以 + 连接（例如 chi_sim+eng）。",
			400,
			"config",
		);
	}
	const rawTessdata = (process.env.LH_TESSDATA_DIR ?? "").trim();
	return {
		command: resolveToolCommand(process.env.LH_TESSERACT_CMD, "tesseract"),
		lang,
		...(rawTessdata ? { tessdataDir: resolveAdminPath(rawTessdata) } : {}),
	};
}

function normalizeOcrText(raw: string): string {
	return raw
		.replace(/\r\n?/g, "\n")
		.replace(/\f/g, "\n\n")
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
		.split("\n")
		.map((line) => line.replace(/[ \t]+$/g, ""))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function missingLanguageError(lang: string, details: string): MaterialMediaError | null {
	if (!MISSING_LANGUAGE_PATTERN.test(details)) return null;
	if (lang.split("+").includes("chi_sim")) {
		return new MaterialMediaError(
			"本机 Tesseract 缺少中文语言包 chi_sim。请安装 chi_sim.traineddata（例如通过 Homebrew 安装 tesseract-lang，或设置 LH_TESSDATA_DIR 指向包含 chi_sim.traineddata 的目录）后重试；也可以暂时设置 LH_TESSERACT_LANG=eng 只识别英文，或把板书文字整理为 TXT/Markdown 导入。",
			400,
			"tool-missing",
		);
	}
	return new MaterialMediaError(
		`本机 Tesseract 无法加载语言包（${lang}）。请检查 LH_TESSERACT_LANG 与 LH_TESSDATA_DIR 是否包含对应的 .traineddata 文件；也可以把板书文字整理为 TXT/Markdown 导入。`,
		400,
		"tool-missing",
	);
}

function mapOcrFailure(error: unknown, lang: string): MaterialMediaError {
	if (error instanceof MaterialMediaError) return error;
	if (!(error instanceof ProcessFailure)) {
		return new MaterialMediaError(
			"本机 OCR 识别失败。请把板书文字整理为 TXT/Markdown 后导入。",
			400,
			"tool-failed",
		);
	}
	if (error.reason === "spawn") {
		return new MaterialMediaError(
			"本机未找到可执行的 Tesseract OCR。请安装 Tesseract 并提供 chi_sim/eng 语言包，确保 tesseract 在 PATH 中，或由管理员设置 LH_TESSERACT_CMD 指向可执行文件；也可以先把板书文字整理为 TXT/Markdown 导入。",
			400,
			"tool-missing",
		);
	}
	if (error.reason === "timeout") {
		return new MaterialMediaError(
			"本机 OCR 识别超时。请尝试裁剪或压缩图片后重试，也可以把板书文字整理为 TXT/Markdown 导入。",
			400,
			"timeout",
		);
	}
	if (error.reason === "stdout-limit") {
		return new MaterialMediaError(
			"OCR 识别结果过大，无法保存在本地资料库中。请裁剪图片，或把需要的文字整理为 TXT/Markdown 导入。",
			413,
			"output-too-large",
		);
	}
	const details = `${error.stderr}\n${error.stdout.toString("utf8", 0, Math.min(error.stdout.length, 4096))}`;
	const languageError = missingLanguageError(lang, details);
	if (languageError) return languageError;
	return new MaterialMediaError(
		`本机 Tesseract 识别失败（退出码 ${error.exitCode ?? "未知"}）。请检查图片是否清晰完整，以及 LH_TESSERACT_CMD、LH_TESSDATA_DIR 配置；也可以先把板书文字整理为 TXT/Markdown 导入。`,
		400,
		"tool-failed",
	);
}

function buildOcrArgs(config: TesseractConfig, layout: boolean): string[] {
	const args = ["stdin", "stdout", "-l", config.lang];
	if (config.tessdataDir) args.push("--tessdata-dir", config.tessdataDir);
	// 默认按一块板书排版，避免自动分栏把相邻中文行拆开、误判语种。
	args.push("--psm", "6");
	if (layout) args.push("-c", "tessedit_create_tsv=1", "-c", "tessedit_create_txt=1");
	return args;
}

interface ResizedOcrImage {
	bytes: Buffer;
	scaleX: number;
	scaleY: number;
}

/** 用既有 worker 缩放能力把原图副本缩至 75%，不改原图字节，并限制编码预算。 */
async function resizeOcrImage(bytes: Uint8Array, geometry: OcrEnhancementGeometry): Promise<ResizedOcrImage | null> {
	const targetWidth = Math.max(1, Math.round(geometry.width * OCR_RESIZE_SCALE));
	const targetHeight = Math.max(1, Math.round(geometry.height * OCR_RESIZE_SCALE));
	let resized: Awaited<ReturnType<typeof resizeImage>>;
	try {
		resized = await resizeImage(bytes, geometry.mimeType, {
			maxWidth: targetWidth,
			maxHeight: targetHeight,
			maxBytes: OCR_RESIZE_MAX_BASE64_BYTES,
		});
	} catch {
		return null;
	}
	if (!resized || !resized.wasResized) return null;
	if (resized.originalWidth !== geometry.width || resized.originalHeight !== geometry.height) return null;
	// 预算不足时 resizeImage 会继续缩小；不是 75% 目标框就放弃本次增强。
	if (Math.abs(resized.width - targetWidth) > 2 || Math.abs(resized.height - targetHeight) > 2) return null;
	if (resized.data.length > OCR_RESIZE_MAX_BASE64_BYTES) return null;
	const resizedBytes = Buffer.from(resized.data, "base64");
	if (resizedBytes.length === 0) return null;
	return {
		bytes: resizedBytes,
		scaleX: resized.width / geometry.width,
		scaleY: resized.height / geometry.height,
	};
}

/** 调用本机 Tesseract 识别板书照片；返回原始 OCR 文本（待核对标记由资料解析层添加）。 */
export async function recognizeMaterialImage(
	bytes: Uint8Array,
	format: MaterialImageFormat,
	options: MaterialMediaOptions = {},
): Promise<{ text: string }> {
	const signal = options.signal;
	signal?.throwIfAborted();
	assertLocalMediaAllowed();
	if (bytes.byteLength === 0) throw new MaterialMediaError("图片文件是空的。", 400, "invalid-media");
	if (detectImageFormat(bytes) !== format) {
		throw new MaterialMediaError("图片格式与扩展名不符，仅支持 PNG、JPG/JPEG 和 WEBP。", 400, "invalid-media");
	}
	const config = readTesseractConfig();
	signal?.throwIfAborted();
	return withMediaSlot(async () => {
		const scratch = createScratchDir();
		try {
			signal?.throwIfAborted();
			const timeoutMs = clampLimit(options.timeoutMs, DEFAULT_OCR_TIMEOUT_MS);
			const maxStdoutBytes = clampLimit(options.maxOutputBytes, MAX_OCR_OUTPUT_BYTES);
			// timeoutMs 是整次识别（含布局回退与缩放重试）的总预算，不是单次进程预算。
			const deadline = Date.now() + timeoutMs;
			const remainingMs = () => deadline - Date.now();
			const timeoutError = () => new MaterialMediaError(
				"本机 OCR 识别超时。请尝试裁剪或压缩图片后重试，也可以把板书文字整理为 TXT/Markdown 导入。",
				400,
				"timeout",
			);
			const throwIfAborted = () => signal?.throwIfAborted();
			const env = toolEnvironment(scratch);
			const run = async (args: string[], stdin: Uint8Array): Promise<{ stdout: Buffer; stderr: string }> => {
				throwIfAborted();
				const remaining = remainingMs();
				if (remaining <= 0) throw timeoutError();
				try {
					const result = await runProcess({
						command: config.command,
						args,
						cwd: scratch,
						env,
						timeoutMs: Math.max(1, Math.min(timeoutMs, remaining)),
						maxStdoutBytes,
						stdin,
						signal,
					});
					throwIfAborted();
					return result;
				} catch (error) {
					throwIfAborted();
					throw error;
				}
			};
			const decodeOutput = (stdout: Buffer): string => {
				try {
					return new TextDecoder("utf-8", { fatal: true }).decode(stdout);
				} catch {
					throw new MaterialMediaError(
						"OCR 识别结果不是有效的 UTF-8 文本。请把文字整理为 TXT/Markdown 后导入。",
						400,
						"tool-failed",
					);
				}
			};
			const finishText = (raw: string): { text: string } => {
				const text = normalizeOcrText(raw);
				if (!text) {
					throw new MaterialMediaError(
						"没有从图片中识别出可用文字。请确保照片清晰、光线充足且方向正确；也可以把板书文字整理为 TXT/Markdown 后导入。",
						400,
						"no-text",
					);
				}
				return { text };
			};
			const runPlain = async (): Promise<{ text: string }> => {
				let result: { stdout: Buffer; stderr: string };
				try {
					result = await run(buildOcrArgs(config, false), bytes);
				} catch (error) {
					throwIfAborted();
					throw mapOcrFailure(error, config.lang);
				}
				throwIfAborted();
				// Tesseract 在缺少某个语言包时可能仍以退出码 0 用剩余语言继续输出，
				// 不能把这种静默降级当成功；中文缺失时直接给出可操作提示。
				const languageError = missingLanguageError(config.lang, result.stderr);
				if (languageError) throw languageError;
				return finishText(decodeOutput(result.stdout));
			};

			const geometry = ocrEnhancementGeometry(bytes, format);
			if (!geometry) return await runPlain();

			let layoutResult: { stdout: Buffer; stderr: string };
			try {
				layoutResult = await run(buildOcrArgs(config, true), bytes);
			} catch (error) {
				throwIfAborted();
				// 布局进程超时已耗尽整次识别预算，直接按超时失败，不再启动回退 OCR。
				if (error instanceof ProcessFailure && error.reason === "timeout") throw mapOcrFailure(error, config.lang);
				if (error instanceof MaterialMediaError) throw error;
				if (remainingMs() <= 0) throw timeoutError();
				// 布局模式不可用、输出过大或退出失败时回到原图普通 OCR。
				return await runPlain();
			}
			const languageError = missingLanguageError(config.lang, layoutResult.stderr);
			if (languageError) throw languageError;
			let layout: ParsedOcrLayout | null = null;
			try {
				layout = parseOcrLayoutOutput(decodeOutput(layoutResult.stdout));
			} catch {
				layout = null;
			}
			if (!layout) return await runPlain();

			let raw = layout.rawText;
			if (hasLowConfidenceLargeLine(layout)) {
				try {
					throwIfAborted();
					if (remainingMs() <= 0) return finishText(raw);
					const resized = await resizeOcrImage(bytes, geometry);
					throwIfAborted();
					if (resized) {
						const retry = await run(buildOcrArgs(config, true), resized.bytes);
						const retryLayout = missingLanguageError(config.lang, retry.stderr)
							? null
							: parseOcrLayoutOutput(decodeOutput(retry.stdout));
						if (retryLayout) {
							const merged = mergeEnhancedOcrText(layout, retryLayout, resized.scaleX, resized.scaleY);
							if (merged !== null) raw = merged;
						}
					}
				} catch {
					// 取消必须向上传播；仅重试失败（含预算耗尽、格式不明、输出超限）保留原图 OCR。
					throwIfAborted();
				}
			}
			throwIfAborted();
			return finishText(raw);
		} finally {
			removeScratchDir(scratch);
		}
	}, signal);
}

// ─── 视频字幕 / whisper.cpp ────────────────────────────────────────────────

const VIDEO_DEMUXER: Record<MaterialVideoFormat, "mov" | "matroska"> = {
	mp4: "mov",
	mov: "mov",
	webm: "matroska",
	mkv: "matroska",
};

function ffmpegArgs(demuxer: "mov" | "matroska", outputArgs: string[]): string[] {
	return [
		"-hide_banner",
		"-nostdin",
		"-loglevel",
		"error",
		"-threads",
		"1",
		"-filter_threads",
		"1",
		"-filter_complex_threads",
		"1",
		"-max_alloc",
		String(MAX_FFMPEG_ALLOC_BYTES),
		"-protocol_whitelist",
		"fd,pipe",
		"-probesize",
		String(FFMPEG_PROBESIZE),
		"-analyzeduration",
		String(FFMPEG_ANALYZEDURATION_US),
		"-fd",
		"3",
		"-f",
		demuxer,
		"-i",
		"fd:",
		...outputArgs,
	];
}

function stripBom(text: string): string {
	return text.replace(/^\uFEFF/, "");
}

const SUBTITLE_TIMESTAMP_LINE =
	/^\s*(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->\s*(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}(?:\s+.*)?$/m;

function hasSubtitleCues(text: string): boolean {
	return SUBTITLE_TIMESTAMP_LINE.test(stripBom(text));
}

function decodeUtf8Strict(bytes: Uint8Array, what: string): string {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		throw new MaterialMediaError(`${what}不是有效的 UTF-8 文本。请导入 SRT/VTT 字幕文件。`, 400, "tool-failed");
	}
}

type SubtitleAttempt =
	| { kind: "ok"; srt: string }
	| { kind: "no-usable" }
	| { kind: "fatal"; error: MaterialMediaError };

function missingFfmpegMessage(): MaterialMediaError {
	return new MaterialMediaError(
		"本机未找到可执行的 FFmpeg，无法读取视频字幕。请安装 FFmpeg 并确保 ffmpeg 在 PATH 中，或由管理员设置 LH_FFMPEG_CMD；也可以直接导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT）。",
		400,
		"tool-missing",
	);
}

function noSubtitleMessage(): MaterialMediaError {
	return new MaterialMediaError(
		"这个视频没有检测到可提取的文本字幕轨。请导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT）；如需本机语音转写，可由管理员安装 whisper.cpp 并设置 LH_WHISPER_MODEL 指向本机可用模型文件（不会自动下载模型）。",
		400,
		"no-subtitle",
	);
}

function mapFfmpegSubtitleFailure(error: unknown): SubtitleAttempt {
	if (!(error instanceof ProcessFailure)) {
		return {
			kind: "fatal",
			error: error instanceof MaterialMediaError
				? error
				: new MaterialMediaError("无法从视频中提取字幕。请导入 SRT/VTT 字幕文件。", 400, "tool-failed"),
		};
	}
	if (error.reason === "spawn") return { kind: "fatal", error: missingFfmpegMessage() };
	if (error.reason === "timeout") {
		return {
			kind: "fatal",
			error: new MaterialMediaError(
				"本机视频字幕提取超时。请导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT）后重试。",
				400,
				"timeout",
			),
		};
	}
	if (error.reason === "stdout-limit") {
		return {
			kind: "fatal",
			error: new MaterialMediaError(
				"提取出的字幕过大，无法保存在本地资料库中。请精简或导出 SRT/VTT 字幕后导入。",
				413,
				"output-too-large",
			),
		};
	}
	const details = `${error.stderr}\n${error.stdout.toString("utf8", 0, Math.min(error.stdout.length, 4096))}`;
	if (NO_SUBTITLE_PATTERN.test(details) || UNSUPPORTED_SUBTITLE_PATTERN.test(details)) {
		return { kind: "no-usable" };
	}
	return {
		kind: "fatal",
		error: new MaterialMediaError(
			"无法读取这个视频的字幕轨，文件可能已损坏或格式不受支持。请导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT）。",
			400,
			"tool-failed",
		),
	};
}

function mapFfmpegAudioFailure(error: unknown): MaterialMediaError {
	if (error instanceof MaterialMediaError) return error;
	if (!(error instanceof ProcessFailure)) {
		return new MaterialMediaError("本机视频音频解码失败。请导入 SRT/VTT 字幕文件。", 400, "tool-failed");
	}
	if (error.reason === "spawn") return missingFfmpegMessage();
	if (error.reason === "timeout") {
		return new MaterialMediaError(
			"本机视频音频解码超时。请导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT）后重试。",
			400,
			"timeout",
		);
	}
	if (error.reason === "stdout-limit") {
		return new MaterialMediaError(
			"视频音频数据过大（可能视频过长），本机语音转写已中止。请导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT）。",
			413,
			"output-too-large",
		);
	}
	const details = `${error.stderr}\n${error.stdout.toString("utf8", 0, Math.min(error.stdout.length, 4096))}`;
	if (NO_SUBTITLE_PATTERN.test(details)) {
		return new MaterialMediaError(
			"这个视频没有可转写的音频轨，也没有可提取的文本字幕。请导入 SRT/VTT 字幕文件。",
			400,
			"no-subtitle",
		);
	}
	return new MaterialMediaError(
		"无法从视频中解码音频，文件可能已损坏或音频编码不受支持。请导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT）。",
		400,
		"tool-failed",
	);
}

/** 只接受 ffmpeg 输出的 16kHz / 单声道 / s16le WAV；管道头里的大小占位按实际数据计算。 */
function extractPcmFromWav(bytes: Buffer): Buffer {
	if (bytes.length < 12 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE") {
		throw new Error("invalid wav");
	}
	let offset = 12;
	let formatOk = false;
	let pcm: Buffer | null = null;
	while (offset + 8 <= bytes.length) {
		const id = bytes.toString("ascii", offset, offset + 4);
		const declaredSize = bytes.readUInt32LE(offset + 4);
		offset += 8;
		if (id === "fmt ") {
			if (declaredSize < 16 || offset + declaredSize > bytes.length) throw new Error("invalid fmt chunk");
			const format = bytes.readUInt16LE(offset);
			const channels = bytes.readUInt16LE(offset + 2);
			const sampleRate = bytes.readUInt32LE(offset + 4);
			const bitsPerSample = bytes.readUInt16LE(offset + 14);
			if (format !== 1 || channels !== 1 || sampleRate !== WHISPER_SAMPLE_RATE || bitsPerSample !== 16) {
				throw new Error("unsupported wav format");
			}
			formatOk = true;
			offset += declaredSize + (declaredSize % 2);
			continue;
		}
		if (id === "data") {
			const available = bytes.length - offset;
			const placeholder = declaredSize === 0 || declaredSize === 0xffffffff;
			const size = placeholder ? available : declaredSize;
			if (size > available) throw new Error("truncated data chunk");
			pcm = bytes.subarray(offset, offset + size);
			break;
		}
		if (declaredSize === 0xffffffff || offset + declaredSize > bytes.length) throw new Error("invalid chunk");
		offset += declaredSize + (declaredSize % 2);
	}
	if (!formatOk || !pcm) throw new Error("incomplete wav");
	return pcm;
}

function buildPcmWav(pcm: Buffer): Buffer {
	const header = Buffer.alloc(44);
	header.write("RIFF", 0, "ascii");
	header.writeUInt32LE(36 + pcm.length, 4);
	header.write("WAVE", 8, "ascii");
	header.write("fmt ", 12, "ascii");
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(WHISPER_SAMPLE_RATE, 24);
	header.writeUInt32LE(WHISPER_BYTES_PER_SECOND, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36, "ascii");
	header.writeUInt32LE(pcm.length, 40);
	return Buffer.concat([header, pcm]);
}

function durationText(seconds: number): string {
	if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} 分钟`;
	if (seconds > 60) return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
	return `${seconds} 秒`;
}

function resolveWhisperModel(): string {
	const raw = (process.env.LH_WHISPER_MODEL ?? "").trim();
	if (!raw) throw noSubtitleMessage();
	const modelPath = resolveAdminPath(raw);
	let stat: fs.Stats;
	try {
		stat = fs.statSync(modelPath);
	} catch {
		throw new MaterialMediaError(
			"配置的 whisper.cpp 模型文件不存在或不可读。请管理员检查 LH_WHISPER_MODEL 是否指向本机可用的模型文件（不会自动下载模型）；也可以直接导入 SRT/VTT 字幕文件。",
			400,
			"whisper-model",
		);
	}
	if (!stat.isFile() || stat.size <= 0) {
		throw new MaterialMediaError(
			"LH_WHISPER_MODEL 指向的不是可用的本机模型文件。请管理员检查该配置（不会自动下载模型）；也可以直接导入 SRT/VTT 字幕文件。",
			400,
			"whisper-model",
		);
	}
	return modelPath;
}

function mapWhisperFailure(error: unknown): MaterialMediaError {
	if (error instanceof MaterialMediaError) return error;
	if (!(error instanceof ProcessFailure)) {
		return new MaterialMediaError(
			"本机 whisper.cpp 语音转写失败。请导入 SRT/VTT 字幕文件。",
			400,
			"tool-failed",
		);
	}
	if (error.reason === "spawn") {
		return new MaterialMediaError(
			"本机未找到可执行的 whisper.cpp（whisper-cli）。请安装 whisper.cpp 并设置 LH_WHISPER_CMD，或直接导入 SRT/VTT 字幕文件。",
			400,
			"tool-missing",
		);
	}
	if (error.reason === "timeout") {
		return new MaterialMediaError(
			"本机 whisper.cpp 语音转写超时。请改用更短的视频，或导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT）。",
			400,
			"timeout",
		);
	}
	if (error.reason === "stdout-limit") {
		return new MaterialMediaError(
			"本机 whisper.cpp 输出过大，无法保存在本地资料库中。请导入精简后的 SRT/VTT 字幕文件，或使用更短的视频。",
			413,
			"output-too-large",
		);
	}
	return new MaterialMediaError(
		`本机 whisper.cpp 语音转写失败（退出码 ${error.exitCode ?? "未知"}）。请检查 LH_WHISPER_MODEL 指向的本地模型文件与 LH_WHISPER_CMD 配置（不会自动下载模型）；也可以直接导入 SRT/VTT 字幕文件。`,
		400,
		"tool-failed",
	);
}

interface WhisperContext {
	scratch: string;
	inputPath: string;
	demuxer: "mov" | "matroska";
	ffmpegCommand: string;
	env: ToolEnvironment;
	options: MaterialMediaOptions;
}

async function transcribeWithWhisper(context: WhisperContext): Promise<{ srt: string; origin: "whisper" }> {
	const { scratch, inputPath, demuxer, ffmpegCommand, env, options } = context;
	const signal = options.signal;
	signal?.throwIfAborted();
	const modelPath = resolveWhisperModel();
	const whisperCommand = resolveToolCommand(process.env.LH_WHISPER_CMD, "whisper-cli");
	const maxDuration = clampLimit(options.maxDurationSeconds, MAX_WHISPER_DURATION_SECONDS);
	const maxAudioBytes = clampLimit(options.maxAudioBytes, MAX_WHISPER_AUDIO_BYTES);
	signal?.throwIfAborted();

	let audioResult: { stdout: Buffer; stderr: string };
	try {
		audioResult = await runProcess({
			command: ffmpegCommand,
			args: ffmpegArgs(demuxer, [
				"-map",
				"0:a:0",
				"-vn",
				"-sn",
				"-dn",
				"-ac",
				"1",
				"-ar",
				String(WHISPER_SAMPLE_RATE),
				"-c:a",
				"pcm_s16le",
				"-t",
				String(maxDuration + 1),
				"-f",
				"wav",
				"pipe:1",
			]),
			cwd: scratch,
			env,
			timeoutMs: clampLimit(options.timeoutMs, DEFAULT_FFMPEG_AUDIO_TIMEOUT_MS),
			maxStdoutBytes: maxAudioBytes,
			inputFilePath: inputPath,
			signal,
		});
	} catch (error) {
		signal?.throwIfAborted();
		throw mapFfmpegAudioFailure(error);
	}
	signal?.throwIfAborted();

	let pcm: Buffer;
	try {
		pcm = extractPcmFromWav(audioResult.stdout);
	} catch {
		throw new MaterialMediaError(
			"本机视频音频解码结果无效。请导入 SRT/VTT 字幕文件。",
			400,
			"tool-failed",
		);
	}
	if (pcm.length < 2) {
		throw new MaterialMediaError(
			"视频音频轨为空，无法转写。请导入 SRT/VTT 字幕文件。",
			400,
			"no-subtitle",
		);
	}
	const durationSeconds = pcm.length / WHISPER_BYTES_PER_SECOND;
	if (durationSeconds > maxDuration) {
		throw new MaterialMediaError(
			`视频时长超过本机语音转写上限（${durationText(maxDuration)}）。请导入 SRT/VTT 字幕文件（长视频建议直接导入 SRT/VTT），或改用更短的视频。`,
			400,
			"duration-limit",
		);
	}
	signal?.throwIfAborted();

	const audioPath = path.join(scratch, "audio.wav");
	writeSecureFile(audioPath, buildPcmWav(pcm));
	signal?.throwIfAborted();

	const whisperOutputLimit = clampLimit(options.maxOutputBytes, MAX_SUBTITLE_OUTPUT_BYTES);
	try {
		await runProcess({
			command: whisperCommand,
			args: ["-m", modelPath, "-f", "audio.wav", "-osrt", "-of", "transcript", "-l", "auto", "-t", "1"],
			cwd: scratch,
			env,
			timeoutMs: clampLimit(options.timeoutMs, DEFAULT_WHISPER_TIMEOUT_MS),
			maxStdoutBytes: whisperOutputLimit,
			signal,
		});
	} catch (error) {
		signal?.throwIfAborted();
		throw mapWhisperFailure(error);
	}
	signal?.throwIfAborted();

	const srtPath = path.join(scratch, "transcript.srt");
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(srtPath);
	} catch {
		throw new MaterialMediaError(
			"本机 whisper.cpp 没有生成可用的转写结果。请检查 LH_WHISPER_MODEL 与 LH_WHISPER_CMD，或导入 SRT/VTT 字幕文件。",
			400,
			"tool-failed",
		);
	}
	if (!stat.isFile() || stat.isSymbolicLink()) {
		throw new MaterialMediaError(
			"本机 whisper.cpp 的输出文件状态异常，本次导入已拒绝。请导入 SRT/VTT 字幕文件。",
			400,
			"tool-failed",
		);
	}
	if (stat.size <= 0) {
		throw new MaterialMediaError(
			"本机 whisper.cpp 返回了空的字幕结果。请检查 LH_WHISPER_MODEL 与 LH_WHISPER_CMD，或导入 SRT/VTT 字幕文件。",
			400,
			"tool-failed",
		);
	}
	if (stat.size > whisperOutputLimit) {
		throw new MaterialMediaError(
			"本机语音转写结果过大，无法保存在本地资料库中。请导入精简后的 SRT/VTT 字幕文件，或使用更短的视频。",
			413,
			"output-too-large",
		);
	}
	const srt = stripBom(decodeUtf8Strict(fs.readFileSync(srtPath), "本机语音转写结果"));
	if (!hasSubtitleCues(srt)) {
		throw new MaterialMediaError(
			"本机 whisper.cpp 返回了无法识别的字幕结果。请检查模型与工具配置，或导入 SRT/VTT 字幕文件。",
			400,
			"tool-failed",
		);
	}
	signal?.throwIfAborted();
	return { srt, origin: "whisper" };
}

/**
 * 提取视频文本字幕（首个字幕轨）；没有可用字幕轨且管理员配置了本地 whisper.cpp
 * 模型时，才退回本机语音转写。返回原始 SRT 文本，由资料解析层转换为带时间戳的正文。
 */
export async function extractMaterialVideo(
	bytes: Uint8Array,
	format: MaterialVideoFormat,
	options: MaterialMediaOptions = {},
): Promise<{ srt: string; origin: "embedded-subtitle" | "whisper" }> {
	const signal = options.signal;
	signal?.throwIfAborted();
	assertLocalMediaAllowed();
	if (bytes.byteLength === 0 || !isSupportedVideoSignature(format, bytes)) {
		throw new MaterialMediaError(
			"不是有效的 MP4/MOV/WebM/MKV 视频，或文件已损坏。请上传真实视频，或直接导入 SRT/VTT 字幕文件。",
			400,
			"invalid-media",
		);
	}
	signal?.throwIfAborted();
	return withMediaSlot(async () => {
		const scratch = createScratchDir();
		try {
			signal?.throwIfAborted();
			const inputPath = path.join(scratch, `input.${format}`);
			writeSecureFile(inputPath, bytes);
			const env = toolEnvironment(scratch);
			const ffmpegCommand = resolveToolCommand(process.env.LH_FFMPEG_CMD, "ffmpeg");
			const demuxer = VIDEO_DEMUXER[format];
			signal?.throwIfAborted();

			let subtitleAttempt: SubtitleAttempt;
			try {
				const result = await runProcess({
					command: ffmpegCommand,
					args: ffmpegArgs(demuxer, [
						"-map",
						"0:s:0",
						"-vn",
						"-an",
						"-dn",
						"-c:s",
						"srt",
						"-f",
						"srt",
						"pipe:1",
					]),
					cwd: scratch,
					env,
					timeoutMs: clampLimit(options.timeoutMs, DEFAULT_FFMPEG_SUBTITLE_TIMEOUT_MS),
					maxStdoutBytes: clampLimit(options.maxOutputBytes, MAX_SUBTITLE_OUTPUT_BYTES),
					inputFilePath: inputPath,
					signal,
				});
				signal?.throwIfAborted();
				const decoded = decodeUtf8Strict(result.stdout, "提取出的视频字幕");
				subtitleAttempt = hasSubtitleCues(decoded)
					? { kind: "ok", srt: stripBom(decoded) }
					: { kind: "no-usable" };
			} catch (error) {
				signal?.throwIfAborted();
				subtitleAttempt = mapFfmpegSubtitleFailure(error);
			}
			signal?.throwIfAborted();

			if (subtitleAttempt.kind === "ok") {
				return { srt: subtitleAttempt.srt, origin: "embedded-subtitle" };
			}
			if (subtitleAttempt.kind === "fatal") throw subtitleAttempt.error;
			signal?.throwIfAborted();
			return await transcribeWithWhisper({
				scratch,
				inputPath,
				demuxer,
				ffmpegCommand,
				env,
				options,
			});
		} finally {
			removeScratchDir(scratch);
		}
	}, signal);
}
