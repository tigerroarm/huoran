/**
 * 师生离线协作的最小本机服务：课程报告只读学习证据并输出不可逆公开别名；
 * 反馈单独存 data/huoran/coaching/<内容哈希>.json，绝不写回学习档案或改变掌握状态。
 * 写入用同目录临时文件 + fsync + 硬链接原子提交，冲突时不覆盖、不等待锁。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { PATHS } from "../../config.ts";
import { parseCourseFeedback, parseCourseReport, type CourseFeedback, type CourseReport } from "../core/course-coaching.ts";
import { removeLeftoverTemps } from "../store/atomic-write.ts";
import { CustomBodyLimitError, readBoundedJson } from "./custom-provider-body.ts";
import { LearningError } from "./learning-session.ts";
import { withLedger } from "./learning-service.ts";
import { isPublicDemo } from "./public-demo.ts";

const DIR = path.join(PATHS.data, "huoran", "coaching");
const BODY_LIMIT = 2 * 1024 * 1024;
const FILE_NAME = /^[a-f0-9]{64}\.json$/;
const HEADERS = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const errno = (error: unknown) => (error as NodeJS.ErrnoException).code;

function alias(domain: "course" | "topic", id: string): string {
	return createHash("sha256").update(`huoran.coaching.${domain}.v1\0${id}`).digest("hex");
}
function readCourseId(raw: unknown): string {
	if (typeof raw !== "string") throw new LearningError("缺少课程 id。", 400);
	const value = raw.trim();
	if (!value || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) throw new LearningError("课程 id 无效。", 400);
	return value;
}

interface CourseView { courseRef: string; topicRefs: Set<string>; report: CourseReport; }
function courseView(courseId: string, now: number): CourseView {
	return withLedger(store => {
		const course = store.course(courseId);
		if (!course) throw new LearningError("找不到这门课程。", 404);
		const courseRef = alias("course", course.id);
		// 只投影固定字段；目标、题目、答题原文和原始 ID 永不进入报告。
		const report = parseCourseReport({ kind: "huoran.report", version: 1, courseRef, title: course.title,
			generatedAt: now, topics: store.topics(course.id).map(topic => ({ ref: alias("topic", topic.id),
				title: topic.title, stage: topic.stage, attempts: topic.attempts,
				independentCorrect: topic.independentCorrect, activeErrors: topic.activeErrors })) });
		return { courseRef, topicRefs: new Set(report.topics.map(topic => topic.ref)), report };
	});
}

function feedbackKey(feedback: CourseFeedback): string {
	// 排序、换行和首尾空白已由 parseCourseFeedback 规范化；createdAt 不参与内容身份，重复导入不产生第二条记录。
	const content = JSON.stringify({ courseRef: feedback.courseRef, comments: feedback.comments });
	return createHash("sha256").update(`huoran.coaching.feedback.v1\0${content}`).digest("hex");
}
function assertFeedbackMatches(view: CourseView, feedback: CourseFeedback): void {
	if (feedback.courseRef !== view.courseRef) throw new LearningError("反馈与课程不匹配。", 400);
	if (feedback.comments.some(comment => !view.topicRefs.has(comment.topicRef))) {
		throw new LearningError("反馈包含不属于这门课程的知识点。", 400);
	}
}

function checkedDirectory(target: string): void {
	const stat = fs.lstatSync(target);
	if (stat.isSymbolicLink() || !stat.isDirectory()) throw new LearningError("反馈存储路径不安全。", 409);
}
/** 路径固定由数据目录和内容哈希组成，不接受外部路径片段；目录与文件都拒绝符号链接。 */
function coachingDir(create: boolean): string | null {
	const parent = path.dirname(DIR);
	if (!create) {
		try { checkedDirectory(parent); checkedDirectory(DIR); return DIR; }
		catch (error) { if (errno(error) === "ENOENT") return null; throw error; }
	}
	try { checkedDirectory(parent); }
	catch (error) {
		if (errno(error) !== "ENOENT") throw error;
		fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
		checkedDirectory(parent);
	}
	try { checkedDirectory(DIR); }
	catch (error) {
		if (errno(error) !== "ENOENT") throw error;
		try { fs.mkdirSync(DIR, { mode: 0o700 }); } catch (e) { if (errno(e) !== "EEXIST") throw e; }
		checkedDirectory(DIR);
	}
	return DIR;
}

function readStoredFeedback(file: string): CourseFeedback | null {
	let stat: fs.Stats;
	try { stat = fs.lstatSync(file); } catch (error) { if (errno(error) === "ENOENT") return null; throw error; }
	if (stat.isSymbolicLink() || !stat.isFile()) throw new LearningError("反馈记录必须是普通文件。", 409);
	let fd: number;
	try { fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); }
	catch (error) {
		if (errno(error) === "ENOENT") return null;
		if (errno(error) === "ELOOP") throw new LearningError("反馈记录不能是符号链接。", 409);
		throw error;
	}
	try {
		const opened = fs.fstatSync(fd);
		if (!opened.isFile() || opened.size > BODY_LIMIT) throw new LearningError("反馈记录过大或不是普通文件。", 409);
		return parseCourseFeedback(JSON.parse(fs.readFileSync(fd, "utf8")));
	} finally { fs.closeSync(fd); }
}

