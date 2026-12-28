import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-chat-list-cache-"));
const dataDir = path.join(root, "data");
const chatsDir = path.join(dataDir, "chats");
fs.mkdirSync(chatsDir, { recursive: true });
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

const { chatStore } = await import("../src/store/chats.ts");
const { graphStore } = await import("../src/store/graph.ts");
const { graphCosts } = await import("../src/server/graph.ts");
const { listPracticeReflectionPage } = await import("../src/server/practice-reflections.ts");
const { CURRENT_CHAT_VERSION } = await import("../src/core/contracts.ts");
const { SOURCES_FILE } = await import("../config.ts");

after(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

function file(id: string): string {
	return path.join(chatsDir, `${id}.json`);
}

function writeRaw(id: string, text: string): string {
	const target = file(id);
	const tmp = path.join(chatsDir, `.${id}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
	fs.writeFileSync(tmp, text, "utf-8");
	fs.renameSync(tmp, target);
	return target;
}

function record(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
	const now = new Date(1_700_000_000_000).toISOString();
	return {
		id,
		title: id,
		createdAt: now,
		updatedAt: now,
		version: CURRENT_CHAT_VERSION,
		messages: [],
		...over,
	};
}

function writeRecord(id: string, over: Record<string, unknown> = {}): string {
	return writeRaw(id, JSON.stringify(record(id, over), null, "\t"));
}

function userMessage(id: string, timestamp: number, text = "hello"): Record<string, unknown> {
	return { id, role: "user", content: text, timestamp };
}

function assistantStudyUi(id: string, timestamp: number): Record<string, unknown> {
	return {
		id,
		role: "assistant",
		content: [{ type: "toolCall", id: "ui_1", name: "study_ui", arguments: {} }],
		timestamp,
		api: "test",
		provider: "test",
		model: "test",
		stopReason: "stop",
	};
}

function practiceMessages(callId: string, timestamp: number, statement: string): Record<string, unknown>[] {
	return [
		{
			id: `pose_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: callId, name: "problem", arguments: { statement, mode: "recall", modelSolution: "模型解", target: ["topic-a"] } }],
			stopReason: "toolUse",
			timestamp,
		},
		{ id: `pose_ack_${callId}`, role: "toolResult", toolCallId: callId, toolName: "problem", content: [{ type: "text", text: "ok" }], details: null, isError: false, timestamp: timestamp + 1 },
		{ id: `think_${callId}`, role: "custom", customType: "practice-thinking", content: "提交", display: true, details: { problemCallId: callId, text: "我的作答" }, timestamp: timestamp + 2 },
		{
			id: `conclude_${callId}`,
			role: "assistant",
			content: [{ type: "toolCall", id: `conclude_call_${callId}`, name: "conclude", arguments: { outcome: "surrendered", verdict: "需要复盘", rung: "R1", missClass: null, retest: true } }],
			stopReason: "toolUse",
			timestamp: timestamp + 3,
		},
		{ id: `conclude_ack_${callId}`, role: "toolResult", toolCallId: `conclude_call_${callId}`, toolName: "conclude", content: [{ type: "text", text: "ok" }], details: null, isError: false, timestamp: timestamp + 4 },
	];
}

function countFileReads(run: () => void, dir = chatsDir): { reads: string[]; parses: number } {
	const originalRead = fs.readFileSync;
	const originalParse = JSON.parse;
	const reads: string[] = [];
	let parses = 0;
	fs.readFileSync = ((target: fs.PathOrFileDescriptor, ...args: unknown[]) => {
		if (typeof target === "string" && target.startsWith(dir + path.sep)) reads.push(target);
		return (originalRead as (...all: unknown[]) => unknown).call(fs, target, ...args);
	}) as typeof fs.readFileSync;
	JSON.parse = ((text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown) => {
		parses++;
		return originalParse(text, reviver);
	}) as typeof JSON.parse;
	try {
		run();
	} finally {
		fs.readFileSync = originalRead;
		JSON.parse = originalParse;
	}
	return { reads, parses };
}

