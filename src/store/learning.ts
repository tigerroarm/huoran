import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { PATHS } from "../../config.ts";
import type { GradedAttempt, LearningCourse, LearningExam, LearningTopic, PracticeQuestion } from "../core/learning.ts";
import type { PackQuestion } from "../core/course-pack.ts";

export type StoredQuestion = PracticeQuestion & PackQuestion;
export type StoredSession = { id: string; questionId: string; assistance: GradedAttempt["assistance"]; started: number };
/** 锁定时的证据只在服务端保存，公开试卷不暴露辅助情况。 */
export type StoredExam = Omit<LearningExam, "answers"> & {
	answers: (LearningExam["answers"][number] & { lockedAt?: number; assistance?: GradedAttempt["assistance"] })[];
};
export type Schedule = ReturnType<typeof import("../../plugins/flashcards/src/scheduler.cjs").createSchedule>;

const EXAM_SCHEMA = `
CREATE TABLE IF NOT EXISTS exams(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), submitted_at INTEGER, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS exams_course ON exams(course_id);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_exam ON exams(course_id) WHERE submitted_at IS NULL;
`;

const SCHEMA = `
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS courses(id TEXT PRIMARY KEY, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS topics(id TEXT PRIMARY KEY, course_id TEXT NOT NULL REFERENCES courses(id), body TEXT NOT NULL, schedule TEXT);
CREATE INDEX IF NOT EXISTS topics_course ON topics(course_id);
CREATE TABLE IF NOT EXISTS questions(id TEXT PRIMARY KEY, topic_id TEXT NOT NULL REFERENCES topics(id), body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS questions_topic ON questions(topic_id);
CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES questions(id), body TEXT NOT NULL, closed INTEGER NOT NULL DEFAULT 0);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON sessions(question_id) WHERE closed=0;
CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY REFERENCES sessions(id), topic_id TEXT NOT NULL REFERENCES topics(id), question_id TEXT NOT NULL REFERENCES questions(id), at INTEGER NOT NULL, mastered INTEGER NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS topic_history ON attempts(topic_id, at);
CREATE INDEX IF NOT EXISTS recent_activity ON attempts(at);
CREATE INDEX IF NOT EXISTS verified_mastery ON attempts(topic_id, at) WHERE mastered=1;
${EXAM_SCHEMA}
PRAGMA user_version=2;
COMMIT;
`;

const MIGRATE_V1_V2 = `
BEGIN IMMEDIATE;
${EXAM_SCHEMA}
PRAGMA user_version=2;
COMMIT;
`;

export function learningFile() {
	return path.join(/* turbopackIgnore: true */ PATHS.data, "huoran", "learning.sqlite");
}

