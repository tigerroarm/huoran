"use client";

import { DownloadIcon, SpeechIcon, MicIcon, CheckIcon } from "lucide-react";
import { useDictationActive } from "@/components/dictation-state";
import { Button } from "@/components/ui/button";
import { changeLocalVoice, localVoiceSupported, readLocalVoiceStatus, useLocalVoiceStatus } from "@/components/local-voice-client";
import type { VoicePack } from "@/src/core";

const packs = [
	{ id: "asr-zh", title: "中文听写", detail: "TinyASR · 普通话，支持少量英文混读", icon: MicIcon },
	{ id: "asr-en", title: "英文听写", detail: "TinyASR · 英语", icon: MicIcon },
	{ id: "tts-zh", title: "中文朗读", detail: "Mili-TTS · 苏晴，24 kHz", icon: SpeechIcon },
] as const;

export function LocalVoiceSetting() {
	const { status, busy, error } = useLocalVoiceStatus();
	const recording = useDictationActive();
	const locked = busy || recording;
	return <section data-testid="local-voice-setting" className="space-y-3 rounded-lg border border-border bg-card p-3">
		<div>
			<p className="text-sm font-medium">离线语音</p>
			<p className="mt-1 text-xs leading-relaxed text-muted-foreground">只需首次下载模型包。录音和朗读文字在当前设备计算，不调用语音 API，也不用模型密钥。</p>
		</div>
		{status ? <>
			{packs.map(pack => {
				const entry = status.packs[pack.id as VoicePack];
				const active = entry.installed && (status.mode === pack.id || pack.id === "tts-zh");
				const Icon = pack.icon;
				return <div key={pack.id} className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
					<Icon className="size-4 shrink-0 text-muted-foreground" />
					<div className="min-w-0 flex-1">
						<p className="text-sm font-medium">{pack.title} · {Math.ceil(entry.bytes / 1024 / 1024)} MB</p>
						<p className="text-xs text-muted-foreground">{pack.detail}</p>
					</div>
					{active ? <span className="flex items-center gap-1 text-xs text-[var(--semantic-mastered)]"><CheckIcon className="size-4" />已启用</span>
						: entry.installed ? <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => void changeLocalVoice({ action: "select", mode: pack.id === "asr-en" ? "asr-en" : "asr-zh" })}>使用</Button>
						: <Button type="button" size="sm" variant="outline" disabled={locked} data-testid={"voice-install-"+pack.id} onClick={() => void changeLocalVoice({ action: "install", pack: pack.id })}><DownloadIcon />下载</Button>}
					{entry.installed && <Button type="button" size="xs" variant="ghost" disabled={locked} onClick={() => void changeLocalVoice({ action: "install", pack: pack.id })}>校验/修复</Button>}
					{entry.installed && <Button type="button" size="xs" variant="ghost" disabled={locked} onClick={() => void changeLocalVoice({ action: "remove", pack: pack.id })}>移除</Button>}
				</div>;
			})}
			{status.mode !== "cloud" && <Button type="button" size="sm" variant="ghost" disabled={locked} onClick={() => void changeLocalVoice({ action: "select", mode: "cloud" })}>切换回原语音输入</Button>}
			{status.mode === "cloud" && <p className="text-xs text-muted-foreground">当前沿用原语音输入。下载中文或英文包后选择「使用」，才会切换为离线听写。</p>}
		</> : <p className="text-xs text-muted-foreground">{localVoiceSupported() ? "正在读取已安装语音包…" : "当前环境不支持离线语音。"}</p>}
		{recording && <p role="status" className="text-xs text-muted-foreground">结束录音后可更改语音引擎。</p>}
		{busy && <p role="status" className="text-xs text-muted-foreground">正在下载或校验语音资源，请保持应用打开。</p>}
		{error && <p role="status" className="text-xs text-[var(--semantic-stuck)]">{error} <button type="button" className="underline" onClick={() => void readLocalVoiceStatus().catch(() => {})}>重试读取</button></p>}
	</section>;
}