function listFeedback(courseRef: string, topicRefs: Set<string>): CourseFeedback[] {
	const dir = coachingDir(false);
	if (!dir) return [];
	const items: Array<{ name: string; feedback: CourseFeedback }> = [];
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.isSymbolicLink()) throw new LearningError("反馈记录不能是符号链接。", 409);
		if (!FILE_NAME.test(entry.name) || !entry.isFile()) continue;
		let stored: CourseFeedback | null;
		try { stored = readStoredFeedback(path.join(dir, entry.name)); }
		catch (error) { if (error instanceof LearningError) throw error; continue; } // 单条损坏记录不拖垮其它反馈
		if (!stored || stored.courseRef !== courseRef || stored.comments.some(c => !topicRefs.has(c.topicRef))) continue;
		if (`${feedbackKey(stored)}.json` !== entry.name) continue;
		items.push({ name: entry.name, feedback: stored });
	}
	return items.sort((a, b) => a.feedback.createdAt - b.feedback.createdAt || a.name.localeCompare(b.name)).map(i => i.feedback);
}

function existingFeedback(file: string, key: string): boolean {
	let existing: CourseFeedback | null;
	try { existing = readStoredFeedback(file); }
	catch (error) { if (error instanceof LearningError) throw error; throw new LearningError("反馈记录冲突。", 409); }
	if (!existing) return false;
	if (feedbackKey(existing) !== key) throw new LearningError("反馈记录冲突。", 409);
	return true;
}

function saveFeedback(feedback: CourseFeedback): void {
	const dir = coachingDir(true)!;
	const key = feedbackKey(feedback);
	const file = path.join(dir, `${key}.json`);
	if (existingFeedback(file, key)) return;
	const tmp = `${file}.tmp-${randomUUID()}`;
	try {
		const fd = fs.openSync(tmp, "wx", 0o600);
		try { fs.writeFileSync(fd, JSON.stringify(feedback, null, "\t"), "utf8"); fs.fsyncSync(fd); }
		finally { fs.closeSync(fd); }
		try { fs.linkSync(tmp, file); } // 已存在时原子失败，绝不覆盖并发写入或符号链接
		catch (error) {
			if (errno(error) !== "EEXIST") throw error;
			if (!existingFeedback(file, key)) throw new LearningError("反馈记录冲突。", 409);
		}
	} finally {
		try { fs.unlinkSync(tmp); }
		catch (error) { if (errno(error) !== "ENOENT") console.warn("[coaching] 无法清理临时文件:", error); }
	}
}

function removeFeedback(feedback: CourseFeedback): void {
	const dir = coachingDir(false);
	if (!dir) return;
	const file = path.join(dir, `${feedbackKey(feedback)}.json`);
	let stat: fs.Stats;
	try { stat = fs.lstatSync(file); } catch (error) { if (errno(error) === "ENOENT") return; throw error; }
	if (stat.isSymbolicLink() || !stat.isFile()) throw new LearningError("反馈记录必须是普通文件。", 409);
	try { fs.unlinkSync(file); } catch (error) { if (errno(error) !== "ENOENT") throw error; }
	removeLeftoverTemps(file);
}

interface CoachingRequest { action: "save" | "remove"; courseId: string; feedback: CourseFeedback; }
function parseRequest(value: unknown): CoachingRequest {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new LearningError("请求格式无效。", 400);
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record);
	if (keys.length !== 3 || keys.some(key => !["action", "courseId", "feedback"].includes(key))) {
		throw new LearningError("请求格式无效。", 400);
	}
	if (record.action !== "save" && record.action !== "remove") throw new LearningError("操作必须是 save 或 remove。", 400);
	const courseId = readCourseId(record.courseId);
	let feedback: CourseFeedback;
	try { feedback = parseCourseFeedback(record.feedback); }
	catch (error) { throw new LearningError(error instanceof Error ? error.message : "反馈格式无效。", 400); }
	return { action: record.action, courseId, feedback };
}

function failure(error: unknown): Response {
	if (error instanceof CustomBodyLimitError) return Response.json({ error: "请求内容过大。" }, { status: 413, headers: HEADERS });
	if (error instanceof LearningError) return Response.json({ error: error.message }, { status: error.status, headers: HEADERS });
	if (error instanceof SyntaxError) return Response.json({ error: "请求体不是有效的 JSON。" }, { status: 400, headers: HEADERS });
	console.error("[coaching]", error instanceof Error ? error.name : "unknown");
	return Response.json({ error: "暂时无法访问师生协作记录，请稍后重试。" }, { status: 500, headers: HEADERS });
}

export function courseCoachingGet(request: Request): Response {
	try {
		if (isPublicDemo()) throw new LearningError("公开示范课模式不支持师生协作反馈。", 403);
		const courseId = readCourseId(new URL(request.url).searchParams.get("courseId"));
		const view = courseView(courseId, Date.now());
		return Response.json({ report: view.report, feedback: listFeedback(view.courseRef, view.topicRefs) }, { headers: HEADERS });
	} catch (error) { return failure(error); }
}

export async function courseCoachingPost(request: Request): Promise<Response> {
	try {
		if (isPublicDemo()) throw new LearningError("公开示范课模式不支持师生协作反馈。", 403);
		const input = parseRequest(await readBoundedJson(request, BODY_LIMIT));
		const view = courseView(input.courseId, Date.now());
		assertFeedbackMatches(view, input.feedback);
		if (input.action === "save") saveFeedback(input.feedback);
		else removeFeedback(input.feedback);
		return Response.json({ report: view.report, feedback: listFeedback(view.courseRef, view.topicRefs) }, { headers: HEADERS });
	} catch (error) { return failure(error); }
}
