import {
	type LearnerMemory,
	type LearnerMemoryEntry,
	type LearnerMemoryKind,
	type LearnerProfile,
} from "@/src/core";

export const MEMORY_API = "/api/huoran/memory";
export const MEMORY_REQUEST_TIMEOUT_MS = 12_000;

export interface EntryEditPatchPayload {
	id: string;
	updatedAt: string;
	kind: LearnerMemoryKind;
	title: string;
	detail: string;
}

export interface EntryCreatePayload {
	kind: LearnerMemoryKind;
	title: string;
	detail: string;
	confidence: 0.8;
}

export interface ProfileUpdatePayload {
	profile: LearnerProfile;
	expectedProfile: LearnerProfile;
}

export type MemoryRequestResult =
	| {
			ok: true;
			status: number;
			memory: LearnerMemory;
			entry?: LearnerMemoryEntry;
	  }
	| {
			ok: false;
			kind: "conflict";
			status: 409;
			error?: string;
			memory: LearnerMemory;
	  }
	| {
			ok: false;
			kind: "timeout" | "network" | "invalid_json" | "http";
			status?: number;
			error?: string;
	  };

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 仅接受包含完整 profile 与 entries 数组的 memory 负载，避免异常响应把界面状态写坏。 */
export function isLearnerMemoryPayload(value: unknown): value is LearnerMemory {
	if (!isRecord(value)) return false;
	if (!isRecord(value.profile)) return false;
	if (!Array.isArray(value.entries)) return false;
	return true;
}

/** 浅拷贝档案并保留服务端原始字段结构，供 expectedProfile 基线对比使用。 */
export function cloneProfile(profile: LearnerProfile | undefined): LearnerProfile {
	if (!profile) return {};
	const next: LearnerProfile = {};
	if (profile.name !== undefined) next.name = profile.name;
	if (profile.stage !== undefined) next.stage = profile.stage;
	if (profile.region !== undefined) next.region = profile.region;
	if (profile.examGoal !== undefined) next.examGoal = profile.examGoal;
	return next;
}

function normalizedField(value: string | undefined): string {
	return (value ?? "").trim();
}

/** 比较两份学习档案在用户输入语义上是否一致，用来判断是否存在未保存草稿。 */
export function isSameProfileDraft(a: LearnerProfile, b: LearnerProfile): boolean {
	return (
		normalizedField(a.name) === normalizedField(b.name) &&
		normalizedField(a.stage) === normalizedField(b.stage) &&
		normalizedField(a.region) === normalizedField(b.region) &&
		normalizedField(a.examGoal) === normalizedField(b.examGoal)
	);
}

/** 构造单条编辑的最小 PUT 负载：仅含待修改条目及开始编辑时的原始 updatedAt，绝不带其它条目或历史。 */
export function buildEntryEditPayload(input: EntryEditPatchPayload): { entries: [EntryEditPatchPayload] } {
	return {
		entries: [
			{
				id: input.id,
				updatedAt: input.updatedAt,
				kind: input.kind,
				title: input.title,
				detail: input.detail,
			},
		],
	};
}

/** 构造手动新增的最小 POST 负载。 */
export function buildEntryCreatePayload(input: {
	kind: LearnerMemoryKind;
	title: string;
	detail: string;
}): EntryCreatePayload {
	return {
		kind: input.kind,
		title: input.title,
		detail: input.detail,
		confidence: 0.8,
	};
}

/** 构造档案更新的最小 PUT 负载：附带开始编辑时的原始 expectedProfile，防止静默覆盖并发修改。 */
export function buildProfileUpdatePayload(
	profile: LearnerProfile,
	expectedProfile: LearnerProfile,
): ProfileUpdatePayload {
	return {
		profile: cloneProfile(profile),
		expectedProfile: cloneProfile(expectedProfile),
	};
}

/** 构造单条删除 URL：id 与原始 updatedAt 均经 encodeURIComponent 编码。 */
export function buildEntryDeleteUrl(id: string, updatedAt: string): string {
	return `${MEMORY_API}?id=${encodeURIComponent(id)}&updatedAt=${encodeURIComponent(updatedAt)}`;
}

