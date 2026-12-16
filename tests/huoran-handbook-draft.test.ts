import assert from "node:assert/strict";
import { test } from "node:test";
import { HANDBOOK_VERSION, handbookDraftNotice, handbookMarkdown, type HandbookRecord } from "../src/core/handbook.ts";

const outline = {title:"章节",goal:"目标"};
const base: HandbookRecord = {version:HANDBOOK_VERSION,id:"temp",topic:"导数",title:"示例",status:"ready",outline:[outline],chapters:[],createdAt:"now",updatedAt:"now"};
const chapter = { ...outline,id:"ch",index:0,summary:"概述",updatedAt:"now",blocks:[] };

test("labels a new and a legacy offline outline in the Markdown header", () => {
	for (const record of [base,{...base,outlineBy:"template" as const,model:"example"}, {...base,chapters:[{...chapter,generatedBy:"template" as const}]}]) {
		assert.match(handbookDraftNotice(record) ?? "", /^离线底稿/);
		assert.match(handbookMarkdown(record).split("\n")[2] ?? "", /^> \*\*离线底稿/);
	}
});
test("identifies a chapter fallback without presenting the entire model handbook as offline", () => {
	const record: HandbookRecord = {...base,outlineBy:"model",chapters:[{...chapter,generatedBy:"template"}]};
	assert.match(handbookMarkdown(record), /部分内容是模板底稿：1 章正文/);
	assert.doesNotMatch(handbookMarkdown(record), /离线底稿/);
});
test("fully model-authored output has no draft notice", () => {
	const record: HandbookRecord = {...base,model:"example",outlineBy:"model",chapters:[{...chapter,generatedBy:"model"}]};
	assert.equal(handbookDraftNotice(record),undefined);
	assert.doesNotMatch(handbookMarkdown(record), /底稿/);
});
