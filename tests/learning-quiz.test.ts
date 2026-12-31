import assert from "node:assert/strict";
import fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";

// 必须在加载 config/server 模块前指向临时数据目录，避免碰到工作树里的真实数据。
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "lh-learning-quiz-"));
process.env.LH_DATA_DIR = TMP_DATA;

const HANDBOOK_DIR = path.join(TMP_DATA, "huoran", "handbooks");
const CHAT_DIR = path.join(TMP_DATA, "chats");

const { resolveLearningQuiz } = await import("../src/server/learning-quiz.ts");

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

const QUIZ_QUESTION = {
	prompt: "一质点做直线运动，位移 s(t)=t^2+3t。求 t=2 到 t=4 之间的平均速度。",
	options: ["9 米/秒", "18 米/秒", "6 米/秒"],
	answer: 0,
	explanation: "Δs=18 米，Δt=2 秒，平均速度为 9 米/秒。",
};

function handbookFixture(overrides: {
	id?: string;
	title?: string;
	updatedAt?: string;
	chapterUpdatedAt?: string;
	blocks?: unknown[];
} = {}): Record<string, unknown> {
	const id = overrides.id ?? "hb_quiz0001";
	const updatedAt = overrides.updatedAt ?? "2026-12-26T10:00:00.000Z";
	return {
		version: 1,
		id,
		title: overrides.title ?? "高数导数入门课",
		topic: "导数",
		status: "ready",
		outline: [{ title: "平均速度与瞬时速度", goal: "会算平均速度" }],
		chapters: [
			{
				id: "ch_speed_1",
				index: 0,
				title: "平均速度与瞬时速度",
				goal: "分清平均速度与瞬时速度",
				updatedAt: overrides.chapterUpdatedAt ?? updatedAt,
				blocks: overrides.blocks ?? [
					{ id: "blk_intro", type: "section", title: "先看变化量", body: "平均速度等于位移差除以时间差。" },
					{
						id: "blk_quiz",
						type: "quiz",
						question: QUIZ_QUESTION.prompt,
						options: [
							{ label: "A", text: "9 米/秒" },
							{ label: "B", text: "18 米/秒" },
							{ label: "C", text: "6 米/秒" },
						],
						answer: "A",
						explanation: QUIZ_QUESTION.explanation,
					},
					{
						id: "blk_ambiguous_number",
						type: "quiz",
						question: "下面哪个选项是 1？",
						options: [
							{ label: "A", text: "2" },
							{ label: "B", text: "1" },
						],
						answer: "1",
						explanation: "序号与文本指向不同选项，不能猜测。",
					},
					{
						id: "blk_unmatched",
						type: "quiz",
						question: "这句自测怎么回答？",
						options: [
							{ label: "A", text: "能说清" },
							{ label: "B", text: "还需要看书" },
						],
						answer: "先如实记下来",
						explanation: "模型给出的答案不在选项里。",
					},
					{
						id: "blk_duplicate_options",
						type: "quiz",
						question: "重复选项不能判分",
						options: [
							{ label: "A", text: "同一个" },
							{ label: "B", text: "同一个" },
						],
						answer: "A",
						explanation: "选项文本重复。",
					},
				],
			},
		],
		createdAt: "2026-12-26T09:00:00.000Z",
		updatedAt,
	};
}

function writeHandbookFile(record: Record<string, unknown>): void {
	fs.mkdirSync(HANDBOOK_DIR, { recursive: true });
	fs.writeFileSync(path.join(HANDBOOK_DIR, `${String(record.id)}.json`), JSON.stringify(record, null, "\t"));
}

function writeChatFile(input: {
	id: string;
	title?: string;
	updatedAt?: string;
	messages: unknown[];
}): void {
	fs.mkdirSync(CHAT_DIR, { recursive: true });
	const record = {
		version: 2,
		id: input.id,
		title: input.title ?? "导数对话课",
		createdAt: "2026-12-26T09:00:00.000Z",
		updatedAt: input.updatedAt ?? "2026-12-26T10:00:00.000Z",
		messages: input.messages,
	};
	fs.writeFileSync(path.join(CHAT_DIR, `${input.id}.json`), JSON.stringify(record, null, "\t"));
}

