/**
 * /api/huoran/memory — 学习记忆的读写入口。
 *
 * 记忆不是聊天记录，而是“怎样教这个人更合适”的稳定事实：目标、
 * 讲法偏好、已经会了、薄弱点、易错点、最近学过。模型只读按当前
 * 问题挑选后的压缩画像；这里给学生完整的查看、修改和删除权。
 *
 * 并发约定：
 * - PUT 更新已有条目必须带 id 与原始 updatedAt 快照，由服务端生成新的单调时间；
 * - 不存在/已删除的 id 一律 409，绝不复活；旧全量 PUT 中任何陈旧快照都不会覆盖服务端数据；
 * - 档案只比较 expectedProfile，条目变化不影响档案保存；
 * - DELETE 的 updatedAt 是可选快照参数，旧清空与旧删除请求继续兼容。
 */

import {
	LEARNER_MEMORY_KINDS,
	createMemoryRevision,
	findMemoryEntry,
	nextLearnerMemoryTimestamp,
	normalizeLearnerProfile,
	normalizeMemoryConceptId,
	normalizeMemoryTitle,
	removeLearnerMemoryEntry,
	upsertMemoryEntry,
	type LearnerMemory,
	type LearnerMemoryEntry,
	type LearnerMemoryKind,
	type LearnerProfile,
} from "@/src/core";
import {
	LearnerMemoryStorageError,
	clearLearnerMemory,
	deleteLearnerMemoryEntry,
	isPublicDemo,
	memoryForConceptUpdate,
	readLearnerMemory,
	viewLearnerMemory,
	withLearnerMemoryLock,
	writeLearnerMemory,
} from "@/src/server";

export const dynamic = "force-dynamic";

const PUBLIC_DEMO_ERROR = "公开示范课不连接个人工作区。";

function publicDemoDenied(): Response | null {
	if (!isPublicDemo()) return null;
	return Response.json({ error: PUBLIC_DEMO_ERROR }, { status: 403 });
}

function errorJson(error: string, status = 400): Response {
	return Response.json({ error }, { status });
}

