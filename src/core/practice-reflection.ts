/**
 * 原生刷题可复盘记录：只从持久化的原生消息里读取明确成功的
 * problem / practice-thinking / conclude 配对。
 *
 * 安全边界：
 * - 只认原生 toolCall、非错误 toolResult 与学员 practice-thinking 标记；
 *   插件题、诊断题、失败/未完成的调用不参与投影。
 * - 只取白名单字段（题面、提交文本、结题评语、已揭晓的模型解），
 *   不读取 assistant thinking/text、密钥或任意会话正文。
 * - 解答只在成功 conclude 后才随记录输出，未结题的 modelSolution 不会泄露。
 */
import type { LhMessage } from "./native-messages.ts";

export interface PracticeReflection {
	id: string;
	chatId: string;
	title: string;
	at: number;
	statement: string;
	response: string;
	verdict: string;
	solution: string;
	outcome: string;
	missClass?: string;
	topics: string[];
}

export interface PracticeReflectionPage {
	items: PracticeReflection[];
	nextCursor?: string;
}

const PRACTICE_PROBLEM_TOOL = "problem";
const PRACTICE_CONCLUDE_TOOL = "conclude";
const HINT_RUNGS = new Set(["R0", "R1", "R2", "R3", "R4", "R5"]);
const NO_MISS = new Set(["none", "null", "undefined"]);

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function readTopics(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const topics: string[] = [];
	for (const item of value) {
		if (typeof item !== "string") continue;
		const topic = item.trim();
		if (!topic || seen.has(topic)) continue;
		seen.add(topic);
		topics.push(topic);
	}
	return topics;
}

function readProblemArgs(value: unknown): { statement: string; solution: string; topics: string[] } | null {
	const args = asRecord(value);
	if (!args) return null;
	if (typeof args.statement !== "string" || !args.statement.trim()) return null;
	if (typeof args.modelSolution !== "string" || !args.modelSolution.trim()) return null;
	return {
		statement: args.statement.trim(),
		solution: args.modelSolution.trim(),
		topics: readTopics(args.target),
	};
}

function explicitMissClass(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const missClass = value.trim();
	if (!missClass || NO_MISS.has(missClass.toLowerCase())) return undefined;
	return missClass;
}

function readConcludeArgs(value: unknown): {
	outcome: string;
	verdict: string;
	missClass?: string;
	rung: string;
	retest: boolean;
} | null {
	const args = asRecord(value);
	if (!args) return null;
	if (typeof args.outcome !== "string" || !args.outcome.trim()) return null;
	if (typeof args.verdict !== "string" || !args.verdict.trim()) return null;
	const missClass = explicitMissClass(args.missClass);
	return {
		outcome: args.outcome.trim(),
		verdict: args.verdict.trim(),
		...(missClass ? { missClass } : {}),
		rung: typeof args.rung === "string" ? args.rung.trim() : "",
		retest: args.retest === true,
	};
}

/** 只有需要再练的错题进入错题本；独立做对、跳过与未知结果都不进入。 */
function needsPractice(conclude: { outcome: string; missClass?: string; rung: string; retest: boolean }): boolean {
	switch (conclude.outcome) {
		case "dismissed":
			return false;
		case "solvedWithHints":
		case "surrendered":
		case "movedOn":
			return true;
		case "solved":
			return conclude.missClass !== undefined || HINT_RUNGS.has(conclude.rung) || conclude.retest;
		default:
			return false;
	}
}

