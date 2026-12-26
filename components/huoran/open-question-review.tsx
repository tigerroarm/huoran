"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	Loader2Icon,
	MessageSquareTextIcon,
	RefreshCwIcon,
} from "lucide-react";
import { HostMarkdown } from "@/components/host-markdown";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatTimestamp } from "./review-model";

/** 与并行后端 GET /api/huoran/learning/reflections 对齐的最小结构契约。 */
export interface PracticeReflection {
	id: string;
	chatId: string;
	title: string;
	at: number;
	statement: string;
	response: string;
	verdict: string;
	solution: string;
	outcome: string;
	missClass?: string;
	topics: string[];
}

export interface PracticeReflectionPage {
	items: PracticeReflection[];
	nextCursor?: string;
}

export const REFLECTION_API_PATH = "/api/huoran/learning/reflections";
export const REFLECTION_PAGE_LIMIT = 20;
export const REFLECTION_MAX_LIMIT = 50;

/** 只映射已确认的结果语义；未知值不展示原始英文枚举。 */
export const REFLECTION_OUTCOME_LABEL: Record<string, string> = {
	solved: "已解出",
	solvedWithHints: "借助提示解出",
	movedOn: "已进入下一题",
	surrendered: "已放弃",
	dismissed: "已结束",
};

/** missClass 的中文解释只服务于过程回顾，不等同于选择题掌握判定。 */
export const REFLECTION_MISS_CLASS_LABEL: Record<string, string> = {
	cue: "没找到切入点",
	discrimination: "相近概念辨析出错",
	execution: "思路对但执行出错",
	careless: "粗心失误",
	structural: "原有理解本身有误",
};

const LONG_MARKDOWN_THRESHOLD = 240;

/** 构造回顾分页请求：默认 20 条，limit 上限 50，cursor 原样编码。 */
export function buildReflectionsUrl({
	limit = REFLECTION_PAGE_LIMIT,
	cursor,
}: { limit?: number; cursor?: string } = {}): string {
	const requested = Number.isFinite(limit) ? Math.trunc(limit) : REFLECTION_PAGE_LIMIT;
	const safeLimit = Math.min(REFLECTION_MAX_LIMIT, Math.max(1, requested));
	const params = new URLSearchParams();
	params.set("limit", String(safeLimit));
	if (cursor && cursor.length > 0) params.set("cursor", cursor);
	return `${REFLECTION_API_PATH}?${params.toString()}`;
}

function readText(value: unknown): string {
	return typeof value === "string" ? value : "";
}

function normalizeReflectionPage(raw: unknown): PracticeReflectionPage {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error("开放题回顾数据格式有误，请稍后重试。");
	}
	const record = raw as Record<string, unknown>;
	if (!Array.isArray(record.items)) {
		throw new Error("开放题回顾数据格式有误，请稍后重试。");
	}
	const items = record.items.map((entry, index) => {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			throw new Error(`第 ${index + 1} 条开放题回顾数据格式有误，请稍后重试。`);
		}
		const item = entry as Record<string, unknown>;
		if (typeof item.id !== "string" || item.id.length === 0) {
			throw new Error(`第 ${index + 1} 条开放题回顾缺少记录编号，请稍后重试。`);
		}
		const topics = Array.isArray(item.topics)
			? item.topics
					.filter((topic): topic is string => typeof topic === "string")
					.map((topic) => topic.trim())
					.filter((topic) => topic.length > 0)
			: [];
		return {
			id: item.id,
			chatId: readText(item.chatId),
			title: readText(item.title),
			at: typeof item.at === "number" && Number.isFinite(item.at) ? item.at : 0,
			statement: readText(item.statement),
			response: readText(item.response),
			verdict: readText(item.verdict),
			solution: readText(item.solution),
			outcome: readText(item.outcome),
			missClass:
				typeof item.missClass === "string" && item.missClass.length > 0
					? item.missClass
					: undefined,
			topics,
		};
	});
	const nextCursor =
		typeof record.nextCursor === "string" && record.nextCursor.length > 0
			? record.nextCursor
			: undefined;
	return { items, nextCursor };
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
	try {
		const body = (await response.json()) as { error?: unknown };
		if (typeof body?.error === "string" && body.error.trim().length > 0) {
			return body.error.trim();
		}
	} catch {
		// 非 JSON 错误体回退到默认中文提示
	}
	return fallback;
}

