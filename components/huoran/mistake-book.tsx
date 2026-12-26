"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	BookOpenIcon,
	CompassIcon,
	Loader2Icon,
	RefreshCwIcon,
	SearchIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { LearningSnapshot, PracticeQuestion } from "@/src/core";
import { cn } from "@/lib/utils";
import {
	fetchLearningSnapshot,
	resolveClientTimeZone,
	sendLearningCommand,
} from "./review-api";
import { isTrulyEmptySnapshot } from "./review-model";
import {
	buildMistakeViewItems,
	countMistakeStatuses,
	filterMistakeItems,
	type MistakeFilterState,
	type MistakeStatusFilter,
} from "./mistake-model";
import { MistakeCard } from "./mistake-card";

export interface MistakeBookProps {
	initialFilter?: Partial<MistakeFilterState>;
	initialSnapshot?: LearningSnapshot;
	fetchImpl?: typeof fetch;
}

const STATUS_TABS: { key: MistakeStatusFilter; label: string }[] = [
	{ key: "all", label: "全部错题" },
	{ key: "open", label: "待解决" },
	{ key: "resolved", label: "已解决" },
];

/**
 * 豁然 · 错题本工作台。
 * - 默认按解决状态、课程、知识点和关键词筛选，未解决置顶
 * - 每条错题在未主动展开前严格避免泄题，并支持页内零密钥重练或生成变式（先 generate 再 start）
 * - 真空态明确引导前往 /courses 或 /demo
 */
