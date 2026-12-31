import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { ChatActionsContext } from "../components/chat.tsx";
import { StudyUiCard } from "../components/artifacts/study-ui-card.tsx";
import { HandbookReader } from "../components/huoran/handbook-reader.tsx";
import {
	MISTAKES_ENTRY_HREF,
	PRACTICE_ENTRY_HREF,
	QUIZ_EVIDENCE_ENDPOINT,
	buildChatQuizTarget,
	buildHandbookQuizTarget,
	buildQuizEvidencePayload,
	buildReviewQuestionHref,
	classifyAttemptFeedback,
	extractChatIdFromPathname,
	isGradedAttempt,
	resolveOfflineOptionIndex,
	resolveQuizRetryAction,
	resolveRealChatId,
	submitQuizEvidence,
} from "../components/huoran/quiz-evidence.ts";
import type { ArtifactPartProps, GradedAttempt, HandbookChapter, HandbookRecord } from "../src/core/index.ts";

interface MountedDom {
	document: Document;
	rootEl: HTMLElement;
	render: (node: React.ReactNode) => Promise<void>;
	cleanup: () => Promise<void>;
}

async function mountInDom(options: {
	pathname?: string;
	fetchImpl: typeof fetch;
}): Promise<MountedDom> {
	const dom = parseHTML("<html><body><div id='root'></div></body></html>");
	// linkedom 默认不在 document 上暴露 oninput；React 检测 "oninput" in document 才启用标准 input 变更监听。
	Object.defineProperty(dom.document, "oninput", { configurable: true, value: null });
	const pathname = options.pathname ?? "/";
	const win = dom.window as unknown as Record<string, unknown>;
	Object.defineProperty(win, "location", {
		configurable: true,
		value: { pathname, href: `http://localhost:3000${pathname}` },
	});
	// Each mounted DOM represents a separate browser tab. Node 26 has
	// process-global Web Storage by default; using it here leaks drafts
	// and progress across otherwise independent fixtures.
	const storage = new Map<string, string>();
	const sessionStorage: Storage = {
		get length() { return storage.size; },
		clear: () => storage.clear(),
		getItem: key => storage.get(String(key)) ?? null,
		key: index => [...storage.keys()][index] ?? null,
		removeItem: key => { storage.delete(String(key)); },
		setItem: (key, value) => { storage.set(String(key), String(value)); },
	};
	const globals: Record<string, unknown> = {
		sessionStorage,
		window: dom.window,
		self: dom.window,
		document: dom.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		SVGElement: dom.window.SVGElement,
		Event: dom.window.Event,
		MouseEvent: dom.window.MouseEvent,
		navigator: { maxTouchPoints: 0, userAgent: "fixture" },
		IS_REACT_ACT_ENVIRONMENT: true,
		fetch: options.fetchImpl,
	};
	const saved = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
	for (const [key, value] of Object.entries(globals)) {
		Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
	}
	const { createRoot } = await import("react-dom/client");
	const rootEl = dom.document.getElementById("root")!;
	const root = createRoot(rootEl);
	return {
		document: dom.document,
		rootEl,
		render: async (node: React.ReactNode) => {
			await act(async () => {
				root.render(node);
			});
		},
		cleanup: async () => {
			await act(async () => {
				root.unmount();
			});
			for (const [key, descriptor] of saved) {
				if (descriptor) Object.defineProperty(globalThis, key, descriptor);
				else Reflect.deleteProperty(globalThis, key);
			}
		},
	};
}

function findButton(root: ParentNode, pattern: RegExp): HTMLButtonElement {
	const buttons = [...root.querySelectorAll("button")];
	const found = buttons.find((btn) => pattern.test(btn.textContent ?? ""));
	assert.ok(found, `未找到匹配 ${pattern} 的按钮，现有按钮：${buttons.map((b) => b.textContent?.trim()).join(" | ")}`);
	return found as HTMLButtonElement;
}

function findLink(root: ParentNode, pattern: RegExp): HTMLAnchorElement {
	const links = [...root.querySelectorAll("a")];
	const found = links.find((link) => pattern.test(link.textContent ?? ""));
	assert.ok(found, `未找到匹配 ${pattern} 的链接，现有链接：${links.map((l) => `${l.textContent?.trim()}=${l.getAttribute("href")}`).join(" | ")}`);
	return found as HTMLAnchorElement;
}

async function click(el: HTMLElement): Promise<void> {
	await act(async () => {
		el.click();
	});
}

async function typeInput(input: HTMLInputElement, value: string): Promise<void> {
	const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
	await act(async () => {
		input.focus();
		if (setter) setter.call(input, value);
		else input.value = value;
		input.dispatchEvent(new window.Event("input", { bubbles: true }));
	});
}

function makeAttempt(patch: Partial<GradedAttempt> = {}): GradedAttempt {
	return {
		id: "att_1",
		at: 1_700_000_000_000,
		questionId: "q_1",
		topicId: "topic_1",
		choice: 1,
		answer: 1,
		correct: true,
		assistance: "none",
		kind: "practice",
		explanation: "服务端权威解析：平均变化率趋近导数。",
		...patch,
	};
}

function makeHandbook(patch: {
	id?: string;
	chapter?: Partial<HandbookChapter>;
	block?: Partial<HandbookChapter["blocks"][number]>;
} = {}): HandbookRecord {
	const block = {
		id: "blk_quiz_1",
		type: "quiz" as const,
		question: "导数的几何意义是什么？",
		options: [
			{ label: "A", text: "割线长度" },
			{ label: "B", text: "切线斜率" },
			{ label: "C", text: "函数极值" },
		],
		answer: "B",
		explanation: "本地解析：导数对应切线斜率。",
		...patch.block,
	};
	const chapter: HandbookChapter = {
		id: "ch_1",
		index: 0,
		title: "导数直觉",
		goal: "理解瞬时变化率",
		blocks: [block],
		updatedAt: "2026-12-27T00:00:00.000Z",
		generatedBy: "model",
		...patch.chapter,
	};
	return {
		version: 1,
		id: patch.id ?? "hb_demo_1",
		title: "微积分入门讲义",
		topic: "导数",
		status: "ready",
		outline: [{ title: chapter.title, goal: chapter.goal }],
		chapters: [chapter],
		createdAt: "2026-12-27T00:00:00.000Z",
		updatedAt: "2026-12-27T00:00:00.000Z",
	};
}

function makeStudyUiPart(patch: {
	toolCallId?: string;
	blocks?: Array<Record<string, unknown>>;
} = {}): ArtifactPartProps["part"] {
	return {
		type: "tool-study_ui",
		state: "output-available",
		toolCallId: patch.toolCallId ?? "tc_study_1",
		output: {
			version: 1,
			title: "导数图文讲解",
			layout: "focus",
			blocks: patch.blocks ?? [
				{ type: "explain", title: "核心直觉", body: "平均变化率的极限就是导数。" },
				{
					type: "quiz",
					question: "当 Δt 趋近 0 时，割线斜率趋近于什么？",
					options: ["面积", "切线斜率", "位移和"],
					answer: "B",
					explanation: "本地解析：割线逼近切线。",
				},
			],
		},
	};
}

