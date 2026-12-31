import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { parseHTML } from "linkedom";
import type { CourseReport, LearningCommand, LearningSnapshot, LearningTopic } from "../src/core/index.ts";
import {
	courseExamHref,
	coursePackDownloadUrl,
	diffCalendarDays,
	formatExamCountdown,
	groupCoursePracticeQuestions,
	isQuestionPaused,
	isTopicDue,
	learningSnapshotUrl,
	parseDailyMinutes,
	parseTopicsInput,
	resolveSelectedCourseId,
	summarizeCourse,
	topicNextStepLabel,
	topicReviewHref,
} from "../components/huoran/course-helpers.ts";

// 在加载 react-dom 之前准备 linkedom 浏览器环境，确保输入事件、焦点与 history API 可观测。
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
let currentHref = "http://localhost:3000/courses";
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
		if (url != null) {
			const resolved = new URL(String(url), currentHref);
			currentHref = resolved.toString();
			replacedUrls.push(`${resolved.pathname}${resolved.search}${resolved.hash}`);
		}
	},
	pushState(_data: unknown, _unused: string, url?: string | URL | null) {
		if (url != null) {
			const resolved = new URL(String(url), currentHref);
			currentHref = resolved.toString();
			pushedUrls.push(`${resolved.pathname}${resolved.search}${resolved.hash}`);
		}
	},
};

Object.defineProperty(dom.window, "location", { configurable: true, value: mockLocation });
Object.defineProperty(dom.window, "history", { configurable: true, value: mockHistory });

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
const { CourseWorkspace } = await import("../components/huoran/course-workspace.tsx");
const { default: CoursesPage } = await import("../app/courses/page.tsx");
const courseHelpers = await import("../components/huoran/course-helpers.ts");

const originalFetch = globalThis.fetch;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement | undefined;