export function MistakeBook({
	initialFilter = {},
	initialSnapshot,
	fetchImpl,
}: MistakeBookProps) {
	const [timeZone] = useState<string>(() => resolveClientTimeZone());
	const [snapshot, setSnapshot] = useState<LearningSnapshot | null>(initialSnapshot ?? null);
	const [loading, setLoading] = useState<boolean>(!initialSnapshot);
	const [loadError, setLoadError] = useState<string | null>(null);

	const [filter, setFilter] = useState<MistakeFilterState>({
		status: initialFilter.status ?? "all",
		courseId: initialFilter.courseId ?? "",
		topicId: initialFilter.topicId ?? "",
		query: initialFilter.query ?? "",
	});

	const loadSnapshot = useCallback(async () => {
		setLoading(true);
		setLoadError(null);
		try {
			const data = await fetchLearningSnapshot({
				timeZone,
				minutes: 10,
				fetchImpl,
			});
			setSnapshot(data);
			return data;
		} catch (error) {
			setLoadError(error instanceof Error ? error.message : "无法读取错题本，请稍后重试。");
			return null;
		} finally {
			setLoading(false);
		}
	}, [timeZone, fetchImpl]);

	useEffect(() => {
		if (initialSnapshot) return;
		void loadSnapshot();
		// 仅首次挂载拉取，避免重复请求
	}, []);

	const allItems = useMemo(
		() => (snapshot ? buildMistakeViewItems(snapshot) : []),
		[snapshot],
	);
	const statusCounts = useMemo(() => countMistakeStatuses(allItems), [allItems]);
	const filteredItems = useMemo(
		() => filterMistakeItems(allItems, filter),
		[allItems, filter],
	);

	// 仅展示当前课程范围内有错题记录的知识点，减少无效噪音
	const availableTopics = useMemo(() => {
		const map = new Map<string, { id: string; title: string; count: number }>();
		for (const item of allItems) {
			if (filter.courseId && item.course?.id !== filter.courseId) continue;
			const id = item.mistake.question.topicId;
			const existing = map.get(id);
			if (existing) {
				existing.count += 1;
			} else {
				map.set(id, { id, title: item.topicTitle, count: 1 });
			}
		}
		return [...map.values()];
	}, [allItems, filter.courseId]);

	/** 先 generate 生成变式题，再刷新快照返回新题对象，交给 MistakeCard 自动 start。 */
	const handleGenerateVariant = async (
		question: PracticeQuestion,
	): Promise<PracticeQuestion | null> => {
		const result = await sendLearningCommand(
			{
				action: "generate",
				topicId: question.topicId,
				variantOf: question.id,
			},
			fetchImpl,
		);
		if (!result.questionId) {
			throw new Error("服务端未返回新变式题编号，请重试。");
		}
		const fresh = await loadSnapshot();
		if (!fresh) return null;
		const created = fresh.questions.find((q) => q.id === result.questionId);
		if (!created) {
			throw new Error("已生成变式题，但未能从最新题库读到题干，请刷新后重试。");
		}
		return created;
	};

	const handlePracticeAnswered = () => {
		// 重练或变式作答后后台刷新快照，实时同步“已解决”状态与复习历史
		void fetchLearningSnapshot({ timeZone, minutes: 10, fetchImpl })
			.then((fresh) => setSnapshot(fresh))
			.catch(() => {
				// 主作答已落库，静默忽略后台刷新失败
			});
	};

	if (loading && !snapshot) {
		return (
			<div className="mt-8 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-10 text-center" role="status">
				<Loader2Icon className="mx-auto size-5 animate-spin text-[var(--text-muted)]" />
				<p className="mt-3 text-sm text-[var(--text-secondary)]">正在读取错题记录…</p>
			</div>
		);
	}

	if (loadError && !snapshot) {
		return (
			<div
				role="alert"
				data-testid="mistakes-load-error"
				className="mt-8 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-8 text-center"
			>
				<AlertCircleIcon className="mx-auto size-6 text-[var(--semantic-stuck)]" />
				<h2 className="mt-3 text-lg font-semibold text-[var(--text-primary)]">无法加载错题本</h2>
				<p className="mx-auto mt-2 max-w-md text-sm text-[var(--text-secondary)]">{loadError}</p>
				<Button type="button" className="mt-5 min-h-11 sm:min-h-9" onClick={() => void loadSnapshot()}>
					<RefreshCwIcon className="size-4" /> 重新加载
				</Button>
			</div>
		);
	}

	// 真空态：尚无任何课程或题目，引导前往 /courses 或 /demo
	if (snapshot && isTrulyEmptySnapshot(snapshot)) {
		return (
			<section
				data-testid="mistakes-empty-state"
				className="mt-8 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-6 py-12 text-center md:py-16"
			>
				<CompassIcon className="mx-auto size-7 text-[var(--text-muted)]" />
				<h2 className="font-title mt-4 text-xl font-semibold text-[var(--text-primary)]">
					还没有课程与错题记录
				</h2>
				<p className="mx-auto mt-2.5 max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
					去新建一门课程，或者直接打开演示课程做几道题；每道答错的题都会带着你的思路和错因沉淀在这里。
				</p>
				<div className="mt-6 flex flex-wrap items-center justify-center gap-3">
					<Button asChild className="min-h-11 sm:min-h-9">
						<Link href="/courses" data-testid="mistakes-goto-courses">
							<BookOpenIcon className="size-4" /> 去创建课程
						</Link>
					</Button>
					<Button asChild variant="outline" className="min-h-11 sm:min-h-9">
						<Link href="/demo" data-testid="mistakes-goto-demo">
							体验演示课程
						</Link>
					</Button>
				</div>
			</section>
		);
	}

	if (!snapshot) return null;

	const resetFilters = () =>
		setFilter({ status: "all", courseId: "", topicId: "", query: "" });

	return (
		<div className="mt-8 grid gap-8 lg:grid-cols-[264px_minmax(0,1fr)]">
			{/* 左侧筛选栏：状态、课程、知识点 */}
			<aside className="space-y-5 lg:sticky lg:top-6 lg:self-start">
				<section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
					<h2 className="font-title text-base font-semibold text-[var(--text-primary)]">
						按状态筛选
					</h2>
					<div className="mt-3 space-y-1" role="group" aria-label="按解决状态筛选错题">
						{STATUS_TABS.map((tab) => {
							const active = filter.status === tab.key;
							return (
								<button
									key={tab.key}
									type="button"
									aria-pressed={active}
									data-testid={`mistakes-filter-${tab.key}`}
									onClick={() => setFilter((prev) => ({ ...prev, status: tab.key }))}
									className={cn(
										"flex min-h-11 w-full items-center justify-between rounded-lg px-3 py-2 text-sm transition-colors sm:min-h-9",
										active
											? "bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)]"
											: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
									)}
								>
									<span>{tab.label}</span>
									<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
										{statusCounts[tab.key]}
									</span>
								</button>
							);
						})}
					</div>
				</section>

				{snapshot.courses.length > 0 && (
					<section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
						<label
							htmlFor="mistakes-course-filter"
							className="font-title block text-base font-semibold text-[var(--text-primary)]"
						>
							按课程筛选
						</label>
						<select
							id="mistakes-course-filter"
							data-testid="mistakes-course-select"
							value={filter.courseId}
							onChange={(event) =>
								setFilter((prev) => ({
									...prev,
									courseId: event.target.value,
									topicId: "",
								}))
							}
							className="mt-3 min-h-11 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus-visible:border-[var(--accent-primary)] sm:min-h-9"
						>
							<option value="">全部课程</option>
							{snapshot.courses.map((course) => (
								<option key={course.id} value={course.id}>
									{course.title}
								</option>
							))}
						</select>
					</section>
				)}

				{availableTopics.length > 0 && (
					<section className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
						<h2 className="font-title text-base font-semibold text-[var(--text-primary)]">
							对应知识点
						</h2>
						<div className="mt-3 space-y-1">
							<button
								type="button"
								aria-pressed={filter.topicId === ""}
								onClick={() => setFilter((prev) => ({ ...prev, topicId: "" }))}
								className={cn(
									"flex min-h-11 w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition-colors sm:min-h-9",
									filter.topicId === ""
										? "bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)]"
										: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
								)}
							>
								<span>全部知识点</span>
								<span className="lh-tabular font-mono text-xs text-[var(--text-muted)]">
									{availableTopics.reduce((sum, t) => sum + t.count, 0)}
								</span>
							</button>
							{availableTopics.map((topic) => {
								const active = filter.topicId === topic.id;
								return (
									<button
										key={topic.id}
										type="button"
										aria-pressed={active}
										data-testid={`mistakes-topic-filter-${topic.id}`}
										onClick={() => setFilter((prev) => ({ ...prev, topicId: topic.id }))}
										className={cn(
											"flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors sm:min-h-9",
											active
												? "bg-[var(--bg-canvas)] font-medium text-[var(--text-primary)]"
												: "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]",
										)}
									>
										<span className="truncate">{topic.title}</span>
										<span className="lh-tabular shrink-0 font-mono text-xs text-[var(--text-muted)]">
											{topic.count}
										</span>
									</button>
								);
							})}
						</div>
					</section>
				)}

				<div className="px-1">
					<Button asChild variant="outline" className="min-h-11 w-full sm:min-h-9">
						<Link href="/review">回到今日复习</Link>
					</Button>
				</div>
			</aside>

			{/* 右侧主区：搜索条 + 错题卡片流 */}
			<section className="min-w-0 space-y-5">
				<div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-hairline)] pb-4">
					<div className="relative min-w-0 flex-1">
						<SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[var(--text-muted)]" />
						<Input
							value={filter.query}
							aria-label="搜索错题"
							data-testid="mistakes-search-input"
							placeholder="搜索原题、知识点或错因…"
							onChange={(event) =>
								setFilter((prev) => ({ ...prev, query: event.target.value }))
							}
							className="min-h-11 pl-9 sm:min-h-9"
						/>
					</div>
					<p className="text-xs text-[var(--text-secondary)]">
						显示 <span className="lh-tabular font-mono font-semibold text-[var(--text-primary)]">{filteredItems.length}</span> /{" "}
						<span className="lh-tabular font-mono">{allItems.length}</span> 条
					</p>
				</div>

				{allItems.length === 0 ? (
					<div
						data-testid="mistakes-none-yet"
						className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-6 py-12 text-center"
					>
						<h2 className="font-title text-lg font-semibold text-[var(--text-primary)]">
							目前还没有错题记录
						</h2>
						<p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
							继续在今日复习里做题，答错的题目会自动收集到这里，方便按知识点集中攻克。
						</p>
						<div className="mt-5 flex justify-center">
							<Button asChild className="min-h-11 sm:min-h-9">
								<Link href="/review">去今日复习</Link>
							</Button>
						</div>
					</div>
				) : filteredItems.length === 0 ? (
					<div
						data-testid="mistakes-filtered-empty"
						className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-6 py-12 text-center"
					>
						<p className="text-sm text-[var(--text-secondary)]">当前筛选条件下没有匹配的错题。</p>
						<Button
							type="button"
							variant="outline"
							className="mt-4 min-h-11 sm:min-h-9"
							onClick={resetFilters}
						>
							重置筛选条件
						</Button>
					</div>
				) : (
					<div className="space-y-4" data-testid="mistakes-list">
						{filteredItems.map((item) => (
							<MistakeCard
								key={item.mistake.question.id}
								item={item}
								onGenerateVariant={handleGenerateVariant}
								onPracticeAnswered={handlePracticeAnswered}
								fetchImpl={fetchImpl}
							/>
						))}
					</div>
				)}
			</section>
		</div>
	);
}
