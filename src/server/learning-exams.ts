import { z } from "zod";
import type { SubmittedExamSummary } from "../store/learning.ts";
import { withLedger } from "./learning-service.ts";
import { LearningError } from "./learning-session.ts";
import { isPublicDemo } from "./public-demo.ts";

const headers = { "Cache-Control": "private, no-store" };
const courseIdSchema = z.string().trim().min(1).max(256);
const digits = /^\d+$/;

export interface LearningExamHistory {
	exams: SubmittedExamSummary[];
	nextOffset: number | null;
}

function count(raw: string | null, fallback: number, min: number, max: number): number {
	if (raw === null) return fallback;
	const value = digits.test(raw) ? Number(raw) : Number.NaN;
	if (!Number.isSafeInteger(value) || value < min || value > max) throw new LearningError("分页参数无效。");
	return value;
}

function failure(error: unknown) {
	if (error instanceof LearningError) return Response.json({ error: error.message }, { status: error.status, headers });
	if (error instanceof z.ZodError) return Response.json({ error: "请核对课程和分页参数。" }, { status: 400, headers });
	console.error("[learning-exams]", error instanceof Error ? error.name : "unknown");
	return Response.json({ error: "暂时无法读取模拟考历史，请稍后重试。" }, { status: 500, headers });
}

/** GET /api/huoran/learning/exams 的只读摘要入口；公开示范环境不得读取个人考试历史。 */
export function learningExamsGet(request: Request): Response {
	if (isPublicDemo()) return Response.json({ error: "公开示范环境不提供模拟考历史。" }, { status: 403, headers });
	try {
		const params = new URL(request.url).searchParams;
		const courseId = courseIdSchema.parse(params.get("courseId") ?? "");
		const offset = count(params.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
		const limit = count(params.get("limit"), 10, 1, 50);
		const result = withLedger(store => {
			if (!store.course(courseId)) throw new LearningError("找不到这门课程。", 404);
			const rows = store.submittedExamSummaries(courseId, offset, limit + 1);
			const exams = rows.slice(0, limit);
			return { exams, nextOffset: rows.length > limit ? offset + exams.length : null };
		});
		return Response.json(result, { headers });
	} catch (error) {
		return failure(error);
	}
}
