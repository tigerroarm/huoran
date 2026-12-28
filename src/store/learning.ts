import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { PATHS } from "../../config.ts";
import type { GradedAttempt, LearningCourse, LearningExam, LearningTopic, PlanningAttempt, PlanningQuestion, PracticeQuestion } from "../core/learning.ts";
import type { PackQuestion } from "../core/course-pack.ts";
import { emit } from "../core/events.ts";
import { questionEvidenceKey } from "../core/learning-equivalence.ts";
import { replayTopic } from "./learning-replay.ts";
import { parseLearningPolicy } from "../core/learning-policy.ts";
import type { LearningPolicy } from "../core/learning-strategy.ts";

export type StoredQuestion = PracticeQuestion & PackQuestion;
export type StoredSession = {
	id: string; questionId: string; assistance: GradedAttempt["assistance"]; started: number;
	/** 同一次交卷的 attempt 共用批次号，用于按最终交卷结果判定首次掌握。 */
	batch?: string;
	/** 本次未交卷会话内主动查看过提示或解答；推导/继承值必须为 false，缺省的旧会话按保守保留处理。 */
	viewed?: boolean;
	/** 会话本身使用的帮助，与短期内从等价题继承的 assistance 分开。 */
	viewedKind?: "hint" | "solution";
	/** 学生最近一次明确查看提示、解答或原文的时间；跨卡/考试只按此时间继承 24h，旧档缺省回退 started。 */
	viewedAt?: number;
};
/** 锁定时的证据只在服务端保存，公开试卷不暴露辅助情况。 */
export type StoredExam = Omit<LearningExam, "answers"> & {
	answers: (LearningExam["answers"][number] & { lockedAt?: number; assistance?: GradedAttempt["assistance"] })[];
};
export type SubmittedExamSummary = {
	id: string;
	courseId: string;
	startedAt: number;
	submittedAt: number;
	total: number;
	answered: number;
	correct: number;
};
export type Schedule = ReturnType<typeof import("../../plugins/flashcards/src/scheduler.cjs").createSchedule>;
export type QuestionViewEvidence = { assistance: "hint" | "solution"; at: number };
/** 未交卷会话只投影 24h 帮助判定所需字段，不反序列化完整会话。 */
export type OpenSessionHelp = Pick<StoredSession, "started" | "assistance" | "viewed" | "viewedKind" | "viewedAt">;
/** 24h 轻量判题历史只含题号、时间与帮助强度，不携带思路、选项或解析。 */
export type RecentAttemptEvidence = { questionId: string; at: number; assistance?: GradedAttempt["assistance"] };

export interface WeeklyMasteryCandidateRow {
	topicId: string;
	topicTitle: string;
	courseId: string;
	courseTitle: string;
	archived: boolean;
	stage: string | null;
	activeErrors: number | null;
	dueAt: number | null;
	firstMasteredAt: number;
	attemptRowId: number;
}

export interface WeeklyMasteryAttemptRow {
	topicId: string;
	contentId: string;
	at: number;
	attemptRowId: number;
	correct: boolean | null;
	assistance: string | null;
}

type QuestionViewRow = { hint_at?: unknown; solution_at?: unknown };

function evidenceDigest(question: Pick<StoredQuestion, "topicId" | "prompt" | "options">): string {
	// 内容键同时绑定知识点 ID，保证相同题干出现在其它课程/知识点时绝不串用。
	return createHash("sha256")
		.update(JSON.stringify([question.topicId, questionEvidenceKey(question)]))
		.digest("hex");
}

/** 暂停状态单独存表；题目正文保持原样，只在读取投影时附加服务端时间戳。 */
function parseStoredQuestion(body: unknown, pausedAt: unknown): StoredQuestion {
	const question = JSON.parse(String(body)) as StoredQuestion;
	if (typeof pausedAt === "number" && Number.isFinite(pausedAt)) question.pausedAt = pausedAt;
	return question;
}

/** 只读取已发生且仍在 24h 窗口内的查看证据；solution 始终强于 hint，过期后不保留。 */
function activeQuestionView(row: QuestionViewRow | undefined, now: number, windowMs: number): QuestionViewEvidence | undefined {
	if (!row) return undefined;
	const since = now - windowMs;
	const active = (at: unknown): at is number =>
		typeof at === "number" && Number.isFinite(at) && at <= now && at > since;
	if (active(row.solution_at)) return { assistance: "solution", at: row.solution_at };
	if (active(row.hint_at)) return { assistance: "hint", at: row.hint_at };
	return undefined;
}

const EXAM_SCHEMA = `
CREATE TABLE IF NOT EXISTS exams(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), submitted_at INTEGER, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS exams_course ON exams(course_id);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_exam ON exams(course_id) WHERE submitted_at IS NULL;
`;

// SQLite 维护表达式索引，首页只读取判定依据，避免反序列化历次解析和学生长答案。
const SUMMARY_INDEX = `
CREATE INDEX IF NOT EXISTS summary_evidence ON attempts(topic_id, at, question_id,
  json_extract(body,'$.correct'), json_extract(body,'$.assistance'), json_extract(body,'$.kind'));
CREATE INDEX IF NOT EXISTS summary_questions ON questions(topic_id, id);
`;

const SCHEMA_VERSION = 7;

