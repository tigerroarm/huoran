/** End-to-end protocol fixture: real private app, real keyless custom
 * OpenAI-compatible loopback endpoint, actual streaming and saved chat.
 * This is not a real language model or a pedagogical quality evaluation.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import puppeteer from "puppeteer-core";

const root=path.resolve(import.meta.dirname,"..");
assert.ok(fs.existsSync(path.join(root,".next","BUILD_ID")),"Run npm run build first");
const home=fs.mkdtempSync(path.join(os.tmpdir(),"huoran-whiteboard-provider-"));
const data=path.join(home,"data"), chatId="chat_board_protocol", model="whiteboard-fixture";
const requests=[], errors=[], wirePaths=[];
let browser,app,logs="";
const provider=http.createServer((req,res)=>{
	wirePaths.push(req.method+" "+req.url);
	if(req.method==="GET"&&req.url==="/v1/models"){
		res.writeHead(200,{"content-type":"application/json"});
		res.end(JSON.stringify({object:"list",data:[{id:model,object:"model",owned_by:"local-fixture"}]}));return;
	}
	if(req.method!=="POST"||req.url!=="/v1/chat/completions"){res.writeHead(404);res.end();return;}
	let raw="";req.setEncoding("utf8");req.on("data",c=>{raw+=c;if(raw.length>1_000_000)req.destroy();});
	req.on("end",()=>{
		try{
			const input=JSON.parse(raw);
			const user=input.messages?.filter(m=>m.role==="user").at(-1);
			const text=JSON.stringify(user?.content);
			const retell=text.includes("逐句核对");
			const question=text.includes("板书定位信息");
			requests.push({model:input.model,stream:input.stream,text,retell,question,keyless:req.headers.authorization==="Bearer not-needed"});
			if(input.model!==model||(!retell&&!question)){res.writeHead(400,{"content-type":"application/json"});res.end(JSON.stringify({error:{message:"Unexpected fixture request"}}));return;}
			const answer=retell?"你说对了梯度可能变小。误解：不是因为前面的层不重要，而是各层局部导数的连乘。迁移题：如果三个局部导数分别是 0.5、2、0.25，梯度变为原来的多少？":"局部导数表示每一层对输入变化的放大或缩小，连续经历多层时，变化量依次乘上各层的比例。";
			res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-cache"});
			const chunk=(delta,finish_reason=null)=>res.write("data: "+JSON.stringify({id:"whiteboard-"+requests.length,object:"chat.completion.chunk",created:1,model,choices:[{index:0,delta,finish_reason}]})+"\n\n");
			chunk({role:"assistant"});chunk({content:answer});chunk({},"stop");res.end("data: [DONE]\n\n");
		}catch{res.writeHead(400);res.end();}
	});
});
provider.listen(0,"127.0.0.1");await once(provider,"listening");
const baseUrl="http://127.0.0.1:"+provider.address().port+"/v1";
const id=randomBytes(16).toString("hex");
const slot={model:{provider:"custom",id:model},thinkingLevel:"off"};
fs.mkdirSync(path.join(data,"chats"),{recursive:true});
const auth=path.join(home,"auth.json");
fs.writeFileSync(auth,JSON.stringify({__learnharness_custom_provider_binding:JSON.stringify({version:1,id,baseUrl,authMode:"keyless"})}));
fs.writeFileSync(path.join(data,"settings.json"),JSON.stringify({version:1,customProvider:{baseUrl,authMode:"keyless",credentialBindingId:id,models:[{id:model,context:32768,maxTokens:2048,reasoning:false}]},models:{strong:slot,cheap:slot,vision:slot}}));
const lesson={title:"反向传播的梯度衰减",layout:"focus",blocks:[{type:"explain",title:"局部导数",body:"每经过一层，就乘这一层的局部导数。"},{type:"formula",title:"三个局部导数",formula:"g_0=g_3(0.25)^3",note:"绝对值小于 1 的连乘会缩小幅值。"}]};
const now=Date.now();
const meta={api:"openai-completions",provider:"custom",model,usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},durationMs:0,thinkingLevel:"off"};
const messages=[
	{id:"wb_user",role:"user",content:"解释梯度衰减。",timestamp:now-3000},
	{...meta,id:"wb_assistant",role:"assistant",content:[{type:"text",text:"用板书理解。"}, {type:"toolCall",id:"wb_tool",name:"study_ui",arguments:lesson}],stopReason:"toolUse",timestamp:now-2000},
	{id:"wb_result",role:"toolResult",toolCallId:"wb_tool",toolName:"study_ui",content:[{type:"text",text:"图文讲解完成：局部导数连乘。"}],details:lesson,isError:false,timestamp:now-1000},
	{...meta,id:"wb_end",role:"assistant",content:[{type:"text",text:"可以继续提问。"}],stopReason:"stop",timestamp:now},
];
fs.writeFileSync(path.join(data,"chats",chatId+".json"),JSON.stringify({version:2,id:chatId,direct:true,title:"白板协议验收",createdAt:new Date(now).toISOString(),updatedAt:new Date(now).toISOString(),messages}));
const socket=net.createServer();socket.listen(0,"127.0.0.1");await once(socket,"listening");
const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));const origin="http://127.0.0.1:"+port;
const stopped=()=>app?.exitCode!==null;
try{
	app=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port",String(port)],{cwd:root,env:{PATH:process.env.PATH,HOME:home,LH_DATA_DIR:data,LH_AUTH_FILE:auth,LH_IGNORE_ENV_KEYS:"1",LH_PUBLIC_DEMO:"0",NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1"},stdio:["ignore","pipe","pipe"]});
	for(const stream of [app.stdout,app.stderr])stream.on("data",c=>{logs=(logs+c).slice(-24000)});
	const start=Date.now();
	let catalog;
	while(Date.now()-start<120000&&!stopped()){
		try{const r=await fetch(origin+"/api/models",{signal:AbortSignal.timeout(3000)});if(r.ok){catalog=await r.json();break;}}catch{}
		await new Promise(resolve=>setTimeout(resolve,250));
	}
	assert.equal(catalog?.slots?.strong?.model?.id,model,"real local model must be configured");
	assert.ok(catalog.models.some(m=>m.provider==="custom"&&m.id===model));
	browser=await puppeteer.launch({headless:true,userDataDir:path.join(home,"browser"),...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:"chrome"}),args:["--no-sandbox","--disable-dev-shm-usage","--disable-background-networking"]});
	const page=await browser.newPage();await page.setViewport({width:1440,height:900});page.setDefaultTimeout(60000);
	page.on("pageerror",err=>errors.push(err.message));
	await page.setRequestInterception(true);
	page.on("request",request=>{
		const url=request.url();
		if(url.startsWith(origin+"/")||url.startsWith("data:")||url.startsWith("blob:"))request.continue().catch(()=>{});
		else request.abort().catch(()=>{});
	});
	await page.goto(origin+"/chat/"+chatId,{waitUntil:"domcontentloaded",timeout:120000});
	await page.waitForSelector('[data-testid="whiteboard-lesson"]',{visible:true});await page.waitForSelector('[data-testid="composer"]',{visible:true});
	const click=async label=>{
		const handle=await page.evaluateHandle(text=>[...document.querySelectorAll('[data-testid="whiteboard-lesson"] button')].find(b=>b.textContent.trim()===text&&!b.disabled&&b.getBoundingClientRect().height>0)??null,label);
		try{const el=handle.asElement();assert.ok(el,"Missing "+label);await el.click();}finally{await handle.dispose()}
	};
	async function settled(marker) {
		const deadline=Date.now()+30000;
		let lastRecord;
		while(Date.now()<deadline){
			const response=await fetch(origin+"/api/chats/"+chatId,{signal:AbortSignal.timeout(3000)});
			if(response.ok){const record=await response.json();lastRecord=record;if(!record.turnInFlight&&JSON.stringify(record.messages).includes(marker))return record;}
			await new Promise(resolve=>setTimeout(resolve,250));
		}
		console.error("Fixture diagnostic",JSON.stringify({wirePaths,requests:requests.map(r=>({model:r.model,stream:r.stream,question:r.question,retell:r.retell,text:r.text?.slice(-1000)})),record:lastRecord?.messages?.slice(-3),turnInFlight:lastRecord?.turnInFlight,body:await page.evaluate(()=>document.body.innerText.slice(-1700))}));
		throw Error("Real stream did not persist: "+marker);
	}
	assert.equal(requests.length,0);
	await click("进入板书");await click("问本页");await page.type('textarea[aria-label="板书疑问"]',"为什么这里要相乘？");
	assert.equal(requests.length,0);
	await click("请导师讲一下");
	await settled("连续经历多层时");
	assert.equal(requests.length,1);assert.equal(requests[0].question,true);assert.match(requests[0].text,/为什么这里要相乘/);assert.match(requests[0].text,/局部导数/);
	await page.waitForFunction(()=>document.body.innerText.includes("连续经历多层时"));
	await click("我来讲一遍");
	await page.type('textarea[aria-label="我的复述"]',"因为前面的层不重要，所以梯度变小。");
	assert.equal(requests.length,1);
	await click("请导师反馈");
	const record=await settled("不是因为前面的层不重要");
	assert.equal(requests.length,2);assert.equal(requests[1].retell,true);assert.match(requests[1].text,/前面的层不重要/);
	assert.match(requests[1].text,/不是已经掌握的证明/);assert.ok(requests.every(r=>r.stream&&r.model===model&&r.keyless));
	await page.waitForFunction(()=>document.body.innerText.includes("迁移题"));
	assert.ok(JSON.stringify(record.messages).includes("迁移题"));
	const ledger=path.join(data,"huoran","learning.sqlite");
	if(fs.existsSync(ledger)){const db=new DatabaseSync(ledger,{readOnly:true});try{assert.equal(Number(db.prepare("SELECT count(*) AS n FROM attempts").get().n),0);}finally{db.close()}}
	assert.deepEqual(errors,[]);
	const out=process.argv[process.argv.indexOf("--out")+1];
	if(process.argv.includes("--out")&&out){fs.mkdirSync(out,{recursive:true});await page.screenshot({path:path.join(out,"feedback-protocol-fixture.png")});}
	console.log(JSON.stringify({provider:"local protocol fixture (not a model)",requests:requests.length,storedFeedback:true,learningAttempts:0,pageErrors:errors}));
}catch(error){console.error(error,logs.slice(-2500));throw error}
finally{await browser?.close().catch(()=>{});if(app&&!stopped()){app.kill("SIGTERM");const timer=setTimeout(()=>app.kill("SIGKILL"),4000);await once(app,"exit").catch(()=>{});clearTimeout(timer);}provider.closeAllConnections();await new Promise(resolve=>provider.close(resolve));fs.rmSync(home,{recursive:true,force:true});}