function storageFailure(error: unknown): Response {
	if (error instanceof LearnerMemoryStorageError) {
		const body: { error: string; memory?: LearnerMemory } = { error: error.message };
		// 并发占用冲突时把磁盘上最新可查看记忆一并带回，便于页面刷新而不是盲目重试。
		if (error.status === 409) {
			try {
				body.memory = viewLearnerMemory(readLearnerMemory({ raw: true }));
			} catch {
				/* 保留原始可读错误 */
			}
		}
		return Response.json(body, { status: error.status });
	}
	console.error("[memory]", error instanceof Error ? error.name : "unknown");
	return errorJson("学习记忆暂时无法访问，请稍后重试。", 500);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isMemoryKind(value: unknown): value is LearnerMemoryKind {
	return typeof value === "string" && (LEARNER_MEMORY_KINDS as readonly string[]).includes(value);
}

function normalizeFieldText(value: string, max: number): string {
	return value.replace(/\s+/g, " ").trim().slice(0, max);
}

function validateProfileInput(raw: Record<string, unknown>): boolean {
	for (const key of ["name", "stage", "region", "examGoal"] as const) {
		const value = raw[key];
		if (value !== undefined && typeof value !== "string") return false;
	}
	return true;
}

function sameProfile(left: LearnerProfile, right: LearnerProfile): boolean {
	const a = normalizeLearnerProfile(left);
	const b = normalizeLearnerProfile(right);
	return a.name === b.name
		&& a.stage === b.stage
		&& a.region === b.region
		&& a.examGoal === b.examGoal;
}

function optionalConfidence(raw: Record<string, unknown>, fallback: number): number {
	return typeof raw.confidence === "number" && Number.isFinite(raw.confidence)
		? Math.min(1, Math.max(0, raw.confidence))
		: fallback;
}

function newEntryInput(raw: Record<string, unknown>, defaultConfidence: number) {
	const tags = Array.isArray(raw.tags)
		? raw.tags
			.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
			.map((tag) => tag.trim())
		: undefined;
	return {
		kind: raw.kind as LearnerMemoryKind,
		title: normalizeFieldText(raw.title as string, 80),
		detail: normalizeFieldText(raw.detail as string, 1200),
		confidence: optionalConfidence(raw, defaultConfidence),
		conceptId: normalizeMemoryConceptId(raw.conceptId),
		sourceChatId: typeof raw.sourceChatId === "string" && raw.sourceChatId.trim()
			? raw.sourceChatId.trim()
			: undefined,
		tags,
		// HTTP 写入代表学习者本人的手动添加/确认，不能由请求伪造来源或答题证据。
		source: "learner" as const,
		confirmedByLearner: true,
	};
}

function validateEntryFields(raw: Record<string, unknown>, requireContent: boolean): string | null {
	if (requireContent) {
		if (!isMemoryKind(raw.kind)) return "kind 必须是有效的记忆类型。";
		if (typeof raw.title !== "string" || !normalizeFieldText(raw.title, 80)) return "title 和 detail 不能为空。";
		if (typeof raw.detail !== "string" || !normalizeFieldText(raw.detail, 1200)) return "title 和 detail 不能为空。";
		return null;
	}
	if (raw.kind !== undefined && !isMemoryKind(raw.kind)) return "kind 必须是有效的记忆类型。";
	if (raw.title !== undefined && (typeof raw.title !== "string" || !normalizeFieldText(raw.title, 80))) {
		return "title 和 detail 不能为空。";
	}
	if (raw.detail !== undefined && (typeof raw.detail !== "string" || !normalizeFieldText(raw.detail, 1200))) {
		return "title 和 detail 不能为空。";
	}
	return null;
}

type MemoryMutationOutcome =
	| { ok: true; memory: LearnerMemory }
	| { ok: false; error: string; memory: LearnerMemory };

export async function GET() {
	const denied = publicDemoDenied();
	if (denied) return denied;
	try {
		return Response.json({ memory: readLearnerMemory() });
	} catch (error) {
		return storageFailure(error);
	}
}

export async function POST(request: Request) {
	const denied = publicDemoDenied();
	if (denied) return denied;
	const body = await request.json().catch(() => null) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return errorJson("请求内容不是有效的 JSON。");
	}
	const rawKind = typeof body.kind === "string" ? body.kind.trim() : "";
	if (!isMemoryKind(rawKind)) {
		return errorJson("kind 必须是有效的记忆类型。");
	}
	const kind = rawKind;
	const title = typeof body.title === "string" ? normalizeFieldText(body.title, 80) : "";
	const detail = typeof body.detail === "string" ? normalizeFieldText(body.detail, 1200) : "";
	if (!title || !detail) {
		return errorJson("title 和 detail 不能为空。");
	}
	const confidence = optionalConfidence(body, 0.75);
	const conceptId = normalizeMemoryConceptId(body.conceptId);
	const sourceChatId = typeof body.sourceChatId === "string" && body.sourceChatId.trim()
		? body.sourceChatId.trim()
		: undefined;
	const tags = Array.isArray(body.tags)
		? body.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0).map((tag) => tag.trim())
		: undefined;

	try {
		const saved = withLearnerMemoryLock(() => {
			const raw = readLearnerMemory({ raw: true });
			const current = memoryForConceptUpdate(raw, conceptId);
			// 这个 HTTP 入口代表学习者本人的手动添加/确认，和模型工具自报区分开。
			const next = upsertMemoryEntry(current, {
				kind,
				conceptId,
				title,
				detail,
				confidence,
				sourceChatId,
				tags,
				source: "learner",
				confirmedByLearner: true,
			}, nextLearnerMemoryTimestamp(raw));
			// 评测预置只能新增，检查和写盘在同一把锁内，外部预检不能替代此处。
			const entry = findMemoryEntry(next, { conceptId, title, kind });
			if (!entry || (body.createOnly === true && raw.entries.some(item => item.id === entry.id))) {
				throw new LearnerMemoryStorageError("已有同一条学习记忆，未覆盖原记录。", 409);
			}
			return { memory: writeLearnerMemory(next), id: entry.id };
		});
		const memory = viewLearnerMemory(saved.memory);
		const entry = memory.entries.find(item => item.id === saved.id);
		if (!entry) return errorJson("学习记忆已更新，请核对最新记录。", 409);
		return Response.json({ ok: true, entry, memory }, { status: 201 });
	} catch (error) {
		return storageFailure(error);
	}
}

