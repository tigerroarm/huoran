"use client";

import { useEffect, useRef, useState } from "react";
import { PauseIcon, PlayIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { boardNarrationText, type StudyUiBlock } from "@/src/core";
import { Button } from "@/components/ui/button";

type Active = { utterance: SpeechSynthesisUtterance; finish: () => void };
let active: Active | null = null;

function localVoice(text: string): SpeechSynthesisVoice | undefined {
	const language = /[\u3400-\u9fff]/.test(text) ? "zh" : "en";
	return window.speechSynthesis?.getVoices().find(voice => voice.localService === true && voice.lang.toLowerCase().startsWith(language));
}

export function WhiteboardNarration({ block }: { block: StudyUiBlock }) {
	const text = boardNarrationText(block);
	const [available, setAvailable] = useState(false);
	const [status, setStatus] = useState<"idle" | "playing" | "paused">("idle");
	const owned = useRef<SpeechSynthesisUtterance | null>(null);

	useEffect(() => {
		const synth = window.speechSynthesis;
		if (!synth || typeof SpeechSynthesisUtterance === "undefined" || !text) return;
		const refresh = () => setAvailable(Boolean(localVoice(text)));
		refresh(); synth.addEventListener("voiceschanged", refresh);
		return () => {
			synth.removeEventListener("voiceschanged", refresh);
			if (owned.current && active?.utterance === owned.current) {
				active = null;
				synth.cancel();
			}
			owned.current = null;
		};
	}, [text]);

	function stop() {
		if (owned.current && active?.utterance === owned.current) {
			active = null; window.speechSynthesis.cancel();
		}
		owned.current = null; setStatus("idle");
	}

	function play() {
		const synth = window.speechSynthesis;
		const voice = localVoice(text);
		if (!voice) { setAvailable(false); return; }
		if (status === "playing" && owned.current && active?.utterance === owned.current) { synth.pause(); setStatus("paused"); return; }
		if (status === "paused" && owned.current && active?.utterance === owned.current) { synth.resume(); setStatus("playing"); return; }
		// A second lesson may be open in the same transcript. One local
		// narration at a time, without leaving a stale playing indicator.
		if (active) { const previous = active; active = null; synth.cancel(); previous.finish(); }
		const utterance = new SpeechSynthesisUtterance(text);
		utterance.voice = voice; utterance.lang = voice.lang;
		const finish = () => {
			if (active?.utterance === utterance) active = null;
			if (owned.current === utterance) { owned.current = null; setStatus("idle"); }
		};
		utterance.onend = finish; utterance.onerror = finish;
		owned.current = utterance; active = { utterance, finish };
		try { synth.speak(utterance); setStatus("playing"); } catch { finish(); }
	}
	if (!available) return null;
	return <div className="flex items-center gap-1">
		<Button type="button" className="min-h-11 sm:min-h-8" size="sm" variant="ghost" onClick={play} aria-label={status === "playing" ? "暂停朗读" : status === "paused" ? "继续朗读" : "本机朗读"}>
			{status === "playing" ? <PauseIcon /> : status === "paused" ? <PlayIcon /> : <Volume2Icon />}
			{status === "playing" ? "暂停" : status === "paused" ? "继续" : "朗读"}
		</Button>
		{status !== "idle" && <Button type="button" className="min-h-11 sm:min-h-8" size="icon-sm" variant="ghost" onClick={stop} aria-label="停止朗读"><SquareIcon /></Button>}
	</div>;
}
