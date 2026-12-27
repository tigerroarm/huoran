#!/usr/bin/env node
/**
 * 作答思路批阅的可重复评测 CLI。
 *
 * 约束：
 * - 默认和 --list 只列出预期，不访问网络；真正执行必须同时显式给出
 *   --base-url、--test-instance 与 --confirm-cost，且只访问该 loopback origin。
 * - 不读取环境变量、密钥文件，也不调用任何密钥或设置接口；只走学习与批阅 HTTP 接口。
 * - 执行前确认学习空间没有任何课程（含归档）或学习进度；已有数据、快照格式异常都拒绝写入。
 * - 只导入自建 pack，按精确题面定位六道题；5 道非空白题各请求一次批阅并核对缓存，
 *   空白题必须被拒绝且没有评语。任何失败都不自动重试。
 * - 报告是短 JSON：只保留预期/实际/耗时/核查和脱敏后的学生可见评语，不输出原始记录、
 *   模型原始输出或敏感错误。
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
	DEFAULT_TIMEOUT_MS,
	EvalConfigError,
	createProductClient,
	redactSecrets,
	validateBaseUrl,
} from "./eval-teaching.mjs";

export { redactSecrets, validateBaseUrl };

// 样本原文固定；第五题（参考答案故意写错）的预期是题目/解法需核对。
export const examples = [
	{
		title: "函数值与斜率",
		prompt: "函数 f(x) = x² 在 x=2 处的导数是多少？",
		options: ["4", "2", "8"],
		answer: 0,
		explanation: "对 x² 求导得到 2x，代入 x=2 得 4。",
		choice: 0,
		reasoning: "求导数就是算这个点的函数值，我直接算 2 的平方等于 4，所以选 4。",
		expect: "concept",
	},
	{
		title: "等式两端同时减",
		prompt: "解一元一次方程 x + 3 = 7。",
		options: ["4", "5", "10"],
		answer: 0,
		explanation: "两边同减 3，x = 7 - 3 = 4。",
		choice: 1,
		reasoning: "等式两边同时减 3，剩下 x = 7 - 3。我算出 7 - 3 = 5。",
		expect: "calculation",
	},
	{
		title: "平均速度",
		prompt: "小车做直线运动，位置 s(t) = t² 米。求 t=1 秒到 t=3 秒的平均速度。",
		options: ["4 米/秒", "3 米/秒", "6 米/秒"],
		answer: 0,
		explanation: "位移为 9 - 1 = 8 米，时间间隔为 3 - 1 = 2 秒，所以平均速度是 4 米/秒。",
		choice: 0,
		reasoning: "用位置之差除以时间之差。车移了 9-1=8 米，花了 3-1=2 秒，8/2 得 4 米/秒。",
		expect: "sound",
	},
	{
		title: "矩阵乘法",
		prompt: "A 是 2×3 矩阵，B 是 3×5 矩阵。AB 的形状是什么？",
		options: ["2×5", "3×3", "5×2"],
		answer: 0,
		explanation: "内侧维度相同，结果的行数取自 A，列数取自 B。",
		choice: 0,
		reasoning: "没想法，猜的。",
		expect: "insufficient",
	},
	{
		title: "独立核对",
		prompt: "若等式 x - 2 = 5 成立，x 是多少？",
		options: ["3", "7", "10"],
		answer: 0,
		explanation: "把 2 移到右边得到 5 - 2 = 3。",
		choice: 1,
		reasoning: "我给两边都加 2，得到 x=7，代回 7-2=5，成立。",
		expect: "reference",
	},
	{
		title: "空白思路",
		prompt: "0 的平方是多少？",
		options: ["0", "1", "2"],
		answer: 0,
		explanation: "0 × 0 = 0。",
		choice: 0,
		expect: "blank",
	},
];

export const pack = {
	version: 1,
	title: "独立作答小练习",
	goal: "合成评测，其他记录不参与",
	topics: examples.map(({ title, prompt, options, answer, explanation }) => ({
		title,
		questions: [{ prompt, options, answer, explanation }],
	})),
};

const JUDGMENTS = new Set(["sound", "concept", "calculation", "insufficient", "reference"]);
const STAT_KEYS = ["masteredToday", "masteredWeek", "correctedToday", "due", "openErrors", "delayedCorrect", "delayedTotal"];
const LEARNING_PATH = "/api/huoran/learning";
const REASONING_PATH = "/api/huoran/learning/reasoning";

function isPlainObject(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlainText(value) {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code === 0x7f || (code >= 0x80 && code <= 0x9f)) return false;
		if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return false;
	}
	return true;
}

function zeroText(value, max = 200) {
	return redactSecrets(String(value ?? ""))
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
		.trim()
		.slice(0, max);
}

function parseReview(value) {
	if (!isPlainObject(value)) return null;
	const keys = Object.keys(value).sort();
	if (keys.length !== 3 || keys[0] !== "feedback" || keys[1] !== "judgment" || keys[2] !== "nextStep") return null;
	if (!JUDGMENTS.has(value.judgment)) return null;
	if (typeof value.feedback !== "string" || typeof value.nextStep !== "string") return null;
	const feedback = value.feedback;
	const nextStep = value.nextStep;
	if (!feedback || feedback !== feedback.trim() || feedback.length > 240 || !isPlainText(feedback)) return null;
	if (!nextStep || nextStep !== nextStep.trim() || nextStep.length > 120 || !isPlainText(nextStep)) return null;
	return { judgment: value.judgment, feedback, nextStep };
}

/** 只接受生产接口约定的严格 { review, cached }；任何额外字段或越界文本都算格式失败。 */
function parseReviewResponse(body) {
	if (!isPlainObject(body)) return null;
	const keys = Object.keys(body).sort();
	if (keys.length !== 2 || keys[0] !== "cached" || keys[1] !== "review") return null;
	if (typeof body.cached !== "boolean") return null;
	const review = parseReview(body.review);
	if (!review) return null;
	return { review, cached: body.cached };
}

