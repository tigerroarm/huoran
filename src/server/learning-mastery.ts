import { existsSync } from "node:fs";
import { z } from "zod";
import { LEARNING_DELAYED_REVIEW_DAYS } from "../core/learning-strategy.ts";
import { scheduledReviewAt, type LearningStage } from "../core/learning.ts";
import type { WeeklyMasteryItem, WeeklyMasteryReport } from "../core/learning-mastery.ts";
import { DAY_MS, createDayKeyer, sevenLocalDayKeys } from "../core/study-stats.ts";
import {
	LearningLedger,
	learningFile,
	type WeeklyMasteryAttemptRow,
	type WeeklyMasteryCandidateRow,
} from "../store/learning.ts";
import { LearningError } from "./learning-session.ts";
import { isPublicDemo } from "./public-demo.ts";

const headers = { "Cache-Control": "private, no-store" };
const courseIdSchema = z.string().trim().min(1).max(256);
const digits = /^\d+$/;
const DELAYED_MS = LEARNING_DELAYED_REVIEW_DAYS * DAY_MS;
const MAX_TIME_ZONE_LENGTH = 80;
const LEARNING_STAGES = new Set<LearningStage>([
	"new", "exploring", "guided", "independent", "transfer", "mastered",
]);

function count(raw: string | null, fallback: number, min: number, max: number): number {
	if (raw === null) return fallback;
	const value = digits.test(raw) ? Number(raw) : Number.NaN;
	if (!Number.isSafeInteger(value) || value < min || value > max) throw new LearningError("分页参数无效。");
	return value;
}

/** 只接受长度受限、可被 Intl 识别且非纯偏移量的 IANA 时区名称。 */
function parseTimeZone(raw: string | null): string | undefined {
	if (raw === null) return undefined;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > MAX_TIME_ZONE_LENGTH || /[\u0000-\u001f\u007f]/.test(trimmed)) {
		throw new LearningError("时区参数无效。");
	}
	try {
		const resolved = new Intl.DateTimeFormat("en-US", { timeZone: trimmed }).resolvedOptions().timeZone;
		if (!resolved || /^[+-]/.test(resolved)) throw new Error("invalid time zone");
		return resolved;
	} catch {
		throw new LearningError("时区参数无效。");
	}
}

function stageOf(raw: string | null): LearningStage {
	return raw !== null && LEARNING_STAGES.has(raw as LearningStage) ? raw as LearningStage : "new";
}

function activeErrorsOf(raw: number | null): number {
	return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : 0;
}

/**
 * 选取首次掌握作答那个批次真正对应的证据：
 * 只从该次掌握前最后一次错误之后、首次掌握之前重算，且只认同知识点未暂停的独立正确作答。
 * 后发生的错误或再次掌握不能覆盖这里的历史日期。
 */
function evidenceDates(
	row: WeeklyMasteryCandidateRow,
	attempts: readonly WeeklyMasteryAttemptRow[],
): Pick<WeeklyMasteryItem, "independentAt" | "variantAt"> {
	const mastery = attempts.find(attempt => attempt.attemptRowId === row.attemptRowId);
	// 旧档缺少可靠判定字段或首次掌握作答不是独立通过时，宁可不返回日期，也不伪造依据。
	if (!mastery || mastery.correct !== true || mastery.assistance !== "none" || !mastery.questionId) return {};
	const before = attempts
		.filter(attempt => attempt.topicId === row.topicId
			&& (attempt.at < row.firstMasteredAt
				|| (attempt.at === row.firstMasteredAt && attempt.attemptRowId < row.attemptRowId)))
		.sort((a, b) => a.at - b.at || a.attemptRowId - b.attemptRowId);
	let start = 0;
	for (let index = 0; index < before.length; index++) {
		if (before[index]!.correct === false) start = index + 1;
	}
	let independent: { at: number; questionId: string } | undefined;
	let variantAt: number | undefined;
	for (let index = start; index < before.length; index++) {
		const attempt = before[index]!;
		if (attempt.correct !== true || attempt.assistance !== "none" || !attempt.questionId) continue;
		if (independent === undefined) {
			independent = { at: attempt.at, questionId: attempt.questionId };
			continue;
		}
		if (variantAt === undefined && attempt.questionId !== independent.questionId
			&& row.firstMasteredAt - attempt.at >= DELAYED_MS) {
			variantAt = attempt.at;
		}
	}
	return {
		...(independent !== undefined ? { independentAt: independent.at } : {}),
		...(variantAt !== undefined ? { variantAt } : {}),
	};
}

