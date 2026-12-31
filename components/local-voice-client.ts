"use client";
import { useSyncExternalStore } from "react";
import { isLocalAsrMode, type LocalVoiceStatus, type LocalAsrMode, type VoicePack } from "@/src/core/local-voice";

const initial = { status: null as LocalVoiceStatus | null, error: null as string | null, busy: false };
let snapshot = initial;
let read: Promise<LocalVoiceStatus> | null = null;
const listeners = new Set<() => void>();
function publish(patch: Partial<typeof initial>) {
	snapshot = { ...snapshot, ...patch };
	for (const listener of listeners) listener();
}
export function localVoiceSupported() {
	return typeof window !== "undefined" && window.isSecureContext === true && typeof Worker === "function" && typeof WebAssembly !== "undefined";
}
function statusFrom(raw: unknown): LocalVoiceStatus {
	const data = raw as LocalVoiceStatus;
	if (!data || !isLocalAsrMode(data.mode) || !data.packs ||
		!["asr-zh", "asr-en", "tts-zh"].every(name => typeof data.packs[name as VoicePack]?.installed === "boolean" && Number.isSafeInteger(data.packs[name as VoicePack]?.bytes))) throw new Error("无法读取离线语音设置");
	return data;
}
export async function readLocalVoiceStatus(): Promise<LocalVoiceStatus> {
	if (read) return read;
	read = (async () => {
		try {
			const response = await fetch("/api/local-voice", { cache: "no-store" });
			if (!response.ok) throw new Error("无法读取离线语音设置");
			const status = statusFrom(await response.json());
			publish({ status, error: null });
			return status;
		} catch (error) { publish({ error: "无法读取离线语音设置" }); throw error; }
		finally { read = null; }
	})();
	return read;
}
export async function changeLocalVoice(action: { action: "install" | "remove"; pack: VoicePack } | { action: "select"; mode: LocalAsrMode }) {
	if (snapshot.busy) return false;
	publish({ busy: true, error: null });
	try {
		const response = await fetch("/api/local-voice", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
		const body = await response.json();
		if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "操作失败");
		publish({ status: statusFrom(body), error: null });
		return true;
	} catch (error) { publish({ error: error instanceof Error ? error.message : "语音包操作失败" }); return false; }
	finally { publish({ busy: false }); }
}
function subscribe(listener: () => void) {
	listeners.add(listener);
	if (localVoiceSupported() && !snapshot.status) void readLocalVoiceStatus().catch(() => {});
	return () => { listeners.delete(listener); };
}
export function useLocalVoiceStatus() {
	return useSyncExternalStore(subscribe, () => snapshot, () => initial);
}

export interface LocalAsrRun {
	append(frame: ArrayBuffer): boolean;
	finish(): Promise<string>;
	cancel(): void;
}
export const MAX_LOCAL_AUDIO_BYTES = 16_000 * 2 * 60;
/** One worker per recognition. Terminate immediately on cancellation/timeout,
 * and never persist or upload the PCM. */
