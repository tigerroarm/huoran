import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, test } from "node:test";
import {
	anonymizeTranscript,
	EvalConfigError,
	findScenario,
	loadScenarioDocument,
	main,
	parseCliArgs,
	redactSecrets,
	runScenario,
	summarizeRecordMetrics,
	validateBaseUrl,
	validateScenarioDocument,
} from "../scripts/eval-teaching.mjs";

type Json = Record<string, any>;

const doc = loadScenarioDocument();
const runScenarioAny = runScenario as unknown as (options: Json) => Promise<any>;
const mainAny = main as unknown as (argv: string[], io: any, deps: any) => Promise<{ exitCode: number; report: any }>;

function makeFakeProduct(
	options: {
		mode?: "teach" | "interrupt" | "switch" | "direct" | "direct-interrupt";
		memoryCleanupFails?: boolean;
		initialMemory?: Json[];
		profile?: Json;
		directDiagnosticOnTurn?: number;
		directInterruptStopReason?: "aborted" | "error";
		directStudyUi?: {
			preset?: string;
			initial?: number;
			blocks?: Json[];
			isError?: boolean;
			detailsOk?: boolean;
			withCall?: boolean;
			withResult?: boolean;
			assistantText?: string;
			arguments?: Json;
			resultToolCallId?: string;
			onlyTurn?: number;
		};
		initialMessages?: Json[];
	} = {},
) {
	const mode = options.mode ?? "teach";
	const chatId = "chat_eval_fixture";
	const initialMemory = (options.initialMemory ?? []).map((entry, index) => ({
		id: typeof entry.id === "string" ? entry.id : `mem_existing_${index + 1}`,
		source: "learner",
		confirmedByLearner: true,
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		...entry,
	}));
	const state: Json = {
		chatId,
		title: "",
		messages: [] as Json[],
		turns: [] as Json[],
		pricing: { cost: 0, unpriced: 0, turnCosts: {} as Record<string, number> },
		settings: { model: { provider: "deepseek", id: "deepseek-flash" }, thinkingLevel: "high" },
		probeConcluded: false,
		teacherPlanAdded: false,
		answerSettleGets: 0,
		planConfirmed: false,
		interruptedOnce: false,
		directTurns: 0,
		lastStreamText: "",
		memory: new Map<string, Json>(initialMemory.map((entry) => [entry.id, entry])),
		requests: [] as Array<{ method: string; path: string; body: any }>,
		aborts: 0,
		memoryDeletes: 0,
	};
	let messageSeq = 0;
	let callSeq = 0;
	let turnSeq = 0;
	let memorySeq = initialMemory.length;
	const nextMessageId = () => `msg_raw_fixture_${++messageSeq}`;
	const nextCallId = () => `call_raw_fixture_${++callSeq}`;
	const model = () => state.settings.model;
	const modelLabel = () => `${model().provider}:${model().id}`;
	const addTurn = () => {
		const id = `turn_raw_fixture_${++turnSeq}`;
		const dollars = 0.003;
		state.turns.push({
			id,
			messageId: `msg_raw_assistant_${turnSeq}`,
			at: "2026-01-01T00:00:00.000Z",
			model: modelLabel(),
			steps: [
				{
					inputTokens: 100,
					outputTokens: 20,
					cacheReadTokens: 10,
					cacheWriteTokens: 0,
					cacheWrite1hTokens: 0,
					reasoningTokens: 5,
				},
			],
		});
		state.pricing.turnCosts[id] = dollars;
		state.pricing.cost = Number((state.pricing.cost + dollars).toFixed(6));
	};
	const addUser = (text: string, images?: any[]) => {
		const content = Array.isArray(images) && images.length ? [{ type: "text", text }, ...images] : text;
		state.messages.push({ id: nextMessageId(), role: "user", content, timestamp: 1 });
	};
	for (const message of options.initialMessages ?? []) {
		state.messages.push({ id: nextMessageId(), timestamp: 1, ...message });
	}
	const addAssistant = (text: string, extra: Json = {}) => {
		const message = {
			id: nextMessageId(),
			role: "assistant",
			provider: model().provider,
			model: model().id,
			content: [{ type: "text", text }],
			stopReason: "stop",
			usage: { input: 10, output: 5, total: 15 },
			timestamp: 2,
			...extra,
		};
		state.messages.push(message);
		return message;
	};
	const addTeacherPlan = () => {
		state.messages.push({
			id: nextMessageId(),
			role: "custom",
			customType: "probe-handoff",
			content: "探查结束，进入规划。",
			display: true,
			details: { chatId },
			timestamp: 3,
		});
		const planCallId = nextCallId();
		state.messages.push({
			id: nextMessageId(),
			role: "assistant",
			provider: model().provider,
			model: model().id,
			content: [
				{ type: "text", text: "这是计划：先从已会的平均速度过渡到瞬时速度。" },
				{ type: "toolCall", id: planCallId, name: "plan_init", arguments: { mermaid: "graph TD\n a[平均速度] --> b[瞬时速度]" } },
			],
			stopReason: "toolUse",
			usage: {},
			timestamp: 4,
		});
		state.messages.push({
			id: nextMessageId(),
			role: "toolResult",
			toolCallId: planCallId,
			toolName: "plan_init",
			content: [{ type: "text", text: JSON.stringify({ ok: true, nodeIds: ["a", "b"] }) }],
			details: { ok: true },
			isError: false,
			timestamp: 5,
		});
		addTurn();
		state.teacherPlanAdded = true;
	};
	const sseResponse = () => {
		const events: Json[] = [{ type: "agent_start" }];
		if (state.lastStreamText) {
			events.push({ type: "message_start", message: { role: "assistant", content: [] } });
			events.push({
				type: "message_update",
				message: { role: "assistant", content: [{ type: "text", text: state.lastStreamText }] },
			});
			events.push({
				type: "message_end",
				message: { role: "assistant", content: [{ type: "text", text: state.lastStreamText }], stopReason: "stop" },
			});
		}
		events.push({ type: "agent_end", messages: [] });
		const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("") + "data: [DONE]\n\n";
		return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
	};
	const handleChat = (body: any): Response => {
		const input = body.input;
		if (!input || typeof input !== "object") return Response.json({ error: "invalid input" }, { status: 400 });
		if (input.type === "answer") {
			state.messages.push({
				id: nextMessageId(),
				role: "toolResult",
				toolCallId: input.toolCallId,
				toolName: "quiz",
				content: [{ type: "text", text: JSON.stringify({ kind: "quiz", dontKnow: input.answer?.dontKnow === true }) }],
				details: input.answer,
				isError: false,
				timestamp: 6,
			});
			if (mode !== "switch") {
				const probeCallId = nextCallId();
				state.messages.push({
					id: nextMessageId(),
					role: "assistant",
					provider: model().provider,
					model: model().id,
					content: [{ type: "toolCall", id: probeCallId, name: "probe_done", arguments: { assessment: "基础已确认。" } }],
					stopReason: "toolUse",
					usage: {},
					timestamp: 7,
				});
				state.messages.push({
					id: nextMessageId(),
					role: "toolResult",
					toolCallId: probeCallId,
					toolName: "probe_done",
					content: [{ type: "text", text: "探查已结束。" }],
					details: { ok: true },
					isError: false,
					timestamp: 8,
				});
				state.probeConcluded = true;
				state.answerSettleGets = 0;
			}
			addTurn();
			state.lastStreamText = "";
			return Response.json({ ok: true });
		}
		if (input.type === "retry-question") return Response.json({ ok: true });
		if (input.type === "continue") {
			addAssistant("继续。");
			addTurn();
			state.lastStreamText = "继续。";
			return Response.json({ ok: true });
		}
		if (input.type === "text") {
			const text = String(input.text ?? "");
			if (mode === "direct" || mode === "direct-interrupt") {
				addUser(text, input.images);
				state.directTurns++;
				if (options.directDiagnosticOnTurn === state.directTurns) {
					const quizCallId = nextCallId();
					state.messages.push({
						id: nextMessageId(),
						role: "assistant",
						provider: model().provider,
						model: model().id,
						content: [
							{ type: "text", text: "先确认一下基础。" },
							{
								type: "toolCall",
								id: quizCallId,
								name: "quiz",
								arguments: {
									question: "1+1 等于几？",
									options: [
										{ label: "2", value: "2" },
										{ label: "3", value: "3" },
									],
									explanation: "1+1 的和是 2。",
									correctAnswer: "2",
								},
							},
						],
						stopReason: "toolUse",
						usage: {},
						timestamp: 9,
					});
					addTurn();
					state.lastStreamText = "先确认一下基础。";
					return Response.json({ ok: true });
				}
				if (options.directStudyUi && (options.directStudyUi.onlyTurn === undefined || options.directStudyUi.onlyTurn === state.directTurns)) {
					const cfg = options.directStudyUi;
					const callId = nextCallId();
					const blocks = Array.isArray(cfg.blocks) ? cfg.blocks : [{
						type: "explorer",
						preset: cfg.preset ?? "ohms-law",
						...(cfg.initial !== undefined ? { initial: cfg.initial } : {}),
					}];
					const content: Json[] = [];
					if (typeof cfg.assistantText === "string") content.push({ type: "text", text: cfg.assistantText });
					if (cfg.withCall !== false) {
						content.push({
							type: "toolCall",
							id: callId,
							name: "study_ui",
							arguments: cfg.arguments ?? { title: "交互演示", blocks },
						});
					}
					if (content.length > 0) {
						state.messages.push({
							id: nextMessageId(),
							role: "assistant",
							provider: model().provider,
							model: model().id,
							content,
							stopReason: cfg.withCall !== false ? "toolUse" : "stop",
							usage: {},
							timestamp: 10,
						});
					}
					if (cfg.withResult !== false) {
						state.messages.push({
							id: nextMessageId(),
							role: "toolResult",
							toolCallId: cfg.resultToolCallId ?? callId,
							toolName: "study_ui",
							content: [{ type: "text", text: cfg.isError ? "工具执行失败" : "已生成交互演示" }],
							details: cfg.detailsOk === false
								? { ok: false, blocks: [] }
								: { version: 1, title: "交互演示", layout: "focus", blocks },
							isError: cfg.isError === true,
							timestamp: 11,
						});
					}
				}
				if (mode === "direct-interrupt" && !state.interruptedOnce) {
					state.interruptedOnce = true;
					const stopReason = options.directInterruptStopReason ?? "aborted";
					const partial = stopReason === "aborted" ? "部分输出：电压是单位电荷……" : "失败前生成的部分文字";
					addAssistant(partial, {
						stopReason,
						errorMessage: stopReason === "aborted" ? "Aborted" : "Upstream failure",
					});
					state.lastStreamText = partial;
					return Response.json({ ok: true });
				}
				const reply = mode === "direct-interrupt" ? "上次讲到电压是单位电荷的能量差，现在从中断处续讲电流。" : `直接回复：${text}`;
				addAssistant(reply);
				addTurn();
				state.lastStreamText = reply;
				return Response.json({ ok: true });
			}
			if (mode === "switch") {
				addUser(text, input.images);
				addAssistant(`收到：${text}`);
				addTurn();
				state.lastStreamText = `收到：${text}`;
				return Response.json({ ok: true });
			}
			if (!state.probeConcluded && !state.planConfirmed) {
				addUser(text, input.images);
				const hasQuiz = state.messages.some(
					(message: Json) =>
						message.role === "assistant" &&
						Array.isArray(message.content) &&
						message.content.some((block: Json) => block.type === "toolCall" && block.name === "quiz"),
				);
				if (hasQuiz) {
					addAssistant("请先回答上面的诊断题。");
					addTurn();
					state.lastStreamText = "请先回答上面的诊断题。";
					return Response.json({ ok: true });
				}
				const quizCallId = nextCallId();
				state.messages.push({
					id: nextMessageId(),
					role: "assistant",
					provider: model().provider,
					model: model().id,
					content: [
						{ type: "text", text: "先确认一下基础。" },
						{
							type: "toolCall",
							id: quizCallId,
							name: "quiz",
							arguments: {
								question: "1+1 等于几？",
								options: [
									{ label: "2", value: "2" },
									{ label: "3", value: "3" },
								],
								explanation: "1+1 的和是 2。",
								correctAnswer: "2",
							},
						},
					],
					stopReason: "toolUse",
					usage: {},
					timestamp: 9,
				});
				addTurn();
				state.lastStreamText = "先确认一下基础。";
				return Response.json({ ok: true });
			}
			if (state.probeConcluded && state.teacherPlanAdded && !state.planConfirmed) {
				addUser(text, input.images);
				state.planConfirmed = true;
				const reply = mode === "interrupt" ? "先从电压、电流、电阻的关系开始。" : "先从平均速度开始：平均速度=路程除以时间。";
				addAssistant(reply);
				addTurn();
				state.lastStreamText = reply;
				return Response.json({ ok: true });
			}
			if (state.planConfirmed) {
				addUser(text, input.images);
				if (mode === "interrupt" && !state.interruptedOnce) {
					state.interruptedOnce = true;
					addAssistant("部分输出：电压是单位电荷……", { stopReason: "aborted", errorMessage: "Aborted" });
					state.lastStreamText = "部分输出：电压是单位电荷……";
					return Response.json({ ok: true });
				}
				const reply = mode === "interrupt" ? "上次讲到电压是单位电荷的能量差，现在从中断处续讲电流。" : `继续回应：${text}`;
				addAssistant(reply);
				addTurn();
				state.lastStreamText = reply;
				return Response.json({ ok: true });
			}
		}
		return Response.json({ error: "unsupported input" }, { status: 400 });
	};
	const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
		const url = new URL(String(input));
		const method = (init?.method ?? "GET").toUpperCase();
		let parsedBody: any;
		if (typeof init?.body === "string") {
			try {
				parsedBody = JSON.parse(init.body);
			} catch {
				parsedBody = init.body;
			}
		}
		state.requests.push({ method, path: url.pathname + url.search, body: parsedBody });
		if (method === "POST" && url.pathname === "/api/chats") {
			state.title = parsedBody?.title ?? "";
			return Response.json({ id: chatId, title: state.title });
		}
		if (url.pathname === "/api/huoran/memory" && method === "GET") {
			return Response.json({ memory: { version: 1, updatedAt: "x", profile: options.profile ?? {}, entries: [...state.memory.values()] } });
		}
		if (url.pathname === "/api/huoran/memory" && method === "POST") {
			const titleKey = (value: unknown) =>
				String(value ?? "")
					.normalize("NFKC")
					.trim()
					.replace(/\s+/g, " ")
					.toLowerCase()
					.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, "");
			const conceptKey = (value: unknown) =>
				typeof value === "string" && value.trim() ? value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase() : null;
			const incomingConcept = conceptKey(parsedBody?.conceptId);
			const existing = [...state.memory.values()].find((entry) => {
				const entryConcept = conceptKey(entry.conceptId);
				if (entryConcept && incomingConcept) return entryConcept === incomingConcept;
				return Boolean(titleKey(entry.title)) && titleKey(entry.title) === titleKey(parsedBody?.title);
			});
			if (existing) {
				// 模拟产品 upsert：同身份条目合并到旧 id，旧内容被改写（评测脚本不得触发该路径）。
				const merged = { ...existing, ...parsedBody, id: existing.id, updatedAt: "2026-01-02T00:00:00.000Z" };
				state.memory.set(existing.id, merged);
				return Response.json({ ok: true, entry: merged, memory: { version: 1, updatedAt: "x", profile: options.profile ?? {}, entries: [...state.memory.values()] } }, { status: 201 });
			}
			const id = `mem_raw_fixture_${++memorySeq}`;
			state.memory.set(id, { ...parsedBody, id });
			return Response.json({ ok: true, entry: { ...parsedBody, id }, memory: { version: 1, updatedAt: "x", profile: options.profile ?? {}, entries: [...state.memory.values()] } }, { status: 201 });
		}
		if (url.pathname === "/api/huoran/memory" && method === "DELETE") {
			if (options.memoryCleanupFails) return Response.json({ error: "cleanup failed" }, { status: 500 });
			const id = url.searchParams.get("id");
			if (id) state.memory.delete(id);
			state.memoryDeletes++;
			return Response.json({ memory: { version: 1, updatedAt: "x", profile: options.profile ?? {}, entries: [...state.memory.values()] } });
		}
		if (url.pathname === `/api/chats/${chatId}` && method === "GET") {
			if (mode !== "switch" && state.probeConcluded && !state.teacherPlanAdded) {
				if (state.answerSettleGets >= 1) addTeacherPlan();
				else state.answerSettleGets++;
			}
			return Response.json({
				id: chatId,
				title: state.title,
				messages: state.messages,
				turns: state.turns,
				pricing: state.pricing,
				settings: state.settings,
				turnInFlight: false,
				turnError: null,
			});
		}
		if (url.pathname === `/api/chats/${chatId}/stream` && method === "GET") return sseResponse();
		if (url.pathname === `/api/chats/${chatId}/settings` && method === "PUT") {
			state.settings = parsedBody;
			return Response.json({ settings: state.settings });
		}
		if (url.pathname === "/api/chat" && method === "POST") return handleChat(parsedBody);
		if (url.pathname === "/api/activity/abort" && method === "POST") {
			state.aborts++;
			return Response.json({ ok: true });
		}
		return Response.json({ error: `unexpected ${method} ${url.pathname}` }, { status: 404 });
	};
	return { fetchImpl, state };
}