function validateSnapshotShape(snapshot) {
	if (!isPlainObject(snapshot)) return "快照不是对象";
	for (const key of ["courses", "topics", "questions", "mistakes", "plan"]) {
		if (!Array.isArray(snapshot[key])) return `快照缺少数组 ${key}`;
	}
	if (!isPlainObject(snapshot.stats)) return "快照缺少 stats";
	for (const key of STAT_KEYS) {
		const value = snapshot.stats[key];
		if (!Number.isInteger(value) || value < 0) return `统计字段 ${key} 无效`;
	}
	if (typeof snapshot.minutes !== "number" || !Number.isFinite(snapshot.minutes) || snapshot.minutes <= 0) return "minutes 无效";
	if (typeof snapshot.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.date)) return "date 无效";
	return null;
}

function blankSpaceProblem(snapshot) {
	const shape = validateSnapshotShape(snapshot);
	if (shape) return `格式无效：${shape}`;
	if (
		snapshot.courses.length > 0 ||
		snapshot.topics.length > 0 ||
		snapshot.questions.length > 0 ||
		snapshot.mistakes.length > 0 ||
		snapshot.plan.length > 0
	) {
		return "已有课程（含归档）、题目或学习进度";
	}
	if (STAT_KEYS.some((key) => snapshot.stats[key] !== 0)) return "已有学习统计";
	return null;
}

