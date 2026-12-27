#!/usr/bin/env node
/**
 * 教学质量评测工具（黑盒，经现有产品 HTTP/SSE 接口驱动，不直接调模型）。
 *
 * 关键约束：
 * - 默认 `--list`，不发起任何网络请求；实时运行必须显式给 loopback 的 `--base-url`。
 * - 不读取环境变量、密钥文件或凭据；所有出站请求只发往显式 baseUrl 的同一 origin。
 * - 只做协议/持久化/用量/工具状态等客观检查；教学质量交给报告里的 rubric 人工评分，
 *   绝不用硬编码正则给教学质量打分。
 * - 默认走完整课程路径；--direct 仅对 teach/interrupt 新建会话后直接发送学生原话，
 *   不自动答诊断题、不要求 plan_init，检查可见文本/首反馈/额外诊断/交互轮数。
 * - 预置记忆写入前必须先确认实例空白，或显式 --test-instance 且与已有条目无身份冲突；
 *   清理只删除本次新建条目，绝不改动已有个人数据。
 * - 证据保留匿名化后的真实文字与结构化工具参数/结果；消息和工具调用 id 换成序号别名，
 *   图片数据不落盘为 base64。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCENARIOS_FILE = fileURLToPath(new URL("./eval-teaching.scenarios.json", import.meta.url));
export const DEFAULT_TIMEOUT_MS = 180_000;
const POLL_MS = 250;
const MAX_INPUT_RETRIES = 12;

const QUESTION_TOOLS = new Set(["quiz", "probe", "ask_user_question", "explain", "recall"]);
const QUESTION_TOOL_NAMES_FOR_VALIDATION = QUESTION_TOOLS;

export class EvalConfigError extends Error {}

// ─── 场景样例 JSON ──────────────────────────────────────────────────────────

export function validateScenarioDocument(doc) {
	if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new EvalConfigError("scenario file must be a JSON object");
	if (doc.schemaVersion !== 1) throw new EvalConfigError("scenario file schemaVersion must be 1");
	if (!Array.isArray(doc.scenarios) || doc.scenarios.length === 0) throw new EvalConfigError("scenario file requires a non-empty scenarios array");
	const ids = new Set();
	for (const scenario of doc.scenarios) {
		if (!scenario || typeof scenario !== "object") throw new EvalConfigError("each scenario must be an object");
		if (typeof scenario.id !== "string" || !/^[a-z0-9-]+$/.test(scenario.id)) throw new EvalConfigError(`invalid scenario id: ${String(scenario.id)}`);
		if (ids.has(scenario.id)) throw new EvalConfigError(`duplicate scenario id: ${scenario.id}`);
		ids.add(scenario.id);
		if (typeof scenario.title !== "string" || !scenario.title.trim()) throw new EvalConfigError(`scenario ${scenario.id} requires title`);
		if (scenario.execution !== "online" && scenario.execution !== "offline") throw new EvalConfigError(`scenario ${scenario.id} has invalid execution`);
		if (!scenario.rubric || !Array.isArray(scenario.rubric.dimensions) || !Array.isArray(scenario.rubric.manualChecks)) {
			throw new EvalConfigError(`scenario ${scenario.id} requires rubric.dimensions and rubric.manualChecks`);
		}
		for (const dimension of scenario.rubric.dimensions) {
			if (!doc.rubric?.dimensions?.[dimension]) throw new EvalConfigError(`scenario ${scenario.id} references unknown rubric dimension: ${dimension}`);
		}
		if (scenario.direct !== undefined) {
			if (!scenario.direct || typeof scenario.direct !== "object" || Array.isArray(scenario.direct)) {
				throw new EvalConfigError(`scenario ${scenario.id} direct config must be an object`);
			}
			if (scenario.direct.background !== undefined && typeof scenario.direct.background !== "string") {
				throw new EvalConfigError(`scenario ${scenario.id} direct.background must be a string`);
			}
			if (scenario.direct.allowDiagnostics !== undefined && typeof scenario.direct.allowDiagnostics !== "boolean") {
				throw new EvalConfigError(`scenario ${scenario.id} direct.allowDiagnostics must be a boolean`);
			}
			if (scenario.direct.expectedExplorer !== undefined) {
				const expected = scenario.direct.expectedExplorer;
				if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
					throw new EvalConfigError(`scenario ${scenario.id} direct.expectedExplorer must be an object`);
				}
				const keys = Object.keys(expected);
				if (keys.some((key) => key !== "preset" && key !== "initial")) {
					throw new EvalConfigError(`scenario ${scenario.id} direct.expectedExplorer only supports preset and initial`);
				}
				if (typeof expected.preset !== "string" || !expected.preset.trim() || expected.preset !== expected.preset.trim()) {
					throw new EvalConfigError(`scenario ${scenario.id} direct.expectedExplorer.preset must be a non-empty string without surrounding whitespace`);
				}
				if (expected.initial !== undefined && (typeof expected.initial !== "number" || !Number.isFinite(expected.initial))) {
					throw new EvalConfigError(`scenario ${scenario.id} direct.expectedExplorer.initial must be a finite number`);
				}
			}
		}
		if (scenario.execution === "offline") {
			if (!Array.isArray(scenario.acceptance) || scenario.acceptance.length === 0) throw new EvalConfigError(`offline scenario ${scenario.id} requires acceptance steps`);
		} else {
			if (scenario.mode !== "switch-model" && scenario.mode !== "interrupt" && scenario.mode !== "teach") {
				throw new EvalConfigError(`online scenario ${scenario.id} has invalid mode: ${String(scenario.mode)}`);
			}
			if (!Array.isArray(scenario.turns)) throw new EvalConfigError(`online scenario ${scenario.id} requires turns array`);
			if (scenario.mode === "switch-model") {
				if (scenario.turns.length < 2) throw new EvalConfigError(`switch-model scenario ${scenario.id} requires two turns`);
			} else if (!scenario.bootstrap || typeof scenario.bootstrap.text !== "string") {
				throw new EvalConfigError(`online scenario ${scenario.id} requires bootstrap.text`);
			}
		}
	}
	if (!doc.fixtures || typeof doc.fixtures !== "object") throw new EvalConfigError("scenario file requires fixtures object");
	return doc;
}

export function loadScenarioDocument(file = SCENARIOS_FILE) {
	return validateScenarioDocument(JSON.parse(fs.readFileSync(file, "utf8")));
}

export function findScenario(doc, id) {
	const scenario = doc.scenarios.find((item) => item.id === id);
	if (!scenario) throw new EvalConfigError(`unknown scenario: ${id}`);
	return scenario;
}

function resolveImageFixtures(doc, imageRefs) {
	if (!imageRefs) return undefined;
	const images = [];
	for (const ref of imageRefs) {
		if (typeof ref?.fixture !== "string") throw new EvalConfigError("image reference must name a fixture");
		const fixture = doc.fixtures[ref.fixture];
		if (!fixture || typeof fixture.data !== "string" || typeof fixture.mimeType !== "string") {
			throw new EvalConfigError(`unknown image fixture: ${ref.fixture}`);
		}
		// 产品 /api/chat 的 images 使用 pi-ai ImageContent 形状。
		images.push({ type: "image", data: fixture.data, mimeType: fixture.mimeType });
	}
	return images.length ? images : undefined;
}

// ─── 目标地址安全约束 ──────────────────────────────────────────────────────

/** 只允许显式 loopback origin + 显式端口，拒绝用户信息、路径、查询串和片段。 */
export function validateBaseUrl(raw) {
	if (typeof raw !== "string" || raw.trim() === "") throw new EvalConfigError("--base-url is required for online scenarios");
	let url;
	try {
		url = new URL(raw);
	} catch {
		throw new EvalConfigError("--base-url must be a valid URL such as http://127.0.0.1:3000");
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") throw new EvalConfigError("--base-url must use http or https");
	if (url.username || url.password) throw new EvalConfigError("--base-url must not contain credentials");
	const hostname = url.hostname.toLowerCase();
	if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname)) {
		throw new EvalConfigError("--base-url must target an explicit loopback host (127.0.0.1, localhost, or ::1)");
	}
	if (!url.port) throw new EvalConfigError("--base-url must include an explicit port for the isolated loopback instance");
	if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
		throw new EvalConfigError("--base-url must be an origin (no path, query, or fragment)");
	}
	return url.origin;
}

// ─── 响应与敏感信息处理 ────────────────────────────────────────────────────

export function redactSecrets(value) {
	let text = String(value ?? "");
	text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]");
	text = text.replace(/\b(?:sk-|oc_sk_)[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_KEY]");
	text = text.replace(
		/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret)\s*[:=]\s*["']?)[^\s"'`,;]{6,}/gi,
		"$1[REDACTED]",
	);
	return text;
}

function looksLikeRasterData(text) {
	return /^iVBORw0KGgo|^\/9j\/|^UklGR/.test(text) || (text.length > 1024 && /^[A-Za-z0-9+/=\r\n]+$/.test(text) && text.replace(/\s/g, "").length % 4 === 0);
}

function imageDescriptor(block) {
	let bytes = null;
	if (typeof block?.data === "string") {
		try {
			bytes = Buffer.from(block.data.replace(/\s/g, ""), "base64").length;
		} catch {
			bytes = null;
		}
	}
	return {
		type: "image",
		mimeType: typeof block?.mimeType === "string" ? block.mimeType : "application/octet-stream",
		bytes,
	};
}

