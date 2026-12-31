import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { VoicePackStore, isVoiceAsset } from "../src/server/local-voice.ts";
import { MAX_LOCAL_AUDIO_BYTES, createLocalAsrRun } from "../components/local-voice-client.ts";

test("pack store starts without network work and rejects arbitrary assets and unavailable engine", async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), "huoran-voice-test-"));
	let calls = 0;
	try {
		const store = new VoicePackStore(dir, async () => { calls++; return new Response("corrupt"); });
		const before = await store.status();
		assert.equal(before.mode, "cloud");
		assert.equal(before.packs["asr-zh"].installed, false);
		assert.equal(calls, 0);
		assert.equal(isVoiceAsset("../mode.json"), false);
		assert.equal(isVoiceAsset("constructor"), false);
		await assert.rejects(store.select("asr-zh"), /先下载/);
		await assert.rejects(store.install("asr-zh"), /校验失败/);
		assert.equal(calls, 1);
		assert.equal((await store.status()).packs["asr-zh"].installed, false);
		assert.deepEqual(await fs.readdir(dir), []);
		await store.select("cloud");
		assert.equal((await new VoicePackStore(dir).status()).mode, "cloud");
		await fs.writeFile(path.join(dir, "mode.json"), "{broken");
		await assert.rejects(store.status(), /无法读取/);
	} finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test("local PCM run is bounded, cancellation rejects and never starts a network request", async () => {
	const run = createLocalAsrRun("asr-zh");
	assert.equal(run.append(new ArrayBuffer(1)), false);
	assert.equal(run.append(new ArrayBuffer(MAX_LOCAL_AUDIO_BYTES)), true);
	assert.equal(run.append(new ArrayBuffer(2)), false);
	run.cancel();
	assert.equal(run.append(new ArrayBuffer(2)), false);
	await assert.rejects(run.finish(), /已取消/);
	assert.equal(await createLocalAsrRun("asr-en").finish(), "");
});

test("public demo cannot access voice settings or pinned executable resources", async () => {
	const previous = process.env.LH_PUBLIC_DEMO;
	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const api = await import("../app/api/local-voice/route.ts");
		const asset = await import("../app/api/local-voice/assets/[name]/route.ts");
		assert.equal((await api.GET(new Request("http://localhost/api/local-voice"))).status, 403);
		assert.equal((await api.POST(new Request("http://localhost/api/local-voice", {
			method: "POST", body: JSON.stringify({ action: "install", pack: "tts-zh" }),
		}))).status, 403);
		assert.equal((await asset.GET(new Request("http://localhost/api/local-voice/assets/mili.js"), {
			params: Promise.resolve({ name: "mili.js" }),
		})).status, 403);
	} finally {
		if (previous === undefined) delete process.env.LH_PUBLIC_DEMO;
		else process.env.LH_PUBLIC_DEMO = previous;
	}
});
