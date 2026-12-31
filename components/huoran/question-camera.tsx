"use client";

import { useEffect, useRef, useState } from "react";
import { CameraIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Mounted only after the learner clicks 拍题. Capture a still locally,
 * never start audio or automatically send anything to a model. */
export function QuestionCamera({ onPhoto, onClose }: {
	onPhoto: (file: File) => Promise<void>;
	onClose: () => void;
}) {
	const video = useRef<HTMLVideoElement>(null);
	const closeButton = useRef<HTMLButtonElement>(null);
	const streamRef = useRef<MediaStream | null>(null);
	const activeRef = useRef(false);
	const capturingRef = useRef(false);
	const [ready, setReady] = useState(false);
	const [capturing, setCapturing] = useState(false);
	const [error, setError] = useState("");
	function stop() {
		streamRef.current?.getTracks().forEach(track => track.stop());
		streamRef.current = null;
		if (video.current) video.current.srcObject = null;
	}
	useEffect(() => {
		activeRef.current = true;
		closeButton.current?.focus();
		let disposed = false;
		const start = async () => {
			try {
				if (!navigator.mediaDevices?.getUserMedia) throw new Error("camera-unavailable");
				const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
				if (disposed || !video.current) {
					stream.getTracks().forEach(track => track.stop());
					return;
				}
				streamRef.current = stream;
				stream.getVideoTracks().forEach(track => track.addEventListener("ended", () => {
					if (!disposed) { setReady(false); setError("相机已断开。请关闭后重新拍摄或上传图片。"); }
				}));
				video.current.srcObject = stream;
				await video.current.play();
			} catch {
				if (!disposed) {
					stop();
					setError("无法打开相机。请检查相机权限，或关闭后上传题图。");
				}
			}
		};
		void start();
		return () => { disposed = true; activeRef.current = false; stop(); };
	}, []);
	async function capture() {
		const source = video.current;
		if (!source || !source.videoWidth || !source.videoHeight || capturingRef.current) return;
		capturingRef.current = true;
		setCapturing(true);
		setError("");
		try {
			const canvas = document.createElement("canvas");
			const ratio = Math.min(1, 1600 / Math.max(source.videoWidth, source.videoHeight));
			canvas.width = Math.max(1, Math.round(source.videoWidth * ratio));
			canvas.height = Math.max(1, Math.round(source.videoHeight * ratio));
			const ctx = canvas.getContext("2d");
			if (!ctx) throw new Error("camera-capture");
			ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
			// The preview no longer needs camera access once the still is captured.
			stop();
			setReady(false);
			const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9));
			if (!activeRef.current) return;
			if (!blob || blob.type !== "image/jpeg" || blob.size > 4 * 1024 * 1024) throw new Error("camera-image");
			await onPhoto(new File([blob], "题目照片.jpg", { type: "image/jpeg" }));
			if (activeRef.current) onClose();
		} catch {
			if (activeRef.current) setError("无法保存照片。请关闭后重新拍摄或上传图片。");
		} finally {
			capturingRef.current = false;
			if (activeRef.current) setCapturing(false);
		}
	}
	return (
		<section data-testid="question-camera" aria-label="题图相机预览" className="mx-4 my-3 space-y-3 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3 sm:mx-5"
			onKeyDown={event => { if (event.key === "Escape" && !capturing) { event.stopPropagation(); onClose(); } }}>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-sm font-medium">拍摄题图</span>
				<Button type="button" variant="ghost" size="sm" ref={closeButton} aria-label="关闭相机" onClick={onClose} disabled={capturing}><XIcon className="size-4" />关闭相机</Button>
			</div>
			<video ref={video} muted playsInline autoPlay onCanPlay={() => { if (streamRef.current) setReady(true); }} className="mx-auto aspect-video max-h-64 w-full rounded-md bg-[var(--bg-canvas)] object-contain" aria-label="相机实时预览" />
			{error ? <p role="alert" className="text-xs text-[var(--semantic-stuck)]">{error}</p> : <p role="status" className="text-xs text-[var(--text-secondary)]">{ready ? "调整题目位置，拍下后可检查或移除。发送前照片留在当前输入。" : capturing ? "正在保存照片…" : "等待相机就绪…"}</p>}
			<Button type="button" size="sm" data-testid="question-camera-capture" disabled={!ready || capturing || Boolean(error)} onClick={() => void capture()}><CameraIcon className="size-4" />拍摄并添加</Button>
		</section>
	);
}