export async function PUT(request: Request) {
	const denied = publicDemoDenied();
	if (denied) return denied;
	const body = await request.json().catch(() => null) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return errorJson("请求内容不是有效的 JSON。");
	}
	if (body.entries !== undefined && !Array.isArray(body.entries)) {
		return errorJson("entries 必须是数组。");
	}
	if (body.profile !== undefined && !isRecord(body.profile)) {
		return errorJson("profile 必须是对象。");
	}
	if (body.expectedProfile !== undefined && !isRecord(body.expectedProfile)) {
		return errorJson("expectedProfile 必须是对象。");
	}
	if (body.profile !== undefined && !validateProfileInput(body.profile)) {
		return errorJson("profile 中的字段必须是文本。");
	}
	if (body.expectedProfile !== undefined && !validateProfileInput(body.expectedProfile)) {
		return errorJson("expectedProfile 中的字段必须是文本。");
	}

	const rawEntries = Array.isArray(body.entries) ? body.entries : [];
	const seenIds = new Set<string>();
	for (const raw of rawEntries) {
		if (!isRecord(raw)) return errorJson("entries 中的条目必须是对象。");
		if (raw.id !== undefined) {
			if (typeof raw.id !== "string" || !raw.id.trim()) return errorJson("条目 id 无效。");
			if (seenIds.has(raw.id)) return errorJson("entries 中不能包含重复的 id。");
			seenIds.add(raw.id);
			if (typeof raw.updatedAt !== "string" || !raw.updatedAt.trim()) {
				return errorJson("更新已有记忆必须提供原始 updatedAt。");
			}
			const invalid = validateEntryFields(raw, false);
			if (invalid) return errorJson(invalid);
		} else {
			const invalid = validateEntryFields(raw, true);
			if (invalid) return errorJson(invalid);
		}
	}

	try {
		const outcome = withLearnerMemoryLock((): MemoryMutationOutcome => {
			const raw = readLearnerMemory({ raw: true });
			const byId = new Map(raw.entries.map((entry) => [entry.id, entry]));
			// 先做完整条件检查，确保任何一条冲突都不会造成部分写入或复活。
			for (const rawEntry of rawEntries) {
				const item = rawEntry as Record<string, unknown>;
				if (item.id === undefined) continue;
				const existing = byId.get(item.id as string);
				if (!existing) {
					return { ok: false, error: "这条记忆不存在或已被删除，已刷新为最新记录。", memory: raw };
				}
				if (existing.updatedAt !== item.updatedAt) {
					return { ok: false, error: "这条记忆已被其他设备更新，请查看最新内容后再保存。", memory: raw };
				}
			}
			// 只有相对用户起初看到的档案发生变化才冲突，其他条目的变化不影响档案保存。
			if (body.profile !== undefined && body.expectedProfile !== undefined) {
				if (!sameProfile(raw.profile, normalizeLearnerProfile(body.expectedProfile))) {
					return { ok: false, error: "学习档案已被其他设备更新，请查看最新内容后再保存。", memory: raw };
				}
			}

			let staged = raw;
			let changed = false;

			if (body.profile !== undefined) {
				const nextProfile = normalizeLearnerProfile(body.profile);
				if (!sameProfile(staged.profile, nextProfile)) {
					const now = nextLearnerMemoryTimestamp(staged);
					staged = { ...staged, profile: nextProfile, updatedAt: now };
					changed = true;
				}
			}

			for (const rawEntry of rawEntries) {
				const item = rawEntry as Record<string, unknown>;
				if (item.id === undefined) continue;
				const existing = staged.entries.find((entry) => entry.id === item.id)!;
				const kind = item.kind !== undefined ? item.kind as LearnerMemoryKind : existing.kind;
				const title = item.title !== undefined
					? normalizeFieldText(item.title as string, 80)
					: existing.title;
				const detail = item.detail !== undefined
					? normalizeFieldText(item.detail as string, 1200)
					: existing.detail;
				const contentChanged = kind !== existing.kind
					|| normalizeMemoryTitle(title) !== normalizeMemoryTitle(existing.title)
					|| detail !== existing.detail;
				if (!contentChanged) continue;
				const now = nextLearnerMemoryTimestamp(staged);
				const updated: LearnerMemoryEntry = {
					...existing,
					kind,
					title,
					detail,
					updatedAt: now,
					// 改内容时旧状态进入审计历史，新状态标记为学习者确认；
					// 只保留服务端持久化字段，忽略请求伪造的证据、历史或视图标记。
					source: "learner",
					confirmedByLearner: true,
					evidence: undefined,
					history: [
						...(existing.history ?? []),
						createMemoryRevision(existing, now, "updated", existing.id),
					],
				};
				staged = {
					...staged,
					updatedAt: now,
					entries: staged.entries.map((entry) => entry.id === existing.id ? updated : entry),
				};
				changed = true;
			}

			for (const rawEntry of rawEntries) {
				const item = rawEntry as Record<string, unknown>;
				if (item.id !== undefined) continue;
				const now = nextLearnerMemoryTimestamp(staged);
				const input = newEntryInput(item, 0.65);
				staged = upsertMemoryEntry(memoryForConceptUpdate(staged, input.conceptId), input, now);
				changed = true;
			}

			if (!changed) return { ok: true, memory: raw };
			return { ok: true, memory: writeLearnerMemory(staged) };
		});
		if (!outcome.ok) {
			return Response.json({ error: outcome.error, memory: viewLearnerMemory(outcome.memory) }, { status: 409 });
		}
		return Response.json({ memory: viewLearnerMemory(outcome.memory) });
	} catch (error) {
		return storageFailure(error);
	}
}

