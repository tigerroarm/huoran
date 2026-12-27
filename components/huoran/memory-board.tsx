"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangleIcon, CheckIcon, PlusIcon, RotateCcwIcon, Trash2Icon, XIcon } from "lucide-react";
import { ConfirmInline } from "@/components/huoran/confirm-inline";
import { Button } from "@/components/ui/button";
import {
	MEMORY_API,
	MEMORY_REQUEST_TIMEOUT_MS,
	buildEntryCreatePayload,
	buildEntryDeleteUrl,
	buildEntryEditPayload,
	buildProfileUpdatePayload,
	cloneProfile,
	formatProfileSummary,
	formatRequestError,
	isSameProfileDraft,
	requestMemory,
} from "@/components/huoran/memory-board-helpers";
import {
	LEARNER_MEMORY_KINDS,
	LEARNING_STAGE_LABEL,
	MEMORY_KIND_LABEL,
	isLearnerMemoryEntryCurrent,
	isVerifiedMastery,
	type LearnerMemory,
	type LearnerMemoryEntry,
	type LearnerMemoryKind,
	type LearnerProfile,
} from "@/src/core";

const KIND_ORDER: LearnerMemoryKind[] = ["misconception", "weakness", "goal", "preference", "strength", "episode"];

const KIND_TONE: Record<LearnerMemoryKind, { accent: string; bg: string; text: string }> = {
	misconception: {
		accent: "var(--semantic-stuck)",
		bg: "var(--semantic-stuck-bg)",
		text: "var(--semantic-stuck)",
	},
	weakness: {
		accent: "var(--semantic-stuck)",
		bg: "var(--semantic-stuck-bg)",
		text: "var(--semantic-stuck)",
	},
	strength: {
		accent: "var(--semantic-mastered)",
		bg: "var(--semantic-mastered-bg)",
		text: "var(--semantic-mastered)",
	},
	goal: {
		accent: "var(--accent-primary)",
		bg: "var(--bg-elevated)",
		text: "var(--accent-primary)",
	},
	preference: {
		accent: "var(--accent-primary)",
		bg: "var(--bg-elevated)",
		text: "var(--accent-primary)",
	},
	episode: {
		accent: "var(--border-strong)",
		bg: "var(--bg-elevated)",
		text: "var(--text-secondary)",
	},
};

type FilterKey = "all" | "stuck" | "goal_pref" | "strength" | "episode";

const FILTERS: { key: FilterKey; label: string; kinds?: LearnerMemoryKind[] }[] = [
	{ key: "all", label: "全部" },
	{ key: "stuck", label: "卡点与易错", kinds: ["misconception", "weakness"] },
	{ key: "goal_pref", label: "目标与偏好", kinds: ["goal", "preference"] },
	{ key: "strength", label: "已掌握", kinds: ["strength"] },
	{ key: "episode", label: "经历", kinds: ["episode"] },
];

interface EntryEditSession {
	id: string;
	/** 开始编辑时锁定的服务端原始 updatedAt；提交编辑必须带它，绝不用客户端时间。 */
	baseUpdatedAt: string;
	kind: LearnerMemoryKind;
	title: string;
	detail: string;
}

interface EntryEditConflict {
	entryId: string;
	kind: "updated" | "deleted";
	message: string;
	latestEntry?: LearnerMemoryEntry;
}

interface EntryDeleteConflict {
	entryId: string;
	message: string;
	latestEntry: LearnerMemoryEntry;
}

interface ProfileConflictState {
	message: string;
	latestProfile: LearnerProfile;
}

