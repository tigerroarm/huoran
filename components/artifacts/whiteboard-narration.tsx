"use client";

import { useEffect, useRef, useState } from "react";
import { PauseIcon, PlayIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { boardNarrationText, type StudyUiBlock } from "@/src/core";
import { useDictationActive } from "@/components/dictation-state";
import { Button } from "@/components/ui/button";
import { localVoiceSupported, startLocalNarration, useLocalVoiceStatus, type LocalNarration } from "@/components/local-voice-client";

type Active = { owner: symbol; playback: LocalNarration; finish: () => void };
let active: Active | null = null;

function localVoice(text: string): SpeechSynthesisVoice | undefined {
	const language = /[\u3400-\u9fff]/.test(text) ? "zh" : "en";
	return window.speechSynthesis?.getVoices().find(voice => voice.localService === true && voice.lang.toLowerCase().startsWith(language));
}

export function WhiteboardNarration({ block }: { block: StudyUiBlock }) {
	const text = boardNarrationText(block);
	const owner = useRef(Symbol("narration")).current;
	const [available, setAvailable] = useState(false);
	const [status, setStatus] = useState<"idle" | "playing" | "paused">("idle");
	const [error, setError] = useState("");
	const recording = useDictationActive();
	const { status: voiceStatus } = useLocalVoiceStatus();
	const mili = localVoiceSupported() && voiceStatus?.packs["tts-zh"].installed && /[\u3400-\u9fff]/.test(text);

	useEffect(() => {
		const synth = window.speechSynthesis;
		const refresh = () => setAvailable(Boolean(typeof SpeechSynthesisUtterance !== "undefined" && text && localVoice(text)));
		refresh(); synth?.addEventListener("voiceschanged", refresh);
		return () => {
			synth?.removeEventListener("voiceschanged", refresh);
			if (active?.owner === owner) {
				const previous = active; active = null;
				previous.playback.stop();
			}
		};
	}, [text, owner]);

	// A learner starts speaking while the tutor reads: stop both playback
	// and synthesis so a loudspeaker cannot become recorded as the learner.
	useEffect(() => {
		if (recording && active?.owner === owner) {
			const previous = active; active = null; previous.playback.stop(); setStatus("idle");
		}
	}, [recording, owner]);

	function stop() {
		if (active?.owner === owner) { const previous = active; active = null; previous.playback.stop(); }
		setStatus("idle");
	}
	function play() {
		if (recording) return;
		if (active?.owner === owner && status !== "idle") {
			const method = status === "playing" ? "pause" : "resume";
			const playback = active.playback;
			void playback[method]().then(() => {
				if (active?.playback === playback) setStatus(method === "pause" ? "paused" : "playing");
			}, () => { stop(); setError("无法控制本机朗读，请重试。"); });
			return;
		}
		setError("");
		if (active) { const previous = active; active = null; previous.playback.stop(); previous.finish(); }
		const finish = (message?: string) => {
			if (active?.owner === owner) active = null;
			setStatus("idle"); if (message) setError(message);
		};
		try {
			let playback: LocalNarration;
			if (mili) playback = startLocalNarration(text, finish);
			else {
				const voice = localVoice(text), synth = window.speechSynthesis;
				if (!voice || !synth) { setAvailable(false); return; }
				const utterance = new SpeechSynthesisUtterance(text);
				utterance.voice = voice; utterance.lang = voice.lang;
				let stopped = false;
				utterance.onend = () => { if (!stopped) finish(); };
				utterance.onerror = () => { if (!stopped) finish("系统朗读失败"); };
				playback = { pause: async () => synth.pause(), resume: async () => synth.resume(), stop: () => { stopped = true; synth.cancel(); } };
				active = { owner, playback, finish };
				synth.speak(utterance);
				setStatus("playing");
				return;
			}
			active = { owner, playback, finish }; setStatus("playing");
		} catch { finish("无法启动本机朗读，请重试。"); }
	}
	if (!text || (!available && !mili && status === "idle")) return null;
	return <div className="flex flex-wrap items-center gap-1">
		<Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant="ghost" disabled={recording} onClick={play} aria-label={status === "playing" ? "暂停朗读" : status === "paused" ? "继续朗读" : "本机朗读"} title={mili ? "Mili-TTS · 本机中文朗读" : "系统本机朗读"} data-testid="whiteboard-narration">
			{status === "playing" ? <PauseIcon /> : status === "paused" ? <PlayIcon /> : <Volume2Icon />}
			{status === "playing" ? "暂停" : status === "paused" ? "继续" : "朗读"}
		</Button>
		{status !== "idle" && <Button type="button" className="min-h-11 sm:min-h-8" size="icon-sm" variant="ghost" onClick={stop} aria-label="停止朗读"><SquareIcon /></Button>}
		{error && <span role="status" className="text-xs text-[var(--semantic-stuck)]">{error}</span>}
	</div>;
}