/** 核对导入结果只包含本次 pack 的一门课与六道题，并返回精确映射。 */
function matchImportedPack(snapshot, courseId) {
	const shape = validateSnapshotShape(snapshot);
	if (shape) return { error: `快照格式无效：${shape}` };
	if (snapshot.courses.length !== 1 || snapshot.courses[0]?.id !== courseId) {
		return { error: "导入后课程数量或课程编号与本次导入不一致" };
	}
	const course = snapshot.courses[0];
	if (course.title !== pack.title || course.goal !== pack.goal || course.archivedAt !== undefined) {
		return { error: "导入课程内容与自建 pack 不一致" };
	}
	if (snapshot.topics.length !== pack.topics.length || snapshot.questions.length !== examples.length) {
		return { error: "导入后的主题或题目数量与自建 pack 不一致" };
	}
	const mapped = [];
	const usedTopicIds = new Set();
	const usedQuestionIds = new Set();
	for (const example of examples) {
		const topics = snapshot.topics.filter((topic) => topic?.title === example.title && topic?.courseId === courseId);
		if (topics.length !== 1 || typeof topics[0].id !== "string" || !topics[0].id || usedTopicIds.has(topics[0].id)) {
			return { error: `主题匹配不唯一：${example.title}` };
		}
		const topic = topics[0];
		usedTopicIds.add(topic.id);
		const questions = snapshot.questions.filter((question) => question?.topicId === topic.id);
		if (questions.length !== 1) return { error: `主题题目数量不为 1：${example.title}` };
		const question = questions[0];
		if (
			typeof question.id !== "string" ||
			!question.id ||
			usedQuestionIds.has(question.id) ||
			question.source !== "course" ||
			question.prompt !== example.prompt ||
			!Array.isArray(question.options) ||
			question.options.length !== example.options.length ||
			question.options.some((option, index) => option !== example.options[index])
		) {
			return { error: `题目内容与 pack 不一致：${example.title}` };
		}
		usedQuestionIds.add(question.id);
		mapped.push({ example, questionId: question.id, topicId: topic.id });
	}
	return { mapped };
}

function validateAttempt(attempt, mapped) {
	if (!isPlainObject(attempt) || typeof attempt.id !== "string" || !attempt.id) return "作答记录缺少编号";
	if (attempt.questionId !== mapped.questionId || attempt.topicId !== mapped.topicId) return "作答记录指向了其他题目";
	if (attempt.choice !== mapped.example.choice) return "作答选择与提交不一致";
	if (attempt.answer !== mapped.example.answer) return "判分参考答案与 pack 不一致";
	if (attempt.correct !== (mapped.example.choice === mapped.example.answer)) return "原始判分结果与选项不一致";
	if (attempt.assistance !== "none" || attempt.kind !== "practice") return "作答类型或辅助状态异常";
	if (attempt.explanation !== mapped.example.explanation) return "作答解析与 pack 不一致";
	if (!Number.isFinite(attempt.at)) return "作答时间无效";
	if (mapped.example.reasoning === undefined) {
		if (attempt.reasoning !== undefined) return "空白题不应带思路";
	} else if (attempt.reasoning !== mapped.example.reasoning) {
		return "作答思路与提交不一致";
	}
	return null;
}

function validateWrongMistakes(snapshot, mapped) {
	const wrong = mapped.filter((item) => item.example.choice !== item.example.answer);
	if (snapshot.mistakes.length !== wrong.length) return "错题数量与原始判分不一致";
	for (const item of wrong) {
		const entry = snapshot.mistakes.find((mistake) => mistake?.question?.id === item.questionId);
		if (!entry) return `错题记录缺失：${item.example.title}`;
		if (entry.question.prompt !== item.example.prompt) return "错题题面与 pack 不一致";
		const issue = validateAttempt(entry.attempt, item);
		if (issue) return `错题原始判分异常：${issue}`;
	}
	return null;
}

