import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type {
	GradedAttempt,
	LearningCommand,
	LearningExam,
	LearningSnapshot,
	PracticeQuestion,
	ReviewLearningSnapshot,
	StudyTask,
} from "../src/core/index.ts";
import {
	ASSISTANCE_LABEL,
	QUESTION_SOURCE_LABEL,
	TASK_KIND_LABEL,
	buildExamQueue,
	buildRedoQueue,
	buildReviewQueue,
	isKnownReviewCourse,
	isTrulyEmptySnapshot,
	parseReviewQuery,
	resolveExamCourseId,
	resolveReviewCourseOptions,
	resolveReviewFocusTopicId,
	type ReviewSnapshot,
} from "../components/huoran/review-model.ts";
import {
	LearningApiError,
	fetchLearningExam,
	fetchLearningSnapshot,
	fetchReviewLearningSnapshot,
	isExamChangedConflict,
	refreshLearningExam,
	saveLearningExamAnswer,
	submitLearningExam,
} from "../components/huoran/review-api.ts";
import {
	buildExamHistoryUrl,
	buildExamRecords,
	buildExamReviewUrl,
	buildReviewUrl,
	parseExamHistoryPage,
} from "../components/huoran/review-exam-model.ts";
import { ReviewWorkspace } from "../components/huoran/review-workspace.tsx";

type TestLearningCommand =
	| Exclude<LearningCommand, { action: "exam-save" | "exam-submit" }>
	| { action: "reference"; sessionId: string }
	| { action: "exam-start"; courseId: string }
	| { action: "exam-refresh"; examId: string }
	| {
		action: "exam-save";
		examId: string;
		questionId: string;
		choice: number;
		reasoning?: string;
		expectedQuestionCount?: number;
	}
	| { action: "exam-submit"; examId: string; expectedQuestionCount?: number }
	| { action: "exam-get"; examId: string; openReport?: boolean };

const dom = parseHTML("<!doctype html><html><body></body></html>");
// linkedom 默认不在 document 上声明 oninput；在首次加载 react-dom/client 前补齐，使受控 textarea/input 走标准 input 事件。
Object.assign(dom.document, { oninput: null });

let currentHref = "http://localhost:3000/review";
const replacedUrls: string[] = [];
function setWindowUrl(nextHref: string) {
	currentHref = new URL(nextHref, "http://localhost:3000/review").toString();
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
	HTMLSelectElement: dom.window.HTMLSelectElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");
const { default: ReviewPage } = await import("../app/review/page.tsx");

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function mount(element: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(element);
	});
	// 等待挂载后的异步 fetch / effect 微任务落地
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 15));
	});
}

async function click(selector: string) {
	const el = document.querySelector<HTMLElement>(selector);
	assert.ok(el, `期望找到可点击元素: ${selector}`);
	await act(async () => {
		el.click();
		await new Promise((resolve) => setTimeout(resolve, 15));
	});
}

