"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2Icon, PauseCircleIcon, PlayIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { PracticeQuestion } from "@/src/core";
import { LearningApiError, setQuestionPaused } from "./review-api";

export interface QuestionPauseProps {
	question: PracticeQuestion;
	fetchImpl?: typeof fetch;
	onChanged: (questionId: string, paused: boolean) => void | Promise<void>;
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
	// 记录打开确认时的目标状态；外部 paused 一旦变成目标状态，旧确认立即失效，绝不能反向执行。
	const [confirmTarget, setConfirmTarget] = useState<boolean | null>(null);
	const confirming = confirmTarget !== null && confirmTarget !== paused;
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
		setConfirmTarget(null);
		setError(null);
	}, [questionId]);

	useEffect(() => {
		if (confirmTarget === null || confirmTarget !== paused) return;
		// 例如另一窗口已切到暂停/恢复完成，当前确认框的文案与动作已过期。
		setConfirmTarget(null);
		setError(null);
	}, [confirmTarget, paused]);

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
				setConfirmTarget(null);
				setError(null);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirming]);

	const openConfirm = () => {
		if (inFlightRef.current) return;
		setError(null);
		setConfirmTarget(!paused);
	};

	const cancelConfirm = () => {
		if (inFlightRef.current) return;
		setConfirmTarget(null);
		setError(null);
	};

	const confirm = async () => {
		if (inFlightRef.current || confirmTarget === null) return;
		if (confirmTarget === paused) {
			setConfirmTarget(null);
			setError(null);
			return;
		}
		const targetPaused = confirmTarget;
		inFlightRef.current = true;
		setBusy(true);
		setError(null);
		try {
			try {
				await setQuestionPaused(questionId, targetPaused, fetchImpl ?? fetch);
			} catch (caught) {
				if (!aliveRef.current) return;
				// 已知服务端友好报错原样保留；其余底层异常不泄漏原始响应。
				setError(
					caught instanceof LearningApiError && caught.message.trim().length > 0
						? caught.message.trim()
						: `未能${targetPaused ? "暂停" : "恢复"}这道题，网络异常，请重试。`,
				);
				return;
			}
			try {
				await onChanged(questionId, targetPaused);
			} catch (caught) {
				if (!aliveRef.current) return;
				setError(
					caught instanceof Error && caught.message.trim().length > 0
						? caught.message.trim()
						: `已${targetPaused ? "暂停" : "恢复"}，但页面刷新失败，请重试。`,
				);
				return;
			}
			if (!aliveRef.current) return;
			setConfirmTarget(null);
		} finally {
			inFlightRef.current = false;
			if (aliveRef.current) setBusy(false);
		}
	};

	const prompt = confirmTarget === true
		? "暂停后不再安排练习、变式和考试，原卷成绩不变。"
		: "恢复后重新安排练习，原卷成绩不变。";

	return (
		<span className="inline-flex min-w-0 max-w-full flex-col items-start gap-1.5">
			{confirming ? (
				<span
					role="group"
					aria-label={confirmTarget === true ? "确认暂停这道题" : "确认恢复练习"}
					data-testid={`question-pause-confirm-${questionId}`}
					className="inline-flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs"
				>
					<span className="min-w-0 leading-relaxed text-[var(--text-secondary)]">{prompt}</span>
					<span className="inline-flex flex-wrap items-center gap-1.5">
						<Button
							ref={acceptRef}
							type="button"
							size="xs"
							variant={confirmTarget === true ? "default" : "outline"}
							data-testid={`question-pause-accept-${questionId}`}
							disabled={busy}
							className="min-h-11 sm:min-h-7"
							onClick={() => void confirm()}
						>
							{busy && <Loader2Icon className="size-3 animate-spin" />}
							{busy ? "处理中…" : confirmTarget === true ? "确认暂停" : "确认恢复"}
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
