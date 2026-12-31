import { loadTinyAsr, synthesizeMili } from "./runtime.mjs";

const prefix = "/api/local-voice/assets/";
async function bytes(name) {
	const response = await fetch(prefix + name, { cache: "no-store" });
	if (!response.ok) throw new Error("语音包缺失或损坏，请在设置中重新下载。");
	return response.arrayBuffer();
}
async function unpack(name) {
	const data = await bytes(name);
	return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}
let busy = false;
let prepared = null;
let preparedMode = null;
function prepare(mode) {
	if (mode !== "asr-zh" && mode !== "asr-en") throw new Error("未知离线语言");
	if (prepared && preparedMode === mode) return prepared;
	const chinese = mode === "asr-zh";
	preparedMode = mode;
	prepared = Promise.all([bytes("tinyasr.wasm"), unpack(chinese ? "zh.gz" : "en.gz"), unpack("vad.gz")])
		.then(([wasm, model, vad]) => loadTinyAsr({ wasm, model, vad, language: chinese ? "zh-Hans" : "en" }));
	// The stop request will receive this rejection even if model loading
	// fails before the learner finishes talking. Avoid an unhandled error.
	prepared.catch(() => {});
	return prepared;
}
self.onmessage = async ({ data }) => {
	if (data.type === "prepare-asr") {
		try { prepare(data.mode); } catch (error) { postMessage({ type: "error", message: error.message }); }
		return;
	}
	if (busy) return;
	busy = true;
	try {
		if (data.type === "asr") {
			const engine = await prepare(data.mode);
			try { postMessage({ type: "transcript", text: engine.transcribe(data.pcm) }); }
			finally { engine.dispose(); prepared = null; preparedMode = null; }
		} else if (data.type === "tts") {
			// The module URL is same-origin and only returns a pinned, hash-
			// verified upstream artifact. No learner text goes to its source.
			const [module, wasm, yomi, voice] = await Promise.all([import(prefix + "mili.js"), bytes("mili.wasm"), bytes("yomi.gguf"), bytes("suqing.gguf")]);
			await synthesizeMili({ module, wasm, yomi, voice, text: data.text, onAudio(audio, sampleRate) {
				postMessage({ type: "audio", audio, sampleRate }, [audio.buffer]);
			} });
			postMessage({ type: "done" });
		}
	} catch (err) { postMessage({ type: "error", message: err instanceof Error ? err.message : "本机语音处理失败" }); }
	finally { busy = false; }
};
