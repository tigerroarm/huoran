"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	AlertCircleIcon,
	Loader2Icon,
	MessageSquareTextIcon,
	RefreshCwIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { GradedAttempt } from "@/src/core";
import { cn } from "@/lib/utils";

export const REASONING_REVIEW_API_PATH = "/api/huoran/learning/reasoning";

export const REASONING_REVIEW_JUDGMENTS = [
	"sound",
	"concept",
	"calculation",
	"insufficient",
	"reference",
] as const;

export type ReasoningReviewJudgment = (typeof REASONING_REVIEW_JUDGMENTS)[number];

export interface ReasoningReviewResult {
	judgment: ReasoningReviewJudgment;
	feedback: string;
	nextStep: string;
}

/** 与最新 GradedAttempt.reasoningReview 对齐；旧快照缺省或结构异常时在渲染前校验。 */
export type ReasoningReviewAttempt = Pick<GradedAttempt, "id" | "reasoning"> & {
	reasoningReview?: unknown;
};

export interface ReasoningReviewResponse {
	review: ReasoningReviewResult;
	cached: boolean;
}

/** 判断文案只描述写下的思路，绝不把选对等同于思路完全正确。 */
export const REASONING_REVIEW_JUDGMENT_LABEL: Record<ReasoningReviewJudgment, string> = {
	sound: "思路基本成立",
	concept: "概念需核对",
	calculation: "计算需核对",
	insufficient: "思路信息不足",
	reference: "题目或参考答案待核对",
};

/** reference 的统一说明；外层题目上下文与单独批阅共用，避免同一区域重复。 */
export const REASONING_REVIEW_REFERENCE_NOTE =
	"成绩暂按题库记录，请对照原题或教材。评语仅作参考，不改成绩和掌握度。";

export function parseReasoningReview(raw: unknown): ReasoningReviewResult | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw as Record<string, unknown>;
	if (
		typeof record.judgment !== "string"
		|| !(REASONING_REVIEW_JUDGMENTS as readonly string[]).includes(record.judgment)
	) {
		return null;
	}
	if (typeof record.feedback !== "string" || typeof record.nextStep !== "string") return null;
	const feedback = record.feedback.trim();
	const nextStep = record.nextStep.trim();
	if (!feedback || !nextStep) return null;
	return {
		judgment: record.judgment as ReasoningReviewJudgment,
		feedback,
		nextStep,
	};
}

async function readReasoningError(response: Response): Promise<string> {
	try {
		const body = (await response.json()) as { error?: unknown };
		if (typeof body?.error === "string" && body.error.trim().length > 0) {
			return body.error.trim();
		}
	} catch {
		// 非 JSON 错误体回退到默认提示
	}
	return "检查思路失败，请稍后重试。";
}

/** 确认后才调用；严格只提交 attemptId，不发送答案、思路或解析内容。 */
export async function requestReasoningReview(
	attemptId: string,
	fetchImpl: typeof fetch = fetch,
	signal?: AbortSignal,
): Promise<ReasoningReviewResponse> {
	if (!attemptId.trim()) throw new Error("缺少本次作答编号，无法检查思路。");
	const response = await fetchImpl(REASONING_REVIEW_API_PATH, {
		method: "POST",
		headers: { "content-type": "application/json" },
		cache: "no-store",
		body: JSON.stringify({ attemptId }),
		...(signal ? { signal } : {}),
	});
	if (!response.ok) {
		throw new Error(await readReasoningError(response));
	}
	let raw: unknown;
	try {
		raw = await response.json();
	} catch {
		throw new Error("批阅结果格式异常，请重试。");
	}
	const record = raw && typeof raw === "object" && !Array.isArray(raw)
		? (raw as Record<string, unknown>)
		: null;
	const review = parseReasoningReview(record?.review);
	if (!review) throw new Error("批阅结果格式异常，请重试。");
	return { review, cached: record?.cached === true };
}

export interface ReasoningReviewProps {
	attempt: ReasoningReviewAttempt;
	fetchImpl?: typeof fetch;
	className?: string;
	/** 批阅成功（含已有快照）时回传判定，供外层对分歧项改用中性展示。 */
	onJudgment?: (attemptId: string, judgment: ReasoningReviewJudgment) => void;
	/** 只在本次请求成功时回写完整评语，重显已有快照时不触发。 */
	onReviewed?: (attemptId: string, review: ReasoningReviewResult) => void;
	/** 外层同一题上下文已展示 reference 判定和说明时传 true，避免重复。 */
	hideReferenceSummary?: boolean;
}

/**
 * 紧凑的“检查我的思路”次要动作与批阅结果。
 * 仅已提交且写了思路的作答可见；首次点击先内联确认，确认后只 POST attemptId。
 * 切题或卸载时作废旧请求并中止网络调用，迟到响应不得串到新作答。
 */
