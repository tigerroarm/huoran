/**
 * 公开示范部署下私有 Next.js 页面 SSR 安全门禁测试。
 *
 * 覆盖目标：
 * 1. 验证 `@/app/_lib/public-demo-guard` 直接接入 `@/src/server` 的 `isPublicDemo()`，并由真实环境变量驱动；
 * 2. 公开模式（`LH_PUBLIC_DEMO=1`）：全部 13 个私有页面（含新增 4 页）及 `app/handbooks/[id]` 的
 *    `generateMetadata` 都在读取任何私有文件、解析动态参数或生成动态元数据前统一 `redirect("/demo")`；
 * 3. 私有模式（未设置公开示范环境变量）：全部 13 个页面完整保留原 metadata、参数解析、
 *    数据加载、notFound、真实导航字面量与 `/settings -> /?settings=1` 行为；
 * 4. 静态边界回归：客户端组件不得引用服务端门禁或 `@/src/server`，服务端门禁与四页不含过渡覆写或断言。
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

// 必须在导入任何服务端存储与页面模块前隔离临时数据目录。
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-public-demo-guard-"));
process.env.LH_DATA_DIR = TMP_DATA;

const {
	PUBLIC_DEMO_REDIRECT_PATH,
	redirectIfPublicDemo,
} = await import("../app/_lib/public-demo-guard.ts");

const {
	isPublicDemo,
	writeHandbook,
	writeLearnerMemory,
	writeSettingsRecord,
} = await import("../src/server/index.ts");

const homePageMod = await import("../app/page.tsx");
const atlasPageMod = await import("../app/atlas/page.tsx");
const handbooksPageMod = await import("../app/handbooks/page.tsx");
const handbookDetailPageMod = await import("../app/handbooks/[id]/page.tsx");
const memoryPageMod = await import("../app/memory/page.tsx");
const newChatPageMod = await import("../app/chat/new/page.tsx");
const chatDetailPageMod = await import("../app/chat/[id]/page.tsx");
const settingsPageMod = await import("../app/settings/page.tsx");
const pluginPageMod = await import("../app/plugins/[pluginId]/[viewId]/page.tsx");
const coursesPageMod = await import("../app/courses/page.tsx");
const reviewPageMod = await import("../app/review/page.tsx");
const mistakesPageMod = await import("../app/mistakes/page.tsx");
const materialsPageMod = await import("../app/materials/page.tsx");

const SAMPLE_HANDBOOK_ID = "hb_guard001";
const SAMPLE_CHAT_ID = "chat_guard_001";
const PUBLIC_DEMO_ENV_KEYS = ["LH_PUBLIC_DEMO", "VERCEL", "VERCEL_ENV"] as const;

/**
 * 隔离真实公开示范环境变量并在结束时无条件还原，防止宿主机环境或用例间状态串扰。
 * 未显式指定的键默认清除，确保测试精准验证 `process.env.LH_PUBLIC_DEMO` 等真实开关。
 */
async function withPublicDemoEnv<T>(
	overrides: Partial<Record<(typeof PUBLIC_DEMO_ENV_KEYS)[number], string | undefined>>,
	run: () => Promise<T> | T,
): Promise<T> {
	const saved = new Map<string, string | undefined>();
	for (const key of PUBLIC_DEMO_ENV_KEYS) {
		saved.set(key, process.env[key]);
		const next = key in overrides ? overrides[key] : undefined;
		if (next === undefined) delete process.env[key];
		else process.env[key] = next;
	}
	try {
		return await run();
	} finally {
		for (const [key, prev] of saved) {
			if (prev === undefined) delete process.env[key];
			else process.env[key] = prev;
		}
	}
}