function emptySnapshot(): LearningSnapshot {
	return {
		courses: [],
		topics: [],
		questions: [],
		mistakes: [],
		plan: [],
		minutes: 25,
		date: "2026-12-27",
		stats: {
			masteredToday: 0,
			masteredWeek: 0,
			correctedToday: 0,
			due: 0,
			openErrors: 0,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

function sampleSnapshot(): LearningSnapshot {
	const pastDue = Date.UTC(2026, 11, 20, 8, 0, 0);
	return {
		courses: [
			{
				id: "course-a",
				title: "线性代数基础",
				goal: "掌握矩阵乘法与秩的核心判断",
				examDate: "2027-01-10",
				minutes: 30,
				createdAt: Date.UTC(2026, 11, 1),
				sourceId: "src-linear",
			},
			{
				id: "course-b",
				title: "微积分 · 导数基础",
				goal: "独立完成基础求导与单调性判断",
				examDate: "2027-01-03",
				minutes: 25,
				createdAt: Date.UTC(2026, 11, 5),
			},
		],
		topics: [
			{
				id: "topic-a1",
				courseId: "course-a",
				title: "矩阵乘法",
				stage: "mastered",
				masteredAt: Date.UTC(2026, 11, 15),
				attempts: 4,
				independentCorrect: 4,
				activeErrors: 0,
				reason: "最近 7 天延迟复习独立答对，已稳定掌握。",
				prerequisites: [],
			},
			{
				id: "topic-b1",
				courseId: "course-b",
				title: "平均变化率与瞬时变化率",
				stage: "mastered",
				masteredAt: Date.UTC(2026, 11, 18),
				dueAt: pastDue,
				attempts: 5,
				independentCorrect: 4,
				activeErrors: 0,
				reason: "已通过基础题与变式题验证，稳定掌握。",
				prerequisites: [],
			},
			{
				id: "topic-b2",
				courseId: "course-b",
				title: "导数的几何意义",
				stage: "guided",
				dueAt: pastDue,
				attempts: 3,
				independentCorrect: 1,
				activeErrors: 1,
				reason: "曾在切线斜率题上混淆割线与切线，需先修复错题再做变式。",
				prerequisites: ["topic-b1"],
			},
			{
				id: "topic-b3",
				courseId: "course-b",
				title: "链式法则",
				stage: "new",
				attempts: 0,
				independentCorrect: 0,
				activeErrors: 0,
				reason: "尚未作答，建议先巩固前置知识点「导数的几何意义」。",
				prerequisites: ["topic-b1", "topic-b2"],
			},
		],
		questions: [
			{
				id: "q-b1",
				topicId: "topic-b1",
				prompt: "瞬时速度如何由平均速度取极限得到？",
				options: ["Δt→0 的极限", "Δt→∞ 的极限", "位移乘时间", "斜率相加"],
				source: "course",
				hasHint: true,
			},
			{
				id: "q-b2",
				topicId: "topic-b2",
				prompt: "函数在一点的导数在图像上对应什么？",
				options: ["切线斜率", "曲线长度", "面积", "截距"],
				source: "course",
				hasHint: true,
			},
		],
		mistakes: [],
		plan: [],
		minutes: 25,
		date: "2026-12-27",
		stats: {
			masteredToday: 1,
			masteredWeek: 2,
			correctedToday: 0,
			due: 1,
			openErrors: 1,
			delayedCorrect: 2,
			delayedTotal: 2,
		},
	};
}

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
	const el = byTestId<HTMLInputElement | HTMLTextAreaElement>(id);
	const proto =
		el.tagName === "TEXTAREA"
			? dom.window.HTMLTextAreaElement.prototype
			: dom.window.HTMLInputElement.prototype;
	await act(async () => {
		Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
}

async function submitForm(formTestId: string) {
	const form = byTestId(formTestId);
	const formEl = form.tagName === "FORM" ? form : form.querySelector("form");
	assert.ok(formEl, `expected <form> inside ${formTestId}`);
	await act(async () => {
		formEl.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
	});
}

async function pressEscape(target: Element) {
	const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "key", { value: "Escape" });
	await act(async () => {
		target.dispatchEvent(event);
		await flush();
	});
}

async function backTo(href: string) {
	setWindowUrl(href);
	await act(async () => {
		dom.window.dispatchEvent(new dom.window.Event("popstate"));
		await flush();
	});
}

async function mountWorkspace(props: {
	initialCourseId?: string;
	initialExamDate?: string | null;
	timeZone?: string;
} = {}) {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(
			<CourseWorkspace
				timeZone={props.timeZone ?? "Asia/Shanghai"}
				initialCourseId={props.initialCourseId}
				initialExamDate={props.initialExamDate}
			/>,
		);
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
	replacedUrls.length = 0;
	pushedUrls.length = 0;
	setWindowUrl("http://localhost:3000/courses");
	globalThis.fetch = originalFetch;
});

describe("course-helpers pure contract", () => {
	test("按行解析知识点并过滤空白行，不篡改原顺序与文案", () => {
		assert.deepEqual(
			parseTopicsInput("\n  平均变化率  \r\n\n导数的几何意义\n   \n链式法则 "),
			["平均变化率", "导数的几何意义", "链式法则"],
		);
		assert.deepEqual(parseTopicsInput("   \n\t "), []);
	});

	test("校验每日学习时长并拒绝非法输入反例", () => {
		assert.equal(parseDailyMinutes("25"), 25);
		assert.equal(parseDailyMinutes("5"), 5);
		assert.equal(parseDailyMinutes("480"), 480);
		assert.equal(parseDailyMinutes("0"), null);
		assert.equal(parseDailyMinutes("4"), null);
		assert.equal(parseDailyMinutes("481"), null);
		assert.equal(parseDailyMinutes("25.5"), null);
		assert.equal(parseDailyMinutes(""), null);
		assert.equal(parseDailyMinutes("abc"), null);
	});

	test("日历天数计算与 URL 契约编码准确", () => {
		assert.equal(diffCalendarDays("2026-12-27", "2027-01-03"), 7);
		assert.equal(diffCalendarDays("2026-12-27", "2026-12-27"), 0);
		assert.equal(diffCalendarDays("2026-12-27", "2026-12-25"), -2);
		assert.equal(diffCalendarDays("2026-12-27", "2026-02-30"), null);
		assert.equal(formatExamCountdown(undefined, "2026-12-27"), "未设考试日期");
		assert.equal(formatExamCountdown("2026-12-27", "2026-12-27"), "2026-12-27（今天）");
		assert.equal(formatExamCountdown("2027-01-03", "2026-12-27"), "2027-01-03（还有 7 天）");

		assert.equal(learningSnapshotUrl("Asia/Shanghai"), "/api/huoran/learning?timeZone=Asia%2FShanghai");
		assert.equal(
			learningSnapshotUrl("Asia/Shanghai", "all"),
			"/api/huoran/learning?timeZone=Asia%2FShanghai&scope=all",
		);
		assert.equal(coursePackDownloadUrl("calc/1"), "/api/huoran/learning/pack?courseId=calc%2F1");
		assert.equal(topicReviewHref("topic 1"), "/review?topic=topic%201");
		assert.equal(courseExamHref("course+1"), "/review?mode=exam&course=course%2B1");

		const courses = sampleSnapshot().courses;
		assert.equal(resolveSelectedCourseId(courses, "course-b", "course-a"), "course-b");
		assert.equal(resolveSelectedCourseId(courses, "missing", "course-b"), "course-b");
		assert.equal(resolveSelectedCourseId(courses, "missing", "missing"), "course-a");
		assert.equal(resolveSelectedCourseId([], "course-a", "course-a"), null);

		const archivedCourses = [
			{ ...courses[0]!, archivedAt: Date.UTC(2026, 11, 20) },
			courses[1]!,
		];
		const split = courseHelpers.splitCourses(archivedCourses);
		assert.deepEqual(split.active.map((course) => course.id), ["course-b"]);
		assert.deepEqual(split.archived.map((course) => course.id), ["course-a"]);
		assert.equal(courseHelpers.isCourseArchived(archivedCourses[0]!), true);
		assert.equal(courseHelpers.isCourseArchived(courses[1]!), false);
		assert.equal(resolveSelectedCourseId(archivedCourses, "missing", "missing"), "course-b");
		assert.equal(resolveSelectedCourseId(archivedCourses, "course-a", null), "course-a");
		assert.equal(resolveSelectedCourseId(archivedCourses, null, "course-a"), "course-a");
		assert.equal(
			resolveSelectedCourseId(
				[{ ...courses[0]!, archivedAt: Date.UTC(2026, 11, 20) }],
				"missing",
				"missing",
			),
			"course-a",
		);
	});

	test("到期汇总只认真实延迟复习，短时学习阶段与错题给出真实下一步", () => {
		const course = sampleSnapshot().courses[1]!;
		const now = Date.now();
		const topics: LearningTopic[] = [
			{ id: "mastered-due", courseId: course.id, title: "掌握到期", stage: "mastered", dueAt: now - 2_000, attempts: 2, independentCorrect: 2, activeErrors: 0, reason: "", prerequisites: [] },
			{ id: "transfer-future", courseId: course.id, title: "迁移未到期", stage: "transfer", dueAt: now + 60_000, attempts: 2, independentCorrect: 2, activeErrors: 0, reason: "", prerequisites: [] },
			{ id: "guided-short", courseId: course.id, title: "引导短时", stage: "guided", dueAt: now - 1_000, attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "", prerequisites: [] },
			{ id: "independent-short", courseId: course.id, title: "独立短时", stage: "independent", dueAt: now - 1_000, attempts: 2, independentCorrect: 1, activeErrors: 0, reason: "", prerequisites: [] },
			{ id: "guided-error", courseId: course.id, title: "引导错题", stage: "guided", dueAt: now - 1_000, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "", prerequisites: [] },
			{ id: "transfer-error", courseId: course.id, title: "迁移错题", stage: "transfer", dueAt: now - 1_000, attempts: 2, independentCorrect: 1, activeErrors: 1, reason: "", prerequisites: [] },
		];
		const summary = summarizeCourse(course, topics, [], [], "2026-12-27", now);
		assert.equal(summary.totalTopics, 6);
		assert.equal(summary.masteredCount, 1);
		assert.equal(summary.dueCount, 1);
		assert.equal(summary.openErrorCount, 2);
		assert.equal(isTopicDue(topics[0]!, now), true);
		assert.equal(isTopicDue(topics[1]!, now), false, "未来延迟复习尚未到期");
		assert.equal(isTopicDue(topics[2]!, now), false, "guided 短时步骤不算到期复习");
		assert.equal(isTopicDue(topics[3]!, now), false, "independent 短时步骤不算到期复习");
		assert.equal(isTopicDue(topics[4]!, now), false, "待订正错题不混入到期");
		assert.equal(isTopicDue(topics[5]!, now), false, "待订正错题不混入到期");
		assert.equal(topicNextStepLabel(topics[0]!, now), "复习到期");
		assert.equal(topicNextStepLabel(topics[1]!, now), "进入练习");
		assert.equal(topicNextStepLabel(topics[2]!, now), "独立检查");
		assert.equal(topicNextStepLabel(topics[3]!, now), "变式检验");
		assert.equal(topicNextStepLabel(topics[4]!, now), "修复错题");
		assert.equal(topicNextStepLabel(topics[5]!, now), "修复错题");
	});
});

async function withPublicDemoEnv<T>(enabled: boolean, run: () => Promise<T>): Promise<T> {
	const saved = {
		LH_PUBLIC_DEMO: process.env.LH_PUBLIC_DEMO,
		VERCEL: process.env.VERCEL,
		VERCEL_ENV: process.env.VERCEL_ENV,
	};
	delete process.env.VERCEL;
	delete process.env.VERCEL_ENV;
	if (enabled) process.env.LH_PUBLIC_DEMO = "1";
	else delete process.env.LH_PUBLIC_DEMO;
	try {
		return await run();
	} finally {
		for (const [key, prev] of Object.entries(saved)) {
			if (prev === undefined) delete process.env[key];
			else process.env[key] = prev;
		}
	}
}

describe("CoursesPage server route contract", () => {
	test("使用 HuoranPageShell active=/courses 并透传 /courses?id=xxx 给 CourseWorkspace", async () => {
		await withPublicDemoEnv(false, async () => {
			const element = await CoursesPage({
				searchParams: Promise.resolve({ id: "course-b" }),
			});
			assert.equal(element.props.active, "/courses");
			const child = element.props.children as React.ReactElement<{ initialCourseId?: string }>;
			assert.equal(child.props.initialCourseId, "course-b");
		});
	});

	test("examDate 仅与单一 id 一起透传，重复或未知参数下发显式忽略标记", async () => {
		await withPublicDemoEnv(false, async () => {
			const valid = await CoursesPage({
				searchParams: Promise.resolve({ id: "course-a", examDate: "2027-01-20" }),
			});
			const validChild = valid.props.children as React.ReactElement<{
				initialCourseId?: string;
				initialExamDate?: string | null;
			}>;
			assert.equal(validChild.props.initialCourseId, "course-a");
			assert.equal(validChild.props.initialExamDate, "2027-01-20");

			const duplicate = await CoursesPage({
				searchParams: Promise.resolve({
					id: "course-a",
					examDate: ["2027-01-20", "2027-01-21"],
				}),
			});
			const duplicateChild = duplicate.props.children as React.ReactElement<{
				initialExamDate?: string | null;
			}>;
			assert.equal(duplicateChild.props.initialExamDate, null);

			const unknown = await CoursesPage({
				searchParams: Promise.resolve({ id: "course-a", examDate: "2027-01-20", foo: "bar" }),
			});
			const unknownChild = unknown.props.children as React.ReactElement<{
				initialExamDate?: string | null;
			}>;
			assert.equal(unknownChild.props.initialExamDate, null);
		});
	});

	test("公开示范模式下（LH_PUBLIC_DEMO=1）在读取 searchParams 前重定向到 /demo", async () => {
		await withPublicDemoEnv(true, async () => {
			let awaited = false;
			const guardedSearch = new Proxy(Promise.resolve({ id: "course-b" }), {
				get(target, prop, receiver) {
					if (prop === "then") awaited = true;
					const member = Reflect.get(target, prop, receiver);
					return typeof member === "function" ? member.bind(target) : member;
				},
			});
			await assert.rejects(
				() => CoursesPage({ searchParams: guardedSearch }),
				(error: unknown) => {
					assert.ok(error instanceof Error);
					assert.equal(error.message, "NEXT_REDIRECT");
					assert.equal((error as Error & { digest?: string }).digest, "NEXT_REDIRECT;replace;/demo;307;");
					return true;
				},
			);
			assert.equal(awaited, false, "公开示范模式下应在解析 searchParams 之前拦截重定向");
		});
	});
});

describe("CourseWorkspace UI interactions", () => {
	test("空态展示关联工作区入口，并可免配置通过 continue-course 新建内置导数课程", async () => {
		let current = emptySnapshot();
		const getUrls: string[] = [];
		const commands: LearningCommand[] = [];
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				getUrls.push(url);
				return Response.json(current);
			}
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			commands.push(body);
			if (body.action === "continue-course" && body.pack === "calculus") {
				current = sampleSnapshot();
				return Response.json({ courseId: "course-b", courseState: "created" });
			}
			return Response.json({ error: "unexpected" }, { status: 400 });
		};

		await mountWorkspace();

		assert.equal(getUrls[0], "/api/huoran/learning?timeZone=Asia%2FShanghai&scope=all");
		assert.ok(queryTestId("course-empty-state"));
		assert.match(document.body.textContent ?? "", /还没有课程/);
		assert.ok(!document.body.textContent!.includes("真实作答证据"));
		assert.ok(!document.body.textContent!.includes("把整门课拆成知识点清单"));
		assert.equal(document.querySelectorAll('[data-testid="course-empty-start-calculus"]').length, 1);
		// 链接资料 /materials、讲义、地图、记忆均应就绪。
		assert.equal(byTestId("course-link-materials").getAttribute("href"), "/materials");
		assert.equal(byTestId("course-link-handbooks").getAttribute("href"), "/handbooks");
		assert.equal(byTestId("course-link-atlas").getAttribute("href"), "/atlas");
		assert.equal(byTestId("course-link-memory").getAttribute("href"), "/memory");

		await click("course-empty-start-calculus");

		assert.deepEqual(commands, [{ action: "continue-course", pack: "calculus" }]);
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.match(byTestId("course-status-banner").textContent ?? "", /已新建/);
		assert.equal(replacedUrls.at(-1), "/courses?id=course-b");
	});

	test("重复点击内置导数课程通过 continue-course 打开同一门在学课程，且文件/JSON 导入仍用 import", async () => {
		const snapshot = sampleSnapshot();
		const commands: LearningCommand[] = [];
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			commands.push(body);
			if (body.action === "continue-course" && body.pack === "calculus") {
				return Response.json({ courseId: "course-b", courseState: "active" });
			}
			if (body.action === "import") {
				snapshot.courses.push({
					id: "course-imported-json",
					title: "导入的离散数学",
					goal: "掌握图论基础",
					minutes: 20,
					createdAt: Date.UTC(2026, 11, 27),
				});
				return Response.json({ courseId: "course-imported-json" });
			}
			return Response.json({ error: "unexpected" }, { status: 400 });
		};

		await mountWorkspace({ initialCourseId: "course-a" });
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");

		// 第一次从顶部按钮触发 continue-course：切到已在学的导数课，提示区分「已在学」而非「已新建」。
		await click("course-start-calculus-header");
		assert.deepEqual(commands, [{ action: "continue-course", pack: "calculus" }]);
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.match(byTestId("course-status-banner").textContent ?? "", /已在学/);
		assert.doesNotMatch(byTestId("course-status-banner").textContent ?? "", /已新建|已归档/);
		assert.equal(replacedUrls.at(-1), "/courses?id=course-b");

		// 第二次重复点击仍打开同一门课，不产生重复副本。
		await click("course-start-calculus-header");
		assert.equal(commands.length, 2);
		assert.deepEqual(commands[1], { action: "continue-course", pack: "calculus" });
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(document.querySelectorAll('[data-testid^="course-item-"]').length, 2);

		// 反例对照：手工 JSON 课程包导入仍走 action: "import"，绝不改走 continue-course。
		await click("course-open-import");
		await setInputValue(
			"course-import-textarea",
			JSON.stringify({ course: { title: "导入的离散数学" }, topics: ["图论"] }),
		);
		await submitForm("course-import-form");
		assert.equal(commands[2]?.action, "import");
		assert.equal(byTestId("course-detail-title").textContent, "导入的离散数学");
	});

	test("内置导数课程已归档时点击 continue-course 不自动恢复，选中并直接展示与聚焦恢复按钮", async () => {
		const snapshot = sampleSnapshot();
		snapshot.courses.find((course) => course.id === "course-b")!.archivedAt = Date.UTC(
			2026,
			11,
			22,
			8,
			0,
			0,
		);
		const commands: LearningCommand[] = [];
		const scrolledTargets: Element[] = [];
		const originalScroll = dom.window.HTMLElement.prototype.scrollIntoView;
		dom.window.HTMLElement.prototype.scrollIntoView = function (this: Element) {
			scrolledTargets.push(this);
		};

		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			commands.push(body);
			if (body.action === "continue-course" && body.pack === "calculus") {
				return Response.json({ courseId: "course-b", courseState: "archived" });
			}
			if (body.action === "archive" && body.courseId === "course-b" && body.archived === false) {
				delete snapshot.courses.find((course) => course.id === "course-b")!.archivedAt;
				return Response.json({ courseId: "course-b" });
			}
			return Response.json({ error: "unexpected" }, { status: 400 });
		};

		try {
			await mountWorkspace({ initialCourseId: "course-a" });
			assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");

			await click("course-start-calculus-header");

			// 只发了一次 continue-course，绝不擅自调用 archive 恢复。
			assert.deepEqual(commands, [{ action: "continue-course", pack: "calculus" }]);
			assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
			assert.equal(replacedUrls.at(-1), "/courses?id=course-b");
			assert.match(byTestId("course-status-banner").textContent ?? "", /已归档/);
			assert.match(byTestId("course-status-banner").textContent ?? "", /未自动恢复/);
			assert.ok(queryTestId("course-archived-notice"));
			const restoreBtn = byTestId<HTMLButtonElement>("course-detail-restore");
			assert.equal(document.activeElement, restoreBtn, "归档态应直接把焦点交给恢复按钮");
			assert.ok(
				scrolledTargets.some(
					(el) => el === queryTestId("course-archived-notice") || el === restoreBtn,
				),
				"归档态应把恢复区域滚入视口确保可见",
			);

			// 仅在用户主动点击恢复按钮后才恢复课程。
			await click("course-detail-restore");
			assert.deepEqual(commands[1], { action: "archive", courseId: "course-b", archived: false });
			assert.equal(queryTestId("course-archived-notice"), null);
			assert.equal(byTestId("course-item-course-b").getAttribute("aria-current"), "true");
		} finally {
			dom.window.HTMLElement.prototype.scrollIntoView = originalScroll;
		}
	});

	test("内置导数课程 continue-course 网络失败可重试、防双击且卸载中止请求", async () => {
		const snapshot = sampleSnapshot();
		let postCalls = 0;
		let capturedSignal: AbortSignal | undefined;
		let resolvePending!: (response: Response) => void;
		let mode: "network-error" | "pending" = "network-error";

		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			postCalls += 1;
			capturedSignal = init?.signal ?? undefined;
			if (mode === "network-error") {
				throw new Error("connection lost");
			}
			return new Promise<Response>((resolve) => {
				resolvePending = resolve;
			});
		};

		await mountWorkspace({ initialCourseId: "course-a" });
		await click("course-start-calculus-header");
		assert.equal(postCalls, 1);
		assert.match(byTestId("course-error-banner").textContent ?? "", /网络连接失败/);
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");

		// 重试期间连点只发一次请求，卸载立即 abort。
		mode = "pending";
		const headerBtn = byTestId<HTMLButtonElement>("course-start-calculus-header");
		await act(async () => {
			headerBtn.click();
			headerBtn.click();
		});
		assert.equal(postCalls, 2, "防双击：在途请求期间只允许发出一次 continue-course");
		assert.equal(headerBtn.disabled, true);
		assert.equal(capturedSignal?.aborted, false);

		await act(async () => {
			root!.unmount();
		});
		root = undefined;
		assert.equal(capturedSignal?.aborted, true, "卸载时应中止在途 continue-course 请求");
		resolvePending(Response.json({ courseId: "course-b", courseState: "active" }));
		await flush();
	});

	test("支持 /courses?id=xxx 初始选中、展示前置关系与真实进度理由、进入 /review 与导出 JSON", async () => {
		setWindowUrl("http://localhost:3000/courses?id=course-b");
		const snapshot = sampleSnapshot();
		globalThis.fetch = async () => Response.json(snapshot);

		await mountWorkspace({ initialCourseId: "course-b" });

		assert.equal(document.body.querySelector("h1")?.textContent, "课程");
		assert.ok(
			document.body.textContent!.includes("共 2 门课程 · 今日到期 1 个知识点 · 未解决错题 1 道"),
			"页头应直接显示实际学习状态",
		);
		const headerSummary = byTestId("course-header-summary");
		assert.match(
			headerSummary.getAttribute("title") ?? "",
			/含待订正和已订正待复习/,
			"页头未解决错题应说明包含已订正待复习的错题",
		);
		assert.match(headerSummary.textContent ?? "", /（未解决错题含待订正和已订正待复习）/);
		assert.ok(!document.body.textContent!.includes("真实作答证据"));
		assert.ok(!document.body.textContent!.includes("课程与学习路径"));
		assert.ok(!document.body.textContent!.includes("知识点与前置关系"));
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(byTestId("course-item-course-b").getAttribute("aria-current"), "true");
		assert.equal(byTestId("course-link-atlas").getAttribute("href"), "/atlas?course=course-b");
		assert.equal(byTestId("course-detail-progress").textContent, "1 / 3 个知识点");
		assert.equal(byTestId("course-detail-minutes").textContent, "25 分钟 / 天");
		assert.match(byTestId("course-detail-exam-date").textContent ?? "", /2027-01-03（还有 7 天）/);
		assert.equal(byTestId("course-exam-link").getAttribute("href"), "/review?mode=exam&course=course-b");
		assert.equal(
			byTestId("course-export-pack").getAttribute("href"),
			"/api/huoran/learning/pack?courseId=course-b",
		);

		// 知识点展示真实阶段、理由与前置关系。
		assert.match(byTestId("topic-stage-topic-b2").textContent ?? "", /引导下完成/);
		assert.match(byTestId("topic-reason-topic-b2").textContent ?? "", /切线斜率/);
		// mastered 且无错题的真实延迟复习展示到期；guided 错题不走“已到期复习”。
		assert.match(byTestId("course-topic-row-topic-b1").textContent ?? "", /已到期复习/);
		assert.match(byTestId("topic-review-topic-b1").textContent ?? "", /复习到期/);
		assert.match(byTestId("course-topic-row-topic-b2").textContent ?? "", /待订正 1/);
		assert.doesNotMatch(byTestId("course-topic-row-topic-b2").textContent ?? "", /(^|[^待])错题 1/);
		assert.doesNotMatch(byTestId("course-topic-row-topic-b2").textContent ?? "", /已到期复习|下次复习/);
		assert.match(byTestId("topic-review-topic-b2").textContent ?? "", /修复错题/);
		assert.match(byTestId("topic-prerequisites-topic-b3").textContent ?? "", /平均变化率与瞬时变化率/);
		assert.match(byTestId("topic-prerequisites-topic-b3").textContent ?? "", /导数的几何意义/);
		assert.match(byTestId("topic-prerequisites-topic-b3").textContent ?? "", /尚有 1 项前置未稳定掌握/);

		// 有题知识点可直达 /review?topic=xxx，无题知识点不渲染虚假练习链接而提供按需出题。
		assert.equal(byTestId("topic-review-topic-b2").getAttribute("href"), "/review?topic=topic-b2");
		assert.equal(queryTestId("topic-review-topic-b3"), null);
		assert.ok(queryTestId("topic-generate-topic-b3"));

		// 点击前置知识点芯片能定位并聚焦到对应知识点行。
		const prereqBtn = byTestId("topic-prerequisites-topic-b3").querySelector("button");
		assert.ok(prereqBtn);
		await act(async () => {
			prereqBtn.click();
		});
		assert.equal(document.activeElement, byTestId("course-topic-row-topic-b1"));

		// 切换到另一门课程时写入历史并同步地址栏 ?id=。
		await click("course-item-course-a");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(byTestId("course-link-atlas").getAttribute("href"), "/atlas?course=course-a");
		assert.equal(byTestId("course-source-material-link").getAttribute("href"), "/materials?id=src-linear");
		assert.equal(pushedUrls.at(-1), "/courses?id=course-a");
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");
	});

	test("知识点列表只对真实延迟复习显示日期与到期，并保留短时阶段下一步", async () => {
		const snapshot = sampleSnapshot();
		const now = Date.now();
		snapshot.topics = snapshot.topics.filter((topic) => topic.courseId !== "course-b");
		const topics: LearningTopic[] = [
			{ id: "due-transfer", courseId: "course-b", title: "迁移到期", stage: "transfer", dueAt: now - 2_000, attempts: 2, independentCorrect: 2, activeErrors: 0, reason: "延迟复习到期", prerequisites: [] },
			{ id: "future-mastered", courseId: "course-b", title: "掌握未到期", stage: "mastered", dueAt: now + 5 * 86_400_000, attempts: 3, independentCorrect: 3, activeErrors: 0, reason: "等待延迟复习", prerequisites: [] },
			{ id: "guided-short", courseId: "course-b", title: "引导短时", stage: "guided", dueAt: now - 1_000, attempts: 1, independentCorrect: 0, activeErrors: 0, reason: "下一步独立检查", prerequisites: [] },
			{ id: "independent-short", courseId: "course-b", title: "独立短时", stage: "independent", dueAt: now - 1_000, attempts: 2, independentCorrect: 1, activeErrors: 0, reason: "下一步变式", prerequisites: [] },
			{ id: "guided-error", courseId: "course-b", title: "引导错题", stage: "guided", dueAt: now - 1_000, attempts: 1, independentCorrect: 0, activeErrors: 1, reason: "先订正错题", prerequisites: [] },
		];
		snapshot.topics.push(...topics);
		snapshot.questions = topics.map((topic) => ({
			id: `q-${topic.id}`,
			topicId: topic.id,
			prompt: `${topic.title}练习`,
			options: ["A", "B"],
			source: "course" as const,
			hasHint: true,
		}));
		globalThis.fetch = async () => Response.json(snapshot);

		await mountWorkspace({ initialCourseId: "course-b" });

		assert.match(byTestId("course-topic-row-due-transfer").textContent ?? "", /已到期复习/);
		assert.match(byTestId("topic-review-due-transfer").textContent ?? "", /复习到期/);

		assert.match(byTestId("course-topic-row-future-mastered").textContent ?? "", /下次复习 /);
		assert.doesNotMatch(byTestId("course-topic-row-future-mastered").textContent ?? "", /已到期复习/);
		assert.match(byTestId("topic-review-future-mastered").textContent ?? "", /进入练习/);

		for (const id of ["guided-short", "independent-short", "guided-error"]) {
			assert.doesNotMatch(
				byTestId(`course-topic-row-${id}`).textContent ?? "",
				/已到期复习|下次复习/,
			);
		}
		assert.match(byTestId("topic-review-guided-short").textContent ?? "", /独立检查/);
		assert.match(byTestId("topic-review-independent-short").textContent ?? "", /变式检验/);
		assert.match(byTestId("course-topic-row-guided-error").textContent ?? "", /待订正 1/);
		assert.doesNotMatch(byTestId("course-topic-row-guided-error").textContent ?? "", /(^|[^待])错题 1/);
		assert.match(byTestId("topic-review-guided-error").textContent ?? "", /修复错题/);

		const attentionTab = [...document.querySelectorAll('[role="group"] button')].find(
			(el) => el.textContent?.includes("待处理"),
		) as HTMLButtonElement | undefined;
		assert.ok(attentionTab);
		const markerSelector = "[data-study-selection-marker]";
		assert.equal(document.querySelectorAll(markerSelector).length, 1);
		assert.equal(document.querySelector(markerSelector)?.parentElement?.getAttribute("aria-pressed"), "true");
		assert.equal(attentionTab.querySelector(markerSelector), null);
		assert.equal(attentionTab.textContent?.replace(/\s+/g, ""), "待处理2");
		assert.equal(
			attentionTab.getAttribute("title"),
			"包含待订正错题或已到期复习的知识点",
		);
		await act(async () => {
			attentionTab.click();
			await flush();
		});
		assert.equal(attentionTab.getAttribute("aria-pressed"), "true");
		assert.equal(attentionTab.querySelector(markerSelector)?.getAttribute("aria-hidden"), "true");
		assert.equal(document.querySelectorAll(markerSelector).length, 1);
		assert.ok(queryTestId("course-topic-row-due-transfer"));
		assert.ok(queryTestId("course-topic-row-guided-error"));
		assert.equal(queryTestId("course-topic-row-guided-short"), null);
		assert.equal(queryTestId("course-topic-row-independent-short"), null);
		assert.equal(queryTestId("course-topic-row-future-mastered"), null);
	});

	test("已订正待复习的错题只在汇总显示未解决，知识点行不标待订正，且不自行扣减归档统计", async () => {
		const now = Date.now();
		const snapshot = sampleSnapshot();
		const b2Topic = snapshot.topics.find((topic) => topic.id === "topic-b2")!;
		b2Topic.stage = "independent";
		b2Topic.activeErrors = 0;
		b2Topic.reason = "已独立订正，等待后续复习巩固。";

		const qB2 = snapshot.questions.find((question) => question.id === "q-b2")!;
		const wrongAttempt = {
			id: "att-b2-wrong",
			at: now - 120_000,
			questionId: "q-b2",
			topicId: "topic-b2",
			choice: 1,
			answer: 0,
			correct: false,
			assistance: "none" as const,
			kind: "practice" as const,
			explanation: "订正后仍需及时复习。",
		};
		const correctedAttempt = {
			...wrongAttempt,
			id: "att-b2-corrected",
			at: now - 60_000,
			choice: 0,
			correct: true,
		};

		snapshot.courses.push({
			id: "course-archived",
			title: "已归档课程",
			goal: "",
			minutes: 15,
			createdAt: Date.UTC(2026, 11, 2),
			archivedAt: Date.UTC(2026, 11, 20),
		});
		snapshot.topics.push({
			id: "topic-archived",
			courseId: "course-archived",
			title: "归档知识点",
			stage: "independent",
			attempts: 2,
			independentCorrect: 2,
			activeErrors: 0,
			reason: "已独立订正，等待后续复习巩固。",
			prerequisites: [],
		});
		const qArchived = {
			id: "q-archived",
			topicId: "topic-archived",
			prompt: "归档练习题",
			options: ["A", "B"],
			source: "course" as const,
			hasHint: false,
		};
		snapshot.questions.push(qArchived);
		const archivedWrongAttempt = {
			...wrongAttempt,
			id: "att-archived-wrong",
			questionId: "q-archived",
			topicId: "topic-archived",
		};
		snapshot.mistakes = [
			{ question: qB2, attempt: wrongAttempt, history: [wrongAttempt, correctedAttempt] },
			{ question: qArchived, attempt: archivedWrongAttempt, history: [archivedWrongAttempt] },
		];
		// scope=all 服务端统计已包含归档；前端必须直接展示，不得按在学课程自行相减。
		snapshot.stats.openErrors = 2;
		snapshot.stats.correctedToday = 1;
		globalThis.fetch = async () => Response.json(snapshot);

		await mountWorkspace({ initialCourseId: "course-b" });

		const header = byTestId("course-header-summary");
		assert.match(header.textContent ?? "", /未解决错题 2 道（含已归档）/);
		assert.doesNotMatch(header.textContent ?? "", /未解决错题 1 道/);
		assert.match(header.getAttribute("title") ?? "", /含待订正和已订正待复习/);
		assert.match(header.getAttribute("title") ?? "", /并包含已归档课程的未解决错题/);

		const activeCourse = byTestId("course-item-course-b");
		assert.match(activeCourse.textContent ?? "", /未解决错题 1/);
		assert.match(activeCourse.textContent ?? "", /含待订正和已订正待复习/);
		const detailPending = byTestId("course-detail-pending");
		assert.match(detailPending.textContent ?? "", /未解决错题 1/);
		assert.match(detailPending.textContent ?? "", /未解决错题含待订正和已订正待复习/);
		assert.doesNotMatch(byTestId("course-topic-row-topic-b2").textContent ?? "", /待订正/);

		await click("course-archived-item-course-archived");
		assert.equal(byTestId("course-detail-title").textContent, "已归档课程");
		assert.match(byTestId("course-header-summary").textContent ?? "", /未解决错题 2 道（含已归档）/);
		assert.match(byTestId("course-detail-pending").textContent ?? "", /未解决错题 1/);
		assert.doesNotMatch(byTestId("course-topic-row-topic-archived").textContent ?? "", /待订正/);
	});

	test("知识点仅凭可信 materialRef 显示看原文链接，旧数据或仅有 citation 不猜测链接", async () => {
		const snapshot = sampleSnapshot();
		Object.assign(snapshot.topics[0]!, {
			materialRef: { id: "mat-linear", line: 12, page: 3, revision: "rev_lin_2" },
			citation: "线性代数讲义第 3 页",
		});
		Object.assign(snapshot.topics[1]!, {
			citation: "微积分讲义第 2 章",
			materialRef: { id: "mat-missing-rev", line: 4 },
		});
		globalThis.fetch = async () => Response.json(snapshot);

		await mountWorkspace({ initialCourseId: "course-a" });

		const sourceLink = byTestId("topic-material-link-topic-a1");
		assert.equal(sourceLink.tagName, "A", "看原文必须是可键盘聚焦的原生链接");
		assert.match(sourceLink.textContent ?? "", /看原文/);
		assert.equal(
			sourceLink.getAttribute("href"),
			"/materials?id=mat-linear&line=12&page=3&revision=rev_lin_2",
		);
		assert.equal(
			byTestId("course-source-material-link").getAttribute("href"),
			"/materials?id=src-linear",
			"课程详情关联资料链接直接打开对应 id",
		);

		await click("course-item-course-b");
		assert.equal(queryTestId("topic-material-link-topic-b1"), null, "缺少 revision 或仅 citation 不得生成链接");
		assert.ok(!byTestId("course-topic-row-topic-b1").textContent!.includes("看原文"));
	});

	test("无题知识点按需生成：失败时展示错误反例，重试成功后立即出现 /review?topic= 入口", async () => {
		const snapshot = sampleSnapshot();
		let generateCalls = 0;
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			assert.deepEqual(body, { action: "generate", topicId: "topic-b3" });
			generateCalls += 1;
			if (generateCalls === 1) {
				return Response.json({ error: "当前未配置模型密钥，无法出题" }, { status: 503 });
			}
			snapshot.questions.push({
				id: "q-b3",
				topicId: "topic-b3",
				prompt: "复合函数 f(g(x)) 的导数是什么？",
				options: ["f'(g(x))g'(x)", "f'(x)+g'(x)", "f(g'(x))", "f'(x)g'(x)"],
				source: "generated",
				hasHint: true,
			});
			return Response.json({ questionId: "q-b3" });
		};

		await mountWorkspace({ initialCourseId: "course-b" });
		assert.equal(queryTestId("topic-review-topic-b3"), null);

		// 第一次生成失败：显示行内错误提示，不误出现练习链接。
		await click("topic-generate-topic-b3");
		assert.match(byTestId("topic-error-topic-b3").textContent ?? "", /当前未配置模型密钥/);
		assert.equal(queryTestId("topic-review-topic-b3"), null);

		// 第二次重试成功：刷新快照并出现 /review?topic=topic-b3 入口。
		await click("topic-generate-topic-b3");
		assert.equal(queryTestId("topic-error-topic-b3"), null);
		assert.equal(byTestId("topic-review-topic-b3").getAttribute("href"), "/review?topic=topic-b3");
	});

	test("手动新建课程：校验与服务端失败时保留草稿和错误，成功后自动选中并更新 ?id=", async () => {
		const snapshot = sampleSnapshot();
		const postPayloads: LearningCommand[] = [];
		let attempts = 0;
		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			postPayloads.push(body);
			attempts += 1;
			if (attempts === 1) {
				return Response.json({ error: "同名课程已存在，请换个名称" }, { status: 409 });
			}
			snapshot.courses.push({
				id: "course-phy",
				title: "大学物理 · 电磁学",
				goal: "独立判断楞次定律方向",
				examDate: "2027-02-01",
				minutes: 40,
				createdAt: Date.UTC(2026, 11, 27),
			});
			snapshot.topics.push({
				id: "topic-phy-1",
				courseId: "course-phy",
				title: "磁通量变化",
				stage: "new",
				attempts: 0,
				independentCorrect: 0,
				activeErrors: 0,
				reason: "尚未作答。",
				prerequisites: [],
			});
			return Response.json({ courseId: "course-phy" });
		};

		await mountWorkspace({ initialCourseId: "course-a" });
		await click("course-open-create");

		// 反例：空表单提交拦截，不发网络请求。
		await submitForm("course-create-form");
		assert.equal(postPayloads.length, 0);
		assert.match(byTestId("course-create-error").textContent ?? "", /请填写课程名称/);

		await setInputValue("course-create-title", "大学物理 · 电磁学");
		await setInputValue("course-create-goal", "独立判断楞次定律方向");
		await setInputValue("course-create-exam-date", "2027-02-01");
		await setInputValue("course-create-minutes", "40");
		await setInputValue("course-create-topics", "磁通量变化\n\n法拉第电磁感应定律\n楞次定律");
		assert.equal(byTestId("course-create-topic-count").textContent, "已识别 3 个知识点");

		// 第一次 POST 失败：保留草稿与服务端错误。
		await submitForm("course-create-form");
		assert.match(byTestId("course-create-error").textContent ?? "", /同名课程已存在/);
		assert.equal(byTestId<HTMLInputElement>("course-create-title").value, "大学物理 · 电磁学");
		assert.equal(byTestId<HTMLInputElement>("course-create-goal").value, "独立判断楞次定律方向");
		assert.equal(
			byTestId<HTMLTextAreaElement>("course-create-topics").value,
			"磁通量变化\n\n法拉第电磁感应定律\n楞次定律",
		);

		// 重试成功：自动选中新课程并写入 ?id=course-phy。
		await submitForm("course-create-form");
		assert.deepEqual(postPayloads[1], {
			action: "create",
			course: {
				title: "大学物理 · 电磁学",
				goal: "独立判断楞次定律方向",
				examDate: "2027-02-01",
				minutes: 40,
				topics: ["磁通量变化", "法拉第电磁感应定律", "楞次定律"],
			},
		});
		assert.equal(queryTestId("course-create-form"), null);
		assert.equal(byTestId("course-detail-title").textContent, "大学物理 · 电磁学");
		assert.equal(replacedUrls.at(-1), "/courses?id=course-phy");
	});

	test("编辑目标/考试日期/时长：失败保留草稿，Esc 关闭归还焦点，成功后更新视图", async () => {
		const snapshot = sampleSnapshot();
		let updateAttempts = 0;
		const received: LearningCommand[] = [];
		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			received.push(body);
			updateAttempts += 1;
			if (updateAttempts === 1) {
				return Response.json({ error: "保存失败：磁盘只读" }, { status: 500 });
			}
			if (body.action === "update") {
				const target = snapshot.courses.find((item) => item.id === body.courseId)!;
				target.title = body.title;
				target.goal = body.goal;
				target.examDate = body.examDate;
				target.minutes = body.minutes;
			}
			return Response.json({ courseId: "course-a" });
		};

		await mountWorkspace({ initialCourseId: "course-a" });
		await click("course-edit-toggle");
		await setInputValue("course-edit-goal", "两周内把特征值与秩题型全部过关");
		await setInputValue("course-edit-exam-date", "2027-01-20");
		await setInputValue("course-edit-minutes", "45");

		// 失败时保留错误和已编辑草稿。
		await submitForm("course-edit-form");
		assert.match(byTestId("course-edit-error").textContent ?? "", /磁盘只读/);
		assert.equal(byTestId<HTMLInputElement>("course-edit-goal").value, "两周内把特征值与秩题型全部过关");
		assert.equal(byTestId<HTMLInputElement>("course-edit-minutes").value, "45");

		// 重试成功：更新界面并关闭表单。
		await submitForm("course-edit-form");
		assert.deepEqual(received[1], {
			action: "update",
			courseId: "course-a",
			title: "线性代数基础",
			goal: "两周内把特征值与秩题型全部过关",
			examDate: "2027-01-20",
			minutes: 45,
		});
		assert.equal(queryTestId("course-edit-form"), null);
		assert.equal(byTestId("course-detail-goal").textContent, "两周内把特征值与秩题型全部过关");
		assert.equal(byTestId("course-detail-minutes").textContent, "45 分钟 / 天");

		// 打开创建面板后按 Esc 关闭，焦点回到触发按钮。
		await click("course-open-create");
		assert.ok(queryTestId("course-create-form"));
		await pressEscape(byTestId("course-create-title"));
		assert.equal(queryTestId("course-create-form"), null);
		assert.equal(document.activeElement, byTestId("course-open-create"));
	});

	test("导入课程包 JSON：非法 JSON 与服务端错误保留草稿，合法 JSON 导入后选中", async () => {
		const snapshot = sampleSnapshot();
		const commands: LearningCommand[] = [];
		let serverAttempts = 0;
		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			commands.push(body);
			serverAttempts += 1;
			if (serverAttempts === 1) {
				return Response.json({ error: "课程包缺少 topics 字段" }, { status: 400 });
			}
			snapshot.courses.push({
				id: "course-pack-1",
				title: "概率论速通",
				goal: "掌握条件概率与贝叶斯公式",
				minutes: 20,
				createdAt: Date.UTC(2026, 11, 27),
			});
			return Response.json({ courseId: "course-pack-1" });
		};

		await mountWorkspace({ initialCourseId: "course-a" });
		await click("course-open-import");

		// 反例 1：非法 JSON 不发请求，保留草稿并提示。
		await setInputValue("course-import-textarea", "{bad json");
		await submitForm("course-import-form");
		assert.equal(commands.length, 0);
		assert.match(byTestId("course-import-error").textContent ?? "", /JSON 格式有误/);
		assert.equal(byTestId<HTMLTextAreaElement>("course-import-textarea").value, "{bad json");

		// 反例 2：服务端拒绝导入，保留 JSON 草稿与错误。
		const rawPack = JSON.stringify({ course: { title: "概率论速通" }, topics: ["贝叶斯公式"] });
		await setInputValue("course-import-textarea", rawPack);
		await submitForm("course-import-form");
		assert.match(byTestId("course-import-error").textContent ?? "", /缺少 topics 字段/);
		assert.equal(byTestId<HTMLTextAreaElement>("course-import-textarea").value, rawPack);

		// 重试成功：选中导入课程并同步 ?id=。
		await submitForm("course-import-form");
		assert.deepEqual(commands[1], {
			action: "import",
			pack: { course: { title: "概率论速通" }, topics: ["贝叶斯公式"] },
		});
		assert.equal(queryTestId("course-import-form"), null);
		assert.equal(byTestId("course-detail-title").textContent, "概率论速通");
		assert.equal(replacedUrls.at(-1), "/courses?id=course-pack-1");
	});

	test("初次载入失败时显示错误与重试按钮，重试成功后恢复", async () => {
		let calls = 0;
		globalThis.fetch = async () => {
			calls += 1;
			if (calls === 1) {
				return Response.json({ error: "学习存储暂不可用" }, { status: 503 });
			}
			return Response.json(sampleSnapshot());
		};

		await mountWorkspace();
		assert.match(byTestId("course-load-error").textContent ?? "", /学习存储暂不可用/);

		await click("course-retry-load");
		assert.equal(queryTestId("course-load-error"), null);
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
	});

	test("归档当前课程：确认一次说明保留记录与隐藏计划，失败可重试，归档后禁练并保留导出与记录", async () => {
		const snapshot = sampleSnapshot();
		const posts: LearningCommand[] = [];
		let gets = 0;
		let archiveAttempts = 0;
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				gets += 1;
				assert.equal(url, "/api/huoran/learning?timeZone=Asia%2FShanghai&scope=all");
				return Response.json(snapshot);
			}
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			posts.push(body);
			assert.deepEqual(body, { action: "archive", courseId: "course-b", archived: true });
			archiveAttempts += 1;
			if (archiveAttempts === 1) {
				return Response.json({ error: "归档写入失败" }, { status: 500 });
			}
			snapshot.courses.find((course) => course.id === "course-b")!.archivedAt = Date.UTC(
				2026,
				11,
				27,
				10,
				0,
				0,
			);
			return Response.json({ courseId: "course-b" });
		};

		await mountWorkspace({ initialCourseId: "course-b" });
		assert.equal(gets, 1);
		assert.equal(queryTestId("course-archived-list"), null);
		assert.equal(byTestId("topic-review-topic-b2").getAttribute("href"), "/review?topic=topic-b2");

		await click("course-archive-toggle");
		assert.equal(posts.length, 0);
		const confirm = byTestId("course-archive-confirm");
		assert.match(confirm.textContent ?? "", /保留课程与全部学习记录/);
		assert.match(confirm.textContent ?? "", /从学习计划中隐藏/);
		assert.equal(document.activeElement, byTestId("course-archive-confirm-button"));

		await pressEscape(byTestId("course-archive-confirm-button"));
		assert.equal(queryTestId("course-archive-confirm"), null);
		assert.equal(posts.length, 0);
		assert.equal(document.activeElement, byTestId("course-archive-toggle"));

		await click("course-archive-toggle");
		await click("course-archive-cancel");
		assert.equal(queryTestId("course-archive-confirm"), null);
		assert.equal(posts.length, 0);
		assert.equal(document.activeElement, byTestId("course-archive-toggle"));

		await click("course-archive-toggle");
		await click("course-archive-confirm-button");
		assert.match(byTestId("course-archive-error").textContent ?? "", /归档写入失败/);
		assert.equal(gets, 1);
		assert.equal(posts.length, 1);
		assert.ok(queryTestId("course-archive-confirm"));

		await click("course-archive-confirm-button");
		assert.equal(posts.length, 2);
		assert.equal(gets, 2);
		assert.equal(queryTestId("course-item-course-b"), null);
		assert.ok(queryTestId("course-archived-list"));
		assert.ok(queryTestId("course-archived-item-course-b"));
		assert.match(byTestId("course-archived-row-course-b").textContent ?? "", /归档于 2026-12-27/);
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.match(byTestId("course-archived-notice").textContent ?? "", /学习记录已保留/);
		assert.match(byTestId("course-archived-notice").textContent ?? "", /恢复课程/);
		assert.equal(queryTestId("course-archive-toggle"), null);
		assert.equal(queryTestId("course-exam-link"), null);
		assert.equal(queryTestId("course-edit-toggle"), null);
		assert.equal(
			byTestId("course-export-pack").getAttribute("href"),
			"/api/huoran/learning/pack?courseId=course-b",
		);
		assert.equal(queryTestId("course-archived-export-course-b"), null);
		assert.equal(queryTestId("course-archived-restore-course-b"), null);
		assert.ok(queryTestId("course-detail-restore"));
		assert.equal(byTestId("topic-review-topic-b2").tagName, "BUTTON");
		assert.equal(byTestId("topic-review-topic-b2").getAttribute("href"), null);
		assert.equal(byTestId<HTMLButtonElement>("topic-review-topic-b2").disabled, true);
		assert.equal(byTestId<HTMLButtonElement>("topic-generate-topic-b3").disabled, true);
		assert.match(byTestId("course-topic-archived-note").textContent ?? "", /先恢复课程/);
		assert.match(byTestId("topic-reason-topic-b2").textContent ?? "", /切线斜率/);
		assert.ok(byTestId("course-report-toggle"));
		assert.match(byTestId("course-status-banner").textContent ?? "", /已归档课程「微积分 · 导数基础」/);
		assert.equal(document.activeElement, byTestId("course-detail-restore"));

		// 已归档不得继续新练习或按需出题。
		await click("topic-generate-topic-b3");
		assert.equal(posts.length, 2);
		assert.equal(gets, 2);
	});

	test("已归档列表紧凑展示并支持恢复与导出；恢复失败保留错误，成功后回到在学", async () => {
		const snapshot = sampleSnapshot();
		snapshot.courses.find((course) => course.id === "course-b")!.archivedAt = Date.UTC(
			2026,
			11,
			20,
			4,
			0,
			0,
		);
		const posts: LearningCommand[] = [];
		let gets = 0;
		let restoreAttempts = 0;
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				gets += 1;
				assert.equal(url, "/api/huoran/learning?timeZone=Asia%2FShanghai&scope=all");
				return Response.json(snapshot);
			}
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			posts.push(body);
			assert.deepEqual(body, { action: "archive", courseId: "course-b", archived: false });
			restoreAttempts += 1;
			if (restoreAttempts === 1) throw new Error("offline");
			if (restoreAttempts === 2) {
				return Response.json({ error: "恢复写入失败" }, { status: 503 });
			}
			delete snapshot.courses.find((course) => course.id === "course-b")!.archivedAt;
			return Response.json({ courseId: "course-b" });
		};

		await mountWorkspace();
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.ok(queryTestId("course-archived-list"));
		assert.equal(queryTestId("course-item-course-b"), null);
		assert.equal(
			byTestId("course-archived-export-course-b").getAttribute("href"),
			"/api/huoran/learning/pack?courseId=course-b",
		);
		assert.ok(queryTestId("course-archived-restore-course-b"));

		// 未选中的归档项仍可从列表直接恢复，错误就地提示。
		await click("course-archived-restore-course-b");
		assert.match(
			byTestId("course-restore-error-course-b").textContent ?? "",
			/网络连接失败，课程尚未恢复/,
		);
		assert.equal(queryTestId("course-detail-restore-error"), null);
		assert.equal(gets, 1);

		await click("course-archived-item-course-b");
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(pushedUrls.at(-1), "/courses?id=course-b");
		assert.ok(queryTestId("course-archived-notice"));
		assert.equal(queryTestId("course-exam-link"), null);
		assert.equal(byTestId("topic-review-topic-b2").tagName, "BUTTON");
		assert.equal(byTestId<HTMLButtonElement>("topic-review-topic-b2").disabled, true);
		assert.equal(queryTestId("course-archived-restore-course-b"), null);
		assert.equal(queryTestId("course-archived-export-course-b"), null);
		assert.ok(queryTestId("course-detail-restore"));
		assert.match(
			byTestId("course-detail-restore-error").textContent ?? "",
			/网络连接失败，课程尚未恢复/,
		);

		// 选中项只在详情操作；服务端失败保留详情错误。
		await click("course-detail-restore");
		assert.match(byTestId("course-detail-restore-error").textContent ?? "", /恢复写入失败/);
		assert.equal(queryTestId("course-restore-error-course-b"), null);
		assert.ok(queryTestId("course-archived-list"));
		assert.equal(gets, 1);

		await click("course-detail-restore");
		assert.equal(posts.length, 3);
		assert.equal(gets, 2);
		assert.equal(queryTestId("course-archived-list"), null);
		assert.equal(queryTestId("course-archived-notice"), null);
		assert.equal(queryTestId("course-detail-restore"), null);
		assert.equal(byTestId("course-item-course-b").getAttribute("aria-current"), "true");
		assert.equal(
			byTestId("course-exam-link").getAttribute("href"),
			"/review?mode=exam&course=course-b",
		);
		assert.equal(byTestId("topic-review-topic-b2").getAttribute("href"), "/review?topic=topic-b2");
		assert.equal(byTestId<HTMLButtonElement>("topic-generate-topic-b3").disabled, false);
		assert.match(byTestId("course-status-banner").textContent ?? "", /已恢复课程「微积分 · 导数基础」/);
		assert.equal(document.activeElement, byTestId("course-item-course-b"));
	});

	test("归档列表保留未选中项的快捷操作，选中项只在详情操作一次", async () => {
		const snapshot = sampleSnapshot();
		snapshot.courses.push({
			id: "course-c",
			title: "概率论",
			goal: "掌握条件概率",
			minutes: 20,
			createdAt: Date.UTC(2026, 11, 10),
			archivedAt: Date.UTC(2026, 11, 21, 8, 0, 0),
		});
		snapshot.courses.find((course) => course.id === "course-b")!.archivedAt = Date.UTC(
			2026,
			11,
			20,
			4,
			0,
			0,
		);
		const posts: LearningCommand[] = [];
		let gets = 0;
		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") {
				gets += 1;
				return Response.json(snapshot);
			}
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			posts.push(body);
			assert.deepEqual(body, { action: "archive", courseId: "course-c", archived: false });
			delete snapshot.courses.find((course) => course.id === "course-c")!.archivedAt;
			return Response.json({ courseId: "course-c" });
		};

		await mountWorkspace();
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(
			byTestId("course-archived-export-course-b").getAttribute("href"),
			"/api/huoran/learning/pack?courseId=course-b",
		);
		assert.equal(
			byTestId("course-archived-export-course-c").getAttribute("href"),
			"/api/huoran/learning/pack?courseId=course-c",
		);
		assert.ok(queryTestId("course-archived-restore-course-b"));
		assert.ok(queryTestId("course-archived-restore-course-c"));

		await click("course-archived-item-course-b");
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(queryTestId("course-archived-restore-course-b"), null);
		assert.equal(queryTestId("course-archived-export-course-b"), null);
		assert.ok(queryTestId("course-archived-restore-course-c"));
		assert.ok(queryTestId("course-archived-export-course-c"));
		assert.ok(queryTestId("course-detail-restore"));
		assert.equal(
			byTestId("course-export-pack").getAttribute("href"),
			"/api/huoran/learning/pack?courseId=course-b",
		);

		await click("course-archived-restore-course-c");
		assert.equal(posts.length, 1);
		assert.equal(gets, 2);
		assert.equal(queryTestId("course-archived-item-course-c"), null);
		assert.equal(byTestId("course-item-course-c").getAttribute("aria-current"), null);
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(queryTestId("course-archived-restore-course-b"), null);
		assert.equal(document.activeElement, byTestId("course-item-course-c"));
	});

	test("在学课程全部归档时仍保留恢复入口，恢复后重新出现在学列表", async () => {
		const snapshot = sampleSnapshot();
		snapshot.courses = snapshot.courses.filter((course) => course.id === "course-b");
		snapshot.courses[0]!.archivedAt = Date.UTC(2026, 11, 22, 4, 0, 0);
		const posts: LearningCommand[] = [];
		let gets = 0;
		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") {
				gets += 1;
				return Response.json(snapshot);
			}
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			posts.push(body);
			assert.deepEqual(body, { action: "archive", courseId: "course-b", archived: false });
			delete snapshot.courses[0]!.archivedAt;
			return Response.json({ courseId: "course-b" });
		};

		await mountWorkspace();
		assert.equal(queryTestId("course-empty-state"), null);
		assert.ok(queryTestId("course-active-empty"));
		assert.ok(queryTestId("course-archived-list"));
		assert.equal(queryTestId("course-item-course-b"), null);
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.ok(queryTestId("course-archived-notice"));
		assert.ok(queryTestId("course-detail-restore"));
		assert.equal(queryTestId("course-archived-restore-course-b"), null);
		assert.equal(queryTestId("course-archived-export-course-b"), null);
		assert.match(document.body.textContent ?? "", /在学课程已全部归档（1 门）/);
		assert.equal(queryTestId("course-exam-link"), null);

		await click("course-detail-restore");
		assert.equal(posts.length, 1);
		assert.equal(gets, 2);
		assert.equal(queryTestId("course-archived-list"), null);
		assert.equal(queryTestId("course-active-empty"), null);
		assert.equal(queryTestId("course-archived-notice"), null);
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(byTestId("course-item-course-b").getAttribute("aria-current"), "true");
		assert.ok(byTestId("course-exam-link").getAttribute("href"));
	});

	test("切换在学/已归档课程写入 URL，后退与失效 id 回退有效", async () => {
		const snapshot = sampleSnapshot();
		snapshot.courses.push({
			id: "course-c",
			title: "概率论",
			goal: "掌握条件概率",
			minutes: 20,
			createdAt: Date.UTC(2026, 11, 10),
			archivedAt: Date.UTC(2026, 11, 21, 8, 0, 0),
		});
		snapshot.topics.push({
			id: "topic-c1",
			courseId: "course-c",
			title: "条件概率",
			stage: "new",
			attempts: 0,
			independentCorrect: 0,
			activeErrors: 0,
			reason: "尚未作答。",
			prerequisites: [],
		});
		globalThis.fetch = async () => Response.json(snapshot);
		setWindowUrl("http://localhost:3000/courses?id=course-b");
		await mountWorkspace();
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(byTestId("course-item-course-b").getAttribute("aria-current"), "true");

		await click("course-item-course-a");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(pushedUrls.at(-1), "/courses?id=course-a");

		await click("course-archived-item-course-c");
		assert.equal(byTestId("course-detail-title").textContent, "概率论");
		assert.equal(pushedUrls.at(-1), "/courses?id=course-c");
		assert.ok(queryTestId("course-archived-notice"));

		await backTo("/courses?id=course-a");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(byTestId("course-item-course-a").getAttribute("aria-current"), "true");

		await backTo("/courses?id=course-c");
		assert.equal(byTestId("course-detail-title").textContent, "概率论");
		assert.ok(queryTestId("course-archived-notice"));

		await backTo("/courses");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");
		assert.equal(replacedUrls.at(-1), "/courses?id=course-a");

		await backTo("/courses?id=missing");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");
	});

	test("慢回包不会覆盖更新的快照或当前课程选择", async () => {
		const base = sampleSnapshot();
		const stale = sampleSnapshot();
		const newer = sampleSnapshot();
		newer.questions.push(
			{
				id: "q-a1",
				topicId: "topic-a1",
				prompt: "矩阵乘法的行乘列规则是什么？",
				options: ["行乘列", "列乘行", "对应元素相加", "行列式相乘"],
				source: "generated",
				hasHint: true,
			},
			{
				id: "q-b3",
				topicId: "topic-b3",
				prompt: "链式法则如何求复合函数导数？",
				options: ["外层导数乘内层导数", "内层导数相加", "外层导数加内层导数", "只求外层导数"],
				source: "generated",
				hasHint: true,
			},
		);
		let gets = 0;
		const posts: LearningCommand[] = [];
		let resolveSlow!: (response: Response) => void;
		const slowPromise = new Promise<Response>((resolve) => {
			resolveSlow = resolve;
		});
		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				gets += 1;
				if (gets === 1) return Response.json(base);
				if (gets === 2) return slowPromise;
				assert.equal(gets, 3);
				return Response.json(newer);
			}
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			posts.push(body);
			if (body.action === "generate") {
				return Response.json({ questionId: `q-${body.topicId}` });
			}
			return Response.json({ error: "unexpected" }, { status: 400 });
		};

		await mountWorkspace({ initialCourseId: "course-b" });
		assert.equal(gets, 1);
		assert.equal(queryTestId("topic-review-topic-b3"), null);

		await click("topic-generate-topic-b3");
		assert.equal(posts.length, 1);
		assert.equal(gets, 2);

		await click("course-item-course-a");
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");
		await click("topic-generate-topic-a1");
		assert.equal(posts.length, 2);
		assert.equal(gets, 3);
		assert.equal(byTestId("topic-review-topic-a1").getAttribute("href"), "/review?topic=topic-a1");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");

		await act(async () => {
			resolveSlow(Response.json(stale));
			await flush(10);
		});
		assert.equal(byTestId("topic-review-topic-a1").getAttribute("href"), "/review?topic=topic-a1");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(byTestId("course-item-course-a").getAttribute("aria-current"), "true");
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");
	});

	test("到达合法考试日期建议：只预填复用编辑表单、保留原日期与确认提示，取消后刷新不重复弹出", async () => {
		const snapshot = sampleSnapshot();
		const commands: LearningCommand[] = [];
		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			commands.push(JSON.parse(String(init?.body)) as LearningCommand);
			return Response.json({ error: "不应自动提交" }, { status: 400 });
		};
		setWindowUrl("http://localhost:3000/courses?id=course-a&examDate=2027-01-20");
		await mountWorkspace({ initialCourseId: "course-a", initialExamDate: "2027-01-20" });

		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.ok(queryTestId("course-edit-form"));
		assert.equal(byTestId<HTMLInputElement>("course-edit-title").value, "线性代数基础");
		assert.equal(byTestId<HTMLInputElement>("course-edit-goal").value, "掌握矩阵乘法与秩的核心判断");
		assert.equal(byTestId<HTMLInputElement>("course-edit-minutes").value, "30");
		const examDateInput = byTestId<HTMLInputElement>("course-edit-exam-date");
		assert.equal(examDateInput.value, "2027-01-20");
		const notice = byTestId("course-edit-exam-suggestion");
		assert.equal(notice.getAttribute("role"), "note");
		assert.match(notice.textContent ?? "", /考试日期建议：2027-01-20/);
		assert.match(notice.textContent ?? "", /原保存：2027-01-10/);
		assert.match(notice.textContent ?? "", /核对/);
		assert.match(notice.textContent ?? "", /不会自动写入/);
		assert.equal(examDateInput.getAttribute("aria-describedby"), notice.getAttribute("id"));
		assert.equal(document.activeElement, examDateInput);
		assert.match(byTestId("course-detail-exam-date").textContent ?? "", /2027-01-10/);
		assert.equal(commands.length, 0, "抵达建议绝不能自动 POST 写入");
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");

		await pressEscape(examDateInput);
		assert.equal(queryTestId("course-edit-form"), null);
		assert.equal(queryTestId("course-edit-exam-suggestion"), null);
		assert.equal(document.activeElement, byTestId("course-edit-toggle"));
		assert.equal(byTestId("course-detail-exam-date").textContent, "2027-01-10（还有 14 天）");
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");

		await backTo("/courses?id=course-a");
		assert.equal(queryTestId("course-edit-form"), null);
		assert.equal(byTestId("course-detail-exam-date").textContent, "2027-01-10（还有 14 天）");

		// 刷新模拟：参数已清理，重新挂载不再展示旧建议。
		await act(async () => {
			root!.unmount();
		});
		root = undefined;
		host?.remove();
		host = undefined;
		await mountWorkspace({ initialCourseId: "course-a" });
		assert.equal(queryTestId("course-edit-form"), null);
		assert.equal(queryTestId("course-edit-exam-suggestion"), null);
		assert.equal(byTestId("course-detail-exam-date").textContent, "2027-01-10（还有 14 天）");
	});

	test("考试日期建议需学生保存确认：失败保留草稿与原日期提示，成功后关闭且不复弹", async () => {
		const snapshot = sampleSnapshot();
		const received: LearningCommand[] = [];
		let updateAttempts = 0;
		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			const body = JSON.parse(String(init?.body)) as LearningCommand;
			received.push(body);
			if (body.action !== "update") return Response.json({ error: "unexpected" }, { status: 400 });
			updateAttempts += 1;
			if (updateAttempts === 1) return Response.json({ error: "保存失败：磁盘只读" }, { status: 500 });
			const target = snapshot.courses.find((course) => course.id === body.courseId)!;
			target.title = body.title;
			target.goal = body.goal;
			target.examDate = body.examDate;
			target.minutes = body.minutes;
			return Response.json({ courseId: body.courseId });
		};
		setWindowUrl("http://localhost:3000/courses?id=course-a&examDate=2027-01-20");
		await mountWorkspace({ initialCourseId: "course-a", initialExamDate: "2027-01-20" });
		assert.equal(received.length, 0);

		await setInputValue("course-edit-goal", "我正在输入的新目标");
		await setInputValue("course-edit-minutes", "45");
		await submitForm("course-edit-form");
		assert.match(byTestId("course-edit-error").textContent ?? "", /磁盘只读/);
		assert.equal(byTestId<HTMLInputElement>("course-edit-goal").value, "我正在输入的新目标");
		assert.equal(byTestId<HTMLInputElement>("course-edit-minutes").value, "45");
		assert.equal(byTestId<HTMLInputElement>("course-edit-exam-date").value, "2027-01-20");
		assert.match(byTestId("course-edit-exam-suggestion").textContent ?? "", /原保存：2027-01-10/);
		assert.deepEqual(received[0], {
			action: "update",
			courseId: "course-a",
			title: "线性代数基础",
			goal: "我正在输入的新目标",
			examDate: "2027-01-20",
			minutes: 45,
		});

		await submitForm("course-edit-form");
		assert.equal(received.length, 2);
		assert.equal(queryTestId("course-edit-form"), null);
		assert.equal(queryTestId("course-edit-exam-suggestion"), null);
		assert.equal(byTestId("course-detail-goal").textContent, "我正在输入的新目标");
		assert.equal(byTestId("course-detail-exam-date").textContent, "2027-01-20（还有 24 天）");
		assert.equal(document.activeElement, byTestId("course-edit-toggle"));
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");

		await click("course-edit-toggle");
		assert.equal(byTestId<HTMLInputElement>("course-edit-exam-date").value, "2027-01-20");
		assert.equal(queryTestId("course-edit-exam-suggestion"), null);
	});

	test("考试日期不早于当地今天且与已保存不同即可建议；原日期未设置时提示未设置", async () => {
		const snapshot = sampleSnapshot();
		delete snapshot.courses[1]!.examDate;
		globalThis.fetch = async () => Response.json(snapshot);
		setWindowUrl("http://localhost:3000/courses?id=course-b&examDate=2026-12-27");
		await mountWorkspace({ initialCourseId: "course-b", initialExamDate: "2026-12-27" });

		assert.ok(queryTestId("course-edit-form"));
		assert.equal(byTestId<HTMLInputElement>("course-edit-exam-date").value, "2026-12-27");
		const notice = byTestId("course-edit-exam-suggestion");
		assert.match(notice.textContent ?? "", /考试日期建议：2026-12-27/);
		assert.match(notice.textContent ?? "", /原保存：未设置/);
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-b");
	});

	const rejectedSuggestions: Array<{
		name: string;
		courseId?: string;
		examDate: string;
		mutate: (snapshot: LearningSnapshot) => void;
	}> = [
		{ name: "日期早于当地今天", courseId: "course-a", examDate: "2026-12-26", mutate: () => {} },
		{ name: "日期与已保存相同", courseId: "course-a", examDate: "2027-01-10", mutate: () => {} },
		{ name: "非法自然日", courseId: "course-a", examDate: "2027-02-30", mutate: () => {} },
		{
			name: "已归档目标课程",
			courseId: "course-a",
			examDate: "2027-01-20",
			mutate: (snapshot) => {
				snapshot.courses.find((course) => course.id === "course-a")!.archivedAt = Date.UTC(
					2026,
					11,
					20,
					8,
					0,
					0,
				);
			},
		},
		{ name: "找不到目标课程", courseId: "course-missing", examDate: "2027-01-20", mutate: () => {} },
		{ name: "缺少课程 id", courseId: undefined, examDate: "2027-01-20", mutate: () => {} },
	];
	for (const scenario of rejectedSuggestions) {
		test(`无效建议不套到其他课程且清理参数：${scenario.name}`, async () => {
			const snapshot = sampleSnapshot();
			scenario.mutate(snapshot);
			const commands: LearningCommand[] = [];
			globalThis.fetch = async (_input, init) => {
				if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
				commands.push(JSON.parse(String(init?.body)) as LearningCommand);
				return Response.json({ error: "unexpected" }, { status: 400 });
			};
			const query = new URLSearchParams();
			if (scenario.courseId) query.set("id", scenario.courseId);
			query.set("examDate", scenario.examDate);
			setWindowUrl(`http://localhost:3000/courses?${query.toString()}`);
			await mountWorkspace({
				initialCourseId: scenario.courseId,
				initialExamDate: scenario.examDate,
			});

			assert.equal(queryTestId("course-edit-form"), null, scenario.name);
			assert.equal(queryTestId("course-edit-exam-suggestion"), null, scenario.name);
			assert.equal(commands.length, 0, scenario.name);
			assert.ok(!currentHref.includes("examDate="), scenario.name);
			if (scenario.courseId === "course-missing" || scenario.courseId === undefined) {
				assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
			}
		});
	}

	test("建议只属于目标课程：切课清空、切回与前进后退都不重复弹出", async () => {
		const snapshot = sampleSnapshot();
		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			return Response.json({ error: "unexpected" }, { status: 400 });
		};
		setWindowUrl("http://localhost:3000/courses?id=course-a&examDate=2027-01-20");
		await mountWorkspace({ initialCourseId: "course-a", initialExamDate: "2027-01-20" });
		assert.ok(queryTestId("course-edit-form"));
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");

		await click("course-item-course-b");
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(queryTestId("course-edit-form"), null);
		assert.equal(queryTestId("course-edit-exam-suggestion"), null);
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-b");

		await click("course-item-course-a");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(queryTestId("course-edit-form"), null, "切回原课程不应重新弹出建议");
		assert.equal(queryTestId("course-edit-exam-suggestion"), null);

		await backTo("/courses?id=course-b");
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(queryTestId("course-edit-form"), null);
		await backTo("/courses?id=course-a&examDate=2027-01-20");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(queryTestId("course-edit-form"), null, "后退回到旧地址也不重复弹出");
		assert.equal(queryTestId("course-edit-exam-suggestion"), null);
		assert.equal((currentHref as string).includes("examDate="), false, "后退遗留的建议参数应被清理");
	});

	test("建议在用户正在编辑时到达不覆盖输入草稿，并清理地址栏参数", async () => {
		const snapshot = sampleSnapshot();
		globalThis.fetch = async () => Response.json(snapshot);
		setWindowUrl("http://localhost:3000/courses?id=course-a");
		await mountWorkspace({ initialCourseId: "course-a" });
		await click("course-edit-toggle");
		await setInputValue("course-edit-goal", "用户正在输入的目标");
		await setInputValue("course-edit-exam-date", "2027-01-15");

		setWindowUrl("http://localhost:3000/courses?id=course-a&examDate=2027-01-20");
		await act(async () => {
			root!.render(
				<CourseWorkspace
					timeZone="Asia/Shanghai"
					initialCourseId="course-a"
					initialExamDate="2027-01-20"
				/>,
			);
			await flush();
		});

		assert.ok(queryTestId("course-edit-form"));
		assert.equal(byTestId<HTMLInputElement>("course-edit-goal").value, "用户正在输入的目标");
		assert.equal(byTestId<HTMLInputElement>("course-edit-exam-date").value, "2027-01-15");
		assert.equal(queryTestId("course-edit-exam-suggestion"), null);
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");
	});
});

