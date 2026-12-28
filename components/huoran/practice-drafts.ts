/** 普通练习只在当前标签页暂存，身份由服务端 start 返回的会话与题号共同确定。 */
const STORAGE_KEY = "huoran.practice-drafts.v1";
const MAX_DRAFTS = 20;
const MAX_AGE = 24 * 60 * 60 * 1000;
const memory = new WeakMap<Window, PracticeDraft[]>();

export interface PracticeDraft {
	questionId: string;
	sessionId: string;
	choice: number | null;
	reasoning: string;
	guessed?: boolean;
	at: number;
}

function isDraft(item: unknown): item is PracticeDraft {
	if (!item || typeof item !== "object") return false;
	const d = item as Partial<PracticeDraft>;
	return typeof d.questionId === "string" && typeof d.sessionId === "string"
		&& typeof d.at === "number" && Number.isFinite(d.at)
		&& (d.choice === null || (typeof d.choice === "number" && Number.isSafeInteger(d.choice) && d.choice >= 0))
		&& (d.guessed === undefined || typeof d.guessed === "boolean")
		&& typeof d.reasoning === "string" && d.reasoning.length <= 4000;
}

function store(drafts: PracticeDraft[]) {
	memory.set(window, drafts);
	try {
		if (drafts.length) window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
		else window.sessionStorage.removeItem(STORAGE_KEY);
	} catch {
		// 禁用站点存储或空间已满，仍允许在当前页面内切题。不要留下一份过时的草稿。
		try { window.sessionStorage.removeItem(STORAGE_KEY); } catch { /* 仅保留内存副本。 */ }
	}
}

function list(): PracticeDraft[] {
	let drafts = memory.get(window);
	if (!drafts) {
		try {
			const raw: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "[]");
			drafts = Array.isArray(raw) ? raw.filter(isDraft).slice(-MAX_DRAFTS) : [];
		} catch { drafts = []; }
		memory.set(window, drafts);
	}
	const now = Date.now();
	const current = drafts.filter(d => d.at <= now && now - d.at < MAX_AGE);
	if (current.length !== drafts.length) store(current);
	return current;
}

export function readPracticeDraft(questionId: string, sessionId: string, optionCount: number) {
	if (typeof window === "undefined") return;
	const drafts = list();
	const found = drafts.find(d => d.questionId === questionId);
	if (!found) return;
	if (found.sessionId === sessionId && (found.choice === null || found.choice < optionCount)) return found;
	store(drafts.filter(d => d.questionId !== questionId));
}

export function savePracticeDraft(questionId: string, sessionId: string, choice: number | null, reasoning: string, guessed = false) {
	if (typeof window === "undefined") return;
	const drafts = list().filter(d => d.questionId !== questionId);
	if (choice !== null || reasoning.length > 0 || guessed) {
		drafts.push({ questionId, sessionId, choice, reasoning, ...(guessed && { guessed }), at: Date.now() });
	}
	store(drafts.slice(-MAX_DRAFTS));
}

export function clearPracticeDraft(questionId: string, sessionId: string) {
	if (typeof window === "undefined") return;
	// 迟到的提交回执不能删除同题新开的草稿。
	const drafts = list();
	const remaining = drafts.filter(d => d.questionId !== questionId || d.sessionId !== sessionId);
	if (remaining.length !== drafts.length) store(remaining);
}