export function ReasoningReview({
	attempt,
	fetchImpl,
	className,
	onJudgment,
	onReviewed,
	hideReferenceSummary = false,
}: ReasoningReviewProps) {
	const attemptId = typeof attempt.id === "string" ? attempt.id : "";
	const hasReasoning = typeof attempt.reasoning === "string" && attempt.reasoning.trim().length > 0;
	if (!hasReasoning || attemptId.trim().length === 0) return null;
	// key 绑定 attemptId：同位置切到另一份作答时直接重建状态，旧确认/结果/错误不会残留。
	return (
		<ReasoningReviewBody
			key={attemptId}
			attemptId={attemptId}
			rawReview={attempt.reasoningReview}
			fetchImpl={fetchImpl}
			className={className}
			onJudgment={onJudgment}
			onReviewed={onReviewed}
			hideReferenceSummary={hideReferenceSummary}
		/>
	);
}

type Phase = "idle" | "confirm" | "loading" | "error" | "done";

function ReasoningReviewBody({
	attemptId,
	rawReview,
	fetchImpl,
	className,
	onJudgment,
	onReviewed,
	hideReferenceSummary,
}: {
	attemptId: string;
	rawReview: unknown;
	fetchImpl?: typeof fetch;
	className?: string;
	onJudgment?: ReasoningReviewProps["onJudgment"];
	onReviewed?: ReasoningReviewProps["onReviewed"];
	hideReferenceSummary: boolean;
}) {
	const propReview = useMemo(() => parseReasoningReview(rawReview), [rawReview]);
	const propReviewKey = propReview
		? `${propReview.judgment}\u0000${propReview.feedback}\u0000${propReview.nextStep}`
		: "";
	const propReviewRef = useRef(propReview);
	propReviewRef.current = propReview;
	const onJudgmentRef = useRef(onJudgment);
	onJudgmentRef.current = onJudgment;

	const [phase, setPhase] = useState<Phase>(() => (propReview ? "done" : "idle"));
	const [result, setResult] = useState<ReasoningReviewResult | null>(() => propReview);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);

	const seqRef = useRef(0);
	const inFlightRef = useRef(false);
	const abortRef = useRef<AbortController | null>(null);
	const openButtonRef = useRef<HTMLButtonElement>(null);
	const confirmButtonRef = useRef<HTMLButtonElement>(null);
	const retryButtonRef = useRef<HTMLButtonElement>(null);
	const focusOpenOnIdleRef = useRef(false);

	useEffect(() => {
		// 重新渲染时服务端快照带回批阅结果（如页面刷新后）直接展示，并取消途中的重复请求。
		if (!propReviewKey) return;
		const next = propReviewRef.current;
		if (!next) return;
		seqRef.current += 1;
		abortRef.current?.abort();
		abortRef.current = null;
		inFlightRef.current = false;
		setResult(next);
		setErrorMessage(null);
		setPhase("done");
		onJudgmentRef.current?.(attemptId, next.judgment);
	}, [propReviewKey, attemptId]);

	useEffect(() => {
		if (phase === "confirm") {
			confirmButtonRef.current?.focus();
			return;
		}
		if (phase === "error") {
			retryButtonRef.current?.focus();
			return;
		}
		if (phase === "idle" && focusOpenOnIdleRef.current) {
			focusOpenOnIdleRef.current = false;
			openButtonRef.current?.focus();
		}
	}, [phase]);

	useEffect(
		() => () => {
			// 离开本题后作废在途请求，避免迟到响应继续改状态。
			seqRef.current += 1;
			abortRef.current?.abort();
			abortRef.current = null;
			inFlightRef.current = false;
		},
		[],
	);

	const runRequest = async () => {
		if (inFlightRef.current) return;
		const seq = ++seqRef.current;
		const controller = typeof AbortController === "function" ? new AbortController() : null;
		abortRef.current?.abort();
		abortRef.current = controller;
		inFlightRef.current = true;
		setErrorMessage(null);
		setPhase("loading");
		try {
			const data = await requestReasoningReview(attemptId, fetchImpl, controller?.signal);
			if (seq !== seqRef.current) return;
			inFlightRef.current = false;
			abortRef.current = null;
			setResult(data.review);
			setPhase("done");
			onJudgmentRef.current?.(attemptId, data.review.judgment);
			onReviewed?.(attemptId, data.review);
		} catch (error) {
			if (seq !== seqRef.current) return;
			inFlightRef.current = false;
			abortRef.current = null;
			if (controller?.signal.aborted) return;
			const message = error instanceof Error && error.message.trim().length > 0
				? error.message
				: "检查思路失败，请稍后重试。";
			setErrorMessage(message);
			setPhase("error");
		}
	};

	const handleCancel = () => {
		// 未确认的取消不发请求；请求中的取消立即中止并丢弃迟到响应。
		seqRef.current += 1;
		abortRef.current?.abort();
		abortRef.current = null;
		inFlightRef.current = false;
		setErrorMessage(null);
		focusOpenOnIdleRef.current = true;
		setPhase("idle");
	};

	return (
		<div className={cn("min-w-0 text-sm", className)} data-reasoning-review-for={attemptId}>
			{phase === "done" && result ? (
				<div
					data-testid={`reason-review-feedback-${attemptId}`}
					data-judgment={result.judgment}
					role="status"
					aria-live="polite"
					className="min-w-0 space-y-1.5"
				>
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
						<span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
							<MessageSquareTextIcon
								className="size-3.5 shrink-0 text-[var(--accent-primary)]"
								aria-hidden="true"
							/>
							思路检查
						</span>
						{!(hideReferenceSummary && result.judgment === "reference") && (
							<span className="rounded-sm bg-[var(--bg-elevated)] px-1.5 py-0.5 text-xs font-medium text-[var(--text-secondary)]">
								{REASONING_REVIEW_JUDGMENT_LABEL[result.judgment]}
							</span>
						)}
					</div>
					<p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-[var(--text-primary)]">
						{result.feedback}
					</p>
					<p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[var(--text-secondary)]">
						<span className="font-medium text-[var(--text-primary)]">自查建议：</span>
						{result.nextStep}
					</p>
					{result.judgment === "reference" ? (
						hideReferenceSummary ? null : (
							<p className="break-words text-xs leading-relaxed text-[var(--text-secondary)]">
								{REASONING_REVIEW_REFERENCE_NOTE}
							</p>
						)
					) : (
						<p className="text-xs leading-relaxed text-[var(--text-muted)]">
							只针对你写下的思路，评语仅供自查，不改成绩和掌握度。
						</p>
					)}
				</div>
			) : phase === "error" ? (
				<div className="min-w-0 space-y-2 border-l-2 border-[var(--semantic-stuck)] pl-3">
					<p
						role="alert"
						data-testid={`reason-review-error-${attemptId}`}
						className="flex items-start gap-1.5 text-xs leading-relaxed text-[var(--semantic-stuck)]"
					>
						<AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
						<span className="min-w-0 break-words">
							{errorMessage ?? "检查思路失败，请稍后重试。"}
						</span>
					</p>
					<div className="flex flex-wrap items-center gap-2">
						<Button
							ref={retryButtonRef}
							type="button"
							variant="outline"
							size="sm"
							data-testid={`reason-review-retry-${attemptId}`}
							className="min-h-11 sm:min-h-9"
							onClick={() => void runRequest()}
						>
							<RefreshCwIcon className="size-3.5" aria-hidden="true" />
							重试
						</Button>
						<Link
							href="/settings"
							className="inline-flex min-h-11 items-center px-1 text-xs font-medium text-[var(--accent-primary)] underline underline-offset-4 hover:opacity-80 sm:min-h-8"
						>
							检查模型设置
						</Link>
					</div>
				</div>
			) : phase === "confirm" || phase === "loading" ? (
				<div
					role="group"
					aria-label="确认检查我的思路"
					className="flex min-w-0 flex-col gap-2 border-l-2 border-[var(--border-strong)] pl-3"
				>
					<p className="text-xs leading-relaxed text-[var(--text-secondary)]">
						确认后会把本题、选项、你的所选答案、思路、参考答案与解析发给当前连接的模型，可能消耗额度。发送后无法撤销已产生的费用。评语仅供自查，不改成绩和掌握度。
					</p>
					<div className="flex flex-wrap items-center gap-2">
						<Button
							ref={confirmButtonRef}
							type="button"
							size="sm"
							data-testid={`reason-review-confirm-${attemptId}`}
							className="min-h-11 sm:min-h-9"
							disabled={phase === "loading"}
							aria-busy={phase === "loading" || undefined}
							onClick={() => void runRequest()}
						>
							{phase === "loading" && (
								<Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
							)}
							{phase === "loading" ? "正在检查…" : "确认检查"}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							data-testid={`reason-review-cancel-${attemptId}`}
							className="min-h-11 text-[var(--text-secondary)] sm:min-h-9"
							onClick={handleCancel}
						>
							取消
						</Button>
						{phase === "loading" && (
							<span role="status" className="text-xs text-[var(--text-muted)]">
								正在检查思路…
							</span>
						)}
					</div>
				</div>
			) : (
				<Button
					ref={openButtonRef}
					type="button"
					variant="ghost"
					size="sm"
					data-testid={`reason-review-open-${attemptId}`}
					className="min-h-11 px-2 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] sm:min-h-9"
					onClick={() => {
						if (phase !== "idle") return;
						setErrorMessage(null);
						setPhase("confirm");
					}}
				>
					<MessageSquareTextIcon className="size-3.5" aria-hidden="true" />
					检查我的思路
				</Button>
			)}
		</div>
	);
}