function textOf(id: string): string {
	return (byTestId(id).textContent ?? "").replace(/\s+/g, " ").trim();
}

function sampleMistake(question: LearningSnapshot["questions"][number], at: number) {
	const attempt = {
		id: `attempt-${question.id}`,
		at,
		questionId: question.id,
		topicId: question.topicId,
		choice: 1,
		answer: 0,
		correct: false,
		assistance: "none" as const,
		kind: "practice" as const,
		explanation: "解析",
	};
	return { question, attempt, history: [attempt] };
}

describe("课程题目暂停展示与统计", () => {
	test("pausedAt 以 !== undefined 判断，暂停题不计入有效题数或有效错题", () => {
		assert.equal(isQuestionPaused({ pausedAt: 0 }), true);
		assert.equal(isQuestionPaused({ pausedAt: 1_700_000_000_000 }), true);
		assert.equal(isQuestionPaused({ pausedAt: undefined }), false);
		assert.equal(isQuestionPaused({}), false);

		const snapshot = sampleSnapshot();
		const course = snapshot.courses[1]!;
		const activeQuestion = {
			...snapshot.questions[0]!,
			id: "q-active",
			topicId: "topic-b1",
		};
		const pausedQuestion = {
			...snapshot.questions[1]!,
			id: "q-paused",
			topicId: "topic-b2",
			pausedAt: 0,
		};
		const activeTopic: LearningTopic = {
			id: "topic-b1",
			courseId: course.id,
			title: "平均变化率与瞬时变化率",
			stage: "guided",
			attempts: 2,
			independentCorrect: 0,
			activeErrors: 1,
			reason: "",
			prerequisites: [],
		};
		const pausedTopic: LearningTopic = {
			id: "topic-b2",
			courseId: course.id,
			title: "导数的几何意义",
			stage: "guided",
			attempts: 1,
			independentCorrect: 0,
			activeErrors: 0,
			reason: "",
			prerequisites: [],
		};
		const now = Date.UTC(2026, 11, 27);
		const onlyPaused = summarizeCourse(
			course,
			[pausedTopic],
			[pausedQuestion],
			[sampleMistake(pausedQuestion, now - 1_000)],
			"2026-12-27",
			now,
		);
		assert.equal(onlyPaused.questionCount, 0);
		assert.equal(onlyPaused.openErrorCount, 0);

		const mixed = summarizeCourse(
			course,
			[activeTopic, pausedTopic],
			[activeQuestion, pausedQuestion],
			[
				sampleMistake(activeQuestion, now - 2_000),
				sampleMistake(pausedQuestion, now - 1_000),
			],
			"2026-12-27",
			now,
		);
		assert.equal(mixed.questionCount, 1);
		assert.equal(mixed.openErrorCount, 1);

		const grouped = groupCoursePracticeQuestions(
			[activeTopic, pausedTopic],
			[pausedQuestion, activeQuestion, { ...activeQuestion, id: "q-other", topicId: "topic-other" }],
		);
		assert.deepEqual(grouped.map((group) => group.topic.id), ["topic-b1", "topic-b2"]);
		assert.deepEqual(grouped.map((group) => [group.activeCount, group.pausedCount]), [[1, 0], [0, 1]]);
		assert.equal(grouped[1]!.questions[0]!.id, "q-paused");
	});

	test("管理练习题按知识点完整展示题面，并单独统计可用/已暂停题数", async () => {
		const snapshot = sampleSnapshot();
		snapshot.questions.find((question) => question.id === "q-b1")!.pausedAt = 0;
		const longPrompt =
			"第一问：请写出复合函数求导的完整步骤，并说明每一步依据。\n" +
			"第二问：" +
			"这是一道会持续换行的长题面，必须完整展示而不是截断。".repeat(20) +
			" https://example.invalid/" +
			"x".repeat(120);
		snapshot.questions.find((question) => question.id === "q-b2")!.prompt = longPrompt;
		globalThis.fetch = async () => Response.json(snapshot);

		await mountWorkspace({ initialCourseId: "course-b" });

		assert.equal(textOf("course-topic-summary"), "3 个知识点 · 1 道练习题 · 已暂停 1 道");
		assert.equal(textOf("topic-paused-topic-b1"), "· 已暂停 1 道");
		assert.equal(queryTestId("topic-review-topic-b1"), null, "全部题暂停的知识点不能进入新练习");
		assert.ok(queryTestId("topic-generate-topic-b1"));
		assert.match(textOf("course-topic-row-topic-b1"), /暂无可用题目/);
		assert.equal(byTestId("topic-review-topic-b2").getAttribute("href"), "/review?topic=topic-b2");

		const toggle = byTestId<HTMLButtonElement>("course-practice-manager-toggle");
		assert.match(toggle.className, /min-h-11/, "折叠入口移动端保持 44px 触控高度");
		assert.equal(toggle.getAttribute("aria-expanded"), "false");
		assert.equal(queryTestId("course-practice-manager-panel"), null);
		assert.equal(textOf("course-practice-summary"), "共 2 道 · 可用 1 道 · 已暂停 1 道");
		assert.equal(textOf("course-practice-paused-count"), "1");

		await click("course-practice-manager-toggle");
		assert.equal(toggle.getAttribute("aria-expanded"), "true");
		assert.ok(queryTestId("course-practice-manager-panel"));
		const topicGroups = [
			...document.querySelectorAll<HTMLElement>('[data-testid^="course-practice-topic-"]'),
		];
		assert.deepEqual(
			topicGroups.map((group) => group.getAttribute("data-testid")),
			["course-practice-topic-topic-b1", "course-practice-topic-topic-b2"],
		);
		assert.match(textOf("course-practice-topic-topic-b1"), /可用 0 · 已暂停 1/);
		assert.match(textOf("course-practice-topic-topic-b2"), /可用 1 · 已暂停 0/);
		assert.match(textOf("course-practice-paused-q-b1"), /已暂停/);
		assert.equal(queryTestId("course-practice-paused-q-b2"), null);
		assert.ok(queryTestId("course-practice-action-q-b1"), "暂停题保留恢复操作位");
		assert.ok(queryTestId("course-practice-action-q-b2"));
		const prompt = byTestId("course-practice-prompt-q-b2");
		assert.equal(prompt.textContent, longPrompt, "长题面完整可见");
		assert.match(prompt.className, /whitespace-pre-wrap/);
		assert.match(prompt.className, /break-words/);
		assert.doesNotMatch(prompt.className, /truncate|line-clamp|max-h/);

		// 切到没有题目的另一门课时，管理区只按当前课程知识点过滤，不串课。
		await click("course-item-course-a");
		assert.equal(queryTestId("course-practice-manager"), null);
		assert.equal(textOf("course-topic-summary"), "1 个知识点 · 0 道练习题");
	});

	test("全部暂停仍展示管理区、旧卷与导出入口，并保留恢复操作位", async () => {
		const snapshot = sampleSnapshot();
		for (const question of snapshot.questions) {
			question.pausedAt = Date.UTC(2026, 11, 26, 8, 0, 0);
		}
		globalThis.fetch = async () => Response.json(snapshot);

		await mountWorkspace({ initialCourseId: "course-b" });

		assert.equal(textOf("course-topic-summary"), "3 个知识点 · 0 道练习题 · 已暂停 2 道");
		assert.equal(queryTestId("topic-review-topic-b1"), null);
		assert.equal(queryTestId("topic-review-topic-b2"), null);
		assert.ok(queryTestId("topic-generate-topic-b1"));
		assert.ok(queryTestId("topic-generate-topic-b2"));

		assert.equal(textOf("course-practice-summary"), "共 2 道 · 可用 0 道 · 已暂停 2 道");
		assert.equal(
			byTestId("course-exam-link").getAttribute("href"),
			"/review?mode=exam&course=course-b",
			"全部暂停仍可查看旧考卷",
		);
		assert.equal(
			byTestId("course-export-pack").getAttribute("href"),
			"/api/huoran/learning/pack?courseId=course-b",
		);
		assert.ok(queryTestId("course-archive-toggle"));
		assert.ok(queryTestId("course-report-toggle"));

		await click("course-practice-manager-toggle");
		for (const id of ["q-b1", "q-b2"]) {
			assert.ok(queryTestId(`course-practice-question-${id}`));
			assert.match(textOf(`course-practice-paused-${id}`), /已暂停/);
			assert.ok(queryTestId(`course-practice-action-${id}`), "全部暂停时仍保留恢复入口");
		}
		assert.match(textOf("course-practice-prompt-q-b1"), /瞬时速度如何由平均速度取极限得到/);
		assert.match(textOf("course-practice-prompt-q-b2"), /函数在一点的导数在图像上对应什么/);
	});
});