async function setTextareaValue(selector: string, value: string) {
	const el = document.querySelector<HTMLTextAreaElement>(selector);
	assert.ok(el, `期望找到输入框: ${selector}`);
	await act(async () => {
		const protoSetter = Object.getOwnPropertyDescriptor(
			Object.getPrototypeOf(el),
			"value",
		)?.set;
		if (protoSetter) {
			protoSetter.call(el, value);
		} else {
			el.value = value;
		}
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
}

async function setSelectValue(selector: string, value: string) {
	const el = document.querySelector<HTMLSelectElement>(selector);
	assert.ok(el, `期望找到下拉框: ${selector}`);
	await act(async () => {
		const options = [...el.options];
		const matched = options.find((option) => option.value === value);
		if (matched) {
			// 仅设置目标 option.selected = true，保留 linkedom 原生 value getter（给其它项赋 false 会清空选中态）。
			matched.selected = true;
		} else {
			Object.defineProperty(el, "value", { configurable: true, writable: true, value });
		}
		el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		await new Promise((resolve) => setTimeout(resolve, 15));
	});
}

afterEach(async () => {
	await act(async () => {
		root?.unmount();
	});
	host?.remove();
	root = undefined;
	host = undefined;
	setWindowUrl("/review");
	replacedUrls.length = 0;
});

function makeEmptySnapshot(): LearningSnapshot {
	return {
		courses: [],
		topics: [],
		questions: [],
		mistakes: [],
		plan: [],
		minutes: 10,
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

function makeRichSnapshot(extraQuestions: PracticeQuestion[] = []): LearningSnapshot {
	const q1: PracticeQuestion = {
		id: "q1",
		topicId: "t1",
		prompt: "函数 f(x) 在某点可导，它在该点一定满足什么性质？",
		options: ["一定连续", "导函数一定连续", "一定取得极值", "一定单调递增"],
		source: "course",
		citation: "微积分第 2 章",
		hasHint: true,
	};
	const q2: PracticeQuestion = {
		id: "q2",
		topicId: "t2",
		prompt: "链式法则求复合函数 f(g(x)) 的导数结果是？",
		options: ["f'(x)g'(x)", "f'(g(x))g'(x)", "f(g'(x))", "f'(g(x))+g'(x)"],
		source: "course",
		hasHint: false,
	};
	const q3: PracticeQuestion = {
		id: "q3",
		topicId: "t3",
		prompt: "线性无关向量组中任意向量都不能由其余向量线性表出，这句话对吗？",
		options: ["正确", "错误"],
		source: "course",
		hasHint: false,
	};
	return {
		courses: [
			{ id: "c1", title: "微积分基础", goal: "期末复习", minutes: 10, createdAt: 1700000000000 },
			{ id: "c2", title: "线性代数", goal: "概念梳理", minutes: 10, createdAt: 1700000100000 },
		],
		topics: [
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
				courseId: "c1",
				title: "链式法则",
				stage: "exploring",
				attempts: 1,
				independentCorrect: 0,
				activeErrors: 0,
				reason: "到期复习",
				prerequisites: ["t1"],
			},
			{
				id: "t3",
				courseId: "c2",
				title: "线性无关",
				stage: "new",
				attempts: 0,
				independentCorrect: 0,
				activeErrors: 0,
				reason: "新知识点检查",
				prerequisites: [],
			},
			{
				id: "t4",
				courseId: "c1",
				title: "罗尔中值定理",
				stage: "new",
				attempts: 0,
				independentCorrect: 0,
				activeErrors: 0,
				reason: "尚无练习题",
				prerequisites: ["t1"],
			},
		],
		questions: [q1, q2, q3, ...extraQuestions],
		mistakes: [],
		plan: [
			{
				topicId: "t1",
				title: "可导与连续",
				kind: "repair",
				reason: "上次错题待修复",
				minutes: 4,
				questionId: "q1",
			},
			{
				topicId: "t2",
				title: "链式法则",
				kind: "review",
				reason: "到期巩固",
				minutes: 4,
				questionId: "q2",
			},
		],
		minutes: 10,
		date: "2026-12-27",
		stats: {
			masteredToday: 1,
			masteredWeek: 3,
			correctedToday: 1,
			due: 2,
			openErrors: 1,
			delayedCorrect: 2,
			delayedTotal: 3,
		},
	};
}

function makeReviewSnapshot(options: {
	courseId?: string;
	plan?: LearningSnapshot["plan"];
	courseOptions?: ReviewLearningSnapshot["courseOptions"];
} = {}): ReviewLearningSnapshot {
	const full = makeRichSnapshot();
	const { mistakes: _mistakes, ...rest } = full;
	const plan = options.plan ?? rest.plan;
	const courseOptions =
		options.courseOptions ?? rest.courses.map(({ id, title }) => ({ id, title }));
	if (!options.courseId) return { ...rest, plan, courseOptions };
	const topicIds = new Set(
		rest.topics.filter((topic) => topic.courseId === options.courseId).map((topic) => topic.id),
	);
	return {
		...rest,
		courses: rest.courses.filter((course) => course.id === options.courseId),
		topics: rest.topics.filter((topic) => topic.courseId === options.courseId),
		questions: rest.questions.filter((question) => topicIds.has(question.topicId)),
		plan: plan.filter((task) => topicIds.has(task.topicId)),
		courseOptions,
	};
}

function makeExam(overrides: Partial<LearningExam> = {}): LearningExam {
	return {
		id: "exam-1",
		courseId: "c1",
		startedAt: 1700000900000,
		questionIds: ["q1", "q2"],
		answers: [],
		...overrides,
	};
}

function makeReferenceDetail() {
	return {
		material: {
			id: "mat-calc",
			title: "微积分讲义",
			sections: [{ title: "导数", line: 1 }],
			size: 128,
			revision: "rev_calc_2",
		},
		text: [
			"第 1 行：极限的定义",
			"第 2 行：连续的定义",
			"第 3 行：导数的引入",
			"第 4 行：平均变化率",
			"第 5 行：瞬时变化率",
			"第 6 行：函数在某点可导则在该点连续",
			"第 7 行：导函数不一定连续",
			"第 8 行：反例说明",
		].join("\n"),
	};
}

describe("review-model 纯逻辑契约", () => {
	it("parseReviewQuery 正确解析 topic / question / mode=exam / course / minutes", () => {
		const parsed = parseReviewQuery({
			topic: "t1",
			question: "q1",
			mode: "exam",
			course: "c1",
			minutes: "5",
		});
		assert.deepEqual(parsed, {
			topic: "t1",
			question: "q1",
			mode: "exam",
			course: "c1",
			minutes: 5,
		});
	});

	it("解析 exam 参数并构造报告/历史地址，未带 exam 时保持旧查询形状", () => {
		assert.deepEqual(parseReviewQuery({ mode: "exam", course: "c1", exam: " exam-1 " }), {
			topic: undefined,
			question: undefined,
			mode: "exam",
			course: "c1",
			minutes: undefined,
			exam: "exam-1",
		});
		const withoutExam = parseReviewQuery({ mode: "exam", course: "c1" });
		assert.equal("exam" in withoutExam, false);
		assert.equal(buildExamReviewUrl("c1", "exam-1"), "/review?mode=exam&course=c1&exam=exam-1");
		assert.equal(buildExamReviewUrl("c1"), "/review?mode=exam&course=c1");
		assert.equal(buildReviewUrl("c1"), "/review?course=c1");
		assert.equal(buildReviewUrl(), "/review");
		assert.equal(buildReviewUrl("c1", 25), "/review?course=c1&minutes=25");
		assert.equal(buildReviewUrl("", 25), "/review?minutes=25");
		assert.equal(buildReviewUrl(undefined, 15), "/review?minutes=15");
		assert.equal(buildReviewUrl("c 1", 20), "/review?course=c%201&minutes=20");
		assert.equal(buildReviewUrl("c1", 0), "/review?course=c1");
		assert.equal(buildReviewUrl("", -5), "/review");
		assert.equal(buildReviewUrl("c1", Number.NaN), "/review?course=c1");
		assert.equal(
			buildExamHistoryUrl("c 1", 10, 10),
			"/api/huoran/learning/exams?courseId=c%201&offset=10&limit=10",
		);
		assert.deepEqual(
			parseExamHistoryPage({
				exams: [{
					id: "h1",
					courseId: "c1",
					startedAt: 1,
					submittedAt: 2,
					total: 2,
					answered: 2,
					correct: 1,
				}],
				nextOffset: null,
			}),
			{
				exams: [{
					id: "h1",
					courseId: "c1",
					startedAt: 1,
					submittedAt: 2,
					total: 2,
					answered: 2,
					correct: 1,
				}],
				nextOffset: null,
			},
		);
		assert.throws(() => parseExamHistoryPage({ exams: [], nextOffset: -1 }), /格式异常/);
	});

	it("模拟考试队列严格限定在本课程题库，绝不混入其他课程题目", () => {
		const snapshot = makeRichSnapshot();
		const examQueue = buildReviewQueue(snapshot, { mode: "exam", courseId: "c1" });
		assert.deepEqual(
			examQueue.map((item) => item.question?.id),
			["q1", "q2"],
		);
		assert.ok(!examQueue.some((item) => item.question?.id === "q3"), "c2 题目不得混入 c1 考试");
	});

	it("指定无题知识点 ?topic=t4 时产出待生成题目队列项", () => {
		const snapshot = makeRichSnapshot();
		const queue = buildReviewQueue(snapshot, { mode: "review", topicId: "t4" });
		assert.equal(queue.length, 1);
		assert.equal(queue[0]?.topicId, "t4");
		assert.equal(queue[0]?.question, undefined);
	});

	it("计划任务指定后端第二题时首题命中该题，保留任务信息且不回刷知识点第一题", () => {
		const second: PracticeQuestion = {
			id: "q/2 题",
			topicId: "t1",
			prompt: "第二题：可导与连续的反例？",
			options: ["连续不一定可导", "可导与连续无关"],
			source: "course",
			hasHint: false,
		};
		const snapshot: LearningSnapshot = {
			...makeRichSnapshot([second]),
			plan: [
				{ topicId: "t1", title: "可导与连续", kind: "repair", reason: "先订正第二题", minutes: 4, questionId: "q/2 题" },
				{ topicId: "t2", title: "链式法则", kind: "review", reason: "到期巩固", minutes: 4, questionId: "q2" },
			],
		};
		const parsed = parseReviewQuery({ topic: "t1", question: "q/2 题", minutes: "25" });
		const queue = buildReviewQueue(snapshot, {
			mode: "review",
			topicId: parsed.topic,
			questionId: parsed.question,
			courseId: "c1",
		});
		assert.deepEqual(queue.map((item) => item.question?.id), ["q/2 题", "q2"]);
		assert.equal(queue[0]?.reason, "先订正第二题");
		assert.equal(queue[0]?.kind, "repair");
		assert.equal(TASK_KIND_LABEL[queue[0]!.kind], "订正错题");
		assert.equal(queue[0]?.minutes, 4);
		assert.ok(!queue.some((item) => item.question?.id === "q1"), "不得回到知识点第一题重复刷");
	});

	it("跨课程题号交接：指定课程过滤后续计划，但不挤掉服务端指定的题", () => {
		const snapshot: LearningSnapshot = {
			...makeRichSnapshot(),
			plan: [
				{ topicId: "t1", title: "可导与连续", kind: "repair", reason: "c1 任务", minutes: 4, questionId: "q1" },
				{ topicId: "t3", title: "线性无关", kind: "review", reason: "c2 任务", minutes: 4, questionId: "q3" },
			],
		};
		const scoped = buildReviewQueue(snapshot, {
			mode: "review",
			courseId: "c2",
			topicId: "t3",
			questionId: "q3",
		});
		assert.deepEqual(scoped.map((item) => item.question?.id), ["q3"]);
		assert.ok(!scoped.some((item) => item.topicId === "t1"), "指定课程时不得混入其他课程后续任务");
		assert.equal(scoped[0]?.courseTitle, "线性代数");
		const allCourses = buildReviewQueue(snapshot, { mode: "review", topicId: "t3", questionId: "q3" });
		assert.deepEqual(allCourses.map((item) => item.question?.id), ["q3", "q1"]);
	});

	it("旧链接 /review?topic= 与 /review?question= 保留原题优先，单题不再误标订正错题", () => {
		const snapshot = makeRichSnapshot();
		const topicQueue = buildReviewQueue(snapshot, { mode: "review", topicId: "t1" });
		assert.deepEqual(topicQueue.map((item) => item.question?.id), ["q1"]);
		const redoQueue = buildReviewQueue(snapshot, { mode: "review", questionId: "q1" });
		assert.deepEqual(redoQueue.map((item) => item.question?.id), ["q1", "q2"]);
		assert.equal(redoQueue[0]?.kind, "single");
		assert.equal(TASK_KIND_LABEL[redoQueue[0]!.kind], "单题练习");
		assert.notEqual(TASK_KIND_LABEL[redoQueue[0]!.kind], "订正错题");
		assert.match(redoQueue[0]?.reason ?? "", /先自己试一次/);
		// 反例：绝不把内部入口或掌握记录术语暴露给学生。
		assert.doesNotMatch(redoQueue[0]?.reason ?? "", /定向练习入口|掌握记录/);
	});

	it("空白新题缺少后端计划任务证明时保持中性，已有任务与课程过滤仍保留计划信息", () => {
		const fresh: PracticeQuestion = {
			id: "q-fresh",
			topicId: "t4",
			prompt: "刚生成的空白新题",
			options: ["A", "B"],
			source: "generated",
			hasHint: false,
		};
		const snapshot: LearningSnapshot = {
			...makeRichSnapshot([fresh]),
			plan: [
				{ topicId: "t1", title: "可导与连续", kind: "repair", reason: "上次错题待修复", minutes: 4, questionId: "q1" },
				{ topicId: "t3", title: "线性无关", kind: "review", reason: "c2 任务", minutes: 4, questionId: "q3" },
			],
		};

		const standalone = buildReviewQueue(snapshot, { mode: "review", questionId: "q-fresh" });
		assert.deepEqual(standalone.map((item) => item.question?.id), ["q-fresh", "q1", "q3"], "原题优先且后续计划不丢");
		assert.equal(standalone[0]?.kind, "single");
		assert.equal(TASK_KIND_LABEL[standalone[0]!.kind], "单题练习");
		assert.equal(standalone[0]?.minutes, 2);
		assert.equal(standalone[0]?.reason, "先自己试一次，提交后会保存这次作答。");
		assert.equal(standalone[0]?.topicTitle, "罗尔中值定理");

		// 即使带 topic+question，后端计划里没有匹配任务也不得冒充订正错题。
		const unmatchedTopicQuestion = buildReviewQueue(snapshot, {
			mode: "review",
			topicId: "t4",
			questionId: "q-fresh",
		});
		assert.equal(unmatchedTopicQuestion[0]?.kind, "single");
		assert.equal(TASK_KIND_LABEL[unmatchedTopicQuestion[0]!.kind], "单题练习");

		// 反例：计划中明确的 repair 任务仍保留原任务标签、原因与时长。
		const matched = buildReviewQueue(snapshot, {
			mode: "review",
			topicId: "t1",
			questionId: "q1",
		});
		assert.equal(matched[0]?.kind, "repair");
		assert.equal(TASK_KIND_LABEL[matched[0]!.kind], "订正错题");
		assert.equal(matched[0]?.reason, "上次错题待修复");
		assert.equal(matched[0]?.minutes, 4);

		// 课程筛选只保留本课程后续计划，焦点新题仍保持首项与中性标签。
		const filtered = buildReviewQueue(snapshot, {
			mode: "review",
			courseId: "c2",
			questionId: "q-fresh",
		});
		assert.deepEqual(filtered.map((item) => item.question?.id), ["q-fresh", "q3"]);
		assert.equal(filtered[0]?.kind, "single");
		assert.equal(filtered[1]?.kind, "review");
	});

	it("模拟考试队列严格按服务器 exam.questionIds 过滤并保序，缺失题不补位", () => {
		const snapshot = makeRichSnapshot();
		const queue = buildExamQueue(snapshot, ["q3", "q-missing", "q1"]);
		assert.deepEqual(queue.map((item) => item.question?.id), ["q3", "q1"]);
		assert.ok(!queue.some((item) => item.question?.id === "q2"), "快照里的其它题不得混入试卷");
		assert.equal(queue[0]?.courseTitle, "线性代数");
		assert.equal(queue[1]?.courseTitle, "微积分基础");
	});

	it("交卷报告只使用服务端真实 attempts，未作答不生成占位记录", () => {
		const snapshot = makeRichSnapshot();
		const queue = buildExamQueue(snapshot, ["q1", "q2"]);
		const attempt: GradedAttempt = {
			id: "att-real",
			at: 1700000950000,
			questionId: "q1",
			topicId: "t1",
			choice: 0,
			answer: 0,
			correct: true,
			assistance: "none",
			kind: "review",
			explanation: "真实解析",
		};
		const records = buildExamRecords(queue, [attempt]);
		assert.deepEqual(records.map((record) => record.question.id), ["q1"]);
		assert.equal(records[0]?.attempt.id, "att-real");
	});

	it("辅助标记 repeat 明确区分 24 小时内重做与查看解法、使用提示", () => {
		assert.equal(ASSISTANCE_LABEL.repeat, "24 小时内重做");
		assert.notEqual(ASSISTANCE_LABEL.repeat, ASSISTANCE_LABEL.solution);
		assert.notEqual(ASSISTANCE_LABEL.repeat, ASSISTANCE_LABEL.hint);
	});

	it("面向学生的任务、来源与重做文案使用自然口语并保留题库和独立判定区分", () => {
		assert.equal(TASK_KIND_LABEL.repair, "订正错题");
		assert.equal(TASK_KIND_LABEL.learn, "开始学习");
		assert.equal(TASK_KIND_LABEL.redo, "重做错题");
		assert.equal(TASK_KIND_LABEL.review, "复习");
		assert.equal(TASK_KIND_LABEL.single, "单题练习");
		// 反例：学生可见的任务标签不再保留内部术语。
		assert.doesNotMatch(
			Object.values(TASK_KIND_LABEL).join(" "),
			/新知巩固|错题修复|到期复习|复做|变式检验|抽查检验/,
		);
		assert.equal(QUESTION_SOURCE_LABEL.course, "课程题库");
		assert.equal(QUESTION_SOURCE_LABEL.generated, "新生成的题");
		assert.notEqual(QUESTION_SOURCE_LABEL.generated, QUESTION_SOURCE_LABEL.course, "生成题应与题库题区分");
		assert.doesNotMatch(Object.values(QUESTION_SOURCE_LABEL).join(" "), /定向生成|沉淀/);

		const snapshot = makeRichSnapshot();
		const newTopicQueue = buildReviewQueue(snapshot, { mode: "review", topicId: "t3" });
		assert.equal(newTopicQueue[0]?.stageLabel, "新课", "新知识点显示为「新课」而非尚未学习");
		const wrong = snapshot.questions[0]!;
		const redoQueue = buildRedoQueue([
			{
				itemKey: "redo:q1",
				question: wrong,
				attempt: {
					id: "att-redo",
					at: 1700000600000,
					questionId: wrong.id,
					topicId: wrong.topicId,
					choice: 1,
					answer: 0,
					correct: false,
					assistance: "none",
					kind: "review",
					explanation: "解析",
				},
			},
		], snapshot);
		assert.equal(redoQueue[0]?.kind, "redo");
		assert.equal(TASK_KIND_LABEL.redo, "重做错题");
		assert.match(redoQueue[0]?.reason ?? "", /再自己试一次/);
		// 反例：重做提示不得称为独立完成或已真正掌握。
		assert.doesNotMatch(redoQueue[0]?.reason ?? "", /独立|真正掌握/);
	});

	it("复习投影类型复用公共字段：courseOptions 优先、旧快照只推导在学课程且陈旧课程不静默开考", () => {
		const legacy = makeRichSnapshot();
		legacy.courses.push({
			id: "c-archived",
			title: "归档课程",
			goal: "旧课",
			minutes: 10,
			createdAt: 1700000200000,
			archivedAt: 1700000300000,
		});
		assert.deepEqual(resolveReviewCourseOptions(legacy), [
			{ id: "c1", title: "微积分基础" },
			{ id: "c2", title: "线性代数" },
		]);
		const scoped = makeReviewSnapshot({
			courseId: "c1",
			courseOptions: [
				{ id: "c1", title: "微积分基础" },
				{ id: "c2", title: "线性代数" },
			],
		});
		assert.deepEqual(resolveReviewCourseOptions(scoped), scoped.courseOptions);
		assert.equal(isKnownReviewCourse(scoped, "c1"), true);
		assert.equal(isKnownReviewCourse(scoped, "c-archived"), false);
		assert.equal(isKnownReviewCourse(scoped, ""), true);
		assert.equal(resolveExamCourseId(scoped, "c1"), "c1");
		assert.equal(resolveExamCourseId(scoped, "c-archived"), undefined);
		assert.equal(resolveExamCourseId(scoped, "missing"), undefined);
		assert.equal(resolveExamCourseId(legacy, ""), "c1", "未指定课程时默认首门在学课程");
		const { mistakes: _emptyMistakes, ...emptyBase } = makeEmptySnapshot();
		assert.equal(isTrulyEmptySnapshot({ ...emptyBase, courseOptions: [] }), true);
		assert.equal(
			isTrulyEmptySnapshot({
				...emptyBase,
				courseOptions: [{ id: "c1", title: "微积分基础" }],
			}),
			false,
			"仍有在学课程可供恢复时不得判定为无课程空态",
		);
	});
});

describe("ReviewWorkspace 交互与端到端契约", () => {
	it("真空态引导前往 /courses 或 /demo", async () => {
		const fetchMock: typeof fetch = async () => Response.json(makeEmptySnapshot());
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		const empty = document.querySelector('[data-testid="review-empty-state"]');
		assert.ok(empty, "应渲染真空态引导区");
		assert.equal(
			document.querySelector('[data-testid="empty-goto-courses"]')?.getAttribute("href"),
			"/courses",
		);
		assert.equal(
			document.querySelector('[data-testid="empty-goto-demo"]')?.getAttribute("href"),
			"/demo",
		);
		assert.ok(!document.body.textContent!.includes("模型密钥"), "空态只给下一步，不重复功能教导");
	});

	it("支持缩短时间与按课程筛选并真实带 query 请求 GET /api/huoran/learning", async () => {
		const getUrls: string[] = [];
		const snapshot = makeRichSnapshot();
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				getUrls.push(url);
				return Response.json(snapshot);
			}
			const body = JSON.parse(String(init.body)) as LearningCommand;
			if (body.action === "start") {
				return Response.json({ sessionId: `sess-${body.questionId}` });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		assert.ok(getUrls[0]?.includes("/api/huoran/learning?"), "首屏应拉取学习快照");
		assert.ok(getUrls[0]?.includes("minutes=10"), "默认 10 分钟");
		assert.ok(getUrls[0]?.includes("timeZone="), "应携带 IANA 时区");
		assert.equal(
			new URL(getUrls[0]!, "http://localhost").searchParams.get("view"),
			"review",
			"复习页首屏必须走精简复习投影",
		);

		await click('[data-testid="minutes-5"]');
		assert.ok(getUrls.some((url) => url.includes("minutes=5")), "缩短时间应触发 minutes=5 请求");
		assert.match(currentHref, /minutes=5/, "选择的时间预算写回地址，刷新后仍保留");

		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.ok(getUrls.some((url) => url.includes("courseId=c2")), "切换课程应携带 courseId=c2");
		assert.ok(
			getUrls.every((url) => new URL(url, "http://localhost").searchParams.get("view") === "review"),
			"首屏、缩短时长与切课 GET 均必须显式使用 view=review",
		);
	});

	it("完整零密钥作答流：start -> hint -> solution -> answer(带思路) -> 锁定 -> 逐题反馈 -> 错题复做", async () => {
		const commands: LearningCommand[] = [];
		const snapshot = makeRichSnapshot();
		let attemptSeq = 0;

		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			commands.push(cmd);
			if (cmd.action === "start") {
				return Response.json({ sessionId: `sess-${cmd.questionId}-${commands.length}` });
			}
			if (cmd.action === "hint") {
				return Response.json({ hint: "先回忆可导定义里分子趋近于零时，增量也必须趋近于零。" });
			}
			if (cmd.action === "solution") {
				return Response.json({
					solution: { answer: 0, explanation: "由可导定义可推得极限等于函数值，因此必然连续。" },
				});
			}
			if (cmd.action === "answer") {
				attemptSeq += 1;
				// 第 1 题故意判错，第 2 题判对，验证错题复做队列
				const isFirst = attemptSeq === 1;
				const attempt: GradedAttempt = {
					id: `att-${attemptSeq}`,
					at: 1700000500000 + attemptSeq,
					questionId: isFirst ? "q1" : "q2",
					topicId: isFirst ? "t1" : "t2",
					choice: cmd.choice,
					answer: isFirst ? 0 : 1,
					correct: !isFirst,
					assistance: isFirst ? "solution" : "none",
					kind: "review",
					reasoning: cmd.reasoning,
					explanation: isFirst
						? "可导必连续，但导函数不一定连续。"
						: "复合求导需外导乘内导。",
					error: isFirst ? "把导函数连续与原函数连续混在一起了。" : undefined,
				};
				return Response.json({ attempt });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		// 手机上题目卡片先于队列出现，便于第一屏直接作答
		const practiceCard = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]');
		const queueList = document.querySelector<HTMLElement>('[data-testid="review-queue-list"]');
		assert.ok(practiceCard && queueList);
		const roundProgress = () => document.querySelector('[data-testid="review-completion-track"]');
		assert.equal(roundProgress()?.getAttribute("aria-valuenow"), "0");
		assert.equal(roundProgress()?.getAttribute("aria-valuemax"), "2");
		assert.ok((practiceCard.compareDocumentPosition(queueList) & 4) !== 0, "题目卡片应在队列列表之前");
		// 队列使用自然中文标签和完整「分钟」单位，并保留短屏换行与不可压缩时长。
		const firstQueueItem = queueList.querySelector<HTMLElement>('[data-testid="queue-item-0"]')!;
		assert.match(firstQueueItem.textContent ?? "", /订正错题/);
		assert.match(firstQueueItem.textContent ?? "", /4 分钟/);
		assert.doesNotMatch(firstQueueItem.textContent ?? "", /\d+m\b|错题修复|新知巩固/);
		const queueTitle = [...firstQueueItem.querySelectorAll("span")].find(
			(span) => span.textContent?.trim() === "可导与连续",
		);
		assert.ok(queueTitle?.className.includes("break-words"), "短屏题目标题允许换行而不截断");
		const queueMinutes = [...firstQueueItem.querySelectorAll("span")].find(
			(span) => /4 分钟/.test(span.textContent ?? ""),
		);
		assert.ok(queueMinutes?.className.includes("whitespace-nowrap"), "分钟单位不拆行");
		assert.match(queueMinutes?.parentElement?.className ?? "", /flex-wrap/, "队列元信息短屏可换行");
		// 验证移动端 44px 触控高度类与无障碍 role
		const opt1 = document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')!;
		assert.equal(opt1.getAttribute("role"), "radio");
		assert.ok(opt1.className.includes("min-h-11"), "选项按钮应保证移动端 44px 触控高度");

		// 获取提示 + 直接看解法
		await click('[data-testid="practice-hint-btn"]');
		assert.match(document.querySelector('[data-testid="practice-hint-box"]')?.textContent ?? "", /可导定义/);

		await click('[data-testid="practice-solution-btn"]');
		assert.match(document.querySelector('[data-testid="practice-solution-box"]')?.textContent ?? "", /标准答案：A/);

		// 选错选项 B 并附可选思路后提交
		await click('[data-testid="practice-option-1"]');
		assert.equal(roundProgress()?.getAttribute("aria-valuenow"), "0", "仅选择答案不能算完成");
		await setTextareaValue('[data-testid="practice-reasoning"]', "我以为可导就意味着导函数连续");
		await click('[data-testid="practice-submit-btn"]');

		const answerCmd = commands.find((c) => c.action === "answer");
		assert.ok(answerCmd && answerCmd.action === "answer");
		assert.equal(answerCmd.choice, 1);
		assert.equal(answerCmd.reasoning, "我以为可导就意味着导函数连续");
		// 反例：客户端绝不提交伪造分数或掌握状态字段
		assert.deepEqual(Object.keys(answerCmd).sort(), ["action", "choice", "reasoning", "sessionId"]);

		assert.equal(roundProgress()?.getAttribute("aria-valuenow"), "1", "确认为答错的题也算本轮完成，不代表已掌握");
		// 提交后锁定选项与思路输入框，并展示逐题反馈
		assert.equal(opt1.disabled, true, "提交后选项必须锁定");
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.disabled,
			true,
			"提交后思路输入框必须锁定",
		);
		assert.ok(document.querySelector('[data-testid="practice-locked-badge"]'));
		const feedback = document.querySelector<HTMLElement>('[data-testid="practice-feedback"]');
		assert.match(feedback?.textContent ?? "", /这题答错了/);
		assert.ok(!feedback?.className.includes("rounded-xl"), "逐题反馈用色条提示，不再套一层浮卡");
		assert.match(
			document.querySelector('[data-testid="practice-feedback-error"]')?.textContent ?? "",
			/把导函数连续与原函数连续混在一起了/,
		);
		assert.match(
			document.querySelector('[data-testid="practice-feedback-explanation"]')?.textContent ?? "",
			/可导必连续/,
		);

		// 继续第 2 题并答对
		await click('[data-testid="practice-continue-btn"]');
		await click('[data-testid="practice-option-1"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /回答正确/);
		assert.equal(roundProgress()?.getAttribute("aria-valuenow"), "2");

		// 查看小结并触发“错题复做”
		await click('[data-testid="practice-continue-btn"]');
		assert.ok(document.querySelector('[data-testid="review-round-summary"]'));
		const completedTrack = roundProgress();
		assert.equal(completedTrack?.getAttribute("aria-valuenow"), "2");
		await click('[data-testid="summary-redo-wrong-btn"]');
		assert.equal(roundProgress()?.getAttribute("aria-valuenow"), "0");
		assert.notEqual(roundProgress(), completedTrack, "新轮使用独立进度线，不借用上一轮的视觉进度");
		assert.match(document.querySelector("aside h2")?.textContent ?? "", /重做错题/);
		assert.match(document.querySelector('[data-testid="queue-item-0"]')?.textContent ?? "", /2 分钟/);
		const starts = commands.filter((c) => c.action === "start");
		assert.equal(starts.at(-1)?.questionId, "q1", "错题重做应重新 start 答错的 q1");
	});

	it("首页交接的指定第二题与 25 分钟在初始载入、作答刷新和下一轮刷新中都不丢失", async () => {
		const base = makeRichSnapshot();
		const second: PracticeQuestion = {
			id: "q/2 题",
			topicId: "t1",
			prompt: "第二题：可导与连续的反例是什么？",
			options: ["连续不一定可导", "可导与连续无关"],
			source: "course",
			hasHint: false,
		};
		const snapshot: LearningSnapshot = {
			...base,
			questions: [base.questions[0]!, second, base.questions[1]!, base.questions[2]!],
			plan: [
				{ topicId: "t1", title: "可导与连续", kind: "repair", reason: "先订正后端选中的第二题", minutes: 6, questionId: "q/2 题" },
			],
		};
		const getUrls: string[] = [];
		const commands: TestLearningCommand[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const url = String(input);
				getUrls.push(url);
				const mins = Number(new URL(url, "http://localhost").searchParams.get("minutes") ?? "10");
				return Response.json({ ...snapshot, minutes: mins });
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				return Response.json({
					attempt: {
						id: "att-second",
						at: 1700000500000,
						questionId: cmd.sessionId.replace("sess-", ""),
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: true,
						assistance: "none",
						kind: "review",
						explanation: "解析",
					},
				});
			}
			return Response.json({});
		};

		setWindowUrl("/review?topic=t1&question=q%2F2%20%E9%A2%98&minutes=25");
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ topic: "t1", question: "q/2 题", minutes: "25" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.equal(new URL(getUrls[0]!, "http://localhost").searchParams.get("minutes"), "25");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /第二题/);
		assert.doesNotMatch(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		assert.equal(document.querySelector('[data-testid="minutes-25"]')?.getAttribute("aria-pressed"), "true");
		assert.match(document.querySelector("aside h2")?.textContent ?? "", /本轮练习 · 约 6 分钟/);
		assert.doesNotMatch(document.querySelector("aside h2")?.textContent ?? "", /今日安排|25 分钟/);
		assert.match(document.querySelector('[data-testid="review-queue-list"]')?.textContent ?? "", /订正错题/);
		assert.match(document.querySelector('[data-testid="review-queue-list"]')?.textContent ?? "", /6 分钟/);
		assert.match(document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "", /先订正后端选中的第二题/);
		assert.doesNotMatch(document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "", /单题练习/);

		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		const start = commands.find((cmd) => cmd.action === "start");
		assert.ok(start && start.action === "start");
		assert.equal(start.questionId, "q/2 题");
		assert.ok(getUrls.length >= 2, "作答后应后台刷新快照");
		assert.ok(getUrls.every((url) => new URL(url, "http://localhost").searchParams.get("minutes") === "25"));
		assert.ok(
			getUrls.every((url) => new URL(url, "http://localhost").searchParams.get("view") === "review"),
			"首屏、作答后刷新与重取都必须显式使用 view=review",
		);

		await click('[data-testid="practice-continue-btn"]');
		const refreshButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
			button.textContent?.includes("刷新最新安排"),
		);
		assert.ok(refreshButton);
		await act(async () => {
			refreshButton.click();
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(new URL(getUrls.at(-1)!, "http://localhost").searchParams.get("minutes"), "25");
	});

	it("无题任务交接保留生成入口和预算；独立 /review?question= 旧链接仍以原题重做开头", async () => {
		const base = makeRichSnapshot();
		const generated: PracticeQuestion = {
			id: "q-gen-25",
			topicId: "t4",
			prompt: "为无题任务现场生成的题目",
			options: ["A", "B"],
			source: "generated",
			hasHint: false,
		};
		const getUrls: string[] = [];
		const trace: string[] = [];
		let created = false;
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const url = String(input);
				getUrls.push(url);
				trace.push("GET");
				return Response.json({
					...base,
					questions: created ? [...base.questions, generated] : base.questions,
					minutes: Number(new URL(url, "http://localhost").searchParams.get("minutes") ?? "10"),
				});
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			trace.push(cmd.action);
			if (cmd.action === "generate") {
				created = true;
				return Response.json({ questionId: generated.id });
			}
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};

		await mount(
			<ReviewWorkspace initialQuery={parseReviewQuery({ topic: "t4", minutes: "25" })} fetchImpl={fetchMock} />,
		);
		assert.equal(new URL(getUrls[0]!, "http://localhost").searchParams.get("minutes"), "25");
		assert.ok(document.querySelector('[data-testid="review-no-question-card"]'));
		await click('[data-testid="review-generate-btn"]');
		assert.ok(trace.indexOf("generate") < trace.lastIndexOf("GET"));
		assert.ok(trace.lastIndexOf("GET") < trace.indexOf("start"));
		assert.ok(getUrls.every((url) => new URL(url, "http://localhost").searchParams.get("minutes") === "25"));
		assert.ok(getUrls.every((url) => new URL(url, "http://localhost").searchParams.get("view") === "review"));
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /现场生成/);
	});

	it("独立旧链接 /review?question= 原题优先、中性标记并保持默认 10 分钟预算", async () => {
		const getUrls: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				getUrls.push(String(input));
				return Response.json(makeRichSnapshot());
			}
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />);
		assert.equal(new URL(getUrls[0]!, "http://localhost").searchParams.get("minutes"), "10");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		assert.equal(document.querySelector('[data-testid="minutes-10"]')?.getAttribute("aria-pressed"), "true");
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 2);
		assert.match(document.querySelector('[data-testid="review-queue-list"]')?.textContent ?? "", /单题练习/);
		assert.doesNotMatch(document.querySelector('[data-testid="review-queue-list"]')?.textContent ?? "", /订正错题/);
		assert.match(document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "", /单题练习/);
		assert.doesNotMatch(document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "", /订正错题/);
	});

	it("全新单题在课程过滤后仅剩一题时显示本轮实际时长，并保留默认 10 分钟预算", async () => {
		const base = makeRichSnapshot();
		const fresh: PracticeQuestion = {
			id: "q-fresh",
			topicId: "t2",
			prompt: "从未作答的全新题",
			options: ["A", "B"],
			source: "generated",
			hasHint: false,
		};
		const snapshot: LearningSnapshot = {
			...base,
			questions: [fresh, ...base.questions],
			plan: [
				{ topicId: "t3", title: "线性无关", kind: "repair", reason: "另一门课的订正任务", minutes: 4, questionId: "q3" },
			],
		};
		const getUrls: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				getUrls.push(String(input));
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ question: "q-fresh", course: "c1" }} fetchImpl={fetchMock} />);
		assert.equal(new URL(getUrls[0]!, "http://localhost").searchParams.get("minutes"), "10");
		assert.equal(new URL(getUrls[0]!, "http://localhost").searchParams.get("courseId"), "c1");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /从未作答的全新题/);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 1, "过滤掉另一门课计划后仅剩指定新题");
		const queueList = document.querySelector('[data-testid="review-queue-list"]');
		assert.match(queueList?.textContent ?? "", /单题练习/);
		assert.doesNotMatch(queueList?.textContent ?? "", /订正错题/);
		assert.match(queueList?.textContent ?? "", /2 分钟/);
		assert.equal(document.querySelector("aside h2")?.textContent?.trim(), "本轮练习 · 约 2 分钟");
		assert.equal(document.querySelector('[data-testid="minutes-10"]')?.getAttribute("aria-pressed"), "true");
		assert.match(document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "", /单题练习/);
		assert.doesNotMatch(document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "", /订正错题/);
	});

	it("无题知识点点击生成（先 generate 再刷新再 start），且生成失败时忠实报错", async () => {
		const trace: string[] = [];
		const generatedQuestion: PracticeQuestion = {
			id: "q-gen-1",
			topicId: "t4",
			prompt: "罗尔中值定理要求区间端点函数值满足什么关系？",
			options: ["相等", "异号", "递增", "无要求"],
			source: "generated",
			hasHint: true,
		};
		let created = false;
		let failNext = true;

		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				trace.push("GET");
				return Response.json(makeRichSnapshot(created ? [generatedQuestion] : []));
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			trace.push(`${cmd.action}:${"questionId" in cmd ? cmd.questionId : "topicId" in cmd ? cmd.topicId : ""}`);
			if (cmd.action === "generate") {
				if (failNext) {
					failNext = false;
					return Response.json({ error: "当前未配置模型密钥，无法生成新题" }, { status: 400 });
				}
				created = true;
				return Response.json({ questionId: generatedQuestion.id });
			}
			if (cmd.action === "start") {
				return Response.json({ sessionId: "sess-gen-1" });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		assert.ok(document.querySelector('[data-testid="review-no-question-card"]'));

		// 第一次生成失败：报错但不崩溃
		await click('[data-testid="review-generate-btn"]');
		assert.match(
			document.querySelector('[data-testid="review-generate-error"]')?.textContent ?? "",
			/未配置模型密钥/,
		);

		// 第二次生成成功：严格按 generate -> GET -> start 顺序自动进入作答
		await click('[data-testid="review-generate-btn"]');
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /罗尔中值定理/);
		const genIdx = trace.lastIndexOf("generate:t4");
		const startIdx = trace.lastIndexOf("start:q-gen-1");
		assert.ok(genIdx >= 0 && startIdx > genIdx, `期望先 generate 再 start，实际序列: ${trace.join(" -> ")}`);
	});

	it("无题知识点绑定可信教材时按需先读一节，阅读后可保存 exploring 且不自动生成", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
		});
		const commands: TestLearningCommand[] = [];
		const materialGets: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					materialGets.push(url);
					return Response.json(makeReferenceDetail());
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "understood") return Response.json({ courseId: "c1" });
			return Response.json({ error: "不应在阅读流程中调用模型" }, { status: 500 });
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		assert.ok(document.querySelector('[data-testid="review-no-question-card"]'));
		assert.equal(materialGets.length, 0, "未点击前不读取资料，也不调用模型");
		assert.ok(document.querySelector('[data-testid="review-read-section-btn"]'));
		assert.equal(document.querySelector('[data-testid="review-understood-btn"]'), null, "未看过讲解前不提供已理解");

		await click('[data-testid="review-read-section-btn"]');
		assert.deepEqual(materialGets, ["/api/huoran/materials?id=mat-calc"]);
		assert.equal(commands.length, 0, "读摘录不触发任何学习命令或模型调用");
		const reading = document.querySelector('[data-testid="review-topic-reading"]');
		assert.ok(reading);
		assert.match(reading.textContent ?? "", /微积分讲义/);
		assert.match(reading.textContent ?? "", /第 2 页，第 6 行/);
		assert.match(reading.textContent ?? "", /不计掌握/);
		assert.match(reading.textContent ?? "", /不增加分数/);
		const line6 = document.querySelector('[data-testid="review-reading-line-6"]');
		assert.ok(line6);
		assert.match(line6.textContent ?? "", /函数在某点可导则在该点连续/);
		assert.match(line6.className, /ring-1/, "版本匹配时高亮引用行");
		assert.ok(document.querySelectorAll('[data-testid^="review-reading-line-"]').length <= 3, "最多展示一个短段");
		const fullLink = document.querySelector<HTMLAnchorElement>('[data-testid="review-reading-full-link"]');
		assert.ok(fullLink);
		assert.equal(fullLink.getAttribute("href"), "/materials?id=mat-calc&line=6&page=2&revision=rev_calc_2");
		assert.equal(fullLink.getAttribute("target"), null);

		await click('[data-testid="review-understood-btn"]');
		assert.equal(commands.length, 1);
		assert.deepEqual(commands[0], { action: "understood", topicId: "t4" });
		assert.ok(document.querySelector('[data-testid="review-understood-status"]'));
		assert.match(document.querySelector('[data-testid="review-topic-reading"]')?.textContent ?? "", /可以生成练习题自测/);
		assert.equal(document.querySelector('[data-testid="review-practice-card"]'), null, "不得自动生成或进入作答");
		assert.equal(commands.some((cmd) => cmd.action === "generate" || cmd.action === "start"), false);
		assert.equal(materialGets.length, 1, "保存进度不重复拉取资料");
	});

	it("真实教材的章节标题锚点跳过空行抓本节首段，不串入下一节", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-linalg", line: 3, revision: "rev_linalg_1" },
		});
		const text = [
			"# 线性代数入门",
			"",
			"## 矩阵乘法",
			"",
			"若矩阵 A 的列数等于矩阵 B 的行数，则 AB 的第 i 行第 j 列等于 A 的第 i 行与 B 的第 j 列对应元素乘积之和。",
			"",
			"## 矩阵转置",
			"",
			"把矩阵的行与列互换得到转置矩阵，这一段不能串入上一节摘录。",
		].join("\n");
		const commands: TestLearningCommand[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					return Response.json({
						material: {
							id: "mat-linalg",
							title: "线性代数入门",
							sections: [
								{ title: "线性代数入门", line: 1 },
								{ title: "矩阵乘法", line: 3 },
								{ title: "矩阵转置", line: 7 },
							],
							size: 512,
						},
						text,
						sourceRevision: "rev_linalg_1",
					});
				}
				return Response.json(snapshot);
			}
			commands.push(JSON.parse(String(init.body)) as TestLearningCommand);
			return Response.json({ courseId: "c1" });
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-read-section-btn"]');
		const reading = document.querySelector('[data-testid="review-topic-reading"]');
		assert.ok(reading);
		assert.match(reading.textContent ?? "", /矩阵乘法/);
		assert.match(reading.textContent ?? "", /若矩阵 A 的列数等于矩阵 B 的行数/);
		const headingLine = document.querySelector('[data-testid="review-reading-line-3"]');
		assert.ok(headingLine, "保留章节标题行");
		assert.match(headingLine.className, /ring-1/, "高亮章节锚点行");
		assert.ok(document.querySelector('[data-testid="review-reading-line-5"]'), "跳过空行抓到本节首段正文");
		assert.equal(document.querySelector('[data-testid="review-reading-line-7"]'), null, "不得串入下一节标题");
		assert.ok(!(reading.textContent ?? "").includes("把矩阵的行与列互换"), "不得串入下一节正文");
		const fullLink = document.querySelector<HTMLAnchorElement>('[data-testid="review-reading-full-link"]');
		assert.ok(fullLink);
		assert.equal(fullLink.getAttribute("href"), "/materials?id=mat-linalg&line=3&revision=rev_linalg_1");
		assert.ok(document.querySelector('[data-testid="review-understood-btn"]'), "看到本节正文后才提供已理解");
		await click('[data-testid="review-understood-btn"]');
		assert.deepEqual(commands, [{ action: "understood", topicId: "t4" }]);
	});

	it("章节标题独占且邻节无正文时只展示标题与全文入口，不提供已理解", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-heading-only", line: 3, revision: "rev_heading_1" },
		});
		const text = [
			"# 线性代数入门",
			"",
			"## 矩阵乘法",
			"",
			"## 矩阵转置",
			"",
			"把矩阵的行与列互换，邻节正文不应展示。",
		].join("\n");
		const commands: TestLearningCommand[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					return Response.json({
						material: {
							id: "mat-heading-only",
							title: "线性代数入门",
							sections: [
								{ title: "线性代数入门", line: 1 },
								{ title: "矩阵乘法", line: 3 },
								{ title: "矩阵转置", line: 5 },
							],
							size: 256,
						},
						text,
						sourceRevision: "rev_heading_1",
					});
				}
				return Response.json(snapshot);
			}
			commands.push(JSON.parse(String(init.body)) as TestLearningCommand);
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-read-section-btn"]');
		const reading = document.querySelector('[data-testid="review-topic-reading"]');
		assert.ok(reading);
		assert.match(reading.textContent ?? "", /矩阵乘法/);
		assert.match(reading.textContent ?? "", /只有标题/);
		assert.ok(document.querySelector('[data-testid="review-reading-line-3"]'));
		assert.equal(document.querySelector('[data-testid="review-reading-line-5"]'), null, "不得串入下一节标题");
		assert.ok(!(reading.textContent ?? "").includes("把矩阵的行与列互换"));
		assert.equal(document.querySelector('[data-testid="review-understood-btn"]'), null, "不能只读标题就记已理解");
		assert.equal(document.querySelector('[data-testid="review-understood-status"]'), null);
		const fullLink = document.querySelector<HTMLAnchorElement>('[data-testid="review-reading-full-link"]');
		assert.ok(fullLink, "标题独占且无内容时仍有完整原文入口");
		assert.equal(fullLink.getAttribute("href"), "/materials?id=mat-heading-only&line=3&revision=rev_heading_1");
		assert.equal(commands.length, 0);
	});

	it("章节标题后遇下一页标记或过多空行时不跨页抓正文", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-page-break", line: 3, revision: "rev_page_1" },
		});
		const text = [
			"# 线性代数入门",
			"",
			"## 矩阵乘法",
			"",
			"--- Page 2 ---",
			"",
			"若矩阵 A 的列数等于矩阵 B 的行数，下一页正文不应展示。",
			"",
			"## 矩阵转置",
		].join("\n");
		let materialText = text;
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					return Response.json({
						material: {
							id: "mat-page-break",
							title: "线性代数入门",
							sections: [
								{ title: "线性代数入门", line: 1 },
								{ title: "矩阵乘法", line: 3 },
								{ title: "矩阵转置", line: 9 },
							],
							size: 256,
						},
						text: materialText,
						sourceRevision: "rev_page_1",
					});
				}
				return Response.json(snapshot);
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-read-section-btn"]');
		let reading = document.querySelector('[data-testid="review-topic-reading"]');
		assert.ok(reading);
		assert.ok(document.querySelector('[data-testid="review-reading-line-3"]'));
		assert.equal(document.querySelector('[data-testid="review-reading-line-7"]'), null, "不得跨过下一页标记抓正文");
		assert.ok(!(reading.textContent ?? "").includes("下一页正文不应展示"));
		assert.equal(document.querySelector('[data-testid="review-understood-btn"]'), null);
		assert.ok(document.querySelector('[data-testid="review-reading-full-link"]'));

		materialText = [
			"# 线性代数入门",
			"",
			"## 矩阵乘法",
			"",
			"",
			"",
			"",
			"",
			"若矩阵 A 的列数等于矩阵 B 的行数，空行过多时不应继续向前抓取。",
			"",
			"## 矩阵转置",
		].join("\n");
		await act(async () => {
			root?.unmount();
		});
		root = undefined;
		host?.remove();
		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-read-section-btn"]');
		reading = document.querySelector('[data-testid="review-topic-reading"]');
		assert.ok(reading);
		assert.ok(document.querySelector('[data-testid="review-reading-line-3"]'));
		assert.ok(!(reading.textContent ?? "").includes("空行过多时不应继续向前抓取"));
		assert.equal(document.querySelector('[data-testid="review-understood-btn"]'), null);
	});

	it("纯正文行锚点仍从引用行直接摘录并可记录理解", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-body-line", line: 5, revision: "rev_body_1" },
		});
		const text = [
			"# 线性代数入门",
			"",
			"## 矩阵乘法",
			"",
			"若矩阵 A 的列数等于矩阵 B 的行数，则 AB 可以相乘。",
			"",
			"## 矩阵转置",
		].join("\n");
		const commands: TestLearningCommand[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					return Response.json({
						material: {
							id: "mat-body-line",
							title: "线性代数入门",
							sections: [
								{ title: "线性代数入门", line: 1 },
								{ title: "矩阵乘法", line: 3 },
								{ title: "矩阵转置", line: 7 },
							],
							size: 256,
						},
						text,
						sourceRevision: "rev_body_1",
					});
				}
				return Response.json(snapshot);
			}
			commands.push(JSON.parse(String(init.body)) as TestLearningCommand);
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-read-section-btn"]');
		const line5 = document.querySelector('[data-testid="review-reading-line-5"]');
		assert.ok(line5);
		assert.match(line5.className, /ring-1/, "高亮正文锚点行");
		assert.match(line5.textContent ?? "", /若矩阵 A 的列数等于矩阵 B 的行数/);
		assert.equal(document.querySelector('[data-testid="review-reading-line-3"]'), null, "正文锚点不反向展示标题行");
		assert.equal(document.querySelector('[data-testid="review-reading-line-7"]'), null, "不串入下一节");
		const fullLink = document.querySelector<HTMLAnchorElement>('[data-testid="review-reading-full-link"]');
		assert.ok(fullLink);
		assert.equal(fullLink.getAttribute("href"), "/materials?id=mat-body-line&line=5&revision=rev_body_1");
		await click('[data-testid="review-understood-btn"]');
		assert.deepEqual(commands, [{ action: "understood", topicId: "t4" }]);
	});

	it("教材摘录使用详情顶层版本校验，遇下一节或空行即停并截断长行", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-long", line: 6, revision: "rev_long_2" },
		});
		const longChinese = `第 6 行：${"长".repeat(260)}末尾标记甲`;
		const text = [
			"第 1 行：第一节开头",
			"第 2 行：同节内容",
			"第 3 行：同节内容",
			"第 4 行：同节内容",
			"第 5 行：同节内容",
			longChinese,
			"第 7 行：同节续行",
			"第 8 行：下一节不应串入",
			"第 9 行：下一节后续",
		].join("\n");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					return Response.json({
						material: {
							id: "mat-long",
							title: "长行讲义",
							sections: [{ title: "第一节", line: 1 }, { title: "下一节", line: 8 }],
							size: 256,
						},
						text,
						sourceRevision: "rev_long_2",
					});
				}
				return Response.json(snapshot);
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-read-section-btn"]');
		const reading = document.querySelector('[data-testid="review-topic-reading"]');
		assert.ok(reading);
		assert.match(reading.textContent ?? "", /长行讲义/);
		assert.match(reading.textContent ?? "", /第一节/);
		const longLine = document.querySelector('[data-testid="review-reading-line-6"] span:last-child');
		assert.ok(longLine);
		const longText = longLine.textContent ?? "";
		assert.ok(longText.length <= 200, "超长行必须有显示上限");
		assert.ok(longText.endsWith("…"), "截断行以省略号收尾");
		assert.ok(!longText.includes("末尾标记甲"));
		assert.match(longLine.className, /min-w-0/);
		assert.match(longLine.className, /wrap-anywhere/);
		assert.match(reading.textContent ?? "", /片段过长已截断/);
		assert.ok(document.querySelector('[data-testid="review-reading-line-7"]'), "同节续行可随短段展示");
		assert.equal(document.querySelector('[data-testid="review-reading-line-8"]'), null, "不得串入下一节");
		assert.ok(!(reading.textContent ?? "").includes("下一节不应串入"));
		const fullLink = document.querySelector<HTMLAnchorElement>('[data-testid="review-reading-full-link"]');
		assert.ok(fullLink);
		assert.equal(fullLink.getAttribute("href"), "/materials?id=mat-long&line=6&revision=rev_long_2");
	});

	it("旧版引用不展示也不高亮旧行，只给出完整原文等下一步", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
		});
		const detail = makeReferenceDetail();
		const commands: TestLearningCommand[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					return Response.json({
						material: { ...detail.material, revision: "rev_calc_3" },
						text: detail.text,
						sourceRevision: "rev_calc_2",
					});
				}
				return Response.json(snapshot);
			}
			commands.push(JSON.parse(String(init.body)) as TestLearningCommand);
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-read-section-btn"]');
		const reading = document.querySelector('[data-testid="review-topic-reading"]');
		assert.ok(reading);
		assert.match(reading.textContent ?? "", /资料已更新/);
		assert.equal(document.querySelector('[data-testid^="review-reading-line-"]'), null, "旧版不展示旧行");
		assert.ok(!(reading.textContent ?? "").includes("函数在某点可导则在该点连续"));
		assert.equal(document.querySelector('[data-testid="review-understood-btn"]'), null);
		assert.equal(document.querySelector('[data-testid="review-reading-retry"]'), null);
		const fullLink = document.querySelector<HTMLAnchorElement>('[data-testid="review-reading-full-link"]');
		assert.ok(fullLink, "旧版仍提供完整原文入口");
		assert.equal(fullLink.getAttribute("href"), "/materials?id=mat-calc&line=6&page=2&revision=rev_calc_2");
		assert.ok(document.querySelector('[data-testid="review-generate-btn"]'), "保留生成练习路径");
		assert.equal(commands.length, 0, "旧版不调用模型也不自动保存");
	});

	it("待核对或内容缺失时不展示摘录，并给出可重试或完整原文下一步", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
		});
		const detail = makeReferenceDetail();
		let reviewMode = true;
		let materialGets = 0;
		const commands: TestLearningCommand[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					materialGets += 1;
					if (reviewMode) {
						return Response.json({ ...detail, material: { ...detail.material, needsReview: true } });
					}
					return Response.json({ error: "没有找到这份资料" }, { status: 404 });
				}
				return Response.json(snapshot);
			}
			commands.push(JSON.parse(String(init.body)) as TestLearningCommand);
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-read-section-btn"]');
		let reading = document.querySelector('[data-testid="review-topic-reading"]');
		assert.ok(reading);
		assert.match(reading.textContent ?? "", /核对识别文字/);
		assert.equal(document.querySelector('[data-testid^="review-reading-line-"]'), null);
		assert.equal(document.querySelector('[data-testid="review-understood-btn"]'), null);
		assert.ok(document.querySelector('[data-testid="review-reading-full-link"]'));
		assert.equal(commands.length, 0);

		await act(async () => {
			root?.unmount();
		});
		root = undefined;
		host?.remove();
		reviewMode = false;

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-read-section-btn"]');
		reading = document.querySelector('[data-testid="review-topic-reading"]');
		assert.ok(reading);
		assert.match(reading.textContent ?? "", /没有找到这份资料/);
		assert.equal(document.querySelector('[data-testid^="review-reading-line-"]'), null);
		assert.equal(document.querySelector('[data-testid="review-understood-btn"]'), null);
		assert.ok(document.querySelector('[data-testid="review-reading-retry"]'), "内容缺失可重试");
		assert.equal(materialGets, 2);
		await click('[data-testid="review-reading-retry"]');
		assert.equal(materialGets, 3);
		assert.equal(commands.length, 0);
	});

	it("无教材或引用结构不可信时不展示阅读区，也不拼装问答预填入口", async () => {
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(makeRichSnapshot());
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		assert.ok(document.querySelector('[data-testid="review-no-question-card"]'));
		assert.equal(document.querySelector('[data-testid="review-topic-reading"]'), null);
		assert.equal(document.querySelector('[data-testid="review-read-section-btn"]'), null);
		assert.equal(document.querySelector('[data-testid="review-understood-btn"]'), null);
		assert.ok(document.querySelector('[data-testid="review-generate-btn"]'));
		assert.equal(document.querySelector('a[href^="/chat"]'), null, "没有可预览的安全预填契约，不臆造提问入口");

		await act(async () => {
			root?.unmount();
		});
		root = undefined;
		host?.remove();
		const invalidSnapshot = makeRichSnapshot();
		Object.assign(invalidSnapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-calc", line: 6 },
		});
		const invalidFetch: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(invalidSnapshot);
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={invalidFetch} />);
		assert.equal(document.querySelector('[data-testid="review-topic-reading"]'), null, "缺版本号的引用不渲染阅读区");
		assert.ok(document.querySelector('[data-testid="review-generate-btn"]'));
	});

	it("切换无题知识点后，上一知识点迟到的资料与保存响应不污染新卡片", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.topics.find((topic) => topic.id === "t4")!, {
			materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
		});
		snapshot.topics.push({
			id: "t5",
			courseId: "c1",
			title: "线性无关复习",
			stage: "new",
			attempts: 0,
			independentCorrect: 0,
			activeErrors: 0,
			reason: "尚无练习题",
			prerequisites: [],
			materialRef: { id: "mat-linear", line: 2, revision: "rev_lin_1" },
		});
		snapshot.plan = [
			{ topicId: "t4", title: "罗尔中值定理", kind: "learn", reason: "尚无练习题", minutes: 3 },
			{ topicId: "t5", title: "线性无关复习", kind: "check", reason: "尚无练习题", minutes: 3 },
		];
		const detail = makeReferenceDetail();
		let materialGets = 0;
		let resolveT4Material!: (response: Response) => void;
		const pendingT4Material = new Promise<Response>((resolve) => {
			resolveT4Material = resolve;
		});
		let resolveUnderstood!: (response: Response) => void;
		const pendingUnderstood = new Promise<Response>((resolve) => {
			resolveUnderstood = resolve;
		});
		const commands: TestLearningCommand[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					materialGets += 1;
					if (url.includes("mat-calc")) return pendingT4Material;
					return Response.json({
						material: {
							id: "mat-linear",
							title: "线性代数讲义",
							sections: [{ title: "线性无关", line: 1 }],
							size: 128,
							revision: "rev_lin_1",
						},
						text: "第 1 行：线性无关的定义\n第 2 行：任意向量都不能由其余向量线性表出",
					});
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "understood") return pendingUnderstood;
			return Response.json({});
		};

		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		const readBtn = document.querySelector<HTMLButtonElement>('[data-testid="review-read-section-btn"]')!;
		await act(async () => {
			// 同一事件循环内连续点击两次，只发起一次资料读取。
			readBtn.click();
			readBtn.click();
		});
		assert.equal(materialGets, 1);

		await click('[data-testid="queue-item-1"]');
		assert.match(document.querySelector('[data-testid="review-no-question-card"] h2')?.textContent ?? "", /线性无关复习/);
		await act(async () => {
			resolveT4Material(Response.json(detail));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.ok(!(document.querySelector('[data-testid="review-no-question-card"]')?.textContent ?? "").includes("微积分讲义"));
		assert.equal(document.querySelector('[data-testid="review-reading-line-6"]'), null, "迟到响应不得污染新知识点");

		await click('[data-testid="review-read-section-btn"]');
		assert.match(
			document.querySelector('[data-testid="review-reading-line-2"]')?.textContent ?? "",
			/任意向量都不能由其余向量线性表出/,
		);
		const understoodBtn = document.querySelector<HTMLButtonElement>('[data-testid="review-understood-btn"]')!;
		await act(async () => {
			understoodBtn.click();
			understoodBtn.click();
		});
		assert.equal(commands.length, 1, "同一事件循环内重复点击只保存一次");
		assert.deepEqual(commands[0], { action: "understood", topicId: "t5" });

		await click('[data-testid="queue-item-0"]');
		await act(async () => {
			resolveUnderstood(Response.json({ courseId: "c1" }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(document.querySelector('[data-testid="review-no-question-card"] h2')?.textContent ?? "", /罗尔中值定理/);
		assert.equal(document.querySelector('[data-testid="review-understood-status"]'), null, "上一知识点的迟到保存响应不得污染新卡片");
		assert.equal(document.querySelector('[data-testid="review-understood-error"]'), null);
		assert.equal(commands.length, 1);
	});

	it("普通练习未交卷显示计为提示的查原文按钮，成功后同页展开原文片段并在提交后恢复普通看原文链接", async () => {
		const snapshot = makeRichSnapshot();
		const materialRef = { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" };
		Object.assign(snapshot.questions[0]!, { materialRef });
		const commands: TestLearningCommand[] = [];
		const materialGets: string[] = [];
		let referenceCalls = 0;
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					materialGets.push(url);
					return Response.json(makeReferenceDetail());
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") {
				referenceCalls += 1;
				assert.equal(cmd.sessionId, "sess-q1");
				assert.deepEqual(Object.keys(cmd).sort(), ["action", "sessionId"]);
				return Response.json({ materialRef });
			}
			if (cmd.action === "answer") {
				return Response.json({
					attempt: {
						id: "att-ref",
						at: 1700000500000,
						questionId: "q1",
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: false,
						assistance: "hint",
						kind: "review",
						reasoning: cmd.reasoning,
						explanation: "可导必连续。",
					} satisfies GradedAttempt,
				});
			}
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);

		const card = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]')!;
		const trigger = document.querySelector<HTMLButtonElement>('[data-testid="practice-material-link-q1"]');
		assert.ok(trigger, "可信 materialRef 应渲染查原文入口");
		assert.equal(trigger.tagName, "BUTTON");
		assert.match(trigger.textContent ?? "", /查原文（计为提示）/);
		assert.equal(trigger.getAttribute("href"), null);
		assert.equal(trigger.className.includes("min-h-11"), true, "查原文按钮保留移动端 44px 触控高度");
		assert.match(card.textContent ?? "", /出处：微积分第 2 章/, "原纯文本出处必须保留");
		assert.equal(document.querySelector('[data-testid="practice-reference-panel-q1"]'), null);
		assert.equal(card.querySelector('a[href^="/materials"]'), null, "未记提示前不得提供绕过帮助记录的直达链接");

		// 先选择选项并填写思路，查原文后必须原样保留。
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "先保留我的推导草稿");
		await click('[data-testid="practice-material-link-q1"]');
		assert.equal(referenceCalls, 1);
		assert.deepEqual(materialGets, ["/api/huoran/materials?id=mat-calc"]);
		assert.match(
			document.querySelector('[data-testid="practice-material-link-q1"]')?.textContent ?? "",
			/已查原文（计为提示）/,
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-material-link-q1"]')?.disabled,
			true,
		);
		const panel = document.querySelector<HTMLElement>('[data-testid="practice-reference-panel-q1"]');
		assert.ok(panel, "成功才展开同页原文片段");
		assert.match(panel.textContent ?? "", /第 2 页，第 6 行/);
		assert.ok(document.querySelector('[data-testid="practice-reference-line-6"]'));
		assert.match(panel.textContent ?? "", /函数在某点可导则在该点连续/);
		const fullLink = panel.querySelector<HTMLAnchorElement>('[data-testid="practice-reference-full-link-q1"]');
		assert.ok(fullLink, "片段区必须提供完整原文链接");
		assert.equal(fullLink.getAttribute("href"), "/materials?id=mat-calc&line=6&page=2&revision=rev_calc_2");
		assert.equal(fullLink.getAttribute("target"), null, "完整原文与片段都在同 tab 打开，不弹窗");
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
			"查原文不得丢失已选选项",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"先保留我的推导草稿",
			"查原文不得丢失思路草稿",
		);

		// 重复点击不得重复记录提示或覆盖状态。
		await click('[data-testid="practice-material-link-q1"]');
		assert.equal(referenceCalls, 1);

		// 折叠片段后保留完整原文入口，可再次展开。
		await click('[data-testid="practice-reference-toggle-q1"]');
		assert.equal(
			document.querySelector('[data-testid="practice-reference-toggle-q1"]')?.getAttribute("aria-expanded"),
			"false",
		);
		assert.equal(document.querySelector('[data-testid="practice-reference-line-6"]'), null);
		assert.ok(document.querySelector('[data-testid="practice-reference-full-link-q1"]'));
		await click('[data-testid="practice-reference-toggle-q1"]');
		assert.ok(document.querySelector('[data-testid="practice-reference-line-6"]'));

		// 提交后恢复普通“看原文”链接，不再提供计提示按钮或原文片段面板。
		await click('[data-testid="practice-submit-btn"]');
		const lockedLink = document.querySelector<HTMLAnchorElement>('[data-testid="practice-material-link-q1"]');
		assert.ok(lockedLink);
		assert.equal(lockedLink.tagName, "A");
		assert.match(lockedLink.textContent ?? "", /看原文/);
		assert.equal(lockedLink.getAttribute("href"), "/materials?id=mat-calc&line=6&page=2&revision=rev_calc_2");
		assert.equal(lockedLink.getAttribute("target"), null);
		assert.equal(document.querySelector('[data-testid="practice-reference-panel-q1"]'), null);
		assert.match(card.textContent ?? "", /使用过提示/);
		assert.equal(referenceCalls, 1, "提交后的普通看原文链接不再增加帮助");
	});

	it("普通文档通过详情顶层 sourceRevision 校验并展示原文片段", async () => {
		const snapshot = makeRichSnapshot();
		const materialRef = { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" };
		Object.assign(snapshot.questions[0]!, { materialRef });
		const detail = makeReferenceDetail();
		const { revision: _materialRevision, ...materialWithoutRevision } = detail.material;
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					return Response.json({
						material: materialWithoutRevision,
						text: detail.text,
						sourceRevision: "rev_calc_2",
					});
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") return Response.json({ materialRef });
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-material-link-q1"]');
		assert.match(
			document.querySelector('[data-testid="practice-reference-line-6"]')?.textContent ?? "",
			/函数在某点可导则在该点连续/,
		);
		assert.equal(document.querySelector('[data-testid="practice-reference-excerpt-error-q1"]'), null);
	});

	it("原文版本优先采用媒体自身 revision，过期时不展示片段", async () => {
		const snapshot = makeRichSnapshot();
		const materialRef = { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" };
		Object.assign(snapshot.questions[0]!, { materialRef });
		const detail = makeReferenceDetail();
		const { revision: _materialRevision, ...materialWithoutRevision } = detail.material;
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					return Response.json({
						material: materialWithoutRevision,
						text: detail.text,
						sourceRevision: "rev_calc_1",
					});
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") return Response.json({ materialRef });
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-material-link-q1"]');
		assert.match(
			document.querySelector('[data-testid="practice-reference-excerpt-error-q1"]')?.textContent ?? "",
			/资料内容已更新/,
		);
		assert.equal(document.querySelector('[data-testid^="practice-reference-line-"]'), null);
		assert.ok(!(document.querySelector('[data-testid="practice-reference-panel-q1"]')?.textContent ?? "").includes("函数在某点可导则在该点连续"));

		await act(async () => {
			root?.unmount();
		});
		root = undefined;
		host?.remove();

		// 顶层 sourceRevision 与引用不同，但媒体自身 revision 一致时仍应展示片段。
		const detailSourceRevision = "rev_source_old";
		const mediaRef = { ...materialRef, revision: "rev_media_2" };
		Object.assign(snapshot.questions[0]!, { materialRef: mediaRef });
		const mediaFetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					return Response.json({
						material: { ...detail.material, revision: "rev_media_2" },
						text: detail.text,
						sourceRevision: detailSourceRevision,
					});
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") return Response.json({ materialRef: mediaRef });
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={mediaFetchMock} />);
		await click('[data-testid="practice-material-link-q1"]');
		assert.match(
			document.querySelector('[data-testid="practice-reference-line-6"]')?.textContent ?? "",
			/函数在某点可导则在该点连续/,
		);
	});

	it("引用行号超出原文范围时报错，不 clamp 到无关末行", async () => {
		const snapshot = makeRichSnapshot();
		const materialRef = { id: "mat-calc", line: 99, page: 2, revision: "rev_calc_2" };
		Object.assign(snapshot.questions[0]!, { materialRef });
		const detail = makeReferenceDetail();
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) return Response.json(detail);
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") return Response.json({ materialRef });
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-material-link-q1"]');
		assert.match(
			document.querySelector('[data-testid="practice-reference-excerpt-error-q1"]')?.textContent ?? "",
			/超出当前原文范围/,
		);
		assert.equal(document.querySelector('[data-testid^="practice-reference-line-"]'), null);
		const panel = document.querySelector('[data-testid="practice-reference-panel-q1"]');
		assert.ok(panel);
		assert.ok(!(panel.textContent ?? "").includes("反例说明"), "越界不得把无关的最后一行当作引用内容");
		assert.ok(panel.querySelector('[data-testid="practice-reference-full-link-q1"]'), "越界仍保留完整原文入口");
	});

	it("原文超长行与长英文按显示上限截断并换行，保留完整原文入口", async () => {
		const snapshot = makeRichSnapshot();
		const materialRef = { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" };
		Object.assign(snapshot.questions[0]!, { materialRef });
		const detail = makeReferenceDetail();
		const longChinese = `第 6 行：${"长".repeat(300)}末尾标记甲`;
		const longEnglish = `https://example.com/${"a".repeat(400)}末尾标记乙`;
		const text = [
			"第 1 行：极限的定义",
			"第 2 行：连续的定义",
			"第 3 行：导数的引入",
			"第 4 行：平均变化率",
			"第 5 行：瞬时变化率",
			longChinese,
			longEnglish,
			"第 8 行：反例说明",
		].join("\n");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) return Response.json({ ...detail, text });
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") return Response.json({ materialRef });
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-material-link-q1"]');
		const chineseLine = document.querySelector('[data-testid="practice-reference-line-6"] span:last-child');
		const englishLine = document.querySelector('[data-testid="practice-reference-line-7"] span:last-child');
		assert.ok(chineseLine);
		assert.ok(englishLine);
		const chineseText = chineseLine.textContent ?? "";
		const englishText = englishLine.textContent ?? "";
		assert.ok(chineseText.length <= 200, "超长中文行必须有显示上限");
		assert.ok(englishText.length <= 200, "超长英文行必须有显示上限");
		assert.ok(chineseText.endsWith("…"), "截断行以省略号收尾");
		assert.ok(englishText.endsWith("…"), "超长英文以省略号收尾");
		assert.ok(!chineseText.includes("末尾标记甲"));
		assert.ok(!englishText.includes("末尾标记乙"));
		assert.match(chineseLine.className, /min-w-0/);
		assert.match(chineseLine.className, /wrap-anywhere/);
		assert.match(document.querySelector('[data-testid="practice-reference-panel-q1"]')?.textContent ?? "", /片段过长已截断/);
		const fullLink = document.querySelector<HTMLAnchorElement>('[data-testid="practice-reference-full-link-q1"]');
		assert.ok(fullLink);
		assert.equal(fullLink.getAttribute("href"), "/materials?id=mat-calc&line=6&page=2&revision=rev_calc_2");
	});

	it("缺少 revision 或结构非法的 materialRef 不渲染原文入口，也不从 citation 猜链接", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.questions[1]!, {
			materialRef: { id: "mat-calc", line: 9 },
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ question: "q2" }} fetchImpl={fetchMock} />);
		assert.equal(document.querySelector('[data-testid="practice-material-link-q2"]'), null);
		assert.equal(document.querySelector<HTMLElement>('[data-testid="review-practice-card"] a[href^="/materials"]'), null);
		assert.ok(!(document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "").includes("计为提示"));
	});

	it("服务端回传的原文锚点与当前题不一致时不打开资料，修正后可重试", async () => {
		const snapshot = makeRichSnapshot();
		const materialRef = { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" };
		Object.assign(snapshot.questions[0]!, { materialRef });
		let mismatch = true;
		let referenceCalls = 0;
		let materialGets = 0;
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					materialGets += 1;
					return Response.json(makeReferenceDetail());
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") {
				referenceCalls += 1;
				return Response.json({
					materialRef: mismatch ? { ...materialRef, line: 7 } : materialRef,
				});
			}
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "保留选择与思路");
		await click('[data-testid="practice-material-link-q1"]');
		assert.equal(referenceCalls, 1);
		assert.equal(materialGets, 0, "锚点不一致时绝不再读取或打开资料");
		assert.match(
			document.querySelector('[data-testid="practice-reference-error-q1"]')?.textContent ?? "",
			/不一致.*未打开原文/,
		);
		assert.equal(document.querySelector('[data-testid="practice-reference-panel-q1"]'), null);
		const triggerAfterFailure = document.querySelector<HTMLButtonElement>('[data-testid="practice-material-link-q1"]');
		assert.ok(triggerAfterFailure);
		assert.equal(triggerAfterFailure.disabled, false);
		assert.match(triggerAfterFailure.textContent ?? "", /查原文（计为提示）/);
		assert.ok(!triggerAfterFailure.textContent!.includes("已查"));
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"保留选择与思路",
		);

		mismatch = false;
		await click('[data-testid="practice-material-link-q1"]');
		assert.equal(referenceCalls, 2, "失败后可重试");
		assert.equal(materialGets, 1);
		assert.ok(document.querySelector('[data-testid="practice-reference-panel-q1"]'));
		assert.equal(document.querySelector('[data-testid="practice-reference-error-q1"]'), null);
	});

	it("查原文命令失败时忠实报错且不宣称已查，保留选择与思路草稿", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.questions[0]!, {
			materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
		});
		let materialGets = 0;
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) materialGets += 1;
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") {
				return Response.json({ error: "原文查阅记录失败，请稍后重试" }, { status: 503 });
			}
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "失败也保留草稿");
		await click('[data-testid="practice-material-link-q1"]');
		assert.equal(materialGets, 0);
		assert.match(
			document.querySelector('[data-testid="practice-reference-error-q1"]')?.textContent ?? "",
			/原文查阅记录失败/,
		);
		assert.equal(document.querySelector('[data-testid="practice-reference-panel-q1"]'), null);
		const trigger = document.querySelector<HTMLButtonElement>('[data-testid="practice-material-link-q1"]');
		assert.ok(trigger);
		assert.equal(trigger.disabled, false);
		assert.match(trigger.textContent ?? "", /查原文（计为提示）/);
		assert.ok(!trigger.textContent!.includes("已查"));
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"失败也保留草稿",
		);
	});

	it("查原文进行中禁用提交且重复点击只记录一次，提交进行中禁用查原文", async () => {
		const snapshot = makeRichSnapshot();
		const materialRef = { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" };
		Object.assign(snapshot.questions[0]!, { materialRef });
		let referenceCalls = 0;
		let answerCalls = 0;
		let resolveReference!: (response: Response) => void;
		const pendingReference = new Promise<Response>((resolve) => {
			resolveReference = resolve;
		});
		let resolveAnswer!: (response: Response) => void;
		const pendingAnswer = new Promise<Response>((resolve) => {
			resolveAnswer = resolve;
		});
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) return Response.json(makeReferenceDetail());
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") {
				referenceCalls += 1;
				return pendingReference;
			}
			if (cmd.action === "answer") {
				answerCalls += 1;
				return pendingAnswer;
			}
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		const trigger = document.querySelector<HTMLButtonElement>('[data-testid="practice-material-link-q1"]')!;
		await act(async () => {
			// 同一事件循环内连续点击两次，验证 ref 级去重而非只依赖按钮 disabled。
			trigger.click();
			trigger.click();
		});
		assert.equal(referenceCalls, 1);
		assert.match(trigger.textContent ?? "", /正在查原文/);
		const submitDuringReference = document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')!;
		assert.equal(submitDuringReference.disabled, true, "查原文未返回前不得提交答案造成记提示竞态");
		await act(async () => {
			submitDuringReference.click();
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(answerCalls, 0);

		await act(async () => {
			resolveReference(Response.json({ materialRef }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.ok(document.querySelector('[data-testid="practice-reference-panel-q1"]'));
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.disabled,
			false,
		);

		// 提交进行中必须禁用查原文入口（已完成查阅后按钮本身也已锁定）。
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')!.click();
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(answerCalls, 1);
		await act(async () => {
			resolveAnswer(Response.json({
				attempt: {
					id: "att-race",
					at: 1700000500000,
					questionId: "q1",
					topicId: "t1",
					choice: 1,
					answer: 0,
					correct: false,
					assistance: "hint",
					kind: "review",
					explanation: "可导必连续。",
				} satisfies GradedAttempt,
			}));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(document.querySelector('[data-testid="practice-material-link-q1"]')?.tagName, "A");
	});

	it("提交进行中禁用未查原文的入口，避免提交与查原文并发", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.questions[0]!, {
			materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
		});
		let referenceCalls = 0;
		let resolveAnswer!: (response: Response) => void;
		const pendingAnswer = new Promise<Response>((resolve) => {
			resolveAnswer = resolve;
		});
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") {
				referenceCalls += 1;
				return Response.json({});
			}
			if (cmd.action === "answer") return pendingAnswer;
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')!.click();
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		const trigger = document.querySelector<HTMLButtonElement>('[data-testid="practice-material-link-q1"]')!;
		assert.equal(trigger.disabled, true, "提交进行中不得发起查原文");
		await act(async () => {
			trigger.click();
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(referenceCalls, 0);
		await act(async () => {
			resolveAnswer(Response.json({
				attempt: {
					id: "att-submit-race",
					at: 1700000500000,
					questionId: "q1",
					topicId: "t1",
					choice: 0,
					answer: 0,
					correct: true,
					assistance: "none",
					kind: "review",
					explanation: "可导必连续。",
				} satisfies GradedAttempt,
			}));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(document.querySelector('[data-testid="practice-material-link-q1"]')?.tagName, "A");
	});

	it("切换下一题后，上一题迟到的查原文响应不打开资料或污染新题", async () => {
		const snapshot = makeRichSnapshot();
		const materialRef = { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" };
		Object.assign(snapshot.questions[0]!, { materialRef });
		let referenceCalls = 0;
		let materialGets = 0;
		let resolveReference!: (response: Response) => void;
		const pendingReference = new Promise<Response>((resolve) => {
			resolveReference = resolve;
		});
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) {
					materialGets += 1;
					return Response.json(makeReferenceDetail());
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "reference") {
				referenceCalls += 1;
				return pendingReference;
			}
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await act(async () => {
			document.querySelector<HTMLButtonElement>('[data-testid="practice-material-link-q1"]')!.click();
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(referenceCalls, 1);
		await click('[data-testid="queue-item-1"]');
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /链式法则/);
		await act(async () => {
			resolveReference(Response.json({ materialRef }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(materialGets, 0, "迟到响应不得补查上一题原文");
		assert.equal(document.querySelector('[data-testid="practice-reference-panel-q1"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-reference-panel-q2"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-reference-error-q2"]'), null);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q2",
		);
	});

	it("未交卷模拟考试绝不因 materialRef 引入看原文入口，保持锁题防泄题", async () => {
		const snapshot = makeRichSnapshot();
		Object.assign(snapshot.questions[0]!, {
			materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
		});
		const exam = makeExam();
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "exam-start") return Response.json({ exam });
			return Response.json({ error: "unexpected" }, { status: 400 });
		};
		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		const card = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]')!;
		assert.ok(card);
		assert.equal(document.querySelector('[data-testid^="practice-material-link-"]'), null);
		assert.equal(card.querySelector('a[href^="/materials"]'), null);
		assert.ok(!card.textContent!.includes("看原文"));
		assert.ok(!card.textContent!.includes("查原文"));
		assert.ok(!card.textContent!.includes("计为提示"));
	});

	it("模拟考试按服务端试卷逐题保存并锁定，全程不泄露答案，交卷后才公布真实解析与错题复做", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const secretExplanation = "绝密考试解析_交卷后才可见";
		let exam: LearningExam = makeExam();
		let submitAttempts: GradedAttempt[] = [];

		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") {
				assert.equal(cmd.courseId, "c1");
				return Response.json({ exam });
			}
			if (cmd.action === "exam-save") {
				assert.equal(cmd.examId, exam.id);
				const saved = {
					questionId: cmd.questionId,
					choice: cmd.choice,
					...(cmd.reasoning ? { reasoning: cmd.reasoning } : {}),
				};
				exam = {
					...exam,
					answers: [...exam.answers.filter((answer) => answer.questionId !== cmd.questionId), saved],
				};
				return Response.json({ exam });
			}
			if (cmd.action === "exam-submit") {
				assert.deepEqual(Object.keys(cmd).sort(), ["action", "examId", "expectedQuestionCount"]);
				assert.equal(cmd.expectedQuestionCount, exam.questionIds.length);
				submitAttempts = exam.answers.map((answer) => {
					const correct = answer.choice === 0;
					return {
						id: `att-${answer.questionId}`,
						at: 1700000910000,
						questionId: answer.questionId,
						topicId: answer.questionId === "q1" ? "t1" : "t2",
						choice: answer.choice,
						answer: 0,
						correct,
						assistance: answer.questionId === "q2" ? ("repeat" as const) : ("none" as const),
						kind: "review" as const,
						...(answer.reasoning ? { reasoning: answer.reasoning } : {}),
						explanation: secretExplanation,
						...(correct ? {} : { error: "概念条件理解偏差" }),
					} satisfies GradedAttempt;
				});
				exam = { ...exam, submittedAt: 1700000910000, attempts: submitAttempts };
				return Response.json({ exam });
			}
			if (cmd.action === "exam-get") return Response.json({ exam });
			throw new Error(`考试不应调用普通接口：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 2);
		assert.equal(document.querySelector('[data-testid="practice-hint-btn"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-solution-btn"]'), null);
		assert.ok(
			document.querySelector<HTMLButtonElement>('[data-testid="exam-finish-btn"]')?.disabled,
			"至少答一题才可交卷",
		);
		assert.ok(!document.body.textContent!.includes(secretExplanation), "交卷前不得泄露解析");

		// 第 1 题选错并保存：只锁定本人选择与思路，不返回正误、解析或 GradedAttempt。
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "我以为可导就意味着导函数连续");
		await click('[data-testid="practice-submit-btn"]');
		const save1 = commands.find((cmd) => cmd.action === "exam-save");
		assert.ok(save1 && save1.action === "exam-save");
		assert.deepEqual(
			Object.keys(save1).sort(),
			["action", "choice", "examId", "expectedQuestionCount", "questionId", "reasoning"],
		);
		assert.equal(save1.expectedQuestionCount, 2);
		assert.equal(save1.questionId, "q1");
		assert.equal(save1.choice, 1);
		assert.equal(save1.reasoning, "我以为可导就意味着导函数连续");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
			"保存后应看到自己的选择",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.getAttribute("aria-checked"),
			"false",
		);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.disabled, true);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"我以为可导就意味着导函数连续",
		);
		assert.ok(document.querySelector('[data-testid="practice-locked-badge"]'));
		assert.ok(document.querySelector('[data-testid="exam-locked-notice"]'));
		assert.equal(document.querySelector('[data-testid="practice-feedback"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-submit-btn"]'), null);
		assert.ok(!document.body.textContent!.includes(secretExplanation), "未交卷前不得泄露解析");
		assert.ok(!document.body.textContent!.includes("这题答错了"), "交卷前不得显示对错");

		await click('[data-testid="exam-next-btn"]');
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /链式法则/);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		const saves = commands.filter((cmd) => cmd.action === "exam-save");
		assert.equal(saves.length, 2);
		assert.deepEqual(
			Object.keys(saves[1]!).sort(),
			["action", "choice", "examId", "expectedQuestionCount", "questionId"],
		);
		assert.equal(saves[1]!.expectedQuestionCount, 2);
		assert.ok(!document.body.textContent!.includes(secretExplanation), "未提交前仍不得泄露解析");

		// 已答全时点击交卷直接提交，不再二次确认。
		assert.equal(document.querySelector('[data-testid="exam-confirm-panel"]'), null);
		await click('[data-testid="exam-finish-btn"]');
		assert.equal(document.querySelector('[data-testid="exam-confirm-panel"]'), null);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-submit").length, 1);
		const report = document.querySelector('[data-testid="exam-report-panel"]');
		assert.ok(report, "交卷后应展示成绩单与解析");
		assert.match(report.textContent ?? "", /共 2 题 · 已答 2 题 · 答对 1 题 · 正确率 50%/);
		assert.ok(report.textContent!.includes(secretExplanation), "交卷后才公布真实解析");
		assert.match(report.textContent ?? "", /24 小时内重做/);
		assert.doesNotMatch(report.textContent ?? "", /查看过解法|使用过提示/);
		assert.ok(document.querySelector('[data-testid="exam-redo-wrong-btn"]'), "真实错题应可复做");
		assert.equal(commands.filter((cmd) => cmd.action === "exam-start").length, 1);
		assert.equal(
			commands.some((cmd) =>
				cmd.action === "start" || cmd.action === "answer" || cmd.action === "hint" || cmd.action === "solution",
			),
			false,
			"考试中不得调用普通 start/answer/hint/solution 接口",
		);
	});

	it("模拟考试跳答先回未答题，全部答完可经继续按钮直接交卷，交卷后不可重答并可重新开考", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const secretExplanation = "绝密考试解析_跳答场景";
		let exam: LearningExam = makeExam();
		let startCount = 0;

		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") {
				startCount += 1;
				assert.equal(cmd.courseId, "c1");
				if (exam.submittedAt !== undefined) {
					exam = makeExam({ id: `exam-${startCount}`, startedAt: 1700000920000 });
				}
				return Response.json({ exam });
			}
			if (cmd.action === "exam-save") {
				const saved = {
					questionId: cmd.questionId,
					choice: cmd.choice,
					...(cmd.reasoning ? { reasoning: cmd.reasoning } : {}),
				};
				exam = {
					...exam,
					answers: [...exam.answers.filter((answer) => answer.questionId !== cmd.questionId), saved],
				};
				return Response.json({ exam });
			}
			if (cmd.action === "exam-submit") {
				const attempts: GradedAttempt[] = exam.answers.map((answer) => ({
					id: `att-${exam.id}-${answer.questionId}`,
					at: 1700000930000,
					questionId: answer.questionId,
					topicId: answer.questionId === "q1" ? "t1" : "t2",
					choice: answer.choice,
					answer: 0,
					correct: answer.choice === 0,
					assistance: "none",
					kind: "review",
					explanation: secretExplanation,
					...(answer.choice === 0 ? {} : { error: "概念条件理解偏差" }),
				}));
				exam = { ...exam, submittedAt: 1700000930000, attempts };
				return Response.json({ exam });
			}
			throw new Error(`考试不应调用普通接口：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		assert.ok(!document.body.textContent!.includes("未解决错题"), "考试期间不显示会随作答变化的统计");
		const examQueueItem = document.querySelector<HTMLElement>('[data-testid="queue-item-0"]');
		assert.ok(examQueueItem);
		assert.match(examQueueItem.textContent ?? "", /2 分钟/);
		assert.doesNotMatch(examQueueItem.textContent ?? "", /\d+m\b/);
		const examMinutes = [...examQueueItem.querySelectorAll("span")].find(
			(span) => span.textContent?.trim() === "2 分钟",
		);
		assert.ok(examMinutes?.className.includes("whitespace-nowrap"), "考试队列时长单位不拆行");

		// 先跳到第 2 题作答，第 1 题仍漏答。
		await click('[data-testid="queue-item-1"]');
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.match(
			document.querySelector('[data-testid="exam-next-btn"]')?.textContent ?? "",
			/继续下一道未答题/,
			"有漏题时继续按钮只能引导补答，不能直接交卷",
		);
		assert.ok(!document.body.textContent!.includes(secretExplanation), "补答前不得泄露解析");

		await click('[data-testid="exam-next-btn"]');
		assert.equal(document.querySelector('[data-testid="queue-item-0"]')?.getAttribute("aria-current"), "step");
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);

		await click('[data-testid="practice-option-1"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.match(
			document.querySelector('[data-testid="exam-next-btn"]')?.textContent ?? "",
			/交卷并查看解析/,
			"全部作答后即使不在末题也应直接交卷",
		);
		await click('[data-testid="exam-next-btn"]');

		const report = document.querySelector('[data-testid="exam-report-panel"]');
		assert.ok(report, "全部作答后进入成绩单");
		assert.match(report.textContent ?? "", /共 2 题 · 已答 2 题 · 答对 1 题 · 正确率 50%/);
		assert.ok(report.textContent!.includes(secretExplanation));
		assert.equal(commands.filter((cmd) => cmd.action === "exam-submit").length, 1);

		// 已交卷后点击队列或再次操作都不能重答或重复交卷。
		await click('[data-testid="queue-item-1"]');
		assert.ok(document.querySelector('[data-testid="exam-report-panel"]'));
		assert.equal(document.querySelector('[data-testid="practice-submit-btn"]'), null);
		assert.equal(document.querySelector('[data-testid="exam-locked-notice"]'), null);

		// 重新开考向服务端申请新试卷并清空上一场报告。
		await click('[data-testid="exam-retake-btn"]');
		assert.equal(startCount, 2);
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"false",
		);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-submit").length, 1);
	});

	it("提前交卷需确认未作答数量且不记错；交卷失败保留已答并可重试", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		let exam: LearningExam = makeExam();
		let submitCalls = 0;
		let failSubmitOnce = true;

		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam });
			if (cmd.action === "exam-save") {
				const saved = {
					questionId: cmd.questionId,
					choice: cmd.choice,
					...(cmd.reasoning ? { reasoning: cmd.reasoning } : {}),
				};
				exam = { ...exam, answers: [...exam.answers.filter((a) => a.questionId !== cmd.questionId), saved] };
				return Response.json({ exam });
			}
			if (cmd.action === "exam-submit") {
				submitCalls += 1;
				assert.equal(cmd.examId, exam.id);
				if (failSubmitOnce) {
					failSubmitOnce = false;
					return Response.json({ error: "交卷暂时失败，请重试" }, { status: 503 });
				}
				const attempts: GradedAttempt[] = exam.answers.map((answer) => ({
					id: `att-early-${answer.questionId}`,
					at: 1700000940000,
					questionId: answer.questionId,
					topicId: "t1",
					choice: answer.choice,
					answer: 0,
					correct: answer.choice === 0,
					assistance: "none",
					kind: "review",
					explanation: "只对已作答题目的真实解析",
				}));
				exam = { ...exam, submittedAt: 1700000940000, attempts };
				return Response.json({ exam });
			}
			throw new Error(`考试不应调用普通接口：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');

		// 只答 1/2 时点击交卷先出现明确确认，不直接提交。
		await click('[data-testid="exam-finish-btn"]');
		assert.equal(submitCalls, 0, "未答全时必须先确认，不能直接交卷");
		let panel = document.querySelector<HTMLElement>('[data-testid="exam-confirm-panel"]');
		assert.ok(panel, "应展示提前交卷确认");
		assert.match(panel.textContent ?? "", /还有\s*1\s*题未作答/);
		assert.match(panel.textContent ?? "", /不会记为错题/);

		await click('[data-testid="exam-finish-cancel-btn"]');
		assert.equal(document.querySelector('[data-testid="exam-confirm-panel"]'), null);
		assert.equal(submitCalls, 0);
		assert.ok(document.querySelector('[data-testid="exam-locked-notice"]'), "取消后保留已答锁定");

		await click('[data-testid="exam-finish-btn"]');
		await click('[data-testid="exam-finish-confirm-btn"]');
		assert.equal(submitCalls, 1);
		assert.match(
			document.querySelector('[data-testid="exam-submit-error"]')?.textContent ?? "",
			/交卷暂时失败/,
		);
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.ok(document.querySelector('[data-testid="exam-locked-notice"]'), "交卷失败不得丢失已答");
		panel = document.querySelector<HTMLElement>('[data-testid="exam-confirm-panel"]');
		assert.ok(panel, "交卷失败后保留确认以便原地重试");

		await click('[data-testid="exam-finish-confirm-btn"]');
		assert.equal(submitCalls, 2);
		const report = document.querySelector('[data-testid="exam-report-panel"]');
		assert.ok(report);
		assert.match(report.textContent ?? "", /共 2 题 · 已答 1 题 · 答对 1 题 · 正确率 100% · 未作答 1 题/);
		const unansweredItem = document.querySelector('[data-testid="exam-report-item-1"]');
		assert.match(unansweredItem?.textContent ?? "", /未作答/);
		assert.match(unansweredItem?.textContent ?? "", /未计为错题/);
		assert.ok(!unansweredItem?.textContent?.includes("回答错误"), "未作答不记错");
		assert.equal(document.querySelector('[data-testid="exam-redo-wrong-btn"]'), null);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-submit").length, 2);
	});

	it("保存失败保留草稿可原地重试，刷新与切换模式后恢复服务端进度并显示自己的选择", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		let exam: LearningExam = makeExam({
			answers: [{ questionId: "q1", choice: 1, reasoning: "既有思路" }],
		});
		let failSaveOnce = true;

		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") {
				assert.equal(cmd.courseId, "c1");
				return Response.json({ exam });
			}
			if (cmd.action === "exam-save") {
				if (failSaveOnce) {
					failSaveOnce = false;
					return Response.json({ error: "保存失败，请重试" }, { status: 503 });
				}
				const saved = {
					questionId: cmd.questionId,
					choice: cmd.choice,
					...(cmd.reasoning ? { reasoning: cmd.reasoning } : {}),
				};
				exam = { ...exam, answers: [...exam.answers.filter((a) => a.questionId !== cmd.questionId), saved] };
				return Response.json({ exam });
			}
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /已答 1\/2/);
		// 恢复进度优先落在未答的第 2 题。
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /链式法则/);

		// 回到已保存的第 1 题：显示服务端保存的选择与思路，已锁定。
		await click('[data-testid="queue-item-0"]');
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"既有思路",
		);
		assert.equal(document.querySelector('[data-testid="practice-submit-btn"]'), null);

		// 第 2 题保存失败：保留选择与思路草稿且不锁定；再次提交原地重试成功。
		await click('[data-testid="queue-item-1"]');
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "我的推导草稿");
		await click('[data-testid="practice-submit-btn"]');
		assert.match(
			document.querySelector('[data-testid="practice-action-error"]')?.textContent ?? "",
			/保存失败/,
		);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"false",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.getAttribute("aria-checked"),
			"true",
			"保存失败后保留已选选项",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"我的推导草稿",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.disabled,
			false,
		);

		await click('[data-testid="practice-submit-btn"]');
		assert.equal(commands.filter((cmd) => cmd.action === "exam-save").length, 2);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.disabled, true);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.disabled,
			true,
		);
		assert.equal(document.querySelector('[data-testid="practice-action-error"]'), null);
		assert.ok(!document.body.textContent!.includes("回答正确"), "按题保存后不显示正误");

		// 切换到今日复习再回到模拟考试：服务端进度恢复，仍看到自己的选择。
		await click('[data-testid="mode-review-btn"]');
		assert.ok(document.querySelector('[data-testid="review-practice-card"]'));
		assert.equal(document.querySelector('[data-testid="exam-scope-banner"]'), null);
		await click('[data-testid="mode-exam-btn"]');
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /已答 2\/2/);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(document.querySelector('[data-testid="practice-submit-btn"]'), null);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-start").length, 2);
		assert.ok(
			!commands.some((cmd) => cmd.action === "hint" || cmd.action === "solution" || cmd.action === "answer"),
		);
	});

	it("交卷后错题复做进入真实复习练习，且重新开考使用新试卷编号", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		let exam: LearningExam = makeExam({ questionIds: ["q1"] });

		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam });
			if (cmd.action === "exam-save") {
				exam = {
					...exam,
					answers: [{ questionId: cmd.questionId, choice: cmd.choice, ...(cmd.reasoning ? { reasoning: cmd.reasoning } : {}) }],
				};
				return Response.json({ exam });
			}
			if (cmd.action === "exam-submit") {
				exam = {
					...exam,
					submittedAt: 1700000950000,
					attempts: [
						{
							id: "att-wrong-q1",
							at: 1700000950000,
							questionId: "q1",
							topicId: "t1",
							choice: 1,
							answer: 0,
							correct: false,
							assistance: "none",
							kind: "review",
							explanation: "可导必连续。",
							error: "混淆概念",
						},
					],
				};
				return Response.json({ exam });
			}
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="exam-finish-btn"]');
		assert.ok(document.querySelector('[data-testid="exam-report-panel"]'));
		assert.ok(document.querySelector('[data-testid="exam-redo-wrong-btn"]'));

		// 错题复做离开考试模式，走常规真实 start/answer 练习。
		await click('[data-testid="exam-redo-wrong-btn"]');
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.equal(document.querySelector('[data-testid="exam-scope-banner"]'), null);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		const lastStart = commands.filter((cmd) => cmd.action === "start").at(-1);
		assert.ok(lastStart && lastStart.action === "start");
		assert.equal(lastStart.questionId, "q1");
	});

	it("提交失败时保留选项与思路草稿不锁定；答题后点击生成变式先 generate 再 start", async () => {
		const trace: string[] = [];
		const variantQuestion: PracticeQuestion = {
			id: "q1-var",
			topicId: "t1",
			prompt: "变式题：若函数在 x0 处连续，它在该点一定可导吗？",
			options: ["不一定，如 |x| 在 0 点", "一定可导"],
			source: "generated",
			hasHint: false,
		};
		let failAnswer = true;
		let hasVariant = false;

		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				trace.push("GET");
				return Response.json(makeRichSnapshot(hasVariant ? [variantQuestion] : []));
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			trace.push(cmd.action);
			if (cmd.action === "start") return Response.json({ sessionId: `s-${cmd.questionId}` });
			if (cmd.action === "answer") {
				if (failAnswer) {
					failAnswer = false;
					return Response.json({ error: "保存失败，请重试" }, { status: 503 });
				}
				return Response.json({
					attempt: {
						id: "att-ok",
						at: 1700001234000,
						questionId: "q1",
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: true,
						assistance: "none",
						kind: "review",
						reasoning: cmd.reasoning,
						explanation: "可导必连续。",
					},
				});
			}
			if (cmd.action === "generate") {
				assert.equal(cmd.topicId, "t1");
				assert.equal(cmd.variantOf, "q1");
				hasVariant = true;
				return Response.json({ questionId: variantQuestion.id });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ question: "q1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "保留我的推导草稿");
		await click('[data-testid="practice-submit-btn"]');

		assert.equal(document.querySelector('[data-testid="review-completion-track"]')?.getAttribute("aria-valuenow"), "0", "失败的提交不能推进完成数");
		// 失败后报错、未锁定、草稿保留
		assert.match(document.querySelector('[data-testid="practice-action-error"]')?.textContent ?? "", /保存失败/);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"保留我的推导草稿",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.disabled,
			false,
		);

		// 重试提交成功后点击生成变式
		await click('[data-testid="practice-submit-btn"]');
		assert.ok(document.querySelector('[data-testid="practice-feedback"]'));
		assert.equal(document.querySelector('[data-testid="review-completion-track"]')?.getAttribute("aria-valuenow"), "1");
		await click('[data-testid="practice-variant-btn"]');
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /变式题：若函数/);
		const genIdx = trace.lastIndexOf("generate");
		const startIdx = trace.lastIndexOf("start");
		assert.ok(genIdx >= 0 && startIdx > genIdx, `期望先 generate 再 start，实际: ${trace.join(" -> ")}`);
	});

	it("交卷响应未带 attempts 时通过 exam-get 读取已交报告，不伪造判题记录", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		let exam: LearningExam = makeExam({ questionIds: ["q1"] });
		const attempt: GradedAttempt = {
			id: "att-from-exam-get",
			at: 1700000970000,
			questionId: "q1",
			topicId: "t1",
			choice: 0,
			answer: 0,
			correct: true,
			assistance: "none",
			kind: "review",
			explanation: "服务端 exam-get 返回的真实解析",
		};
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam });
			if (cmd.action === "exam-save") {
				exam = { ...exam, answers: [{ questionId: cmd.questionId, choice: cmd.choice }] };
				return Response.json({ exam });
			}
			if (cmd.action === "exam-submit") {
				exam = { ...exam, submittedAt: 1700000970000 };
				return Response.json({ exam });
			}
			if (cmd.action === "exam-get") {
				assert.equal(cmd.examId, exam.id);
				assert.equal("openReport" in cmd, false, "交卷后的补读不得重复标记报告查看");
				return Response.json({ exam: { ...exam, attempts: [attempt] } });
			}
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="exam-finish-btn"]');
		assert.deepEqual(
			commands.map((cmd) => cmd.action),
			["exam-start", "exam-save", "exam-submit", "exam-get"],
		);
		const report = document.querySelector('[data-testid="exam-report-panel"]');
		assert.ok(report);
		assert.match(report.textContent ?? "", /服务端 exam-get 返回的真实解析/);
		assert.match(report.textContent ?? "", /共 1 题 · 已答 1 题 · 答对 1 题 · 正确率 100%/);
	});
});


describe("模拟考空白卷更新与冲突恢复", () => {
	const extraCourseQuestion: PracticeQuestion = {
		id: "q4",
		topicId: "t1",
		prompt: "新增题：罗尔中值定理需要哪些条件？",
		options: ["闭区间连续、开区间可导且端点函数值相等", "只需闭区间连续"],
		source: "course",
		hasHint: false,
	};

	it("模拟考新命令携带 expectedQuestionCount，兼容旧调用不附加字段，409 仅按 exam_changed 识别", async () => {
		const bodies: Array<Record<string, unknown>> = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
			return Response.json({ exam: makeExam() });
		};
		await saveLearningExamAnswer({ examId: "e1", questionId: "q1", choice: 0 }, fetchMock);
		await saveLearningExamAnswer(
			{ examId: "e1", questionId: "q1", choice: 0, reasoning: "思路", expectedQuestionCount: 3 },
			fetchMock,
		);
		await submitLearningExam("e1", fetchMock);
		await submitLearningExam("e1", fetchMock, { expectedQuestionCount: 3 });
		await refreshLearningExam("e1", fetchMock);
		await fetchLearningExam("e1", fetchMock);
		await fetchLearningExam("e1", fetchMock, { openReport: true });
		await fetchLearningExam("e1", fetchMock, { openReport: false });
		assert.deepEqual(bodies, [
			{ action: "exam-save", examId: "e1", questionId: "q1", choice: 0 },
			{ action: "exam-save", examId: "e1", questionId: "q1", choice: 0, reasoning: "思路", expectedQuestionCount: 3 },
			{ action: "exam-submit", examId: "e1" },
			{ action: "exam-submit", examId: "e1", expectedQuestionCount: 3 },
			{ action: "exam-refresh", examId: "e1" },
			{ action: "exam-get", examId: "e1" },
			{ action: "exam-get", examId: "e1", openReport: true },
			{ action: "exam-get", examId: "e1" },
		]);
		assert.equal(isExamChangedConflict(new LearningApiError("冲突", 409, "exam_changed")), true);
		assert.equal(isExamChangedConflict(new LearningApiError("冲突", 409)), false);
		assert.equal(isExamChangedConflict(new LearningApiError("冲突", 409, "session_closed")), false);
		assert.equal(isExamChangedConflict(new LearningApiError("冲突", 400, "exam_changed")), false);
	});

	it("空白卷提示更新并只在点击后追加新题，保留已选与思路且不自动交卷", async () => {
		const snapshot = makeRichSnapshot([extraCourseQuestion]);
		const commands: TestLearningCommand[] = [];
		let exam: LearningExam = makeExam({ id: "exam-refresh-1", questionIds: ["q1", "q2"] });
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") {
				assert.equal(cmd.courseId, "c1");
				return Response.json({ exam });
			}
			if (cmd.action === "exam-refresh") {
				assert.deepEqual(Object.keys(cmd).sort(), ["action", "examId"]);
				assert.equal(cmd.examId, exam.id);
				exam = { ...exam, questionIds: ["q1", "q2", "q4"] };
				return Response.json({ exam });
			}
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		const notice = document.querySelector('[data-testid="exam-refresh-notice"]');
		assert.ok(notice, "空白卷且题库多题时应提示更新");
		assert.match(notice.textContent ?? "", /题库新增\s*1\s*道题/);
		assert.match(notice.textContent ?? "", /不会自动交卷/);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 2);

		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "更新前写下的思路");
		assert.equal(commands.some((cmd) => cmd.action === "exam-refresh"), false, "未点击前不得自动更新");
		await click('[data-testid="exam-refresh-btn"]');

		assert.equal(commands.filter((cmd) => cmd.action === "exam-refresh").length, 1);
		assert.equal(
			commands.some((cmd) => cmd.action === "exam-submit" || cmd.action === "exam-save"),
			false,
			"更新空白卷不得自动保存或交卷",
		);
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /已答 0\/3/);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 3);
		assert.equal(document.querySelector('[data-testid="exam-refresh-notice"]'), null);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q1",
			"更新后仍停留在原题",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"更新前写下的思路",
		);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"false",
		);
		await click('[data-testid="queue-item-2"]');
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /新增题/);
	});

	it("空白卷更新失败保留草稿并可原地重试", async () => {
		const snapshot = makeRichSnapshot([extraCourseQuestion]);
		const commands: TestLearningCommand[] = [];
		let failOnce = true;
		let exam: LearningExam = makeExam({ id: "exam-refresh-retry", questionIds: ["q1", "q2"] });
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam });
			if (cmd.action === "exam-refresh") {
				if (failOnce) {
					failOnce = false;
					return Response.json({ error: "网络暂时不可用，请重试" }, { status: 503 });
				}
				exam = { ...exam, questionIds: ["q1", "q2", "q4"] };
				return Response.json({ exam });
			}
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "离线时也要保留的草稿");
		await click('[data-testid="exam-refresh-btn"]');
		assert.match(document.querySelector('[data-testid="exam-refresh-error"]')?.textContent ?? "", /网络暂时不可用/);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="exam-refresh-btn"]')?.disabled,
			false,
			"失败后应可原地重试",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"离线时也要保留的草稿",
		);

		await click('[data-testid="exam-refresh-btn"]');
		assert.equal(commands.filter((cmd) => cmd.action === "exam-refresh").length, 2);
		assert.equal(document.querySelector('[data-testid="exam-refresh-error"]'), null);
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /已答 0\/3/);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"离线时也要保留的草稿",
		);
		assert.equal(
			commands.some((cmd) => cmd.action === "exam-submit" || cmd.action === "exam-save"),
			false,
		);
	});

	it("存在锁定答案或已交卷时不显示空白卷更新按钮", async () => {
		const snapshot = makeRichSnapshot([extraCourseQuestion]);
		const lockedExam = makeExam({
			id: "exam-locked",
			answers: [{ questionId: "q1", choice: 0 }],
		});
		const lockedFetch: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "exam-start") return Response.json({ exam: lockedExam });
			throw new Error(`意外命令：${cmd.action}`);
		};
		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={lockedFetch} />);
		assert.equal(document.querySelector('[data-testid="exam-refresh-notice"]'), null);
		assert.equal(document.querySelector('[data-testid="exam-refresh-btn"]'), null);

		await act(async () => {
			root?.unmount();
		});
		host?.remove();
		host = undefined;
		root = undefined;
		const submittedExam: LearningExam = makeExam({
			id: "exam-submitted",
			questionIds: ["q1", "q2"],
			submittedAt: 1700000999000,
			answers: [{ questionId: "q1", choice: 0 }],
			attempts: [{
				id: "att-submitted",
				at: 1700000999000,
				questionId: "q1",
				topicId: "t1",
				choice: 0,
				answer: 0,
				correct: true,
				assistance: "none",
				kind: "review",
				explanation: "已交卷报告",
			}],
		});
		const submittedFetch: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "exam-get") return Response.json({ exam: submittedExam });
			throw new Error(`意外命令：${cmd.action}`);
		};
		setWindowUrl("/review?mode=exam&course=c1&exam=exam-submitted");
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", exam: "exam-submitted" })}
				fetchImpl={submittedFetch}
			/>,
		);
		assert.ok(document.querySelector('[data-testid="exam-report-panel"]'));
		assert.equal(document.querySelector('[data-testid="exam-refresh-notice"]'), null);
		assert.equal(document.querySelector('[data-testid="exam-refresh-btn"]'), null);
	});

	it("409 冲突可手动重取最新试卷与题面，保留可编辑草稿并展示原思路供核对", async () => {
		const snapshotBase = makeRichSnapshot();
		const snapshotLatest = makeRichSnapshot();
		snapshotLatest.questions = snapshotLatest.questions.map((question) =>
			question.id === "q1"
				? { ...question, prompt: "最新题面：可导与连续的关系" }
				: question,
		);
		const commands: TestLearningCommand[] = [];
		let getCount = 0;
		let examGetCount = 0;
		const initialExam = makeExam({ id: "exam-conflict-save", questionIds: ["q1", "q2"] });
		const latestLockedExam = makeExam({
			id: "exam-conflict-save",
			questionIds: ["q1", "q2"],
			answers: [{ questionId: "q1", choice: 0, reasoning: "其他窗口锁定的思路" }],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(getCount === 1 ? snapshotBase : snapshotLatest);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam: initialExam });
			if (cmd.action === "exam-save") {
				assert.equal(cmd.expectedQuestionCount, 2);
				return Response.json({ error: "试卷已在其他窗口更新", code: "exam_changed" }, { status: 409 });
			}
			if (cmd.action === "exam-get") {
				examGetCount += 1;
				assert.equal("openReport" in cmd, false, "冲突重取不得标记报告查看");
				if (examGetCount === 1) {
					return Response.json({ error: "读取最新试卷失败" }, { status: 503 });
				}
				return Response.json({ exam: latestLockedExam });
			}
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		// 第 2 题留下可编辑草稿，第 1 题保存时遇到跨窗口 409。
		await click('[data-testid="queue-item-1"]');
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "第二题可编辑草稿");
		await click('[data-testid="queue-item-0"]');
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "我原来的思路");
		await click('[data-testid="practice-submit-btn"]');

		assert.equal(commands.filter((cmd) => cmd.action === "exam-save").length, 1);
		assert.ok(document.querySelector('[data-testid="exam-conflict-notice"]'));
		assert.match(document.querySelector('[data-testid="exam-conflict-notice"]')?.textContent ?? "", /已保留你当前未提交的选择与思路/);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.disabled,
			true,
			"冲突未解决前不能继续保存",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"我原来的思路",
		);
		assert.equal(commands.some((cmd) => cmd.action === "exam-submit"), false);

		// 第一次重取失败保留冲突提示和草稿，可再次手动重试。
		await click('[data-testid="exam-conflict-reload-btn"]');
		assert.match(document.querySelector('[data-testid="exam-conflict-error"]')?.textContent ?? "", /读取最新试卷失败/);
		assert.ok(document.querySelector('[data-testid="exam-conflict-notice"]'));
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"我原来的思路",
		);

		await click('[data-testid="exam-conflict-reload-btn"]');
		assert.equal(document.querySelector('[data-testid="exam-conflict-notice"]'), null);
		assert.ok(getCount >= 2, "重取时应同时拉取最新题库题面");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /最新题面：可导与连续的关系/);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q1",
		);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"其他窗口锁定的思路",
		);
		const preserved = document.querySelector('[data-testid="exam-preserved-draft"]');
		assert.ok(preserved, "应展示本窗口原思路供核对");
		assert.match(preserved.textContent ?? "", /B · 导函数一定连续/);
		assert.match(preserved.textContent ?? "", /我原来的思路/);
		await click('[data-testid="exam-preserved-draft-dismiss-btn"]');
		assert.equal(document.querySelector('[data-testid="exam-preserved-draft"]'), null);

		// 未锁定的第 2 题草稿仍可继续编辑并保存。
		await click('[data-testid="queue-item-1"]');
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"false",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"第二题可编辑草稿",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.disabled,
			false,
		);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-save").length, 1, "重取不得代替学生提交");
	});

	it("交卷 409 后保留未提交草稿，重取到已交卷结果时展示成绩单与本窗口原思路", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		let exam: LearningExam = makeExam({ id: "exam-conflict-submit", questionIds: ["q1", "q2"] });
		let submitCount = 0;
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam });
			if (cmd.action === "exam-save") {
				assert.equal(cmd.expectedQuestionCount, 2);
				exam = {
					...exam,
					answers: [{ questionId: cmd.questionId, choice: cmd.choice }],
				};
				return Response.json({ exam });
			}
			if (cmd.action === "exam-submit") {
				submitCount += 1;
				assert.equal(cmd.expectedQuestionCount, 2);
				return Response.json({ error: "试卷已在其他窗口交卷", code: "exam_changed" }, { status: 409 });
			}
			if (cmd.action === "exam-get") {
				assert.equal("openReport" in cmd, false, "交卷 409 冲突重取不得标记报告查看");
				return Response.json({
					exam: {
						...exam,
						submittedAt: 1700000990000,
						attempts: [{
							id: "att-submit-conflict-q1",
							at: 1700000990000,
							questionId: "q1",
							topicId: "t1",
							choice: 0,
							answer: 0,
							correct: true,
							assistance: "none",
							kind: "review",
							explanation: "其他窗口交卷后的真实解析",
						}],
					},
				});
			}
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="queue-item-1"]');
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "第二题尚未保存的原思路");
		await click('[data-testid="exam-finish-btn"]');
		assert.ok(document.querySelector('[data-testid="exam-confirm-panel"]'));
		await click('[data-testid="exam-finish-confirm-btn"]');

		assert.equal(submitCount, 1);
		assert.ok(document.querySelector('[data-testid="exam-conflict-notice"]'));
		assert.equal(document.querySelector('[data-testid="exam-confirm-panel"]'), null);
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"第二题尚未保存的原思路",
		);

		await click('[data-testid="exam-conflict-reload-btn"]');
		const report = document.querySelector('[data-testid="exam-report-panel"]');
		assert.ok(report);
		assert.match(report.textContent ?? "", /其他窗口交卷后的真实解析/);
		assert.equal(submitCount, 1, "重取不得代替学生重新交卷");
		assert.equal(commands.filter((cmd) => cmd.action === "exam-get").length, 1);
		const preserved = document.querySelector('[data-testid="exam-preserved-drafts"]');
		assert.ok(preserved, "交卷后仍应让本窗口看到未提交原思路");
		assert.match(preserved.textContent ?? "", /第 2 题/);
		assert.match(preserved.textContent ?? "", /B · f'\(g\(x\)\)g'\(x\)/);
		assert.match(preserved.textContent ?? "", /第二题尚未保存的原思路/);
		await click('[data-testid="exam-preserved-draft-dismiss-q2"]');
		assert.equal(document.querySelector('[data-testid="exam-preserved-drafts"]'), null);
	});

	it("更新空白卷遇到 409 exam_changed 时转入冲突恢复并保留草稿", async () => {
		const snapshot = makeRichSnapshot([extraCourseQuestion]);
		const commands: TestLearningCommand[] = [];
		const initialExam = makeExam({ id: "exam-refresh-conflict", questionIds: ["q1", "q2"] });
		const lockedExam = makeExam({
			id: "exam-refresh-conflict",
			questionIds: ["q1", "q2"],
			answers: [{ questionId: "q1", choice: 0 }],
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam: initialExam });
			if (cmd.action === "exam-refresh") {
				return Response.json({ error: "试卷已变化", code: "exam_changed" }, { status: 409 });
			}
			if (cmd.action === "exam-get") {
				assert.equal("openReport" in cmd, false, "刷新冲突重取不得标记报告查看");
				return Response.json({ exam: lockedExam });
			}
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "更新前留下的思路");
		await click('[data-testid="exam-refresh-btn"]');
		assert.ok(document.querySelector('[data-testid="exam-conflict-notice"]'));
		assert.equal(document.querySelector('[data-testid="exam-refresh-notice"]'), null);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"更新前留下的思路",
		);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-refresh").length, 1);
		assert.equal(commands.some((cmd) => cmd.action === "exam-submit" || cmd.action === "exam-save"), false);

		await click('[data-testid="exam-conflict-reload-btn"]');
		const preserved = document.querySelector('[data-testid="exam-preserved-draft"]');
		assert.ok(preserved);
		assert.match(preserved.textContent ?? "", /更新前留下的思路/);
	});

	it("快照滞后时切回窗口复用既有刷新回调展示更新提示，不建立轮询", async () => {
		const staleSnapshot = makeRichSnapshot();
		const freshSnapshot = makeRichSnapshot([extraCourseQuestion]);
		const commands: TestLearningCommand[] = [];
		let getCount = 0;
		const exam = makeExam({ id: "exam-lag", questionIds: ["q1", "q2"] });
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(getCount === 1 ? staleSnapshot : freshSnapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam });
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		assert.equal(getCount, 1, "初始加载后不额外轮询快照");
		assert.equal(document.querySelector('[data-testid="exam-refresh-notice"]'), null);
		assert.equal(commands.some((cmd) => cmd.action === "exam-refresh"), false);

		await act(async () => {
			dom.window.dispatchEvent(new dom.window.Event("focus"));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(getCount, 2, "切回窗口时复用既有快照刷新回调");
		assert.ok(document.querySelector('[data-testid="exam-refresh-notice"]'));
		assert.ok(document.querySelector('[data-testid="exam-refresh-btn"]'));
	});

});

describe("ReviewWorkspace 冻结本轮与迟到请求", () => {
	it("答对后 fresh plan 换题并丢掉原题，仍保留反馈与小结且不允许重复提交", async () => {
		const base = makeRichSnapshot();
		const changed: LearningSnapshot = {
			...base,
			questions: base.questions.filter((question) => question.id !== "q1"),
			plan: [
				{
					topicId: "t2",
					title: "链式法则",
					kind: "review",
					reason: "新计划替换",
					minutes: 5,
					questionId: "q2",
				},
			],
			stats: { ...base.stats, due: 0, masteredToday: 2 },
		};
		let getCount = 0;
		let answerCount = 0;
		let releaseRefresh: ((response: Response) => void) | undefined;
		let markRefreshStarted: (() => void) | undefined;
		const refreshStarted = new Promise<void>((resolve) => {
			markRefreshStarted = resolve;
		});
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				if (getCount === 1) return Response.json(base);
				if (getCount === 2) {
					markRefreshStarted?.();
					return await new Promise<Response>((resolve) => {
						releaseRefresh = resolve;
					});
				}
				return Response.json(changed);
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				answerCount += 1;
				const qId = cmd.sessionId.replace("sess-", "");
				const attempt: GradedAttempt = {
					id: `att-${answerCount}`,
					at: 1700000500000 + answerCount,
					questionId: qId,
					topicId: qId === "q1" ? "t1" : "t2",
					choice: cmd.choice,
					answer: 0,
					correct: cmd.choice === 0,
					assistance: "none",
					kind: qId === "q2" ? "review" : "practice",
					explanation: "解析内容",
				};
				return Response.json({ attempt });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(answerCount, 1);
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /回答正确/);
		await refreshStarted;

		// fresh snapshot 换题、丢掉 q1；当前反馈与队列必须保持冻结
		await act(async () => {
			releaseRefresh?.(Response.json(changed));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(
			document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "",
			/函数 f\(x\) 在某点可导/,
			"后台快照不能替换当前题目",
		);
		assert.match(
			document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "",
			/回答正确/,
			"后台快照换题后反馈必须保留",
		);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 2, "本轮队列长度不随后台快照变化");
		assert.equal(document.querySelector('[data-testid="practice-submit-btn"]'), null, "已锁定题目不得再次提交");
		assert.equal(answerCount, 1, "刷新快照不得触发重复提交");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);

		// 继续答完本轮，小结仍包含 2 题且正确率 100%
		await click('[data-testid="practice-continue-btn"]');
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /链式法则/);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(answerCount, 2);
		await click('[data-testid="practice-continue-btn"]');
		const summary = document.querySelector('[data-testid="review-round-summary"]');
		assert.ok(summary, "本轮完成小结必须存在");
		assert.match(summary.textContent ?? "", /共提交\s*2\s*题/);
		assert.match(summary.textContent ?? "", /正确率\s*100%/);
	});

	it("答对后 fresh snapshot 变空仍保留反馈与小结，显式刷新才进入空态", async () => {
		const base = makeRichSnapshot();
		let getCount = 0;
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(getCount === 1 ? base : makeEmptySnapshot());
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				const attempt: GradedAttempt = {
					id: "att-empty-refresh",
					at: 1700000600000,
					questionId: cmd.sessionId.replace("sess-", ""),
					topicId: "t1",
					choice: cmd.choice,
					answer: 0,
					correct: true,
					assistance: "none",
					kind: "review",
					explanation: "可导必连续。",
				};
				return Response.json({ attempt });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t1" }} fetchImpl={fetchMock} />);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 1);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(getCount, 2, "作答后应后台刷新快照");
		assert.equal(document.querySelector('[data-testid="review-empty-state"]'), null, "fresh 为空也不能清掉当前反馈");
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /回答正确/);
		assert.ok(document.querySelector('[data-testid="practice-prompt"]'));

		await click('[data-testid="practice-continue-btn"]');
		const summary = document.querySelector('[data-testid="review-round-summary"]');
		assert.ok(summary, "fresh 为空仍要保留本轮小结");
		assert.match(summary.textContent ?? "", /共提交\s*1\s*题/);

		const refreshButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
			button.textContent?.includes("刷新最新安排"),
		);
		assert.ok(refreshButton, "小结应保留刷新最新安排入口");
		await act(async () => {
			refreshButton.click();
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.ok(document.querySelector('[data-testid="review-empty-state"]'), "显式下一轮刷新到空快照后进入空态");
	});

	it("迟到的作答快照与生成题结果不会覆盖切换后的模式或焦点", async () => {
		const base = makeRichSnapshot();
		let getCount = 0;
		let releaseAnswerRefresh: ((response: Response) => void) | undefined;
		let releaseGenerate: ((response: Response) => void) | undefined;
		let examStartCount = 0;
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				if (getCount === 2) {
					return await new Promise<Response>((resolve) => {
						releaseAnswerRefresh = resolve;
					});
				}
				return Response.json(base);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "exam-start") {
				examStartCount += 1;
				return Response.json({
					exam: makeExam({ id: `exam-late-${examStartCount}`, questionIds: ["q1", "q2"] }),
				});
			}
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "generate") {
				return await new Promise<Response>((resolve) => {
					releaseGenerate = resolve;
				});
			}
			if (cmd.action === "answer") {
				const attempt: GradedAttempt = {
					id: "att-late",
					at: 1700000700000,
					questionId: cmd.sessionId.replace("sess-", ""),
					topicId: "t1",
					choice: cmd.choice,
					answer: 0,
					correct: true,
					assistance: "none",
					kind: "practice",
					explanation: "解析",
				};
				return Response.json({ attempt });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t4" }} fetchImpl={fetchMock} />);
		await click('[data-testid="review-generate-btn"]');
		// 生成请求尚未返回就切换到模拟考试，迟到结果不得把界面拉回生成题。
		await click('[data-testid="mode-exam-btn"]');
		assert.ok(document.querySelector('[data-testid="review-practice-card"]'));
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		await act(async () => {
			releaseGenerate?.(Response.json({ questionId: "q-late-generated" }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(
			document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "",
			/函数 f\(x\)/,
			"迟到的生成题结果不得改变当前考试题",
		);
		assert.equal(document.querySelector('[data-testid="exam-locked-notice"]'), null);

		// 回到复习模式，作答后挂起后台快照，再切到考试并让旧快照迟到。
		await click('[data-testid="mode-review-btn"]');
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /回答正确/);
		await click('[data-testid="mode-exam-btn"]');
		const emptyLate: LearningSnapshot = makeEmptySnapshot();
		await act(async () => {
			releaseAnswerRefresh?.(Response.json(emptyLate));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(
			document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "",
			/函数 f\(x\)/,
			"迟到快照不得清空新开的考试队列",
		);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 2);
		assert.equal(document.querySelector('[data-testid="practice-feedback"]'), null);
	});

	it("课程切换的迟到响应不覆盖最新课程队列", async () => {
		const base = makeRichSnapshot();
		const withC2Plan: LearningSnapshot = {
			...base,
			plan: [
				...base.plan,
				{
					topicId: "t3",
					title: "线性无关",
					kind: "review",
					reason: "c2 新任务",
					minutes: 5,
					questionId: "q3",
				},
			],
		};
		const lateC2: LearningSnapshot = {
			...makeEmptySnapshot(),
			courses: [base.courses[1]!],
			topics: [base.topics[2]!],
			questions: [base.questions[2]!],
			plan: [
				{
					topicId: "t3",
					title: "线性无关",
					kind: "check",
					reason: "迟到响应",
					minutes: 5,
					questionId: "q3",
				},
			],
		};
		let getCount = 0;
		let releaseC2: ((response: Response) => void) | undefined;
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				const url = String(input);
				if (getCount === 1) return Response.json(withC2Plan);
				if (url.includes("courseId=c2")) {
					return await new Promise<Response>((resolve) => {
						releaseC2 = resolve;
					});
				}
				return Response.json(withC2Plan);
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};

		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		// 切课请求在途时不提前改写课程筛选、队列或地址栏，避免旧课内容被显示成新课。
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.equal(
			document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value,
			"",
			"c2 请求未返回前下拉框仍应保持当前已生效课程",
		);
		assert.equal(currentHref, "http://localhost:3000/review", "c2 请求未返回前不得提前改写地址栏");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);

		// 后一次选择 c1 成功返回后立即应用 c1 的队列、下拉框与地址栏。
		await setSelectValue('[data-testid="review-course-select"]', "c1");
		assert.equal(
			document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value,
			"c1",
		);
		assert.equal(currentHref, "http://localhost:3000/review?course=c1");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);

		await act(async () => {
			releaseC2?.(Response.json(lateC2));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(
			document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value,
			"c1",
			"旧课程迟到响应不得重置后一次课程选择",
		);
		assert.equal(
			currentHref,
			"http://localhost:3000/review?course=c1",
			"旧课程迟到响应不得覆盖后一次选择对应的地址栏",
		);
		assert.match(
			document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "",
			/函数 f\(x\)/,
			"旧课程迟到响应不得把队列切回另一门课",
		);
	});

	it("题目只有一道时看过答案后即使判题记录未标辅助，也不显示独立完成", async () => {
		const base = makeRichSnapshot();
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(base);
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "solution") {
				return Response.json({ solution: { answer: 0, explanation: "可导必连续。" } });
			}
			if (cmd.action === "answer") {
				const attempt: GradedAttempt = {
					id: "att-one-question",
					at: 1700000800000,
					questionId: cmd.sessionId.replace("sess-", ""),
					topicId: "t1",
					choice: cmd.choice,
					answer: 0,
					correct: true,
					// 模拟服务端漏标辅助；前端仍须按本地已看答案反馈，不能宣称独立通过
					assistance: "none",
					kind: "practice",
					explanation: "可导必连续。",
				};
				return Response.json({ attempt });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t1" }} fetchImpl={fetchMock} />);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 1);
		await click('[data-testid="practice-solution-btn"]');
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		const feedback = document.querySelector('[data-testid="practice-feedback"]');
		assert.ok(feedback);
		assert.match(feedback.textContent ?? "", /看过解法后答对/);
		assert.match(feedback.textContent ?? "", /查看过解法（不计为独立通过）/);
		assert.ok(!feedback.textContent!.includes("独立完成"), "看过答案不得显示独立完成");
	});

	it("24 小时内重做答对只标为重做且不计独立，不写成查看解法或使用提示", async () => {
		const base = makeRichSnapshot();
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(base);
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				const attempt: GradedAttempt = {
					id: "att-repeat",
					at: 1700000850000,
					questionId: cmd.sessionId.replace("sess-", ""),
					topicId: "t1",
					choice: cmd.choice,
					answer: 0,
					correct: true,
					assistance: "repeat",
					kind: "practice",
					explanation: "重做后答对。",
				};
				return Response.json({ attempt });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ topic: "t1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		const feedback = document.querySelector('[data-testid="practice-feedback"]');
		assert.ok(feedback);
		assert.match(feedback.textContent ?? "", /重做后答对/);
		assert.match(feedback.textContent ?? "", /24 小时内重做/);
		assert.match(feedback.textContent ?? "", /不计为独立通过/);
		assert.doesNotMatch(feedback.textContent ?? "", /查看过解法|看过解法|使用提示|使用过提示|独立完成/);
	});
});

describe("模拟考试迟到响应不串卷", () => {
	it("切换考试课程时迟到的 exam-start 不覆盖最新试卷", async () => {
		const base = makeRichSnapshot();
		let releaseC1: ((response: Response) => void) | undefined;
		const starts: string[] = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(base);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "exam-start") {
				starts.push(cmd.courseId);
				if (cmd.courseId === "c1") {
					return await new Promise<Response>((resolve) => {
						releaseC1 = resolve;
					});
				}
				return Response.json({
					exam: makeExam({ id: "exam-c2", courseId: "c2", questionIds: ["q3"] }),
				});
			}
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		assert.ok(releaseC1, "应已发起 c1 exam-start");
		assert.ok(document.querySelector('[data-testid="exam-start-loading"]'));

		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.deepEqual(starts, ["c1", "c2"]);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 1);
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /线性代数/);

		await act(async () => {
			releaseC1?.(Response.json({
				exam: makeExam({ id: "exam-c1", courseId: "c1", questionIds: ["q1", "q2"] }),
			}));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);
		assert.equal(document.querySelectorAll('[data-testid^="queue-item-"]').length, 1);
		assert.ok(!document.body.textContent!.includes("函数 f(x)"), "旧课程试卷不得迟到覆盖当前试卷");
	});

	it("迟到的 exam-save 不锁定新试卷或覆盖新课程进度", async () => {
		const base = makeRichSnapshot();
		let releaseSave: ((response: Response) => void) | undefined;
		const exam1 = makeExam({ id: "exam-save-1", courseId: "c1", questionIds: ["q1", "q2"] });
		const exam2 = makeExam({ id: "exam-save-2", courseId: "c2", questionIds: ["q3"] });
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(base);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "exam-start") {
				return Response.json({ exam: cmd.courseId === "c1" ? exam1 : exam2 });
			}
			if (cmd.action === "exam-save") {
				assert.equal(cmd.examId, "exam-save-1");
				return await new Promise<Response>((resolve) => {
					releaseSave = resolve;
				});
			}
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.ok(releaseSave, "保存请求应在途");

		// 保存未返回时切换到另一门课程，拿到新试卷。
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /已答 0\/1/);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"false",
		);
		assert.equal(document.querySelector<HTMLButtonElement>('[data-testid="exam-finish-btn"]')?.disabled, true);

		await act(async () => {
			releaseSave?.(Response.json({
				exam: { ...exam1, answers: [{ questionId: "q1", choice: 0 }] },
			}));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /已答 0\/1/);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"false",
			"旧试卷保存响应不得锁定新试卷",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.getAttribute("aria-checked"),
			"false",
		);
	});

	it("迟到的 exam-submit 响应不覆盖新试卷或切回成绩单", async () => {
		const base = makeRichSnapshot();
		let releaseSubmit: ((response: Response) => void) | undefined;
		let startCount = 0;
		const exam1 = makeExam({ id: "exam-submit-1", courseId: "c1", questionIds: ["q1"] });
		const exam2 = makeExam({ id: "exam-submit-2", courseId: "c1", questionIds: ["q2"] });
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(base);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "exam-start") {
				startCount += 1;
				return Response.json({ exam: startCount === 1 ? exam1 : exam2 });
			}
			if (cmd.action === "exam-save") {
				return Response.json({
					exam: { ...exam1, answers: [{ questionId: cmd.questionId, choice: cmd.choice }] },
				});
			}
			if (cmd.action === "exam-submit") {
				return await new Promise<Response>((resolve) => {
					releaseSubmit = resolve;
				});
			}
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			throw new Error(`意外命令：${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="exam-finish-btn"]');
		assert.ok(releaseSubmit, "已答全应直接发起交卷");

		await click('[data-testid="mode-review-btn"]');
		assert.ok(document.querySelector('[data-testid="practice-prompt"]'));
		assert.equal(document.querySelector('[data-testid="exam-scope-banner"]'), null);
		await click('[data-testid="mode-exam-btn"]');
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /链式法则/);

		await act(async () => {
			releaseSubmit?.(Response.json({
				exam: {
					...exam1,
					submittedAt: 1700000960000,
					attempts: [
						{
							id: "att-late-submit",
							at: 1700000960000,
							questionId: "q1",
							topicId: "t1",
							choice: 0,
							answer: 0,
							correct: true,
							assistance: "none",
							kind: "review",
							explanation: "迟到交卷的保密解析",
						},
					],
				},
			}));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(
			document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "",
			/链式法则/,
			"迟到交卷不得覆盖新试卷",
		);
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.ok(!document.body.textContent!.includes("迟到交卷的保密解析"));
	});
});

describe("模拟考试报告恢复与历次成绩", () => {
	it("URL 指向已交卷报告时仅用 exam-get 恢复，刷新分享链接保持报告且不请求历史", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const historyRequests: string[] = [];
		const submittedExam = makeExam({
			id: "exam-shared",
			courseId: "c1",
			questionIds: ["q1"],
			submittedAt: 1700001000000,
			attempts: [{
				id: "att-shared",
				at: 1700001000000,
				questionId: "q1",
				topicId: "t1",
				choice: 0,
				answer: 0,
				correct: true,
				assistance: "none",
				kind: "review",
				explanation: "共享报告解析",
			}],
		});
		setWindowUrl("/review?mode=exam&course=c1&exam=exam-shared");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/learning/exams")) {
					historyRequests.push(url);
					return Response.json({ exams: [], nextOffset: null });
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") {
				assert.equal(cmd.examId, "exam-shared");
				return Response.json({ exam: submittedExam });
			}
			throw new Error(`不应调用 ${cmd.action}`);
		};

		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", exam: "exam-shared" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-get"]);
		assert.equal(historyRequests.length, 0, "未点击历次成绩不得请求历史列表");
		assert.equal((commands[0] as { action: string; openReport?: boolean }).openReport, true, "深链确实展示报告须带 openReport");
		const redoNote = document.querySelector('[data-testid="exam-report-redo-note"]');
		assert.match(
			redoNote?.textContent ?? "",
			/24 小时内.*本卷已答题.*不算独立作答/,
		);
		assert.match(redoNote?.textContent ?? "", /错题复做或重新开考不受影响/);
		assert.doesNotMatch(redoNote?.textContent ?? "", /不计入独立|仍可/);
		assert.ok(redoNote?.className.includes("text-[var(--text-muted)]"), "说明文案使用既有语义辅助色");
		const report = document.querySelector('[data-testid="exam-report-panel"]');
		assert.ok(report);
		assert.match(report.textContent ?? "", /共享报告解析/);
		assert.match(report.textContent ?? "", /共 1 题 · 已答 1 题 · 答对 1 题 · 正确率 100%/);
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c1&exam=exam-shared");
	});

	it("交卷成功后地址保留本卷，刷新恢复同一报告且不重复交卷", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		let exam = makeExam({ id: "exam-new", courseId: "c1", questionIds: ["q1"] });
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/learning/exams")) {
					return Response.json({ exams: [], nextOffset: null });
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam });
			if (cmd.action === "exam-save") {
				exam = {
					...exam,
					answers: [{ questionId: cmd.questionId, choice: cmd.choice, ...(cmd.reasoning ? { reasoning: cmd.reasoning } : {}) }],
				};
				return Response.json({ exam });
			}
			if (cmd.action === "exam-submit") {
				exam = {
					...exam,
					submittedAt: 1700001100000,
					attempts: [{
						id: "att-new",
						at: 1700001100000,
						questionId: "q1",
						topicId: "t1",
						choice: 0,
						answer: 0,
						correct: true,
						assistance: "none",
						kind: "review",
						explanation: "刷新后仍可读的报告解析",
					}],
				};
				return Response.json({ exam });
			}
			if (cmd.action === "exam-get") {
				assert.equal(cmd.examId, "exam-new");
				assert.ok(exam.submittedAt, "刷新恢复只读取已交卷报告");
				return Response.json({ exam });
			}
			throw new Error(`意外命令 ${cmd.action}`);
		};

		setWindowUrl("/review?mode=exam&course=c1");
		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="exam-finish-btn"]');
		assert.ok(document.querySelector('[data-testid="exam-report-panel"]'));
		assert.equal(replacedUrls.at(-1), "/review?mode=exam&course=c1&exam=exam-new");
		const submittedUrl = currentHref;

		await act(async () => {
			root?.unmount();
		});
		host?.remove();
		host = undefined;
		root = undefined;
		commands.length = 0;
		setWindowUrl(submittedUrl);
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", exam: "exam-new" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-get"]);
		assert.match(
			document.querySelector('[data-testid="exam-report-panel"]')?.textContent ?? "",
			/刷新后仍可读的报告解析/,
		);
	});

	it("历次成绩仅在点击展开后请求，支持翻页并用 exam-get 打开历史报告", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const historyRequests: string[] = [];
		const activeExam = makeExam({ id: "exam-active", courseId: "c1", questionIds: ["q2"] });
		const hist1 = {
			id: "hist-1",
			courseId: "c1",
			startedAt: 1700001000000,
			submittedAt: 1700001005000,
			total: 2,
			answered: 2,
			correct: 1,
		};
		const hist2 = {
			id: "hist-2",
			courseId: "c1",
			startedAt: 1700000900000,
			submittedAt: 1700000905000,
			total: 1,
			answered: 1,
			correct: 1,
		};
		const reportExam = makeExam({
			id: "hist-1",
			courseId: "c1",
			questionIds: ["q1"],
			submittedAt: 1700001005000,
			attempts: [{
				id: "att-hist-1",
				at: 1700001005000,
				questionId: "q1",
				topicId: "t1",
				choice: 1,
				answer: 0,
				correct: false,
				assistance: "none",
				kind: "review",
				explanation: "历史报告解析一",
			}],
		});
		setWindowUrl("/review?mode=exam&course=c1");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/learning/exams")) {
					historyRequests.push(url);
					const offset = new URL(url, "http://localhost:3000").searchParams.get("offset");
					return Response.json(
						offset === "0"
							? { exams: [hist1], nextOffset: 10 }
							: { exams: [hist2], nextOffset: null },
					);
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam: activeExam });
			if (cmd.action === "exam-get") {
				assert.equal(cmd.examId, "hist-1");
				return Response.json({ exam: reportExam });
			}
			throw new Error(`意外命令 ${cmd.action}`);
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		assert.equal(historyRequests.length, 0, "进入考试不得自动请求历次成绩");
		assert.equal(document.querySelector('[data-testid="exam-history-panel"]'), null);
		const toggle = document.querySelector<HTMLButtonElement>('[data-testid="exam-history-toggle"]');
		assert.ok(toggle);
		assert.equal(toggle.getAttribute("aria-expanded"), "false");
		await click('[data-testid="exam-history-toggle"]');
		assert.equal(historyRequests.length, 1);
		assert.equal(historyRequests[0], "/api/huoran/learning/exams?courseId=c1&offset=0&limit=10");
		assert.equal(toggle.getAttribute("aria-expanded"), "true");
		assert.ok(document.querySelector('[data-testid="exam-history-item-hist-1"]'));
		assert.ok(document.querySelector('[data-testid="exam-history-more-btn"]'));

		await click('[data-testid="exam-history-more-btn"]');
		assert.equal(historyRequests[1], "/api/huoran/learning/exams?courseId=c1&offset=10&limit=10");
		assert.ok(document.querySelector('[data-testid="exam-history-item-hist-2"]'));
		assert.equal(document.querySelector('[data-testid="exam-history-more-btn"]'), null);

		await click('[data-testid="exam-history-item-hist-1"]');
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-start", "exam-get"]);
		assert.equal("openReport" in commands[0]!, false, "开考不得带 openReport");
		assert.equal((commands[1] as { action: string; openReport?: boolean }).openReport, true, "主动打开历次报告须带 openReport");
		assert.match(
			document.querySelector('[data-testid="exam-report-panel"]')?.textContent ?? "",
			/历史报告解析一/,
		);
		assert.equal(replacedUrls.at(-1), "/review?mode=exam&course=c1&exam=hist-1");
		assert.equal(
			document.querySelector('[data-testid="exam-history-item-hist-1"]')?.getAttribute("aria-current"),
			"true",
		);
	});

	it("深链指向未交卷试卷时即使响应误带 attempts 也只恢复作答，不泄露答案解析", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const leaky = {
			...makeExam({ id: "exam-open", courseId: "c1", questionIds: ["q1"] }),
			attempts: [{
				id: "att-leak", at: 1700001000000, questionId: "q1", topicId: "t1", choice: 0, answer: 0,
				correct: true, assistance: "none" as const, kind: "review" as const, explanation: "不应泄露的解析",
			}],
		};
		setWindowUrl("/review?mode=exam&course=c1&exam=exam-open");
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") return Response.json({ exam: leaky });
			throw new Error(`意外命令 ${cmd.action}`);
		};
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", exam: "exam-open" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.equal(document.querySelector('[data-testid="exam-report-redo-note"]'), null);
		assert.doesNotMatch(document.body.textContent ?? "", /不应泄露的解析/);
	});

	it("开考返回已交卷试卷但缺成绩单时补读 exam-get，不带 openReport 也不重复交卷", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const submitted = makeExam({
			id: "exam-start-submitted",
			courseId: "c1",
			questionIds: ["q1"],
			submittedAt: 1700001005000,
			attempts: [{
				id: "att-start-submitted",
				at: 1700001005000,
				questionId: "q1",
				topicId: "t1",
				choice: 0,
				answer: 0,
				correct: true,
				assistance: "none",
				kind: "review",
				explanation: "开考补读的已交卷解析",
			}],
		});
		const { attempts: _attempts, ...examWithoutAttempts } = submitted;
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam: examWithoutAttempts });
			if (cmd.action === "exam-get") {
				assert.equal("openReport" in cmd, false, "开考补读不得标记报告查看");
				return Response.json({ exam: submitted });
			}
			throw new Error(`意外命令 ${cmd.action}`);
		};
		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-start", "exam-get"]);
		assert.match(
			document.querySelector('[data-testid="exam-report-panel"]')?.textContent ?? "",
			/开考补读的已交卷解析/,
		);
		assert.equal(commands.some((cmd) => cmd.action === "exam-submit"), false);
	});

	it("历次成绩空列表给出空态且折叠重开不重复请求", async () => {
		const snapshot = makeRichSnapshot();
		const historyRequests: string[] = [];
		const activeExam = makeExam({ id: "exam-active", courseId: "c1", questionIds: ["q1"] });
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/learning/exams")) {
					historyRequests.push(url);
					return Response.json({ exams: [], nextOffset: null });
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "exam-start") return Response.json({ exam: activeExam });
			throw new Error(`意外命令 ${cmd.action}`);
		};
		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="exam-history-toggle"]');
		assert.equal(historyRequests.length, 1);
		assert.match(
			document.querySelector('[data-testid="exam-history-empty"]')?.textContent ?? "",
			/还没有已交卷/,
		);
		assert.ok(document.querySelector('[data-testid="review-practice-card"]'), "空历史不影响当前考试");
		await click('[data-testid="exam-history-toggle"]');
		assert.equal(document.querySelector('[data-testid="exam-history-panel"]'), null);
		await click('[data-testid="exam-history-toggle"]');
		assert.equal(historyRequests.length, 1, "已加载成功的历史不因折叠重开重复请求");
		assert.ok(document.querySelector('[data-testid="exam-history-item-hist-1"]') === null);
	});

	it("历次成绩失败可重试且不阻塞作答，重试成功后恢复列表", async () => {
		const snapshot = makeRichSnapshot();
		const historyRequests: string[] = [];
		const commands: TestLearningCommand[] = [];
		let activeExam = makeExam({ id: "exam-active", courseId: "c1", questionIds: ["q1"] });
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/learning/exams")) {
					historyRequests.push(url);
					if (historyRequests.length === 1) {
						return Response.json({ error: "历次成绩暂时不可用" }, { status: 503 });
					}
					return Response.json({
						exams: [{
							id: "hist-retry",
							courseId: "c1",
							startedAt: 1700001000000,
							submittedAt: 1700001005000,
							total: 1,
							answered: 1,
							correct: 1,
						}],
						nextOffset: null,
					});
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") return Response.json({ exam: activeExam });
			if (cmd.action === "exam-save") {
				activeExam = {
					...activeExam,
					answers: [{ questionId: cmd.questionId, choice: cmd.choice }],
				};
				return Response.json({ exam: activeExam });
			}
			throw new Error(`意外命令 ${cmd.action}`);
		};
		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="exam-history-toggle"]');
		assert.match(
			document.querySelector('[data-testid="exam-history-error"]')?.textContent ?? "",
			/历次成绩暂时不可用/,
		);
		assert.ok(document.querySelector('[data-testid="review-practice-card"]'), "历史失败不得阻塞当前考试");

		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
			"历史错误展示期间仍可正常作答保存",
		);
		assert.ok(document.querySelector('[data-testid="exam-history-error"]'));

		await click('[data-testid="exam-history-retry-btn"]');
		assert.equal(historyRequests.length, 2);
		assert.equal(document.querySelector('[data-testid="exam-history-error"]'), null);
		assert.ok(document.querySelector('[data-testid="exam-history-item-hist-retry"]'));
		assert.equal(commands.filter((cmd) => cmd.action === "exam-start").length, 1);
		assert.equal(commands.filter((cmd) => cmd.action === "exam-save").length, 1);
	});

	it("跨课历史链接明确报错且不自动开考，显式返回本课考试才恢复未交进度", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const c2Report = makeExam({
			id: "exam-c2",
			courseId: "c2",
			questionIds: ["q3"],
			submittedAt: 1700001010000,
			attempts: [{
				id: "att-c2",
				at: 1700001010000,
				questionId: "q3",
				topicId: "t3",
				choice: 0,
				answer: 0,
				correct: true,
				assistance: "none",
				kind: "review",
				explanation: "跨课报告解析",
			}],
		});
		const activeC1 = makeExam({
			id: "exam-active",
			courseId: "c1",
			questionIds: ["q1", "q2"],
			answers: [{ questionId: "q1", choice: 1, reasoning: "旧思路" }],
		});
		setWindowUrl("/review?mode=exam&course=c1&exam=exam-c2");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") return Response.json({ exam: c2Report });
			if (cmd.action === "exam-start") {
				assert.equal(cmd.courseId, "c1");
				return Response.json({ exam: activeC1 });
			}
			throw new Error(`意外命令 ${cmd.action}`);
		};
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", exam: "exam-c2" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-get"]);
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		const error = document.querySelector('[data-testid="exam-load-error"]');
		assert.ok(error);
		assert.match(error.textContent ?? "", /无法打开指定考试/);
		assert.match(error.textContent ?? "", /不属于当前课程/);
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c1&exam=exam-c2");

		await click('[data-testid="exam-retry-btn"]');
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-get", "exam-get"]);
		assert.equal(document.querySelector('[data-testid="review-practice-card"]'), null);

		await click('[data-testid="exam-return-current-btn"]');
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-get", "exam-get", "exam-start"]);
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c1");
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /已答 1\/2/);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /链式法则/);
	});

	it("失效历史链接明确报错，重试仍只读 exam-get 且不误创建考试", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		setWindowUrl("/review?mode=exam&course=c1&exam=exam-missing");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") {
				return Response.json({ error: "找不到这场模拟考试。" }, { status: 404 });
			}
			throw new Error(`不应调用 ${cmd.action}`);
		};
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", exam: "exam-missing" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-get"]);
		assert.match(
			document.querySelector('[data-testid="exam-load-error"]')?.textContent ?? "",
			/找不到这场模拟考试/,
		);
		await click('[data-testid="exam-retry-btn"]');
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-get", "exam-get"]);
		assert.equal(commands.some((cmd) => cmd.action === "exam-start"), false);
	});

	it("查看历史报告后重新开考时恢复同课未交进度并清除 exam 参数", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const oldReport = makeExam({
			id: "exam-old",
			courseId: "c1",
			questionIds: ["q1"],
			submittedAt: 1700001020000,
			attempts: [{
				id: "att-old",
				at: 1700001020000,
				questionId: "q1",
				topicId: "t1",
				choice: 0,
				answer: 0,
				correct: true,
				assistance: "none",
				kind: "review",
				explanation: "旧报告解析",
			}],
		});
		const active = makeExam({
			id: "exam-active",
			courseId: "c1",
			questionIds: ["q1", "q2"],
			answers: [{ questionId: "q1", choice: 1, reasoning: "旧思路" }],
		});
		setWindowUrl("/review?mode=exam&course=c1&exam=exam-old");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") return Response.json({ exam: oldReport });
			if (cmd.action === "exam-start") {
				assert.equal(cmd.courseId, "c1");
				return Response.json({ exam: active });
			}
			throw new Error(`意外命令 ${cmd.action}`);
		};
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", exam: "exam-old" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.match(
			document.querySelector('[data-testid="exam-report-panel"]')?.textContent ?? "",
			/旧报告解析/,
		);
		await click('[data-testid="exam-retake-btn"]');
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-get", "exam-start"]);
		assert.equal(commands.some((cmd) => cmd.action === "exam-submit"), false);
		assert.equal(replacedUrls.at(-1), "/review?mode=exam&course=c1");
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /已答 1\/2/);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /链式法则/);
		await click('[data-testid="queue-item-0"]');
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"旧思路",
		);
	});

	it("URL 指向未交卷考试时通过 exam-get 恢复旧进度并清除地址中的 exam", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const active = makeExam({
			id: "exam-active",
			courseId: "c1",
			questionIds: ["q1", "q2"],
			answers: [{ questionId: "q1", choice: 1, reasoning: "未交卷思路" }],
		});
		setWindowUrl("/review?mode=exam&course=c1&exam=exam-active");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") return Response.json({ exam: active });
			throw new Error(`不应调用 ${cmd.action}`);
		};
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", exam: "exam-active" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.deepEqual(commands.map((cmd) => cmd.action), ["exam-get"]);
		assert.equal(replacedUrls.at(-1), "/review?mode=exam&course=c1");
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /已答 1\/2/);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /链式法则/);
	});

	it("切换课程时关闭旧历史、更新地址并加载目标课程试卷", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const oldReport = makeExam({
			id: "exam-old",
			courseId: "c1",
			questionIds: ["q1"],
			submittedAt: 1700001030000,
			attempts: [{
				id: "att-old",
				at: 1700001030000,
				questionId: "q1",
				topicId: "t1",
				choice: 0,
				answer: 0,
				correct: true,
				assistance: "none",
				kind: "review",
				explanation: "旧课报告解析",
			}],
		});
		const c2Exam = makeExam({ id: "exam-c2", courseId: "c2", questionIds: ["q3"] });
		setWindowUrl("/review?mode=exam&course=c1&exam=exam-old");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/learning/exams")) {
					const courseId = new URL(url, "http://localhost:3000").searchParams.get("courseId");
					return Response.json({
						exams: courseId === "c2"
							? [{
								id: "hist-c2",
								courseId: "c2",
								startedAt: 1700001040000,
								submittedAt: 1700001045000,
								total: 1,
								answered: 1,
								correct: 1,
							}]
							: [],
						nextOffset: null,
					});
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-get") return Response.json({ exam: oldReport });
			if (cmd.action === "exam-start") {
				assert.equal(cmd.courseId, "c2");
				return Response.json({ exam: c2Exam });
			}
			throw new Error(`意外命令 ${cmd.action}`);
		};
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", exam: "exam-old" })}
				fetchImpl={fetchMock}
			/>,
		);
		await click('[data-testid="exam-history-toggle"]');
		assert.ok(document.querySelector('[data-testid="exam-history-empty"]'));
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c2");
		assert.equal(document.querySelector('[data-testid="exam-history-panel"]'), null);
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);
		assert.match(document.querySelector('[data-testid="exam-scope-banner"]')?.textContent ?? "", /线性代数/);
		await click('[data-testid="exam-history-toggle"]');
		assert.ok(document.querySelector('[data-testid="exam-history-item-hist-c2"]'));
		assert.equal(commands.filter((cmd) => cmd.action === "exam-start").length, 1);
		assert.equal(commands.some((cmd) => cmd.action === "exam-submit"), false);
	});

	it("课程切换后迟到的历史详情与列表响应不得覆盖当前课程试卷", async () => {
		const snapshot = makeRichSnapshot();
		const commands: TestLearningCommand[] = [];
		const historyRequests: string[] = [];
		let releaseList: ((response: Response) => void) | undefined;
		let releaseDetail: ((response: Response) => void) | undefined;
		const c1Exam = makeExam({ id: "exam-c1", courseId: "c1", questionIds: ["q1"] });
		const c2Exam = makeExam({ id: "exam-c2", courseId: "c2", questionIds: ["q3"] });
		const lateReport = makeExam({
			id: "hist-late",
			courseId: "c1",
			questionIds: ["q1"],
			submittedAt: 1700001050000,
			attempts: [{
				id: "att-late-history",
				at: 1700001050000,
				questionId: "q1",
				topicId: "t1",
				choice: 0,
				answer: 0,
				correct: true,
				assistance: "none",
				kind: "review",
				explanation: "迟到历史解析",
			}],
		});
		setWindowUrl("/review?mode=exam&course=c1");
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/learning/exams")) {
					historyRequests.push(url);
					const courseId = new URL(url, "http://localhost:3000").searchParams.get("courseId");
					if (courseId === "c1") {
						return await new Promise<Response>((resolve) => {
							releaseList = resolve;
						});
					}
					return Response.json({
						exams: [{
							id: "hist-c2",
							courseId: "c2",
							startedAt: 1700001060000,
							submittedAt: 1700001065000,
							total: 1,
							answered: 1,
							correct: 1,
						}],
						nextOffset: null,
					});
				}
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") {
				return Response.json({ exam: cmd.courseId === "c1" ? c1Exam : c2Exam });
			}
			if (cmd.action === "exam-get") {
				return await new Promise<Response>((resolve) => {
					releaseDetail = resolve;
				});
			}
			throw new Error(`意外命令 ${cmd.action}`);
		};
		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		await click('[data-testid="exam-history-toggle"]');
		assert.ok(releaseList, "c1 历史列表请求应在途");

		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c2");
		await act(async () => {
			releaseList?.(Response.json({
				exams: [{
					id: "hist-late",
					courseId: "c1",
					startedAt: 1700001050000,
					submittedAt: 1700001055000,
					total: 1,
					answered: 1,
					correct: 1,
				}],
				nextOffset: null,
			}));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(document.querySelector('[data-testid="exam-history-panel"]'), null);
		assert.equal(document.querySelector('[data-testid="exam-history-item-hist-late"]'), null);

		await click('[data-testid="exam-history-toggle"]');
		assert.ok(document.querySelector('[data-testid="exam-history-item-hist-c2"]'));
		await click('[data-testid="exam-history-item-hist-c2"]');
		assert.ok(releaseDetail, "c2 历史详情请求应在途");
		await setSelectValue('[data-testid="review-course-select"]', "c1");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		await act(async () => {
			releaseDetail?.(Response.json({ exam: lateReport }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.ok(!document.body.textContent!.includes("迟到历史解析"));
		assert.equal(commands.some((cmd) => cmd.action === "exam-submit"), false);
		assert.ok(historyRequests.some((url) => url.includes("courseId=c2")));
	});
});

describe("复习投影接入与陈旧课程恢复", () => {
	it("复习读取显式带 view=review 且不请求错题历史，错题本完整快照保持原 GET 契约", async () => {
		const requests: Array<{ method: string; url: URL }> = [];
		const reviewSnapshot = makeReviewSnapshot({ courseId: "c1" });
		const fetchMock: typeof fetch = async (input, init) => {
			requests.push({
				method: init?.method ?? "GET",
				url: new URL(String(input), "http://localhost"),
			});
			return Response.json(reviewSnapshot);
		};
		const reviewResult = await fetchReviewLearningSnapshot({
			timeZone: "Asia/Shanghai",
			minutes: 25,
			courseId: "c1",
			fetchImpl: fetchMock,
		});
		assert.deepEqual(reviewResult, reviewSnapshot);
		assert.equal("mistakes" in reviewResult, false);
		assert.equal(requests.length, 1);
		assert.equal(requests[0]!.method, "GET");
		assert.equal(requests[0]!.url.pathname, "/api/huoran/learning");
		assert.equal(requests[0]!.url.searchParams.get("view"), "review");
		assert.equal(requests[0]!.url.searchParams.get("minutes"), "25");
		assert.equal(requests[0]!.url.searchParams.get("courseId"), "c1");

		const fullSnapshot = makeRichSnapshot();
		const fullFetch: typeof fetch = async (input, init) => {
			requests.push({
				method: init?.method ?? "GET",
				url: new URL(String(input), "http://localhost"),
			});
			return Response.json(fullSnapshot);
		};
		const fullResult = await fetchLearningSnapshot({
			timeZone: "Asia/Shanghai",
			minutes: 10,
			courseId: "c2",
			fetchImpl: fullFetch,
		});
		assert.deepEqual(fullResult, fullSnapshot);
		assert.equal(requests[1]!.url.searchParams.get("view"), null, "错题本不得误走 review 投影");
		assert.equal(requests[1]!.url.searchParams.get("courseId"), "c2");
	});

	it("首屏加载失败后可凭重试重新读取 view=review 投影", async () => {
		const snapshot = makeReviewSnapshot();
		const getUrls: string[] = [];
		let failOnce = true;
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				getUrls.push(String(input));
				if (failOnce) {
					failOnce = false;
					return Response.json({ error: "复习投影暂时不可用" }, { status: 503 });
				}
				return Response.json(snapshot);
			}
			return Response.json({});
		};
		await mount(<ReviewWorkspace fetchImpl={fetchMock} />);
		const error = document.querySelector('[data-testid="review-load-error"]');
		assert.ok(error);
		assert.match(error.textContent ?? "", /复习投影暂时不可用/);
		const retry = error.querySelector<HTMLButtonElement>("button");
		assert.ok(retry);
		await act(async () => {
			retry.click();
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(getUrls.length, 2);
		assert.ok(
			getUrls.every((url) => new URL(url, "http://localhost").searchParams.get("view") === "review"),
			"重试仍必须走 view=review",
		);
		assert.equal(document.querySelector('[data-testid="review-load-error"]'), null);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
	});

	it("直接带 course 参数打开仍按 courseOptions 跨课切换，筛选器始终列出全部有效课程", async () => {
		const plan = [
			...makeRichSnapshot().plan,
			{
				topicId: "t3",
				title: "线性无关",
				kind: "review" as const,
				reason: "c2 到期复习",
				minutes: 4,
				questionId: "q3",
			},
		];
		const longTitle = "线性代数与解析几何综合提升（含超长课程名称用于验证筛选器不会撑破容器）";
		const courseOptions = [
			{ id: "c1", title: "微积分基础" },
			{ id: "c2", title: longTitle },
		];
		const getUrls: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const url = String(input);
				getUrls.push(url);
				const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
				return Response.json(
					makeReviewSnapshot({
						...(courseId ? { courseId } : {}),
						plan,
						courseOptions,
					}),
				);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ course: "c1" }} fetchImpl={fetchMock} />);
		const firstUrl = new URL(getUrls[0]!, "http://localhost");
		assert.equal(firstUrl.searchParams.get("view"), "review");
		assert.equal(firstUrl.searchParams.get("courseId"), "c1");
		const select = document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')!;
		assert.deepEqual([...select.options].map((option) => option.value), ["", "c1", "c2"]);
		assert.equal([...select.options].find((option) => option.value === "c2")?.textContent, longTitle);
		assert.match(select.className, /\bmin-w-0\b/);
		assert.match(select.className, /\bmax-w-full\b/);
		assert.match(select.className, /\btruncate\b/);
		assert.equal(select.value, "c1");

		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.ok(
			getUrls.some((url) => {
				const parsed = new URL(url, "http://localhost");
				return parsed.searchParams.get("view") === "review"
					&& parsed.searchParams.get("courseId") === "c2";
			}),
			"切课仍走 view=review 并携带目标课程",
		);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);
		const switchedSelect = document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')!;
		assert.deepEqual(
			[...switchedSelect.options].map((option) => option.value),
			["", "c1", "c2"],
			"切课后仍保留全部在学课程，不因快照只返回当前课而丢掉其他课程",
		);
		assert.equal(switchedSelect.value, "c2");
	});

	it("归档或不存在课程的陈旧链接可恢复到在学课程，不落入无课程空态", async () => {
		const longTitle = "超长在学课程名称用于验证陈旧链接恢复时容器不被撑破";
		const { mistakes: _emptyMistakes, ...emptyBase } = makeEmptySnapshot();
		const courseOptions = [
			{ id: "c1", title: "微积分基础" },
			{ id: "c2", title: longTitle },
		];
		const staleSnapshot: ReviewLearningSnapshot = { ...emptyBase, courseOptions };
		const getUrls: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const url = String(input);
				getUrls.push(url);
				const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
				if (courseId === "archived-c") return Response.json(staleSnapshot);
				if (!courseId) return Response.json(makeReviewSnapshot({ courseOptions }));
				return Response.json(makeReviewSnapshot({ courseId, courseOptions }));
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialQuery={{ course: "archived-c" }} fetchImpl={fetchMock} />);
		const firstUrl = new URL(getUrls[0]!, "http://localhost");
		assert.equal(firstUrl.searchParams.get("view"), "review");
		assert.equal(firstUrl.searchParams.get("courseId"), "archived-c");
		assert.equal(
			document.querySelector('[data-testid="review-empty-state"]'),
			null,
			"仍有在学课程时不得显示无课程空态",
		);
		const alert = document.querySelector('[data-testid="review-stale-course"]');
		assert.ok(alert);
		assert.match(alert.textContent ?? "", /已归档或不存在/);
		const select = document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')!;
		assert.deepEqual(
			[...select.options].map((option) => option.value),
			["archived-c", "", "c1", "c2"],
		);
		assert.equal([...select.options].find((option) => option.value === "c2")?.textContent, longTitle);
		assert.match(select.className, /\bmax-w-full\b/);

		await click('[data-testid="review-stale-all-btn"]');
		const allUrl = new URL(getUrls.at(-1)!, "http://localhost");
		assert.equal(allUrl.searchParams.get("view"), "review");
		assert.equal(allUrl.searchParams.get("courseId"), null);
		assert.equal(document.querySelector('[data-testid="review-stale-course"]'), null);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);

		await setSelectValue('[data-testid="review-course-select"]', "c2");
		const c2Url = new URL(getUrls.at(-1)!, "http://localhost");
		assert.equal(c2Url.searchParams.get("view"), "review");
		assert.equal(c2Url.searchParams.get("courseId"), "c2");
		const activeSelect = document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')!;
		assert.deepEqual([...activeSelect.options].map((option) => option.value), ["", "c1", "c2"]);
		assert.equal(activeSelect.value, "c2");
	});

	it("陈旧课程的考试链接不暗中改开其他课程，选择在学课程后才发起 exam-start", async () => {
		const { mistakes: _emptyMistakes, ...emptyBase } = makeEmptySnapshot();
		const staleSnapshot: ReviewLearningSnapshot = {
			...emptyBase,
			courseOptions: [
				{ id: "c1", title: "微积分基础" },
				{ id: "c2", title: "线性代数" },
			],
		};
		const getUrls: string[] = [];
		const commands: TestLearningCommand[] = [];
		const examC1 = makeExam({ id: "exam-stale-c1", courseId: "c1", questionIds: ["q1"] });
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const url = String(input);
				getUrls.push(url);
				const courseId = new URL(url, "http://localhost").searchParams.get("courseId");
				if (courseId === "archived-c") return Response.json(staleSnapshot);
				if (!courseId) return Response.json(makeReviewSnapshot());
				return Response.json(makeReviewSnapshot({ courseId }));
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			commands.push(cmd);
			if (cmd.action === "exam-start") {
				assert.equal(cmd.courseId, "c1");
				return Response.json({ exam: examC1 });
			}
			if (cmd.action === "exam-save") return Response.json({ exam: examC1 });
			throw new Error(`意外命令：${cmd.action}`);
		};
		setWindowUrl("/review?mode=exam&course=archived-c");
		await mount(
			<ReviewWorkspace
				initialQuery={{ mode: "exam", course: "archived-c" }}
				fetchImpl={fetchMock}
			/>,
		);
		const firstUrl = new URL(getUrls[0]!, "http://localhost");
		assert.equal(firstUrl.searchParams.get("view"), "review");
		assert.equal(firstUrl.searchParams.get("courseId"), "archived-c");
		assert.equal(
			commands.some((cmd) => cmd.action === "exam-start"),
			false,
			"陈旧课程链接不得自动开考另一门课",
		);
		const error = document.querySelector('[data-testid="exam-load-error"]');
		assert.ok(error);
		assert.match(error.textContent ?? "", /已归档或不存在/);
		const select = document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')!;
		assert.deepEqual([...select.options].map((option) => option.value), ["archived-c", "c1", "c2"]);
		assert.notEqual(
			[...select.options].find((option) => option.value === "archived-c")?.getAttribute("disabled"),
			null,
		);

		await setSelectValue('[data-testid="review-course-select"]', "c1");
		const starts = commands.filter((cmd) => cmd.action === "exam-start");
		assert.equal(starts.length, 1);
		assert.equal(starts[0]?.action === "exam-start" && starts[0].courseId, "c1");
		assert.equal(commands.some((cmd) => cmd.action === "exam-start" && cmd.courseId === "c2"), false);
		assert.ok(
			getUrls.some((url) => {
				const parsed = new URL(url, "http://localhost");
				return parsed.searchParams.get("view") === "review"
					&& parsed.searchParams.get("courseId") === "c1";
			}),
		);
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c1");
		assert.equal(document.querySelector('[data-testid="exam-load-error"]'), null);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
	});

	it("兼容旧版全量 initialSnapshot 与新投影 initialSnapshot，首屏不额外请求", async () => {
		let getCount = 0;
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				getCount += 1;
				return Response.json(makeRichSnapshot());
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};
		await mount(
			<ReviewWorkspace initialSnapshot={makeRichSnapshot()} fetchImpl={fetchMock} />,
		);
		assert.equal(getCount, 0, "initialSnapshot 存在时不发起首屏 GET");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		const legacySelect = document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')!;
		assert.deepEqual([...legacySelect.options].map((option) => option.value), ["", "c1", "c2"]);

		await act(async () => {
			root?.unmount();
		});
		host?.remove();
		host = undefined;
		root = undefined;

		await mount(
			<ReviewWorkspace
				initialQuery={{ course: "c1" }}
				initialSnapshot={makeReviewSnapshot({ courseId: "c1" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.equal(getCount, 0);
		const reviewSelect = document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')!;
		assert.deepEqual([...reviewSelect.options].map((option) => option.value), ["", "c1", "c2"]);
		assert.equal(reviewSelect.value, "c1");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
	});

	it("紧凑页头收敛 h1、模式、错题本、非预设 15 分钟分段条与长课名截断，且各状态与考试页不重复控件", async () => {
		const longCourseTitle = "高等数学与微积分基础强化训练营（2026秋季期末冲刺全覆盖版）";
		const snapshot: ReviewLearningSnapshot = {
			...makeReviewSnapshot(),
			courses: [
				{ id: "c1", title: longCourseTitle, goal: "期末复习", minutes: 15, createdAt: 1700000000000 },
				{ id: "c2", title: "线性代数", goal: "概念梳理", minutes: 10, createdAt: 1700000100000 },
			],
			courseOptions: [
				{ id: "c1", title: longCourseTitle },
				{ id: "c2", title: "线性代数" },
			],
			minutes: 15,
		};
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "exam-start") {
				return Response.json({ exam: makeExam({ courseId: cmd.courseId }) });
			}
			return Response.json({});
		};

		await mount(
			<ReviewWorkspace
				initialQuery={{ minutes: 15, course: "c1" }}
				initialSnapshot={snapshot}
				fetchImpl={fetchMock}
			/>,
		);

		// 保留单一 h1「今日复习」与「查看错题本」，去掉整段功能介绍和重复「今日复习」模式文案。
		const headings = document.querySelectorAll("h1");
		assert.equal(headings.length, 1);
		assert.equal(headings[0]?.textContent?.trim(), "今日复习");
		const mistakesLinks = [...document.querySelectorAll<HTMLAnchorElement>('a[href="/mistakes"]')];
		assert.ok(
			mistakesLinks.some((link) => link.textContent?.trim() === "查看错题本"),
			"页头应保留「查看错题本」入口",
		);
		assert.doesNotMatch(document.body.textContent ?? "", /按到期安排逐题练习/);

		const modeReview = document.querySelector<HTMLButtonElement>('[data-testid="mode-review-btn"]')!;
		const modeExam = document.querySelector<HTMLButtonElement>('[data-testid="mode-exam-btn"]')!;
		assert.equal(modeReview.textContent?.trim(), "日常复习");
		assert.equal(modeReview.getAttribute("aria-pressed"), "true");
		assert.ok(modeReview.className.includes("min-h-11"), "模式按钮应维持移动端 44px 触控高度");
		assert.equal(modeExam.getAttribute("aria-pressed"), "false");
		assert.ok(modeExam.className.includes("min-h-11"));

		// 非预设 15 分钟保留在紧凑时长组中，完整维持 role/aria/data-testid 与 44px 触控高度。
		const durationGroup = document.querySelector<HTMLElement>('[role="group"][aria-label="今日可用时长"]')!;
		assert.ok(durationGroup);
		const minuteButtons = [...durationGroup.querySelectorAll<HTMLButtonElement>('button[data-testid^="minutes-"]')];
		assert.deepEqual(
			minuteButtons.map((btn) => btn.getAttribute("data-testid")),
			["minutes-5", "minutes-10", "minutes-15", "minutes-20", "minutes-30"],
		);
		const min15 = document.querySelector<HTMLButtonElement>('[data-testid="minutes-15"]')!;
		assert.equal(min15.getAttribute("aria-pressed"), "true");
		assert.equal(min15.getAttribute("aria-label"), "15 分钟");
		assert.ok(min15.className.includes("min-h-11"));
		assert.ok(min15.className.includes("whitespace-nowrap"));

		// 统计条在 DOM 中只渲染一次，不重复制造节点。
		assert.equal(document.querySelectorAll("dl").length, 1);

		// 长课名下拉框带 min-w-0/max-w-full/truncate 约束，避免移动端横向溢出。
		const courseSelect = document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')!;
		assert.ok(courseSelect.className.includes("min-w-0"));
		assert.ok(courseSelect.className.includes("max-w-full"));
		assert.ok(courseSelect.className.includes("truncate"));
		assert.ok(courseSelect.className.includes("min-h-11"));

		// 切入模拟考试后仍保留唯一 h1 与查看错题本，且不再渲染复习时长条或额外课程筛选器。
		await click('[data-testid="mode-exam-btn"]');
		assert.equal(document.querySelectorAll("h1").length, 1);
		assert.equal(document.querySelector('a[href="/mistakes"]')?.textContent?.trim(), "查看错题本");
		assert.equal(document.querySelector('[data-testid="minutes-15"]'), null, "考试页不得残留复习时长条");
		assert.equal(document.querySelectorAll('[data-testid="review-course-select"]').length, 1, "考试页只保留考场自身切课器");
	});

	it("统计说明未解决错题包含已订正待复习，刚独立订正后今日订正与未解决错题分别保留", async () => {
		const base = makeReviewSnapshot();
		const snapshot: ReviewLearningSnapshot = {
			...base,
			stats: { ...base.stats, masteredToday: 0, correctedToday: 1, openErrors: 1 },
		};
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") return Response.json(snapshot);
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};
		await mount(<ReviewWorkspace initialSnapshot={snapshot} fetchImpl={fetchMock} />);

		const openErrors = document.querySelector<HTMLElement>('[data-testid="review-stats-open-errors"]')!;
		assert.ok(openErrors);
		assert.match(openErrors.getAttribute("title") ?? "", /含待订正和已订正待复习/);
		assert.match(openErrors.textContent ?? "", /未解决错题（含待订正和已订正待复习）/);
		const mistakesLink = openErrors.querySelector<HTMLAnchorElement>('a[href="/mistakes"]')!;
		assert.ok(mistakesLink);
		assert.equal(mistakesLink.textContent?.trim(), "1");
		assert.equal(
			mistakesLink.getAttribute("aria-label"),
			"未解决错题 1 道（含待订正和已订正待复习），查看错题本",
		);
		assert.match(mistakesLink.getAttribute("title") ?? "", /未解决错题含待订正和已订正待复习/);
		const statsText = document.querySelector("dl")?.textContent ?? "";
		assert.match(statsText, /今日订正1/);
		assert.match(statsText, /未解决错题（含待订正和已订正待复习）1/);
		assert.doesNotMatch(statsText, /activeErrors|openErrors|口径|指标|快照|未验证证据/);
	});
});

