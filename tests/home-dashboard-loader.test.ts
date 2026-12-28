import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-home-dashboard-"));

// 隔离数据目录必须在动态导入配置/存储之前设置
process.env.LH_DATA_DIR = TMP_DATA;

const { loadHomeDashboard } = await import("../src/server/home-dashboard.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

const CHATS_DIR = path.join(TMP_DATA, "chats");
const HANDBOOKS_DIR = path.join(TMP_DATA, "huoran", "handbooks");

function ensureDirs(): void {
	fs.mkdirSync(CHATS_DIR, { recursive: true });
	fs.mkdirSync(HANDBOOKS_DIR, { recursive: true });
}

function writeChat(id: string, options: { title?: string; updatedAt?: string; messages: unknown[] }): void {
	ensureDirs();
	const now = new Date().toISOString();
	fs.writeFileSync(
		path.join(CHATS_DIR, `${id}.json`),
		JSON.stringify(
			{
				id,
				title: options.title ?? id,
				kind: "teach",
				createdAt: now,
				updatedAt: options.updatedAt ?? now,
				version: 2,
				messages: options.messages,
			},
			null,
			"\t",
		),
	);
}

function writeHandbook(id: string, updatedAt: string, bodySize = 20_000): void {
	ensureDirs();
	fs.writeFileSync(
		path.join(HANDBOOKS_DIR, `${id}.json`),
		JSON.stringify(
			{
				version: 1,
				id,
				title: id,
				topic: "topic",
				status: "ready",
				outline: [],
				chapters: [
					{
						id: "ch_1",
						index: 0,
						title: "chapter",
						goal: "goal",
						blocks: [{ id: "blk_1", type: "note", body: "x".repeat(bodySize) }],
						updatedAt,
					},
				],
				createdAt: updatedAt,
				updatedAt,
			},
			null,
			"\t",
		),
	);
}

function userMessages(timestamps: number[]): unknown[] {
	return timestamps.map((timestamp, index) => ({
		id: `u_${index}`,
		role: "user",
		content: [{ type: "text", text: `question ${index}` }],
		timestamp,
	}));
}

function countDashboardReads(run: () => void): string[] {
	const original = fs.readFileSync;
	const reads: string[] = [];
	fs.readFileSync = ((file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
		if (typeof file === "string" && (file.startsWith(CHATS_DIR + path.sep) || file.startsWith(HANDBOOKS_DIR + path.sep))) {
			reads.push(file);
		}
		return (original as (...all: unknown[]) => unknown).call(fs, file, ...args);
	}) as typeof fs.readFileSync;
	try {
		run();
	} finally {
		fs.readFileSync = original;
	}
	return reads;
}

describe("loadHomeDashboard cached compact indexes", () => {
	it("does not re-read full chat or handbook files on unchanged repeated loads", () => {
		const now = Date.now();
		const chatId = "chat_cache_perf";
		const handbookId = "hb_cache0001";
		writeChat(chatId, {
			title: "缓存性能",
			updatedAt: new Date(now).toISOString(),
			messages: [
				...userMessages([now - 1000]),
				{
					id: "a1",
					role: "assistant",
					content: [{ type: "text", text: "x".repeat(150_000) }, { type: "toolCall", id: "tc1", name: "study_ui", arguments: {} }],
					timestamp: now - 500,
					api: "test",
					provider: "test",
					model: "test",
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "stop",
				},
			],
		});
		writeHandbook(handbookId, new Date(now).toISOString());

		const first = loadHomeDashboard({ timeZone: "UTC" });
		const entry = first.dashboard.recentCanvases.find((item) => item.id === chatId);
		assert.ok(entry, "first load indexes the chat summary");
		assert.equal(entry?.hasStudyUi, true);
		assert.equal(first.dashboard.counts.handbookCount, 1);
		assert.equal(first.dashboard.rhythm.totalEvents, 1);

		let second: ReturnType<typeof loadHomeDashboard> | undefined;
		const reads = countDashboardReads(() => {
			second = loadHomeDashboard({ timeZone: "UTC" });
		});
		assert.deepEqual(reads, [], "unchanged chats/handbooks must come from the compact index cache");
		assert.equal(second?.dashboard.rhythm.totalEvents, 1);
		assert.equal(second?.dashboard.counts.handbookCount, 1);

		fs.unlinkSync(path.join(CHATS_DIR, `${chatId}.json`));
		fs.unlinkSync(path.join(HANDBOOKS_DIR, `${handbookId}.json`));
		loadHomeDashboard({ timeZone: "UTC" });
	});

	it("re-reads changed files, drops deleted/corrupt records, and recovers repaired files", () => {
		ensureDirs();
		const now = Date.now();
		const chatId = "chat_lifecycle";
		const handbookId = "hb_life0001";
		writeChat(chatId, { title: "生命周期 A", messages: userMessages([now - 1000]) });
		writeHandbook(handbookId, new Date(now).toISOString());

		const initial = loadHomeDashboard({ timeZone: "UTC" });
		assert.equal(initial.dashboard.counts.totalSessions, 1);
		assert.equal(initial.dashboard.counts.handbookCount, 1);
		assert.equal(initial.dashboard.rhythm.totalEvents, 1);

		// 改文件：只重新读取发生变化的会话文件
		writeChat(chatId, {
			title: "生命周期 B",
			updatedAt: new Date(now + 1000).toISOString(),
			messages: userMessages([now - 1000, now - 500]),
		});
		let updated: ReturnType<typeof loadHomeDashboard> | undefined;
		const updateReads = countDashboardReads(() => {
			updated = loadHomeDashboard({ timeZone: "UTC" });
		});
		assert.deepEqual(updateReads, [path.join(CHATS_DIR, `${chatId}.json`)]);
		assert.equal(updated?.dashboard.recentCanvases[0]?.title, "生命周期 B");
		assert.equal(updated?.dashboard.rhythm.totalEvents, 2);

		// 删除文件：缓存同步清理，不再读取
		fs.unlinkSync(path.join(CHATS_DIR, `${chatId}.json`));
		let afterDelete: ReturnType<typeof loadHomeDashboard> | undefined;
		const deleteReads = countDashboardReads(() => {
			afterDelete = loadHomeDashboard({ timeZone: "UTC" });
		});
		assert.deepEqual(deleteReads, []);
		assert.equal(afterDelete?.dashboard.counts.totalSessions, 0);
		assert.equal(afterDelete?.dashboard.rhythm.totalEvents, 0);

		// 损坏会话：隔离该条且缓存负结果，修复后重新读取
		const chatFile = path.join(CHATS_DIR, `${chatId}.json`);
		fs.writeFileSync(chatFile, "{broken json");
		let broken: ReturnType<typeof loadHomeDashboard> | undefined;
		const brokenReads = countDashboardReads(() => {
			broken = loadHomeDashboard({ timeZone: "UTC" });
		});
		assert.deepEqual(brokenReads, [chatFile]);
		assert.equal(broken?.dashboard.counts.totalSessions, 0);
		const brokenAgainReads = countDashboardReads(() => {
			loadHomeDashboard({ timeZone: "UTC" });
		});
		assert.deepEqual(brokenAgainReads, []);

		writeChat(chatId, { title: "恢复", messages: userMessages([now - 300]) });
		let recovered: ReturnType<typeof loadHomeDashboard> | undefined;
		const recoverReads = countDashboardReads(() => {
			recovered = loadHomeDashboard({ timeZone: "UTC" });
		});
		assert.deepEqual(recoverReads, [chatFile]);
		assert.equal(recovered?.dashboard.counts.totalSessions, 1);
		assert.equal(recovered?.dashboard.rhythm.totalEvents, 1);

		// 损坏讲义：不抛出且不计入数量，修复后恢复
		const handbookFile = path.join(HANDBOOKS_DIR, `${handbookId}.json`);
		fs.writeFileSync(handbookFile, "[broken");
		let brokenHandbook: ReturnType<typeof loadHomeDashboard> | undefined;
		const brokenHandbookReads = countDashboardReads(() => {
			brokenHandbook = loadHomeDashboard({ timeZone: "UTC" });
		});
		assert.deepEqual(brokenHandbookReads, [handbookFile]);
		assert.equal(brokenHandbook?.dashboard.counts.handbookCount, 0);

		writeHandbook(handbookId, new Date(now + 2000).toISOString(), 30_000);
		let recoveredHandbook: ReturnType<typeof loadHomeDashboard> | undefined;
		const recoveredHandbookReads = countDashboardReads(() => {
			recoveredHandbook = loadHomeDashboard({ timeZone: "UTC" });
		});
		assert.deepEqual(recoveredHandbookReads, [handbookFile]);
		assert.equal(recoveredHandbook?.dashboard.counts.handbookCount, 1);

		fs.unlinkSync(chatFile);
		fs.unlinkSync(handbookFile);
		loadHomeDashboard({ timeZone: "UTC" });
	});

	it("passes the caller time zone through to the dashboard day keys", () => {
		const result = loadHomeDashboard({ timeZone: "Asia/Shanghai" });
		const todayKey = new Intl.DateTimeFormat("en-US", {
			timeZone: "Asia/Shanghai",
			calendar: "gregory",
			numberingSystem: "latn",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		})
			.formatToParts(new Date())
			.reduce<Record<string, string>>((parts, part) => {
				if (part.type === "year" || part.type === "month" || part.type === "day") parts[part.type] = part.value;
				return parts;
			}, {});
		assert.equal(result.dashboard.rhythm.days[6]?.dateKey, `${todayKey.year}-${todayKey.month}-${todayKey.day}`);
	});
});