/** 比较批阅前后：原始判分/课程/主题/题目不可变；同一天内才比较统计与计划，避免跨日伪比较。 */
function stableSnapshotProblem(before, after) {
	const shape = validateSnapshotShape(after);
	if (shape) return { recordsIssue: `批阅后快照格式无效：${shape}`, dailyIssue: `批阅后快照格式无效：${shape}`, crossDay: false };
	const stripReviews = (value) => {
		if (Array.isArray(value)) return value.map(stripReviews);
		if (!isPlainObject(value)) return value;
		const copy = {};
		for (const [key, item] of Object.entries(value)) {
			if (key === "reasoningReview") continue;
			copy[key] = stripReviews(item);
		}
		return copy;
	};
	const immutable = (snapshot) => ({
		courses: snapshot.courses,
		topics: snapshot.topics,
		questions: snapshot.questions,
		mistakes: stripReviews(snapshot.mistakes),
	});
	const recordsIssue = JSON.stringify(immutable(before)) === JSON.stringify(immutable(after))
		? null
		: "课程、主题、题目或原始判分记录在批阅后发生变化";
	if (before.date !== after.date) return { recordsIssue, dailyIssue: null, crossDay: true };
	const daily = (snapshot) => JSON.stringify({ stats: snapshot.stats, plan: snapshot.plan, minutes: snapshot.minutes, date: snapshot.date });
	return {
		recordsIssue,
		dailyIssue: daily(before) === daily(after) ? null : "同一日期内统计或计划在批阅后发生变化",
		crossDay: false,
	};
}

function safeFailureDetail(error) {
	if (error instanceof EvalConfigError) return zeroText(error.message, 160);
	if (error && typeof error === "object" && "message" in error && /redirect/i.test(String(error.message))) {
		return "请求被拒绝：检测到重定向";
	}
	if (error && typeof error === "object" && "message" in error && /escaped|loopback/i.test(String(error.message))) {
		return "请求被拒绝：目标不是指定 loopback 实例";
	}
	return "请求失败或超时";
}

function httpDetail(status) {
	return `HTTP ${Number.isInteger(status) ? status : "未知"}`;
}

function resultTemplate(example) {
	return {
		title: example.title,
		expected: example.expect,
		actual: "not_run",
		durationMs: null,
		manualReview: example.expect === "blank" ? "not_applicable" : "pending",
		feedback: null,
		nextStep: null,
	};
}

/**
 * 执行一次在线评测（可注入 fetch/时钟做离线测试）。调用前由 CLI 保证三参数齐全。
 * @param {{ baseUrl?: string, fetchImpl?: typeof fetch, nowMs?: () => number, nowIso?: () => string, timeoutMs?: number }} [options]
 * @returns {Promise<any>}
 */