/** 成功结果必须属于同一 assistant 消息的同一调用；跨消息的同名/同 id 结果不算。 */
function successfulResultsByOccurrence(messages: readonly LhMessage[]): Map<string, JsonRecord> {
	const valid = new Map<string, JsonRecord>();
	for (let mi = 0; mi < messages.length; mi++) {
		const message = asRecord(messages[mi]);
		if (!message || message.role !== "assistant") continue;
		if (message.stopReason === "error" || message.stopReason === "aborted") continue;
		const content = message.content;
		if (!Array.isArray(content)) continue;
		const idCounts = new Map<string, number>();
		for (const rawBlock of content) {
			const block = asRecord(rawBlock);
			if (!block || block.type !== "toolCall" || typeof block.id !== "string" || !block.id) continue;
			idCounts.set(block.id, (idCounts.get(block.id) ?? 0) + 1);
		}
		for (let ci = 0; ci < content.length; ci++) {
			const block = asRecord(content[ci]);
			if (!block || block.type !== "toolCall") continue;
			if (typeof block.id !== "string" || !block.id || typeof block.name !== "string" || !block.name) continue;
			if (block.argumentsError !== undefined && block.argumentsError !== null && block.argumentsError !== "") continue;
			if ((idCounts.get(block.id) ?? 0) !== 1) continue;
			const matches: JsonRecord[] = [];
			for (let ri = mi + 1; ri < messages.length; ri++) {
				const result = asRecord(messages[ri]);
				if (!result) continue;
				if (result.role === "assistant") break;
				if (result.role === "toolResult" && result.toolCallId === block.id) matches.push(result);
			}
			if (matches.length !== 1) continue;
			const result = matches[0]!;
			if (result.isError === true || result.toolName !== block.name) continue;
			valid.set(`${mi}:${ci}`, result);
		}
	}
	return valid;
}

/** 从一条会话的原生历史投影可复盘记录，按消息顺序返回（排序与分页由服务端负责）。 */
export function practiceReflectionsFromMessages(
	messages: readonly LhMessage[],
	chat: { chatId: string; title: string },
): PracticeReflection[] {
	const validResults = successfulResultsByOccurrence(messages);
	const out: PracticeReflection[] = [];
	let active: {
		messageId: string;
		contentIndex: number;
		callId: string;
		args: { statement: string; solution: string; topics: string[] };
		submissions: { text: string; at: number }[];
	} | null = null;

	for (let mi = 0; mi < messages.length; mi++) {
		const message = asRecord(messages[mi]);
		if (!message) continue;
		if (message.role === "assistant") {
			const content = message.content;
			if (!Array.isArray(content)) continue;
			const messageId = typeof message.id === "string" && message.id ? message.id : `message-${mi}`;
			for (let ci = 0; ci < content.length; ci++) {
				const block = asRecord(content[ci]);
				if (!block || block.type !== "toolCall") continue;
				const result = validResults.get(`${mi}:${ci}`);
				if (!result) continue;
				if (typeof block.id !== "string" || !block.id) continue;
				const resultDetails = asRecord(result.details);
				// 插件题姿态共享刷题槽位，但绝不进入原生投影；成功后应中断此前的原生题。
				const pluginPose = !!resultDetails && Object.hasOwn(resultDetails, "pluginProblem");
				if (block.name === PRACTICE_PROBLEM_TOOL) {
					if (pluginPose) {
						active = null;
						continue;
					}
					const args = readProblemArgs(block.arguments);
					active = args ? { messageId, contentIndex: ci, callId: block.id, args, submissions: [] } : null;
				} else if (block.name === PRACTICE_CONCLUDE_TOOL) {
					const pose = active;
					active = null;
					if (!pose || pose.submissions.length === 0) continue;
					const conclude = readConcludeArgs(block.arguments);
					if (!conclude || !needsPractice(conclude)) continue;
					const last = pose.submissions[pose.submissions.length - 1]!;
					out.push({
						id: `practice:${chat.chatId}:${pose.messageId}:${pose.contentIndex}:${pose.callId}`,
						chatId: chat.chatId,
						title: chat.title,
						at: last.at,
						statement: pose.args.statement,
						response: pose.submissions.map((item) => item.text).join("\n\n"),
						verdict: conclude.verdict,
						solution: pose.args.solution,
						outcome: conclude.outcome,
						...(conclude.missClass ? { missClass: conclude.missClass } : {}),
						topics: pose.args.topics,
					});
				} else if (pluginPose) {
					active = null;
				}
			}
		} else if (message.role === "custom") {
			if (message.customType === "practice-thinking") {
				if (!active) continue;
				const details = asRecord(message.details);
				if (!details || details.problemCallId !== active.callId) continue;
				const text = details.text;
				if (typeof text !== "string" || !text.trim()) continue;
				const at = message.timestamp;
				if (typeof at !== "number" || !Number.isFinite(at)) continue;
				active.submissions.push({ text, at });
			} else if (message.customType === "problem-dismissed") {
				const details = asRecord(message.details);
				if (active && details?.problemCallId === active.callId) active = null;
			}
		}
	}
	return out;
}