function chatMessages(input: {
	toolCallId?: string;
	toolName?: string;
	details?: unknown;
	isError?: boolean;
	withResult?: boolean;
} = {}): unknown[] {
	const toolCallId = input.toolCallId ?? "call_study_ui_1";
	const toolName = input.toolName ?? "study_ui";
	const details = input.details ?? {
		title: "瞬时速度辨析",
		summary: "先把平均速度和瞬时速度分开。",
		blocks: [
			{
				type: "quiz",
				question: "下面哪个量对应某一时刻？",
				options: ["平均速度", "瞬时速度", "总路程"],
				answer: "B",
				explanation: "瞬时速度对应一个时刻，平均速度对应一段时间。",
			},
		],
	};
	const messages: unknown[] = [
		{
			id: "msg_assistant_1",
			role: "assistant",
			content: [
				{ type: "text", text: "看图理解一下。" },
				{ type: "toolCall", id: toolCallId, name: toolName, arguments: { title: "瞬时速度辨析" } },
			],
			stopReason: "toolUse",
			timestamp: 1_766_700_000_000,
		},
	];
	if (input.withResult !== false) {
		messages.push({
			id: "msg_result_1",
			role: "toolResult",
			toolCallId,
			toolName,
			content: [{ type: "text", text: "ok" }],
			details,
			isError: input.isError ?? false,
			timestamp: 1_766_700_001_000,
		});
	}
	return messages;
}

