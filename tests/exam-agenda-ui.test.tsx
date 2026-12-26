import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type {
	ExamAgenda,
	GradedAttempt,
	LearningCommand,
	LearningCourse,
	LearningSnapshot,
	LearningTopic,
	PracticeQuestion,
} from "../src/core/index.ts";
import {
	buildExamAgendaUrl,
	examAgendaTodayHref,
	formatExamAgendaCountdown,
	groupExamAgendaDays,
} from "../components/huoran/exam-agenda-model.ts";

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
let focusedElement: Element | undefined;
let currentHref = "http://localhost:3000/review";
const replacedUrls: string[] = [];
const pushedUrls: string[] = [];

dom.window.HTMLElement.prototype.focus = function () {
	focusedElement = this;
};
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
Object.defineProperty(dom.document, "activeElement", {
	configurable: true,
	get: () => focusedElement ?? dom.document.body,
});

function setWindowUrl(nextHref: string) {
	currentHref = new URL(nextHref, "http://localhost:3000").toString();
}

const mockLocation = {
	get href() {
		return currentHref;
	},
	get protocol() {
		return new URL(currentHref).protocol;
	},
	get pathname() {
		return new URL(currentHref).pathname;
	},
	get search() {
		return new URL(currentHref).search;
	},
	get hash() {
		return new URL(currentHref).hash;
	},
};
const mockHistory = {
	replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
		if (url == null) return;
		const resolved = new URL(String(url), currentHref);
		currentHref = resolved.toString();
		replacedUrls.push(`${resolved.pathname}${resolved.search}${resolved.hash}`);
	},
	pushState(_data: unknown, _unused: string, url?: string | URL | null) {
		if (url == null) return;
		const resolved = new URL(String(url), currentHref);
		currentHref = resolved.toString();
		pushedUrls.push(`${resolved.pathname}${resolved.search}${resolved.hash}`);
	},
};
Object.defineProperty(dom.window, "location", { configurable: true, value: mockLocation });
Object.defineProperty(dom.window, "history", { configurable: true, value: mockHistory });

Object.assign(globalThis, {
	window: dom.window,
	self: dom.window,
	document: dom.document,
	Node: dom.window.Node,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLButtonElement: dom.window.HTMLButtonElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLSelectElement: dom.window.HTMLSelectElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const originalFetch = globalThis.fetch;
const { createRoot } = await import("react-dom/client");
const { ReviewWorkspace } = await import("../components/huoran/review-workspace.tsx");
const { CourseWorkspace } = await import("../components/huoran/course-workspace.tsx");

let root: Root | undefined;
let host: HTMLDivElement | undefined;

const wait = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

async function mount(element: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(element);
	});
	await act(async () => {
		await wait(20);
	});
}

async function click(target: string | Element, waitMs = 15) {
	const el = typeof target === "string" ? document.querySelector<HTMLElement>(target) : target;
	assert.ok(el, `期望找到可点击元素: ${typeof target === "string" ? target : target.tagName}`);
	await act(async () => {
		(el as HTMLElement).click();
		await wait(waitMs);
	});
}

async function setSelectValue(selector: string, value: string) {
	const el = document.querySelector<HTMLSelectElement>(selector);
	assert.ok(el, `期望找到下拉框: ${selector}`);
	await act(async () => {
		Object.defineProperty(el, "value", { configurable: true, writable: true, value });
		el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		await wait(20);
	});
}

async function setInputValue(selector: string, value: string) {
	const el = document.querySelector<HTMLInputElement>(selector);
	assert.ok(el, `期望找到输入框: ${selector}`);
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
		setter?.call(el, value);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
}

async function submitForm(selector: string) {
	const el = document.querySelector<HTMLFormElement>(selector);
	assert.ok(el, `期望找到表单: ${selector}`);
	await act(async () => {
		el.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
		await wait(25);
	});
}

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T {
	const node = document.querySelector<T>(`[data-testid="${id}"]`);
	assert.ok(node, `期望找到 [data-testid="${id}"]`);
	return node;
}

function queryTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
	return document.querySelector<T>(`[data-testid="${id}"]`);
}

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	host?.remove();
	root = undefined;
	host = undefined;
	focusedElement = undefined;
	replacedUrls.length = 0;
	pushedUrls.length = 0;
	setWindowUrl("/review");
	globalThis.fetch = originalFetch;
});

