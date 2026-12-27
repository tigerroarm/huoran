import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { parseHTML } from "linkedom";
import type { CourseFeedback, CourseReport, LearningSnapshot } from "../src/core/index.ts";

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

dom.window.HTMLElement.prototype.focus = function () {
	focusedElement = this;
};
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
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
		if (url != null) currentHref = new URL(String(url), currentHref).toString();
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
const coachHelpers = await import("../components/huoran/course-coach.tsx");

const originalFetch = globalThis.fetch;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const originalCreateElement = dom.document.createElement;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement | undefined;

const downloads: { filename: string; blob: Blob; href: string | null }[] = [];
const blobByUrl = new Map<string, Blob>();
const revokedUrls: string[] = [];
let blobSeq = 0;

function installDownloadCapture() {
	downloads.length = 0;
	blobByUrl.clear();
	revokedUrls.length = 0;
	blobSeq = 0;
	URL.createObjectURL = ((blob: Blob) => {
		const url = `blob:coach-${++blobSeq}`;
		blobByUrl.set(url, blob);
		return url;
	}) as typeof URL.createObjectURL;
	URL.revokeObjectURL = ((url: string) => {
		revokedUrls.push(url);
	}) as typeof URL.revokeObjectURL;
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
				downloads.push({ filename: anchor.getAttribute("download") ?? "", blob, href });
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

function sampleSnapshot(): LearningSnapshot {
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
		],
		topics: [
			{
				id: "topic-b1",
				courseId: "course-b",
				title: "平均变化率与瞬时变化率",
				stage: "mastered",
				attempts: 5,
				independentCorrect: 4,
				activeErrors: 0,
				reason: "已通过基础题与变式题验证。",
				prerequisites: [],
			},
			{
				id: "topic-b2",
				courseId: "course-b",
				title: "导数的几何意义",
				stage: "guided",
				attempts: 3,
				independentCorrect: 1,
				activeErrors: 1,
				reason: "需先修复错题。",
				prerequisites: ["topic-b1"],
			},
		],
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

function sampleReport(overrides: Partial<CourseReport> = {}): CourseReport {
	return {
		kind: "huoran.report",
		version: 1,
		courseRef: "course-b",
		title: "微积分 · 导数基础",
		generatedAt: Date.UTC(2026, 11, 27, 8, 0, 0),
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
		...overrides,
	};
}

function sampleFeedback(overrides: Partial<CourseFeedback> = {}): CourseFeedback {
	return {
		kind: "huoran.feedback",
		version: 1,
		courseRef: "course-b",
		createdAt: Date.UTC(2026, 11, 27, 9, 30, 0),
		comments: [{ topicRef: "topic-b2", text: "先画出割线，再观察切线斜率。" }],
		...overrides,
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

const flush = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

async function click(id: string) {
	await act(async () => {
		byTestId(id).click();
		await flush();
	});
}

async function clickElement(element: HTMLElement) {
	await act(async () => {
		element.click();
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

async function selectFile(id: string, file: File) {
	const input = byTestId<HTMLInputElement>(id);
	Object.defineProperty(input, "files", { configurable: true, value: [file] });
	await act(async () => {
		input.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		await flush(20);
	});
}

async function pressEscape(target: Element) {
	const event = new dom.window.Event("keydown", { bubbles: true, cancelable: true });
	Object.defineProperty(event, "key", { value: "Escape" });
	await act(async () => {
		target.dispatchEvent(event);
		await flush(0);
	});
}

async function mountWorkspace() {
	host = document.createElement("div");
	document.body.appendChild(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(<CourseWorkspace timeZone="Asia/Shanghai" />);
		await flush();
	});
}

beforeEach(() => {
	installDownloadCapture();
});

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	host?.remove();
	root = undefined;
	host = undefined;
	focusedElement = undefined;
	currentHref = "http://localhost:3000/courses";
	globalThis.fetch = originalFetch;
	restoreDownloadCapture();
});

function mockWorkspaceFetch(options: {
	snapshot: LearningSnapshot;
	coachingGet?: () => Promise<Response> | Response;
	coachingPost?: (body: Record<string, unknown>) => Promise<Response> | Response;
}) {
	const requests: { url: string; method: string; body?: Record<string, unknown> }[] = [];
	globalThis.fetch = async (input, init) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		if (url.startsWith("/api/huoran/learning/coaching")) {
			if (method === "GET") {
				requests.push({ url, method });
				assert.equal(url, "/api/huoran/learning/coaching?courseId=course-b");
				if (!options.coachingGet) throw new Error("unexpected coaching GET");
				return options.coachingGet();
			}
			const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			requests.push({ url, method, body });
			assert.equal(url, "/api/huoran/learning/coaching");
			assert.equal(init?.headers instanceof Object ? (init.headers as Record<string, string>)["content-type"] : undefined, "application/json");
			if (!options.coachingPost) throw new Error("unexpected coaching POST");
			return options.coachingPost(body);
		}
		if (url.startsWith("/api/huoran/learning?")) {
			requests.push({ url, method });
			return Response.json(options.snapshot);
		}
		throw new Error(`unexpected fetch: ${url}`);
	};
	return requests;
}

describe("course coaching helpers", () => {
	test("拒绝过大 JSON 与跨课程反馈，文件名与教师反馈仅包含已填写知识点", () => {
		const {
			MAX_COACHING_JSON_BYTES,
			MAX_FEEDBACK_TEXT_LENGTH,
			buildTeacherFeedback,
			feedbackFilename,
			parseCoachingJsonText,
			parseCoachingPayload,
			reportFilename,
		} = coachHelpers;

		assert.equal(MAX_FEEDBACK_TEXT_LENGTH, 1000);
		assert.throws(
			() => parseCoachingJsonText("x".repeat(MAX_COACHING_JSON_BYTES + 1)),
			/过大/,
		);
		assert.throws(() => parseCoachingJsonText("{bad"), /格式有误/);
		assert.equal(reportFilename("calc/1"), "huoran-report-calc-1.json");
		assert.equal(feedbackFilename("calc/1"), "huoran-feedback-calc-1.json");

		let schemaMessage = "";
		try {
			coachHelpers.parseReportJson(JSON.stringify({ kind: "huoran.report", version: 1 }));
		} catch (error) {
			schemaMessage = error instanceof Error ? error.message : "";
		}
		assert.match(schemaMessage, /学习报告/);
		assert.doesNotMatch(schemaMessage, /courseRef|topicRef|huoran\.report/);
		schemaMessage = "";
		try {
			coachHelpers.parseFeedbackJson(JSON.stringify({ kind: "huoran.feedback", version: 1 }));
		} catch (error) {
			schemaMessage = error instanceof Error ? error.message : "";
		}
		assert.match(schemaMessage, /反馈内容/);
		assert.doesNotMatch(schemaMessage, /courseRef|topicRef|huoran\.feedback/);
		assert.equal(coachHelpers.resolveCoachingTopicTitle([], "topic-secret-ref"), "其他知识点");

		const feedback = buildTeacherFeedback({
			report: sampleReport(),
			drafts: new Map([
				["topic-b1", "  先复习定义  "],
				["topic-b2", "   "],
			]),
			now: 12345,
		});
		assert.deepEqual(feedback, {
			kind: "huoran.feedback",
			version: 1,
			courseRef: "course-b",
			createdAt: 12345,
			comments: [{ topicRef: "topic-b1", text: "先复习定义" }],
		});
		assert.throws(
			() => buildTeacherFeedback({ report: sampleReport(), drafts: new Map(), now: 1 }),
			/至少一个知识点/,
		);
		assert.throws(
			() =>
				buildTeacherFeedback({
					report: sampleReport(),
					drafts: new Map([["topic-b1", "字".repeat(1001)]]),
					now: 1,
				}),
			/1000/,
		);
		assert.throws(
			() =>
				parseCoachingPayload({
					report: sampleReport(),
					feedback: [sampleFeedback({ courseRef: "course-other" })],
				}),
			/不匹配/,
		);
	});
});

describe("StudentCourseCoach", () => {
	test("按需读取当前课程报告：预览聚合与分享字段、手动下载 JSON、Esc 关闭归还焦点", async () => {
		const report = sampleReport();
		const requests = mockWorkspaceFetch({
			snapshot: sampleSnapshot(),
			coachingGet: () => Response.json({ report, feedback: [] }),
		});

		await mountWorkspace();
		assert.ok(queryTestId("course-report-toggle"));
		assert.equal(queryTestId("course-coach-panel"), null);
		assert.equal(requests.filter((item) => item.url.includes("/coaching")).length, 0);

		await click("course-report-toggle");
		assert.equal(requests.filter((item) => item.url.includes("/coaching")).length, 1);
		assert.ok(queryTestId("course-report-preview"));
		assert.equal(queryTestId("course-feedback-item-0"), null);

		const previewText = byTestId("course-report-preview").textContent ?? "";
		assert.match(previewText, /微积分 · 导数基础/);
		assert.match(previewText, /平均变化率与瞬时变化率/);
		assert.match(previewText, /稳定掌握/);
		assert.match(previewText, /独立答对 4/);
		assert.match(previewText, /待订正错题 1/);
		assert.match(previewText, /待订正错题 0/);
		assert.doesNotMatch(previewText, /未解决错题/);
		assert.match(
			byTestId("course-report-term-note").textContent ?? "",
			/待订正错题只计尚未独立答对的原题，为 0 不代表已稳定掌握/,
		);
		assert.doesNotMatch(previewText, /huoran\.report|课程引用|course-b|topic-b1|topic-b2/);
		assert.doesNotMatch(previewText, /activeErrors|openErrors|口径|指标|快照|未验证证据/);
		const sharingNote = byTestId("course-report-sharing-note").textContent ?? "";
		assert.match(sharingNote, /报告只包含课程名称/);
		assert.match(sharingNote, /学习阶段/);
		assert.match(sharingNote, /待订正错题数/);
		assert.doesNotMatch(sharingNote, /未解决错题/);
		assert.doesNotMatch(sharingNote, /课程引用|courseRef|topicRef|huoran\.report/);
		assert.match(sharingNote, /不含姓名、账号、题目原文、作答明细或对话记录/);
		assert.match(sharingNote, /无身份签名/);
		assert.match(sharingNote, /下载后由你决定交给谁/);

		await click("course-report-download");
		assert.equal(downloads.length, 1);
		assert.equal(downloads[0]!.filename, "huoran-report-course-b.json");
		assert.equal(downloads[0]!.href, "blob:coach-1");
		assert.match(revokedUrls.at(-1) ?? "", /^blob:coach-1$/);
		assert.deepEqual(JSON.parse(await downloads[0]!.blob.text()), report);
		assert.match(byTestId("course-report-status").textContent ?? "", /已下载学习报告/);
		assert.equal(requests.filter((item) => item.url.includes("/coaching")).length, 1);

		await pressEscape(byTestId("course-coach-panel"));
		assert.equal(queryTestId("course-coach-panel"), null);
		assert.equal(document.activeElement, byTestId("course-report-toggle"));
	});

	test("加载中可 Esc 取消；错误、格式异常与串课响应逐级提示并可重试", async () => {
		const report = sampleReport();
		let getCount = 0;
		let resolveFirst: ((response: Response) => void) | null = null;
		const requests = mockWorkspaceFetch({
			snapshot: sampleSnapshot(),
			coachingGet: () => {
				getCount += 1;
				if (getCount === 1) {
					return new Promise<Response>((resolve) => {
						resolveFirst = resolve;
					});
				}
				if (getCount === 2) {
					return Response.json({ error: "报告服务暂不可用" }, { status: 503 });
				}
				if (getCount === 3) {
					return Response.json({ report: { kind: "huoran.report", version: 1 }, feedback: [] });
				}
				if (getCount === 4) {
					return Response.json({
						report,
						feedback: [sampleFeedback({ courseRef: "course-other" })],
					});
				}
				return Response.json({ report, feedback: [] });
			},
		});

		await mountWorkspace();
		await click("course-report-toggle");
		assert.ok(queryTestId("course-report-loading"));
		assert.equal(queryTestId("course-report-preview"), null);
		assert.ok(resolveFirst);
		await pressEscape(byTestId("course-coach-panel"));
		assert.equal(queryTestId("course-coach-panel"), null);
		await act(async () => {
			resolveFirst!(Response.json({ report, feedback: [] }));
			await flush();
		});
		assert.equal(queryTestId("course-coach-panel"), null);

		await click("course-report-toggle");
		assert.match(byTestId("course-report-error").textContent ?? "", /报告服务暂不可用/);
		await click("course-report-retry");
		const invalidReportText = byTestId("course-report-error").textContent ?? "";
		assert.match(invalidReportText, /学习报告格式无效/);
		assert.doesNotMatch(invalidReportText, /courseRef|topicRef|huoran\.report/);
		await click("course-report-retry");
		assert.match(byTestId("course-report-error").textContent ?? "", /反馈与当前课程不匹配/);
		await click("course-report-retry");
		assert.ok(queryTestId("course-report-preview"));
		assert.equal(requests.filter((item) => item.url.includes("/coaching")).length, 5);
	});

	test("导入反馈：拒绝过大/非法/串课，文件与文本先预览明细，确认前不发送，保存后显示记录", async () => {
		const report = sampleReport();
		const savedFeedback = sampleFeedback({
			comments: [
				{
					topicRef: "topic-b2",
					text: '<img src=x onerror="alert(1)">先复习切线',
				},
			],
		});
		let getCount = 0;
		const posts: Record<string, unknown>[] = [];
		const requests = mockWorkspaceFetch({
			snapshot: sampleSnapshot(),
			coachingGet: () => {
				getCount += 1;
				return Response.json({ report, feedback: [] });
			},
			coachingPost: (body) => {
				posts.push(body);
				return Response.json({ report, feedback: [savedFeedback] });
			},
		});

		await mountWorkspace();
		await click("course-report-toggle");
		await click("course-feedback-import-toggle");
		assert.ok(queryTestId("course-feedback-import-form"));

		await selectFile(
			"course-feedback-import-file",
			new File(["x".repeat(coachHelpers.MAX_COACHING_JSON_BYTES + 1)], "huge.json", {
				type: "application/json",
			}),
		);
		assert.match(byTestId("course-feedback-import-error").textContent ?? "", /过大/);
		assert.equal(queryTestId("course-feedback-preview"), null);
		assert.equal(posts.length, 0);

		const fileFeedback = sampleFeedback({
			comments: [{ topicRef: "topic-b1", text: "文件里的第一条建议" }],
		});
		await selectFile(
			"course-feedback-import-file",
			new File([JSON.stringify(fileFeedback)], "teacher-feedback.json", {
				type: "application/json",
			}),
		);
		assert.ok(queryTestId("course-feedback-preview"));
		assert.match(byTestId("course-feedback-import-form").textContent ?? "", /已载入：teacher-feedback\.json/);
		assert.match(byTestId("course-feedback-preview").textContent ?? "", /文件里的第一条建议/);
		assert.match(byTestId("course-feedback-preview").textContent ?? "", /生成于/);
		assert.doesNotMatch(
			byTestId("course-feedback-preview").textContent ?? "",
			/course-b|topic-b1|topic-b2|courseRef|topicRef|huoran\.feedback|课程引用/,
		);
		assert.equal(byTestId<HTMLTextAreaElement>("course-feedback-import-textarea").value, "");
		assert.equal(posts.length, 0);

		await click("course-feedback-cancel-preview");
		assert.equal(queryTestId("course-feedback-preview"), null);
		assert.equal(posts.length, 0);

		await setInputValue("course-feedback-import-textarea", "{bad json");
		await click("course-feedback-parse");
		assert.match(byTestId("course-feedback-import-error").textContent ?? "", /格式有误/);
		assert.equal(posts.length, 0);

		await setInputValue(
			"course-feedback-import-textarea",
			JSON.stringify(sampleFeedback({ courseRef: "course-other" })),
		);
		await click("course-feedback-parse");
		assert.match(byTestId("course-feedback-import-error").textContent ?? "", /另一门课程/);
		assert.equal(queryTestId("course-feedback-preview"), null);
		assert.equal(posts.length, 0);

		const serialized = JSON.stringify(savedFeedback);
		await setInputValue("course-feedback-import-textarea", serialized);
		await click("course-feedback-parse");
		const preview = byTestId("course-feedback-preview");
		assert.equal(preview.querySelector("img, script, a"), null);
		assert.ok((preview.textContent ?? "").includes(savedFeedback.comments[0]!.text));
		assert.match(preview.textContent ?? "", /导数的几何意义/);
		assert.doesNotMatch(preview.textContent ?? "", /course-b|topic-b1|topic-b2|courseRef|topicRef|huoran\.feedback|课程引用/);
		assert.equal(posts.length, 0);
		assert.equal(getCount, 1);

		await click("course-feedback-confirm-save");
		assert.equal(posts.length, 1);
		const savedBody = posts[0]!;
		assert.equal(savedBody.action, "save");
		assert.equal(savedBody.courseId, "course-b");
		const sentFeedback = savedBody.feedback as CourseFeedback;
		assert.equal(sentFeedback.kind, "huoran.feedback");
		assert.equal(sentFeedback.courseRef, "course-b");
		assert.deepEqual(sentFeedback.comments, savedFeedback.comments);
		assert.equal(queryTestId("course-feedback-import-form"), null);
		assert.match(byTestId("course-feedback-status").textContent ?? "", /已保存反馈到当前课程（共 1 条）/);
		assert.doesNotMatch(byTestId("course-feedback-status").textContent ?? "", /AI|个人实例/);
		const item = byTestId("course-feedback-item-0");
		assert.match(item.textContent ?? "", /先复习切线/);
		assert.equal(item.querySelector("img, script, a"), null);
		assert.ok(requests.every((request) => request.url.startsWith("/api/huoran/learning")));
	});

	test("保存冲突保留反馈草稿与预览，重试成功后更新已保存记录", async () => {
		const report = sampleReport();
		const incoming = sampleFeedback({
			comments: [{ topicRef: "topic-b1", text: "冲突后重试的一条建议" }],
		});
		let postCount = 0;
		const posts: Record<string, unknown>[] = [];
		mockWorkspaceFetch({
			snapshot: sampleSnapshot(),
			coachingGet: () => Response.json({ report, feedback: [] }),
			coachingPost: (body) => {
				posts.push(body);
				postCount += 1;
				if (postCount === 1) {
					return Response.json(
						{ error: "这份反馈与已保存记录冲突，请刷新后再试" },
						{ status: 409 },
					);
				}
				return Response.json({ report, feedback: [incoming] });
			},
		});

		await mountWorkspace();
		await click("course-report-toggle");
		await click("course-feedback-import-toggle");
		const serialized = JSON.stringify(incoming);
		await setInputValue("course-feedback-import-textarea", serialized);
		await click("course-feedback-parse");
		assert.ok(queryTestId("course-feedback-preview"));

		await click("course-feedback-confirm-save");
		assert.match(byTestId("course-feedback-import-error").textContent ?? "", /冲突/);
		assert.ok(queryTestId("course-feedback-preview"));
		assert.equal(
			byTestId<HTMLTextAreaElement>("course-feedback-import-textarea").value,
			serialized,
		);
		assert.equal(queryTestId("course-feedback-item-0"), null);

		await click("course-feedback-confirm-save");
		assert.equal(posts.length, 2);
		assert.equal(queryTestId("course-feedback-import-error"), null);
		assert.match(byTestId("course-feedback-item-0").textContent ?? "", /冲突后重试的一条建议/);
		assert.match(byTestId("course-feedback-status").textContent ?? "", /已保存反馈到当前课程/);
	});

	test("已保存反馈安全展示；移除需二次确认，Esc 取消确认不关面板，冲突失败保留后可重试移除", async () => {
		const report = sampleReport();
		const saved = sampleFeedback({
			comments: [{ topicRef: "topic-b2", text: "<b>注意</b> 先画割线再观察切线" }],
		});
		let currentFeedback = [saved];
		let postCount = 0;
		const posts: Record<string, unknown>[] = [];
		mockWorkspaceFetch({
			snapshot: sampleSnapshot(),
			coachingGet: () => Response.json({ report, feedback: currentFeedback }),
			coachingPost: (body) => {
				posts.push(body);
				postCount += 1;
				if (postCount === 1) {
					return Response.json({ error: "该反馈已被移除或发生冲突" }, { status: 409 });
				}
				currentFeedback = [];
				return Response.json({ report, feedback: currentFeedback });
			},
		});

		await mountWorkspace();
		await click("course-report-toggle");
		const item = byTestId("course-feedback-item-0");
		assert.ok((item.textContent ?? "").includes("<b>注意</b> 先画割线再观察切线"));
		assert.equal(item.querySelector("b, img, script, a"), null);

		await click("course-feedback-remove-0-trigger");
		assert.ok(queryTestId("course-feedback-remove-0-confirm"));
		await pressEscape(byTestId("course-feedback-remove-0-cancel"));
		assert.equal(queryTestId("course-feedback-remove-0-confirm"), null);
		assert.ok(queryTestId("course-coach-panel"));
		assert.equal(document.activeElement, byTestId("course-feedback-remove-0-trigger"));
		assert.equal(posts.length, 0);

		await click("course-feedback-remove-0-trigger");
		await click("course-feedback-remove-0-confirm-button");
		assert.equal(posts.length, 1);
		assert.match(byTestId("course-feedback-action-error").textContent ?? "", /冲突/);
		assert.ok(queryTestId("course-feedback-item-0"));
		assert.equal(document.activeElement, byTestId("course-feedback-remove-0-trigger"));

		await click("course-feedback-remove-0-trigger");
		await click("course-feedback-remove-0-confirm-button");
		assert.equal(posts.length, 2);
		assert.equal(queryTestId("course-feedback-item-0"), null);
		assert.match(byTestId("course-feedback-status").textContent ?? "", /已从当前课程移除/);
		assert.deepEqual(
			posts.map((body) => ({
				action: body.action,
				courseId: body.courseId,
				courseRef: (body.feedback as CourseFeedback).courseRef,
				comments: (body.feedback as CourseFeedback).comments,
			})),
			[
				{
					action: "remove",
					courseId: "course-b",
					courseRef: "course-b",
					comments: saved.comments,
				},
				{
					action: "remove",
					courseId: "course-b",
					courseRef: "course-b",
					comments: saved.comments,
				},
			],
		);
	});
});

describe("TeacherCourseCoach", () => {
	test("空课程也可进入离线批阅：拒绝过大/非法报告，按需填写单条建议并下载反馈，无任何上传请求", async () => {
		const requests = mockWorkspaceFetch({ snapshot: emptySnapshot() });
		const report = sampleReport({
			title: "导数 <img src=x onerror=1>",
			topics: [
				{
					ref: "topic-b1",
					title: "平均变化率 <script>alert(1)</script>",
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
		});

		await mountWorkspace();
		assert.ok(queryTestId("course-empty-state"));
		const teacherToggle = byTestId("course-coach-teacher-toggle");
		assert.match(teacherToggle.textContent ?? "", /批阅报告/);
		await click("course-coach-teacher-toggle");
		const panel = byTestId("course-coach-teacher-panel");
		assert.equal(teacherToggle.getAttribute("aria-expanded"), "true");
		assert.equal(requests.length, 1);

		await selectFile(
			"course-coach-teacher-file",
			new File(["x".repeat(coachHelpers.MAX_COACHING_JSON_BYTES + 1)], "huge-report.json", {
				type: "application/json",
			}),
		);
		assert.match(byTestId("course-coach-teacher-error").textContent ?? "", /过大/);
		assert.equal(queryTestId("course-coach-teacher-report"), null);

		await setInputValue("course-coach-teacher-textarea", "{bad");
		await click("course-coach-teacher-read");
		assert.match(byTestId("course-coach-teacher-error").textContent ?? "", /格式有误/);
		assert.equal(queryTestId("course-coach-teacher-report"), null);

		await setInputValue(
			"course-coach-teacher-textarea",
			JSON.stringify({ kind: "huoran.report", version: 1 }),
		);
		await click("course-coach-teacher-read");
		const invalidTeacherError = byTestId("course-coach-teacher-error").textContent ?? "";
		assert.match(invalidTeacherError, /学习报告/);
		assert.doesNotMatch(invalidTeacherError, /courseRef|topicRef|huoran\.report/);
		assert.equal(queryTestId("course-coach-teacher-report"), null);

		await selectFile(
			"course-coach-teacher-file",
			new File([JSON.stringify(report)], "student-report.json", { type: "application/json" }),
		);
		assert.ok(queryTestId("course-coach-teacher-report"));
		const reportPanel = byTestId("course-coach-teacher-report");
		assert.ok((reportPanel.textContent ?? "").includes("<img src=x onerror=1>"));
		assert.ok((reportPanel.textContent ?? "").includes("<script>alert(1)</script>"));
		assert.equal(reportPanel.querySelector("img, script, a"), null);
		assert.doesNotMatch(
			reportPanel.textContent ?? "",
			/course-b|topic-b1|topic-b2|courseRef|topicRef|huoran\.report|课程引用/,
		);
		assert.doesNotMatch(reportPanel.textContent ?? "", /未解决错题/);
		assert.match(
			byTestId("course-coach-teacher-term-note").textContent ?? "",
			/待订正错题只计尚未独立答对的原题；为 0 不代表已稳定掌握/,
		);
		assert.match(
			byTestId("course-coach-teacher-term-note").textContent ?? "",
			/已订正的错题仍需后续复习/,
		);
		const teacherTopicsText = byTestId("course-coach-teacher-topics").textContent ?? "";
		assert.match(teacherTopicsText, /待订正错题 0/);
		assert.match(teacherTopicsText, /待订正错题 1/);
		assert.doesNotMatch(teacherTopicsText, /未解决错题/);
		assert.doesNotMatch(panel.textContent ?? "", /activeErrors|openErrors|口径|指标|快照|未验证证据/);
		assert.doesNotMatch(panel.textContent ?? "", /无需模型|密钥|个人实例|huoran\.report|courseRef|topicRef/);
		assert.equal(byTestId<HTMLTextAreaElement>("course-coach-teacher-textarea").value, "");
		assert.equal(panel.querySelector('[data-testid^="course-coach-teacher-topic-input-"]'), null);
		assert.equal(requests.length, 1);

		await click("course-coach-teacher-download");
		assert.equal(downloads.length, 0);
		assert.match(byTestId("course-coach-teacher-feedback-error").textContent ?? "", /至少一个知识点/);

		await click("course-coach-teacher-topic-toggle-0");
		assert.ok(queryTestId("course-coach-teacher-topic-input-0"));
		assert.equal(
			panel.querySelectorAll('[data-testid^="course-coach-teacher-topic-input-"]').length,
			1,
		);

		await setInputValue("course-coach-teacher-topic-input-0", "字".repeat(1001));
		await click("course-coach-teacher-download");
		assert.equal(downloads.length, 0);
		assert.match(byTestId("course-coach-teacher-feedback-error").textContent ?? "", /1000/);

		await setInputValue("course-coach-teacher-topic-input-0", "  先复习切线定义  ");
		await click("course-coach-teacher-topic-toggle-1");
		assert.equal(queryTestId("course-coach-teacher-topic-input-0"), null);
		assert.ok(queryTestId("course-coach-teacher-topic-input-1"));
		await setInputValue("course-coach-teacher-topic-input-1", "   ");
		await click("course-coach-teacher-download");

		assert.equal(downloads.length, 1);
		assert.equal(downloads[0]!.filename, "huoran-feedback-course-b.json");
		const feedback = JSON.parse(await downloads[0]!.blob.text()) as CourseFeedback;
		assert.equal(feedback.kind, "huoran.feedback");
		assert.equal(feedback.version, 1);
		assert.equal(feedback.courseRef, "course-b");
		assert.equal(typeof feedback.createdAt, "number");
		assert.ok(feedback.createdAt > 0);
		assert.deepEqual(feedback.comments, [{ topicRef: "topic-b1", text: "先复习切线定义" }]);
		assert.match(byTestId("course-coach-teacher-status").textContent ?? "", /已生成反馈文件（1 条建议）/);
		assert.equal(requests.length, 1);

		await pressEscape(byTestId("course-coach-teacher-panel"));
		assert.equal(queryTestId("course-coach-teacher-panel"), null);
		assert.equal(document.activeElement, byTestId("course-coach-teacher-toggle"));
	});

	test("待订正为 0 不等于全部掌握：保留非稳定阶段并提示已订正错题仍需复习", async () => {
		mockWorkspaceFetch({ snapshot: emptySnapshot() });
		const report = sampleReport({
			topics: [
				{
					ref: "topic-independent",
					title: "独立答对但尚未巩固",
					stage: "independent",
					attempts: 3,
					independentCorrect: 2,
					activeErrors: 0,
				},
				{
					ref: "topic-mastered",
					title: "稳定掌握的知识点",
					stage: "mastered",
					attempts: 5,
					independentCorrect: 4,
					activeErrors: 0,
				},
			],
		});

		await mountWorkspace();
		await click("course-coach-teacher-toggle");
		await setInputValue("course-coach-teacher-textarea", JSON.stringify(report));
		await click("course-coach-teacher-read");

		const reportPanel = byTestId("course-coach-teacher-report");
		assert.match(
			byTestId("course-coach-teacher-term-note").textContent ?? "",
			/为 0 不代表已稳定掌握，已订正的错题仍需后续复习/,
		);
		const firstTopic = byTestId("course-coach-teacher-topic-0");
		assert.match(firstTopic.textContent ?? "", /独立答对/);
		assert.match(firstTopic.textContent ?? "", /待订正错题 0/);
		assert.doesNotMatch(firstTopic.textContent ?? "", /稳定掌握/);
		const secondTopic = byTestId("course-coach-teacher-topic-1");
		assert.match(secondTopic.textContent ?? "", /稳定掌握/);
		assert.match(secondTopic.textContent ?? "", /待订正错题 0/);
		assert.doesNotMatch(reportPanel.textContent ?? "", /未解决错题|activeErrors|openErrors/);
	});
});
