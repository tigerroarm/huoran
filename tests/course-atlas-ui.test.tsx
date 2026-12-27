import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { parseHTML } from "linkedom";
import type { HomeLearningSnapshot, LearningSnapshot, LearningTopic, StudyTask } from "../src/core/index.ts";
import { buildReviewQueue, parseReviewQuery } from "../components/huoran/review-model.ts";
import {
	buildCourseAtlasRelations,
	courseAtlasApiUrl,
	courseAtlasHref,
	courseAtlasPlanTasks,
	courseAtlasTaskHref,
	filterCourseAtlasTopics,
	resolveCourseAtlas,
	selectInitialCourseAtlasTopicId,
	summarizeCourseAtlas,
} from "../components/huoran/course-atlas-model.ts";

const dom = parseHTML("<html><head></head><body></body></html>");
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
const inputType = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "type")!;
Object.defineProperty(dom.window.HTMLInputElement.prototype, "type", {
	...inputType,
	get() {
		return inputType.get!.call(this) ?? "text";
	},
});

let focusedElement: Element | undefined;
dom.window.HTMLElement.prototype.focus = function () {
	focusedElement = this;
};
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
Object.defineProperty(dom.document, "activeElement", {
	configurable: true,
	get: () => focusedElement ?? dom.document.body,
});

Object.assign(globalThis, {
	self: dom.window,
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { CourseAtlas } = await import("../components/huoran/course-atlas.tsx");

const originalFetch = globalThis.fetch;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement | undefined;

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T {
	const node = document.querySelector<T>(`[data-testid="${id}"]`);
	assert.ok(node, `expected element [data-testid="${id}"]`);
	return node;
}

function queryTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
	return document.querySelector<T>(`[data-testid="${id}"]`);
}

const flush = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

async function click(id: string) {
	await act(async () => {
		byTestId(id).click();
		await flush();
	});
}

async function setInputValue(id: string, value: string) {
	const el = byTestId<HTMLInputElement>(id);
	await act(async () => {
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(el, value);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
}

function topic(
	overrides: Partial<LearningTopic> & Pick<LearningTopic, "id" | "courseId" | "title">,
): LearningTopic {
	return {
		stage: "new",
		attempts: 0,
		independentCorrect: 0,
		activeErrors: 0,
		reason: "尚无作答记录",
		prerequisites: [],
		...overrides,
	};
}

function sampleHomeSnapshot(): HomeLearningSnapshot {
	return {
		courses: [
			{
				id: "course-b",
				title: "微积分 · 导数基础",
				goal: "独立完成基础求导与单调性判断",
				examDate: "2027-01-03",
				minutes: 25,
				createdAt: Date.UTC(2026, 11, 5),
			},
			{
				id: "course-archived",
				title: "已归档的物理课程",
				goal: "复习力学",
				minutes: 20,
				createdAt: Date.UTC(2026, 10, 1),
				archivedAt: Date.UTC(2026, 11, 1),
			},
			{
				id: "course-empty",
				title: "尚未添加知识点的课程",
				goal: "",
				minutes: 25,
				createdAt: Date.UTC(2026, 11, 8),
			},
		],
		topics: [
			topic({
				id: "topic-b1",
				courseId: "course-b",
				title: "平均变化率与瞬时变化率",
				stage: "mastered",
				attempts: 5,
				independentCorrect: 4,
				reason: "已通过基础题与变式题验证，稳定掌握。",
				dueAt: Date.UTC(2026, 11, 20, 8, 0, 0),
				masteredAt: Date.UTC(2026, 11, 18),
			}),
			topic({
				id: "topic-b2",
				courseId: "course-b",
				title: "导数的几何意义",
				stage: "guided",
				attempts: 3,
				independentCorrect: 1,
				activeErrors: 1,
				dueAt: Date.UTC(2026, 11, 20, 8, 0, 0),
				reason: "曾在切线斜率题上混淆割线与切线，需先修复错题再做变式。",
				prerequisites: ["topic-b1"],
			}),
			topic({
				id: "topic-b3",
				courseId: "course-b",
				title: "链式法则",
				stage: "new",
				reason: "尚未作答，建议先巩固前置知识点。",
				prerequisites: ["topic-b1", "topic-b2"],
			}),
			topic({
				id: "topic-archived-1",
				courseId: "course-archived",
				title: "牛顿第二定律",
				stage: "guided",
				attempts: 1,
				activeErrors: 1,
				reason: "受力分析仍需巩固。",
			}),
		],
		plan: [
			{
				topicId: "topic-b2",
				title: "导数的几何意义",
				kind: "repair",
				reason: "有 1 道未解决的错题，先独立订正",
				minutes: 5,
				questionId: "q-b2",
			},
			{
				topicId: "topic-b3",
				title: "链式法则",
				kind: "learn",
				reason: "前置知识已具备，开始学习新知识点",
				minutes: 15,
			},
		],
		minutes: 25,
		date: "2026-12-26",
		stats: {
			masteredToday: 1,
			masteredWeek: 2,
			correctedToday: 0,
			due: 1,
			openErrors: 1,
			delayedCorrect: 2,
			delayedTotal: 2,
		},
		openErrorsByCourse: { "course-b": 1, "course-archived": 1 },
	};
}

async function mountAtlas(courseId: string, timeZone = "Asia/Shanghai") {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<CourseAtlas courseId={courseId} timeZone={timeZone} />);
		await flush(20);
	});
}

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	host?.remove();
	root = undefined;
	host = undefined;
	focusedElement = undefined;
	globalThis.fetch = originalFetch;
});

