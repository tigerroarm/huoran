import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildHomeDashboard, inspectChatVisualFlags, toUtcDayKey } from "../src/core/home-dashboard.ts";
import { emptyLearnerMemory } from "../src/core/learner-memory.ts";

function memoryEntry(id: string, createdAt: string, updatedAt = createdAt) {
	return {
		id,
		kind: "goal" as const,
		title: "目标",
		detail: "detail",
		confidence: 0.8,
		createdAt,
		updatedAt,
	};
}

describe("buildHomeDashboard", () => {
	it("returns honest zeroed state when no records exist", () => {
		const now = new Date("2026-12-23T12:00:00.000Z");
		const data = buildHomeDashboard({
			chats: [],
			memory: emptyLearnerMemory(now.toISOString()),
			handbooks: [],
			now,
			timeZone: "UTC",
		});

		assert.deepEqual(data.recentCanvases, []);
		assert.deepEqual(data.stuckPoints, []);
		assert.deepEqual(data.counts, {
			totalSessions: 0,
			stuckCount: 0,
			strengthCount: 0,
			handbookCount: 0,
			graphNodeCount: 0,
			activeDaysCount: 0,
		});
		assert.equal(data.rhythm.windowLabel, "近 7 日活跃");
		assert.equal(data.rhythm.isRecentWindow, true);
		assert.equal(data.rhythm.totalEvents, 0);
		assert.equal(data.rhythm.days.length, 7);
		assert.equal(data.rhythm.days[6]?.dateKey, "2026-12-23");
		assert.ok(data.rhythm.days.every((d) => d.count === 0));
	});

	it("prioritizes stuck points by confidence and recency without counting memory edits as study", () => {
		const now = new Date("2026-12-23T12:00:00.000Z");
		const memory = emptyLearnerMemory(now.toISOString());
		memory.entries = [
			{
				id: "m1",
				kind: "goal",
				title: "期末满分",
				detail: "target",
				confidence: 0.99,
				createdAt: "2026-12-20T08:00:00.000Z",
				updatedAt: "2026-12-20T08:00:00.000Z",
			},
			{
				id: "m2",
				kind: "weakness",
				title: "链式法则",
				detail: "漏乘内层导数",
				confidence: 0.72,
				createdAt: "2026-12-19T08:00:00.000Z",
				updatedAt: "2026-12-21T08:00:00.000Z",
			},
			{
				id: "m3",
				kind: "misconception",
				title: "平均速度误当瞬时速度",
				detail: "极限直觉不清",
				confidence: 0.9,
				createdAt: "2026-12-18T08:00:00.000Z",
				updatedAt: "2026-12-22T08:00:00.000Z",
			},
			{
				id: "m4",
				kind: "weakness",
				title: "楞次定律",
				detail: "方向判断慢",
				confidence: 0.85,
				createdAt: "2026-12-17T08:00:00.000Z",
				updatedAt: "2026-12-20T08:00:00.000Z",
			},
			{
				id: "m5",
				kind: "weakness",
				title: "低优先级卡点",
				detail: "应被截断",
				confidence: 0.4,
				createdAt: "2026-12-17T08:00:00.000Z",
				updatedAt: "2026-12-17T08:00:00.000Z",
			},
			{
				id: "m6",
				kind: "strength",
				title: "读图快",
				detail: "擅长几何直觉",
				confidence: 0.88,
				createdAt: "2026-12-22T08:00:00.000Z",
				updatedAt: "2026-12-22T08:00:00.000Z",
			},
		];

		const data = buildHomeDashboard({ chats: [], memory, handbooks: [], now, timeZone: "UTC" });
		assert.equal(data.counts.stuckCount, 4);
		assert.equal(data.counts.strengthCount, 1);
		assert.equal(data.rhythm.totalEvents, 0, "记忆讲义更新不是学习活动");
		assert.equal(data.counts.activeDaysCount, 0);
		assert.deepEqual(
			data.stuckPoints.map((s) => s.id),
			["m3", "m4", "m2"],
		);
	});

	it("keeps the 7-day window ending today and excludes historical records from activity", () => {
		const now = new Date("2026-12-23T12:00:00.000Z");
		const dec06 = Date.parse("2026-12-06T08:30:00.000Z");
		const dec04 = Date.parse("2026-12-04T08:30:00.000Z");
		const data = buildHomeDashboard({
			chats: [
				{
					id: "c1",
					title: "导数讲解",
					kind: "teach",
					createdAt: "2026-12-06T08:00:00.000Z",
					updatedAt: "2026-12-06T08:30:00.000Z",
					messageCount: 3,
					hasStudyUi: true,
					messageTimestamps: [dec06 - 2000, dec06 - 1000, dec06],
				},
				{
					id: "c2",
					title: "电磁感应练习",
					kind: "practice",
					createdAt: "2026-12-04T08:00:00.000Z",
					updatedAt: "2026-12-04T08:30:00.000Z",
					messageCount: 1,
					messageTimestamps: [dec04],
				},
			],
			memory: emptyLearnerMemory("2026-12-06T08:30:00.000Z"),
			handbooks: [{ id: "hb1", createdAt: "2026-12-05T10:00:00.000Z", updatedAt: "2026-12-05T10:00:00.000Z" }],
			graphNodeCount: 12,
			now,
			timeZone: "UTC",
		});

		assert.equal(data.rhythm.isRecentWindow, true);
		assert.equal(data.rhythm.windowLabel, "近 7 日活跃");
		assert.equal(data.rhythm.days[0]?.dateKey, "2026-12-17");
		assert.equal(data.rhythm.days[6]?.dateKey, "2026-12-23");
		assert.ok(data.rhythm.days.every((d) => d.count === 0), "窗口始终以今天为末日，不回溯旧活跃");
		assert.equal(data.rhythm.totalEvents, 0);
		assert.equal(data.counts.activeDaysCount, 0);
		assert.equal(data.counts.handbookCount, 1);
		assert.equal(data.counts.graphNodeCount, 12);
		assert.equal(data.recentCanvases[0]?.hasStudyUi, true);
		assert.equal(data.recentCanvases[1]?.kind, "practice");
	});

	it("counts only validated learner actions in the current window and deduplicates repeated activity", () => {
		const now = new Date("2026-12-23T12:00:00.000Z");
		const dec22 = Date.parse("2026-12-22T10:00:00.000Z");
		const dec23 = Date.parse("2026-12-23T09:00:00.000Z");
		const dec23Later = Date.parse("2026-12-23T11:00:00.000Z");
		const data = buildHomeDashboard({
			chats: [
				{
					id: "c-now",
					title: "今天的问题",
					createdAt: "2026-12-22T09:00:00.000Z",
					updatedAt: "2026-12-23T11:30:00.000Z",
					messageCount: 2,
					// 同一个动作在消息与答题事件里重复出现时只算一次
					messageTimestamps: [dec22, dec23],
					turnTimestamps: ["2026-12-22T10:30:00.000Z", "2026-12-23T11:20:00.000Z"],
				},
				{
					id: "empty-chat",
					title: "空会话",
					createdAt: "2026-12-23T08:00:00.000Z",
					updatedAt: "2026-12-23T10:00:00.000Z",
					messageCount: 0,
				},
			],
			memory: {
				...emptyLearnerMemory(now.toISOString()),
				entries: [memoryEntry("mem_1", "2026-12-22T12:00:00.000Z", "2026-12-23T12:00:00.000Z")],
			},
			handbooks: [{ id: "hb1", createdAt: "2026-12-22T12:00:00.000Z", updatedAt: "2026-12-23T12:00:00.000Z" }],
			now,
			timeZone: "UTC",
			activityTimestamps: [dec23, dec23Later],
		});

		assert.equal(data.rhythm.isRecentWindow, true);
		assert.equal(data.rhythm.totalEvents, 3);
		assert.equal(data.rhythm.days[5]?.dateKey, toUtcDayKey(dec22));
		assert.equal(data.rhythm.days[5]?.count, 1);
		assert.equal(data.rhythm.days[6]?.count, 2);
		assert.equal(data.counts.activeDaysCount, 2);
	});

	it("uses natural local days in Asia/Shanghai across the 07:30 Beijing boundary", () => {
		const now = new Date("2026-12-23T12:00:00.000Z");
		const localEarlyMorning = Date.parse("2026-12-22T23:30:00.000Z"); // 北京 12/23 07:30
		const localLateNight = Date.parse("2026-12-22T15:30:00.000Z"); // 北京 12/22 23:30
		const data = buildHomeDashboard({
			chats: [
				{
					id: "c-shanghai",
					title: "北京时间",
					createdAt: "2026-12-22T15:00:00.000Z",
					updatedAt: "2026-12-22T23:30:00.000Z",
					messageCount: 2,
					messageTimestamps: [localEarlyMorning, localLateNight],
				},
			],
			memory: emptyLearnerMemory(now.toISOString()),
			handbooks: [],
			now,
			timeZone: "Asia/Shanghai",
		});

		assert.equal(data.rhythm.days[4]?.dateKey, "2026-12-21");
		assert.equal(data.rhythm.days[5]?.dateKey, "2026-12-22");
		assert.equal(data.rhythm.days[5]?.count, 1);
		assert.equal(data.rhythm.days[6]?.dateKey, "2026-12-23");
		assert.equal(data.rhythm.days[6]?.count, 1, "北京 07:30 属于 12/23 自然日");
		assert.equal(data.rhythm.totalEvents, 2);
		assert.equal(data.counts.activeDaysCount, 2);
	});

	it("excludes activity older than the 7-day window including ten-day-old actions", () => {
		const now = new Date("2026-12-23T12:00:00.000Z");
		const tenDaysAgo = Date.parse("2026-12-13T12:00:00.000Z");
		const justBeforeWindow = Date.parse("2026-12-16T23:59:59.000Z");
		const windowStart = Date.parse("2026-12-17T00:00:00.000Z");
		const data = buildHomeDashboard({
			chats: [
				{
					id: "c-ten-days",
					title: "十天前",
					createdAt: "2026-12-13T12:00:00.000Z",
					updatedAt: "2026-12-17T00:00:00.000Z",
					messageCount: 3,
					messageTimestamps: [tenDaysAgo, justBeforeWindow, windowStart],
				},
			],
			memory: emptyLearnerMemory(now.toISOString()),
			handbooks: [],
			now,
			timeZone: "UTC",
		});

		assert.equal(data.rhythm.days[0]?.dateKey, "2026-12-17");
		assert.equal(data.rhythm.days[0]?.count, 1);
		assert.equal(data.rhythm.totalEvents, 1);
		assert.equal(data.counts.activeDaysCount, 1);
	});

	it("keeps DST-day local boundaries correct in America/New_York", () => {
		const now = new Date("2026-03-10T12:00:00.000Z");
		const beforeSpringForward = Date.parse("2026-03-08T06:30:00.000Z"); // 03/08 01:30 EST
		const afterSpringForward = Date.parse("2026-03-08T07:30:00.000Z"); // 03/08 03:30 EDT
		const nextLocalDay = Date.parse("2026-03-09T04:30:00.000Z"); // 03/09 00:30 EDT
		const outsideWindow = Date.parse("2026-03-03T23:30:00.000Z"); // 03/03 18:30 EST
		const data = buildHomeDashboard({
			chats: [
				{
					id: "c-dst",
					title: "DST",
					createdAt: "2026-03-08T06:00:00.000Z",
					updatedAt: "2026-03-09T04:30:00.000Z",
					messageCount: 4,
					messageTimestamps: [beforeSpringForward, afterSpringForward, nextLocalDay, outsideWindow],
				},
			],
			memory: emptyLearnerMemory(now.toISOString()),
			handbooks: [],
			now,
			timeZone: "America/New_York",
		});

		assert.deepEqual(
			data.rhythm.days.map((d) => d.dateKey),
			["2026-03-04", "2026-03-05", "2026-03-06", "2026-03-07", "2026-03-08", "2026-03-09", "2026-03-10"],
		);
		assert.deepEqual(data.rhythm.days.map((d) => d.count), [0, 0, 0, 0, 2, 1, 0]);
		assert.equal(data.rhythm.totalEvents, 3);
		assert.equal(data.counts.activeDaysCount, 2);
	});
});

