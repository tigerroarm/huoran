import { clearOpeningPrompt, OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "./opening-prompt";
import { markFetchFailure } from "./network-failure";

interface SessionCreation {
	title: string;
	/** 首页“问答”使用直接答疑会话，不再进入完整系统课的诊断探查流程。 */
	direct?: true;
	whiteboard?: true;
	kind?: "practice";
	graphContext?: { propositions: readonly { id: string; name: string; statement: string }[] };
}

/** Per source-composer instance. Retain a successful creation if storage
 * fails, so an unchanged retry does not create another empty session.
 * Changed text/context/settings is a different start, not a stale title.
 */
export class SessionStarter {
	private created?: { identity: string; id: string };

	async start(body: SessionCreation, fetchLike: typeof fetch, settingsIdentity?: string): Promise<string> {
		const identity = JSON.stringify([body, settingsIdentity]);
		if (this.created?.identity !== identity) {
			if (this.created) clearOpeningPrompt(this.created.id);
			this.created = undefined;
			let res: Response;
			try {
				res = await fetchLike("/api/chats", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
				});
			} catch (error) {
				// 只标记 fetch 本身的传输失败；服务端响应与后续解析错误保持原样。
				throw markFetchFailure(error);
			}
			if (!res.ok) {
				const raw = (await res.text().catch(() => "")).trim();
				let message = raw;
				try {
					const parsed = JSON.parse(raw) as { error?: unknown };
					if (typeof parsed?.error === "string" && parsed.error.trim()) message = parsed.error.trim();
				} catch { /* 非 JSON 错误体保留原文 */ }
				throw new Error(message || OPENING_PROMPT_FAILURE);
			}
			const result = await res.json() as { id?: unknown };
			if (typeof result.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(result.id)) throw new Error(OPENING_PROMPT_FAILURE);
			this.created = { identity, id: result.id };
		}
		if (!stashOpeningPrompt(this.created.id, body.title)) throw new Error(OPENING_PROMPT_FAILURE);
		return `/chat/${this.created.id}`;
	}
}
