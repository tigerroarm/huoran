import type { LearningStage } from "./learning.ts";

/** 离线师生交换契约：只含公开别名与学习统计，不含原始 ID、题目、思路或掌握写入指令。 */
export const COACHING_REPORT_KIND = "huoran.report";
export const COACHING_FEEDBACK_KIND = "huoran.feedback";
export const COACHING_VERSION = 1;
export const MAX_COACHING_TOPICS = 200;
export const MAX_COACHING_COMMENTS = 200;
export const MAX_FEEDBACK_TEXT = 1000;

export interface CourseReportTopic {
	ref: string; title: string; stage: LearningStage; attempts: number; independentCorrect: number; activeErrors: number;
}
export interface CourseReport {
	kind: typeof COACHING_REPORT_KIND; version: typeof COACHING_VERSION; courseRef: string;
	title: string; generatedAt: number; topics: CourseReportTopic[];
}
export interface CourseFeedbackComment { topicRef: string; text: string; }
export interface CourseFeedback {
	kind: typeof COACHING_FEEDBACK_KIND; version: typeof COACHING_VERSION; courseRef: string;
	createdAt: number; comments: CourseFeedbackComment[];
}

const STAGES: readonly LearningStage[] = ["new", "exploring", "guided", "independent", "transfer", "mastered"];
const MAX_TITLE = 200;
const MAX_REF = 128;
const isData = (d: PropertyDescriptor | undefined): d is PropertyDescriptor & { value: unknown } =>
	Boolean(d && d.enumerable && "value" in d && !d.get && !d.set);

function fail(path: string, message: string): never { throw new Error(`${path}：${message}`); }

/** 只接受普通对象、精确字段、可枚举数据属性；拒绝访问器、Symbol、额外字段与非普通原型。 */
function readObject(value: unknown, keys: readonly string[], path: string): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) fail(path, "必须是对象");
	const proto: unknown = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) fail(path, "必须是普通对象");
	const own = Reflect.ownKeys(value);
	if (own.length !== keys.length) fail(path, "包含缺失或不支持的字段");
	const result: Record<string, unknown> = {};
	for (const key of own) {
		if (typeof key !== "string" || !keys.includes(key)) fail(path, "包含不支持的字段");
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (!isData(descriptor)) fail(`${path}.${key}`, "必须是可枚举数据属性");
		result[key] = descriptor.value;
	}
	return result;
}

function readArray(value: unknown, path: string): unknown[] {
	if (!Array.isArray(value)) fail(path, "必须是数组");
	if (Reflect.ownKeys(value).length !== value.length + 1) fail(path, "不能包含额外属性");
	const result: unknown[] = [];
	for (let index = 0; index < value.length; index += 1) {
		const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
		if (!isData(descriptor)) fail(`${path}[${index}]`, "必须是可枚举数据属性");
		result.push(descriptor.value);
	}
	return result;
}

function readText(value: unknown, path: string, max: number): string {
	if (typeof value !== "string") fail(path, "必须是字符串");
	if (value.includes("\u0000")) fail(path, "不能包含空字符");
	const text = value.trim();
	if (!text) fail(path, "不能为空");
	if (text.length > max) fail(path, `长度不能超过 ${max} 个字符`);
	return text;
}

function readCount(value: unknown, path: string): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) fail(path, "必须是非负整数");
	return value;
}