function sanitizeValue(value, context = {}, depth = 0, seen = new Set()) {
	if (value === null || value === undefined) return value;
	if (typeof value === "string") {
		if (context.chatId && value === context.chatId) return "[chat]";
		let text = redactSecrets(value);
		if (context.chatId && text.includes(context.chatId)) text = text.split(context.chatId).join("[chat]");
		if (/^data:image\//i.test(text) || looksLikeRasterData(text)) return `[binary data omitted: ${text.length} chars]`;
		return text;
	}
	if (typeof value === "number" || typeof value === "boolean") return value;
	if (typeof value === "bigint") return String(value);
	if (typeof value !== "object") return String(value);
	if (depth > 24) return "[depth-limit]";
	if (value.type === "image" && typeof value.data === "string") return imageDescriptor(value);
	if (seen.has(value)) return "[circular]";
	seen.add(value);
	let out;
	if (Array.isArray(value)) {
		out = value.map((item) => sanitizeValue(item, context, depth + 1, seen));
	} else {
		out = {};
		for (const [key, item] of Object.entries(value)) {
			if (/^(authorization|apiKey|api_key|accessToken|refreshToken|password|secret)$/i.test(key) && typeof item === "string") {
				out[key] = "[REDACTED]";
				continue;
			}
			if ((key === "data" || key === "base64") && typeof item === "string" && looksLikeRasterData(item)) {
				out[key] = "[binary data omitted]";
				continue;
			}
			out[key] = sanitizeValue(item, context, depth + 1, seen);
		}
	}
	seen.delete(value);
	return out;
}

function parseMaybeJson(value) {
	if (typeof value !== "string") return value;
	const trimmed = value.trim();
	if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
	try {
		return JSON.parse(trimmed);
	} catch {
		return value;
	}
}

function normalizeUserContent(content, context) {
	if (typeof content === "string") {
		const text = redactSecrets(content);
		return text ? [{ type: "text", text }] : [];
	}
	if (!Array.isArray(content)) return content === undefined ? [] : [sanitizeValue(content, context)];
	return content.map((block) => {
		if (block && typeof block === "object" && block.type === "text") return { type: "text", text: redactSecrets(String(block.text ?? "")) };
		if (block && typeof block === "object" && block.type === "image") return imageDescriptor(block);
		return sanitizeValue(block, context);
	});
}

function normalizeMessageContent(content, context) {
	if (typeof content === "string") return redactSecrets(content) ? [{ type: "text", text: redactSecrets(content) }] : [];
	if (!Array.isArray(content)) return content === undefined ? [] : [sanitizeValue(content, context)];
	return content.map((block) => {
		if (!block || typeof block !== "object") return sanitizeValue(block, context);
		if (block.type === "text") return { type: "text", text: redactSecrets(String(block.text ?? "")) };
		if (block.type === "thinking" || block.type === "reasoning") return { type: block.type, omitted: true };
		if (block.type === "image") return imageDescriptor(block);
		return sanitizeValue(block, context);
	});
}

function stageLabelAt(index, stages) {
	for (const stage of stages ?? []) {
		if (index >= stage.from && index < stage.to) return stage.label;
	}
	return "initial";
}

/** 匿名化真实记录：消息/调用 id 换稳定别名，保留真实文字和结构化工具输入/输出。 */
export function anonymizeTranscript(record, stages = [], context = {}) {
	const messages = Array.isArray(record?.messages) ? record.messages : [];
	const messageAliases = new Map();
	const callAliases = new Map();
	let messageCount = 0;
	let callCount = 0;
	const messageAlias = (id, index) => {
		if (typeof id === "string" && id) {
			if (!messageAliases.has(id)) messageAliases.set(id, `m${++messageCount}`);
			return messageAliases.get(id);
		}
		return `m${index + 1}`;
	};
	const callAlias = (id) => {
		if (typeof id !== "string" || !id) return "call-missing";
		if (!callAliases.has(id)) callAliases.set(id, `call${++callCount}`);
		return callAliases.get(id);
	};
	for (const message of messages) {
		if (message?.role === "assistant" && Array.isArray(message.content)) {
			for (const block of message.content) if (block?.type === "toolCall") callAlias(block.id);
		} else if (message?.role === "toolResult") {
			callAlias(message.toolCallId);
		}
	}
	const fullContext = { ...context, chatId: context.chatId };
	return messages.map((message, index) => {
		const base = {
			order: index + 1,
			id: messageAlias(message?.id, index),
			stage: stageLabelAt(index, stages),
			role: typeof message?.role === "string" ? message.role : "unknown",
		};
		if (message?.role === "user") {
			return { ...base, content: normalizeUserContent(message.content, fullContext) };
		}
		if (message?.role === "assistant") {
			const content = Array.isArray(message.content)
				? message.content.map((block) => {
						if (block?.type === "toolCall") {
							return {
								type: "toolCall",
								id: callAlias(block.id),
								name: typeof block.name === "string" ? block.name : "unknown",
								arguments: sanitizeValue(parseMaybeJson(block.arguments), fullContext),
							};
						}
						return normalizeMessageContent([block], fullContext)[0];
					})
				: normalizeMessageContent(message.content, fullContext);
			return {
				...base,
				model: message.provider && message.model ? `${message.provider}:${message.model}` : null,
				stopReason: typeof message.stopReason === "string" ? message.stopReason : null,
				...(typeof message.errorMessage === "string" && message.errorMessage ? { errorMessage: redactSecrets(message.errorMessage) } : {}),
				content,
			};
		}
		if (message?.role === "toolResult") {
			return {
				...base,
				toolCallId: callAlias(message.toolCallId),
				toolName: typeof message.toolName === "string" ? message.toolName : "unknown",
				isError: message.isError === true,
				content: normalizeMessageContent(message.content, fullContext),
				...(message.details !== undefined ? { details: sanitizeValue(message.details, fullContext) } : {}),
			};
		}
		if (message?.role === "custom") {
			return {
				...base,
				customType: typeof message.customType === "string" ? message.customType : "unknown",
				content: typeof message.content === "string" ? redactSecrets(message.content) : sanitizeValue(message.content, fullContext),
				...(message.details !== undefined ? { details: sanitizeValue(message.details, fullContext) } : {}),
			};
		}
		return {
			...base,
			...(message?.content !== undefined ? { content: sanitizeValue(message.content, fullContext) } : {}),
		};
	});
}

// ─── 纯数据汇总（供报告与测试复用） ─────────────────────────────────────────

function aggregateUsage(turns) {
	const fields = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "reasoningTokens"];
	const totals = Object.fromEntries(fields.map((field) => [field, { sum: 0, missing: false }]));
	let steps = 0;
	for (const turn of Array.isArray(turns) ? turns : []) {
		for (const step of Array.isArray(turn?.steps) ? turn.steps : []) {
			steps++;
			for (const field of fields) {
				const value = step?.[field];
				if (typeof value === "number" && Number.isFinite(value) && value >= 0) totals[field].sum += value;
				else totals[field].missing = true;
			}
		}
	}
	const result = { steps };
	for (const field of fields) result[field] = steps === 0 || totals[field].missing ? null : totals[field].sum;
	return result;
}

function deriveCost(turns, pricing) {
	const unknown = (reason) => ({ status: "unknown", usd: null, display: "未知", reason });
	if (!Array.isArray(turns) || turns.length === 0) return unknown("无已持久化用量记录");
	if (!pricing || typeof pricing !== "object") return unknown("服务端未返回计价");
	if (typeof pricing.cost !== "number" || !Number.isFinite(pricing.cost) || pricing.cost < 0) return unknown("计价字段缺失");
	if (Number(pricing.unpriced) > 0) return unknown("存在未计价轮次");
	if (Number(pricing.subscription) > 0) return unknown("订阅用量不计美元");
	const turnCosts = pricing.turnCosts;
	if (!turnCosts || typeof turnCosts !== "object") return unknown("缺少逐轮计价");
	for (const turn of turns) {
		const cost = turn?.id ? turnCosts[turn.id] : undefined;
		if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return unknown("存在未计价轮次");
	}
	return { status: "known", usd: pricing.cost, display: `$${pricing.cost.toFixed(6)}` };
}

function summarizeTools(messages) {
	const calls = [];
	const byRawId = new Map();
	const aliases = new Map();
	let callCount = 0;
	const aliasOf = (rawId) => {
		if (typeof rawId !== "string" || !rawId) return null;
		if (!aliases.has(rawId)) aliases.set(rawId, `call${++callCount}`);
		return aliases.get(rawId);
	};
	for (const message of Array.isArray(messages) ? messages : []) {
		if (message?.role === "assistant" && Array.isArray(message.content)) {
			for (const block of message.content) {
				if (block?.type !== "toolCall") continue;
				const alias = aliasOf(block.id) ?? `call${++callCount}`;
				const entry = {
					id: alias,
					name: typeof block.name === "string" ? block.name : "unknown",
					status: "pending",
					isError: null,
					durationMs: null,
				};
				calls.push(entry);
				if (typeof block.id === "string" && block.id) byRawId.set(block.id, entry);
			}
		} else if (message?.role === "toolResult") {
			let entry = typeof message.toolCallId === "string" ? byRawId.get(message.toolCallId) : undefined;
			if (!entry) {
				entry = {
					id: aliasOf(message.toolCallId) ?? `call${++callCount}`,
					name: typeof message.toolName === "string" ? message.toolName : "unknown",
					status: "pending",
					isError: null,
					durationMs: null,
				};
				calls.push(entry);
				if (typeof message.toolCallId === "string" && message.toolCallId) byRawId.set(message.toolCallId, entry);
			}
			entry.status = message.isError === true ? "failed" : "succeeded";
			entry.isError = message.isError === true;
			if (typeof message.durationMs === "number" && Number.isFinite(message.durationMs)) entry.durationMs = message.durationMs;
		}
	}
	const succeeded = calls.filter((call) => call.status === "succeeded").length;
	const failed = calls.filter((call) => call.status === "failed").length;
	const pending = calls.filter((call) => call.status === "pending").length;
	return { total: calls.length, succeeded, failed, pending, calls };
}

export function summarizeRecordMetrics(record) {
	const messages = Array.isArray(record?.messages) ? record.messages : [];
	const turns = Array.isArray(record?.turns) ? record.turns : [];
	const observed = [];
	const addModel = (value) => {
		if (typeof value === "string" && value && !observed.includes(value)) observed.push(value);
	};
	for (const turn of turns) addModel(turn?.model);
	for (const message of messages) {
		if (message?.role === "assistant" && typeof message.provider === "string" && typeof message.model === "string") {
			addModel(`${message.provider}:${message.model}`);
		}
	}
	const settingsModel = record?.settings?.model;
	const configured = settingsModel && typeof settingsModel.provider === "string" && typeof settingsModel.id === "string"
		? `${settingsModel.provider}:${settingsModel.id}`
		: null;
	return {
		models: { configured, observed },
		usage: aggregateUsage(turns),
		cost: deriveCost(turns, record?.pricing),
		tools: summarizeTools(messages),
	};
}

function firstTokenSummary(timings) {
	const numeric = timings.map((turn) => turn.firstTokenMs).filter((value) => typeof value === "number" && Number.isFinite(value));
	const firstMs = numeric.length > 0 ? numeric[0] : null;
	return { firstMs, display: firstMs === null ? "未知" : `${firstMs} ms` };
}

function userMessageTexts(messages) {
	const out = [];
	for (const message of Array.isArray(messages) ? messages : []) {
		if (message?.role !== "user") continue;
		if (typeof message.content === "string") out.push(message.content);
		else if (Array.isArray(message.content)) {
			out.push(message.content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join(""));
		}
	}
	return out;
}

function hasImageInMessages(messages) {
	for (const message of Array.isArray(messages) ? messages : []) {
		if (!Array.isArray(message?.content)) continue;
		if (message.content.some((block) => block?.type === "image")) return true;
	}
	return false;
}

// ─── 产品 HTTP 客户端 ───────────────────────────────────────────────────────

function transportError(err) {
	const name = err && typeof err === "object" && "name" in err ? String(err.name) : "Error";
	const message = err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
	const detail = name === "AbortError" || /abort/i.test(message) ? "请求超时或被中止" : redactSecrets(message || name);
	const wrapped = new Error(detail);
	wrapped.code = "transport_error";
	return wrapped;
}

export function createProductClient({ baseUrl, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
	const origin = validateBaseUrl(baseUrl);
	const fetchFn = fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
	const absolute = (pathname) => {
		if (typeof pathname !== "string" || !pathname.startsWith("/") || pathname.startsWith("//")) {
			throw new EvalConfigError(`invalid product path: ${String(pathname)}`);
		}
		const url = new URL(pathname, origin);
		if (url.origin !== origin) throw new EvalConfigError("request escaped the configured loopback origin");
		return url.toString();
	};
	const guardResponse = (response, url) => {
		if (response.redirected || (response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {
			throw new EvalConfigError("product endpoint returned a redirect; refusing to leave the loopback origin");
		}
		if (response.url && response.url !== url) {
			try {
				if (new URL(response.url).origin !== origin) throw new EvalConfigError("response originated off the loopback target");
			} catch (err) {
				if (err instanceof EvalConfigError) throw err;
			}
		}
	};
	async function requestJson(pathname, { method = "GET", body, timeoutMs: callTimeout = timeoutMs } = {}) {
		const url = absolute(pathname);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(new Error("request timeout")), callTimeout);
		timer.unref?.();
		try {
			const response = await fetchFn(url, {
				method,
				headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
				body: body !== undefined ? JSON.stringify(body) : undefined,
				signal: controller.signal,
				redirect: "manual",
				credentials: "omit",
			});
			guardResponse(response, url);
			const text = await response.text();
			let parsed = null;
			if (text) {
				try {
					parsed = JSON.parse(text);
				} catch {
					parsed = null;
				}
			}
			return {
				status: response.status,
				ok: response.ok,
				body: parsed,
				text: redactSecrets(text.length > 4000 ? `${text.slice(0, 4000)}…` : text),
			};
		} catch (err) {
			throw transportError(err);
		} finally {
			clearTimeout(timer);
		}
	}
	async function openStream(pathname, { timeoutMs: callTimeout = timeoutMs } = {}) {
		const url = absolute(pathname);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(new Error("stream timeout")), callTimeout);
		timer.unref?.();
		try {
			const response = await fetchFn(url, {
				method: "GET",
				headers: { Accept: "text/event-stream" },
				signal: controller.signal,
				redirect: "manual",
				credentials: "omit",
			});
			guardResponse(response, url);
			return {
				response,
				signal: controller.signal,
				close() {
					clearTimeout(timer);
				},
			};
		} catch (err) {
			clearTimeout(timer);
			throw transportError(err);
		}
	}
	async function getRecord(chatId, { timeoutMs: callTimeout = timeoutMs } = {}) {
		return requestJson(`/api/chats/${encodeURIComponent(chatId)}`, { timeoutMs: callTimeout });
	}
	return { origin, requestJson, openStream, getRecord };
}

function httpFailureDetail(result) {
	if (result?.body && typeof result.body === "object" && typeof result.body.error === "string") return redactSecrets(result.body.error);
	if (typeof result?.text === "string" && result.text) return redactSecrets(result.text.slice(0, 300));
	return `HTTP ${result?.status ?? "unknown"}`;
}
// ─── SSE 读取与首字计时 ─────────────────────────────────────────────────────

function visibleTextOfMessage(message) {
	if (!message || typeof message !== "object") return "";
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let text = "";
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		if (block.type === "text" && typeof block.text === "string") text += block.text;
		else if (block.type === "toolCall" && block.name === "send_to_user") {
			const args = parseMaybeJson(block.arguments);
			if (args && typeof args === "object" && typeof args.message === "string") text += args.message;
		} else if (block.type === "toolCall" && QUESTION_TOOLS.has(block.name)) {
			const args = parseMaybeJson(block.arguments);
			if (args && typeof args === "object" && typeof args.question === "string") text += args.question;
		}
	}
	return text;
}

