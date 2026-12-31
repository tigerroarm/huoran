/**
 * Thin adapters over TinyASR's Apache-2.0 C/WASM interface and Mili's
 * Apache-2.0 wasm-bindgen interface. See docs/local-voice.md for provenance.
 * All user PCM and text stay inside the worker; only static assets are read.
 */
export const MAX_CAPTURE_SECONDS = 60;

export function joinWords(words) {
	let text = "";
	for (const word of words) {
		if (!word || typeof word.text !== "string") continue;
		text += (text && !word.join ? " " : "") + word.text;
	}
	return text.trim();
}

export async function loadTinyAsr({ wasm, model, vad, language }) {
	const { instance } = await WebAssembly.instantiate(wasm, { env: { now: () => performance.now() / 1000 } });
	const x = instance.exports;
	const memory = () => new Uint8Array(x.memory.buffer);
	function string(pointer) {
		if (!pointer) return "";
		const bytes = memory();
		let end = pointer;
		while (end < bytes.length && bytes[end]) end++;
		return new TextDecoder().decode(bytes.subarray(pointer, end));
	}
	function put(bytes) {
		const pointer = x.tinyasr_alloc(bytes.length);
		if (!pointer) throw new Error("本机语音内存不足");
		memory().set(bytes, pointer);
		return [pointer, bytes.length];
	}
	function free([pointer, size]) { x.tinyasr_dealloc(pointer, size); }
	let modelPointer = 0;
	const err = x.tinyasr_alloc(512);
	try {
		const weights = put(new Uint8Array(model));
		let vadBytes;
		try {
			vadBytes = put(new Uint8Array(vad));
			memory()[err] = 0;
			modelPointer = x.tinyasr_load(weights[0], weights[1], vadBytes[0], vadBytes[1], err, 512);
			if (!modelPointer) throw new Error("模型加载失败：" + string(err));
		} finally { free(weights); if (vadBytes) free(vadBytes); }
	} finally { x.tinyasr_dealloc(err, 512); }
	return {
		transcribe(pcm) {
			if (!(pcm instanceof Float32Array) || pcm.length > 16000 * MAX_CAPTURE_SECONDS || !pcm.every(Number.isFinite)) throw new Error("录音数据无效或超过一分钟");
			if (!pcm.length) return "";
			if (!modelPointer) throw new Error("本机识别已停止");
			let file = 0;
			const err = x.tinyasr_alloc(512);
			try {
				const lang = put(new TextEncoder().encode(language + "\0"));
				try {
					memory()[err] = 0;
					file = x.tinyasr_file_new(modelPointer, lang[0], 4, err, 512);
					if (!file) throw new Error("无法启动离线识别：" + string(err));
				} finally { free(lang); }
				const words = [];
				function drain() {
					for (let result; (result = x.tinyasr_file_next(file));) {
						const parsed = JSON.parse(string(result));
						if (Array.isArray(parsed)) words.push(...parsed);
					}
				}
				for (let offset = 0; offset < pcm.length; offset += 80000) {
					const part = pcm.subarray(offset, offset + 80000);
					const pointer = x.tinyasr_alloc(part.byteLength);
					try {
						new Float32Array(x.memory.buffer, pointer, part.length).set(part);
						x.tinyasr_file_push(file, pointer, part.length);
					} finally { x.tinyasr_dealloc(pointer, part.byteLength); }
					drain();
				}
				x.tinyasr_file_finish(file);
				drain();
				return joinWords(words);
			} finally { if (file) x.tinyasr_file_free(file); x.tinyasr_dealloc(err, 512); }
		},
		dispose() { if (modelPointer) { x.tinyasr_free(modelPointer); modelPointer = 0; } },
	};
}
export async function transcribeTiny({ pcm, ...assets }) {
	const engine = await loadTinyAsr(assets);
	try { return engine.transcribe(pcm); } finally { engine.dispose(); }
}

export async function synthesizeMili({ module, wasm, yomi, voice, text, onAudio }) {
	const clean = String(text).trim();
	if (!clean || clean.length > 1500) throw new Error("朗读文字为空或过长");
	await module.default({ module_or_path: wasm });
	const engine = new module.Mili();
	let total = 0;
	try {
		engine.load_yomi(new Uint8Array(yomi));
		const bytes = new Uint8Array(voice);
		const address = module.reserve(bytes.length);
		new Uint8Array(module.wasm_memory().buffer, address, bytes.length).set(bytes);
		const id = engine.load_voice();
		const sampleRate = engine.sample_rate();
		const sentences = JSON.parse(engine.read(clean));
		for (const sentence of sentences) {
			const speech = engine.speak(sentence.symbols, Uint8Array.from(sentence.tones), id, 0, 1, 0, 0);
			try {
				const audio = speech.audio();
				total += audio.length;
				if (sampleRate !== 24000 || total > 24000 * 300 || !audio.every(Number.isFinite)) throw new Error("离线朗读返回无效音频");
				onAudio(audio, sampleRate);
			} finally { speech.free(); }
		}
	} finally { engine.free(); }
}
