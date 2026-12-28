import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { after, afterEach, describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { installModalDom } from "./modal-dom.ts";
import type { LearningCourseInput } from "../src/core/index.ts";
import type { MaterialItem } from "../components/huoran/material-types.ts";

type CourseSubmission = {
	action: "create";
	course: LearningCourseInput & { sourceRevision?: string };
};

// 在加载 react-dom 与 Radix 组件前先准备好隔离 DOM，并开启 React 的 oninput 事件通路。
const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
const inputTypeDesc = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "type");
if (inputTypeDesc?.get) {
	Object.defineProperty(dom.window.HTMLInputElement.prototype, "type", {
		...inputTypeDesc,
		get() {
			return inputTypeDesc.get!.call(this) ?? "text";
		},
	});
}
dom.window.HTMLElement.prototype.scrollIntoView = () => {};

Object.assign(globalThis, {
	window: dom.window,
	document: dom.document,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLInputElement: dom.window.HTMLInputElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const restoreDom = installModalDom(dom);
after(restoreDom);

const { createRoot } = await import("react-dom/client");
type Root = ReturnType<typeof createRoot>;
const { InteractionLayersProvider } = await import("../components/interaction-layers.tsx");
const { MaterialCourseDialog } = await import("../components/huoran/material-course-dialog.tsx");

const CALC_MATERIAL: MaterialItem = {
	id: "mat-calc",
	title: "高等数学 · 导数讲义.pdf",
	size: 24576,
	sections: [
		{ title: "割线与切线", line: 2, page: 1 },
		{ title: "拉格朗日中值定理", line: 6, page: 2 },
	],
};

const ATTN_MATERIAL: MaterialItem = {
	id: "mat-attn",
	title: "Transformer 注意力笔记.md",
	size: 4096,
	sections: [{ title: "缩放点积注意力", line: 1 }],
};

const LOCAL_OUTLINE = {
	title: "高等数学 · 导数讲义",
	mode: "local",
	partial: true,
	topics: [
		{ title: "导数与切线", line: 2, page: 1 },
		{ title: "拉格朗日中值定理", line: 6, page: 2 },
		{ title: "柯西中值定理", line: 10 },
	],
};

const MODEL_OUTLINE = {
	title: "中值定理证明梳理",
	mode: "model",
	partial: false,
	topics: [
		{ title: "闭区间连续与开区间可导", line: 6, page: 2 },
		{ title: "构造辅助函数", line: 9 },
	],
};

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const originalFetch = globalThis.fetch;

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	root = undefined;
	await new Promise((resolve) => setTimeout(resolve, 10));
	host?.remove();
	globalThis.fetch = originalFetch;
});

async function renderDialog(props: {
	material: MaterialItem | null;
	open?: boolean;
	onClose?: () => void;
	onCreated?: (courseId: string) => void;
}) {
	if (!root) {
		host = document.createElement("div");
		document.body.appendChild(host);
		root = createRoot(host);
	}
	await act(async () => {
		root!.render(
			<InteractionLayersProvider>
				<MaterialCourseDialog
					open={props.open ?? true}
					material={props.material}
					onClose={props.onClose ?? (() => {})}
					onCreated={props.onCreated ?? (() => {})}
				/>
			</InteractionLayersProvider>,
		);
	});
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 15));
	});
}

async function flush(ms = 15) {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
}

async function clickTestId(testId: string) {
	const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
	assert.ok(el, `应存在 data-testid="${testId}"`);
	await act(async () => {
		el.click();
	});
}