async function pressKey(target: Element, key: string) {
	const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "key", { value: key });
	await act(async () => {
		target.dispatchEvent(event);
		await flush();
	});
}

async function dispatchFocusOut(target: Element, relatedTarget: Element | null) {
	// React 19 的 onBlur 委托监听 focusout，并依据 relatedTarget 判断焦点是否离开容器。
	const event = new dom.window.Event("focusout", { bubbles: true, cancelable: false });
	Object.defineProperty(event, "relatedTarget", { value: relatedTarget });
	await act(async () => {
		target.dispatchEvent(event);
		await flush();
	});
}

function makeBuiltinCourseFixture(
	id: string,
	title: string,
	goal: string,
	topicTitles: readonly [string, string, string, string],
	archivedAt?: number,
) {
	const course = {
		id,
		title,
		goal,
		minutes: 25,
		createdAt: Date.UTC(2026, 11, 27),
		...(archivedAt !== undefined ? { archivedAt } : {}),
	};
	const topics: LearningTopic[] = topicTitles.map((topicTitle, index) => ({
		id: `${id}-t${index + 1}`,
		courseId: id,
		title: topicTitle,
		stage: "new",
		attempts: 0,
		independentCorrect: 0,
		activeErrors: 0,
		reason: "尚未作答。",
		prerequisites: index > 0 ? [`${id}-t${index}`] : [],
	}));
	const questions = topics.flatMap((topic) =>
		[1, 2, 3].map((qIndex) => ({
			id: `${topic.id}-q${qIndex}`,
			topicId: topic.id,
			prompt: `${topic.title}练习题 ${qIndex}`,
			options: ["选项 A", "选项 B", "选项 C", "选项 D"],
			source: "course" as const,
			hasHint: true,
		})),
	);
	return { course, topics, questions };
}

