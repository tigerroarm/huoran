import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { createTeacherAgent } from "../../src/agent/teacher-agent.ts";
import { handleChatRequest } from "../../src/server/chat-handler.ts";
import { runningTurn } from "../../src/server/turn-runs.ts";
import { chatStore } from "../../src/store/chats.ts";
import { buildAnswer, normalizeOptions, resolveCorrect, type QuestionData } from "../../src/core/question-core.ts";
import { danglingQuestionOf } from "../../src/core/native-messages.ts";
import { projectView } from "../../src/core/view.ts";
import type { FauxResponseStep } from "@earendil-works/pi-ai";

const persist = path.join(process.env.LH_DATA_DIR!, "lesson-id");
const first = { question:"KV Cache 已有 3 个历史 token，本轮第一个 query 可看几列？", options:[{label:"1"},{label:"4"}],correctAnswer:"4",explanation:"绝对位置为 3，允许索引 0..3。",type:"predict",nodeId:"kv-cache" };
const transfer = { question:"现在历史长度为 6，本轮第二个 query 可看几列？",options:[{label:"2"},{label:"7"},{label:"8"}],correctAnswer:"8",explanation:"绝对位置为 7，含索引 0..7。",type:"check",nodeId:"kv-cache" };
function factory(steps:FauxResponseStep[]) {
	const faux = createFauxCore({});
	faux.setResponses(steps);
	const engine = {model:faux.getModel(),streamFn:faux.streamSimple};
	return (opts:Parameters<NonNullable<Parameters<typeof handleChatRequest>[1]>>[0]) => createTeacherAgent(undefined,{engine,messages:opts.messages});
}
async function turn(id:string,input:unknown, f:ReturnType<typeof factory>) {
	const ack=await handleChatRequest(new Request("http://test/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chatId:id,input})}),f);
	assert.equal(ack.status, 200, await ack.text());
	const handle=runningTurn(id);
	if(handle) await new Response(handle.subscribe()).text();
}
function grade(id:string,q:typeof first,answer:string) {
	const options=normalizeOptions(q.options);
	const qd:QuestionData={id,kind:"quiz",question:q.question,mode:"single-select",options,correctIndices:resolveCorrect(q.correctAnswer,options).indices,explanation:q.explanation,createdAt:new Date().toISOString()};
	return buildAnswer(qd,{values:[answer]});
}
function findAnswered(id:string,callId:string,correct:boolean) {
	const record=chatStore.getChat(id)!;
	const parts=projectView(record.messages).flatMap(m=>m.parts);
	const p=parts.find(p=>p.type==="tool-quiz" && (p as { toolCallId?: string }).toolCallId===callId) as { state?: string; output?: { correct?: boolean } } | undefined;
	assert.equal(p?.state,"output-available");
	assert.equal(p?.output?.correct,correct);
}
if(process.argv[2]==="before") {
	const chat=chatStore.createChat("合成教学：KV Cache 因果掩码");
	chatStore.saveSettings(chat.id,{model:{provider:"openrouter",id:"z-ai/glm-5.3-flash"}});
	chatStore.saveTree(chat.id,{nodes:[{id:"kv-cache",title:"KV Cache"}],edges:[],version:1});
	fs.writeFileSync(persist,chat.id);
	await turn(chat.id,{type:"text",text:"请教我 KV Cache 的因果掩码"},factory([
		()=>fauxAssistantMessage([fauxToolCall("quiz",first,{id:"prediction"})],{stopReason:"toolUse"}),
	]));
	const pending=danglingQuestionOf(chatStore.getChat(chat.id)!.messages);
	assert.equal(pending?.toolCallId,"prediction");
	const answer=grade("prediction",first,"1");
	assert.equal(answer.correct,false);
	await turn(chat.id,{type:"answer",toolCallId:"prediction",answer},factory([
		ctx=>{
			assert.ok(ctx.messages.some(m=>m.role==="toolResult" && m.toolCallId === "prediction" && JSON.stringify(m.content).includes("false")), "model receives the wrong-answer event");
			return fauxAssistantMessage([fauxText("你漏掉了前缀：绝对位置 3 能看到 0..3 共四列。换一个场景再试。"),fauxToolCall("quiz",transfer,{id:"transfer"})],{stopReason:"toolUse"});
		},
	]));
	findAnswered(chat.id,"prediction",false);
	assert.match(JSON.stringify(projectView(chatStore.getChat(chat.id)!.messages)), /漏掉了前缀/);
	assert.equal(danglingQuestionOf(chatStore.getChat(chat.id)!.messages)?.toolCallId,"transfer");
	console.log("PASS: wrong prediction saved; correction delivered; transfer pending saved for restart");
} else {
	const id=fs.readFileSync(persist,"utf-8");
	findAnswered(id,"prediction",false);
	assert.match(JSON.stringify(projectView(chatStore.getChat(id)!.messages)), /漏掉了前缀/);
	assert.equal(danglingQuestionOf(chatStore.getChat(id)!.messages)?.toolCallId,"transfer");
	const answer=grade("transfer",transfer,"8");assert.equal(answer.correct,true);
	await turn(id,{type:"answer",toolCallId:"transfer",answer},factory([
		ctx=>{
			assert.ok(ctx.messages.some(m=>m.role==="toolResult" && m.toolCallId === "transfer" && JSON.stringify(m.content).includes("true")));
			return fauxAssistantMessage([fauxText("这次正确。偏移规则一致，但隔日再测后才能判断稳定掌握。")]);
		},
	]));
	findAnswered(id,"transfer",true);assert.equal(danglingQuestionOf(chatStore.getChat(id)!.messages),null);
	assert.match(JSON.stringify(projectView(chatStore.getChat(id)!.messages)),/隔日再测/);
	console.log("PASS: restarted process reloaded wrong answer + correction + pending transfer; new correct answer and feedback saved");
}
