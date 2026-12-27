"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowRightIcon, BookOpenIcon, Loader2Icon, SparklesIcon, Trash2Icon, XCircleIcon } from "lucide-react";
import { ConfirmInline } from "@/components/huoran/confirm-inline";
import { Button } from "@/components/ui/button";
import type { HandbookRecord, HandbookSummary } from "@/src/core";

const IDEAS = [
	"导数为什么能表示瞬时速度",
	"电磁感应里的楞次定律怎么判断",
	"函数单调性和导数符号的关系",
	"英语定语从句什么时候必须用 which",
	"宏观经济学里的乘数效应",
];

export function HandbookStudio({ initial }: { initial: HandbookSummary[] }) {
	const router = useRouter();
	const [handbooks, setHandbooks] = useState(initial);
	const [topic, setTopic] = useState("");
	const [audience, setAudience] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [createNotice, setCreateNotice] = useState<string | null>(null);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const [confirmingId, setConfirmingId] = useState<string | null>(null);
	const composingRef = useRef(false);
	const creatingRef = useRef(false);
	const abortRef = useRef<AbortController | null>(null);
	const mountedRef = useRef(true);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
		};
	}, []);

	const create = async () => {
		const value = topic.trim();
		if (value.length < 2 || creatingRef.current) return;
		creatingRef.current = true;
		setBusy(true);
		setError(null);
		setCreateNotice(null);
		const controller = new AbortController();
		abortRef.current = controller;
		let navigated = false;
		try {
			const response = await fetch("/api/huoran/handbooks", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ topic: value, audience: audience.trim() || undefined }),
				signal: controller.signal,
			});
			const data = await response.json().catch(() => null) as {
				handbook?: Partial<HandbookRecord> & { id: string };
				error?: string;
			} | null;
			if (!mountedRef.current) return;
			if (!response.ok || !data?.handbook) {
				if (controller.signal.aborted) {
					setCreateNotice("已取消目录生成，原题已保留。");
					return;
				}
				setError(data?.error ?? "讲义没建成，再试一次。");
				return;
			}
			if (controller.signal.aborted) {
				const created = data.handbook;
				const summary: HandbookSummary = {
					id: created.id,
					title: created.title ?? value,
					topic: created.topic ?? value,
					status: created.status ?? "outline",
					chapterCount: Array.isArray(created.chapters) ? created.chapters.length : 0,
					totalChapters: Array.isArray(created.outline) ? created.outline.length : 0,
					updatedAt: created.updatedAt ?? new Date().toISOString(),
				};
				setHandbooks((current) => [summary, ...current.filter((item) => item.id !== summary.id)]);
				setCreateNotice("取消前目录已生成，已保存在下方列表，原题仍保留。");
				return;
			}
			navigated = true;
			router.push(`/handbooks/${data.handbook.id}`);
		} catch {
			if (!mountedRef.current) return;
			if (controller.signal.aborted) {
				setCreateNotice("已取消目录生成，原题已保留。");
				return;
			}
			setError("网络断了，讲义没建成。");
		} finally {
			if (abortRef.current === controller) abortRef.current = null;
			if (!navigated) {
				creatingRef.current = false;
				if (mountedRef.current) setBusy(false);
			}
		}
	};

	const cancelCreate = () => {
		const controller = abortRef.current;
		if (controller && !controller.signal.aborted) {
			controller.abort();
		}
	};

	const remove = async (id: string) => {
		setDeleteError(null);
		try {
			const response = await fetch(`/api/huoran/handbooks/${id}`, { method: "DELETE" });
			const data = await response.json().catch(() => null) as { deleted?: boolean; error?: string } | null;
			if (!mountedRef.current) return;
			if (!response.ok || data?.deleted === false) {
				setDeleteError(data?.error ?? "删除讲义失败，原讲义仍保留。");
				return;
			}
			setHandbooks((current) => current.filter((item) => item.id !== id));
		} catch {
			if (!mountedRef.current) return;
			setDeleteError("网络断了，删除讲义失败，原讲义仍保留。");
		}
	};

	return (
		<>
			<section className="grid gap-8 pt-8 lg:grid-cols-[minmax(0,1fr)_300px]">
				<div>
					<div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-2.5 transition-colors focus-within:border-[var(--border-strong)]">
						<div className="flex items-center gap-2 px-3 pt-2">
							<SparklesIcon className="size-4 text-[var(--accent-primary)]" />
							<span className="text-[12.5px] font-medium text-[var(--text-muted)]">新讲义</span>
						</div>
						<textarea
							value={topic}
							onChange={(event) => {
								setTopic(event.target.value);
								if (error) setError(null);
								if (createNotice) setCreateNotice(null);
							}}
							disabled={busy}
							onCompositionStart={() => {
								composingRef.current = true;
							}}
							onCompositionEnd={() => {
								composingRef.current = false;
							}}
							onKeyDown={(event) => {
								// IME 组词或确认候选时 Enter 保持输入法默认行为，不建讲义。
								if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
								if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
									event.preventDefault();
									void create();
								}
							}}
							rows={3}
							placeholder="想弄懂哪一章？写具体一点，比如：导数为什么能表示瞬时速度。"
							className="mt-2 w-full resize-none bg-transparent px-3 py-2 text-[16px] leading-[1.68] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] disabled:opacity-60"
						/>
						<div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] px-2 pb-1.5 pt-2.5">
							<input
								type="text"
								value={audience}
								onChange={(event) => {
									setAudience(event.target.value);
									if (error) setError(null);
								}}
								disabled={busy}
								placeholder="给谁看？（可留空）高二 / 大一 / 考研"
								className="min-w-[180px] flex-1 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-[13.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] disabled:opacity-60"
							/>
							{busy && (
								<Button type="button" variant="outline" size="sm" onClick={cancelCreate}>
									<XCircleIcon />
									取消生成
								</Button>
							)}
							<button
								type="button"
								onClick={() => void create()}
								disabled={busy || topic.trim().length < 2}
								className="inline-flex items-center gap-2 rounded-full bg-[var(--accent-ink)] px-4.5 py-2 text-[13.5px] font-medium text-[var(--bg-canvas)] transition-opacity hover:opacity-90 disabled:opacity-35"
							>
								{busy ? <Loader2Icon className="size-4 animate-spin" /> : null}
								{busy ? "先排目录…" : "生成目录"}
								{!busy && <ArrowRightIcon className="size-4" />}
							</button>
						</div>
					</div>
					{error && (
						<p role="alert" className="mt-2 px-1 text-sm text-[var(--semantic-stuck)]">
							{error}
						</p>
					)}
					{createNotice && !error && (
						<p role="status" className="mt-2 px-1 text-sm text-[var(--text-secondary)]">
							{createNotice}
						</p>
					)}
					<div className="mt-4 flex flex-wrap gap-2">
						{IDEAS.map((idea) => (
							<button
								key={idea}
								type="button"
								disabled={busy}
								onClick={() => {
									setTopic(idea);
									setError(null);
									setCreateNotice(null);
								}}
								className="rounded-full bg-[var(--bg-elevated)] px-3.5 py-1.5 text-[13px] text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
							>
								{idea}
							</button>
						))}
					</div>
				</div>

				<aside className="rounded-[14px] bg-[var(--bg-elevated)] p-5">
					<h2 className="font-title text-[17px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
						讲义怎么长出来
					</h2>
					<ol className="mt-4 space-y-3 text-[13.5px] leading-6 text-[var(--text-secondary)]">
						<li className="flex gap-2.5">
							<span className="lh-tabular font-mono text-[12px] font-medium text-[var(--accent-primary)]">01</span>
							<span>先排目录：五到七章，只解决具体困惑。</span>
						</li>
						<li className="flex gap-2.5">
							<span className="lh-tabular font-mono text-[12px] font-medium text-[var(--accent-primary)]">02</span>
							<span>一章一章写，每章落盘，中途退出也能接着来。</span>
						</li>
						<li className="flex gap-2.5">
							<span className="lh-tabular font-mono text-[12px] font-medium text-[var(--accent-primary)]">03</span>
							<span>每章带检查题和记忆卡，支持打印与导出 Markdown。</span>
						</li>
					</ol>
					<p className="lh-tabular mt-5 border-t border-[var(--border-hairline)] pt-4 font-mono text-[12px] text-[var(--text-muted)]">
						{handbooks.length > 0 ? `当前共有 ${handbooks.length} 本讲义` : "还没有讲义，从上方输入主题开始"}
					</p>
				</aside>
			</section>

			<section className="pt-12">
				<div className="flex items-end justify-between border-b border-[var(--border-hairline)] pb-4">
					<div>
						<h2 className="font-title text-[24px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
							我的讲义
						</h2>
						<p className="mt-1 text-[13.5px] text-[var(--text-secondary)]">按最近修改排序。</p>
					</div>
					<span className="lh-tabular font-mono text-[12.5px] text-[var(--text-muted)]">
						{handbooks.length} 册
					</span>
				</div>

				{deleteError && (
					<p
						role="alert"
						data-testid="handbook-list-error"
						className="mt-4 rounded-lg border border-[var(--semantic-stuck)]/40 bg-[var(--semantic-stuck-bg)] px-4 py-2.5 text-sm text-[var(--semantic-stuck)]"
					>
						{deleteError}
					</p>
				)}

				{handbooks.length === 0 ? (
					<div className="mt-6 rounded-[14px] bg-[var(--bg-elevated)] px-6 py-16 text-center">
						<BookOpenIcon className="mx-auto size-5 text-[var(--text-muted)]" />
						<p className="mt-3 text-[14.5px] text-[var(--text-secondary)]">第一本讲义，会从你刚写的那句话开始。</p>
					</div>
				) : (
					<div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
						{handbooks.map((handbook, index) => {
							const ratio = handbook.totalChapters > 0 ? handbook.chapterCount / handbook.totalChapters : 0;
							const pct = Math.round(ratio * 100);
							const failed = handbook.status === "failed";
							const complete = !failed && (handbook.status === "ready" || (handbook.totalChapters > 0 && handbook.chapterCount >= handbook.totalChapters));
							const accentColor = failed
								? "var(--semantic-stuck)"
								: complete
									? "var(--semantic-mastered)"
									: "var(--accent-primary)";
							return (
								<article
									key={handbook.id}
									className="group relative flex flex-col overflow-hidden rounded-[14px] bg-[var(--bg-elevated)] p-6 transition-colors hover:bg-[var(--bg-hover)]"
								>
									<div className="absolute inset-x-0 top-0 h-[3px] bg-[var(--border-hairline)]">
										<div
											className="h-full transition-[width] duration-300"
											style={{ width: `${pct}%`, backgroundColor: accentColor }}
										/>
									</div>

									<div className="flex items-start justify-between gap-3">
										<span className="lh-tabular font-mono text-[12px] font-medium text-[var(--text-muted)]">
											{String(index + 1).padStart(2, "0")} · {failed ? "上次未完成" : complete ? "已完成" : "未完成"}
										</span>
										<ConfirmInline
											trigger={<Trash2Icon className="size-4" />}
											ariaLabel={`删除 ${handbook.title}`}
											confirmLabel="确认删除"
											onOpenChange={(open) => setConfirmingId(open ? handbook.id : null)}
											triggerClassName={`rounded-full p-1 text-[var(--text-muted)] transition-opacity hover:text-[var(--semantic-stuck)] ${
												confirmingId === handbook.id ? "opacity-100" : "opacity-60 group-hover:opacity-100"
											}`}
											onConfirm={() => remove(handbook.id)}
										/>
									</div>

									<h3 className="font-title mt-3.5 line-clamp-2 text-[20px] font-semibold leading-[1.35] tracking-[-0.02em] text-[var(--text-primary)]">
										{handbook.title}
									</h3>
									<p className="mt-2 line-clamp-2 text-[13.5px] leading-6 text-[var(--text-secondary)]">
										{handbook.topic}
									</p>

									<div className="mt-auto pt-5">
										<div className="flex items-center gap-3">
											<div className="h-[3px] flex-1 overflow-hidden rounded-full bg-[var(--border-hairline)]">
												<div
													className="h-full rounded-full"
													style={{ width: `${pct}%`, backgroundColor: accentColor }}
												/>
											</div>
											<span className="lh-tabular font-mono text-[12px] text-[var(--text-secondary)]">
												{handbook.chapterCount} / {handbook.totalChapters} 章
											</span>
										</div>
										<Link
											href={`/handbooks/${handbook.id}`}
											className="mt-4 inline-flex items-center gap-1.5 text-[13.5px] font-medium text-[var(--text-primary)] transition-colors hover:text-[var(--accent-primary)]"
										>
											{failed ? "查看并重试" : complete ? "打开讲义" : "查看进度"} <ArrowRightIcon className="size-4" />
										</Link>
									</div>
								</article>
							);
						})}
					</div>
				)}
			</section>
		</>
	);
}
