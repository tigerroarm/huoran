import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WeeklyMasteryReport } from "../src/core/index.ts";
import { createLearningClient, LearningClient, LearningClientError } from "../src/sdk/learning.ts";

interface FetchCall {
	url: string;
	init?: RequestInit;
}

function requestUrl(input: RequestInfo | URL): string {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.toString();
	return input.url;
}

function makeJsonFetch(payload: unknown, status = 200): { calls: FetchCall[]; fetchImpl: typeof fetch } {
	const calls: FetchCall[] = [];
	const fetchImpl: typeof fetch = async (input, init) => {
		calls.push({ url: requestUrl(input), init });
		return new Response(JSON.stringify(payload), {
			status,
			headers: { "content-type": "application/json" },
		});
	};
	return { calls, fetchImpl };
}

const report: WeeklyMasteryReport = {
	date: "2027-01-04",
	from: "2026-12-29",
	total: 1,
	nextOffset: null,
	items: [{
		topicId: "t1",
		topicTitle: "极限",
		courseId: "c/1",
		courseTitle: "高数",
		archived: false,
		stage: "mastered",
		activeErrors: 0,
		firstMasteredAt: 1793330000000,
		independentAt: 1792400000000,
		variantAt: 1792720000000,
		dueAt: 1793600000000,
	}],
};

describe("LearningClient 周掌握明细", () => {
	it("查询方法与参数编码保持一致，GET 不缓存且透传 signal", async () => {
		const { calls, fetchImpl } = makeJsonFetch(report);
		const client = createLearningClient({ fetch: fetchImpl });
		const controller = new AbortController();
		const result = await client.getWeeklyMastery({
			timeZone: " Asia/Shanghai ",
			courseId: " c/1 ",
			offset: 10,
			limit: 5,
			signal: controller.signal,
		});
		assert.deepEqual(result, report);
		assert.equal(
			calls[0]?.url,
			"/api/huoran/learning/mastery?timeZone=Asia%2FShanghai&courseId=c%2F1&offset=10&limit=5",
		);
		assert.equal(calls[0]?.init?.method, "GET");
		assert.equal(calls[0]?.init?.cache, "no-store");
		assert.equal(calls[0]?.init?.signal, controller.signal);
		assert.equal(calls[0]?.init?.credentials, undefined);

		const minimal = { ...report, items: [{ ...report.items[0]!, independentAt: undefined, variantAt: undefined, dueAt: undefined }] };
		const bare = makeJsonFetch({ ...minimal, items: [{
			topicId: "t1", topicTitle: "极限", courseId: "c1", courseTitle: "高数",
			archived: true, stage: "guided", activeErrors: 2, firstMasteredAt: 1,
		}] });
		const bareClient = new LearningClient({ fetch: bare.fetchImpl });
		assert.deepEqual(await bareClient.getWeeklyMastery(), {
			date: "2027-01-04", from: "2026-12-29", total: 1, nextOffset: null,
			items: [{
				topicId: "t1", topicTitle: "极限", courseId: "c1", courseTitle: "高数",
				archived: true, stage: "guided", activeErrors: 2, firstMasteredAt: 1,
			}],
		});
		assert.equal(bare.calls[0]?.url, "/api/huoran/learning/mastery");
	});

	it("拒绝非法分页参数与泄漏敏感字段或结构不符的响应", async () => {
		const { calls, fetchImpl } = makeJsonFetch(report);
		const client = createLearningClient({ fetch: fetchImpl });
		for (const query of [{ offset: -1 }, { offset: 1.5 }, { offset: Number.NaN }, { limit: 0 }, { limit: 51 }, { limit: 1.5 }]) {
			await assert.rejects(client.getWeeklyMastery(query), { status: 400 });
		}
		assert.equal(calls.length, 0);

		for (const payload of [
			{ ...report, from: undefined },
			{ ...report, total: -1 },
			{ ...report, total: 1.5 },
			{ ...report, nextOffset: -1 },
			{ ...report, items: "bad" },
			{ ...report, extra: true },
			{ ...report, items: [{ ...report.items[0]!, stage: "unknown" }] },
			{ ...report, items: [{ ...report.items[0]!, independentAt: "yesterday" }] },
			{ ...report, items: [{ ...report.items[0]!, prompt: "秘密题干" }] },
			{ ...report, items: [{ ...report.items[0]!, firstMasteredAt: undefined }] },
		]) {
			const bad = createLearningClient({ fetch: makeJsonFetch(payload).fetchImpl });
			await assert.rejects(
				bad.getWeeklyMastery({ timeZone: "UTC" }),
				(error: unknown) => error instanceof LearningClientError && error.status === 502,
			);
		}

		const denied = createLearningClient({ fetch: makeJsonFetch({ error: "找不到这门课程。" }, 404).fetchImpl });
		await assert.rejects(
			denied.getWeeklyMastery({ courseId: "missing" }),
			(error: unknown) => error instanceof LearningClientError && error.status === 404 && error.message === "找不到这门课程。",
		);
	});
});
