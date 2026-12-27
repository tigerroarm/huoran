/**
 * 知识地图默认入口路由测试：无 course 参数时优先进入最新在学且含知识点的课程地图，
 * 只读检查学习档案，安全失败或显式 scope=global 时回退旧全局图谱。
 */
import React from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, describe, it } from "node:test";
import type { LearningCourse, LearningTopic } from "../src/core/index.ts";
import type { LearningLedger } from "../src/store/learning.ts";

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-atlas-route-"));
process.env.LH_DATA_DIR = TMP_DATA;

const atlasPageMod = await import("../app/atlas/page.tsx");
const { LearningLedger: Ledger } = await import("../src/store/learning.ts");
const { learningFile } = await import("../src/store/learning.ts");

const PUBLIC_DEMO_ENV_KEYS = ["LH_PUBLIC_DEMO", "VERCEL", "VERCEL_ENV"] as const;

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

function assertRedirectError(error: unknown, expectedPath: string): void {
	assert.ok(error instanceof Error, `预期抛出 Error，实际为: ${String(error)}`);
	const digest = (error as Error & { digest?: string }).digest;
	assert.equal(error.message, "NEXT_REDIRECT");
	assert.equal(digest, `NEXT_REDIRECT;replace;${expectedPath};307;`);
}

function assertGlobalHome(element: unknown): void {
	assert.ok(React.isValidElement(element));
	const props = (element as React.ReactElement<{ initialConfigured: boolean; rendering: unknown }>).props;
	assert.equal(props.initialConfigured, false);
	assert.ok(props.rendering);
}

function resetLearningFile(): void {
	fs.rmSync(path.dirname(learningFile()), { recursive: true, force: true });
}

function seedLedger(seed: (store: LearningLedger) => void): void {
	const file = learningFile();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const store = new Ledger(file);
	try {
		store.transaction(() => seed(store));
	} finally {
		store.close();
	}
}

function makeCourse(id: string, overrides: Partial<LearningCourse> = {}): LearningCourse {
	return {
		id,
		title: id,
		goal: "",
		minutes: 25,
		createdAt: Date.UTC(2026, 11, 1),
		...overrides,
	};
}

function makeTopic(id: string, courseId: string): LearningTopic {
	return {
		id,
		courseId,
		title: id,
		stage: "new",
		attempts: 0,
		independentCorrect: 0,
		activeErrors: 0,
		reason: "尚无作答记录",
		prerequisites: [],
	};
}

function createGuardedPromise<T>(value: T): { promise: Promise<T>; wasAwaited: () => boolean } {
	let awaited = false;
	const base = Promise.resolve(value);
	const proxy = new Proxy(base, {
		get(target, prop, receiver) {
			if (prop === "then") awaited = true;
			const member = Reflect.get(target, prop, receiver);
			return typeof member === "function" ? member.bind(target) : member;
		},
	});
	return { promise: proxy, wasAwaited: () => awaited };
}

afterEach(() => {
	resetLearningFile();
});

after(() => {
	resetLearningFile();
	fs.rmSync(TMP_DATA, { recursive: true, force: true });
});

describe("atlas default course routing", () => {
	it("公开模式优先重定向 /demo 且不 await searchParams", async () => {
		await withPublicDemoEnv({ LH_PUBLIC_DEMO: "1" }, async () => {
			const guarded = createGuardedPromise({ scope: "global", course: "course-secret" });
			let reads = 0;
			const origExistsSync = fs.existsSync;
			Reflect.set(fs, "existsSync", (target: fs.PathLike) => {
				if (String(target).startsWith(TMP_DATA)) reads += 1;
				return origExistsSync.call(fs, target);
			});
			syncBuiltinESMExports();
			try {
				await assert.rejects(
					() => atlasPageMod.default({ searchParams: guarded.promise }),
					(error) => {
						assertRedirectError(error, "/demo");
						return true;
					},
				);
			} finally {
				Reflect.set(fs, "existsSync", origExistsSync);
				syncBuiltinESMExports();
			}
			assert.equal(guarded.wasAwaited(), false);
			assert.equal(reads, 0);
		});
	});

	it("自动 307 到最新在学且含知识点的课程，并跳过更新但归档或无知识点的课程", async () => {
		seedLedger((store) => {
			store.saveCourse(makeCourse("course-old"));
			store.saveCourse(makeCourse("course/next 1"));
			store.saveCourse(makeCourse("course-empty"));
			store.saveCourse(makeCourse("course-archived", { archivedAt: Date.UTC(2026, 11, 20) }));
			store.saveTopic(makeTopic("topic-old", "course-old"));
			store.saveTopic(makeTopic("topic-next", "course/next 1"));
			store.saveTopic(makeTopic("topic-archived", "course-archived"));
		});

		await withPublicDemoEnv({}, async () => {
			await assert.rejects(
				() => atlasPageMod.default({ searchParams: Promise.resolve({}) }),
				(error) => {
					assertRedirectError(error, "/atlas?course=course%2Fnext%201");
					return true;
				},
			);
		});
	});

	it("scope=global 不重定向，即便存在符合条件的课程", async () => {
		seedLedger((store) => {
			store.saveCourse(makeCourse("course-active"));
			store.saveTopic(makeTopic("topic-active", "course-active"));
		});

		await withPublicDemoEnv({}, async () => {
			const element = await atlasPageMod.default({
				searchParams: Promise.resolve({ scope: "global" }),
			});
			assertGlobalHome(element);
		});
	});

	it("无档案时不创建数据库并回退全局图谱", async () => {
		assert.equal(fs.existsSync(learningFile()), false);

		await withPublicDemoEnv({}, async () => {
			const element = await atlasPageMod.default({ searchParams: Promise.resolve({}) });
			assertGlobalHome(element);
		});

		assert.equal(fs.existsSync(learningFile()), false);
	});

	it("仅有归档或无知识点的课程时回退全局图谱", async () => {
		seedLedger((store) => {
			store.saveCourse(makeCourse("course-archived", { archivedAt: Date.UTC(2026, 11, 20) }));
			store.saveCourse(makeCourse("course-empty"));
			store.saveTopic(makeTopic("topic-archived", "course-archived"));
		});

		await withPublicDemoEnv({}, async () => {
			const element = await atlasPageMod.default({ searchParams: Promise.resolve({}) });
			assertGlobalHome(element);
		});
	});

	it("只读 schema 不匹配时回退全局图谱且不升级数据库", async () => {
		const file = learningFile();
		seedLedger((store) => {
			store.saveCourse(makeCourse("course-active"));
			store.saveTopic(makeTopic("topic-active", "course-active"));
		});
		const raw = new DatabaseSync(file);
		raw.exec("PRAGMA user_version = 1");
		raw.close();

		await withPublicDemoEnv({}, async () => {
			const element = await atlasPageMod.default({ searchParams: Promise.resolve({}) });
			assertGlobalHome(element);
		});

		const check = new DatabaseSync(file, { readOnly: true });
		try {
			const row = check.prepare("PRAGMA user_version").get() as { user_version?: number };
			assert.equal(row.user_version, 1);
		} finally {
			check.close();
		}
	});
});
