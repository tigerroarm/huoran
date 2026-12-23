"use client";

import { useMemo, useState } from "react";
import { CheckIcon, PlusIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { ConfirmInline } from "@/components/huoran/confirm-inline";
import {
	LEARNER_MEMORY_KINDS,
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

	const counts = useMemo(() => {
		const stuck = memory.entries.filter((e) => e.kind === "weakness" || e.kind === "misconception").length;
		const goalPref = memory.entries.filter((e) => e.kind === "goal" || e.kind === "preference").length;
		const strength = memory.entries.filter((e) => e.kind === "strength").length;
		const episode = memory.entries.filter((e) => e.kind === "episode").length;
		return { all: memory.entries.length, stuck, goal_pref: goalPref, strength, episode };
	}, [memory.entries]);

	const filteredEntries = useMemo(() => {
		const activeFilter = FILTERS.find((item) => item.key === filter);
		if (!activeFilter?.kinds) return memory.entries;
		const allowed = new Set(activeFilter.kinds);
		return memory.entries.filter((entry) => allowed.has(entry.kind));
	}, [memory.entries, filter]);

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

	return (
		<div className="grid gap-8 pt-10 lg:grid-cols-[300px_minmax(0,1fr)]">
			{/* Left rail: Summary + filter + profile + clear */}
			<aside className="space-y-5 lg:sticky lg:top-6 lg:self-start">
				<section className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5">
					<h2 className="font-title text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
						筛选记忆
					</h2>
					<div className="mt-3 space-y-1" role="group" aria-label="按类型筛选记忆">
						{FILTERS.map((item) => {
							const active = filter === item.key;
							return (
								<button
									key={item.key}
									type="button"
									onClick={() => setFilter(item.key)}
									className={`flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-[12.5px] transition-colors ${
										active
											? "bg-[var(--bg-elevated)] font-medium text-[var(--text-primary)] ring-1 ring-inset ring-[var(--border-strong)]"
											: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
									}`}
								>
									<span>{item.label}</span>
									<span className="lh-tabular font-mono text-[11px] text-[var(--text-muted)]">
										{counts[item.key]}
									</span>
								</button>
							);
						})}
					</div>
				</section>

				<section className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5">
					<h2 className="font-title text-[16px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
						学习档案
					</h2>
					<p className="mt-1 text-[12px] leading-5 text-[var(--text-secondary)]">只填必要信息，讲法会自动调整。</p>
					<div className="mt-4 space-y-3">
						<ProfileField label="怎么称呼你" value={profile.name} placeholder="可留空" onChange={(name) => setProfile({ ...profile, name })} />
						<ProfileField label="现在在学什么" value={profile.stage} placeholder="高二 / 大一 / 考研…" onChange={(stage) => setProfile({ ...profile, stage })} />
						<ProfileField label="教材或考区" value={profile.region} placeholder="人教版 / 上海高考…" onChange={(region) => setProfile({ ...profile, region })} />
						<ProfileField label="最近的目标" value={profile.examGoal} placeholder="期中、四级、专业课…" onChange={(examGoal) => setProfile({ ...profile, examGoal })} />
					</div>
					<button
						type="button"
						onClick={() => void persistProfile()}
						disabled={saving}
						className="mt-5 inline-flex w-full items-center justify-center gap-1.5 rounded-[8px] bg-[var(--accent-ink)] px-3 py-2 text-[12.5px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-50"
					>
						{saved ? <CheckIcon className="size-3.5" /> : null}
						{saved ? "已保存" : saving ? "保存中…" : "保存档案"}
					</button>
				</section>

				<section className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
					<p className="text-[12px] leading-6 text-[var(--text-secondary)]">
						记忆会跟着你走，但不会替你做判断。每条都能改、能删；模型每轮只读到压缩后的画像。
						{actionError && (
							<span className="mt-2 block text-[var(--semantic-stuck)]">{actionError}</span>
						)}
					</p>
					{memory.entries.length > 0 && (
						<div className="mt-3 pt-3 border-t border-[var(--border-hairline)]">
							<ConfirmInline
								trigger={
									<span className="inline-flex items-center gap-1.5">
										<RotateCcwIcon className="size-3" /> 清空全部记忆
									</span>
								}
								ariaLabel="清空全部记忆"
								prompt="清空后无法恢复？"
								confirmLabel="确认清空"
								triggerClassName="inline-flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)] transition-colors hover:text-[var(--semantic-stuck)]"
								onConfirm={clearAll}
							/>
						</div>
					)}
				</section>
			</aside>

			{/* Right column: Header + add composer + tiled semantic card grid */}
			<section className="min-w-0">
				<div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-hairline)] pb-4">
					<div>
						<h2 className="font-title text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
							它记住的事
						</h2>
						<p className="mt-1 text-[12.5px] text-[var(--text-secondary)]">
							{filteredEntries.length > 0 ? (
								<>
									当前显示 <span className="lh-tabular font-mono">{filteredEntries.length}</span> /{" "}
									<span className="lh-tabular font-mono">{memory.entries.length}</span> 条，按语义分组排列。
								</>
							) : (
								"当前筛选下没有记录。"
							)}
						</p>
					</div>
					<button
						type="button"
						onClick={() => setAdding((value) => !value)}
						className="inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
					>
						<PlusIcon className="size-3.5 text-[var(--accent-primary)]" /> 手动添加
					</button>
				</div>

				{adding && (
					<div className="mt-5 rounded-[10px] border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-4">
						<div className="flex flex-wrap gap-1.5">
							{LEARNER_MEMORY_KINDS.map((kind) => (
								<button
									key={kind}
									type="button"
									onClick={() => setDraft({ ...draft, kind })}
									className={`rounded-[8px] border px-2.5 py-1 text-[11.5px] transition-colors ${
										draft.kind === kind
											? "border-[var(--accent-ink)] bg-[var(--accent-ink)] text-[var(--bg-canvas)]"
											: "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
									}`}
								>
									{MEMORY_KIND_LABEL[kind]}
								</button>
							))}
						</div>
						<input
							value={draft.title}
							onChange={(event) => setDraft({ ...draft, title: event.target.value })}
							placeholder="一句话说清，比如：分不清平均速度和瞬时速度"
							className="mt-3 w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)]"
						/>
						<textarea
							value={draft.detail}
							onChange={(event) => setDraft({ ...draft, detail: event.target.value })}
							placeholder="展开一点：是概念没懂，还是做题步骤卡住？"
							rows={3}
							className="mt-2 w-full resize-none rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] leading-6 text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)]"
						/>
						<div className="mt-3 flex justify-end gap-2">
							<button
								type="button"
								onClick={() => setAdding(false)}
								className="rounded-[8px] px-3 py-1.5 text-[12.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
							>
								取消
							</button>
							<button
								type="button"
								onClick={() => void add()}
								disabled={saving || !draft.title.trim() || !draft.detail.trim()}
								className="rounded-[8px] bg-[var(--accent-ink)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--bg-canvas)] disabled:opacity-40"
							>
								记下来
							</button>
						</div>
					</div>
				)}

				{grouped.length === 0 ? (
					<div className="mt-8 rounded-[10px] border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-6 py-16 text-center">
						<p className="font-title text-[18px] font-semibold text-[var(--text-primary)]">
							{memory.entries.length === 0 ? "还没有记忆" : "这一分类下暂时为空"}
						</p>
						<p className="mx-auto mt-2 max-w-[360px] text-[12.5px] leading-6 text-[var(--text-secondary)]">
							{memory.entries.length === 0
								? "去工作台问一道真正卡住你的题。说过一次“这里没懂”，下次它就会先补这里。"
								: "切换左侧筛选条件，或手动添加一条新的学习记忆。"}
						</p>
					</div>
				) : (
					<div className="mt-7 space-y-8">
						{grouped.map((group) => {
							const groupTone = KIND_TONE[group.kind];
							return (
								<div key={group.kind}>
									<div className="mb-3 flex items-center gap-2">
										<span className="size-2 rounded-full" style={{ backgroundColor: groupTone.accent }} />
										<h3 className="text-[12px] font-semibold tracking-[0.08em] text-[var(--text-secondary)]">
											{MEMORY_KIND_LABEL[group.kind]}
										</h3>
										<span className="lh-tabular font-mono text-[11px] text-[var(--text-muted)]">
											{group.entries.length}
										</span>
									</div>
									<div className="grid gap-3 md:grid-cols-2">
										{group.entries.map((entry) => {
											const tone = KIND_TONE[entry.kind];
											const pct = Math.max(0, Math.min(100, Math.round(entry.confidence * 100)));
											return (
												<article
													key={entry.id}
													className="flex flex-col rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 transition-colors hover:border-[var(--border-strong)]"
													style={{ borderLeftWidth: "3px", borderLeftColor: tone.accent }}
												>
													{editingId === entry.id ? (
														<div>
															<div className="flex flex-wrap gap-1.5">
																{LEARNER_MEMORY_KINDS.map((kind) => (
																	<button
																		key={kind}
																		type="button"
																		onClick={() => setEditDraft({ ...editDraft, kind })}
																		className={`rounded-[6px] border px-2 py-0.5 text-[11px] ${
																			editDraft.kind === kind
																				? "border-[var(--accent-ink)] bg-[var(--accent-ink)] text-[var(--bg-canvas)]"
																				: "border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]"
																		}`}
																	>
																		{MEMORY_KIND_LABEL[kind]}
																	</button>
																))}
															</div>
															<input
																value={editDraft.title}
																onChange={(event) => setEditDraft({ ...editDraft, title: event.target.value })}
																className="mt-3 w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
															/>
															<textarea
																value={editDraft.detail}
																onChange={(event) => setEditDraft({ ...editDraft, detail: event.target.value })}
																rows={3}
																className="mt-2 w-full resize-none rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] leading-6 text-[var(--text-primary)] outline-none focus:border-[var(--accent-primary)]"
															/>
															<div className="mt-3 flex justify-end gap-2">
																<button
																	type="button"
																	onClick={() => setEditingId(null)}
																	className="rounded-[8px] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
																>
																	取消
																</button>
																<button
																	type="button"
																	disabled={saving || !editDraft.title.trim() || !editDraft.detail.trim()}
																	onClick={() => void saveEdit(entry)}
																	className="rounded-[8px] bg-[var(--accent-ink)] px-3 py-1.5 text-[12px] font-medium text-[var(--bg-canvas)] disabled:opacity-40"
																>
																	保存
																</button>
															</div>
														</div>
													) : (
														<>
															<div className="flex items-start justify-between gap-2">
																<span
																	className="inline-flex items-center rounded-[6px] px-1.5 py-0.5 text-[10.5px] font-medium"
																	style={{ backgroundColor: tone.bg, color: tone.text }}
																>
																	{MEMORY_KIND_LABEL[entry.kind]}
																</span>
																<span className="lh-tabular font-mono text-[10.5px] text-[var(--text-muted)]">
																	{formatDate(entry.updatedAt)}
																</span>
															</div>

															<h4 className="mt-2.5 text-[13.5px] font-semibold leading-[1.45] text-[var(--text-primary)]">
																{entry.title}
															</h4>
															<p className="mt-1.5 flex-1 text-[12.5px] leading-6 text-[var(--text-secondary)]">
																{entry.detail}
															</p>

															<div className="mt-3.5">
																<div className="flex items-center justify-between text-[10.5px] text-[var(--text-muted)]">
																	<span>{entry.kind === "strength" ? "把握程度" : "记录置信度"}</span>
																	<span className="lh-tabular font-mono">{pct}%</span>
																</div>
																<div className="mt-1 h-[2px] w-full overflow-hidden rounded-full bg-[var(--border-hairline)]">
																	<div
																		className="h-full"
																		style={{ width: `${pct}%`, backgroundColor: tone.accent }}
																	/>
																</div>
															</div>

															<div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2.5">
																<div className="min-w-0">
																	{entry.sourceChatId ? (
																		<a
																			href={`/chat/${entry.sourceChatId}`}
																			className="text-[11px] text-[var(--accent-primary)] underline underline-offset-2"
																		>
																			来自学习会话
																		</a>
																	) : (
																		<span className="text-[11px] text-[var(--text-muted)]">手动/自动记录</span>
																	)}
																</div>
																<div className="flex shrink-0 items-center gap-1">
																	<button
																		type="button"
																		aria-label={`修改：${entry.title}`}
																		onClick={() => {
																			setEditingId(entry.id);
																			setEditDraft({ kind: entry.kind, title: entry.title, detail: entry.detail });
																		}}
																		className="rounded-[6px] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
																	>
																		修改
																	</button>
																	<ConfirmInline
																		trigger={<Trash2Icon className="size-3.5" />}
																		ariaLabel={`删除：${entry.title}`}
																		confirmLabel="确认删除"
																		triggerClassName="rounded-[6px] p-1.5 text-[var(--text-muted)] transition-colors hover:text-[var(--semantic-stuck)]"
																		onConfirm={() => remove(entry)}
																	/>
																</div>
															</div>
														</>
													)}
												</article>
											);
										})}
									</div>
								</div>
							);
						})}
					</div>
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
			<span className="mb-1.5 block text-[11px] font-medium tracking-[0.06em] text-[var(--text-muted)]">
				{label}
			</span>
			<input
				value={value ?? ""}
				placeholder={placeholder}
				onChange={(event) => onChange(event.target.value)}
				className="w-full rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)]"
			/>
		</label>
	);
}

function formatDate(value: string): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(date);
}
