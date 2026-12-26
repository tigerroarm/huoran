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

	it("同一来源与题面得到同一 stableId；来源更新或换一本讲义时改变", () => {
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

		// 只推进来源修订时间也要区分，不能把旧版本的作答记到新来源上。
		const original = handbookFixture({ id: handbookId });
		writeHandbookFile({ ...original, updatedAt: "2026-12-27T10:00:00.000Z" });
		const updated = resolveLearningQuiz(query);
		assert.ok(updated);
		assert.notEqual(updated.stableId, first.stableId);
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

	it("stableId 对相同对话来源稳定，对话来源更新后改变，且与讲义来源区分", () => {
		const first = resolveLearningQuiz(chatInput);
		const second = resolveLearningQuiz(chatInput);
		assert.ok(first && second);
		assert.equal(first.stableId, second.stableId);

		writeChatFile({
			id: chatId,
			title: "导数对话课",
			updatedAt: "2026-12-27T10:00:00.000Z",
			messages: chatMessages(),
		});
		const updated = resolveLearningQuiz(chatInput);
		assert.ok(updated);
		assert.notEqual(updated.stableId, first.stableId);

		const handbook = resolveLearningQuiz({
			source: "handbook",
			handbookId: "hb_quiz0001",
			chapterId: "ch_speed_1",
			blockId: "blk_quiz",
		});
		assert.ok(handbook);
		assert.notEqual(handbook.stableId, updated.stableId);
	});
});