describe("inspectChatVisualFlags", () => {
	it("detects study_ui tool calls and extracts only validated learner timestamps", () => {
		const userAt = 1796545957954;
		const assistantAt = 1796545959954;
		const result = inspectChatVisualFlags([
			{ id: "u1", role: "user", timestamp: userAt, content: [{ type: "text", text: "hi" }] },
			{
				id: "a1",
				role: "assistant",
				timestamp: assistantAt,
				content: [
					{ type: "text", text: "ok" },
					{ type: "toolCall", name: "study_ui" },
				],
			},
		]);
		assert.equal(result.hasStudyUi, true);
		assert.equal(result.hasVisual, true);
		assert.deepEqual(result.messageTimestamps, [userAt]);
	});

	it("rejects pseudo-user markers and malformed message structures without double counting", () => {
		const realAt = 1796545957954;
		const result = inspectChatVisualFlags([
			{ id: "u1", role: "user", timestamp: realAt, content: "真实提问" },
			{ id: "u2", role: "user", timestamp: realAt, content: "同一条活动重复" },
			{ id: "u3", role: "user", timestamp: 1796545960000, content: [{ type: "text", text: "图文" }, { type: "image", data: "abc", mimeType: "image/png" }] },
			{ id: "u-marker", role: "user", timestamp: 1796545961000, content: "fake", customType: "practice-thinking", display: true },
			{ id: "u-empty", role: "user", timestamp: 1796545962000, content: "   " },
			{ id: "u-tool", role: "user", timestamp: 1796545963000, content: [{ type: "toolCall", name: "study_ui" }] },
			{ role: "user", timestamp: 1796545964000, content: "missing id" },
			{ id: "c1", role: "custom", customType: "practice-thinking", timestamp: 1796545965000, content: "thinking", display: true, details: {} },
			{ id: "t1", role: "toolResult", toolCallId: "call", toolName: "ask", timestamp: 1796545966000, content: [] },
			{ id: "a1", role: "assistant", timestamp: 1796545967000, content: [{ type: "text", text: "reply" }] },
		]);

		assert.deepEqual(result.messageTimestamps, [realAt, 1796545960000]);
		assert.equal(result.hasStudyUi, false);
		assert.equal(result.hasVisual, false);
	});
});
