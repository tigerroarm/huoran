import type { CourseContinueState } from "@/src/core";

/**
 * 私人工作区接续内置导数课程（POST /api/huoran/learning { action: "continue-course", pack: "calculus" }）
 * 的纯浏览器侧辅助模块。
 *
 * 关键约束：
 * - 零运行时 `@/src/core` 依赖（仅使用 type import），确保示范课组件在公开站打包时不拖入个人逻辑或产生副作用；
 * - 严格校验响应中的 `courseId` 与 `courseState`（created | active | archived），拒绝残缺回包，避免跳进空白页；
 * - 仅由用户主动点击调用，支持 `AbortSignal` 在组件卸载或重开/清空时取消在途请求。
 */

export const CONTINUE_CALCULUS_API_PATH = "/api/huoran/learning";

export const CONTINUE_CALCULUS_COMMAND = {
	action: "continue-course",
	pack: "calculus",
} as const;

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

async function readContinueError(response: Response): Promise<string> {
	try {
		const payload = (await response.json()) as { error?: unknown };
		if (typeof payload?.error === "string" && payload.error.trim().length > 0) {
			return payload.error.trim();
		}
	} catch {
		// 非 JSON 错误体时退回状态码提示。
	}
	return `无法打开内置导数课程（状态码 ${response.status}）`;
}

/** 主动发起接续内置导数课程请求；不会自动恢复已归档课程，也不传递示范课本地作答。 */
export async function continueCalculusCourse(
	signal?: AbortSignal,
): Promise<ContinueCalculusResponse> {
	try {
		const response = await fetch(CONTINUE_CALCULUS_API_PATH, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(CONTINUE_CALCULUS_COMMAND),
			signal,
		});
		if (signal?.aborted) {
			return { ok: false, error: "", aborted: true };
		}
		if (!response.ok) {
			return { ok: false, error: await readContinueError(response) };
		}
		let payload: unknown;
		try {
			payload = await response.json();
		} catch {
			return { ok: false, error: "服务器返回的导数课程数据无法解析，请重试。" };
		}
		const parsed = parseContinueCalculusPayload(payload);
		if (!parsed) {
			return { ok: false, error: "服务器返回的导数课程状态不完整，请重试。" };
		}
		return { ok: true, courseId: parsed.courseId, courseState: parsed.courseState };
	} catch (error) {
		if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
			return { ok: false, error: "", aborted: true };
		}
		return { ok: false, error: "网络连接失败，暂时无法打开内置导数课程，请重试。" };
	}
}
