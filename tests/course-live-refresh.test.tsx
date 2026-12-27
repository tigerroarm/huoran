import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { parseHTML } from "linkedom";
import type {
	CourseFeedback,
	CourseReport,
	LearningCommand,
	LearningSnapshot,
	LearningStage,
} from "../src/core/index.ts";
import type { NotifySource } from "../components/server-events.tsx";

const dom = parseHTML("<!doctype html><html><head></head><body></body></html>");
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
const scrollCalls: Element[] = [];
const replacedUrls: string[] = [];
const pushedUrls: string[] = [];

dom.window.HTMLElement.prototype.focus = function () {
	focusedElement = this;
};
dom.window.HTMLElement.prototype.scrollIntoView = function () {
	scrollCalls.push(this);
};
Object.defineProperty(dom.document, "activeElement", {
	configurable: true,
	get: () => focusedElement ?? dom.document.body,
});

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
dom.window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
	cb(0);
	return 1;
}) as typeof dom.window.requestAnimationFrame;
dom.window.cancelAnimationFrame = () => {};

Object.assign(globalThis, {
	self: dom.window,
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Event: dom.window.Event,
	KeyboardEvent: dom.window.KeyboardEvent,
	CustomEvent: dom.window.CustomEvent,
	Node: dom.window.Node,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { CourseWorkspace } = await import("../components/huoran/course-workspace.tsx");
const { ServerEventsProvider } = await import("../components/server-events.tsx");

const originalFetch = globalThis.fetch;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const originalCreateElement = dom.document.createElement;

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement | undefined;

interface ControlledNotifySource extends NotifySource {
	push(name: string, payload: unknown): void;
	open(): void;
}

function createFakeSource(): ControlledNotifySource {
	const events = new Map<string, Set<(data: string) => void>>();
	const opens = new Set<() => void>();
	return {
		close() {},
		onOpen(cb) {
			opens.add(cb);
		},
		onEvent(name, cb) {
			const set = events.get(name) ?? new Set();
			events.set(name, set);
			set.add(cb);
		},
		push(name, payload) {
			for (const cb of events.get(name) ?? []) cb(JSON.stringify(payload));
		},
		open() {
			for (const cb of opens) cb();
		},
	};
}

function makeDeferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const flush = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

interface SnapshotOptions {
	b2Attempts?: number;
	b2IndependentCorrect?: number;
	b2ActiveErrors?: number;
	b2Stage?: LearningStage;
	b2Reason?: string;
	bGoal?: string;
	includeB2Question?: boolean;
}

function makeSnapshot(options: SnapshotOptions = {}): LearningSnapshot {
	const b2ActiveErrors = options.b2ActiveErrors ?? 0;
	return {
		courses: [
			{
				id: "course-a",
				title: "线性代数基础",
				goal: "掌握矩阵乘法与秩",
				minutes: 30,
				createdAt: Date.UTC(2026, 11, 1),
			},
			{
				id: "course-b",
				title: "微积分 · 导数基础",
				goal: options.bGoal ?? "独立完成求导",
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
				attempts: 2,
				independentCorrect: 2,
				activeErrors: 0,
				reason: "已掌握。",
				prerequisites: [],
			},
			{
				id: "topic-b1",
				courseId: "course-b",
				title: "平均变化率",
				stage: "mastered",
				attempts: 2,
				independentCorrect: 2,
				activeErrors: 0,
				reason: "已稳定掌握。",
				prerequisites: [],
			},
			{
				id: "topic-b2",
				courseId: "course-b",
				title: "导数的几何意义",
				stage: options.b2Stage ?? "new",
				attempts: options.b2Attempts ?? 0,
				independentCorrect: options.b2IndependentCorrect ?? 0,
				activeErrors: b2ActiveErrors,
				reason: options.b2Reason ?? "尚未作答。",
				prerequisites: ["topic-b1"],
			},
		],
		questions: options.includeB2Question
			? [
					{
						id: "q-b2",
						topicId: "topic-b2",
						prompt: "导数在一点对应图像上的什么？",
						options: ["切线斜率", "曲线面积"],
						source: "course",
						hasHint: true,
					},
				]
			: [],
		mistakes: [],
		plan: [],
		minutes: 25,
		date: "2026-12-27",
		stats: {
			masteredToday: 0,
			masteredWeek: 2,
			correctedToday: 0,
			due: 0,
			openErrors: b2ActiveErrors,
			delayedCorrect: 0,
			delayedTotal: 0,
		},
	};
}

function makeReport(snapshot: LearningSnapshot, courseId: string, generatedAt: number): CourseReport {
	const course = snapshot.courses.find((item) => item.id === courseId);
	assert.ok(course, `expected course ${courseId}`);
	return {
		kind: "huoran.report",
		version: 1,
		courseRef: `ref-${courseId}`,
		title: course.title,
		generatedAt,
		topics: snapshot.topics
			.filter((topic) => topic.courseId === courseId)
			.map((topic) => ({
				ref: topic.id,
				title: topic.title,
				stage: topic.stage,
				attempts: topic.attempts,
				independentCorrect: topic.independentCorrect,
				activeErrors: topic.activeErrors,
			})),
	};
}

function makeFeedback(courseId: string, text: string): CourseFeedback {
	return {
		kind: "huoran.feedback",
		version: 1,
		courseRef: `ref-${courseId}`,
		createdAt: Date.UTC(2026, 11, 27, 9, 30, 0),
		comments: [{ topicRef: "topic-b2", text }],
	};
}

function createServer(initialSnapshot: LearningSnapshot) {
	let reportSeq = 0;
	const state = {
		snapshot: initialSnapshot,
		snapshotGets: 0,
		coachingGets: [] as string[],
		posts: [] as LearningCommand[],
		holdSnapshot: null as ReturnType<typeof makeDeferred<Response>> | null,
		holdCoaching: null as ReturnType<typeof makeDeferred<Response>> | null,
		failNextSnapshot: false,
		failNextCoaching: false,
		feedbackByCourse: {} as Record<string, CourseFeedback[]>,
		fetchImpl: null as unknown as typeof fetch,
	};
	const nextReport = (courseId: string) =>
		makeReport(state.snapshot, courseId, Date.UTC(2026, 11, 27, 8, 0, reportSeq++));
	state.fetchImpl = async (input, init) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		if (method === "GET") {
			if (url.startsWith("/api/huoran/learning/coaching")) {
				const courseId = new URL(url, "http://localhost").searchParams.get("courseId") ?? "";
				state.coachingGets.push(courseId);
				if (state.holdCoaching) {
					const pending = state.holdCoaching;
					state.holdCoaching = null;
					return pending.promise;
				}
				if (state.failNextCoaching) {
					state.failNextCoaching = false;
					return Response.json({ error: "报告服务暂不可用" }, { status: 503 });
				}
				return Response.json({
					report: nextReport(courseId),
					feedback: [...(state.feedbackByCourse[courseId] ?? [])],
				});
			}
			if (url.startsWith("/api/huoran/learning")) {
				state.snapshotGets += 1;
				if (state.holdSnapshot) {
					const pending = state.holdSnapshot;
					state.holdSnapshot = null;
					return pending.promise;
				}
				if (state.failNextSnapshot) {
					state.failNextSnapshot = false;
					return Response.json({ error: "后台刷新临时失败" }, { status: 500 });
				}
				return Response.json(state.snapshot);
			}
			throw new Error(`unexpected GET ${url}`);
		}
		if (url === "/api/huoran/learning") {
			const command = JSON.parse(String(init?.body)) as LearningCommand;
			state.posts.push(command);
			if (command.action === "update") {
				const target = state.snapshot.courses.find((course) => course.id === command.courseId);
				assert.ok(target);
				target.title = command.title;
				target.goal = command.goal;
				if (command.examDate !== undefined) target.examDate = command.examDate;
				target.minutes = command.minutes;
				return Response.json({ courseId: command.courseId });
			}
			if (command.action === "generate") {
				const id = `q-${command.topicId}`;
				if (!state.snapshot.questions.some((question) => question.id === id)) {
					state.snapshot.questions.push({
						id,
						topicId: command.topicId,
						prompt: "生成练习题",
						options: ["正确选项", "干扰选项"],
						source: "generated",
						hasHint: true,
					});
				}
				return Response.json({ questionId: id });
			}
			if (command.action === "archive") {
				const target = state.snapshot.courses.find((course) => course.id === command.courseId);
				assert.ok(target);
				if (command.archived) target.archivedAt = Date.UTC(2026, 11, 27, 8, 0, 0);
				else delete target.archivedAt;
				return Response.json({ courseId: command.courseId });
			}
			return Response.json({ error: "unexpected command" }, { status: 400 });
		}
		if (url === "/api/huoran/learning/coaching") {
			const body = JSON.parse(String(init?.body)) as {
				action: "save" | "remove";
				courseId: string;
				feedback: CourseFeedback;
			};
			const list = state.feedbackByCourse[body.courseId] ?? (state.feedbackByCourse[body.courseId] = []);
			if (body.action === "save") list.push(body.feedback);
			else {
				state.feedbackByCourse[body.courseId] = list.filter(
					(item) => JSON.stringify(item) !== JSON.stringify(body.feedback),
				);
			}
			return Response.json({
				report: nextReport(body.courseId),
				feedback: [...(state.feedbackByCourse[body.courseId] ?? [])],
			});
		}
		throw new Error(`unexpected ${method} ${url}`);
	};
	globalThis.fetch = state.fetchImpl;
	return state;
}

function byTestId<T extends HTMLElement = HTMLElement>(id: string): T {
	const node = document.querySelector<T>(`[data-testid="${id}"]`);
	assert.ok(node, `expected element [data-testid="${id}"]`);
	return node;
}

function queryTestId<T extends HTMLElement = HTMLElement>(id: string): T | null {
	return document.querySelector<T>(`[data-testid="${id}"]`);
}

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
		await flush(0);
	});
}

