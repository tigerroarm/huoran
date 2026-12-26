"use client";

import { useMemo, useState } from "react";
import { CheckIcon, PlusIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { ConfirmInline } from "@/components/huoran/confirm-inline";
import {
	LEARNER_MEMORY_KINDS,
	LEARNING_STAGE_LABEL,
	MEMORY_KIND_LABEL,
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

const API = "/api/huoran/memory";

async function save(body: Record<string, unknown>): Promise<LearnerMemory | null> {
	const response = await fetch(API, {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	if (!response.ok) return null;
	const data = await response.json() as { memory?: LearnerMemory };
	return data.memory ?? null;
}

export function MemoryBoard({ initial }: { initial: LearnerMemory }) {
	const [memory, setMemory] = useState(initial);
	const [profile, setProfile] = useState<LearnerProfile>(initial.profile);
	const [filter, setFilter] = useState<FilterKey>("all");
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [adding, setAdding] = useState(false);
	const [draft, setDraft] = useState({ kind: "weakness" as LearnerMemoryKind, title: "", detail: "" });
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editDraft, setEditDraft] = useState({ kind: "weakness" as LearnerMemoryKind, title: "", detail: "" });
	const [actionError, setActionError] = useState<string | null>(null);

	// 服务端只读视图用 supersededByPractice 标记已被练习推翻的旧结论；它们与当前记忆分开展示与计数。
	const activeEntries = useMemo(
		() => memory.entries.filter((entry) => !entry.supersededByPractice),
		[memory.entries],
	);
	const previousEntries = useMemo(
		() => memory.entries.filter((entry) => Boolean(entry.supersededByPractice)),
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

	const persistProfile = async () => {
		setSaving(true);
		setActionError(null);
		const next = await save({ profile });
		setSaving(false);
		if (next) {
			setMemory(next);
			setSaved(true);
			window.setTimeout(() => setSaved(false), 1600);
		} else {
			setActionError("档案没有保存成功。刚才填的内容还在。");
		}
	};

	const remove = async (entry: LearnerMemoryEntry) => {
		const previous = memory;
		setActionError(null);
		setMemory((current) => ({ ...current, entries: current.entries.filter((item) => item.id !== entry.id) }));
		const response = await fetch(`${API}?id=${encodeURIComponent(entry.id)}`, { method: "DELETE" });
		if (response.ok) {
			const data = await response.json() as { memory?: LearnerMemory };
			if (data.memory) setMemory(data.memory);
			return;
		}
		setMemory(previous);
		setActionError("这条记忆没有删掉。");
	};

	const saveEdit = async (entry: LearnerMemoryEntry) => {
		const title = editDraft.title.trim();
		const detail = editDraft.detail.trim();
		if (!title || !detail) return;
		setSaving(true);
		setActionError(null);
		// 更新时带回全部条目（含此前记录及其旧版本历史），避免局部视图漏存旧结论。
		const next = await save({
			entries: memory.entries.map((item) =>
				item.id === entry.id
					? { ...item, kind: editDraft.kind, title, detail, updatedAt: new Date().toISOString() }
					: item,
			),
		});
		setSaving(false);
		if (!next) {
			setActionError("这条记忆没有改成功。");
			return;
		}
		setMemory(next);
		setEditingId(null);
	};

	const add = async () => {
		const title = draft.title.trim();
		const detail = draft.detail.trim();
		if (!title || !detail) return;
		setSaving(true);
		// 新增也必须保留全部既有条目，不能把被练习推翻的旧结论丢掉。
		const next = await save({
			entries: [
				...memory.entries,
				{
					kind: draft.kind,
					title,
					detail,
					confidence: 0.8,
					sourceChatId: undefined,
				},
			],
		});
		setSaving(false);
		if (next) {
			setMemory(next);
			setDraft({ kind: draft.kind, title: "", detail: "" });
			setAdding(false);
		} else {
			setActionError("这条记忆没有记下来。");
		}
	};

	const clearAll = async () => {
		const response = await fetch(API, { method: "DELETE" });
		if (response.ok) {
			const data = await response.json() as { memory?: LearnerMemory };
			if (data.memory) setMemory(data.memory);
			return;
		}
		setActionError("记忆没有清空。");
	};

	const renderCard = (entry: LearnerMemoryEntry, previous = false) => {
		const tone = KIND_TONE[entry.kind];
		const practice = entry.supersededByPractice;
		const confirmed = isLearnerConfirmed(entry);
		return (
			<article
				key={entry.id}
				data-testid={previous ? "memory-previous-record" : "memory-entry"}
				className={
					previous
						? "flex flex-col rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5"
						: "flex flex-col rounded-[14px] bg-[var(--bg-elevated)] p-5 transition-colors hover:bg-[var(--bg-hover)]"
				}
			>
				{editingId === entry.id ? (
					<div>
						<div className="flex flex-wrap gap-1.5">
							{LEARNER_MEMORY_KINDS.map((kind) => (
								<button
									key={kind}
									type="button"
									onClick={() => setEditDraft({ ...editDraft, kind })}
									className={`rounded-full px-2.5 py-1 text-[12px] font-medium ${
										editDraft.kind === kind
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
							value={editDraft.title}
							onChange={(event) => setEditDraft({ ...editDraft, title: event.target.value })}
							className="mt-3 w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14.5px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
						/>
						<textarea
							value={editDraft.detail}
							onChange={(event) => setEditDraft({ ...editDraft, detail: event.target.value })}
							rows={3}
							className="mt-2 w-full resize-none rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] leading-6 text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
						/>
						<div className="mt-3 flex justify-end gap-2">
							<button
								type="button"
								onClick={() => setEditingId(null)}
								className="rounded-full px-3.5 py-1.5 text-[13px] text-[var(--text-secondary)] hover:bg-[var(--bg-canvas)]"
							>
								取消
							</button>
							<button
								type="button"
								disabled={saving || !editDraft.title.trim() || !editDraft.detail.trim()}
								onClick={() => void saveEdit(entry)}
								className="rounded-full bg-[var(--accent-ink)] px-4 py-1.5 text-[13px] font-medium text-[var(--bg-canvas)] disabled:opacity-40"
							>
								保存
							</button>
						</div>
					</div>
				) : (
					<>
						<div className="flex items-center justify-between gap-2">
							<span
								className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium"
								style={
									previous
										? { backgroundColor: "var(--bg-canvas)", color: "var(--text-secondary)" }
										: { backgroundColor: tone.bg, color: tone.text }
								}
							>
								<span
									className="size-1.5 rounded-full"
									style={{ backgroundColor: previous ? "var(--border-strong)" : tone.accent }}
								/>
								{previous ? `此前记录 · ${MEMORY_KIND_LABEL[entry.kind]}` : MEMORY_KIND_LABEL[entry.kind]}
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
									{previous ? (confirmed ? "此前确认过" : "还没确认") : confirmed ? "已确认" : "还没确认"}
								</dd>
							</div>
							<div className="min-w-0">
								<dt className="text-[var(--text-muted)]">练习表现</dt>
								<dd className="mt-0.5 font-medium text-[var(--text-primary)]">
									{practiceSummary(entry)}
								</dd>
							</div>
						</dl>

						{previous && practice?.reason && (
							<p className="mt-2 text-xs leading-5 text-[var(--text-muted)]">
								练习记录：{practice.reason}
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
													{MEMORY_KIND_LABEL[revision.kind]} · {formatDate(revision.updatedAt)}
												</span>
											</p>
											<p className="mt-0.5 leading-5 text-[var(--text-muted)]">{revision.detail}</p>
										</li>
									))}
								</ul>
							</details>
						)}

						<div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-hairline)] pt-3">
							<button
								type="button"
								aria-label={`修改：${entry.title}`}
								onClick={() => {
									setEditingId(entry.id);
									setEditDraft({ kind: entry.kind, title: entry.title, detail: entry.detail });
								}}
								className="rounded-full px-3 py-1 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
							>
								修改
							</button>
							<ConfirmInline
								trigger={<Trash2Icon className="size-3.5" />}
								ariaLabel={`删除：${entry.title}`}
								confirmLabel="确认删除"
								triggerClassName="rounded-full p-1.5 text-[var(--text-muted)] transition-colors hover:text-[var(--semantic-stuck)]"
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
						<ProfileField label="怎么称呼你" value={profile.name} placeholder="可留空" onChange={(name) => setProfile({ ...profile, name })} />
						<ProfileField label="现在在学什么" value={profile.stage} placeholder="高二 / 大一 / 考研…" onChange={(stage) => setProfile({ ...profile, stage })} />
						<ProfileField label="教材或考区" value={profile.region} placeholder="人教版 / 上海高考…" onChange={(region) => setProfile({ ...profile, region })} />
						<ProfileField label="最近的目标" value={profile.examGoal} placeholder="期中、四级、专业课…" onChange={(examGoal) => setProfile({ ...profile, examGoal })} />
					</div>
					<button
						type="button"
						onClick={() => void persistProfile()}
						disabled={saving}
						className="mt-5 inline-flex w-full items-center justify-center gap-1.5 rounded-[10px] bg-[var(--accent-ink)] px-3.5 py-2.5 text-[13.5px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
					>
						{saved ? <CheckIcon className="size-4" /> : null}
						{saved ? "已保存" : saving ? "保存中…" : "保存档案"}
					</button>
				</section>

				<section className="px-1">
					<p className="text-[13px] leading-6 text-[var(--text-secondary)]">
						记忆会跟着你走，但不会替你做判断。每条都能改、能删；模型和讲义只读当前有效记忆。
						{actionError && (
							<span className="mt-2 block text-[var(--semantic-stuck)]">{actionError}</span>
						)}
					</p>
					{memory.entries.length > 0 && (
						<div className="mt-3.5 border-t border-[var(--border-hairline)] pt-3.5">
							<ConfirmInline
								trigger={
									<span className="inline-flex items-center gap-1.5">
										<RotateCcwIcon className="size-3.5" /> 清空全部记忆
									</span>
								}
								ariaLabel="清空全部记忆"
								prompt="连同此前记录一起清空，无法恢复？"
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
									{previousEntries.length > 0 && (
										<>
											，另有 <span className="lh-tabular font-mono">{previousEntries.length}</span> 条此前记录
										</>
									)}
									。
								</>
							) : activeEntries.length > 0 ? (
								"当前筛选下没有记录。"
							) : previousEntries.length > 0 ? (
								<>
									当前没有进行中的记忆，下方保留{" "}
									<span className="lh-tabular font-mono">{previousEntries.length}</span> 条此前记录。
								</>
							) : (
								"还没有记忆。"
							)}
						</p>
					</div>
					<button
						type="button"
						onClick={() => setAdding((value) => !value)}
						className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bg-elevated)] px-4 py-2 text-[13.5px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
					>
						<PlusIcon className="size-4 text-[var(--accent-primary)]" /> 手动添加
					</button>
				</div>

				{adding && (
					<div className="mt-5 rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-5">
						<div className="flex flex-wrap gap-2">
							{LEARNER_MEMORY_KINDS.map((kind) => (
								<button
									key={kind}
									type="button"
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
							onChange={(event) => setDraft({ ...draft, title: event.target.value })}
							placeholder="一句话说清，比如：分不清平均速度和瞬时速度"
							className="mt-3.5 w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[14.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)]"
						/>
						<textarea
							value={draft.detail}
							onChange={(event) => setDraft({ ...draft, detail: event.target.value })}
							placeholder="展开一点：是概念没懂，还是做题步骤卡住？"
							rows={3}
							className="mt-2.5 w-full resize-none rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[14.5px] leading-[1.65] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)]"
						/>
						<div className="mt-3.5 flex justify-end gap-2">
							<button
								type="button"
								onClick={() => setAdding(false)}
								className="rounded-full px-4 py-2 text-[13.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
							>
								取消
							</button>
							<button
								type="button"
								onClick={() => void add()}
								disabled={saving || !draft.title.trim() || !draft.detail.trim()}
								className="rounded-full bg-[var(--accent-ink)] px-4.5 py-2 text-[13.5px] font-medium text-[var(--bg-canvas)] disabled:opacity-40"
							>
								记下来
							</button>
						</div>
					</div>
				)}

				{grouped.length === 0 ? (
					activeEntries.length === 0 ? (
						previousEntries.length === 0 ? (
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
							return (
								<div key={group.kind}>
									<div className="mb-3.5 flex items-center gap-2.5">
										<span className="size-2 rounded-full" style={{ backgroundColor: groupTone.accent }} />
										<h3 className="text-[13.5px] font-semibold text-[var(--text-secondary)]">
											{MEMORY_KIND_LABEL[group.kind]}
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
									已被最新练习推翻，不再作为当前记忆，也不会用于讲义或回答；仍可查看、修改或删除。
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
				className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)]"
			/>
		</label>
	);
}

function isLearnerConfirmed(entry: LearnerMemoryEntry): boolean {
	return entry.confirmedByLearner === true || entry.source === "learner" || entry.evidence?.source === "learner";
}

function memorySourceLabel(entry: LearnerMemoryEntry): string {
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