export function MemoryBoard({
	initial,
	requestTimeoutMs = MEMORY_REQUEST_TIMEOUT_MS,
}: {
	initial: LearnerMemory;
	requestTimeoutMs?: number;
}) {
	const [memory, setMemory] = useState(initial);
	// 档案草稿与开始编辑时的服务端基准分离，避免被其它接口返回的 memory 静默覆盖或误推基准。
	const [profile, setProfile] = useState<LearnerProfile>(() => cloneProfile(initial.profile));
	const [profileConflict, setProfileConflict] = useState<ProfileConflictState | null>(null);
	const [profileError, setProfileError] = useState<string | null>(null);

	const [filter, setFilter] = useState<FilterKey>("all");
	const [pendingOps, setPendingOps] = useState<string[]>([]);
	const [saved, setSaved] = useState(false);
	const [adding, setAdding] = useState(false);
	const [draft, setDraft] = useState({ kind: "weakness" as LearnerMemoryKind, title: "", detail: "" });
	const [addError, setAddError] = useState<string | null>(null);

	const [editSession, setEditSession] = useState<EntryEditSession | null>(null);
	const [editConflict, setEditConflict] = useState<EntryEditConflict | null>(null);
	const [editError, setEditError] = useState<string | null>(null);
	const [deleteConflict, setDeleteConflict] = useState<EntryDeleteConflict | null>(null);

	const [actionError, setActionError] = useState<string | null>(null);
	const [actionNotice, setActionNotice] = useState<string | null>(null);

	// 同步 ref 防止同一渲染帧内双击连发，同时保证请求返回时读取到最新的草稿与基准值。
	const pendingOpsRef = useRef<Set<string>>(new Set());
	const profileRef = useRef<LearnerProfile>(cloneProfile(initial.profile));
	const profileBaselineRef = useRef<LearnerProfile>(cloneProfile(initial.profile));
	const profileDirtyRef = useRef(false);
	const profileConflictRef = useRef<ProfileConflictState | null>(null);
	const editSessionRef = useRef<EntryEditSession | null>(null);
	const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			if (savedTimerRef.current) {
				clearTimeout(savedTimerRef.current);
				savedTimerRef.current = null;
			}
		};
	}, []);

	const isOpPending = (key: string) => pendingOps.includes(key);
	const isClearing = isOpPending("clear");
	const isProfileSaving = isOpPending("profile");
	const isAddingSaving = isOpPending("add");

	const tryBeginOp = (key: string): boolean => {
		// 清空全部进行中时阻止其它写入，且同一操作不允许并发连点。
		if (pendingOpsRef.current.has(key) || pendingOpsRef.current.has("clear")) return false;
		if (key === "clear" && pendingOpsRef.current.size > 0) return false;
		pendingOpsRef.current.add(key);
		setPendingOps([...pendingOpsRef.current]);
		return true;
	};

	const endOp = (key: string) => {
		pendingOpsRef.current.delete(key);
		if (mountedRef.current) {
			setPendingOps([...pendingOpsRef.current]);
		}
	};

	const updateEditSessionState = (next: EntryEditSession | null) => {
		editSessionRef.current = next;
		setEditSession(next);
	};

	const updateProfileConflictState = (next: ProfileConflictState | null) => {
		profileConflictRef.current = next;
		setProfileConflict(next);
	};

	/**
	 * 应用服务端返回的最新 memory：
	 * - 除非显式 syncProfile，否则只要用户有未保存档案草稿或未处理档案冲突，就绝不覆盖档案输入或推进 expectedProfile；
	 * - 若当前正在编辑的条目在最新列表中已消失，保留草稿并切到“已删除冲突”态，不让草稿消失也不静默复活。
	 */
	const applyServerMemory = (
		nextMemory: LearnerMemory,
		options?: { syncProfile?: boolean; preserveDeletedEditDraft?: boolean },
	) => {
		setMemory(nextMemory);

		if (options?.syncProfile) {
			const synced = cloneProfile(nextMemory.profile);
			profileRef.current = synced;
			profileBaselineRef.current = synced;
			setProfile(synced);
			profileDirtyRef.current = false;
			updateProfileConflictState(null);
			setProfileError(null);
		} else if (!profileDirtyRef.current && !profileConflictRef.current) {
			const synced = cloneProfile(nextMemory.profile);
			profileRef.current = synced;
			profileBaselineRef.current = synced;
			setProfile(synced);
		}

		const activeEdit = editSessionRef.current;
		if (activeEdit && options?.preserveDeletedEditDraft !== false) {
			const stillExists = nextMemory.entries.some((item) => item.id === activeEdit.id);
			if (!stillExists) {
				setEditConflict({
					entryId: activeEdit.id,
					kind: "deleted",
					message: "这条记忆已在别处删除，未自动恢复。你的草稿已保留。",
				});
			}
		}
	};

	// 服务端只读视图用 supersededByPractice / pendingConflict 标记历史练习记录与待确认记录；
	// 两者都不参与当前记忆计数或“当前待攻克”，单独分区展示。
	const activeEntries = useMemo(
		() => memory.entries.filter((entry) => isLearnerMemoryEntryCurrent(entry)),
		[memory.entries],
	);
	const pendingEntries = useMemo(
		() => memory.entries.filter((entry) => Boolean(entry.pendingConflict)),
		[memory.entries],
	);
	const previousEntries = useMemo(
		() => memory.entries.filter((entry) => Boolean(entry.supersededByPractice) && !entry.pendingConflict),
		[memory.entries],
	);

	const counts = useMemo(() => {
		const stuck = activeEntries.filter((e) => e.kind === "weakness" || e.kind === "misconception").length;
		const goalPref = activeEntries.filter((e) => e.kind === "goal" || e.kind === "preference").length;
		const strength = activeEntries.filter((e) => e.kind === "strength").length;
		const episode = activeEntries.filter((e) => e.kind === "episode").length;
		return { all: activeEntries.length, stuck, goal_pref: goalPref, strength, episode };
	}, [activeEntries]);

	const filteredEntries = useMemo(() => {
		const activeFilter = FILTERS.find((item) => item.key === filter);
		if (!activeFilter?.kinds) return activeEntries;
		const allowed = new Set(activeFilter.kinds);
		return activeEntries.filter((entry) => allowed.has(entry.kind));
	}, [activeEntries, filter]);

	const grouped = useMemo(() => {
		return KIND_ORDER
			.map((kind) => ({ kind, entries: filteredEntries.filter((entry) => entry.kind === kind) }))
			.filter((group) => group.entries.length > 0);
	}, [filteredEntries]);

	const updateProfileField = <K extends keyof LearnerProfile>(key: K, value: string) => {
		const next = { ...profileRef.current, [key]: value };
		profileRef.current = next;
		setProfile(next);
		profileDirtyRef.current = !isSameProfileDraft(next, profileBaselineRef.current);
		setSaved(false);
		setProfileError(null);
	};

	const persistProfile = async (expectedOverride?: LearnerProfile) => {
		if (!tryBeginOp("profile")) return;
		setProfileError(null);
		setActionError(null);
		const expected = expectedOverride ?? profileBaselineRef.current;
		try {
			const result = await requestMemory(
				MEMORY_API,
				{
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(buildProfileUpdatePayload(profileRef.current, expected)),
				},
				requestTimeoutMs,
			);
			if (!mountedRef.current) return;
			if (result.ok) {
				applyServerMemory(result.memory, { syncProfile: true });
				setSaved(true);
				if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
				savedTimerRef.current = setTimeout(() => {
					if (mountedRef.current) setSaved(false);
				}, 1600);
				return;
			}
			if (result.kind === "conflict") {
				// 发生档案冲突时先同步其它记忆，但绝不覆盖用户档案草稿，也不擅自推进 expectedProfile。
				updateProfileConflictState({
					message: "学习档案已在别处更新，你填写的草稿已保留。",
					latestProfile: cloneProfile(result.memory.profile),
				});
				applyServerMemory(result.memory);
				return;
			}
			setProfileError(formatRequestError(result, "档案没有保存成功。", true));
		} finally {
			endOp("profile");
		}
	};

	const adoptLatestProfile = () => {
		if (!profileConflict) return;
		const latest = cloneProfile(profileConflict.latestProfile);
		profileRef.current = latest;
		profileBaselineRef.current = latest;
		setProfile(latest);
		profileDirtyRef.current = false;
		updateProfileConflictState(null);
		setProfileError(null);
		setSaved(false);
	};

	const startEdit = (entry: LearnerMemoryEntry) => {
		updateEditSessionState({
			id: entry.id,
			baseUpdatedAt: entry.updatedAt,
			kind: entry.kind,
			title: entry.title,
			detail: entry.detail,
		});
		setEditConflict(null);
		setEditError(null);
		if (deleteConflict?.entryId === entry.id) setDeleteConflict(null);
	};

	const cancelEdit = () => {
		updateEditSessionState(null);
		setEditConflict(null);
		setEditError(null);
	};

	const saveEdit = async (expectedUpdatedAt?: string) => {
		const session = editSessionRef.current;
		if (!session) return;
		const title = session.title.trim();
		const detail = session.detail.trim();
		if (!title || !detail) return;
		const opKey = `edit:${session.id}`;
		if (!tryBeginOp(opKey)) return;
		setEditError(null);
		setActionError(null);
		// 仅提交当前单条的最小字段，updatedAt 严格采用开始编辑时（或用户明确核对后）的服务端原值。
		const payload = buildEntryEditPayload({
			id: session.id,
			updatedAt: expectedUpdatedAt ?? session.baseUpdatedAt,
			kind: session.kind,
			title,
			detail,
		});
		try {
			const result = await requestMemory(
				MEMORY_API,
				{
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(payload),
				},
				requestTimeoutMs,
			);
			if (!mountedRef.current) return;
			if (result.ok) {
				applyServerMemory(result.memory, { preserveDeletedEditDraft: false });
				updateEditSessionState(null);
				setEditConflict(null);
				return;
			}
			if (result.kind === "conflict") {
				const latestEntry = result.memory.entries.find((item) => item.id === session.id);
				applyServerMemory(result.memory, { preserveDeletedEditDraft: false });
				if (latestEntry) {
					setEditConflict({
						entryId: session.id,
						kind: "updated",
						message: "这条记忆已在别处更新，你的草稿已保留。请先核对最新版。",
						latestEntry,
					});
				} else {
					setEditConflict({
						entryId: session.id,
						kind: "deleted",
						message: "这条记忆已在别处删除，未自动恢复。你的草稿已保留。",
					});
				}
				return;
			}
			setEditError(formatRequestError(result, "这条记忆没有改成功。", true));
		} finally {
			endOp(opKey);
		}
	};

	/** 当正在编辑的条目已在别处删除时，只有学生明确点击“按新记忆重新添加”才通过 POST 新建，绝不借旧 id 复活。 */
	const recreateDeletedDraft = async () => {
		const session = editSessionRef.current;
		if (!session) return;
		const title = session.title.trim();
		const detail = session.detail.trim();
		if (!title || !detail) return;
		const opKey = `edit:${session.id}`;
		if (!tryBeginOp(opKey)) return;
		setEditError(null);
		setActionError(null);
		try {
			const result = await requestMemory(
				MEMORY_API,
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(buildEntryCreatePayload({ kind: session.kind, title, detail })),
				},
				requestTimeoutMs,
			);
			if (!mountedRef.current) return;
			if (result.ok) {
				applyServerMemory(result.memory, { preserveDeletedEditDraft: false });
				updateEditSessionState(null);
				setEditConflict(null);
				return;
			}
			if (result.kind === "conflict") {
				applyServerMemory(result.memory, { preserveDeletedEditDraft: false });
				setEditError(result.error ?? "记忆刚发生变化，你的草稿已保留，请核对后再提交。");
				return;
			}
			setEditError(formatRequestError(result, "没有重新记下这条记忆。", true));
		} finally {
			endOp(opKey);
		}
	};

	const add = async () => {
		const title = draft.title.trim();
		const detail = draft.detail.trim();
		if (!title || !detail) return;
		if (!tryBeginOp("add")) return;
		setAddError(null);
		setActionError(null);
		try {
			const result = await requestMemory(
				MEMORY_API,
				{
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(buildEntryCreatePayload({ kind: draft.kind, title, detail })),
				},
				requestTimeoutMs,
			);
			if (!mountedRef.current) return;
			if (result.ok) {
				applyServerMemory(result.memory);
				setDraft({ kind: draft.kind, title: "", detail: "" });
				setAdding(false);
				return;
			}
			if (result.kind === "conflict") {
				applyServerMemory(result.memory);
				setAddError(result.error ?? "记忆刚在别处更新，你的草稿已保留，请核对后再记下来。");
				return;
			}
			setAddError(formatRequestError(result, "这条记忆没有记下来。", true));
		} finally {
			endOp("add");
		}
	};

	const remove = async (entry: LearnerMemoryEntry) => {
		const opKey = `delete:${entry.id}`;
		if (!tryBeginOp(opKey)) return;
		setActionError(null);
		setActionNotice(null);
		try {
			// 删除必须携带原条目的 updatedAt，由服务端拦截并发更新后的误删。
			const result = await requestMemory(
				buildEntryDeleteUrl(entry.id, entry.updatedAt),
				{ method: "DELETE" },
				requestTimeoutMs,
			);
			if (!mountedRef.current) return;
			if (result.ok) {
				applyServerMemory(result.memory, { preserveDeletedEditDraft: false });
				if (deleteConflict?.entryId === entry.id) setDeleteConflict(null);
				if (editSessionRef.current?.id === entry.id) {
					updateEditSessionState(null);
					setEditConflict(null);
					setEditError(null);
				}
				return;
			}
			if (result.kind === "conflict") {
				const latestEntry = result.memory.entries.find((item) => item.id === entry.id);
				applyServerMemory(result.memory);
				if (latestEntry) {
					setDeleteConflict({
						entryId: entry.id,
						latestEntry,
						message: "这条记忆刚在别处被改过，未执行删除。请先核对最新内容。",
					});
				} else {
					if (deleteConflict?.entryId === entry.id) setDeleteConflict(null);
					setActionNotice("这条记忆已在别处删除，列表已同步为最新内容。");
				}
				return;
			}
			setActionError(formatRequestError(result, "这条记忆没有删掉。"));
		} finally {
			endOp(opKey);
		}
	};

	const clearAll = async () => {
		if (!tryBeginOp("clear")) return;
		setActionError(null);
		setActionNotice(null);
		try {
			const result = await requestMemory(MEMORY_API, { method: "DELETE" }, requestTimeoutMs);
			if (!mountedRef.current) return;
			if (result.ok) {
				applyServerMemory(result.memory, { preserveDeletedEditDraft: false });
				updateEditSessionState(null);
				setEditConflict(null);
				setEditError(null);
				setDeleteConflict(null);
				return;
			}
			if (result.kind === "conflict") {
				applyServerMemory(result.memory);
				setActionError(result.error ?? "记忆刚在别处更新，已同步为最新内容，请核对后再操作。");
				return;
			}
			setActionError(formatRequestError(result, "记忆没有清空。"));
		} finally {
			endOp("clear");
		}
	};

	const showDetachedDeletedDraft =
		editSession !== null &&
		editConflict?.kind === "deleted" &&
		editConflict.entryId === editSession.id &&
		!memory.entries.some((entry) => entry.id === editSession.id);

	const profileConflictSummary = useMemo(
		() => (profileConflict ? formatProfileSummary(profileConflict.latestProfile) : []),
		[profileConflict],
	);

	const renderCard = (entry: LearnerMemoryEntry, previous = false, pending = false) => {
		const tone = KIND_TONE[entry.kind];
		const practice = entry.supersededByPractice;
		const inactive = previous || pending;
		const confirmed = isLearnerConfirmed(entry);
		const unverifiedModelStrength = isUnverifiedModelStrength(entry);
		const isEditing = editSession?.id === entry.id;
		const entryEditBusy = isOpPending(`edit:${entry.id}`);
		const entryDeleteBusy = isOpPending(`delete:${entry.id}`);
		const activeEntryEditConflict =
			isEditing && editConflict?.entryId === entry.id && editConflict.kind === "updated"
				? editConflict
				: null;
		const activeDeleteConflict = deleteConflict?.entryId === entry.id ? deleteConflict : null;
		const badgeStyle = pending
			? { backgroundColor: "var(--semantic-stuck-bg)", color: "var(--semantic-stuck)" }
			: previous
				? { backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)" }
				: unverifiedModelStrength
					? { backgroundColor: "var(--bg-canvas)", color: "var(--text-secondary)" }
					: { backgroundColor: tone.bg, color: tone.text };
		const badgeDotColor = pending
			? "var(--semantic-stuck)"
			: previous || unverifiedModelStrength
				? "var(--border-strong)"
				: tone.accent;
		const badgeLabel = pending
			? `待确认 · ${memoryKindDisplayLabel(entry)}`
			: previous
				? `此前记录 · ${MEMORY_KIND_LABEL[entry.kind]}`
				: unverifiedModelStrength
					? "待验证 · 模型推测已会"
					: MEMORY_KIND_LABEL[entry.kind];

		return (
			<article
				key={entry.id}
				data-testid={pending ? "memory-conflict-record" : previous ? "memory-previous-record" : "memory-entry"}
				className={
					pending
						? "flex flex-col rounded-lg border border-[var(--semantic-stuck)]/35 bg-[var(--bg-canvas)] p-5"
						: previous
							? "flex flex-col rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5"
							: "flex flex-col rounded-[14px] bg-[var(--bg-elevated)] p-5 transition-colors hover:bg-[var(--bg-hover)]"
				}
			>
				{isEditing && editSession ? (
					<div>
						{activeEntryEditConflict && activeEntryEditConflict.latestEntry && (
							<div
								role="alert"
								data-testid="memory-entry-conflict"
								className="mb-3 rounded-lg border border-[var(--semantic-stuck)] bg-[var(--bg-canvas)] p-3 text-xs text-[var(--text-primary)]"
							>
								<div className="flex items-start gap-2">
									<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
									<div className="min-w-0 flex-1 space-y-2">
										<p className="font-medium leading-5 text-[var(--text-primary)]">
											{activeEntryEditConflict.message}
										</p>
										<div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 text-xs">
											<p className="font-medium text-[var(--text-secondary)]">
												当前最新值 · {MEMORY_KIND_LABEL[activeEntryEditConflict.latestEntry.kind]}
											</p>
											<p className="mt-1 font-medium text-[var(--text-primary)]">
												{activeEntryEditConflict.latestEntry.title}
											</p>
											<p className="mt-1 leading-5 text-[var(--text-secondary)]">
												{activeEntryEditConflict.latestEntry.detail}
											</p>
										</div>
										<div className="flex flex-wrap gap-2 pt-0.5">
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={entryEditBusy}
												onClick={cancelEdit}
												className="min-h-11 md:min-h-8"
											>
												采用最新版
											</Button>
											<Button
												type="button"
												variant="default"
												size="sm"
												disabled={entryEditBusy || !editSession.title.trim() || !editSession.detail.trim()}
												onClick={() => void saveEdit(activeEntryEditConflict.latestEntry!.updatedAt)}
												className="min-h-11 md:min-h-8"
											>
												{entryEditBusy ? "保存中…" : "核对后继续保存"}
											</Button>
										</div>
									</div>
								</div>
							</div>
						)}

						<div className="flex flex-wrap gap-1.5">
							{LEARNER_MEMORY_KINDS.map((kind) => (
								<button
									key={kind}
									type="button"
									disabled={entryEditBusy}
									onClick={() => updateEditSessionState({ ...editSession, kind })}
									className={`rounded-full px-2.5 py-1 text-[12px] font-medium ${
										editSession.kind === kind
											? "bg-[var(--accent-ink)] text-[var(--bg-canvas)]"
											: "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
									}`}
								>
									{MEMORY_KIND_LABEL[kind]}
								</button>
							))}
						</div>
						{pending && (
							<p className="mt-2.5 text-xs leading-5 text-[var(--text-secondary)]">
								把标题改得更具体后保存，即可转为当前记忆。
							</p>
						)}
						<input
							type="text"
							value={editSession.title}
							disabled={entryEditBusy}
							onChange={(event) => updateEditSessionState({ ...editSession, title: event.target.value })}
							className="mt-3 w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
						/>
						<textarea
							value={editSession.detail}
							disabled={entryEditBusy}
							onChange={(event) => updateEditSessionState({ ...editSession, detail: event.target.value })}
							rows={3}
							className="mt-2 w-full resize-none rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] leading-6 text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
						/>
						{editError && (
							<p role="alert" className="mt-2 text-xs leading-5 text-[var(--semantic-stuck)]">
								{editError}
							</p>
						)}
						<div className="mt-3 flex flex-wrap justify-end gap-2">
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={entryEditBusy}
								onClick={cancelEdit}
								className="min-h-11 rounded-full md:min-h-8"
							>
								取消
							</Button>
							{!activeEntryEditConflict && (
								<Button
									type="button"
									variant="default"
									size="sm"
									disabled={entryEditBusy || !editSession.title.trim() || !editSession.detail.trim()}
									onClick={() => void saveEdit()}
									className="min-h-11 rounded-full md:min-h-8"
								>
									{entryEditBusy ? "保存中…" : "保存"}
								</Button>
							)}
						</div>
					</div>
				) : (
					<>
						<div className="flex items-center justify-between gap-2">
							<span
								className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium"
								style={badgeStyle}
							>
								<span
									className="size-1.5 rounded-full"
									style={{ backgroundColor: badgeDotColor }}
								/>
								{badgeLabel}
							</span>
							<span className="lh-tabular font-mono text-[12px] text-[var(--text-muted)]">
								{formatDate(entry.updatedAt)}
							</span>
						</div>

						<h4 className="mt-3 text-[15.5px] font-semibold leading-[1.45] text-[var(--text-primary)]">
							{entry.title}
						</h4>
						<p className="mt-2 flex-1 text-[14px] leading-[1.68] text-[var(--text-secondary)]">
							{entry.detail}
						</p>

						<dl className="mt-4 grid gap-x-4 gap-y-2 border-t border-[var(--border-hairline)] pt-3 text-xs sm:grid-cols-3">
							<div className="min-w-0">
								<dt className="text-[var(--text-muted)]">来源</dt>
								<dd className="mt-0.5 font-medium text-[var(--text-primary)]">
									{memorySourceLabel(entry)}
									{entry.sourceChatId && (
										<a
											href={`/chat/${entry.sourceChatId}`}
											className="ml-1.5 inline-block font-normal text-[var(--accent-primary)] hover:underline"
										>
											来自学习会话
										</a>
									)}
								</dd>
							</div>
							<div className="min-w-0">
								<dt className="text-[var(--text-muted)]">我的确认</dt>
								<dd className="mt-0.5 font-medium text-[var(--text-primary)]">
									{inactive ? (confirmed ? "此前确认过" : "还没确认") : confirmed ? "已确认" : "还没确认"}
								</dd>
							</div>
							<div className="min-w-0">
								<dt className="text-[var(--text-muted)]">练习表现</dt>
								<dd className="mt-0.5 font-medium text-[var(--text-primary)]">
									{practiceSummary(entry)}
								</dd>
							</div>
						</dl>

						{!inactive && unverifiedModelStrength && (
							<p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">
								仅来自对话观察，尚未经你确认或独立练习验证，暂不视为稳定掌握。
							</p>
						)}
						{previous && practice?.reason && (
							<p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">
								练习记录：{practice.reason}
							</p>
						)}
						{pending && entry.pendingConflict && (
							<p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">
								{entry.pendingConflict.reason === "ambiguous_candidates"
									? "这条旧记录与其它记录名称相近，暂时无法确定归属，暂不作为当前记忆。可点击“修改”把标题改具体，或直接删除。"
									: "同一主题下保留了多条不同说法，暂不作为当前记忆。可点击“修改”整理内容，或删除不再需要的记录。"}
							</p>
						)}

						{entry.history && entry.history.length > 0 && (
							<details className="mt-3 text-xs text-[var(--text-secondary)]">
								<summary className="cursor-pointer select-none py-1 text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]">
									更早记录（{entry.history.length}）
								</summary>
								<ul className="mt-1.5 space-y-2 border-l border-[var(--border-hairline)] pl-3">
									{entry.history.map((revision, index) => (
										<li key={`${revision.id ?? "rev"}-${revision.updatedAt}-${index}`}>
											<p className="leading-5 text-[var(--text-secondary)]">
												<span className="font-medium text-[var(--text-primary)]">{revision.title}</span>
												<span className="lh-tabular ml-1.5 font-mono text-[var(--text-muted)]">
													{memoryKindDisplayLabel(revision)} · {memorySourceLabel(revision)} · {formatDate(revision.updatedAt)}
												</span>
											</p>
											<p className="mt-0.5 leading-5 text-[var(--text-muted)]">{revision.detail}</p>
										</li>
									))}
								</ul>
							</details>
						)}

						{activeDeleteConflict && (
							<div
								role="alert"
								data-testid="memory-delete-conflict"
								className="mt-3 rounded-lg border border-[var(--semantic-stuck)] bg-[var(--bg-canvas)] p-3 text-xs text-[var(--text-primary)]"
							>
								<div className="flex items-start gap-2">
									<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
									<div className="min-w-0 flex-1 space-y-2">
										<p className="font-medium leading-5">{activeDeleteConflict.message}</p>
										<div className="flex flex-wrap gap-2">
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={entryDeleteBusy}
												onClick={() => setDeleteConflict(null)}
												className="min-h-11 md:min-h-8"
											>
												保留最新版
											</Button>
											<Button
												type="button"
												variant="destructive"
												size="sm"
												disabled={entryDeleteBusy}
												onClick={() => void remove(activeDeleteConflict.latestEntry)}
												className="min-h-11 md:min-h-8"
											>
												{entryDeleteBusy ? "删除中…" : "核对后仍删除"}
											</Button>
										</div>
									</div>
								</div>
							</div>
						)}

						<div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-hairline)] pt-3">
							<button
								type="button"
								disabled={entryDeleteBusy || isClearing}
								aria-label={`修改：${entry.title}`}
								onClick={() => startEdit(entry)}
								className="min-h-11 rounded-full px-3 py-1 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40 md:min-h-0"
							>
								修改
							</button>
							<ConfirmInline
								trigger={<Trash2Icon className="size-3.5" />}
								ariaLabel={`删除：${entry.title}`}
								confirmLabel="确认删除"
								triggerClassName="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full p-1.5 text-[var(--text-muted)] transition-colors hover:text-[var(--semantic-stuck)] md:min-h-0 md:min-w-0"
								onConfirm={() => remove(entry)}
							/>
						</div>
					</>
				)}
			</article>
		);
	};

	return (
		<div className="grid gap-10 pt-10 lg:grid-cols-[296px_minmax(0,1fr)]">
			{/* Left rail: calm borderless tonal panels */}
			<aside className="space-y-6 lg:sticky lg:top-6 lg:self-start">
				<section className="rounded-[14px] bg-[var(--bg-elevated)] p-5">
					<h2 className="font-title text-[16px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
						筛选记忆
					</h2>
					<div className="mt-3.5 space-y-1" role="group" aria-label="按类型筛选记忆">
						{FILTERS.map((item) => {
							const active = filter === item.key;
							return (
								<button
									key={item.key}
									type="button"
									onClick={() => setFilter(item.key)}
									className={`flex w-full items-center justify-between rounded-[10px] px-3 py-2 text-[14px] transition-colors ${
										active
											? "bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)]"
											: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
									}`}
								>
									<span>{item.label}</span>
									<span className="lh-tabular font-mono text-[12px] text-[var(--text-muted)]">
										{counts[item.key]}
									</span>
								</button>
							);
						})}
					</div>
				</section>

				<section className="rounded-[14px] bg-[var(--bg-elevated)] p-5">
					<h2 className="font-title text-[16px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
						学习档案
					</h2>
					<p className="mt-1.5 text-[13px] leading-5 text-[var(--text-secondary)]">只填必要信息，讲法会自动调整。</p>
					<div className="mt-4 space-y-3.5">
						<ProfileField label="怎么称呼你" value={profile.name} placeholder="可留空" onChange={(name) => updateProfileField("name", name)} />
						<ProfileField label="现在在学什么" value={profile.stage} placeholder="高二 / 大一 / 考研…" onChange={(stage) => updateProfileField("stage", stage)} />
						<ProfileField label="教材或考区" value={profile.region} placeholder="人教版 / 上海高考…" onChange={(region) => updateProfileField("region", region)} />
						<ProfileField label="最近的目标" value={profile.examGoal} placeholder="期中、四级、专业课…" onChange={(examGoal) => updateProfileField("examGoal", examGoal)} />
					</div>

					{profileConflict && (
						<div
							role="alert"
							data-testid="memory-profile-conflict"
							className="mt-4 rounded-lg border border-[var(--semantic-stuck)] bg-[var(--bg-canvas)] p-3 text-xs text-[var(--text-primary)]"
						>
							<div className="flex items-start gap-2">
								<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
								<div className="min-w-0 flex-1 space-y-2">
									<p className="font-medium leading-5">{profileConflict.message}</p>
									<div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5">
										<p className="font-medium text-[var(--text-secondary)]">当前最新档案</p>
										{profileConflictSummary.length > 0 ? (
											<dl className="mt-1.5 space-y-1">
												{profileConflictSummary.map((item) => (
													<div key={item.key} className="flex justify-between gap-2">
														<dt className="shrink-0 text-[var(--text-muted)]">{item.label}</dt>
														<dd className="min-w-0 break-words text-right text-[var(--text-primary)]">{item.value}</dd>
													</div>
												))}
											</dl>
										) : (
											<p className="mt-1 text-[var(--text-muted)]">当前最新档案为空。</p>
										)}
									</div>
									<div className="flex flex-wrap gap-2">
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={isProfileSaving}
											onClick={adoptLatestProfile}
											className="min-h-11 flex-1 md:min-h-8"
										>
											采用最新版
										</Button>
										<Button
											type="button"
											variant="default"
											size="sm"
											disabled={isProfileSaving}
											onClick={() => void persistProfile(profileConflict.latestProfile)}
											className="min-h-11 flex-1 md:min-h-8"
										>
											{isProfileSaving ? "保存中…" : "核对后按我的保存"}
										</Button>
									</div>
								</div>
							</div>
						</div>
					)}

					{profileError && (
						<p role="alert" className="mt-3 text-xs leading-5 text-[var(--semantic-stuck)]">
							{profileError}
						</p>
					)}

					<Button
						type="button"
						variant="default"
						onClick={() => void persistProfile()}
						disabled={isProfileSaving || profileConflict !== null}
						className="mt-5 min-h-11 w-full md:min-h-9"
					>
						{saved ? <CheckIcon className="size-4" /> : null}
						{saved ? "已保存" : isProfileSaving ? "保存中…" : profileConflict ? "请先处理上方冲突" : "保存档案"}
					</Button>
				</section>

				<section className="px-1">
					<p className="text-[13px] leading-6 text-[var(--text-secondary)]">
						记忆会跟着你走，但不会替你做判断。每条都能改、能删；模型和讲义只读当前有效记忆。
						{actionError && (
							<span role="alert" className="mt-2 block text-[var(--semantic-stuck)]">{actionError}</span>
						)}
					</p>
					{actionNotice && (
						<div
							role="status"
							data-testid="memory-action-notice"
							className="mt-2.5 flex items-start justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-xs text-[var(--text-secondary)]"
						>
							<span className="leading-5">{actionNotice}</span>
							<button
								type="button"
								aria-label="关闭提示"
								onClick={() => setActionNotice(null)}
								className="shrink-0 rounded-sm p-1 text-[var(--text-muted)] transition-colors hover:text-[var(--text-primary)]"
							>
								<XIcon className="size-3.5" />
							</button>
						</div>
					)}
					{memory.entries.length > 0 && (
						<div className="mt-3.5 border-t border-[var(--border-hairline)] pt-3.5">
							<ConfirmInline
								trigger={
									<span className="inline-flex items-center gap-1.5">
										<RotateCcwIcon className="size-3.5" /> 清空全部记忆
									</span>
								}
								ariaLabel="清空全部记忆"
								prompt={
									pendingEntries.length > 0
										? "连同待确认和此前记录一起清空，无法恢复？"
										: "连同此前记录一起清空，无法恢复？"
								}
								confirmLabel="确认清空"
								triggerClassName="inline-flex items-center gap-1.5 text-[13px] text-[var(--text-secondary)] transition-colors hover:text-[var(--semantic-stuck)]"
								onConfirm={clearAll}
							/>
						</div>
					)}
				</section>
			</aside>

			{/* Right column: Header + add composer + calm semantic card grid */}
			<section className="min-w-0">
				<div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
					<div>
						<h2 className="font-title text-[24px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
							它记住的事
						</h2>
						<p className="mt-1.5 text-[13.5px] text-[var(--text-secondary)]">
							{filteredEntries.length > 0 ? (
								<>
									当前显示 <span className="lh-tabular font-mono">{filteredEntries.length}</span> /{" "}
									<span className="lh-tabular font-mono">{activeEntries.length}</span> 条当前记忆
									{pendingEntries.length > 0 && (
										<>
											，另有 <span className="lh-tabular font-mono">{pendingEntries.length}</span> 条待确认记录
										</>
									)}
									{previousEntries.length > 0 && (
										<>
											，另有 <span className="lh-tabular font-mono">{previousEntries.length}</span> 条此前记录
										</>
									)}
									。
								</>
							) : activeEntries.length > 0 ? (
								"当前筛选下没有记录。"
							) : previousEntries.length > 0 || pendingEntries.length > 0 ? (
								<>
									当前没有进行中的记忆，下方保留
									{pendingEntries.length > 0 && (
										<>
											{" "}<span className="lh-tabular font-mono">{pendingEntries.length}</span> 条待确认记录
										</>
									)}
									{pendingEntries.length > 0 && previousEntries.length > 0 ? " 与" : ""}
									{previousEntries.length > 0 && (
										<>
											{" "}<span className="lh-tabular font-mono">{previousEntries.length}</span> 条此前记录
										</>
									)}
									。
								</>
							) : (
								"还没有记忆。"
							)}
						</p>
					</div>
					<button
						type="button"
						onClick={() => {
							setAdding((value) => !value);
							setAddError(null);
						}}
						className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] px-4 py-2 text-[13.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)] md:min-h-0"
					>
						<PlusIcon className="size-4 text-[var(--accent-primary)]" /> 手动添加
					</button>
				</div>

				{showDetachedDeletedDraft && editSession && (
					<div
						role="alert"
						data-testid="memory-deleted-draft-conflict"
						className="mt-5 rounded-xl border border-[var(--semantic-stuck)] bg-[var(--bg-elevated)] p-4"
					>
						<div className="flex items-start gap-2.5">
							<AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-[var(--semantic-stuck)]" aria-hidden="true" />
							<div className="min-w-0 flex-1">
								<p className="text-sm font-medium text-[var(--text-primary)]">
									{editConflict?.message ?? "这条记忆已在别处删除，未自动恢复。你的草稿已保留。"}
								</p>
								<div className="mt-3 flex flex-wrap gap-1.5">
									{LEARNER_MEMORY_KINDS.map((kind) => (
										<button
											key={kind}
											type="button"
											disabled={isOpPending(`edit:${editSession.id}`)}
											onClick={() => updateEditSessionState({ ...editSession, kind })}
											className={`rounded-full px-2.5 py-1 text-xs font-medium ${
												editSession.kind === kind
													? "bg-[var(--accent-ink)] text-[var(--bg-canvas)]"
													: "bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
											}`}
										>
											{MEMORY_KIND_LABEL[kind]}
										</button>
									))}
								</div>
								<input
									type="text"
									aria-label="已删除记忆的草稿标题"
									value={editSession.title}
									disabled={isOpPending(`edit:${editSession.id}`)}
									onChange={(event) => updateEditSessionState({ ...editSession, title: event.target.value })}
									className="mt-3 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-base text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
								/>
								<textarea
									aria-label="已删除记忆的草稿内容"
									value={editSession.detail}
									disabled={isOpPending(`edit:${editSession.id}`)}
									onChange={(event) => updateEditSessionState({ ...editSession, detail: event.target.value })}
									rows={3}
									className="mt-2 w-full resize-none rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm leading-6 text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
								/>
								{editError && (
									<p role="alert" className="mt-2 text-xs leading-5 text-[var(--semantic-stuck)]">
										{editError}
									</p>
								)}
								<div className="mt-3 flex flex-wrap justify-end gap-2">
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={isOpPending(`edit:${editSession.id}`)}
										onClick={cancelEdit}
										className="min-h-11 md:min-h-8"
									>
										接受已删除
									</Button>
									<Button
										type="button"
										variant="default"
										size="sm"
										disabled={isOpPending(`edit:${editSession.id}`) || !editSession.title.trim() || !editSession.detail.trim()}
										onClick={() => void recreateDeletedDraft()}
										className="min-h-11 md:min-h-8"
									>
										{isOpPending(`edit:${editSession.id}`) ? "保存中…" : "按新记忆重新添加"}
									</Button>
								</div>
							</div>
						</div>
					</div>
				)}

				{adding && (
					<div className="mt-5 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5">
						<div className="flex flex-wrap gap-2">
							{LEARNER_MEMORY_KINDS.map((kind) => (
								<button
									key={kind}
									type="button"
									disabled={isAddingSaving}
									onClick={() => setDraft({ ...draft, kind })}
									className={`rounded-full px-3 py-1 text-[12.5px] font-medium transition-colors ${
										draft.kind === kind
											? "bg-[var(--accent-ink)] text-[var(--bg-canvas)]"
											: "bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
									}`}
								>
									{MEMORY_KIND_LABEL[kind]}
								</button>
							))}
						</div>
						<input
							type="text"
							value={draft.title}
							disabled={isAddingSaving}
							onChange={(event) => setDraft({ ...draft, title: event.target.value })}
							placeholder="一句话说清，比如：分不清平均速度和瞬时速度"
							className="mt-3.5 w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[14.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
						/>
						<textarea
							value={draft.detail}
							disabled={isAddingSaving}
							onChange={(event) => setDraft({ ...draft, detail: event.target.value })}
							placeholder="展开一点：是概念没懂，还是做题步骤卡住？"
							rows={3}
							className="mt-2.5 w-full resize-none rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[14.5px] leading-[1.65] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
						/>
						{addError && (
							<p role="alert" className="mt-2.5 text-xs leading-5 text-[var(--semantic-stuck)]">
								{addError}
							</p>
						)}
						<div className="mt-3.5 flex flex-wrap justify-end gap-2">
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={isAddingSaving}
								onClick={() => {
									setAdding(false);
									setAddError(null);
								}}
								className="min-h-11 rounded-full md:min-h-9"
							>
								取消
							</Button>
							<Button
								type="button"
								variant="default"
								size="sm"
								onClick={() => void add()}
								disabled={isAddingSaving || !draft.title.trim() || !draft.detail.trim()}
								className="min-h-11 rounded-full md:min-h-9"
							>
								{isAddingSaving ? "保存中…" : "记下来"}
							</Button>
						</div>
					</div>
				)}

				{grouped.length === 0 ? (
					activeEntries.length === 0 ? (
						previousEntries.length === 0 && pendingEntries.length === 0 ? (
							<div className="mt-8 rounded-xl bg-[var(--bg-elevated)] px-6 py-16 text-center">
								<p className="font-title text-xl font-semibold text-[var(--text-primary)]">
									还没有记忆
								</p>
								<p className="mx-auto mt-2.5 max-w-[380px] text-base leading-6 text-[var(--text-secondary)]">
									去工作台问一道真正卡住你的题。说过一次“这里没懂”，下次它就会先补这里。
								</p>
							</div>
						) : null
					) : (
						<div className="mt-8 rounded-xl bg-[var(--bg-elevated)] px-6 py-16 text-center">
							<p className="font-title text-xl font-semibold text-[var(--text-primary)]">
								这一分类下暂时为空
							</p>
							<p className="mx-auto mt-2.5 max-w-[380px] text-base leading-6 text-[var(--text-secondary)]">
								切换左侧筛选条件，或手动添加一条新的学习记忆。
							</p>
						</div>
					)
				) : (
					<div className="mt-8 space-y-9">
						{grouped.map((group) => {
							const groupTone = KIND_TONE[group.kind];
							const allUnverifiedStrength =
								group.kind === "strength" && !group.entries.some((entry) => isVerifiedMastery(entry));
							return (
								<div key={group.kind}>
									<div className="mb-3.5 flex items-center gap-2.5">
										<span
											className="size-2 rounded-full"
											style={{ backgroundColor: allUnverifiedStrength ? "var(--border-strong)" : groupTone.accent }}
										/>
										<h3 className="text-[13.5px] font-semibold text-[var(--text-secondary)]">
											{allUnverifiedStrength ? `${MEMORY_KIND_LABEL[group.kind]}（待验证）` : MEMORY_KIND_LABEL[group.kind]}
										</h3>
										<span className="lh-tabular font-mono text-[12px] text-[var(--text-muted)]">
											{group.entries.length}
										</span>
									</div>
									<div className="grid gap-4 md:grid-cols-2">
										{group.entries.map((entry) => renderCard(entry))}
									</div>
								</div>
							);
						})}
					</div>
				)}

				{pendingEntries.length > 0 && (
					<section
						data-testid="memory-conflict-section"
						className="mt-10 border-t border-[var(--border-hairline)] pt-6"
					>
						<div className="flex flex-wrap items-end justify-between gap-2">
							<div>
								<h3 className="font-title text-lg font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
									待确认记录
								</h3>
								<p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">
									这些旧记录暂时无法确定归属，暂不计入当前记忆，也不会用于回答或讲义。可点击下方“修改”把标题改具体，或直接删除不需要的记录。
								</p>
							</div>
							<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
								{pendingEntries.length} 条
							</span>
						</div>
						<div className="mt-4 grid gap-4 md:grid-cols-2">
							{pendingEntries.map((entry) => renderCard(entry, false, true))}
						</div>
					</section>
				)}

				{previousEntries.length > 0 && (
					<section
						data-testid="memory-previous-section"
						className="mt-10 border-t border-[var(--border-hairline)] pt-6"
					>
						<div className="flex flex-wrap items-end justify-between gap-2">
							<div>
								<h3 className="font-title text-lg font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
									此前记录
								</h3>
								<p className="mt-1 text-xs leading-5 text-[var(--text-secondary)]">
									已被最新练习结果更新，仅作历史练习记录保留，不再作为当前记忆，也不会用于讲义或回答；仍可查看、修改或删除。
								</p>
							</div>
							<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
								{previousEntries.length} 条
							</span>
						</div>
						<div className="mt-4 grid gap-4 md:grid-cols-2">
							{previousEntries.map((entry) => renderCard(entry, true))}
						</div>
					</section>
				)}
			</section>
		</div>
	);
}