export class LearningSchemaError extends Error {
	constructor(readonly code: "upgrade_ledger" | "upgrade_app") {
		super(code === "upgrade_app" ? "学习档案来自较新的版本，请先升级豁然。" : "请先在课程页打开并升级学习档案。");
	}
}
const SCHEMA = `
CREATE TABLE IF NOT EXISTS courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), body TEXT NOT NULL, schedule TEXT);
CREATE INDEX IF NOT EXISTS topics_course ON topics(course_id);
CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id), body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS questions_topic ON questions(topic_id);
CREATE TABLE IF NOT EXISTS paused_questions(question_id TEXT PRIMARY KEY REFERENCES questions(id), paused_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES questions(id), body TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON sessions(question_id) WHERE closed=0;
CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY REFERENCES sessions(id), topic_id TEXT NOT NULL REFERENCES topics(id), question_id TEXT NOT NULL REFERENCES questions(id), at INTEGER NOT NULL, mastered INTEGER NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS topic_history ON attempts(topic_id, at);
CREATE INDEX IF NOT EXISTS recent_activity ON attempts(at);
CREATE INDEX IF NOT EXISTS verified_mastery ON attempts(topic_id, at) WHERE mastered=1;
${EXAM_SCHEMA}
${SUMMARY_INDEX}
CREATE TABLE IF NOT EXISTS planning_policy(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS question_views(question_id TEXT PRIMARY KEY REFERENCES questions(id), hint_at INTEGER, solution_at INTEGER);
CREATE INDEX IF NOT EXISTS recent_hint_views ON question_views(hint_at) WHERE hint_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS recent_solution_views ON question_views(solution_at) WHERE solution_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS question_evidence(
  question_id TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES topics(id), digest TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS topic_evidence ON question_evidence(topic_id, digest);
`;

export function learningFile() {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "huoran", "learning.sqlite");
}

