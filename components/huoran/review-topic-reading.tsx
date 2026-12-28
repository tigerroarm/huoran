"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	BookOpenIcon,
	CheckCircle2Icon,
	Loader2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sendLearningCommand } from "./review-api";
import { materialLineExcerpt } from "@/src/core";
import {
	buildMaterialRefUrl,
	findSectionForLine,
	isMaterialRevisionTrusted,
	materialLineFocus,
	parseMaterialDocument,
	withResolvedMaterialRevision,
	type MaterialDetailResponse,
	type MaterialLineFocus,
	type MaterialReference,
	type MaterialSection,
	type ParsedMaterialDocument,
} from "./material-types";

const EXCERPT_MAX_LINES = 3;
/** 标题行与首段之间允许跳过的排版空行上限，避免跨大段空白抓到无关内容。 */
const HEADING_LEAD_BLANK_LIMIT = 3;

interface ExcerptLine {
	lineNo: number;
	content: string;
}

interface Excerpt {
	title: string;
	focus?: MaterialLineFocus;
	location: string;
	sectionTitle?: string;
	lines: ExcerptLine[];
	truncated: boolean;
	/** 锚点只是章节标题且本节没抓到正文时，不能仅凭标题就允许记录“已理解”。 */
	headingOnly: boolean;
}

type ReadingState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "ready"; excerpt: Excerpt }
	| { status: "error"; message: string; retryable: boolean };

type UnderstoodState =
	| { status: "idle" }
	| { status: "saving" }
	| { status: "saved" }
	| { status: "error"; message: string };

function formatLocation(reference: MaterialReference): string {
	return reference.page !== undefined
		? `第 ${reference.page} 页，第 ${reference.line} 行`
		: `第 ${reference.line} 行`;
}

/**
 * 只截取锚点所在的一个短段：正文锚点从引用行开始，遇到空行、下一页标记或下一节标题即停；
 * 标题锚点先保留标题，跳过标题后合理有限的空行抓到本节首段，但同样不跨页、不进入下一节。
 * 限制行数与单行显示长度，避免把下一节内容串进摘录。
 */
function buildExcerpt(
	sections: readonly MaterialSection[],
	parsed: ParsedMaterialDocument,
	anchorLine: number,
	topicTitle: string,
	focus?: MaterialLineFocus,
): { lines: ExcerptLine[]; truncated: boolean; headingOnly: boolean } {
	const nextSectionLine = sections
		.map((section) => section.line)
		.filter((line) => Number.isInteger(line) && line > anchorLine)
		.sort((a, b) => a - b)[0];
	const endLimit = Math.min(
		parsed.totalLines,
		nextSectionLine !== undefined ? Math.max(anchorLine, nextSectionLine - 1) : parsed.totalLines,
	);
	const headingAnchor = sections.some(
		(section) => section.line === anchorLine && section.title.trim().length > 0,
	);
	const lines: ExcerptLine[] = [];
	let truncated = false;
	const pushLine = (lineNo: number, raw: string) => {
		const content = materialLineExcerpt(raw, topicTitle, 160, lineNo === anchorLine ? focus : undefined);
		if (content !== raw) truncated = true;
		lines.push({ lineNo, content });
	};

	let cursor = anchorLine;
	if (headingAnchor) {
		const headingRaw = parsed.lines[anchorLine - 1] ?? "";
		if (headingRaw.trim() !== "") pushLine(anchorLine, headingRaw);
		cursor = anchorLine + 1;
		let skippedBlanks = 0;
		while (cursor <= endLimit && skippedBlanks < HEADING_LEAD_BLANK_LIMIT) {
			if (parsed.pageBreakAtLine.has(cursor)) break;
			if ((parsed.lines[cursor - 1] ?? "").trim() !== "") break;
			skippedBlanks += 1;
			cursor += 1;
		}
	}

	for (let lineNo = cursor; lineNo <= endLimit && lines.length < EXCERPT_MAX_LINES; lineNo += 1) {
		if (parsed.pageBreakAtLine.has(lineNo)) {
			if (lines.length > 0) break;
			continue;
		}
		const raw = parsed.lines[lineNo - 1] ?? "";
		if (raw.trim() === "") break;
		pushLine(lineNo, raw);
	}
	const headingOnly = headingAnchor && !lines.some((line) => line.lineNo !== anchorLine);
	return { lines, truncated, headingOnly };
}

