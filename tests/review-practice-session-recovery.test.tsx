import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { Root } from "react-dom/client";
import { parseHTML } from "linkedom";
import type { GradedAttempt, LearningCommand, PracticeQuestion } from "../src/core/index.ts";
import {
	LearningApiError,
	SESSION_CLOSED_CONFLICT_CODE,
	fetchLearningSnapshot,
	isSessionClosedConflict,
	sendLearningCommand,
} from "../components/huoran/review-api.ts";
import { ReviewPracticeCard } from "../components/huoran/review-practice-card.tsx";

type TestCommand = LearningCommand | { action: "reference"; sessionId: string };

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const dom = parseHTML("<!doctype html><html><body></body></html>");
Object.assign(dom.document, { oninput: null });
let focusedElement: Element | undefined;

dom.window.HTMLElement.prototype.focus = function () {
	if ("disabled" in this && (this as { disabled?: boolean }).disabled) return;
	focusedElement = this;
};
Object.defineProperty(dom.document, "activeElement", {
	configurable: true,
	get: () => {
		if (focusedElement && focusedElement.isConnected) return focusedElement;
		return dom.document.body;
	},
});

Object.assign(globalThis, {
	window: dom.window,
	self: dom.window,
	document: dom.document,
	Node: dom.window.Node,
	Element: dom.window.Element,
	HTMLElement: dom.window.HTMLElement,
	HTMLButtonElement: dom.window.HTMLButtonElement,
	HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
	Event: dom.window.Event,
	CustomEvent: dom.window.CustomEvent,
	IS_REACT_ACT_ENVIRONMENT: true,
});

const { createRoot } = await import("react-dom/client");

let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function flush(ms = 15) {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, ms));
	});
}

async function mount(element: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root!.render(element);
	});
	await flush();
}

async function rerender(element: React.ReactNode) {
	assert.ok(root, "需要先 mount 组件");
	await act(async () => {
		root!.render(element);
	});
	await flush();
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
		if (protoSetter) protoSetter.call(el, value);
		else el.value = value;
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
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
});

function makeQuestion(overrides: Partial<PracticeQuestion> = {}): PracticeQuestion {
	return {
		id: "q1",
		topicId: "t1",
		prompt: "函数 f(x) 在某点可导，它在该点一定满足什么性质？",
		options: ["一定连续", "导函数一定连续", "一定取得极值", "一定单调递增"],
		source: "course",
		citation: "微积分第 2 章",
		hasHint: true,
		...overrides,
	};
}

function makeMaterialQuestion(): PracticeQuestion {
	const question = makeQuestion();
	Object.assign(question, {
		materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
	});
	return question;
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
		].join("\n"),
	};
}

function makeAttempt(overrides: Partial<GradedAttempt> = {}): GradedAttempt {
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
		explanation: "由可导定义可直接推出极限等于函数值，因此必然连续。",
		...overrides,
	};
}

function sessionClosedResponse(error = "这次作答已提交，请重新开始练习。") {
	return Response.json({ error, code: SESSION_CLOSED_CONFLICT_CODE }, { status: 409 });
}

