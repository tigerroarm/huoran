import { existsSync } from "node:fs";
import { z } from "zod";
import { planExamAgenda } from "../core/exam-agenda.ts";
import { DAY_MS, validStudyDate } from "../core/study-stats.ts";
import { LearningLedger, learningFile } from "../store/learning.ts";
import { LearningError } from "./learning-session.ts";
import { isPublicDemo } from "./public-demo.ts";

const headers = { "Cache-Control": "private, no-store" };
const courseIdSchema = z.string().trim().min(1).max(256);
const minutesSchema = z.number().int().min(1).max(480);

function failure(error: unknown) {
	if (error instanceof LearningError) return Response.json({ error: error.message }, { status: error.status, headers });
	if (error instanceof z.ZodError) return Response.json({ error: "请核对课程和计划参数。" }, { status: 400, headers });
	console.error("[learning-agenda]", error instanceof Error ? error.name : "unknown");
	return Response.json({ error: "暂时无法读取备考计划，请稍后重试。" }, { status: 500, headers });
}

/** 只读打开已有学习档案；没有档案或课程都视为找不到课程，不创建新库。 */
function withReadOnlyLedger<T>(work: (store: LearningLedger) => T): T {
	const file = learningFile();
	if (!existsSync(file)) throw new LearningError("找不到这门课程。", 404);
	const store = new LearningLedger(file, { readOnly: true });
	try {
		return store.transaction(() => work(store), true);
	} finally {
		store.close();
	}
}

/** GET /api/huoran/learning/agenda 的只读备考日历入口；公开示范环境在读取任何本地数据前拒绝。 */
export function learningAgendaGet(request: Request): Response {
	if (isPublicDemo()) return Response.json({ error: "公开示范环境不提供备考计划。" }, { status: 403, headers });
	try {
		const params = new URL(request.url).searchParams;
		const courseId = courseIdSchema.parse(params.get("courseId") ?? "");
		const timeZone = params.get("timeZone")?.slice(0, 80);
		const minutes = params.has("minutes") ? minutesSchema.parse(Number(params.get("minutes"))) : undefined;
		const now = Date.now();
		const result = withReadOnlyLedger((store) => {
			const course = store.course(courseId);
			if (!course) throw new LearningError("找不到这门课程。", 404);
			if (course.archivedAt !== undefined) throw new LearningError("这门课程已归档，不能生成备考计划。", 409);
			if (!course.examDate || !validStudyDate(course.examDate)) {
				throw new LearningError("这门课程还没有有效的考试日期。", 409);
			}
			const policy = store.policy();
			// 只读这门课程的一份索引。planExamAgenda 与首页使用相同的排课器和预算。
			return planExamAgenda({
				course,
				topics: store.topics(courseId),
				questions: store.questionIndex(courseId),
				attempts: store.attemptIndex(courseId),
				questionViews: store.recentQuestionViews(now, DAY_MS),
				fullyPausedTopicIds: store.fullyPausedTopicIds(courseId),
				questionKeys: store.questionEvidenceKeys(courseId),
				now,
				timeZone,
				minutes,
			}, policy);
		});
		return Response.json(result, { headers });
	} catch (error) {
		return failure(error);
	}
}