describe("quiz-evidence pure helpers", () => {
	it("extracts only real chatId from context or /chat/[id] and never fabricates one", () => {
		assert.equal(resolveRealChatId("chat_123", "/chat/other"), "chat_123");
		assert.equal(resolveRealChatId(null, "/chat/chat_abc"), "chat_abc");
		assert.equal(resolveRealChatId(undefined, "/chat/session%2042?mode=teach"), "session 42");

		// 反例：/chat/new、空白、路径穿越和非 chat 路由绝不能编造 chatId。
		assert.equal(extractChatIdFromPathname("/chat/new"), null);
		assert.equal(resolveRealChatId("new", "/chat/new"), null);
		assert.equal(resolveRealChatId("  ", "/handbooks/hb_1"), null);
		assert.equal(resolveRealChatId("../escape", "/"), null);
		assert.equal(extractChatIdFromPathname("/chat/.."), null);
	});

	it("keeps review/mistakes/practice destinations distinct and encodes question ids", () => {
		assert.equal(MISTAKES_ENTRY_HREF, "/mistakes");
		assert.equal(PRACTICE_ENTRY_HREF, "/chat/new?mode=practice");
		assert.equal(buildReviewQuestionHref("q_1"), "/review?question=q_1");
		assert.equal(buildReviewQuestionHref("q/1 题"), "/review?question=q%2F1%20%E9%A2%98");
	});

	it("resolves exactly one retry surface, keeping conflict errors and recovery together", () => {
		const conflictWithError = resolveQuizRetryAction({
			attempt: null,
			conflictQuestionId: "q_1",
			selectedIndex: 1,
			ungraded: false,
			submitError: "这道题此前已提交过，请到复习页重做原题。",
		});
		assert.deepEqual(conflictWithError, {
			surface: "alert",
			kind: "review",
			questionId: "q_1",
			href: "/review?question=q_1",
		});
		// 错误清除后同一冲突仍只有一个原题重练入口，只是回到操作区。
		assert.deepEqual(
			resolveQuizRetryAction({
				attempt: null,
				conflictQuestionId: "q_1",
				selectedIndex: 1,
				ungraded: false,
				submitError: null,
			}),
			{ surface: "actions", kind: "review", questionId: "q_1", href: "/review?question=q_1" },
		);
		assert.deepEqual(
			resolveQuizRetryAction({
				attempt: makeAttempt(),
				conflictQuestionId: null,
				selectedIndex: 1,
				ungraded: false,
				submitError: null,
			}),
			{ surface: "actions", kind: "review", questionId: "q_1", href: "/review?question=q_1" },
		);
		assert.deepEqual(
			resolveQuizRetryAction({
				attempt: null,
				conflictQuestionId: null,
				selectedIndex: null,
				ungraded: true,
				submitError: null,
			}),
			{ surface: "actions", kind: "local" },
		);
		assert.equal(
			resolveQuizRetryAction({
				attempt: null,
				conflictQuestionId: null,
				selectedIndex: null,
				ungraded: false,
				submitError: null,
			}),
			null,
		);
	});

	it("validates handbook and chat targets and strips answer fields from payloads", () => {
		const hbTarget = buildHandbookQuizTarget("hb_1", { id: "ch_1", index: 0 }, "blk_1");
		assert.deepEqual(hbTarget, { source: "handbook", handbookId: "hb_1", chapterId: "ch_1", blockId: "blk_1" });
		assert.equal(buildHandbookQuizTarget("hb_1", { id: "", index: 0 }, "blk_1"), null);
		assert.equal(buildHandbookQuizTarget("hb_1", { id: "ch_1", index: -1 }, "blk_1"), null);

		const chatTarget = buildChatQuizTarget("chat_1", "tc_1", 2);
		assert.deepEqual(chatTarget, { source: "chat", chatId: "chat_1", toolCallId: "tc_1", blockIndex: 2 });
		assert.equal(buildChatQuizTarget("new", "tc_1", 0), null);
		assert.equal(buildChatQuizTarget("chat_1", " ", 0), null);
		assert.equal(buildChatQuizTarget("chat_1", "tc_1", -1), null);

		const payload = buildQuizEvidencePayload(hbTarget!, 1, "  切线就是极限位置  ");
		assert.deepEqual(payload, {
			source: "handbook",
			handbookId: "hb_1",
			chapterId: "ch_1",
			blockId: "blk_1",
			choice: 1,
			reasoning: "切线就是极限位置",
		});
		assert.equal("answer" in payload, false);

		const viewPayload = buildQuizEvidencePayload(chatTarget!, null, "忽略思路");
		assert.deepEqual(viewPayload, {
			source: "chat",
			chatId: "chat_1",
			toolCallId: "tc_1",
			blockIndex: 2,
			choice: null,
		});
		assert.equal("reasoning" in viewPayload, false);
		assert.throws(() => buildQuizEvidencePayload(chatTarget!, -1), RangeError);
	});

	it("never marks retried answers as independent after viewing solution", () => {
		const independent = classifyAttemptFeedback(makeAttempt({ correct: true, assistance: "none" }), {
			viewedSolutionBeforeSubmit: false,
		});
		assert.equal(independent.countsAsIndependent, true);
		assert.equal(independent.badge, "独立答对");

		// 反例：即使服务端返回 assistance:"none"，只要提交前看过解析，前端仍绝不标为独立答对。
		const viewedBefore = classifyAttemptFeedback(makeAttempt({ correct: true, assistance: "none" }), {
			viewedSolutionBeforeSubmit: true,
		});
		assert.equal(viewedBefore.countsAsIndependent, false);
		assert.match(viewedBefore.badge, /看过解析/);

		const serverSolution = classifyAttemptFeedback(makeAttempt({ correct: true, assistance: "solution" }));
		assert.equal(serverSolution.countsAsIndependent, false);

		const repeatCorrect = classifyAttemptFeedback(makeAttempt({ correct: true, assistance: "repeat" }));
		assert.equal(repeatCorrect.countsAsIndependent, false);
		assert.match(repeatCorrect.badge, /重做/);
		assert.match(repeatCorrect.summary, /重做/);
		assert.doesNotMatch(`${repeatCorrect.badge}${repeatCorrect.summary}`, /查看.*解法|使用.*提示/);
		assert.equal(isGradedAttempt(makeAttempt({ assistance: "repeat" })), true);

		const wrong = classifyAttemptFeedback(makeAttempt({ correct: false, choice: 0, answer: 1 }));
		assert.equal(wrong.countsAsIndependent, false);
		assert.equal(wrong.tone, "stuck");
	});

	it("matches offline answers conservatively and never guesses on ambiguous or missing answers", () => {
		const opts = [
			{ label: "A", text: "割线长度" },
			{ label: "B", text: "切线斜率" },
			{ label: "C", text: "函数极值" },
		];
		assert.equal(resolveOfflineOptionIndex("B", opts), 1);
		assert.equal(resolveOfflineOptionIndex("B.", opts), 1);
		assert.equal(resolveOfflineOptionIndex("B、", opts), 1);
		assert.equal(resolveOfflineOptionIndex("答案：C", opts), 2);
		assert.equal(resolveOfflineOptionIndex("答案：Ｂ", opts), 1);
		assert.equal(resolveOfflineOptionIndex("（B）", opts), 1);
		assert.equal(resolveOfflineOptionIndex("2", opts), 1);
		assert.equal(resolveOfflineOptionIndex("切线斜率", opts), 1);
		assert.equal(resolveOfflineOptionIndex("B. 切线斜率", opts), 1);

		const custom = [
			{ label: "甲", text: "割线长度" },
			{ label: "乙", text: "切线斜率" },
		];
		assert.equal(resolveOfflineOptionIndex("乙.", custom), 1);
		assert.equal(resolveOfflineOptionIndex("答案：乙", custom), 1);

		// 反例：无答案、普通英文词（不能把 Apple 误判为 A）、超界序号、冲突与松尾均返回 null。
		assert.equal(resolveOfflineOptionIndex(undefined, opts), null);
		assert.equal(resolveOfflineOptionIndex("", opts), null);
		assert.equal(resolveOfflineOptionIndex("Apple", opts), null);
		assert.equal(resolveOfflineOptionIndex("9", opts), null);
		assert.equal(resolveOfflineOptionIndex("见解析", opts), null);
		assert.equal(resolveOfflineOptionIndex("B. 无关说明", opts), null);
		assert.equal(resolveOfflineOptionIndex("1", [{ label: "A", text: "2" }, { label: "B", text: "1" }]), null);
		assert.equal(resolveOfflineOptionIndex("B", [{ label: "A", text: "B" }, { label: "B", text: "C" }]), null);
		assert.equal(resolveOfflineOptionIndex("甲、切线斜率", custom), null);
	});

	it("validates server responses strictly in submitQuizEvidence", async () => {
		const target = buildChatQuizTarget("c1", "tc1", 0)!;
		const viewedOnChoice = await submitQuizEvidence(buildQuizEvidencePayload(target, 0), {
			fetchImpl: async () => Response.json({ viewed: true }),
		});
		assert.equal(viewedOnChoice.status, "error");

		const viewedOnNull = await submitQuizEvidence(buildQuizEvidencePayload(target, null), {
			fetchImpl: async () => Response.json({ viewed: true }),
		});
		assert.deepEqual(viewedOnNull, { status: "viewed" });

		const ungraded = await submitQuizEvidence(buildQuizEvidencePayload(target, 0), {
			fetchImpl: async () => Response.json({ ungraded: true }),
		});
		assert.deepEqual(ungraded, { status: "ungraded" });

		const serverError = await submitQuizEvidence(buildQuizEvidencePayload(target, 0), {
			fetchImpl: async () => Response.json({ error: "题目不存在" }, { status: 404 }),
		});
		assert.deepEqual(serverError, { status: "error", error: "题目不存在" });

		// 真实改选契约：409 + {error, questionId} 转为 conflict，供界面给原题重练链接。
		const conflict = await submitQuizEvidence(buildQuizEvidencePayload(target, 1), {
			fetchImpl: async () => Response.json({ error: "这道题此前已提交过，请到复习页重做原题。", questionId: "q_real_1" }, { status: 409 }),
		});
		assert.deepEqual(conflict, {
			status: "conflict",
			error: "这道题此前已提交过，请到复习页重做原题。",
			questionId: "q_real_1",
		});

		// 反例：409 缺少 questionId 或查看解析响应当了旧判分，都不能冒充新结果。
		const conflictWithoutId = await submitQuizEvidence(buildQuizEvidencePayload(target, 1), {
			fetchImpl: async () => Response.json({ error: "已提交", questionId: "  " }, { status: 409 }),
		});
		assert.deepEqual(conflictWithoutId, { status: "error", error: "已提交" });
		const staleAttemptOnView = await submitQuizEvidence(buildQuizEvidencePayload(target, null), {
			fetchImpl: async () => Response.json({ attempt: makeAttempt({ choice: 0 }) }),
		});
		assert.equal(staleAttemptOnView.status, "error");
	});
});

