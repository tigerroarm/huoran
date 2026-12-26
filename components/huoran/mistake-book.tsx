"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	BookOpenIcon,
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
import { OpenQuestionReview } from "./open-question-review";

export interface MistakeBookProps {
	initialFilter?: Partial<MistakeFilterState>;
	initialSnapshot?: LearningSnapshot;
	fetchImpl?: typeof fetch;
}

const STATUS_TABS: { key: MistakeStatusFilter; label: string }[] = [
	{ key: "all", label: "全部错题" },
	{ key: "open", label: "待订正" },
	{ key: "reviewing", label: "已订正·待复习" },
	{ key: "resolved", label: "已解决" },
];

type MistakeBookView = "mistakes" | "reflections";

const VIEW_TABS: { key: MistakeBookView; label: string; testId: string }[] = [
	{ key: "mistakes", label: "错题", testId: "mistakes-view-mistakes" },
	{ key: "reflections", label: "开放题回顾", testId: "mistakes-view-reflections" },
];

/**
 * 豁然 · 错题本工作台。
 * - 默认按解决状态、课程、知识点和关键词筛选，未解决置顶
 * - 每条错题在未主动展开前严格避免泄题，并支持页内零密钥重练或生成变式（先 generate 再 start）
 * - 开放题回顾作为独立视图按需加载，普通错题为空时仍可切换查看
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
	const snapshotSeqRef = useRef(0);

	const [filter, setFilter] = useState<MistakeFilterState>({
		status: initialFilter.status ?? "all",
		courseId: initialFilter.courseId ?? "",
		topicId: initialFilter.topicId ?? "",
		query: initialFilter.query ?? "",
	});
	const [view, setView] = useState<MistakeBookView>("mistakes");
	const [reflectionsMounted, setReflectionsMounted] = useState(false);

	const openView = (next: MistakeBookView) => {
		if (next === "reflections") setReflectionsMounted(true);
		setView(next);
	};

	const loadSnapshot = useCallback(async () => {
		const seq = ++snapshotSeqRef.current;
		setLoading(true);
		setLoadError(null);
		try {
			const data = await fetchLearningSnapshot({
				timeZone,
				minutes: 10,
				fetchImpl,
			});
			if (seq !== snapshotSeqRef.current) return null;
			setSnapshot(data);
			return data;
		} catch (error) {
			if (seq !== snapshotSeqRef.current) return null;
			setLoadError(error instanceof Error ? error.message : "无法读取错题本，请稍后重试。");
			return null;
		} finally {
			if (seq === snapshotSeqRef.current) setLoading(false);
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
		// 重练或变式作答后后台刷新快照，实时同步三态与复习历史；迟到响应不覆盖更新的快照。
		const seq = ++snapshotSeqRef.current;
		void fetchLearningSnapshot({ timeZone, minutes: 10, fetchImpl })
			.then((fresh) => {
				if (seq !== snapshotSeqRef.current) return;
				setSnapshot(fresh);
			})
			.catch(() => {
				// 主作答已落库，静默忽略后台刷新失败
			});
	};

	const resetFilters = () =>
		setFilter({ status: "all", courseId: "", topicId: "", query: "" });

	const viewSwitch = (
		<div
			role="group"
			aria-label="错题本视图"
			className="inline-flex flex-wrap items-center gap-1 self-start rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1"
		>
			{VIEW_TABS.map((tab) => {
				const active = view === tab.key;
				return (
					<button
						key={tab.key}
						type="button"
						aria-pressed={active}
						data-testid={tab.testId}
						onClick={() => openView(tab.key)}
						className={cn(
							"inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors sm:min-h-8",
							active
								? "bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-[var(--shadow-card)]"
								: "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
						)}
					>
						{tab.label}
					</button>
				);
			})}
		</div>
	);

	let mistakesContent: ReactNode = null;
	if (loading && !snapshot) {
		mistakesContent = (
			<div className="flex items-center gap-2 py-10 text-sm text-[var(--text-secondary)]" role="status">
				<Loader2Icon className="size-4 animate-spin text-[var(--text-muted)]" />
				<p>正在读取错题记录…</p>
			</div>
		);
	} else if (loadError && !snapshot) {
		mistakesContent = (
			<div role="alert" data-testid="mistakes-load-error" className="max-w-xl py-6">
				<h2 className="flex items-center gap-2 text-lg font-semibold text-[var(--text-primary)]">
					<AlertCircleIcon className="size-5 text-[var(--semantic-stuck)]" />
					无法加载错题本
				</h2>
				<p className="mt-2 text-sm text-[var(--text-secondary)]">{loadError}</p>
				<Button type="button" className="mt-4 min-h-11 sm:min-h-9" onClick={() => void loadSnapshot()}>
					<RefreshCwIcon className="size-4" /> 重新加载
				</Button>
			</div>
		);
	} else if (snapshot && isTrulyEmptySnapshot(snapshot)) {
		// 真空态下仍保留视图切换，普通错题为空也能进入开放题回顾
		mistakesContent = (
			<section data-testid="mistakes-empty-state" className="max-w-xl py-6">
				<h2 className="font-ui text-xl font-semibold text-[var(--text-primary)]">还没有错题</h2>
				<p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
					先去课程做题，答错的题会自动记到这里。
				</p>
				<div className="mt-5 flex flex-wrap items-center gap-3">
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
	} else if (snapshot) {
		mistakesContent = (
			<div className="space-y-4">
			{/* 顶部工具条：搜索与状态筛选先出现，任何尺寸下都不必先穿过侧栏或卡片 */}
			<div className="space-y-3 border-b border-[var(--border-hairline)] pb-4">
				<div className="flex flex-wrap items-center justify-between gap-3">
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
					<p className="lh-tabular text-xs text-[var(--text-secondary)]">
						显示 <span className="font-mono font-semibold text-[var(--text-primary)]">{filteredItems.length}</span> /{" "}
						<span className="font-mono">{allItems.length}</span> 条
					</p>
				</div>

				<div
					role="group"
					aria-label="按订正状态筛选错题"
					className="flex flex-wrap items-center gap-1 self-start rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-1"
				>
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
									"inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors sm:min-h-8",
									active
										? "bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-[var(--shadow-card)]"
										: "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
								)}
							>
								<span>{tab.label}</span>
								<span className="lh-tabular font-mono text-[var(--text-muted)]">
									{statusCounts[tab.key]}
								</span>
							</button>
						);
					})}
				</div>
			</div>

			<div className="grid gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
				{/* 主区：错题卡片流；桌面端在右，手机上先于课程/知识点筛选出现 */}
				<section className="min-w-0 lg:col-start-2 lg:row-start-1">
					{allItems.length === 0 ? (
						<div data-testid="mistakes-none-yet" className="py-8">
							<h2 className="font-ui text-lg font-semibold text-[var(--text-primary)]">
								还没有错题
							</h2>
							<p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
								在今日复习里答错的题会自动记到这里。
							</p>
							<Button asChild className="mt-5 min-h-11 sm:min-h-9">
								<Link href="/review">去今日复习</Link>
							</Button>
						</div>
					) : filteredItems.length === 0 ? (
						<div data-testid="mistakes-filtered-empty" className="py-8">
							<p className="text-sm text-[var(--text-secondary)]">当前筛选没有匹配的错题。</p>
							<Button
								type="button"
								variant="outline"
								className="mt-4 min-h-11 sm:min-h-9"
								onClick={resetFilters}
							>
								重置筛选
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

				{/* 课程与知识点筛选：合并为一个表面，桌面端在左；手机上排在错题之后 */}
				<aside aria-label="错题筛选" className="min-w-0 lg:sticky lg:top-6 lg:col-start-1 lg:row-start-1 lg:self-start">
					<div className="divide-y divide-[var(--border-hairline)] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
						{snapshot.courses.length > 0 && (
							<section className="p-4">
								<label
									htmlFor="mistakes-course-filter"
									className="block text-xs font-medium text-[var(--text-muted)]"
								>
									课程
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
									className="mt-2 min-h-11 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus-visible:border-[var(--accent-primary)] sm:min-h-9"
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
							<section className="p-4">
								<h2 className="text-xs font-medium text-[var(--text-muted)]">知识点</h2>
								<div className="mt-2 space-y-1">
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

						<div className="p-3">
							<Button asChild variant="outline" className="min-h-11 w-full sm:min-h-9">
								<Link href="/review">回到今日复习</Link>
							</Button>
						</div>
					</div>
				</aside>
			</div>
			</div>
		);
	}

	return (
		<div className="mt-6 space-y-4">
			{viewSwitch}
			{view === "mistakes" ? mistakesContent : null}
			{/* 开放题回顾独立按需加载；首次打开后保留分页状态，切换回来不重置 */}
			{reflectionsMounted && (
				<div hidden={view !== "reflections"}>
					<OpenQuestionReview fetchImpl={fetchImpl} />
				</div>
			)}
		</div>
	);
}