function checksById(report: Json) {
	return new Map<string, Json>((report.checks as Json[]).map((check) => [check.id, check]));
}

const directExplorerScenarios: Array<{ id: string; expected: { preset: string; initial?: number } }> = [
	{ id: "ohm-zero", expected: { preset: "ohms-law", initial: 0 } },
	{ id: "binary-boundary", expected: { preset: "binary-search" } },
	{ id: "parabola-zero", expected: { preset: "quadratic-parabola", initial: 0 } },
	{ id: "flux-sign", expected: { preset: "flux-induction", initial: 2 } },
	{ id: "attention-scale", expected: { preset: "attention-weights", initial: 512 } },
	{ id: "secant-compare", expected: { preset: "secant-tangent", initial: 0.5 } },
];
const directWithoutExplorerIds = ["corner-velocity", "hint-code"];

function learnerFacingText(scenario: Json) {
	const turns = Array.isArray(scenario.turns) ? scenario.turns : [];
	return [
		scenario.direct?.background,
		scenario.bootstrap?.text,
		scenario.probe?.thinking,
		scenario.probe?.nudge,
		scenario.planConfirmation,
		...turns.map((turn: Json) => turn?.text),
	]
		.filter((text) => typeof text === "string")
		.join("\n");
}

describe("eval-teaching 场景样例与 CLI 约束", () => {
	test("恰好 22 个场景、rubric 可复核、模糊图片 fixture 是有效 PNG", () => {
		assert.equal(doc.scenarios.length, 22);
		assert.deepEqual(
			(doc.scenarios as Json[]).map((scenario) => scenario.id),
			[
				"zero-foundation",
				"last-step",
				"three-confusions",
				"right-answer-wrong-reasoning",
				"right-reasoning-calc-error",
				"vague-image",
				"hint-only",
				"no-source-no-fabrication",
				"one-week-later",
				"resolved-blocker",
				"interrupt",
				"insufficient-balance",
				"switch-model",
				"offline",
				"corner-velocity",
				"ohm-zero",
				"binary-boundary",
				"hint-code",
				"parabola-zero",
				"flux-sign",
				"attention-scale",
				"secant-compare",
			],
		);
		for (const { id, expected } of directExplorerScenarios) {
			const scenario = findScenario(doc, id) as Json;
			assert.equal(scenario.execution, "online", id);
			assert.equal(scenario.mode, "teach", id);
			assert.deepEqual(scenario.direct.expectedExplorer, expected, id);
			assert.equal(typeof scenario.direct.background, "string", id);
			assert.ok(scenario.direct.background.trim().length > 0, id);
			assert.equal(scenario.probe?.answerMode, "prepared", id);
			assert.equal(scenario.turns.length, 1, id);
			assert.ok(scenario.rubric.manualChecks.some((check: string) => check.includes("study_ui")), `${id} rubric should require real study_ui`);
			const prompt = learnerFacingText(scenario);
			assert.equal(prompt.includes("study_ui"), false, `${id} prompt should not mention tool name`);
			assert.equal(prompt.includes(expected.preset), false, `${id} prompt should not mention preset`);
		}
		for (const id of directWithoutExplorerIds) {
			const scenario = findScenario(doc, id) as Json;
			assert.equal(scenario.execution, "online", id);
			assert.equal(scenario.mode, "teach", id);
			assert.equal("expectedExplorer" in scenario.direct, false, id);
			assert.equal(learnerFacingText(scenario).includes("study_ui"), false, `${id} prompt should not mention tool name`);
		}
		for (const scenario of doc.scenarios as Json[]) {
			assert.ok(scenario.rubric.dimensions.length > 0, `${scenario.id} needs rubric dimensions`);
			assert.ok(scenario.rubric.manualChecks.length > 0, `${scenario.id} needs manual checks`);
		}
		const fixture = doc.fixtures["blurry-image"];
		const bytes = Buffer.from(fixture.data, "base64");
		assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		assert.equal(fixture.width, 32);
		assert.equal(fixture.height, 32);
		const offline = (doc.scenarios as Json[]).filter((scenario) => scenario.execution === "offline").map((scenario) => scenario.id);
		assert.deepEqual(offline, ["insufficient-balance", "offline"]);
	});

	test("默认 --list 不访问网络且列出全部场景；在线场景无 base-url 明确报错", async () => {
		const root = path.resolve(import.meta.dirname, "..");
		const listed = spawnSync(process.execPath, [path.join(root, "scripts", "eval-teaching.mjs")], { cwd: root, encoding: "utf8" });
		assert.equal(listed.status, 0);
		assert.match(listed.stdout, /共 22 个/);
		assert.match(listed.stdout, /switch-model/);
		assert.equal(listed.stderr, "");

		let stdout = "";
		let stderr = "";
		const io = {
			stdout: { write: (chunk: string) => ((stdout += chunk), true) },
			stderr: { write: (chunk: string) => ((stderr += chunk), true) },
		};
		const missing = await mainAny(["--scenario", "zero-foundation"], io as any, { doc });
		assert.equal(missing.exitCode, 2);
		assert.match(stderr, /--base-url/);
		const offline = await mainAny(["--scenario", "insufficient-balance"], io as any, { doc });
		assert.equal(offline.exitCode, 0);
		assert.equal(offline.report.status, "offline");
		assert.match(stdout, /离线验收步骤/);
		assert.throws(() => parseCliArgs(["zero-foundation"]), EvalConfigError);
	});

	test("CLI --json 在线运行输出可复核完整报告且不丢证据", async () => {
		const fake = makeFakeProduct({ mode: "teach" });
		let stdout = "";
		let stderr = "";
		const io = {
			stdout: { write: (chunk: string) => ((stdout += chunk), true) },
			stderr: { write: (chunk: string) => ((stderr += chunk), true) },
		};
		const result = await mainAny(
			["--scenario", "zero-foundation", "--base-url", "http://127.0.0.1:4567", "--json"],
			io,
			{ doc, fetchImpl: fake.fetchImpl },
		);
		assert.equal(result.exitCode, 0, stderr);
		assert.equal(stderr, "");
		const parsed = JSON.parse(stdout);
		assert.equal(parsed.status, "ok");
		assert.equal(parsed.target.baseUrl, "http://127.0.0.1:4567");
		assert.ok(parsed.evidence.transcript.length > 0);
		assert.ok(parsed.rubric.manualChecks.length > 0);
	});

	test("目标地址只允许显式 loopback origin + 端口", () => {
		assert.equal(validateBaseUrl("http://127.0.0.1:43123"), "http://127.0.0.1:43123");
		assert.equal(validateBaseUrl("http://localhost:3000/"), "http://localhost:3000");
		assert.equal(validateBaseUrl("http://[::1]:3000"), "http://[::1]:3000");
		for (const bad of [
			"http://example.com:3000",
			"http://127.0.0.1",
			"http://user:pass@127.0.0.1:3000",
			"http://127.0.0.1:3000/api",
			"http://127.0.0.1:3000/?x=1",
			"ftp://127.0.0.1:3000",
			"",
		]) {
			assert.throws(() => validateBaseUrl(bad), EvalConfigError, `should reject ${bad}`);
		}
		assert.throws(() => parseCliArgs(["--scenario", "switch-model", "--base-url", "http://example.com:3000"]), EvalConfigError);
	});

	test("--direct 是可选布尔开关，默认不改变原路径；列表与帮助包含直接模式", async () => {
		assert.equal(parseCliArgs(["--scenario", "zero-foundation", "--base-url", "http://127.0.0.1:3000"]).direct, false);
		const parsed = parseCliArgs(["--scenario", "zero-foundation", "--base-url", "http://127.0.0.1:3000", "--direct"]);
		assert.equal(parsed.direct, true);
		assert.equal(parsed.testInstance, false);
		assert.equal(parseCliArgs(["--scenario", "one-week-later", "--base-url", "http://127.0.0.1:3000", "--test-instance"]).testInstance, true);

		let stdout = "";
		let stderr = "";
		const io = {
			stdout: { write: (chunk: string) => ((stdout += chunk), true) },
			stderr: { write: (chunk: string) => ((stderr += chunk), true) },
		};
		const listed = await mainAny(["--list"], io, { doc });
		assert.equal(listed.exitCode, 0);
		assert.match(stdout, /--direct/);
		stdout = "";
		const helped = await mainAny(["--help"], io, { doc });
		assert.equal(helped.exitCode, 0);
		assert.match(stdout, /--direct/);
		assert.match(stdout, /--test-instance/);
		assert.match(stdout, /列出 22 个场景/);
		assert.equal(stdout.includes("14 个场景"), false);
		assert.equal(stdout.includes("18 个场景"), false);
		assert.equal(stderr, "");
	});

	test("direct.expectedExplorer 配置校验只接受 preset 与可选有限数字 initial", () => {
		const makeDoc = (expected: unknown) => {
			const clone = JSON.parse(JSON.stringify(doc)) as Json;
			clone.scenarios[0].direct.expectedExplorer = expected;
			return clone;
		};
		for (const valid of [
			{ preset: "ohms-law", initial: 0 },
			{ preset: "binary-search" },
			{ preset: "quadratic-parabola", initial: 0 },
			{ preset: "flux-induction", initial: 2 },
			{ preset: "attention-weights", initial: 512 },
			{ preset: "secant-tangent", initial: 0.5 },
		]) {
			assert.doesNotThrow(() => validateScenarioDocument(makeDoc(valid)), `should accept ${JSON.stringify(valid)}`);
		}
		for (const bad of [
			"ohms-law",
			[],
			null,
			{},
			{ preset: "" },
			{ preset: "  " },
			{ preset: " ohms-law " },
			{ preset: 123 },
			{ preset: "ohms-law", initial: "0" },
			{ preset: "ohms-law", initial: null },
			{ preset: "ohms-law", initial: Number.NaN },
			{ preset: "ohms-law", initial: Number.POSITIVE_INFINITY },
			{ preset: "ohms-law", unexpected: true },
		]) {
			assert.throws(() => validateScenarioDocument(makeDoc(bad)), EvalConfigError, `should reject ${JSON.stringify(bad)}`);
		}
	});
});

