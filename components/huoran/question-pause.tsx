"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2Icon, PauseCircleIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PracticeQuestion } from "@/src/core";
import { LEARNING_API_PATH } from "./review-api";

export interface QuestionPauseProps {
	question: PracticeQuestion;
	fetchImpl?: typeof fetch;
	onChanged: (questionId: string, paused: boolean) => void | Promise<void>;
}

interface PauseQuestionResponse {
	questionId?: unknown;
	paused?: unknown;
	error?: unknown;
}

async function requestQuestionPause(
	questionId: string,
	paused: boolean,
	fetchImpl: typeof fetch,
): Promise<void> {
	const actionLabel = paused ? "暂停" : "恢复";
	let response: Response;
	try {
		response = await fetchImpl(LEARNING_API_PATH, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ action: "pause-question", questionId, paused }),
		});
	} catch {
		throw new Error(`未能${actionLabel}这道题，网络异常，请重试。`);
	}
	let body: PauseQuestionResponse | null = null;
	try {
		body = (await response.json()) as PauseQuestionResponse | null;
	} catch {
		body = null;
	}
	if (!response.ok) {
		const detail = typeof body?.error === "string" && body.error.trim().length > 0
			? body.error.trim()
			: "";
		throw new Error(detail || `未能${actionLabel}这道题，请重试。`);
	}
	if (!body || body.questionId !== questionId || body.paused !== paused) {
		// 只有服务端明确确认目标状态才回告父组件刷新，避免界面误以为已生效。
		throw new Error(`服务端未确认${actionLabel}状态，请重试。`);
	}
}

/**
 * 共用题目暂停/恢复按钮：
 * - 只有学生点击并显式二次确认后才 POST pause-question，绝不自动暂停；
 * - 请求期间用 ref 锁防止双击重复提交，失败保留确认区与错误提示供直接重试；
 * - 成功后交给调用方 onChanged 显式刷新快照，由 question.pausedAt 驱动受控状态。
 */
export function QuestionPause({ question, fetchImpl, onChanged }: QuestionPauseProps) {
	const questionId = question.id;
	// pausedAt 为 0 也是已暂停，必须用 !== undefined 判断而非 truthy。
	const paused = question.pausedAt !== undefined;
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const inFlightRef = useRef(false);
	const aliveRef = useRef(true);
	const acceptRef = useRef<HTMLButtonElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const wasConfirmingRef = useRef(false);

	useEffect(() => {
		aliveRef.current = true;
		return () => {
			aliveRef.current = false;
		};
	}, []);

	useEffect(() => {
		setConfirming(false);
		setError(null);
	}, [questionId]);

	useEffect(() => {
		if (confirming) {
			acceptRef.current?.focus();
		} else if (wasConfirmingRef.current) {
			triggerRef.current?.focus();
		}
		wasConfirmingRef.current = confirming;
	}, [confirming]);

	useEffect(() => {
		if (!confirming) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !inFlightRef.current) {
				event.stopPropagation();
				setConfirming(false);
				setError(null);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirming]);

	const openConfirm = () => {
		if (inFlightRef.current) return;
		setError(null);
		setConfirming(true);
	};

	const cancelConfirm = () => {
		if (inFlightRef.current) return;
		setConfirming(false);
		setError(null);
	};

	const confirm = async () => {
		if (inFlightRef.current) return;
		const targetPaused = question.pausedAt === undefined;
		inFlightRef.current = true;
		setBusy(true);
		setError(null);
		try {
			await requestQuestionPause(questionId, targetPaused, fetchImpl ?? fetch);
			await onChanged(questionId, targetPaused);
			if (!aliveRef.current) return;
			setConfirming(false);
		} catch (caught) {
			if (!aliveRef.current) return;
			setError(
				caught instanceof Error && caught.message
					? caught.message
					: `未能${targetPaused ? "暂停" : "恢复"}这道题，请重试。`,
			);
		} finally {
			inFlightRef.current = false;
			if (aliveRef.current) setBusy(false);
		}
	};

	const prompt = paused
		? "恢复后原卷成绩保留，掌握与排期按原始时间重算。"
		: "暂停后不再安排练习、变式与新试卷；原卷成绩保留，掌握与排期重算。";

	return (
		<span className="inline-flex min-w-0 max-w-full flex-col items-start gap-1.5">
			{confirming ? (
				<span
					role="group"
					aria-label={paused ? "确认恢复练习" : "确认暂停这道题"}
					data-testid={`question-pause-confirm-${questionId}`}
					className="inline-flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs"
				>
					<span className="min-w-0 leading-relaxed text-[var(--text-secondary)]">{prompt}</span>
					<span className="inline-flex flex-wrap items-center gap-1.5">
						<Button
							ref={acceptRef}
							type="button"
							size="xs"
							variant={paused ? "outline" : "default"}
							data-testid={`question-pause-accept-${questionId}`}
							disabled={busy}
							className="min-h-11 sm:min-h-7"
							onClick={() => void confirm()}
						>
							{busy && <Loader2Icon className="size-3 animate-spin" />}
							{busy ? "处理中…" : paused ? "确认恢复" : "确认暂停"}
						</Button>
						<Button
							type="button"
							size="xs"
							variant="ghost"
							data-testid={`question-pause-cancel-${questionId}`}
							disabled={busy}
							className="min-h-11 sm:min-h-7"
							onClick={cancelConfirm}
						>
							取消
						</Button>
					</span>
				</span>
			) : (
				<Button
					ref={triggerRef}
					type="button"
					size="sm"
					variant={paused ? "outline" : "ghost"}
					data-testid={`question-pause-${questionId}`}
					className={
						paused
							? "min-h-11 sm:min-h-9"
							: "min-h-11 text-[var(--text-secondary)] sm:min-h-9"
					}
					onClick={openConfirm}
				>
					{paused ? (
						<PlayIcon className="size-3.5" />
					) : (
						<PauseCircleIcon className="size-3.5" />
					)}
					{paused ? "恢复练习" : "暂停这道题"}
				</Button>
			)}
			{error && (
				<span
					role="alert"
					data-testid={`question-pause-error-${questionId}`}
					className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--semantic-stuck-bg)] px-2.5 py-1.5 text-xs leading-relaxed text-[var(--semantic-stuck)]"
				>
					<span className="min-w-0 break-words">{error}</span>
				</span>
			)}
		</span>
	);
}
