import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { LearnerMemory, LearnerMemoryEntry } from "../src/core/learner-memory.ts";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-memory-concurrency-"));
process.env.LH_DATA_DIR = DATA_DIR;
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

const {
	emptyLearnerMemory,
	nextLearnerMemoryTimestamp,
} = await import("../src/core/learner-memory.ts");
const {
	activeLearningContext,
	learningMemoryPrompt,
	readLearnerMemory,
	writeLearnerMemory,
} = await import("../src/server/huoran-memory.ts");
const { GET, POST, PUT, DELETE } = await import("../app/api/huoran/memory/route.ts");

const MEMORY_FILE = path.join(DATA_DIR, "huoran", "memory.json");
const BASE = Date.parse("2026-12-20T10:00:00.000Z");
const AT = (offset: number) => new Date(BASE + offset).toISOString();

function entry(patch: Partial<LearnerMemoryEntry> & Pick<LearnerMemoryEntry, "id" | "kind" | "title" | "detail">): LearnerMemoryEntry {
	return {
		confidence: 0.8,
		source: "model",
		createdAt: AT(-5000),
		updatedAt: AT(0),
		...patch,
	};
}

function seedMemory(entries?: LearnerMemoryEntry[]): void {
	writeLearnerMemory({
		version: 1,
		updatedAt: AT(-1000),
		profile: { name: "小林", stage: "高二" },
		entries: entries ?? [
			entry({
				id: "mem_goal",
				kind: "goal",
				title: "考试目标",
				detail: "期中90分",
				confidence: 0.66,
				sourceChatId: "chat_orig",
				tags: ["目标"],
			}),
			entry({
				id: "mem_other",
				kind: "weakness",
				title: "链式法则",
				detail: "漏乘内层导数",
				updatedAt: AT(-2000),
			}),
		],
	});
}