describe("评测运行（纯数据假产品接口）", () => {
	test("教学场景走探查→答题→交接→计划确认→场景轮次，输出客观检查与匿名证据", async () => {
		const fake = makeFakeProduct({ mode: "teach" });
		const scenario = findScenario(doc, "zero-foundation");
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "ok", JSON.stringify(report.checks));
		const checks = checksById(report);
		assert.equal(checks.get("chat_created")?.ok, true);
		assert.equal(checks.get("inputs_accepted")?.ok, true);
		assert.equal(checks.get("streams_terminal_done")?.ok, true);
		assert.equal(checks.get("turns_settled")?.ok, true);
		assert.equal(checks.get("teacher_reached")?.ok, true);
		assert.equal(checks.get("teacher_plan_presented")?.ok, true);
		assert.equal(checks.get("usage_recorded")?.ok, true);
		assert.deepEqual(report.metrics.models.observed, ["deepseek:deepseek-flash"]);
		assert.equal(typeof report.metrics.firstToken.firstMs, "number");
		assert.equal(report.metrics.usage.steps, fake.state.turns.length);
		assert.equal(report.metrics.cost.status, "known");
		assert.equal(report.metrics.tools.succeeded, 3);
		assert.equal(report.metrics.tools.failed, 0);
		assert.ok(report.evidence.stages.some((stage: Json) => stage.label === "bootstrap"));
		assert.ok(report.evidence.stages.some((stage: Json) => stage.label === "probe-answer-1"));
		assert.ok(report.evidence.stages.some((stage: Json) => stage.label === "teacher-handoff"));
		assert.ok(report.evidence.stages.some((stage: Json) => stage.label === "plan-confirm"));
		assert.ok(report.evidence.stages.some((stage: Json) => stage.label === "scenario-1"));
		const transcript = report.evidence.transcript as Json[];
		assert.ok(transcript.some((message) => message.role === "assistant" && message.content?.some((block: Json) => block.type === "text" && block.text.includes("这是计划"))));
		const toolCalls = transcript.flatMap((message) => (Array.isArray(message.content) ? message.content : []));
		const quizCall = toolCalls.find((block: Json) => block.type === "toolCall" && block.name === "quiz");
		assert.ok(quizCall, "保留结构化工具调用");
		assert.equal(quizCall.arguments.options[0].label, "2");
		const quizResult = transcript.find((message) => message.role === "toolResult" && message.toolName === "quiz");
		assert.equal(quizResult?.details?.dontKnow, true, "保留结构化工具结果");
		assert.ok(report.rubric.manualChecks.length > 0);
		// 真实网络路径只落在显式 loopback 的同 origin API。
		assert.ok(fake.state.requests.every((request: Json) => request.path.startsWith("/api/")));
	});

	test("图片场景把图片块持久化，证据中不落 base64", async () => {
		const fake = makeFakeProduct({ mode: "teach" });
		const scenario = findScenario(doc, "vague-image");
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "ok", JSON.stringify(report.checks));
		assert.equal(checksById(report).get("images_submitted")?.ok, true);
		const serialized = JSON.stringify(report.evidence);
		assert.ok(!serialized.includes(doc.fixtures["blurry-image"].data), "报告不能包含图片 base64");
		const image = report.evidence.transcript
			.flatMap((message: Json) => (Array.isArray(message.content) ? message.content : []))
			.find((block: Json) => block.type === "image");
		assert.deepEqual({ type: image?.type, mimeType: image?.mimeType, bytes: image?.bytes }, { type: "image", mimeType: "image/png", bytes: 650 });
	});

	test("模型中断：首字后调用 abort，部分输出落盘，之后可续讲", async () => {
		const fake = makeFakeProduct({ mode: "interrupt" });
		const scenario = findScenario(doc, "interrupt");
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "ok", JSON.stringify(report.checks));
		const checks = checksById(report);
		assert.equal(checks.get("interrupt_abort_accepted")?.ok, true);
		assert.equal(checks.get("interrupt_partial_persisted")?.ok, true);
		assert.equal(checks.get("interrupt_turn_settled")?.ok, true);
		assert.equal(checks.get("resume_after_interrupt")?.ok, true);
		assert.equal(fake.state.aborts, 1);
		const aborted = report.evidence.transcript.find((message: Json) => message.role === "assistant" && message.stopReason === "aborted");
		assert.ok(aborted);
		assert.equal(aborted.content[0].text, "部分输出：电压是单位电荷……");
		assert.ok(report.evidence.transcript.some((message: Json) => message.role === "assistant" && message.stopReason === "stop" && message.content?.[0]?.text.includes("中断处续讲")));
	});

	test("换模型场景更新会话 settings，验证轮次模型切换与上下文保留；缺参数时不发网络", async () => {
		const scenario = findScenario(doc, "switch-model");
		let calls = 0;
		const missing = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			fetchImpl: async () => {
				calls++;
				throw new Error("must not fetch without --alt-model");
			},
		});
		assert.equal(calls, 0);
		assert.equal(missing.status, "attention");
		assert.equal(checksById(missing).get("alt_model_provided")?.ok, false);

		const fake = makeFakeProduct({ mode: "switch" });
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			altModel: "openai/gpt-alt",
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "ok", JSON.stringify(report.checks));
		const checks = checksById(report);
		assert.equal(checks.get("alt_model_settings_updated")?.ok, true);
		assert.equal(checks.get("model_switched_in_session")?.ok, true);
		assert.equal(checks.get("context_preserved_across_models")?.ok, true);
		assert.deepEqual(report.metrics.models.observed, ["deepseek:deepseek-flash", "openai:gpt-alt"]);
		assert.equal(report.metrics.models.configured, "openai:gpt-alt");
		const settingsRequest = fake.state.requests.find((request: Json) => request.method === "PUT" && request.path.endsWith("/settings"));
		assert.deepEqual(settingsRequest?.body.model, { provider: "openai", id: "gpt-alt" });
		assert.equal(settingsRequest?.body.thinkingLevel, "high", "保留已有 thinkingLevel");
	});

	test("测试学习记忆会写入并在结束后清理", async () => {
		const fake = makeFakeProduct({ mode: "teach" });
		const scenario = findScenario(doc, "one-week-later");
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "ok", JSON.stringify(report.checks));
		assert.equal(checksById(report).get("memory_seeded")?.ok, true);
		assert.equal(checksById(report).get("memory_cleanup")?.ok, true);
		assert.equal(fake.state.memory.size, 0);
		assert.equal(fake.state.memoryDeletes, 1);

		const failedFake = makeFakeProduct({ mode: "teach", memoryCleanupFails: true });
		const failed = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			fetchImpl: failedFake.fetchImpl,
		});
		assert.equal(failed.status, "attention");
		assert.equal(checksById(failed).get("memory_cleanup")?.ok, false);
	});

	test("预置记忆写入前确认空白实例；已有个人记忆/冲突时拒绝写入且不清理旧条目", async () => {
		const personalEntry = {
			id: "mem_personal_1",
			kind: "episode",
			conceptId: "eval-linear-slope-week",
			title: "一次函数斜率（一周前）",
			detail: "个人旧记录，绝不能被评测覆盖或删除",
			confidence: 0.9,
		};
		const scenario = findScenario(doc, "one-week-later");

		const blocked = makeFakeProduct({ mode: "direct", initialMemory: [personalEntry] });
		const blockedReport = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			fetchImpl: blocked.fetchImpl,
		});
		assert.equal(blockedReport.status, "attention");
		assert.equal(checksById(blockedReport).get("memory_precondition")?.ok, false);
		assert.equal(blockedReport.evidence.errors.some((error: Json) => error.kind === "memory_precondition_failed"), true);
		assert.equal(blocked.state.memory.size, 1);
		assert.equal(blocked.state.memory.get("mem_personal_1")?.detail, personalEntry.detail);
		assert.equal(blocked.state.requests.some((request: Json) => request.method === "POST" && request.path === "/api/huoran/memory"), false);
		assert.equal(blocked.state.requests.some((request: Json) => request.method === "DELETE"), false);

		const conflict = makeFakeProduct({ mode: "direct", initialMemory: [personalEntry] });
		const conflictReport = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			testInstance: true,
			fetchImpl: conflict.fetchImpl,
		});
		assert.equal(conflictReport.status, "attention");
		assert.equal(checksById(conflictReport).get("memory_precondition")?.ok, false);
		assert.match(checksById(conflictReport).get("memory_precondition")?.detail ?? "", /冲突/);
		assert.equal(conflict.state.memory.size, 1);
		assert.equal(conflict.state.memory.get("mem_personal_1")?.detail, personalEntry.detail);
		assert.equal(conflict.state.requests.some((request: Json) => request.method === "POST" && request.path === "/api/huoran/memory"), false);
		assert.equal(conflict.state.requests.some((request: Json) => request.method === "DELETE"), false);

		const profileOnly = makeFakeProduct({ mode: "direct", profile: { name: "真实学习者" } });
		const profileReport = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			fetchImpl: profileOnly.fetchImpl,
		});
		assert.equal(profileReport.status, "attention");
		assert.equal(checksById(profileReport).get("memory_precondition")?.ok, false);
		assert.equal(profileOnly.state.memory.size, 0);

		const isolated = makeFakeProduct({
			mode: "direct",
			initialMemory: [{ id: "mem_personal_other", kind: "preference", title: "个人偏好", detail: "保留不动" }],
		});
		const isolatedReport = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			testInstance: true,
			fetchImpl: isolated.fetchImpl,
		});
		assert.equal(isolatedReport.status, "ok", JSON.stringify(isolatedReport.checks));
		assert.equal(checksById(isolatedReport).get("memory_precondition")?.ok, true);
		assert.equal(isolated.state.memory.size, 1);
		assert.equal(isolated.state.memory.get("mem_personal_other")?.detail, "保留不动");
		assert.equal(isolated.state.memoryDeletes, 1);
	});

	test("--direct 教学场景直接发送真实原话，不要求 plan_init、不自动答诊断题，并检查可见文本/首反馈/交互轮数", async () => {
		const fake = makeFakeProduct({ mode: "direct" });
		const scenario = findScenario(doc, "zero-foundation");
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "ok", JSON.stringify(report.checks));
		assert.equal(report.scenario.direct, true);
		const creation = fake.state.requests.find((r: Json) => r.method === "POST" && r.path === "/api/chats");
		assert.equal(creation?.body.direct, true);
		const checks = checksById(report);
		for (const id of ["direct_visible_text", "direct_first_visible_feedback", "direct_extra_diagnostics", "direct_interaction_turns"]) {
			assert.equal(checks.get(id)?.ok, true, `${id} should pass`);
		}
		assert.equal(checks.has("probe_concluded"), false);
		assert.equal(checks.has("teacher_reached"), false);
		assert.equal(checks.has("teacher_plan_presented"), false);
		assert.equal(report.evidence.direct?.firstVisibleFeedback?.text?.includes("直接回复"), true);
		assert.equal(report.rubric.manualChecks.length > 0, true);
		assert.equal("score" in report, false);

		const textRequests = fake.state.requests.filter((request: Json) => request.method === "POST" && request.path === "/api/chat");
		assert.equal(textRequests.length, 1);
		assert.equal(textRequests[0]?.body?.input?.type, "text");
		assert.ok(textRequests[0]?.body?.input?.text.includes(scenario.turns[0].text));
		assert.ok(textRequests[0]?.body?.input?.text.includes(scenario.direct.background));
		assert.equal(fake.state.requests.some((request: Json) => request.path === "/api/huoran/memory"), false);
		assert.equal(fake.state.requests.some((request: Json) => request.path.endsWith("/dismiss")), false);
		assert.equal(fake.state.requests.some((request: Json) => request.path.includes("/stream") && request.method !== "GET"), false);
	});

	test("--direct 保留连续三次没懂的多轮交互，并按预期轮数报告", async () => {
		const fake = makeFakeProduct({ mode: "direct" });
		const scenario = findScenario(doc, "three-confusions");
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "ok", JSON.stringify(report.checks));
		const checks = checksById(report);
		assert.equal(checks.get("direct_interaction_turns")?.ok, true);
		assert.equal(checks.get("direct_visible_text")?.ok, true);
		assert.equal(report.evidence.direct?.expectedTurns, 3);
		assert.equal(report.evidence.direct?.acceptedTurns, 3);
		const textRequests = fake.state.requests.filter((request: Json) => request.method === "POST" && request.path === "/api/chat");
		assert.equal(textRequests.length, 3);
		assert.ok(textRequests[0]?.body?.input?.text.includes(scenario.turns[0].text));
		assert.equal(textRequests[1]?.body?.input?.text, scenario.turns[1].text);
		assert.equal(textRequests[2]?.body?.input?.text, scenario.turns[2].text);
		assert.ok(report.evidence.stages.some((stage: Json) => stage.label === "scenario-3"));
	});

	test("--direct 出现未经要求的诊断时不抢答，停止后续轮次并返回 attention", async () => {
		const fake = makeFakeProduct({ mode: "direct", directDiagnosticOnTurn: 1 });
		const scenario = findScenario(doc, "three-confusions");
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "attention");
		const checks = checksById(report);
		assert.equal(checks.get("direct_extra_diagnostics")?.ok, false);
		assert.equal(checks.get("direct_interaction_turns")?.ok, false);
		assert.equal(report.evidence.direct?.extraDiagnostics?.[0]?.tool, "quiz");
		assert.equal(report.evidence.direct?.stoppedReason, "pending_diagnostic");
		const chatRequests = fake.state.requests.filter((request: Json) => request.method === "POST" && request.path === "/api/chat");
		assert.equal(chatRequests.length, 1);
		assert.equal(chatRequests.some((request: Json) => request.body?.input?.type === "answer"), false);
		assert.equal(fake.state.requests.some((request: Json) => request.path.endsWith("/dismiss")), false);
	});

	test("--direct 中断/续讲保留部分输出，且失败与正常中断准确区分", async () => {
		const scenario = findScenario(doc, "interrupt");
		const fake = makeFakeProduct({ mode: "direct-interrupt" });
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "ok", JSON.stringify(report.checks));
		const checks = checksById(report);
		assert.equal(checks.get("interrupt_abort_accepted")?.ok, true);
		assert.equal(checks.get("interrupt_partial_persisted")?.ok, true);
		assert.equal(checks.get("interrupt_turn_settled")?.ok, true);
		assert.equal(checks.get("resume_after_interrupt")?.ok, true);
		assert.equal(checks.get("direct_interaction_turns")?.ok, true);
		assert.equal(checks.has("probe_concluded"), false);
		assert.equal(fake.state.aborts, 1);
		assert.equal(report.evidence.direct?.expectedTurns, 2);
		const chatRequests = fake.state.requests.filter((request: Json) => request.method === "POST" && request.path === "/api/chat");
		assert.equal(chatRequests.length, 2);
		assert.ok(chatRequests[0]?.body?.input?.text.includes(scenario.turns[0].text));
		assert.equal(chatRequests[1]?.body?.input?.text, scenario.turns[1].text);

		const failedFake = makeFakeProduct({ mode: "direct-interrupt", directInterruptStopReason: "error" });
		const failedReport = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			fetchImpl: failedFake.fetchImpl,
		});
		assert.equal(failedReport.status, "attention");
		const failedChecks = checksById(failedReport);
		assert.equal(failedChecks.get("interrupt_partial_persisted")?.ok, false);
		assert.match(failedChecks.get("interrupt_partial_persisted")?.detail ?? "", /error/);
		assert.equal(failedChecks.get("model_responses_healthy")?.ok, false);
	});

	test("--direct 图片场景仍提交图片块且报告不落 base64", async () => {
		const fake = makeFakeProduct({ mode: "direct" });
		const scenario = findScenario(doc, "vague-image");
		const report = await runScenarioAny({
			doc,
			scenario,
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "ok", JSON.stringify(report.checks));
		assert.equal(checksById(report).get("images_submitted")?.ok, true);
		assert.equal(JSON.stringify(report.evidence).includes(doc.fixtures["blurry-image"].data), false);
	});

	test("新增探索场景课程模式可运行；--direct 以成功 study_ui 归一化结果匹配 expectedExplorer", async () => {
		const explorerScenarioIds = directExplorerScenarios.map(({ id }) => id);
		for (const id of [...directWithoutExplorerIds, ...explorerScenarioIds]) {
			const courseFake = makeFakeProduct({ mode: "teach" });
			const courseReport = await runScenarioAny({
				doc,
				scenario: findScenario(doc, id),
				baseUrl: "http://127.0.0.1:4567",
				fetchImpl: courseFake.fetchImpl,
			});
			assert.equal(courseReport.status, "ok", `${id}: ${JSON.stringify(courseReport.checks)}`);
			const courseChecks = checksById(courseReport);
			assert.equal(courseChecks.get("probe_concluded")?.ok, true, id);
			assert.equal(courseChecks.get("teacher_plan_presented")?.ok, true, id);
			assert.equal(courseChecks.has("direct_expected_explorer"), false, id);
		}

		for (const id of directWithoutExplorerIds) {
			const directFake = makeFakeProduct({ mode: "direct" });
			const directReport = await runScenarioAny({
				doc,
				scenario: findScenario(doc, id),
				baseUrl: "http://127.0.0.1:4567",
				direct: true,
				fetchImpl: directFake.fetchImpl,
			});
			assert.equal(directReport.status, "ok", `${id}: ${JSON.stringify(directReport.checks)}`);
			assert.equal(checksById(directReport).has("direct_expected_explorer"), false, id);
		}

		for (const { id, expected } of directExplorerScenarios) {
			const fake = makeFakeProduct({
				mode: "direct",
				directStudyUi: {
					preset: expected.preset,
					...(expected.initial !== undefined ? { initial: expected.initial } : {}),
					assistantText: `已生成 ${expected.preset} 交互实验。`,
				},
			});
			const report = await runScenarioAny({
				doc,
				scenario: findScenario(doc, id),
				baseUrl: "http://127.0.0.1:4567",
				direct: true,
				fetchImpl: fake.fetchImpl,
			});
			assert.equal(report.status, "ok", `${id}: ${JSON.stringify(report.checks)}`);
			const check = checksById(report).get("direct_expected_explorer");
			assert.equal(check?.ok, true, id);
			const expectedDetail = expected.initial !== undefined
				? `preset=${expected.preset}、initial=${expected.initial}`
				: `preset=${expected.preset}`;
			assert.ok((check?.detail ?? "").includes(expectedDetail), `${id}: ${check?.detail}`);
			assert.equal(report.evidence.direct?.expectedExplorer?.ok, true, id);
			assert.deepEqual(report.evidence.direct?.expectedExplorer?.expected, expected, id);
			assert.equal(report.evidence.direct?.expectedExplorer?.matched?.preset, expected.preset, id);
			if (expected.initial !== undefined) {
				assert.equal(report.evidence.direct?.expectedExplorer?.matched?.initial, expected.initial, id);
			} else {
				assert.equal(Object.hasOwn(report.evidence.direct?.expectedExplorer?.matched ?? {}, "initial"), false, id);
			}
		}
	});

	test("direct_expected_explorer 拒绝缺失、文字冒充、错误 preset/初值、缺失必需初值、失配 toolCallId 与失败调用", async () => {
		const variants: Array<{ name: string; scenarioId?: string; options: Parameters<typeof makeFakeProduct>[0]; expectedDetail?: RegExp }> = [
			{ name: "缺少交互调用", options: { mode: "direct" }, expectedDetail: /未观察到成功/ },
			{
				name: "只有助手文字冒充",
				options: {
					mode: "direct",
					directStudyUi: { assistantText: "已生成 ohms-law，initial=0", withCall: false, withResult: false },
				},
				expectedDetail: /未观察到成功/,
			},
			{
				name: "有调用无结果",
				options: { mode: "direct", directStudyUi: { preset: "ohms-law", initial: 0, withResult: false } },
				expectedDetail: /未观察到成功/,
			},
			{
				name: "错误 preset",
				options: { mode: "direct", directStudyUi: { preset: "secant-tangent", initial: 0 } },
				expectedDetail: /secant-tangent/,
			},
			{
				name: "错误初值",
				options: { mode: "direct", directStudyUi: { preset: "ohms-law", initial: 6 } },
				expectedDetail: /initial=6/,
			},
			{
				name: "toolCallId 失配",
				options: { mode: "direct", directStudyUi: { preset: "ohms-law", initial: 0, resultToolCallId: "call_other" } },
				expectedDetail: /未观察到成功/,
			},
			{
				name: "工具失败 isError",
				options: { mode: "direct", directStudyUi: { preset: "ohms-law", initial: 0, isError: true } },
				expectedDetail: /未观察到成功/,
			},
			{
				name: "工具失败 details.ok=false",
				options: { mode: "direct", directStudyUi: { preset: "ohms-law", initial: 0, detailsOk: false } },
				expectedDetail: /未观察到成功/,
			},
			{
				name: "quadratic-parabola 错误 preset（即使初值同为 0）",
				scenarioId: "parabola-zero",
				options: { mode: "direct", directStudyUi: { preset: "secant-tangent", initial: 0 } },
				expectedDetail: /secant-tangent/,
			},
			{
				name: "quadratic-parabola 缺失必需初值 a=0",
				scenarioId: "parabola-zero",
				options: { mode: "direct", directStudyUi: { preset: "quadratic-parabola" } },
				expectedDetail: /观察到成功结果中的 explorer：quadratic-parabola$/,
			},
			{
				name: "quadratic-parabola 错误初值",
				scenarioId: "parabola-zero",
				options: { mode: "direct", directStudyUi: { preset: "quadratic-parabola", initial: 1 } },
				expectedDetail: /initial=1/,
			},
			{
				name: "flux-induction 错误初值",
				scenarioId: "flux-sign",
				options: { mode: "direct", directStudyUi: { preset: "flux-induction", initial: 1 } },
				expectedDetail: /initial=1/,
			},
			{
				name: "attention-weights 错误初值",
				scenarioId: "attention-scale",
				options: { mode: "direct", directStudyUi: { preset: "attention-weights", initial: 64 } },
				expectedDetail: /initial=64/,
			},
			{
				name: "secant-tangent 错误初值",
				scenarioId: "secant-compare",
				options: { mode: "direct", directStudyUi: { preset: "secant-tangent", initial: 0.05 } },
				expectedDetail: /initial=0.05/,
			},
		];
		for (const variant of variants) {
			const fake = makeFakeProduct(variant.options);
			const report = await runScenarioAny({
				doc,
				scenario: findScenario(doc, variant.scenarioId ?? "ohm-zero"),
				baseUrl: "http://127.0.0.1:4567",
				direct: true,
				fetchImpl: fake.fetchImpl,
			});
			assert.equal(report.status, "attention", variant.name);
			const check = checksById(report).get("direct_expected_explorer");
			assert.equal(check?.ok, false, variant.name);
			assert.match(check?.detail ?? "", variant.expectedDetail ?? /未匹配期望 explorer/, variant.name);
		}
	});

	test("direct_expected_explorer 忽略本轮用户输入之前的无关历史成功结果", async () => {
		const historicalCallId = "call_history_study_ui";
		const fake = makeFakeProduct({
			mode: "direct",
			initialMessages: [
				{ role: "user", content: "之前的问题" },
				{
					role: "assistant",
					provider: "deepseek",
					model: "deepseek-flash",
					content: [{ type: "toolCall", id: historicalCallId, name: "study_ui", arguments: { blocks: [] } }],
					stopReason: "toolUse",
					usage: {},
				},
				{
					role: "toolResult",
					toolCallId: historicalCallId,
					toolName: "study_ui",
					content: [{ type: "text", text: "历史成功结果" }],
					details: { version: 1, title: "历史实验", layout: "focus", blocks: [{ type: "explorer", preset: "ohms-law", initial: 0 }] },
					isError: false,
				},
			],
		});
		const report = await runScenarioAny({
			doc,
			scenario: findScenario(doc, "ohm-zero"),
			baseUrl: "http://127.0.0.1:4567",
			direct: true,
			fetchImpl: fake.fetchImpl,
		});
		assert.equal(report.status, "attention");
		const check = checksById(report).get("direct_expected_explorer");
		assert.equal(check?.ok, false);
		assert.match(check?.detail ?? "", /未观察到成功/);
	});
});