describe("复习地址同步、焦点清除与异步切课边界", () => {
	function parseCurrentHrefQuery() {
		const url = new URL(currentHref);
		const raw: Record<string, string> = {};
		for (const [key, value] of url.searchParams.entries()) raw[key] = value;
		return parseReviewQuery(raw);
	}

	async function remountFromCurrentHref(fetchMock: typeof fetch) {
		await act(async () => {
			root?.unmount();
		});
		host?.remove();
		root = undefined;
		host = undefined;
		await mount(<ReviewWorkspace initialQuery={parseCurrentHrefQuery()} fetchImpl={fetchMock} />);
	}

	it("id 指定课切其它课与全部课程会同步地址、清除旧课参数并保留 minutes，刷新不回跳且不卸载组件", async () => {
		const fullPlan = [
			...makeRichSnapshot().plan,
			{
				topicId: "t3",
				title: "线性无关",
				kind: "review" as const,
				reason: "c2 到期复习",
				minutes: 4,
				questionId: "q3",
			},
		];
		const courseOptions = [
			{ id: "c1", title: "微积分基础" },
			{ id: "c2", title: "线性代数" },
		];
		const getUrls: string[] = [];
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const url = String(input);
				getUrls.push(url);
				const parsed = new URL(url, "http://localhost");
				const cid = parsed.searchParams.get("courseId") ?? undefined;
				const mins = Number(parsed.searchParams.get("minutes") ?? "10");
				const snap = makeReviewSnapshot({
					...(cid ? { courseId: cid } : {}),
					plan: fullPlan,
					courseOptions,
				});
				return Response.json({
					...snap,
					minutes: mins,
					stats: cid === "c2"
						? { ...snap.stats, due: 1, openErrors: 0 }
						: cid === "c1"
							? { ...snap.stats, due: 2, openErrors: 1 }
							: { ...snap.stats, due: 3, openErrors: 1 },
				});
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};

		// 从带完整旧参数的地址进入 c1（含 topic、question、exam、mode、minutes）
		setWindowUrl("/review?course=c1&topic=t1&question=q1&exam=old-exam&mode=review&minutes=25");
		await mount(<ReviewWorkspace initialQuery={parseCurrentHrefQuery()} fetchImpl={fetchMock} />);
		const mountedWrapper = host?.firstElementChild;
		assert.ok(mountedWrapper);
		assert.ok(document.querySelector('[data-testid="clear-focus-btn"]'), "初始带 topic/question 时应显示清焦点按钮");

		// 切到 c2：同步 course=c2、保留 minutes=25、清除上一门课的 topic/question/exam/mode，且组件不卸载
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.equal(host?.firstElementChild, mountedWrapper, "地址同步只替换 history，不得重新挂载组件");
		assert.equal(currentHref, "http://localhost:3000/review?course=c2&minutes=25");
		assert.equal(document.querySelector('[data-testid="clear-focus-btn"]'), null, "切课后应清除旧课焦点");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);

		// 模拟浏览器刷新：按当前地址重进，停留在 c2 与 25 分钟，不得悄悄切回 c1
		await remountFromCurrentHref(fetchMock);
		const afterRefreshC2Url = new URL(getUrls.at(-1)!, "http://localhost");
		assert.equal(afterRefreshC2Url.searchParams.get("courseId"), "c2");
		assert.equal(afterRefreshC2Url.searchParams.get("minutes"), "25");
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "c2");
		assert.equal(document.querySelector('[data-testid="minutes-25"]')?.getAttribute("aria-pressed"), "true");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);

		// 选「全部课程」：移除 course，仍保留 minutes=25
		await setSelectValue('[data-testid="review-course-select"]', "");
		assert.equal(currentHref, "http://localhost:3000/review?minutes=25");
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "");

		// 再次刷新仍停留在全部课程与 25 分钟
		await remountFromCurrentHref(fetchMock);
		const afterRefreshAllUrl = new URL(getUrls.at(-1)!, "http://localhost");
		assert.equal(afterRefreshAllUrl.searchParams.get("courseId"), null);
		assert.equal(afterRefreshAllUrl.searchParams.get("minutes"), "25");
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "");
	});

	it("清空指定题目按钮同步清除地址中的 topic/question/exam/mode 并保留 course 与 minutes，刷新不再回到旧焦点", async () => {
		const snapC1 = makeReviewSnapshot({ courseId: "c1" });
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const mins = Number(new URL(String(input), "http://localhost").searchParams.get("minutes") ?? "10");
				return Response.json({ ...snapC1, minutes: mins });
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			return Response.json({});
		};

		// 聚焦 c1 的第二题 q2，并携带多余的 exam/mode/minutes
		setWindowUrl("/review?course=c1&topic=t2&question=q2&exam=stale-exam&mode=review&minutes=25");
		await mount(<ReviewWorkspace initialQuery={parseCurrentHrefQuery()} fetchImpl={fetchMock} />);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /链式法则/);
		assert.ok(document.querySelector('[data-testid="clear-focus-btn"]'));

		await click('[data-testid="clear-focus-btn"]');
		assert.equal(currentHref, "http://localhost:3000/review?course=c1&minutes=25");
		assert.equal(document.querySelector('[data-testid="clear-focus-btn"]'), null);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);

		// 刷新后不再回到旧的 q2 焦点，仍保持 c1 与 25 分钟
		await remountFromCurrentHref(fetchMock);
		assert.equal(document.querySelector('[data-testid="clear-focus-btn"]'), null);
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "c1");
		assert.equal(document.querySelector('[data-testid="minutes-25"]')?.getAttribute("aria-pressed"), "true");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);

		// 反例：无 course 无 minutes 的独立焦点链接清焦点后回到干净 /review
		setWindowUrl("/review?topic=t2&question=q2");
		await remountFromCurrentHref(fetchMock);
		assert.ok(document.querySelector('[data-testid="clear-focus-btn"]'));
		await click('[data-testid="clear-focus-btn"]');
		assert.equal(currentHref, "http://localhost:3000/review");
	});

	it("退出考试与错题复做保留上次复习时间，同时保持既有考试地址、历史查看语义及组件不卸载", async () => {
		const base = makeRichSnapshot();
		const activeExam = makeExam({ id: "exam-active-min", courseId: "c1", questionIds: ["q1"] });
		const historyReport = makeExam({
			id: "hist-min-1",
			courseId: "c1",
			questionIds: ["q1"],
			submittedAt: 1700001100000,
			attempts: [{
				id: "att-hist-min-1",
				at: 1700001100000,
				questionId: "q1",
				topicId: "t1",
				choice: 1,
				answer: 0,
				correct: false,
				assistance: "none",
				kind: "review",
				explanation: "历史错题解析",
				error: "需要复做",
			}],
		});
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/learning/exams")) {
					return Response.json({
						exams: [{
							id: "hist-min-1",
							courseId: "c1",
							startedAt: 1700001090000,
							submittedAt: 1700001100000,
							total: 1,
							answered: 1,
							correct: 0,
						}],
						nextOffset: null,
					});
				}
				const mins = Number(new URL(url, "http://localhost").searchParams.get("minutes") ?? "10");
				return Response.json({ ...base, minutes: mins });
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "exam-start") return Response.json({ exam: activeExam });
			if (cmd.action === "exam-get") return Response.json({ exam: historyReport });
			if (cmd.action === "exam-save") {
				return Response.json({
					exam: { ...activeExam, answers: [{ questionId: cmd.questionId, choice: cmd.choice }] },
				});
			}
			if (cmd.action === "exam-submit") {
				return Response.json({
					exam: {
						...activeExam,
						answers: [{ questionId: "q1", choice: 1 }],
						submittedAt: 1700001200000,
						attempts: historyReport.attempts,
					},
				});
			}
			return Response.json({});
		};

		setWindowUrl("/review?course=c1");
		await mount(<ReviewWorkspace initialQuery={parseCurrentHrefQuery()} fetchImpl={fetchMock} />);
		await click('[data-testid="minutes-20"]');
		assert.equal(currentHref, "http://localhost:3000/review?course=c1&minutes=20");

		// 进入考试：保持原考试地址语义（不附带 minutes），并验证历史查看地址语义不变
		await click('[data-testid="mode-exam-btn"]');
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c1");
		await click('[data-testid="exam-history-toggle"]');
		await click('[data-testid="exam-history-item-hist-min-1"]');
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c1&exam=hist-min-1");

		// 从历史报告退出考试回到今日复习：恢复上次选择的 20 分钟并清除 mode/exam
		await click('[data-testid="mode-review-btn"]');
		assert.equal(currentHref, "http://localhost:3000/review?course=c1&minutes=20");
		assert.equal(document.querySelector('[data-testid="minutes-20"]')?.getAttribute("aria-pressed"), "true");

		// 再次进入考试、答错交卷后点「错题复做」：同样清除 mode/exam 并保留上次复习时间 20 分钟
		await click('[data-testid="mode-exam-btn"]');
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c1");
		await click('[data-testid="practice-option-1"]');
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="exam-finish-btn"]');
		assert.equal(currentHref, "http://localhost:3000/review?mode=exam&course=c1&exam=exam-active-min");
		await click('[data-testid="exam-redo-wrong-btn"]');
		assert.equal(currentHref, "http://localhost:3000/review?course=c1&minutes=20");
		assert.equal(document.querySelector('[data-testid="minutes-20"]')?.getAttribute("aria-pressed"), "true");
		assert.match(document.querySelector("aside h2")?.textContent ?? "", /重做错题/);
		assert.doesNotMatch(document.querySelector("aside h2")?.textContent ?? "", /错题复做/);
	});

	it("异步切课失败不把旧课题目、上一门课统计或过时反馈显示为新课，不致误提交且可重试恢复", async () => {
		const fullPlan = [
			...makeRichSnapshot().plan,
			{
				topicId: "t3",
				title: "线性无关",
				kind: "review" as const,
				reason: "c2 到期复习",
				minutes: 4,
				questionId: "q3",
			},
		];
		const courseOptions = [
			{ id: "c1", title: "微积分基础" },
			{ id: "c2", title: "线性代数" },
		];
		const snapC1: ReviewLearningSnapshot = {
			...makeReviewSnapshot({ courseId: "c1", plan: fullPlan, courseOptions }),
			minutes: 25,
			stats: {
				masteredToday: 4,
				masteredWeek: 9,
				correctedToday: 2,
				due: 7,
				openErrors: 3,
				delayedCorrect: 2,
				delayedTotal: 3,
			},
		};
		const snapC2: ReviewLearningSnapshot = {
			...makeReviewSnapshot({ courseId: "c2", plan: fullPlan, courseOptions }),
			minutes: 25,
			stats: {
				masteredToday: 0,
				masteredWeek: 1,
				correctedToday: 0,
				due: 1,
				openErrors: 0,
				delayedCorrect: 0,
				delayedTotal: 0,
			},
		};
		let failC2Once = true;
		let failC1Once = true;
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const cid = new URL(String(input), "http://localhost").searchParams.get("courseId");
				if (cid === "c2") {
					if (failC2Once) {
						failC2Once = false;
						return Response.json({ error: "切课服务暂时不可用" }, { status: 503 });
					}
					return Response.json(snapC2);
				}
				if (cid === "c1" && !failC2Once && failC1Once) {
					failC1Once = false;
					return Response.json({ error: "切回微积分失败" }, { status: 503 });
				}
				return Response.json(snapC1);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				return Response.json({
					attempt: {
						id: "att-c1-ok",
						at: 1700001300000,
						questionId: "q1",
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: true,
						assistance: "none",
						kind: "review",
						explanation: "微积分旧课反馈解析",
					},
				});
			}
			return Response.json({});
		};

		setWindowUrl("/review?course=c1&minutes=25");
		await mount(<ReviewWorkspace initialQuery={parseCurrentHrefQuery()} fetchImpl={fetchMock} />);
		// 先在 c1 完成一道题，让页面存在旧课反馈与旧课统计
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /微积分旧课反馈解析/);

		// 切到 c2 失败：下拉框、地址、统计、题目与反馈全部保持在 c1，不挂在 c2 名下
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.equal(
			document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value,
			"c1",
			"切课失败时下拉框不得切到新课",
		);
		assert.equal(
			currentHref,
			"http://localhost:3000/review?course=c1&minutes=25",
			"切课失败时地址不得切到新课",
		);
		assert.match(document.body.textContent ?? "", /切课服务暂时不可用/);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /微积分旧课反馈解析/);
		assert.match(document.querySelector("dl")?.textContent ?? "", /待复习7/);

		// 重试选择 c2 成功：清除错误与旧课反馈，原子切换到 c2 的题目、统计与地址
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "c2");
		assert.equal(currentHref, "http://localhost:3000/review?course=c2&minutes=25");
		assert.doesNotMatch(document.body.textContent ?? "", /切课服务暂时不可用/);
		assert.equal(document.querySelector('[data-testid="practice-feedback"]'), null, "切课成功后不得残留上一门课反馈");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);
		assert.match(document.querySelector("dl")?.textContent ?? "", /待复习1/);

		// 未作答状态下切课失败：同样不把 c2 题目显示成 c1，防止误提交，重试后成功切回 c1
		await setSelectValue('[data-testid="review-course-select"]', "c1");
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "c2");
		assert.equal(currentHref, "http://localhost:3000/review?course=c2&minutes=25");
		assert.match(document.body.textContent ?? "", /切回微积分失败/);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);

		await setSelectValue('[data-testid="review-course-select"]', "c1");
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "c1");
		assert.equal(currentHref, "http://localhost:3000/review?course=c1&minutes=25");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
	});

	it("切课响应晚到不能抹去在途作答，也不能覆盖后一次选择或弹出过期错误", async () => {
		const fullPlan = [
			...makeRichSnapshot().plan,
			{
				topicId: "t3",
				title: "线性无关",
				kind: "review" as const,
				reason: "c2 到期复习",
				minutes: 4,
				questionId: "q3",
			},
		];
		const courseOptions = [
			{ id: "c1", title: "微积分基础" },
			{ id: "c2", title: "线性代数" },
		];
		const snapC1 = makeReviewSnapshot({ courseId: "c1", plan: fullPlan, courseOptions });
		const snapC2 = makeReviewSnapshot({ courseId: "c2", plan: fullPlan, courseOptions });
		const snapAll = makeReviewSnapshot({ plan: fullPlan, courseOptions });

		let releaseLateC2ForAnswer: ((response: Response) => void) | undefined;
		let releaseLateC2Failure: ((response: Response) => void) | undefined;
		let c2RequestCount = 0;

		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const cid = new URL(String(input), "http://localhost").searchParams.get("courseId");
				if (cid === "c2") {
					c2RequestCount += 1;
					if (c2RequestCount === 1) {
						return await new Promise<Response>((resolve) => {
							releaseLateC2ForAnswer = resolve;
						});
					}
					return await new Promise<Response>((resolve) => {
						releaseLateC2Failure = resolve;
					});
				}
				if (cid === "c1") return Response.json(snapC1);
				return Response.json(snapAll);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "answer") {
				return Response.json({
					attempt: {
						id: "att-in-flight-answer",
						at: 1700001400000,
						questionId: "q1",
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: true,
						assistance: "none",
						kind: "review",
						explanation: "切课在途期间已提交的作答解析",
					},
				});
			}
			return Response.json({});
		};

		setWindowUrl("/review?course=c1&minutes=15");
		await mount(<ReviewWorkspace initialQuery={parseCurrentHrefQuery()} fetchImpl={fetchMock} />);

		// 场景 1：切到 c2 在途时，用户在原课 c1 上完成作答；c2 响应晚到绝不能抹去作答或改写地址
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.ok(releaseLateC2ForAnswer, "c2 请求应在途");
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "c1");
		assert.equal(currentHref, "http://localhost:3000/review?course=c1&minutes=15");

		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /切课在途期间已提交的作答解析/);

		await act(async () => {
			releaseLateC2ForAnswer?.(Response.json(snapC2));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "c1");
		assert.equal(currentHref, "http://localhost:3000/review?course=c1&minutes=15");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
			"晚到的切课响应不得解锁或抹去已完成作答",
		);
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /切课在途期间已提交的作答解析/);

		// 场景 2：切到 c2 在途时，用户又改选「全部课程」并成功；晚到的 c2 失败响应不得重置后一次选择或弹出过时报错
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.ok(releaseLateC2Failure, "第二次 c2 请求应在途");
		await setSelectValue('[data-testid="review-course-select"]', "");
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "");
		assert.equal(currentHref, "http://localhost:3000/review?minutes=15");

		await act(async () => {
			releaseLateC2Failure?.(Response.json({ error: "过期 c2 失败提示" }, { status: 503 }));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
		assert.equal(document.querySelector<HTMLSelectElement>('[data-testid="review-course-select"]')?.value, "");
		assert.equal(currentHref, "http://localhost:3000/review?minutes=15");
		assert.doesNotMatch(document.body.textContent ?? "", /过期 c2 失败提示/);
	});
});