async function submitForm(formTestId: string) {
	const form = byTestId(formTestId);
	const formEl = form.tagName === "FORM" ? form : form.querySelector("form");
	assert.ok(formEl, `expected <form> inside ${formTestId}`);
	await act(async () => {
		formEl.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
		await flush(20);
	});
}

async function mountCourse(
	source: ControlledNotifySource | null,
	initialCourseId = "course-b",
	wrapped: "loaded" | "pending" = "loaded",
) {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		const workspace = <CourseWorkspace timeZone="Asia/Shanghai" initialCourseId={initialCourseId} />;
		root!.render(
			source ? (
				<ServerEventsProvider connect={() => source}>{workspace}</ServerEventsProvider>
			) : (
				workspace
			),
		);
		if (wrapped === "loaded") await flush(25);
		else await flush(5);
	});
}

async function pushLearningChanged(source: ControlledNotifySource, waitMs = 140) {
	await act(async () => {
		source.push("learning-changed", {});
		await flush(waitMs);
	});
}

const downloads: { filename: string; blob: Blob }[] = [];
const blobByUrl = new Map<string, Blob>();
let blobSeq = 0;

function installDownloadCapture() {
	downloads.length = 0;
	blobByUrl.clear();
	blobSeq = 0;
	URL.createObjectURL = ((blob: Blob) => {
		const url = `blob:course-live-${++blobSeq}`;
		blobByUrl.set(url, blob);
		return url;
	}) as typeof URL.createObjectURL;
	URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
	dom.document.createElement = ((tag: string, ...args: unknown[]) => {
		const element = (originalCreateElement as (...args: unknown[]) => Element).call(
			dom.document,
			tag,
			...args,
		) as HTMLElement;
		if (String(tag).toLowerCase() === "a") {
			const anchor = element as HTMLAnchorElement;
			anchor.click = () => {
				const href = anchor.getAttribute("href");
				const blob = href ? blobByUrl.get(href) : undefined;
				assert.ok(blob, "下载锚点应指向本次生成的 Blob");
				downloads.push({ filename: anchor.getAttribute("download") ?? "", blob });
			};
		}
		return element;
	}) as typeof dom.document.createElement;
}

