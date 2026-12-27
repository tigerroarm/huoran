import type { CourseContinueState } from "@/src/core";

/**
 * 私人工作区接续内置课程（POST /api/huoran/learning { action: "continue-course", pack }）
 * 的纯浏览器侧辅助模块。
 *
 * 关键约束：
 * - 零运行时 `@/src/core` 依赖（仅使用 type import），确保示范课与短课组件在公开站打包时不拖入个人逻辑或产生副作用；
 * - 统一支持导数（calculus）、欧姆定律（ohms-law）、二分查找（binary-search）三门内置课程，同时保留 `continueCalculusCourse` 旧 API 与全部既有导出；
 * - 严格校验响应中的 `courseId` 与 `courseState`（created | active | archived），拒绝残缺回包，避免跳进空白页；
 * - 仅由用户主动点击调用，支持 `AbortSignal` 在切课、后退、重试或组件卸载时取消在途请求。
 */

export const CONTINUE_CALCULUS_API_PATH = "/api/huoran/learning";
export const CONTINUE_COURSE_API_PATH = CONTINUE_CALCULUS_API_PATH;

export type BuiltinContinuePack = "calculus" | "ohms-law" | "binary-search";

export const BUILTIN_CONTINUE_PACK_LABELS: Record<BuiltinContinuePack, string> = {
	calculus: "导数",
	"ohms-law": "欧姆定律",
	"binary-search": "二分查找",
};

export const CONTINUE_CALCULUS_COMMAND = {
	action: "continue-course",
	pack: "calculus",
} as const;

/** 构造内置课程 continue-course 命令体，绝不附带任何试玩作答或状态覆盖字段。 */
export function buildContinueCourseCommand<P extends BuiltinContinuePack>(pack: P) {
	return {
		action: "continue-course",
		pack,
	} as const;
}

export interface ContinueCalculusSuccess {
	ok: true;
	courseId: string;
	courseState: CourseContinueState;
}

export interface ContinueCalculusFailure {
	ok: false;
	error: string;
	aborted?: boolean;
}

export type ContinueCalculusResponse = ContinueCalculusSuccess | ContinueCalculusFailure;
export type ContinueBuiltinCourseSuccess = ContinueCalculusSuccess;
export type ContinueBuiltinCourseFailure = ContinueCalculusFailure;
export type ContinueBuiltinCourseResponse = ContinueCalculusResponse;

const VALID_CONTINUE_STATES: ReadonlySet<string> = new Set<CourseContinueState>([
	"created",
	"active",
	"archived",
]);

export function isCourseContinueState(value: unknown): value is CourseContinueState {
	return typeof value === "string" && VALID_CONTINUE_STATES.has(value);
}

/** 校验后端 continue-course 回包：必须同时具备非空 courseId 与合法 courseState。 */
export function parseContinueCalculusPayload(
	raw: unknown,
): { courseId: string; courseState: CourseContinueState } | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw as Record<string, unknown>;
	if (typeof record.courseId !== "string") return null;
	const courseId = record.courseId.trim();
	if (courseId.length === 0) return null;
	if (!isCourseContinueState(record.courseState)) return null;
	return { courseId, courseState: record.courseState };
}

/** 构造内置课程正式练习地址（/review?course=对应编号）。 */
export function courseReviewHref(courseId: string): string {
	return `/review?course=${encodeURIComponent(courseId)}`;
}

/** 构造课程页详情与归档恢复地址（/courses?id=对应编号）。 */
export function courseDetailHref(courseId: string, baseHref = "/courses"): string {
	const trimmed = baseHref.trim() || "/courses";
	const hashIndex = trimmed.indexOf("#");
	const beforeHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
	const hash = hashIndex >= 0 ? trimmed.slice(hashIndex) : "";
	const separator = beforeHash.includes("?") ? "&" : "?";
	return `${beforeHash}${separator}id=${encodeURIComponent(courseId)}${hash}`;
}

async function readContinueError(response: Response, courseLabel: string): Promise<string> {
	try {
		const payload = (await response.json()) as { error?: unknown };
		if (typeof payload?.error === "string" && payload.error.trim().length > 0) {
			return payload.error.trim();
		}
	} catch {
		// 非 JSON 错误体时退回状态码提示。
	}
	return `无法打开内置${courseLabel}课程（状态码 ${response.status}）`;
}

/** 主动发起接续内置课程请求（导数 / 欧姆定律 / 二分查找）；不会自动恢复已归档课程，也不传递示范课或短课试玩作答。 */
export async function continueBuiltinCourse(
	pack: BuiltinContinuePack,
	signal?: AbortSignal,
): Promise<ContinueBuiltinCourseResponse> {
	const courseLabel = BUILTIN_CONTINUE_PACK_LABELS[pack];
	if (signal?.aborted) {
		return { ok: false, error: "", aborted: true };
	}
	try {
		const response = await fetch(CONTINUE_COURSE_API_PATH, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(buildContinueCourseCommand(pack)),
			signal,
		});
		if (signal?.aborted) {
			return { ok: false, error: "", aborted: true };
		}
		if (!response.ok) {
			return { ok: false, error: await readContinueError(response, courseLabel) };
		}
		let payload: unknown;
		try {
			payload = await response.json();
		} catch {
			return { ok: false, error: `服务器返回的${courseLabel}课程数据无法解析，请重试。` };
		}
		const parsed = parseContinueCalculusPayload(payload);
		if (!parsed) {
			return { ok: false, error: `服务器返回的${courseLabel}课程状态不完整，请重试。` };
		}
		return { ok: true, courseId: parsed.courseId, courseState: parsed.courseState };
	} catch (error) {
		if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
			return { ok: false, error: "", aborted: true };
		}
		return { ok: false, error: `网络连接失败，暂时无法打开内置${courseLabel}课程，请重试。` };
	}
}

/** 兼容既有调用方：接续内置导数课程，直接复用 `continueBuiltinCourse("calculus", signal)`。 */
export function continueCalculusCourse(
	signal?: AbortSignal,
): Promise<ContinueCalculusResponse> {
	return continueBuiltinCourse("calculus", signal);
}
