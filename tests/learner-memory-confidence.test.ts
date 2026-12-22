import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	emptyLearnerMemory,
	learnerMemoryContext,
	upsertMemoryEntry,
} from "../src/core/learner-memory.ts";

const prior = () => upsertMemoryEntry(emptyLearnerMemory(), {
	kind: "misconception",
	title: "因果掩码",
	detail: "明确把缓存长度漏掉",
	confidence: 0.9,
	sourceChatId: "lesson_1",
	tags: ["漏缓存长度"],
});

describe("学习记忆：置信度与证据绑定", () => {
	it("低置信猜测不能覆盖已确认的学习证据", () => {
		const before = prior();
		const after = upsertMemoryEntry(before, {
			kind: "misconception",
			title: "因果掩码",
			detail: "猜测把 KV 和 Q 混淆",
			confidence: 0.1,
			sourceChatId: "lesson_2",
		});
		assert.deepEqual(after.entries, before.entries);
		assert.doesNotMatch(learnerMemoryContext(after), /猜测/);
	});

	it("更正后的内容使用自身置信度和来源，不能继承旧证据的高分", () => {
		const after = upsertMemoryEntry(prior(), {
			kind: "misconception",
			title: "因果掩码",
			detail: "新的证据表明会遗漏查询的位置偏移",
			confidence: 0.6,
			sourceChatId: "lesson_2",
		});
		const entry = after.entries[0]!;
		assert.equal(entry.confidence, 0.6);
		assert.equal(entry.sourceChatId, "lesson_2");
		assert.match(learnerMemoryContext(after), /查询的位置偏移/);
	});

	it("弱重复证据不替换同一判断的强证据来源", () => {
		const after = upsertMemoryEntry(prior(), {
			kind: "misconception",
			title: "因果掩码",
			detail: "明确把缓存长度漏掉",
			confidence: 0.2,
			sourceChatId: "lesson_2",
		});
		assert.equal(after.entries[0]?.confidence, 0.9);
		assert.equal(after.entries[0]?.sourceChatId, "lesson_1");
	});

	it("同置信度的相同判断不会抹掉已知来源", () => {
		const after = upsertMemoryEntry(prior(), {
			kind: "misconception",
			title: "因果掩码",
			detail: "明确把缓存长度漏掉",
			confidence: 0.9,
		});
		assert.equal(after.entries[0]?.sourceChatId, "lesson_1");
		assert.deepEqual(after.entries[0]?.tags, ["漏缓存长度"]);
	});

	it("没有来源的新内容不能继承旧内容的会话链接", () => {
		const after = upsertMemoryEntry(prior(), {
			kind: "misconception",
			title: "因果掩码",
			detail: "用户随后确认遗漏位置偏移",
			confidence: 0.8,
		});
		assert.equal(after.entries[0]?.sourceChatId, undefined);
		assert.equal(after.entries[0]?.tags, undefined);
	});
});
