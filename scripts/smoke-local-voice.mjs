/** Real production app + pinned offline voice engines + Chromium microphone.
 * Run after npm run build. Requires --wav an external Mandarin 16-bit WAV
 * fixture (e.g. local Mili-generated lesson). Optional --cache provides an
 * already installed verified model directory; otherwise click downloads in UI.
 * Neither route contacts an LLM or submits any student draft.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import puppeteer from "puppeteer-core";

const root = path.resolve(import.meta.dirname, "..");
const arg = name => process.argv[process.argv.indexOf(name) + 1];
assert.ok(process.argv.includes("--wav"), "Pass a Mandarin WAV fixture with --wav");
const wav = path.resolve(arg("--wav"));
assert.ok(fs.existsSync(wav) && fs.existsSync(path.join(root, ".next", "BUILD_ID")));
const out = process.argv.includes("--out") ? path.resolve(arg("--out")) : fs.mkdtempSync(path.join(os.tmpdir(), "voice-evidence-"));
fs.mkdirSync(out, { recursive: true });
const home = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-voice-"));
const data = path.join(home, "data");
fs.mkdirSync(path.join(data, "chats"), { recursive: true });
fs.writeFileSync(path.join(home, "auth.json"), "{}");
if (process.argv.includes("--cache")) {
	fs.cpSync(path.resolve(arg("--cache")), path.join(data, "local-voice-v1"), { recursive: true });
	fs.writeFileSync(path.join(data, "local-voice-v1", "mode.json"), '"cloud"');
}
const chatId = "chat_voice_fixture", now = Date.now(), title = "反向传播语音测试";
const details = { title, layout: "focus", blocks: [{ type: "explain", title: "梯度", body: "反向传播是沿着计算图反过来求每一层的梯度。为什么要乘上局部导数？" }, { type: "quiz", question: "局部导数怎样组合？", options: ["相加", "相乘"], answer: "B", explanation: "SECRET_ANSWER_VOICE" }] };
const messages = [
	{ id: "fixture_user", role: "user", content: [{ type: "text", text: "讲讲反向传播" }], timestamp: now - 3000 },
	{ id: "fixture_assistant", role: "assistant", content: [{ type: "toolCall", id: "voice_board", name: "study_ui", arguments: details }], stopReason: "toolUse", timestamp: now - 2000 },
	{ id: "fixture_tool", role: "toolResult", toolCallId: "voice_board", toolName: "study_ui", content: [{ type: "text", text: "图文讲解已整理" }], details, isError: false, timestamp: now - 1000 },
	{ id: "fixture_end", role: "assistant", content: [{ type: "text", text: "可以继续练习" }], stopReason: "stop", timestamp: now },
];
fs.writeFileSync(path.join(data, "chats", chatId + ".json"), JSON.stringify({ version: 2, id: chatId, title, createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), messages }));
const socket = net.createServer(); socket.listen(0, "127.0.0.1"); await once(socket, "listening");
const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
const origin = "http://127.0.0.1:" + port;
const env = { PATH: process.env.PATH, HOME: home, NODE_ENV: "production", LH_DATA_DIR: data, LH_AUTH_FILE: path.join(home, "auth.json"), LH_IGNORE_ENV_KEYS: "1", NEXT_TELEMETRY_DISABLED: "1", LH_PUBLIC_DEMO: "0" };
for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS"]) if (process.env[name]) env[name] = process.env[name];
const server = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
let logs = "", browser;
server.stdout.on("data", c => { logs = (logs + c).slice(-20000); }); server.stderr.on("data", c => { logs = (logs + c).slice(-20000); });
const errors = [], external = [], posts = [], requests = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
	const deadline = Date.now() + 180000;
	while (true) {
		if (server.exitCode !== null || Date.now() > deadline) throw new Error("server unavailable: " + logs);
		try { if ((await fetch(origin + "/api/local-voice")).ok) break; } catch {}
		await sleep(500);
	}
	browser = await puppeteer.launch({ headless: true, userDataDir: path.join(home, "browser"), ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }),
		args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-background-networking", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--use-file-for-fake-audio-capture=" + wav, "--autoplay-policy=no-user-gesture-required"] });
	const page = await browser.newPage();
	page.setDefaultTimeout(120000);
	await page.setViewport({ width: 1440, height: 900 });
	page.on("pageerror", err => errors.push(err.message));
	await page.setRequestInterception(true);
	page.on("request", async req => {
		const url = new URL(req.url());
		try {
			if (url.protocol === "data:" || url.protocol === "blob:") return await req.continue();
			if (url.origin !== origin) { external.push(url.origin); return await req.abort(); }
			if (url.pathname === "/api/events") return await req.respond({ status: 204 });
			if (url.pathname === "/api/chat" && req.method() === "POST") { posts.push(req.postData()); return await req.abort(); }
			if (url.pathname.startsWith("/api/local-voice") || url.pathname.startsWith("/api/stt")) requests.push({ method:req.method(), path:url.pathname, query:url.search, body:req.method()==="POST"?req.postData():undefined });
			return await req.continue();
		} catch {}
	});
	// Observe actual audio scheduling (not a stub: forward to real Web Audio).
	await page.evaluateOnNewDocument(() => {
		window.__voiceSamples = 0; window.__voiceStarts = 0;
		const original = AudioContext.prototype.createBuffer;
		AudioContext.prototype.createBuffer = function(channels, length, rate) {
			if (rate === 24000) window.__voiceSamples += length;
			return original.call(this, channels, length, rate);
		};
		const start = AudioBufferSourceNode.prototype.start;
		AudioBufferSourceNode.prototype.start = function(...args) {
			if (this.buffer?.sampleRate === 24000) window.__voiceStarts++;
			return start.apply(this, args);
		};
	});
	async function clickText(scope, label) {
		await page.waitForFunction((s,l)=>[...document.querySelectorAll(s+" button")].some(b=>!b.disabled&&b.getBoundingClientRect().height>0&&(b.textContent.trim()===l||b.getAttribute("aria-label")===l)),{},scope,label);
		const h=await page.evaluateHandle((s,l)=>[...document.querySelectorAll(s+" button")].find(b=>!b.disabled&&b.getBoundingClientRect().height>0&&(b.textContent.trim()===l||b.getAttribute("aria-label")===l)),scope,label);
		try{await h.asElement().click()}finally{await h.dispose()}
	}
	async function openChat() {
		await page.goto(origin+"/chat/"+chatId,{waitUntil:"domcontentloaded"});
		await page.waitForSelector('[data-testid="study-ui-card"]',{visible:true});
		await page.waitForSelector('[data-testid="composer"]',{visible:true});
	}
	async function screenshot(name) { await sleep(200); await page.screenshot({path:path.join(out,name+".png")}); }
	await openChat();
	await clickText("body","设置");
	await page.waitForSelector('[data-testid="settings-dialog"]',{visible:true});
	const keys = '[data-testid="settings-nav-keys"]';
	await page.click(keys);
	const settings='[data-testid="local-voice-setting"]';
	await page.waitForSelector(settings,{visible:true});
	await page.$eval(settings, el=>el.scrollIntoView({block:"center"}));
	await screenshot("voice-settings-before");
	for (const pack of ["asr-zh","asr-en","tts-zh"]) {
		const sel='[data-testid="voice-install-'+pack+'"]';
		if (await page.$(sel)) {
			const completed=page.waitForResponse(r=>r.url().endsWith("/api/local-voice")&&r.request().method()==="POST");
			await page.click(sel); const res=await completed; assert.equal(res.status(),200,await res.text());
			await page.waitForFunction(s=>!document.querySelector(s),{},sel);
		}
	}
	await page.evaluate(()=>[...document.querySelectorAll('[data-testid="local-voice-setting"] button')].find(b=>b.textContent.trim()==="使用").scrollIntoView({block:"center"}));
	await clickText(settings,"使用");
	await page.waitForFunction(()=>document.querySelector('[data-testid="local-voice-setting"]')?.innerText.includes("切换回原语音输入"));
	await screenshot("voice-settings-installed");
	for(const width of [864,1280,1920]){
		await page.setViewport({width,height:900});
		await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1);
		await screenshot("voice-settings-"+width);
	}
	await page.setViewport({width:1440,height:900});
	await page.click('[data-testid="settings-close"]');
	await page.waitForSelector('[data-testid="settings-dialog"]',{hidden:true});
	// Main composer: recognition appends only after stopping the real mic.
	await page.waitForFunction(()=>[...document.querySelectorAll('[data-testid="dictation-toggle"]')].some(b=>b.textContent.includes("离线听写")));
	const mic='[data-testid="dictation-toggle"]';
	await page.click(mic); await sleep(7000); await page.click(mic);
	await page.waitForFunction(()=>document.querySelector('[data-testid="composer"] [data-file-path-input]')?.textContent.includes("梯度"));
	const mainText=await page.$eval('[data-testid="composer"] [data-file-path-input]',el=>el.textContent);
	assert.match(mainText,/梯度|导数/);
	await screenshot("composer-transcribed");
	// A new board question has its own draft; does not mutate or send composer.
	await clickText('[data-testid="study-ui-card"]',"进入板书");
	await page.waitForSelector('[data-testid="whiteboard-narration"]',{visible:true});
	await clickText('[data-testid="study-ui-card"]',"本机朗读");
	await page.waitForFunction(()=>window.__voiceSamples>24000&&window.__voiceStarts>0);
	await screenshot("board-narration");
	await clickText('[data-testid="study-ui-card"]',"问本页");
	const ask='[data-testid="whiteboard-ask"]';
	await page.waitForSelector(ask+' '+mic,{visible:true});
	await page.click(ask+' '+mic);
	// A speaker must stop when the student begins recording, not feed the
	// tutor's audio back into the learner's question.
	await page.waitForFunction(()=>{const b=document.querySelector('[data-testid="whiteboard-narration"]');return b?.disabled&&b.getAttribute("aria-label")==="本机朗读"});
	await sleep(7000); await page.click(ask+' '+mic);
	await page.waitForFunction(()=>document.querySelector('textarea[aria-label="板书疑问"]')?.value.includes("梯度"));
	const boardText=await page.$eval('textarea[aria-label="板书疑问"]',el=>el.value);
	assert.match(boardText,/梯度|导数/);
	assert.equal(await page.$eval('[data-testid="composer"] [data-file-path-input]',el=>el.textContent), mainText);
	await screenshot("board-voice-question");
	await page.click(ask+' '+mic); await sleep(300); await clickText(ask,"取消录音");
	await sleep(1000);
	assert.equal(await page.$eval('textarea[aria-label="板书疑问"]',el=>el.value),boardText);
	await clickText(ask,"关闭答疑");
	await clickText('[data-testid="study-ui-card"]',"我来讲一遍");
	const retell='[data-testid="whiteboard-retell"]';
	await page.waitForSelector(retell+' '+mic,{visible:true});
	await page.click(retell+' '+mic); await sleep(7000); await page.click(retell+' '+mic);
	await page.waitForFunction(()=>document.querySelector('textarea[aria-label="我的复述"]')?.value.includes("梯度"));
	await screenshot("board-voice-retell");
	const retellText=await page.$eval('textarea[aria-label="我的复述"]',el=>el.value);
	const audioStats=await page.evaluate(()=>({samples:window.__voiceSamples,starts:window.__voiceStarts}));
	assert.ok(audioStats.samples>24000&&audioStats.starts>0);
	// Reload preserves the student's own transcribed retell, without sending.
	await openChat();
	await page.waitForSelector(retell+' textarea',{visible:true});
	assert.equal(await page.$eval('textarea[aria-label="我的复述"]',el=>el.value),retellText);
	// A student can begin a new study topic by dictating at the homepage too.
	await page.goto(origin+"/",{waitUntil:"domcontentloaded"});
	const homeMic='[data-testid="home-voice-button"][data-voice-mode="offline-tinyasr"]';
	await page.waitForSelector(homeMic,{visible:true});
	await page.click(homeMic); await sleep(7000); await page.click(homeMic);
	await page.waitForFunction(()=>document.querySelector('[data-testid="home-composer-input"]')?.value.includes("梯度"));
	const homeText=await page.$eval('[data-testid="home-composer-input"]',el=>el.value);
	await screenshot("home-voice-input");
	// The actual appearance switch, not an injected class.
	const dark='[aria-label="切换至深色模式"]';
	await page.waitForSelector(dark,{visible:true});
	if(await page.$eval(dark,el=>el.getAttribute("aria-checked"))!=="true") {
		const saved=page.waitForResponse(r=>r.url().endsWith("/api/settings/appearance")&&r.request().method()==="PUT"&&r.ok());
		await page.click(dark); await saved;
	}
	await page.waitForFunction(()=>document.documentElement.classList.contains("dark"));
	await clickText("body","设置"); await page.waitForSelector('[data-testid="settings-dialog"]',{visible:true});
	await page.click(keys); await page.waitForSelector(settings,{visible:true}); await page.$eval(settings,el=>el.scrollIntoView({block:"center"}));
	for (const width of [864,1280,1440,1920]) {
		await page.setViewport({width,height:900});
		await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1);
		await screenshot("voice-settings-dark-"+width);
	}
	// Deliberate removal preserves the chosen local mode and must fail closed.
	const removed=page.waitForResponse(r=>r.url().endsWith("/api/local-voice")&&r.request().method()==="POST");
	await clickText(settings,"移除"); assert.equal((await removed).status(),200);
	const stored=await (await fetch(origin+"/api/local-voice")).json();
	assert.equal(stored.mode,"asr-zh"); assert.equal(stored.packs["asr-zh"].installed,false);
	await page.click('[data-testid="settings-close"]');
	await page.waitForSelector(homeMic,{visible:true}); await page.click(homeMic);
	await page.waitForFunction(()=>document.body.innerText.includes("请先在设置中下载离线语音包"));
	assert.equal(await page.$eval('[data-testid="home-composer-input"]',el=>el.value),homeText);
	assert.equal(posts.length,0);
	assert.equal(requests.filter(x=>x.path==="/api/stt/token"&&!x.query).length,0,"no cloud speech mint");
	assert.deepEqual(errors,[]);
	const result={mainText,boardText,retell:retellText,homeText,audio:audioStats,posts:posts.length,external:[...new Set(external)],errors,requests};
	console.log(JSON.stringify(result,null,2));fs.writeFileSync(path.join(out,"result.json"),JSON.stringify(result,null,2));
} catch (err) {
	console.error(logs);
	try { const tabs = await browser?.pages(); const failed = tabs?.at(-1);
		if (failed) { console.error("browser failure URL:",failed.url(),"page errors:",errors); await failed.screenshot({path:path.join(out,"failure.png")}); }
	} catch {}
	throw err;
}
finally {
	await browser?.close().catch(()=>{});
	server.kill("SIGTERM"); await Promise.race([once(server,"exit"),sleep(3000)]);
	fs.rmSync(home,{recursive:true,force:true});
}