export async function fetchPracticeReflections({
	cursor,
	limit = REFLECTION_PAGE_LIMIT,
	fetchImpl = fetch,
}: {
	cursor?: string;
	limit?: number;
	fetchImpl?: typeof fetch;
} = {}): Promise<PracticeReflectionPage> {
	const response = await fetchImpl(buildReflectionsUrl({ limit, cursor }), {
		method: "GET",
		cache: "no-store",
	});
	if (!response.ok) {
		const message = await readErrorMessage(response, "暂时无法读取开放题回顾，请稍后重试。");
		throw new Error(message);
	}
	let raw: unknown;
	try {
		raw = await response.json();
	} catch {
		throw new Error("开放题回顾返回了无法识别的内容，请稍后重试。");
	}
	return normalizeReflectionPage(raw);
}

function mergeReflectionItems(
	existing: readonly PracticeReflection[],
	incoming: readonly PracticeReflection[],
): PracticeReflection[] {
	const seen = new Set(existing.map((item) => item.id));
	const merged = [...existing];
	for (const item of incoming) {
		if (seen.has(item.id)) continue;
		seen.add(item.id);
		merged.push(item);
	}
	return merged;
}

function formatDateTime(at: number): string | undefined {
	if (!Number.isFinite(at)) return undefined;
	try {
		return new Date(at).toISOString();
	} catch {
		return undefined;
	}
}

function ExpandableMarkdown({
	text,
	emptyText,
	testId,
}: {
	text: string;
	emptyText: string;
	testId: string;
}) {
	const [expanded, setExpanded] = useState(false);
	const value = text.trim();
	if (value.length === 0) {
		return (
			<p data-testid={testId} className="mt-1 text-sm text-[var(--text-muted)]">
				{emptyText}
			</p>
		);
	}
	const long = value.length > LONG_MARKDOWN_THRESHOLD || value.split("\n").length > 5;
	return (
		<div data-testid={testId} className="mt-1">
			{/* 外层必须是块级 div：HostMarkdown 自身会输出段落/列表，避免非法 p 嵌套 */}
			<div
				data-testid={`${testId}-content`}
				inert={long && !expanded ? true : undefined}
				className={cn(
					"lh-prose min-w-0 break-words text-base text-[var(--text-primary)]",
					long && !expanded && "max-h-36 overflow-hidden",
				)}
			>
				<HostMarkdown text={text} />
			</div>
			{long && (
				<Button
					type="button"
					variant="ghost"
					size="sm"
					aria-expanded={expanded}
					data-testid={`${testId}-toggle`}
					className="mt-1 min-h-11 px-0 text-[var(--text-secondary)] sm:min-h-8"
					onClick={() => setExpanded((open) => !open)}
				>
					{expanded ? (
						<ChevronUpIcon className="size-3.5" aria-hidden="true" />
					) : (
						<ChevronDownIcon className="size-3.5" aria-hidden="true" />
					)}
					{expanded ? "收起" : "展开全文"}
				</Button>
			)}
		</div>
	);
}