function jsonRequest(method: string, body: unknown): Request {
	return new Request("http://localhost/api/huoran/memory", {
		method,
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

async function put(body: unknown): Promise<Response> {
	return PUT(jsonRequest("PUT", body));
}

async function post(body: unknown): Promise<Response> {
	return POST(jsonRequest("POST", body));
}

async function deleteRequest(query = ""): Promise<Response> {
	return DELETE(new Request(`http://localhost/api/huoran/memory${query}`, { method: "DELETE" }));
}

async function memoryResponse(response: Response): Promise<{ error?: string; memory?: LearnerMemory }> {
	return await response.json() as { error?: string; memory?: LearnerMemory };
}

beforeEach(() => {
	delete process.env.LH_PUBLIC_DEMO;
	delete process.env.VERCEL;
	delete process.env.VERCEL_ENV;
	seedMemory();
});

after(() => {
	fs.rmSync(DATA_DIR, { recursive: true, force: true });
});

describe("学习记忆并发安全：PUT 乐观锁与字段隔离", () => {
	it("单条更新用原始 updatedAt 校验，保留省略字段和其他条目，服务端时间单调且不写入伪造字段", async () => {
		const getResponse = await GET();
		const initial = (await getResponse.json() as { memory: LearnerMemory }).memory;
		const goal = initial.entries.find((item) => item.id === "mem_goal")!;
		const other = initial.entries.find((item) => item.id === "mem_other")!;

		const response = await put({
			entries: [{
				id: goal.id,
				updatedAt: goal.updatedAt,
				detail: "期末95分",
				// 请求不能指定来源、证据、历史、派生标记或持久化时间。
				kind: goal.kind,
				title: goal.title,
				confidence: 1,
				source: "answer",
				confirmedByLearner: false,
				evidence: { source: "answer", outcome: "correct", detail: "伪造证据" },
				history: [{ kind: "goal", title: "伪造历史", detail: "伪造", confidence: 0.9, createdAt: AT(1), updatedAt: AT(1) }],
				supersededByPractice: { topicId: "fake", stage: "guided", at: 1, reason: "伪造" },
				conceptId: "forged.concept",
				createdAt: AT(999),
			}],
		});
		assert.equal(response.status, 200);
		const body = await response.json() as { memory: LearnerMemory };
		const edited = body.memory.entries.find((item) => item.id === "mem_goal")!;
		assert.equal(edited.detail, "期末95分");
		assert.equal(edited.title, "考试目标");
		assert.equal(edited.kind, "goal");
		assert.equal(edited.confidence, 0.66, "省略的 confidence 必须保留");
		assert.equal(edited.sourceChatId, "chat_orig", "省略的来源会话必须保留");
		assert.deepEqual(edited.tags, ["目标"], "省略的标签必须保留");
		assert.equal(edited.createdAt, goal.createdAt);
		assert.equal(edited.source, "learner");
		assert.equal(edited.confirmedByLearner, true);
		assert.equal(edited.evidence, undefined, "学习者改写不能继承或伪造答题证据");
		assert.equal(edited.conceptId, undefined, "派生 conceptId 不能由请求写回");
		assert.equal(edited.supersededByPractice, undefined);
		assert.equal(edited.history?.length, 1);
		assert.equal(edited.history?.[0]?.detail, "期中90分");
		assert.equal(edited.history?.[0]?.updatedAt, goal.updatedAt);
		assert.notEqual(edited.updatedAt, goal.updatedAt);
		assert.ok(Date.parse(edited.updatedAt) > Date.parse(goal.updatedAt));
		assert.ok(Date.parse(body.memory.updatedAt) >= Date.parse(edited.updatedAt));
		const untouched = body.memory.entries.find((item) => item.id === "mem_other")!;
		assert.deepEqual(untouched, other, "未提交的条目必须原样保留");

		const disk = fs.readFileSync(MEMORY_FILE, "utf-8");
		assert.doesNotMatch(disk, /supersededByPractice|伪造证据|伪造历史|forged\.concept|"confidence": 1/);
		const onDisk = JSON.parse(disk) as LearnerMemory;
		assert.equal(onDisk.entries.find((item) => item.id === "mem_goal")?.confidence, 0.66);
		assert.equal(onDisk.entries.find((item) => item.id === "mem_goal")?.history?.[0]?.detail, "期中90分");

		// 同一毫秒内的连续更新也必须得到不同且递增的服务端时间。
		const realNow = Date.now;
		Date.now = () => BASE + 60_000;
		try {
			const first = await put({ entries: [{ id: "mem_goal", updatedAt: edited.updatedAt, detail: "第一次" }] });
			assert.equal(first.status, 200);
			const firstBody = await first.json() as { memory: LearnerMemory };
			const firstGoal = firstBody.memory.entries.find((item) => item.id === "mem_goal")!;
			const second = await put({ entries: [{ id: "mem_goal", updatedAt: firstGoal.updatedAt, detail: "第二次" }] });
			assert.equal(second.status, 200);
			const secondBody = await second.json() as { memory: LearnerMemory };
			const secondGoal = secondBody.memory.entries.find((item) => item.id === "mem_goal")!;
			assert.notEqual(secondGoal.updatedAt, firstGoal.updatedAt);
			assert.ok(Date.parse(secondGoal.updatedAt) > Date.parse(firstGoal.updatedAt));
			assert.equal(secondGoal.detail, "第二次");
		} finally {
			Date.now = realNow;
		}
	});

	it("过时 updatedAt、已删除或不存在的 id 返回 409 最新记忆，旧全量 PUT 不覆盖任何条目也不复活", async () => {
		const initial = (await (await GET()).json() as { memory: LearnerMemory }).memory;
		const goal = initial.entries.find((item) => item.id === "mem_goal")!;
		const other = initial.entries.find((item) => item.id === "mem_other")!;

		const updated = await put({ entries: [{ id: goal.id, updatedAt: goal.updatedAt, detail: "A 刚更新的目标" }] });
		assert.equal(updated.status, 200);
		const updatedBody = await updated.json() as { memory: LearnerMemory };
		const currentGoal = updatedBody.memory.entries.find((item) => item.id === "mem_goal")!;
		assert.equal(currentGoal.detail, "A 刚更新的目标");
		const diskBeforeConflict = fs.readFileSync(MEMORY_FILE, "utf-8");

		const stale = await put({ entries: [{ id: goal.id, updatedAt: goal.updatedAt, detail: "B 撤回旧目标" }] });
		assert.equal(stale.status, 409);
		const staleBody = await memoryResponse(stale);
		assert.match(staleBody.error ?? "", /更新|最新/);
		assert.equal(staleBody.memory?.entries.find((item) => item.id === "mem_goal")?.detail, "A 刚更新的目标");
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), diskBeforeConflict);

		// 旧页面全量 PUT：即使其中一条是合法的其他条目更新，只要有一条陈旧就整体拒绝。
		const fullPut = await put({
			entries: [
				{ ...other, detail: "不应写入的旧全量修改" },
				{ ...goal, detail: "B 撤回旧目标" },
			],
		});
		assert.equal(fullPut.status, 409);
		const fullBody = await memoryResponse(fullPut);
		assert.equal(fullBody.memory?.entries.find((item) => item.id === "mem_goal")?.detail, "A 刚更新的目标");
		assert.equal(fullBody.memory?.entries.find((item) => item.id === "mem_other")?.detail, "漏乘内层导数");
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), diskBeforeConflict);

		const deleted = await deleteRequest(`?id=mem_goal&updatedAt=${encodeURIComponent(currentGoal.updatedAt)}`);
		assert.equal(deleted.status, 200);
		const afterDelete = await deleted.json() as { memory: LearnerMemory };
		assert.equal(afterDelete.memory.entries.some((item) => item.id === "mem_goal"), false);

		const resurrect = await put({
			entries: [{ id: "mem_goal", updatedAt: currentGoal.updatedAt, kind: "goal", title: "考试目标", detail: "删除后复活" }],
		});
		assert.equal(resurrect.status, 409);
		const resurrectBody = await memoryResponse(resurrect);
		assert.equal(resurrectBody.memory?.entries.some((item) => item.id === "mem_goal"), false);
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8").includes("mem_goal"), false);

		const unknown = await put({
			entries: [{ id: "mem_never_existed", updatedAt: currentGoal.updatedAt, kind: "goal", title: "不存在", detail: "不能创建" }],
		});
		assert.equal(unknown.status, 409);
		assert.equal((await memoryResponse(unknown)).memory?.entries.some((item) => item.id === "mem_never_existed"), false);
	});

	it("拒绝重复 id、无效条目和无效档案，且失败不修改文件", async () => {
		const before = fs.readFileSync(MEMORY_FILE, "utf-8");
		const invalidBodies: unknown[] = [
			{ entries: "not-array" },
			{ entries: [null] },
			{ entries: [{ id: "mem_goal", updatedAt: AT(0), kind: "invented", detail: "坏类型" }] },
			{ entries: [{ id: "mem_goal", updatedAt: AT(0), title: "   " }] },
			{ entries: [{ id: "mem_goal", updatedAt: AT(0), detail: "" }] },
			{ entries: [{ id: "mem_goal", kind: "goal", detail: "缺少快照" }] },
			{ entries: [{ id: "mem_goal", updatedAt: 123, detail: "坏快照" }] },
			{ entries: [{ kind: "goal", title: "新条目", detail: "" }] },
			{ entries: [{ kind: "bad", title: "新条目", detail: "内容" }] },
			{ entries: [{ kind: "goal", title: "缺 id 时间条目", detail: "内容", id: "" }] },
			{
				entries: [
					{ id: "mem_goal", updatedAt: AT(0), detail: "第一处" },
					{ id: "mem_goal", updatedAt: AT(0), detail: "重复" },
				],
			},
			{ profile: "not-object" },
			{ profile: { name: 123 } },
			{ profile: { name: "新名字" }, expectedProfile: [] },
		];
		for (const body of invalidBodies) {
			const response = await put(body);
			assert.equal(response.status, 400, JSON.stringify(body));
			const parsed = await response.json() as { error?: string };
			assert.ok(parsed.error, JSON.stringify(body));
			assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), before, JSON.stringify(body));
		}
		const malformed = await PUT(new Request("http://localhost/api/huoran/memory", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: "{not json",
		}));
		assert.equal(malformed.status, 400);
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), before);
	});

	it("无 id 的 PUT 新增与 POST 手动新建不回滚其他记录，并按现有规则折叠同概念冲突", async () => {
		const initial = (await (await GET()).json() as { memory: LearnerMemory }).memory;
		const other = initial.entries.find((item) => item.id === "mem_other")!;
		// 模拟另一设备刚刚更新了已有记录。
		const otherUpdate = await put({ entries: [{ id: other.id, updatedAt: other.updatedAt, detail: "另一设备刚更新的内容" }] });
		assert.equal(otherUpdate.status, 200);

		const added = await put({
			entries: [
				{
					kind: "goal",
					title: "新目标",
					detail: "下月考试",
					confidence: 0.9,
					source: "answer",
					evidence: { source: "answer", outcome: "correct", detail: "伪造" },
					supersededByPractice: { topicId: "fake", stage: "guided", at: 1, reason: "伪造" },
				},
			],
		});
		assert.equal(added.status, 200);
		const addedBody = await added.json() as { memory: LearnerMemory };
		const addedEntry = addedBody.memory.entries.find((item) => item.title === "新目标")!;
		assert.ok(addedEntry);
		assert.equal(addedEntry.source, "learner");
		assert.equal(addedEntry.confirmedByLearner, true);
		assert.equal(addedEntry.evidence, undefined);
		assert.equal(addedEntry.supersededByPractice, undefined);
		assert.equal(addedBody.memory.entries.find((item) => item.id === "mem_other")?.detail, "另一设备刚更新的内容");
		assert.equal(addedBody.memory.entries.find((item) => item.id === "mem_goal")?.detail, "期中90分");

		const posted = await post({
			kind: "weakness",
			title: "链式法则",
			detail: "手动确认后更新为漏乘内层与符号",
			confidence: 0.85,
		});
		assert.equal(posted.status, 201);
		const postedBody = await posted.json() as { entry: LearnerMemoryEntry; memory: LearnerMemory };
		assert.equal(postedBody.entry.id, "mem_other");
		assert.equal(postedBody.entry.detail, "手动确认后更新为漏乘内层与符号");
		assert.equal(postedBody.entry.source, "learner");
		assert.ok(postedBody.entry.history?.some((revision) => revision.detail === "另一设备刚更新的内容"));
		assert.equal(postedBody.memory.entries.filter((item) => item.title === "链式法则").length, 1, "同概念按现有规则折叠而不是堆重复");
		assert.ok(postedBody.memory.entries.some((item) => item.title === "新目标"), "手动新建不能回滚其他新增记录");
		assert.equal(postedBody.memory.entries.find((item) => item.id === "mem_goal")?.detail, "期中90分");

		// PUT 无 id 同概念新增也走同一折叠规则，不丢其他条目。
		const folded = await put({
			entries: [{ kind: "weakness", title: "链式法则", detail: "再次确认后更细致" }],
		});
		assert.equal(folded.status, 200);
		const foldedBody = await folded.json() as { memory: LearnerMemory };
		assert.equal(foldedBody.memory.entries.filter((item) => item.title === "链式法则").length, 1);
		assert.equal(foldedBody.memory.entries.find((item) => item.id === "mem_other")?.detail, "再次确认后更细致");
		assert.ok(foldedBody.memory.entries.some((item) => item.title === "新目标"));
		assert.equal(foldedBody.memory.entries.find((item) => item.id === "mem_goal")?.detail, "期中90分");
	});

	it("档案 PUT 只用 expectedProfile 判断档案变化，条目并发变化不冲突，陈旧档案返回 409", async () => {
		const initial = (await (await GET()).json() as { memory: LearnerMemory }).memory;
		const initialProfile = initial.profile;
		const goal = initial.entries.find((item) => item.id === "mem_goal")!;

		const entryUpdate = await put({ entries: [{ id: goal.id, updatedAt: goal.updatedAt, detail: "并发后的目标" }] });
		assert.equal(entryUpdate.status, 200);
		const entryUpdateBody = await entryUpdate.json() as { memory: LearnerMemory };

		const profileUpdate = await put({
			profile: { ...initialProfile, region: "人教版" },
			expectedProfile: initialProfile,
		});
		assert.equal(profileUpdate.status, 200);
		const profileBody = await profileUpdate.json() as { memory: LearnerMemory };
		assert.deepEqual(profileBody.memory.profile, { name: "小林", stage: "高二", region: "人教版" });
		assert.equal(profileBody.memory.entries.find((item) => item.id === "mem_goal")?.detail, "并发后的目标");
		assert.equal(profileBody.memory.entries.find((item) => item.id === "mem_goal")?.updatedAt, entryUpdateBody.memory.entries.find((item) => item.id === "mem_goal")?.updatedAt);

		const stale = await put({
			profile: { name: "小新" },
			expectedProfile: initialProfile,
		});
		assert.equal(stale.status, 409);
		const staleBody = await memoryResponse(stale);
		assert.match(staleBody.error ?? "", /档案/);
		assert.deepEqual(staleBody.memory?.profile, { name: "小林", stage: "高二", region: "人教版" });
		assert.equal(staleBody.memory?.entries.find((item) => item.id === "mem_goal")?.detail, "并发后的目标");

		const latest = await put({
			profile: { name: "小新" },
			expectedProfile: profileBody.memory.profile,
		});
		assert.equal(latest.status, 200);
		const latestBody = await latest.json() as { memory: LearnerMemory };
		assert.deepEqual(latestBody.memory.profile, { name: "小新" });
		assert.equal(latestBody.memory.entries.find((item) => item.id === "mem_goal")?.detail, "并发后的目标");
	});
});

