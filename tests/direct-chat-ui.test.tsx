import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { renderToString } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Chat } from "../components/chat.tsx";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { planBlocksFor } from "../src/core/plan-blocks.ts";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import type { PlanTree } from "../src/core/contracts.ts";
import { DEFAULT_THEME } from "../src/core/themes.ts";

// 服务端入口与配置文件在导入时读取数据目录，先把临时目录固定下来。
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-direct-chat-ui-"));
process.env.LH_DATA_DIR = TMP_DATA;
process.env.LH_AUTH_FILE = path.join(TMP_DATA, "auth.json");
process.env.LH_IGNORE_ENV_KEYS = "1";
delete process.env.LH_PUBLIC_DEMO;
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

const { createChat } = await import("../src/server/index.ts");
const { default: ChatPage } = await import("../app/chat/[id]/page.tsx");

after(() => fs.rmSync(TMP_DATA, { recursive: true, force: true }));

function renderChat(props: React.ComponentProps<typeof Chat>) {
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	return renderToString(
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value={`/chat/${props.chatId}`}>
				<ServerEventsProvider>
					<PluginsProvider>
						<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
							<SidebarProvider>
								<ActivityProvider>
									<InteractionLayersProvider>
										<SettingsDialogProvider>
											<Chat {...props} />
										</SettingsDialogProvider>
									</InteractionLayersProvider>
								</ActivityProvider>
							</SidebarProvider>
						</AppearanceProvider>
					</PluginsProvider>
				</ServerEventsProvider>
			</PathnameContext.Provider>
		</AppRouterContext.Provider>,
	);
}

function planMessages(): LhMessage[] {
	const tree: PlanTree = {
		nodes: [{ id: "a", title: "Alpha" }],
		edges: [],
		version: 1,
	};
	const turn: LhMessage[] = [
		{
			...fauxAssistantMessage("这是一份系统课计划。", { stopReason: "toolUse" }),
			id: "m_plan",
			content: [
				{ type: "text", text: "这是一份系统课计划。" },
				fauxToolCall("plan_init", { tree } as never, { id: "call_plan" }),
			],
		} as LhMessage,
		{
			id: "r_plan",
			role: "toolResult",
			toolCallId: "call_plan",
			toolName: "plan_init",
			content: [{ type: "text", text: "ok" }],
			details: { ok: true, tree } as never,
			isError: false,
			timestamp: 2,
		} as LhMessage,
	];
	return [...turn, ...planBlocksFor([], turn, tree, turn)];
}

test("会话详情把记录上的 direct 标记传入 Chat，普通课与刷题不误传", async () => {
	const direct = createChat("为什么 JavaScript 有闭包？", undefined, true);
	const course = createChat("系统课");
	const practice = createChat("专项练习", "practice");

	const renderPage = async (id: string) =>
		(await ChatPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) })) as React.ReactElement<{ direct?: boolean; kind?: string }>;

	const directPage = await renderPage(direct.id);
	assert.equal(directPage.props.direct, true);
	assert.equal(directPage.props.kind, "teach");

	const coursePage = await renderPage(course.id);
	assert.equal(coursePage.props.direct, false);

	const practicePage = await renderPage(practice.id);
	assert.equal(practicePage.props.direct, false);
	assert.equal(practicePage.props.kind, "practice");
});

test("直接问答空态使用问答状态与直接答疑文案，不出现探查或计划入口", () => {
	const html = renderChat({ chatId: "direct_empty", title: "什么是闭包", initialMessages: [], direct: true });

	assert.match(html, /data-testid="phase-chip"[^>]*data-phase="direct"/);
	assert.match(html, />问答<\/span>/);
	assert.equal((html.match(/data-testid="phase-chip"/g) ?? []).length, 1, "顶部只保留一个状态标记");
	assert.ok(!html.includes("探查"), "直接问答不显示探查阶段");
	assert.ok(!html.includes("计划"), "直接问答空态不出现计划入口");
	assert.ok(!html.includes("摸清"), "空态不承诺诊断流程");
	assert.ok(html.includes("直接写下你的问题，我会结合资料讲清楚。"));
	assert.ok(!html.includes('data-testid="plan-chip"'));
	assert.ok(!html.includes("打开完整计划"));
	assert.ok(html.includes('data-testid="composer"'), "输入区保留");
	assert.ok(html.includes('data-testid="stats-model"'), "模型控制保留");
});

test("直接问答续问保留消息与工具区，同时压掉阶段分隔与计划按钮", () => {
	const messages = [
		...planMessages(),
		newUserMessage("为什么 JavaScript 有闭包？"),
		{ ...fauxAssistantMessage("因为函数保留了创建时的词法环境。"), id: "m_answer" } as LhMessage,
	];
	const html = renderChat({ chatId: "direct_followup", title: "为什么有闭包", initialMessages: messages, direct: true });

	assert.match(html, /data-testid="phase-chip"[^>]*data-phase="direct"/);
	assert.equal((html.match(/>问答<\/span>/g) ?? []).length, 1);
	assert.ok(!html.includes("探查"));
	assert.ok(!html.includes('data-testid="plan-chip"'));
	assert.ok(!html.includes('data-testid="plan-block-full"'));
	assert.ok(!html.includes('data-testid="phase-divider-'));
	assert.ok(html.includes("为什么 JavaScript 有闭包？"), "用户消息保留");
	assert.ok(html.includes("因为函数保留了创建时的词法环境。"), "回答消息保留");
	assert.ok(html.includes('data-testid="composer"'));
	assert.ok(html.includes('data-testid="stats-model"'));
});

test("普通课保留阶段推进与计划入口，刷题保留练习标记", () => {
	const planHtml = renderChat({ chatId: "course_plan", title: "系统课", initialMessages: planMessages() });
	assert.match(planHtml, /data-testid="phase-chip"[^>]*data-phase="probe"/);
	assert.ok(planHtml.includes("探查"));
	assert.ok(planHtml.includes('data-testid="plan-chip"'));
	assert.ok(planHtml.includes('data-testid="plan-block-full"'));

	const practiceHtml = renderChat({ chatId: "practice_one", title: "刷题", initialMessages: [], kind: "practice", direct: true });
	assert.match(practiceHtml, /data-testid="phase-chip"[^>]*data-phase="practice"/);
	assert.ok(practiceHtml.includes("练习"));
	assert.ok(!practiceHtml.includes("data-phase=\"direct\""));
	assert.ok(!practiceHtml.includes('data-testid="plan-chip"'));
});
