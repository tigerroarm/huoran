/**
 * 学习统计的纯逻辑层：按用户时区计算自然日，并只从结构可信的学习者
 * 消息里提取活动时间。这里不读盘、不依赖 Next，方便单测与存储索引复用。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 区分学生当地自然日和时间戳，并拒绝会被 Date 自动进位的无效日期。 */
export function validStudyDate(value: string): boolean {
	if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
	const date = new Date(value + "T00:00:00Z");
	return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseTimestamp(value: string | number | undefined): number | null {
	if (typeof value === "number") {
		if (!Number.isFinite(value) || value <= 0) return null;
		return Number.isFinite(new Date(value).getTime()) ? value : null;
	}
	if (typeof value === "string" && value.trim()) {
		const ms = Date.parse(value);
		if (!Number.isFinite(ms) || ms <= 0) return null;
		return Number.isFinite(new Date(ms).getTime()) ? ms : null;
	}
	return null;
}

/** 旧调用默认跟随系统时区；显式时区无效时也回退系统，最后兜底 UTC。 */
export function resolveTimeZone(timeZone?: string): string {
	const candidates = [typeof timeZone === "string" ? timeZone.trim() : "", Intl.DateTimeFormat().resolvedOptions().timeZone, "UTC"];
	for (const candidate of candidates) {
		if (!candidate) continue;
		try {
			new Intl.DateTimeFormat("en-US", { timeZone: candidate });
			return candidate;
		} catch {
			// 无效 IANA 时区：继续尝试下一个候选
		}
	}
	return "UTC";
}

/** 生成按指定 IANA 时区自然日格式化的 YYYY-MM-DD；同一时区复用 formatter。 */
export function createDayKeyer(timeZone?: string): (ms: number) => string {
	const resolved = resolveTimeZone(timeZone);
	const formatter = new Intl.DateTimeFormat("en-US", {
		timeZone: resolved,
		calendar: "gregory",
		numberingSystem: "latn",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	});
	return (ms: number) => {
		const date = new Date(ms);
		if (Number.isNaN(date.getTime())) return "";
		let year = "";
		let month = "";
		let day = "";
		for (const part of formatter.formatToParts(date)) {
			if (part.type === "year") year = part.value;
			else if (part.type === "month") month = part.value;
			else if (part.type === "day") day = part.value;
		}
		return year && month && day ? `${year}-${month}-${day}` : "";
	};
}

/** 以今天为末日的连续 7 个本地自然日；日期键用 UTC 日历做减法，避免 DST 的 23/25 小时日偏移。 */
export function sevenLocalDayKeys(todayKey: string): string[] {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(todayKey);
	if (!match) return [];
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const keys: string[] = [];
	for (let offset = 6; offset >= 0; offset--) {
		keys.push(new Date(Date.UTC(year, month - 1, day - offset)).toISOString().slice(0, 10));
	}
	return keys;
}

export function utcDayKey(ms: number): string {
	return new Date(ms).toISOString().slice(0, 10);
}

export { DAY_MS };

function isValidUserContent(content: unknown): boolean {
	if (typeof content === "string") return content.trim().length > 0;
	if (!Array.isArray(content) || content.length === 0) return false;
	let hasPayload = false;
	for (const part of content) {
		if (!isRecord(part)) return false;
		if (part.type === "text") {
			if (typeof part.text !== "string" || part.text.trim().length === 0) return false;
			hasPayload = true;
		} else if (part.type === "image") {
			if (typeof part.data !== "string" || part.data.length === 0) return false;
			if (typeof part.mimeType !== "string" || part.mimeType.length === 0) return false;
			hasPayload = true;
		} else {
			// 工具块、标记块或其他扩展类型都不是学习者直接输入的消息
			return false;
		}
	}
	return hasPayload;
}

/**
 * 真学习者消息的结构验证：只认原生 `role === "user"` 且内容为有效文本/图片；
 * custom marker 即使被压平成 user 供模型消费，也不是用户动作。
 */
export function isLearnerUserMessage(raw: unknown): raw is { id: string; role: "user"; content: unknown; timestamp: number } {
	if (!isRecord(raw)) return false;
	if (raw.role !== "user") return false;
	if (typeof raw.id !== "string" || raw.id.trim().length === 0) return false;
	if ("customType" in raw || "display" in raw) return false;
	if ("toolCallId" in raw || "toolName" in raw || "isError" in raw) return false;
	if (typeof raw.timestamp !== "number" || !Number.isFinite(raw.timestamp) || raw.timestamp <= 0) return false;
	return isValidUserContent(raw.content);
}

/** 从原始消息记录中提取去重后的真实用户动作时间（毫秒）。 */
export function collectUserActionTimestamps(messages: readonly unknown[]): number[] {
	if (!Array.isArray(messages)) return [];
	const seen = new Set<number>();
	const timestamps: number[] = [];
	for (const raw of messages) {
		if (!isLearnerUserMessage(raw)) continue;
		if (seen.has(raw.timestamp)) continue;
		seen.add(raw.timestamp);
		timestamps.push(raw.timestamp);
	}
	return timestamps;
}

/** 首页视觉标记与学习活动统一从原生消息结构读取，避免把助手/工具消息计为学习。 */
export function inspectChatStudyFlags(messages: readonly unknown[]): {
	hasStudyUi: boolean;
	hasVisual: boolean;
	messageTimestamps: number[];
} {
	let hasStudyUi = false;
	let hasVisual = false;
	if (Array.isArray(messages)) {
		for (const raw of messages) {
			if (!isRecord(raw) || raw.role !== "assistant" || !Array.isArray(raw.content)) continue;
			for (const part of raw.content) {
				if (!isRecord(part)) continue;
				const block = part as { type?: unknown; name?: unknown };
				if (block.type === "toolCall" && typeof block.name === "string") {
					if (block.name === "study_ui") {
						hasStudyUi = true;
						hasVisual = true;
					} else if (/svg|mermaid|plot|chart|diagram|visual|graph/i.test(block.name)) {
						hasVisual = true;
					}
				}
			}
		}
	}
	return { hasStudyUi, hasVisual, messageTimestamps: collectUserActionTimestamps(messages) };
}