describe("course-atlas pure contract", () => {
	test("课程地图链接与精简接口 URL 只读 view=home，无课程时回退 /atlas", () => {
		assert.equal(courseAtlasHref("course-b"), "/atlas?course=course-b");
		assert.equal(courseAtlasHref(" course/1 "), "/atlas?course=course%2F1");
		assert.equal(courseAtlasHref(null), "/atlas");
		assert.equal(courseAtlasHref("   "), "/atlas");
		assert.equal(
			courseAtlasApiUrl("course-b", "Asia/Shanghai"),
			"/api/huoran/learning?view=home&courseId=course-b&timeZone=Asia%2FShanghai&scope=all",
		);
		assert.equal(
			courseAtlasApiUrl("course-b", ""),
			"/api/huoran/learning?view=home&courseId=course-b&scope=all",
		);
		// 今日计划题必须保留知识点上下文，不能退化成 /review?question= 原题重做。
		assert.equal(
			courseAtlasTaskHref({ topicId: "topic-1", questionId: "q 1" }),
			"/review?topic=topic-1&question=q%201",
		);
		assert.equal(courseAtlasTaskHref({ topicId: "topic 1" }), "/review?topic=topic%201");
		assert.equal(
			courseAtlasTaskHref(
				{ topicId: "topic/a b", questionId: "q/2 题" },
				{ minutes: 25, courseId: "course 1" },
			),
			"/review?topic=topic%2Fa%20b&question=q%2F2%20%E9%A2%98&minutes=25&course=course%201",
		);
		// 无选课、无有效预算或空白题号时保持原链接形状，不注入空参数。
		assert.equal(
			courseAtlasTaskHref(
				{ topicId: "topic-1", questionId: "q-1" },
				{ minutes: 0, courseId: "   " },
			),
			"/review?topic=topic-1&question=q-1",
		);
		assert.equal(
			courseAtlasTaskHref({ topicId: "topic-1", questionId: "   " }),
			"/review?topic=topic-1",
		);
	});

	test("今日计划链接进入对应任务语境并按所选课程隔离其他课程", () => {
		const snapshot = sampleHomeSnapshot();
		snapshot.minutes = 40;
		snapshot.plan = [
			snapshot.plan[0]!,
			{
				topicId: "topic-archived-1",
				title: "牛顿第二定律",
				kind: "review",
				reason: "其他课程任务",
				minutes: 10,
				questionId: "q-other",
			},
		];
		const href = courseAtlasTaskHref(snapshot.plan[0]!, {
			minutes: snapshot.minutes,
			courseId: "course-b",
		});
		const params = new URL(href, "http://localhost").searchParams;
		const query = parseReviewQuery({
			topic: params.get("topic") ?? undefined,
			question: params.get("question") ?? undefined,
			minutes: params.get("minutes") ?? undefined,
			course: params.get("course") ?? undefined,
		});
		assert.equal(query.topic, "topic-b2");
		assert.equal(query.question, "q-b2");
		assert.equal(query.minutes, 40);
		assert.equal(query.course, "course-b");

		const fullSnapshot: LearningSnapshot = {
			...snapshot,
			questions: [
				{ id: "q-b2", topicId: "topic-b2", prompt: "题", options: ["A", "B"], source: "course", hasHint: false },
				{ id: "q-other", topicId: "topic-archived-1", prompt: "别课题", options: ["A", "B"], source: "course", hasHint: false },
			],
			mistakes: [],
		};
		const queue = buildReviewQueue(fullSnapshot, {
			mode: query.mode ?? "review",
			courseId: query.course,
			topicId: query.topic,
			questionId: query.question,
		});
		assert.equal(queue.length, 1);
		assert.equal(queue[0]?.topicId, "topic-b2");
		assert.equal(queue[0]?.kind, "repair");
		assert.equal(queue[0]?.reason, "有 1 道未解决的错题，先独立订正");
		assert.equal(queue[0]?.minutes, 5);
		assert.equal(queue[0]?.courseId, "course-b");
	});

	test("只使用真实前后置关系，缺失前置单列且不虚构节点", () => {
		const topics = [
			topic({ id: "a", courseId: "c", title: "A", prerequisites: [] }),
			topic({ id: "b", courseId: "c", title: "B", prerequisites: ["a", "ghost", "a"] }),
			topic({ id: "c", courseId: "c", title: "C", prerequisites: ["a", "b", "c"] }),
		];
		const relations = buildCourseAtlasRelations(topics);
		assert.deepEqual(relations.get("a")?.prerequisites.map((item) => item.id), []);
		assert.deepEqual(relations.get("a")?.successors.map((item) => item.id), ["b", "c"]);
		assert.deepEqual(relations.get("b")?.prerequisites.map((item) => item.id), ["a"]);
		assert.deepEqual(relations.get("b")?.missingPrerequisites, ["ghost"]);
		assert.deepEqual(relations.get("b")?.successors.map((item) => item.id), ["c"]);
		assert.deepEqual(relations.get("c")?.prerequisites.map((item) => item.id), ["a", "b"]);
		assert.deepEqual(relations.get("c")?.successors, []);
	});

	test("筛选、初始聚焦、归档解析与汇总口径", () => {
		const snapshot = sampleHomeSnapshot();
		assert.equal(resolveCourseAtlas(snapshot, "missing").kind, "missing");
		assert.equal(resolveCourseAtlas(snapshot, "course-archived").kind, "archived");
		assert.equal(resolveCourseAtlas(snapshot, "course-b").topics.length, 3);
		assert.equal(resolveCourseAtlas(snapshot, "course-empty").topics.length, 0);

		const courseTopics = resolveCourseAtlas(snapshot, "course-b").topics;
		assert.equal(selectInitialCourseAtlasTopicId(courseTopics, snapshot.plan), "topic-b2");
		assert.equal(selectInitialCourseAtlasTopicId(courseTopics, []), "topic-b2");
		assert.equal(selectInitialCourseAtlasTopicId([], snapshot.plan), null);
		assert.deepEqual(filterCourseAtlasTopics(courseTopics, "链式").map((item) => item.id), ["topic-b3"]);
		assert.deepEqual(filterCourseAtlasTopics(courseTopics, "引导下完成").map((item) => item.id), ["topic-b2"]);
		assert.equal(filterCourseAtlasTopics(courseTopics, "不存在").length, 0);

		const plan = courseAtlasPlanTasks(
			[...snapshot.plan, { topicId: "outside", title: "外部", kind: "check", reason: "", minutes: 5 }],
			courseTopics,
		);
		assert.deepEqual(plan.map((task) => task.topicId), ["topic-b2", "topic-b3"]);
		assert.deepEqual(summarizeCourseAtlas("course-b", courseTopics, snapshot.openErrorsByCourse, Date.UTC(2026, 11, 26)), {
			totalTopics: 3,
			masteredCount: 1,
			dueCount: 1,
			openErrors: 1,
		});

		// 到期只认真实延迟复习：guided/independent 的短时步骤与待订正错题都不计入“到期”。
		const now = Date.UTC(2026, 11, 26);
		const mixedTopics = [
			topic({ id: "mastered-due", courseId: "course-b", title: "掌握到期", stage: "mastered", dueAt: now - 2_000 }),
			topic({ id: "transfer-due", courseId: "course-b", title: "迁移到期", stage: "transfer", dueAt: now - 1_000 }),
			topic({ id: "transfer-future", courseId: "course-b", title: "迁移未到期", stage: "transfer", dueAt: now + 60_000 }),
			topic({ id: "guided-short", courseId: "course-b", title: "引导短时", stage: "guided", dueAt: now - 1_000 }),
			topic({ id: "independent-short", courseId: "course-b", title: "独立短时", stage: "independent", dueAt: now - 1_000 }),
			topic({ id: "mastered-error", courseId: "course-b", title: "掌握但错题", stage: "mastered", dueAt: now - 1_000, activeErrors: 1 }),
			topic({ id: "transfer-error", courseId: "course-b", title: "迁移但错题", stage: "transfer", dueAt: now - 1_000, activeErrors: 1 }),
		];
		assert.deepEqual(summarizeCourseAtlas("course-b", mixedTopics, { "course-b": 2 }, now), {
			totalTopics: 7,
			masteredCount: 2,
			dueCount: 2,
			openErrors: 2,
		});
	});
});