export function parseCourseReport(value: unknown): CourseReport {
	const path = "课程报告";
	const root = readObject(value, ["kind", "version", "courseRef", "title", "generatedAt", "topics"], path);
	if (root.kind !== COACHING_REPORT_KIND) fail(`${path}.kind`, `必须为 ${COACHING_REPORT_KIND}`);
	if (root.version !== COACHING_VERSION) fail(`${path}.version`, `版本必须为 ${COACHING_VERSION}`);
	const courseRef = readText(root.courseRef, `${path}.courseRef`, MAX_REF);
	const title = readText(root.title, `${path}.title`, MAX_TITLE);
	const generatedAt = readCount(root.generatedAt, `${path}.generatedAt`);
	const rawTopics = readArray(root.topics, `${path}.topics`);
	if (rawTopics.length > MAX_COACHING_TOPICS) fail(`${path}.topics`, `不能超过 ${MAX_COACHING_TOPICS} 个`);
	const seen = new Set<string>();
	const topics = rawTopics.map((item, index) => {
		const topicPath = `${path}.topics[${index}]`;
		const topic = readObject(item, ["ref", "title", "stage", "attempts", "independentCorrect", "activeErrors"], topicPath);
		const ref = readText(topic.ref, `${topicPath}.ref`, MAX_REF);
		if (seen.has(ref)) fail(`${topicPath}.ref`, "知识点引用重复");
		seen.add(ref);
		const stage = topic.stage;
		if (typeof stage !== "string" || !STAGES.includes(stage as LearningStage)) fail(`${topicPath}.stage`, "学习阶段无效");
		const attempts = readCount(topic.attempts, `${topicPath}.attempts`);
		const independentCorrect = readCount(topic.independentCorrect, `${topicPath}.independentCorrect`);
		const activeErrors = readCount(topic.activeErrors, `${topicPath}.activeErrors`);
		if (independentCorrect > attempts) fail(`${topicPath}.independentCorrect`, "不能超过作答次数");
		if (activeErrors > attempts) fail(`${topicPath}.activeErrors`, "不能超过作答次数");
		return { ref, title: readText(topic.title, `${topicPath}.title`, MAX_TITLE), stage: stage as LearningStage,
			attempts, independentCorrect, activeErrors };
	});
	return { kind: COACHING_REPORT_KIND, version: COACHING_VERSION, courseRef, title, generatedAt, topics };
}

export function parseCourseFeedback(value: unknown): CourseFeedback {
	const path = "课程反馈";
	const root = readObject(value, ["kind", "version", "courseRef", "createdAt", "comments"], path);
	if (root.kind !== COACHING_FEEDBACK_KIND) fail(`${path}.kind`, `必须为 ${COACHING_FEEDBACK_KIND}`);
	if (root.version !== COACHING_VERSION) fail(`${path}.version`, `版本必须为 ${COACHING_VERSION}`);
	const courseRef = readText(root.courseRef, `${path}.courseRef`, MAX_REF);
	const createdAt = readCount(root.createdAt, `${path}.createdAt`);
	const rawComments = readArray(root.comments, `${path}.comments`);
	if (rawComments.length > MAX_COACHING_COMMENTS) fail(`${path}.comments`, `不能超过 ${MAX_COACHING_COMMENTS} 条`);
	const seen = new Set<string>();
	const comments = rawComments.map((item, index) => {
		const commentPath = `${path}.comments[${index}]`;
		const comment = readObject(item, ["topicRef", "text"], commentPath);
		const topicRef = readText(comment.topicRef, `${commentPath}.topicRef`, MAX_REF);
		if (seen.has(topicRef)) fail(`${commentPath}.topicRef`, "每个知识点最多一条反馈");
		seen.add(topicRef);
		if (typeof comment.text !== "string") fail(`${commentPath}.text`, "必须是字符串");
		if (comment.text.includes("\u0000")) fail(`${commentPath}.text`, "不能包含空字符");
		// 统一换行并去掉首尾空白；保存、去重与删除都按这一规范化内容计算。
		const text = comment.text.replace(/\r\n?/g, "\n").trim();
		if (text.length < 1 || text.length > MAX_FEEDBACK_TEXT) fail(`${commentPath}.text`, `长度必须在 1 到 ${MAX_FEEDBACK_TEXT} 个字符之间`);
		return { topicRef, text };
	});
	comments.sort((a, b) => (a.topicRef < b.topicRef ? -1 : a.topicRef > b.topicRef ? 1 : 0));
	return { kind: COACHING_FEEDBACK_KIND, version: COACHING_VERSION, courseRef, createdAt, comments };
}
