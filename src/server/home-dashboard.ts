import { buildHomeDashboard, inspectChatVisualFlags, type DashboardChatInput, type DashboardHandbookInput, type HomeDashboardData } from "../core/home-dashboard.ts";
import { listHandbooks, readHandbook } from "./huoran-handbooks.ts";
import { readLearnerMemory } from "./huoran-memory.ts";
import { stores } from "./stores.ts";

/**
 * Server loader for the Home workbench dashboard. Reads strictly from existing
 * file-backed stores (chats, learner memory, handbooks, optional graph ledger).
 */
export function loadHomeDashboard(): { dashboard: HomeDashboardData; profileName?: string } {
	const summaries = stores.chatStore.listChats();
	const chats: DashboardChatInput[] = summaries.map((summary) => {
		const record = stores.chatStore.getChat(summary.id);
		const messages = Array.isArray(record?.messages) ? record.messages : [];
		const { hasStudyUi, hasVisual, messageTimestamps } = inspectChatVisualFlags(messages);
		const turnTimestamps = Array.isArray(record?.turns)
			? record.turns.map((turn) => turn.at).filter((at): at is string => typeof at === "string")
			: [];
		return {
			id: summary.id,
			title: summary.title,
			kind: summary.kind,
			createdAt: summary.createdAt,
			updatedAt: summary.updatedAt,
			messageCount: summary.messageCount,
			phase: summary.phase,
			hasStudyUi,
			hasVisual,
			pendingQuestion: summary.pendingQuestion,
			pendingProblem: summary.pendingProblem,
			messageTimestamps,
			turnTimestamps,
		};
	});

	const memory = readLearnerMemory();

	const handbookSummaries = listHandbooks();
	const handbooks: DashboardHandbookInput[] = handbookSummaries.map((hb) => {
		const full = readHandbook(hb.id);
		const chapterUpdatedAts = Array.isArray(full?.chapters)
			? full.chapters.map((ch) => ch.updatedAt).filter((ts): ts is string => typeof ts === "string")
			: [];
		return {
			id: hb.id,
			createdAt: full?.createdAt ?? hb.updatedAt,
			updatedAt: hb.updatedAt,
			chapterUpdatedAts,
		};
	});

	let graphNodeCount = 0;
	try {
		graphNodeCount = stores.graphStore.readNodes().length;
	} catch {
		graphNodeCount = 0;
	}

	return {
		dashboard: buildHomeDashboard({
			chats,
			memory,
			handbooks,
			graphNodeCount,
		}),
		profileName: memory.profile.name,
	};
}