describe("resolveLearningQuiz 讲义来源", () => {
	const handbookId = "hb_quiz0001";
	writeHandbookFile(handbookFixture({ id: handbookId }));

	it("从已存储讲义的章节与块解析题目，并返回真实标题", () => {
		const resolved = resolveLearningQuiz({
			source: "handbook",
			handbookId,
			chapterId: "ch_speed_1",
			blockId: "blk_quiz",
		});
		assert.ok(resolved);
		assert.equal(resolved.source, "handbook");
		assert.equal(resolved.sourceId, handbookId);
		assert.equal(resolved.courseTitle, "高数导数入门课");
		assert.equal(resolved.topicTitle, "平均速度与瞬时速度");
		assert.deepEqual(resolved.question, QUIZ_QUESTION);
		assert.match(resolved.stableId, /^quiz_[a-f0-9]{64}$/);
	});

	it("忽略客户端伪造的题面、答案、主题、分数、choice 与 reasoning", () => {
		const input = {
			source: "handbook",
			handbookId,
			chapterId: "ch_speed_1",
			blockId: "blk_quiz",
			question: { prompt: "伪造题面", options: ["伪造"], answer: 0, explanation: "伪造" },
			prompt: "伪造题面",
			options: ["伪造"],
			answer: 2,
			courseTitle: "伪造课程",
			topicTitle: "伪造知识点",
			score: 100,
			choice: 2,
			reasoning: "伪造推理",
		};
		const resolved = resolveLearningQuiz(input);
		assert.ok(resolved);
		assert.deepEqual(resolved.question, QUIZ_QUESTION);
		assert.equal(resolved.courseTitle, "高数导数入门课");
		assert.equal(resolved.topicTitle, "平均速度与瞬时速度");
	});

	it("题号式答案只在唯一命中时采用，歧义数字、未命中与重复选项都返回 null", () => {
		assert.equal(resolveLearningQuiz({
			source: "handbook", handbookId, chapterId: "ch_speed_1", blockId: "blk_ambiguous_number",
		}), null);
		assert.equal(resolveLearningQuiz({
			source: "handbook", handbookId, chapterId: "ch_speed_1", blockId: "blk_unmatched",
		}), null);
		assert.equal(resolveLearningQuiz({
			source: "handbook", handbookId, chapterId: "ch_speed_1", blockId: "blk_duplicate_options",
		}), null);
	});

	it("兼容标点、词头、全角、自定义标签、完整正文与一基序号，冲突或重复拒判", () => {
		const formatId = "hb_format001";
		const options = [
			{ label: "A", text: "割线长度" },
			{ label: "B", text: "切线斜率" },
			{ label: "C", text: "函数极值" },
		];
		writeHandbookFile(handbookFixture({
			id: formatId,
			blocks: [
				{ id: "blk_dot", type: "quiz", question: "题1", options, answer: "B.", explanation: "" },
				{ id: "blk_prefix", type: "quiz", question: "题2", options, answer: "答案：Ｃ", explanation: "" },
				{ id: "blk_caesura", type: "quiz", question: "题3", options, answer: "B、", explanation: "" },
				{ id: "blk_custom", type: "quiz", question: "题4", options: [{ label: "甲", text: "割线长度" }, { label: "乙", text: "切线斜率" }], answer: "乙.", explanation: "" },
				{ id: "blk_text", type: "quiz", question: "题5", options, answer: "切线斜率", explanation: "" },
				{ id: "blk_number", type: "quiz", question: "题6", options, answer: "２", explanation: "" },
				{ id: "blk_label_text_conflict", type: "quiz", question: "题7", options: [{ label: "A", text: "B" }, { label: "B", text: "C" }], answer: "B", explanation: "" },
				{ id: "blk_loose_tail", type: "quiz", question: "题8", options, answer: "B. 无关说明", explanation: "" },
				{ id: "blk_duplicate_labels", type: "quiz", question: "题9", options: [{ label: "A", text: "甲" }, { label: "A", text: "乙" }], answer: "A", explanation: "" },
			],
		}));
		const expected: Array<[string, number | null]> = [
			["blk_dot", 1],
			["blk_prefix", 2],
			["blk_caesura", 1],
			["blk_custom", 1],
			["blk_text", 1],
			["blk_number", 1],
			["blk_label_text_conflict", null],
			["blk_loose_tail", null],
			["blk_duplicate_labels", null],
		];
		for (const [blockId, answer] of expected) {
			const resolved = resolveLearningQuiz({ source: "handbook", handbookId: formatId, chapterId: "ch_speed_1", blockId });
			assert.equal(resolved?.question.answer ?? null, answer, blockId);
		}
	});

	it("非 quiz 块、未知章节或块、缺失讲义与非法输入均返回 null", () => {
		assert.equal(resolveLearningQuiz({
			source: "handbook", handbookId, chapterId: "ch_speed_1", blockId: "blk_intro",
		}), null);
		assert.equal(resolveLearningQuiz({
			source: "handbook", handbookId, chapterId: "missing_chapter", blockId: "blk_quiz",
		}), null);
		assert.equal(resolveLearningQuiz({
			source: "handbook", handbookId, chapterId: "ch_speed_1", blockId: "missing_block",
		}), null);
		assert.equal(resolveLearningQuiz({
			source: "handbook", handbookId: "hb_missing", chapterId: "ch_speed_1", blockId: "blk_quiz",
		}), null);
		for (const invalid of [null, undefined, "handbook", [], {}, { source: "unknown" }, { source: "handbook", handbookId }]) {
			assert.equal(resolveLearningQuiz(invalid), null);
		}
	});

	it("stableId 只绑定来源定位与题干/选项/答案；标题、时间、解析与其他章节变化不变", () => {
		const query = { source: "handbook", handbookId, chapterId: "ch_speed_1", blockId: "blk_quiz" };
		const first = resolveLearningQuiz(query);
		const second = resolveLearningQuiz(query);
		assert.ok(first && second);
		assert.equal(first.stableId, second.stableId);

		const otherId = "hb_quiz0002";
		writeHandbookFile(handbookFixture({ id: otherId }));
		const other = resolveLearningQuiz({ ...query, handbookId: otherId });
		assert.ok(other);
		assert.notEqual(other.stableId, first.stableId);

		const original = handbookFixture({ id: handbookId });
		const originalChapter = (original.chapters as Array<Record<string, unknown>>)[0]!;
		const quizOptions = [
			{ label: "A", text: "9 米/秒" },
			{ label: "B", text: "18 米/秒" },
			{ label: "C", text: "6 米/秒" },
		];
		const quizBlock = {
			id: "blk_quiz",
			type: "quiz",
			question: QUIZ_QUESTION.prompt,
			options: quizOptions,
			answer: "A",
			explanation: QUIZ_QUESTION.explanation,
		};
		const writeQuizBlocks = (blocks: unknown[]) => {
			writeHandbookFile({
				...original,
				chapters: [{ ...originalChapter, blocks }],
			});
		};

		// 改标题、推进时间、改其他章节（或同章其他块）都不应把同一道题变成新题。
		writeHandbookFile({
			...original,
			title: "改过标题的讲义",
			updatedAt: "2026-12-28T10:00:00.000Z",
			chapters: [
				{ ...originalChapter, updatedAt: "2026-12-28T10:00:00.000Z" },
				{ id: "ch_other", index: 1, title: "其他章节", goal: "", updatedAt: "2026-12-28T10:00:00.000Z", blocks: [{ id: "blk_other", type: "section", body: "其他章节改动" }] },
			],
		});
		const metaChanged = resolveLearningQuiz(query);
		assert.ok(metaChanged);
		assert.equal(metaChanged.stableId, first.stableId);

		// 解析改动也不属于题目本体。
		writeQuizBlocks([{ ...quizBlock, explanation: "只改了讲解，不是新题。" }]);
		const explanationChanged = resolveLearningQuiz(query);
		assert.ok(explanationChanged);
		assert.equal(explanationChanged.stableId, first.stableId);

		// 题干、选项或正确答案真正变化时才换 ID。
		const contentVariants: Array<Record<string, unknown>> = [
			{ question: "改过的题干" },
			{ options: [{ label: "A", text: "9 米/秒" }, { label: "B", text: "20 米/秒" }, { label: "C", text: "6 米/秒" }] },
			{ answer: "B" },
		];
		for (const variant of contentVariants) {
			writeQuizBlocks([{ ...quizBlock, ...variant }]);
			const changed = resolveLearningQuiz(query);
			assert.ok(changed);
			assert.notEqual(changed.stableId, first.stableId);
		}
		writeHandbookFile(original);
	});
});

