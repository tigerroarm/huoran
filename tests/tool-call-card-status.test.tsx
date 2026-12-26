import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { ToolCallCard, rememberLearnerOutcome } from "../components/artifacts/tool-call-card.tsx";
import { LiveToolCard } from "../components/artifacts/live-tool-card.tsx";
import { ToolPartRenderer } from "../components/plugin-renderers.tsx";
import { createGuardedRememberLearner, rememberLearnerTool } from "../src/agent/tools/remember.ts";
import { createPlanMemoryTurnState, markPlanMemoryTurn, studyPlanTool } from "../src/agent/tools/study-plan.ts";
import { calculateTool } from "../src/agent/tools/calculate.ts";
import { projectView, type LhMessage, type LhViewPart } from "../src/core/index.ts";

type ToolResultLike = { content: unknown; details: unknown; isError?: boolean };

const entry = {
	id: "mem_status_fixture",
	kind: "goal" as const,
	title: "长期目标：高数期末 90 分",
	detail: "学生明确希望系统复习高数基础",
	confidence: 0.8,
	createdAt: "2026-12-27T00:00:00.000Z",
	updatedAt: "2026-12-27T00:00:00.000Z",
	source: "model" as const,
};

function assistantCall(messageId: string, callId: string, name: string, args: Record<string, unknown>): LhMessage {
	return {
		...fauxAssistantMessage([fauxToolCall(name, args as never, { id: callId })], { stopReason: "toolUse" }),
		id: messageId,
	} as LhMessage;
}

function resultMessage(callId: string, toolName: string, result: ToolResultLike): LhMessage {
	return {
		id: `result_${callId}`,
		role: "toolResult",
		toolCallId: callId,
		toolName,
		content: result.content,
		details: result.details,
		isError: result.isError === true,
		timestamp: 2,
	} as unknown as LhMessage;
}

function projectToolPart(
	messages: LhMessage[],
	callId: string,
	live?: Parameters<typeof projectView>[1],
): LhViewPart {
	const part = projectView(messages, live).flatMap((message) => message.parts).find((item) => item.toolCallId === callId);
	assert.ok(part, `missing projected part ${callId}`);
	return part;
}