describe("course-atlas UI", () => {
	test("展示真实课程标题/阶段/到期与计划，可从关系节点切换并移交焦点", async () => {
		const getUrls: string[] = [];
		globalThis.fetch = async (input) => {
			getUrls.push(String(input));
			return Response.json(sampleHomeSnapshot());
		};

		await mountAtlas("course-b");

		assert.deepEqual(getUrls, [
			"/api/huoran/learning?view=home&courseId=course-b&timeZone=Asia%2FShanghai&scope=all",
		]);
		assert.equal(byTestId("course-atlas-title").textContent, "微积分 · 导数基础");
		assert.equal(queryTestId("course-atlas-back-course")?.getAttribute("href"), "/courses?id=course-b");
		assert.equal(
			queryTestId("course-atlas-global-link")?.getAttribute("href"),
			"/atlas?scope=global",
		);
		assert.match(document.body.textContent ?? "", /知识点3/);
		assert.match(document.body.textContent ?? "", /已掌握1\/3/);
		assert.match(document.body.textContent ?? "", /到期1/);
		assert.match(document.body.textContent ?? "", /待订正 1/);
		assert.doesNotMatch(document.body.textContent ?? "", /待订正1/);
		const openErrorsSummary = byTestId("course-atlas-open-errors");
		assert.match(openErrorsSummary.textContent ?? "", /未解决错题/);
		assert.match(openErrorsSummary.textContent ?? "", /含待订正和已订正待复习/);
		assert.equal(openErrorsSummary.querySelector("dd")?.textContent, "1");
		assert.match(openErrorsSummary.getAttribute("title") ?? "", /含待订正和已订正待复习/);
		assert.equal(
			byTestId("course-atlas-topic-topic-b2").querySelector("[title]")?.getAttribute("title"),
			"尚未独立答对的原错题，需先独立订正",
		);

		// 服务端计划第一项有 questionId 时直达该题；第二项无题时按知识点进入。
		const planLinks = [...byTestId("course-atlas-plan").querySelectorAll("a")].map((link) =>
			link.getAttribute("href"),
		);
		assert.deepEqual(planLinks, [
			"/review?topic=topic-b2&question=q-b2&minutes=25&course=course-b",
			"/review?topic=topic-b3&minutes=25&course=course-b",
		]);
		assert.equal(byTestId("course-atlas-next-task-title").textContent, "导数的几何意义");

		// 默认选中今日计划首项；展示真实阶段、理由、前置与后继关系。
		assert.equal(byTestId("course-atlas-selected-title").textContent, "导数的几何意义");
		assert.match(byTestId("course-atlas-selected-reason").textContent ?? "", /切线斜率/);
		assert.doesNotMatch(
			byTestId("course-atlas-selected-reason").parentElement?.textContent ?? "",
			/已到期|下次复习|到期于/,
		);
		assert.equal(
			byTestId("course-atlas-selected-action").getAttribute("href"),
			"/review?topic=topic-b2&question=q-b2&minutes=25&course=course-b",
		);
		assert.equal(
			byTestId("course-atlas-topic-review").getAttribute("href"),
			"/review?topic=topic-b2",
		);
		assert.ok(queryTestId("course-atlas-prereq-topic-b1"));
		assert.equal(queryTestId("course-atlas-prereq-topic-b3"), null);
		assert.ok(queryTestId("course-atlas-successor-topic-b3"));
		assert.equal(byTestId("course-atlas-filter-count").textContent, "显示 3 / 3");

		// 点击前置节点后内容切换，且焦点移交给新的当前知识点标题。
		await click("course-atlas-prereq-topic-b1");
		assert.equal(byTestId("course-atlas-selected-title").textContent, "平均变化率与瞬时变化率");
		assert.equal(document.activeElement, byTestId("course-atlas-selected-title"));
		assert.match(
			byTestId("course-atlas-selected-reason").parentElement?.textContent ?? "",
			/到期于 2026-12-20/,
		);
		assert.ok(byTestId("course-atlas-no-prerequisites"));
		assert.ok(queryTestId("course-atlas-successor-topic-b2"));
		assert.ok(queryTestId("course-atlas-successor-topic-b3"));
		assert.equal(queryTestId("course-atlas-prereq-topic-b1"), null);
		// 非计划节点仍可直达按知识点练习。
		assert.equal(
			byTestId("course-atlas-selected-action").getAttribute("href"),
			"/review?topic=topic-b1",
		);

		// 点击后继节点同样切换并聚焦。
		await click("course-atlas-successor-topic-b3");
		assert.equal(byTestId("course-atlas-selected-title").textContent, "链式法则");
		assert.equal(document.activeElement, byTestId("course-atlas-selected-title"));
		assert.equal(
			byTestId("course-atlas-selected-action").getAttribute("href"),
			"/review?topic=topic-b3&minutes=25&course=course-b",
		);
		assert.equal(queryTestId("course-atlas-topic-review"), null);
		assert.ok(queryTestId("course-atlas-prereq-topic-b1"));
		assert.ok(queryTestId("course-atlas-prereq-topic-b2"));
		assert.ok(byTestId("course-atlas-no-successors"));
	});

	test("知识地图只对真实延迟复习显示日期与到期，短时阶段保留真实下一步", async () => {
		const now = Date.now();
		const past = now - 60_000;
		const future = now + 3 * 86_400_000;
		const snapshot: HomeLearningSnapshot = {
			...sampleHomeSnapshot(),
			courses: [
				{
					id: "course-due",
					title: "复习口径校验",
					goal: "",
					minutes: 25,
					createdAt: Date.UTC(2026, 11, 1),
				},
			],
			topics: [
				topic({ id: "guided", courseId: "course-due", title: "引导短时", stage: "guided", dueAt: past }),
				topic({ id: "independent", courseId: "course-due", title: "独立短时", stage: "independent", dueAt: past }),
				topic({ id: "repair-transfer", courseId: "course-due", title: "迁移错题", stage: "transfer", dueAt: past, activeErrors: 1 }),
				topic({ id: "due-transfer", courseId: "course-due", title: "迁移到期", stage: "transfer", dueAt: past }),
				topic({ id: "future-mastered", courseId: "course-due", title: "掌握未到期", stage: "mastered", dueAt: future }),
			],
			plan: [],
			openErrorsByCourse: { "course-due": 1 },
		};
		globalThis.fetch = async () => Response.json(snapshot);

		await mountAtlas("course-due");
		assert.match(document.body.textContent ?? "", /到期1/);
		assert.match(document.body.textContent ?? "", /待订正 1/);
		assert.doesNotMatch(document.body.textContent ?? "", /待订正1/);

		// 待订正默认聚焦；它不再被误标为到期或给出复习日期。
		assert.equal(byTestId("course-atlas-selected-title").textContent, "迁移错题");
		assert.doesNotMatch(
			byTestId("course-atlas-selected-reason").parentElement?.textContent ?? "",
			/已到期|下次复习|到期于/,
		);
		assert.match(byTestId("course-atlas-selected-next").textContent ?? "", /先独立订正错题/);
		for (const id of ["guided", "independent", "repair-transfer"]) {
			assert.doesNotMatch(byTestId(`course-atlas-topic-${id}`).textContent ?? "", /已到期/);
		}
		assert.match(byTestId("course-atlas-topic-due-transfer").textContent ?? "", /已到期/);
		assert.doesNotMatch(byTestId("course-atlas-topic-future-mastered").textContent ?? "", /已到期/);

		await click("course-atlas-topic-guided");
		assert.doesNotMatch(
			byTestId("course-atlas-selected-reason").parentElement?.textContent ?? "",
			/已到期|下次复习|到期于/,
		);
		assert.match(byTestId("course-atlas-selected-next").textContent ?? "", /用无提示的检查题独立完成一次/);

		await click("course-atlas-topic-independent");
		assert.doesNotMatch(
			byTestId("course-atlas-selected-reason").parentElement?.textContent ?? "",
			/已到期|下次复习|到期于/,
		);
		assert.match(byTestId("course-atlas-selected-next").textContent ?? "", /变式题验证迁移/);

		await click("course-atlas-topic-due-transfer");
		assert.match(
			byTestId("course-atlas-selected-reason").parentElement?.textContent ?? "",
			/到期于 /,
		);

		await click("course-atlas-topic-future-mastered");
		assert.match(
			byTestId("course-atlas-selected-reason").parentElement?.textContent ?? "",
			/下次复习 /,
		);
		assert.doesNotMatch(
			byTestId("course-atlas-selected-reason").parentElement?.textContent ?? "",
			/到期于 /,
		);
	});

	test("已订正待复习的错题计入未解决汇总，但知识点与详情不标待订正", async () => {
		const snapshot = sampleHomeSnapshot();
		const b2Topic = snapshot.topics.find((topic) => topic.id === "topic-b2")!;
		b2Topic.stage = "independent";
		b2Topic.activeErrors = 0;
		snapshot.plan = [];
		snapshot.openErrorsByCourse = { "course-b": 1 };
		globalThis.fetch = async () => Response.json(snapshot);

		await mountAtlas("course-b");

		const openErrorsSummary = byTestId("course-atlas-open-errors");
		assert.match(openErrorsSummary.textContent ?? "", /未解决错题/);
		assert.match(openErrorsSummary.textContent ?? "", /含待订正和已订正待复习/);
		assert.equal(openErrorsSummary.querySelector("dd")?.textContent, "1");
		assert.match(openErrorsSummary.getAttribute("title") ?? "", /稳定掌握后才算解决/);
		assert.doesNotMatch(byTestId("course-atlas-topic-topic-b2").textContent ?? "", /待订正/);
		assert.doesNotMatch(byTestId("course-atlas-topic-topic-b1").textContent ?? "", /待订正/);
		assert.doesNotMatch(byTestId("course-atlas-topic-topic-b3").textContent ?? "", /待订正/);
		assert.equal(byTestId("course-atlas-selected-title").textContent, "导数的几何意义");
		assert.doesNotMatch(
			byTestId("course-atlas-selected-title").parentElement?.textContent ?? "",
			/待订正/,
		);
	});

	test("课程地图计划链接使用快照预算与当前课程，不串入其他课程或课程默认时长", async () => {
		const snapshot = sampleHomeSnapshot();
		snapshot.minutes = 40;
		snapshot.courses[0]!.minutes = 15;
		snapshot.plan.push({
			topicId: "topic-archived-1",
			title: "牛顿第二定律",
			kind: "review",
			reason: "其他课程任务",
			minutes: 10,
			questionId: "q-other",
		});
		globalThis.fetch = async () => Response.json(snapshot);

		await mountAtlas("course-b");
		assert.deepEqual(
			[...byTestId("course-atlas-plan").querySelectorAll("a")].map((link) => link.getAttribute("href")),
			[
				"/review?topic=topic-b2&question=q-b2&minutes=40&course=course-b",
				"/review?topic=topic-b3&minutes=40&course=course-b",
			],
		);
		assert.equal(
			byTestId("course-atlas-selected-action").getAttribute("href"),
			"/review?topic=topic-b2&question=q-b2&minutes=40&course=course-b",
		);
		assert.equal(
			byTestId("course-atlas-topic-review").getAttribute("href"),
			"/review?topic=topic-b2",
		);
	});

	test("搜索可过滤节点并在 Escape 或清空按钮后恢复，空结果给出下一步", async () => {
		globalThis.fetch = async () => Response.json(sampleHomeSnapshot());
		await mountAtlas("course-b");

		await setInputValue("course-atlas-search", "链式");
		assert.equal(byTestId("course-atlas-filter-count").textContent, "显示 1 / 3");
		assert.ok(queryTestId("course-atlas-topic-topic-b3"));
		assert.equal(queryTestId("course-atlas-topic-topic-b1"), null);

		await setInputValue("course-atlas-search", "没有这个知识点");
		assert.equal(byTestId("course-atlas-filter-count").textContent, "显示 0 / 3");
		assert.match(document.body.textContent ?? "", /没有匹配的知识点/);

		const input = byTestId<HTMLInputElement>("course-atlas-search");
		await act(async () => {
			const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
			Object.defineProperty(event, "key", { value: "Escape" });
			input.dispatchEvent(event);
			await flush();
		});
		assert.equal(byTestId<HTMLInputElement>("course-atlas-search").value, "");
		assert.equal(byTestId("course-atlas-filter-count").textContent, "显示 3 / 3");
		assert.equal(document.activeElement, byTestId("course-atlas-search"));
	});

	test("无效 id 诚实给出课程页与全局图谱入口", async () => {
		globalThis.fetch = async () => Response.json(sampleHomeSnapshot());

		await mountAtlas("missing-course");
		assert.ok(queryTestId("course-atlas-missing"));
		assert.match(byTestId("course-atlas-missing").textContent ?? "", /missing-course/);
		const missingLinks = [...byTestId("course-atlas-missing").querySelectorAll("a")].map((link) =>
			link.getAttribute("href"),
		);
		assert.deepEqual(missingLinks, ["/courses", "/atlas?scope=global"]);
	});

	test("空知识点课程不伪造关系并引导回课程页补充", async () => {
		globalThis.fetch = async () => Response.json(sampleHomeSnapshot());

		await mountAtlas("course-empty");
		assert.ok(queryTestId("course-atlas-empty"));
		assert.equal(
			queryTestId("course-atlas-empty")?.querySelector("a")?.getAttribute("href"),
			"/courses?id=course-empty",
		);
	});

	test("归档课程保留真实关系但暂停练习入口", async () => {
		globalThis.fetch = async () => Response.json(sampleHomeSnapshot());

		await mountAtlas("course-archived");
		assert.equal(byTestId("course-atlas-title").textContent, "已归档的物理课程");
		assert.ok(queryTestId("course-atlas-archived"));
		assert.equal(
			queryTestId("course-atlas-archived")?.querySelector("a")?.getAttribute("href"),
			"/courses?id=course-archived",
		);
		assert.equal(queryTestId("course-atlas-selected-action"), null);
		assert.equal(queryTestId("course-atlas-topic-review"), null);
		assert.match(
			byTestId("course-atlas-selected-next").textContent ?? "",
			/课程已归档，练习入口已暂停/,
		);
	});

	test("加载失败展示服务端错误并可重试，格式异常也不伪装成空课程", async () => {
		let attempt = 0;
		globalThis.fetch = async () => {
			attempt += 1;
			if (attempt === 1) {
				return Response.json({ error: "暂时无法访问学习档案，请稍后重试。" }, { status: 500 });
			}
			if (attempt === 2) {
				return Response.json({ courses: [] });
			}
			return Response.json(sampleHomeSnapshot());
		};

		await mountAtlas("course-b");
		assert.ok(queryTestId("course-atlas-error"));
		assert.deepEqual(
			[...byTestId("course-atlas-error").querySelectorAll("a")].map((link) => link.getAttribute("href")),
			["/courses?id=course-b", "/atlas?scope=global"],
		);
		assert.match(document.body.textContent ?? "", /暂时无法访问学习档案/);
		await click("course-atlas-retry");
		assert.match(document.body.textContent ?? "", /数据格式异常/);
		await click("course-atlas-retry");
		assert.equal(byTestId("course-atlas-title").textContent, "微积分 · 导数基础");
		assert.equal(attempt, 3);
	});

	test("200 点长标题链路仍可搜索并只渲染局部真实关系", async () => {
		const topics: LearningTopic[] = [];
		for (let index = 1; index <= 200; index += 1) {
			const longTail = index === 200 ? "长标题".repeat(99) : "";
			topics.push(
				topic({
					id: `node-${index}`,
					courseId: "course-big",
					title: `知识点 ${index}${longTail ? ` · ${longTail}` : ""}`,
					stage: index === 1 ? "new" : index === 200 ? "guided" : "mastered",
					prerequisites: index === 1 ? [] : [`node-${index - 1}`],
				}),
			);
		}
		const plan: StudyTask[] = [
			{
				topicId: "node-200",
				title: topics[199]!.title,
				kind: "check",
				reason: "抽查检验最后一个知识点",
				minutes: 5,
				questionId: "q-last",
			},
		];
		const snapshot: HomeLearningSnapshot = {
			...sampleHomeSnapshot(),
			courses: [
				{
					id: "course-big",
					title: "两百个知识点的课程",
					goal: "",
					minutes: 25,
					createdAt: Date.UTC(2026, 11, 1),
				},
			],
			topics,
			plan,
			openErrorsByCourse: {},
		};
		globalThis.fetch = async () => Response.json(snapshot);

		await mountAtlas("course-big");
		assert.equal(
			document.querySelectorAll('[data-testid^="course-atlas-topic-node-"]').length,
			200,
		);
		assert.equal(byTestId("course-atlas-selected-title").textContent, topics[199]!.title);
		assert.ok(byTestId("course-atlas-selected-title").textContent!.includes("长标题"));
		assert.ok(queryTestId("course-atlas-prereq-node-199"));
		assert.ok(byTestId("course-atlas-no-successors"));
		assert.equal(
			byTestId("course-atlas-selected-action").getAttribute("href"),
			"/review?topic=node-200&question=q-last&minutes=25&course=course-big",
		);

		await setInputValue("course-atlas-search", "知识点 137");
		assert.equal(byTestId("course-atlas-filter-count").textContent, "显示 1 / 200");
		assert.ok(queryTestId("course-atlas-topic-node-137"));
		assert.equal(queryTestId("course-atlas-topic-node-1"), null);
	});
});