describe("HandbookReader quiz evidence integration", () => {
	it("submits handbook quiz with 0-based choice, no answer field, and renders feedback plus practice/mistakes links", async () => {
		const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
		const dom = await mountInDom({
			fetchImpl: async (input, init) => {
				calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
				return Response.json({ attempt: makeAttempt({ choice: 1, answer: 1, correct: true, assistance: "none" }) });
			},
		});
		try {
			await dom.render(<HandbookReader initial={makeHandbook()} />);
			const optionB = findButton(dom.rootEl, /切线斜率/);
			assert.match(optionB.className, /\bmin-h-11\b/);
			await click(optionB);

			const reasoningInput = dom.rootEl.querySelector('input[aria-label="作答思路（选填）"]') as HTMLInputElement;
			await typeInput(reasoningInput, "导数就是切线斜率");

			await click(findButton(dom.rootEl, /提交作答/));

			assert.equal(calls.length, 1);
			assert.equal(calls[0]!.url, QUIZ_EVIDENCE_ENDPOINT);
			assert.deepEqual(calls[0]!.body, {
				source: "handbook",
				handbookId: "hb_demo_1",
				chapterId: "ch_1",
				blockId: "blk_quiz_1",
				choice: 1,
				reasoning: "导数就是切线斜率",
			});
			assert.equal("answer" in calls[0]!.body, false);

			assert.match(dom.rootEl.textContent ?? "", /独立答对/);
			assert.match(dom.rootEl.textContent ?? "", /服务端权威解析/);
			const links = [...dom.rootEl.querySelectorAll('[data-testid="quiz-evidence-status"] a')].map((a) => a.getAttribute("href"));
			assert.ok(links.includes(PRACTICE_ENTRY_HREF));
			assert.ok(links.includes(MISTAKES_ENTRY_HREF));
			assert.equal(MISTAKES_ENTRY_HREF, "/mistakes");
			assert.ok(!links.includes("/memory"));
			assert.match(dom.rootEl.querySelector('[data-testid="quiz-evidence-status"]')?.textContent ?? "", /查看错题本/);
			const retryLink = findLink(dom.rootEl, /重做本题/);
			assert.equal(retryLink.getAttribute("href"), buildReviewQuestionHref("q_1"));
			assert.match(retryLink.className, /\bmin-h-11\b/);
		} finally {
			await dom.cleanup();
		}
	});

	it("sends choice:null when viewing explanation before answering and refuses to mark subsequent retry as independent", async () => {
		const calls: Array<Record<string, unknown>> = [];
		const dom = await mountInDom({
			fetchImpl: async (_input, init) => {
				const body = JSON.parse(String(init?.body ?? "{}"));
				calls.push(body);
				if (body.choice === null) return Response.json({ viewed: true });
				// 故意返回 assistance:"none" 检验前端双重防线：先看解析后再答绝不标独立。
				return Response.json({ attempt: makeAttempt({ choice: 1, answer: 1, correct: true, assistance: "none" }) });
			},
		});
		try {
			await dom.render(<HandbookReader initial={makeHandbook()} />);
			await click(findButton(dom.rootEl, /先看解析/));
			assert.equal(calls.length, 1);
			assert.deepEqual(calls[0], {
				source: "handbook",
				handbookId: "hb_demo_1",
				chapterId: "ch_1",
				blockId: "blk_quiz_1",
				choice: null,
			});
			assert.match(dom.rootEl.textContent ?? "", /已记录查看解析/);

			// 收起再展开不应重复发 choice:null。
			await click(findButton(dom.rootEl, /收起解析/));
			await click(findButton(dom.rootEl, /查看解析/));
			assert.equal(calls.length, 1);

			// 选中正确答案并提交：必须显示“看过解析后答对”，不能显示“独立答对”。
			await click(findButton(dom.rootEl, /切线斜率/));
			await click(findButton(dom.rootEl, /提交作答/));
			assert.equal(calls.length, 2);
			assert.equal(calls[1]!.choice, 1);
			const badge = dom.rootEl.querySelector('[data-testid="quiz-feedback-badge"]')?.textContent ?? "";
			assert.match(badge, /看过解析后答对/);
			assert.doesNotMatch(badge, /^独立答对$/);
		} finally {
			await dom.cleanup();
		}
	});

	it("preserves ungraded offline display and never guesses or claims recorded for answerless quizzes", async () => {
		const dom = await mountInDom({
			fetchImpl: async () => Response.json({ ungraded: true }),
		});
		try {
			await dom.render(
				<HandbookReader
					initial={makeHandbook({
						block: { answer: undefined, explanation: undefined },
					})}
				/>,
			);
			await click(findButton(dom.rootEl, /割线长度/));
			await click(findButton(dom.rootEl, /提交作答/));

			const text = dom.rootEl.textContent ?? "";
			assert.match(text, /未记入学习证据/);
			assert.match(text, /未附参考答案或解析/);
			assert.equal(dom.rootEl.querySelector('[data-testid="quiz-feedback-badge"]'), null);
			assert.equal(dom.rootEl.querySelector('[data-testid="quiz-offline-badge"]'), null);
			assert.doesNotMatch(text, /已作为独立作答记入|选对了/);
		} finally {
			await dom.cleanup();
		}
	});

	it("handles the real 409 contract without showing the old score and still allows viewing the explanation", async () => {
		const calls: Array<Record<string, unknown>> = [];
		const oldAttempt = makeAttempt({
			id: "att_old",
			questionId: "q/hb 1",
			choice: 1,
			answer: 2,
			correct: false,
			explanation: "旧成绩解析不应冒充新结果",
		});
		const dom = await mountInDom({
			fetchImpl: async (_input, init) => {
				const body = JSON.parse(String(init?.body ?? "{}"));
				calls.push(body);
				if (body.choice === null) return Response.json({ viewed: true });
				if (body.choice === oldAttempt.choice) return Response.json({ attempt: oldAttempt });
				return Response.json({ error: "这道题此前已提交过，请到复习页重做原题。", questionId: oldAttempt.questionId }, { status: 409 });
			},
		});
		try {
			await dom.render(<HandbookReader initial={makeHandbook()} />);
			await click(findButton(dom.rootEl, /切线斜率/));
			await click(findButton(dom.rootEl, /提交作答/));
			assert.match(dom.rootEl.textContent ?? "", /旧成绩解析不应冒充新结果/);
			const encodedHref = buildReviewQuestionHref(oldAttempt.questionId);
			assert.equal(encodedHref, "/review?question=q%2Fhb%201");
			assert.equal(findLink(dom.rootEl, /重做本题/).getAttribute("href"), encodedHref);

			// 收起解析后改选另一项走真实 409：不展示旧判分，并给出原题重练链接。
			await click(findButton(dom.rootEl, /收起解析/));
			await click(findButton(dom.rootEl, /函数极值/));
			await click(findButton(dom.rootEl, /提交作答/));
			assert.equal(calls.at(-1)?.choice, 2);
			const alert = dom.rootEl.querySelector('[role="alert"]');
			assert.match(alert?.textContent ?? "", /此前已提交过/);
			const conflictLinks = [...dom.rootEl.querySelectorAll(`a[href="${encodedHref}"]`)];
			assert.equal(conflictLinks.length, 1);
			assert.ok(alert?.contains(conflictLinks[0]!));
			assert.match(conflictLinks[0]!.textContent ?? "", /去复习页重做原题/);
			assert.equal([...dom.rootEl.querySelectorAll("a")].some((link) => /重做本题/.test(link.textContent ?? "")), false);
			assert.equal(dom.rootEl.querySelector('[data-testid="quiz-feedback-badge"]'), null);
			assert.doesNotMatch(dom.rootEl.textContent ?? "", /旧成绩解析不应冒充新结果|回答有误|已作为独立作答/);

			// 已知冲突后再次点击提交必须被锁定；改选也不应把错误文案与恢复入口拆开。
			const conflictCallCount = calls.length;
			const lockedSubmit = findButton(dom.rootEl, /提交作答/);
			assert.equal(lockedSubmit.disabled, true);
			await click(lockedSubmit);
			assert.equal(calls.length, conflictCallCount);
			await click(findButton(dom.rootEl, /割线长度/));
			assert.match(dom.rootEl.querySelector('[role="alert"]')?.textContent ?? "", /此前已提交过/);
			assert.equal(dom.rootEl.querySelectorAll(`a[href="${encodedHref}"]`).length, 1);

			// 409 之后第一次查看解析：choice:null 仅回 viewed:true，错误消失且不卡死。
			await click(findButton(dom.rootEl, /查看解析/));
			assert.equal(calls.at(-1)?.choice, null);
			assert.equal(dom.rootEl.querySelector('[role="alert"]'), null);
			assert.match(dom.rootEl.querySelector('[data-testid="quiz-viewed-notice"]')?.textContent ?? "", /已记录查看解析/);
			assert.ok(dom.rootEl.querySelector('[data-testid="quiz-explanation-panel"]'));
			assert.equal(dom.rootEl.querySelector('[data-testid="quiz-feedback-badge"]'), null);
			const actionReviewLinks = [...dom.rootEl.querySelectorAll(`a[href="${encodedHref}"]`)];
			assert.equal(actionReviewLinks.length, 1);
			assert.match(actionReviewLinks[0]!.textContent ?? "", /重做本题/);
			const stillLockedSubmit = findButton(dom.rootEl, /提交作答/);
			assert.equal(stillLockedSubmit.disabled, true);
			const callsAfterViewed = calls.length;
			await click(stillLockedSubmit);
			assert.equal(calls.length, callsAfterViewed);
		} finally {
			await dom.cleanup();
		}
	});

	it("blocks double submit and unlocks/ignores stale response when switching handbook context", async () => {
		let resolveFirst!: (res: Response) => void;
		let callCount = 0;
		const abortedSignals: boolean[] = [];
		const dom = await mountInDom({
			fetchImpl: (_input, init) => {
				callCount += 1;
				const currentCall = callCount;
				const signal = init?.signal;
				if (currentCall === 1) {
					return new Promise<Response>((resolve) => {
						signal?.addEventListener("abort", () => {
							abortedSignals.push(true);
						});
						resolveFirst = resolve;
					});
				}
				return Promise.resolve(
					Response.json({ attempt: makeAttempt({ id: "att_2", choice: 0, answer: 0, correct: true, explanation: "新讲义解析" }) }),
				);
			},
		});
		try {
			await dom.render(<HandbookReader initial={makeHandbook({ id: "hb_first" })} />);
			await click(findButton(dom.rootEl, /切线斜率/));
			const submitBtn = findButton(dom.rootEl, /提交作答/);

			// 同一次提交未完成前连续触发两次，只能发出 1 个请求。
			await act(async () => {
				submitBtn.click();
				submitBtn.click();
			});
			assert.equal(callCount, 1);

			// 请求在途时切换到另一本讲义：旧请求被中止，新讲义绝不被锁死。
			await dom.render(
				<HandbookReader
					initial={makeHandbook({
						id: "hb_second",
						chapter: { id: "ch_2" },
						block: { id: "blk_quiz_2", question: "第二本讲义的检查题" },
					})}
				/>,
			);
			assert.equal(abortedSignals.length, 1);

			// 即使旧请求随后 resolve，也不能污染新讲义页面。
			await act(async () => {
				resolveFirst(Response.json({ attempt: makeAttempt({ explanation: "陈旧响应不应出现" }) }));
				await Promise.resolve();
			});
			assert.doesNotMatch(dom.rootEl.textContent ?? "", /陈旧响应不应出现/);

			// 新讲义可以正常选择并提交，没有残留锁定。
			await click(findButton(dom.rootEl, /割线长度/));
			await click(findButton(dom.rootEl, /提交作答/));
			assert.equal(callCount, 2);
			assert.match(dom.rootEl.textContent ?? "", /新讲义解析/);
		} finally {
			await dom.cleanup();
		}
	});

	it("skips network submission when chapter id is invalid and degrades honestly to local check", async () => {
		let fetchCalls = 0;
		const dom = await mountInDom({
			fetchImpl: async () => {
				fetchCalls += 1;
				return Response.json({ ungraded: true });
			},
		});
		try {
			await dom.render(<HandbookReader initial={makeHandbook({ chapter: { id: "   " } })} />);
			await click(findButton(dom.rootEl, /切线斜率/));
			await click(findButton(dom.rootEl, /提交作答/));
			assert.equal(fetchCalls, 0);
			assert.match(dom.rootEl.textContent ?? "", /未记入学习证据/);
			assert.match(dom.rootEl.textContent ?? "", /本地解析：导数对应切线斜率/);
		} finally {
			await dom.cleanup();
		}
	});
});

