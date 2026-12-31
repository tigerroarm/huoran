/** Download actual pinned assets through the same production store and
 * generate a short synthetic teacher/student microphone fixture. No LLM,
 * fake recognizer, or user recordings. CI only runs this for voice changes.
 * node --import tsx scripts/prepare-local-voice-smoke.mjs <out-dir>
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { VoicePackStore } from "../src/server/local-voice.ts";
import { synthesizeMili, loadTinyAsr } from "../public/voice/runtime.mjs";
import { gunzipSync } from "node:zlib";

const root = path.resolve(process.argv[2] ?? "voice-smoke-data");
const directory = path.join(root, "models");
await fs.mkdir(root, { recursive: true });
const store = new VoicePackStore(directory);
for (const pack of ["asr-zh", "asr-en", "tts-zh"]) {
	const result = await store.install(pack);
	assert.equal(result.packs[pack].installed, true);
}
async function asset(name) {
	const result = await store.getAsset(name);
	assert.ok(result, "verified asset " + name);
	return result.bytes;
}
const glue = (await fs.readdir(directory)).find(name => name.endsWith("-mili.js"));
assert.ok(glue);
const module = await import(pathToFileURL(path.join(directory, glue)).href);
const text = "反向传播是沿着计算图反过来求每一层的梯度。为什么要乘上局部导数？";
const chunks = [];
await synthesizeMili({ module, wasm: await asset("mili.wasm"), yomi: await asset("yomi.gguf"), voice: await asset("suqing.gguf"), text, onAudio(pcm, rate) {
	assert.equal(rate, 24000); chunks.push(pcm);
} });
const full = new Float32Array(chunks.reduce((sum, pcm) => sum + pcm.length, 0));
let offset = 0; for (const chunk of chunks) { full.set(chunk, offset); offset += chunk.length; }
assert.ok(full.length > 24000 && full.every(Number.isFinite));
const pcm = new Float32Array(Math.floor(full.length * 2 / 3) + 32000); // short trailing silence
for (let i=0; i<Math.floor(full.length*2/3); i++) {
	const pos=i*1.5, left=Math.floor(pos); pcm[i]=full[left]*(1-(pos-left))+(full[left+1]??0)*(pos-left);
}
const engine = await loadTinyAsr({ wasm: await asset("tinyasr.wasm"), model: gunzipSync(await asset("zh.gz")), vad: gunzipSync(await asset("vad.gz")), language:"zh-Hans" });
try {
	const transcript=engine.transcribe(pcm);
	assert.match(transcript,/梯度/); assert.match(transcript,/导数/);
	assert.equal(engine.transcribe(new Float32Array(16000*2)), "");
	console.log(JSON.stringify({ transcript, speechSeconds:full.length/24000, fixture:"real model-generated speech (not human)" }));
} finally { engine.dispose(); }
const header=Buffer.alloc(44);
header.write("RIFF",0);header.writeUInt32LE(36+pcm.length*2,4);header.write("WAVEfmt ",8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
header.writeUInt32LE(16000,24);header.writeUInt32LE(32000,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write("data",36);header.writeUInt32LE(pcm.length*2,40);
const audio=Buffer.alloc(pcm.length*2);
for(let i=0;i<pcm.length;i++) audio.writeInt16LE(Math.round(Math.max(-1,Math.min(1,pcm[i]))*32767),2*i);
await fs.writeFile(path.join(root,"microphone.wav"),Buffer.concat([header,audio]));
