import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import { buildHomeDashboard, type DashboardChatInput, type DashboardHandbookInput, type HomeDashboardData } from "../core/home-dashboard.ts";
import { HANDBOOK_VERSION } from "../core/handbook.ts";
import { readLearnerMemory, reconcileLearningEvidence } from "./huoran-memory.ts";
import { learningOverview } from "./learning-service.ts";
import { stores } from "./stores.ts";

export interface LoadHomeDashboardOptions {
	/** 用户 IANA 时区；不传时由 core 取系统时区。 */
	timeZone?: string;
}

const HANDBOOKS_DIR = path.join(/* turbopackIgnore: true */ PATHS.data, "huoran", "handbooks");
const VALID_HANDBOOK_ID = /^hb_[a-z0-9]{4,32}$/;

interface HandbookIndexCacheEntry {
	signature: string;
	entry: DashboardHandbookInput | null;
}

// 讲义只用于首页计数/最近时间，按文件 stat 缓存精简索引，避免每次加载完整章节。
const handbookIndexCache = new Map<string, HandbookIndexCacheEntry>();

function fileSignature(stat: fs.Stats): string {
	return `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}:${stat.ino}`;
}

function projectHandbook(raw: unknown, id: string): DashboardHandbookInput | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw as { version?: unknown; id?: unknown; createdAt?: unknown; updatedAt?: unknown; chapters?: unknown; outline?: unknown };
	if (record.version !== HANDBOOK_VERSION || record.id !== id) return null;
	if (typeof record.updatedAt !== "string") return null;
	if (!Array.isArray(record.chapters) || !Array.isArray(record.outline)) return null;
	const createdAt = typeof record.createdAt === "string" ? record.createdAt : record.updatedAt;
	return { id, createdAt, updatedAt: record.updatedAt };
}

function listHandbookStudyIndex(): DashboardHandbookInput[] {
	try {
		const names = fs.readdirSync(HANDBOOKS_DIR).filter((name) => name.endsWith(".json"));
		const present = new Set<string>();
		const entries: DashboardHandbookInput[] = [];
		for (const name of names) {
			const id = name.slice(0, -5);
			if (!VALID_HANDBOOK_ID.test(id)) continue;
			present.add(id);
			const file = path.join(/* turbopackIgnore: true */ HANDBOOKS_DIR, name);
			let signature: string;
			try {
				signature = fileSignature(fs.statSync(file));
			} catch {
				handbookIndexCache.delete(id);
				continue;
			}
			const cached = handbookIndexCache.get(id);
			if (cached && cached.signature === signature) {
				if (cached.entry) entries.push(cached.entry);
				continue;
			}
			let entry: DashboardHandbookInput | null = null;
			try {
				entry = projectHandbook(JSON.parse(fs.readFileSync(file, "utf-8")), id);
			} catch {
				entry = null;
			}
			handbookIndexCache.set(id, { signature, entry });
			if (entry) entries.push(entry);
		}
		for (const id of handbookIndexCache.keys()) {
			if (!present.has(id)) handbookIndexCache.delete(id);
		}
		return entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	} catch {
		return [];
	}
}

/**
 * Server loader for the Home workbench dashboard. Reads strictly from existing
 * file-backed stores (chats, learner memory, handbooks, optional graph ledger).
 * 会话和讲义走按文件变化缓存的精简索引，重复加载不重新解析完整记录。
 */
export function loadHomeDashboard(options: LoadHomeDashboardOptions = {}): { dashboard: HomeDashboardData; profileName?: string } {
	const chats: DashboardChatInput[] = stores.chatStore.listChatStudyIndex().map((entry) => ({
		id: entry.id,
		title: entry.title,
		kind: entry.kind,
		createdAt: entry.createdAt,
		updatedAt: entry.updatedAt,
		messageCount: entry.messageCount,
		phase: entry.phase,
		hasStudyUi: entry.hasStudyUi,
		hasVisual: entry.hasVisual,
		pendingQuestion: entry.pendingQuestion,
		pendingProblem: entry.pendingProblem,
		messageTimestamps: entry.messageTimestamps,
	}));

	const { topics, times } = learningOverview();
	const memory = reconcileLearningEvidence(readLearnerMemory(), topics);
	const handbooks = listHandbookStudyIndex();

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
			timeZone: options.timeZone,
			activityTimestamps: times,
		}),
		profileName: memory.profile.name,
	};
}