describe("review-api 结构化冲突码契约", () => {
	it("LearningApiError 透传可选 code，isSessionClosedConflict 仅认可 409 + session_closed", async () => {
		await assert.rejects(
			() =>
				sendLearningCommand(
					{ action: "answer", sessionId: "sess-1", choice: 0 },
					async () => sessionClosedResponse(),
				),
			(error: unknown) => {
				assert.ok(error instanceof LearningApiError);
				assert.equal(error.status, 409);
				assert.equal(error.code, "session_closed");
				assert.equal(error.message, "这次作答已提交，请重新开始练习。");
				assert.equal(isSessionClosedConflict(error), true);
				return true;
			},
		);

		// 旧版未带 code 的 409、其他冲突码 409、非 409 状态均不判定为 session_closed。
		await assert.rejects(
			() =>
				sendLearningCommand(
					{ action: "answer", sessionId: "sess-1", choice: 0 },
					async () => Response.json({ error: "这次作答已提交，请重新开始练习。" }, { status: 409 }),
				),
			(error: unknown) => {
				assert.ok(error instanceof LearningApiError);
				assert.equal(error.status, 409);
				assert.equal(error.code, undefined);
				assert.equal(isSessionClosedConflict(error), false);
				return true;
			},
		);

		await assert.rejects(
			() =>
				sendLearningCommand(
					{ action: "reference", sessionId: "sess-1" },
					async () => Response.json({ error: "资料已更新", code: "material_stale" }, { status: 409 }),
				),
			(error: unknown) => {
				assert.ok(error instanceof LearningApiError);
				assert.equal(error.code, "material_stale");
				assert.equal(isSessionClosedConflict(error), false);
				return true;
			},
		);

		assert.equal(isSessionClosedConflict(new LearningApiError("坏请求", 400, "session_closed")), false);
		assert.equal(isSessionClosedConflict(new Error("这次作答已提交，请重新开始练习。")), false);

		// 非 JSON 错误体安全回退，GET 快照也透传 code。
		await assert.rejects(
			() =>
				sendLearningCommand(
					{ action: "start", questionId: "q1" },
					async () => new Response("bad gateway", { status: 502 }),
				),
			(error: unknown) => {
				assert.ok(error instanceof LearningApiError);
				assert.equal(error.status, 502);
				assert.equal(error.code, undefined);
				return true;
			},
		);

		await assert.rejects(
			() =>
				fetchLearningSnapshot({
					timeZone: "Asia/Shanghai",
					minutes: 10,
					fetchImpl: async () => Response.json({ error: "冲突", code: "custom_code" }, { status: 409 }),
				}),
			(error: unknown) => {
				assert.ok(error instanceof LearningApiError);
				assert.equal(error.code, "custom_code");
				return true;
			},
		);
	});
});

