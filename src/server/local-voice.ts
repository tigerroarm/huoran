import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { PATHS } from "../../config.ts";
import { isLocalAsrMode, VOICE_PACKS, type LocalAsrMode, type LocalVoiceStatus, type VoicePack } from "../core/local-voice.ts";

// Official WebAssembly artifacts and model weights, pinned by exact size and
// full SHA-256. The installer never follows an arbitrary URL, runs a download,
// or resolves a new upstream version behind the learner's back.
const TINY = "https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/";
const MILI = "https://kevinzhow.github.io/mili-tts/bin/";
const assets = {
	"tinyasr.wasm": { url: TINY + "web/tinyasr.wasm", bytes: 885977, sha: "feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7", type: "application/wasm" },
	"vad.gz": { url: TINY + "models/silero_vad.onnx.gz", bytes: 1936861, sha: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13", type: "application/octet-stream" },
	"zh.gz": { url: TINY + "models/zh.tzf.gz", bytes: 37248441, sha: "5c381dab6ed388ac485c957835e3fe0d67edaebf00c98163b0666dabab478eea", type: "application/octet-stream" },
	"en.gz": { url: TINY + "models/en-ru-uk.tzf.gz", bytes: 33400935, sha: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53", type: "application/octet-stream" },
	"mili.wasm": { url: MILI + "simd-2ebd33d122.wasm", bytes: 3736805, sha: "2ebd33d122f4d3828572a2f55b566af40b8c56687b30dcdc521ec306d6bae1b3", type: "application/wasm" },
	"mili.js": { url: MILI + "simd-cd0c0c9bce.js", bytes: 23505, sha: "cd0c0c9bce400703b791926ff47cc1a012d59f7f794d54a66a713792c4329b08", type: "text/javascript; charset=utf-8" },
	"yomi.gguf": { url: MILI + "yomi-fe32d8f5f5.gguf", bytes: 1969088, sha: "fe32d8f5f578ffae197ff47a2e3851adc4b15ceafe1a2394245f40fe69d10a7d", type: "application/octet-stream" },
	"suqing.gguf": { url: MILI + "suqing-37d2f9f175.gguf", bytes: 5054688, sha: "37d2f9f1754fe12b677038dc17d2cbfef2ca4c29d0d1af244312efb31af5c8f0", type: "application/octet-stream" },
} as const;
type Asset = keyof typeof assets;
export const PACK_ASSETS: Record<VoicePack, readonly Asset[]> = {
	"asr-zh": ["tinyasr.wasm", "vad.gz", "zh.gz"],
	"asr-en": ["tinyasr.wasm", "vad.gz", "en.gz"],
	"tts-zh": ["mili.wasm", "mili.js", "yomi.gguf", "suqing.gguf"],
};
export function isVoiceAsset(value: string): value is Asset {
	return Object.hasOwn(assets, value);
}

export class VoicePackStore {
	private installing = false;
	constructor(private readonly directory: string, private readonly request: typeof fetch = fetch) {}
	private file(name: Asset) { return path.join(/* turbopackIgnore: true */ this.directory, assets[name].sha + "-" + name); }
	private async verified(name: Asset) {
		try {
			const file = this.file(name);
			const st = await fs.lstat(/* turbopackIgnore: true */ file);
			if (!st.isFile() || st.size !== assets[name].bytes) return null;
			const bytes = await fs.readFile(/* turbopackIgnore: true */ file);
			return createHash("sha256").update(bytes).digest("hex") === assets[name].sha ? bytes : null;
		} catch { return null; }
	}
	async status(): Promise<LocalVoiceStatus> {
		let mode: LocalAsrMode = "cloud";
		try {
			const stored = JSON.parse(await fs.readFile(path.join(/* turbopackIgnore: true */ this.directory, "mode.json"), "utf8"));
			if (isLocalAsrMode(stored)) mode = stored;
			else throw new Error("invalid voice mode");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("语音设置无法读取，请修复后重试。");
		}
		// Status is cheap (no loading/reading model weights). Every actual
		// asset read still verifies the full digest before it reaches WASM.
		const packs = {} as LocalVoiceStatus["packs"];
		for (const pack of VOICE_PACKS) {
			let installed = true;
			for (const name of PACK_ASSETS[pack]) {
				try {
					const s = await fs.lstat(/* turbopackIgnore: true */ this.file(name));
					if (!s.isFile() || s.size !== assets[name].bytes) installed = false;
				} catch { installed = false; }
			}
			packs[pack] = { installed, bytes: PACK_ASSETS[pack].reduce((n, name) => n + assets[name].bytes, 0) };
		}
		return { mode, packs };
	}
	async getAsset(name: Asset) {
		const bytes = await this.verified(name);
		if (!bytes) return null;
		return { bytes, contentType: assets[name].type };
	}
	async install(pack: VoicePack, signal?: AbortSignal) {
		if (this.installing) throw new Error("已有语音包正在下载，请稍后重试。");
		this.installing = true;
		try {
			await fs.mkdir(/* turbopackIgnore: true */ this.directory, { recursive: true, mode: 0o700 });
			for (const name of PACK_ASSETS[pack]) {
				signal?.throwIfAborted();
				if (await this.verified(name)) continue;
				const spec = assets[name];
				const response = await this.request(spec.url, {
					redirect: "error", credentials: "omit", cache: "no-store",
					signal: AbortSignal.any([AbortSignal.timeout(180000), ...(signal ? [signal] : [])]),
				});
				if (!response.ok || !response.body) throw new Error("语音资源下载失败，请检查网络后重试。");
				const reader = response.body.getReader(), chunks: Uint8Array[] = [];
				let length = 0;
				try {
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						length += value.length;
						if (length > spec.bytes) throw new Error("语音资源大小不符");
						chunks.push(value);
					}
				} finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
				const data = Buffer.concat(chunks, length);
				if (length !== spec.bytes || createHash("sha256").update(data).digest("hex") !== spec.sha) {
					throw new Error("语音资源校验失败：上游可能更新，请勿使用未经验证的文件。");
				}
				signal?.throwIfAborted();
				const target = this.file(name), temp = target + "." + randomUUID() + ".tmp";
				try {
					await fs.writeFile(/* turbopackIgnore: true */ temp, data, { flag: "wx", mode: 0o600 });
					await fs.rename(/* turbopackIgnore: true */ temp, target);
				} finally { await fs.rm(/* turbopackIgnore: true */ temp, { force: true }).catch(() => {}); }
			}
			return this.status();
		} finally { this.installing = false; }
	}
	async remove(pack: VoicePack) {
		if (this.installing) throw new Error("正在下载语音包，请稍后再删除。");
		const status = await this.status();
		for (const name of PACK_ASSETS[pack]) {
			// Keep shared ASR runtime/VAD when the other complete pack needs them.
			if (VOICE_PACKS.some(other => other !== pack && status.packs[other].installed && PACK_ASSETS[other].includes(name))) continue;
			await fs.rm(/* turbopackIgnore: true */ this.file(name), { force: true });
		}
		// Retain the selected offline mode even after removal. Recording
		// must fail closed until reinstalled or explicitly switched to cloud.
		return this.status();
	}
	async select(mode: LocalAsrMode) {
		const status = await this.status();
		if (mode !== "cloud" && !status.packs[mode].installed) throw new Error("请先下载对应的离线听写包。");
		await fs.mkdir(/* turbopackIgnore: true */ this.directory, { recursive: true, mode: 0o700 });
		const target = path.join(/* turbopackIgnore: true */ this.directory, "mode.json");
		const temp = target + "." + randomUUID() + ".tmp";
		try {
			await fs.writeFile(/* turbopackIgnore: true */ temp, JSON.stringify(mode), { flag: "wx", mode: 0o600 });
			await fs.rename(/* turbopackIgnore: true */ temp, target);
		} finally { await fs.rm(/* turbopackIgnore: true */ temp, { force: true }).catch(() => {}); }
		return this.status();
	}
}
export const voicePacks = new VoicePackStore(path.join(/* turbopackIgnore: true */ PATHS.data, "local-voice-v1"));