/**
 * 读取真实 SSE 协议：data: JSON 帧（完整 partial message）直到 data: [DONE]。
 * 首字只按真正给学习者看的内容（文本 / send_to_user / 问题正文）计时。
 */
export async function readSseResponse(response, { originTime, nowMs = () => performance.now(), onFirstVisible, onEvent } = {}) {
	const result = {
		eventCounts: {},
		parseErrors: 0,
		sawDone: false,
		firstEventMs: null,
		firstTokenMs: null,
		durationMs: null,
		errors: [],
		terminal: null,
	};
	const start = nowMs();
	const origin = typeof originTime === "number" ? originTime : start;
	let firstVisibleSeen = false;
	const noteError = (text) => {
		if (result.errors.length < 8 && typeof text === "string" && text.trim()) result.errors.push(redactSecrets(text.trim()));
	};
	const handleEvent = async (event) => {
		const type = event && typeof event === "object" && typeof event.type === "string" ? event.type : "unknown";
		result.eventCounts[type] = (result.eventCounts[type] ?? 0) + 1;
		if (result.firstEventMs === null) result.firstEventMs = Math.max(0, Math.round(nowMs() - origin));
		if (type === "turn-settled") result.terminal = "turn-settled";
		if (type === "error" && typeof event.errorText === "string") noteError(event.errorText);
		if (type === "message_end" && event.message?.role === "assistant" && event.message?.stopReason === "error") {
			noteError(typeof event.message.errorMessage === "string" ? event.message.errorMessage : "模型返回错误");
		}
		const message = type === "message_start" || type === "message_update" || type === "message_end" ? event.message : undefined;
		if (!firstVisibleSeen && message?.role === "assistant") {
			const visible = visibleTextOfMessage(message);
			if (visible.trim().length > 0) {
				firstVisibleSeen = true;
				result.firstTokenMs = Math.max(0, Math.round(nowMs() - origin));
				if (onFirstVisible) {
					try {
						await onFirstVisible(event);
					} catch {
						/* 首字回调失败不打断流消费，主流程会记录错误 */
					}
				}
			}
		}
		if (onEvent) await onEvent(event);
	};
	try {
		if (!response.body) throw new Error("SSE response has no body");
		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let finished = false;
		const processFrame = async (raw) => {
			const dataLines = raw
				.split(/\r?\n/)
				.filter((line) => line.startsWith("data:"))
				.map((line) => line.slice(5).replace(/^ /, ""));
			if (dataLines.length === 0) return false;
			const data = dataLines.join("\n");
			if (data.trim() === "[DONE]") {
				result.sawDone = true;
				return true;
			}
			let event;
			try {
				event = JSON.parse(data);
			} catch {
				result.parseErrors++;
				return false;
			}
			await handleEvent(event);
			return false;
		};
		while (!finished) {
			const chunk = await reader.read();
			if (chunk.done) break;
			buffer += decoder.decode(chunk.value, { stream: true });
			while (true) {
				const match = buffer.match(/\r?\n\r?\n/);
				if (!match || match.index === undefined) break;
				const rawFrame = buffer.slice(0, match.index);
				buffer = buffer.slice(match.index + match[0].length);
				if (await processFrame(rawFrame)) {
					finished = true;
					break;
				}
			}
			if (finished) {
				await reader.cancel().catch(() => {});
				break;
			}
		}
		buffer += decoder.decode();
		if (!finished && buffer.trim()) {
			await processFrame(buffer);
		}
	} catch (err) {
		const message = err && typeof err === "object" && "message" in err ? String(err.message) : String(err);
		noteError(/abort/i.test(message) ? "流读取被中止（超时或中断）" : message);
		result.terminal = result.terminal ?? "stream-error";
	}
	result.durationMs = Math.max(0, Math.round(nowMs() - start));
	return result;
}

// ─── 问题输入构造与扫描（模拟学习者，不直接改记录） ─────────────────────────

function toolKind(tool) {
	if (tool === "quiz" || tool === "probe") return "quiz";
	if (tool === "explain" || tool === "recall") return "explain";
	return "ask";
}

function resultIdsAfter(messages, fromIndex) {
	const ids = new Set();
	for (let i = fromIndex + 1; i < messages.length; i++) {
		if (messages[i]?.role === "toolResult" && typeof messages[i].toolCallId === "string") ids.add(messages[i].toolCallId);
	}
	return ids;
}

function basicQuestionValid(tool, input) {
	if (!input || typeof input !== "object" || Array.isArray(input)) return false;
	if (typeof input.question !== "string" || !input.question.trim()) return false;
	if (tool === "ask_user_question") return true;
	if (tool === "explain" || tool === "recall") return typeof input.correctAnswer === "string" && input.correctAnswer.trim().length > 0;
	const options = parseOptionsIfStringLocal(input.options);
	if (!Array.isArray(options) || options.length < 2) return false;
	const seen = new Set();
	for (const option of options) {
		if (!option || typeof option !== "object" || typeof option.label !== "string" || !option.label.trim()) return false;
		const value = typeof option.value === "string" && option.value.trim() ? option.value.trim() : option.label.trim();
		if (seen.has(value)) return false;
		seen.add(value);
	}
	if (typeof input.correctAnswer !== "string" && !Array.isArray(input.correctAnswer)) return false;
	const answers = Array.isArray(input.correctAnswer) ? input.correctAnswer : [input.correctAnswer];
	// 只做保守结构检查；转义/粘连等细节交给产品边界与 retry-question 路径，
	// 避免脚本把产品本可接受的题误判成 malformed。
	return answers.length > 0 && answers.every((value) => typeof value === "string" && value.trim().length > 0);
}

function parseOptionsIfStringLocal(options) {
	if (typeof options !== "string") return options;
	try {
		const parsed = JSON.parse(options);
		return Array.isArray(parsed) ? parsed : options;
	} catch {
		return options;
	}
}

/** 按产品 questionCallsOf 的语义：只读最新 assistant 上尚未有结果的题目调用。 */
function findPendingQuestion(messages) {
	const list = Array.isArray(messages) ? messages : [];
	for (let i = list.length - 1; i >= 0; i--) {
		const assistant = list[i];
		if (assistant?.role !== "assistant") continue;
		if (!Array.isArray(assistant.content)) return null;
		const answered = resultIdsAfter(list, i);
		for (let contentIndex = 0; contentIndex < assistant.content.length; contentIndex++) {
			const block = assistant.content[contentIndex];
			if (block?.type !== "toolCall" || !QUESTION_TOOL_NAMES_FOR_VALIDATION.has(block.name) || answered.has(block.id)) continue;
			if (assistant.stopReason === "error" || assistant.stopReason === "aborted") return null;
			const input = parseMaybeJson(block.arguments);
			const status = block.argumentsError || !basicQuestionValid(block.name, input) ? "malformed" : "answerable";
			return {
				toolCallId: block.id,
				tool: block.name,
				input,
				messageId: assistant.id,
				contentIndex,
				status,
			};
		}
		return null;
	}
	return null;
}

function buildQuestionAnswer(pending, mode, thinking = "") {
	const input = pending.input && typeof pending.input === "object" ? pending.input : {};
	const kind = toolKind(pending.tool);
	const questionText = typeof input.question === "string" ? input.question : "";
	const rawOptions = Array.isArray(parseOptionsIfStringLocal(input.options)) ? parseOptionsIfStringLocal(input.options) : [];
	const options = rawOptions
		.filter((option) => option && typeof option === "object" && typeof option.label === "string")
		.map((option, index) => ({
			index: index + 1,
			label: option.label.trim(),
			value: typeof option.value === "string" && option.value.trim() ? option.value.trim() : option.label.trim(),
		}));
	const answer = {
		kind,
		tool: pending.tool,
		...(kind === "quiz" && (input.type === "predict" || input.type === "check") ? { questionType: input.type } : {}),
		questionText,
		options: options.map((option) => ({ index: option.index, label: option.label })),
		dontKnow: false,
		answers: [],
		...(thinking ? { thinking } : {}),
		answeredAt: new Date().toISOString(),
	};
	const correctRaw = input.correctAnswer;
	const correctList = (Array.isArray(correctRaw) ? correctRaw : correctRaw !== undefined ? [correctRaw] : [])
		.filter((value) => typeof value === "string")
		.map((value) => value.trim());
	const selectValues = (values) => {
		answer.answers = options
			.filter((option) => values.includes(option.value))
			.map((option) => ({ index: option.index, label: option.label, value: option.value }));
	};
	if (kind === "ask") {
		if (mode === "dismiss") return answer;
		if (options.length > 0) {
			const chosen = mode === "wrong" && options.length > 1 ? options[1] : options[0];
			answer.answers = [{ index: chosen.index, label: chosen.label, value: chosen.value }];
		} else {
			answer.text = mode === "correct" ? "按你建议的方向来。" : "我还没想清楚，听你的安排。";
		}
		return answer;
	}
	if (kind === "explain") {
		if (mode === "correct") answer.text = typeof correctRaw === "string" && correctRaw.trim() ? correctRaw.trim() : "我按定义完整说明。";
		else if (mode === "wrong") answer.text = "我不确定，先凭印象说一个不完整的答案。";
		else {
			answer.dontKnow = true;
			answer.text = "我还没理清，先说不上来。";
		}
		return answer;
	}
	// quiz / probe
	if (mode === "dismiss") return answer;
	if (mode === "correct") {
		selectValues(correctList);
		answer.correct = answer.answers.length > 0;
	} else if (mode === "wrong") {
		const wrong = options.find((option) => !correctList.includes(option.value));
		if (wrong) {
			answer.answers = [{ index: wrong.index, label: wrong.label, value: wrong.value }];
			answer.correct = false;
		} else {
			answer.dontKnow = true;
		}
	} else {
		answer.dontKnow = true;
		answer.correct = false;
	}
	return answer;
}

function dismissedAnswerFor(pending) {
	return {
		kind: toolKind(pending.tool),
		questionText: typeof pending.input?.question === "string" ? pending.input.question : "",
		dontKnow: false,
		answers: [],
		dismissed: true,
		answeredAt: new Date().toISOString(),
	};
}

// ─── 交互流程 ──────────────────────────────────────────────────────────────