function makeCourses(): LearningCourse[] {
	return [
		{
			id: "c1",
			title: "微积分基础",
			goal: "期末复习",
			examDate: "2027-01-10",
			minutes: 25,
			createdAt: 1700000000000,
		},
		{
			id: "c2",
			title: "线性代数",
			goal: "概念梳理",
			examDate: "2027-01-20",
			minutes: 30,
			createdAt: 1700000100000,
		},
		{
			id: "c3",
			title: "无日期课程",
			goal: "暂未设考试",
			minutes: 20,
			createdAt: 1700000200000,
		},
	];
}

function makeTopics(): LearningTopic[] {
	return [
		{
			id: "t1",
			courseId: "c1",
			title: "可导与连续",
			stage: "guided",
			attempts: 2,
			independentCorrect: 0,
			activeErrors: 1,
			reason: "昨天混淆了可导与导函数连续",
			prerequisites: [],
		},
		{
			id: "t2",
			courseId: "c2",
			title: "矩阵乘法",
			stage: "new",
			attempts: 0,
			independentCorrect: 0,
			activeErrors: 0,
			reason: "新知识点",
			prerequisites: [],
		},
		{
			id: "t3",
			courseId: "c3",
			title: "极限",
			stage: "new",
			attempts: 0,
			independentCorrect: 0,
			activeErrors: 0,
			reason: "新知识点",
			prerequisites: [],
		},
	];
}

function makeQuestions(): PracticeQuestion[] {
	return [
		{
			id: "q1",
			topicId: "t1",
			prompt: "函数 f(x) 在某点可导，它在该点一定满足什么性质？",
			options: ["一定连续", "导函数一定连续", "一定取得极值", "一定单调递增"],
			source: "course",
			hasHint: true,
		},
		{
			id: "q2",
			topicId: "t2",
			prompt: "矩阵乘法何时有定义？",
			options: ["列数等于行数", "行数等于列数"],
			source: "course",
			hasHint: false,
		},
	];
}

