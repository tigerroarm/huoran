import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { boardNarrationText, streamedBoardSteps, boardBlockLabel, boardRegion, regionsIntersect, whiteboardQuestionPrompt, whiteboardRetellPrompt, whiteboardTranscriptText, WHITEBOARD_INPUT_LIMIT } from "../src/core/whiteboard-lesson.ts";
import { normalizeStudyUi } from "../src/core/study-ui.ts";

const spec = normalizeStudyUi({
	title: "反向传播",
	blocks: [
		{ type: "explain", title: "链式法则", body: "把每层的局部导数相乘。" },
		{ type: "formula", formula: "a=b c" },
		{ type: "quiz", question: "哪一种说法正确？", options: ["甲", "乙"], answer: "B", explanation: "SECRET_QUIZ_ANSWER" },
		{ type: "flashcards", cards: [{ front: "梯度", back: "SECRET_FLASHCARD_BACK" }] },
		{ type: "explorer", title: "变化率", preset: "secant-tangent", caption: "观察割线" },
	],
});

describe("whiteboard prompt and geometry", () => {
	it("handles reversed drag and rejects mere boundary contact", () => {
		assert.deepEqual(boardRegion({x:.8,y:.9},{x:.2,y:.1}), {left:.2,top:.1,right:.8,bottom:.9});
		assert.ok(regionsIntersect({left:0,top:0,right:5,bottom:5},{left:4,top:4,right:6,bottom:6}));
		assert.ok(!regionsIntersect({left:0,top:0,right:5,bottom:5},{left:5,top:1,right:6,bottom:4}));
	});
	it("anchors selected text to the correct one-based module and honors the question", () => {
		const text = whiteboardQuestionPrompt(spec, {blockIndex:0,excerpt:"局部导数",question:"为什么要相乘？"})!;
		assert.match(text, /"lesson":"反向传播","module":1,"label":"链式法则"/);
		assert.match(text, /"excerpt":"局部导数"/);
		assert.match(text, /为什么要相乘/);
		assert.doesNotMatch(text, /SECRET_|哪一种说法正确/);
		assert.match(text, /不能假设你看到了我的屏幕/);
	});
	it("gives text-only whole-page assistance when no excerpt was captured", () => {
		assert.match(whiteboardQuestionPrompt(spec,{blockIndex:0,question:""})!,/把每层的局部导数相乘/);
		assert.match(whiteboardQuestionPrompt(spec,{blockIndex:1,question:""})!,/a=b c/);
		assert.match(whiteboardQuestionPrompt(spec,{blockIndex:4,question:""})!,/secant-tangent/);
	});
	it("does not leak solution or flashcard back for a whole-page question", () => {
		const quiz = whiteboardQuestionPrompt(spec,{blockIndex:2,question:"给提示"})!;
		assert.match(quiz,/哪一种说法正确/);
		assert.match(quiz,/先给一个提示，不直接揭晓答案/);
		assert.doesNotMatch(quiz,/SECRET_QUIZ_ANSWER|"answer"/);
		const flash = whiteboardQuestionPrompt(spec,{blockIndex:3,question:"这里是什么"})!;
		assert.match(flash,/梯度/);
		assert.doesNotMatch(flash,/SECRET_FLASHCARD_BACK/);
	});
	it("bounds large excerpts and rejects invalid indices", () => {
		assert.equal(whiteboardQuestionPrompt(spec,{blockIndex:-1,question:"x"}),null);
		assert.equal(whiteboardQuestionPrompt(spec,{blockIndex:99,question:"x"}),null);
		assert.equal(whiteboardQuestionPrompt(spec,{blockIndex:1.5,question:"x"}),null);
		const prompt = whiteboardQuestionPrompt(spec,{blockIndex:0,excerpt:"甲".repeat(4000),question:"乙".repeat(9000)})!;
		assert.ok(!prompt.includes("甲".repeat(1201)));
		assert.ok(!prompt.includes("乙".repeat(WHITEBOARD_INPUT_LIMIT+1)));
		assert.equal(boardBlockLabel(spec.blocks[1]!,1),"公式 2");
	});
	it("projects only exact generated whiteboard wrappers to the learner's original message", () => {
		const question = "为什么相乘？\n第二行是我的公式。";
		const prompt = whiteboardQuestionPrompt(spec,{blockIndex:0,excerpt:"局部导数",question})!;
		assert.deepEqual(whiteboardTranscriptText(prompt), {label:"板书追问 · 第 1 页 · 链式法则",body:question});
		assert.match(prompt, /"excerpt":"局部导数"/); // persisted/provider context is unmodified
		const retell = "这是我的解释。\n局部导数依次传递。";
		assert.deepEqual(whiteboardTranscriptText(whiteboardRetellPrompt(spec,retell,true)!), {label:"我的复述 · 已回看板书",body:retell});
		assert.deepEqual(whiteboardTranscriptText(whiteboardRetellPrompt(spec,retell,false)!), {label:"我的复述",body:retell});
		for (const ordinary of [question,"我在复述这节课。",prompt.replace('"module":1','"module":"1"'),prompt+"多一句",prompt.replace("板书定位信息","我的笔记"),prompt.replace('"type":"explain"','"type":"explain","unrecognized":"ordinary input"')]) {
			assert.equal(whiteboardTranscriptText(ordinary), null, "ordinary/malformed input must remain verbatim");
		}
	});
	it("reads only safe visible material aloud", () => {
		assert.match(boardNarrationText(spec.blocks[0]!), /局部导数/);
		assert.doesNotMatch(boardNarrationText(spec.blocks[2]!), /SECRET_QUIZ_ANSWER/);
		assert.doesNotMatch(boardNarrationText(spec.blocks[3]!), /SECRET_FLASHCARD_BACK/);
		assert.doesNotMatch(boardNarrationText({type:"formula",formula:"x=2",note:"看图"}), /x=2/);
	});
	it("requests actionable retell feedback, marks consulted notes, and rejects empty draft", () => {
		assert.equal(whiteboardRetellPrompt(spec,"  ",false),null);
		const independent = whiteboardRetellPrompt(spec,"我觉得是因为前层不重要",false)!;
		assert.match(independent,/我觉得是因为前层不重要/);
		assert.match(independent,/不是已经掌握的证明/);
		assert.match(independent,/一道新的迁移问题，不提供答案/);
		assert.doesNotMatch(independent,/SECRET_QUIZ_ANSWER|SECRET_FLASHCARD_BACK/);
		assert.match(whiteboardRetellPrompt(spec,"我的解释",true)!,/回看过板书，因此这次不是独立复述/);
	});
});