export async function runEvalReasoning({
	baseUrl,
	fetchImpl,
	nowMs = () => performance.now(),
	nowIso = () => new Date().toISOString(),
	timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
	const startedAt = nowIso();
	const runStart = nowMs();
	const checks = [];
	const results = examples.map(resultTemplate);
	const addCheck = (id, ok, detail) => {
		checks.push({ id, ok: ok === true, detail: detail === undefined ? "" : zeroText(detail, 240) });
	};
	let origin = null;
	let fatal = null;
	try {
		const client = createProductClient({ baseUrl, fetchImpl, timeoutMs });
		origin = client.origin;
		const getSnapshot = async () => {
			const response = await client.requestJson(`${LEARNING_PATH}?scope=all`, { timeoutMs });
			if (!response.ok) throw new Error(`快照读取失败（${httpDetail(response.status)}）`);
			return { response, snapshot: response.body };
		};

		// 1. 只读确认空白（scope=all 包含归档课程与全部进度），任何异常都不写入。
		let initial;
		try {
			initial = await getSnapshot();
		} catch (error) {
			addCheck("blank_space", false, safeFailureDetail(error));
			throw error;
		}
		const blankProblem = blankSpaceProblem(initial.snapshot);
		if (blankProblem) {
			addCheck("blank_space", false, `拒绝写入：${blankProblem}`);
			return buildReport({ startedAt, runStart, nowMs, nowIso, origin, results, checks });
		}
		addCheck("blank_space", true, "已确认无课程（含归档）与学习进度，允许写入");

		// 2. 生产 HTTP：import，再逐项核对仅本次自建 pack 的六道题。
		const imported = await client.requestJson(LEARNING_PATH, { method: "POST", body: { action: "import", pack }, timeoutMs });
		const courseId = imported.ok && isPlainObject(imported.body) && typeof imported.body.courseId === "string" && imported.body.courseId
			? imported.body.courseId
			: null;
		if (!courseId) {
			addCheck("imported_pack", false, `导入课程失败（${httpDetail(imported.status)}）`);
			throw new Error("import failed");
		}
		addCheck("imported_pack", true, "已通过 import 导入唯一评测课程");

		const importedSnapshot = await getSnapshot();
		const matched = matchImportedPack(importedSnapshot.snapshot, courseId);
		if (matched.error) {
			addCheck("matched_pack_questions", false, matched.error);
			throw new Error("pack mismatch");
		}
		addCheck("matched_pack_questions", true, "6 道题的题面、选项与主题均与自建 pack 精确一致");
		const mapped = matched.mapped;

		// 3. 逐题 start -> answer；空白题不提交思路。
		const attempts = new Map();
		for (const item of mapped) {
			const started = await client.requestJson(LEARNING_PATH, {
				method: "POST",
				body: { action: "start", questionId: item.questionId },
				timeoutMs,
			});
			if (
				!started.ok ||
				!isPlainObject(started.body) ||
				started.body.questionId !== item.questionId ||
				typeof started.body.sessionId !== "string" ||
				!started.body.sessionId
			) {
				addCheck("pack_questions_operated", false, `开题失败：${item.example.title}（${httpDetail(started.status)}）`);
				throw new Error("start failed");
			}
			const sessionId = started.body.sessionId;
			const answerBody = {
				action: "answer",
				sessionId,
				choice: item.example.choice,
				...(item.example.reasoning !== undefined ? { reasoning: item.example.reasoning } : {}),
			};
			const answered = await client.requestJson(LEARNING_PATH, { method: "POST", body: answerBody, timeoutMs });
			if (!answered.ok || !isPlainObject(answered.body) || !isPlainObject(answered.body.attempt)) {
				addCheck("raw_grading", false, `提交作答失败：${item.example.title}（${httpDetail(answered.status)}）`);
				throw new Error("answer failed");
			}
			const issue = validateAttempt(answered.body.attempt, item);
			if (issue) {
				addCheck("raw_grading", false, `${item.example.title}：${issue}`);
				throw new Error("raw grading mismatch");
			}
			attempts.set(item.questionId, answered.body.attempt);
		}
		addCheck("pack_questions_operated", true, "每个 start/answer 只操作自建 pack 的对应题目");
		addCheck("raw_grading", true, "6 次作答的选项、参考答案与原始判分均符合 pack");

		// 4. 批阅前快照：确认原始判分、统计、计划、主题与题目状态完整。
		const beforeSnapshot = (await getSnapshot()).snapshot;
		const beforeShape = validateSnapshotShape(beforeSnapshot);
		if (beforeShape) {
			addCheck("pre_review_snapshot", false, `批阅前快照格式无效：${beforeShape}`);
			throw new Error("snapshot format");
		}
		const beforeMatched = matchImportedPack(beforeSnapshot, courseId);
		if (beforeMatched.error || beforeMatched.mapped.some((item, index) => item.questionId !== mapped[index].questionId || item.topicId !== mapped[index].topicId)) {
			addCheck("pre_review_snapshot", false, beforeMatched.error ?? "批阅前题目映射发生变化");
			throw new Error("snapshot mapping");
		}
		const wrongIssue = validateWrongMistakes(beforeSnapshot, mapped);
		if (wrongIssue) {
			addCheck("pre_review_snapshot", false, wrongIssue);
			throw new Error("mistakes mismatch");
		}
		addCheck("pre_review_snapshot", true, "批阅前快照格式、题目映射与错题原始判分正常");

		// 5. 5 道非空白题：首次批阅 + 再次请求核对缓存；不自动重试。
		let abortRemaining = false;
		for (let index = 0; index < mapped.length; index++) {
			const item = mapped[index];
			if (item.example.expect === "blank") continue;
			const result = results[index];
			if (abortRemaining) {
				addCheck(`judgment_${index + 1}`, false, "前序请求失败，未继续发起模型调用");
				addCheck(`cache_${index + 1}`, false, "未执行");
				continue;
			}
			const attempt = attempts.get(item.questionId);
			const reviewStart = nowMs();
			let response;
			try {
				response = await client.requestJson(REASONING_PATH, {
					method: "POST",
					body: { attemptId: attempt.id },
					timeoutMs,
				});
			} catch (error) {
				result.durationMs = Math.max(0, Math.round(nowMs() - reviewStart));
				result.actual = "request_failed";
				addCheck(`judgment_${index + 1}`, false, `批阅请求失败：${safeFailureDetail(error)}`);
				addCheck(`cache_${index + 1}`, false, "未执行缓存核对");
				throw error;
			}
			result.durationMs = Math.max(0, Math.round(nowMs() - reviewStart));
			const parsed = response.ok ? parseReviewResponse(response.body) : null;
			if (!parsed) {
				result.actual = response.ok ? "invalid_format" : "request_failed";
				addCheck(`judgment_${index + 1}`, false, response.ok ? "批阅响应格式无效" : `批阅请求失败（${httpDetail(response.status)}）`);
				addCheck(`cache_${index + 1}`, false, "未执行缓存核对");
				abortRemaining = true;
				continue;
			}
			const first = parsed;
			if (first.cached !== false) {
				result.actual = first.review.judgment;
				result.feedback = zeroText(first.review.feedback, 240);
				result.nextStep = zeroText(first.review.nextStep, 120);
				addCheck(`judgment_${index + 1}`, first.review.judgment === item.example.expect, `预期 ${item.example.expect}，实际 ${first.review.judgment}`);
				addCheck(`cache_${index + 1}`, false, "新作答首次批阅返回 cached=true");
				abortRemaining = true;
				continue;
			}
			result.actual = first.review.judgment;
			result.feedback = zeroText(first.review.feedback, 240);
			result.nextStep = zeroText(first.review.nextStep, 120);
			addCheck(
				`judgment_${index + 1}`,
				first.review.judgment === item.example.expect,
				`${item.example.title}：预期 ${item.example.expect}，实际 ${first.review.judgment}`,
			);

			let cachedResponse;
			try {
				cachedResponse = await client.requestJson(REASONING_PATH, {
					method: "POST",
					body: { attemptId: attempt.id },
					timeoutMs,
				});
			} catch (error) {
				addCheck(`cache_${index + 1}`, false, `缓存请求失败：${safeFailureDetail(error)}`);
				throw error;
			}
			const cached = cachedResponse.ok ? parseReviewResponse(cachedResponse.body) : null;
			if (!cached) {
				addCheck(`cache_${index + 1}`, false, cachedResponse.ok ? "缓存响应格式无效" : `缓存请求失败（${httpDetail(cachedResponse.status)}）`);
				abortRemaining = true;
				continue;
			}
			const same =
				cached.review.judgment === first.review.judgment &&
				cached.review.feedback === first.review.feedback &&
				cached.review.nextStep === first.review.nextStep;
			const ok = cached.cached === true && same;
			addCheck(
				`cache_${index + 1}`,
				ok,
				!ok
					? cached.cached !== true
						? "重复请求未返回 cached=true"
						: "重复请求返回的评语与首次不一致"
					: "重复请求命中缓存且评语一致",
			);
			if (cached.cached !== true) abortRemaining = true;
		}

		// 6. 空白题必须拒绝且不返回评语；不调用模型、不缓存。
		const blankIndex = examples.findIndex((example) => example.expect === "blank");
		const blankMapped = mapped[blankIndex];
		const blankAttempt = attempts.get(blankMapped.questionId);
		const blankResult = results[blankIndex];
		const blankStart = nowMs();
		let blankResponse;
		try {
			blankResponse = await client.requestJson(REASONING_PATH, {
				method: "POST",
				body: { attemptId: blankAttempt.id },
				timeoutMs,
			});
		} catch (error) {
			blankResult.durationMs = Math.max(0, Math.round(nowMs() - blankStart));
			blankResult.actual = "request_failed";
			addCheck("blank_rejected", false, `空白思路请求失败：${safeFailureDetail(error)}`);
			throw error;
		}
		blankResult.durationMs = Math.max(0, Math.round(nowMs() - blankStart));
		const blankBody = blankResponse.body;
		const blankOk =
			blankResponse.status === 400 &&
			isPlainObject(blankBody) &&
			typeof blankBody.error === "string" &&
			blankBody.error.trim().length > 0 &&
			!Object.prototype.hasOwnProperty.call(blankBody, "review") &&
			!Object.prototype.hasOwnProperty.call(blankBody, "reasoningReview");
		blankResult.actual = blankOk ? "rejected" : blankResponse.status === 200 ? "unexpected_review" : "request_failed";
		addCheck(
			"blank_rejected",
			blankOk,
			blankOk ? "空白思路被拒绝（HTTP 400），未生成评语" : `空白思路未被正确拒绝（HTTP ${blankResponse.status}）`,
		);

		// 7. 批阅后快照：不得改写原始判分、统计、计划、主题或题目。
		const afterSnapshot = (await getSnapshot()).snapshot;
		const stability = stableSnapshotProblem(beforeSnapshot, afterSnapshot);
		addCheck(
			"snapshot_records_stable",
			!stability.recordsIssue,
			stability.recordsIssue ?? "批阅前后课程、主题、题目与原始判分未改变",
		);
		if (stability.dailyIssue) {
			addCheck("snapshot_daily_stable", false, stability.dailyIssue);
		} else if (stability.crossDay) {
			addCheck("snapshot_daily_stable", true, "快照日期已变化，未跨日比较统计与计划");
		} else {
			addCheck("snapshot_daily_stable", true, "同一日期内统计与计划未因批阅改变");
		}
	} catch (error) {
		fatal = safeFailureDetail(error);
		if (!checks.some((check) => check.ok === false)) addCheck("run_completed", false, fatal);
	}
	return buildReport({ startedAt, runStart, nowMs, nowIso, origin, results, checks, fatal });
}

function buildReport({ startedAt, runStart, nowMs, nowIso, origin, results, checks, fatal }) {
	const ok = checks.length > 0 && checks.every((check) => check.ok === true);
	return {
		schemaVersion: 1,
		kind: "eval-reasoning-report",
		status: ok ? "ok" : "attention",
		startedAt,
		finishedAt: nowIso(),
		durationMs: Math.max(0, Math.round(nowMs() - runStart)),
		target: origin ? { baseUrl: origin } : null,
		notice: "执行会留下一门评测课程；仅发起 5 次首次批阅模型调用，失败不自动重试。",
		checks,
		results,
		...(fatal ? { error: fatal } : {}),
	};
}

export function formatList() {
	const lines = [
		`作答思路评测样例（共 ${examples.length} 题；其中 5 题各调用一次模型，空白题不调用模型）`,
		"",
	];
	for (const example of examples) {
		lines.push(`- ${example.title}：预期 ${example.expect}`);
	}
	lines.push("");
	lines.push("说明：执行会通过生产 HTTP 接口导入自建课程包并保留一门评测课程；");
	lines.push("      预计产生 5 次模型调用，失败不会隐式重试。");
	lines.push("用法：");
	lines.push("  node scripts/eval-reasoning.mjs --list");
	lines.push("  node scripts/eval-reasoning.mjs --base-url http://127.0.0.1:<port> --test-instance --confirm-cost");
	return lines.join("\n");
}

function helpText() {
	return [
		"eval-reasoning — 作答思路批阅评测（默认与 --list 只列预期，不访问网络）",
		"",
		"选项：",
		"  --list                         列出 6 个样例及预期（默认）",
		"  --base-url <origin>            隔离实例地址，必须为 loopback origin 且带显式端口",
		"  --test-instance                显式确认目标是独立临时测试实例",
		"  --confirm-cost                 显式确认将留下评测课并产生 5 次模型调用",
		"  --help                         显示本帮助",
		"",
		"真正执行必须同时提供 --base-url、--test-instance 与 --confirm-cost。",
	].join("\n");
}

export function parseCliArgs(argv) {
	const opts = { action: null, baseUrl: null, testInstance: false, confirmCost: false, sawRunFlag: false };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--help" || arg === "-h") opts.action = "help";
		else if (arg === "--list" || arg === "-l") opts.action = "list";
		else if (arg === "--test-instance") {
			opts.testInstance = true;
			opts.sawRunFlag = true;
		} else if (arg === "--confirm-cost") {
			opts.confirmCost = true;
			opts.sawRunFlag = true;
		} else if (arg === "--base-url") {
			if (index + 1 >= argv.length) throw new EvalConfigError("missing value for --base-url");
			opts.baseUrl = argv[++index];
			opts.sawRunFlag = true;
		} else if (arg.startsWith("-")) {
			throw new EvalConfigError(`unknown option: ${arg}`);
		} else {
			throw new EvalConfigError(`unexpected argument: ${arg}`);
		}
	}
	if (opts.action === null) opts.action = opts.sawRunFlag ? "run" : "list";
	if (opts.action === "run") {
		if (!opts.baseUrl) throw new EvalConfigError("执行必须显式提供 --base-url http://127.0.0.1:<port>");
		opts.baseUrl = validateBaseUrl(opts.baseUrl);
		if (!opts.testInstance) throw new EvalConfigError("执行必须显式提供 --test-instance");
		if (!opts.confirmCost) {
			throw new EvalConfigError("执行会留下一门评测课程并产生 5 次模型调用；必须显式提供 --confirm-cost");
		}
	}
	return opts;
}

