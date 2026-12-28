/**
 * 本地学习 SDK：只访问同源或显式本机开发服务上的既有学习接口。
 *
 * 契约严格复用 LearningCommand、LearningSnapshot、HomeLearningSnapshot、
 * LearningResult 与 CoursePack，不增加密钥、认证头或服务端业务逻辑。
 */
import { parseCoursePack, type CoursePack } from "../core/course-pack.ts";
import type { ExamAgenda } from "../core/exam-agenda.ts";
import type { WeeklyMasteryReport } from "../core/learning-mastery.ts";
import { parseLearningPolicy } from "../core/learning-policy.ts";
import type { LearningPolicy } from "../core/learning-strategy.ts";
import type {
	HomeLearningSnapshot,
	LearningCommand,
	LearningResult,
	LearningSnapshot,
	ReasoningReview,
	ReviewLearningSnapshot,
	StudyTask,
} from "../core/learning.ts";

/**
 * LearningSnapshot 只有 topics/mistakes 等投影，不包含完整 attempts，
 * 无法无损还原 planLearning 的输入。因此直接导出 planLearning 与真实
 * PlanLearningInput 契约，由调用方传入完整作答历史与自定义策略。
 */
export { planLearning } from "../core/learning-strategy.ts";
export { planExamAgenda } from "../core/exam-agenda.ts";
export type { ExamAgenda, ExamAgendaInput } from "../core/exam-agenda.ts";
export type { WeeklyMasteryItem, WeeklyMasteryReport } from "../core/learning-mastery.ts";
export type { LearningPolicy, PlanLearningInput } from "../core/learning-strategy.ts";
export { parseLearningPolicy };

export const LEARNING_API_PATH = "/api/huoran/learning";
export const LEARNING_PACK_API_PATH = "/api/huoran/learning/pack";

export class LearningClientError extends Error {
	readonly status: number;
	readonly code?: string;

	constructor(message: string, status = 500, code?: string) {
		super(message);
		this.name = "LearningClientError";
		this.status = status;
		if (code !== undefined) this.code = code;
	}
}

export interface LearningRequestOptions {
	signal?: AbortSignal;
	/** 仅本次请求覆盖客户端 fetch，便于测试或运行时适配。 */
	fetch?: typeof fetch;
}

export interface LearningSnapshotQuery extends LearningRequestOptions {
	scope?: "active" | "archived" | "all";
	timeZone?: string;
	minutes?: number;
	courseId?: string;
	/** 仅 getReviewSnapshot 使用：指定专练知识点。 */
	focusTopicId?: string;
}

export interface WeeklyMasteryQuery extends LearningRequestOptions {
	timeZone?: string;
	courseId?: string;
	offset?: number;
	limit?: number;
}

export interface LearningAnswerOptions extends LearningRequestOptions {
	reasoning?: string;
	guessed?: boolean;
}

export interface LearningGenerateOptions extends LearningRequestOptions {
	variantOf?: string;
}

export interface LearningExamAnswerInput {
	examId: string;
	questionId: string;
	choice: number;
	reasoning?: string;
	guessed?: boolean;
	/** 当前窗口看到的题目数量；与试卷不一致时服务端返回 409 exam_changed。 */
	expectedQuestionCount?: number;
}

export interface LearningExamSubmitOptions extends LearningRequestOptions {
	/** 当前窗口看到的题目数量；与试卷不一致时服务端返回 409 exam_changed。 */
	expectedQuestionCount?: number;
}

export interface LearningExamGetOptions extends LearningRequestOptions {
	/** 仅明确打开已交卷报告时记录看答案证据；未交卷恢复保持无副作用。 */
	openReport?: true;
}

export interface LearningReasoningReviewResult {
	review: ReasoningReview;
	cached: boolean;
}