function isAbortLikeError(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const name = "name" in error ? String((error as { name?: unknown }).name) : "";
	return name === "AbortError" || name === "TimeoutError";
}

/**
 * 统一封装记忆接口请求：
 * - 带 AbortController 超时控制，保证异常与超时都能正常收尾、不卡死保存态；
 * - 显式区分 409 冲突、断网、超时、非预期 JSON 与普通 HTTP 错误。
 */
export async function requestMemory(
	url: string,
	init: RequestInit,
	timeoutMs = MEMORY_REQUEST_TIMEOUT_MS,
): Promise<MemoryRequestResult> {
	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort(new DOMException("请求超时", "AbortError"));
	}, timeoutMs);

	try {
		const response = await fetch(url, {
			...init,
			signal: controller.signal,
		});

		let rawText: string;
		try {
			rawText = await response.text();
		} catch (error) {
			if (timedOut || controller.signal.aborted || isAbortLikeError(error)) {
				return { ok: false, kind: "timeout" };
			}
			return { ok: false, kind: "network" };
		}

		let parsed: unknown = null;
		if (rawText.trim().length > 0) {
			try {
				parsed = JSON.parse(rawText);
			} catch {
				return { ok: false, kind: "invalid_json", status: response.status };
			}
		} else {
			return { ok: false, kind: "invalid_json", status: response.status };
		}

		if (!isRecord(parsed)) {
			return { ok: false, kind: "invalid_json", status: response.status };
		}

		const serverError = typeof parsed.error === "string" && parsed.error.trim()
			? parsed.error.trim()
			: undefined;

		if (response.status === 409) {
			if (!isLearnerMemoryPayload(parsed.memory)) {
				return { ok: false, kind: "invalid_json", status: 409, error: serverError };
			}
			return {
				ok: false,
				kind: "conflict",
				status: 409,
				error: serverError,
				memory: parsed.memory,
			};
		}

		if (response.ok) {
			if (!isLearnerMemoryPayload(parsed.memory)) {
				return { ok: false, kind: "invalid_json", status: response.status, error: serverError };
			}
			return {
				ok: true,
				status: response.status,
				memory: parsed.memory,
				entry: isRecord(parsed.entry) ? (parsed.entry as unknown as LearnerMemoryEntry) : undefined,
			};
		}

		return {
			ok: false,
			kind: "http",
			status: response.status,
			error: serverError,
		};
	} catch (error) {
		if (timedOut || controller.signal.aborted || isAbortLikeError(error)) {
			return { ok: false, kind: "timeout" };
		}
		return { ok: false, kind: "network" };
	} finally {
		clearTimeout(timer);
	}
}

export function formatRequestError(
	result: Exclude<MemoryRequestResult, { ok: true } | { ok: false; kind: "conflict" }>,
	fallback: string,
	keepDraftHint = false,
): string {
	const suffix = keepDraftHint ? "你写的内容还在，可以稍后重试。" : "请稍后重试。";
	if (result.kind === "timeout") {
		return `请求超时，${fallback}${suffix}`;
	}
	if (result.kind === "network") {
		return `网络或本机服务暂时不可用，${fallback}${suffix}`;
	}
	if (result.kind === "invalid_json") {
		return `返回数据格式异常，${fallback}${suffix}`;
	}
	if (result.error) {
		return keepDraftHint ? `${result.error}（你写的内容还在）` : result.error;
	}
	return `${fallback}${suffix}`;
}

export interface ProfileDiffItem {
	key: keyof LearnerProfile;
	label: string;
	value: string;
}

const PROFILE_FIELD_LABELS: Array<{ key: keyof LearnerProfile; label: string }> = [
	{ key: "name", label: "称呼" },
	{ key: "stage", label: "现在在学" },
	{ key: "region", label: "教材或考区" },
	{ key: "examGoal", label: "最近的目标" },
];

export function formatProfileSummary(profile: LearnerProfile): ProfileDiffItem[] {
	return PROFILE_FIELD_LABELS
		.map(({ key, label }) => ({ key, label, value: normalizedField(profile[key]) }))
		.filter((item) => item.value.length > 0);
}