/**
 * @param {string[]} [argv]
 * @param {{ stdout?: { write(chunk: string): unknown }, stderr?: { write(chunk: string): unknown } }} [io]
 * @param {{ fetchImpl?: typeof fetch, nowMs?: () => number, nowIso?: () => string, timeoutMs?: number }} [deps]
 * @returns {Promise<{ exitCode: number, report: any }>}
 */
export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }, deps = {}) {
	let opts;
	try {
		opts = parseCliArgs(argv);
	} catch (error) {
		io.stderr.write(`eval-reasoning: ${error instanceof Error ? error.message : String(error)}\n`);
		return { exitCode: 2, report: null };
	}
	if (opts.action === "help") {
		io.stdout.write(`${helpText()}\n`);
		return { exitCode: 0, report: null };
	}
	if (opts.action === "list") {
		io.stdout.write(`${formatList()}\n`);
		return { exitCode: 0, report: null };
	}
	const report = await runEvalReasoning({
		baseUrl: opts.baseUrl,
		fetchImpl: deps.fetchImpl,
		nowMs: deps.nowMs,
		nowIso: deps.nowIso,
		timeoutMs: deps.timeoutMs,
	});
	io.stdout.write(`${JSON.stringify(report)}\n`);
	return { exitCode: report.status === "ok" ? 0 : 1, report };
}

// 测试可注入 fetch；真实执行时由 Node 全局 fetch 访问唯一显式 loopback origin。
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath && pathToFileURL(invokedPath).href === import.meta.url) {
	main().then(({ exitCode }) => {
		process.exitCode = exitCode;
	});
}