/** 索引列用于限定读取范围和保证唯一性，详情直接序列化经过校验的领域对象。 */
export class LearningLedger {
	readonly #db: DatabaseSync;
	constructor(file = learningFile()) {
		if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
		this.#db = new DatabaseSync(file);
		try {
			this.#db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
			const version = this.#db.prepare("PRAGMA user_version").get()?.user_version;
			if (version === 0) this.#db.exec(SCHEMA);
			else if (version === 1) this.#db.exec(MIGRATE_V1_V2);
			else if (version !== 2) throw new Error("学习档案来自较新的版本，请先升级豁然。");
		} catch (error) {
			this.#db.close();
			throw error;
		}
	}
	close() { this.#db.close(); }
	transaction<T>(write: () => T, readOnly = false): T {
		this.#db.exec(readOnly ? "BEGIN" : "BEGIN IMMEDIATE");
		try {
			const value = write();
			if (value instanceof Promise) throw new TypeError("禁止在事务中等待外部任务");
			this.#db.exec("COMMIT");
			return value;
		} catch (error) {
			this.#db.exec("ROLLBACK");
			throw error;
		}
	}
	#read<T>(sql: string, ...args: SQLInputValue[]): T[] {
		return this.#db.prepare(sql).all(...args).map(row => JSON.parse(String(row.body)) as T);
	}
	courses() { return this.#read<LearningCourse>("SELECT body FROM courses ORDER BY rowid DESC"); }
	course(id: string) { return this.#read<LearningCourse>("SELECT body FROM courses WHERE id=?", id)[0]; }
	saveCourse(course: LearningCourse) {
		this.#db.prepare("INSERT INTO courses(id,body) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body").run(course.id, JSON.stringify(course));
	}
	exam(id: string) { return this.#read<StoredExam>("SELECT body FROM exams WHERE id=?", id)[0]; }
	activeExam(courseId: string) {
		return this.#read<StoredExam>("SELECT body FROM exams WHERE course_id=? AND submitted_at IS NULL ORDER BY rowid DESC LIMIT 1", courseId)[0];
	}
	saveExam(exam: StoredExam) {
		this.#db.prepare("INSERT INTO exams(id,course_id,submitted_at,body) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET course_id=excluded.course_id, submitted_at=excluded.submitted_at, body=excluded.body")
			.run(exam.id, exam.courseId, exam.submittedAt ?? null, JSON.stringify(exam));
	}
	topics(courseId?: string) {
		return courseId === undefined ? this.#read<LearningTopic>("SELECT body FROM topics ORDER BY rowid")
			: this.#read<LearningTopic>("SELECT body FROM topics WHERE course_id=? ORDER BY rowid", courseId);
	}
	topic(id: string) { return this.#read<LearningTopic>("SELECT body FROM topics WHERE id=?", id)[0]; }
	saveTopic(topic: LearningTopic) {
		this.#db.prepare("INSERT INTO topics(id,course_id,body) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
			.run(topic.id, topic.courseId, JSON.stringify(topic));
	}
	schedule(id: string) { return this.#read<Schedule>("SELECT schedule AS body FROM topics WHERE id=? AND schedule IS NOT NULL", id)[0]; }
	saveSchedule(id: string, schedule: Schedule) {
		this.#db.prepare("UPDATE topics SET schedule=? WHERE id=?").run(JSON.stringify(schedule), id);
	}
	questions(courseId?: string) {
		return courseId === undefined ? this.#read<StoredQuestion>("SELECT body FROM questions ORDER BY rowid")
			: this.#read<StoredQuestion>("SELECT q.body FROM questions q JOIN topics t ON q.topic_id=t.id WHERE t.course_id=? ORDER BY q.rowid", courseId);
	}
	question(id: string) { return this.#read<StoredQuestion>("SELECT body FROM questions WHERE id=?", id)[0]; }
	addQuestion(question: StoredQuestion) {
		this.#db.prepare("INSERT INTO questions(id,topic_id,body) VALUES (?,?,?)").run(question.id, question.topicId, JSON.stringify(question));
	}
	openSession(questionId: string) {
		return this.#read<StoredSession>("SELECT body FROM sessions WHERE question_id=? AND closed=0", questionId)[0];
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
	attempts(topicId?: string) {
		return topicId === undefined ? this.#read<GradedAttempt>("SELECT body FROM attempts ORDER BY at, rowid")
			: this.#read<GradedAttempt>("SELECT body FROM attempts WHERE topic_id=? ORDER BY at, rowid", topicId);
	}
	activitySince(since: number) {
		return this.#db.prepare("SELECT at FROM attempts WHERE at>=? ORDER BY at").all(since).map(row => Number(row.at));
	}
	submit(attempt: GradedAttempt, newlyMastered: boolean) {
		this.#db.prepare("UPDATE sessions SET closed=1 WHERE id=?").run(attempt.id);
		this.#db.prepare("INSERT INTO attempts(id,topic_id,question_id,at,mastered,body) VALUES (?,?,?,?,?,?)")
			.run(attempt.id, attempt.topicId, attempt.questionId, attempt.at, Number(newlyMastered), JSON.stringify(attempt));
	}
	firstMasteries() {
		return this.#db.prepare("SELECT topic_id, min(at) AS first_at FROM attempts WHERE mastered=1 GROUP BY topic_id").all()
			.map(row => ({ topicId: String(row.topic_id), at: Number(row.first_at) }));
	}
}