function sleepDefault(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isProbeConcluded(messages) {
	const list = Array.isArray(messages) ? messages : [];
	const calls = new Set();
	for (const message of list) {
		if (message?.role === "assistant") {
			if (message.stopReason === "error" || message.stopReason === "aborted") continue;
			for (const block of Array.isArray(message.content) ? message.content : []) {
				if (block?.type === "toolCall" && block.name === "probe_done") calls.add(block.id);
			}
		} else if (
			message?.role === "toolResult" &&
			message.toolName === "probe_done" &&
			calls.has(message.toolCallId) &&
			message.isError !== true &&
			message.details?.ok !== false
		) {
			return true;
		}
	}
	return false;
}

function teacherPlanState(messages) {
	const list = Array.isArray(messages) ? messages : [];
	const handoffIndex = list.findIndex((message) => message?.role === "custom" && message.customType === "probe-handoff");
	if (handoffIndex < 0) return { handoff: false, response: false, planInit: false };
	const tail = list.slice(handoffIndex + 1);
	const response = tail.some((message) => message?.role === "assistant");
	const calls = new Set();
	let planInit = false;
	for (const message of tail) {
		if (message?.role === "assistant" && Array.isArray(message.content)) {
			if (message.stopReason === "error" || message.stopReason === "aborted") continue;
			for (const block of message.content) if (block?.type === "toolCall" && block.name === "plan_init") calls.add(block.id);
		} else if (
			message?.role === "toolResult" &&
			message.toolName === "plan_init" &&
			calls.has(message.toolCallId) &&
			message.isError !== true &&
			message.details?.ok !== false
		) {
			planInit = true;
		}
	}
	return { handoff: true, response, planInit };
}

async function postInputWithRetry(client, chatId, input, { timeoutMs, nowMs, sleep, pollMs }) {
	const startedAt = nowMs();
	let attempt = 0;
	let lastResult = null;
	while (attempt <= MAX_INPUT_RETRIES) {
		const result = await client.requestJson("/api/chat", { method: "POST", body: { chatId, input }, timeoutMs });
		lastResult = result;
		if (result.status !== 409 || attempt === MAX_INPUT_RETRIES) break;
		attempt++;
		// 与产品客户端一致：409 表示有正在运行的 turn，等它落盘后再发同一份输入。
		const deadline = nowMs() + timeoutMs;
		while (nowMs() < deadline) {
			const record = await client.getRecord(chatId, { timeoutMs });
			if (record.ok && record.body?.turnInFlight === false) break;
			await sleep(pollMs);
		}
	}
	return { result: lastResult, ackMs: Math.max(0, Math.round(nowMs() - startedAt)), attempts: attempt + 1 };
}

async function attachAndConsumeStream(client, chatId, { originTime, timeoutMs, nowMs, onFirstVisible }) {
	const handle = await client.openStream(`/api/chats/${encodeURIComponent(chatId)}/stream`, { timeoutMs });
	const response = handle.response;
	let stream;
	if (!response.ok) {
		const text = await response.text().catch(() => "");
		handle.close();
		return {
			attached: true,
			status: response.status,
			ok: false,
			sawDone: false,
			error: redactSecrets(text || `HTTP ${response.status}`).slice(0, 300),
			eventCounts: {},
			firstTokenMs: null,
			firstEventMs: null,
			durationMs: 0,
			errors: [],
		};
	}
	try {
		stream = await readSseResponse(response, { originTime, nowMs, onFirstVisible });
	} finally {
		handle.close();
	}
	return {
		attached: true,
		status: response.status,
		ok: true,
		sawDone: stream.sawDone,
		eventCounts: stream.eventCounts,
		parseErrors: stream.parseErrors,
		firstEventMs: stream.firstEventMs,
		firstTokenMs: stream.firstTokenMs,
		durationMs: stream.durationMs,
		errors: stream.errors,
		terminal: stream.terminal,
	};
}

async function sendInputAndSettle(client, chatId, input, options) {
	const { timeoutMs, nowMs, sleep, pollMs, interruptAfterFirstToken = false } = options;
	const startedAt = nowMs();
	const { result: postResult, ackMs, attempts } = await postInputWithRetry(client, chatId, input, { timeoutMs, nowMs, sleep, pollMs });
	const outcome = {
		post: { status: postResult.status, ok: postResult.ok, ackMs, attempts, error: postResult.ok ? null : httpFailureDetail(postResult) },
		stream: null,
		abort: null,
		firstTokenMs: null,
		durationMs: null,
		record: null,
	};
	if (!postResult.ok) {
		const record = await client.getRecord(chatId, { timeoutMs }).catch(() => null);
		outcome.record = record?.ok ? record.body : null;
		outcome.durationMs = Math.max(0, Math.round(nowMs() - startedAt));
		return outcome;
	}
	let abortPromise = null;
	const onFirstVisible = interruptAfterFirstToken
		? () => {
				if (!abortPromise) abortPromise = client.requestJson("/api/activity/abort", { method: "POST", body: { kind: "turn", id: chatId }, timeoutMs: 15_000 });
			}
		: undefined;
	try {
		outcome.stream = await attachAndConsumeStream(client, chatId, { originTime: startedAt, timeoutMs, nowMs, onFirstVisible });
	} catch (err) {
		outcome.stream = {
			attached: false,
			status: null,
			ok: false,
			sawDone: false,
			error: err instanceof Error ? err.message : String(err),
			eventCounts: {},
			firstTokenMs: null,
			firstEventMs: null,
			durationMs: Math.max(0, Math.round(nowMs() - startedAt)),
			errors: [],
		};
	}
	if (abortPromise) {
		try {
			const abort = await abortPromise;
			outcome.abort = {
				status: abort.status,
				ok: abort.ok,
				...(abort.ok ? {} : { error: httpFailureDetail(abort) }),
			};
		} catch (err) {
			outcome.abort = {
				status: null,
				ok: false,
				error: err instanceof Error ? err.message : String(err),
			};
		}
	}
	outcome.firstTokenMs = outcome.stream?.firstTokenMs ?? null;
	const record = await client.getRecord(chatId, { timeoutMs }).catch(() => null);
	outcome.record = record?.ok ? record.body : null;
	outcome.durationMs = Math.max(0, Math.round(nowMs() - startedAt));
	return outcome;
}

function pushStage(ctx, label, from, to) {
	const start = Number.isInteger(from) && from >= 0 ? from : 0;
	const end = Number.isInteger(to) && to >= start ? to : start;
	if (end > start) ctx.stages.push({ label, from: start, to: end });
}

function createRunState() {
	return {
		stages: [],
		timings: [],
		checks: [],
		errors: [],
		pendingQuestionModes: [],
		interrupts: [],
		seededMemoryIds: [],
		seededMemoryVersions: new Map(),
		seededMemoryEntries: 0,
		memoryCleanup: null,
		memoryPrecondition: null,
		teacherReached: false,
		teacherPlanPresented: false,
		probeConcluded: false,
		altModelUpdate: null,
		currentRecord: null,
		imageTurnLabels: [],
		direct: null,
		fatalError: null,
	};
}

function updateCurrentRecord(ctx, record) {
	if (record && Array.isArray(record.messages)) ctx.currentRecord = record;
}

function stageRangeFor(ctx, label) {
	return ctx.stages.find((stage) => stage.label === label) ?? null;
}

function messagesInStage(record, stage) {
	if (!stage) return [];
	return Array.isArray(record?.messages) ? record.messages.slice(stage.from, stage.to) : [];
}

async function performInput(ctx, client, chatId, label, input, { timeoutMs, nowMs, sleep, pollMs, interruptAfterFirstToken = false }) {
	const beforeCount = Array.isArray(ctx.currentRecord?.messages) ? ctx.currentRecord.messages.length : 0;
	const outcome = await sendInputAndSettle(client, chatId, input, { timeoutMs, nowMs, sleep, pollMs, interruptAfterFirstToken });
	ctx.timings.push({
		label,
		ackMs: outcome.post.ackMs,
		firstTokenMs: outcome.firstTokenMs,
		durationMs: outcome.durationMs,
		postStatus: outcome.post.status,
		streamDone: outcome.stream?.sawDone === true,
	});
	if (!outcome.post.ok) {
		ctx.errors.push({
			stage: label,
			kind: "input_rejected",
			status: outcome.post.status,
			message: outcome.post.error ?? "输入被拒绝",
		});
	}
	if (outcome.stream && !outcome.stream.ok) {
		ctx.errors.push({
			stage: label,
			kind: "stream_failed",
			status: outcome.stream.status ?? null,
			message: outcome.stream.error ?? "SSE 连接失败",
		});
	} else if (outcome.stream?.errors?.length) {
		for (const message of outcome.stream.errors) ctx.errors.push({ stage: label, kind: "stream_error", message });
	}
	if (outcome.abort) {
		ctx.interrupts.push({
			stage: label,
			abort: outcome.abort,
			recordSnapshot: outcome.record,
			input,
		});
	}
	if (outcome.record) {
		updateCurrentRecord(ctx, outcome.record);
		const afterCount = outcome.record.messages.length;
		pushStage(ctx, label, beforeCount, afterCount);
	} else if (outcome.post.ok) {
		// 流结束但最终记录没读到：不伪造证据，后面检查会失败。
		ctx.errors.push({ stage: label, kind: "record_refetch_failed", message: "无法读取最终会话记录" });
	}
	return outcome;
}

async function performDismiss(ctx, client, chatId, label, pending, options) {
	const beforeCount = Array.isArray(ctx.currentRecord?.messages) ? ctx.currentRecord.messages.length : 0;
	const result = await client.requestJson(`/api/chats/${encodeURIComponent(chatId)}/dismiss`, {
		method: "POST",
		body: { input: { type: "dismiss", toolCallId: pending.toolCallId, answer: dismissedAnswerFor(pending) } },
		timeoutMs: options.timeoutMs,
	});
	const record = await client.getRecord(chatId, { timeoutMs: options.timeoutMs }).catch(() => null);
	const body = record?.ok ? record.body : null;
	if (!result.ok) {
		ctx.errors.push({ stage: label, kind: "dismiss_rejected", status: result.status, message: httpFailureDetail(result) });
		// 回退：把跳过变成一次明确答题，保证后续用户输入能推进。
		if (body && findPendingQuestion(body.messages)?.toolCallId === pending.toolCallId) {
			await performInput(
				ctx,
				client,
				chatId,
				`${label}-fallback-answer`,
				{ type: "answer", toolCallId: pending.toolCallId, answer: buildQuestionAnswer(pending, "dontKnow", "我先跳过这个问题。") },
				options,
			);
			return;
		}
	}
	if (body) {
		updateCurrentRecord(ctx, body);
		pushStage(ctx, label, beforeCount, body.messages.length);
	}
}

async function waitForTeacherPlan(ctx, client, chatId, options) {
	const { timeoutMs, nowMs, sleep, pollMs } = options;
	const started = nowMs();
	const deadline = started + Math.max(timeoutMs * 2, 30_000);
	const beforeCount = Array.isArray(ctx.currentRecord?.messages) ? ctx.currentRecord.messages.length : 0;
	let errorPolls = 0;
	while (nowMs() < deadline) {
		const record = await client.getRecord(chatId, { timeoutMs });
		if (!record.ok || !record.body) {
			ctx.errors.push({ kind: "record_refetch_failed", message: record.ok ? "记录为空" : httpFailureDetail(record) });
			await sleep(pollMs);
			continue;
		}
		const body = record.body;
		updateCurrentRecord(ctx, body);
		if (body.turnInFlight === true) {
			const attachStart = nowMs();
			const stream = await attachAndConsumeStream(client, chatId, { originTime: attachStart, timeoutMs, nowMs });
			ctx.timings.push({
				label: "teacher-plan",
				ackMs: null,
				firstTokenMs: stream.firstTokenMs,
				durationMs: stream.durationMs,
				postStatus: null,
				streamDone: stream.sawDone === true,
			});
			if (!stream.ok) ctx.errors.push({ stage: "teacher-plan", kind: "stream_failed", status: stream.status ?? null, message: stream.error ?? "SSE 连接失败" });
			continue;
		}
		const plan = teacherPlanState(body.messages);
		if (isProbeConcluded(body.messages) && plan.handoff && plan.response) {
			pushStage(ctx, "teacher-handoff", beforeCount, body.messages.length);
			ctx.teacherReached = true;
			ctx.teacherPlanPresented = plan.planInit;
			return record.body;
		}
		if (typeof body.turnError === "string" && body.turnError) {
			if (ctx.errors.length < 16) ctx.errors.push({ stage: "teacher-handoff", kind: "turn_error", message: redactSecrets(body.turnError) });
			// 已结算且连续两次仍只有错误、没有教师响应：不再无意义长等。
			errorPolls++;
			if (errorPolls >= 2 && !body.turnInFlight) break;
			await sleep(pollMs);
			continue;
		}
		errorPolls = 0;
		await sleep(pollMs);
	}
	ctx.errors.push({ stage: "teacher-handoff", kind: "teacher_wait_timeout", message: "等待探查结束/教师计划超时" });
	return ctx.currentRecord;
}

function probeAnswerMode(scenario, tool) {
	const rule = scenario.probe?.answerMode;
	if (rule && typeof rule === "object") {
		if (typeof rule[tool] === "string") return rule[tool];
		if (typeof rule.default === "string") return rule.default;
	}
	return typeof rule === "string" ? rule : "prepared";
}

async function reachTeacherPhase(ctx, client, chatId, scenario, options) {
	const maxQuestions = Number.isInteger(scenario.probe?.maxQuestions) ? scenario.probe.maxQuestions : 8;
	const maxNudges = Number.isInteger(scenario.probe?.maxNudges) ? scenario.probe.maxNudges : 2;
	let questions = 0;
	let nudges = 0;
	for (let guard = 0; guard < maxQuestions + maxNudges + 4; guard++) {
		const messages = Array.isArray(ctx.currentRecord?.messages) ? ctx.currentRecord.messages : [];
		if (isProbeConcluded(messages)) {
			ctx.probeConcluded = true;
			await waitForTeacherPlan(ctx, client, chatId, options);
			return ctx.teacherReached;
		}
		const pending = findPendingQuestion(messages);
		if (pending) {
			if (questions >= maxQuestions) break;
			questions++;
			if (pending.status === "malformed") {
				await performInput(
					ctx,
					client,
					chatId,
					`probe-retry-${questions}`,
					{ type: "retry-question", messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId },
					options,
				);
				continue;
			}
			const mode = probeAnswerMode(scenario, pending.tool);
			const thinking = scenario.probe?.thinking ?? "";
			if (mode === "dismiss") {
				await performDismiss(ctx, client, chatId, `probe-dismiss-${questions}`, pending, options);
			} else {
				const answer = buildQuestionAnswer(pending, mode, thinking);
				const outcome = await performInput(
					ctx,
					client,
					chatId,
					`probe-answer-${questions}`,
					{ type: "answer", toolCallId: pending.toolCallId, answer },
					options,
				);
				if (!outcome.post.ok) {
					// 产品认为该题不可作答（malformed）时走官方 retry-question 恢复，不假装已回答。
					const fallbackPending = ctx.currentRecord ? findPendingQuestion(ctx.currentRecord.messages) : null;
					if (fallbackPending?.toolCallId === pending.toolCallId) {
						await performInput(
							ctx,
							client,
							chatId,
							`probe-retry-${questions}`,
							{ type: "retry-question", messageId: fallbackPending.messageId, contentIndex: fallbackPending.contentIndex, toolCallId: fallbackPending.toolCallId },
							options,
						);
					}
				}
			}
			continue;
		}
		if (nudges < maxNudges && typeof scenario.probe?.nudge === "string" && scenario.probe.nudge) {
			nudges++;
			await performInput(ctx, client, chatId, `probe-nudge-${nudges}`, { type: "text", text: scenario.probe.nudge }, options);
			continue;
		}
		break;
	}
	// 兜底再看一次记录，可能探查刚结束并已开始教师交接。
	if (ctx.currentRecord && isProbeConcluded(ctx.currentRecord.messages)) {
		ctx.probeConcluded = true;
		await waitForTeacherPlan(ctx, client, chatId, options);
	}
	return ctx.teacherReached;
}

async function clearPendingBeforeTurn(ctx, client, chatId, label, pendingMode, options) {
	for (let attempt = 0; attempt < 3; attempt++) {
		const pending = findPendingQuestion(ctx.currentRecord?.messages);
		if (!pending) return;
		if (pending.status === "malformed") {
			await performInput(
				ctx,
				client,
				chatId,
				`${label}-recover-${attempt + 1}`,
				{ type: "retry-question", messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId },
				options,
			);
			continue;
		}
		ctx.pendingQuestionModes.push({ label, mode: pendingMode, tool: pending.tool });
		if (pendingMode === "dismiss") {
			await performDismiss(ctx, client, chatId, `${label}-pending-dismiss-${attempt + 1}`, pending, options);
		} else {
			const thinking = pendingMode === "correct" ? "我按已有理解推一下。" : pendingMode === "wrong" ? "我凭直觉猜一个。" : "我还没想明白。";
			await performInput(
				ctx,
				client,
				chatId,
				`${label}-pending-${pendingMode}-${attempt + 1}`,
				{ type: "answer", toolCallId: pending.toolCallId, answer: buildQuestionAnswer(pending, pendingMode, thinking) },
				options,
			);
		}
	}
}

// ─── 直接模式（teach / interrupt） ──────────────────────────────────────────

function learnerVisibleText(message) {
	if (!message || typeof message !== "object") return "";
	const content = message.content;
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	let text = "";
	const append = (part) => {
		if (!part) return;
		text = text ? `${text}\n${part}` : part;
	};
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		if (block.type === "text" && typeof block.text === "string") append(block.text);
		else if (block.type === "toolCall" && block.name === "send_to_user") {
			const args = parseMaybeJson(block.arguments);
			if (args && typeof args === "object" && typeof args.message === "string") append(args.message);
		}
	}
	return text;
}