function seedPrivateFixture(): void {
	const now = new Date().toISOString();
	writeSettingsRecord({
		version: 1,
		models: {
			strong: { provider: "openai", model: "gpt-4o" },
		},
	});
	writeHandbook({
		version: 1,
		id: SAMPLE_HANDBOOK_ID,
		title: "私有微积分讲义",
		topic: "微积分",
		status: "ready",
		outline: [{ title: "导数定义", goal: "理解瞬时变化率" }],
		chapters: [
			{
				id: "ch_1",
				index: 0,
				title: "导数定义",
				goal: "理解瞬时变化率",
				blocks: [{ id: "blk_1", type: "section", body: "私有讲义正文内容" }],
				updatedAt: now,
			},
		],
		createdAt: now,
		updatedAt: now,
	});
	writeLearnerMemory({
		version: 1,
		profile: { name: "测试学习者" },
		entries: [
			{
				id: "mem_1",
				kind: "weakness",
				title: "链式法则漏项",
				detail: "求复合函数导数时容易漏乘内层导数。",
				confidence: 0.85,
				tags: ["微积分"],
				createdAt: now,
				updatedAt: now,
			},
		],
		updatedAt: now,
	});
	const chatsDir = path.join(TMP_DATA, "chats");
	fs.mkdirSync(chatsDir, { recursive: true });
	fs.writeFileSync(
		path.join(chatsDir, `${SAMPLE_CHAT_ID}.json`),
		JSON.stringify(
			{
				id: SAMPLE_CHAT_ID,
				title: "私有导数会话",
				kind: "teach",
				createdAt: now,
				updatedAt: now,
				version: 2,
				messages: [
					{
						id: "u_1",
						role: "user",
						content: [{ type: "text", text: "帮我推导链式法则" }],
						timestamp: Date.now() - 1000,
					},
				],
			},
			null,
			"\t",
		),
	);
}

before(() => {
	seedPrivateFixture();
});