describe("内置三门离线课程选择与载入契约", () => {
	test("空态与有课态均支持切换并载入三门离线课（导数/欧姆定律/二分查找），切选不发请求且同页无重复入口", async () => {
		const current = emptySnapshot();
		const postCommands: Array<{ action: string; pack?: string }> = [];
		let getCount = 0;

		const fixtures = {
			calculus: makeBuiltinCourseFixture(
				"course-builtin-calc",
				"高数导数入门",
				"掌握导数定义与求导法则",
				["平均速度与瞬时速度", "导数的定义", "链式法则", "隐函数求导"],
			),
			"ohms-law": makeBuiltinCourseFixture(
				"course-builtin-ohm",
				"物理 · 欧姆定律",
				"理解电压、电流与定值电阻的关系",
				["电压与电流", "欧姆定律公式", "I-U 图像斜率", "串联与分压应用"],
			),
			"binary-search": makeBuiltinCourseFixture(
				"course-builtin-bs",
				"编程 · 二分查找",
				"掌握有序数组闭区间二分查找",
				["有序性与单调排除", "闭区间中点更新", "循环终止与未命中", "边界与防死循环"],
			),
		} as const;

		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") {
				getCount += 1;
				return Response.json(current);
			}
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as { action: string; pack?: string };
			postCommands.push(body);
			if (body.action === "continue-course" && body.pack && body.pack in fixtures) {
				const pack = body.pack as keyof typeof fixtures;
				const fixture = fixtures[pack];
				const existed = current.courses.some((item) => item.id === fixture.course.id);
				if (!existed) {
					current.courses.push(fixture.course);
					current.topics.push(...fixture.topics);
					current.questions.push(...fixture.questions);
				}
				return Response.json({
					courseId: fixture.course.id,
					courseState: existed ? "active" : "created",
				});
			}
			return Response.json({ error: "unexpected" }, { status: 400 });
		};

		await mountWorkspace();
		assert.equal(getCount, 1);

		// 空态：页面仅存在空态一处入口，顶部不出现重复入口；默认导数且按钮具备移动端 44px 触控高度。
		assert.ok(queryTestId("course-empty-builtin-picker"));
		assert.equal(queryTestId("course-header-builtin-picker"), null);
		assert.equal(queryTestId("course-start-calculus-header"), null);
		const emptyAction = byTestId<HTMLButtonElement>("course-empty-start-calculus");
		const emptySwitcher = byTestId<HTMLButtonElement>("course-empty-builtin-switcher");
		assert.equal(emptyAction.getAttribute("data-pack"), "calculus");
		assert.match(emptyAction.textContent ?? "", /载入内置导数课程/);
		assert.match(emptyAction.className, /min-h-11/);
		assert.match(emptySwitcher.className, /min-h-11/);
		assert.match(emptySwitcher.className, /min-w-11/);

		// 展开空态选课菜单：展示三门课（每门 4 个知识点 · 12 题），仅切换选项绝不触发网络请求。
		await click("course-empty-builtin-switcher");
		assert.ok(queryTestId("course-empty-builtin-menu"));
		for (const pack of ["calculus", "ohms-law", "binary-search"] as const) {
			const option = byTestId(`course-builtin-option-${pack}`);
			assert.match(option.textContent ?? "", /4 个知识点 · 12 题/);
			assert.match(option.className, /min-h-11/);
		}
		assert.equal(byTestId("course-builtin-option-calculus").getAttribute("aria-checked"), "true");

		await click("course-builtin-option-binary-search");
		assert.equal(postCommands.length, 0, "切换选课绝不能提前发出 continue-course 请求");
		assert.equal(getCount, 1, "切换选课绝不能触发额外快照请求");
		assert.equal(queryTestId("course-empty-builtin-menu"), null);
		assert.equal(emptyAction.getAttribute("data-pack"), "binary-search");
		assert.match(emptyAction.textContent ?? "", /载入内置二分查找课程/);
		assert.equal(document.activeElement, emptyAction, "选完课程后焦点应回到直接行动按钮");

		await click("course-empty-builtin-switcher");
		await click("course-builtin-option-ohms-law");
		assert.equal(postCommands.length, 0);
		assert.equal(emptyAction.getAttribute("data-pack"), "ohms-law");
		assert.match(emptyAction.textContent ?? "", /载入内置欧姆定律课程/);

		// 学生主动点击后才发送 ohms-law 请求，成功后切入有课态且空态入口消失、顶部仅留唯一入口。
		await click("course-empty-start-calculus");
		assert.deepEqual(postCommands, [{ action: "continue-course", pack: "ohms-law" }]);
		assert.equal(byTestId("course-detail-title").textContent, "物理 · 欧姆定律");
		assert.equal(replacedUrls.at(-1), "/courses?id=course-builtin-ohm");
		assert.equal(queryTestId("course-empty-builtin-picker"), null);
		assert.equal(queryTestId("course-empty-start-calculus"), null);
		assert.equal(document.querySelectorAll('[data-testid="course-start-calculus-header"]').length, 1);

		// 有课态：切到 binary-search（不请求）后再点击载入，随后切回 calculus 载入。
		await click("course-header-builtin-switcher");
		await click("course-builtin-option-binary-search");
		assert.equal(postCommands.length, 1, "有课态切换选项同样不发网络请求");
		assert.match(byTestId("course-start-calculus-header").textContent ?? "", /内置二分查找课程/);

		await click("course-start-calculus-header");
		assert.deepEqual(postCommands[1], { action: "continue-course", pack: "binary-search" });
		assert.equal(byTestId("course-detail-title").textContent, "编程 · 二分查找");
		assert.equal(replacedUrls.at(-1), "/courses?id=course-builtin-bs");

		await click("course-header-builtin-switcher");
		await click("course-builtin-option-calculus");
		assert.equal(postCommands.length, 2);
		assert.match(byTestId("course-start-calculus-header").textContent ?? "", /内置导数课程/);

		await click("course-start-calculus-header");
		assert.deepEqual(postCommands[2], { action: "continue-course", pack: "calculus" });
		assert.equal(byTestId("course-detail-title").textContent, "高数导数入门");
		assert.equal(replacedUrls.at(-1), "/courses?id=course-builtin-calc");
		assert.equal(document.querySelectorAll('[data-testid^="course-item-"]').length, 3);
	});

	test("存在同名自建课程时按 courseId 精准定位内置课，且重复点击不创建副本、手工导入仍建新副本", async () => {
		const snapshot = sampleSnapshot();
		// 预置一门学生自建的同名课程，验证内置课载入不会按标题误匹配或覆盖用户课程。
		snapshot.courses.push({
			id: "course-user-ohm",
			title: "欧姆定律",
			goal: "用户自己整理的课堂笔记",
			minutes: 20,
			createdAt: Date.UTC(2026, 11, 12),
		});
		const postCommands: Array<{ action: string; pack?: unknown }> = [];
		const builtinOhm = makeBuiltinCourseFixture(
			"course-builtin-ohm",
			"欧姆定律",
			"掌握电压、电流与定值电阻关系",
			["电压与电流", "欧姆定律", "图像斜率", "电路变化分析"],
		);

		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as { action: string; pack?: unknown };
			postCommands.push(body);
			if (body.action === "continue-course" && body.pack === "ohms-law") {
				const existed = snapshot.courses.some((item) => item.id === builtinOhm.course.id);
				if (!existed) {
					snapshot.courses.push(builtinOhm.course);
					snapshot.topics.push(...builtinOhm.topics);
					snapshot.questions.push(...builtinOhm.questions);
				}
				return Response.json({
					courseId: builtinOhm.course.id,
					courseState: existed ? "active" : "created",
				});
			}
			if (body.action === "import") {
				snapshot.courses.push({
					id: "course-imported-ohm-copy",
					title: "欧姆定律",
					goal: "手工导入的独立副本",
					minutes: 25,
					createdAt: Date.UTC(2026, 11, 27),
				});
				return Response.json({ courseId: "course-imported-ohm-copy" });
			}
			return Response.json({ error: "unexpected" }, { status: 400 });
		};

		await mountWorkspace({ initialCourseId: "course-user-ohm" });
		assert.equal(byTestId("course-detail-goal").textContent, "用户自己整理的课堂笔记");

		await click("course-header-builtin-switcher");
		await click("course-builtin-option-ohms-law");
		await click("course-start-calculus-header");

		// 即使与自建课完全同名，也必须按后端返回的 courseId 精准切到内置课，保留自建课不变。
		assert.deepEqual(postCommands[0], { action: "continue-course", pack: "ohms-law" });
		assert.equal(byTestId("course-detail-title").textContent, "欧姆定律");
		assert.equal(byTestId("course-detail-goal").textContent, "掌握电压、电流与定值电阻关系");
		assert.equal(byTestId("course-item-course-builtin-ohm").getAttribute("aria-current"), "true");
		assert.equal(byTestId("course-item-course-user-ohm").getAttribute("aria-current"), null);
		assert.equal(replacedUrls.at(-1), "/courses?id=course-builtin-ohm");
		assert.match(byTestId("course-status-banner").textContent ?? "", /已新建/);

		// 再次点击内置欧姆定律返回 active，打开同一门内置课而不重复建第三份。
		await click("course-start-calculus-header");
		assert.match(byTestId("course-status-banner").textContent ?? "", /已在学/);
		assert.equal(document.querySelectorAll('[data-testid^="course-item-"]').length, 4);

		// 反例：通过导入课程包导入同名 JSON 仍走 import 并创建独立新副本。
		await click("course-open-import");
		await setInputValue(
			"course-import-textarea",
			JSON.stringify({ course: { title: "欧姆定律" }, topics: ["电阻与电流"] }),
		);
		await submitForm("course-import-form");
		assert.equal(postCommands[2]?.action, "import");
		assert.equal(byTestId("course-detail-goal").textContent, "手工导入的独立副本");
		assert.equal(replacedUrls.at(-1), "/courses?id=course-imported-ohm-copy");
		assert.equal(document.querySelectorAll('[data-testid^="course-item-"]').length, 5);
	});

	test("非导数内置课（二分查找）已归档时绝不自动恢复，选中并聚焦恢复按钮", async () => {
		const snapshot = sampleSnapshot();
		const archivedBs = makeBuiltinCourseFixture(
			"course-builtin-bs",
			"二分查找",
			"掌握有序数组闭区间二分查找",
			["有序性", "中点更新", "循环终止", "边界防错"],
			Date.UTC(2026, 11, 24, 9, 0, 0),
		);
		snapshot.courses.push(archivedBs.course);
		snapshot.topics.push(...archivedBs.topics);
		snapshot.questions.push(...archivedBs.questions);

		const postCommands: Array<{ action: string; pack?: string; courseId?: string; archived?: boolean }> = [];
		const scrolledTargets: Element[] = [];
		const originalScroll = dom.window.HTMLElement.prototype.scrollIntoView;
		dom.window.HTMLElement.prototype.scrollIntoView = function (this: Element) {
			scrolledTargets.push(this);
		};

		globalThis.fetch = async (input, init) => {
			const url = String(input);
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			assert.equal(url, "/api/huoran/learning");
			const body = JSON.parse(String(init?.body)) as {
				action: string;
				pack?: string;
				courseId?: string;
				archived?: boolean;
			};
			postCommands.push(body);
			if (body.action === "continue-course" && body.pack === "binary-search") {
				return Response.json({ courseId: "course-builtin-bs", courseState: "archived" });
			}
			if (body.action === "archive" && body.courseId === "course-builtin-bs" && body.archived === false) {
				delete snapshot.courses.find((item) => item.id === "course-builtin-bs")!.archivedAt;
				return Response.json({ courseId: "course-builtin-bs" });
			}
			return Response.json({ error: "unexpected" }, { status: 400 });
		};

		try {
			await mountWorkspace({ initialCourseId: "course-a" });

			await click("course-header-builtin-switcher");
			await click("course-builtin-option-binary-search");
			await click("course-start-calculus-header");

			assert.deepEqual(postCommands, [{ action: "continue-course", pack: "binary-search" }]);
			assert.equal(byTestId("course-detail-title").textContent, "二分查找");
			assert.equal(replacedUrls.at(-1), "/courses?id=course-builtin-bs");
			assert.match(byTestId("course-status-banner").textContent ?? "", /已归档/);
			assert.match(byTestId("course-status-banner").textContent ?? "", /未自动恢复/);
			const restoreBtn = byTestId<HTMLButtonElement>("course-detail-restore");
			assert.equal(document.activeElement, restoreBtn, "归档内置课应直接聚焦恢复课程按钮");
			assert.ok(
				scrolledTargets.some(
					(el) => el === queryTestId("course-archived-notice") || el === restoreBtn,
				),
			);

			await click("course-detail-restore");
			assert.deepEqual(postCommands[1], {
				action: "archive",
				courseId: "course-builtin-bs",
				archived: false,
			});
			assert.equal(queryTestId("course-archived-notice"), null);
			assert.equal(byTestId("course-item-course-builtin-bs").getAttribute("aria-current"), "true");
		} finally {
			dom.window.HTMLElement.prototype.scrollIntoView = originalScroll;
		}
	});

	test("非导数内置课请求失败可重试、保留所选课程，且在途防双击并支持卸载中止", async () => {
		const snapshot = sampleSnapshot();
		const receivedPacks: string[] = [];
		let capturedSignal: AbortSignal | undefined;
		let resolvePending!: (response: Response) => void;
		let mode: "server-error" | "pending" = "server-error";

		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			const body = JSON.parse(String(init?.body)) as { action: string; pack?: string };
			receivedPacks.push(body.pack ?? "");
			capturedSignal = init?.signal ?? undefined;
			if (mode === "server-error") {
				return Response.json({ error: "欧姆定律课程包暂时不可用" }, { status: 503 });
			}
			return new Promise<Response>((resolve) => {
				resolvePending = resolve;
			});
		};

		await mountWorkspace({ initialCourseId: "course-a" });
		await click("course-header-builtin-switcher");
		await click("course-builtin-option-ohms-law");

		// 失败后提示错误、保持原选中课程，且不重置所选离线课，方便学生直接重试。
		await click("course-start-calculus-header");
		assert.deepEqual(receivedPacks, ["ohms-law"]);
		assert.match(byTestId("course-error-banner").textContent ?? "", /欧姆定律课程包暂时不可用/);
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(byTestId("course-start-calculus-header").getAttribute("data-pack"), "ohms-law");

		// 重试期间同步防双击锁生效，切换按钮也禁用，组件卸载时立即中止请求。
		mode = "pending";
		const actionBtn = byTestId<HTMLButtonElement>("course-start-calculus-header");
		const switcherBtn = byTestId<HTMLButtonElement>("course-header-builtin-switcher");
		await act(async () => {
			actionBtn.click();
			actionBtn.click();
		});
		assert.deepEqual(receivedPacks, ["ohms-law", "ohms-law"], "防双击：在途只允许一次请求");
		assert.equal(actionBtn.disabled, true);
		assert.equal(switcherBtn.disabled, true);
		assert.equal(capturedSignal?.aborted, false);

		await act(async () => {
			root!.unmount();
		});
		root = undefined;
		assert.equal(capturedSignal?.aborted, true, "卸载时应中止在途内置课请求");
		resolvePending(Response.json({ courseId: "course-builtin-ohm", courseState: "created" }));
		await flush();
	});

	test("选课菜单键盘导航、Esc 归还焦点与失焦关闭（容器内切焦不误关，外部失焦与点击关闭且不请求）", async () => {
		const snapshot = sampleSnapshot();
		const postCalls: unknown[] = [];
		globalThis.fetch = async (_input, init) => {
			if ((init?.method ?? "GET") === "GET") return Response.json(snapshot);
			postCalls.push(JSON.parse(String(init?.body)));
			return Response.json({ error: "不应发请求" }, { status: 400 });
		};

		await mountWorkspace({ initialCourseId: "course-a" });
		const switcher = byTestId<HTMLButtonElement>("course-header-builtin-switcher");
		const createBtn = byTestId<HTMLButtonElement>("course-open-create");

		// 1. 触发按钮按 ArrowDown 展开并聚焦当前选项，ArrowDown / ArrowUp / Home / End 循环移动焦点。
		await pressKey(switcher, "ArrowDown");
		const menu = byTestId("course-header-builtin-menu");
		assert.equal(switcher.getAttribute("aria-expanded"), "true");
		assert.equal(document.activeElement, byTestId("course-builtin-option-calculus"));

		await pressKey(menu, "ArrowDown");
		assert.equal(document.activeElement, byTestId("course-builtin-option-ohms-law"));

		await pressKey(menu, "End");
		assert.equal(document.activeElement, byTestId("course-builtin-option-binary-search"));

		await pressKey(menu, "Home");
		assert.equal(document.activeElement, byTestId("course-builtin-option-calculus"));

		await pressKey(menu, "ArrowUp");
		assert.equal(document.activeElement, byTestId("course-builtin-option-binary-search"));

		// 2. 容器内焦点转移（例如从触发按钮或菜单项移到另一个菜单项）绝不误关菜单。
		await dispatchFocusOut(
			byTestId("course-builtin-option-binary-search"),
			byTestId("course-builtin-option-ohms-law"),
		);
		assert.ok(queryTestId("course-header-builtin-menu"), "焦点仍在选课容器内时不得误关菜单");

		// 3. Esc 关闭菜单并归还焦点到切换按钮，不改变当前选项。
		await pressKey(menu, "Escape");
		assert.equal(queryTestId("course-header-builtin-menu"), null);
		assert.equal(switcher.getAttribute("aria-expanded"), "false");
		assert.equal(document.activeElement, switcher, "按 Esc 关闭后焦点应归还切换触发按钮");
		assert.equal(byTestId("course-start-calculus-header").getAttribute("data-pack"), "calculus");

		// 4. 失焦到外部元素（如新建课程按钮）时关闭菜单，且不抢走外部焦点。
		await click("course-header-builtin-switcher");
		assert.ok(queryTestId("course-header-builtin-menu"));
		createBtn.focus();
		await dispatchFocusOut(byTestId("course-builtin-option-calculus"), createBtn);
		assert.equal(queryTestId("course-header-builtin-menu"), null, "焦点移出容器后菜单应关闭");
		assert.equal(switcher.getAttribute("aria-expanded"), "false");
		assert.equal(document.activeElement, createBtn, "失焦关闭菜单不得强行夺回焦点");

		// 5. 失焦到空白（relatedTarget=null）或外部点击也会关闭菜单。
		await click("course-header-builtin-switcher");
		assert.ok(queryTestId("course-header-builtin-menu"));
		await dispatchFocusOut(byTestId("course-builtin-option-calculus"), null);
		assert.equal(queryTestId("course-header-builtin-menu"), null);

		await click("course-header-builtin-switcher");
		assert.ok(queryTestId("course-header-builtin-menu"));
		await act(async () => {
			document.body.dispatchEvent(new dom.window.Event("mousedown", { bubbles: true }));
			await flush();
		});
		assert.equal(queryTestId("course-header-builtin-menu"), null);
		assert.equal(postCalls.length, 0, "键盘导航、Esc、失焦与外部点击全程不发网络请求");
	});
});