describe("知识点专练真实推荐与 focusTopicId 契约", () => {
	async function unmountCurrent() {
		await act(async () => {
			root?.unmount();
		});
		host?.remove();
		root = undefined;
		host = undefined;
	}

	function makeTopicPracticeSnapshot(options: {
		plan?: LearningSnapshot["plan"];
		focusTask?: StudyTask;
		extraQuestions?: PracticeQuestion[];
		archivedCourseIds?: readonly string[];
	} = {}): ReviewSnapshot {
		const q1b: PracticeQuestion = {
			id: "q1-b",
			topicId: "t1",
			prompt: "第二题（变式）：已知 f(x)=3x^2 在 x=1 处可导，以下哪项必然成立？",
			options: ["在 x=1 处连续", "导函数在 x=1 处连续", "在该点取极值"],
			source: "course",
			hasHint: true,
		};
		const q1c: PracticeQuestion = {
			id: "q1-c",
			topicId: "t1",
			prompt: "第三题（巩固）：绝对值函数 |x| 在 x=0 处的连续与可导关系？",
			options: ["连续但不可导", "可导但不连续", "既不连续也不可导"],
			source: "course",
			hasHint: false,
		};
		const base = makeRichSnapshot([q1b, q1c, ...(options.extraQuestions ?? [])]);
		const archivedSet = new Set(options.archivedCourseIds ?? []);
		const courses = base.courses.map((course) =>
			archivedSet.has(course.id) ? { ...course, archivedAt: 1700000999000 } : course,
		);
		const { mistakes: _mistakes, ...rest } = base;
		return {
			...rest,
			courses,
			courseOptions: courses
				.filter((course) => course.archivedAt === undefined)
				.map(({ id, title }) => ({ id, title })),
			plan: options.plan ?? rest.plan,
			...(options.focusTask !== undefined ? { focusTask: options.focusTask } : {}),
		};
	}

	it("focusTopicId 仅在显式知识点专练透传给 view=review，完整快照保持原 GET 契约", async () => {
		assert.equal(resolveReviewFocusTopicId({ mode: "review", topicId: " t1 " }), "t1");
		assert.equal(
			resolveReviewFocusTopicId({ mode: "review", topicId: "t1", questionId: "q1" }),
			undefined,
			"指定原题 ?question= 不得带 focusTopicId",
		);
		assert.equal(
			resolveReviewFocusTopicId({ mode: "exam", topicId: "t1" }),
			undefined,
			"模拟考试模式不得带 focusTopicId",
		);
		assert.equal(resolveReviewFocusTopicId({ mode: "review", topicId: "   " }), undefined);

		const seenUrls: URL[] = [];
		const snapshot = makeReviewSnapshot({ courseId: "c1" });
		const fetchMock: typeof fetch = async (input) => {
			seenUrls.push(new URL(String(input), "http://localhost"));
			return Response.json(snapshot);
		};
		await fetchReviewLearningSnapshot({
			timeZone: "Asia/Shanghai",
			minutes: 10,
			courseId: "c1",
			focusTopicId: "t1",
			fetchImpl: fetchMock,
		});
		assert.equal(seenUrls[0]?.searchParams.get("view"), "review");
		assert.equal(seenUrls[0]?.searchParams.get("courseId"), "c1");
		assert.equal(seenUrls[0]?.searchParams.get("focusTopicId"), "t1");

		await fetchLearningSnapshot({
			timeZone: "Asia/Shanghai",
			minutes: 10,
			courseId: "c1",
			fetchImpl: fetchMock,
		});
		assert.equal(seenUrls[1]?.searchParams.get("view"), null);
		assert.equal(seenUrls[1]?.searchParams.get("focusTopicId"), null);
	});

	it("知识点专练优先采用 plan 推荐题、其次 focusTask，失效推荐静默回退且不影响特殊路由", () => {
		const planTask: StudyTask = {
			topicId: "t1",
			title: "可导与连续",
			kind: "variant",
			reason: "已独立答对原题，改用第二道变式题验证迁移",
			minutes: 5,
			questionId: "q1-b",
		};
		const focusTask: StudyTask = {
			topicId: "t1",
			title: "可导与连续",
			kind: "check",
			reason: "focusTask 推荐第三题",
			minutes: 3,
			questionId: "q1-c",
		};

		// 1. plan 与 focusTask 同时有效时优先 plan，队首采用 plan 真实信息，其余题保持原相对顺序。
		const withBoth = makeTopicPracticeSnapshot({ plan: [planTask], focusTask });
		const planFirst = buildReviewQueue(withBoth, { mode: "review", courseId: "c1", topicId: "t1" });
		assert.deepEqual(planFirst.map((item) => item.question?.id), ["q1-b", "q1", "q1-c"]);
		assert.equal(planFirst[0]?.kind, "variant");
		assert.equal(TASK_KIND_LABEL[planFirst[0]!.kind], "同类题再试");
		assert.equal(planFirst[0]?.reason, "已独立答对原题，改用第二道变式题验证迁移");
		assert.equal(planFirst[0]?.minutes, 5);
		assert.equal(planFirst[1]?.kind, "check");
		assert.equal(planFirst[1]?.minutes, 2);
		assert.equal(planFirst[2]?.kind, "check");

		// 2. 未进入 plan（或 plan 缺少有效题号）时，采用合法 focusTask 置顶。
		const focusOnly = makeTopicPracticeSnapshot({
			plan: [{ topicId: "t1", title: "可导与连续", kind: "review", reason: "无题号任务", minutes: 4 }],
			focusTask,
		});
		const fromFocus = buildReviewQueue(focusOnly, { mode: "review", courseId: "c1", topicId: "t1" });
		assert.deepEqual(fromFocus.map((item) => item.question?.id), ["q1-c", "q1", "q1-b"]);
		assert.equal(fromFocus[0]?.kind, "check");
		assert.equal(fromFocus[0]?.reason, "focusTask 推荐第三题");
		assert.equal(fromFocus[0]?.minutes, 3);

		// 3. 反例：暂停题（含 pausedAt: 0）、不存在题、跨知识点、跨课程、已归档课程及非法字段全部忽略，回退原顺序。
		const pausedTarget: PracticeQuestion = {
			id: "q1-paused",
			topicId: "t1",
			prompt: "已暂停题",
			options: ["A", "B"],
			source: "course",
			hasHint: false,
			pausedAt: 0,
		};
		const invalidCases: Array<{ label: string; snapshot: ReviewSnapshot; courseId?: string }> = [
			{
				label: "暂停题",
				snapshot: makeTopicPracticeSnapshot({
					extraQuestions: [pausedTarget],
					plan: [{ ...planTask, questionId: "q1-paused" }],
				}),
				courseId: "c1",
			},
			{
				label: "不存在题号",
				snapshot: makeTopicPracticeSnapshot({
					plan: [{ ...planTask, questionId: "q-missing" }],
				}),
				courseId: "c1",
			},
			{
				label: "跨知识点题号",
				snapshot: makeTopicPracticeSnapshot({
					plan: [],
					focusTask: { ...focusTask, questionId: "q2" },
				}),
				courseId: "c1",
			},
			{
				label: "focusTask 指向其他知识点",
				snapshot: makeTopicPracticeSnapshot({
					plan: [],
					focusTask: { ...focusTask, topicId: "t2", questionId: "q2" },
				}),
				courseId: "c1",
			},
			{
				label: "跨课程筛选不匹配",
				snapshot: makeTopicPracticeSnapshot({ plan: [planTask] }),
				courseId: "c2",
			},
			{
				label: "已归档课程",
				snapshot: makeTopicPracticeSnapshot({ plan: [planTask], archivedCourseIds: ["c1"] }),
				courseId: "c1",
			},
			{
				label: "非法 kind 与时长",
				snapshot: makeTopicPracticeSnapshot({
					plan: [],
					focusTask: {
						...focusTask,
						kind: "unknown" as StudyTask["kind"],
						minutes: 0,
					},
				}),
				courseId: "c1",
			},
			{
				label: "空 reason",
				snapshot: makeTopicPracticeSnapshot({
					plan: [],
					focusTask: { ...focusTask, reason: "   " },
				}),
				courseId: "c1",
			},
		];
		for (const item of invalidCases) {
			const fallback = buildReviewQueue(item.snapshot, {
				mode: "review",
				courseId: item.courseId,
				topicId: "t1",
			});
			assert.deepEqual(
				fallback.map((entry) => entry.question?.id),
				["q1", "q1-b", "q1-c"],
				`${item.label}不得篡改队首顺序`,
			);
			assert.equal(fallback[0]?.kind, "review", `${item.label}不得采纳失效任务 kind`);
			assert.equal(fallback[0]?.minutes, 2, `${item.label}不得采纳失效任务时长`);
		}

		// 4. 特殊路由不受影响：?question= 保持原题优先；无题知识点保持待生成项；模拟考试保持本课题库顺序。
		const questionRoute = buildReviewQueue(withBoth, {
			mode: "review",
			courseId: "c1",
			topicId: "t1",
			questionId: "q1",
		});
		assert.equal(questionRoute[0]?.question?.id, "q1", "?question= 必须保持指定原题优先");
		const emptyTopicRoute = buildReviewQueue(withBoth, { mode: "review", courseId: "c1", topicId: "t4" });
		assert.equal(emptyTopicRoute.length, 1);
		assert.equal(emptyTopicRoute[0]?.question, undefined);
		const examRoute = buildReviewQueue(withBoth, { mode: "exam", courseId: "c1", topicId: "t1" });
		assert.deepEqual(examRoute.map((entry) => entry.question?.id), ["q1", "q2", "q1-b", "q1-c"]);
	});

	it("Chrome 真实复现闭环：/review?course=c1&topic=t1 从第二题 variant 起练，初始/重试/调时长/刷新一致，清焦点/切课/切模式清除旧焦点", async () => {
		const planVariant: StudyTask = {
			topicId: "t1",
			title: "可导与连续",
			kind: "variant",
			reason: "已独立答对原题，改做第二道变式题验证迁移",
			minutes: 4,
			questionId: "q1-b",
		};
		const focusVariant: StudyTask = {
			topicId: "t1",
			title: "可导与连续",
			kind: "variant",
			reason: "短时预算下由 focusTask 推荐第三题验证迁移",
			minutes: 3,
			questionId: "q1-c",
		};
		const getUrls: URL[] = [];
		const startIds: string[] = [];
		let failFirstLoad = true;

		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const url = new URL(String(input), "http://localhost");
				getUrls.push(url);
				if (failFirstLoad) {
					failFirstLoad = false;
					return Response.json({ error: "首次读取暂时失败" }, { status: 503 });
				}
				const cid = url.searchParams.get("courseId") ?? undefined;
				const mins = Number(url.searchParams.get("minutes") ?? "10");
				const focusId = url.searchParams.get("focusTopicId");
				if (cid === "c2") {
					return Response.json(makeReviewSnapshot({
						courseId: "c2",
						plan: [{ topicId: "t3", title: "线性无关", kind: "review", reason: "c2 复习", minutes: 4, questionId: "q3" }],
					}));
				}
				// 5 分钟预算模拟 t1 未进 plan，仅在携带 focusTopicId=t1 时返回 focusTask。
				const snap = mins === 5
					? makeTopicPracticeSnapshot({
						plan: [{ topicId: "t2", title: "链式法则", kind: "review", reason: "到期巩固", minutes: 4, questionId: "q2" }],
						...(focusId === "t1" ? { focusTask: focusVariant } : {}),
					})
					: makeTopicPracticeSnapshot({
						plan: [planVariant, { topicId: "t2", title: "链式法则", kind: "review", reason: "到期巩固", minutes: 4, questionId: "q2" }],
					});
				return Response.json({ ...snap, minutes: mins });
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") {
				startIds.push(cmd.questionId);
				return Response.json({ sessionId: `sess-${cmd.questionId}` });
			}
			if (cmd.action === "answer") {
				const qId = cmd.sessionId.replace("sess-", "");
				return Response.json({
					attempt: {
						id: `att-${qId}`,
						at: 1700001500000,
						questionId: qId,
						topicId: "t1",
						choice: cmd.choice,
						answer: 0,
						correct: true,
						assistance: "none",
						kind: "variant",
						explanation: "服务端判题解析",
					},
				});
			}
			return Response.json({});
		};

		setWindowUrl("/review?course=c1&topic=t1");
		await mount(
			<ReviewWorkspace initialQuery={parseReviewQuery({ course: "c1", topic: "t1" })} fetchImpl={fetchMock} />,
		);
		assert.equal(getUrls.length, 1);
		assert.equal(getUrls[0]?.searchParams.get("focusTopicId"), "t1", "首屏专练必须携带 focusTopicId");

		// 首屏失败后点重试：保持同一 focusTopicId=t1，并直接从 plan 推荐的第二题 variant 开始。
		await click('[data-testid="review-load-error"] button');
		assert.equal(getUrls.length, 2);
		assert.equal(getUrls[1]?.searchParams.get("focusTopicId"), "t1", "重试必须保留 focusTopicId");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q1-b",
			"必须从服务端 plan 推荐的第二题开始，而非第一道刚做过的题",
		);
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /第二题（变式）/);
		assert.match(document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "", /同类题再试/);
		assert.match(
			document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "",
			/已独立答对原题，改做第二道变式题验证迁移/,
		);
		assert.equal(document.querySelector('[data-testid="practice-feedback"]'), null, "提交前不得提前展示答案或独立通过");
		assert.deepEqual(startIds, ["q1-b"]);
		const queueItems = [...document.querySelectorAll('[data-testid^="queue-item-"]')];
		assert.equal(queueItems.length, 3);
		assert.match(queueItems[0]?.textContent ?? "", /同类题再试.*4 分钟/);

		// 调短时长到 5 分钟：一致携带 focusTopicId=t1，当 t1 未进 plan 时切换采用 focusTask 推荐的第三题。
		await click('[data-testid="minutes-5"]');
		assert.equal(getUrls.at(-1)?.searchParams.get("minutes"), "5");
		assert.equal(getUrls.at(-1)?.searchParams.get("focusTopicId"), "t1", "调整时长必须保留 focusTopicId");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q1-c",
		);
		assert.match(
			document.querySelector('[data-testid="review-practice-card"]')?.textContent ?? "",
			/短时预算下由 focusTask 推荐第三题验证迁移/,
		);

		// 作答当前推荐题并点击继续练习：顺延进入其余可用题（先 q1，保留原相对顺序），且后台静默刷新仍带 focusTopicId=t1。
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(getUrls.at(-1)?.searchParams.get("focusTopicId"), "t1");
		await click('[data-testid="practice-continue-btn"]');
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q1",
			"继续练习应按原相对顺序进入剩余可用题",
		);

		// 点击「回到今日全部安排」取消专练：不发多余请求，且后续调整时长不再携带旧 focusTopicId。
		const countBeforeClear = getUrls.length;
		await click('[data-testid="clear-focus-btn"]');
		assert.equal(getUrls.length, countBeforeClear, "取消专练不得发起多余请求");
		assert.equal(currentHref, "http://localhost:3000/review?course=c1&minutes=5");
		await click('[data-testid="minutes-20"]');
		assert.equal(getUrls.at(-1)?.searchParams.get("minutes"), "20");
		assert.equal(getUrls.at(-1)?.searchParams.get("focusTopicId"), null, "取消专练后不得残留旧 focusTopicId");

		// 重新进入专练后切换课程：切课请求及后续调时长都不带旧 focusTopicId。
		await unmountCurrent();
		getUrls.length = 0;
		setWindowUrl("/review?course=c1&topic=t1");
		await mount(
			<ReviewWorkspace initialQuery={parseReviewQuery({ course: "c1", topic: "t1" })} fetchImpl={fetchMock} />,
		);
		assert.equal(getUrls[0]?.searchParams.get("focusTopicId"), "t1");
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.equal(getUrls.at(-1)?.searchParams.get("courseId"), "c2");
		assert.equal(getUrls.at(-1)?.searchParams.get("focusTopicId"), null, "切课请求不得携带旧课知识点焦点");
		await click('[data-testid="minutes-5"]');
		assert.equal(getUrls.at(-1)?.searchParams.get("focusTopicId"), null, "切课后调时长不得残留旧焦点");

		// 再次进入专练后切到模拟考试再切回日常复习：不发多余快照请求，且后续调时长不再带旧 focusTopicId。
		await unmountCurrent();
		getUrls.length = 0;
		setWindowUrl("/review?course=c1&topic=t1");
		await mount(
			<ReviewWorkspace initialQuery={parseReviewQuery({ course: "c1", topic: "t1" })} fetchImpl={fetchMock} />,
		);
		const countBeforeExam = getUrls.length;
		await click('[data-testid="mode-exam-btn"]');
		assert.equal(getUrls.length, countBeforeExam, "切入模拟考试不得发起多余 review 快照请求");
		await click('[data-testid="mode-review-btn"]');
		assert.equal(getUrls.length, countBeforeExam, "退出模拟考试回到复习不得发起多余快照请求");
		await click('[data-testid="minutes-20"]');
		assert.equal(getUrls.at(-1)?.searchParams.get("focusTopicId"), null, "切模式后不得保留旧焦点");
	});

	it("特殊路由 ?question=、mode=exam 与生成新题不带 focusTopicId，且保持原有队列与试卷顺序", async () => {
		const getUrls: URL[] = [];
		const planVariant: StudyTask = {
			topicId: "t1",
			title: "可导与连续",
			kind: "variant",
			reason: "推荐第二题",
			minutes: 4,
			questionId: "q1-b",
		};
		const generated: PracticeQuestion = {
			id: "q-gen-focus",
			topicId: "t4",
			prompt: "刚生成的变式题",
			options: ["对", "错"],
			source: "generated",
			hasHint: false,
		};
		let includeGenerated = false;
		const fetchMock: typeof fetch = async (input, init) => {
			if (!init?.method || init.method === "GET") {
				const url = new URL(String(input), "http://localhost");
				getUrls.push(url);
				return Response.json(
					makeTopicPracticeSnapshot({
						plan: [planVariant],
						extraQuestions: includeGenerated ? [generated] : [],
					}),
				);
			}
			const cmd = JSON.parse(String(init.body)) as TestLearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `sess-${cmd.questionId}` });
			if (cmd.action === "generate") {
				includeGenerated = true;
				return Response.json({ questionId: generated.id });
			}
			if (cmd.action === "exam-start") {
				return Response.json({
					exam: makeExam({ id: "exam-order", courseId: "c1", questionIds: ["q1-c", "q1"] }),
				});
			}
			return Response.json({});
		};

		// 1. ?question= 指定原题：不带 focusTopicId，且仍停留在指定的 q1。
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ course: "c1", topic: "t1", question: "q1" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.equal(getUrls[0]?.searchParams.get("focusTopicId"), null);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q1",
		);

		// 2. mode=exam 即使带 topic：不带 focusTopicId，保持服务端冻结试卷顺序。
		await unmountCurrent();
		getUrls.length = 0;
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ mode: "exam", course: "c1", topic: "t1" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.equal(getUrls[0]?.searchParams.get("focusTopicId"), null);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q1-c",
			"模拟考试必须严格保持服务端 exam.questionIds 顺序",
		);

		// 3. 无题知识点专练点击生成新题：切到新生成题并清掉 topic 焦点，后续调时长不再带 focusTopicId。
		await unmountCurrent();
		getUrls.length = 0;
		await mount(
			<ReviewWorkspace
				initialQuery={parseReviewQuery({ course: "c1", topic: "t4" })}
				fetchImpl={fetchMock}
			/>,
		);
		assert.equal(getUrls[0]?.searchParams.get("focusTopicId"), "t4");
		assert.ok(document.querySelector('[data-testid="review-no-question-card"]'));
		await click('[data-testid="review-generate-btn"]');
		assert.equal(getUrls.at(-1)?.searchParams.get("focusTopicId"), null, "生成新题后的刷新切向单题，不带旧 focusTopicId");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-question-id"),
			"q-gen-focus",
		);
		await click('[data-testid="minutes-5"]');
		assert.equal(getUrls.at(-1)?.searchParams.get("focusTopicId"), null);
	});
});

