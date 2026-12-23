"use client";

import { useMemo, useState } from "react";
import { CheckIcon, PlusIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import {
	LEARNER_MEMORY_KINDS,
	MEMORY_KIND_LABEL,
	type LearnerMemory,
	type LearnerMemoryEntry,
	type LearnerMemoryKind,
	type LearnerProfile,
} from "@/src/core";

const KIND_ORDER: LearnerMemoryKind[] = ["misconception", "weakness", "goal", "preference", "strength", "episode"];

const KIND_TONE: Record<LearnerMemoryKind, { dot: string; bg: string; text: string }> = {
	misconception: { dot: "var(--lh-error)", bg: "color-mix(in srgb, var(--lh-error) 12%, transparent)", text: "var(--lh-error)" },
	weakness: { dot: "var(--lh-clay)", bg: "var(--lh-clay-soft)", text: "var(--lh-clay-deep)" },
	goal: { dot: "var(--lh-gold)", bg: "var(--lh-gold-soft)", text: "var(--lh-gold)" },
	preference: { dot: "var(--lh-green)", bg: "var(--lh-green-soft)", text: "var(--lh-green-deep)" },
	strength: { dot: "var(--lh-accent)", bg: "color-mix(in srgb, var(--lh-accent) 12%, transparent)", text: "var(--lh-accent)" },
	episode: { dot: "var(--muted-foreground)", bg: "color-mix(in srgb, var(--muted-foreground) 12%, transparent)", text: "var(--muted-foreground)" },
};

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
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	const [adding, setAdding] = useState(false);
	const [draft, setDraft] = useState({ kind: "weakness" as LearnerMemoryKind, title: "", detail: "" });
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editDraft, setEditDraft] = useState({ kind: "weakness" as LearnerMemoryKind, title: "", detail: "" });
	const [actionError, setActionError] = useState<string | null>(null);

	const grouped = useMemo(() => {
		return KIND_ORDER
			.map((kind) => ({ kind, entries: memory.entries.filter((entry) => entry.kind === kind) }))
			.filter((group) => group.entries.length > 0);
	}, [memory.entries]);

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
			entries: memory.entries.map((item) => item.id === entry.id
				? { ...item, kind: editDraft.kind, title, detail, updatedAt: new Date().toISOString() }
				: item),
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
			entries: [...memory.entries, {
				kind: draft.kind,
				title,
				detail,
				confidence: 0.8,
				sourceChatId: undefined,
			}],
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
		if (!window.confirm("清空所有学习记忆？讲义和聊天记录不受影响。")) return;
		const response = await fetch(API, { method: "DELETE" });
		if (response.ok) {
			const data = await response.json() as { memory?: LearnerMemory };
			if (data.memory) setMemory(data.memory);
			return;
		}
		setActionError("记忆没有清空。");
	};

	return (
		<div className="grid gap-10 pt-10 lg:grid-cols-[300px_minmax(0,1fr)]">
			<aside className="space-y-6">
				<section className="lh-card p-5">
					<h2 className="text-[13px] font-medium tracking-wide text-foreground">学习档案</h2>
					<p className="mt-1 text-[12px] leading-5 text-muted-foreground">只填必要信息，讲法会自动调整。</p>
					<div className="mt-5 space-y-3">
						<ProfileField label="怎么称呼你" value={profile.name} placeholder="可留空" onChange={(name) => setProfile({ ...profile, name })} />
						<ProfileField label="现在在学什么" value={profile.stage} placeholder="高二 / 大一 / 考研…" onChange={(stage) => setProfile({ ...profile, stage })} />
						<ProfileField label="教材或考区" value={profile.region} placeholder="人教版 / 上海高考…" onChange={(region) => setProfile({ ...profile, region })} />
						<ProfileField label="最近的目标" value={profile.examGoal} placeholder="期中、四级、专业课…" onChange={(examGoal) => setProfile({ ...profile, examGoal })} />
					</div>
					<button
						type="button"
						onClick={() => void persistProfile()}
						disabled={saving}
						className="mt-5 inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-foreground px-3 py-2 text-[12.5px] text-background transition-opacity hover:opacity-88 disabled:opacity-50"
					>
						{saved ? <CheckIcon className="size-3.5" /> : null}
						{saved ? "已保存" : saving ? "保存中…" : "保存档案"}
					</button>
				</section>

				<section className="rounded-2xl border border-border/70 bg-card/40 p-5">
					<p className="text-[12px] leading-6 text-muted-foreground">
						记忆会跟着你走，但不会替你做判断。每条都能改、能删；模型每轮只读到压缩后的画像。
						{actionError && <span className="mt-2 block text-[var(--lh-error)]">{actionError}</span>}
					</p>
					<button
						type="button"
						onClick={() => void clearAll()}
						className="mt-4 inline-flex items-center gap-1.5 text-[12px] text-muted-foreground transition-colors hover:text-[var(--lh-error)]"
					>
						<RotateCcwIcon className="size-3" /> 清空全部记忆
					</button>
				</section>
			</aside>

			<section>
				<div className="flex items-end justify-between gap-4">
					<div>
						<h2 className="lh-display-soft text-[22px] text-foreground">它记住的事</h2>
						<p className="mt-1 text-[12.5px] text-muted-foreground">
							{memory.entries.length > 0 ? `共 ${memory.entries.length} 条，按重要性排列。` : "还是空的。聊过一次后再回来看看。"}
						</p>
					</div>
					<button
						type="button"
						onClick={() => setAdding((value) => !value)}
						className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-[12.5px] text-foreground transition-colors hover:border-[var(--lh-clay)]"
					>
						<PlusIcon className="size-3.5" /> 手动添加
					</button>
				</div>

				{adding && (
					<div className="lh-card mt-5 p-4">
						<div className="flex flex-wrap gap-1.5">
							{LEARNER_MEMORY_KINDS.map((kind) => (
								<button
									key={kind}
									type="button"
									onClick={() => setDraft({ ...draft, kind })}
									className={`rounded-full border px-2.5 py-1 text-[11.5px] transition-colors ${
										draft.kind === kind
											? "border-foreground/40 bg-foreground text-background"
											: "border-border text-muted-foreground hover:text-foreground"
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
							className="mt-3 w-full rounded-lg border border-border bg-background/60 px-3 py-2 text-[13px] outline-none focus:border-[var(--lh-clay)]"
						/>
						<textarea
							value={draft.detail}
							onChange={(event) => setDraft({ ...draft, detail: event.target.value })}
							placeholder="展开一点：是概念没懂，还是做题步骤卡住？"
							rows={3}
							className="mt-2 w-full resize-none rounded-lg border border-border bg-background/60 px-3 py-2 text-[13px] leading-6 outline-none focus:border-[var(--lh-clay)]"
						/>
						<div className="mt-3 flex justify-end gap-2">
							<button type="button" onClick={() => setAdding(false)} className="rounded-lg px-3 py-1.5 text-[12.5px] text-muted-foreground hover:text-foreground">
								取消
							</button>
							<button
								type="button"
								onClick={() => void add()}
								disabled={saving || !draft.title.trim() || !draft.detail.trim()}
								className="rounded-lg bg-foreground px-3 py-1.5 text-[12.5px] text-background disabled:opacity-40"
							>
								记下来
							</button>
						</div>
					</div>
				)}

				{grouped.length === 0 ? (
					<div className="mt-8 rounded-2xl border border-dashed border-border/80 px-6 py-16 text-center">
						<p className="lh-display-soft text-[18px] text-foreground/80">还没有记忆</p>
						<p className="mx-auto mt-2 max-w-[360px] text-[12.5px] leading-6 text-muted-foreground">
							去工作台问一道真正卡住你的题。说过一次“这里没懂”，下次它就会先补这里。
						</p>
					</div>
				) : (
					<div className="mt-8 space-y-9">
						{grouped.map((group) => (
							<div key={group.kind}>
								<div className="mb-3 flex items-center gap-2">
									<span className="size-1.5 rounded-full" style={{ background: KIND_TONE[group.kind].dot }} />
									<h3 className="text-[12px] tracking-[0.12em] text-muted-foreground">{MEMORY_KIND_LABEL[group.kind]}</h3>
									<span className="text-[11px] text-muted-foreground/70">{group.entries.length}</span>
								</div>
								<div className="space-y-2.5">
									{group.entries.map((entry) => (
										<article
											key={entry.id}
											className="group relative rounded-xl border border-border/70 bg-card/50 px-4 py-3.5 transition-colors hover:border-border"
										>
											{editingId === entry.id ? (
												<div>
													<div className="flex flex-wrap gap-1.5">
														{LEARNER_MEMORY_KINDS.map((kind) => (
															<button
																key={kind}
																type="button"
																onClick={() => setEditDraft({ ...editDraft, kind })}
																className={`rounded-full border px-2.5 py-1 text-[11.5px] ${editDraft.kind === kind ? "border-foreground/40 bg-foreground text-background" : "border-border text-muted-foreground"}`}
															>
																{MEMORY_KIND_LABEL[kind]}
															</button>
														))}
													</div>
													<input
														value={editDraft.title}
														onChange={(event) => setEditDraft({ ...editDraft, title: event.target.value })}
														className="mt-3 w-full rounded-lg border border-border bg-background/60 px-3 py-2 text-[13px] outline-none focus:border-[var(--lh-clay)]"
													/>
													<textarea
														value={editDraft.detail}
														onChange={(event) => setEditDraft({ ...editDraft, detail: event.target.value })}
														rows={3}
														className="mt-2 w-full resize-none rounded-lg border border-border bg-background/60 px-3 py-2 text-[13px] leading-6 outline-none focus:border-[var(--lh-clay)]"
													/>
													<div className="mt-3 flex justify-end gap-2">
														<button type="button" onClick={() => setEditingId(null)} className="rounded-lg px-3 py-1.5 text-[12.5px] text-muted-foreground">取消</button>
														<button type="button" disabled={saving || !editDraft.title.trim() || !editDraft.detail.trim()} onClick={() => void saveEdit(entry)} className="rounded-lg bg-foreground px-3 py-1.5 text-[12.5px] text-background disabled:opacity-40">保存</button>
													</div>
												</div>
											) : (
											<div className="flex items-start justify-between gap-4">
												<div className="min-w-0">
													<h4 className="text-[13.5px] font-medium text-foreground">{entry.title}</h4>
													<p className="mt-1 text-[12.5px] leading-6 text-muted-foreground">{entry.detail}</p>
													<div className="mt-2 flex flex-wrap items-center gap-2 text-[10.5px] text-muted-foreground/80">
														<span className="rounded-full px-2 py-0.5" style={{ background: KIND_TONE[entry.kind].bg, color: KIND_TONE[entry.kind].text }}>
															把握 {Math.round(entry.confidence * 100)}%
														</span>
														{entry.sourceChatId && <a href={`/chat/${entry.sourceChatId}`} className="underline underline-offset-2">来自一次学习记录</a>}
														<span>{formatDate(entry.updatedAt)}</span>
													</div>
												</div>
												<div className="flex shrink-0 items-center">
													<button
														type="button"
														aria-label={`修改：${entry.title}`}
														onClick={() => { setEditingId(entry.id); setEditDraft({ kind: entry.kind, title: entry.title, detail: entry.detail }); }}
														className="rounded-md px-2 py-1 text-[11.5px] text-muted-foreground hover:text-foreground"
													>
														修改
													</button>
													<button
														type="button"
														aria-label={`删除：${entry.title}`}
														onClick={() => void remove(entry)}
														className="rounded-md p-1.5 text-muted-foreground/50 hover:text-[var(--lh-error)]"
													>
														<Trash2Icon className="size-3.5" />
													</button>
												</div>
											</div>
											)}
										</article>
									))}
								</div>
							</div>
						))}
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
			<span className="mb-1.5 block text-[11px] tracking-[0.08em] text-muted-foreground">{label}</span>
			<input
				value={value ?? ""}
				placeholder={placeholder}
				onChange={(event) => onChange(event.target.value)}
				className="w-full rounded-lg border border-border bg-background/50 px-3 py-2 text-[12.5px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-[var(--lh-clay)]"
			/>
		</label>
	);
}

function formatDate(value: string): string {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return "";
	return new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(date);
}