/** 索引列用于限定读取范围和保证唯一性，详情直接序列化经过校验的领域对象。 */
export class LearningLedger {
	readonly #db: DatabaseSync;
	/** 仅标记会改变展示数据或学习进展的真实写入；开题、草稿和帮助记录不算。 */
	#changed = false;
	constructor(file = learningFile(), { readOnly = false }: { readOnly?: boolean } = {}) {
		if (!readOnly && file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
		this.#db = new DatabaseSync(file, { readOnly });
		try {
			this.#db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
			const version = this.#db.prepare("PRAGMA user_version").get()?.user_version;
			// 模型侧的只读查询既不能建空库，也不能代替用户首次打开课程时触发迁移。
			if (Number(version) > SCHEMA_VERSION) throw new LearningSchemaError("upgrade_app");
			if (readOnly && version !== SCHEMA_VERSION) throw new LearningSchemaError("upgrade_ledger");
			if (version !== SCHEMA_VERSION) this.#upgrade();
		} catch (error) {
			this.#db.close();
			throw error;
		}
	}
	#upgrade() {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			// 另一个窗口可能已经完成升级，先在写锁内重新核对版本。
			const version = Number(this.#db.prepare("PRAGMA user_version").get()?.user_version);
			if (version > SCHEMA_VERSION) throw new LearningSchemaError("upgrade_app");
			if (!Number.isInteger(version) || version < 0) throw new Error("无法识别学习档案版本。");
			if (version < SCHEMA_VERSION) {
				this.#db.exec(SCHEMA);
				const insert = this.#db.prepare("INSERT OR REPLACE INTO question_evidence(question_id,topic_id,digest) VALUES (?,?,?)");
				// 只有升级时需要扫描原题。损坏的单题不能挡住其它课程，也不能和别的题共用证据。
				for (const row of this.#db.prepare("SELECT id,topic_id,body FROM questions").iterate()) {
					let q: StoredQuestion;
					try { q = JSON.parse(String(row.body)); } catch { continue; }
					if (typeof q?.prompt !== "string" || !Array.isArray(q.options) || q.options.some(item => typeof item !== "string")) continue;
					const topicId = String(row.topic_id);
					insert.run(String(row.id), topicId, evidenceDigest({ topicId, prompt: q.prompt, options: q.options }));
				}
				const duplicates = this.#db.prepare(`SELECT DISTINCT topic_id FROM question_evidence e
					WHERE EXISTS (SELECT 1 FROM attempts a WHERE a.topic_id=e.topic_id)
					GROUP BY topic_id,digest HAVING count(*) > 1`).all();
				for (const { topic_id } of duplicates) replayTopic(this, String(topic_id));
				this.#db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
			}
			this.#db.exec("COMMIT");
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		} finally {
			this.#changed = false;
		}
	}
	close() { this.#db.close(); }
	transaction<T>(write: () => T, readOnly = false): T {
		this.#db.exec(readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
		let changed = false;
		try {
			const value = write();
			if (value instanceof Promise) throw new TypeError("禁止在事务中等待外部任务");
			this.#db.exec("COMMIT");
			changed = !readOnly && this.#changed;
			return value;
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		} finally {
			this.#changed = false;
			// 仅在 COMMIT 成功后通知一次；回滚、只读查询和幂等写入都不触发。
			if (changed) emit("learning-changed", {});
		}
	}
	#read<T>(sql: string, ...args: SQLInputValue[]): T[] {
		return this.#db.prepare(sql).all(...args).map(row => JSON.parse(String(row.body)) as T);
	}
	#storedBody(sql: string, ...args: SQLInputValue[]): string | undefined {
		const row = this.#db.prepare(sql).get(...args) as { body?: unknown } | undefined;
		return typeof row?.body === "string" ? row.body : undefined;
	}
	policy(): LearningPolicy {
		const [raw] = this.#read<unknown>("SELECT body FROM planning_policy WHERE id=1");
		return raw === undefined ? {} : parseLearningPolicy(raw);
	}
	savePolicy(policy: LearningPolicy) {
		const body = JSON.stringify(parseLearningPolicy(policy));
		// 未存过策略时有效值等同 {}，保存空策略不算展示变更。
		if ((this.#storedBody("SELECT body FROM planning_policy WHERE id=1") ?? "{}") !== body) this.#changed = true;
		this.#db.prepare("INSERT INTO planning_policy(id,body) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
			.run(body);
	}
	/** 全量暂停集合只从独立小表读取，供投影与重放过滤，不反序列化题目或作答。 */
	pausedQuestionIds(): Set<string> {
		return new Set(this.#db.prepare("SELECT question_id FROM paused_questions").all()
			.map(row => String(row.question_id)));
	}
	pausedQuestions(): Map<string, number> {
		return new Map(this.#db.prepare("SELECT question_id, paused_at FROM paused_questions").all()
			.map(row => [String(row.question_id), Number(row.paused_at)]));
	}
	/** 重复暂停保留首次时间且不触发通知；返回是否真正写入。 */
	pauseQuestion(questionId: string, at: number): boolean {
		const result = this.#db.prepare("INSERT INTO paused_questions(question_id, paused_at) VALUES (?,?) ON CONFLICT(question_id) DO NOTHING")
			.run(questionId, at);
		const changed = Number(result.changes) > 0;
		if (changed) this.#changed = true;
		return changed;
	}
	resumeQuestion(questionId: string): boolean {
		const result = this.#db.prepare("DELETE FROM paused_questions WHERE question_id=?").run(questionId);
		const changed = Number(result.changes) > 0;
		if (changed) this.#changed = true;
		return changed;
	}
	hasAttemptsForQuestion(topicId: string, questionId: string): boolean {
		return this.#db.prepare("SELECT 1 FROM attempts INDEXED BY topic_history WHERE topic_id=? AND question_id=? LIMIT 1")
			.get(topicId, questionId) !== undefined;
	}
	/** 记录提示、解答、原文和已交卷报告的查看时间，不创建作答、排期或触发学习变化通知。 */
	recordQuestionView(questionId: string, kind: "hint" | "solution", at: number) {
		const column = kind === "solution" ? "solution_at" : "hint_at";
		// 同一题分别保留两种强度的最近时间；写入 hint 永不覆盖已有的 solution_at。
		this.#db.prepare(`INSERT INTO question_views(question_id, ${column}) VALUES (?, ?)
			ON CONFLICT(question_id) DO UPDATE SET ${column} = CASE
				WHEN question_views.${column} IS NULL OR excluded.${column} > question_views.${column}
				THEN excluded.${column} ELSE question_views.${column} END`)
			.run(questionId, at);
	}
	/** 判题时按题目主键查询，避免批量加载整张查看表。 */
	recentQuestionView(questionId: string, now: number, windowMs: number): QuestionViewEvidence | undefined {
		const row = this.#db.prepare("SELECT hint_at, solution_at FROM question_views WHERE question_id=?")
			.get(questionId) as QuestionViewRow | undefined;
		return activeQuestionView(row, now, windowMs);
	}
	/** 同一知识点内多张等价卡片共用查看证据：合并窗口内最强记录，solution 始终强于 hint。 */
	recentEquivalentQuestionView(questionIds: readonly string[], now: number, windowMs: number): QuestionViewEvidence | undefined {
		if (questionIds.length === 0) return undefined;
		const rows = this.#db.prepare(`SELECT hint_at, solution_at FROM question_views
			WHERE question_id IN (SELECT value FROM json_each(?))
				AND ((hint_at > ? AND hint_at <= ?) OR (solution_at > ? AND solution_at <= ?))`)
			.all(JSON.stringify(questionIds), now - windowMs, now, now - windowMs, now) as QuestionViewRow[];
		let best: QuestionViewEvidence | undefined;
		for (const row of rows) {
			const view = activeQuestionView(row, now, windowMs);
			if (!view) continue;
			if (!best || (view.assistance === "solution" && best.assistance !== "solution")
				|| (view.assistance === best.assistance && view.at > best.at)) best = view;
		}
		return best;
	}
	/** 错题本换题时避开看过提示或答案、已锁定但尚未交卷的题。无帮助的草稿可以接着做。 */
	practiceReservations(): Set<string> {
		const rows = this.#db.prepare(`SELECT question_id FROM question_views
			UNION ALL SELECT question_id FROM sessions INDEXED BY one_pending WHERE closed=0
				AND coalesce(json_extract(body,'$.viewed'), json_extract(body,'$.assistance') IN ('hint','solution'))
			UNION ALL SELECT json_extract(a.value, '$.questionId') AS question_id
			FROM exams e, json_each(e.body,'$.answers') a WHERE e.submitted_at IS NULL`).all();
		return new Set(rows.map(row => String(row.question_id)));
	}
	/** 只读排课投影：过滤未来与过期记录，每题仅返回窗口内最强的一条查看证据。 */
	recentQuestionViews(now: number, windowMs: number): Map<string, QuestionViewEvidence> {
		const rows = this.#db.prepare(`SELECT question_id, hint_at, solution_at FROM question_views
			WHERE (hint_at > ? AND hint_at <= ?) OR (solution_at > ? AND solution_at <= ?)`)
			.all(now - windowMs, now, now - windowMs, now) as Array<{ question_id: unknown } & QuestionViewRow>;
		const views = new Map<string, QuestionViewEvidence>();
		for (const row of rows) {
			const view = activeQuestionView(row, now, windowMs);
			if (view) views.set(String(row.question_id), view);
		}
		return views;
	}
	/** 暂停会撤回成绩贡献，但刚交过的同题仍属重做。只把时间用于选题，绝不把停用题带回作答历史。 */
	planningExposures(now: number, windowMs: number) {
		const views = new Map<string, QuestionViewEvidence | { at: number; assistance: "repeat" }>(this.recentQuestionViews(now, windowMs));
		const rows = this.#db.prepare(`SELECT a.question_id, max(a.at) AS at
			FROM attempts a INDEXED BY recent_activity JOIN paused_questions p ON p.question_id=a.question_id
			WHERE a.at > ? AND a.at <= ? GROUP BY a.question_id`).all(now - windowMs, now);
		for (const row of rows) {
			const id = String(row.question_id);
			if (!views.has(id)) views.set(id, { at: Number(row.at), assistance: "repeat" });
		}
		// 锁定后、交卷揭晓后各有一次重做窗口。只投影已作答的题号和时间，不读取答案或推断得分。
		const examRows = this.#db.prepare(`WITH exposed AS (
			SELECT json_extract(a.value,'$.questionId') AS question_id,
				coalesce(e.submitted_at, json_extract(a.value,'$.lockedAt')) AS at
			FROM exams e, json_each(e.body,'$.answers') a
			WHERE e.submitted_at IS NULL OR (e.submitted_at > ? AND e.submitted_at <= ?)
		) SELECT question_id, max(at) AS at FROM exposed WHERE at > ? AND at <= ? GROUP BY question_id`)
			.all(now - windowMs, now, now - windowMs, now);
		for (const row of examRows) {
			const id = String(row.question_id);
			if (!views.has(id)) views.set(id, { at: Number(row.at), assistance: "repeat" });
		}
		return views;
	}
	courses() { return this.#read<LearningCourse>("SELECT body FROM courses ORDER BY rowid DESC"); }
	course(id: string) { return this.#read<LearningCourse>("SELECT body FROM courses WHERE id=?", id)[0]; }
	saveCourse(course: LearningCourse) {
		const body = JSON.stringify(course);
		if (this.#storedBody("SELECT body FROM courses WHERE id=?", course.id) !== body) this.#changed = true;
		this.#db.prepare("INSERT INTO courses(id,body) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body").run(course.id, body);
	}
	exam(id: string) { return this.#read<StoredExam>("SELECT body FROM exams WHERE id=?", id)[0]; }
	activeExam(courseId: string) {
		return this.#read<StoredExam>("SELECT body FROM exams WHERE course_id=? AND submitted_at IS NULL ORDER BY rowid DESC LIMIT 1", courseId)[0];
	}
	/**
	 * 限定窗口内最近一次已交卷且确实作答（报告会揭示答案）的提交时间。
	 * 直接在 SQL 内检查已存 answers，不反序列化整卷；提交晚于 now 的记录不参与过去时点判断。
	 */
	latestExamRevealAt(courseId: string, questionId: string | readonly string[], now: number, windowMs: number): number | undefined {
		const questionIds = typeof questionId === "string" ? [questionId] : questionId;
		if (questionIds.length === 0) return undefined;
		const row = this.#db.prepare(`SELECT max(e.submitted_at) AS at FROM exams e
			WHERE e.course_id=? AND e.submitted_at IS NOT NULL AND e.submitted_at <= ? AND e.submitted_at > ?
				AND EXISTS (SELECT 1 FROM json_each(e.body,'$.answers') a
					WHERE json_extract(a.value,'$.questionId') IN (SELECT value FROM json_each(?)))`)
			.get(courseId, now, now - windowMs, JSON.stringify(questionIds)) as { at?: number | null } | undefined;
		return typeof row?.at === "number" ? row.at : undefined;
	}
	/** 仅检查当前未交卷试卷在窗口内是否锁定了等价题，不反序列化整卷作答与思路。 */
	hasRecentLockedExamAnswer(courseId: string, questionIds: readonly string[], now: number, windowMs: number): boolean {
		if (questionIds.length === 0) return false;
		const row = this.#db.prepare(`WITH active AS (
				SELECT body FROM exams WHERE course_id=? AND submitted_at IS NULL ORDER BY rowid DESC LIMIT 1
			)
			SELECT 1 FROM active
			WHERE EXISTS (SELECT 1 FROM json_each(active.body,'$.answers') a
				WHERE json_extract(a.value,'$.questionId') IN (SELECT value FROM json_each(?))
					AND json_type(a.value,'$.lockedAt') IN ('integer','real')
					AND json_extract(a.value,'$.lockedAt') <= ? AND json_extract(a.value,'$.lockedAt') > ?)
			LIMIT 1`).get(courseId, JSON.stringify(questionIds), now, now - windowMs);
		return row !== undefined;
	}
	/** 只读已交卷摘要；在 SQL 内聚合计数，不把题干、作答、思路或尝试明细读入或返回。 */
	submittedExamSummaries(courseId: string, offset: number, limit: number): SubmittedExamSummary[] {
		return this.#db.prepare(`SELECT id, course_id,
				json_extract(body,'$.startedAt') AS started_at, submitted_at,
				COALESCE(json_array_length(body,'$.questionIds'),0) AS total,
				COALESCE(json_array_length(body,'$.answers'),0) AS answered,
				COALESCE((SELECT sum(json_extract(a.value,'$.correct') = 1)
					FROM json_each(body,'$.attempts') a),0) AS correct
			FROM exams WHERE course_id=? AND submitted_at IS NOT NULL
			ORDER BY submitted_at DESC, rowid DESC LIMIT ? OFFSET ?`)
			.all(courseId, limit, offset).map(row => ({
				id: String(row.id), courseId: String(row.course_id), startedAt: Number(row.started_at),
				submittedAt: Number(row.submitted_at), total: Number(row.total),
				answered: Number(row.answered), correct: Number(row.correct),
			}));
	}
	saveExam(exam: StoredExam) {
		const body = JSON.stringify(exam);
		// 开题与保存考试草稿不通知；只有交卷写入才影响学习进展展示。
		if (exam.submittedAt !== undefined && this.#storedBody("SELECT body FROM exams WHERE id=?", exam.id) !== body) this.#changed = true;
		this.#db.prepare("INSERT INTO exams(id,course_id,submitted_at,body) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET course_id=excluded.course_id, submitted_at=excluded.submitted_at, body=excluded.body")
			.run(exam.id, exam.courseId, exam.submittedAt ?? null, body);
	}
	topics(courseId?: string) {
		return courseId === undefined ? this.#read<LearningTopic>("SELECT body FROM topics ORDER BY rowid")
			: this.#read<LearningTopic>("SELECT body FROM topics WHERE course_id=? ORDER BY rowid", courseId);
	}
	topic(id: string) { return this.#read<LearningTopic>("SELECT body FROM topics WHERE id=?", id)[0]; }
	saveTopic(topic: LearningTopic) {
		const body = JSON.stringify(topic);
		if (this.#storedBody("SELECT body FROM topics WHERE id=?", topic.id) !== body) this.#changed = true;
		this.#db.prepare("INSERT INTO topics(id,course_id,body) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
			.run(topic.id, topic.courseId, body);
	}
	schedule(id: string) { return this.#read<Schedule>("SELECT schedule AS body FROM topics WHERE id=? AND schedule IS NOT NULL", id)[0]; }
	saveSchedule(id: string, schedule: Schedule) {
		this.#db.prepare("UPDATE topics SET schedule=? WHERE id=?").run(JSON.stringify(schedule), id);
	}
	clearSchedule(id: string) {
		this.#db.prepare("UPDATE topics SET schedule=NULL WHERE id=?").run(id);
	}
	questions(courseId?: string) {
		const rows = courseId === undefined
			? this.#db.prepare(`SELECT q.body AS body, p.paused_at AS paused_at FROM questions q
				LEFT JOIN paused_questions p ON p.question_id=q.id ORDER BY q.rowid`).all()
			: this.#db.prepare(`SELECT q.body AS body, p.paused_at AS paused_at FROM questions q
				JOIN topics t ON q.topic_id=t.id LEFT JOIN paused_questions p ON p.question_id=q.id
				WHERE t.course_id=? ORDER BY q.rowid`).all(courseId);
		return rows.map(row => parseStoredQuestion((row as { body: unknown }).body, (row as { paused_at?: unknown }).paused_at));
	}
	/** 只读取指定知识点的题目正文，保持全局 rowid 顺序；用于复习投影避免读取未选课程。 */
	questionsForTopics(topicIds: readonly string[]): StoredQuestion[] {
		if (topicIds.length === 0) return [];
		const rows: Array<{ rowid: number; body: unknown; paused_at?: unknown }> = [];
		for (let offset = 0; offset < topicIds.length; offset += 500) {
			const ids = topicIds.slice(offset, offset + 500);
			const placeholders = ids.map(() => "?").join(",");
			rows.push(...this.#db.prepare(`SELECT q.rowid AS rowid, q.body AS body, p.paused_at AS paused_at
				FROM questions q LEFT JOIN paused_questions p ON p.question_id=q.id
				WHERE q.topic_id IN (${placeholders}) ORDER BY q.rowid`)
				.all(...ids) as Array<{ rowid: number; body: unknown; paused_at?: unknown }>);
		}
		return rows.sort((a, b) => Number(a.rowid) - Number(b.rowid))
			.map(row => parseStoredQuestion(row.body, row.paused_at));
	}
	question(id: string) {
		const row = this.#db.prepare(`SELECT q.body AS body, p.paused_at AS paused_at FROM questions q
			LEFT JOIN paused_questions p ON p.question_id=q.id WHERE q.id=?`).get(id) as { body: unknown; paused_at?: unknown } | undefined;
		return row ? parseStoredQuestion(row.body, row.paused_at) : undefined;
	}
	addQuestion(question: StoredQuestion) {
		const digest = evidenceDigest(question);
		this.#db.prepare("INSERT INTO questions(id,topic_id,body) VALUES (?,?,?)").run(question.id, question.topicId, JSON.stringify(question));
		this.#db.prepare("INSERT INTO question_evidence(question_id,topic_id,digest) VALUES (?,?,?)").run(question.id, question.topicId, digest);
		this.#changed = true;
	}
	/** 通过 (topic_id,digest) 索引查同知识点等价题号；当前题缺少摘要时只回退本题号。 */
	equivalentQuestionIds(topicId: string, questionId: string): string[] {
		const row = this.#db.prepare("SELECT digest FROM question_evidence WHERE question_id=? AND topic_id=?")
			.get(questionId, topicId) as { digest?: unknown } | undefined;
		if (typeof row?.digest !== "string" || row.digest.length === 0) return [questionId];
		const ids = this.#db.prepare("SELECT question_id FROM question_evidence WHERE topic_id=? AND digest=?")
			.all(topicId, row.digest).map(item => String(item.question_id));
		return ids.includes(questionId) ? ids : [...ids, questionId];
	}
	topicEvidenceKeys(topicId: string): Map<string, string> {
		return new Map(this.#db.prepare("SELECT question_id,digest FROM question_evidence WHERE topic_id=?").all(topicId)
			.map(row => [String(row.question_id), String(row.digest)]));
	}
	/** 只读取定长摘要，不打开题干、选项、解答或学生的思路。 */
	questionEvidenceKeys(courseId?: string): Map<string, string> {
		const scope = courseId === undefined ? "" : "WHERE topic_id IN (SELECT id FROM topics WHERE course_id=?)";
		return new Map(this.#db.prepare(`SELECT question_id,digest FROM question_evidence ${scope}`)
			.all(...(courseId === undefined ? [] : [courseId])).map(row => [String(row.question_id), String(row.digest)]));
	}
	openSession(questionId: string) {
		return this.#read<StoredSession>("SELECT body FROM sessions WHERE question_id=? AND closed=0", questionId)[0];
	}
	/** 按题判分时只读等价题；排课时扫描未交会话的部分索引，避免为每道候选题单独查库。 */
	openSessionHelp(questionIds?: readonly string[]): (OpenSessionHelp & { questionId: string })[] {
		if (questionIds?.length === 0) return [];
		const rows = this.#db.prepare(`SELECT question_id,
				json_extract(body,'$.started') AS started,
				json_extract(body,'$.assistance') AS assistance,
				CASE json_type(body,'$.viewed') WHEN 'false' THEN 0 WHEN 'true' THEN 1 END AS viewed,
				json_extract(body,'$.viewedKind') AS viewed_kind,
				json_extract(body,'$.viewedAt') AS viewed_at
			FROM sessions INDEXED BY one_pending
			WHERE closed=0 ${questionIds ? "AND question_id IN (SELECT value FROM json_each(?))" : ""}`)
			.all(...(questionIds ? [JSON.stringify(questionIds)] : [])) as Array<Record<string, unknown>>;
		return rows.map(row => {
			const help: OpenSessionHelp = {
				started: Number(row.started),
				assistance: row.assistance === "hint" || row.assistance === "solution" || row.assistance === "repeat"
					? row.assistance : "none",
			};
			if (row.viewed === 0) help.viewed = false;
			else if (row.viewed === 1) help.viewed = true;
			if (row.viewed_kind === "hint" || row.viewed_kind === "solution") help.viewedKind = row.viewed_kind;
			if (typeof row.viewed_at === "number" && Number.isFinite(row.viewed_at)) help.viewedAt = row.viewed_at;
			return { questionId: String(row.question_id), ...help };
		});
	}
	session(id: string) { return this.#read<StoredSession>("SELECT body FROM sessions WHERE id=? AND closed=0", id)[0]; }
	expire(id: string) { this.#db.prepare("DELETE FROM sessions WHERE id=? AND closed=0").run(id); }
	saveSession(session: StoredSession) {
		this.#db.prepare("INSERT INTO sessions(id,question_id,body) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
			.run(session.id, session.questionId, JSON.stringify(session));
	}
	saveClosedSession(session: StoredSession) {
		this.#db.prepare("INSERT INTO sessions(id,question_id,body,closed) VALUES (?,?,?,1)")
			.run(session.id, session.questionId, JSON.stringify(session));
	}
	attempt(id: string) { return this.#read<GradedAttempt>("SELECT body FROM attempts WHERE id=?", id)[0]; }
	updateAttempt(attempt: GradedAttempt) {
		this.#db.prepare("UPDATE attempts SET body=? WHERE id=?").run(JSON.stringify(attempt), attempt.id);
		this.#changed = true;
	}
	attemptBatches(topicId: string) {
		return new Map(this.#db.prepare(`SELECT a.id AS id, json_extract(s.body,'$.batch') AS batch
			FROM attempts a JOIN sessions s ON s.id=a.id
			WHERE a.topic_id=? AND json_extract(s.body,'$.batch') IS NOT NULL`)
			.all(topicId).map(row => [String(row.id), String(row.batch)]));
	}
	attempts(topicId?: string) {
		return topicId === undefined ? this.#read<GradedAttempt>("SELECT body FROM attempts ORDER BY at, rowid")
			: this.#read<GradedAttempt>("SELECT body FROM attempts WHERE topic_id=? ORDER BY at, rowid", topicId);
	}
	/** 只经覆盖索引读取 24h 窗口内相关题的帮助强度，不读取思路、选项、解析或完整作答。 */
	recentTopicAttemptEvidence(topicId: string, questionIds: readonly string[], now: number, windowMs: number): RecentAttemptEvidence[] {
		if (questionIds.length === 0) return [];
		const rows = this.#db.prepare(`SELECT question_id, at, json_extract(body,'$.assistance') AS assistance
			FROM attempts INDEXED BY summary_evidence
			WHERE topic_id=? AND at > ? AND at <= ?
				AND question_id IN (SELECT value FROM json_each(?))
			ORDER BY at, rowid`)
			.all(topicId, now - windowMs, now, JSON.stringify(questionIds)) as Array<Record<string, unknown>>;
		return rows.map(row => {
			const evidence: RecentAttemptEvidence = { questionId: String(row.question_id), at: Number(row.at) };
			if (typeof row.assistance === "string") evidence.assistance = row.assistance as GradedAttempt["assistance"];
			return evidence;
		});
	}
	/** 只检查有暂停记录的知识点，区分「全部暂停」与原本就没有题目的课程大纲。 */
	fullyPausedTopicIds(courseId?: string): Set<string> {
		const scope = courseId === undefined ? "" : "WHERE q.topic_id IN (SELECT id FROM topics WHERE course_id=?)";
		const rows = this.#db.prepare(`SELECT q.topic_id FROM paused_questions p JOIN questions q ON q.id=p.question_id
			${scope} GROUP BY q.topic_id
			HAVING count(*) = (SELECT count(*) FROM questions all_q WHERE all_q.topic_id=q.topic_id)`)
			.all(...(courseId === undefined ? [] : [courseId]));
		return new Set(rows.map(row => String(row.topic_id)));
	}
	questionIndex(courseId?: string): PlanningQuestion[] {
		const scope = courseId === undefined ? "" : "topic_id IN (SELECT id FROM topics WHERE course_id=?) AND ";
		return this.#db.prepare(`SELECT id, topic_id FROM questions INDEXED BY summary_questions
			WHERE ${scope}id NOT IN (SELECT question_id FROM paused_questions) ORDER BY rowid`)
			.all(...(courseId === undefined ? [] : [courseId])).map(row => ({ id: String(row.id), topicId: String(row.topic_id) }));
	}
	attemptIndex(courseId?: string): PlanningAttempt[] {
		const scope = courseId === undefined ? "" : "topic_id IN (SELECT id FROM topics WHERE course_id=?) AND ";
		return this.#db.prepare(`SELECT topic_id, question_id, at, json_extract(body,'$.correct') AS correct,
			json_extract(body,'$.assistance') AS assistance, json_extract(body,'$.kind') AS kind
			FROM attempts INDEXED BY summary_evidence
			WHERE ${scope}question_id NOT IN (SELECT question_id FROM paused_questions) ORDER BY at, rowid`)
			.all(...(courseId === undefined ? [] : [courseId])).map(row => ({
				topicId: String(row.topic_id), questionId: String(row.question_id), at: Number(row.at), correct: row.correct === 1,
				assistance: row.assistance as PlanningAttempt["assistance"], kind: row.kind as PlanningAttempt["kind"],
			}));
	}
	courseAttempts(courseId?: string) {
		return courseId === undefined ? this.attempts() : this.#read<GradedAttempt>(
			"SELECT body FROM attempts WHERE topic_id IN (SELECT id FROM topics WHERE course_id=?) ORDER BY at, rowid", courseId);
	}
	/** 暂停只改变练习资格，已经发生的作答仍是当天的真实学习活动。 */
	activitySince(since: number) {
		return this.#db.prepare("SELECT at FROM attempts WHERE at>=? ORDER BY at")
			.all(since).map(row => Number(row.at));
	}
	submit(attempt: GradedAttempt, newlyMastered: boolean) {
		this.#db.prepare("UPDATE sessions SET closed=1 WHERE id=?").run(attempt.id);
		this.#db.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
			.run(attempt.id, attempt.topicId, attempt.questionId, attempt.at, Number(newlyMastered), JSON.stringify(attempt));
		this.#changed = true;
	}
	/** 只更新与最终时序结论不一致的掌握标记，避免无谓改写历史作答。 */
	syncMastered(topicId: string, masteredIds: ReadonlySet<string>) {
		const current = new Set(this.#db.prepare("SELECT id FROM attempts WHERE topic_id=? AND mastered=1").all(topicId)
			.map(row => String(row.id)));
		const update = this.#db.prepare("UPDATE attempts SET mastered=? WHERE id=?");
		let changed = false;
		for (const id of current) if (!masteredIds.has(id)) { update.run(0, id); changed = true; }
		for (const id of masteredIds) if (!current.has(id)) { update.run(1, id); changed = true; }
		if (changed) this.#changed = true;
	}
	/**
	 * 按每题最近一次答错后的首次有效稳定掌握作答回算解决时间。
	 * 只用 attempts.mastered=1 的既有回算结论和 at,rowid 稳定顺序；暂停题不作为有效证据，
	 * 也不因别题通过被解决；单次 SQL 聚合，不反序列化作答正文。
	 */
	resolvedErrorTimes(courseId?: string): Map<string, number> {
		const scope = courseId === undefined ? "" : "AND a.topic_id IN (SELECT id FROM topics WHERE course_id=?)";
		const args = courseId === undefined ? [] : [courseId, courseId];
		const rows = this.#db.prepare(`WITH wrong AS (
				SELECT a.question_id, a.topic_id, a.at, a.rowid AS attempt_rowid,
					ROW_NUMBER() OVER (PARTITION BY a.question_id ORDER BY a.at DESC, a.rowid DESC) AS position
				FROM attempts a
				WHERE (json_extract(a.body,'$.correct') IS NULL OR json_extract(a.body,'$.correct') <> 1)
					AND a.question_id NOT IN (SELECT question_id FROM paused_questions)
					${scope}
			), mastery AS (
				SELECT a.topic_id, a.at, a.rowid AS attempt_rowid
				FROM attempts a
				WHERE a.mastered=1
					AND a.question_id NOT IN (SELECT question_id FROM paused_questions)
					${scope}
			)
			SELECT w.question_id, min(m.at) AS resolved_at
			FROM wrong w
			JOIN mastery m ON m.topic_id=w.topic_id
				AND (m.at > w.at OR (m.at = w.at AND m.attempt_rowid > w.attempt_rowid))
			WHERE w.position=1
			GROUP BY w.question_id`).all(...args) as Array<{ question_id?: unknown; resolved_at?: unknown }>;
		return new Map(rows.flatMap(row => {
			const at = Number(row.resolved_at);
			return typeof row.question_id === "string" && Number.isFinite(at) ? [[row.question_id, at] as const] : [];
		}));
	}
	firstMasteries() {
		return this.#db.prepare(`SELECT topic_id, min(at) AS first_at FROM attempts WHERE mastered=1
			AND question_id NOT IN (SELECT question_id FROM paused_questions) GROUP BY topic_id`).all()
			.map(row => ({ topicId: String(row.topic_id), at: Number(row.first_at) }));
	}
	/** 只读取课程归档状态，供周掌握明细校验在学范围，不反序列化完整课程。 */
	weeklyMasteryCourse(courseId: string): { archived: boolean } | undefined {
		const row = this.#db.prepare(`SELECT CASE WHEN json_valid(body) THEN json_extract(body,'$.archivedAt') END AS archived_at
			FROM courses WHERE id=?`).get(courseId) as { archived_at?: unknown } | undefined;
		if (!row) return undefined;
		return { archived: row.archived_at !== null && row.archived_at !== undefined };
	}
	/**
	 * 与 firstMasteries 同口径取每个知识点的首次掌握作答；同毫秒按 rowid 取第一次。
	 * 只投影标题、阶段、错题数、到期等展示列，避免加载完整课程/知识点或题目正文。
	 */
	weeklyMasteryCandidates(courseId?: string): WeeklyMasteryCandidateRow[] {
		const scope = courseId === undefined ? "" : "AND t.course_id = ?";
		return this.#db.prepare(`WITH first_mastery AS (
				SELECT a.topic_id AS topic_id, a.at AS first_at, a.rowid AS attempt_rowid,
					ROW_NUMBER() OVER (PARTITION BY a.topic_id ORDER BY a.at, a.rowid) AS position
				FROM attempts a
				WHERE a.mastered=1 AND a.question_id NOT IN (SELECT question_id FROM paused_questions)
			)
			SELECT f.topic_id, f.first_at, f.attempt_rowid, t.course_id,
				CASE WHEN json_valid(t.body) THEN json_extract(t.body,'$.title') END AS topic_title,
				CASE WHEN json_valid(t.body) THEN json_extract(t.body,'$.stage') END AS stage,
				CASE WHEN json_valid(t.body) THEN json_extract(t.body,'$.activeErrors') END AS active_errors,
				CASE WHEN json_valid(t.body) THEN json_extract(t.body,'$.dueAt') END AS due_at,
				CASE WHEN json_valid(c.body) THEN json_extract(c.body,'$.title') END AS course_title,
				CASE WHEN json_valid(c.body) THEN json_extract(c.body,'$.archivedAt') END AS archived_at
			FROM first_mastery f
			JOIN topics t ON t.id=f.topic_id
			JOIN courses c ON c.id=t.course_id
			WHERE f.position=1 ${scope}
			ORDER BY f.first_at DESC, f.attempt_rowid DESC`)
			.all(...(courseId === undefined ? [] : [courseId])).map(row => ({
				topicId: String(row.topic_id),
				topicTitle: typeof row.topic_title === "string" ? row.topic_title : "",
				courseId: String(row.course_id),
				courseTitle: typeof row.course_title === "string" ? row.course_title : "",
				archived: row.archived_at !== null && row.archived_at !== undefined,
				stage: typeof row.stage === "string" ? row.stage : null,
				activeErrors: typeof row.active_errors === "number" && Number.isFinite(row.active_errors) ? row.active_errors : null,
				dueAt: typeof row.due_at === "number" && Number.isFinite(row.due_at) ? row.due_at : null,
				firstMasteredAt: Number(row.first_at),
				attemptRowId: Number(row.attempt_rowid),
			}));
	}
	/**
	 * 单次查询分页知识点的作答投影截止首次掌握时刻，只取判定证据所需的 JSON 字段，
	 * 排除当前暂停题；由调用方按同知识点时序重算独立与变式日期，不读取题干或完整作答。
	 */
	weeklyMasteryEvidence(topicIds: readonly string[], throughAt: number): WeeklyMasteryAttemptRow[] {
		if (topicIds.length === 0) return [];
		const rows: Array<Record<string, unknown>> = [];
		for (let offset = 0; offset < topicIds.length; offset += 500) {
			const ids = topicIds.slice(offset, offset + 500);
			const placeholders = ids.map(() => "?").join(",");
			rows.push(...this.#db.prepare(`SELECT a.rowid AS attempt_rowid, a.topic_id, e.digest AS content_id, a.at,
					json_extract(a.body,'$.correct') AS correct, json_extract(a.body,'$.assistance') AS assistance
				FROM attempts a INDEXED BY summary_evidence
				LEFT JOIN question_evidence e ON e.question_id=a.question_id AND e.topic_id=a.topic_id
				WHERE a.topic_id IN (${placeholders}) AND a.at <= ?
					AND a.question_id NOT IN (SELECT question_id FROM paused_questions)
				ORDER BY a.topic_id, a.at, a.rowid`).all(...ids, throughAt) as Array<Record<string, unknown>>);
		}
		return rows.map(row => ({
			topicId: String(row.topic_id),
			contentId: typeof row.content_id === "string" ? row.content_id : "",
			at: Number(row.at),
			attemptRowId: Number(row.attempt_rowid),
			correct: row.correct === 1 || row.correct === true ? true
				: row.correct === 0 || row.correct === false ? false : null,
			assistance: typeof row.assistance === "string" ? row.assistance : null,
		}));
	}
}
