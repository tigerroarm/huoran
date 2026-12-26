import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { GradedAttempt, LearningCommand, LearningSnapshot, PracticeQuestion } from "../src/core/index.ts";
import { buildReviewQueue, parseReviewQuery } from "../components/huoran/review-model.ts";
import { ReviewWorkspace } from "../components/huoran/review-workspace.tsx";

const dom = parseHTML("<!doctype html><html><body></body></html>");
// linkedom 默认不在 document 上声明 oninput；在首次加载 react-dom/client 前补齐，使受控 textarea/input 走标准 input 事件。
Object.assign(dom.document, { oninput: null });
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
		Object.defineProperty(el, "value", { configurable: true, writable: true, value });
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

		await click('[data-testid="minutes-5"]');
		assert.ok(getUrls.some((url) => url.includes("minutes=5")), "缩短时间应触发 minutes=5 请求");

		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.ok(getUrls.some((url) => url.includes("courseId=c2")), "切换课程应携带 courseId=c2");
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
		assert.ok((practiceCard.compareDocumentPosition(queueList) & 4) !== 0, "题目卡片应在队列列表之前");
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
		await setTextareaValue('[data-testid="practice-reasoning"]', "我以为可导就意味着导函数连续");
		await click('[data-testid="practice-submit-btn"]');

		const answerCmd = commands.find((c) => c.action === "answer");
		assert.ok(answerCmd && answerCmd.action === "answer");
		assert.equal(answerCmd.choice, 1);
		assert.equal(answerCmd.reasoning, "我以为可导就意味着导函数连续");
		// 反例：客户端绝不提交伪造分数或掌握状态字段
		assert.deepEqual(Object.keys(answerCmd).sort(), ["action", "choice", "reasoning", "sessionId"]);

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

		// 查看小结并触发“错题复做”
		await click('[data-testid="practice-continue-btn"]');
		assert.ok(document.querySelector('[data-testid="review-round-summary"]'));
		await click('[data-testid="summary-redo-wrong-btn"]');
		const starts = commands.filter((c) => c.action === "start");
		assert.equal(starts.at(-1)?.questionId, "q1", "错题复做应重新 start 答错的 q1");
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

	it("模拟考试限本课题库，答题期间绝不泄题或显示提示/解法，交卷后才公布解析与错题复做", async () => {
		const snapshot = makeRichSnapshot();
		const secretExplanation = "绝密考试解析_提交单题时严禁泄露";
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `exam-${cmd.questionId}` });
			if (cmd.action === "answer") {
				const qId = cmd.sessionId.replace("exam-", "");
				const attempt: GradedAttempt = {
					id: `exam-att-${qId}`,
					at: 1700000900000,
					questionId: qId,
					topicId: qId === "q1" ? "t1" : "t2",
					choice: cmd.choice,
					answer: 0,
					correct: cmd.choice === 0,
					assistance: "none",
					kind: "review",
					explanation: secretExplanation,
					error: cmd.choice === 0 ? undefined : "概念条件理解偏差",
				};
				return Response.json({ attempt });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		// 考试队列只包含 c1 的 2 道题，不含 c2 的 q3
		const queueItems = document.querySelectorAll('[data-testid^="queue-item-"]');
		assert.equal(queueItems.length, 2);
		// 考试中不渲染提示和直接看解法按钮
		assert.equal(document.querySelector('[data-testid="practice-hint-btn"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-solution-btn"]'), null);

		// 第 1 题选错提交：只显示锁定，绝不泄露解析或正误
		await click('[data-testid="practice-option-1"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.ok(document.querySelector('[data-testid="exam-locked-notice"]'));
		assert.equal(document.querySelector('[data-testid="practice-feedback"]'), null);
		assert.ok(!document.body.textContent!.includes(secretExplanation), "交卷前不得泄露出考试解析");
		assert.ok(!document.body.textContent!.includes("这题答错了"), "交卷前不得显示对错");

		// 进入第 2 题并提交，然后点击“交卷并查看解析”
		await click('[data-testid="exam-next-btn"]');
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.ok(!document.body.textContent!.includes(secretExplanation), "未点击交卷前仍不得泄露解析");

		await click('[data-testid="exam-next-btn"]');
		const report = document.querySelector('[data-testid="exam-report-panel"]');
		assert.ok(report, "交卷后应展示模拟考试成绩单与解析");
		assert.ok(report.textContent!.includes(secretExplanation), "交卷后应公布完整解析");
		assert.ok(document.querySelector('[data-testid="exam-redo-wrong-btn"]'), "有错题时应提供错题复做入口");
	});

	it("模拟考试跳答时先回到未答题，全部答完直接交卷且已交卷不可重答", async () => {
		const snapshot = makeRichSnapshot();
		const secretExplanation = "绝密考试解析_跳答场景不得提前泄露";
		const fetchMock: typeof fetch = async (_input, init) => {
			if (!init?.method || init.method === "GET") {
				return Response.json(snapshot);
			}
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
			if (cmd.action === "start") return Response.json({ sessionId: `exam-${cmd.questionId}` });
			if (cmd.action === "answer") {
				const qId = cmd.sessionId.replace("exam-", "");
				const attempt: GradedAttempt = {
					id: `exam-att-${qId}`,
					at: 1700000900000,
					questionId: qId,
					topicId: qId === "q1" ? "t1" : "t2",
					choice: cmd.choice,
					answer: 0,
					correct: cmd.choice === 0,
					assistance: "none",
					kind: "review",
					explanation: secretExplanation,
					error: cmd.choice === 0 ? undefined : "概念条件理解偏差",
				};
				return Response.json({ attempt });
			}
			return Response.json({});
		};

		await mount(<ReviewWorkspace initialQuery={{ mode: "exam", course: "c1" }} fetchImpl={fetchMock} />);
		assert.ok(!document.body.textContent!.includes("未解决错题"), "考试期间不显示会随作答变化的统计");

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

		// 已交卷后点击队列或再次操作都不能重答或重复交卷。
		await click('[data-testid="queue-item-1"]');
		assert.ok(document.querySelector('[data-testid="exam-report-panel"]'));
		assert.equal(document.querySelector('[data-testid="practice-submit-btn"]'), null);

		// 重新开考才清空锁定，恢复为未作答卡片。
		await click('[data-testid="exam-retake-btn"]');
		assert.equal(document.querySelector('[data-testid="exam-report-panel"]'), null);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"false",
		);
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
		await click('[data-testid="practice-variant-btn"]');
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /变式题：若函数/);
		const genIdx = trace.lastIndexOf("generate");
		const startIdx = trace.lastIndexOf("start");
		assert.ok(genIdx >= 0 && startIdx > genIdx, `期望先 generate 再 start，实际: ${trace.join(" -> ")}`);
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
			const cmd = JSON.parse(String(init.body)) as LearningCommand;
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
		await setSelectValue('[data-testid="review-course-select"]', "c2");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /线性无关/);
		await setSelectValue('[data-testid="review-course-select"]', "c1");
		assert.match(document.querySelector('[data-testid="practice-prompt"]')?.textContent ?? "", /函数 f\(x\)/);
		await act(async () => {
			releaseC2?.(Response.json(lateC2));
			await new Promise((resolve) => setTimeout(resolve, 15));
		});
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