function makeSnapshot(options: { archived?: boolean } = {}): LearningSnapshot {
	const courses = makeCourses();
	const topics = makeTopics();
	if (options.archived) {
		courses.push({
			id: "c4",
			title: "归档课程",
			goal: "旧课",
			examDate: "2027-01-15",
			minutes: 20,
			createdAt: 1700000300000,
			archivedAt: 1700000400000,
		});
		topics.push({
			id: "t4",
			courseId: "c4",
			title: "归档主题",
			stage: "new",
			attempts: 0,
			independentCorrect: 0,
			activeErrors: 0,
			reason: "归档",
			prerequisites: [],
		});
	}
	return {
		courses,
		topics,
		questions: makeQuestions(),
		mistakes: [],
		plan: [
			{
				topicId: "t1",
				title: "可导与连续",
				kind: "repair",
				reason: "先修复错题",
				minutes: 4,
				questionId: "q1",
			},
		],
		minutes: 10,
		date: "2027-01-04",
		stats: {
			masteredToday: 0,
			masteredWeek: 1,
			correctedToday: 0,
			due: 1,
			openErrors: 1,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

function makeAgenda(overrides: Partial<ExamAgenda> = {}): ExamAgenda {
	return {
		courseId: "c1",
		today: "2027-01-04",
		examDate: "2027-02-15",
		status: "active",
		daysLeft: 42,
		dailyMinutes: 25,
		through: "2027-01-31",
		truncated: true,
		days: [
			{
				date: "2027-01-04",
				budget: 10,
				items: [
					{
						topicId: "t1",
						title: "可导与连续",
						kind: "repair",
						minutes: 4,
						reason: "先修复错题",
						questionId: "q1",
						conditionalOn: [],
					},
					{
						topicId: "t1b",
						title: "无题新知",
						kind: "learn",
						minutes: 4,
						reason: "先读原文这一节",
						conditionalOn: [],
					},
				],
			},
			{ date: "2027-01-05", budget: 25, items: [] },
			{ date: "2027-01-06", budget: 25, items: [] },
			{
				date: "2027-01-07",
				budget: 25,
				items: [
					{
						topicId: "t-future",
						title: "链式法则",
						kind: "learn",
						minutes: 12,
						reason: "先通过「基础课」的检查，再学这一节。",
						questionId: "q-future",
						conditionalOn: ["基础课"],
					},
				],
			},
		],
		unplaced: [{ topicId: "t-blocked", title: "缺前置课", reason: "缺少前置知识点。" }],
		...overrides,
	};
}

function makePastAgenda(overrides: Partial<ExamAgenda> = {}): ExamAgenda {
	return makeAgenda({
		status: "past",
		examDate: "2027-01-02",
		daysLeft: -2,
		through: "2027-01-04",
		truncated: false,
		days: [],
		unplaced: [{ topicId: "t1", title: "可导与连续", reason: "考试日期已过。" }],
		...overrides,
	});
}

function makeAttempt(): GradedAttempt {
	return {
		id: "att-1",
		at: 1700000500000,
		questionId: "q1",
		topicId: "t1",
		choice: 0,
		answer: 0,
		correct: true,
		assistance: "none",
		kind: "review",
		explanation: "可导必连续。",
	};
}

function agendaRequestUrl(input: RequestInfo | URL): URL {
	return new URL(String(input), "http://localhost:3000");
}

describe("exam-agenda-model 纯逻辑", () => {
	it("构造只读接口地址、今日精确链接与倒计时文案", () => {
		assert.equal(
			buildExamAgendaUrl(" c1 ", "Asia/Shanghai", 10),
			"/api/huoran/learning/agenda?courseId=c1&timeZone=Asia%2FShanghai&minutes=10",
		);
		assert.equal(
			examAgendaTodayHref({ topicId: "t1", questionId: "q1" }, "c1", 10),
			"/review?topic=t1&question=q1&minutes=10&course=c1",
		);
		assert.equal(
			examAgendaTodayHref({ topicId: "t1" }, "c1", 10),
			"/review?topic=t1&minutes=10&course=c1",
		);
		assert.equal(formatExamAgendaCountdown({ status: "active", daysLeft: 6 }), "离考试还有 6 天");
		assert.equal(formatExamAgendaCountdown({ status: "active", daysLeft: 0 }), "今天考试");
		assert.equal(formatExamAgendaCountdown({ status: "past", daysLeft: -2 }), "考试日期已过 2 天");
	});

	it("连续空白日压缩为区间，保留今天与有安排的日期顺序", () => {
		const groups = groupExamAgendaDays(makeAgenda().days, "2027-01-04");
		assert.deepEqual(
			groups.map((group) => group.kind === "empty"
				? `${group.startDate}~${group.endDate}(${group.dayCount})`
				: group.date),
			["2027-01-04", "2027-01-05~2027-01-06(2)", "2027-01-07"],
		);
	});
});

describe("ReviewWorkspace 考前安排", () => {
	it("仅指定有考试日期的课程才显示入口，展开才按需请求并展示预算、条件、空白合并、截断与真实任务链接", async () => {
		const snapshot = makeSnapshot();
		const agendaUrls: string[] = [];
		const snapshotUrls: string[] = [];
		const commands: LearningCommand[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				if (url.includes("/api/huoran/learning/agenda")) {
					agendaUrls.push(url);
					return Response.json(makeAgenda({ courseId: "c1" }));
				}
				snapshotUrls.push(url);
				return Response.json(snapshot);
			}
			const command = JSON.parse(String(init?.body)) as LearningCommand;
			commands.push(command);
			if (command.action === "start") return Response.json({ sessionId: `sess-${command.questionId}` });
			if (command.action === "answer") return Response.json({ attempt: makeAttempt() });
			if (command.action === "exam-start") {
				return Response.json({
					exam: {
						id: "exam-1",
						courseId: command.courseId,
						startedAt: 1700000900000,
						questionIds: ["q1"],
						answers: [],
					},
				});
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		assert.equal(queryTestId("exam-agenda-toggle"), null, "未筛选课程时不显示入口");
		assert.equal(agendaUrls.length, 0, "未展开前不请求考前安排");

		await setSelectValue('[data-testid="review-course-select"]', "c3");
		assert.equal(queryTestId("exam-agenda-toggle"), null, "未设考试日期不显示入口");
		assert.equal(agendaUrls.length, 0);

		await setSelectValue('[data-testid="review-course-select"]', "c1");
		const trigger = byTestId<HTMLButtonElement>("exam-agenda-toggle");
		assert.equal(trigger.getAttribute("aria-expanded"), "false");
		assert.equal(agendaUrls.length, 0, "出现入口但未展开仍不得请求");

		byTestId("review-practice-card").focus();
		await click('[data-testid="exam-agenda-toggle"]');
		assert.equal(agendaUrls.length, 1, "展开只请求一次");
		const requestUrl = agendaRequestUrl(agendaUrls[0]!);
		assert.equal(requestUrl.pathname, "/api/huoran/learning/agenda");
		assert.equal(requestUrl.searchParams.get("courseId"), "c1");
		assert.equal(requestUrl.searchParams.get("minutes"), "10");
		assert.ok(requestUrl.searchParams.get("timeZone"), "应携带 IANA 时区");
		assert.equal(trigger.getAttribute("aria-expanded"), "true");
		assert.ok(queryTestId("exam-agenda-panel"));

		const summary = byTestId("exam-agenda-summary").textContent ?? "";
		assert.match(summary, /离考试还有 42 天/);
		assert.match(summary, /2027-02-15/);
		// 界面展示改用更自然的「今天 X 分钟 / 可用 X 分钟」，不再向学生呈现「预算」术语。
		const budgetText = byTestId("exam-agenda-budget").textContent ?? "";
		assert.match(budgetText, /今天 10 分钟/);
		assert.match(budgetText, /之后每天 25 分钟/);
		assert.doesNotMatch(budgetText, /预算/);
		assert.match(byTestId("exam-agenda-truncated").textContent ?? "", /31 天/);
		assert.match(byTestId("exam-agenda-truncated").textContent ?? "", /2027-01-31/);

		const todayLink = byTestId<HTMLAnchorElement>("exam-agenda-today-item-t1");
		assert.equal(todayLink.getAttribute("href"), "/review?topic=t1&question=q1&minutes=10&course=c1");
		assert.match(todayLink.textContent ?? "", /可导与连续/);
		assert.match(todayLink.textContent ?? "", /4 分钟/);
		assert.match(todayLink.textContent ?? "", /订正错题/);
		assert.doesNotMatch(todayLink.textContent ?? "", /错题修复|新知巩固/);
		// 反例：今日链接不得使用负横向外边距导致超出容器 8px，且应提供克制右箭头提示可点击。
		assert.doesNotMatch(todayLink.className, /(?:^|\s)-mx-/);
		assert.doesNotMatch(todayLink.className, /(?:^|\s)shadow-/);
		assert.ok(todayLink.querySelector('[data-testid="exam-agenda-today-arrow"]'), "今日行应有克制右箭头提示");
		const readingLink = byTestId<HTMLAnchorElement>("exam-agenda-today-item-t1b");
		assert.equal(readingLink.getAttribute("href"), "/review?topic=t1b&minutes=10&course=c1");
		assert.match(readingLink.textContent ?? "", /先读原文这一节/);
		assert.match(readingLink.textContent ?? "", /开始学习/);
		assert.doesNotMatch(readingLink.textContent ?? "", /新知巩固|到期复习/);

		const future = byTestId("exam-agenda-future-item-t-future");
		assert.equal(future.querySelector("a"), null, "未来任务只读，不提供链接");
		assert.equal(future.querySelector('[data-testid="exam-agenda-today-arrow"]'), null, "未来只读行不得显示可点击箭头");
		assert.match(future.textContent ?? "", /链式法则/);
		assert.match(future.textContent ?? "", /12 分钟/);
		assert.match(future.textContent ?? "", /需先通过「基础课」/);
		assert.doesNotMatch(future.textContent ?? "", /前置条件：|已通过|已具备|已掌握/);

		const emptyRanges = document.querySelectorAll('[data-testid="exam-agenda-empty-range"]');
		assert.equal(emptyRanges.length, 1, "连续空白日压缩为一行");
		assert.match(emptyRanges[0]!.textContent ?? "", /2027-01-05 至 2027-01-06/);
		assert.match(emptyRanges[0]!.textContent ?? "", /2 天无安排/);
		assert.equal(queryTestId("exam-agenda-day-2027-01-05"), null);

		assert.match(byTestId("exam-agenda-unplaced").textContent ?? "", /缺前置课/);
		assert.match(byTestId("exam-agenda-unplaced").textContent ?? "", /缺少前置知识点/);
		assert.equal(document.activeElement, byTestId("review-practice-card"), "展开与响应不抢走当前焦点");

		// 进入模拟考试时不渲染考前安排入口，也不产生新的请求。
		await click('[data-testid="mode-exam-btn"]');
		assert.equal(queryTestId("exam-agenda-toggle"), null, "模拟考试不显示考前安排入口");
		assert.ok(commands.some((command) => command.action === "exam-start"));
		assert.equal(agendaUrls.length, 1);
		assert.ok(snapshotUrls.some((url) => url.includes("/api/huoran/learning?")));
	});

	it("过期目标诚实显示并给出改期入口；失败可原地重试", async () => {
		const snapshot = makeSnapshot();
		let agendaAttempts = 0;
		const agendaUrls: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				if (url.includes("/api/huoran/learning/agenda")) {
					agendaUrls.push(url);
					agendaAttempts += 1;
					if (agendaAttempts === 1) {
						return Response.json({ error: "读取安排暂时失败" }, { status: 500 });
					}
					return Response.json(makePastAgenda());
				}
				return Response.json(snapshot);
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="exam-agenda-toggle"]');
		assert.equal(agendaUrls.length, 1);
		assert.match(byTestId("exam-agenda-error").textContent ?? "", /读取安排暂时失败/);
		assert.ok(queryTestId("exam-agenda-retry"));

		await click('[data-testid="exam-agenda-retry"]');
		assert.equal(agendaUrls.length, 2, "重试重新请求接口");
		assert.match(byTestId("exam-agenda-summary").textContent ?? "", /考试日期已过 2 天/);
		assert.match(byTestId("exam-agenda-summary").textContent ?? "", /2027-01-02/);
		assert.equal(queryTestId("exam-agenda-day-2027-01-02"), null);
		assert.match(byTestId("exam-agenda-unplaced").textContent ?? "", /考试日期已过/);
		const changeTarget = byTestId<HTMLAnchorElement>("exam-agenda-change-target");
		assert.equal(changeTarget.getAttribute("href"), "/courses?id=c1");
		assert.match(changeTarget.textContent ?? "", /去改目标日期/);
		assert.equal(queryTestId("exam-agenda-day-2027-01-04"), null);
	});

	it("切课并发时清掉旧课内容，只展示最新课程且迟到响应不得回写", async () => {
		const snapshot = makeSnapshot();
		const agendaRequests: string[] = [];
		let resolveC1!: (response: Response) => void;
		let resolveC2!: (response: Response) => void;
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				if (url.includes("/api/huoran/learning/agenda")) {
					agendaRequests.push(url);
					const courseId = agendaRequestUrl(url).searchParams.get("courseId");
					if (courseId === "c1") {
						return await new Promise<Response>((resolve) => {
							resolveC1 = resolve;
						});
					}
					return await new Promise<Response>((resolve) => {
						resolveC2 = resolve;
					});
				}
				return Response.json(snapshot);
			}
			return Response.json({});
		};

		await mount(
			<ReviewWorkspace initialQuery={{ course: "c1", minutes: 10 }} fetchImpl={fetchMock} />,
		);
		await click('[data-testid="exam-agenda-toggle"]', 0);
		assert.equal(agendaRequests.length, 1);

		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.equal(agendaRequests.length, 2, "切到另一门有考试日期的课程后保持展开并刷新");
		assert.ok(agendaRequests[1]!.includes("courseId=c2"));
		assert.match(byTestId("exam-agenda-panel").textContent ?? "", /正在读取考前安排/);
		assert.ok(!document.body.textContent!.includes("旧课专属安排"), "切课后不得保留上门课数据");

		await act(async () => {
			resolveC2(
				Response.json(
					makeAgenda({
						courseId: "c2",
						examDate: "2027-01-20",
						daysLeft: 16,
						dailyMinutes: 30,
						truncated: false,
						through: "2027-01-20",
						days: [{
							date: "2027-01-04",
							budget: 10,
							items: [{
								topicId: "t2",
								title: "新课专属安排",
								kind: "review",
								minutes: 4,
								reason: "新任务",
								conditionalOn: [],
							}],
						}],
						unplaced: [],
					}),
				),
			);
			await wait(20);
		});
		assert.match(byTestId("exam-agenda-panel").textContent ?? "", /新课专属安排/);
		assert.ok(!document.body.textContent!.includes("旧课专属安排"));

		await act(async () => {
			resolveC1(
				Response.json(
					makeAgenda({
						days: [{
							date: "2027-01-04",
							budget: 10,
							items: [{
								topicId: "t1",
								title: "旧课专属安排",
								kind: "repair",
								minutes: 4,
								reason: "旧任务",
								conditionalOn: [],
							}],
						}],
						unplaced: [],
					}),
				),
			);
			await wait(20);
		});
		assert.match(byTestId("exam-agenda-panel").textContent ?? "", /新课专属安排/);
		assert.ok(!document.body.textContent!.includes("旧课专属安排"), "迟到旧课响应必须被忽略");
	});

	it("改时间预算与答题后都会刷新已展开的考前安排", async () => {
		const snapshot = makeSnapshot();
		const agendaRequests: URL[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				if (url.includes("/api/huoran/learning/agenda")) {
					const parsed = agendaRequestUrl(url);
					agendaRequests.push(parsed);
					const minutes = Number(parsed.searchParams.get("minutes") ?? "10");
					return Response.json(
						makeAgenda({
							truncated: false,
							days: [
								{
									date: "2027-01-04",
									budget: minutes,
									items: [{
										topicId: "t1",
										title: "可导与连续",
										kind: "repair",
										minutes: 4,
										reason: "先修复错题",
										questionId: "q1",
										conditionalOn: [],
									}],
								},
							],
							unplaced: [],
						}),
					);
				}
				return Response.json(snapshot);
			}
			const command = JSON.parse(String(init?.body)) as LearningCommand;
			if (command.action === "start") return Response.json({ sessionId: `sess-${command.questionId}` });
			if (command.action === "answer") return Response.json({ attempt: makeAttempt() });
			return Response.json({});
		};

		await mount(
			<ReviewWorkspace initialQuery={{ course: "c1", minutes: 10 }} fetchImpl={fetchMock} />,
		);
		await click('[data-testid="exam-agenda-toggle"]');
		assert.equal(agendaRequests.length, 1);
		assert.match(byTestId("exam-agenda-budget").textContent ?? "", /今天 10 分钟/);
		assert.doesNotMatch(byTestId("exam-agenda-budget").textContent ?? "", /预算/);

		await click('[data-testid="minutes-20"]');
		assert.equal(agendaRequests.length, 2, "改时间预算后重新读取");
		assert.equal(agendaRequests[1]!.searchParams.get("minutes"), "20");
		assert.match(byTestId("exam-agenda-budget").textContent ?? "", /今天 20 分钟/);

		await click('[data-testid="practice-option-0"]');
		byTestId("practice-option-0").focus();
		await click('[data-testid="practice-submit-btn"]');
		await act(async () => {
			await wait(30);
		});
		assert.equal(agendaRequests.length, 3, "答题提交后刷新考前安排");
		assert.equal(agendaRequests[2]!.searchParams.get("courseId"), "c1");
		assert.equal(agendaRequests[2]!.searchParams.get("minutes"), "20");
		assert.equal(document.activeElement, byTestId("practice-option-0"), "答题后的静默刷新不得抢焦点");
	});
});

