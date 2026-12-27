import type { LearningStage } from "./learning.ts";

/** 首页「7 天新增掌握」明细：只描述知识点、课程与延迟复习依据，不含题干或作答内容。 */
export interface WeeklyMasteryItem {
	topicId: string;
	topicTitle: string;
	courseId: string;
	courseTitle: string;
	archived: boolean;
	stage: LearningStage;
	activeErrors: number;
	/** 首次达到稳定掌握的实际时刻（毫秒）。 */
	firstMasteredAt: number;
	/** 该次掌握前最后一次错误后，首次独立答对的时刻（毫秒）；旧档案缺少可靠证据时省略。 */
	independentAt?: number;
	/** 不同题目的独立变式答对时刻（毫秒），必须早于首次掌握至少 7 天；缺少可靠证据时省略。 */
	variantAt?: number;
	/** 当前真实的延迟复习到期时间；初学阶段的 FSRS 提醒不返回。 */
	dueAt?: number;
}

export interface WeeklyMasteryReport {
	/** 学习者当地今天的 YYYY-MM-DD。 */
	date: string;
	/** 含今天在内向前 6 天的起始当地日期。 */
	from: string;
	total: number;
	nextOffset: number | null;
	items: WeeklyMasteryItem[];
}