function clearChats(): void {
	for (const name of fs.readdirSync(chatsDir)) {
		const p = path.join(chatsDir, name);
		fs.rmSync(p, { recursive: true, force: true });
	}
	chatStore.listChats(); // prune deleted cache entries
}

test("重复列表与首页索引共用签名缓存，保留摘要字段且调用方不能污染缓存", () => {
	clearChats();
	const older = new Date(1_700_000_000_000).toISOString();
	const newer = new Date(1_700_000_100_000).toISOString();
	writeRecord("cache_a", {
		title: "较旧会话",
		updatedAt: older,
		direct: true,
		settings: { model: { provider: "p", id: "m" }, thinkingLevel: "high" },
		messages: [userMessage("u_a", 1_700_000_000_000), assistantStudyUi("a_a", 1_700_000_000_500)],
	});
	writeRecord("cache_b", { title: "空会话", updatedAt: newer, messages: [] });

	let first!: ReturnType<typeof chatStore.listChats>;
	assert.deepEqual(countFileReads(() => { first = chatStore.listChats(); }).reads.length, 2);
	assert.deepEqual(first.map((item) => item.id), ["cache_b", "cache_a"]);
	assert.deepEqual(first[0], {
		id: "cache_b",
		title: "空会话",
		createdAt: older,
		updatedAt: newer,
		kind: "teach",
		messageCount: 0,
		phase: "probe",
		pendingQuestion: false,
		pendingProblem: false,
		version: CURRENT_CHAT_VERSION,
	});
	assert.equal(first[1]!.direct, true);
	assert.deepEqual(first[1]!.settings, { model: { provider: "p", id: "m" }, thinkingLevel: "high" });
	assert.equal(first[1]!.messageCount, 2);

	const repeat = countFileReads(() => { chatStore.listChats(); });
	assert.deepEqual(repeat.reads, []);
	assert.equal(repeat.parses, 0);

	let study!: ReturnType<typeof chatStore.listChatStudyIndex>;
	const studyReads = countFileReads(() => { study = chatStore.listChatStudyIndex(); });
	assert.deepEqual(studyReads.reads, []);
	assert.deepEqual(study.map((item) => item.id), ["cache_b", "cache_a"]);
	assert.equal(study.find((item) => item.id === "cache_a")?.hasStudyUi, true);
	assert.deepEqual(study.find((item) => item.id === "cache_a")?.messageTimestamps, [1_700_000_000_000]);

	// 调用方修改返回值（含嵌套 settings / timestamp 数组）不能影响下一次读取。
	first[1]!.title = "被污染";
	first[1]!.settings!.model!.id = "changed";
	study.find((item) => item.id === "cache_a")!.messageTimestamps.push(999);
	const again = countFileReads(() => {
		assert.equal(chatStore.listChats().find((item) => item.id === "cache_a")?.title, "较旧会话");
		assert.equal(chatStore.listChats().find((item) => item.id === "cache_a")?.settings?.model?.id, "m");
		assert.deepEqual(chatStore.listChatStudyIndex().find((item) => item.id === "cache_a")?.messageTimestamps, [1_700_000_000_000]);
	});
	assert.deepEqual(again.reads, []);
});