export function ReflectionCard({ item }: { item: PracticeReflection }) {
	const outcomeLabel = REFLECTION_OUTCOME_LABEL[item.outcome] ?? "";
	const missLabel = item.missClass ? (REFLECTION_MISS_CLASS_LABEL[item.missClass] ?? "") : "";
	const topics = item.topics.map((topic) => topic.trim()).filter((topic) => topic.length > 0);
	const trimmedChatId = item.chatId.trim();
	const chatHref =
		trimmedChatId && trimmedChatId !== "." && trimmedChatId !== ".."
			? `/chat/${encodeURIComponent(item.chatId)}`
			: null;
	const title = item.title.trim() || "开放题回顾";
	const dateTime = formatDateTime(item.at);

	return (
		<article
			data-testid={`reflection-card-${item.id}`}
			className="min-w-0 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-5 md:p-6"
		>
			<header className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--border-hairline)] pb-3.5">
				<div className="min-w-0 space-y-1.5">
					<div className="flex min-w-0 flex-wrap items-center gap-2">
						<h2
							data-testid={`reflection-title-${item.id}`}
							className="min-w-0 break-words text-sm font-semibold text-[var(--text-primary)]"
						>
							{title}
						</h2>
						{outcomeLabel && (
							<span
								data-testid={`reflection-outcome-${item.id}`}
								className="inline-flex shrink-0 items-center rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)]"
							>
								{outcomeLabel}
							</span>
						)}
					</div>
					{topics.length > 0 && (
						<div className="flex flex-wrap items-center gap-1.5" aria-label="涉及知识点">
							{topics.map((topic, index) => (
								<span
									key={`${topic}-${index}`}
									data-testid={`reflection-topic-${item.id}-${index}`}
									className="rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-xs text-[var(--text-secondary)]"
								>
									{topic}
								</span>
							))}
						</div>
					)}
				</div>
				<time
					dateTime={dateTime}
					data-testid={`reflection-time-${item.id}`}
					className="lh-tabular shrink-0 font-mono text-xs text-[var(--text-muted)]"
				>
					{formatTimestamp(item.at)}
				</time>
			</header>

			<div className="mt-4 space-y-3.5">
				<section>
					<h3 className="text-xs font-semibold text-[var(--text-secondary)]">原题</h3>
					<ExpandableMarkdown
						text={item.statement}
						emptyText="原题内容暂缺。"
						testId={`reflection-statement-${item.id}`}
					/>
				</section>

				<section>
					<h3 className="text-xs font-semibold text-[var(--text-secondary)]">我的作答</h3>
					<ExpandableMarkdown
						text={item.response}
						emptyText="当时没有留下文字作答。"
						testId={`reflection-response-${item.id}`}
					/>
					{missLabel && (
						<p
							data-testid={`reflection-miss-${item.id}`}
							className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[var(--semantic-stuck)]"
						>
							<AlertCircleIcon className="size-3.5 shrink-0" aria-hidden="true" />
							卡点：{missLabel}
						</p>
					)}
				</section>

				<section className="border-t border-[var(--border-hairline)] pt-3">
					<h3 className="text-xs font-semibold text-[var(--text-secondary)]">老师评语</h3>
					<ExpandableMarkdown
						text={item.verdict}
						emptyText="老师没有留下文字评语。"
						testId={`reflection-verdict-${item.id}`}
					/>
				</section>

				<section className="border-t border-[var(--border-hairline)] pt-3">
					<h3 className="text-xs font-semibold text-[var(--text-secondary)]">已揭晓解法</h3>
					<ExpandableMarkdown
						text={item.solution}
						emptyText="这次回顾没有提供解法文本。"
						testId={`reflection-solution-${item.id}`}
					/>
				</section>
			</div>

			<footer className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-4">
				{chatHref ? (
					<Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-9">
						<Link
							href={chatHref}
							data-testid={`reflection-continue-${item.id}`}
						>
							<MessageSquareTextIcon className="size-3.5" aria-hidden="true" />
							回到原对话继续练
						</Link>
					</Button>
				) : (
					<span className="text-xs text-[var(--text-muted)]">原对话信息暂缺，暂时无法返回。</span>
				)}
			</footer>
		</article>
	);
}

