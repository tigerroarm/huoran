import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-practice-reflections-"));
const dataDir = path.join(root, "data");
const chatsDir = path.join(dataDir, "chats");
fs.mkdirSync(chatsDir, { recursive: true });
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = path.join(root, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

const { GET } = await import("../app/api/huoran/learning/reflections/route.ts");
const { CURRENT_CHAT_VERSION } = await import("../src/core/contracts.ts");
const { newProblemDismissedMarker, newThinkingMessage } = await import("../src/core/native-messages.ts");
type LhMessage = import("../src/core/native-messages.ts").LhMessage;
type PracticeReflection = import("../src/core/practice-reflection.ts").PracticeReflection;

after(() => {
	try { fs.chmodSync(chatsDir, 0o755); } catch { /* ignore */ }
	fs.rmSync(root, { recursive: true, force: true });
});

function writeRaw(id: string, text: string): string {
	const file = path.join(chatsDir, `${id}.json`);
	const tmp = path.join(chatsDir, `.${id}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
	fs.writeFileSync(tmp, text, "utf-8");
	fs.renameSync(tmp, file);
	return file;
}

function reflectRecord(id: string, title: string, messages: unknown[], extra: Record<string, unknown> = {}) {
	const now = new Date(1_700_000_000_000).toISOString();
	return JSON.stringify({
		id, title, createdAt: now, updatedAt: now, version: CURRENT_CHAT_VERSION, kind: "practice",
		messages, ...extra,
	}, null, "\t");
}

function writeChat(id: string, title: string, messages: unknown[], extra: Record<string, unknown> = {}) {
	return writeRaw(id, reflectRecord(id, title, messages, extra));
}

function assistant(id: string, content: unknown[], opts: { timestamp?: number; stopReason?: string } = {}): LhMessage {
	return {
		id, role: "assistant", content, timestamp: opts.timestamp ?? 1,
		api: "openai-completions", provider: "fixture", model: "fixture",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: opts.stopReason ?? "toolUse",
	} as unknown as LhMessage;
}

function call(id: string, name: string, args: unknown) {
	return { type: "toolCall", id, name, arguments: args };
}

function result(id: string, callId: string, toolName: string, opts: {
	timestamp?: number; isError?: boolean; details?: unknown; text?: string;
} = {}): LhMessage {
	return {
		id, role: "toolResult", toolCallId: callId, toolName,
		content: [{ type: "text", text: opts.text ?? "ok" }],
		details: opts.details ?? null,
		isError: opts.isError === true,
		timestamp: opts.timestamp ?? 1,
	} as unknown as LhMessage;
}

function thinking(id: string, callId: string, text: string, at: number): LhMessage {
	return { ...newThinkingMessage(callId, text), id, timestamp: at } as LhMessage;
}

let seq = 0;
function pose(callId: string, statement: string, solution: string, opts: {
	timestamp?: number; target?: string[]; isError?: boolean; details?: unknown;
} = {}): LhMessage[] {
	const ts = opts.timestamp ?? ++seq;
	return [
		assistant(`pose_${callId}`, [call("problem", "problem", {
			statement, mode: "recall", modelSolution: solution,
			...(opts.target ? { target: opts.target } : {}),
		})].map((block) => ({ ...block, id: callId })), { timestamp: ts }),
		result(`pose_ack_${callId}`, callId, "problem", {
			timestamp: ts + 1, isError: opts.isError, details: opts.details,
		}),
	];
}

function conclude(callId: string, args: Record<string, unknown>, opts: {
	timestamp?: number; resultError?: boolean; stopReason?: string; resultCallId?: string;
} = {}): LhMessage[] {
	const ts = opts.timestamp ?? ++seq;
	const concludeId = opts.resultCallId ?? `concl_${callId}`;
	return [
		assistant(`concl_msg_${callId}`, [call(concludeId, "conclude", args)], { timestamp: ts, stopReason: opts.stopReason }),
		result(`concl_ack_${callId}`, concludeId, "conclude", { timestamp: ts + 1, isError: opts.resultError }),
	];
}

async function get(query = ""): Promise<PracticeReflection[]> {
	const response = await GET(new Request(`http://test/api/huoran/learning/reflections${query}`));
	assert.equal(response.status, 200, await response.clone().text());
	assert.match(response.headers.get("cache-control") ?? "", /no-store/);
	const body = await response.json() as { items: PracticeReflection[]; nextCursor?: string };
	return body.items;
}

test("real native practice fixtures project only retrain-needed records and never labels", async () => {
	const demoPath = new URL("../demo-data/chats/chat_demo_practice.json", import.meta.url);
	const demo = JSON.parse(fs.readFileSync(demoPath, "utf-8")) as {
		title: string; messages: LhMessage[];
	};
	writeChat("fixture_clean", demo.title, demo.messages);
	const retrain = structuredClone(demo.messages);
	let concludeArgs: Record<string, unknown> | undefined;
	for (const message of retrain) {
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			if (block.type === "toolCall" && block.name === "conclude") {
				concludeArgs = block.arguments;
				block.arguments = { ...block.arguments, outcome: "solvedWithHints", missClass: "execution", rung: "R2" };
			}
		}
	}
	assert.ok(concludeArgs);
	writeChat("fixture_retrain", "切线斜率复盘", retrain);

	const goldenPath = new URL("./fixtures/golden-data/chats/chat_mv293wv5_10656952.json", import.meta.url);
	const golden = JSON.parse(fs.readFileSync(goldenPath, "utf-8")) as { title: string; messages: LhMessage[] };
	writeChat("fixture_golden", golden.title, golden.messages, { kind: "practice" });

	const items = await get("?limit=50");
	assert.deepEqual(items.map((item) => item.chatId), ["fixture_retrain"]);
	const item = items[0]!;
	assert.equal(item.title, "切线斜率复盘");
	assert.equal(item.at, 1796634965000);
	assert.equal(item.outcome, "solvedWithHints");
	assert.equal(item.missClass, "execution");
	assert.deepEqual(item.topics, []);
	assert.match(item.statement, /瞬时速度/);
	assert.match(item.solution, /导数/);
	assert.match(item.verdict, /思路非常准确/);
	assert.equal(item.response, (retrain.find((m) => m.role === "custom") as { details: { text: string } }).details.text);
	assert.doesNotMatch(item.response, /Your thinking/);
	const again = await get("?limit=50");
	assert.equal(again[0]!.id, item.id, "stable id across reads");
});

test("mixed practice chat includes only successful retrain conclusions with real learner content", async () => {
	const messages: LhMessage[] = [];
	messages.push(...pose("p1", "题一", "解一", { timestamp: 1000, target: ["topic-a", "topic-b"] }));
	messages.push(thinking("t1a", "p1", "第一次思路", 1010));
	messages.push(thinking("t1b", "p1", "补充作答", 1020));
	messages.push(...conclude("p1", { outcome: "solvedWithHints", verdict: "需要提示", rung: "R2", missClass: null, retest: false }, { timestamp: 1030 }));

	messages.push(...pose("p2", "独立做对题", "独立解", { timestamp: 1100 }));
	messages.push(thinking("t2", "p2", "完全独立正确", 1110));
	messages.push(...conclude("p2", { outcome: "solved", verdict: "全对", rung: null, missClass: null, retest: false }, { timestamp: 1120 }));

	messages.push(...pose("p3", "放弃题", "放弃解", { timestamp: 1200, target: ["topic-c"] }));
	messages.push(thinking("t3", "p3", "不会写", 1210));
	messages.push(...conclude("p3", { outcome: "surrendered", verdict: "未完成", rung: "R5", missClass: "execution", retest: true }, { timestamp: 1220 }));

	messages.push(...pose("p4", "跳过题", "跳过解", { timestamp: 1300 }));
	messages.push(thinking("t4", "p4", "想跳过", 1310));
	messages.push({ ...newProblemDismissedMarker("p4"), id: "dismiss_p4", timestamp: 1320 } as LhMessage);
	const dismissed = (await import("../src/core/native-messages.ts")).concludedByDismissalPair("p4");
	messages.push(...(dismissed as LhMessage[]));

	messages.push(...pose("p5", "未结题", "SECRET_UNREVEALED_SOLUTION_5", { timestamp: 1400 }));
	messages.push(thinking("t5", "p5", "还在思考", 1410));

	messages.push(...pose("p6", "没有学生内容", "空提交解", { timestamp: 1500 }));
	messages.push(...conclude("p6", { outcome: "surrendered", verdict: "没有内容", rung: null, missClass: null, retest: true }, { timestamp: 1510 }));

	messages.push(...pose("p7", "失败出题", "失败解", { timestamp: 1600, isError: true }));
	messages.push(thinking("t7", "p7", "不应关联", 1610));
	messages.push(...conclude("p7", { outcome: "solvedWithHints", verdict: "失败出题后的结题", rung: "R1", missClass: null, retest: false }, { timestamp: 1620 }));

	messages.push(...pose("p8", "结题失败", "SECRET_FAILED_CONCLUDE_SOLUTION_8", { timestamp: 1700 }));
	messages.push(thinking("t8", "p8", "有效提交但失败", 1710));
	messages.push(...conclude("p8", { outcome: "solvedWithHints", verdict: "失败结题", rung: "R1", missClass: null, retest: false }, { timestamp: 1720, resultError: true }));

	messages.push(...pose("p9", "失败生成后的题", "失败生成解", { timestamp: 1800 }));
	messages.push(
		{
			...assistant("failed_pose_msg", [call("p10", "problem", { statement: "失败生成题", mode: "recall", modelSolution: "失败生成解" })], { timestamp: 1900, stopReason: "error" }),
		},
		thinking("t10", "p10", "失败生成提交", 1910),
	);
	messages.push(assistant("failed_conclude_msg", [call("c10", "conclude", { outcome: "surrendered", verdict: "失败生成结题", rung: null, missClass: null, retest: false })], { timestamp: 1920, stopReason: "error" }));
	messages.push(result("failed_conclude_ack", "c10", "conclude", { timestamp: 1921 }));
	messages.push(thinking("t9", "p9", "成功提交", 1930));
	messages.push(...conclude("p9", { outcome: "movedOn", verdict: "先继续", rung: null, missClass: "careless", retest: true }, { timestamp: 1940 }));

	messages.push(...pose("p11", "插件前未结题", "PLUGIN_PREV_UNREVEALED_SOLUTION", { timestamp: 1950 }));
	messages.push(thinking("t11", "p11", "插件前提交", 1960));
	// plugin problem shares native conclude, but must stay out of native reflections
	messages.push(
		assistant("plugin_pose_msg", [call("plugin_call", "coding_problem", {
			statement: "PLUGIN_STATEMENT_SECRET", mode: "composition", modelSolution: "PLUGIN_SOLUTION_SECRET", payload: { token: "PLUGIN_PAYLOAD_SECRET" },
		})], { timestamp: 2000 }),
		result("plugin_ack", "plugin_call", "coding_problem", {
			timestamp: 2001,
			details: { pluginProblem: { protocolVersion: 1, problemId: "pp", pluginId: "p", typeId: "code", label: "Code",
				contractVersion: 1, input: { statement: "PLUGIN_STATEMENT_SECRET", mode: "composition", modelSolution: "PLUGIN_SOLUTION_SECRET", payload: { token: "PLUGIN_PAYLOAD_SECRET" } },
				problemSchema: { type: "object" }, submissionSchema: { type: "string" }, requiresSubmissionRefinement: false, requiresProcessing: false } },
		}),
		{ id: "plugin_submission", role: "custom", customType: "plugin-problem-submission", content: "PLUGIN_SUBMISSION_SECRET", display: true, details: { kind: "plugin-problem-submission", problemId: "pp", pluginId: "p", typeId: "code", contractVersion: 1, submission: "PLUGIN_SUBMISSION_SECRET", thinking: "PLUGIN_THINKING_SECRET", submittedAt: new Date().toISOString() }, timestamp: 2002 } as LhMessage,
		result("plugin_conclude_ack", "plugin_conclude", "conclude", { timestamp: 2011 }),
		assistant("plugin_conclude_msg", [call("plugin_conclude", "conclude", { outcome: "surrendered", verdict: "PLUGIN_VERDICT_SECRET", rung: null, missClass: null, retest: false })], { timestamp: 2010 }),
	);
	// diagnostic question must not be mixed in
	messages.push(
		assistant("diagnostic_msg", [call("diag_call", "quiz", { question: "DIAGNOSTIC_QUESTION_SECRET", options: ["A", "B"], correctAnswer: "A" })], { timestamp: 2100 }),
		result("diag_ack", "diag_call", "quiz", { timestamp: 2101, details: { questionText: "DIAGNOSTIC_QUESTION_SECRET", correct: true, answers: [] } }),
	);

	writeChat("mixed_chat", "混合刷题", messages);
	const items = (await get("?limit=50")).filter((item) => item.chatId === "mixed_chat");
	assert.deepEqual(items.map((item) => [item.outcome, item.missClass, item.statement]), [
		["movedOn", "careless", "失败生成后的题"],
		["surrendered", "execution", "放弃题"],
		["solvedWithHints", undefined, "题一"],
	]);
	const first = items[2]!;
	assert.equal(first.response, "第一次思路\n\n补充作答");
	assert.equal(first.at, 1020);
	assert.deepEqual(first.topics, ["topic-a", "topic-b"]);
	assert.equal("missClass" in first, false);
	assert.equal(items[1]!.response, "不会写");
	assert.equal(items[0]!.response, "成功提交");
	assert.equal(items[0]!.at, 1930);
	const raw = JSON.stringify(items);
	for (const secret of ["SECRET_UNREVEALED_SOLUTION_5", "SECRET_FAILED_CONCLUDE_SOLUTION_8", "PLUGIN_", "DIAGNOSTIC_QUESTION_SECRET"]) {
		assert.equal(raw.includes(secret), false, secret);
	}
});

test("privacy boundary never leaks reasoning, unrelated chat, keys, or uncommitted solutions", async () => {
	const messages: LhMessage[] = [
		{ id: "u_secret", role: "user", content: "PRIVATE_USER_CHAT_SECRET", timestamp: 3000 } as LhMessage,
		assistant("pose_privacy", [
			{ type: "thinking", thinking: "PRIVATE_MODEL_THINKING_SECRET" },
			{ type: "text", text: "PRIVATE_ASSISTANT_TEXT_SECRET" },
			call("priv_call", "problem", { statement: "安全题面", mode: "recall", modelSolution: "安全解答", target: ["safe-topic"] }),
		], { timestamp: 3010 }),
		result("pose_priv_ack", "priv_call", "problem", { timestamp: 3011, details: { apiKey: "sk-PRIVATE_KEY_SECRET" } }),
		{ id: "priv_thinking", role: "custom", customType: "practice-thinking", content: "PRIVATE_CONTENT_LABEL_SECRET", display: true,
			details: { problemCallId: "priv_call", text: "只应返回的本人提交", images: [{ type: "image", data: "PRIVATE_IMAGE_SECRET", mimeType: "image/png" }] }, timestamp: 3020 } as LhMessage,
		{ id: "priv_other_marker", role: "custom", customType: "graph-context", content: "PRIVATE_GRAPH_SECRET", display: true,
			details: { propositions: [{ id: "x", name: "PRIVATE_GRAPH_SECRET", statement: "PRIVATE_GRAPH_SECRET" }] }, timestamp: 3021 } as LhMessage,
		{ id: "priv_side", role: "custom", customType: "side-question", content: "PRIVATE_SIDE_SECRET", display: false,
			details: { threadId: "PRIVATE_SIDE_SECRET", updates: [] }, timestamp: 3022 } as LhMessage,
		assistant("priv_concl_msg", [
			{ type: "thinking", thinking: "PRIVATE_CONCLUDE_THINKING_SECRET" },
			call("priv_conclude", "conclude", { outcome: "solvedWithHints", verdict: "安全评语", rung: "R1", missClass: null, retest: false }),
		], { timestamp: 3030 }),
		result("priv_concl_ack", "priv_conclude", "conclude", { timestamp: 3031 }),
		...pose("priv_open", "未揭晓题面", "PRIVATE_OPEN_SOLUTION_SECRET", { timestamp: 3040 }),
		thinking("priv_open_t", "priv_open", "未结题提交", 3041),
		{ id: "plugin_secret", role: "custom", customType: "plugin-problem-submission", content: "PRIVATE_PLUGIN_SECRET", display: true,
			details: { submission: "PRIVATE_PLUGIN_SECRET", thinking: "PRIVATE_PLUGIN_THINKING", pluginProblem: { token: "sk-PRIVATE_KEY_SECRET" } }, timestamp: 3050 } as LhMessage,
	];
	writeChat("privacy_chat", "隐私检查", messages);
	writeChat("teach_secret", "非刷题", structuredClone(messages), { kind: "teach" });
	const response = await GET(new Request("http://test/api/huoran/learning/reflections?limit=50"));
	assert.equal(response.status, 200);
	const text = await response.text();
	const body = JSON.parse(text) as { items: PracticeReflection[]; nextCursor?: string };
	const item = body.items.find((entry) => entry.chatId === "privacy_chat");
	assert.ok(item);
	assert.equal(item.response, "只应返回的本人提交");
	assert.deepEqual(Object.keys(item).sort(), [
		"at", "chatId", "id", "outcome", "response", "solution", "statement", "title", "topics", "verdict",
	]);
	for (const secret of [
		"PRIVATE_USER_CHAT_SECRET", "PRIVATE_MODEL_THINKING_SECRET", "PRIVATE_ASSISTANT_TEXT_SECRET",
		"PRIVATE_KEY_SECRET", "PRIVATE_CONTENT_LABEL_SECRET", "PRIVATE_IMAGE_SECRET", "PRIVATE_GRAPH_SECRET",
		"PRIVATE_SIDE_SECRET", "PRIVATE_CONCLUDE_THINKING_SECRET", "PRIVATE_OPEN_SOLUTION_SECRET",
		"PRIVATE_PLUGIN_SECRET", "PRIVATE_PLUGIN_THINKING",
	]) assert.equal(text.includes(secret), false, secret);
	assert.equal(body.items.some((entry) => entry.chatId === "teach_secret"), false);
});

test("pagination defaults to 20, caps at 50, keeps stable order and ids", async () => {
	for (const name of fs.readdirSync(chatsDir)) fs.rmSync(path.join(chatsDir, name), { recursive: true, force: true });
	for (let i = 0; i < 60; i++) {
		const id = `page_chat_${String(i).padStart(2, "0")}`;
		const callId = `page_call_${i}`;
		writeChat(id, `分页 ${i}`, [
			...pose(callId, `题 ${i}`, `解 ${i}`, { timestamp: 10_000 + i * 10 }),
			thinking(`page_think_${i}`, callId, `作答 ${i}`, 10_005 + i * 10),
			...conclude(callId, { outcome: "solvedWithHints", verdict: `评语 ${i}`, rung: "R1", missClass: null, retest: false }, { timestamp: 10_006 + i * 10 }),
		]);
	}
	const firstResponse = await GET(new Request("http://test/api/huoran/learning/reflections"));
	assert.equal(firstResponse.status, 200);
	const firstPage = await firstResponse.json() as { items: PracticeReflection[]; nextCursor?: string };
	assert.equal(firstPage.items.length, 20);
	assert.ok(firstPage.nextCursor);
	assert.deepEqual(firstPage.items.map((item) => item.chatId), Array.from({ length: 20 }, (_, i) => `page_chat_${String(59 - i).padStart(2, "0")}`));
	const seen = new Set<string>();
	const seenAt: number[] = [];
	let cursor: string | undefined;
	let pages = 0;
	let page = firstPage;
	for (;;) {
		pages++;
		for (const item of page.items) {
			assert.equal(seen.has(item.id), false, "unique id across pages");
			seen.add(item.id);
			seenAt.push(item.at);
		}
		if (!page.nextCursor) break;
		cursor = page.nextCursor;
		const next = await GET(new Request(`http://test/api/huoran/learning/reflections?cursor=${encodeURIComponent(cursor)}`));
		assert.equal(next.status, 200);
		page = await next.json() as { items: PracticeReflection[]; nextCursor?: string };
	}
	assert.equal(pages, 3);
	assert.equal(seen.size, 60);
	assert.deepEqual(seenAt, [...seenAt].sort((a, b) => b - a));
	const capped = await GET(new Request("http://test/api/huoran/learning/reflections?limit=999"));
	assert.equal(capped.status, 200);
	const cappedBody = await capped.json() as { items: PracticeReflection[]; nextCursor?: string };
	assert.equal(cappedBody.items.length, 50);
	assert.ok(cappedBody.nextCursor);
	const rest = await GET(new Request(`http://test/api/huoran/learning/reflections?limit=999&cursor=${encodeURIComponent(cappedBody.nextCursor)}`));
	const restBody = await rest.json() as { items: PracticeReflection[] };
	assert.equal(restBody.items.length, 10);
	const badCursor = await GET(new Request("http://test/api/huoran/learning/reflections?cursor=not-valid-cursor"));
	assert.equal(badCursor.status, 400);
	const stable = await GET(new Request("http://test/api/huoran/learning/reflections?limit=50"));
	const stableBody = await stable.json() as { items: PracticeReflection[] };
	assert.deepEqual(stableBody.items.slice(0, 20), firstPage.items);
});

test("isolates corrupt/future/path anomalies, stays read-only, and drops deleted chats immediately", async () => {
	const refresh = await import("../src/server/practice-reflections.ts");
	const detailed = await refresh.listPracticeReflectionPage({ limit: 50 });
	assert.ok(detailed);

	const messages = [
		...pose("cache_call", "缓存题", "缓存解", { timestamp: 20_000 }),
		thinking("cache_think", "cache_call", "缓存作答", 20_010),
		...conclude("cache_call", { outcome: "solvedWithHints", verdict: "缓存评语", rung: "R1", missClass: null, retest: false }, { timestamp: 20_020 }),
	];
	const cacheFile = writeChat("cache_chat", "缓存标题", messages);
	writeRaw("bad_json", "{ definitely not json");
	writeRaw("future_chat", reflectRecord("future_chat", "未来版本", messages, { version: CURRENT_CHAT_VERSION + 1 }));
	writeRaw("bad.name", reflectRecord("bad.name", "坏文件名", messages));
	fs.mkdirSync(path.join(chatsDir, "dir_chat.json"), { recursive: true });
	const outside = path.join(root, "outside.json");
	fs.writeFileSync(outside, reflectRecord("link_chat", "外部链接", structuredClone(messages)));
	let linked = false;
	try { fs.symlinkSync(outside, path.join(chatsDir, "link_chat.json")); linked = true; } catch { /* platform without symlink permission */ }

	const beforeEntries = fs.readdirSync(chatsDir).sort();
	const beforeText = fs.readFileSync(cacheFile, "utf-8");
	const parsedBefore = await get("?limit=50");
	assert.equal(parsedBefore.some((item) => item.chatId === "cache_chat"), true);
	for (const id of ["bad_json", "future_chat", "bad.name", "dir_chat", "link_chat"]) {
		assert.equal(parsedBefore.some((item) => item.chatId === id), false, id);
	}
	try {
		fs.chmodSync(chatsDir, 0o555);
		const readonlyItems = await get("?limit=50");
		assert.equal(readonlyItems.some((item) => item.chatId === "cache_chat"), true);
	} finally {
		fs.chmodSync(chatsDir, 0o755);
	}
	assert.deepEqual(fs.readdirSync(chatsDir).sort(), beforeEntries);
	assert.equal(fs.readFileSync(cacheFile, "utf-8"), beforeText);
	assert.equal(fs.readFileSync(outside, "utf-8").includes("外部链接"), true);
	if (linked) fs.unlinkSync(path.join(chatsDir, "link_chat.json"));
	fs.rmSync(path.join(chatsDir, "dir_chat.json"), { recursive: true, force: true });

	const updated = [...messages,
		...pose("cache_call_2", "第二道缓存题", "第二解", { timestamp: 20_100 }),
		thinking("cache_think_2", "cache_call_2", "第二作答", 20_110),
		...conclude("cache_call_2", { outcome: "movedOn", verdict: "继续下一题", rung: null, missClass: "cue", retest: true }, { timestamp: 20_120 }),
	];
	writeChat("cache_chat", "更新后的标题", updated);
	const afterUpdate = await get("?limit=50");
	const oldReflection = afterUpdate.find((item) => item.chatId === "cache_chat" && item.at === 20_010);
	const newReflection = afterUpdate.find((item) => item.chatId === "cache_chat" && item.at === 20_110);
	assert.equal(oldReflection?.title, "更新后的标题");
	assert.equal(oldReflection?.id, parsedBefore.find((item) => item.chatId === "cache_chat")!.id);
	assert.equal(newReflection?.response, "第二作答");

	fs.unlinkSync(cacheFile);
	const afterDelete = await get("?limit=50");
	assert.equal(afterDelete.some((item) => item.chatId === "cache_chat"), false);
	fs.rmSync(path.join(chatsDir, "bad_json.json"));
	fs.rmSync(path.join(chatsDir, "future_chat.json"));
	fs.rmSync(path.join(chatsDir, "bad.name.json"));
	fs.rmSync(outside);
});

test("public demo mode refuses before reading personal history", async () => {
	const responseFile = writeChat("public_chat", "公开测试", [
		...pose("public_call", "公开题", "公开解", { timestamp: 30_000 }),
		thinking("public_think", "public_call", "公开作答", 30_010),
		...conclude("public_call", { outcome: "solvedWithHints", verdict: "公开评语", rung: "R1", missClass: null, retest: false }, { timestamp: 30_020 }),
	]);
	fs.unlinkSync(responseFile);
	await get("?limit=50");
	writeChat("public_chat", "公开测试", [
		...pose("public_call", "公开题", "公开解", { timestamp: 30_000 }),
		thinking("public_think", "public_call", "公开作答", 30_010),
		...conclude("public_call", { outcome: "solvedWithHints", verdict: "公开评语", rung: "R1", missClass: null, retest: false }, { timestamp: 30_020 }),
	]);
	process.env.LH_PUBLIC_DEMO = "1";
	try {
		const response = await GET(new Request("http://test/api/huoran/learning/reflections?limit=50"));
		assert.equal(response.status, 403);
		assert.match(response.headers.get("cache-control") ?? "", /no-store/);
		const body = await response.json() as { error?: string; items?: unknown };
		assert.match(body.error ?? "", /公开示范/);
		assert.equal(body.items, undefined);
	} finally {
		delete process.env.LH_PUBLIC_DEMO;
	}
});