test("损坏记录负缓存会随修复更新，写入、删除、同名替换和外部改动都能失效", () => {
	clearChats();
	const target = writeRaw("life_bad", "{ definitely not json");
	writeRecord("life_ok", { title: "稳定", messages: [userMessage("u1", 1_700_000_000_000)] });

	const before = countFileReads(() => {
		assert.equal(chatStore.listChats().some((item) => item.id === "life_bad"), false);
	});
	assert.equal(before.reads.filter((p) => p === target).length, 1);
	const cachedBad = countFileReads(() => {
		assert.equal(chatStore.listChats().some((item) => item.id === "life_bad"), false);
	});
	assert.equal(cachedBad.reads.includes(target), false, "损坏文件按签名缓存，不重复读取");

	// 修复后签名变化，必须重新解析并重新出现在列表里。
	writeRecord("life_bad", { title: "已修复", messages: [userMessage("u2", 1_700_000_050_000)] });
	const repaired = countFileReads(() => {
		assert.equal(chatStore.listChats().find((item) => item.id === "life_bad")?.title, "已修复");
	});
	assert.equal(repaired.reads.includes(target), true);

	// 写入路径主动失效，即便更新后内容只改标题也应立刻可见。
	chatStore.renameChat("life_bad", "改名后");
	const afterRename = countFileReads(() => {
		assert.equal(chatStore.listChats().find((item) => item.id === "life_bad")?.title, "改名后");
	});
	assert.equal(afterRename.reads.includes(target), true);

	// 同名原子替换：保持大小与 mtime 不变，新 inode/ctime 仍必须击穿缓存。
	const oldStat = fs.statSync(target);
	const replacement = JSON.stringify(record("life_bad", {
		title: "同名替换",
		createdAt: oldStat.mtime.toISOString(),
		updatedAt: new Date(1_700_000_000_000).toISOString(),
		messages: [],
	}), null, "\t");
	const tmp = path.join(chatsDir, ".life_bad.replacement.tmp");
	fs.writeFileSync(tmp, replacement, "utf-8");
	fs.utimesSync(tmp, oldStat.atime, oldStat.mtime);
	fs.renameSync(tmp, target);
	const afterReplace = countFileReads(() => {
		assert.equal(chatStore.listChats().find((item) => item.id === "life_bad")?.title, "同名替换");
	});
	assert.equal(afterReplace.reads.includes(target), true);

	// 其他进程原地改写且把 mtime 改回：ctime 变化仍会使签名失效。
	const inPlace = fs.readFileSync(target, "utf-8").replace("同名替换", "外部修改");
	fs.writeFileSync(target, inPlace, "utf-8");
	fs.utimesSync(target, oldStat.atime, oldStat.mtime);
	const afterExternal = countFileReads(() => {
		assert.equal(chatStore.listChats().find((item) => item.id === "life_bad")?.title, "外部修改");
	});
	assert.equal(afterExternal.reads.includes(target), true);

	// 删除立即消失。
	assert.equal(chatStore.deleteChat("life_bad"), true);
	const afterDelete = countFileReads(() => {
		assert.equal(chatStore.listChats().some((item) => item.id === "life_bad"), false);
	});
	assert.equal(afterDelete.reads.includes(target), false);

	// 未来版本记录按损坏处理，不能误解析，修复后恢复。
	writeRecord("life_future", { title: "未来", version: CURRENT_CHAT_VERSION + 1 });
	const future = countFileReads(() => {
		assert.equal(chatStore.listChats().some((item) => item.id === "life_future"), false);
	});
	assert.equal(future.reads.includes(file("life_future")), true);
	writeRecord("life_future", { title: "回到当前版本" });
	const futureFixed = countFileReads(() => {
		assert.equal(chatStore.listChats().find((item) => item.id === "life_future")?.title, "回到当前版本");
	});
	assert.equal(futureFixed.reads.includes(file("life_future")), true);
});

test("图谱费用与会话列表共用缓存，不重复 getChat 扫描正文，并保留费用来源语义", () => {
	clearChats();
	fs.rmSync(SOURCES_FILE, { force: true });
	const huge = "x".repeat(200_000);
	const usage = {
		startedAt: 123,
		at: "2026-01-01T00:00:00Z",
		durationMs: 5,
		stages: {
			extractor: { model: "openai:gpt-5", steps: [{ inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }] },
			auditor: { model: "openai:gpt-5", steps: [{ inputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }] },
		},
	} as never;
	writeRecord("cost_chat", {
		title: "费用会话",
		messages: [{ id: "u", role: "user", content: huge, timestamp: 1_700_000_000_000 }],
		extractions: [usage],
	});
	writeRecord("cost_empty", { title: "无提取", messages: [] });

	chatStore.listChats();
	const warm = countFileReads(() => {
		const costs = graphCosts();
		assert.equal(costs.stages.extraction.runs, 1);
		assert.equal(costs.runs[0]?.title, "费用会话");
	});
	assert.deepEqual(warm.reads, []);
	assert.equal(warm.parses, 0);

	// 费用结果里的合并统计也不能反向污染缓存。
	const first = graphCosts();
	first.runs[0]!.tokens.inputTokens = 999;
	const second = graphCosts();
	assert.equal(second.runs[0]!.tokens.inputTokens, 15);

	fs.mkdirSync(path.dirname(SOURCES_FILE), { recursive: true });
	graphStore.upsertSource({ id: "src_cost_fixture", filePath: "/fixture/notes.md", importedAt: "2026-01-01T00:00:00Z" });
	graphStore.appendSourceUsage("src_cost_fixture", usage);
	const withSource = graphCosts();
	assert.ok(withSource.runs.some((run) => run.title === "/fixture/notes.md"));
});

