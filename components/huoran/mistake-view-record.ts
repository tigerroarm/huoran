import { LEARNING_API_PATH } from "./review-api";

export type MistakeViewSection = "solution" | "history";

export const MISTAKE_VIEW_ERROR = "暂时无法记录查看，内容未展开，请重试。";

/**
 * 展开错题解法/历史前先记录“已查看”，服务端据此把 24 小时内的重练判为非独立作答。
 * 约束：只有明确收到 {viewed:true} 才算成功；网络失败、HTTP 非 2xx、响应异常一律抛出固定中文短提示，
 * 不透出服务端原文，调用方据此不展开，从而不会出现“已看到答案却被记为独立作答”。
 */
export async function recordMistakeView(
	questionId: string,
	section: MistakeViewSection,
	fetchImpl: typeof fetch = fetch,
): Promise<void> {
	let viewed = false;
	try {
		const response = await fetchImpl(LEARNING_API_PATH, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ action: "view-mistake", questionId, section }),
		});
		if (response.ok) {
			const body = (await response.json()) as { viewed?: unknown } | null;
			viewed = body?.viewed === true;
		}
	} catch {
		viewed = false;
	}
	if (!viewed) throw new Error(MISTAKE_VIEW_ERROR);
}
