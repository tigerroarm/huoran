/** Real production desktop chat with an isolated synthetic lesson.
 * No model/provider calls; verify the actual app's chat request at the
 * boundary with a synthetic catalog/reply. The no-model path is real too.
 * Run npm run build && node scripts/smoke-whiteboard-lesson.mjs --out /tmp/board
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";

const root = path.resolve(process.env.HUORAN_BOARD_BASELINE_ROOT ?? path.join(import.meta.dirname, ".."));
const baseline = Boolean(process.env.HUORAN_BOARD_BASELINE_ROOT);
const home = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-board-home-"));
const data = path.join(home, "data");
const outIdx = process.argv.indexOf("--out");
const out = outIdx > 0 ? path.resolve(process.argv[outIdx + 1]) : fs.mkdtempSync(path.join(os.tmpdir(), "huoran-board-evidence-"));
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.join(data, "chats"), { recursive: true });
fs.writeFileSync(path.join(home, "auth.json"), "{}");
const chatId = "chat_board_fixture";
const details = {
	version: 1, title: "反向传播：梯度从哪里来？", subtitle: "用一个小例子看懂链式法则。",
	layout: "focus", blocks: [
		{ type: "explain", title: "先建立直觉", body: "每经过一层，都要乘上那一层的局部导数。\n\n把这个数乘进去，才能知道它对上一层的影响。" },
		{ type: "formula", title: "链式法则", formula: "\\frac{\\partial L}{\\partial x} = \\frac{\\partial L}{\\partial y} \\cdot \\frac{\\partial y}{\\partial x}", note: "方向沿着计算图反过来。" },
		{ type: "explorer", title: "从割线到切线", preset: "secant-tangent", caption: "移动 Δt，观察局部变化率。" },
		{ type: "quiz", question: "如果每层都乘一个 0.25 的数，梯度会怎样？", options: ["变大", "变小", "不变"], answer: "B", explanation: "SECRET_ANSWER_FIXTURE 乘法会缩小梯度。" },
	],
	actions: [{ label: "再做一道练习", prompt: "请给我一道关于反向传播的迁移题" }],
};
const now = Date.now();
const messages = [
	{ id: "fixture_user", role: "user", content: [{ type: "text", text: "请讲解反向传播。" }], timestamp: now - 3000 },
	{ id: "fixture_assistant", role: "assistant", content: [{ type: "text", text: "我们沿着板书看看。" }, { type: "toolCall", id: "fixture_board", name: "study_ui", arguments: details }], stopReason: "toolUse", timestamp: now - 2000 },
	{ id: "fixture_tool", role: "toolResult", toolCallId: "fixture_board", toolName: "study_ui", content: [{ type: "text", text: "图文讲解已整理" }], details, isError: false, timestamp: now - 1000 },
	{ id: "fixture_end", role: "assistant", content: [{ type: "text", text: "可以继续练习。" }], stopReason: "stop", timestamp: now },
];
fs.writeFileSync(path.join(data, "chats", chatId + ".json"), JSON.stringify({ version: 2,id:chatId,title:"白板验收 · 反向传播",createdAt:new Date(now).toISOString(),updatedAt:new Date(now).toISOString(),messages }));
const physicsId = "chat_board_physics";
const physics = { title:"欧姆定律",layout:"focus",blocks:[
	{type:"explain",title:"观察条件",body:"保持定值电阻不变，改变理想直流电源电压，观察电流。"},
	{type:"explorer",title:"电路实验",preset:"ohms-law",caption:"替换元件，比较电流变化。"},
	{type:"table",title:"对照数据",columns:["U","R","I"],rows:[["6 V","10 Ω","0.6 A"],["6 V","20 Ω","0.3 A"]]},
]};
const physicsMessages=messages.map(message=>message.role==="toolResult"?{...message,details:physics,toolCallId:"fixture_physics"}:
	message.role==="assistant"&&message.stopReason==="toolUse"?{...message,content:[{type:"toolCall",id:"fixture_physics",name:"study_ui",arguments:physics}]}:message);
fs.writeFileSync(path.join(data,"chats",physicsId+".json"),JSON.stringify({version:2,id:physicsId,title:"白板验收 · 物理",createdAt:new Date(now).toISOString(),updatedAt:new Date(now).toISOString(),messages:physicsMessages}));

const socket = net.createServer();
socket.listen(0,"127.0.0.1"); await once(socket,"listening");
const port = socket.address().port;
await new Promise(resolve=>socket.close(resolve));
const origin = "http://127.0.0.1:" + port;
const env = { PATH: process.env.PATH, HOME:home, NODE_ENV:"production", LH_DATA_DIR:data, LH_AUTH_FILE:path.join(home,"auth.json"), LH_IGNORE_ENV_KEYS:"1", NEXT_TELEMETRY_DISABLED:"1", LH_PUBLIC_DEMO:"0" };
const server = spawn(process.execPath,[path.join(root,"node_modules/next/dist/bin/next"),"start","--hostname","127.0.0.1","--port",String(port)],{cwd:root,env,stdio:["ignore","pipe","pipe"]});
let logs = "", browser;
server.stdout.on("data",c=>{logs=(logs+c).slice(-20000);}); server.stderr.on("data",c=>{logs=(logs+c).slice(-20000);});
const errors=[], posts=[], quizPosts=[], unexpectedWrites=[];
let allowCatalog = false, allowPost = false, allowQuiz = false;
const model = { id:"synthetic",name:"Synthetic (no calls)",provider:"fixture",input:["text"],reasoning:false,supportedLevels:["off"],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:8192,maxTokens:1024 };
const slot = {model:{provider:model.provider,id:model.id},thinkingLevel:"off"};
const catalog = {models:[model],providers:[{id:"fixture",label:"Fixture",keyPresent:true}],defaults:null,slots:{strong:slot,cheap:slot,vision:slot},rolePins:{}};
try {
	const deadline = Date.now()+180000;
	while (true) {
		if (server.exitCode !== null || Date.now()>deadline) throw new Error("server failed to start: "+logs);
		try { const r=await fetch(origin+"/api/chats",{signal:AbortSignal.timeout(3000)}); if (r.ok && (await r.json()).chats.some(c=>c.id===chatId)) break; } catch {}
		await new Promise(resolve=>setTimeout(resolve,500));
	}
	browser = await puppeteer.launch({headless:true,userDataDir:path.join(home,"browser"),...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {channel:"chrome"}),args:["--no-sandbox","--disable-dev-shm-usage","--disable-background-networking"]});
	const page = await browser.newPage();
	page.setDefaultTimeout(45000);
	page.on("pageerror",err=>errors.push(err.message));
	await page.setViewport({width:1440,height:900});
	await page.setRequestInterception(true);
	page.on("request",async req=>{
		try {
			const url=new URL(req.url());
			if (url.protocol==="data:"||url.protocol==="blob:") return await req.continue();
			if (url.origin!==origin) return await req.abort();
			if (url.pathname==="/api/events") return await req.respond({status:204});
			if (url.pathname==="/api/models" && allowCatalog) return await req.respond({status:200,contentType:"application/json",body:JSON.stringify(catalog)});
			if (url.pathname==="/api/chat" && req.method()==="POST") {
				posts.push(JSON.parse(req.postData()));
				// Refuse exactly at the model boundary. No provider receives data.
				return await req.respond({status:allowPost?503:500,contentType:"application/json",body:JSON.stringify({code:"models_not_configured",missing:["strong"]})});
			}
			if (url.pathname==="/api/huoran/learning/quiz" && req.method()==="POST" && allowQuiz) {
				quizPosts.push(JSON.parse(req.postData()));
				return await req.continue();
			}
			if (req.method()!=="GET" && req.method()!=="HEAD") {
				// Only appearance preference writes are harmless in the throwaway home.
				if (url.pathname==="/api/settings/appearance" && req.method()==="PUT") return await req.continue();
				unexpectedWrites.push([req.method(),url.pathname]); return await req.abort();
			}
			return await req.continue();
		} catch(e) {if(!/Target closed|Session closed|Invalid InterceptionId/.test(String(e))) errors.push(String(e));}
	});
	async function open(id=chatId) {
		await page.goto(origin+"/chat/"+id,{waitUntil:"domcontentloaded",timeout:120000});
		await page.waitForSelector('[data-testid="study-ui-card"]',{visible:true,timeout:120000});
		await page.evaluate(()=>document.fonts.ready);
		await page.waitForSelector('[data-testid="composer"]');
		await page.$eval('[data-testid="study-ui-card"]',el=>el.scrollIntoView({block:"start"}));
	}
	async function closeSetup() {
		await page.waitForSelector('[data-testid="setup-dialog"]',{visible:true});
		await page.click('[data-testid="setup-close"]');
		await page.waitForSelector('[data-testid="setup-dialog"]',{hidden:true});
	}
	async function click(label) {
		const handle=await page.evaluateHandle(text=>{
			const buttons=[...document.querySelectorAll('[data-testid="study-ui-card"] button')];
			return buttons.find(b=>(b.textContent.trim()===text || b.getAttribute("aria-label")===text) && b.getBoundingClientRect().height>0 && !b.disabled)??null;
		},label);
		const button=handle.asElement(); assert.ok(button, "button not found/enabled: "+label);
		try { await button.click(); } finally { await handle.dispose(); }
	}
	async function visibleModules() {
		return page.$$eval('[data-board-module]',els=>els.filter(el=>el.getBoundingClientRect().height>0).map(el=>Number(el.dataset.boardModule)));
	}
	async function waitModules(expected) {
		await page.waitForFunction(value=>JSON.stringify([...document.querySelectorAll('[data-board-module]')].filter(el=>el.getBoundingClientRect().height>0).map(el=>Number(el.dataset.boardModule)))===JSON.stringify(value),{},expected);
	}
	async function screenshot(name,selector='[data-testid="study-ui-card"]') {
		const element=await page.$(selector); assert.ok(element);
		await element.evaluate(el => el.scrollIntoView({block:"start"}));
		await new Promise(resolve => setTimeout(resolve,250));
		await page.screenshot({path:path.join(out,name+".png")});
	}
	await open();
	await screenshot(baseline?"baseline-article":"article");
	if (!baseline) {
		assert.deepEqual(await visibleModules(),[0,1,2,3]);
		assert.equal(posts.length,0);
		await click("进入板书"); await waitModules([0]);
		await screenshot("board-1440-light");
		await click("圈一下");
		await page.$eval('[data-board-module="0"] .lh-canvas-prose',el=>el.scrollIntoView({block:"center"}));
		const box=await page.$eval('[data-board-module="0"] .lh-canvas-prose',el=>{const r=el.getBoundingClientRect();return {x:r.x+5,y:r.y+5,w:Math.min(r.width-10,300),h:Math.min(r.height-10,45)};});
		await page.mouse.move(box.x,box.y); await page.mouse.down(); await page.mouse.move(box.x+box.w,box.y+box.h,{steps:10}); await page.mouse.up();
		await page.waitForSelector('[data-testid="whiteboard-ask"]',{visible:true});
		assert.match(await page.$eval('[data-testid="whiteboard-ask"]',el=>el.innerText),/圈选答疑|局部导数/);
		await page.type('textarea[aria-label="板书疑问"]',"为什么这里要相乘？");
		await screenshot("circle-ask",'[data-testid="whiteboard-ask"]');
		assert.equal(posts.length,0,"circle and draft do not send");
		await page.keyboard.press("Escape");
		await page.waitForSelector('[data-testid="whiteboard-ask"]',{hidden:true});
		await page.evaluate(()=>{
			const el=document.querySelector('[data-board-module="0"] .lh-canvas-prose p');
			if(!el) throw new Error("missing board paragraph");
			const range=document.createRange(); range.selectNodeContents(el);
			const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
			el.dispatchEvent(new PointerEvent("pointerup",{bubbles:true}));
		});
		await page.waitForFunction(()=>[...document.querySelectorAll('[data-testid="study-ui-card"] button')].some(el=>el.textContent.includes("引用选中文字")));
		await click("引用选中文字"); assert.match(await page.$eval('[data-testid="whiteboard-ask"]',el=>el.innerText),/局部导数/);
		await page.keyboard.press("Escape");
		await click("下一页"); await waitModules([1]); await screenshot("formula");
		await click("下一页"); await waitModules([2]);
		const slider=await page.$('[data-board-module="2"] [data-testid="explorer-slider"]'); assert.ok(slider);
		await slider.focus(); await page.keyboard.press("Home");
		await page.waitForFunction(()=>document.querySelector('[data-board-module="2"] [data-testid="explorer-dt-value"]').textContent.includes("0.05"));
		await screenshot("interactive-explorer");
		await click("上一页"); await waitModules([1]); await click("下一页"); await waitModules([2]);
		assert.match(await page.$eval('[data-board-module="2"] [data-testid="explorer-dt-value"]',el=>el.textContent),/0.05/);
		await click("下一页"); await waitModules([3]);
		assert.doesNotMatch(await page.$eval('[data-board-module="3"]',el=>el.innerText),/SECRET_ANSWER_FIXTURE/);
		await click("问本页");
		await page.waitForSelector('[data-testid="whiteboard-ask"]',{visible:true});
		await click("关闭答疑").catch(async()=>{await page.click('button[aria-label="关闭答疑"]')});
		await click("我来讲一遍"); await waitModules([]);
		await page.waitForSelector('[data-testid="whiteboard-retell"]',{visible:true});
		assert.ok(await page.$eval('[data-testid="whiteboard-retell"] button:last-of-type',el=>el.disabled).catch(()=>true));
		await page.type('textarea[aria-label="我的复述"]',"我认为梯度变小是因为前面的层不重要。");
		await screenshot("retell");
		await click("回看板书"); await waitModules([3]); await click("我来讲一遍");
		assert.match(await page.$eval('[data-testid="whiteboard-retell"]',el=>el.innerText),/已回看板书/);
		assert.match(await page.$eval('textarea[aria-label="我的复述"]',el=>el.value),/前面的层不重要/);
		// Reload restores tab-local draft and consulted status, never sends.
		await open(); await waitModules([]);
		assert.match(await page.$eval('textarea[aria-label="我的复述"]',el=>el.value),/前面的层不重要/);
		assert.match(await page.$eval('[data-testid="whiteboard-retell"]',el=>el.innerText),/已回看板书/);
		assert.equal(posts.length,0);
		// Real no-key flow: opens host's setup dialog and keeps the draft.
		await click("请导师反馈");
		await page.waitForFunction(()=>document.querySelector('[data-testid="whiteboard-lesson"]')?.innerText.includes("未确认发送成功"));
		assert.equal(posts.length,0);
		assert.match(await page.$eval('textarea[aria-label="我的复述"]',el=>el.value),/前面的层不重要/);
		await closeSetup();
		// An isolated catalog exercises the actual POST boundary without a model.
		allowCatalog=true; allowPost=true; await page.evaluate(()=>{for(const key of Object.keys(sessionStorage)) if(key.startsWith("lh.whiteboard.")) sessionStorage.removeItem(key);}); await open();
		await click("进入板书"); await waitModules([0]);
		await page.evaluate(()=>{
			const input=document.querySelector('[data-testid="composer"] [data-file-path-input]');
			if(!input) throw new Error("missing composer");
			input.textContent="另一个还没发送的草稿";
			input.dispatchEvent(new Event("input",{bubbles:true}));
		});
		await click("问本页");
		await page.type('textarea[aria-label="板书疑问"]',"为什么局部导数相乘？");
		await click("请导师讲一下");
		await page.waitForFunction(()=>document.querySelector('[data-testid="whiteboard-lesson"]')?.innerText.includes("未确认发送成功"));
		assert.equal(posts.length,1);
		assert.match(posts[0].input.text,/局部导数相乘/);
		assert.match(posts[0].input.text,/"module":1/);
		assert.equal(posts[0].input.images,undefined);
		assert.match(await page.$eval('[data-testid="composer"] [data-file-path-input]',el=>el.textContent),/另一个还没发送的草稿/);
		assert.match(await page.$eval('textarea[aria-label="板书疑问"]',el=>el.value),/局部导数相乘/);
		await closeSetup();
		await open(); await waitModules([0]);
		await click("我来讲一遍"); await page.type('textarea[aria-label="我的复述"]',"每层相乘，梯度可能减小。");
		await click("请导师反馈");
		await page.waitForFunction(()=>document.querySelector('[data-testid="whiteboard-lesson"]')?.innerText.includes("未确认发送成功"));
		assert.equal(posts.length,2); assert.match(posts[1].input.text,/每层相乘，梯度可能减小/);
		assert.match(posts[1].input.text,/不是已经掌握的证明/); assert.doesNotMatch(posts[1].input.text,/SECRET_ANSWER_FIXTURE/);
		await closeSetup(); await click("回看板书");
		for (const width of [864,1280,1440,1920]) {
			await page.setViewport({width,height:900});
			await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1);
			await screenshot("board-"+width);
		}
		// Exercise the real persisted theme switch in the private workbench.
		await page.setViewport({width:1440,height:900});
		const darkSelector='[aria-label="切换至深色模式"]';
		await page.waitForSelector(darkSelector,{visible:true});
		if (await page.$eval(darkSelector,el=>el.getAttribute("aria-checked"))!=="true") {
			const saved=page.waitForResponse(r=>r.url().endsWith("/api/settings/appearance")&&r.request().method()==="PUT"&&r.ok());
			await page.click(darkSelector); await saved;
		}
		await page.waitForFunction(()=>document.documentElement.classList.contains("dark"));
		for (const width of [864,1280,1440,1920]) {
			await page.setViewport({width,height:900});
			await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1);
			await screenshot("board-dark-"+width);
		}
		// Real server evidence: a model hint request is recorded first,
		// even if the separately intercepted model submission is refused.
		await page.setViewport({width:1440,height:900});
		allowQuiz=true;
		const pageFour=await page.$('[data-testid="whiteboard-lesson"] button[aria-label="第 4 页"]'); assert.ok(pageFour); await pageFour.click();
		await waitModules([3]); await click("问本页");
		await page.type('textarea[aria-label="板书疑问"]',"给我一个提示，不要直接告诉答案。");
		await click("请导师讲一下");
		await page.waitForFunction(()=>document.querySelector('[data-testid="whiteboard-lesson"]')?.innerText.includes("未确认发送成功"));
		assert.equal(posts.length,3);
		assert.deepEqual(quizPosts[0],{source:"chat",chatId,toolCallId:"fixture_board",blockIndex:3,choice:null,hintRequested:true});
		assert.doesNotMatch(posts[2].input.text,/SECRET_ANSWER_FIXTURE/);
		await closeSetup(); await click("关闭答疑");
		await page.evaluate(()=>{
			const button=[...document.querySelectorAll('[data-board-module="3"] button')].find(el=>el.textContent.includes("变小"));
			button.scrollIntoView({block:"center"});
		});
		const option=await page.evaluateHandle(()=>[...document.querySelectorAll('[data-board-module="3"] button')].find(el=>el.textContent.includes("变小")));
		try{await option.asElement().click()}finally{await option.dispose()}
		await click("提交作答");
		await page.waitForFunction(()=>document.querySelector('[data-board-module="3"] [data-testid="study-ui-quiz-feedback-badge"]')?.textContent.includes("提示下答对"));
		assert.equal(quizPosts.length,2);
		assert.equal(quizPosts[1].choice,1);
		await screenshot("assisted-quiz");
		// Independent subject and chat: no cross-lesson draft or progress.
		await open(physicsId); await waitModules([0,1,2]);
		await click("进入板书"); await waitModules([0]); await click("下一页"); await waitModules([1]);
		await page.click('[data-testid="ohms-law-resistor-20"]');
		await page.waitForFunction(()=>document.querySelector('[data-testid="ohms-law-resistor-20"]').getAttribute("aria-pressed")==="true");
		await screenshot("physics-explorer");
		await click("下一页"); await waitModules([2]); await screenshot("physics-table");
		await click("我来讲一遍");
		assert.equal(await page.$eval('textarea[aria-label="我的复述"]',el=>el.value),"");
		assert.equal(posts.length,3);
		assert.deepEqual(unexpectedWrites,[]);
	}
	assert.deepEqual(errors,[]);
	console.log(JSON.stringify({baseline,posts:posts.length,quizPosts:quizPosts.length,errors,unexpectedWrites,out},null,2));
} catch(err) {
	console.error(err,logs);
	throw err;
} finally {
	if(browser) await browser.close().catch(()=>{});
	if(server.exitCode===null){server.kill("SIGTERM"); const timer=setTimeout(()=>server.kill("SIGKILL"),4000); await once(server,"exit").catch(()=>{});clearTimeout(timer);}
	fs.rmSync(home,{recursive:true,force:true});
}