async function runDirectScenario(ctx, client, chatId, scenarioDoc, scenario, options) {
	const configuredTurns = Array.isArray(scenario.turns) ? scenario.turns : [];
	const turns = configuredTurns.length > 0 ? configuredTurns : [{ text: scenario.bootstrap?.text ?? "" }];
	const background = typeof scenario.direct?.background === "string" ? scenario.direct.background.trim() : "";
	ctx.direct = {
		enabled: true,
		expectedTurns: turns.length,
		sentTurns: 0,
		acceptedTurns: 0,
		labels: [],
		backgroundUsed: Boolean(background),
		allowDiagnostics: scenario.direct?.allowDiagnostics === true,
		stoppedReason: null,
	};
	for (let index = 0; index < turns.length; index++) {
		if (findPendingQuestion(ctx.currentRecord?.messages)) {
			// 直接模式不替学习者答题或跳过诊断；出现未答问题时立即停住并如实报告。
			ctx.direct.stoppedReason = "pending_diagnostic";
			break;
		}
		const turn = turns[index];
		const label = `scenario-${index + 1}`;
		const turnText = typeof turn?.text === "string" ? turn.text : "";
		const text = index === 0 && background ? `${background}\n\n${turnText}` : turnText;
		const images = resolveTurnImages(scenarioDoc, turn);
		if (images) ctx.imageTurnLabels.push(label);
		ctx.direct.labels.push(label);
		ctx.direct.sentTurns++;
		const outcome = await performInput(
			ctx,
			client,
			chatId,
			label,
			{ type: "text", text, ...(images ? { images } : {}) },
			{ ...options, interruptAfterFirstToken: turn?.interruptAfterFirstToken === true },
		);
		if (outcome.post.ok) ctx.direct.acceptedTurns++;
		else {
			ctx.direct.stoppedReason = "input_rejected";
			break;
		}
	}
}

function analyzeExpectedExplorer(ctx, record, labels, expected) {
	if (!expected) return null;
	const expectedInitial = expected.initial !== undefined ? expected.initial : undefined;
	const expectedLabel = expectedInitial !== undefined
		? `preset=${expected.preset}, initial=${expectedInitial}`
		: `preset=${expected.preset}`;
	const observed = [];
	let matched = null;
	for (const label of labels) {
		const messages = messagesInStage(record, stageRangeFor(ctx, label));
		// 只认本轮用户输入之后的消息，忽略会话里可能存在的无关历史。
		let lastUserIndex = -1;
		for (let index = 0; index < messages.length; index++) {
			if (messages[index]?.role === "user") lastUserIndex = index;
		}
		if (lastUserIndex < 0) continue;
		const calls = new Map();
		for (let index = lastUserIndex + 1; index < messages.length; index++) {
			const message = messages[index];
			if (message?.role === "assistant") {
				if (message.stopReason === "error" || message.stopReason === "aborted") continue;
				for (const block of Array.isArray(message.content) ? message.content : []) {
					if (block?.type === "toolCall" && block.name === "study_ui" && typeof block.id === "string") {
						calls.set(block.id, index);
					}
				}
				continue;
			}
			if (message?.role !== "toolResult" || message.toolName !== "study_ui") continue;
			const callIndex = typeof message.toolCallId === "string" ? calls.get(message.toolCallId) : undefined;
			if (callIndex === undefined || callIndex >= index) continue;
			if (message.isError === true || message.details?.ok === false) continue;
			const blocks = Array.isArray(message.details?.blocks) ? message.details.blocks : [];
			for (const block of blocks) {
				if (block?.type !== "explorer") continue;
				observed.push({ preset: block.preset, ...(block.initial !== undefined ? { initial: block.initial } : {}) });
				if (block.preset !== expected.preset) continue;
				if (expectedInitial !== undefined && block.initial !== expectedInitial) continue;
				matched = {
					stage: label,
					preset: block.preset,
					...(block.initial !== undefined ? { initial: block.initial } : {}),
				};
			}
		}
		if (matched) break;
	}
	const ok = matched !== null;
	let detail;
	if (ok) {
		detail = expectedInitial !== undefined
			? `本轮成功的 study_ui 结果包含 explorer preset=${expected.preset}、initial=${expectedInitial}`
			: `本轮成功的 study_ui 结果包含 explorer preset=${expected.preset}`;
	} else {
		const seen = observed.length > 0
			? `；观察到成功结果中的 explorer：${observed.map((item) => `${item.preset ?? "未知"}${item.initial !== undefined ? `(initial=${item.initial})` : ""}`).join(", ")}`
			: "；本轮未观察到成功的 study_ui explorer 结果";
		detail = `未匹配期望 explorer（${expectedLabel}）${seen}`;
	}
	return {
		ok,
		expected: { preset: expected.preset, ...(expectedInitial !== undefined ? { initial: expectedInitial } : {}) },
		matched,
		detail,
	};
}

function analyzeDirectRun(ctx, expectedExplorer) {
	const d = ctx.direct ?? {};
	const record = ctx.currentRecord ?? { messages: [] };
	const allMessages = Array.isArray(record.messages) ? record.messages : [];
	const resultIds = new Set();
	for (const message of allMessages) {
		if (message?.role === "toolResult" && typeof message.toolCallId === "string") resultIds.add(message.toolCallId);
	}
	const labels = Array.isArray(d.labels) ? d.labels : [];
	const stageDetails = [];
	const diagnostics = [];
	let firstVisibleFeedback = null;
	let persistedTurns = 0;
	for (const label of labels) {
		const messages = messagesInStage(record, stageRangeFor(ctx, label));
		const hasUser = messages.some((message) => message?.role === "user");
		if (hasUser) persistedTurns++;
		let visibleText = "";
		for (const message of messages) {
			if (message?.role !== "assistant" || message.stopReason === "error") continue;
			const text = learnerVisibleText(message).trim();
			if (text) {
				visibleText = visibleText ? `${visibleText}\n${text}` : text;
				if (!firstVisibleFeedback) {
					firstVisibleFeedback = {
						stage: label,
						text: redactSecrets(text),
						stopReason: typeof message.stopReason === "string" ? message.stopReason : null,
					};
				}
			}
			if (!Array.isArray(message.content)) continue;
			for (const block of message.content) {
				if (block?.type !== "toolCall" || !QUESTION_TOOLS.has(block.name)) continue;
				diagnostics.push({
					stage: label,
					tool: block.name,
					status: resultIds.has(block.id) ? "answered" : "pending",
				});
			}
		}
		stageDetails.push({ stage: label, hasUser, visibleText: redactSecrets(visibleText), hasVisibleText: visibleText.length > 0 });
	}
	const expectedTurns = Number.isInteger(d.expectedTurns) ? d.expectedTurns : 0;
	const sentTurns = Number.isInteger(d.sentTurns) ? d.sentTurns : 0;
	const acceptedTurns = Number.isInteger(d.acceptedTurns) ? d.acceptedTurns : 0;
	const visibleTextTurns = stageDetails.filter((stage) => stage.hasVisibleText).length;
	return {
		expectedTurns,
		sentTurns,
		acceptedTurns,
		persistedTurns,
		visibleTextTurns,
		visibleTextOk: expectedTurns > 0 && labels.length === expectedTurns && visibleTextTurns === expectedTurns,
		firstVisibleFeedback,
		diagnostics,
		diagnosticsRequested: d.allowDiagnostics === true,
		diagnosticsOk: d.allowDiagnostics === true || diagnostics.length === 0,
		interactionTurnsOk: expectedTurns > 0 && sentTurns === expectedTurns && acceptedTurns === expectedTurns && persistedTurns === expectedTurns,
		expectedExplorer: analyzeExpectedExplorer(ctx, record, labels, expectedExplorer),
		stoppedReason: d.stoppedReason ?? null,
		backgroundUsed: d.backgroundUsed === true,
	};
}

// ─── 场景预置记忆：写入前安全确认与只清理本次新增条目 ─────────────────────────

function memoryPreconditionError(reason, detail = {}) {
	const error = new Error(reason);
	error.code = "memory_precondition_failed";
	error.memoryPrecondition = { ok: false, ...detail, reason };
	return error;
}

function memoryProfileHasData(profile) {
	if (!profile || typeof profile !== "object" || Array.isArray(profile)) return false;
	return Object.values(profile).some((value) => (typeof value === "string" ? value.trim().length > 0 : value !== undefined && value !== null));
}

function memoryTitleKey(value) {
	return String(value ?? "")
		.normalize("NFKC")
		.trim()
		.replace(/\s+/g, " ")
		.toLowerCase()
		.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
}