function restoreDownloadCapture() {
	URL.createObjectURL = originalCreateObjectURL;
	URL.revokeObjectURL = originalRevokeObjectURL;
	dom.document.createElement = originalCreateElement;
}

beforeEach(() => {
	installDownloadCapture();
});

afterEach(async () => {
	await act(async () => {
		root?.unmount();
		await flush(0);
	});
	host?.remove();
	root = undefined;
	host = undefined;
	focusedElement = undefined;
	scrollCalls.length = 0;
	replacedUrls.length = 0;
	pushedUrls.length = 0;
	currentHref = "http://localhost:3000/courses";
	globalThis.fetch = originalFetch;
	restoreDownloadCapture();
});

describe("课程页实时刷新契约", () => {
	test("跨 tab 更新汇总/详情/已展开报告与下载，保留表单和反馈草稿、焦点、打开状态且无变更不重拉报告", async () => {
		const source = createFakeSource();
		const server = createServer(makeSnapshot());

		await mountCourse(source);
		assert.equal(server.snapshotGets, 1);
		assert.equal(server.coachingGets.length, 0, "未展开报告不得请求");
		assert.match(byTestId("course-header-summary").textContent ?? "", /未解决错题 0 道/);
		assert.match(byTestId("course-detail-pending").textContent ?? "", /未解决错题 0/);
		assert.match(byTestId("course-topic-row-topic-b2").textContent ?? "", /已答 0 次/);

		// 打开报告、编辑计划、新建课程与反馈导入草稿，保持报告/表单同时展开。
		await click("course-report-toggle");
		assert.deepEqual(server.coachingGets, ["course-b"]);
		assert.match(byTestId("course-report-topic-1").textContent ?? "", /作答 0/);
		assert.match(byTestId("course-report-topic-1").textContent ?? "", /待订正错题 0/);

		await click("course-edit-toggle");
		await setInputValue("course-edit-goal", "编辑草稿不能被后台刷新清空");
		await click("course-open-create");
		await setInputValue("course-create-title", "新建课程草稿");
		await click("course-feedback-import-toggle");
		await setInputValue("course-feedback-import-textarea", "反馈草稿不会被后台刷新清空");
		const feedbackDraft = byTestId<HTMLTextAreaElement>("course-feedback-import-textarea");
		feedbackDraft.focus();
		const reportPanelNode = byTestId("course-coach-panel");
		const editGoalNode = byTestId<HTMLInputElement>("course-edit-goal");
		const createTitleNode = byTestId<HTMLInputElement>("course-create-title");
		const scrollCountBefore = scrollCalls.length;

		// 另一台设备答错一次：工作台静默更新汇总/详情，已展开报告同步更新。
		server.snapshot = makeSnapshot({
			b2Attempts: 2,
			b2Stage: "guided",
			b2ActiveErrors: 1,
			b2Reason: "先订正错题。",
		});
		await pushLearningChanged(source);

		assert.equal(server.snapshotGets, 2);
		assert.deepEqual(server.coachingGets, ["course-b", "course-b"]);
		assert.match(byTestId("course-header-summary").textContent ?? "", /未解决错题 1 道/);
		assert.match(byTestId("course-detail-pending").textContent ?? "", /未解决错题 1/);
		assert.match(byTestId("course-topic-row-topic-b2").textContent ?? "", /已答 2 次/);
		assert.match(byTestId("course-topic-row-topic-b2").textContent ?? "", /待订正 1/);
		assert.match(byTestId("course-report-topic-1").textContent ?? "", /作答 2/);
		assert.match(byTestId("course-report-topic-1").textContent ?? "", /待订正错题 1/);
		assert.equal(byTestId("course-coach-panel"), reportPanelNode, "已展开报告不得重挂载");
		assert.equal(byTestId("course-edit-goal"), editGoalNode);
		assert.equal(byTestId("course-create-title"), createTitleNode);
		assert.equal(byTestId<HTMLInputElement>("course-edit-goal").value, "编辑草稿不能被后台刷新清空");
		assert.equal(byTestId<HTMLInputElement>("course-create-title").value, "新建课程草稿");
		assert.equal(byTestId("course-create-form") !== null, true, "新建面板保持打开");
		assert.equal(byTestId("course-feedback-import-form") !== null, true, "反馈导入面板保持打开");
		assert.equal(byTestId<HTMLTextAreaElement>("course-feedback-import-textarea").value, "反馈草稿不会被后台刷新清空");
		assert.equal(document.activeElement, feedbackDraft, "当前焦点保持在反馈草稿输入框");
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");
		assert.equal(byTestId("course-item-course-b").getAttribute("aria-current"), "true");
		assert.match(currentHref, /id=course-b/);
		assert.equal(scrollCalls.length, scrollCountBefore, "后台刷新不得改动滚动位置");
		assert.equal(queryTestId("course-error-banner"), null);

		await click("course-report-download");
		assert.equal(downloads.length, 1);
		const downloaded = JSON.parse(await downloads[0]!.blob.text()) as CourseReport;
		const downloadedB2 = downloaded.topics.find((topic) => topic.ref === "topic-b2");
		assert.equal(downloadedB2?.attempts, 2, "下载应使用刷新后的最新报告");
		assert.equal(downloadedB2?.activeErrors, 1);

		// 没有真实进度变更的通知：只需工作台确认快照，不重复请求已展开报告。
		const unchanged = makeSnapshot({
			b2Attempts: 2,
			b2Stage: "guided",
			b2ActiveErrors: 1,
			b2Reason: "先订正错题。",
		});
		server.snapshot = unchanged;
		await pushLearningChanged(source);
		assert.equal(server.snapshotGets, 3);
		assert.equal(server.coachingGets.length, 2, "进度签名未变不得追加报告请求");
		await act(async () => {
			await flush(150);
		});
		assert.equal(server.snapshotGets, 3, "静置不得自触发循环请求");
		assert.equal(server.coachingGets.length, 2);
	});

	test("首屏不重复、连续通知合并且最终同步；后台失败静默保留、离线恢复补刷，未展开报告不请求", async () => {
		const source = createFakeSource();
		const server = createServer(makeSnapshot());
		const initialResponse = makeDeferred<Response>();
		server.holdSnapshot = initialResponse;

		await mountCourse(source, "course-b", "pending");
		assert.equal(server.snapshotGets, 1);
		await act(async () => {
			source.open();
			await flush(30);
		});
		assert.equal(server.snapshotGets, 1, "首屏在途时 SSE 首次 open 不得重复请求");

		await act(async () => {
			initialResponse.resolve(Response.json(server.snapshot));
			await flush(30);
		});
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");

		await click("course-open-import");
		await setInputValue("course-import-textarea", "{\"course\":{\"title\":\"导入草稿\"}}");
		const importDraft = byTestId<HTMLTextAreaElement>("course-import-textarea");
		importDraft.focus();

		// 连续 5 次通知合并为 1 次；飞行中再发 3 次，结束后串行补刷 1 次。
		server.snapshot = makeSnapshot({
			b2Attempts: 2,
			b2Stage: "guided",
			b2ActiveErrors: 1,
			b2Reason: "先订正错题。",
		});
		const heldBackground = makeDeferred<Response>();
		server.holdSnapshot = heldBackground;
		await act(async () => {
			for (let index = 0; index < 5; index += 1) source.push("learning-changed", {});
			await flush(90);
		});
		assert.equal(server.snapshotGets, 2, "短窗内多次通知只发起 1 次后台请求");
		await act(async () => {
			source.push("learning-changed", {});
			source.push("learning-changed", {});
			source.push("learning-changed", {});
			await flush(90);
		});
		assert.equal(server.snapshotGets, 2, "后台请求在途时不得并发叠发");
		await act(async () => {
			heldBackground.resolve(Response.json(server.snapshot));
			await flush(120);
		});
		assert.equal(server.snapshotGets, 3, "在途期间积压的通知应在结束后合并补刷 1 次");
		assert.match(byTestId("course-header-summary").textContent ?? "", /未解决错题 1 道/);
		assert.match(byTestId("course-topic-row-topic-b2").textContent ?? "", /已答 2 次/);
		assert.equal(server.coachingGets.length, 0, "未展开的报告不得随课程快照逐个请求");
		assert.equal(byTestId<HTMLTextAreaElement>("course-import-textarea").value, "{\"course\":{\"title\":\"导入草稿\"}}");
		assert.equal(document.activeElement, importDraft);

		// 后台 500 失败：保留当前内容与草稿，不弹错误、不切加载态。
		server.failNextSnapshot = true;
		await pushLearningChanged(source);
		assert.equal(server.snapshotGets, 4);
		assert.match(byTestId("course-header-summary").textContent ?? "", /未解决错题 1 道/);
		assert.equal(byTestId<HTMLTextAreaElement>("course-import-textarea").value, "{\"course\":{\"title\":\"导入草稿\"}}");
		assert.equal(queryTestId("course-error-banner"), null);
		assert.equal(queryTestId("course-load-error"), null);
		assert.equal(queryTestId("course-loading"), null);

		// 断网后恢复：offline/online 触发补刷，更新到最新进度并保留草稿与焦点。
		server.snapshot = makeSnapshot({
			b2Attempts: 3,
			b2Stage: "guided",
			b2ActiveErrors: 1,
			b2Reason: "继续订正。",
		});
		await act(async () => {
			dom.window.dispatchEvent(new dom.window.Event("offline"));
			await flush(5);
		});
		await act(async () => {
			dom.window.dispatchEvent(new dom.window.Event("online"));
			await flush(120);
		});
		assert.equal(server.snapshotGets, 5, "恢复联网应补刷一次最新快照");
		assert.match(byTestId("course-topic-row-topic-b2").textContent ?? "", /已答 3 次/);
		assert.equal(byTestId<HTMLTextAreaElement>("course-import-textarea").value, "{\"course\":{\"title\":\"导入草稿\"}}");
		assert.equal(document.activeElement, importDraft);

		await act(async () => {
			await flush(150);
		});
		assert.equal(server.snapshotGets, 5, "恢复后静置不得循环请求");
	});

	test("后台慢请求不得覆盖用户切课，也不得覆盖保存与出题等前台动作结果", async () => {
		const source = createFakeSource();
		const server = createServer(makeSnapshot());
		await mountCourse(source, "course-b");

		// 1. 慢后台在途时切课：迟到响应只能更新数据，不能改回旧选中课程。
		server.snapshot = makeSnapshot({
			b2Attempts: 2,
			b2Stage: "guided",
			b2ActiveErrors: 1,
			b2Reason: "先订正错题。",
		});
		const slowAfterSwitch = makeDeferred<Response>();
		server.holdSnapshot = slowAfterSwitch;
		await pushLearningChanged(source, 90);
		assert.equal(server.snapshotGets, 2);
		await click("course-item-course-a");
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");

		await act(async () => {
			slowAfterSwitch.resolve(Response.json(server.snapshot));
			await flush(60);
		});
		assert.equal(byTestId("course-detail-title").textContent, "线性代数基础");
		assert.equal(byTestId("course-item-course-a").getAttribute("aria-current"), "true");
		assert.equal(currentHref, "http://localhost:3000/courses?id=course-a");
		assert.match(byTestId("course-header-summary").textContent ?? "", /未解决错题 1 道/);

		// 2. 慢后台旧快照在途时保存编辑：保存结果不得被旧响应覆盖。
		await click("course-item-course-b");
		const staleSnapshot = makeSnapshot();
		const slowBeforeSave = makeDeferred<Response>();
		server.holdSnapshot = slowBeforeSave;
		await pushLearningChanged(source, 90);
		assert.equal(server.snapshotGets, 3);
		await click("course-edit-toggle");
		await setInputValue("course-edit-goal", "保存后的新目标");
		await submitForm("course-edit-form");
		assert.equal(byTestId("course-detail-goal").textContent, "保存后的新目标");
		assert.equal(queryTestId("course-edit-form"), null);

		await act(async () => {
			slowBeforeSave.resolve(Response.json(staleSnapshot));
			await flush(60);
		});
		assert.equal(byTestId("course-detail-goal").textContent, "保存后的新目标");
		assert.equal(byTestId("course-detail-title").textContent, "微积分 · 导数基础");

		// 3. 慢后台旧快照在途时生成练习题：新题入口不得被旧响应回退。
		const slowBeforeGenerate = makeDeferred<Response>();
		server.holdSnapshot = slowBeforeGenerate;
		await pushLearningChanged(source, 90);
		assert.equal(server.snapshotGets, 5);
		await click("topic-generate-topic-b2");
		assert.ok(queryTestId("topic-review-topic-b2"), "出题成功后应立即出现练习入口");
		const staleWithoutQuestion = makeSnapshot({ bGoal: "保存后的新目标" });
		await act(async () => {
			slowBeforeGenerate.resolve(Response.json(staleWithoutQuestion));
			await flush(60);
		});
		assert.ok(queryTestId("topic-review-topic-b2"), "迟到旧快照不得回退出题结果");
		assert.equal(queryTestId("course-error-banner"), null);
	});

	test("已展开报告静默刷新不覆盖反馈保存，失败保留旧报告且新变化后可恢复", async () => {
		const source = createFakeSource();
		const initialSnapshot = makeSnapshot();
		const server = createServer(initialSnapshot);
		await mountCourse(source);

		await click("course-report-toggle");
		assert.deepEqual(server.coachingGets, ["course-b"]);
		await click("course-feedback-import-toggle");
		const incoming = makeFeedback("course-b", "先画割线再观察切线。");
		await setInputValue("course-feedback-import-textarea", JSON.stringify(incoming));
		await click("course-feedback-parse");
		assert.ok(queryTestId("course-feedback-preview"));

		// 进度变化触发静默报告请求，但该请求被慢网络挂起。
		server.snapshot = makeSnapshot({
			b2Attempts: 2,
			b2Stage: "guided",
			b2ActiveErrors: 1,
			b2Reason: "先订正错题。",
		});
		const slowReport = makeDeferred<Response>();
		server.holdCoaching = slowReport;
		await pushLearningChanged(source);
		assert.deepEqual(server.coachingGets, ["course-b", "course-b"]);
		assert.ok(queryTestId("course-feedback-preview"), "静默刷新不得清空导入预览");

		// 用户保存反馈：迟到的旧报告响应不得覆盖保存结果与更新后的报告。
		await click("course-feedback-confirm-save");
		assert.match(byTestId("course-feedback-item-0").textContent ?? "", /先画割线再观察切线/);
		assert.match(byTestId("course-report-topic-1").textContent ?? "", /作答 2/);
		const staleReport = makeReport(initialSnapshot, "course-b", Date.UTC(2026, 11, 27, 8, 30, 0));
		await act(async () => {
			slowReport.resolve(Response.json({ report: staleReport, feedback: [] }));
			await flush(60);
		});
		assert.match(byTestId("course-feedback-item-0").textContent ?? "", /先画割线再观察切线/);
		assert.match(byTestId("course-report-topic-1").textContent ?? "", /作答 2/);

		// 静默刷新失败：保留旧报告/反馈、不显示错误，且同一签名不循环重试。
		server.failNextCoaching = true;
		server.snapshot = makeSnapshot({
			b2Attempts: 3,
			b2Stage: "guided",
			b2ActiveErrors: 1,
			b2Reason: "继续订正。",
		});
		await pushLearningChanged(source, 150);
		assert.deepEqual(server.coachingGets, ["course-b", "course-b", "course-b"]);
		assert.equal(queryTestId("course-report-error"), null);
		assert.ok(queryTestId("course-coach-panel"));
		assert.match(byTestId("course-report-topic-1").textContent ?? "", /作答 2/);
		assert.match(byTestId("course-feedback-item-0").textContent ?? "", /先画割线再观察切线/);
		await act(async () => {
			await flush(150);
		});
		assert.equal(server.coachingGets.length, 3, "失败后不得在同一进度签名上循环重试");

		// 新进度变化应再次静默刷新并恢复更新。
		server.snapshot = makeSnapshot({
			b2Attempts: 4,
			b2Stage: "guided",
			b2ActiveErrors: 1,
			b2Reason: "继续订正。",
		});
		await pushLearningChanged(source, 150);
		assert.equal(server.coachingGets.length, 4);
		assert.match(byTestId("course-report-topic-1").textContent ?? "", /作答 4/);
		assert.match(byTestId("course-feedback-item-0").textContent ?? "", /先画割线再观察切线/);
		assert.equal(queryTestId("course-report-error"), null);
	});
});