function ProfileField({
	label,
	value,
	placeholder,
	onChange,
}: {
	label: string;
	value?: string;
	placeholder: string;
	onChange: (value: string) => void;
}) {
	return (
		<label className="block">
			<span className="mb-1.5 block text-[12.5px] font-medium text-[var(--text-secondary)]">
				{label}
			</span>
			<input
				type="text"
				value={value ?? ""}
				placeholder={placeholder}
				onChange={(event) => onChange(event.target.value)}
				className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]/40"
			/>
		</label>
	);
}

function isLearnerConfirmed(
	entry: Pick<LearnerMemoryEntry, "confirmedByLearner" | "source" | "evidence">,
): boolean {
	return entry.confirmedByLearner === true || entry.source === "learner" || entry.evidence?.source === "learner";
}

function isUnverifiedModelStrength(
	entry: Pick<LearnerMemoryEntry, "kind" | "source" | "confirmedByLearner" | "evidence">,
): boolean {
	return entry.kind === "strength" && !isVerifiedMastery(entry);
}

function memoryKindDisplayLabel(
	entry: Pick<LearnerMemoryEntry, "kind" | "source" | "confirmedByLearner" | "evidence">,
): string {
	return isUnverifiedModelStrength(entry) ? "模型推测已会" : MEMORY_KIND_LABEL[entry.kind];
}