export interface LearningClientOptions extends LearningRequestOptions {
	/**
	 * 省略时使用同源相对路径；显式地址只允许 localhost/127.0.0.1/[::1]
	 * 或浏览器当前同源，避免把请求与凭据带往无关站点。
	 */
	baseUrl?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSnapshotBase(value: unknown): value is Record<string, unknown> {
	return isRecord(value)
		&& Array.isArray(value.courses)
		&& Array.isArray(value.topics)
		&& Array.isArray(value.plan)
		&& typeof value.minutes === "number"
		&& typeof value.date === "string"
		&& isRecord(value.stats);
}

function isLearningSnapshot(value: unknown): boolean {
	return isSnapshotBase(value) && Array.isArray(value.questions) && Array.isArray(value.mistakes);
}

function isHomeLearningSnapshot(value: unknown): boolean {
	return isSnapshotBase(value) && isRecord(value.openErrorsByCourse);
}

const STUDY_TASK_KINDS = new Set(["review", "repair", "learn", "variant", "check"]);
const STUDY_TASK_KEYS = new Set(["topicId", "title", "kind", "reason", "minutes", "questionId"]);

function isReviewFocusTask(value: unknown, questions: unknown[]): boolean {
	if (!isRecord(value) || !Object.keys(value).every(key => STUDY_TASK_KEYS.has(key))) return false;
	if (typeof value.topicId !== "string" || value.topicId.trim().length === 0
		|| typeof value.title !== "string" || value.title.trim().length === 0
		|| typeof value.kind !== "string" || !STUDY_TASK_KINDS.has(value.kind)
		|| typeof value.reason !== "string" || value.reason.trim().length === 0
		|| !isFiniteNumber(value.minutes) || !Number.isSafeInteger(value.minutes) || value.minutes <= 0
		|| typeof value.questionId !== "string" || value.questionId.trim().length === 0) return false;
	const question = questions.find(item => isRecord(item) && item.id === value.questionId);
	return isRecord(question) && question.topicId === value.topicId && question.pausedAt === undefined;
}

function isReviewLearningSnapshot(value: unknown): boolean {
	if (!isSnapshotBase(value) || "mistakes" in value || !Array.isArray(value.questions)) return false;
	if (!value.questions.every(q => isRecord(q)
		&& typeof q.id === "string" && typeof q.topicId === "string" && typeof q.prompt === "string"
		&& Array.isArray(q.options) && !("answer" in q) && !("explanation" in q) && !("reasoning" in q))) return false;
	if (!Array.isArray(value.courseOptions) || !value.courseOptions.every(c => isRecord(c)
		&& typeof c.id === "string" && typeof c.title === "string" && Object.keys(c).length === 2)) return false;
	return !("focusTask" in value) || isReviewFocusTask(value.focusTask, value.questions);
}

const LEARNING_STAGES = new Set(["new", "exploring", "guided", "independent", "transfer", "mastered"]);
const WEEKLY_MASTERY_ITEM_KEYS = new Set([
	"topicId", "topicTitle", "courseId", "courseTitle", "archived", "stage", "activeErrors",
	"firstMasteredAt", "independentAt", "variantAt", "dueAt",
]);
const WEEKLY_MASTERY_REPORT_KEYS = new Set(["date", "from", "total", "nextOffset", "items"]);

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function isWeeklyMasteryItem(value: unknown): boolean {
	if (!isRecord(value) || !Object.keys(value).every(key => WEEKLY_MASTERY_ITEM_KEYS.has(key))) return false;
	if (typeof value.topicId !== "string" || typeof value.topicTitle !== "string"
		|| typeof value.courseId !== "string" || typeof value.courseTitle !== "string") return false;
	if (typeof value.archived !== "boolean") return false;
	if (typeof value.stage !== "string" || !LEARNING_STAGES.has(value.stage)) return false;
	if (!isFiniteNumber(value.activeErrors) || !Number.isSafeInteger(value.activeErrors) || value.activeErrors < 0) return false;
	if (!isFiniteNumber(value.firstMasteredAt)) return false;
	for (const key of ["independentAt", "variantAt", "dueAt"] as const) {
		if (key in value && !isFiniteNumber(value[key])) return false;
	}
	return true;
}

function isWeeklyMasteryReport(value: unknown): value is Record<string, unknown> {
	if (!isRecord(value) || !Object.keys(value).every(key => WEEKLY_MASTERY_REPORT_KEYS.has(key))) return false;
	if (typeof value.date !== "string" || typeof value.from !== "string") return false;
	if (!isFiniteNumber(value.total) || !Number.isSafeInteger(value.total) || value.total < 0) return false;
	if (value.nextOffset !== null
		&& (!isFiniteNumber(value.nextOffset) || !Number.isSafeInteger(value.nextOffset) || value.nextOffset < 0)) return false;
	return Array.isArray(value.items) && value.items.every(isWeeklyMasteryItem);
}

function isReasoningReview(value: unknown): value is ReasoningReview {
	if (!isRecord(value)) return false;
	const keys = Object.keys(value);
	if (keys.length !== 3 || !keys.every((key) => key === "judgment" || key === "feedback" || key === "nextStep")) {
		return false;
	}
	return (value.judgment === "sound" || value.judgment === "concept"
			|| value.judgment === "calculation" || value.judgment === "insufficient" || value.judgment === "reference")
		&& typeof value.feedback === "string" && value.feedback.trim().length > 0 && value.feedback.length <= 240
		&& typeof value.nextStep === "string" && value.nextStep.trim().length > 0 && value.nextStep.length <= 120;
}

function isReasoningReviewResult(payload: Record<string, unknown>): boolean {
	const keys = Object.keys(payload);
	return keys.length === 2 && "review" in payload && "cached" in payload
		&& isReasoningReview(payload.review) && typeof payload.cached === "boolean";
}

function isQuestionPausedResult(payload: Record<string, unknown>, questionId: string, paused: boolean): boolean {
	const keys = Object.keys(payload);
	return keys.length === 2 && keys.includes("questionId") && keys.includes("paused")
		&& payload.questionId === questionId && payload.paused === paused;
}

function extractErrorMessage(payload: unknown): string | undefined {
	if (!isRecord(payload)) return undefined;
	const error = payload.error;
	if (typeof error === "string" && error.trim().length > 0) return error.trim();
	return undefined;
}

function extractErrorCode(payload: unknown): string | undefined {
	if (!isRecord(payload)) return undefined;
	const code = payload.code;
	if (typeof code === "string" && code.trim().length > 0) return code.trim();
	return undefined;
}

function resolveBaseUrl(baseUrl: string | undefined): string {
	if (baseUrl === undefined) return "";
	const trimmed = baseUrl.trim();
	if (trimmed.length === 0) return "";

	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new LearningClientError("baseUrl 必须是有效的本机 HTTP 地址。", 400);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new LearningClientError("baseUrl 只支持 http 或 https 协议。", 400);
	}
	if (url.username || url.password) {
		throw new LearningClientError("baseUrl 不能包含用户名或密码。", 400);
	}
	if (url.pathname !== "/" || url.search || url.hash) {
		throw new LearningClientError("baseUrl 必须是不带路径、查询或片段的站点地址。", 400);
	}

