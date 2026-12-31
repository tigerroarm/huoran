/** Drive the actual production workbench using Chrome's synthetic camera and
 * microphone, the pinned local ASR, and a loopback streaming protocol fixture.
 * No cloud speech/LLM; this validates integration, not model teaching quality. */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {randomBytes} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {Resvg} from "@resvg/resvg-js";
import puppeteer from "puppeteer-core";

const root=path.resolve(import.meta.dirname,".."), arg=name=>process.argv[process.argv.indexOf(name)+1];
assert.ok(fs.existsSync(path.join(root,".next","BUILD_ID")),"Run npm run build first");
assert.ok(process.argv.includes("--cache")&&process.argv.includes("--wav"),"Supply prepared offline voice fixture");
const home=fs.mkdtempSync(path.join(os.tmpdir(),"huoran-multimodal-"));
const data=path.join(home,"data"), auth=path.join(home,"auth.json");
const out=process.argv.includes("--out")?path.resolve(arg("--out")):path.join(home,"screenshots");
fs.mkdirSync(path.join(data,"chats"),{recursive:true});fs.mkdirSync(out,{recursive:true});
fs.cpSync(path.resolve(arg("--cache")),path.join(data,"local-voice-v1"),{recursive:true});
fs.writeFileSync(path.join(data,"local-voice-v1","mode.json"),'"asr-zh"');
fs.writeFileSync(auth,"{}");
const vision="fixture-vision",textOnly="fixture-text";
const svg='<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#fff"/><g font-family="sans-serif" font-size="30" fill="#111"><text x="35" y="75">Chain rule</text><text x="35" y="145">y = x^2, L = y^3</text><text x="35" y="215">Find dL/dx at x = 2.</text></g></svg>';
const rendered=new Resvg(svg).render();
const png=path.join(home,"question.png"),y4m=path.join(home,"camera.y4m");
fs.writeFileSync(png,rendered.asPng());
const luminance=Buffer.alloc(640*360), pixels=rendered.pixels;
for(let i=0;i<luminance.length;i++)luminance[i]=Math.round(16+(pixels[4*i]*0.299+pixels[4*i+1]*0.587+pixels[4*i+2]*0.114)*219/255);
const chroma=Buffer.alloc(640*360/2,128),frame=Buffer.concat([Buffer.from("FRAME\n"),luminance,chroma]);
fs.writeFileSync(y4m,Buffer.concat([Buffer.from("YUV4MPEG2 W640 H360 F30:1 Ip A1:1 C420jpeg\n"),...Array(10).fill(frame)]));
const lesson={title:"链式法则：逐层求导",layout:"focus",blocks:[
 {type:"explain",title:"题意与条件",body:"题图给出 y = x²，L = y³，在 x = 2 处求导。"},
 {type:"formula",title:"链式法则",formula:"\\frac{dL}{dx}=\\frac{dL}{dy}\\frac{dy}{dx}",note:"每层对输入变化的比例相乘。"},
 {type:"explain",title:"逐层代入",body:"y=4；dy/dx=4；dL/dy=3y²=48。相乘得到 192。"},
 {type:"quiz",question:"如果 x=1，结果是多少？",options:["6","12"],answer:"A",explanation:"SECRET_MULTIMODAL_ANSWER"}
]};
const requests=[],wirePaths=[],errors=[],external=[];let browser,page,app,logs="",providerFailure;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const provider=http.createServer((req,res)=>{
 wirePaths.push(req.method+" "+req.url);
 if(req.method==="GET"&&req.url==="/v1/models"){res.writeHead(200,{"content-type":"application/json"});return res.end(JSON.stringify({object:"list",data:[textOnly,vision].map(id=>({id,object:"model",owned_by:"local-fixture"}))}));}
 if(req.method!=="POST"||req.url!=="/v1/chat/completions"){res.writeHead(404);return res.end();}
 let raw=""; req.setEncoding("utf8");req.on("data",c=>{raw+=c;if(raw.length>20_000_000)req.destroy();});
 req.on("end",async()=>{
   try{
     const input=JSON.parse(raw);if (!input.messages?.some(m=>m.role==="user")) throw Error("Missing user turn");const user=input.messages.filter(m=>m.role==="user").at(-1), content=user.content, text=JSON.stringify(content), last=input.messages.at(-1);
     const images=Array.isArray(content)?content.filter(c=>c.type==="image_url"):[], retell=text.includes("逐句核对"),question=text.includes("板书定位信息"),afterTool=last.role==="tool";
     requests.push({model:input.model,stream:input.stream,keyless:req.headers.authorization==="Bearer not-needed",images:images.map(c=>c.image_url?.url?.slice(0,40)),voice:/梯度/.test(text)&&/导数/.test(text),retell,question,afterTool,whiteboard:JSON.stringify(input.messages.filter(m=>m.role==="system")).includes("学生选择了白板讲题")});
     assert.equal(input.model,vision);assert.ok(input.stream);assert.equal(req.headers.authorization,"Bearer not-needed");
     res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-cache"});
     const chunk=(delta,finish_reason=null)=>{if(!res.destroyed)res.write("data: "+JSON.stringify({id:"whiteboard-"+requests.length,object:"chat.completion.chunk",created:1,model:vision,choices:[{index:0,delta,finish_reason}]})+"\n\n")};
     chunk({role:"assistant"});
     if(retell){chunk({content:"复述中局部导数相加是误解。迁移题：取 x=1 时重新求导。"});chunk({},"stop");}
     else if(question){chunk({content:"这里相乘来自链式法则：每层对输入变化的比例依次传递。"});chunk({},"stop");}
     else if(afterTool){chunk({content:"已在板书逐步推导，可圈选公式继续追问。"});chunk({},"stop");}
     else {
       assert.equal(images.length,2);assert.ok(/梯度/.test(text)&&/导数/.test(text));assert.ok(requests.at(-1).whiteboard);
       const args=JSON.stringify(lesson), cut=args.indexOf('"title":"逐层代入"')+8;
       assert.ok(cut>0);
       chunk({tool_calls:[{index:0,id:"fixture_board",type:"function",function:{name:"study_ui",arguments:args.slice(0,cut)}}]});
       await sleep(2200);
       chunk({tool_calls:[{index:0,function:{arguments:args.slice(cut)}}]});chunk({},"tool_calls");
     }
     if(!res.destroyed)res.end("data: [DONE]\n\n");
   }catch(e){providerFailure=e;if(!res.headersSent)res.writeHead(400);res.end();}
 });
});
provider.listen(0,"127.0.0.1");await once(provider,"listening");
const baseUrl="http://127.0.0.1:"+provider.address().port+"/v1",id=randomBytes(16).toString("hex"),slot=model=>({model:{provider:"custom",id:model},thinkingLevel:"off"});
const config={version:1,customProvider:{baseUrl,authMode:"keyless",credentialBindingId:id,models:[{id:textOnly,context:32768,maxTokens:2048,reasoning:false,image:false},{id:vision,context:32768,maxTokens:2048,reasoning:false,image:true}]},models:{strong:slot(textOnly),cheap:slot(textOnly),vision:slot(vision)},graph:{enabled:false}};
const socket=net.createServer();socket.listen(0,"127.0.0.1");await once(socket,"listening");
const port=socket.address().port;await new Promise(resolve=>socket.close(resolve));const origin="http://127.0.0.1:"+port;
try{
 app=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port",String(port)],{cwd:root,env:{PATH:process.env.PATH,HOME:home,LH_DATA_DIR:data,LH_AUTH_FILE:auth,LH_IGNORE_ENV_KEYS:"1",LH_PUBLIC_DEMO:"0",LH_WEB_WORKSPACE:"",VERCEL:"",VERCEL_ENV:"",NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1"},stdio:["ignore","pipe","pipe"]});
 for(const stream of [app.stdout,app.stderr])stream.on("data",c=>{logs=(logs+c).slice(-24000)});
 const deadline=Date.now()+180000;
 while(true){if(app.exitCode!==null||Date.now()>deadline)throw Error("app unavailable");try{if((await fetch(origin+"/api/models",{signal:AbortSignal.timeout(3000)})).ok)break}catch{}await sleep(250);}
 browser=await puppeteer.launch({headless:true,userDataDir:path.join(home,"browser"),...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:"chrome"}),args:["--no-sandbox","--disable-dev-shm-usage","--disable-background-networking","--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream","--use-file-for-fake-audio-capture="+path.resolve(arg("--wav")),"--use-file-for-fake-video-capture="+y4m,"--autoplay-policy=no-user-gesture-required"]});
 page=await browser.newPage();await page.setViewport({width:1440,height:900});page.setDefaultTimeout(120000);
 page.on("pageerror",e=>errors.push(e.message));await page.setRequestInterception(true);
 page.on("request",async req=>{
  const url=new URL(req.url());
  try{
   if(url.protocol==="data:"||url.protocol==="blob:")return await req.continue();
   if(url.origin!==origin){external.push(url.origin);return await req.abort();}
   // Existing voice/whiteboard smoke also suppresses the unrelated idle SSE
   // subscription, not /api/chat or /api/chats or any inference endpoint.
   if(url.pathname==="/api/events")return await req.respond({status:204});
   return await req.continue();
  }catch{}
 });
 await page.evaluateOnNewDocument(()=>{
  window.__media=[];window.__denyCamera=false;
  const native=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia=async constraints=>{
   if(constraints.video&&window.__denyCamera)throw new DOMException("fixture denial","NotAllowedError");
   const stream=await native(constraints);window.__media.push({video:!!constraints.video,audio:!!constraints.audio,tracks:stream.getTracks()});return stream;
  };
 });
 const select=label=>page.evaluateHandle(l=>[...document.querySelectorAll('button')].find(b=>!b.disabled&&b.getBoundingClientRect().height>0&&(b.textContent.trim()===l||b.getAttribute("aria-label")===l))??null,label);
 const click=async label=>{await page.waitForFunction(l=>[...document.querySelectorAll('button')].some(b=>!b.disabled&&b.getBoundingClientRect().height>0&&(b.textContent.trim()===l||b.getAttribute("aria-label")===l)),{},label);const h=await select(label);try{await h.asElement().click()}finally{await h.dispose()}};
 const testid=id=>'[data-testid="'+id+'"]', screenshot=async name=>{await sleep(180);await page.screenshot({path:path.join(out,name+".png")})};
 const input=testid("home-composer-input"),submit=testid("home-composer-submit"),camera=testid("home-whiteboard-camera"),preview=testid("question-camera"),capture=testid("question-camera-capture"),setup=testid("setup-dialog"),images=testid("home-composer-images");
 const imageCount=n=>page.waitForFunction((sel,n)=>document.querySelectorAll(sel+" img").length===n,{},images,n);
 const tracksEnded=()=>page.waitForFunction(()=>window.__media.filter(m=>m.video).every(m=>m.tracks.every(t=>t.readyState==="ended")));
 const hydrated=page.waitForResponse(r=>r.url()===origin+"/api/models"&&r.ok(),{timeout:120000});
 const homeResponse=await page.goto(origin+"/",{waitUntil:"domcontentloaded",timeout:120000});
 assert.equal(homeResponse?.status(),200);await hydrated;
 console.log("HOME: private workbench HTTP 200, live catalog fetched");await page.waitForSelector(input,{visible:true});await page.waitForSelector('[role="radiogroup"][aria-label="学习方式"] button:nth-child(2)',{visible:true});await page.click('[role="radiogroup"][aria-label="学习方式"] button:nth-child(2)');await page.waitForSelector(camera,{visible:true});console.log("BOARD_MODE");
 assert.equal(await page.evaluate(()=>window.__media.length),0);
 // Explicit permission denial offers a real upload fallback; then native fake
 // camera opens, closes, and captures actual frames into a local image.
 await page.evaluate(()=>window.__denyCamera=true);await page.click(camera);
 await page.waitForFunction(()=>document.querySelector('[data-testid="question-camera"] [role="alert"]')?.textContent.includes("或关闭后上传题图"));await page.click('[aria-label="关闭相机"]');await page.waitForSelector(preview,{hidden:true});await page.evaluate(()=>window.__denyCamera=false);console.log("DENIAL_OK");
 await page.click(camera);await page.waitForSelector(capture,{visible:true});await page.waitForFunction(sel=>document.querySelector(sel)&&!document.querySelector(sel).disabled,{},capture);await screenshot("camera-preview");await page.click('[aria-label="关闭相机"]');await page.waitForSelector(preview,{hidden:true});await tracksEnded();console.log("CAMERA_CANCEL_OK");
 await page.click(camera);await page.waitForSelector(capture,{visible:true});await page.waitForFunction(sel=>document.querySelector(sel)&&!document.querySelector(sel).disabled,{},capture);await page.click(capture);await page.waitForSelector(preview,{hidden:true});await imageCount(1);await tracksEnded();console.log("CAMERA_CAPTURE_OK");
 assert.ok(await page.evaluate(()=>window.__media.filter(m=>m.video).length>=2&&window.__media.filter(m=>m.video).every(m=>!m.audio)));
 const file=await page.$('input[accept="image/png,image/jpeg,image/webp,image/gif"]');await file.uploadFile(png);await imageCount(2);console.log("UPLOAD_OK");
 const mic=testid("home-voice-button")+'[data-voice-mode="offline-tinyasr"]';
 await page.waitForSelector(mic,{visible:true});await page.click(mic);await sleep(7000);await page.click(mic);
 await page.waitForFunction(sel=>/梯度/.test(document.querySelector(sel)?.value)&&/导数/.test(document.querySelector(sel)?.value),{},input);
 console.log("ASR_OK");const draft=await page.$eval(input,e=>e.value);await screenshot("multimodal-draft");assert.equal(requests.length,0);
 // No model: the explicit start must preserve the actual captured draft.
 await page.click(submit);await page.waitForSelector(setup,{visible:true});assert.equal(requests.length,0);await page.click(testid("setup-close"));await page.waitForSelector(setup,{hidden:true});
 assert.equal(await page.$eval(input,e=>e.value),draft);await imageCount(2);assert.equal(fs.readdirSync(path.join(data,"chats")).filter(f=>f.endsWith(".json")).length,0);
 // Test-only profile setup with keyless text model; change to vision through
 // actual model picker. Refresh the catalog without reloading the draft.
 fs.writeFileSync(auth,JSON.stringify({__learnharness_custom_provider_binding:JSON.stringify({version:1,id,baseUrl,authMode:"keyless"})}));
 fs.writeFileSync(path.join(data,"settings.json"),JSON.stringify(config));
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent("lh:settings-saved",{detail:{section:"keys"}})));
 await page.waitForFunction(()=>document.querySelector('[data-testid="home-whiteboard-image-source"]')?.textContent.includes("当前主力模型不支持读图"));
 await page.click(submit);await page.waitForSelector(setup,{visible:true});assert.equal(requests.length,0);await screenshot("text-model-guard");
 await page.waitForSelector(testid("setup-trigger-strong"),{visible:true});await page.click(testid("setup-trigger-strong"));await page.waitForSelector(testid("model-option-fixture-vision"),{visible:true});await page.click(testid("model-option-fixture-vision"));await page.click(testid("setup-save"));
 await page.waitForSelector(setup,{hidden:true});await page.waitForFunction(()=>document.querySelector('[data-testid="home-whiteboard-image-source"]')?.textContent.includes("题图仅在"));
 assert.equal(await page.$eval(input,e=>e.value),draft);await imageCount(2);assert.equal(requests.length,0);
 const partial=page.waitForSelector(testid("live-whiteboard-step"),{visible:true,timeout:30000});
 await page.click(submit);await partial;
 assert.ok(!(await page.evaluate(()=>document.body.innerText)).includes("SECRET_MULTIMODAL_ANSWER"));await screenshot("streaming-board");
 await page.waitForSelector(testid("whiteboard-lesson"),{visible:true});const chatId=new URL(page.url()).pathname.split("/").at(-1);
 async function settled(marker){
  const until=Date.now()+60000;while(Date.now()<until){if(providerFailure)throw providerFailure;const r=await fetch(origin+"/api/chats/"+chatId);if(r.ok){const rec=await r.json();if(!rec.turnInFlight&&JSON.stringify(rec.messages).includes(marker))return rec;}await sleep(250)}
  throw Error("Real stream did not persist: "+marker);
 }
 const first=await settled("已在板书逐步推导");assert.equal(first.whiteboard,true);assert.equal(requests.length,2);assert.ok(requests[0].voice&&requests[0].whiteboard&&requests[0].images.length===2);assert.ok(requests[0].images.every(i=>i?.startsWith("data:image/")));
 await page.waitForFunction(()=>document.querySelector('[data-testid="whiteboard-lesson"] button')&&document.body.innerText.includes("问本页"));await screenshot("whiteboard-open");
 await click("下一页");
 await click("圈一下");
 const mark=await page.waitForSelector(testid("whiteboard-mark"),{visible:true});
 await mark.scrollIntoView();
 const box=await mark.boundingBox();assert.ok(box&&box.width>20&&box.height>20);
 await page.mouse.move(box.x+box.width*0.15,box.y+box.height*0.15);await page.mouse.down();
 await page.mouse.move(box.x+box.width*0.85,box.y+box.height*0.85,{steps:12});await page.mouse.up();
 await page.waitForFunction(()=>document.querySelector('[data-testid="whiteboard-ask"]')?.textContent.includes("圈选答疑"));
 await page.$eval(testid("whiteboard-mark"),el=>el.scrollIntoView({block:"center"}));await screenshot("formula-circle");
 await page.type('textarea[aria-label="板书疑问"]',"为什么这里的局部导数相乘？");await click("请导师讲一下");await settled("每层对输入变化的比例依次传递");
 await click("我来讲一遍");await page.type('textarea[aria-label="我的复述"]',"我理解成两个局部导数相加。");await click("请导师反馈");const record=await settled("取 x=1 时重新求导");
 assert.equal(requests.length,4);assert.ok(requests[2].question&&requests[3].retell);assert.ok(JSON.stringify(record.messages).includes("迁移题"));
 assert.ok(JSON.stringify(record.messages).includes("板书定位信息")&&JSON.stringify(record.messages).includes("逐句核对"),"native provider history remains unmodified");
 async function verifyStudentTranscript(){
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-testid="whiteboard-user-context"]')].some(el=>el.textContent.includes("我的复述")));
  const visible=await page.$$eval('[data-testid="user-message"]',nodes=>nodes.map(n=>n.innerText).join("\n"));
  assert.match(visible,/为什么这里的局部导数相乘/);assert.match(visible,/我理解成两个局部导数相加/);
  assert.doesNotMatch(visible,/板书定位信息|逐句核对|"module":|不要替我编造观点/);
 }
 await verifyStudentTranscript();
 await page.waitForFunction(()=>document.body.innerText.includes("复述中局部导数相加"));
 await page.evaluate(()=>{const p=[...document.querySelectorAll("p")].findLast(el=>el.innerText.includes("复述中局部导数相加"));p?.scrollIntoView({block:"center"});});
 await screenshot("multimodal-feedback");
 await page.reload({waitUntil:"domcontentloaded"});await page.waitForSelector(testid("whiteboard-lesson"),{visible:true});await verifyStudentTranscript();assert.equal(requests.length,4);
 for(const width of [864,1280,1920]){await page.setViewport({width,height:900});await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth+1);await screenshot("board-"+width);}
 const ledger=path.join(data,"huoran","learning.sqlite");if(fs.existsSync(ledger)){const db=new DatabaseSync(ledger,{readOnly:true});try{assert.equal(Number(db.prepare("SELECT count(*) AS n FROM attempts").get().n),0)}finally{db.close()}}
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);console.log(JSON.stringify({realCamera:true,localAsr:true,combinedImages:2,noKeyPreserved:true,textModelPreserved:true,requests:requests.length,streamedBoard:true,learningAttempts:0,provider:"loopback protocol fixture, not an LLM",errors}));
}catch(e){console.error(e,JSON.stringify({wirePaths,requests,errors,external}),logs.slice(-3500));if(page){try{await Promise.race([page.screenshot({path:path.join(out,"failure.png")}),sleep(3000)])}catch(err){console.error("SCREENSHOT",err.message)}}throw e;}
finally{await browser?.close().catch(()=>{});if(app&&app.exitCode===null){app.kill("SIGTERM");const timer=setTimeout(()=>app.kill("SIGKILL"),4000);await once(app,"exit").catch(()=>{});clearTimeout(timer)}provider.closeAllConnections();await new Promise(resolve=>provider.close(resolve));fs.rmSync(home,{recursive:true,force:true});}