export function OpenQuestionReview({ fetchImpl }: { fetchImpl?: typeof fetch }) {
	const [items, setItems] = useState<PracticeReflection[]>([]);
	const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
	const [loading, setLoading] = useState(true);
	const [loadingMore, setLoadingMore] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
	const requestSeqRef = useRef(0);

	const loadFirstPage = useCallback(async () => {
		const seq = ++requestSeqRef.current;
		setLoading(true);
		setError(null);
		setLoadMoreError(null);
		try {
			const page = await fetchPracticeReflections({ fetchImpl });
			if (seq !== requestSeqRef.current) return;
			setItems(page.items);
			setNextCursor(page.nextCursor);
		} catch (caught) {
			if (seq !== requestSeqRef.current) return;
			setItems([]);
			setNextCursor(undefined);
			setError(
				caught instanceof Error && caught.message
					? caught.message
					: "加载开放题回顾失败，请稍后重试。",
			);
		} finally {
			if (seq === requestSeqRef.current) setLoading(false);
		}
	}, [fetchImpl]);

	useEffect(() => {
		void loadFirstPage();
		return () => {
			requestSeqRef.current += 1;
		};
	}, [loadFirstPage]);

	const handleLoadMore = async () => {
		if (!nextCursor || loadingMore) return;
		const cursor = nextCursor;
		const seq = ++requestSeqRef.current;
		setLoadingMore(true);
		setLoadMoreError(null);
		try {
			const page = await fetchPracticeReflections({ cursor, fetchImpl });
			if (seq !== requestSeqRef.current) return;
			setItems((prev) => mergeReflectionItems(prev, page.items));
			setNextCursor(page.nextCursor);
		} catch (caught) {
			if (seq !== requestSeqRef.current) return;
			setLoadMoreError(
				caught instanceof Error && caught.message
					? caught.message
					: "加载更多开放题回顾失败，请稍后重试。",
			);
		} finally {
			if (seq === requestSeqRef.current) setLoadingMore(false);
		}
	};

	return (
		<section
			data-testid="reflections-view"
			aria-label="开放题回顾"
			className="space-y-4"
		>
			<p className="max-w-4xl text-xs leading-relaxed text-[var(--text-muted)]">
				仅回顾你在聊天刷题中已提交并揭晓解法的开放题；老师评语记录当次过程，不作为选择题的客观掌握判定。
			</p>

			{loading && items.length === 0 ? (
				<div
					role="status"
					data-testid="reflections-loading"
					className="flex items-center gap-2 py-10 text-sm text-[var(--text-secondary)]"
				>
					<Loader2Icon className="size-4 animate-spin text-[var(--text-muted)]" aria-hidden="true" />
					<p>正在读取开放题回顾…</p>
				</div>
			) : error ? (
				<div role="alert" data-testid="reflections-load-error" className="max-w-xl py-6">
					<h2 className="flex items-center gap-2 text-lg font-semibold text-[var(--text-primary)]">
						<AlertCircleIcon className="size-5 text-[var(--semantic-stuck)]" aria-hidden="true" />
						无法加载开放题回顾
					</h2>
					<p className="mt-2 break-words text-sm text-[var(--text-secondary)]">{error}</p>
					<Button
						type="button"
						variant="outline"
						data-testid="reflections-retry"
						className="mt-4 min-h-11 sm:min-h-9"
						onClick={() => void loadFirstPage()}
					>
						<RefreshCwIcon className="size-4" aria-hidden="true" /> 重试
					</Button>
				</div>
			) : items.length === 0 ? (
				<div data-testid="reflections-empty-state" className="max-w-xl py-6">
					<h2 className="font-ui text-xl font-semibold text-[var(--text-primary)]">
						还没有开放题回顾
					</h2>
					<p className="mt-1.5 text-sm leading-relaxed text-[var(--text-secondary)]">
						在聊天刷题里提交并揭晓解法的开放题，会留在这里供你回看。
					</p>
					<Button asChild className="mt-5 min-h-11 sm:min-h-9">
						<Link href="/chat/new?mode=practice" data-testid="reflections-goto-practice">
							<MessageSquareTextIcon className="size-4" aria-hidden="true" /> 去聊天刷题
						</Link>
					</Button>
				</div>
			) : (
				<>
					<div className="max-w-4xl space-y-4" data-testid="reflections-list">
						{items.map((item) => (
							<ReflectionCard key={item.id} item={item} />
						))}
					</div>
					{loadMoreError && (
						<div
							role="alert"
							data-testid="reflections-load-more-error"
							className="flex max-w-4xl flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3.5 py-2.5 text-sm text-[var(--semantic-stuck)]"
						>
							<span className="break-words">{loadMoreError}</span>
							<Button
								type="button"
								variant="outline"
								size="sm"
								data-testid="reflections-load-more-retry"
								className="min-h-11 sm:min-h-9"
								disabled={loadingMore}
								onClick={() => void handleLoadMore()}
							>
								<RefreshCwIcon className="size-3.5" aria-hidden="true" /> 重试
							</Button>
						</div>
					)}
					{nextCursor && !loadMoreError && (
						<div className="flex max-w-4xl justify-center">
							<Button
								type="button"
								variant="outline"
								data-testid="reflections-load-more"
								className="min-h-11 sm:min-h-9"
								disabled={loadingMore}
								onClick={() => void handleLoadMore()}
							>
								{loadingMore && <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />}
								{loadingMore ? "正在加载更多…" : "加载更多"}
							</Button>
						</div>
					)}
				</>
			)}
		</section>
	);
}