describe("streamed board proof", () => {
	it("only displays a completed explanatory prefix, never partial or assessment payloads", () => {
		assert.deepEqual(streamedBoardSteps({ blocks: [{type:"explain", body:"PARTIAL"}] }), []);
		const steps = streamedBoardSteps({blocks: [
			{type:"explain", title:"题面", body:"求导"},
			{type:"formula", formula:"f'(x)=2x", note:"局部导数"},
			{type:"quiz", question:"测验", answer:"HIDDEN", explanation:"HIDDEN"},
			{type:"explain",body:"AFTER_ASSESSMENT"},
			{type:"explain",body:"PARTIAL"}
		]});
		assert.equal(steps.length, 2);
		assert.match(JSON.stringify(steps), /求导/);
		assert.match(JSON.stringify(steps), /2x/);
		assert.doesNotMatch(JSON.stringify(steps), /HIDDEN|AFTER_ASSESSMENT|PARTIAL|answer/);
		assert.deepEqual(streamedBoardSteps({blocks:[{type:"explain",body:"HIDDEN", answer:"bad"},{type:"explain",body:"unfinished"}]}), []);
		assert.deepEqual(streamedBoardSteps({blocks:"garbled"}), []);
		assert.deepEqual(streamedBoardSteps({blocks:[{type:{toString:null},body:"UNSAFE"},{type:"explain",body:"unfinished"}]}), []);
	});
});
