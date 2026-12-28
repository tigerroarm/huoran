import { randomUUID } from "node:crypto";
import { calculusCourse, parseCoursePack, type CoursePack, type PackQuestion } from "../core/course-pack.ts";
import { createKbIndex, findMaterialFocus, searchKbIndex, type KbSearchResult } from "../core/kb-search.ts";
import { binarySearchCourse, ohmsLawCourse } from "../core/lab-courses.ts";
import { LEARNING_BUILTIN_PACKS, type LearningBuiltinPack, type LearningCourse, type LearningCourseInput, type LearningResult, type LearningTopic, type MaterialReference, type PracticeQuestion } from "../core/learning.ts";
import type { LearningLedger, StoredQuestion } from "../store/learning.ts";
import { materialRevision, readLearningMaterial, type LearningMaterial } from "./learning-materials.ts";
import { LearningError, required } from "./learning-session.ts";

const PAGE_MARKER = /^\s*---\s*Page\s+(\d+)\s*---\s*$/i;
const FENCE_LINE = /^\s{0,3}(?:`{3,}|~{3,})/;
const TIMESTAMP_LINE = /^\s*\[[^\]]*-->\s*[^\]]*\]\s*$/;
const HORIZONTAL_RULE = /^\s*(?:[-*_]\s*){3,}$/;

export function splitMaterialLines(text: string): string[] {
	return text.split(/\r?\n/);
}

export function isMaterialPageMarker(raw: string): boolean {
	return PAGE_MARKER.test(raw);
}

export function materialLinePages(lines: readonly string[]): Array<number | undefined> {
	let current: number | undefined;
	return lines.map((line) => {
		const match = PAGE_MARKER.exec(line);
		if (match) {
			const value = Number(match[1]);
			current = Number.isInteger(value) && value >= 1 ? value : undefined;
		}
		return current;
	});
}

export function isMaterialAnchorLine(raw: string): boolean {
	const trimmed = raw.trim();
	return trimmed.length > 0
		&& !PAGE_MARKER.test(raw)
		&& !FENCE_LINE.test(trimmed)
		&& !TIMESTAMP_LINE.test(trimmed)
		&& !HORIZONTAL_RULE.test(trimmed);
}

function normalizedAnchorTitle(title: string): string {
	return title.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/** 查整节时保留同名标题。节内考点直接定位到命中行，不能把空行或页标当作正文。 */
export function materialHitLine(hit: KbSearchResult, title: string, lines: readonly string[]): number | undefined {
	const { lineStart, matchLine, lineEnd } = hit;
	if (!lineStart || !lineEnd) return;
	const first = lines[lineStart - 1] ?? "";
	if (first.startsWith("#") && normalizedAnchorTitle(hit.headingPath?.at(-1) ?? "") === normalizedAnchorTitle(title)) {
		return lineStart;
	}
	if (matchLine && matchLine >= lineStart && matchLine <= lineEnd && isMaterialAnchorLine(lines[matchLine - 1] ?? "")) {
		return matchLine;
	}
	for (let line = lineStart; line <= lineEnd && line <= lines.length; line++) {
		if (isMaterialAnchorLine(lines[line - 1]!)) return line;
	}
}

function materialReferenceAt(
	material: LearningMaterial,
	lines: readonly string[],
	pages: ReadonlyArray<number | undefined>,
	revision: string,
	line: unknown,
): MaterialReference | undefined {
	if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1 || line > lines.length) return undefined;
	const raw = lines[line - 1];
	if (raw === undefined || !isMaterialAnchorLine(raw)) return undefined;
	const page = pages[line - 1];
	return {
		id: material.id,
		line,
		...(page !== undefined ? { page } : {}),
		revision,
	};
}

function topicMaterialReferences(
	input: LearningCourseInput,
	record: { material: LearningMaterial; text: string },
): Array<MaterialReference | undefined> {
	const { material, text } = record;
	const lines = splitMaterialLines(text);
	const pages = materialLinePages(lines);
	const revision = materialRevision(material, text);
	if (input.sourceRevision !== undefined && input.sourceRevision !== revision) {
		throw new LearningError("资料已更新，请重新生成提纲后再建课。", 409);
	}
	const references = new Array<MaterialReference | undefined>(input.topics.length);
	const anchors = Array.isArray(input.topicAnchors) ? input.topicAnchors : [];
	const anchorsByTitle = new Map<string, unknown[]>();
	const lineCounts = new Map<number, number>();
	for (const raw of anchors) {
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
		const title = (raw as { title?: unknown }).title;
		if (typeof title !== "string") continue;
		const key = normalizedAnchorTitle(title);
		if (!key) continue;
		const line = (raw as { line?: unknown }).line;
		const entries = anchorsByTitle.get(key) ?? [];
		entries.push(line);
		anchorsByTitle.set(key, entries);
		if (typeof line === "number" && Number.isSafeInteger(line) && line >= 1) {
			lineCounts.set(line, (lineCounts.get(line) ?? 0) + 1);
		}
	}
	const titleCounts = new Map<string, number>();
	for (const title of input.topics) {
		if (typeof title !== "string") continue;
		const key = normalizedAnchorTitle(title);
		if (!key) continue;
		titleCounts.set(key, (titleCounts.get(key) ?? 0) + 1);
	}
	const manual: number[] = [];
	input.topics.forEach((title, index) => {
		const key = typeof title === "string" ? normalizedAnchorTitle(title) : "";
		const entries = key ? anchorsByTitle.get(key) : undefined;
		if (!entries) {
			manual.push(index);
			return;
		}
		if (entries.length !== 1 || (key && (titleCounts.get(key) ?? 0) !== 1)) return;
		const line = entries[0];
		if (typeof line === "number" && (lineCounts.get(line) ?? 0) !== 1) return;
		references[index] = materialReferenceAt(material, lines, pages, revision, line);
	});
	if (manual.length > 0) {
		// 手动知识点共用同一份书内索引，避免每个知识点重复读取或重建。
		const index = createKbIndex({ sources: [{ sourceId: material.id, filePath: material.title, text }] });
		for (const topicIndex of manual) {
			const title = input.topics[topicIndex];
			if (typeof title !== "string" || !title.trim()) continue;
			const hit = searchKbIndex(index, title, { limit: 1, sourceId: material.id })[0];
			const reference = materialReferenceAt(material, lines, pages, revision, hit && materialHitLine(hit, title, lines));
			if (!reference) continue;
			const focus = findMaterialFocus(lines[reference.line - 1]!, title, hit?.matchedTerms);
			if (focus) reference.focus = focus;
			references[topicIndex] = reference;
		}
	}
	return references;
}

export function emptyTopic(courseId: string, title: string, id = String(randomUUID())): LearningTopic {
	return { id, courseId, title, stage: "new", attempts: 0, activeErrors: 0, independentCorrect: 0,
		reason: "还没有作答记录。", prerequisites: [] };
}

export function addPracticeQuestion(store: LearningLedger, topicId: string,
	question: PackQuestion & Pick<PracticeQuestion, "materialRef">,
	source: PracticeQuestion["source"], id = String(randomUUID())): StoredQuestion {
	const stored = { ...question, id, topicId, source, hasHint: Boolean(question.hint) };
	store.addQuestion(stored);
	return stored;
}

export function createLearningCourse(store: LearningLedger, input: LearningCourseInput, now: number,
	pack?: CoursePack, builtinPack?: LearningBuiltinPack): LearningCourse {
	let references: Array<MaterialReference | undefined> = [];
	if (input.sourceRevision && !input.sourceId) throw new LearningError("请指定这份提纲对应的资料。");
	if (input.sourceId) {
		const record = readLearningMaterial(input.sourceId);
		if (!record) throw new LearningError("找不到指定资料。", 404);
		if (record.material.kind === "pdf" && record.material.needsReview) {
			throw new LearningError("请先核对这份扫描版 PDF 的识别文字，再创建课程。", 409);
		}
		references = topicMaterialReferences(input, record);
	}
	const course: LearningCourse = { id: randomUUID(), title: input.title, goal: input.goal ?? "", minutes: input.minutes ?? 25,
		createdAt: now, ...(input.examDate && { examDate: input.examDate }), ...(input.sourceId && { sourceId: input.sourceId }),
		...(builtinPack !== undefined && { builtinPack }) };
	const ids = new Map<string, string>();
	store.saveCourse(course);
	for (const [index, title] of input.topics.entries()) {
		if (ids.has(title)) throw new LearningError("请合并同名知识点后再保存。");
		const topic = emptyTopic(course.id, title);
		const materialRef = references[index];
		if (materialRef) topic.materialRef = materialRef;
		const item = pack?.topics[index];
		topic.prerequisites = item?.prerequisites?.map(name => required(ids.get(name), "请先导入前置知识点。")) ?? [];
		store.saveTopic(topic);
		ids.set(title, topic.id);
		for (const question of item?.questions ?? []) addPracticeQuestion(store, topic.id, question, "course");
	}
	return course;
}

const builtinCourses: Record<LearningBuiltinPack, CoursePack> = {
	calculus: calculusCourse,
	"ohms-law": ohmsLawCourse,
	"binary-search": binarySearchCourse,
};

function requireBuiltinPack(raw: string): LearningBuiltinPack {
	// 先匹配契约列出的固定 ID，再查映射，避免把原型链上的键当成课程。
	const id = LEARNING_BUILTIN_PACKS.find(key => key === raw);
	if (!id) throw new LearningError("找不到这个内置课程包。", 400);
	return id;
}

export function importCourse(store: LearningLedger, raw: unknown, now: number): LearningCourse {
	let pack: CoursePack;
	const builtinPack = typeof raw === "string" ? requireBuiltinPack(raw) : undefined;
	try { pack = parseCoursePack(builtinPack ? builtinCourses[builtinPack] : raw); }
	catch (error) { throw new LearningError(error instanceof Error ? error.message : "课程包格式有误。"); }
	return createLearningCourse(store, { title: pack.title, goal: pack.goal, topics: pack.topics.map(t => t.title) }, now, pack, builtinPack);
}

// 后加的结构化错因标签不属于旧课内容证据；同时兼容本条已修正的旧版错因文案。
const LEGACY_CALCULUS_ERRORS: Readonly<Record<string, Readonly<Record<number, string>>>> = {
	"求函数 y=(3x+1)^5 的导数 dy/dx。": {
		2: "在乘以内层导数 3 时误写成乘以内层函数本身 3x+1，多带了 x 因子。",
	},
};

/** 旧版内置课没有身份字段：只有四个知识点的标题/前置关系及原有 12 题的内容、来源、选项与答案全部吻合才算匹配。 */
function legacyCalculusTopics(store: LearningLedger, course: LearningCourse): LearningTopic[] | undefined {
	const topics = store.topics(course.id);
	if (topics.length !== calculusCourse.topics.length) return undefined;
	const titleById = new Map(topics.map(topic => [topic.id, topic.title]));
	for (const [index, expected] of calculusCourse.topics.entries()) {
		const topic = topics[index];
		if (!topic || topic.title !== expected.title) return undefined;
		const expectedPrerequisites = expected.prerequisites ?? [];
		if (topic.prerequisites.length !== expectedPrerequisites.length) return undefined;
		for (let prerequisiteIndex = 0; prerequisiteIndex < expectedPrerequisites.length; prerequisiteIndex++) {
			if (titleById.get(topic.prerequisites[prerequisiteIndex]!) !== expectedPrerequisites[prerequisiteIndex]) return undefined;
		}
	}
	// 知识点结构吻合后才读取这门课的题目，避免为识别旧课扫描整个题库。
	const questions = store.questions(course.id);
	if (questions.some(question => question.source !== "course" && question.source !== "generated")) return undefined;
	const questionsByTopic = Map.groupBy(questions, question => question.topicId);
	for (const [index, topic] of topics.entries()) {
		const expectedQuestions = calculusCourse.topics[index]!.questions;
		const originals = (questionsByTopic.get(topic.id) ?? []).filter(question => question.source === "course");
		if (originals.length !== expectedQuestions.length) return undefined;
		for (let questionIndex = 0; questionIndex < expectedQuestions.length; questionIndex++) {
			if (!sameBuiltinQuestion(originals[questionIndex]!, expectedQuestions[questionIndex]!)) return undefined;
		}
	}
	return topics;
}

/** 只有 calculus 兼容没有身份字段的旧版导数课；新包只认可服务端写入的 builtinPack，不能凭同名或同内容冒充。 */
function builtinPackTopics(store: LearningLedger, course: LearningCourse, pack: LearningBuiltinPack): LearningTopic[] | undefined {
	if (course.builtinPack !== undefined) {
		return course.builtinPack === pack ? store.topics(course.id) : undefined;
	}
	return pack === "calculus" ? legacyCalculusTopics(store, course) : undefined;
}

function sameBuiltinQuestion(stored: StoredQuestion, expected: PackQuestion): boolean {
	if (stored.source !== "course" || stored.prompt !== expected.prompt || stored.answer !== expected.answer) return false;
	if (stored.options.length !== expected.options.length
		|| stored.options.some((option, index) => option !== expected.options[index])) return false;
	if (stored.explanation !== expected.explanation || stored.hint !== expected.hint
		|| stored.hasHint !== Boolean(expected.hint) || stored.citation !== expected.citation
		|| stored.materialRef !== undefined) return false;
	const expectedErrors = expected.errors;
	if (stored.errors?.length !== expectedErrors?.length) return false;
	const legacyErrors = LEGACY_CALCULUS_ERRORS[expected.prompt];
	if (expectedErrors && stored.errors?.some((entry, index) =>
		entry !== expectedErrors[index] && entry !== legacyErrors?.[index])) return false;
	return true;
}

function latestStudyAt(topics: readonly LearningTopic[]): number | undefined {
	let latest: number | undefined;
	for (const topic of topics) {
		if (topic.lastAt === undefined || !Number.isFinite(topic.lastAt)) continue;
		if (latest === undefined || topic.lastAt > latest) latest = topic.lastAt;
	}
	return latest;
}

interface ContinueCourseCandidate {
	course: LearningCourse;
	lastStudyAt: number | undefined;
	order: number;
}

/** 多个副本先看是否在学，再看最近学习时间；都没学过时按创建时间与插入顺序稳定取最新一份。 */
function recentCourseFirst(a: ContinueCourseCandidate, b: ContinueCourseCandidate): number {
	const aAt = a.lastStudyAt, bAt = b.lastStudyAt;
	if (aAt !== bAt) {
		if (aAt === undefined) return 1;
		if (bAt === undefined) return -1;
		return bAt - aAt;
	}
	if (a.course.createdAt !== b.course.createdAt) return b.course.createdAt - a.course.createdAt;
	return a.order - b.order;
}

/** 继续内置课程：优先接续在学副本，仅剩归档副本时报告 archived 而不擅自恢复，否则新建。 */
export function continueBuiltinCourse(store: LearningLedger, pack: string, now: number): LearningResult {
	const id = requireBuiltinPack(pack);
	const candidates: ContinueCourseCandidate[] = [];
	for (const [order, course] of store.courses().entries()) {
		const topics = builtinPackTopics(store, course, id);
		if (topics) candidates.push({ course, lastStudyAt: latestStudyAt(topics), order });
	}
	const active = candidates.filter(candidate => candidate.course.archivedAt === undefined).sort(recentCourseFirst)[0];
	if (active) return { courseId: active.course.id, courseState: "active" };
	const archived = candidates.filter(candidate => candidate.course.archivedAt !== undefined).sort(recentCourseFirst)[0];
	if (archived) return { courseId: archived.course.id, courseState: "archived" };
	return { courseId: importCourse(store, id, now).id, courseState: "created" };
}

/** 课程包只包含教学内容。暂停题不随课程包分享；避免把个人来源 ID、内置身份或未来增加的私有字段带进导出。 */
export function exportCourse(store: LearningLedger, courseId: string): CoursePack {
	const course = required(store.course(courseId), "找不到这门课程。");
	const topics = store.topics(courseId);
	const titles = new Map(topics.map(topic => [topic.id, topic.title]));
	const byTopic = Map.groupBy(store.questions(courseId).filter(q => q.pausedAt === undefined), q => q.topicId);
	const data = { version: 1, title: course.title, ...(course.goal && { goal: course.goal }), topics: topics.map(topic => ({
		title: topic.title, prerequisites: topic.prerequisites.map(id => titles.get(id)),
		questions: (byTopic.get(topic.id) ?? []).map(q => ({
			prompt: q.prompt, options: q.options, answer: q.answer, explanation: q.explanation,
			...(q.hint && { hint: q.hint }), ...(q.errors && { errors: q.errors }),
			...(q.errorPatterns && { errorPatterns: q.errorPatterns }),
			...(q.citation && !q.materialRef && { citation: q.citation }),
		})),
	})) };
	try { return parseCoursePack(data); }
	catch (error) { throw new LearningError(error instanceof Error ? error.message : "暂时无法分享这门课程。"); }
}
