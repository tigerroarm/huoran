/**
 * 独立模型调用的本地只读统计来源：出题、思路批阅、模型提纲、讲义目录/章节。
 *
 * 每调用只追加一行到 workspace 的 data/huoran/model-usage.jsonl；记录字段
 * 严格限制为随机调用 ID、时间、操作类型、规范化安全模型 ID 与 CallUsage
 * 六项 token 数，不保存任何提示词、材料、答案、工具输入、URL、密钥或
 * provider 对象。写入失败（权限、符号链接、磁盘错误）绝不影响学习功能。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { AssistantMessage, AssistantMessageEvent, Usage } from "@earendil-works/pi-ai";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import type { CallUsage } from "../core/contracts.ts";
import { PATHS } from "../../config.ts";

export type LessonUsageOperation = "practice_question" | "reasoning_review" | "material_outline" | "handbook_outline" | "handbook_chapter";

export interface LessonUsageTracker {
	/** 观察流事件；终态事件立即落一行，之后 finish() 幂等。 */
	observe(event: AssistantMessageEvent): void;
	/** 流异常/中止/未给终态时补记一条缺失用量，同样只执行一次且不抛错。 */
	finish(): void;
}

const USAGE_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "huoran");
const USAGE_FILE = path.join(/* turbopackIgnore: true */ USAGE_DIR, "model-usage.jsonl");
const MAX_LINE_BYTES = 2048;
const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
// 真实 pi-ai 目录里存在 `~owner/model`、`@cf/...`、`llama3:8b`、
// `us.anthropic...-v1:0` 等合法形态；首字符放宽到 ~/@，敏感内容另做语义拒绝。
const MODEL_ID_PATTERN = /^[A-Za-z0-9~@][A-Za-z0-9._:/@+~-]{0,199}$/;
const URL_LIKE_PATTERNS = [
	/:\/\//,
	/^(?:https?|ftp|file|data|blob|javascript|mailto|ssh|git|ws|wss):/i,
	/^\/\//,
	/^(?:localhost|(?:\d{1,3}\.){3}\d{1,3})(?::\d+)?(?:\/|$)/i,
	/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.[a-z]{2,}(?::\d+)?\//i,
	/^[a-z0-9.-]+:\d+\//i,
];
// 以点开头的配置/密钥目录与常见私钥文件名，避免把本地凭据路径写进统计。
const SENSITIVE_PATH_PATTERN = /(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.kube|\.env|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials)(?:\/|$)/i;
// 整段或是路径片段的常见密钥格式；按前缀与最小长度识别，避免误杀普通模型名。
const SECRET_TOKEN_PATTERNS = [
	/(?:^|[^A-Za-z0-9])(?:sk-|oc_sk_)[A-Za-z0-9_-]{8,}/i,
	/(?:^|[^A-Za-z0-9])(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{12,}/i,
	/(?:^|[^A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{12,}/,
	/(?:^|[^A-Za-z0-9])github_pat_[A-Za-z0-9_]{12,}/,
	/(?:^|[^A-Za-z0-9])glpat-[A-Za-z0-9_-]{10,}/,
	/(?:^|[^A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{8,}/i,
	/(?:^|[^A-Za-z0-9])AIza[0-9A-Za-z_-]{16,}/,
	/(?:^|[^A-Za-z0-9])(?:AKIA|ASIA|AGPA|AIDA|AIPA|ANPA|ANVA|AROA)[0-9A-Z]{16}(?![0-9A-Z])/,
	/(?:^|[^A-Za-z0-9])hf_[A-Za-z0-9]{16,}/,
	/(?:^|[^A-Za-z0-9])xai-[A-Za-z0-9_-]{16,}/i,
	/(?:^|[^A-Za-z0-9])(?:gsk_|nvapi-|csk-|fal_|r8_)[A-Za-z0-9_-]{12,}/i,
	/(?:^|[^A-Za-z0-9])pplx-[A-Za-z0-9]{32,}(?![A-Za-z0-9])/,
	/(?:^|[^A-Za-z0-9])(?:npm_[A-Za-z0-9]{16,}|pypi-[A-Za-z0-9_-]{16,})/i,
	/(?:^|[^A-Za-z0-9])ya29\.[A-Za-z0-9_-]{16,}/,
	/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
	/(?:^|[^A-Za-z0-9])SK[0-9a-fA-F]{32}(?![0-9A-Za-z])/,
];

/** 只允许 `@` 出现在路径段开头（@cf/... 作用域）或纯版本戳（model@20250101）。 */
function hasCredentialUserinfo(value: string): boolean {
	let from = 0;
	while (true) {
		const at = value.indexOf("@", from);
		if (at === -1) return false;
		from = at + 1;
		const segmentStart = value.lastIndexOf("/", at - 1) + 1;
		if (at === segmentStart) continue;
		const before = value.slice(segmentStart, at);
		const after = value.slice(at + 1).split("/")[0] ?? "";
		if (!before.includes(":") && /^\d[\dA-Za-z._-]*$/.test(after)) continue;
		return true;
	}
}

function hasSensitiveModelData(value: string): boolean {
	if (URL_LIKE_PATTERNS.some((pattern) => pattern.test(value))) return true;
	if (value.startsWith("~/") || hasCredentialUserinfo(value)) return true;
	if (value.split("/").some((segment) => segment === "." || segment === "..")) return true;
	if (SENSITIVE_PATH_PATTERN.test(value)) return true;
	return SECRET_TOKEN_PATTERNS.some((pattern) => pattern.test(value));
}

function emptyUsage(): CallUsage {
	return {
		inputTokens: undefined,
		outputTokens: undefined,
		cacheReadTokens: undefined,
		cacheWriteTokens: undefined,
		cacheWrite1hTokens: undefined,
		reasoningTokens: undefined,
	};
}

/** 与聊天 collectUsage 同口径：只接受已回报的有效非负数，缺失保持缺失。 */
function readUsage(usage: unknown): CallUsage {
	if (!usage || typeof usage !== "object") return emptyUsage();
	const raw = usage as Partial<Usage>;
	const token = (value: unknown): number | undefined =>
		typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
	return {
		inputTokens: token(raw.input),
		outputTokens: token(raw.output),
		cacheReadTokens: token(raw.cacheRead),
		cacheWriteTokens: token(raw.cacheWrite),
		// 聊天新记录显式保存这两个缺失为零的字段；缺失的原始 usage 仍全记缺失。
		cacheWrite1hTokens: raw.cacheWrite1h === undefined ? 0 : token(raw.cacheWrite1h),
		reasoningTokens: raw.reasoning === undefined ? 0 : token(raw.reasoning),
	};
}

function hasPositiveTokens(usage: unknown): boolean {
	if (!usage || typeof usage !== "object") return false;
	const raw = usage as Partial<Usage>;
	return [raw.input, raw.output, raw.cacheRead, raw.cacheWrite, raw.cacheWrite1h, raw.reasoning]
		.some((value) => typeof value === "number" && Number.isFinite(value) && value > 0);
}

/** provider 与模型名只保留安全且非敏感的值；非法部分不回显原始内容。 */
export function normalizeLessonModelId(provider: unknown, id: unknown): string {
	const safeProvider = typeof provider === "string" ? provider.trim() : "";
	const safeId = typeof id === "string" ? id.trim() : "";
	const providerPart = PROVIDER_PATTERN.test(safeProvider) && !hasSensitiveModelData(safeProvider)
		? safeProvider
		: "unknown";
	const idPart = MODEL_ID_PATTERN.test(safeId) && !hasSensitiveModelData(safeId)
		? safeId
		: "unsafe-model";
	return `${providerPart}:${idPart}`;
}

function terminalUsage(event: AssistantMessageEvent): CallUsage {
	if (event.type === "done") {
		const message: AssistantMessage = event.message;
		if (!message || message.stopReason === "aborted" || !usageWasAdmitted(message.usage)) return emptyUsage();
		// 正常终态即使回报全零也保留真实零值，不把它当缺失。
		return readUsage(message.usage);
	}
	if (event.type === "error") {
		if (event.reason === "aborted") return emptyUsage();
		const message = event.error;
		if (!message || message.stopReason === "aborted" || !usageWasAdmitted(message.usage)) return emptyUsage();
		// 错误终态的全零 usage 常见于未计费的占位消息；只有确有正 token 才记为实际用量。
		if (!hasPositiveTokens(message.usage)) return emptyUsage();
		return readUsage(message.usage);
	}
	return emptyUsage();
}

/** 目标目录或文件是符号链接/非普通文件时直接放弃，不触碰链接目标。 */
function safeUsageTarget(): string | null {
	try {
		const dataStat = fs.lstatSync(PATHS.data);
		if (dataStat.isSymbolicLink() || !dataStat.isDirectory()) return null;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
	}
	try {
		fs.mkdirSync(USAGE_DIR, { recursive: true, mode: 0o700 });
		const dirStat = fs.lstatSync(USAGE_DIR);
		if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
		const fileStat = fs.lstatSync(USAGE_FILE, { throwIfNoEntry: false });
		if (fileStat && (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.nlink !== 1)) return null;
		return USAGE_FILE;
	} catch {
		return null;
	}
}

function appendUsageLine(record: unknown): void {
	try {
		const line = `${JSON.stringify(record)}\n`;
		if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) return;
		const target = safeUsageTarget();
		if (!target) return;
		const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW ?? 0);
		let fd: number;
		try {
			fd = fs.openSync(target, flags, 0o600);
		} catch {
			return;
		}
		try {
			const stat = fs.fstatSync(fd);
			if (!stat.isFile() || stat.nlink !== 1) return;
			try {
				fs.fchmodSync(fd, 0o600);
			} catch {
				return;
			}
			const bytes = Buffer.from(line, "utf8");
			let offset = 0;
			while (offset < bytes.length) {
				const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
				if (!(written > 0)) return;
				offset += written;
			}
		} finally {
			fs.closeSync(fd);
		}
	} catch {
		// 统计日志失败（权限、目录被替换、磁盘满等）不影响学习响应。
	}
}

export function trackLessonUsage(
	operation: LessonUsageOperation,
	model: { provider: string; id: string },
): LessonUsageTracker {
	let settled = false;
	const safeModel = normalizeLessonModelId(model.provider, model.id);
	const settle = (usage: CallUsage) => {
		if (settled) return;
		settled = true;
		appendUsageLine({
			id: `call_${randomUUID()}`,
			at: new Date().toISOString(),
			operation,
			model: safeModel,
			usage,
		});
	};
	return {
		observe(event) {
			if (settled) return;
			if (event.type === "done" || event.type === "error") settle(terminalUsage(event));
		},
		finish() {
			if (!settled) settle(emptyUsage());
		},
	};
}