	const hostname = url.hostname.toLowerCase();
	const loopback = hostname === "localhost"
		|| hostname === "127.0.0.1"
		|| hostname === "::1"
		|| hostname === "[::1]";
	const currentOrigin = typeof location === "undefined" ? undefined : location.origin;
	if (!loopback && url.origin !== currentOrigin) {
		throw new LearningClientError("baseUrl 只允许同源或本机开发服务地址。", 400);
	}
	return url.origin;
}

export class LearningClient {
	private readonly baseUrl: string;
	private readonly fetchImpl?: typeof fetch;
	private readonly defaultSignal?: AbortSignal;

	constructor(options: LearningClientOptions = {}) {
		this.baseUrl = resolveBaseUrl(options.baseUrl);
		this.fetchImpl = options.fetch;
		this.defaultSignal = options.signal;
	}

	private masteryUrl(query: WeeklyMasteryQuery): string {
		const params = new URLSearchParams();
		if (query.timeZone !== undefined && query.timeZone.trim().length > 0) params.set("timeZone", query.timeZone.trim());
		if (query.courseId !== undefined && query.courseId.trim().length > 0) params.set("courseId", query.courseId.trim());
		if (query.offset !== undefined) {
			if (!Number.isSafeInteger(query.offset) || query.offset < 0) {
				throw new LearningClientError("offset 必须是非负整数。", 400);
			}
			params.set("offset", String(query.offset));
		}
		if (query.limit !== undefined) {
			if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 50) {
				throw new LearningClientError("limit 必须是 1 到 50 的整数。", 400);
			}
			params.set("limit", String(query.limit));
		}
		const search = params.toString();
		return `${this.baseUrl}${LEARNING_API_PATH}/mastery${search ? `?${search}` : ""}`;
	}

	private snapshotUrl(query: LearningSnapshotQuery, view: "full" | "home" | "review" | "agenda"): string {
		const params = new URLSearchParams();
		if (view === "home" || view === "review") params.set("view", view);
		if (view !== "agenda" && query.scope !== undefined) params.set("scope", query.scope);
		if (query.timeZone !== undefined && query.timeZone.trim().length > 0) {
			params.set("timeZone", query.timeZone.trim());
		}
		if (query.minutes !== undefined) {
			if (!Number.isFinite(query.minutes)) {
				throw new LearningClientError("minutes 必须是有效数字。", 400);
			}
			params.set("minutes", String(query.minutes));
		}
		if (query.courseId !== undefined && query.courseId.trim().length > 0) {
			params.set("courseId", query.courseId.trim());
		}
		if (view === "review" && query.focusTopicId !== undefined) {
			if (typeof query.focusTopicId !== "string") {
				throw new LearningClientError("focusTopicId 必须是字符串。", 400);
			}
			const focusTopicId = query.focusTopicId.trim();
			if (focusTopicId.length > 256) {
				throw new LearningClientError("focusTopicId 不能超过 256 个字符。", 400);
			}
			if (focusTopicId.length > 0) params.set("focusTopicId", focusTopicId);
		}
		const search = params.toString();
		const path = view === "agenda" ? LEARNING_API_PATH + "/agenda" : LEARNING_API_PATH;
		return `${this.baseUrl}${path}${search ? `?${search}` : ""}`;
	}

	private async requestJson(
		url: string,
		init: RequestInit,
		options: LearningRequestOptions | undefined,
		fallbackMessage: string,
		validate: (value: Record<string, unknown>) => boolean,
	): Promise<Record<string, unknown>> {
		const signal = options?.signal ?? this.defaultSignal;
		const requestInit: RequestInit = {
			redirect: "error",
			...init,
			...(signal !== undefined && { signal }),
		};
		const providedFetch = options?.fetch ?? this.fetchImpl;
		if (!providedFetch && typeof globalThis.fetch !== "function") {
			throw new LearningClientError("当前环境没有可用的 fetch，请传入自定义 fetch。", 500);
		}
		const fetchImpl: typeof fetch = providedFetch
			?? ((input, requestInitArg) => globalThis.fetch(input, requestInitArg));

		const response = await fetchImpl(url, requestInit);
		const text = await response.text();
		let payload: unknown;
		let parsed = false;
		if (text.trim().length > 0) {
			try {
				payload = JSON.parse(text);
				parsed = true;
			} catch {
				parsed = false;
			}
		}

		if (!response.ok) {
			const message = parsed ? extractErrorMessage(payload) : undefined;
			const code = parsed ? extractErrorCode(payload) : undefined;
			throw new LearningClientError(message || fallbackMessage, response.status, code);
		}

		const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
		if (contentType.includes("text/html") || contentType.includes("application/xhtml+xml")) {
			throw new LearningClientError("学习服务返回了 HTML 页面，请确认本地服务与接口地址正确。", 502);
		}
		if (!parsed) {
			throw new LearningClientError("学习服务返回了无法解析的 JSON 响应。", 502);
		}
		if (!isRecord(payload) || !validate(payload)) {
			throw new LearningClientError("学习服务返回的数据格式不符合预期。", 502);
		}
		return payload;
	}

	getPolicy(options: LearningRequestOptions = {}) {
		return this.policyRequest({ method: "GET", cache: "no-store" }, options);
	}

	setPolicy(policy: LearningPolicy, options: LearningRequestOptions = {}) {
		return this.policyRequest({ method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify(parseLearningPolicy(policy)) }, options);
	}

	private async policyRequest(init: RequestInit, options: LearningRequestOptions) {
		const result = await this.requestJson(this.baseUrl + LEARNING_API_PATH + "/policy", init, options,
			"暂时无法访问排课设置。", () => true);
		try { return parseLearningPolicy(result); }
		catch { throw new LearningClientError("服务返回了无效的排课设置。", 502); }
	}

	/** 读取完整学习档案（含题目与错题历史），对应 GET /api/huoran/learning。 */
	async getSnapshot(query: LearningSnapshotQuery = {}): Promise<LearningSnapshot> {
		const payload = await this.requestJson(
			this.snapshotUrl(query, "full"),
			{ method: "GET", cache: "no-store" },
			query,
			"未能读取学习进展。",
			isLearningSnapshot,
		);
		return payload as unknown as LearningSnapshot;
	}

	/** 读取首页精简进展（view=home），不下载题干、作答与完整错题历史。 */
	async getHomeSnapshot(query: LearningSnapshotQuery = {}): Promise<HomeLearningSnapshot> {
		const payload = await this.requestJson(
			this.snapshotUrl(query, "home"),
			{ method: "GET", cache: "no-store" },
			query,
			"未能读取学习进展。",
			isHomeLearningSnapshot,
		);
		return payload as unknown as HomeLearningSnapshot;
	}

	/** 切换复习课程只需在学课程名和当前题面，无需取回历次作答。 */
	async getReviewSnapshot(query: LearningSnapshotQuery = {}): Promise<ReviewLearningSnapshot> {
		const payload = await this.requestJson(
			this.snapshotUrl(query, "review"),
			{ method: "GET", cache: "no-store" },
			query,
			"未能读取复习安排。",
			isReviewLearningSnapshot,
		);
		return payload as unknown as ReviewLearningSnapshot;
	}

	/** 读取服务端按当前策略生成的今日计划。 */
	async getPlan(query: LearningSnapshotQuery = {}): Promise<StudyTask[]> {
		const snapshot = await this.getHomeSnapshot(query);
		return snapshot.plan;
	}

	/** 读取在学课程的备考日历。未来安排会随练习证据变化，不代表实际完成。 */
	async getExamAgenda(courseId: string, options: Omit<LearningSnapshotQuery, "courseId" | "scope"> = {}): Promise<ExamAgenda> {
		const id = courseId.trim();
		if (!id) throw new LearningClientError("请指定备考课程。", 400);
		const payload = await this.requestJson(
			this.snapshotUrl({ ...options, courseId: id }, "agenda"),
			{ method: "GET", cache: "no-store" },
			options,
			"未能读取备考日历。",
			value => isRecord(value) && value.courseId === id && (value.status === "active" || value.status === "past")
				&& typeof value.today === "string" && typeof value.examDate === "string" && typeof value.through === "string"
				&& typeof value.daysLeft === "number" && typeof value.dailyMinutes === "number" && typeof value.truncated === "boolean"
				&& Array.isArray(value.days) && Array.isArray(value.unplaced),
		);
		return payload as unknown as ExamAgenda;
	}

	/** 读取近 7 个当地自然日的首次稳定掌握明细，供首页核对延迟复习依据。 */
	async getWeeklyMastery(query: WeeklyMasteryQuery = {}): Promise<WeeklyMasteryReport> {
		const payload = await this.requestJson(
			this.masteryUrl(query),
			{ method: "GET", cache: "no-store" },
			query,
			"未能读取掌握明细。",
			isWeeklyMasteryReport,
		);
		return payload as unknown as WeeklyMasteryReport;
	}

	/** 提交任意 LearningCommand；所有交互与考试动作都走同一 POST 契约。 */
	async send(command: LearningCommand, options: LearningRequestOptions = {}): Promise<LearningResult> {
		const payload = await this.requestJson(
			`${this.baseUrl}${LEARNING_API_PATH}`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(command),
			},
			options,
			"学习操作未能完成。",
			() => true,
		);
		return payload as unknown as LearningResult;
	}

	startPractice(questionId: string, options: LearningRequestOptions = {}): Promise<LearningResult> {
		return this.send({ action: "start", questionId }, options);
	}

	/** 查看当前题关联的教材原文；仅传学习会话 ID，由服务端核对并记录提示。 */
	reference(sessionId: string, options: LearningRequestOptions = {}): Promise<LearningResult> {
		return this.send({ action: "reference", sessionId }, options);
	}

	hint(sessionId: string, options: LearningRequestOptions = {}): Promise<LearningResult> {
		return this.send({ action: "hint", sessionId }, options);
	}

	solution(sessionId: string, options: LearningRequestOptions = {}): Promise<LearningResult> {
		return this.send({ action: "solution", sessionId }, options);
	}

	answer(sessionId: string, choice: number, options: LearningAnswerOptions = {}): Promise<LearningResult> {
		return this.send({
			action: "answer",
			sessionId,
			choice,
			...(options.reasoning !== undefined && { reasoning: options.reasoning }),
			...(options.guessed !== undefined && { guessed: options.guessed }),
		}, options);
	}

	understood(topicId: string, options: LearningRequestOptions = {}): Promise<LearningResult> {
		return this.send({ action: "understood", topicId }, options);
	}

	generateQuestion(topicId: string, options: LearningGenerateOptions = {}): Promise<LearningResult> {
		return this.send({
			action: "generate",
			topicId,
			...(options.variantOf !== undefined && { variantOf: options.variantOf }),
		}, options);
	}

	startExam(courseId: string, options: LearningRequestOptions = {}): Promise<LearningResult> {
		return this.send({ action: "exam-start", courseId }, options);
	}

	saveExamAnswer(input: LearningExamAnswerInput, options: LearningRequestOptions = {}): Promise<LearningResult> {
		return this.send({
			action: "exam-save",
			examId: input.examId,
			questionId: input.questionId,
			choice: input.choice,
			...(input.reasoning !== undefined && { reasoning: input.reasoning }),
			...(input.guessed !== undefined && { guessed: input.guessed }),
			...(input.expectedQuestionCount !== undefined && { expectedQuestionCount: input.expectedQuestionCount }),
		}, options);
	}

	submitExam(examId: string, options: LearningExamSubmitOptions = {}): Promise<LearningResult> {
		const { expectedQuestionCount, ...requestOptions } = options;
		return this.send({
			action: "exam-submit",
			examId,
			...(expectedQuestionCount !== undefined && { expectedQuestionCount }),
		}, requestOptions);
	}

	/** 仅空白未交卷可按最新题库刷新；题库未变化时返回原卷，冲突见 409 exam_changed。 */
	refreshExam(examId: string, options: LearningRequestOptions = {}): Promise<LearningResult> {
		return this.send({ action: "exam-refresh", examId }, options);
	}

	getExam(examId: string, options: LearningExamGetOptions = {}): Promise<LearningResult> {
		const { openReport, ...requestOptions } = options;
		return this.send({
			action: "exam-get",
			examId,
			...(openReport === true ? { openReport: true as const } : {}),
		}, requestOptions);
	}

	/** 记录错题本解法或历史查看；是否记 hint/solution 与时间完全由服务端判定。 */
	viewMistake(questionId: string, section: "solution" | "history", options: LearningRequestOptions = {}): Promise<LearningResult> {
		return this.send({ action: "view-mistake", questionId, section }, options);
	}

	/** 暂停或恢复一道题；服务端记录暂停时间，并把实际状态回传给调用方。 */
	async setQuestionPaused(questionId: string, paused: boolean, options: LearningRequestOptions = {}): Promise<LearningResult> {
		if (typeof questionId !== "string") throw new LearningClientError("请指定要暂停或恢复的题目。", 400);
		const id = questionId.trim();
		if (!id || id.length > 256) throw new LearningClientError("请指定要暂停或恢复的题目。", 400);
		if (typeof paused !== "boolean") throw new LearningClientError("paused 必须是布尔值。", 400);
		const command: LearningCommand = { action: "pause-question", questionId: id, paused };
		const payload = await this.requestJson(
			`${this.baseUrl}${LEARNING_API_PATH}`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(command),
			},
			options,
			"未能更新题目暂停状态。",
			value => isQuestionPausedResult(value, id, paused),
		);
		return payload as unknown as LearningResult;
	}

	/** 主动请求批阅某次已判分作答的思路；只提交作答编号，原文与评语由服务端处理。 */
	async reviewReasoning(attemptId: string, options: LearningRequestOptions = {}): Promise<LearningReasoningReviewResult> {
		const id = attemptId.trim();
		if (!id) throw new LearningClientError("请指定要批阅的作答。", 400);
		const payload = await this.requestJson(
			`${this.baseUrl}${LEARNING_API_PATH}/reasoning`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ attemptId: id }),
			},
			options,
			"未能批阅作答思路。",
			isReasoningReviewResult,
		);
		const review = payload.review as ReasoningReview;
		return {
			review: { judgment: review.judgment, feedback: review.feedback, nextStep: review.nextStep },
			cached: payload.cached as boolean,
		};
	}

	/** 导出可分享课程包，对应 GET /api/huoran/learning/pack?courseId=...。 */
	async exportCoursePack(courseId: string, options: LearningRequestOptions = {}): Promise<CoursePack> {
		const params = new URLSearchParams();
		params.set("courseId", courseId);
		const payload = await this.requestJson(
			`${this.baseUrl}${LEARNING_PACK_API_PATH}?${params.toString()}`,
			{ method: "GET", cache: "no-store" },
			options,
			"未能导出课程包。",
			() => true,
		);
		try {
			return parseCoursePack(payload);
		} catch (error) {
			const reason = error instanceof Error ? error.message : "格式无效";
			throw new LearningClientError(`课程包响应格式无效：${reason}`, 502);
		}
	}
}

export function createLearningClient(options: LearningClientOptions = {}): LearningClient {
	return new LearningClient(options);
}