export function createLocalAsrRun(mode: Exclude<LocalAsrMode, "cloud">): LocalAsrRun {
	let frames: ArrayBuffer[] = [], size = 0, worker: Worker | null = null;
	let closed = false, rejectPending: ((err: Error) => void) | undefined;
	let loadError: Error | undefined;
	function prepare() {
		if (worker || loadError) return;
		try {
			worker = new Worker("/voice/worker.mjs", { type: "module" });
			worker.onerror = () => { loadError = new Error("无法启动本机语音识别"); rejectPending?.(loadError); };
			worker.postMessage({ type: "prepare-asr", mode });
		} catch { loadError = new Error("无法启动本机语音识别"); }
	}
	return {
		append(frame) {
			if (closed) return false;
			if (frame.byteLength % 2 || size + frame.byteLength > MAX_LOCAL_AUDIO_BYTES) return false;
			frames.push(frame); size += frame.byteLength;
			// Load static, verified models in the worker while speaking.
			prepare();
			return true;
		},
		finish() {
			if (closed) return Promise.reject(new Error("听写已取消"));
			closed = true;
			const pcm = new Float32Array(size / 2);
			let at = 0;
			for (const frame of frames) {
				const samples = new Int16Array(frame);
				for (const sample of samples) pcm[at++] = sample / 32768;
			}
			frames = []; size = 0;
			if (!pcm.length) { worker?.terminate(); worker = null; return Promise.resolve(""); }
			if (loadError) { worker?.terminate(); worker = null; return Promise.reject(loadError); }
			return new Promise<string>((resolve, reject) => {
				const settle = (error?: Error, text = "") => {
					clearTimeout(timer); worker?.terminate(); worker = null; rejectPending = undefined;
					if (error) reject(error); else resolve(text);
				};
				const timer = setTimeout(() => settle(new Error("本机识别超时，请缩短录音后重试。")), 90000);
				rejectPending = error => settle(error);
				try {
					prepare();
					if (!worker) throw loadError ?? new Error("本机语音工作进程不可用");
					worker.onmessage = ({ data }) => {
						if (data.type === "transcript") settle(undefined, typeof data.text === "string" ? data.text : "");
						else if (data.type === "error") settle(new Error(data.message));
					};
					worker.onerror = () => settle(new Error("无法启动本机语音识别"));
					worker.postMessage({ type: "asr", mode, pcm }, [pcm.buffer]);
				} catch { settle(new Error("无法启动本机语音识别")); }
			});
		},
		cancel() { closed = true; frames = []; size = 0; rejectPending?.(new Error("听写已取消")); worker?.terminate(); worker = null; },
	};
}

export interface LocalNarration {
	pause(): Promise<void>;
	resume(): Promise<void>;
	stop(): void;
}
/** Stream sentence-sized PCM blocks from the local worker, scheduling them
 * without gaps while the next sentence is produced. Closing the context
 * and worker stops both playback and inference. */
export function startLocalNarration(text: string, complete: (error?: string) => void): LocalNarration {
	const ctx = new AudioContext();
	let worker: Worker;
	try { worker = new Worker("/voice/worker.mjs", { type: "module" }); }
	catch (error) { void ctx.close().catch(() => {}); throw error; }
	const sources = new Set<AudioBufferSourceNode>();
	let ended = false, done = false, next = 0, timer: ReturnType<typeof setTimeout>;
	const stop = (error?: string, report = true) => {
		if (ended) return;
		ended = true; clearTimeout(timer); worker.terminate();
		for (const source of sources) { try { source.stop(); } catch {} }
		sources.clear(); void ctx.close().catch(() => {});
		if (report) complete(error);
	};
	timer = setTimeout(() => stop("本机朗读生成超时，请重试。"), 90000);
	void ctx.resume().catch(() => stop("无法播放声音，请检查系统音频。"));
	worker.onmessage = ({ data }) => {
		if (ended) return;
		if (data.type === "error") { stop(data.message || "本机朗读失败"); return; }
		if (data.type === "done") {
			clearTimeout(timer); done = true;
			if (!sources.size) stop();
			return;
		}
		if (data.type !== "audio" || !(data.audio instanceof Float32Array) || data.sampleRate !== 24000) return;
		try {
			const buffer = ctx.createBuffer(1, data.audio.length, data.sampleRate);
			buffer.getChannelData(0).set(data.audio);
			const source = ctx.createBufferSource();
			source.buffer = buffer; source.connect(ctx.destination);
			const start = Math.max(next, ctx.currentTime + 0.02);
			next = start + buffer.duration;
			source.onended = () => { sources.delete(source); source.disconnect(); if (done && !sources.size) stop(); };
			sources.add(source); source.start(start);
		} catch { stop("本机生成的声音无法播放。"); }
	};
	worker.onerror = () => stop("无法启动本机朗读");
	worker.postMessage({ type: "tts", text });
	return { pause: () => ctx.suspend(), resume: () => ctx.resume(), stop: () => stop(undefined, false) };
}