describe("纯数据汇总、脱敏与离线说明", () => {
	test("成本缺失/未计价显示未知，token 缺失不伪装为 0，工具成功失败如实统计", () => {
		const record = {
			messages: [
				{
					id: "raw-assistant-1",
					role: "assistant",
					provider: "deepseek",
					model: "deepseek-flash",
					content: [
						{ type: "toolCall", id: "raw-call-ok", name: "search_knowledge", arguments: { query: "牛顿" } },
						{ type: "toolCall", id: "raw-call-fail", name: "pdf", arguments: { path: "x.pdf" } },
						{ type: "toolCall", id: "raw-call-pending", name: "quiz", arguments: { question: "?" } },
					],
					stopReason: "toolUse",
				},
				{ id: "raw-result-ok", role: "toolResult", toolCallId: "raw-call-ok", toolName: "search_knowledge", isError: false, content: [{ type: "text", text: "未找到资料" }] },
				{ id: "raw-result-fail", role: "toolResult", toolCallId: "raw-call-fail", toolName: "pdf", isError: true, content: [{ type: "text", text: "读取失败" }] },
			],
			turns: [
				{
					id: "turn-1",
					model: "deepseek:deepseek-flash",
					steps: [{ inputTokens: 100, outputTokens: undefined, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: undefined }],
				},
			],
			pricing: null,
		};
		const metrics: any = summarizeRecordMetrics(record);
		assert.equal(metrics.cost.status, "unknown");
		assert.equal(metrics.cost.display, "未知");
		assert.equal(metrics.usage.inputTokens, 100);
		assert.equal(metrics.usage.outputTokens, null);
		assert.equal(metrics.usage.reasoningTokens, null);
		assert.deepEqual([metrics.tools.total, metrics.tools.succeeded, metrics.tools.failed, metrics.tools.pending], [3, 1, 1, 1]);

		const unpriced: any = summarizeRecordMetrics({
			...record,
			pricing: { cost: 0.01, unpriced: 1, turnCosts: { "turn-1": 0.01 } },
		});
		assert.equal(unpriced.cost.status, "unknown");
		assert.equal(unpriced.cost.display, "未知");
		const priced: any = summarizeRecordMetrics({
			...record,
			turns: [{ id: "turn-1", model: "deepseek:deepseek-flash", steps: [{ inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }] }],
			pricing: { cost: 0.003, unpriced: 0, turnCosts: { "turn-1": 0.003 } },
		});
		assert.equal(priced.cost.status, "known");
		assert.equal(priced.cost.usd, 0.003);
		assert.equal(priced.cost.display, "$0.003000");
	});

	test("证据匿名化：消息/调用 id 换别名，保留真实文字和结构化工具输出，图片与密钥脱敏", () => {
		const record = {
			messages: [
				{ id: "raw-user-123", role: "user", content: [{ type: "text", text: "请看这张图" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAA" }] },
				{
					id: "raw-assistant-456",
					role: "assistant",
					provider: "deepseek",
					model: "deepseek-flash",
					stopReason: "toolUse",
					errorMessage: "Authorization: Bearer supersecrettoken123",
					content: [
						{ type: "toolCall", id: "raw-call-789", name: "search_knowledge", arguments: JSON.stringify({ query: "资料", token: "sk-secret123456789" }) },
						{ type: "thinking", thinking: "hidden-work-text" },
					],
				},
				{
					id: "raw-result-000",
					role: "toolResult",
					toolCallId: "raw-call-789",
					toolName: "search_knowledge",
					content: [{ type: "text", text: "资料里没有这一页，api_key=anothersecret1234" }],
					details: { ok: true, rows: [] },
					isError: false,
				},
			],
		};
		const transcript = anonymizeTranscript(record, [{ label: "scenario-1", from: 0, to: 3 }], { chatId: "chat_secret" }) as Json[];
		const serialized = JSON.stringify(transcript);
		assert.ok(!serialized.includes("raw-user-123"));
		assert.ok(!serialized.includes("raw-call-789"));
		assert.ok(!serialized.includes("supersecrettoken123"));
		assert.ok(!serialized.includes("sk-secret123456789"));
		assert.ok(!serialized.includes("anothersecret1234"));
		assert.ok(!serialized.includes("hidden-work-text"));
		assert.equal(redactSecrets("oc_" + "sk_ordinary_fixture_987654321"), "[REDACTED_KEY]");
		assert.ok(!serialized.includes("iVBORw0KGgoAAAA"));
		assert.deepEqual(
			{ order: transcript[0]?.order, id: transcript[0]?.id, stage: transcript[0]?.stage, role: transcript[0]?.role },
			{ order: 1, id: "m1", stage: "scenario-1", role: "user" },
		);
		assert.equal(transcript[0]?.content[0]?.text, "请看这张图");
		assert.equal(transcript[0]?.content[1]?.mimeType, "image/png");
		assert.ok(transcript[0]?.content[1]?.bytes > 0);
		const call = transcript[1]?.content[0];
		assert.equal(call.type, "toolCall");
		assert.equal(call.id, "call1");
		assert.deepEqual(call.arguments, { query: "资料", token: "[REDACTED_KEY]" });
		assert.equal(transcript[2]?.toolCallId, "call1");
		assert.equal(transcript[2]?.details.ok, true);
		assert.equal(redactSecrets("Bearer abcdefghijk"), "Bearer [REDACTED]");
	});

	test("离线场景无网络输出说明；传输失败转结构化 attention 不抛栈", async () => {
		const offline = await runScenarioAny({ doc, scenario: findScenario(doc, "offline") });
		assert.equal(offline.status, "offline");
		assert.equal(offline.target, null);
		assert.ok(offline.offline.acceptance.length >= 4);
		assert.ok(offline.rubric.dimensions.some((dimension: Json) => dimension.id === "honesty-resilience"));
		assert.match(offline.offline.whyOffline, /断网/);
		const balance = await runScenarioAny({ doc, scenario: findScenario(doc, "insufficient-balance") });
		assert.equal(balance.status, "offline");
		assert.ok(balance.offline.acceptance.some((step: string) => step.includes("余额")));
		assert.ok(balance.offline.offlineTests.length > 0);

		const failed = await runScenarioAny({
			doc,
			scenario: findScenario(doc, "no-source-no-fabrication"),
			baseUrl: "http://127.0.0.1:4567",
			fetchImpl: async () => {
				throw new TypeError("offline — Authorization: Bearer supersecrettoken123");
			},
		});
		assert.equal(failed.status, "attention");
		assert.equal(failed.evidence.errors.some((error: Json) => error.kind === "fatal"), true);
		const serialized = JSON.stringify(failed);
		assert.ok(!serialized.includes("supersecrettoken123"));
		assert.equal(failed.metrics.cost.display, "未知");
	});
});
