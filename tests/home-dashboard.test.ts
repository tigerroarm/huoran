import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildHomeDashboard, inspectChatVisualFlags, toUtcDayKey } from "../src/core/home-dashboard.ts";
import { emptyLearnerMemory } from "../src/core/learner-memory.ts";

describe("buildHomeDashboard", () => {
	it("returns honest zeroed state when no records exist", () => {
		const now = new Date("2026-12-23T12:00:00.000Z");
		const data = buildHomeDashboard({
			chats: [],
			memory: emptyLearnerMemory(now.toISOString()),
			handbooks: [],
			now,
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

	it("prioritizes stuck points by confidence and recency, excluding non-stuck kinds", () => {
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

		const data = buildHomeDashboard({ chats: [], memory, handbooks: [], now });
		assert.equal(data.counts.stuckCount, 4);
		assert.equal(data.counts.strengthCount, 1);
		assert.deepEqual(
			data.stuckPoints.map((s) => s.id),
			["m3", "m4", "m2"],
		);
	});

	it("labels historical activity honestly as 最近活跃 7 日 when last 7 calendar days are empty", () => {
		const now = new Date("2026-12-23T12:00:00.000Z");
		const dec06 = Date.parse("2026-12-06T08:30:00.000Z");
		const dec04 = Date.parse("2026-12-04T08:30:00.000Z");
		const data = buildHomeDashboard({
			chats: [
				{
					id: "c1",
					title: "导数画布",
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
		});

		assert.equal(data.rhythm.isRecentWindow, false);
		assert.equal(data.rhythm.windowLabel, "最近活跃 7 日");
		assert.equal(data.rhythm.days[6]?.dateKey, "2026-12-06");
		assert.equal(data.rhythm.days[6]?.count, 3);
		assert.equal(data.rhythm.days[5]?.count, 1);
		assert.equal(data.rhythm.days[4]?.count, 1);
		assert.equal(data.counts.activeDaysCount, 3);
		assert.equal(data.counts.graphNodeCount, 12);
		assert.equal(data.recentCanvases[0]?.hasStudyUi, true);
		assert.equal(data.recentCanvases[1]?.kind, "practice");
	});

	it("uses 近 7 日活跃 when events exist inside the current 7-day window", () => {
		const now = new Date("2026-12-23T12:00:00.000Z");
		const data = buildHomeDashboard({
			chats: [
				{
					id: "c-now",
					title: "今天的问题",
					createdAt: "2026-12-23T08:00:00.000Z",
					updatedAt: "2026-12-23T09:00:00.000Z",
					messageCount: 2,
					turnTimestamps: ["2026-12-22T10:00:00.000Z", "2026-12-23T09:00:00.000Z"],
				},
			],
			memory: emptyLearnerMemory(now.toISOString()),
			handbooks: [],
			now,
		});

		assert.equal(data.rhythm.isRecentWindow, true);
		assert.equal(data.rhythm.windowLabel, "近 7 日活跃");
		assert.equal(data.rhythm.totalEvents, 2);
		assert.equal(data.rhythm.days[5]?.dateKey, toUtcDayKey(Date.parse("2026-12-22T00:00:00.000Z")));
		assert.equal(data.rhythm.days[5]?.count, 1);
		assert.equal(data.rhythm.days[6]?.count, 1);
	});
});

describe("inspectChatVisualFlags", () => {
	it("detects study_ui tool calls and extracts timestamps", () => {
		const result = inspectChatVisualFlags([
			{ role: "user", timestamp: 1796545957954, content: [{ type: "text", text: "hi" }] },
			{
				role: "assistant",
				timestamp: 1796545959954,
				content: [
					{ type: "text", text: "ok" },
					{ type: "toolCall", name: "study_ui" },
				],
			},
		]);
		assert.equal(result.hasStudyUi, true);
		assert.equal(result.hasVisual, true);
		assert.deepEqual(result.messageTimestamps, [1796545957954, 1796545959954]);
	});
});
