import { z } from "zod";
import { LearningSchemaError } from "../store/learning.ts";
import { MAX_COURSE_TOPICS } from "../core/course-pack.ts";
import { LEARNING_BUILTIN_PACKS } from "../core/learning.ts";
import { parseLearningPolicy } from "../core/learning-policy.ts";
import { isPublicDemo } from "./public-demo.ts";
import { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";
import { exportCourse } from "./learning-courses.ts";
import { LearningError } from "./learning-session.ts";
import { homeLearningSnapshot, learningSnapshot, reviewLearningSnapshot } from "./learning-snapshot.ts";
import { resolveLearningQuiz } from "./learning-quiz.ts";
import { recordEmbeddedQuiz, runLearningCommand, withLedger } from "./learning-service.ts";

const id = z.string().trim().min(1).max(256);
const title = z.string().trim().min(1).max(120);
const minutes = z.number().int().min(1).max(480);
const choice = z.number().int().min(0).max(7);
const reasoning = z.string().trim().max(4000).optional();
const guessed = z.boolean().optional();
const expectedQuestionCount = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional();
const goal = z.string().trim().max(2000);
const examDate = z.union([z.iso.date(), z.literal("")]).optional();
const anchor = z.object({ title, line: z.number().int().min(1) });
const scope = z.enum(["active", "archived", "all"]);
const command = z.discriminatedUnion("action", [
	z.strictObject({ action: z.literal("create"), course: z.strictObject({ title, goal: goal.optional(), examDate,
		minutes: minutes.optional(), topics: z.array(title).min(1).max(MAX_COURSE_TOPICS), sourceId: id.optional(),
		sourceRevision: id.optional(), topicAnchors: z.array(anchor).max(MAX_COURSE_TOPICS).optional() }) }),
	z.strictObject({ action: z.literal("update"), courseId: id, title, goal, examDate, minutes }),
	z.strictObject({ action: z.literal("archive"), courseId: id, archived: z.boolean() }),
	z.strictObject({ action: z.literal("pause-question"), questionId: id, paused: z.boolean() }),
	z.strictObject({ action: z.literal("start"), questionId: id }),
	z.strictObject({ action: z.literal("hint"), sessionId: id }),
	z.strictObject({ action: z.literal("solution"), sessionId: id }),
	z.strictObject({ action: z.literal("reference"), sessionId: id }),
	z.strictObject({ action: z.literal("answer"), sessionId: id, choice, reasoning, guessed }),
	z.strictObject({ action: z.literal("understood"), topicId: id }),
	z.strictObject({ action: z.literal("generate"), topicId: id, variantOf: id.optional(), selfCheckAttemptId: id.optional() }),
	z.strictObject({ action: z.literal("import"), pack: z.unknown() }),
	z.strictObject({ action: z.literal("continue-course"), pack: z.enum(LEARNING_BUILTIN_PACKS) }),
	z.strictObject({ action: z.literal("exam-start"), courseId: id }),
	z.strictObject({ action: z.literal("exam-save"), examId: id, questionId: id, choice, reasoning, guessed, expectedQuestionCount }),
	z.strictObject({ action: z.literal("exam-submit"), examId: id, expectedQuestionCount }),
	z.strictObject({ action: z.literal("exam-refresh"), examId: id }),
	z.strictObject({ action: z.literal("exam-get"), examId: id, openReport: z.literal(true).optional() }),
	z.strictObject({ action: z.literal("view-mistake"), questionId: id, section: z.enum(["solution", "history"]) }),
]);
const quizRequest = z.discriminatedUnion("source", [
	z.strictObject({ source: z.literal("handbook"), handbookId: id, chapterId: id, blockId: id, choice: choice.nullable(), reasoning, guessed }),
	z.strictObject({ source: z.literal("chat"), chatId: id, toolCallId: id, blockIndex: z.number().int().min(0).max(11), choice: choice.nullable(), reasoning, guessed, hintRequested: z.literal(true).optional() }),
]).refine(input => input.choice !== null || input.guessed === undefined)
	.refine(input => input.source !== "chat" || !input.hintRequested || input.choice === null);
const headers = { "Cache-Control": "private, no-store" };

function failure(error: unknown, storageRead = false) {
	if (error instanceof LearningSchemaError) return Response.json({ error: error.message, code: error.code }, { status: 409, headers });
	if (error instanceof CustomBodyLimitError) return Response.json({ error: "内容太大，请拆分后重试。" }, { status: 413, headers });
	if (error instanceof LearningError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
	// GET 不解析请求体；读到损坏的 JSON 是档案故障，不能误报成提交内容有误。
	if (error instanceof z.ZodError || (!storageRead && error instanceof SyntaxError)) {
		return Response.json({ error: "请核对课程、日期或作答内容后再提交。" }, { status: 400, headers });
	}
	console.error("[learning]", error instanceof Error ? error.name : "unknown");
	return Response.json({ error: "暂时无法访问学习档案，请稍后重试。" }, { status: 500, headers });
}

/** 整份替换，空对象恢复默认排课。公开站点不接触任何学习空间。 */
export async function learningPolicy(request: Request) {
	try {
		if (isPublicDemo()) throw new LearningError("公开示范课不读写个人排课设置。", 403);
		if (request.method === "GET") return Response.json(withLedger(store => store.policy()), { headers });
		if (request.method !== "POST") throw new LearningError("请选择读取或保存排课设置。", 405);
		const policy = parseLearningPolicy(await readBoundedJson(request, 4096));
		withLedger(store => store.savePolicy(policy), true);
		return Response.json(policy, { headers });
	} catch (error) {
		if (error instanceof z.ZodError) return Response.json({ error: "请核对排课设置的字段与取值范围。" }, { status: 400, headers });
		return failure(error);
	}
}

export function learningGet(request: Request) {
	try {
		if (isPublicDemo()) throw new LearningError("公开示范课不连接个人工作区。", 403);
		const params = new URL(request.url).searchParams;
		const options = { now: Date.now(), timeZone: params.get("timeZone")?.slice(0, 80),
			minutes: params.has("minutes") ? minutes.parse(Number(params.get("minutes"))) : undefined,
			courseId: params.has("courseId") ? id.parse(params.get("courseId")) : undefined,
			scope: params.has("scope") ? scope.parse(params.get("scope")) : undefined,
			focusTopicId: params.has("focusTopicId") ? id.parse(params.get("focusTopicId")) : undefined };
		const view = params.get("view");
		const project = view === "home" ? homeLearningSnapshot
			: view === "review" ? reviewLearningSnapshot : learningSnapshot;
		return Response.json(withLedger(store => project(store, options)), { headers });
	} catch (error) { return failure(error, true); }
}

export async function learningPost(request: Request) {
	try {
		if (isPublicDemo()) throw new LearningError("公开示范课不连接个人工作区。", 403);
		const input = command.parse(await readBoundedJson(request, 4 * 1024 * 1024));
		return Response.json(await runLearningCommand(input, request.signal), { headers });
	} catch (error) { return failure(error); }
}

export async function learningQuizPost(request: Request) {
	try {
		if (isPublicDemo()) throw new LearningError("公开示范课不连接个人工作区。", 403);
		const input = quizRequest.parse(await readBoundedJson(request, 32 * 1024));
		const quiz = resolveLearningQuiz(input);
		if (!quiz) {
			// Unlike ordinary offline viewing, a requested tutor hint must
			// have durable evidence before model dispatch. Missing/invalid
			// source data cannot distinguish unsupported from temporarily
			// unreadable; reject both rather than allow untracked assistance.
			if (input.source === "chat" && input.hintRequested) {
				throw new LearningError("暂时无法确认这道题并登记求助，请核对原题后重试。", 409);
			}
			return Response.json({ ungraded: true }, { headers });
		}
		const result = withLedger(store => recordEmbeddedQuiz(store, quiz, input.choice, input.reasoning, Date.now(), input.guessed, input.source === "chat" && input.hintRequested === true), true);
		if (result.conflict) {
			return Response.json({ error: "这道题已提交过，请到复习页重做原题。", questionId: result.questionId }, { status: 409, headers });
		}
		return Response.json(result, { headers });
	} catch (error) { return failure(error); }
}

export function learningPackGet(request: Request) {
	try {
		if (isPublicDemo()) throw new LearningError("公开示范课不连接个人工作区。", 403);
		const courseId = id.parse(new URL(request.url).searchParams.get("courseId"));
		const pack = withLedger(store => exportCourse(store, courseId));
		return Response.json(pack, { headers: { ...headers, "Content-Disposition": "attachment; filename=huoran-course.json" } });
	} catch (error) { return failure(error); }
}