describe("学习记忆并发安全：DELETE、公开站与损坏文件", () => {
	it("带快照的 DELETE 校验 updatedAt，旧删除与清空请求保持兼容，错误含最新 memory", async () => {
		const initial = (await (await GET()).json() as { memory: LearnerMemory }).memory;
		const goal = initial.entries.find((item) => item.id === "mem_goal")!;
		const other = initial.entries.find((item) => item.id === "mem_other")!;

		const conflict = await deleteRequest(`?id=${encodeURIComponent(goal.id)}&updatedAt=${encodeURIComponent(AT(12345))}`);
		assert.equal(conflict.status, 409);
		const conflictBody = await memoryResponse(conflict);
		assert.ok(conflictBody.error);
		assert.ok(conflictBody.memory?.entries.some((item) => item.id === "mem_goal"));

		const deleted = await deleteRequest(`?id=${encodeURIComponent(goal.id)}&updatedAt=${encodeURIComponent(goal.updatedAt)}`);
		assert.equal(deleted.status, 200);
		const deletedBody = await deleted.json() as { memory: LearnerMemory };
		assert.equal(deletedBody.memory.entries.some((item) => item.id === "mem_goal"), false);

		const missing = await deleteRequest(`?id=${encodeURIComponent(goal.id)}&updatedAt=${encodeURIComponent(goal.updatedAt)}`);
		assert.equal(missing.status, 409);
		const missingBody = await memoryResponse(missing);
		assert.equal(missingBody.memory?.entries.some((item) => item.id === "mem_goal"), false);

		// 条目被其他设备更新后，陈旧删除快照不能删掉新内容。
		const updated = await put({ entries: [{ id: other.id, updatedAt: other.updatedAt, detail: "删除前新内容" }] });
		assert.equal(updated.status, 200);
		const staleDelete = await deleteRequest(`?id=${encodeURIComponent(other.id)}&updatedAt=${encodeURIComponent(other.updatedAt)}`);
		assert.equal(staleDelete.status, 409);
		const staleDeleteBody = await memoryResponse(staleDelete);
		assert.equal(staleDeleteBody.memory?.entries.find((item) => item.id === other.id)?.detail, "删除前新内容");

		// 旧删除请求不带快照参数仍然按 id 删除。
		const legacyDelete = await deleteRequest(`?id=${encodeURIComponent(other.id)}`);
		assert.equal(legacyDelete.status, 200);
		const legacyDeleteBody = await legacyDelete.json() as { memory: LearnerMemory };
		assert.equal(legacyDeleteBody.memory.entries.some((item) => item.id === other.id), false);

		const missingLegacy = await deleteRequest(`?id=${encodeURIComponent(other.id)}`);
		assert.equal(missingLegacy.status, 200);

		assert.ok(readLearnerMemory().entries.length === 0);
		seedMemory();
		const clear = await deleteRequest();
		assert.equal(clear.status, 200);
		const clearBody = await clear.json() as { memory: LearnerMemory };
		assert.deepEqual(clearBody.memory.entries, []);
		assert.deepEqual(clearBody.memory.profile, {});
		assert.doesNotMatch(fs.readFileSync(MEMORY_FILE, "utf-8"), /考试目标|链式法则/);
	});

	it("公开示范站的 GET/PUT/DELETE/POST 全部拒绝且不读写个人记忆文件", async () => {
		const before = fs.readFileSync(MEMORY_FILE, "utf-8");
		process.env.LH_PUBLIC_DEMO = "1";
		try {
			const responses = [
				await GET(),
				await put({ profile: { name: "公开站" }, entries: [{ id: "mem_goal", updatedAt: AT(0), detail: "公开站修改" }] }),
				await post({ kind: "goal", title: "公开站新增", detail: "不应写入" }),
				await deleteRequest("?id=mem_goal&updatedAt=0"),
				await deleteRequest(),
			];
			for (const response of responses) {
				assert.equal(response.status, 403);
				const body = await response.json() as { error?: string; memory?: unknown };
				assert.match(body.error ?? "", /公开示范课/);
				assert.equal(body.memory, undefined);
			}
			assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), before);
		} finally {
			delete process.env.LH_PUBLIC_DEMO;
		}
	});

	it("损坏的 memory.json 不会被新写入静默覆盖，各入口都返回可读错误", async () => {
		const corrupt = "{not json";
		fs.mkdirSync(path.dirname(MEMORY_FILE), { recursive: true });
		fs.writeFileSync(MEMORY_FILE, corrupt);
		assert.deepEqual(activeLearningContext().memory.entries, []);
		assert.equal(learningMemoryPrompt("函数"), "");
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), corrupt);

		const responses = [
			await GET(),
			await put({ entries: [{ kind: "goal", title: "新目标", detail: "不应覆盖坏文件" }] }),
			await put({ entries: [{ id: "mem_goal", updatedAt: AT(0), detail: "不应更新坏文件" }] }),
			await post({ kind: "goal", title: "新目标", detail: "不应新增" }),
			await deleteRequest("?id=mem_goal&updatedAt=0"),
			await deleteRequest(),
		];
		for (const response of responses) {
			assert.equal(response.status, 500);
			const body = await response.json() as { error?: string; memory?: unknown };
			assert.match(body.error ?? "", /学习记忆|损坏|保留/);
			assert.equal(body.memory, undefined);
			assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), corrupt);
		}

		fs.writeFileSync(MEMORY_FILE, JSON.stringify({ version: 1, entries: "broken" }));
		const structuredCorrupt = fs.readFileSync(MEMORY_FILE, "utf-8");
		const getCorrupt = await GET();
		assert.equal(getCorrupt.status, 500);
		assert.match(((await getCorrupt.json()) as { error?: string }).error ?? "", /损坏|格式/);
		const postCorrupt = await post({ kind: "goal", title: "新目标", detail: "不应新增" });
		assert.equal(postCorrupt.status, 500);
		assert.equal(fs.readFileSync(MEMORY_FILE, "utf-8"), structuredCorrupt);
	});

	it("同服务并发请求串行：不同条目各自成功后都保留，同一条目只有一个成功另一个收到 409 最新记忆", async () => {
		const initial = (await (await GET()).json() as { memory: LearnerMemory }).memory;
		const goal = initial.entries.find((item) => item.id === "mem_goal")!;
		const other = initial.entries.find((item) => item.id === "mem_other")!;

		const [first, second] = await Promise.all([
			put({ entries: [{ id: goal.id, updatedAt: goal.updatedAt, detail: "目标并发成功" }] }),
			put({ entries: [{ id: other.id, updatedAt: other.updatedAt, detail: "其他条目并发成功" }] }),
		]);
		assert.equal(first.status, 200);
		assert.equal(second.status, 200);
		const afterBoth = (await (await GET()).json() as { memory: LearnerMemory }).memory;
		assert.equal(afterBoth.entries.find((item) => item.id === "mem_goal")?.detail, "目标并发成功");
		assert.equal(afterBoth.entries.find((item) => item.id === "mem_other")?.detail, "其他条目并发成功");

		const latestGoal = afterBoth.entries.find((item) => item.id === "mem_goal")!;
		const race = await Promise.all([
			put({ entries: [{ id: goal.id, updatedAt: latestGoal.updatedAt, detail: "竞争一" }] }),
			put({ entries: [{ id: goal.id, updatedAt: latestGoal.updatedAt, detail: "竞争二" }] }),
		]);
		const statuses = race.map((response) => response.status).sort();
		assert.deepEqual(statuses, [200, 409]);
		const winner = race.find((response) => response.status === 200)!;
		const loser = race.find((response) => response.status === 409)!;
		const winnerBody = await winner.json() as { memory: LearnerMemory };
		const winnerDetail = winnerBody.memory.entries.find((item) => item.id === "mem_goal")!.detail;
		const loserBody = await memoryResponse(loser);
		assert.equal(loserBody.memory?.entries.find((item) => item.id === "mem_goal")?.detail, winnerDetail);
		const finalMemory = (await (await GET()).json() as { memory: LearnerMemory }).memory;
		assert.equal(finalMemory.entries.find((item) => item.id === "mem_goal")?.detail, winnerDetail);
	});

	it("单调时间辅助函数严格晚于所有已有时间戳，空记忆也能生成合法时间", () => {
		const empty = emptyLearnerMemory(AT(0));
		const next = nextLearnerMemoryTimestamp(empty, BASE);
		assert.equal(next, AT(1));
		const withHistory = {
			...empty,
			updatedAt: AT(10),
			entries: [entry({ id: "mem_x", kind: "goal", title: "标题", detail: "内容", history: [{ kind: "goal", title: "旧", detail: "旧内容", confidence: 0.8, createdAt: AT(2), updatedAt: AT(20), replacedAt: AT(30) }] })],
		};
		const fromHistory = nextLearnerMemoryTimestamp(withHistory, BASE);
		assert.equal(fromHistory, AT(31));
	});
});