async function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
	const proto = el instanceof dom.window.HTMLTextAreaElement
		? dom.window.HTMLTextAreaElement.prototype
		: dom.window.HTMLInputElement.prototype;
	const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
	await act(async () => {
		el.focus();
		const tracker = Reflect.get(el, "_valueTracker") as { setValue?: (v: string) => void } | undefined;
		const prev = el.value;
		if (setter) setter.call(el, value);
		else el.value = value;
		tracker?.setValue?.(prev);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

function topicInputs() {
	return [...document.querySelectorAll<HTMLInputElement>('[data-testid^="course-topic-input-"]')];
}

function urlOf(input: string | URL | Request) {
	return typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
}

interface OutlineCall {
	url: string;
	method?: string;
	contentType: string | null;
	body: Record<string, unknown>;
	aborted: () => boolean;
}

function installFetch(
	handler: (url: string, init: RequestInit | undefined) => Promise<Response> | Response | undefined,
) {
	globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
		const url = urlOf(input);
		const custom = await handler(url, init);
		if (custom) return custom;
		return Response.json({ error: `未匹配的请求: ${url}` }, { status: 404 });
	};
}

describe("MaterialCourseDialog 整书大纲与原文锚点", () => {
	it("保留本地章节预填与编辑，手动本地整理严格请求并显示部分覆盖、锚点与可恢复应用", async () => {
		const calls: OutlineCall[] = [];
		installFetch((url, init) => {
			if (url === "/api/huoran/materials/outline") {
				const headers = new Headers(init?.headers);
				const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				calls.push({
					url,
					method: init?.method,
					contentType: headers.get("content-type"),
					body,
					aborted: () => init?.signal?.aborted ?? false,
				});
				return Response.json(LOCAL_OUTLINE);
			}
			return undefined;
		});

		await renderDialog({ material: CALC_MATERIAL });

		// 打开后仍保留原有的本地章节一键预填，且不会自动请求大纲。
		assert.equal(document.querySelector<HTMLInputElement>('[data-testid="course-title-input"]')!.value, CALC_MATERIAL.title);
		assert.deepEqual(topicInputs().map((input) => input.value), ["割线与切线", "拉格朗日中值定理"]);
		assert.equal(calls.length, 0);

		// 先编辑课程字段与章节、取消勾选，再发起本地整理。
		await setValue(document.querySelector<HTMLInputElement>('[data-testid="course-title-input"]')!, "我的导数冲刺课");
		await setValue(document.querySelector<HTMLTextAreaElement>('[data-testid="course-goal-input"]')!, "只复习中值定理");
		await setValue(topicInputs()[0]!, "我改过的割线与切线");
		await clickTestId("course-topic-toggle-1");
		assert.equal(document.querySelector('[data-testid="course-topic-toggle-1"]')!.getAttribute("aria-pressed"), "false");

		await clickTestId("course-outline-local-btn");
		await flush();

		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.method, "POST");
		assert.equal(calls[0]!.contentType, "application/json");
		assert.deepEqual(calls[0]!.body, { sourceId: "mat-calc", mode: "local" });
		assert.equal("goal" in calls[0]!.body, false, "本地整理不得携带 goal 字段");
		assert.equal(calls[0]!.aborted(), false);

		// 部分覆盖必须明确标为非全书，并提供可点击的原文锚点。
		const partial = document.querySelector('[data-testid="course-outline-partial"]');
		assert.ok(partial);
		assert.match(partial.textContent!, /部分覆盖/);
		assert.match(partial.textContent!, /非全书/);
		assert.equal(document.querySelector('[data-testid="course-outline-complete"]'), null);
		assert.match(document.querySelector('[data-testid="course-outline-result"]')!.textContent!, /高等数学 · 导数讲义/);
		const anchor0 = document.querySelector<HTMLAnchorElement>('[data-testid="course-outline-anchor-0"]')!;
		const anchor2 = document.querySelector<HTMLAnchorElement>('[data-testid="course-outline-anchor-2"]')!;
		assert.equal(anchor0.getAttribute("href"), "/materials?id=mat-calc&line=2&page=1");
		assert.equal(anchor2.getAttribute("href"), "/materials?id=mat-calc&line=10");
		assert.match(anchor0.getAttribute("aria-label") ?? "", /第 1 页.*第 2 行/);

		// 结果仅预览，不得冲掉正在编辑的课程字段与章节。
		assert.equal(document.querySelector<HTMLInputElement>('[data-testid="course-title-input"]')!.value, "我的导数冲刺课");
		assert.equal(document.querySelector<HTMLTextAreaElement>('[data-testid="course-goal-input"]')!.value, "只复习中值定理");
		assert.deepEqual(topicInputs().map((input) => input.value), ["我改过的割线与切线", "拉格朗日中值定理"]);
		assert.equal(document.querySelector('[data-testid="course-topic-toggle-1"]')!.getAttribute("aria-pressed"), "false");

		// 点击应用后才替换章节，原编辑可一键恢复。
		await clickTestId("course-outline-apply-btn");
		assert.deepEqual(topicInputs().map((input) => input.value), ["导数与切线", "拉格朗日中值定理", "柯西中值定理"]);
		assert.ok(document.querySelector('[data-testid="course-outline-restore-btn"]'));
		assert.equal(document.querySelector<HTMLInputElement>('[data-testid="course-title-input"]')!.value, "我的导数冲刺课");
		assert.equal(document.querySelector<HTMLTextAreaElement>('[data-testid="course-goal-input"]')!.value, "只复习中值定理");

		await clickTestId("course-outline-restore-btn");
		assert.deepEqual(topicInputs().map((input) => input.value), ["我改过的割线与切线", "拉格朗日中值定理"]);
		assert.equal(document.querySelector('[data-testid="course-topic-toggle-1"]')!.getAttribute("aria-pressed"), "false");
		assert.equal(document.querySelector('[data-testid="course-outline-restore-btn"]'), null);
	});

	it("按目标提取必须手动点选并提示发送选段；空目标与无模型错误均保留草稿和既有结果", async () => {
		let callCount = 0;
		const calls: OutlineCall[] = [];
		installFetch((url, init) => {
			if (url !== "/api/huoran/materials/outline") return undefined;
			const headers = new Headers(init?.headers);
			const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			calls.push({
				url,
				method: init?.method,
				contentType: headers.get("content-type"),
				body,
				aborted: () => init?.signal?.aborted ?? false,
			});
			callCount += 1;
			if (callCount === 1) return Response.json(MODEL_OUTLINE);
			return Response.json({ error: "尚未配置模型，无法按目标提取。" }, { status: 503 });
		});

		await renderDialog({ material: CALC_MATERIAL });

		// 明确提示模型提取会发送该资料的选段，且只有点选才发送；修改目标不自动触发请求。
		const panelText = document.querySelector('[data-testid="course-outline-panel"]')!.textContent ?? "";
		assert.match(panelText, /发送这份资料的选段/);
		assert.match(panelText, /点选后才执行/);
		const goalInput = document.querySelector<HTMLTextAreaElement>('[data-testid="course-goal-input"]')!;
		await setValue(goalInput, "只求掌握中值定理证明");
		await flush();
		assert.equal(calls.length, 0, "修改学习目标不得自动触发模型提取");

		// 空目标点击模型提取：不发送请求，保留已编辑章节。
		await setValue(topicInputs()[0]!, "学生改过的章节");
		await setValue(goalInput, "   ");
		await clickTestId("course-outline-model-btn");
		await flush();
		assert.equal(calls.length, 0);
		assert.match(document.querySelector('[data-testid="course-outline-error"]')!.textContent!, /学习目标/);
		assert.deepEqual(topicInputs().map((input) => input.value), ["学生改过的章节", "拉格朗日中值定理"]);

		// 填写目标后手动点选：严格 JSON 携带 goal，成功后显示全书覆盖。
		await setValue(goalInput, "  掌握中值定理证明  ");
		await clickTestId("course-outline-model-btn");
		await flush();
		assert.equal(calls.length, 1);
		assert.equal(calls[0]!.method, "POST");
		assert.equal(calls[0]!.contentType, "application/json");
		assert.deepEqual(calls[0]!.body, {
			sourceId: "mat-calc",
			mode: "model",
			goal: "掌握中值定理证明",
		});
		assert.ok(document.querySelector('[data-testid="course-outline-complete"]'));
		assert.equal(document.querySelector('[data-testid="course-outline-partial"]'), null);
		assert.match(document.querySelector('[data-testid="course-outline-result"]')!.textContent!, /中值定理证明梳理/);
		assert.deepEqual(topicInputs().map((input) => input.value), ["学生改过的章节", "拉格朗日中值定理"]);

		// 反例：未配置模型时服务端返回非 2xx {error}，错误可见且既有结果与草稿不丢。
		await clickTestId("course-outline-model-btn");
		await flush();
		assert.equal(calls.length, 2);
		assert.match(document.querySelector('[data-testid="course-outline-error"]')!.textContent!, /尚未配置模型/);
		assert.match(document.querySelector('[data-testid="course-outline-result"]')!.textContent!, /中值定理证明梳理/);
		assert.deepEqual(topicInputs().map((input) => input.value), ["学生改过的章节", "拉格朗日中值定理"]);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-outline-local-btn"]')!.disabled, false);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-outline-model-btn"]')!.disabled, false);
	});

	it("取消或切换资料时中止并丢弃旧请求，不得覆盖新资料或误删学生已编辑章节", async () => {
		const calls: OutlineCall[] = [];
		const resolvers: Array<(response: Response) => void> = [];
		installFetch((url, init) => {
			if (url !== "/api/huoran/materials/outline") return undefined;
			const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			calls.push({
				url,
				method: init?.method,
				contentType: null,
				body,
				aborted: () => init?.signal?.aborted ?? false,
			});
			return new Promise<Response>((resolve) => {
				resolvers.push(resolve);
			});
		});

		await renderDialog({ material: CALC_MATERIAL });
		await setValue(topicInputs()[0]!, "学生自己编辑的章节");

		// 1) 进行中可取消：中止请求，晚到响应被丢弃，章节与草稿保持不变。
		await clickTestId("course-outline-local-btn");
		await flush(0);
		assert.equal(calls.length, 1);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-outline-local-btn"]')!.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-outline-model-btn"]')!.disabled, true);
		assert.ok(document.querySelector('[data-testid="course-outline-cancel-btn"]'));
		await clickTestId("course-outline-cancel-btn");
		assert.equal(calls[0]!.aborted(), true);
		resolvers[0]!(Response.json(LOCAL_OUTLINE));
		await flush();
		assert.equal(document.querySelector('[data-testid="course-outline-result"]'), null);
		assert.deepEqual(topicInputs().map((input) => input.value), ["学生自己编辑的章节", "拉格朗日中值定理"]);
		assert.match(document.querySelector('[data-testid="course-outline-notice"]')!.textContent!, /已取消/);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-outline-local-btn"]')!.disabled, false);

		// 2) 切换资料：中止旧请求并重新初始化草稿；旧资料晚到响应不得覆盖新资料。
		await clickTestId("course-outline-local-btn");
		await flush(0);
		assert.equal(calls.length, 2);
		assert.equal(calls[1]!.body.sourceId, "mat-calc");

		await renderDialog({ material: ATTN_MATERIAL });
		assert.equal(calls[1]!.aborted(), true);
		assert.equal(document.querySelector<HTMLInputElement>('[data-testid="course-title-input"]')!.value, ATTN_MATERIAL.title);
		assert.deepEqual(topicInputs().map((input) => input.value), ["缩放点积注意力"]);

		resolvers[1]!(Response.json(LOCAL_OUTLINE));
		await flush();
		assert.equal(document.querySelector('[data-testid="course-outline-result"]'), null, "旧资料的响应不得出现在新资料弹窗");
		assert.equal(document.querySelector<HTMLInputElement>('[data-testid="course-title-input"]')!.value, ATTN_MATERIAL.title);
		assert.deepEqual(topicInputs().map((input) => input.value), ["缩放点积注意力"]);
		assert.equal(calls.length, 2, "切换资料不得自动发起大纲请求");
	});

	it("待核对资料弹窗不发起大纲或创建课程请求，并提示先完成文字核对", async () => {
		let calls = 0;
		installFetch((url, init) => {
			if (url.startsWith("/api/huoran/materials/outline") || url === "/api/huoran/learning") {
				calls += 1;
				return init?.method === "POST" ? Response.json({ error: "should not run" }, { status: 400 }) : undefined;
			}
			return undefined;
		});
		const pendingMaterial: MaterialItem = {
			...CALC_MATERIAL,
			kind: "image",
			revision: "rev_course_pending",
			needsReview: true,
		};
		await renderDialog({ material: pendingMaterial });
		assert.ok(document.querySelector('[data-testid="course-review-pending"]'));
		assert.match(document.querySelector('[data-testid="course-review-pending"]')!.textContent!, /核对/);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-outline-local-btn"]')!.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-outline-model-btn"]')!.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-submit-btn"]')!.disabled, true);
		for (const testId of ["course-outline-local-btn", "course-outline-model-btn", "course-submit-btn"]) {
			await clickTestId(testId);
		}
		await flush(20);
		assert.equal(calls, 0);
	});

	it("待核对扫描 PDF 弹窗同样拦截大纲与建课请求，核对完成后恢复正常提交", async () => {
		const calls: string[] = [];
		installFetch((url, init) => {
			if (url.startsWith("/api/huoran/materials/outline") || url === "/api/huoran/learning") {
				calls.push(`${init?.method ?? "GET"} ${url}`);
				if (url === "/api/huoran/learning" && init?.method === "POST") {
					return Response.json({ courseId: "course_scan_ok" });
				}
				return Response.json(LOCAL_OUTLINE);
			}
			return undefined;
		});
		const scannedPendingPdf: MaterialItem = {
			...CALC_MATERIAL,
			id: "mat-scan-pdf",
			kind: "pdf",
			revision: "rev_scan_pdf_1",
			needsReview: true,
		};
		await renderDialog({ material: scannedPendingPdf });
		assert.ok(document.querySelector('[data-testid="course-review-pending"]'));
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-outline-local-btn"]')!.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-outline-model-btn"]')!.disabled, true);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-submit-btn"]')!.disabled, true);
		for (const testId of ["course-outline-local-btn", "course-outline-model-btn", "course-submit-btn"]) {
			await clickTestId(testId);
		}
		await flush(20);
		assert.deepEqual(calls, []);

		// 核对完成后（needsReview=false，换新 revision）恢复正常建课。
		const created: string[] = [];
		await renderDialog({
			material: { ...scannedPendingPdf, revision: "rev_scan_pdf_2", needsReview: false },
			onCreated: (courseId) => created.push(courseId),
		});
		assert.equal(document.querySelector('[data-testid="course-review-pending"]'), null);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="course-submit-btn"]')!.disabled, false);
		await clickTestId("course-submit-btn");
		await flush(20);
		assert.deepEqual(calls, ["POST /api/huoran/learning"]);
		assert.deepEqual(created, ["course_scan_ok"]);
	});

	it("应用大纲后提交课程保持 topics:string[] 并附带未改名的 topicAnchors 标题与行号", async () => {
		const learningBodies: CourseSubmission[] = [];
		const createdIds: string[] = [];
		installFetch((url, init) => {
			if (url === "/api/huoran/materials/outline") return Response.json(LOCAL_OUTLINE);
			if (url === "/api/huoran/learning" && init?.method === "POST") {
				learningBodies.push(JSON.parse(String(init.body)) as CourseSubmission);
				return Response.json({ courseId: "course_calc_outline_01" });
			}
			return undefined;
		});

		await renderDialog({
			material: CALC_MATERIAL,
			onCreated: (courseId) => createdIds.push(courseId),
		});

		await setValue(document.querySelector<HTMLInputElement>('[data-testid="course-title-input"]')!, "高数期中冲刺");
		await setValue(document.querySelector<HTMLTextAreaElement>('[data-testid="course-goal-input"]')!, "掌握中值定理证明题");
		await setValue(document.querySelector<HTMLInputElement>('[data-testid="course-exam-date-input"]')!, "2027-01-20");
		await setValue(document.querySelector<HTMLInputElement>('[data-testid="course-minutes-input"]')!, "45");
		await clickTestId("course-outline-local-btn");
		await flush();
		await clickTestId("course-outline-apply-btn");

		await clickTestId("course-submit-btn");
		await flush();

		assert.equal(learningBodies.length, 1);
		assert.deepEqual(learningBodies[0], {
			action: "create",
			course: {
				title: "高数期中冲刺",
				goal: "掌握中值定理证明题",
				examDate: "2027-01-20",
				minutes: 45,
				sourceId: "mat-calc",
				topics: ["导数与切线", "拉格朗日中值定理", "柯西中值定理"],
				topicAnchors: [
					{ title: "导数与切线", line: 2 },
					{ title: "拉格朗日中值定理", line: 6 },
					{ title: "柯西中值定理", line: 10 },
				],
			},
		});
		const course = learningBodies[0]!.course;
		assert.ok(course.topics.every((topic) => typeof topic === "string"));
		assert.ok(course.topicAnchors);
		assert.ok(course.topicAnchors.every((anchor) => typeof anchor.title === "string" && Number.isSafeInteger(anchor.line)));
		assert.equal("sourceRevision" in course, false, "旧大纲缺少 sourceRevision 时不提交该字段");
		assert.deepEqual(createdIds, ["course_calc_outline_01"]);
	});

	it("采纳大纲后排序、改名、取消勾选或出现同名歧义时，只提交仍未改名且无歧义的选中锚点", async () => {
		const learningBodies: CourseSubmission[] = [];
		installFetch((url, init) => {
			if (url === "/api/huoran/materials/outline") return Response.json(LOCAL_OUTLINE);
			if (url === "/api/huoran/learning" && init?.method === "POST") {
				learningBodies.push(JSON.parse(String(init.body)) as CourseSubmission);
				return Response.json({ courseId: `course_anchor_${learningBodies.length}` });
			}
			return undefined;
		});

		await renderDialog({ material: CALC_MATERIAL });
		await clickTestId("course-outline-local-btn");
		await flush();
		await clickTestId("course-outline-apply-btn");

		// 将第三个章节上移，最终顺序变为 [导数与切线, 柯西中值定理, 拉格朗日中值定理]。
		const moveUp = document.querySelector<HTMLButtonElement>('button[aria-label="上移章节 3"]');
		assert.ok(moveUp);
		await act(async () => {
			moveUp.click();
		});
		assert.deepEqual(topicInputs().map((input) => input.value), ["导数与切线", "柯西中值定理", "拉格朗日中值定理"]);

		// 改名第三个章节并新增一节；两者不得获得旧提纲行号。
		await setValue(topicInputs()[2]!, "拉格朗日中值定理（改名）");
		await setValue(document.querySelector<HTMLInputElement>('[data-testid="course-new-topic-input"]')!, "补充章节");
		await clickTestId("course-add-topic-btn");
		await clickTestId("course-submit-btn");
		await flush();

		assert.equal(learningBodies.length, 1);
		assert.deepEqual(learningBodies[0]!.course.topics, [
			"导数与切线",
			"柯西中值定理",
			"拉格朗日中值定理（改名）",
			"补充章节",
		]);
		assert.deepEqual(learningBodies[0]!.course.topicAnchors, [
			{ title: "导数与切线", line: 2 },
			{ title: "柯西中值定理", line: 10 },
		], "排序后的锚点顺序跟随当前章节顺序，改名与新增不猜测行号");

		// 重新打开弹窗，验证反例：取消勾选与同名重复标题都会排除有歧义的锚点。
		await renderDialog({ material: CALC_MATERIAL });
		await clickTestId("course-outline-local-btn");
		await flush();
		await clickTestId("course-outline-apply-btn");
		await clickTestId("course-topic-toggle-1");
		await setValue(document.querySelector<HTMLInputElement>('[data-testid="course-new-topic-input"]')!, "导数与切线");
		await clickTestId("course-add-topic-btn");
		await clickTestId("course-submit-btn");
		await flush();

		assert.equal(learningBodies.length, 2);
		assert.deepEqual(learningBodies[1]!.course.topics, [
			"导数与切线",
			"柯西中值定理",
			"导数与切线",
		]);
		assert.deepEqual(learningBodies[1]!.course.topicAnchors, [
			{ title: "柯西中值定理", line: 10 },
		], "重复同名标题有歧义，取消勾选的章节不提交");
	});

	it("提交附加已应用大纲的 sourceRevision；未应用预览、恢复原章节或切换资料都不串版本", async () => {
		const learningBodies: CourseSubmission[] = [];
		let outlineCalls = 0;
		installFetch((url, init) => {
			if (url === "/api/huoran/materials/outline") {
				outlineCalls += 1;
				return Response.json({
					...LOCAL_OUTLINE,
					sourceRevision: `rev_outline_${outlineCalls}`,
				});
			}
			if (url === "/api/huoran/learning" && init?.method === "POST") {
				learningBodies.push(JSON.parse(String(init.body)) as CourseSubmission);
				return Response.json({ courseId: `course_revision_${learningBodies.length}` });
			}
			return undefined;
		});

		await renderDialog({ material: CALC_MATERIAL });
		await clickTestId("course-outline-local-btn");
		await flush();
		await clickTestId("course-outline-apply-btn");

		// 第二次整理仅预览不应用，提交必须仍使用已应用大纲的版本。
		await clickTestId("course-outline-local-btn");
		await flush();
		assert.equal(outlineCalls, 2);
		await clickTestId("course-submit-btn");
		await flush();
		assert.equal(learningBodies.length, 1);
		assert.equal(learningBodies[0]!.course.sourceRevision, "rev_outline_1");
		assert.deepEqual(learningBodies[0]!.course.topicAnchors, [
			{ title: "导数与切线", line: 2 },
			{ title: "拉格朗日中值定理", line: 6 },
			{ title: "柯西中值定理", line: 10 },
		]);

		// 恢复原有章节后不再附加版本与锚点。
		await clickTestId("course-outline-restore-btn");
		await clickTestId("course-submit-btn");
		await flush();
		assert.equal(learningBodies.length, 2);
		assert.equal("sourceRevision" in learningBodies[1]!.course, false);
		assert.equal("topicAnchors" in learningBodies[1]!.course, false);

		// 切换资料会重置已应用大纲状态，旧资料的版本不得带入新课。
		await clickTestId("course-outline-local-btn");
		await flush();
		await clickTestId("course-outline-apply-btn");
		await renderDialog({ material: ATTN_MATERIAL });
		await clickTestId("course-submit-btn");
		await flush();
		assert.equal(learningBodies.length, 3);
		assert.deepEqual(learningBodies[2]!.course.topics, ["缩放点积注意力"]);
		assert.equal("sourceRevision" in learningBodies[2]!.course, false);
	});

	it("大纲响应 sourceRevision 存在但非法时按格式异常拒绝", async () => {
		let outlineCalls = 0;
		installFetch((url) => {
			if (url !== "/api/huoran/materials/outline") return undefined;
			outlineCalls += 1;
			return Response.json({
				...LOCAL_OUTLINE,
				sourceRevision: outlineCalls === 1 ? 12 : "   ",
			});
		});

		await renderDialog({ material: CALC_MATERIAL });
		await clickTestId("course-outline-local-btn");
		await flush();
		assert.match(document.querySelector('[data-testid="course-outline-error"]')!.textContent!, /格式异常/);
		assert.equal(document.querySelector('[data-testid="course-outline-result"]'), null);
		assert.deepEqual(topicInputs().map((input) => input.value), ["割线与切线", "拉格朗日中值定理"]);

		await clickTestId("course-outline-local-btn");
		await flush();
		assert.equal(outlineCalls, 2);
		assert.match(document.querySelector('[data-testid="course-outline-error"]')!.textContent!, /格式异常/);
		assert.equal(document.querySelector('[data-testid="course-outline-result"]'), null);
	});
});