describe("resolveLearningQuiz 对话 study_ui 来源", () => {
	const chatId = "chat_quiz_valid";
	const chatInput = {
		source: "chat",
		chatId,
		toolCallId: "call_study_ui_1",
		blockIndex: 1,
	};
	writeChatFile({ id: chatId, title: "导数对话课", messages: chatMessages() });

	it("通过视图投影与 normalizeStudyUi 定位 quiz 块，块下标从 0 开始", () => {
		const resolved = resolveLearningQuiz({
			...chatInput,
			choice: 2,
			reasoning: "伪造推理",
			question: { prompt: "伪造题面", options: ["伪造"], answer: 0, explanation: "伪造" },
			answer: 0,
			score: 100,
			courseTitle: "伪造课程",
			topicTitle: "伪造知识点",
		});
		assert.ok(resolved);
		assert.equal(resolved.source, "chat");
		assert.equal(resolved.sourceId, chatId);
		assert.equal(resolved.courseTitle, "导数对话课");
		assert.equal(resolved.topicTitle, "瞬时速度辨析");
		assert.deepEqual(resolved.question, {
			prompt: "下面哪个量对应某一时刻？",
			options: ["平均速度", "瞬时速度", "总路程"],
			answer: 1,
			explanation: "瞬时速度对应一个时刻，平均速度对应一段时间。",
		});
		assert.match(resolved.stableId, /^quiz_[a-f0-9]{64}$/);

		// summary 被 normalizeStudyUi 预置为 explain 块，原 quiz 因此位于下标 1。
		assert.equal(resolveLearningQuiz({ ...chatInput, blockIndex: 0 }), null);
	});

	it("歧义数字答案经 normalizeStudyUi 降级后无法判分", () => {
		const ambiguousChat = "chat_quiz_ambiguous";
		writeChatFile({
			id: ambiguousChat,
			title: "歧义题",
			messages: chatMessages({
				details: {
					title: "数字歧义",
					blocks: [{
						type: "quiz",
						question: "答案是 1 吗？",
						options: ["2", "1"],
						answer: "1",
						explanation: "序号与文本指向不同选项。",
					}],
				},
			}),
		});
		assert.equal(
			resolveLearningQuiz({ source: "chat", chatId: ambiguousChat, toolCallId: "call_study_ui_1", blockIndex: 0 }),
			null,
		);
	});

	it("无损解码历史 quiz；位置/旧别名冲突和空选项不产生真实学习证据", async () => {
		const { learningQuizPost } = await import("../src/server/learning-http.ts");
		const { learningFile } = await import("../src/store/learning.ts");
		const encoded = (label: string, value: string) => JSON.stringify({ label, value });
		const question = "二分查找中点小于目标，去哪一边？";
		const fixture = (suffix: string, options: unknown[], answer: string) => {
			const id = `chat_quiz_legacy_${suffix}`;
			writeChatFile({
				id,
				messages: chatMessages({
					details: { title: "二分查找", blocks: [{ type: "quiz", question, options, answer }] },
				}),
			});
			return { source: "chat", chatId: id, toolCallId: "call_study_ui_1", blockIndex: 0 };
		};
		const post = (target: ReturnType<typeof fixture>, choice: number) => learningQuizPost(new Request(
			"http://localhost/api/huoran/learning/quiz", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...target, choice, reasoning: "自行推理", guessed: false }),
			},
		));
		const before = fs.existsSync(learningFile()) ? fs.readFileSync(learningFile()) : null;
		const invalid = [
			fixture("empty", ["", "右半段", "左半段"], "B"),
			fixture("conflict", [encoded("右半段", "b"), encoded("左半段", "a")], "B"),
			fixture("duplicate", [encoded("右半段", "right"), encoded("左半段", "right")], "right"),
		];
		for (const target of invalid) {
			assert.equal(resolveLearningQuiz(target), null);
			const response = await post(target, 1);
			assert.equal(response.status, 200);
			assert.deepEqual(await response.json(), { ungraded: true });
		}
		assert.deepEqual(fs.existsSync(learningFile()) ? fs.readFileSync(learningFile()) : null, before);
		const valid = fixture("valid", [encoded("右半段", "right"), encoded("左半段", "left")], "right");
		assert.deepEqual(resolveLearningQuiz(valid)?.question, { prompt: question, options: ["右半段", "左半段"], answer: 0, explanation: "" });
		const response = await post(valid, 0);
		assert.equal(response.status, 200);
		const result = await response.json();
		assert.equal(result.attempt.correct, true);
		assert.equal(result.attempt.choice, 0);
		assert.equal(fs.existsSync(learningFile()), true);
	});

	it("白板主动求助先登记 hint，后续答对不能写成独立证据，非法同时提交被拒绝", async () => {
		const { learningQuizPost } = await import("../src/server/learning-http.ts");
		const chatId = "chat_board_hint";
		writeChatFile({ id: chatId, messages: chatMessages({details:{title:"测试白板提示", blocks:[{type:"quiz",question:"三层局部导数连乘是什么？",options:["加法","乘法"],answer:"B",explanation:"链式法则"}]}}) });
		const target = {source:"chat",chatId,toolCallId:"call_study_ui_1",blockIndex:0};
		const post = (extra:Record<string,unknown>) => learningQuizPost(new Request("http://localhost/api/huoran/learning/quiz",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...target,...extra})}));
		assert.equal((await post({choice:1,hintRequested:true})).status,400);
		const hint = await post({choice:null,hintRequested:true});
		assert.equal(hint.status,200); assert.deepEqual(await hint.json(),{viewed:true});
		const grade=await post({choice:1,reasoning:"刚获得导师提示"});
		assert.equal(grade.status,200);
		const result=await grade.json(); assert.equal(result.attempt.correct,true);assert.equal(result.attempt.assistance,"hint");
	});
	it("白板求助必须能读取真实题目；源恢复后重新登记才允许提示", async () => {
		const { learningQuizPost } = await import("../src/server/learning-http.ts");
		const { learningFile } = await import("../src/store/learning.ts");
		const chatId = "chat_whiteboard_unreadable";
		const target = {source:"chat",chatId,toolCallId:"call_study_ui_1",blockIndex:0};
		const post = (extra:Record<string,unknown>) => learningQuizPost(new Request("http://localhost/api/huoran/learning/quiz",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...target,...extra})}));
		const before = fs.existsSync(learningFile()) ? fs.readFileSync(learningFile()) : null;
		fs.mkdirSync(CHAT_DIR, {recursive:true});
		fs.writeFileSync(path.join(CHAT_DIR, chatId + ".json"), "{broken");
		const rejected = await post({choice:null,hintRequested:true});
		assert.equal(rejected.status,409);
		assert.match((await rejected.json()).error,/无法确认/);
		assert.deepEqual(fs.existsSync(learningFile()) ? fs.readFileSync(learningFile()) : null, before);
		writeChatFile({id:chatId,messages:chatMessages({details:{blocks:[{type:"quiz",question:"什么是导数？",options:["甲","乙"],answer:"B"}]}})});
		const hint = await post({choice:null,hintRequested:true});
		assert.equal(hint.status,200);
		assert.deepEqual(await hint.json(),{viewed:true});
		const answer = await post({choice:1});
		assert.equal(answer.status,200);
		assert.equal((await answer.json()).attempt.assistance,"hint");
	});
	it("无选项的参考自查题可查看但不参与真实自动判分，学习档案不变", async () => {
		const { learningQuizPost } = await import("../src/server/learning-http.ts");
		const { learningFile } = await import("../src/store/learning.ts");
		const chatId = "chat_reference_only";
		writeChatFile({
			id: chatId,
			messages: chatMessages({
				details: { blocks: [{ type: "quiz", question: "2+2?", answer: "4", explanation: "两个二相加。" }] },
			}),
		});
		const target = { source: "chat", chatId, toolCallId: "call_study_ui_1", blockIndex: 0 };
		assert.equal(resolveLearningQuiz(target), null);
		const before = fs.existsSync(learningFile()) ? fs.readFileSync(learningFile()) : null;
		for (const choice of [null, 0]) {
			const response = await learningQuizPost(new Request("http://localhost/api/huoran/learning/quiz", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...target, choice }),
			}));
			assert.equal(response.status, 200);
			assert.deepEqual(await response.json(), { ungraded: true });
		}
		assert.deepEqual(fs.existsSync(learningFile()) ? fs.readFileSync(learningFile()) : null, before);
	});

	it("失败结果、悬空调用、非 study_ui 工具与非法块下标均返回 null", () => {
		const errorChat = "chat_quiz_error";
		writeChatFile({ id: errorChat, messages: chatMessages({ isError: true }) });
		assert.equal(resolveLearningQuiz({ source: "chat", chatId: errorChat, toolCallId: "call_study_ui_1", blockIndex: 1 }), null);

		const danglingChat = "chat_quiz_dangling";
		writeChatFile({ id: danglingChat, messages: chatMessages({ withResult: false }) });
		assert.equal(resolveLearningQuiz({ source: "chat", chatId: danglingChat, toolCallId: "call_study_ui_1", blockIndex: 1 }), null);

		const otherToolChat = "chat_quiz_other_tool";
		writeChatFile({ id: otherToolChat, messages: chatMessages({ toolName: "other_tool" }) });
		assert.equal(resolveLearningQuiz({ source: "chat", chatId: otherToolChat, toolCallId: "call_study_ui_1", blockIndex: 1 }), null);

		for (const blockIndex of [-1, 1.5, "1", 99, Number.NaN]) {
			assert.equal(resolveLearningQuiz({ ...chatInput, blockIndex }), null);
		}
		assert.equal(resolveLearningQuiz({ ...chatInput, chatId: "chat_missing" }), null);
		assert.equal(resolveLearningQuiz({ ...chatInput, toolCallId: "call_missing" }), null);
		assert.equal(resolveLearningQuiz(null), null);
	});

	it("stableId 对话题块稳定；追加消息、标题与时间变化不变，题干/选项/答案变化才变，且与讲义来源区分", () => {
		const first = resolveLearningQuiz(chatInput);
		const second = resolveLearningQuiz(chatInput);
		assert.ok(first && second);
		assert.equal(first.stableId, second.stableId);

		const quizBlock = (patch: Record<string, unknown>) => ({
			type: "quiz",
			question: "下面哪个量对应某一时刻？",
			options: ["平均速度", "瞬时速度", "总路程"],
			answer: "B",
			explanation: "瞬时速度对应一个时刻，平均速度对应一段时间。",
			...patch,
		});
		const detailsWith = (patch: Record<string, unknown>) => ({
			title: "瞬时速度辨析",
			summary: "先把平均速度和瞬时速度分开。",
			blocks: [quizBlock(patch)],
		});

		// 追加聊天消息并改标题/更新时间，同一工具题块仍应命中原题。
		writeChatFile({
			id: chatId,
			title: "改了标题的对话",
			updatedAt: "2026-12-28T10:00:00.000Z",
			messages: [
				...chatMessages(),
				{
					id: "msg_user_extra",
					role: "user",
					content: [{ type: "text", text: "再追问一句" }],
					timestamp: 1_766_700_002_000,
				},
			],
		});
		const metaChanged = resolveLearningQuiz(chatInput);
		assert.ok(metaChanged);
		assert.equal(metaChanged.stableId, first.stableId);

		// 题干、选项或正确答案真正变化时才换 ID。
		const contentVariants: Array<Record<string, unknown>> = [
			{ question: "改过的题干" },
			{ options: ["平均速度", "瞬时速度", "新增选项"] },
			{ answer: "A" },
		];
		for (const patch of contentVariants) {
			writeChatFile({ id: chatId, messages: chatMessages({ details: detailsWith(patch) }) });
			const changed = resolveLearningQuiz(chatInput);
			assert.ok(changed);
			assert.notEqual(changed.stableId, first.stableId);
		}
		writeChatFile({ id: chatId, title: "导数对话课", messages: chatMessages() });

		const handbook = resolveLearningQuiz({
			source: "handbook",
			handbookId: "hb_quiz0001",
			chapterId: "ch_speed_1",
			blockId: "blk_quiz",
		});
		assert.ok(handbook);
		assert.notEqual(handbook.stableId, first.stableId);
	});
});