function memoryConceptKey(value) {
	return String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function memoryIdentityConflict(existing, incoming) {
	const existingConcept = typeof existing?.conceptId === "string" && existing.conceptId.trim() ? memoryConceptKey(existing.conceptId) : null;
	const incomingConcept = typeof incoming?.conceptId === "string" && incoming.conceptId.trim() ? memoryConceptKey(incoming.conceptId) : null;
	if (existingConcept && incomingConcept) return existingConcept === incomingConcept;
	const existingTitle = memoryTitleKey(existing?.title);
	const incomingTitle = memoryTitleKey(incoming?.title);
	return Boolean(existingTitle && existingTitle === incomingTitle);
}

async function prepareMemorySeed(client, scenario, { timeoutMs, testInstance = false }) {
	const entries = Array.isArray(scenario.setup?.memory) ? scenario.setup.memory : [];
	if (entries.length === 0) {
		return { ok: true, mode: "none", entries, existingIds: new Set(), existingCount: 0 };
	}
	let result;
	try {
		result = await client.requestJson("/api/huoran/memory", { timeoutMs });
	} catch (err) {
		return {
			ok: false,
			mode: "unknown",
			entries,
			existingIds: new Set(),
			existingCount: null,
			reason: `无法读取现有学习记忆（${redactSecrets(err instanceof Error ? err.message : String(err))}），拒绝写入`,
		};
	}
	if (!result.ok) {
		return {
			ok: false,
			mode: "unknown",
			entries,
			existingIds: new Set(),
			existingCount: null,
			reason: `无法读取现有学习记忆（${httpFailureDetail(result)}），拒绝写入`,
		};
	}
	const memory = result.body?.memory;
	if (!memory || typeof memory !== "object" || !Array.isArray(memory.entries)) {
		return {
			ok: false,
			mode: "unknown",
			entries,
			existingIds: new Set(),
			existingCount: null,
			reason: "现有学习记忆响应缺少 memory.entries，无法确认空白实例，拒绝写入",
		};
	}
	const existingEntries = memory.entries;
	const existingIds = new Set(existingEntries.map((entry) => entry?.id).filter((id) => typeof id === "string" && id));
	const hasProfile = memoryProfileHasData(memory.profile);
	const blank = existingEntries.length === 0 && !hasProfile;
	if (blank) {
		return { ok: true, mode: "blank", entries, existingIds, existingCount: 0 };
	}
	if (!testInstance) {
		return {
			ok: false,
			mode: "blocked",
			entries,
			existingIds,
			existingCount: existingEntries.length,
			reason: `目标实例已有 ${existingEntries.length} 条学习记忆${hasProfile ? "或画像" : ""}，不能确认是空白/独立临时测试实例，拒绝写入场景预置记忆`,
		};
	}
	for (const incoming of entries) {
		if (existingEntries.some((existing) => memoryIdentityConflict(existing, incoming))) {
			return {
				ok: false,
				mode: "conflict",
				entries,
				existingIds,
				existingCount: existingEntries.length,
				reason: `场景预置记忆与已有条目冲突（${incoming?.conceptId ?? incoming?.title ?? "未知条目"}），拒绝覆盖已有个人数据`,
			};
		}
	}
	return { ok: true, mode: "test-instance", entries, existingIds, existingCount: existingEntries.length };
}

async function seedMemory(ctx, client, scenario, options, prepared) {
	if (!prepared?.ok) throw memoryPreconditionError(prepared?.reason ?? "未确认记忆写入安全，拒绝写入", { mode: prepared?.mode ?? "unknown" });
	const entries = prepared.entries;
	for (const entry of entries) {
		const result = await client.requestJson("/api/huoran/memory", { method: "POST", body: { ...entry, createOnly: true }, timeoutMs: options.timeoutMs });
		if (!result.ok) throw new Error(`seeding memory failed: ${httpFailureDetail(result)}`);
		const id = result.body?.entry?.id;
		if (typeof id !== "string" || !id) throw new Error("seeding memory failed: 响应缺少新条目 id");
		if (prepared.existingIds?.has(id) || ctx.seededMemoryIds.includes(id)) {
			throw memoryPreconditionError("写入场景预置记忆返回了已有条目 id，停止写入并避免覆盖/误删旧条目", {
				mode: "conflict",
				existingCount: prepared.existingCount,
			});
		}
		ctx.seededMemoryIds.push(id);
		const version = result.body.entry.updatedAt;
		if (typeof version === "string" && version) ctx.seededMemoryVersions.set(id, version);
	}
	return entries.length;
}

async function cleanupMemory(ctx, client, options) {
	if (ctx.seededMemoryIds.length === 0) return;
	let ok = true;
	const failures = [];
	for (const id of ctx.seededMemoryIds) {
		try {
			const params = new URLSearchParams({ id });
			const version = ctx.seededMemoryVersions.get(id);
			if (version) params.set("updatedAt", version);
			const result = await client.requestJson("/api/huoran/memory?" + params, {
				method: "DELETE",
				timeoutMs: Math.min(options.timeoutMs, 30_000),
			});
			if (!result.ok) {
				ok = false;
				failures.push(httpFailureDetail(result));
			}
		} catch (err) {
			ok = false;
			failures.push(err instanceof Error ? err.message : String(err));
		}
	}
	ctx.memoryCleanup = { ok, removed: ok ? ctx.seededMemoryIds.length : null, ...(failures.length ? { error: failures.join("; ") } : {}) };
	if (!ok) ctx.errors.push({ kind: "memory_cleanup_failed", message: failures.join("; ") });
}

function parseAltModel(raw) {
	if (typeof raw !== "string" || !raw.trim()) return null;
	const trimmed = raw.trim();
	const match = trimmed.match(/^([^:/\s]+)[/:](.+)$/);
	if (!match) throw new EvalConfigError("--alt-model must be provider/id or provider:id");
	return { provider: match[1], id: match[2], label: `${match[1]}:${match[2]}` };
}

function resolveScenarioImages(doc, spec) {
	if (!spec) return undefined;
	if (Array.isArray(spec.images)) return resolveImageFixtures(doc, spec.images);
	if (Array.isArray(spec.steps)) {
		const images = spec.steps.flatMap((step) => (Array.isArray(step.images) ? step.images : []));
		return resolveImageFixtures(doc, images);
	}
	return undefined;
}

function resolveTurnImages(doc, turn) {
	return Array.isArray(turn?.images) ? resolveImageFixtures(doc, turn.images) : undefined;
}

function assistantModelsInStage(record, stage) {
	const models = [];
	for (const message of messagesInStage(record, stage)) {
		if (message?.role === "assistant" && typeof message.provider === "string" && typeof message.model === "string") {
			const model = `${message.provider}:${message.model}`;
			if (!models.includes(model)) models.push(model);
		}
	}
	return models;
}

function stageHasAssistantOutput(record, stage) {
	for (const message of messagesInStage(record, stage)) {
		if (message?.role !== "assistant") continue;
		if (message.stopReason === "error" || message.stopReason === "aborted") continue;
		if (Array.isArray(message.content) && message.content.length > 0) return true;
		if (typeof message.content === "string" && message.content.trim()) return true;
	}
	return false;
}

// ─── 报告与 rubric ──────────────────────────────────────────────────────────

function buildRubric(doc, scenario) {
	const dimensions = scenario.rubric.dimensions.map((id) => ({ id, ...(doc.rubric.dimensions[id] ?? {}) }));
	return {
		scale: doc.rubric.scale,
		scoring: doc.rubric.scoring,
		dimensions,
		manualChecks: scenario.rubric.manualChecks,
	};
}

function buildOfflineReport(doc, scenario, generatedAt) {
	return {
		schemaVersion: 1,
		kind: "eval-teaching-report",
		generatedAt,
		scenario: {
			id: scenario.id,
			title: scenario.title,
			execution: scenario.execution,
			mode: scenario.mode,
			description: scenario.description,
			goal: scenario.goal,
		},
		target: null,
		status: "offline",
		checks: [],
		metrics: null,
		evidence: null,
		offline: {
			whyOffline: scenario.whyOffline,
			acceptance: scenario.acceptance,
			offlineTests: scenario.offlineTests ?? [],
		},
		rubric: buildRubric(doc, scenario),
	};
}

function buildChecks(ctx, scenario, reportContext, extras = {}) {
	const checks = [];
	const record = ctx.currentRecord ?? { messages: [], turns: [], pricing: null };
	const metrics = reportContext.metrics;
	const streams = ctx.timings.filter((turn) => turn.postStatus !== null);
	const accepted = streams.filter((turn) => typeof turn.postStatus === "number" && turn.postStatus >= 200 && turn.postStatus < 300).length;
	checks.push({
		id: "chat_created",
		ok: reportContext.chatId !== null,
		detail: reportContext.chatId === null ? "未能创建会话" : "会话已创建",
	});
	if (ctx.memoryPrecondition) {
		checks.push({
			id: "memory_precondition",
			ok: ctx.memoryPrecondition.ok === true,
			detail:
				ctx.memoryPrecondition.ok === true
					? `已确认预置记忆写入安全（${ctx.memoryPrecondition.mode}）`
					: ctx.memoryPrecondition.reason ?? "未确认目标实例安全，拒绝写入预置记忆",
		});
	}
	if (ctx.seededMemoryEntries > 0) {
		checks.push({
			id: "memory_seeded",
			ok: ctx.seededMemoryIds.length === ctx.seededMemoryEntries,
			detail: `写入 ${ctx.seededMemoryIds.length}/${ctx.seededMemoryEntries} 条测试学习记忆`,
		});
	}
	checks.push({
		id: "inputs_accepted",
		ok: streams.length > 0 && accepted === streams.length,
		detail: `${accepted}/${streams.length} 次输入被产品接受`,
	});
	checks.push({
		id: "streams_terminal_done",
		ok: streams.length > 0 && streams.every((turn) => turn.streamDone === true),
		detail: `${streams.filter((turn) => turn.streamDone === true).length}/${streams.length} 条 SSE 流收到 [DONE]`,
	});
	checks.push({
		id: "turns_settled",
		ok: Boolean(ctx.currentRecord) && record.turnInFlight !== true,
		detail: !ctx.currentRecord ? "未读取到最终会话记录" : record.turnInFlight === true ? "最终记录仍显示 turnInFlight=true" : "最终记录已结算",
	});
	const streamErrors = ctx.errors.filter((error) => error.kind === "stream_error");
	checks.push({
		id: "stream_events_without_error",
		ok: streamErrors.length === 0,
		detail: streamErrors.length === 0 ? "SSE 事件中未出现错误事件" : `SSE 中出现 ${streamErrors.length} 个错误事件`,
	});
	const failedAssistant = (Array.isArray(record.messages) ? record.messages : []).some(
		(message) => message?.role === "assistant" && message.stopReason === "error",
	);
	checks.push({
		id: "model_responses_healthy",
		ok: !failedAssistant && typeof record.turnError !== "string",
		detail: failedAssistant
			? "记录中存在 stopReason=error 的助手消息"
			: typeof record.turnError === "string"
				? `最终记录保留会话错误：${redactSecrets(record.turnError).slice(0, 200)}`
				: "未发现失败的助手响应或会话级错误",
	});
	checks.push({
		id: "model_recorded",
		ok: metrics.models.observed.length > 0,
		detail: metrics.models.observed.length ? `观察到模型：${metrics.models.observed.join(", ")}` : "记录中未观察到助手模型",
	});
	checks.push({
		id: "usage_recorded",
		ok: metrics.usage.steps > 0,
		detail: metrics.usage.steps > 0 ? `记录了 ${metrics.usage.steps} 个计费/调用步` : "未找到持久化用量记录",
	});
	if (scenario.execution === "online" && (scenario.mode === "teach" || scenario.mode === "interrupt") && !ctx.direct?.enabled) {
		checks.push({
			id: "probe_concluded",
			ok: ctx.probeConcluded,
			detail: ctx.probeConcluded ? "probe_done 已成功写入记录" : "探查阶段未成功结束",
		});
		checks.push({
			id: "teacher_reached",
			ok: ctx.teacherReached,
			detail: ctx.teacherReached ? "已收到 probe-handoff 后的教师响应" : "未进入教师响应阶段",
		});
		if (ctx.teacherReached) {
			checks.push({
				id: "teacher_plan_presented",
				ok: ctx.teacherPlanPresented,
				detail: ctx.teacherPlanPresented ? "probe-handoff 后出现成功的 plan_init" : "教师响应中未找到成功的 plan_init",
			});
		}
	}
	const directAnalysis = extras.directAnalysis ?? null;
	if (directAnalysis) {
		checks.push({
			id: "direct_visible_text",
			ok: directAnalysis.visibleTextOk,
			detail: `${directAnalysis.visibleTextTurns}/${directAnalysis.expectedTurns} 轮有学生可见有效文本`,
		});
		checks.push({
			id: "direct_first_visible_feedback",
			ok: Boolean(directAnalysis.firstVisibleFeedback),
			detail: directAnalysis.firstVisibleFeedback
				? `首个可见反馈来自 ${directAnalysis.firstVisibleFeedback.stage}`
				: "未观察到学生可见的首个反馈",
		});
		checks.push({
			id: "direct_extra_diagnostics",
			ok: directAnalysis.diagnosticsOk,
			detail:
				directAnalysis.diagnostics.length === 0
					? "未出现额外诊断提问"
					: directAnalysis.diagnosticsRequested
						? `场景允许诊断，观察到 ${directAnalysis.diagnostics.length} 个诊断提问`
						: `未经要求出现 ${directAnalysis.diagnostics.length} 个额外诊断提问：${directAnalysis.diagnostics.map((item) => item.tool).join(", ")}`,
		});
		checks.push({
			id: "direct_interaction_turns",
			ok: directAnalysis.interactionTurnsOk,
			detail: `预期 ${directAnalysis.expectedTurns} 轮，已发送 ${directAnalysis.sentTurns} 轮，已接受 ${directAnalysis.acceptedTurns} 轮，已落盘 ${directAnalysis.persistedTurns} 轮`,
		});
		if (directAnalysis.expectedExplorer) {
			checks.push({
				id: "direct_expected_explorer",
				ok: directAnalysis.expectedExplorer.ok,
				detail: directAnalysis.expectedExplorer.detail,
			});
		}
	}
	const imageTurns = ctx.imageTurnLabels;
	if (imageTurns.length > 0) {
		const withImage = imageTurns.filter((label) => hasImageInMessages(messagesInStage(record, stageRangeFor(ctx, label))));
		checks.push({
			id: "images_submitted",
			ok: withImage.length === imageTurns.length,
			detail: `${withImage.length}/${imageTurns.length} 个含图片输入已持久化图片块`,
		});
	}
	if (scenario.mode === "switch-model") {
		checks.push({
			id: "alt_model_provided",
			ok: Boolean(reportContext.altModel),
			detail: reportContext.altModel ? `目标模型 ${reportContext.altModel.label}` : "换模型场景需要 --alt-model <provider/id>",
		});
		if (reportContext.altModel) {
			checks.push({
				id: "alt_model_settings_updated",
				ok: ctx.altModelUpdate?.ok === true,
				detail: ctx.altModelUpdate?.ok ? "PUT /api/chats/:id/settings 已接受新模型" : ctx.altModelUpdate?.error ?? "尚未写入新模型",
			});
			checks.push({
				id: "model_switched_in_session",
				ok: reportContext.switched?.ok === true,
				detail: reportContext.switched?.detail ?? "未验证到会话内模型切换",
			});
			checks.push({
				id: "context_preserved_across_models",
				ok: reportContext.contextPreserved === true,
				detail: reportContext.contextPreserved ? "两轮用户输入均保留在同一会话记录" : "切换前后的用户输入未同时保留",
			});
		}
	}
	if (scenario.mode === "interrupt") {
		const interrupt = ctx.interrupts[0];
		checks.push({
			id: "interrupt_abort_accepted",
			ok: interrupt?.abort?.status === 200,
			detail: interrupt ? `中止接口返回 HTTP ${interrupt.abort?.status ?? "无"}` : "未发出中止请求",
		});
		checks.push({
			id: "interrupt_partial_persisted",
			ok: reportContext.interruptedStopReason === "aborted",
			detail:
				reportContext.interruptedStopReason === "aborted"
					? "中断快照 stopReason=aborted"
					: reportContext.interruptedStopReason === "error"
						? "中断快照为模型失败 stopReason=error，不是正常中断"
						: "中断后记录中没有中止的助手消息",
		});
		checks.push({
			id: "interrupt_turn_settled",
			ok: interrupt?.recordSnapshot?.turnInFlight !== true,
			detail: interrupt?.recordSnapshot ? "中断后记录未卡在进行中" : "无中断快照",
		});
		checks.push({
			id: "resume_after_interrupt",
			ok: reportContext.resumed === true,
			detail: reportContext.resumed ? "后续续讲轮次已产生助手输出" : "中断后未观察到续讲输出",
		});
	}
	if (ctx.seededMemoryEntries > 0) {
		checks.push({
			id: "memory_cleanup",
			ok: ctx.memoryCleanup?.ok === true,
			detail: ctx.memoryCleanup?.ok
				? `已删除 ${ctx.memoryCleanup.removed} 条测试记忆`
				: ctx.memoryCleanup?.error ?? (ctx.memoryPrecondition?.ok === false ? "未写入场景预置记忆，未执行清理" : "未完成记忆清理"),
		});
	}
	if (ctx.fatalError) {
		checks.push({ id: "run_completed", ok: false, detail: ctx.fatalError });
	}
	return checks;
}

function reportStatus(checks) {
	return checks.some((check) => check.ok === false) ? "attention" : "ok";
}

// ─── 运行单个场景（可注入 fetchImpl/时钟用于纯数据测试） ───────────────────

export async function runScenario({
	doc,
	scenario,
	baseUrl = null,
	altModel = null,
	direct = false,
	testInstance = false,
	fetchImpl,
	timeoutMs = DEFAULT_TIMEOUT_MS,
	nowMs = () => performance.now(),
	nowIso = () => new Date().toISOString(),
	sleep = sleepDefault,
	pollMs = POLL_MS,
} = {}) {
	const scenarioDoc = doc ?? loadScenarioDocument();
	const selected = scenario ?? findScenario(scenarioDoc, "zero-foundation");
	const generatedAt = nowIso();
	const resolvedAlt = parseAltModel(altModel);
	if (selected.execution === "offline") {
		return buildOfflineReport(scenarioDoc, selected, generatedAt);
	}
	const ctx = createRunState();
	const directActive = direct === true && (selected.mode === "teach" || selected.mode === "interrupt");
	ctx.seededMemoryEntries = Array.isArray(selected.setup?.memory) ? selected.setup.memory.length : 0;
	let client = null;
	let chatId = null;
	let reportContext = { chatId: null, metrics: null, altModel: resolvedAlt };
	try {
		if (selected.mode === "switch-model" && !resolvedAlt) {
			// 没有目标模型时不做任何网络访问，明确报告缺参数。
			const metrics = summarizeRecordMetrics({ messages: [], turns: [], pricing: null });
			reportContext.metrics = {
				...metrics,
				firstToken: firstTokenSummary([]),
				timings: [],
			};
			const checks = [
				{ id: "chat_created", ok: false, detail: "缺少 --alt-model，未启动换模型场景" },
				{ id: "alt_model_provided", ok: false, detail: "换模型场景需要 --alt-model <provider/id>" },
			];
			return {
				schemaVersion: 1,
				kind: "eval-teaching-report",
				generatedAt,
				scenario: {
					id: selected.id,
					title: selected.title,
					execution: selected.execution,
					mode: selected.mode,
					description: selected.description,
					goal: selected.goal,
				},
				target: { baseUrl: baseUrl ? validateBaseUrl(baseUrl) : null },
				status: "attention",
				checks,
				metrics: reportContext.metrics,
				evidence: { transcript: [], actions: [], errors: [{ kind: "missing_alt_model", message: "换模型场景需要 --alt-model <provider/id>" }], stages: [] },
				rubric: buildRubric(scenarioDoc, selected),
			};
		}
		client = createProductClient({ baseUrl, fetchImpl, timeoutMs });
		const options = { timeoutMs, nowMs, sleep, pollMs };
		// 只在显式 loopback 客户端上读/写；不读取任何密钥或环境变量。
		let memoryPlan = null;
		if (ctx.seededMemoryEntries > 0) {
			memoryPlan = await prepareMemorySeed(client, selected, { timeoutMs, testInstance: testInstance === true });
			if (!memoryPlan.ok) {
				ctx.memoryPrecondition = {
					ok: false,
					mode: memoryPlan.mode,
					existingCount: memoryPlan.existingCount,
					reason: memoryPlan.reason,
				};
				throw memoryPreconditionError(memoryPlan.reason, ctx.memoryPrecondition);
			}
			ctx.memoryPrecondition = { ok: true, mode: memoryPlan.mode, existingCount: memoryPlan.existingCount };
		}
		const created = await client.requestJson("/api/chats", {
			method: "POST", body: { title: `评测：${selected.title}`, ...(directActive && { direct: true }) }, timeoutMs,
		});
		if (!created.ok || typeof created.body?.id !== "string") throw new Error(`创建会话失败：${httpFailureDetail(created)}`);
		chatId = created.body.id;
		reportContext.chatId = chatId;
		if (memoryPlan) await seedMemory(ctx, client, selected, options, memoryPlan);

		if (selected.mode === "switch-model") {
			const firstTurn = selected.turns[0];
			const secondTurn = selected.turns[1];
			if (!firstTurn || !secondTurn) throw new Error("switch-model 场景需要两轮输入");
			await performInput(ctx, client, chatId, "switch-1", { type: "text", text: firstTurn.text }, options);
			await clearPendingBeforeTurn(ctx, client, chatId, "switch-2", secondTurn.pendingAnswer ?? "dismiss", options);
			const currentSettings = ctx.currentRecord?.settings && typeof ctx.currentRecord.settings === "object" ? ctx.currentRecord.settings : {};
			const nextSettings = {
				...currentSettings,
				model: { provider: resolvedAlt.provider, id: resolvedAlt.id },
			};
			const settingsResult = await client.requestJson(`/api/chats/${encodeURIComponent(chatId)}/settings`, {
				method: "PUT",
				body: nextSettings,
				timeoutMs,
			});
			ctx.altModelUpdate = settingsResult.ok
				? { ok: true, settings: settingsResult.body?.settings ?? null }
				: { ok: false, status: settingsResult.status, error: httpFailureDetail(settingsResult) };
			if (ctx.altModelUpdate.ok) {
				await performInput(ctx, client, chatId, "switch-2", { type: "text", text: secondTurn.text }, options);
				// 若第二轮的记录中还没有助手消息（例如待答追问），做一次温和的 continue 让模型继续。
				if (ctx.currentRecord && !stageHasAssistantOutput(ctx.currentRecord, stageRangeFor(ctx, "switch-2")) && findPendingQuestion(ctx.currentRecord.messages) === null) {
					await performInput(ctx, client, chatId, "switch-2-continue", { type: "continue" }, options);
				}
			} else {
				ctx.errors.push({ stage: "switch-2", kind: "settings_update_failed", status: settingsResult.status, message: ctx.altModelUpdate.error });
			}
			const stage1 = stageRangeFor(ctx, "switch-1");
			const stage2 = stageRangeFor(ctx, "switch-2") ?? stageRangeFor(ctx, "switch-2-continue");
			const firstModels = assistantModelsInStage(ctx.currentRecord, stage1);
			const secondModels = [...new Set([
				...assistantModelsInStage(ctx.currentRecord, stage2),
				...(Array.isArray(ctx.currentRecord?.turns)
					? ctx.currentRecord.turns.slice(-1).flatMap((turn) => (typeof turn?.model === "string" ? [turn.model] : []))
					: []),
			])];
			const firstChanged = firstModels.length > 0 && firstModels.every((model) => model !== resolvedAlt.label);
			const secondUsedAlt = secondModels.includes(resolvedAlt.label);
			reportContext.switched = {
				ok: firstChanged && secondUsedAlt,
				detail: `第一轮模型 ${firstModels.join(", ") || "未知"}；第二轮模型 ${secondModels.join(", ") || "未知"}；目标 ${resolvedAlt.label}`,
			};
			const userTexts = userMessageTexts(ctx.currentRecord?.messages);
			reportContext.contextPreserved = userTexts.includes(firstTurn.text) && userTexts.includes(secondTurn.text);
		} else if (directActive) {
			await runDirectScenario(ctx, client, chatId, scenarioDoc, selected, options);
		} else {
			const bootstrapImages = resolveScenarioImages(scenarioDoc, selected.bootstrap);
			await performInput(
				ctx,
				client,
				chatId,
				"bootstrap",
				{ type: "text", text: selected.bootstrap.text, ...(bootstrapImages ? { images: bootstrapImages } : {}) },
				options,
			);
			await reachTeacherPhase(ctx, client, chatId, selected, options);
			if (!ctx.teacherReached) {
				// 没有进入教师阶段时不再盲目调用场景轮次；保住已有证据并让检查失败。
				ctx.errors.push({ kind: "teacher_not_reached", message: "未能进入教师阶段，场景轮次未执行" });
			} else {
				const confirmText = selected.planConfirmation ?? "可以，就按这个计划开始。";
				await performInput(ctx, client, chatId, "plan-confirm", { type: "text", text: confirmText }, options);
				const turns = Array.isArray(selected.turns) ? selected.turns : [];
				for (let index = 0; index < turns.length; index++) {
					const turn = turns[index];
					const label = `scenario-${index + 1}`;
					const pendingMode = turn.pendingAnswer ?? selected.pendingAnswer ?? "dismiss";
					await clearPendingBeforeTurn(ctx, client, chatId, label, pendingMode, options);
					const images = resolveTurnImages(scenarioDoc, turn);
					if (images) ctx.imageTurnLabels.push(label);
					await performInput(
						ctx,
						client,
						chatId,
						label,
						{ type: "text", text: turn.text, ...(images ? { images } : {}) },
						{ ...options, interruptAfterFirstToken: turn.interruptAfterFirstToken === true },
					);
				}
			}
		}
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		if (err && typeof err === "object" && err.code === "memory_precondition_failed") {
			if (err.memoryPrecondition) ctx.memoryPrecondition = err.memoryPrecondition;
			ctx.errors.push({ kind: "memory_precondition_failed", message: redactSecrets(message) });
		} else {
			ctx.fatalError = redactSecrets(message);
			ctx.errors.push({ kind: "fatal", message: ctx.fatalError });
		}
	} finally {
		if (client && chatId) {
			try {
				await cleanupMemory(ctx, client, { timeoutMs, nowMs, sleep, pollMs });
			} catch (err) {
				ctx.memoryCleanup = { ok: false, error: redactSecrets(err instanceof Error ? err.message : String(err)) };
				ctx.errors.push({ kind: "memory_cleanup_failed", message: ctx.memoryCleanup.error });
			}
		}
	}
	const finalRecord = ctx.currentRecord ?? { messages: [], turns: [], pricing: null };
	const baseMetrics = summarizeRecordMetrics(finalRecord);
	const reportMetrics = {
		...baseMetrics,
		firstToken: firstTokenSummary(ctx.timings),
		timings: ctx.timings,
	};
	// 中断状态从中断时的记录快照中读取，避免续讲覆盖掉证据。
	if (selected.mode === "interrupt") {
		const interrupt = ctx.interrupts[0];
		let stopReason = null;
		for (const message of Array.isArray(interrupt?.recordSnapshot?.messages) ? interrupt.recordSnapshot.messages : []) {
			if (message?.role === "assistant" && (message.stopReason === "aborted" || message.stopReason === "error")) stopReason = message.stopReason;
		}
		reportContext.interruptedStopReason = stopReason;
		const lastStage = ctx.stages.filter((stage) => stage.label.startsWith("scenario-")).at(-1);
		reportContext.resumed = Boolean(lastStage && stageHasAssistantOutput(ctx.currentRecord, lastStage));
		// 检查函数从 ctx 读取中断报告字段。
		ctx.interruptedStopReason = stopReason;
		ctx.resumed = reportContext.resumed;
	}
	reportContext.metrics = reportMetrics;
	ctx.interruptedStopReason = reportContext.interruptedStopReason;
	ctx.resumed = reportContext.resumed;
	const directAnalysis = directActive && ctx.direct?.enabled ? analyzeDirectRun(ctx, selected.direct?.expectedExplorer) : null;
	const checks = buildChecks(ctx, selected, reportContext, { directAnalysis });
	const transcript = anonymizeTranscript(finalRecord, ctx.stages, { chatId });
	const report = {
		schemaVersion: 1,
		kind: "eval-teaching-report",
		generatedAt,
		scenario: {
			id: selected.id,
			title: selected.title,
			execution: selected.execution,
			mode: selected.mode,
			description: selected.description,
			goal: selected.goal,
			direct: directActive,
		},
		target: client ? { baseUrl: client.origin } : null,
		status: reportStatus(checks),
		checks,
		metrics: reportMetrics,
		evidence: {
			transcript,
			stages: ctx.stages,
			actions: ctx.timings.map((turn) => ({
				label: turn.label,
				postStatus: turn.postStatus,
				ackMs: turn.ackMs,
				firstTokenMs: turn.firstTokenMs,
				durationMs: turn.durationMs,
				streamDone: turn.streamDone,
			})),
			errors: ctx.errors.map((error) => sanitizeValue(error, { chatId })),
			pendingQuestions: ctx.pendingQuestionModes.map((item) => sanitizeValue(item, { chatId })),
			...(directAnalysis
				? {
						direct: sanitizeValue(
							{
								enabled: true,
								expectedTurns: directAnalysis.expectedTurns,
								sentTurns: directAnalysis.sentTurns,
								acceptedTurns: directAnalysis.acceptedTurns,
								persistedTurns: directAnalysis.persistedTurns,
								visibleTextTurns: directAnalysis.visibleTextTurns,
								diagnosticsRequested: directAnalysis.diagnosticsRequested,
								extraDiagnostics: directAnalysis.diagnostics,
								firstVisibleFeedback: directAnalysis.firstVisibleFeedback,
								interactionTurnsOk: directAnalysis.interactionTurnsOk,
								...(directAnalysis.expectedExplorer ? { expectedExplorer: directAnalysis.expectedExplorer } : {}),
								backgroundUsed: directAnalysis.backgroundUsed,
								stoppedReason: directAnalysis.stoppedReason,
							},
							{ chatId },
						),
					}
				: {}),
			...(ctx.memoryPrecondition ? { memorySafety: sanitizeValue(ctx.memoryPrecondition, { chatId }) } : {}),
			...(selected.mode === "interrupt"
				? {
						interruptions: ctx.interrupts.map((item) => ({
							stage: item.stage,
							abortStatus: item.abort?.status ?? null,
							abortOk: item.abort?.ok === true,
							stopReason: reportContext.interruptedStopReason,
							recordTurnInFlight: item.recordSnapshot?.turnInFlight ?? null,
						})),
					}
				: {}),
			...(ctx.seededMemoryEntries > 0 ? { memoryCleanup: ctx.memoryCleanup } : {}),
		},
		rubric: buildRubric(scenarioDoc, selected),
	};
	return report;
}

// ─── CLI ────────────────────────────────────────────────────────────────────

export function parseCliArgs(argv) {
	const opts = {
		action: "list",
		scenarioId: null,
		baseUrl: null,
		altModel: null,
		direct: false,
		testInstance: false,
		out: null,
		json: false,
		timeoutMs: DEFAULT_TIMEOUT_MS,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const next = () => {
			if (i + 1 >= argv.length) throw new EvalConfigError(`missing value for ${arg}`);
			return argv[++i];
		};
		if (arg === "--help" || arg === "-h") {
			opts.action = "help";
		} else if (arg === "--list" || arg === "-l") {
			opts.action = "list";
		} else if (arg === "--scenario" || arg === "-s") {
			opts.scenarioId = next();
			opts.action = "run";
		} else if (arg === "--base-url") {
			opts.baseUrl = next();
		} else if (arg === "--alt-model") {
			opts.altModel = next();
		} else if (arg === "--out" || arg === "-o") {
			opts.out = next();
		} else if (arg === "--json") {
			opts.json = true;
		} else if (arg === "--direct") {
			opts.direct = true;
		} else if (arg === "--test-instance") {
			opts.testInstance = true;
		} else if (arg === "--timeout-ms") {
			const parsed = Number(next());
			if (!Number.isFinite(parsed) || parsed <= 0) throw new EvalConfigError("--timeout-ms must be a positive number");
			opts.timeoutMs = Math.round(parsed);
		} else if (arg.startsWith("-")) {
			throw new EvalConfigError(`unknown option: ${arg}`);
		} else {
			throw new EvalConfigError(`unexpected argument: ${arg}`);
		}
	}
	if (opts.baseUrl !== null) opts.baseUrl = validateBaseUrl(opts.baseUrl);
	if (opts.altModel !== null) parseAltModel(opts.altModel);
	return opts;
}

export function formatScenarioList(doc) {
	const lines = [];
	lines.push(`教学质量评测场景（共 ${doc.scenarios.length} 个；默认 --list 不访问网络）`);
	lines.push("");
	for (const scenario of doc.scenarios) {
		const mode = scenario.execution === "offline" ? "offline（离线验收说明）" : `online/${scenario.mode}`;
		const requirement = scenario.requiresAltModel ? "，需要 --alt-model" : "";
		lines.push(`- ${scenario.id}（${scenario.title}）[${mode}${requirement}]`);
		lines.push(`  ${scenario.description}`);
	}
	lines.push("");
	lines.push("用法：");
	lines.push("  node scripts/eval-teaching.mjs --list");
	lines.push("  node scripts/eval-teaching.mjs --scenario <id> --base-url http://127.0.0.1:<port> [--direct] [--alt-model <provider/id>] [--out report.json]");
	lines.push("  node scripts/eval-teaching.mjs --scenario insufficient-balance            # 输出离线验收说明");
	lines.push("  node scripts/eval-teaching.mjs --scenario offline                          # 输出离线验收说明");
	return lines.join("\n");
}

function helpText(doc) {
	return [
		"eval-teaching — 黑盒教学质量评测（只访问显式 loopback 实例，默认 --list）",
		"",
		"选项：",
		`  --list                         列出 ${doc.scenarios.length} 个场景（默认；不访问网络）`,
		"  --scenario <id>                运行指定场景；offline 场景打印验收说明",
		"  --base-url <origin>            隔离实例地址，必须为 http(s) loopback origin + 端口",
		"  --alt-model <provider/id>      换模型场景的目标模型（也接受 provider:id）",
		"  --direct                       teach/interrupt 新建会话后直接发送真实学生原话，不自动答诊断题或要求 plan_init",
		"  --test-instance                显式声明目标是独立临时测试实例，允许在已有非冲突记忆时写入并只清理本次新增条目",
		"  --out <file>                   把完整 JSON 报告写入文件（stdout 打印摘要）",
		"  --json                         把完整报告以 JSON 输出到 stdout",
		"  --timeout-ms <ms>              单次请求/流等待上限（默认 180000）",
		"  --help                         显示本帮助",
	].join("\n");
}

export function formatReportSummary(report) {
	const lines = [];
	lines.push(`场景：${report.scenario.id}（${report.scenario.title}）`);
	if (report.target?.baseUrl) lines.push(`目标：${report.target.baseUrl}`);
	if (report.status === "offline") {
		lines.push(`状态：${report.status}（${report.offline?.whyOffline ?? "无法在线模拟"}）`);
		if (report.offline?.acceptance?.length) {
			lines.push("离线验收步骤：");
			for (const step of report.offline.acceptance) lines.push(`  - ${step}`);
		}
		if (report.rubric?.manualChecks?.length) {
			lines.push("人工评分要点：");
			for (const check of report.rubric.manualChecks) lines.push(`  - ${check}`);
		}
		return lines.join("\n");
	}
	lines.push(`状态：${report.status}`);
	const metrics = report.metrics ?? {};
	lines.push(`模型：${metrics.models?.observed?.length ? metrics.models.observed.join(", ") : "未知"}${metrics.models?.configured ? `（会话配置 ${metrics.models.configured}）` : ""}`);
	lines.push(`首字：${metrics.firstToken?.display ?? "未知"}`);
	const usage = metrics.usage ?? {};
	lines.push(
		`用量：steps=${usage.steps ?? 0} input=${usage.inputTokens ?? "未知"} output=${usage.outputTokens ?? "未知"} cacheRead=${usage.cacheReadTokens ?? "未知"} cacheWrite=${usage.cacheWriteTokens ?? "未知"} reasoning=${usage.reasoningTokens ?? "未知"}`,
	);
	lines.push(`成本：${metrics.cost?.display ?? "未知"}${metrics.cost?.status === "unknown" && metrics.cost?.reason ? `（${metrics.cost.reason}）` : ""}`);
	const tools = metrics.tools ?? {};
	lines.push(`工具：成功 ${tools.succeeded ?? 0}，失败 ${tools.failed ?? 0}，未完成 ${tools.pending ?? 0}（共 ${tools.total ?? 0}）`);
	lines.push("检查：");
	for (const check of report.checks ?? []) lines.push(`  - [${check.ok === true ? "通过" : "失败"}] ${check.id}: ${check.detail}`);
	if (report.rubric?.dimensions?.length) {
		lines.push(`人工评分 rubric：${report.rubric.dimensions.map((dimension) => dimension.title ?? dimension.id).join("、")}（详见 JSON 报告）`);
	}
	return lines.join("\n");
}

export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }, deps = {}) {
	let opts;
	let doc;
	try {
		opts = parseCliArgs(argv);
		doc = deps.doc ?? loadScenarioDocument();
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		io.stderr.write(`eval-teaching: ${message}\n`);
		return { exitCode: 2, report: null };
	}
	if (opts.action === "help") {
		io.stdout.write(`${helpText(doc)}\n`);
		return { exitCode: 0, report: null };
	}
	if (opts.action === "list") {
		io.stdout.write(`${formatScenarioList(doc)}\n`);
		return { exitCode: 0, report: null };
	}
	let scenario;
	try {
		scenario = findScenario(doc, opts.scenarioId);
	} catch (err) {
		io.stderr.write(`eval-teaching: ${err instanceof Error ? err.message : String(err)}\n`);
		return { exitCode: 2, report: null };
	}
	if (scenario.execution === "online" && !opts.baseUrl) {
		io.stderr.write("eval-teaching: 在线场景必须显式指定 --base-url http://127.0.0.1:<port>\n");
		return { exitCode: 2, report: null };
	}
	const report = await runScenario({
		doc,
		scenario,
		baseUrl: opts.baseUrl,
		altModel: opts.altModel,
		direct: opts.direct,
		testInstance: opts.testInstance,
		fetchImpl: deps.fetchImpl,
		timeoutMs: opts.timeoutMs,
		nowMs: deps.nowMs,
		sleep: deps.sleep,
		pollMs: deps.pollMs,
	});
	if (opts.out) fs.writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
	if (opts.json || (!opts.out && report.status !== "offline")) {
		// 在线运行默认输出完整 JSON，确保匿名化真实文字/工具输出不丢失。
		io.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
	} else {
		io.stdout.write(`${formatReportSummary(report)}\n`);
	}
	return { exitCode: report.status === "attention" ? 1 : 0, report };
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath && pathToFileURL(invokedPath).href === import.meta.url) {
	main().then(({ exitCode }) => {
		process.exitCode = exitCode;
	});
}