describe("ReviewPage server route contract", () => {
	it("私有模式向 HuoranPageShell 传入 active=/review 并透传查询参数；公开模式重定向 /demo", async () => {
		const saved = {
			LH_PUBLIC_DEMO: process.env.LH_PUBLIC_DEMO,
			VERCEL: process.env.VERCEL,
			VERCEL_ENV: process.env.VERCEL_ENV,
		};
		try {
			delete process.env.LH_PUBLIC_DEMO;
			delete process.env.VERCEL;
			delete process.env.VERCEL_ENV;

			const element = await ReviewPage({
				searchParams: Promise.resolve({ mode: "exam", course: "c1", minutes: "5" }),
			});
			assert.equal((element.props as { active?: string }).active, "/review");
			const children = React.Children.toArray((element.props as { children?: React.ReactNode }).children);
			const workspaceEl = children.find(
				(child) => React.isValidElement(child) && "initialQuery" in (child.props as Record<string, unknown>),
			) as React.ReactElement<{ initialQuery?: Record<string, unknown> }> | undefined;
			assert.ok(workspaceEl, "页面应渲染 ReviewWorkspace");
			assert.deepEqual(workspaceEl.props.initialQuery, {
				topic: undefined,
				question: undefined,
				mode: "exam",
				course: "c1",
				minutes: 5,
			});

			process.env.LH_PUBLIC_DEMO = "1";
			let awaited = false;
			const guardedSearch = new Proxy(Promise.resolve({ mode: "exam" }), {
				get(target, prop, receiver) {
					if (prop === "then") awaited = true;
					const member = Reflect.get(target, prop, receiver);
					return typeof member === "function" ? member.bind(target) : member;
				},
			});
			await assert.rejects(
				() => ReviewPage({ searchParams: guardedSearch }),
				(error: unknown) => {
					assert.ok(error instanceof Error);
					assert.equal(error.message, "NEXT_REDIRECT");
					assert.equal((error as Error & { digest?: string }).digest, "NEXT_REDIRECT;replace;/demo;307;");
					return true;
				},
			);
			assert.equal(awaited, false, "公开示范模式下应在解析 searchParams 之前拦截重定向");
		} finally {
			for (const [key, prev] of Object.entries(saved)) {
				if (prev === undefined) delete process.env[key];
				else process.env[key] = prev;
			}
		}
	});
});