export async function DELETE(request: Request) {
	const denied = publicDemoDenied();
	if (denied) return denied;
	const params = new URL(request.url).searchParams;
	const id = params.get("id");
	try {
		if (!id) return Response.json({ memory: clearLearnerMemory() });
		const expectedUpdatedAt = params.get("updatedAt");
		if (expectedUpdatedAt === null) {
			// 旧删除请求不带快照参数时保持原有按 id 删除语义。
			return Response.json({ memory: deleteLearnerMemoryEntry(id) });
		}
		if (!expectedUpdatedAt) return errorJson("updatedAt 无效。");
		const outcome = withLearnerMemoryLock((): MemoryMutationOutcome => {
			const raw = readLearnerMemory({ raw: true });
			const existing = raw.entries.find((entry) => entry.id === id);
			if (!existing) {
				return { ok: false, error: "这条记忆不存在或已被删除，已刷新为最新记录。", memory: raw };
			}
			if (existing.updatedAt !== expectedUpdatedAt) {
				return { ok: false, error: "这条记忆已被其他设备更新，请查看最新内容后再删除。", memory: raw };
			}
			const saved = writeLearnerMemory(removeLearnerMemoryEntry(raw, id, nextLearnerMemoryTimestamp(raw)));
			return { ok: true, memory: saved };
		});
		if (!outcome.ok) {
			return Response.json({ error: outcome.error, memory: viewLearnerMemory(outcome.memory) }, { status: 409 });
		}
		return Response.json({ memory: viewLearnerMemory(outcome.memory) });
	} catch (error) {
		return storageFailure(error);
	}
}