function memorySourceLabel(
	entry: Pick<LearnerMemoryEntry, "confirmedByLearner" | "source" | "evidence">,
): string {
	if (entry.source === "answer" || entry.evidence?.source === "answer") return "练习作答";
	if (isLearnerConfirmed(entry)) return "你记下的";
	return "模型观察";
}

function practiceSummary(entry: LearnerMemoryEntry): string {
	const practice = entry.supersededByPractice;
	if (practice) {
		return `最新练习：${LEARNING_STAGE_LABEL[practice.stage]} · ${formatTimestamp(practice.at)}`;
	}
	const evidence = entry.evidence;
	if (evidence) {
		const outcome = evidence.outcome === "correct" ? "答对" : evidence.outcome === "incorrect" ? "答错" : "有练习记录";
		const at = evidence.at ? formatDate(evidence.at) : "";
		return at ? `${outcome} · ${at}` : outcome;
	}
	if (entry.source === "answer") return "有练习记录";
	return "还没有练习记录";
}

function formatDate(value: string): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(date);
}

function formatTimestamp(ms: number): string {
	if (!Number.isFinite(ms)) return "";
	const date = new Date(ms);
	if (Number.isNaN(date.getTime())) return "";
	try {
		return new Intl.DateTimeFormat("zh-CN", {
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		}).format(date);
	} catch {
		return date.toISOString().slice(0, 16).replace("T", " ");
	}
}