function summaryText(html: string): string {
	const summary = html.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ?? "";
	return summary.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function projectedOutcome(
	callId: string,
	toolName: string,
	input: Record<string, unknown>,
	result: ToolResultLike,
) {
	return projectToolPart(
		[assistantCall(`assistant_${callId}`, callId, toolName, input), resultMessage(callId, toolName, result)],
		callId,
	);
}

describe("remember_learner 工具卡状态", () => {
	it("真实成功结果按结构化 saved:true 显示已保存，并保留可展开 trace", async () => {
		const tool = rememberLearnerTool(() => entry);
		const input = { kind: "goal" as const, scope: "durable" as const, title: "长期目标", detail: "系统复习高数" };
		const result = await tool.execute!("call-saved", input);
		assert.equal((result.details as { saved?: unknown }).saved, true);

		const part = projectedOutcome("call-saved", "remember_learner", input, result);
		assert.equal(part.state, "output-available");
		const html = renderToStaticMarkup(<ToolPartRenderer part={part} />);
		const summary = summaryText(html);
		assert.match(summary, /记入学习记忆/);
		assert.match(summary, /已保存/);
		assert.doesNotMatch(summary, /未保存|未知/);
		assert.match(html, /data-testid="tool-call-card"/);
		assert.match(html, /<details/);
		assert.match(html, /输入/);
		assert.match(html, /输出/);
		assert.match(html, /已记住：长期目标：高数期末 90 分/);
	});

	it("真实 ephemeral 拒绝显示仅本次（未保存），计划轮拒绝显示未保存", async () => {
		const ephemeralTool = rememberLearnerTool(() => entry);
		const ephemeralInput = {
			kind: "goal" as const,
			scope: "ephemeral" as const,
			title: "今天只有15分钟",
			detail: "下周三考高数",
		};
		const ephemeralResult = await ephemeralTool.execute!("call-ephemeral", ephemeralInput);
		assert.equal((ephemeralResult.details as { saved?: unknown }).saved, false);
		assert.equal((ephemeralResult.details as { reason?: unknown }).reason, "ephemeral_scope");

		const ephemeralPart = projectedOutcome("call-ephemeral", "remember_learner", ephemeralInput, ephemeralResult);
		const ephemeralHtml = renderToStaticMarkup(<ToolPartRenderer part={ephemeralPart} />);
		const ephemeralSummary = summaryText(ephemeralHtml);
		assert.match(ephemeralSummary, /记入学习记忆/);
		assert.match(ephemeralSummary, /仅本次/);
		assert.match(ephemeralSummary, /未保存/);
		assert.doesNotMatch(ephemeralSummary, /已保存/);
		assert.match(ephemeralHtml, /<details/);
		assert.match(ephemeralHtml, /输出/);
		assert.match(ephemeralHtml, /ephemeral_scope/);

		const state = createPlanMemoryTurnState();
		markPlanMemoryTurn(state);
		let storeCalls = 0;
		const planBlockedTool = rememberLearnerTool(createGuardedRememberLearner(() => {
			storeCalls++;
			return entry;
		}, state));
		const planInput = {
			kind: "goal" as const,
			scope: "durable" as const,
			title: "今天15分钟：高数冲刺",
			detail: "下周三考高数，课程未设置日期",
		};
		const planResult = await planBlockedTool.execute!("call-plan", planInput);
		assert.equal((planResult.details as { saved?: unknown }).saved, false);
		assert.equal((planResult.details as { reason?: unknown }).reason, "plan_turn_protected_memory");
		assert.equal(storeCalls, 0);

		const planPart = projectedOutcome("call-plan", "remember_learner", planInput, planResult);
		const planHtml = renderToStaticMarkup(<ToolPartRenderer part={planPart} />);
		const planSummary = summaryText(planHtml);
		assert.match(planSummary, /记入学习记忆/);
		assert.match(planSummary, /未保存/);
		assert.doesNotMatch(planSummary, /已保存|仅本次/);
		assert.match(planHtml, /plan_turn_protected_memory/);
	});

	it("真实校验错误显示失败并保留错误 trace", async () => {
		const tool = rememberLearnerTool(() => entry);
		const input = { kind: "goal", title: "省略 scope", detail: "旧默认写法" };
		const result = await tool.execute!("call-invalid", input as never);
		assert.equal(result.isError, true);

		const part = projectedOutcome("call-invalid", "remember_learner", input, result);
		assert.equal(part.state, "output-error");
		const html = renderToStaticMarkup(<ToolPartRenderer part={part} />);
		const summary = summaryText(html);
		assert.match(summary, /记入学习记忆/);
		assert.match(summary, /失败/);
		assert.doesNotMatch(summary, /已保存|未保存|未知/);
		assert.match(html, /错误/);
		assert.match(html, /text-error/);
		assert.match(html, /scope/);
	});

	it("兼容旧历史成功 {ok:true,id,message}，未知与矛盾结构不靠文本猜状态", async () => {
		const legacyInput = { kind: "preference", title: "喜欢先看例题", detail: "讲概念前先给例子" };
		const legacyOutput = { ok: true, id: "mem_legacy", message: "已记住：喜欢先看例题" };
		const legacyPart = projectedOutcome("call-legacy", "remember_learner", legacyInput, {
			content: [{ type: "text", text: JSON.stringify(legacyOutput) }],
			details: legacyOutput,
		});
		const legacyHtml = renderToStaticMarkup(<ToolCallCard part={legacyPart as never} />);
		const legacySummary = summaryText(legacyHtml);
		assert.match(legacySummary, /已保存/);
		assert.doesNotMatch(legacySummary, /未保存|未知/);

		// 文本里写着“未保存”，但结构化字段没有布尔判定：必须显示未知，不能靠正则猜。
		const misleadingOutput = { message: "未保存", ok: "true" };
		const misleadingPart = projectedOutcome("call-misleading", "remember_learner", legacyInput, {
			content: [{ type: "text", text: JSON.stringify(misleadingOutput) }],
			details: misleadingOutput,
		});
		const misleadingHtml = renderToStaticMarkup(<ToolCallCard part={misleadingPart as never} />);
		const misleadingSummary = summaryText(misleadingHtml);
		assert.match(misleadingSummary, /未知/);
		assert.doesNotMatch(misleadingSummary, /已保存|未保存/);
		assert.match(misleadingHtml, /输出/);
		assert.match(misleadingHtml, /未保存/);

		// 矛盾结构中的 saved:false / ok:false 优先于 saved:true，不能误报成功。
		const contradiction = projectedOutcome("call-contradiction", "remember_learner", legacyInput, {
			content: [{ type: "text", text: "{}" }],
			details: { ok: true, saved: false, message: "已保存：不应采信文本" },
		});
		const contradictionHtml = renderToStaticMarkup(<ToolCallCard part={contradiction as never} />);
		const contradictionSummary = summaryText(contradictionHtml);
		assert.match(contradictionSummary, /未保存/);
		assert.doesNotMatch(contradictionSummary, /已保存/);
		assert.equal(rememberLearnerOutcome({ state: "output-available", output: "已记住：旧文本" }).status, "unknown");
	});
});

describe("remember_learner 流式与通用工具标题", () => {
	it("真实流式 part 显示进行中，未结算 part 不误报成功", () => {
		const input = { kind: "goal", scope: "durable", title: "长期目标", detail: "系统复习高数" };
		const assistant = assistantCall("assistant_stream", "call-stream", "remember_learner", input);
		const streamingPart = projectToolPart([assistant], "call-stream", {
			executions: new Map(),
			inFlight: true,
			streamingIds: new Set(["assistant_stream"]),
		});
		assert.equal(streamingPart.state, "input-streaming");
		const streamingHtml = renderToStaticMarkup(<ToolPartRenderer part={streamingPart} />);
		assert.match(streamingHtml, /data-testid="live-tool-card"/);
		assert.match(streamingHtml, /正在记下学习记忆…/);
		assert.match(streamingHtml, /进行中/);
		assert.doesNotMatch(streamingHtml, /已保存|未保存/);

		// 只有调用、没有 toolResult 的最终悬挂 part 走通用卡，也显示进行中。
		const danglingPart = projectToolPart([assistant], "call-stream");
		assert.equal(danglingPart.state, "input-available");
		const danglingHtml = renderToStaticMarkup(<ToolPartRenderer part={danglingPart} />);
		const danglingSummary = summaryText(danglingHtml);
		assert.match(danglingSummary, /记入学习记忆/);
		assert.match(danglingSummary, /进行中/);
		assert.doesNotMatch(danglingSummary, /已保存|未保存/);
	});

	it("study_plan 覆盖流式新态、专用结果与失败回退，calculate 仍走通用卡路由", async () => {
		const planInput = { minutes: 15 };
		const planTool = studyPlanTool(() => ({
			status: "ok",
			readOnly: true,
			date: "2026-12-27",
			dateSource: "student",
			minutes: 15,
			courses: [],
			tasks: [],
			links: [],
			note: "今天先做极限基础题。",
		}));
		const planResult = await planTool.execute!("call-plan-ui", planInput);
		const planPart = projectedOutcome("call-plan-ui", "study_plan", planInput, planResult);
		const planHtml = renderToStaticMarkup(<ToolPartRenderer part={planPart} />);
		const planSummary = summaryText(planHtml);
		assert.match(planSummary, /查看学习计划/);
		assert.doesNotMatch(planSummary, /study_plan/);
		assert.match(planHtml, /data-testid="tool-call-card"/);
		assert.match(planHtml, /data-tool="study_plan"/);
		assert.match(planHtml, /<details/);
		assert.match(planHtml, /输入/);
		assert.match(planHtml, /输出/);
		assert.match(planHtml, /今天先做极限基础题/);

		// 真实带任务/考试建议的计划走专用结果卡：稳定入口 + 折叠 trace。
		const linkedPlanTool = studyPlanTool(() => ({
			status: "ok",
			readOnly: true,
			date: "2026-12-27",
			dateSource: "student",
			minutes: 15,
			courses: [],
			tasks: [{
				course: "高数",
				title: "极限基础题",
				reason: "先复习到期题目",
				minutes: 15,
				stage: "巩固",
				link: "/review?question=q1&minutes=15",
			}],
			links: [],
			examSuggestion: { date: "2026-12-30", link: "/courses?id=c1&examDate=2026-12-30" },
			note: "今天先做极限基础题。",
		}));
		const linkedPlanResult = await linkedPlanTool.execute!("call-plan-linked", planInput);
		const linkedPlanPart = projectedOutcome("call-plan-linked", "study_plan", planInput, linkedPlanResult);
		const linkedPlanHtml = renderToStaticMarkup(<ToolPartRenderer part={linkedPlanPart} />);
		assert.match(linkedPlanHtml, /data-testid="study-plan-result"/);
		assert.match(linkedPlanHtml, /data-testid="study-plan-task-link"/);
		assert.match(linkedPlanHtml, /极限基础题/);
		assert.match(linkedPlanHtml, /15 分钟/);
		assert.match(linkedPlanHtml, /data-testid="study-plan-exam-link"/);
		assert.match(linkedPlanHtml, /data-testid="tool-call-card"/);
		assert.match(linkedPlanHtml, /<details/);
		assert.match(linkedPlanHtml, /今天先做极限基础题/);

		// 真实参数校验失败不生成专用计划入口，回退通用错误 trace。
		const invalidPlanInput = { minutes: 0 };
		const failedPlanResult = await planTool.execute!("call-plan-error", invalidPlanInput);
		assert.equal(failedPlanResult.isError, true);
		const failedPlanPart = projectedOutcome("call-plan-error", "study_plan", invalidPlanInput, failedPlanResult);
		assert.equal(failedPlanPart.state, "output-error");
		const failedPlanHtml = renderToStaticMarkup(<ToolPartRenderer part={failedPlanPart} />);
		assert.doesNotMatch(failedPlanHtml, /study-plan-result|study-plan-task-link|study-plan-exam-link/);
		assert.match(failedPlanHtml, /data-testid="tool-call-card"/);
		assert.match(failedPlanHtml, /data-tool="study_plan"/);
		assert.match(failedPlanHtml, /查看学习计划/);
		assert.match(failedPlanHtml, /错误/);
		assert.match(failedPlanHtml, /minutes 必须/);

		const calcInput = { expression: "1 + 2" };
		const calcResult = await calculateTool.execute!("call-calc-ui", calcInput);
		assert.deepEqual(calcResult.details, { expression: "1 + 2" });
		const calcPart = projectedOutcome("call-calc-ui", "calculate", calcInput, calcResult);
		const calcHtml = renderToStaticMarkup(<ToolPartRenderer part={calcPart} />);
		const calcSummary = summaryText(calcHtml);
		assert.match(calcSummary, /计算验算/);
		assert.doesNotMatch(calcSummary, /calculate/);
		assert.match(calcHtml, /data-testid="tool-call-card"/);
		assert.match(calcHtml, /data-tool="calculate"/);
		assert.match(calcHtml, /<details/);
		assert.match(calcHtml, /输入/);
		assert.match(calcHtml, /输出/);
		assert.match(calcHtml, /1 \+ 2/);

		const streamAssistant = assistantCall("assistant_plan_stream", "call-plan-stream", "study_plan", planInput);
		const planStreamPart = projectToolPart([streamAssistant], "call-plan-stream", {
			executions: new Map(),
			inFlight: true,
			streamingIds: new Set(["assistant_plan_stream"]),
		});
		const planStreamHtml = renderToStaticMarkup(<ToolPartRenderer part={planStreamPart} />);
		assert.match(planStreamHtml, /data-testid="live-tool-card"/);
		assert.match(planStreamHtml, /正在查看学习计划…/);
		assert.match(planStreamHtml, /data-testid="braille-spinner"/);
		assert.match(planStreamHtml, /role="status"/);
		assert.match(planStreamHtml, /aria-label="正在查看学习计划… · 实时"/);
		assert.match(planStreamHtml, /<details/);
		assert.match(planStreamHtml, /输入（生成中）/);
		assert.match(planStreamHtml, /minutes/);
		assert.doesNotMatch(planStreamHtml, /运行中/);

		const calcStreamHtml = renderToStaticMarkup(
			<LiveToolCard part={{ type: "tool-calculate", state: "input-streaming", toolCallId: "c", input: calcInput } as never} />,
		);
		assert.match(calcStreamHtml, /data-testid="live-tool-card"/);
		assert.match(calcStreamHtml, /data-tool="calculate"/);
		assert.match(calcStreamHtml, /data-testid="braille-spinner"/);
		assert.match(calcStreamHtml, /正在计算验算…/);
		const planLiveHtml = renderToStaticMarkup(
			<LiveToolCard part={{ type: "tool-study_plan", state: "input-streaming", toolCallId: "c", input: planInput } as never} />,
		);
		assert.match(planLiveHtml, /正在查看学习计划…/);
	});
});