describe("CourseWorkspace 考前安排", () => {
	it("活动课详情按需展开；未设日期不出现；归档课程禁用入口且不请求", async () => {
		const snapshot = makeSnapshot({ archived: true });
		const agendaRequests: URL[] = [];
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				if (url.includes("/api/huoran/learning/agenda")) {
					agendaRequests.push(agendaRequestUrl(url));
					return Response.json(makeAgenda({ courseId: "c1" }));
				}
				return Response.json(snapshot);
			}
			return Response.json({ error: "unexpected" }, { status: 400 });
		};

		await mount(<CourseWorkspace timeZone="Asia/Shanghai" initialCourseId="c3" />);
		assert.equal(queryTestId("exam-agenda-toggle"), null, "未设考试日期的课程不出现入口");

		await click('[data-testid="course-item-c1"]');
		const trigger = byTestId<HTMLButtonElement>("exam-agenda-toggle");
		assert.equal(trigger.disabled, false);
		assert.equal(trigger.getAttribute("aria-expanded"), "false");
		assert.equal(agendaRequests.length, 0, "入口出现时不自动请求");

		await click('[data-testid="exam-agenda-toggle"]');
		assert.equal(agendaRequests.length, 1);
		assert.equal(agendaRequests[0]!.searchParams.get("courseId"), "c1");
		assert.equal(agendaRequests[0]!.searchParams.get("timeZone"), "Asia/Shanghai");
		assert.equal(agendaRequests[0]!.searchParams.get("minutes"), "25");
		assert.match(byTestId("exam-agenda-panel").textContent ?? "", /可导与连续/);

		await click('[data-testid="course-archived-item-c4"]');
		const archivedTrigger = byTestId<HTMLButtonElement>("exam-agenda-toggle");
		assert.equal(archivedTrigger.disabled, true, "归档课程入口必须禁用");
		assert.equal(queryTestId("exam-agenda-panel"), null);
		await click(archivedTrigger);
		assert.equal(agendaRequests.length, 1, "归档课程点击也不得请求");
	});

	it("过期后可打开编辑目标表单；改日期后刷新已展开安排", async () => {
		let snapshot = makeSnapshot();
		const agendaRequests: URL[] = [];
		const updateBodies: LearningCommand[] = [];
		snapshot = {
			...snapshot,
			courses: snapshot.courses.map((course) =>
				course.id === "c1" ? { ...course, examDate: "2027-01-02" } : course,
			),
		};

		const buildAgendaForCurrent = (courseId: string, minutes: number): ExamAgenda => {
			const course = snapshot.courses.find((item) => item.id === courseId);
			assert.ok(course?.examDate);
			const examMs = Date.parse(`${course.examDate}T00:00:00Z`);
			const todayMs = Date.parse(`${snapshot.date}T00:00:00Z`);
			const daysLeft = Math.round((examMs - todayMs) / 86_400_000);
			if (daysLeft < 0) {
				return makePastAgenda({
					courseId,
					examDate: course.examDate,
					daysLeft,
					dailyMinutes: minutes,
				});
			}
			return makeAgenda({
				courseId,
				examDate: course.examDate,
				daysLeft,
				dailyMinutes: course.minutes,
				through: course.examDate,
				truncated: false,
				days: [{
					date: snapshot.date,
					budget: minutes,
					items: [{
						topicId: "t1",
						title: `新日期安排 ${course.examDate}`,
						kind: "review",
						minutes: 5,
						reason: "按新日期重排",
						conditionalOn: [],
					}],
				}],
				unplaced: [],
			});
		};

		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				if (url.includes("/api/huoran/learning/agenda")) {
					const parsed = agendaRequestUrl(url);
					agendaRequests.push(parsed);
					return Response.json(
						buildAgendaForCurrent(
							parsed.searchParams.get("courseId") ?? "",
							Number(parsed.searchParams.get("minutes") ?? "25"),
						),
					);
				}
				return Response.json(snapshot);
			}
			const command = JSON.parse(String(init?.body)) as LearningCommand;
			if (command.action === "update") {
				updateBodies.push(command);
				snapshot = {
					...snapshot,
					courses: snapshot.courses.map((course) =>
						course.id === command.courseId
							? {
								...course,
								title: command.title,
								goal: command.goal,
								examDate: command.examDate,
								minutes: command.minutes,
							}
							: course,
					),
				};
				return Response.json({ courseId: command.courseId });
			}
			return Response.json({ error: "unexpected" }, { status: 400 });
		};

		await mount(<CourseWorkspace timeZone="Asia/Shanghai" initialCourseId="c1" />);
		await click('[data-testid="exam-agenda-toggle"]');
		assert.equal(agendaRequests.length, 1);
		assert.match(byTestId("exam-agenda-summary").textContent ?? "", /考试日期已过 2 天/);

		await click('[data-testid="exam-agenda-change-target"]');
		assert.ok(queryTestId("course-edit-form"), "过期操作应打开现有编辑计划表单");
		assert.equal(
			document.querySelector<HTMLInputElement>('[data-testid="course-edit-exam-date"]')?.value,
			"2027-01-02",
		);

		await setInputValue('[data-testid="course-edit-exam-date"]', "2027-02-01");
		await submitForm('[data-testid="course-edit-form"]');
		assert.equal(updateBodies.length, 1);
		assert.equal(agendaRequests.length, 2, "保存新日期后刷新已展开安排");
		assert.equal(agendaRequests[1]!.searchParams.get("courseId"), "c1");
		assert.equal(agendaRequests[1]!.searchParams.get("minutes"), "25");
		assert.match(byTestId("exam-agenda-summary").textContent ?? "", /离考试还有 28 天/);
		assert.match(byTestId("exam-agenda-summary").textContent ?? "", /2027-02-01/);
		assert.match(byTestId("exam-agenda-panel").textContent ?? "", /新日期安排 2027-02-01/);

		await click('[data-testid="course-edit-toggle"]');
		await setInputValue('[data-testid="course-edit-minutes"]', "45");
		await submitForm('[data-testid="course-edit-form"]');
		assert.equal(agendaRequests.length, 3, "改每日预算后刷新已展开安排");
		assert.equal(agendaRequests[2]!.searchParams.get("minutes"), "45");
		assert.match(byTestId("exam-agenda-panel").textContent ?? "", /可用 45 分钟/);
		assert.doesNotMatch(byTestId("exam-agenda-panel").textContent ?? "", /预算/);
	});

	it("考前安排文案自然简短且保留冲刺、无题与多前置含义，切到无日期课再切回保持默认收起", async () => {
		const snapshot = makeSnapshot();
		const agendaRequests: URL[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				if (url.includes("/api/huoran/learning/agenda")) {
					agendaRequests.push(agendaRequestUrl(url));
					return Response.json(
						makeAgenda({
							truncated: false,
							days: [
								{
									date: "2027-01-04",
									budget: 15,
									items: [
										{
											topicId: "t1",
											title: "平均速度与瞬时速度",
											kind: "learn",
											minutes: 15,
											reason: "前置知识已具备，开始学习新知识点（考试冲刺）",
											questionId: "q1",
											conditionalOn: [],
										},
										{
											topicId: "t1b",
											title: "导数概念",
											kind: "learn",
											minutes: 10,
											reason: "前置知识已具备，但暂无现成题目，可先学习讲解或生成题目（考试冲刺）",
											conditionalOn: [],
										},
									],
								},
								{
									date: "2027-01-05",
									budget: 25,
									items: [
										{
											topicId: "t-multi",
											title: "隐函数求导",
											kind: "learn",
											minutes: 15,
											reason: "先通过「导数的定义」、「链式法则」的检查，再学这一节。",
											conditionalOn: ["导数的定义", "链式法则"],
										},
									],
								},
							],
							unplaced: [],
						}),
					);
				}
				return Response.json(snapshot);
			}
			const command = JSON.parse(String(init?.body)) as LearningCommand;
			if (command.action === "start") return Response.json({ sessionId: `sess-${command.questionId}` });
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ course: "c1", minutes: 15 }} fetchImpl={fetchMock} />);
		await click('[data-testid="exam-agenda-toggle"]');
		assert.equal(agendaRequests.length, 1);

		const todaySprint = byTestId("exam-agenda-today-item-t1");
		assert.match(todaySprint.textContent ?? "", /可以开始学习（冲刺）/);
		assert.doesNotMatch(todaySprint.textContent ?? "", /前置知识已具备|新知/);
		assert.doesNotMatch(todaySprint.className, /(?:^|\s)-mx-|(?:^|\s)shadow-/);

		const todayNoQuestion = byTestId("exam-agenda-today-item-t1b");
		assert.match(todayNoQuestion.textContent ?? "", /可以开始学习，暂无题目（冲刺）/);
		assert.doesNotMatch(todayNoQuestion.textContent ?? "", /新知/);

		const multiPrereq = byTestId("exam-agenda-future-item-t-multi");
		assert.match(multiPrereq.textContent ?? "", /需先通过「导数的定义」、「链式法则」/);
		assert.doesNotMatch(multiPrereq.textContent ?? "", /前置条件：|已通过|已具备|已掌握/);

		const panel = byTestId("exam-agenda-panel");
		assert.doesNotMatch(panel.className, /(?:^|\s)shadow-/);
		assert.match(byTestId("exam-agenda-day-2027-01-04").textContent ?? "", /可用 15 分钟/);
		assert.doesNotMatch(panel.textContent ?? "", /预算/);

		// 切到无考试日期课程再切回：必须回到默认收起态，不自动重新拉取。
		await setSelectValue('[data-testid="review-course-select"]', "c3");
		assert.equal(queryTestId("exam-agenda-toggle"), null);
		assert.equal(queryTestId("exam-agenda-panel"), null);

		await setSelectValue('[data-testid="review-course-select"]', "c1");
		assert.equal(byTestId("exam-agenda-toggle").getAttribute("aria-expanded"), "false");
		assert.equal(queryTestId("exam-agenda-panel"), null);
		assert.equal(agendaRequests.length, 1, "切回有考试日期课程后默认收起，不得自动请求");
	});
});