describe("ReviewPracticeCard 单题跨窗口 409 冲突恢复", () => {
	it("正常作答回归：start -> answer 成功锁定并按服务端结果展示", async () => {
		const commands: TestCommand[] = [];
		const answered: GradedAttempt[] = [];
		const fetchMock: typeof fetch = async (_input, init) => {
			const cmd = JSON.parse(String(init?.body ?? "{}")) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: "sess-normal" });
			if (cmd.action === "answer") {
				return Response.json({
					attempt: makeAttempt({ choice: cmd.choice, reasoning: cmd.reasoning, assistance: "none" }),
				});
			}
			return Response.json({});
		};

		await mount(
			<ReviewPracticeCard
				question={makeQuestion()}
				topicTitle="可导与连续"
				onAnswered={(att) => answered.push(att)}
				fetchImpl={fetchMock}
			/>,
		);

		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "可导必连续");
		await click('[data-testid="practice-submit-btn"]');

		assert.equal(commands.length, 2);
		assert.deepEqual(commands[1], {
			action: "answer",
			sessionId: "sess-normal",
			choice: 0,
			reasoning: "可导必连续",
		});
		assert.equal(answered.length, 1);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /回答正确/);
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /独立完成/);
	});

	it("提交撞 409 session_closed：保留草稿、禁重撞、防连点、不自动提交、焦点流转正确并按服务端证据判独立性", async () => {
		const commands: TestCommand[] = [];
		const restartDeferred = createDeferred<Response>();
		let startCount = 0;

		const fetchMock: typeof fetch = async (_input, init) => {
			const cmd = JSON.parse(String(init?.body ?? "{}")) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") {
				startCount += 1;
				if (startCount === 1) return Response.json({ sessionId: "sess-1" });
				return restartDeferred.promise;
			}
			if (cmd.action === "answer") {
				if (cmd.sessionId === "sess-1") return sessionClosedResponse();
				return Response.json({
					attempt: makeAttempt({
						id: "att-2",
						choice: cmd.choice,
						reasoning: cmd.reasoning,
						assistance: "repeat",
					}),
				});
			}
			return Response.json({});
		};

		await mount(
			<ReviewPracticeCard
				question={makeMaterialQuestion()}
				topicTitle="可导与连续"
				fetchImpl={fetchMock}
			/>,
		);

		await click('[data-testid="practice-option-1"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "跨窗口提交前写好的思路");
		await click('[data-testid="practice-submit-btn"]');

		// 409 session_closed 后未锁定，保留选项与思路，旧 session 按钮全部禁用，焦点落到「重新开始这道题」。
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"false",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-1"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"跨窗口提交前写好的思路",
		);
		const conflict = document.querySelector<HTMLElement>('[data-testid="practice-session-conflict"]');
		assert.ok(conflict, "应展示会话冲突恢复提示");
		assert.equal(conflict.getAttribute("role"), "alert");
		assert.equal(document.querySelector('[data-testid="practice-action-error"]'), null, "不重复展示普通错误框");

		const restartBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-restart-session-btn"]');
		assert.ok(restartBtn, "应展示主动「重新开始这道题」按钮");
		assert.match(restartBtn.textContent ?? "", /重新开始这道题/);
		assert.ok(restartBtn.className.includes("min-h-11"), "移动端保持 44px 触控高度");
		assert.equal(document.activeElement, restartBtn, "冲突后键盘焦点应落到「重新开始这道题」按钮");

		const submitBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')!;
		const hintBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-hint-btn"]')!;
		const solutionBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-solution-btn"]')!;
		const refBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-material-link-q1"]')!;
		assert.equal(submitBtn.disabled, true);
		assert.equal(hintBtn.disabled, true);
		assert.equal(solutionBtn.disabled, true);
		assert.equal(refBtn.disabled, true);

		// 冲突态下修改选项不拆散冲突提示与恢复入口，重复点提交也不会继续撞 409。
		const countAtConflict = commands.length;
		await click('[data-testid="practice-option-0"]');
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.ok(document.querySelector('[data-testid="practice-session-conflict"]'));
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(commands.length, countAtConflict, "旧 session 已失效，不得重复发 answer");

		// 同一 tick 连续两次点击「重新开始这道题」，只能发出一次 start 请求。
		await act(async () => {
			restartBtn.click();
			restartBtn.click();
		});
		assert.equal(startCount, 2, "快速连点只能发起一次 start");
		assert.equal(restartBtn.disabled, true);
		assert.match(restartBtn.textContent ?? "", /正在重新开始/);

		// 新 session 建立完成：清除冲突提示、绝不自动提交、保留草稿、焦点回到提交按钮。
		restartDeferred.resolve(Response.json({ sessionId: "sess-2" }));
		await flush();
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
		assert.equal(
			commands.filter((cmd) => cmd.action === "answer").length,
			1,
			"重新开始后绝不能自动提交答案",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-option-0"]')?.getAttribute("aria-checked"),
			"true",
			"保留重启前修改后的选项",
		);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"跨窗口提交前写好的思路",
			"保留重启前的思路草稿",
		);
		const submitAfterRestart = document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')!;
		assert.equal(submitAfterRestart.disabled, false);
		assert.equal(document.activeElement, submitAfterRestart, "重启成功后焦点应回到提交按钮");

		// 学生显式点击提交：使用新 sessionId，服务端返回 repeat 证据决定不计为独立通过。
		await click('[data-testid="practice-submit-btn"]');
		const secondAnswer = commands.filter((cmd) => cmd.action === "answer").at(-1);
		assert.ok(secondAnswer && secondAnswer.action === "answer");
		assert.equal(secondAnswer.sessionId, "sess-2");
		assert.equal(secondAnswer.choice, 0);
		assert.equal(secondAnswer.reasoning, "跨窗口提交前写好的思路");
		assert.deepEqual(Object.keys(secondAnswer).sort(), ["action", "choice", "reasoning", "sessionId"]);

		const feedback = document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "";
		assert.match(feedback, /重做后答对/);
		assert.match(feedback, /24 小时内重做（不计为独立通过）/);

		// 若未看提示/解法且服务端返回 assistance: "none"（例如超过 24 小时后重做），按服务端证据判为独立完成。
		let secondCardStarts = 0;
		await rerender(
			<ReviewPracticeCard
				question={makeQuestion({ id: "q-indep" })}
				topicTitle="可导与连续"
				fetchImpl={async (_input, init) => {
					const cmd = JSON.parse(String(init?.body ?? "{}")) as TestCommand;
					if (cmd.action === "start") {
						secondCardStarts += 1;
						return Response.json({ sessionId: `sess-indep-${secondCardStarts}` });
					}
					if (cmd.action === "answer") {
						if (cmd.sessionId === "sess-indep-1") return sessionClosedResponse();
						return Response.json({
							attempt: makeAttempt({ questionId: "q-indep", choice: cmd.choice, assistance: "none" }),
						});
					}
					return Response.json({});
				}}
			/>,
		);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		await click('[data-testid="practice-restart-session-btn"]');
		await click('[data-testid="practice-submit-btn"]');
		const indepFeedback = document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "";
		assert.match(indepFeedback, /回答正确/);
		assert.match(indepFeedback, /独立完成/);
	});

	it("已显示提示、解法与原文后遇到 409 session_closed，重启保留辅助内容且不降级为独立完成", async () => {
		let startCount = 0;
		const fetchMock: typeof fetch = async (input, init) => {
			const url = String(input);
			if (!init?.method || init.method === "GET") {
				if (url.startsWith("/api/huoran/materials")) return Response.json(makeReferenceDetail());
				return Response.json({});
			}
			const cmd = JSON.parse(String(init.body ?? "{}")) as TestCommand;
			if (cmd.action === "start") {
				startCount += 1;
				return Response.json({ sessionId: `sess-${startCount}` });
			}
			if (cmd.action === "hint") return Response.json({ hint: "先检查可导定义里的极限。" });
			if (cmd.action === "solution") {
				return Response.json({ solution: { answer: 0, explanation: "可导必推出连续。" } });
			}
			if (cmd.action === "reference") {
				return Response.json({
					materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
				});
			}
			if (cmd.action === "answer") {
				if (cmd.sessionId === "sess-1") return sessionClosedResponse();
				// 即使服务端漏标为 none，本轮本地保留的查看解法状态也不得误报为独立完成。
				return Response.json({ attempt: makeAttempt({ choice: cmd.choice, assistance: "none" }) });
			}
			return Response.json({});
		};

		await mount(
			<ReviewPracticeCard question={makeMaterialQuestion()} topicTitle="可导与连续" fetchImpl={fetchMock} />,
		);

		await click('[data-testid="practice-hint-btn"]');
		await click('[data-testid="practice-solution-btn"]');
		await click('[data-testid="practice-material-link-q1"]');
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "看了解法后整理");
		await click('[data-testid="practice-submit-btn"]');

		// 冲突态下保留提示、解法、原文片段与草稿。
		assert.ok(document.querySelector('[data-testid="practice-session-conflict"]'));
		assert.match(document.querySelector('[data-testid="practice-hint-box"]')?.textContent ?? "", /可导定义/);
		assert.match(document.querySelector('[data-testid="practice-solution-box"]')?.textContent ?? "", /可导必推出连续/);
		assert.ok(document.querySelector('[data-testid="practice-reference-panel-q1"]'));

		// 点击重新开始这道题后，已显示的提示、解法与原文片段依然保留。
		await click('[data-testid="practice-restart-session-btn"]');
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
		assert.match(document.querySelector('[data-testid="practice-hint-box"]')?.textContent ?? "", /可导定义/);
		assert.match(document.querySelector('[data-testid="practice-solution-box"]')?.textContent ?? "", /可导必推出连续/);
		assert.ok(document.querySelector('[data-testid="practice-reference-panel-q1"]'));
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"看了解法后整理",
		);

		await click('[data-testid="practice-submit-btn"]');
		const feedback = document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "";
		assert.match(feedback, /看过解法后答对/);
		assert.match(feedback, /查看过解法（不计为独立通过）/);
	});

	it("请求提示、解法或查原文直接返回 409 session_closed 时均进入冲突恢复并把焦点交回原动作", async () => {
		for (const trigger of ["hint", "solution", "reference"] as const) {
			let startCount = 0;
			let materialGets = 0;
			const commands: TestCommand[] = [];
			const fetchMock: typeof fetch = async (input, init) => {
				const url = String(input);
				if (!init?.method || init.method === "GET") {
					if (url.startsWith("/api/huoran/materials")) {
						materialGets += 1;
						return Response.json(makeReferenceDetail());
					}
					return Response.json({});
				}
				const cmd = JSON.parse(String(init.body ?? "{}")) as TestCommand;
				commands.push(cmd);
				if (cmd.action === "start") {
					startCount += 1;
					return Response.json({ sessionId: `sess-${startCount}` });
				}
				if (cmd.action === trigger && cmd.sessionId === "sess-1") {
					return sessionClosedResponse();
				}
				if (cmd.action === "hint") return Response.json({ hint: "新会话提示内容" });
				if (cmd.action === "solution") {
					return Response.json({ solution: { answer: 0, explanation: "新会话解法内容" } });
				}
				if (cmd.action === "reference") {
					return Response.json({
						materialRef: { id: "mat-calc", line: 6, page: 2, revision: "rev_calc_2" },
					});
				}
				return Response.json({});
			};

			await mount(
				<ReviewPracticeCard question={makeMaterialQuestion()} topicTitle="可导与连续" fetchImpl={fetchMock} />,
			);
			await click('[data-testid="practice-option-2"]');
			await setTextareaValue('[data-testid="practice-reasoning"]', `${trigger} 冲突草稿`);

			const selector =
				trigger === "hint"
					? '[data-testid="practice-hint-btn"]'
					: trigger === "solution"
						? '[data-testid="practice-solution-btn"]'
						: '[data-testid="practice-material-link-q1"]';
			await click(selector);

			assert.ok(document.querySelector('[data-testid="practice-session-conflict"]'), `${trigger} 应进入冲突恢复`);
			assert.equal(document.querySelector('[data-testid="practice-hint-box"]'), null);
			assert.equal(document.querySelector('[data-testid="practice-solution-box"]'), null);
			assert.equal(document.querySelector('[data-testid="practice-reference-panel-q1"]'), null);
			assert.equal(materialGets, 0, "reference 409 不得读取教材原文");
			assert.equal(
				document.activeElement,
				document.querySelector('[data-testid="practice-restart-session-btn"]'),
			);

			await click('[data-testid="practice-restart-session-btn"]');
			assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
			assert.equal(
				document.querySelector<HTMLButtonElement>('[data-testid="practice-option-2"]')?.getAttribute("aria-checked"),
				"true",
			);
			assert.equal(
				document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
				`${trigger} 冲突草稿`,
			);
			assert.equal(
				document.activeElement,
				document.querySelector(selector),
				`${trigger} 重启后焦点应回到对应入口`,
			);

			await click(selector);
			const retried = commands.filter((cmd) => cmd.action === trigger);
			assert.equal(retried.length, 2);
			assert.equal(retried[1]?.action === trigger && retried[1].sessionId, "sess-2");

			await act(async () => {
				root?.unmount();
			});
			host?.remove();
			root = undefined;
			host = undefined;
			focusedElement = undefined;
		}
	});

	it("反例：资料版本失效 409 与旧版无 code 409 均保留原文，不伪装重复交卷也不触发无限重试", async () => {
		const commands: TestCommand[] = [];
		let refMode: "legacy" | "coded" = "legacy";
		let answerLegacyConflict = true;

		const fetchMock: typeof fetch = async (_input, init) => {
			const cmd = JSON.parse(String(init?.body ?? "{}")) as TestCommand;
			commands.push(cmd);
			if (cmd.action === "start") return Response.json({ sessionId: "sess-1" });
			if (cmd.action === "reference") {
				if (refMode === "legacy") {
					return Response.json(
						{ error: "资料已更新，这道题的原文定位已过期，请重新开始练习。" },
						{ status: 409 },
					);
				}
				return Response.json(
					{ error: "这份资料尚未核对识别文字，暂时无法查看原文。", code: "material_needs_review" },
					{ status: 409 },
				);
			}
			if (cmd.action === "answer") {
				if (answerLegacyConflict) {
					answerLegacyConflict = false;
					// 即使文案与旧版重复交卷一模一样，缺少结构化 code 也不靠正则自动判断。
					return Response.json({ error: "这次作答已提交，请重新开始练习。" }, { status: 409 });
				}
				return Response.json({ attempt: makeAttempt({ choice: cmd.choice, assistance: "none" }) });
			}
			return Response.json({});
		};

		await mount(
			<ReviewPracticeCard question={makeMaterialQuestion()} topicTitle="可导与连续" fetchImpl={fetchMock} />,
		);

		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "资料失效不应清草稿");

		// 1. 资料版本过期（无 code 409）
		await click('[data-testid="practice-material-link-q1"]');
		assert.match(
			document.querySelector('[data-testid="practice-reference-error-q1"]')?.textContent ?? "",
			/资料已更新，这道题的原文定位已过期/,
		);
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-restart-session-btn"]'), null);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.disabled,
			false,
			"资料 409 不应销毁当前作答会话",
		);
		assert.equal(commands.filter((cmd) => cmd.action === "reference").length, 1, "不得无限重试");

		// 2. 其他结构化 code 409（material_needs_review）
		refMode = "coded";
		await click('[data-testid="practice-material-link-q1"]');
		assert.match(
			document.querySelector('[data-testid="practice-reference-error-q1"]')?.textContent ?? "",
			/尚未核对识别文字/,
		);
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);

		// 3. 提交遇到旧版无 code 409：保留原文，不靠正则伪装为 session_closed。
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(
			document.querySelector('[data-testid="practice-action-error"]')?.textContent,
			"这次作答已提交，请重新开始练习。",
		);
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-restart-session-btn"]'), null);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"资料失效不应清草稿",
		);
		assert.equal(commands.filter((cmd) => cmd.action === "start").length, 1, "未主动重启时不自动发 start");

		// 仍保持原 sessionId，再次提交可正常成功。
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
	});

	it("断网回归：提交断网原地可重试；冲突后「重新开始这道题」断网保留草稿与焦点并可重试恢复", async () => {
		let startCalls = 0;
		let answerCalls = 0;
		const fetchMock: typeof fetch = async (_input, init) => {
			const cmd = JSON.parse(String(init?.body ?? "{}")) as TestCommand;
			if (cmd.action === "start") {
				startCalls += 1;
				if (startCalls === 1) return Response.json({ sessionId: "sess-1" });
				if (startCalls === 2) throw new TypeError("Failed to fetch");
				return Response.json({ sessionId: "sess-2" });
			}
			if (cmd.action === "hint") return Response.json({ hint: "断网前看过的提示" });
			if (cmd.action === "answer") {
				answerCalls += 1;
				if (answerCalls === 1) throw new TypeError("Failed to fetch");
				if (cmd.sessionId === "sess-1") return sessionClosedResponse();
				return Response.json({ attempt: makeAttempt({ choice: cmd.choice, assistance: "hint" }) });
			}
			return Response.json({});
		};

		await mount(<ReviewPracticeCard question={makeQuestion()} topicTitle="可导与连续" fetchImpl={fetchMock} />);
		await click('[data-testid="practice-hint-btn"]');
		await click('[data-testid="practice-option-0"]');
		await setTextareaValue('[data-testid="practice-reasoning"]', "断网草稿必须保留");

		// 第一次提交断网：普通错误，不进入冲突态，草稿与 sess-1 保留。
		await click('[data-testid="practice-submit-btn"]');
		assert.match(document.querySelector('[data-testid="practice-action-error"]')?.textContent ?? "", /Failed to fetch/);
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.disabled,
			false,
		);

		// 第二次提交撞 409 session_closed。
		await click('[data-testid="practice-submit-btn"]');
		assert.ok(document.querySelector('[data-testid="practice-session-conflict"]'));

		// 点击「重新开始这道题」时断网：留在冲突态、展示重试失败原因、保留草稿与提示、焦点留在重启按钮。
		await click('[data-testid="practice-restart-session-btn"]');
		assert.equal(startCalls, 2);
		assert.match(
			document.querySelector('[data-testid="practice-session-conflict-retry-error"]')?.textContent ?? "",
			/重新开始失败.*Failed to fetch/,
		);
		assert.equal(document.querySelector('[data-testid="practice-start-error"]'), null, "不与初始启动错误重叠");
		assert.match(document.querySelector('[data-testid="practice-hint-box"]')?.textContent ?? "", /断网前看过的提示/);
		assert.equal(
			document.querySelector<HTMLTextAreaElement>('[data-testid="practice-reasoning"]')?.value,
			"断网草稿必须保留",
		);
		const restartBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-restart-session-btn"]')!;
		assert.equal(restartBtn.disabled, false);
		assert.equal(document.activeElement, restartBtn, "重启失败后焦点应留在重启按钮");

		// 恢复网络后再次点击重启 -> 拿到 sess-2 且不自动提交 -> 显式提交成功。
		await click('[data-testid="practice-restart-session-btn"]');
		assert.equal(startCalls, 3);
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
		assert.equal(answerCalls, 2, "重启成功绝不自动提交");

		await click('[data-testid="practice-submit-btn"]');
		assert.equal(answerCalls, 3);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
		assert.match(document.querySelector('[data-testid="practice-feedback"]')?.textContent ?? "", /使用提示后答对/);
	});

	it("过时响应隔离：旧会话迟到的 hint 409 不污染新会话，切题后迟到 start 不污染新题", async () => {
		const slowOldHint = createDeferred<Response>();
		const slowQ1Restart = createDeferred<Response>();
		let startCalls = 0;
		const answers: Array<{ sessionId: string; choice: number }> = [];

		const fetchMock: typeof fetch = async (_input, init) => {
			const cmd = JSON.parse(String(init?.body ?? "{}")) as TestCommand;
			if (cmd.action === "start") {
				startCalls += 1;
				if (cmd.questionId === "q1" && startCalls === 1) return Response.json({ sessionId: "sess-q1-old" });
				if (cmd.questionId === "q1" && startCalls === 2) return Response.json({ sessionId: "sess-q1-new" });
				if (cmd.questionId === "q1" && startCalls === 3) return slowQ1Restart.promise;
				return Response.json({ sessionId: "sess-q2-fresh" });
			}
			if (cmd.action === "hint") return slowOldHint.promise;
			if (cmd.action === "answer") {
				answers.push({ sessionId: cmd.sessionId, choice: cmd.choice });
				if (cmd.sessionId === "sess-q1-old") return sessionClosedResponse();
				if (cmd.sessionId === "sess-q1-new") return sessionClosedResponse();
				return Response.json({
					attempt: makeAttempt({ questionId: "q2", choice: cmd.choice, assistance: "none" }),
				});
			}
			return Response.json({});
		};

		const q1 = makeQuestion({ id: "q1" });
		const q2 = makeQuestion({ id: "q2", prompt: "第二题题干" });

		await mount(<ReviewPracticeCard question={q1} topicTitle="可导与连续" fetchImpl={fetchMock} />);
		await click('[data-testid="practice-option-0"]');

		// 发起一个在途的旧会话 hint，随后 submit 立即撞 409 session_closed 并点击重启拿到 sess-q1-new。
		await click('[data-testid="practice-hint-btn"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.ok(document.querySelector('[data-testid="practice-session-conflict"]'));
		await click('[data-testid="practice-restart-session-btn"]');
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);

		// 旧会话迟到的 hint 409 此时到达：必须被 epoch 丢弃，不能把 sess-q1-new 踢回冲突态。
		slowOldHint.resolve(sessionClosedResponse());
		await flush();
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-testid="practice-submit-btn"]')?.disabled,
			false,
		);

		// 再次撞 409 并点击重启（start 挂起），此时切换到 q2；q1 迟到的 start 到达不得污染 q2。
		await click('[data-testid="practice-submit-btn"]');
		const restartBtn = document.querySelector<HTMLButtonElement>('[data-testid="practice-restart-session-btn"]')!;
		await act(async () => {
			restartBtn.click();
		});
		await rerender(<ReviewPracticeCard question={q2} topicTitle="链式法则" fetchImpl={fetchMock} />);
		slowQ1Restart.resolve(Response.json({ sessionId: "sess-q1-stale-late" }));
		await flush();

		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(answers.at(-1)?.sessionId, "sess-q2-fresh", "q1 迟到 start 不得覆盖 q2 会话");
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
	});

	it("不影响考试模式、内嵌练习与已批改锁定卡", async () => {
		// 1. 考试模式：不出现冲突重开按钮，不出现提示/解法/原文。
		await mount(
			<ReviewPracticeCard
				question={makeMaterialQuestion()}
				topicTitle="可导与连续"
				examMode
				fetchImpl={async (_input, init) => {
					const cmd = JSON.parse(String(init?.body ?? "{}")) as TestCommand;
					if (cmd.action === "start") return Response.json({ sessionId: "sess-exam" });
					return sessionClosedResponse("本次考试作答已锁定");
				}}
			/>,
		);
		assert.equal(document.querySelector('[data-testid="practice-hint-btn"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-solution-btn"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-material-link-q1"]'), null);
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-restart-session-btn"]'), null);
		assert.match(document.querySelector('[data-testid="practice-action-error"]')?.textContent ?? "", /本次考试作答已锁定/);

		// 2. 已批改锁定卡：不发 start，不渲染冲突提示或提交按钮。
		let lockedStartCalls = 0;
		await rerender(
			<ReviewPracticeCard
				question={makeQuestion()}
				topicTitle="可导与连续"
				lockedAttempt={makeAttempt()}
				fetchImpl={async () => {
					lockedStartCalls += 1;
					return Response.json({ sessionId: "should-not-happen" });
				}}
			/>,
		);
		assert.equal(lockedStartCalls, 0);
		assert.equal(
			document.querySelector('[data-testid="review-practice-card"]')?.getAttribute("data-locked"),
			"true",
		);
		assert.equal(document.querySelector('[data-testid="practice-session-conflict"]'), null);
		assert.equal(document.querySelector('[data-testid="practice-submit-btn"]'), null);

		// 3. 内嵌练习（embedded）：保留无外框样式且可正常冲突恢复。
		let embedStarts = 0;
		await rerender(
			<ReviewPracticeCard
				question={makeQuestion({ id: "q-embed" })}
				topicTitle="错题重练"
				embedded
				fetchImpl={async (_input, init) => {
					const cmd = JSON.parse(String(init?.body ?? "{}")) as TestCommand;
					if (cmd.action === "start") {
						embedStarts += 1;
						return Response.json({ sessionId: `sess-embed-${embedStarts}` });
					}
					if (cmd.action === "answer") {
						if (cmd.sessionId === "sess-embed-1") return sessionClosedResponse();
						return Response.json({ attempt: makeAttempt({ questionId: "q-embed", choice: cmd.choice }) });
					}
					return Response.json({});
				}}
			/>,
		);
		const card = document.querySelector<HTMLElement>('[data-testid="review-practice-card"]')!;
		assert.equal(card.getAttribute("data-embedded"), "true");
		assert.equal(card.className.includes("rounded-xl"), false, "内嵌卡片不得套外层边框卡片");
		await click('[data-testid="practice-option-0"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.ok(document.querySelector('[data-testid="practice-session-conflict"]'));
		await click('[data-testid="practice-restart-session-btn"]');
		await click('[data-testid="practice-submit-btn"]');
		assert.equal(card.getAttribute("data-locked"), "true");
	});
});