export interface ReviewTopicReadingProps {
	topicId: string;
	topicTitle: string;
	materialRef: MaterialReference;
	/** 生成练习题进行中时禁用另一条学习动作，避免两个请求并发修改当前卡片。 */
	generating?: boolean;
	fetchImpl?: typeof fetch;
}

/**
 * 无题知识点绑定可信教材引用时的按需阅读区。
 * 约束：
 * 1. 只有学生点击“先读这一节”才读取本地资料，不调用模型、不自动出题或下结论；
 * 2. 版本、内容缺失或待核对时停止展示与高亮旧行，只给完整原文等下一步；
 * 3. 明确看过摘录后，学生可主动保存为 exploring（understood），不计掌握、不增分。
 */
export function ReviewTopicReading({
	topicId,
	topicTitle,
	materialRef,
	generating = false,
	fetchImpl,
}: ReviewTopicReadingProps) {
	const [reading, setReading] = useState<ReadingState>({ status: "idle" });
	const [understood, setUnderstood] = useState<UnderstoodState>({ status: "idle" });
	const readingSeqRef = useRef(0);
	const readingInFlightRef = useRef(false);
	const understoodSeqRef = useRef(0);
	const understoodInFlightRef = useRef(false);

	// 引用或知识点变化时作废在途请求并清空旧摘录/状态，防止迟到响应污染新内容。
	useEffect(() => {
		readingSeqRef.current += 1;
		readingInFlightRef.current = false;
		understoodSeqRef.current += 1;
		understoodInFlightRef.current = false;
		setReading({ status: "idle" });
		setUnderstood({ status: "idle" });
		return () => {
			readingSeqRef.current += 1;
			readingInFlightRef.current = false;
			understoodSeqRef.current += 1;
			understoodInFlightRef.current = false;
		};
	}, [topicId, materialRef.id, materialRef.line, materialRef.page, materialRef.revision]);

	const loadExcerpt = async () => {
		if (readingInFlightRef.current || generating) return;
		const seq = ++readingSeqRef.current;
		readingInFlightRef.current = true;
		setReading({ status: "loading" });
		try {
			const fetchFn = fetchImpl ?? fetch;
			const response = await fetchFn(`/api/huoran/materials?id=${encodeURIComponent(materialRef.id)}`);
			const data = (await response.json().catch(() => null)) as
				| (Partial<MaterialDetailResponse> & { error?: unknown })
				| null;
			if (seq !== readingSeqRef.current) return;
			if (!response.ok || !data?.material || data.material.id !== materialRef.id || typeof data.text !== "string") {
				const reason = typeof data?.error === "string" ? data.error.trim() : "";
				setReading({
					status: "error",
					message: reason
						? `${reason} 暂时无法展示摘录，请重试或打开完整原文查看。`
						: "暂时读不到这一节的摘录，请重试或打开完整原文查看。",
					retryable: true,
				});
				return;
			}
			// 普通文档的版本在详情顶层 sourceRevision，统一解析并保持媒体自身 revision 优先。
			const material = withResolvedMaterialRevision(data.material, data.sourceRevision);
			if (material.needsReview === true) {
				setReading({
					status: "error",
					message: "这份资料还在核对识别文字，暂时不能作为可信摘录；请打开完整原文核对，或直接生成练习题。",
					retryable: false,
				});
				return;
			}
			if (!isMaterialRevisionTrusted(material, materialRef.revision)) {
				setReading({
					status: "error",
					message: "资料已更新，这条引用可能已失效；不再显示旧行，请打开完整原文重新定位。",
					retryable: false,
				});
				return;
			}
			const parsed = parseMaterialDocument(data.text, material.sections ?? []);
			if (parsed.totalLines === 0) {
				setReading({
					status: "error",
					message: "原文内容缺失或为空，暂时不能展示摘录；请打开完整原文查看。",
					retryable: false,
				});
				return;
			}
			if (materialRef.line < 1 || materialRef.line > parsed.totalLines) {
				setReading({
					status: "error",
					message: "引用位置已超出当前原文范围，不再显示旧行；请打开完整原文核对。",
					retryable: false,
				});
				return;
			}
			const focus = materialRef.focus ?? materialLineFocus(parsed.lines[materialRef.line - 1] ?? "", topicTitle);
			const built = buildExcerpt(material.sections ?? [], parsed, materialRef.line, topicTitle, focus);
			if (built.lines.length === 0) {
				setReading({
					status: "error",
					message: "这一行附近没有可读文字，请打开完整原文查看。",
					retryable: false,
				});
				return;
			}
			const section = findSectionForLine(material.sections ?? [], materialRef.line);
			setReading({
				status: "ready",
				excerpt: {
					title: material.title,
					location: formatLocation(materialRef),
					focus,
					...(section?.title ? { sectionTitle: section.title } : {}),
					lines: built.lines,
					truncated: built.truncated,
					headingOnly: built.headingOnly,
				},
			});
		} catch {
			if (seq !== readingSeqRef.current) return;
			setReading({
				status: "error",
				message: "读取原文摘录失败，请重试或打开完整原文查看。",
				retryable: true,
			});
		} finally {
			if (seq === readingSeqRef.current) readingInFlightRef.current = false;
		}
	};

	const handleUnderstood = async () => {
		if (understoodInFlightRef.current || generating) return;
		// 只读到标题（本章节没有正文）时不能记录“已理解”。
		if (reading.status !== "ready" || reading.excerpt.headingOnly) return;
		const seq = ++understoodSeqRef.current;
		understoodInFlightRef.current = true;
		setUnderstood({ status: "saving" });
		try {
			await sendLearningCommand({ action: "understood", topicId }, fetchImpl);
			if (seq !== understoodSeqRef.current) return;
			setUnderstood({ status: "saved" });
		} catch (error) {
			if (seq !== understoodSeqRef.current) return;
			setUnderstood({
				status: "error",
				message: error instanceof Error ? error.message : "保存学习进度失败，请重试。",
			});
		} finally {
			if (seq === understoodSeqRef.current) understoodInFlightRef.current = false;
		}
	};

	const fullLink = (
		<Link
			href={buildMaterialRefUrl(materialRef, reading.status === "ready" ? reading.excerpt.focus : undefined)}
			data-testid="review-reading-full-link"
			className="inline-flex min-h-11 items-center text-xs font-medium text-[var(--accent-primary)] underline underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] sm:min-h-8"
		>
			查看完整原文
		</Link>
	);

	if (reading.status === "ready") {
		const { excerpt } = reading;
		return (
			<section
				aria-label="本地教材摘录"
				data-testid="review-topic-reading"
				className="mt-4 border-t border-[var(--border-hairline)] pt-4"
			>
				<div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
					<div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
						<div className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--text-secondary)]">
							<BookOpenIcon className="size-3.5 shrink-0 text-[var(--accent-primary)]" />
							<span className="font-medium text-[var(--text-primary)]">教材摘录</span>
							<span className="min-w-0 wrap-anywhere text-[var(--text-muted)]">
								{excerpt.title}
								{excerpt.sectionTitle ? ` · ${excerpt.sectionTitle}` : ""} · {excerpt.location}
							</span>
						</div>
						{fullLink}
					</div>
					<div className="border-t border-[var(--border-hairline)] px-3 py-2.5">
						<ol className="min-w-0 space-y-0.5 text-sm leading-relaxed">
							{excerpt.lines.map((line) => (
								<li
									key={line.lineNo}
									data-testid={`review-reading-line-${line.lineNo}`}
									className={cn(
										"grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-2 rounded px-1 py-0.5",
										line.lineNo === materialRef.line
											? "bg-[var(--bg-canvas)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]"
											: "text-[var(--text-secondary)]",
									)}
								>
									<span className="select-none font-mono text-xs text-[var(--text-muted)]">
										{line.lineNo}
									</span>
									<span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{line.content || " "}</span>
								</li>
							))}
						</ol>
						{excerpt.truncated && (
							<p className="mt-1.5 text-xs text-[var(--text-muted)]">片段过长已截断，可查看完整原文。</p>
						)}
					</div>
				</div>
				{excerpt.headingOnly ? (
					<p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
						这一节目前只有标题，没有可读正文；不会仅凭标题记录「开始理解」，请查看完整原文后再决定是否自测。
					</p>
				) : (
					<div className="mt-3 flex flex-wrap items-center justify-between gap-3">
						<p className="min-w-0 text-xs leading-relaxed text-[var(--text-secondary)]">
							看完这一节后，可记录为「开始理解」：只保存学习进度，不计掌握、不增加分数。
						</p>
						{understood.status === "saved" ? (
							<p
								role="status"
								data-testid="review-understood-status"
								className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--semantic-mastered)]"
							>
								<CheckCircle2Icon className="size-3.5" /> 已记录「开始理解」，可以生成练习题自测。
							</p>
						) : (
							<Button
								type="button"
								data-testid="review-understood-btn"
								className="min-h-11 sm:min-h-9"
								disabled={understood.status === "saving" || generating}
								onClick={() => void handleUnderstood()}
							>
								{understood.status === "saving" ? (
									<Loader2Icon className="size-4 animate-spin" />
								) : (
									<CheckCircle2Icon className="size-4" />
								)}
								我已理解，准备自测
							</Button>
						)}
					</div>
				)}
				{understood.status === "error" && (
					<p
						role="alert"
						data-testid="review-understood-error"
						className="mt-2 text-xs leading-relaxed text-[var(--semantic-stuck)]"
					>
						记录学习进度失败：{understood.message} 请重试；不会自动生成题目。
					</p>
				)}
			</section>
		);
	}

	return (
		<section
			aria-label="本地教材摘录"
			data-testid="review-topic-reading"
			className="mt-4 border-t border-[var(--border-hairline)] pt-4"
		>
			{reading.status === "error" ? (
				<div
					role="alert"
					data-testid="review-reading-error"
					className="rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-3.5 py-3 text-sm text-[var(--semantic-stuck)]"
				>
					<p className="flex min-w-0 items-start gap-2 leading-relaxed">
						<AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
						<span className="min-w-0 wrap-anywhere">{reading.message}</span>
					</p>
					<div className="mt-2 flex flex-wrap items-center gap-3 pl-6">
						{fullLink}
						{reading.retryable && (
							<button
								type="button"
								data-testid="review-reading-retry"
								disabled={generating}
								onClick={() => void loadExcerpt()}
								className="inline-flex min-h-11 cursor-pointer items-center text-xs font-medium text-[var(--accent-primary)] underline underline-offset-4 hover:underline disabled:cursor-default disabled:opacity-50 sm:min-h-8"
							>
								重试读取
							</button>
						)}
					</div>
				</div>
			) : (
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="min-w-0">
						<p className="text-xs leading-relaxed text-[var(--text-secondary)]">
							有本地教材原文可先读（{formatLocation(materialRef)}），再决定是否自测。
						</p>
						{reading.status === "loading" && (
							<p role="status" className="mt-1 flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
								<Loader2Icon className="size-3.5 animate-spin" />
								正在读取这一节的摘录…
							</p>
						)}
					</div>
					<Button
						type="button"
						data-testid="review-read-section-btn"
						className="min-h-11 sm:min-h-9"
						disabled={reading.status === "loading" || generating}
						aria-busy={reading.status === "loading" || undefined}
						onClick={() => void loadExcerpt()}
					>
						{reading.status === "loading" ? (
							<Loader2Icon className="size-4 animate-spin" />
						) : (
							<BookOpenIcon className="size-4" />
						)}
						{reading.status === "loading" ? "正在读取…" : "先读这一节"}
					</Button>
				</div>
			)}
		</section>
	);
}