after(() => {
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

/** 断言抛出的是 Next.js `redirect(expectedPath)` 错误。 */
function assertRedirectError(error: unknown, expectedPath: string): void {
	assert.ok(error instanceof Error, `预期抛出 Error，实际为: ${String(error)}`);
	const digest = (error as Error & { digest?: string }).digest;
	assert.equal(error.message, "NEXT_REDIRECT");
	assert.equal(digest, `NEXT_REDIRECT;replace;${expectedPath};307;`);
}

/** 断言抛出的是 Next.js `notFound()` 错误。 */
function assertNotFoundError(error: unknown): void {
	assert.ok(error instanceof Error, `预期抛出 Error，实际为: ${String(error)}`);
	const digest = (error as Error & { digest?: string }).digest;
	assert.match(String(digest ?? error.message), /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
}

/**
 * 追踪测试执行期间对临时私有数据目录的所有同步文件系统访问。
 * 公开示范模式下必须严格为 0，证明任何页面都在读取私有数据前被拦截。
 */
async function trackPrivateDataReads<T>(run: () => Promise<T> | T): Promise<{ reads: string[]; result?: T; error?: unknown }> {
	const reads: string[] = [];
	const recordIfPrivate = (target: unknown) => {
		const text = typeof target === "string" ? target : target instanceof URL ? target.pathname : "";
		if (text && (text === TMP_DATA || text.startsWith(TMP_DATA + path.sep))) {
			reads.push(text);
		}
	};

	const origReadFileSync = fs.readFileSync;
	const origReaddirSync = fs.readdirSync;
	const origExistsSync = fs.existsSync;
	const origStatSync = fs.statSync;

	Reflect.set(fs, "readFileSync", (file: fs.PathOrFileDescriptor, ...args: unknown[]) => {
		recordIfPrivate(file);
		return Reflect.apply(origReadFileSync, fs, [file, ...args]);
	});
	Reflect.set(fs, "readdirSync", (dir: fs.PathLike, ...args: unknown[]) => {
		recordIfPrivate(dir);
		return Reflect.apply(origReaddirSync, fs, [dir, ...args]);
	});
	Reflect.set(fs, "existsSync", (target: fs.PathLike) => {
		recordIfPrivate(target);
		return origExistsSync.call(fs, target);
	});
	Reflect.set(fs, "statSync", (target: fs.PathLike, ...args: unknown[]) => {
		recordIfPrivate(target);
		return Reflect.apply(origStatSync, fs, [target, ...args]);
	});
	// 同步到所有 `import * as fs from "node:fs"` 的 ESM 命名空间绑定，避免只拦到 default 导出导致假阴性。
	syncBuiltinESMExports();

	try {
		const result = await run();
		return { reads, result };
	} catch (error) {
		return { reads, error };
	} finally {
		Reflect.set(fs, "readFileSync", origReadFileSync);
		Reflect.set(fs, "readdirSync", origReaddirSync);
		Reflect.set(fs, "existsSync", origExistsSync);
		Reflect.set(fs, "statSync", origStatSync);
		syncBuiltinESMExports();
	}
}

/** 构造可观测是否被 `await` 消费的 Promise，用于验证公开模式是否在解析路由参数前短路。 */
function createGuardedPromise<T>(value: T): { promise: Promise<T>; wasAwaited: () => boolean } {
	let awaited = false;
	const base = Promise.resolve(value);
	const proxy = new Proxy(base, {
		get(target, prop, receiver) {
			if (prop === "then") {
				awaited = true;
			}
			const member = Reflect.get(target, prop, receiver);
			return typeof member === "function" ? member.bind(target) : member;
		},
	});
	return {
		promise: proxy,
		wasAwaited: () => awaited,
	};
}

describe("public-demo-guard server contract", () => {
	it("redirects to /demo via real @/src/server isPublicDemo() driven by process.env.LH_PUBLIC_DEMO", async () => {
		await withPublicDemoEnv({ LH_PUBLIC_DEMO: "1" }, () => {
			assert.equal(isPublicDemo(), true);
			assert.throws(() => redirectIfPublicDemo(), (error) => {
				assertRedirectError(error, PUBLIC_DEMO_REDIRECT_PATH);
				return true;
			});
		});

		// 反例：未开启或非 "1" 值不得误判为公开示范模式。
		for (const envCase of [{}, { LH_PUBLIC_DEMO: "0" }, { LH_PUBLIC_DEMO: "true" }] as const) {
			await withPublicDemoEnv(envCase, () => {
				assert.equal(isPublicDemo(), false);
				assert.doesNotThrow(() => redirectIfPublicDemo());
			});
		}

		// Vercel 部署环境也由真实 isPublicDemo() 统一拦截。
		for (const envCase of [{ VERCEL: "1" }, { VERCEL_ENV: "production" }] as const) {
			await withPublicDemoEnv(envCase, () => {
				assert.equal(isPublicDemo(), true);
				assert.throws(() => redirectIfPublicDemo(), (error) => {
					assertRedirectError(error, PUBLIC_DEMO_REDIRECT_PATH);
					return true;
				});
			});
		}
	});
});

describe("public demo mode redirects all private pages before reading private data or metadata", () => {
	it("intercepts all 13 private page entrypoints and handbook generateMetadata with zero private fs reads", async () => {
		await withPublicDemoEnv({ LH_PUBLIC_DEMO: "1" }, async () => {
			const handbookMetaParams = createGuardedPromise({ id: SAMPLE_HANDBOOK_ID });
			const handbookPageParams = createGuardedPromise({ id: SAMPLE_HANDBOOK_ID });
			const newChatSearch = createGuardedPromise({ mode: "practice" });
			const chatParams = createGuardedPromise({ id: SAMPLE_CHAT_ID });
			const chatSearch = createGuardedPromise({ prompt: "secret prompt" });
			const pluginParams = createGuardedPromise({ pluginId: "flashcards", viewId: "deck" });
			const atlasSearch = createGuardedPromise({ course: "course-secret" });
			const coursesSearch = createGuardedPromise({ id: "course-secret" });
			const reviewSearch = createGuardedPromise({ mode: "exam", course: "course-secret" });
			const mistakesSearch = createGuardedPromise({ status: "open", course: "course-secret" });
			const materialsSearch = createGuardedPromise({ id: "mat-secret", line: "12" });

			const cases: Array<{ name: string; run: () => Promise<unknown> | unknown; guarded?: Array<() => boolean> }> = [
				{ name: "app/page.tsx", run: () => homePageMod.default() },
				{
					name: "app/atlas/page.tsx",
					run: () => atlasPageMod.default({ searchParams: atlasSearch.promise }),
					guarded: [atlasSearch.wasAwaited],
				},
				{ name: "app/handbooks/page.tsx", run: () => handbooksPageMod.default() },
				{
					name: "app/handbooks/[id]/page.tsx#generateMetadata",
					run: () => handbookDetailPageMod.generateMetadata({ params: handbookMetaParams.promise }),
					guarded: [handbookMetaParams.wasAwaited],
				},
				{
					name: "app/handbooks/[id]/page.tsx",
					run: () => handbookDetailPageMod.default({ params: handbookPageParams.promise }),
					guarded: [handbookPageParams.wasAwaited],
				},
				{ name: "app/memory/page.tsx", run: () => memoryPageMod.default() },
				{
					name: "app/chat/new/page.tsx",
					run: () => newChatPageMod.default({ searchParams: newChatSearch.promise }),
					guarded: [newChatSearch.wasAwaited],
				},
				{
					name: "app/chat/[id]/page.tsx",
					run: () => chatDetailPageMod.default({ params: chatParams.promise, searchParams: chatSearch.promise }),
					guarded: [chatParams.wasAwaited, chatSearch.wasAwaited],
				},
				{ name: "app/settings/page.tsx", run: () => settingsPageMod.default() },
				{
					name: "app/plugins/[pluginId]/[viewId]/page.tsx",
					run: () => pluginPageMod.default({ params: pluginParams.promise }),
					guarded: [pluginParams.wasAwaited],
				},
				{
					name: "app/courses/page.tsx",
					run: () => coursesPageMod.default({ searchParams: coursesSearch.promise }),
					guarded: [coursesSearch.wasAwaited],
				},
				{
					name: "app/review/page.tsx",
					run: () => reviewPageMod.default({ searchParams: reviewSearch.promise }),
					guarded: [reviewSearch.wasAwaited],
				},
				{
					name: "app/mistakes/page.tsx",
					run: () => mistakesPageMod.default({ searchParams: mistakesSearch.promise }),
					guarded: [mistakesSearch.wasAwaited],
				},
				{
					name: "app/materials/page.tsx",
					run: () => materialsPageMod.default({ searchParams: materialsSearch.promise }),
					guarded: [materialsSearch.wasAwaited],
				},
			];

			for (const entry of cases) {
				const { reads, error } = await trackPrivateDataReads(entry.run);
				assertRedirectError(error, "/demo");
				assert.deepEqual(reads, [], `${entry.name} 在公开模式下不应读取任何私有数据文件`);
				for (const wasAwaited of entry.guarded ?? []) {
					assert.equal(wasAwaited(), false, `${entry.name} 应在消费路由 params/searchParams 之前重定向`);
				}
			}
		});
	});
});

describe("private mode preserves original metadata, dynamic rendering, params and page behavior", () => {
	it("keeps force-dynamic and static metadata exports intact on all 13 private pages", () => {
		for (const [name, mod] of [
			["app/page.tsx", homePageMod],
			["app/atlas/page.tsx", atlasPageMod],
			["app/handbooks/page.tsx", handbooksPageMod],
			["app/handbooks/[id]/page.tsx", handbookDetailPageMod],
			["app/memory/page.tsx", memoryPageMod],
			["app/chat/new/page.tsx", newChatPageMod],
			["app/chat/[id]/page.tsx", chatDetailPageMod],
			["app/settings/page.tsx", settingsPageMod],
			["app/plugins/[pluginId]/[viewId]/page.tsx", pluginPageMod],
			["app/courses/page.tsx", coursesPageMod],
			["app/review/page.tsx", reviewPageMod],
			["app/mistakes/page.tsx", mistakesPageMod],
			["app/materials/page.tsx", materialsPageMod],
		] as const) {
			assert.equal(mod.dynamic, "force-dynamic", `${name} 必须声明 force-dynamic 避免预渲染绕过门禁`);
		}

		assert.ok(homePageMod.metadata.title?.absolute);
		assert.equal(homePageMod.metadata.alternates.canonical, "/");
		assert.equal(atlasPageMod.metadata.title, "知识地图");
		assert.equal(handbooksPageMod.metadata.title, "智能讲义");
		assert.equal(memoryPageMod.metadata.title, "学习记忆");
		assert.equal(coursesPageMod.metadata.title, "课程");
		assert.equal(coursesPageMod.metadata.description, "管理课程、知识点和每日练习。");
		assert.equal(reviewPageMod.metadata.title, "今日复习");
		assert.equal(reviewPageMod.metadata.description, "按到期时间复习知识点，也可以做本课模拟考试。");
		assert.equal(mistakesPageMod.metadata.title, "错题本");
		assert.equal(mistakesPageMod.metadata.description, "记下做错的题、思路和错因，方便重练。");
		assert.equal(materialsPageMod.metadata.title, "学习资料");
	});

	it("renders every private page and dynamic metadata identically when LH_PUBLIC_DEMO is unset", async () => {
		await withPublicDemoEnv({}, async () => {
			// 1. 首页：保留 JSON-LD 与 HuoranHome props
			const homeEl = homePageMod.default();
			assert.ok(React.isValidElement(homeEl));
			const homeChildren = React.Children.toArray((homeEl.props as { children: React.ReactNode }).children);
			assert.equal(homeChildren.length, 2);
			const homeComponentEl = homeChildren[1] as React.ReactElement<{ initialConfigured: boolean; profileName?: string }>;
			assert.equal(homeComponentEl.props.initialConfigured, true);
			assert.equal(homeComponentEl.props.profileName, "测试学习者");

			// 2. 知识地图：无 course 参数保留全局图谱；带 course 参数加载独立课程地图组件
			const atlasEl = (await atlasPageMod.default({
				searchParams: Promise.resolve({}),
			})) as React.ReactElement<{ initialConfigured: boolean; rendering: unknown }>;
			assert.ok(React.isValidElement(atlasEl));
			assert.equal(atlasEl.props.initialConfigured, true);
			assert.ok(atlasEl.props.rendering);
			const courseAtlasEl = (await atlasPageMod.default({
				searchParams: Promise.resolve({ course: "course-guard" }),
			})) as React.ReactElement<{ active: string; children: React.ReactElement<{ courseId: string }> }>;
			assert.ok(React.isValidElement(courseAtlasEl));
			assert.equal(courseAtlasEl.props.active, "/courses");
			assert.equal(courseAtlasEl.props.children.props.courseId, "course-guard");

			// 3. 智能讲义列表
			const handbooksEl = handbooksPageMod.default();
			assert.ok(React.isValidElement(handbooksEl));
			const handbookStudioEl = React.Children.toArray(
				(handbooksEl.props as { children: React.ReactNode }).children,
			)[1] as React.ReactElement<{ initial: Array<{ id: string }> }>;
			assert.equal(handbookStudioEl.props.initial[0]?.id, SAMPLE_HANDBOOK_ID);

			// 4. 智能讲义详情与动态 generateMetadata（存在与不存在两个分支，并自证拦截器可观测私有读取）
			const handbookMetaRun = await trackPrivateDataReads(() =>
				handbookDetailPageMod.generateMetadata({ params: Promise.resolve({ id: SAMPLE_HANDBOOK_ID }) }),
			);
			assert.equal(handbookMetaRun.error, undefined);
			assert.deepEqual(handbookMetaRun.result, { title: "私有微积分讲义" });
			assert.ok(handbookMetaRun.reads.length > 0, "私有模式下 generateMetadata 应实际读取讲义文件");
			assert.deepEqual(
				await handbookDetailPageMod.generateMetadata({ params: Promise.resolve({ id: "hb_missing01" }) }),
				{ title: "智能讲义" },
			);
			const handbookDetailEl = await handbookDetailPageMod.default({
				params: Promise.resolve({ id: SAMPLE_HANDBOOK_ID }),
			});
			assert.ok(React.isValidElement(handbookDetailEl));
			await assert.rejects(
				() => handbookDetailPageMod.default({ params: Promise.resolve({ id: "hb_missing01" }) }),
				(error) => {
					assertNotFoundError(error);
					return true;
				},
			);

			// 5. 学习记忆（同时自证私有模式下确实读取了 memory.json，页头稳定无陈旧计数并把真实记忆传给 MemoryBoard）
			const memoryRun = await trackPrivateDataReads(() => memoryPageMod.default());
			assert.equal(memoryRun.error, undefined);
			assert.ok(memoryRun.reads.length > 0, "私有模式下 MemoryPage 应实际读取学习记忆文件");
			const memoryEl = memoryRun.result;
			assert.ok(React.isValidElement(memoryEl));
			const memoryChildren = React.Children.toArray((memoryEl.props as { children: React.ReactNode }).children);
			const memoryHeaderEl = memoryChildren[0] as React.ReactElement<{
				kicker: string;
				title: string;
				description: string;
			}>;
			assert.equal(memoryHeaderEl.props.kicker, "学习档案");
			assert.equal(memoryHeaderEl.props.title, "学习记忆");
			assert.doesNotMatch(
				`${memoryHeaderEl.props.title}${memoryHeaderEl.props.description}`,
				/现在有 \d+ 个卡点|个卡点被记着|它记住了你哪里卡住|从头再讲一遍|慢慢长出来|memory\.json|JSON/,
			);
			const memoryBoardEl = memoryChildren[1] as React.ReactElement<{
				initial: { profile: { name?: string }; entries: Array<{ id: string }> };
			}>;
			assert.equal(memoryBoardEl.props.initial.profile.name, "测试学习者");
			assert.equal(memoryBoardEl.props.initial.entries.length, 1);
			assert.equal(memoryBoardEl.props.initial.entries[0]?.id, "mem_1");

			// 6. 新建会话（mode 参数解析）
			const practiceEl = (await newChatPageMod.default({
				searchParams: Promise.resolve({ mode: "practice" }),
			})) as React.ReactElement<{ initialConfigured: boolean; mode: string }>;
			assert.equal(practiceEl.props.initialConfigured, true);
			assert.equal(practiceEl.props.mode, "practice");

			const teachEl = (await newChatPageMod.default({
				searchParams: Promise.resolve({}),
			})) as React.ReactElement<{ mode: string }>;
			assert.equal(teachEl.props.mode, "teach");

			// 7. 会话详情（存在与不存在）
			const chatEl = (await chatDetailPageMod.default({
				params: Promise.resolve({ id: SAMPLE_CHAT_ID }),
				searchParams: Promise.resolve({ prompt: "继续追问" }),
			})) as React.ReactElement<{ chatId: string; title: string; initialPrompt?: string; initialConfigured: boolean }>;
			assert.equal(chatEl.props.chatId, SAMPLE_CHAT_ID);
			assert.equal(chatEl.props.title, "私有导数会话");
			assert.equal(chatEl.props.initialPrompt, "继续追问");
			assert.equal(chatEl.props.initialConfigured, true);
			await assert.rejects(
				() =>
					chatDetailPageMod.default({
						params: Promise.resolve({ id: "chat_missing_999" }),
						searchParams: Promise.resolve({}),
					}),
				(error) => {
					assertNotFoundError(error);
					return true;
				},
			);

			// 8. 设置页继续重定向到 /?settings=1
			assert.throws(
				() => settingsPageMod.default(),
				(error) => {
					assertRedirectError(error, "/?settings=1");
					return true;
				},
			);

			// 9. 插件页面透传 pluginId 与 viewId
			const pluginEl = (await pluginPageMod.default({
				params: Promise.resolve({ pluginId: "flashcards", viewId: "deck" }),
			})) as React.ReactElement<{ pluginId: string; viewId: string }>;
			assert.equal(pluginEl.props.pluginId, "flashcards");
			assert.equal(pluginEl.props.viewId, "deck");

			// 10. 课程页：直接传 /courses 字面量并透传 id（含数组参数）
			const coursesEl = await coursesPageMod.default({
				searchParams: Promise.resolve({ id: ["course-b", "course-ignored"] }),
			});
			assert.equal((coursesEl.props as { active?: string }).active, "/courses");
			const courseWorkspaceEl = (coursesEl.props as { children: React.ReactElement<{ initialCourseId?: string }> }).children;
			assert.equal(courseWorkspaceEl.props.initialCourseId, "course-b");

			// 11. 今日复习页：直接传 /review 字面量并由 ReviewWorkspace 一体化紧凑呈现标题，不再套用冗余 HuoranPageHeader 与整段功能介绍
			const reviewEl = await reviewPageMod.default({
				searchParams: Promise.resolve({ mode: "exam", course: "c1", minutes: "5" }),
			});
			assert.equal((reviewEl.props as { active?: string }).active, "/review");
			const reviewChildren = React.Children.toArray((reviewEl.props as { children: React.ReactNode }).children);
			assert.equal(reviewChildren.length, 1, "复习页直接渲染 ReviewWorkspace，不再叠加独立大页头");
			const reviewWorkspaceEl = reviewChildren[0] as React.ReactElement<{ initialQuery?: Record<string, unknown> }>;
			assert.deepEqual(reviewWorkspaceEl.props.initialQuery, {
				topic: undefined,
				question: undefined,
				mode: "exam",
				course: "c1",
				minutes: 5,
			});

			// 12. 错题本页：直接传 /mistakes 字面量并透传解析后的 initialFilter
			const mistakesEl = await mistakesPageMod.default({
				searchParams: Promise.resolve({ status: "open", course: "c1", topic: "t1", q: "保号" }),
			});
			assert.equal((mistakesEl.props as { active?: string }).active, "/mistakes");
			const mistakesChildren = React.Children.toArray((mistakesEl.props as { children: React.ReactNode }).children);
			const mistakesHeaderEl = mistakesChildren[0] as React.ReactElement<{
				kicker: string;
				title: string;
				description: string;
			}>;
			assert.equal(mistakesHeaderEl.props.kicker, "错题记录");
			assert.equal(mistakesHeaderEl.props.title, "错题本");
			assert.equal(
				mistakesHeaderEl.props.description,
				"这里收着做错的题、当时的思路和错因，可以重练或做同考点变式。",
			);
			assert.doesNotMatch(`${mistakesHeaderEl.props.title}${mistakesHeaderEl.props.description}`, /模型密钥|无需密钥|防泄题|沉淀|默认收起/);
			const mistakeBookEl = mistakesChildren[1] as React.ReactElement<{ initialFilter?: Record<string, unknown> }>;
			assert.deepEqual(mistakeBookEl.props.initialFilter, {
				status: "open",
				courseId: "c1",
				topicId: "t1",
				query: "保号",
			});

			// 13. 学习资料页：直接传 /materials 字面量、解析定位参数并自证读取私有设置
			const materialsRun = await trackPrivateDataReads(() =>
				materialsPageMod.default({
					searchParams: Promise.resolve({ id: "mat-calc", line: "6", page: "2", q: "中值定理" }),
				}),
			);
			assert.equal(materialsRun.error, undefined);
			assert.ok(materialsRun.reads.length > 0, "私有模式下 MaterialsPage 应实际读取本地设置文件");
			const materialsEl = materialsRun.result;
			assert.ok(React.isValidElement(materialsEl));
			assert.equal((materialsEl.props as { active?: string }).active, "/materials");
			const materialsChildren = React.Children.toArray((materialsEl.props as { children: React.ReactNode }).children);
			const materialsWorkspaceEl = materialsChildren[1] as React.ReactElement<{
				initialConfigured: boolean;
				initialLocation: Record<string, unknown>;
			}>;
			assert.equal(materialsWorkspaceEl.props.initialConfigured, true);
			assert.deepEqual(materialsWorkspaceEl.props.initialLocation, {
				id: "mat-calc",
				line: 6,
				page: 2,
				q: "中值定理",
			});
		});
	});
});

describe("client/server boundary and cleanup static check", () => {
	function walkCodeFiles(dir: string): string[] {
		const out: string[] = [];
		for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) out.push(...walkCodeFiles(full));
			else if (/\.(?:ts|tsx)$/.test(entry.name)) out.push(full);
		}
		return out;
	}

	it("ensures the guard helper is server-only, free of test overrides/fallbacks, and never imported from client components", () => {
		const root = path.resolve(import.meta.dirname, "..");
		const guardSource = fs.readFileSync(path.join(root, "app/_lib/public-demo-guard.ts"), "utf-8");
		assert.doesNotMatch(guardSource, /^\s*["']use client["']/m);
		assert.match(guardSource, /import\s*\{\s*isPublicDemo\s*\}\s*from\s*["']@\/src\/server["']/);
		assert.doesNotMatch(guardSource, /setPublicDemoCheckerForTest|Override|as unknown as|LH_PUBLIC_DEMO/);

		// 新增 4 页均直接接入门禁并向 HuoranPageShell 传入真实路由字面量，不保留过渡类型断言。
		for (const [relPath, expectedActive] of [
			["app/courses/page.tsx", "/courses"],
			["app/review/page.tsx", "/review"],
			["app/mistakes/page.tsx", "/mistakes"],
			["app/materials/page.tsx", "/materials"],
		] as const) {
			const pageSource = fs.readFileSync(path.join(root, relPath), "utf-8");
			assert.match(pageSource, /redirectIfPublicDemo\(\)/, `${relPath} 必须在 SSR 入口调用 redirectIfPublicDemo()`);
			assert.ok(
				pageSource.includes(`<HuoranPageShell active="${expectedActive}">`),
				`${relPath} 必须直接传入真实路由字面量 active="${expectedActive}"`,
			);
			assert.doesNotMatch(pageSource, /as unknown as|as Parameters</, `${relPath} 不得保留过渡类型断言`);
		}

		// 练习、课程、错题页仅保留直白标题与简短说明，不再出现营销或实现细节文案。
		for (const [relPath, expectedTitle] of [
			["app/review/page.tsx", "今日复习"],
			["app/mistakes/page.tsx", "错题本"],
			["app/courses/page.tsx", "课程"],
		] as const) {
			const pageSource = fs.readFileSync(path.join(root, relPath), "utf-8");
			assert.ok(pageSource.includes(`title: "${expectedTitle}"`), `${relPath} 浏览器标题应为直白名称`);
			assert.doesNotMatch(pageSource, /模型密钥|零密钥|真实到期|真实作答|防泄题|沉淀|把会忘|每道错题都留着/);
		}
		const reviewSource = fs.readFileSync(path.join(root, "app/review/page.tsx"), "utf-8");
		const reviewWorkspaceSource = fs.readFileSync(path.join(root, "components/huoran/review-workspace.tsx"), "utf-8");
		const mistakesSource = fs.readFileSync(path.join(root, "app/mistakes/page.tsx"), "utf-8");
		// 复习页去掉重复 kicker 与长段功能说明，标题与查看错题本由 ReviewWorkspace 紧凑承载。
		assert.doesNotMatch(reviewSource, /HuoranPageHeader|kicker="复习"|按到期安排逐题练习/);
		assert.match(reviewWorkspaceSource, /<h1[\s\S]*?今日复习[\s\S]*?<\/h1>/);
		assert.ok(reviewWorkspaceSource.includes("查看错题本"));
		assert.doesNotMatch(reviewWorkspaceSource, /按到期安排逐题练习|模型密钥|把会忘/);
		assert.ok(mistakesSource.includes('kicker="错题记录"') && mistakesSource.includes('title="错题本"'));
		assert.ok(mistakesSource.includes("去复习") && !mistakesSource.includes("去今日复习"));

		for (const dir of [path.join(root, "components"), path.join(root, "app")]) {
			for (const file of walkCodeFiles(dir)) {
				const content = fs.readFileSync(file, "utf-8");
				if (!/^\s*["']use client["'];?/m.test(content)) continue;
				const rel = path.relative(root, file);
				assert.doesNotMatch(content, /public-demo-guard/, `${rel} 作为客户端组件不得引用服务端门禁`);
				assert.doesNotMatch(content, /from\s+["']@\/src\/server["']/, `${rel} 作为客户端组件不得引用 @/src/server`);
			}
		}
	});
});