describe("切课组件身份隔离（学习报告与练习题管理）", () => {
	test("切课 A → B → A 全程学习报告按钮唯一、不残留旧面板、请求当前课程且同级练习题管理独立重置", async () => {
		const snapshot = sampleSnapshot();
		// 为课程 A 也补充一道题，确保同级 StudentCourseCoach 与 CoursePracticeManager 在 A/B 两门课都实际挂载渲染。
		snapshot.questions.push({
			id: "q-a1",
			topicId: "topic-a1",
			prompt: "两个矩阵相乘需要满足什么维度条件？",
			options: ["前矩阵列数等于后矩阵行数", "两矩阵行数相同", "两矩阵均为方阵", "两矩阵列数相同"],
			source: "course",
			hasHint: true,
		});

		const reportsByCourse: Record<string, CourseReport> = {
			"course-a": {
				kind: "huoran.report",
				version: 1,
				courseRef: "course-a",
				title: "线性代数基础",
				generatedAt: Date.UTC(2026, 11, 27, 8, 0, 0),
				topics: [
					{
						ref: "topic-a1",
						title: "矩阵乘法",
						stage: "mastered",
						attempts: 4,
						independentCorrect: 4,
						activeErrors: 0,
					},
				],
			},
			"course-b": {
				kind: "huoran.report",
				version: 1,
				courseRef: "course-b",
				title: "微积分 · 导数基础",
				generatedAt: Date.UTC(2026, 11, 27, 9, 0, 0),
				topics: [
					{
						ref: "topic-b1",
						title: "平均变化率与瞬时变化率",
						stage: "mastered",
						attempts: 5,
						independentCorrect: 4,
						activeErrors: 0,
					},
					{
						ref: "topic-b2",
						title: "导数的几何意义",
						stage: "guided",
						attempts: 3,
						independentCorrect: 1,
						activeErrors: 1,
					},
				],
			},
		};

		const requestedCoachCourseIds: string[] = [];
		const consoleErrors: string[] = [];
		const originalConsoleError = console.error;
		console.error = (...args: unknown[]) => {
			consoleErrors.push(args.map(String).join(" "));
		};

		globalThis.fetch = async (input) => {
			const url = new URL(String(input), "http://localhost:3000");
			if (url.pathname === "/api/huoran/learning") {
				return Response.json(snapshot);
			}
			if (url.pathname === "/api/huoran/learning/coaching") {
				const courseId = url.searchParams.get("courseId") ?? "";
				requestedCoachCourseIds.push(courseId);
				const report = reportsByCourse[courseId];
				assert.ok(report, `unexpected coaching request for courseId=${courseId}`);
				return Response.json({ report, feedback: [] });
			}
			return Response.json({ error: `unexpected url ${url.pathname}` }, { status: 400 });
		};

		const assertSingleFreshControls = (step: string) => {
			assert.equal(
				document.querySelectorAll('[data-testid="course-report-toggle"]').length,
				1,
				`${step}：学习报告按钮必须唯一`,
			);
			assert.equal(
				document.querySelectorAll('[data-testid="course-coach-panel"]').length,
				0,
				`${step}：切课后不得残留已展开的旧学习报告面板`,
			);
			assert.equal(
				document.querySelectorAll('[data-testid="course-practice-manager-toggle"]').length,
				1,
				`${step}：同级练习题管理入口必须唯一`,
			);
			assert.equal(
				document.querySelectorAll('[data-testid="course-practice-manager-panel"]').length,
				0,
				`${step}：切课后同级练习题管理面板应随新课程独立重置为收起`,
			);
		};

		try {
			// 1. 初始位于课程 A：打开学习报告与同级练习题管理。
			await mountWorkspace({ initialCourseId: "course-a" });
			assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
			assertSingleFreshControls("初始课程 A");

			await click("course-report-toggle");
			assert.deepEqual(requestedCoachCourseIds, ["course-a"]);
			assert.equal(document.querySelectorAll('[data-testid="course-report-toggle"]').length, 1);
			assert.equal(document.querySelectorAll('[data-testid="course-coach-panel"]').length, 1);
			assert.match(byTestId("course-report-preview").textContent ?? "", /线性代数基础/);
			assert.doesNotMatch(byTestId("course-report-preview").textContent ?? "", /微积分 · 导数基础/);

			await click("course-practice-manager-toggle");
			assert.ok(queryTestId("course-practice-manager-panel"));
			assert.ok(queryTestId("course-practice-question-q-a1"));
			assert.equal(queryTestId("course-practice-question-q-b1"), null);

			// 同一课程重复点击保持稳定实例，不误卸载已展开面板。
			await click("course-item-course-a");
			assert.equal(document.querySelectorAll('[data-testid="course-report-toggle"]').length, 1);
			assert.equal(document.querySelectorAll('[data-testid="course-coach-panel"]').length, 1);
			assert.ok(queryTestId("course-practice-manager-panel"));

			// 2. 切课 A → B：旧组件完整卸载，按钮唯一且无残留面板；再次展开只请求课程 B。
			await click("course-item-course-b");
			assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
			assertSingleFreshControls("切到课程 B");

			await click("course-report-toggle");
			assert.deepEqual(requestedCoachCourseIds, ["course-a", "course-b"]);
			assert.equal(document.querySelectorAll('[data-testid="course-report-toggle"]').length, 1);
			assert.equal(document.querySelectorAll('[data-testid="course-coach-panel"]').length, 1);
			assert.match(byTestId("course-report-preview").textContent ?? "", /微积分 · 导数基础/);
			assert.doesNotMatch(byTestId("course-report-preview").textContent ?? "", /线性代数基础/);

			await click("course-practice-manager-toggle");
			assert.ok(queryTestId("course-practice-manager-panel"));
			assert.ok(queryTestId("course-practice-question-q-b1"));
			assert.ok(queryTestId("course-practice-question-q-b2"));
			assert.equal(queryTestId("course-practice-question-q-a1"), null);

			// 3. 切课 B → A：再次确认不重复渲染按钮、不残留 B 面板，打开报告请求课程 A。
			await click("course-item-course-a");
			assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
			assertSingleFreshControls("切回课程 A");

			await click("course-report-toggle");
			assert.deepEqual(requestedCoachCourseIds, ["course-a", "course-b", "course-a"]);
			assert.equal(document.querySelectorAll('[data-testid="course-report-toggle"]').length, 1);
			assert.equal(document.querySelectorAll('[data-testid="course-coach-panel"]').length, 1);
			assert.match(byTestId("course-report-preview").textContent ?? "", /线性代数基础/);
			assert.doesNotMatch(byTestId("course-report-preview").textContent ?? "", /微积分 · 导数基础/);

			await click("course-practice-manager-toggle");
			assert.ok(queryTestId("course-practice-manager-panel"));
			assert.ok(queryTestId("course-practice-question-q-a1"));
			assert.equal(queryTestId("course-practice-question-q-b1"), null);

			// 反例防护：同级节点绝不能触发 React 重复 key 警告。
			assert.equal(
				consoleErrors.some((msg) => msg.includes("Encountered two children with the same key")),
				false,
				`不应出现同级重复 key 警告，实际输出: ${consoleErrors.join("\n")}`,
			);
		} finally {
			console.error = originalConsoleError;
		}
	});
});
