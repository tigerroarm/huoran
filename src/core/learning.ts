/** 单个学习空间的公开契约。所有时间戳均为服务器记录的 Unix 毫秒数，考试日期按学习者当地日历计算。 */
export type LearningStage = "new" | "exploring" | "guided" | "independent" | "transfer" | "mastered";
export const LEARNING_STAGE_LABEL: Record<LearningStage, string> = {
	new: "尚未学习", exploring: "开始理解", guided: "引导下完成", independent: "独立答对",
	transfer: "变式答对", mastered: "稳定掌握",
};

/** 可继续学习的内置课程包稳定 ID；只保存在课程记录里，不随课程包导出。 */
export const LEARNING_BUILTIN_PACKS = ["calculus", "ohms-law", "binary-search"] as const;

export type LearningBuiltinPack = (typeof LEARNING_BUILTIN_PACKS)[number];

/** 继续内置课程的结果：archived 只报告已有归档，不会擅自恢复。 */
export type CourseContinueState = "created" | "active" | "archived";

export interface LearningExam {
	id: string;
	courseId: string;
	startedAt: number;
	questionIds: string[];
	answers: { questionId: string; choice: number; reasoning?: string; guessed?: boolean }[];
	submittedAt?: number;
	attempts?: GradedAttempt[];
}

export interface LearningCourse {
	id: string;
	title: string;
	goal: string;
	examDate?: string;
	minutes: number;
	createdAt: number;
	sourceId?: string;
	/** 内置课程包身份；改名后仍可继续同一门课。 */
	builtinPack?: LearningBuiltinPack;
	/** 归档只从首页、练习和提醒隐藏课程，不删除课程包或学习证据。 */
	archivedAt?: number;
}

export interface MaterialReference {
	id: string;
	line: number;
	page?: number;
	revision: string;
	/** 本版本原文中的行内 UTF-16 区间。只在长行命中时保存，不复制资料正文。 */
	focus?: { start: number; end: number };
}

export interface LearningTopic {
	id: string;
	courseId: string;
	title: string;
	stage: LearningStage;
	dueAt?: number;
	lastAt?: number;
	/** 学生明确标记看懂讲解的时间，独立于题目作答，不计入掌握。 */
	understoodAt?: number;
	/** 最近一次失误后，首次独立通过变式的时间。 */
	transferAt?: number;
	masteredAt?: number;
	attempts: number;
	independentCorrect: number;
	/** 最近一次答错后仍未独立做对的原题数。已订正、尚未稳定掌握的题不计在内。 */
	activeErrors: number;
	reason: string;
	prerequisites: string[];
	/** 服务端核对过的本地教材定位；只在资料仍匹配时使用。 */
	materialRef?: MaterialReference;
}

/** FSRS 也会为初学阶段安排短时练习。学生看到的复习日期只对应变式通过后的复习。 */
export function scheduledReviewAt(topic: Pick<LearningTopic, "stage" | "dueAt" | "activeErrors">): number | undefined {
	if (topic.activeErrors > 0 || (topic.stage !== "transfer" && topic.stage !== "mastered")) return undefined;
	return Number.isFinite(topic.dueAt) ? topic.dueAt : undefined;
}

export function isLearningReviewDue(topic: Pick<LearningTopic, "stage" | "dueAt" | "activeErrors">, now: number): boolean {
	const at = scheduledReviewAt(topic);
	return at !== undefined && at <= now;
}

export interface PracticeQuestion {
	id: string;
	topicId: string;
	prompt: string;
	options: string[];
	source: "course" | "handbook" | "chat" | "generated";
	citation?: string;
	hasHint: boolean;
	materialRef?: MaterialReference;
	/** 学生主动暂停的时间（服务端毫秒）；暂停题保留历史但暂不参与学习证据与排课。 */
	pausedAt?: number;
}

export type ReasoningJudgment = "sound" | "concept" | "calculation" | "insufficient" | "reference";

/** 学生主动请求的思路批阅；只作反馈，不改成绩、掌握、排期或原思路。 */
export interface ReasoningReview {
	judgment: ReasoningJudgment;
	feedback: string;
	nextStep: string;
}

/** 只有提交后才发送标准答案。选项一律从 0 编号。 */
export interface GradedAttempt {
	id: string;
	at: number;
	questionId: string;
	topicId: string;
	choice: number;
	answer: number;
	correct: boolean;
	/** 无其他帮助时猜测记为 guess，确保只读取索引的排课和统计也能排除。 */
	assistance: "none" | "hint" | "solution" | "repeat" | "guess";
	/** 学生提交前主动标记，可与看过解法、提示或重做并存。 */
	guessed?: boolean;
	kind: "practice" | "variant" | "review";
	reasoning?: string;
	explanation: string;
	error?: string;
	/** 仅答错且所选错误选项带结构化错因标签时记录，供后续定向变式参考。 */
	errorPattern?: string;
	/** 已请求并成功批阅时的持久结果；未批阅或失败不写部分字段。 */
	reasoningReview?: ReasoningReview;
}