describe("StudyUiCard quiz evidence integration", () => {
	it("keeps a reference-only quiz answer hidden until the learner requests it, without grading", async () => {
		const tree = <StudyUiCard part={makeStudyUiPart({
			blocks: [{ type: "quiz", question: "2+2?", answer: "4（参考数值）", explanation: "计算过程：两个二相加。" }],
		})} />;
		const { renderToString } = await import("react-dom/server");
		const ssr = renderToString(tree);
		assert.match(ssr, /本题为自查，不计入学习证据/);
		assert.doesNotMatch(ssr, /4（参考数值）|计算过程|提交作答/);
		for (const pathname of ["/chat/new", "/chat/chat_reference_only"]) {
			const calls: unknown[] = [];
			const dom = await mountInDom({
				pathname,
				fetchImpl: async (_input, init) => {
					calls.push(JSON.parse(String(init?.body ?? "{}")));
					return Response.json({ ungraded: true });
				},
			});
			try {
				await dom.render(tree);
				const initial = dom.rootEl.textContent ?? "";
				assert.match(initial, /2\+2\?/);
				assert.match(initial, /本题为自查，不计入学习证据/);
				assert.doesNotMatch(initial, /4（参考数值）|计算过程|提交作答/);
				assert.equal(dom.rootEl.querySelector('[data-testid="study-ui-quiz-block"] button[aria-pressed]'), null);
				assert.deepEqual(calls, []);
				await click(findButton(dom.rootEl, /先看解析/));
				assert.match(dom.rootEl.textContent ?? "", /参考答案：4（参考数值）/);
				assert.match(dom.rootEl.textContent ?? "", /计算过程：两个二相加/);
				assert.doesNotMatch(dom.rootEl.textContent ?? "", /已记录查看解析|提交作答/);
				assert.equal(dom.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]'), null);
				assert.deepEqual(calls, pathname === "/chat/new" ? [] : [
					{ source: "chat", chatId: "chat_reference_only", toolCallId: "tc_study_1", blockIndex: 0, choice: null },
				]);
			} finally {
				await dom.cleanup();
			}
		}
	});

	it("degrades conflicting legacy choices without exposing explanation before explicit click or presenting a grading button", async () => {
		const calls: unknown[] = [];
		const dom = await mountInDom({
			pathname: "/chat/chat_conflicting_quiz",
			fetchImpl: async (_input, init) => {
				calls.push(JSON.parse(String(init?.body ?? "{}")));
				return Response.json({ ungraded: true });
			},
		});
		try {
			await dom.render(<StudyUiCard part={makeStudyUiPart({
				blocks: [
					{ type: "explain", body: "已有正文保留。" },
					{ type: "quiz", question: "中点小于目标去哪边？", options: [
						JSON.stringify({ label: "右半段", value: "B" }),
						JSON.stringify({ label: "左半段", value: "A" }),
					], answer: "B", explanation: "独立解析：应排除左半段。" },
				],
			})} />);
			const initial = dom.rootEl.textContent ?? "";
			assert.match(initial, /已有正文保留/);
			assert.match(initial, /中点小于目标去哪边/);
			assert.match(initial, /本题没有可判分的选项，不计入学习证据/);
			assert.doesNotMatch(initial, /独立解析|参考答案：|提交作答|value/);
			assert.equal(dom.rootEl.querySelector('[data-testid="study-ui-quiz-block"] button[aria-pressed]'), null);
			assert.deepEqual(calls, []);
			await click(findButton(dom.rootEl, /先看解析/));
			assert.match(dom.rootEl.textContent ?? "", /独立解析：应排除左半段/);
			assert.doesNotMatch(dom.rootEl.textContent ?? "", /参考答案：|已记录查看解析/);
			assert.equal(dom.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]'), null);
			assert.deepEqual(calls, [{ source: "chat", chatId: "chat_conflicting_quiz", toolCallId: "tc_study_1", blockIndex: 1, choice: null }]);
		} finally {
			await dom.cleanup();
		}
	});

	it("submits chat quiz with real chatId from ChatActionsContext, 0-based blockIndex and choice, and no answer", async () => {
		const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
		const dom = await mountInDom({
			pathname: "/chat/ignored-by-context",
			fetchImpl: async (input, init) => {
				calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
				return Response.json({ attempt: makeAttempt({ choice: 0, answer: 1, correct: false, error: "混淆了面积与斜率" }) });
			},
		});
		try {
			await dom.render(
				<ChatActionsContext.Provider
					value={{ chatId: "chat_real_1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
				>
					<StudyUiCard part={makeStudyUiPart()} />
				</ChatActionsContext.Provider>,
			);
			await click(findButton(dom.rootEl, /面积/));
			const reasoningInput = dom.rootEl.querySelector('input[aria-label="作答思路（选填）"]') as HTMLInputElement;
			await typeInput(reasoningInput, "我以为斜率就是面积");
			await click(findButton(dom.rootEl, /提交作答/));

			assert.equal(calls.length, 1);
			assert.equal(calls[0]!.url, QUIZ_EVIDENCE_ENDPOINT);
			assert.deepEqual(calls[0]!.body, {
				source: "chat",
				chatId: "chat_real_1",
				toolCallId: "tc_study_1",
				blockIndex: 1,
				choice: 0,
				reasoning: "我以为斜率就是面积",
			});
			assert.equal("answer" in calls[0]!.body, false);

			const text = dom.rootEl.textContent ?? "";
			assert.match(text, /回答有误/);
			assert.match(text, /混淆了面积与斜率/);
			const links = [...dom.rootEl.querySelectorAll('[data-testid="study-ui-quiz-evidence-status"] a')].map((a) => a.getAttribute("href"));
			assert.ok(links.includes(PRACTICE_ENTRY_HREF));
			assert.ok(links.includes(MISTAKES_ENTRY_HREF));
			assert.ok(!links.includes("/memory"));
			assert.equal(findLink(dom.rootEl, /重做本题/).getAttribute("href"), buildReviewQuestionHref("q_1"));
		} finally {
			await dom.cleanup();
		}
	});

	it("falls back to /chat/[id] pathname when ChatActionsContext is absent and refuses /chat/new", async () => {
		const calls: Array<Record<string, unknown>> = [];
		const domOnRealChat = await mountInDom({
			pathname: "/chat/chat_from_url_9",
			fetchImpl: async (_input, init) => {
				calls.push(JSON.parse(String(init?.body ?? "{}")));
				return Response.json({ viewed: true });
			},
		});
		try {
			await domOnRealChat.render(<StudyUiCard part={makeStudyUiPart()} />);
			await click(findButton(domOnRealChat.rootEl, /先看解析/));
			assert.equal(calls.length, 1);
			assert.deepEqual(calls[0], {
				source: "chat",
				chatId: "chat_from_url_9",
				toolCallId: "tc_study_1",
				blockIndex: 1,
				choice: null,
			});
			assert.match(domOnRealChat.rootEl.querySelector('[data-testid="study-ui-quiz-viewed-notice"]')?.textContent ?? "", /已记录查看解析/);
			assert.equal(domOnRealChat.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]'), null);
		} finally {
			await domOnRealChat.cleanup();
		}

		// 反例：在 /chat/new 草稿页无真实 chatId，绝不编造 chatId，也不发请求。
		let draftCalls = 0;
		const domOnDraft = await mountInDom({
			pathname: "/chat/new",
			fetchImpl: async () => {
				draftCalls += 1;
				return Response.json({ ungraded: true });
			},
		});
		try {
			await domOnDraft.render(<StudyUiCard part={makeStudyUiPart()} />);
			await click(findButton(domOnDraft.rootEl, /切线斜率/));
			await click(findButton(domOnDraft.rootEl, /提交作答/));
			assert.equal(draftCalls, 0);
			const text = domOnDraft.rootEl.textContent ?? "";
			assert.match(text, /未记入学习证据/);
			assert.match(text, /本地解析：割线逼近切线/);

			// 未入档的本地题仍可在原位重做自检，不伪造网络请求。
			await click(findButton(domOnDraft.rootEl, /重做本题/));
			assert.equal(findButton(domOnDraft.rootEl, /切线斜率/).getAttribute("aria-pressed"), "false");
			assert.equal(domOnDraft.rootEl.querySelector('[data-testid="study-ui-quiz-offline-notice"]'), null);
			await click(findButton(domOnDraft.rootEl, /切线斜率/));
			await click(findButton(domOnDraft.rootEl, /提交作答/));
			assert.equal(draftCalls, 0);
			assert.match(domOnDraft.rootEl.textContent ?? "", /本地解析：割线逼近切线/);
		} finally {
			await domOnDraft.cleanup();
		}
	});

	it("keeps explanation available on server error without claiming recorded, and prevents independent credit after retry", async () => {
		let step = 0;
		const dom = await mountInDom({
			fetchImpl: async (_input, init) => {
				step += 1;
				const body = JSON.parse(String(init?.body ?? "{}"));
				if (step === 1) {
					return Response.json({ error: "服务暂时不可用" }, { status: 503 });
				}
				return Response.json({
					attempt: makeAttempt({
						choice: Number(body.choice),
						answer: 1,
						correct: true,
						assistance: "none",
					}),
				});
			},
		});
		try {
			await dom.render(
				<ChatActionsContext.Provider
					value={{ chatId: "chat_err_1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
				>
					<StudyUiCard part={makeStudyUiPart()} />
				</ChatActionsContext.Provider>,
			);

			// 未选先看解析遇到服务端 503：报错且不声称已记录，但本地解析依然可见。
			await click(findButton(dom.rootEl, /先看解析/));
			assert.match(dom.rootEl.querySelector('[role="alert"]')?.textContent ?? "", /服务暂时不可用/);
			assert.match(dom.rootEl.textContent ?? "", /本地解析：割线逼近切线/);

			// 接着选择正确答案并提交：因之前已展开看过解析，再次提交绝不能标为独立答对。
			await click(findButton(dom.rootEl, /切线斜率/));
			await click(findButton(dom.rootEl, /提交作答/));
			const badge = dom.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]')?.textContent ?? "";
			assert.match(badge, /看过解析后答对/);
		} finally {
			await dom.cleanup();
		}
	});

	it("deduplicates same-choice submission, locks 409 resubmission, and never displays a mismatched old attempt as the new result", async () => {
		const oldAttempt = makeAttempt({ id: "att_chat_old", questionId: "q_chat_1", choice: 0, answer: 1, correct: false, explanation: "旧成绩解析不应显示" });
		const calls: Array<Record<string, unknown>> = [];
		const dom = await mountInDom({
			fetchImpl: async (_input, init) => {
				const body = JSON.parse(String(init?.body ?? "{}"));
				calls.push(body);
				if (body.choice === oldAttempt.choice) return Response.json({ attempt: oldAttempt });
				return Response.json({ error: "这道题此前已提交过，请到复习页重做原题。", questionId: oldAttempt.questionId }, { status: 409 });
			},
		});
		try {
			await dom.render(
				<ChatActionsContext.Provider
					value={{ chatId: "chat_contract_1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
				>
					<StudyUiCard part={makeStudyUiPart()} />
				</ChatActionsContext.Provider>,
			);
			await click(findButton(dom.rootEl, /面积/));
			await click(findButton(dom.rootEl, /提交作答/));
			assert.match(dom.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]')?.textContent ?? "", /回答有误/);
			assert.equal(findLink(dom.rootEl, /重做本题/).getAttribute("href"), "/review?question=q_chat_1");

			// 同一选择重复提交：服务端回之前的 attempt，不报错。
			await click(findButton(dom.rootEl, /重新提交/));
			assert.equal(calls.length, 2);
			assert.equal(calls[1]?.choice, 0);
			assert.equal(dom.rootEl.querySelector('[role="alert"]'), null);
			assert.ok(dom.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]'));

			// 改选另一项：真实 409 不展示旧成绩；唯一重练链接在警告里，提交被锁定。
			await click(findButton(dom.rootEl, /切线斜率/));
			await click(findButton(dom.rootEl, /提交作答/));
			assert.equal(calls.at(-1)?.choice, 1);
			const alert = dom.rootEl.querySelector('[role="alert"]');
			assert.match(alert?.textContent ?? "", /此前已提交过/);
			assert.equal(dom.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]'), null);
			const conflictLinks = [...dom.rootEl.querySelectorAll('a[href="/review?question=q_chat_1"]')];
			assert.equal(conflictLinks.length, 1);
			assert.ok(alert?.contains(conflictLinks[0]!));
			assert.match(conflictLinks[0]!.textContent ?? "", /去复习页重做原题/);
			assert.equal([...dom.rootEl.querySelectorAll("a")].some((link) => /重做本题/.test(link.textContent ?? "")), false);

			// 已知冲突后再次点击提交不能重复撞 409，改选也不能把错误与恢复入口拆散。
			const conflictCallCount = calls.length;
			const lockedSubmit = findButton(dom.rootEl, /提交作答/);
			assert.equal(lockedSubmit.disabled, true);
			await click(lockedSubmit);
			assert.equal(calls.length, conflictCallCount);
			assert.equal(calls.at(-1)?.choice, 1);
			await click(findButton(dom.rootEl, /面积/));
			assert.match(dom.rootEl.querySelector('[role="alert"]')?.textContent ?? "", /此前已提交过/);
			assert.equal(dom.rootEl.querySelectorAll('a[href="/review?question=q_chat_1"]').length, 1);
			assert.equal(findButton(dom.rootEl, /提交作答/).disabled, true);
		} finally {
			await dom.cleanup();
		}

		// 旧后端/异常响应返回错配旧记录时，也绝不把旧成绩当成新结果展示。
		const mismatchCalls: Array<Record<string, unknown>> = [];
		const mismatchDom = await mountInDom({
			fetchImpl: async (_input, init) => {
				const body = JSON.parse(String(init?.body ?? "{}"));
				mismatchCalls.push(body);
				return Response.json({ attempt: oldAttempt });
			},
		});
		try {
			await mismatchDom.render(
				<ChatActionsContext.Provider
					value={{ chatId: "chat_mismatch_1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
				>
					<StudyUiCard part={makeStudyUiPart()} />
				</ChatActionsContext.Provider>,
			);
			await click(findButton(mismatchDom.rootEl, /切线斜率/));
			await click(findButton(mismatchDom.rootEl, /提交作答/));
			assert.equal(mismatchCalls.length, 1);
			assert.equal(mismatchCalls[0]?.choice, 1);
			const alert = mismatchDom.rootEl.querySelector('[role="alert"]');
			assert.match(alert?.textContent ?? "", /此前已按其他选项提交过/);
			assert.equal(mismatchDom.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]'), null);
			assert.doesNotMatch(mismatchDom.rootEl.textContent ?? "", /旧成绩解析不应显示|回答有误|已作为独立作答/);
			const mismatchLinks = [...mismatchDom.rootEl.querySelectorAll('a[href="/review?question=q_chat_1"]')];
			assert.equal(mismatchLinks.length, 1);
			assert.ok(alert?.contains(mismatchLinks[0]!));
			assert.equal([...mismatchDom.rootEl.querySelectorAll("a")].some((link) => /重做本题/.test(link.textContent ?? "")), false);
			const lockedSubmit = findButton(mismatchDom.rootEl, /提交作答/);
			assert.equal(lockedSubmit.disabled, true);
			await click(lockedSubmit);
			assert.equal(mismatchCalls.length, 1);
		} finally {
			await mismatchDom.cleanup();
		}
	});

	it("resets lock and drops stale response when switching chatId or toolCallId mid-request", async () => {
		let resolveFirst!: (res: Response) => void;
		let callCount = 0;
		const dom = await mountInDom({
			fetchImpl: () => {
				callCount += 1;
				if (callCount === 1) {
					return new Promise<Response>((resolve) => {
						resolveFirst = resolve;
					});
				}
				return Promise.resolve(
					Response.json({ attempt: makeAttempt({ choice: 1, answer: 1, correct: true, explanation: "会话二判分成功" }) }),
				);
			},
		});
		try {
			await dom.render(
				<ChatActionsContext.Provider
					value={{ chatId: "chat_A", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
				>
					<StudyUiCard part={makeStudyUiPart({ toolCallId: "tc_A" })} />
				</ChatActionsContext.Provider>,
			);
			await click(findButton(dom.rootEl, /面积/));
			await act(async () => {
				findButton(dom.rootEl, /提交作答/).click();
			});
			assert.equal(callCount, 1);

			// 切换到会话 B，旧响应晚到不得污染或锁死会话 B。
			await dom.render(
				<ChatActionsContext.Provider
					value={{ chatId: "chat_B", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
				>
					<StudyUiCard part={makeStudyUiPart({ toolCallId: "tc_B" })} />
				</ChatActionsContext.Provider>,
			);
			await act(async () => {
				resolveFirst(Response.json({ attempt: makeAttempt({ explanation: "会话一陈旧结果" }) }));
				await Promise.resolve();
			});
			assert.doesNotMatch(dom.rootEl.textContent ?? "", /会话一陈旧结果/);

			await click(findButton(dom.rootEl, /切线斜率/));
			await click(findButton(dom.rootEl, /提交作答/));
			assert.equal(callCount, 2);
			assert.match(dom.rootEl.textContent ?? "", /会话二判分成功/);
		} finally {
			await dom.cleanup();
		}
	});

	it("links graded redo to the review question and keeps in-place retry only for ungraded local quizzes", async () => {
		const dom = await mountInDom({
			fetchImpl: async () => Response.json({ attempt: makeAttempt({ choice: 0, answer: 1, correct: false, assistance: "none" }) }),
		});
		try {
			await dom.render(
				<ChatActionsContext.Provider
					value={{ chatId: "chat_retry_1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
				>
					<StudyUiCard part={makeStudyUiPart()} />
				</ChatActionsContext.Provider>,
			);
			await click(findButton(dom.rootEl, /面积/));
			await click(findButton(dom.rootEl, /提交作答/));
			assert.match(dom.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]')?.textContent ?? "", /回答有误/);

			// 已有判分后不再原位重记：改为去复习页沿用 24h repeat 规则重做原题。
			const retryLink = findLink(dom.rootEl, /重做本题/);
			assert.equal(retryLink.getAttribute("href"), "/review?question=q_1");
			assert.equal([...dom.rootEl.querySelectorAll("button")].some((btn) => /重做本题/.test(btn.textContent ?? "")), false);
		} finally {
			await dom.cleanup();
		}

		// 反例：无答案题服务端返回 {ungraded:true}，绝不猜答案也不宣称已记入学习证据，且保留原位重做。
		let ungradedCalls = 0;
		const domAnswerless = await mountInDom({
			fetchImpl: async () => {
				ungradedCalls += 1;
				return Response.json({ ungraded: true });
			},
		});
		try {
			await domAnswerless.render(
				<ChatActionsContext.Provider
					value={{ chatId: "chat_ungraded_1", syncFromServer: async () => {}, sendText: () => {}, openSetup: () => {} }}
				>
					<StudyUiCard
						part={makeStudyUiPart({
							blocks: [
								{
									type: "quiz",
									question: "无标准答案自检题",
									options: ["选项甲", "选项乙"],
								},
							],
						})}
					/>
				</ChatActionsContext.Provider>,
			);
			await click(findButton(domAnswerless.rootEl, /选项甲/));
			await click(findButton(domAnswerless.rootEl, /提交作答/));
			const text = domAnswerless.rootEl.textContent ?? "";
			assert.match(text, /未记入学习证据/);
			assert.match(text, /未附参考答案或解析/);
			assert.equal(domAnswerless.rootEl.querySelector('[data-testid="study-ui-quiz-feedback-badge"]'), null);
			assert.equal(domAnswerless.rootEl.querySelector('[data-testid="study-ui-quiz-offline-badge"]'), null);

			const localRetry = findButton(domAnswerless.rootEl, /重做本题/);
			await click(localRetry);
			assert.equal(domAnswerless.rootEl.querySelector('[data-testid="study-ui-quiz-offline-badge"]'), null);
			assert.equal(findButton(domAnswerless.rootEl, /选项甲/).getAttribute("aria-pressed"), "false");
			await click(findButton(domAnswerless.rootEl, /选项乙/));
			await click(findButton(domAnswerless.rootEl, /提交作答/));
			assert.equal(ungradedCalls, 2);
		} finally {
			await domAnswerless.cleanup();
		}
	});
});

describe("HandbookReader chapter generation control", () => {
	it("opens an unfinished handbook without starting requests and pauses at a saved chapter boundary", async () => {
		const original = makeHandbook();
		const outline = [...original.outline, { title: "第二章", goal: "第二章目标" }, { title: "第三章", goal: "第三章目标" }];
		const partial: HandbookRecord = { ...original, status: "writing", outline };
		const second = { ...original.chapters[0]!, id: "ch_2", index: 1, title: "第二章" };
		const third = { ...second, id: "ch_3", index: 2, title: "第三章" };
		const requests: Array<(value: Response) => void> = [];
		const dom = await mountInDom({
			fetchImpl: async (input) => {
				assert.equal(String(input), `/api/huoran/handbooks/${partial.id}/chapters`);
				return new Promise<Response>(resolve => requests.push(resolve));
			},
		});
		try {
			await dom.render(<HandbookReader initial={partial} />);
			assert.equal(requests.length, 0);
			await click(findButton(dom.rootEl, /继续写作/));
			assert.equal(requests.length, 1);
			await click(findButton(dom.rootEl, /暂停写作/));
			assert.match(dom.rootEl.textContent ?? "", /本章完成后暂停/);
			const saved: HandbookRecord = { ...partial, chapters: [...partial.chapters, second] };
			await act(async () => requests[0]!(Response.json({ handbook: saved, added: true })));
			assert.equal(requests.length, 1);
			assert.match(dom.rootEl.textContent ?? "", /已暂停/);
			assert.ok(dom.rootEl.querySelector("#chapter-1"));

			// A reopened partial record is read-only until the student resumes.
			await dom.render(<HandbookReader key="reopen" initial={saved} />);
			assert.equal(requests.length, 1);
			await click(findButton(dom.rootEl, /继续写作/));
			assert.equal(requests.length, 2);
			await act(async () => requests[1]!(Response.json({
				handbook: { ...saved, status: "ready", chapters: [...saved.chapters, third] },
				added: true,
			})));
			assert.equal(requests.length, 2);
			assert.ok(dom.rootEl.querySelector("#chapter-2"));
			assert.ok(![...dom.rootEl.querySelectorAll("button")].some(button => /暂停写作|继续写作/.test(button.textContent ?? "")));
		} finally {
			await dom.cleanup();
		}
	});
});

describe("StudyUiCard interactive whiteboard", () => {
	it("steps through the existing lesson, sends one scoped request, retains refusal drafts, and marks a consulted retell", async () => {
		const dom = await mountInDom({
			pathname: "/chat/chat_whiteboard",
			fetchImpl: async (_input, init) => {
				const body=JSON.parse(String(init?.body??"{}"));
				assert.equal(body.hintRequested,true);
				assert.equal(body.choice,null);
				return Response.json({viewed:true});
			},
		});
		const sent: string[] = [];
		let accept = false;
		let resolveSubmission: ((accepted: boolean) => void) | undefined;
		const lesson = makeStudyUiPart({
			blocks: [
				{ type: "explain", title: "链式法则", body: "每层的局部导数相乘。" },
				{ type: "quiz", question: "梯度何时变小？", options: ["条件甲", "条件乙"], answer: "B", explanation: "HIDDEN_ANSWER" },
			],
		});
		try {
			await dom.render(
				<ChatActionsContext.Provider value={{
					chatId: "chat_whiteboard",
					syncFromServer: async () => {},
					sendText: () => { assert.fail("unexpected legacy submit"); },
					submitArtifactText: async (text, beforeSend) => {
						if (beforeSend && !await beforeSend()) return false;
						sent.push(text);
						if (accept) return true;
						return new Promise<boolean>(resolve => { resolveSubmission = resolve; });
					},
					openSetup: () => {},
				}}>
					<StudyUiCard part={lesson} />
				</ChatActionsContext.Provider>,
			);
			const boardModule = (index: number) => dom.rootEl.querySelector(`[data-board-module="${index}"]`)!;
			await click(findButton(dom.rootEl,/进入板书/));
			assert.ok(!boardModule(0).classList.contains("hidden"));
			assert.ok(boardModule(1).classList.contains("hidden"));
			await click(findButton(dom.rootEl,/下一页/));
			assert.ok(boardModule(0).classList.contains("hidden"));
			assert.ok(!boardModule(1).classList.contains("hidden"));
			assert.equal(sent.length,0);
			await click(findButton(dom.rootEl,/问本页/));
			const send = findButton(dom.rootEl,/请导师讲一下/);
			await click(send);
			await click(send);
			assert.equal(sent.length,1);
			assert.match(sent[0]!,/"module":2/);
			assert.doesNotMatch(sent[0]!,/HIDDEN_ANSWER|"answer"/);
			await act(async () => resolveSubmission?.(false));
			assert.match(dom.rootEl.textContent ?? "",/未确认发送成功/);
			assert.ok(dom.rootEl.querySelector('[data-testid="whiteboard-ask"]'));
			accept = true;
			await click(findButton(dom.rootEl,/请导师讲一下/));
			assert.equal(sent.length,2);
			assert.equal(dom.rootEl.querySelector('[data-testid="whiteboard-ask"]'),null);
			await click(findButton(dom.rootEl,/我来讲一遍/));
			assert.ok(dom.rootEl.querySelector('[data-testid="whiteboard-retell"]'));
			assert.ok(boardModule(0).parentElement?.parentElement?.classList.contains("hidden"));
			assert.equal(findButton(dom.rootEl,/请导师反馈/).disabled,true);
			await click(findButton(dom.rootEl,/回看板书/));
			await click(findButton(dom.rootEl,/我来讲一遍/));
			assert.match(dom.rootEl.textContent ?? "",/已回看板书/);
			assert.equal(sent.length,2);
		} finally { await dom.cleanup(); }
	});
});

describe("whiteboard assistance delivery gate", () => {
	for (const failure of [500, 409, 200]) {
		it(`refuses to dispatch a graded quiz hint without confirmed evidence (HTTP ${failure})`, async () => {
			const dom=await mountInDom({pathname:"/chat/chat_whiteboard_hint_failure",fetchImpl:async (_input,init)=>{
				assert.equal(JSON.parse(String(init?.body)).hintRequested,true);
				return failure === 200 ? Response.json({ungraded:true}) : Response.json({error:"fixture storage failure"},{status:failure});
			}});
			let modelDispatches=0;
			try {
				await dom.render(<ChatActionsContext.Provider value={{chatId:"chat_whiteboard_hint_failure",syncFromServer:async()=>{},sendText:()=>{},openSetup:()=>{},
					submitArtifactText:async(_text,beforeSend)=>{if(beforeSend&&!await beforeSend())return false;modelDispatches++;return true;}
				}}><StudyUiCard part={makeStudyUiPart({blocks:[{type:"quiz",question:"该选哪一项？",options:["甲","乙"],answer:"B"}]})}/></ChatActionsContext.Provider>);
				await click(findButton(dom.rootEl,/进入板书/));await click(findButton(dom.rootEl,/问本页/));await click(findButton(dom.rootEl,/请导师讲一下/));
				assert.equal(modelDispatches,0);
				assert.match(dom.rootEl.textContent??"",/求助未能登记/);
				assert.ok(dom.rootEl.querySelector('[data-testid="whiteboard-ask"]'));
				const saved = JSON.parse(sessionStorage.getItem("lh.whiteboard.chat_whiteboard_hint_failure:tc_study_1") ?? "null");
				assert.equal(saved?.mode, "board");
				assert.equal(saved?.selection?.blockIndex, 0);
			}finally{await dom.cleanup();}
		});
	}
});

describe("whiteboard optional local narration", () => {
	it("does not speak automatically, uses local matching voice, pauses/resumes and cancels on page change", async () => {
		const dom = await mountInDom({fetchImpl:async()=>Response.json({})});
		const spoken: Array<{text:string;voice?:{localService:boolean}}> = [];
		const calls:string[] = [];
		const local = {localService:true,lang:"zh-CN"};
		const remote = {localService:false,lang:"zh-CN"};
		const synth = {
			getVoices:()=>[remote,local],
			addEventListener:()=>{}, removeEventListener:()=>{},
			speak:(utterance:{text:string;voice?:{localService:boolean}})=>{spoken.push(utterance);calls.push("speak");},
			pause:()=>calls.push("pause"), resume:()=>calls.push("resume"), cancel:()=>calls.push("cancel"),
		};
		class TestUtterance {
			voice?: {localService:boolean};
			lang?:string;
			constructor(readonly text:string) {}
		}
		const descriptor = Object.getOwnPropertyDescriptor(globalThis,"SpeechSynthesisUtterance");
		Object.defineProperty(globalThis,"SpeechSynthesisUtterance",{configurable:true,writable:true,value:TestUtterance});
		Object.defineProperty(window,"speechSynthesis",{configurable:true,value:synth});
		try {
			const {WhiteboardNarration}=await import("../components/artifacts/whiteboard-narration.tsx");
			await dom.render(<WhiteboardNarration key="a" block={{type:"quiz",question:"什么是导数？",options:["甲","乙"],answer:"B",explanation:"HIDDEN_SOLUTION"}} />);
			assert.equal(spoken.length,0);
			await click(findButton(dom.rootEl,/朗读/));
			assert.equal(spoken.length,1); assert.equal(spoken[0]!.voice?.localService,true);
			assert.doesNotMatch(spoken[0]!.text,/HIDDEN_SOLUTION/);
			await click(findButton(dom.rootEl,/暂停/)); await click(findButton(dom.rootEl,/继续/));
			await dom.render(<WhiteboardNarration key="b" block={{type:"explain",body:"新的板书"}} />);
			assert.deepEqual(calls,["speak","pause","resume","cancel"]);
			assert.equal(spoken.length,1);
			// When the student starts recording a voice question, narration
			// must stop so it isn't captured as the student's own words.
			await click(findButton(dom.rootEl,/朗读/));
			const { setDictationActive } = await import("../components/dictation-state.ts");
			try {
				await act(async () => setDictationActive(true));
				assert.equal(findButton(dom.rootEl,/朗读/).disabled,true);
				assert.equal(calls.at(-1),"cancel");
			} finally { await act(async () => setDictationActive(false)); }

		} finally {
			await dom.cleanup();
			if (descriptor) Object.defineProperty(globalThis,"SpeechSynthesisUtterance",descriptor);
			else Reflect.deleteProperty(globalThis,"SpeechSynthesisUtterance");
		}
	});
});