function buildItem(row: WeeklyMasteryCandidateRow, attempts: readonly WeeklyMasteryAttemptRow[]): WeeklyMasteryItem {
	const stage = stageOf(row.stage);
	const activeErrors = activeErrorsOf(row.activeErrors);
	const dueAt = scheduledReviewAt({ stage, activeErrors, dueAt: row.dueAt ?? undefined });
	return {
		topicId: row.topicId,
		topicTitle: row.topicTitle,
		courseId: row.courseId,
		courseTitle: row.courseTitle,
		archived: row.archived,
		stage,
		activeErrors,
		firstMasteredAt: row.firstMasteredAt,
		...evidenceDates(row, attempts),
		...(dueAt !== undefined ? { dueAt } : {}),
	};
}

function failure(error: unknown) {
	if (error instanceof LearningError) return Response.json({ error: error.message }, { status: error.status, headers });
	if (error instanceof z.ZodError) return Response.json({ error: "请核对课程和分页参数。" }, { status: 400, headers });
	console.error("[learning-mastery]", error instanceof Error ? error.name : "unknown");
	return Response.json({ error: "暂时无法读取掌握明细，请稍后重试。" }, { status: 500, headers });
}

/** GET /api/huoran/learning/mastery 的只读周掌握明细；公开示范环境在读取任何本地数据前拒绝。 */
export function learningMasteryGet(request: Request): Response {
	if (isPublicDemo()) return Response.json({ error: "公开示范环境不提供掌握明细。" }, { status: 403, headers });
	try {
		const params = new URL(request.url).searchParams;
		const timeZone = parseTimeZone(params.get("timeZone"));
		const courseId = params.has("courseId") ? courseIdSchema.parse(params.get("courseId")) : undefined;
		const offset = count(params.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
		const limit = count(params.get("limit"), 10, 1, 50);
		const now = Date.now();
		const dayKeyOf = createDayKeyer(timeZone);
		const date = dayKeyOf(now);
		const weekKeys = sevenLocalDayKeys(date);
		const from = weekKeys[0] ?? date;
		const week = new Set(weekKeys);
		const file = learningFile();
		if (!existsSync(file)) {
			if (courseId !== undefined) throw new LearningError("找不到这门课程。", 404);
			const empty: WeeklyMasteryReport = { date, from, total: 0, nextOffset: null, items: [] };
			return Response.json(empty, { headers });
		}
		const store = new LearningLedger(file, { readOnly: true });
		let report: WeeklyMasteryReport;
		try {
			report = store.transaction(() => {
				if (courseId !== undefined) {
					const course = store.weeklyMasteryCourse(courseId);
					if (!course || course.archived) throw new LearningError("找不到这门课程。", 404);
				}
				const candidates = store.weeklyMasteryCandidates(courseId)
					.filter(row => Number.isFinite(row.firstMasteredAt) && week.has(dayKeyOf(row.firstMasteredAt)))
					.sort((a, b) => b.firstMasteredAt - a.firstMasteredAt || b.attemptRowId - a.attemptRowId);
				const total = candidates.length;
				const page = candidates.slice(offset, offset + limit);
				const attemptsByTopic = new Map<string, WeeklyMasteryAttemptRow[]>();
				if (page.length > 0) {
					const throughAt = Math.max(...page.map(row => row.firstMasteredAt));
					const rows = store.weeklyMasteryEvidence(page.map(row => row.topicId), throughAt);
					for (const attempt of rows) {
						const list = attemptsByTopic.get(attempt.topicId);
						if (list) list.push(attempt);
						else attemptsByTopic.set(attempt.topicId, [attempt]);
					}
				}
				const items = page.map(row => buildItem(row, attemptsByTopic.get(row.topicId) ?? []));
				return {
					date,
					from,
					total,
					nextOffset: offset + items.length < total ? offset + items.length : null,
					items,
				};
			}, true);
		} finally {
			store.close();
		}
		return Response.json(report, { headers });
	} catch (error) {
		return failure(error);
	}
}