export type LearningMistakeSection = "solution" | "history";

export interface LearningMistake {
	question: PracticeQuestion;
	attempt: GradedAttempt;
	history: GradedAttempt[];
	resolvedAt?: number;
	/** 同知识点可直接练习的另一道题，题面从当前快照 questions 读取。 */
	practiceQuestionId?: string;
}

export interface StudyTask {
	topicId: string;
	title: string;
	kind: "review" | "repair" | "learn" | "variant" | "check";
	reason: string;
	minutes: number;
	questionId?: string;
}

export interface LearningSnapshot {
	courses: LearningCourse[];
	topics: LearningTopic[];
	questions: PracticeQuestion[];
	mistakes: LearningMistake[];
	plan: StudyTask[];
	minutes: number;
	date: string;
	stats: {
		masteredToday: number;
		masteredWeek: number;
		correctedToday: number;
		due: number;
		/** 未解决的错题总数，含尚未独立订正和订正后仍等知识点稳定掌握的题。 */
		openErrors: number;
		/** 通过变式至少七天后，独立完成的延迟复习。 */
		delayedCorrect: number;
		delayedTotal: number;
	};
}

/** 首页只展示任务和统计，不下载题干、学生作答或完整错题历史。 */
export type HomeLearningSnapshot = Omit<LearningSnapshot, "questions" | "mistakes"> & {
	openErrorsByCourse: Record<string, number>;
	/** 全局统计还含归档记录，不能用可见的在学课程数推断考试统计范围。 */
	hasArchivedHistory?: boolean;
};

/** 复习页只读投影：保留所选课程题面与统计/计划，不返回错题历史、解析或思路。 */
export type ReviewLearningSnapshot = Omit<LearningSnapshot, "mistakes"> & {
	courseOptions: Pick<LearningCourse, "id" | "title">[];
	/** 指定专练知识点时返回的单项任务；目标不在可用范围时省略。 */
	focusTask?: StudyTask;
};

export type PlanningQuestion = Pick<PracticeQuestion, "id" | "topicId"> & {
	/** 纯规则层可直接传完整题目；服务端首页索引不读取这些字段。 */
	prompt?: string;
	options?: string[];
};
export type PlanningAttempt = Pick<GradedAttempt, "topicId" | "questionId" | "at" | "correct" | "assistance" | "kind">;

export interface LearningCourseInput {
	title: string;
	goal?: string;
	examDate?: string;
	minutes?: number;
	topics: string[];
	sourceId?: string;
	/** 从提纲建课时，确认章节行号仍指向同一版原文。 */
	sourceRevision?: string;
	/** 仅绑定资料的新课可从提纲带入原始标题/行号；服务端会重新核对。 */
	topicAnchors?: { title: string; line: number }[];
}

/** 客户端只提交选择，不能提交分数、掌握状态、是否属于变式或复习日期。 */
export type LearningCommand =
	| { action: "create"; course: LearningCourseInput }
	| { action: "update"; courseId: string; title: string; goal: string; examDate?: string; minutes: number }
	| { action: "archive"; courseId: string; archived: boolean }
	| { action: "pause-question"; questionId: string; paused: boolean }
	| { action: "start"; questionId: string }
	| { action: "hint" | "solution"; sessionId: string }
	| { action: "reference"; sessionId: string }
	| { action: "answer"; sessionId: string; choice: number; reasoning?: string; guessed?: boolean }
	| { action: "understood"; topicId: string }
	| { action: "generate"; topicId: string; variantOf?: string; selfCheckAttemptId?: string }
	| { action: "import"; pack: unknown }
	| { action: "continue-course"; pack: LearningBuiltinPack }
	| { action: "exam-start"; courseId: string }
	| { action: "exam-save"; examId: string; questionId: string; choice: number; reasoning?: string; guessed?: boolean; expectedQuestionCount?: number }
	| { action: "exam-submit"; examId: string; expectedQuestionCount?: number }
	| { action: "exam-refresh"; examId: string }
	| { action: "exam-get"; examId: string; openReport?: true }
	| { action: "view-mistake"; questionId: string; section: LearningMistakeSection };

export interface LearningResult {
	courseId?: string;
	questionId?: string;
	sessionId?: string;
	/** 开始时已有的帮助或重做标记，仅用于提醒，最终以提交时的服务端证据为准。 */
	priorAssistance?: Exclude<GradedAttempt["assistance"], "none">;
	hint?: string;
	solution?: { answer: number; explanation: string };
	/** 查看原文只返回服务端核对过的定位，不含答案、解析或提示。 */
	materialRef?: MaterialReference;
	attempt?: GradedAttempt;
	exam?: LearningExam;
	/** 继续内置课程只返回课程编号与当前状态，不回传课程内容或作答记录。 */
	courseState?: CourseContinueState;
	/** 只确认服务端已记录查看证据，不向客户端返回强度或时间。 */
	viewed?: boolean;
	/** 暂停题操作后的当前状态。 */
	paused?: boolean;
}
