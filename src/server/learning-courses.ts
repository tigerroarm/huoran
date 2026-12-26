import { createHash, randomUUID } from "node:crypto";
import { calculusCourse, parseCoursePack, type CoursePack, type PackQuestion } from "../core/course-pack.ts";
import { createKbIndex, searchKbIndex } from "../core/kb-search.ts";
import type { LearningCourse, LearningCourseInput, LearningTopic, MaterialReference, PracticeQuestion } from "../core/learning.ts";
import type { LearningLedger, StoredQuestion } from "../store/learning.ts";
import { readLearningMaterial, type LearningMaterial } from "./learning-materials.ts";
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

export function materialRevision(material: LearningMaterial, text: string): string {
	if (material.revision) return material.revision;
	const digest = createHash("sha256").update(material.id).update("\0").update(text).digest("hex").slice(0, 24);
	return `rev_${digest}`;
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
			const reference = materialReferenceAt(material, lines, pages, revision, hit?.lineStart);
			if (reference) references[topicIndex] = reference;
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

export function createLearningCourse(store: LearningLedger, input: LearningCourseInput, now: number, pack?: CoursePack): LearningCourse {
	let references: Array<MaterialReference | undefined> = [];
	if (input.sourceId) {
		const record = readLearningMaterial(input.sourceId);
		if (!record) throw new LearningError("找不到指定资料。", 404);
		references = topicMaterialReferences(input, record);
	}
	const course: LearningCourse = { id: randomUUID(), title: input.title, goal: input.goal ?? "", minutes: input.minutes ?? 25,
		createdAt: now, ...(input.examDate && { examDate: input.examDate }), ...(input.sourceId && { sourceId: input.sourceId }) };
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

export function importCourse(store: LearningLedger, raw: unknown, now: number): LearningCourse {
	let pack: CoursePack;
	try { pack = parseCoursePack(raw === "calculus" ? calculusCourse : raw); }
	catch (error) { throw new LearningError(error instanceof Error ? error.message : "课程包格式有误。"); }
	return createLearningCourse(store, { title: pack.title, goal: pack.goal, topics: pack.topics.map(t => t.title) }, now, pack);
}

/** 课程包只包含教学内容。避免用展开运算符把个人来源 ID 或未来增加的私有字段带进导出。 */
export function exportCourse(store: LearningLedger, courseId: string): CoursePack {
	const course = required(store.course(courseId), "找不到这门课程。");
	const topics = store.topics(courseId);
	const titles = new Map(topics.map(topic => [topic.id, topic.title]));
	const byTopic = Map.groupBy(store.questions(courseId), q => q.topicId);
	const data = { version: 1, title: course.title, ...(course.goal && { goal: course.goal }), topics: topics.map(topic => ({
		title: topic.title, prerequisites: topic.prerequisites.map(id => titles.get(id)),
		questions: (byTopic.get(topic.id) ?? []).map(q => ({
			prompt: q.prompt, options: q.options, answer: q.answer, explanation: q.explanation,
			...(q.hint && { hint: q.hint }), ...(q.errors && { errors: q.errors }),
			...(q.citation && !q.materialRef && { citation: q.citation }),
		})),
	})) };
	try { return parseCoursePack(data); }
	catch (error) { throw new LearningError(error instanceof Error ? error.message : "暂时无法分享这门课程。"); }
}
