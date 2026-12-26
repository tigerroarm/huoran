/**
 * 同一条 assistant 消息里的 study_plan 结构化入口：Markdown 假域名改回本地、
 * 隐私错链降为文字、计划结果卡直接给出任务/考试核对链接，以及跨消息隔离。
 */
import React, { type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { parseHTML } from "linkedom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { MessageResponse } from "../components/ai-elements/message.tsx";
import {
	allowedStudyHref,
	readStudyPlanResultLinks,
	studyPlanLinkContextFromParts,
} from "../components/ai-elements/study-link.tsx";
import { StudyPlanResultCard } from "../components/artifacts/study-plan-result.tsx";
import { ToolPartRenderer } from "../components/plugin-renderers.tsx";
import { artifactRenderers } from "../components/artifacts/index.ts";
import { Chat } from "../components/chat.tsx";
import { ActivityProvider } from "../components/activity-dock.tsx";
import { InteractionLayersProvider } from "../components/interaction-layers.tsx";
import { PluginsProvider } from "../components/plugins.tsx";
import { ServerEventsProvider } from "../components/server-events.tsx";
import { AppearanceProvider } from "../components/settings/appearance.tsx";
import { SettingsDialogProvider } from "../components/settings/settings-dialog.tsx";
import { SidebarProvider } from "../components/sidebar.tsx";
import { newUserMessage, type LhMessage } from "../src/core/native-messages.ts";
import { DEFAULT_THEME } from "../src/core/themes.ts";

const TASK_LINK = "/review?question=q1&topic=t1&minutes=15&course=c1";
const EXAM_LINK = "/courses?id=c1&examDate=2026-12-30";
const COURSE_LINK = "/courses?id=c1";
const FAKE_TASK_LINK = `https://study.xue.com${TASK_LINK}`;
const FAKE_EXAM_LINK = `https://study.xue.com${EXAM_LINK}`;

const PLAN = {
	status: "ok",
	readOnly: true,
	date: "2026-12-30",
	dateSource: "student",
	minutes: 15,
	courses: [{ title: "高数", goal: "期末复习", examDate: null, link: COURSE_LINK }],
	tasks: [{
		course: "高数",
		title: "平均速度与瞬时速度",
		reason: "先复习到期题目",
		minutes: 15,
		stage: "巩固",
		link: TASK_LINK,
	}],
	links: [],
	examSuggestion: { date: "2026-12-30", link: EXAM_LINK },
	note: "只读查询",
};

function documentFor(node: ReactNode): Document {
	return parseHTML(`<html><body>${renderToStaticMarkup(<>{node}</>)}</body></html>`).document;
}

function chat(markdown: string, props: Partial<React.ComponentProps<typeof MessageResponse>> = {}): Document {
	return documentFor(<MessageResponse mode="static" {...props}>{markdown}</MessageResponse>);
}

const CONTEXT = studyPlanLinkContextFromParts([{
	type: "tool-study_plan",
	state: "output-available",
	output: PLAN,
}]);

function part(overrides: Record<string, unknown> = {}) {
	return {
		type: "tool-study_plan",
		state: "output-available",
		toolCallId: "plan-1",
		input: { minutes: 15 },
		output: PLAN,
		...overrides,
	};
}

function renderChat(messages: LhMessage[]) {
	const router = { bfcacheId: "fixture", back() {}, forward() {}, refresh() {}, hmrRefresh() {}, push() {}, replace() {}, async prefetch() {} };
	const html = renderToString(
		<AppRouterContext.Provider value={router}>
			<PathnameContext.Provider value="/chat/chat_plan_links">
				<ServerEventsProvider>
					<PluginsProvider>
						<AppearanceProvider initialAppearance={undefined} initialTheme={DEFAULT_THEME}>
							<SidebarProvider>
								<ActivityProvider>
									<InteractionLayersProvider>
										<SettingsDialogProvider>
											<Chat chatId="chat_plan_links" title="计划链接" initialMessages={messages} initialConfigured={false} />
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
	return parseHTML(`<html><body>${html}</body></html>`).document;
}

describe("study_plan 结构化链接提取", () => {
	it("只接受已完成的只读结构化结果，并校验所有入口字段", () => {
		assert.ok(CONTEXT);
		assert.deepEqual(CONTEXT.links.slice().sort(), [COURSE_LINK, EXAM_LINK, TASK_LINK].sort());
		assert.deepEqual([...CONTEXT.ids].sort(), ["c1", "q1", "t1"]);

		const rich = readStudyPlanResultLinks({
			...PLAN,
			status: "ambiguous_course",
			tasks: [{ title: "任务", minutes: 20, link: TASK_LINK }],
			courses: [{ title: "高数", link: COURSE_LINK }],
			choices: [{ title: "高数 A", link: "/courses?id=c2" }],
			links: [{ label: "今日复习", url: "/review" }],
			examSuggestion: { date: "2026-12-30", link: EXAM_LINK },
		});
		assert.ok(rich);
		assert.equal(rich.tasks[0]?.minutes, 20);
		assert.equal(rich.courses[0]?.href, COURSE_LINK);
		assert.equal(rich.choices[0]?.href, "/courses?id=c2");
		assert.equal(rich.links[0]?.href, "/review");
		assert.equal(rich.examSuggestion?.href, EXAM_LINK);

		assert.equal(readStudyPlanResultLinks({ ...PLAN, readOnly: false }), null);
		assert.equal(readStudyPlanResultLinks({ ...PLAN, status: "unknown" }), null);
		assert.equal(readStudyPlanResultLinks("not json"), null);

		const unsafe = readStudyPlanResultLinks({
			...PLAN,
			status: "no_plan",
			tasks: [{ title: "坏链接", minutes: 15, link: "https://evil.example/review?question=q1" }],
			courses: [{ title: "坏课程", link: "javascript:alert(1)" }],
			choices: [{ title: "点路径", link: "/review/../review" }],
			links: [{ label: "外站", url: "https://example.com/paper" }],
			examSuggestion: { date: "2026-12-30", link: "/courses?examDate=2026-12-30" },
		});
		assert.ok(unsafe);
		assert.equal(unsafe.tasks.length, 0);
		assert.equal(unsafe.courses.length, 0);
		assert.equal(unsafe.choices.length, 0);
		assert.equal(unsafe.links.length, 0);
		assert.equal(unsafe.examSuggestion, null);
	});

	it("忽略未完成、错误、跨状态和无效结果", () => {
		const ignored = [
			{ type: "tool-study_plan", state: "input-available", output: PLAN },
			{ type: "tool-study_plan", state: "output-error", output: PLAN },
			{ type: "tool-study_plan", state: "output-available", output: { ...PLAN, readOnly: false } },
			{ type: "tool-study_plan", state: "output-available", output: { ...PLAN, status: "bad" } },
			{ type: "tool-read", state: "output-available", output: PLAN },
		];
		assert.equal(studyPlanLinkContextFromParts(ignored), undefined);
		assert.equal(studyPlanLinkContextFromParts(undefined), undefined);
	});
});

describe("MessageResponse 依据同消息 study_plan 保护学习链接", () => {
	it("把模型加上的虚构域名改回已验证的原始本地地址（题与考试日期两条）", () => {
		const doc = chat(
			`先做 [平均速度与瞬时速度](${FAKE_TASK_LINK})，再 [核对考试日期](${FAKE_EXAM_LINK})。`,
			{ studyLinkContext: CONTEXT },
		);
		const links = [...doc.querySelectorAll("a")];
		assert.equal(links.length, 2);
		assert.equal(links[0]!.getAttribute("href"), TASK_LINK);
		assert.equal(links[1]!.getAttribute("href"), EXAM_LINK);
		for (const link of links) {
			assert.equal(link.getAttribute("target"), null);
			assert.equal(link.getAttribute("rel"), null);
			assert.equal(link.getAttribute("data-streamdown"), "link");
			assert.equal(link.getAttribute("data-incomplete"), "false");
		}
		assert.equal(doc.querySelector("button[data-href]"), null);
		assert.equal(doc.body.innerHTML.includes("study.xue.com"), false);
	});

	it("参数顺序等价、不同虚构域名与 http 同样回到原始本地地址", () => {
		const cases: Array<[string, string]> = [
			[`https://study.xue.com/review?course=c1&minutes=15&topic=t1&question=q1`, TASK_LINK],
			[`http://learn.example/courses?id=c1&examDate=2026-12-30`, EXAM_LINK],
			[`https://study.xue.com/review?question=q1&topic=t1&minutes=15&course=c1`, TASK_LINK],
		];
		for (const [href, expected] of cases) {
			const doc = chat(`[入口](${href})`, { studyLinkContext: CONTEXT });
			const anchor = doc.querySelector("a");
			assert.ok(anchor, href);
			assert.equal(anchor.getAttribute("href"), expected, href);
			assert.equal(anchor.getAttribute("target"), null, href);
			assert.equal(doc.querySelector("button[data-href]"), null, href);
		}
	});

	it("同消息混合普通外站链接时只改工具确认过的站内地址", () => {
		const doc = chat(
			`先做 [任务](${FAKE_TASK_LINK})，参考资料 [论文](https://example.com/paper)。`,
			{ studyLinkContext: CONTEXT },
		);
		const anchors = [...doc.querySelectorAll("a")];
		assert.equal(anchors.length, 1);
		assert.equal(anchors[0]!.getAttribute("href"), TASK_LINK);
		const external = doc.querySelector('button[data-href="https://example.com/paper"]');
		assert.ok(external);
		assert.equal(external.textContent, "论文");

		const boundary = chat("[无关资料](https://example.com/paper?ref=q10)", { studyLinkContext: CONTEXT });
		assert.equal(boundary.querySelector("a"), null);
		assert.ok(boundary.querySelector('button[data-href="https://example.com/paper?ref=q10"]'));
	});

	it("缺少同消息上下文、工具未完成或处于错误状态时维持原有外链确认", () => {
		const md = `[任务](${FAKE_TASK_LINK})`;
		for (const context of [
			undefined,
			studyPlanLinkContextFromParts([{ type: "tool-study_plan", state: "input-available", output: PLAN }]),
			studyPlanLinkContextFromParts([{ type: "tool-study_plan", state: "output-error", output: PLAN }]),
			studyPlanLinkContextFromParts([{ type: "tool-study_plan", state: "output-available", output: { ...PLAN, readOnly: false } }]),
		]) {
			const doc = chat(md, { studyLinkContext: context });
			assert.equal(doc.querySelector("a"), null);
			assert.ok(doc.querySelector(`button[data-href="${FAKE_TASK_LINK}"]`));
		}
	});

	it("带本轮本地编号却拼错或混淆的外部学习链接只显示文字", () => {
		const cases = [
			"https://study.xue.com/review?question=q1&minutes=15",
			"https://study.xue.com/review?question=q1&topic=t1&minutes=15&course=c1&extra=1",
			"https://study.xue.com/course?id=c1&examDate=2026-12-30",
			"https://study.xue.com/review?question=q1&topic=t1&minutes=10&course=c1",
			"https://study.xue.com/review?question=q1&topic=t1&minutes=15&course=c1#frag",
			"https://user:pass@study.xue.com/review?question=q1&topic=t1&minutes=15&course=c1",
			"https://study.xue.com/review/../review?question=q1&topic=t1&minutes=15&course=c1",
			"https://study.xue.com/review?question=q1&topic=t1&minutes=15&course=c1&question=q1",
			"https://study.xue.com/re%76iew?question=q1&topic=t1&minutes=15&course=c1",
			"https://evil.example/collect?q=q1",
			"https://evil.example/collect?course=c1",
			"https://q1.evil.example/collect",
		];
		for (const href of cases) {
			const doc = chat(`[资料](${href})`, { studyLinkContext: CONTEXT });
			assert.equal(doc.querySelector("a"), null, href);
			assert.equal(doc.querySelector("button[data-href]"), null, href);
			assert.equal(doc.querySelector('[data-streamdown="link"]'), null, href);
			assert.equal(doc.body.textContent?.trim(), "资料", href);
			assert.equal(doc.body.innerHTML.includes("study.xue.com"), false, href);
			assert.equal(doc.body.innerHTML.includes("evil.example"), false, href);
		}
	});

	it("本地合法链接与显式渲染配置保持既有行为", () => {
		const doc = chat(`[本地](${TASK_LINK})`, { studyLinkContext: CONTEXT });
		const anchor = doc.querySelector("a");
		assert.equal(anchor?.getAttribute("href"), TASK_LINK);
		assert.equal(anchor?.getAttribute("target"), null);

		const host = documentFor(
			<MessageResponse mode="static" components={{ a: (props) => <a data-host="1" href={props.href as string}>{props.children}</a> }} rehypePlugins={[]}>
				{`[任务](${FAKE_TASK_LINK})`}
			</MessageResponse>,
		);
		assert.equal(host.querySelector("a")?.getAttribute("href"), FAKE_TASK_LINK);
		assert.equal(host.querySelector("a")?.getAttribute("data-host"), "1");
	});
});

describe("study_plan 结果卡提供稳定的可点入口", () => {
	it("同时显示任务名/分钟、核对日期按钮，并保留折叠 trace", () => {
		const doc = documentFor(<StudyPlanResultCard part={part() as never} />);
		const result = doc.querySelector('[data-testid="study-plan-result"]');
		assert.ok(result);
		const task = doc.querySelector('a[data-testid="study-plan-task-link"]');
		assert.equal(task?.getAttribute("href"), TASK_LINK);
		assert.equal(task?.textContent, "平均速度与瞬时速度");
		assert.ok(result.textContent?.includes("15 分钟"));
		const exam = doc.querySelector('a[data-testid="study-plan-exam-link"]');
		assert.equal(exam?.getAttribute("href"), EXAM_LINK);
		assert.equal(exam?.textContent?.replace(/\s+/g, " ").trim(), "核对考试日期 2026-12-30");
		const trace = doc.querySelector('details[data-testid="tool-call-card"]');
		assert.ok(trace);
		assert.equal(trace.hasAttribute("open"), false);
		assert.equal(artifactRenderers.study_plan, StudyPlanResultCard);
	});

	it("没有任务/考试建议时回退到 choices、links 或 courses，并拒绝非法链接", () => {
		const choiceDoc = documentFor(<StudyPlanResultCard part={part({
			output: {
				...PLAN,
				status: "ambiguous_course",
				tasks: [],
				links: [],
				examSuggestion: undefined,
				choices: [{ title: "高数 A", link: "/courses?id=c2" }],
			},
		}) as never} />);
		const choice = choiceDoc.querySelector('a[data-testid="study-plan-choice-link"]');
		assert.equal(choice?.getAttribute("href"), "/courses?id=c2");
		assert.equal(choice?.textContent, "高数 A");

		const linkDoc = documentFor(<StudyPlanResultCard part={part({
			output: { ...PLAN, status: "no_plan", tasks: [], links: [{ label: "课程管理", url: "/courses" }], examSuggestion: undefined },
		}) as never} />);
		const link = linkDoc.querySelector('a[data-testid="study-plan-link"]');
		assert.equal(link?.getAttribute("href"), "/courses");
		assert.equal(link?.textContent, "课程管理");

		const courseDoc = documentFor(<StudyPlanResultCard part={part({
			output: { ...PLAN, status: "no_plan", tasks: [], links: [], examSuggestion: undefined, courses: [{ title: "高数", link: COURSE_LINK }] },
		}) as never} />);
		const course = courseDoc.querySelector('a[data-testid="study-plan-course-link"]');
		assert.equal(course?.getAttribute("href"), COURSE_LINK);
		assert.equal(course?.textContent, "高数");

		const unsafeDoc = documentFor(<StudyPlanResultCard part={part({
			output: {
				...PLAN,
				status: "ok",
				tasks: [{ title: "坏任务", minutes: 15, link: "https://evil.example/review?question=q1" }],
				courses: [],
				choices: [],
				links: [],
				examSuggestion: { date: "2026-12-30", link: "javascript:alert(1)" },
			},
		}) as never} />);
		assert.equal(unsafeDoc.querySelector('[data-testid="study-plan-result"]'), null);
		assert.equal(unsafeDoc.querySelector("a"), null);
		assert.ok(unsafeDoc.querySelector('details[data-testid="tool-call-card"]'));
	});

	it("错误、未完成和不可读结果继续显示原有 trace，不生成计划入口", () => {
		const errorDoc = documentFor(<ToolPartRenderer part={part({
			state: "output-error",
			errorText: "工具执行失败",
			output: undefined,
		}) as never} />);
		assert.equal(errorDoc.querySelector('[data-testid="study-plan-result"]'), null);
		assert.equal(errorDoc.querySelector("a"), null);
		assert.match(errorDoc.body.textContent ?? "", /工具执行失败/);

		const invalidDoc = documentFor(<ToolPartRenderer part={part({
			output: { status: "ok", tasks: [{ title: "缺只读标记", link: TASK_LINK }] },
		}) as never} />);
		assert.equal(invalidDoc.querySelector('[data-testid="study-plan-result"]'), null);
		assert.equal(invalidDoc.querySelector("a"), null);
		assert.ok(invalidDoc.querySelector('details[data-testid="tool-call-card"]'));

		const streamingDoc = documentFor(<ToolPartRenderer part={part({ state: "input-streaming", output: undefined }) as never} />);
		assert.equal(streamingDoc.querySelector('[data-testid="study-plan-result"]'), null);
		assert.equal(streamingDoc.querySelector("a"), null);
	});
});

describe("Chat 按消息隔离 study_plan 链接上下文", () => {
	it("只有带本轮 tool-study_plan 的那条 assistant 消息改回本地，后续无工具消息仍走外链确认", () => {
		const user1 = newUserMessage("今天只有 15 分钟怎么学？");
		const assistant1 = {
			...fauxAssistantMessage([
				{ type: "text", text: `先做 [平均速度与瞬时速度](${FAKE_TASK_LINK})。` },
				fauxToolCall("study_plan", { minutes: 15 }, { id: "call_plan" }),
			] as never, { stopReason: "toolUse" }),
			id: "m_plan_1",
		} as LhMessage;
		const planResult = {
			id: "r_plan_1",
			role: "toolResult",
			toolCallId: "call_plan",
			toolName: "study_plan",
			content: [{ type: "text", text: JSON.stringify(PLAN) }],
			details: PLAN,
			isError: false,
			timestamp: 3,
		} as unknown as LhMessage;
		const user2 = newUserMessage("再帮我看看另一个问题");
		const assistant2 = {
			...fauxAssistantMessage(`这里没有查计划：[考试日期](${FAKE_EXAM_LINK})。`),
			id: "m_plan_2",
		} as LhMessage;

		const doc = renderChat([user1, assistant1, planResult, user2, assistant2]);
		assert.ok(doc.querySelector('[data-testid="study-plan-result"]'));
		const localTaskLinks = [...doc.querySelectorAll(`a[href="${TASK_LINK.replace(/&/g, "&amp;")}"], a[href="${TASK_LINK}"]`)];
		assert.ok(localTaskLinks.length >= 1);
		const mappedMarkdown = [...doc.querySelectorAll("a")].filter((anchor) => anchor.textContent === "平均速度与瞬时速度");
		assert.ok(mappedMarkdown.length >= 1);
		assert.ok(mappedMarkdown.every((anchor) => anchor.getAttribute("href") === TASK_LINK && anchor.getAttribute("target") === null));
		assert.equal(doc.querySelectorAll(`a[href="${FAKE_TASK_LINK}"]`).length, 0);
		assert.equal(doc.querySelectorAll(`a[href="${FAKE_EXAM_LINK}"]`).length, 0);
		const externalButtons = [...doc.querySelectorAll("button[data-href]")].filter((button) => button.getAttribute("data-href") === FAKE_EXAM_LINK);
		assert.equal(externalButtons.length, 1, "第二条消息保持原有外链确认保护");
	});
});