test("错题本复用共享缓存，保持分页与副本语义", () => {
	clearChats();
	writeRecord("practice_a", {
		title: "刷题会话",
		kind: "practice",
		messages: practiceMessages("p_a", 1_700_000_000_000, "题面 A"),
	});
	writeRecord("teach_huge", {
		title: "教学大文件",
		kind: "teach",
		messages: [userMessage("u_huge", 1_700_000_000_000, "y".repeat(200_000))],
	});

	chatStore.listChats();
	const first = countFileReads(() => {
		const page = listPracticeReflectionPage({ limit: 20 });
		assert.equal(page?.items.length, 1);
		assert.equal(page?.items[0]?.chatId, "practice_a");
	});
	assert.deepEqual(first.reads, [], "共享索引已包含两类会话的紧凑投影");
	const hot = countFileReads(() => {
		const page = listPracticeReflectionPage({ limit: 20 });
		assert.equal(page?.items[0]?.statement, "题面 A");
	});
	assert.deepEqual(hot.reads, []);

	const page = listPracticeReflectionPage({ limit: 20 })!;
	page.items[0]!.statement = "被污染";
	page.items[0]!.topics.push("被污染主题");
	const fresh = listPracticeReflectionPage({ limit: 20 })!;
	assert.equal(fresh.items[0]!.statement, "题面 A");
	assert.deepEqual(fresh.items[0]!.topics, ["topic-a"]);
});

test("错题本先读时也会填充共享摘要缓存，大型历史重复列表无重新解析", () => {
	clearChats();
	for (let i = 0; i < 24; i++) {
		const id = `bulk_${String(i).padStart(2, "0")}`;
		const body = "z".repeat(100_000);
		writeRecord(id, {
			title: `批量 ${i}`,
			kind: i === 0 ? "practice" : "teach",
			updatedAt: new Date(1_700_000_000_000 + i * 1000).toISOString(),
			messages: i === 0
				? practiceMessages("bulk_p", 1_700_000_000_000, "批量题")
				: [userMessage(`u_${i}`, 1_700_000_000_000 + i, body)],
		});
	}

	const practiceFirst = countFileReads(() => {
		const page = listPracticeReflectionPage({ limit: 20 });
		assert.equal(page?.items.some((item) => item.chatId === "bulk_00"), true);
	});
	assert.equal(practiceFirst.reads.length, 24);
	const listAfterPractice = countFileReads(() => {
		const chats = chatStore.listChats();
		assert.equal(chats.length, 24);
		const study = chatStore.listChatStudyIndex();
		assert.equal(study.length, 24);
	});
	assert.deepEqual(listAfterPractice.reads, []);
	assert.equal(listAfterPractice.parses, 0);

	const repeated = countFileReads(() => {
		for (let i = 0; i < 20; i++) {
			assert.equal(chatStore.listChats().length, 24);
			assert.equal(chatStore.listChatStudyIndex().length, 24);
		}
	});
	assert.deepEqual(repeated.reads, []);
	assert.equal(repeated.parses, 0);
	assert.equal(JSON.stringify(chatStore.listChats()).includes("z".repeat(100)), false, "列表结果不携带聊天正文");
	clearChats();
});
