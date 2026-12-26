import "./radix-dom-bootstrap.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { DemoLesson } from "../components/huoran/demo-lesson.tsx";
import {
	DEMO_STORAGE_KEY,
	createInitialDemoState,
	selectQuestionOption,
	submitQuestion,
	writeLocalDemoState,
	type StorageLike,
} from "../components/huoran/demo-lesson-state.ts";
import {
	FIRST_LESSON_EXPORT_FILENAME,
	FIRST_LESSON_FORMAT,
	FIRST_LESSON_STORAGE_KEY,
	FIRST_LESSON_VERSION,
	applyFirstLessonCompleted,
	applyFirstLessonOpened,
	applyFirstLessonStarted,
	clearFirstLessonRecord,
	formatFirstLessonDuration,
	parseFirstLessonRecord,
	readFirstLessonStorage,
	recordFirstLessonCompleted,
	recordFirstLessonOpened,
	recordFirstLessonStarted,
	toFirstLessonExport,
	type FirstLessonRecord,
} from "../components/huoran/first-lesson-record.ts";
import {
	useFirstLessonOpened,
} from "../components/huoran/first-lesson-record-panel.tsx";

class MemoryStorage implements StorageLike {
	private store = new Map<string, string>();
	readonly readKeys: string[] = [];
	readonly writeKeys: string[] = [];
	readonly removeKeys: string[] = [];

	getItem(key: string): string | null {
		this.readKeys.push(key);
		return this.store.get(key) ?? null;
	}
	setItem(key: string, value: string): void {
		this.writeKeys.push(key);
		this.store.set(key, value);
	}
	removeItem(key: string): void {
		this.removeKeys.push(key);
		this.store.delete(key);
	}
	countReads(key: string): number {
		return this.readKeys.filter((k) => k === key).length;
	}
	countWrites(key: string): number {
		return this.writeKeys.filter((k) => k === key).length;
	}
	countRemoves(key: string): number {
		return this.removeKeys.filter((k) => k === key).length;
	}
}

class FailingStorage implements StorageLike {
	getItem(): string | null {
		throw new Error("storage blocked");
	}
	setItem(): void {
		throw new Error("storage blocked");
	}
	removeItem(): void {
		throw new Error("storage blocked");
	}
}

function setupDom(storage: StorageLike, visibility = "visible") {
	const dom = parseHTML("<!doctype html><html><body></body></html>");
	let currentVisibility = visibility;
	Object.defineProperty(dom.window, "localStorage", { configurable: true, value: storage });
	Object.defineProperty(dom.window.document, "visibilityState", {
		configurable: true,
		get: () => currentVisibility,
	});
	Object.assign(globalThis, {
		window: dom.window,
		self: dom.window,
		document: dom.window.document,
		HTMLElement: dom.window.HTMLElement,
		HTMLInputElement: dom.window.HTMLInputElement,
		HTMLAnchorElement: dom.window.HTMLAnchorElement,
		Element: dom.window.Element,
		Node: dom.window.Node,
		Event: dom.window.Event,
		KeyboardEvent: dom.window.KeyboardEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
	});
	return {
		dom,
		setVisibility(next: string) {
			currentVisibility = next;
		},
	};
}

function installClock(initial: number) {
	const originalNow = Date.now;
	let current = initial;
	Date.now = () => current;
	return {
		set(next: number) {
			current = next;
		},
		restore() {
			Date.now = originalNow;
		},
	};
}

function installDownloadCapture(dom: ReturnType<typeof parseHTML>) {
	const originalCreateObjectURL = URL.createObjectURL;
	const originalRevokeObjectURL = URL.revokeObjectURL;
	const originalCreateElement = dom.document.createElement;
	const blobByUrl = new Map<string, Blob>();
	const downloads: Array<{ filename: string; blob: Blob }> = [];
	let seq = 0;
	URL.createObjectURL = ((blob: Blob) => {
		const url = `blob:first-lesson-${++seq}`;
		blobByUrl.set(url, blob);
		return url;
	}) as typeof URL.createObjectURL;
	URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
	dom.document.createElement = ((tag: string, ...args: unknown[]) => {
		const element = (originalCreateElement as (...input: unknown[]) => Element).call(
			dom.document,
			tag,
			...args,
		) as HTMLElement;
		if (String(tag).toLowerCase() === "a") {
			const anchor = element as HTMLAnchorElement;
			anchor.click = () => {
				const href = anchor.getAttribute("href");
				const blob = href ? blobByUrl.get(href) : undefined;
				assert.ok(blob, "下载锚点应指向新生成的 Blob");
				downloads.push({ filename: anchor.getAttribute("download") ?? "", blob });
			};
		}
		return element;
	}) as typeof dom.document.createElement;
	return {
		downloads,
		restore() {
			URL.createObjectURL = originalCreateObjectURL;
			URL.revokeObjectURL = originalRevokeObjectURL;
			dom.document.createElement = originalCreateElement;
		},
	};
}

function recordText(storage: MemoryStorage): FirstLessonRecord {
	const parsed = parseFirstLessonRecord(storage.getItem(FIRST_LESSON_STORAGE_KEY));
	assert.equal(parsed.status, "valid");
	return parsed.record;
}

function writeOldPracticedDemo(storage: MemoryStorage) {
	let state = createInitialDemoState("practice");
	state = submitQuestion(selectQuestionOption(state, "q1", "a"), "q1");
	state = submitQuestion(selectQuestionOption(state, "q2", "b"), "q2");
	state = submitQuestion(selectQuestionOption(state, "q3", "b"), "q3");
	writeLocalDemoState(storage, state);
}

function OpenedProbe() {
	useFirstLessonOpened();
	return <span data-testid="opened-probe" />;
}

async function safeUnmount(root: ReturnType<typeof createRoot>) {
	await act(async () => {
		try {
			root.unmount();
		} catch {
			// 测试中途已卸载的场景无需重复卸载。
		}
	});
}

describe("本机首课记录纯函数与导出契约", () => {
	it("生成严格顺序的 UTC 毫秒记录与只含契约字段的导出色", () => {
		const opened = applyFirstLessonOpened(null, 1_000);
		const started = applyFirstLessonStarted(opened, 2_000);
		const completed = applyFirstLessonCompleted(started, 5_500);

		assert.deepEqual(completed, {
			format: FIRST_LESSON_FORMAT,
			version: FIRST_LESSON_VERSION,
			openedAt: 1_000,
			startedAt: 2_000,
			completedAt: 5_500,
		});
		const exported = toFirstLessonExport(completed);
		assert.deepEqual(exported, {
			format: "huoran-first-lesson",
			version: 1,
			openedAt: 1_000,
			startedAt: 2_000,
			completedAt: 5_500,
		});
		assert.deepEqual(Object.keys(exported!), ["format", "version", "openedAt", "startedAt", "completedAt"]);
		assert.doesNotMatch(JSON.stringify(exported), /invalidated|answer|profile|draft|question/i);

		// 仅打开首页、首节尚未开始时记录不完整，不能导出。
		assert.equal(toFirstLessonExport(opened), null);
		// 已开始但尚未完成：允许导出，completedAt 为 null。
		assert.deepEqual(toFirstLessonExport(started), {
			format: "huoran-first-lesson",
			version: 1,
			openedAt: 1_000,
			startedAt: 2_000,
			completedAt: null,
		});
	});

	it("首时间一经写入永不覆盖，重练或重复事件均保持原始时间", () => {
		const opened = applyFirstLessonOpened(null, 1_000);
		assert.strictEqual(applyFirstLessonOpened(opened, 9_000), opened);
		const started = applyFirstLessonStarted(opened, 2_000);
		assert.strictEqual(applyFirstLessonStarted(started, 9_000), started);
		const completed = applyFirstLessonCompleted(started, 5_500);
		assert.strictEqual(applyFirstLessonCompleted(completed, 9_000), completed);
		// 无开始时间时不补造完成时间。
		assert.strictEqual(applyFirstLessonCompleted(opened, 5_500), opened);
		// 异常时间戳不改写记录。
		assert.strictEqual(applyFirstLessonStarted(opened, Number.NaN), opened);
	});

	it("时钟回退时标记异常且保持首时间、不导出，后续事件不再改写", () => {
		const opened = applyFirstLessonOpened(null, 5_000);
		const rolledBackStart = applyFirstLessonStarted(opened, 4_000);
		assert.equal(rolledBackStart?.openedAt, 5_000);
		assert.equal(rolledBackStart?.startedAt, null);
		assert.equal(rolledBackStart?.invalidated, "clock_rollback");
		assert.equal(toFirstLessonExport(rolledBackStart), null);
		assert.strictEqual(applyFirstLessonStarted(rolledBackStart, 6_000), rolledBackStart);

		const started = applyFirstLessonStarted(opened, 6_000);
		const rolledBackComplete = applyFirstLessonCompleted(started, 5_500);
		assert.equal(rolledBackComplete?.startedAt, 6_000);
		assert.equal(rolledBackComplete?.completedAt, null);
		assert.equal(rolledBackComplete?.invalidated, "clock_rollback");
		assert.equal(toFirstLessonExport(rolledBackComplete), null);
		assert.strictEqual(applyFirstLessonCompleted(rolledBackComplete, 7_000), rolledBackComplete);
	});

	it("拒绝损坏、篡改、顺序错误、未来或带额外字段的本地记录", () => {
		assert.deepEqual(parseFirstLessonRecord(null), { status: "empty" });
		const base = {
			format: FIRST_LESSON_FORMAT,
			version: FIRST_LESSON_VERSION,
			openedAt: 1_000,
			startedAt: 2_000,
			completedAt: 3_000,
		};
		const corrupts = [
			"{broken",
			"",
			"[]",
			JSON.stringify({ ...base, format: "other" }),
			JSON.stringify({ ...base, version: 2 }),
			JSON.stringify({ ...base, openedAt: "1000" }),
			JSON.stringify({ ...base, startedAt: 900 }),
			JSON.stringify({ ...base, completedAt: 1_500 }),
			JSON.stringify({ ...base, startedAt: null }),
			JSON.stringify({ ...base, email: "someone@example.com" }),
			JSON.stringify({ ...base, extra: true }),
			JSON.stringify({ ...base, openedAt: -1 }),
			JSON.stringify({ ...base, openedAt: 1.5 }),
		];
		for (const raw of corrupts) {
			assert.deepEqual(parseFirstLessonRecord(raw), { status: "invalid", reason: "corrupt" }, raw);
		}
		assert.deepEqual(
			parseFirstLessonRecord(JSON.stringify({ ...base, invalidated: "clock_rollback" })),
			{ status: "invalid", reason: "clock_rollback" },
		);
		assert.deepEqual(
			parseFirstLessonRecord(JSON.stringify({ ...base, invalidated: true })),
			{ status: "invalid", reason: "corrupt" },
		);
		// 记录中的时间明显晚于当前时钟（超过容忍抖动）时视为时间回退/异常。
		const future = JSON.stringify({ ...base, openedAt: 1_000 + 5 * 60 * 1000 + 1, startedAt: null, completedAt: null });
		assert.deepEqual(parseFirstLessonRecord(future, 1_000), {
			status: "invalid",
			reason: "clock_rollback",
		});
		assert.equal(toFirstLessonExport({ ...base, invalidated: "clock_rollback" }), null);
	});

	it("格式化简短中文耗时", () => {
		assert.equal(formatFirstLessonDuration(0), "不到 1 秒");
		assert.equal(formatFirstLessonDuration(-500), "不到 1 秒");
		assert.equal(formatFirstLessonDuration(999), "不到 1 秒");
		assert.equal(formatFirstLessonDuration(12_000), "12 秒");
		assert.equal(formatFirstLessonDuration(80_500), "1 分 20 秒");
		assert.equal(formatFirstLessonDuration(3_600_000), "1 小时");
		assert.equal(formatFirstLessonDuration(3_780_000), "1 小时 3 分");
	});
});

describe("本机首课 localStorage 读取、旧历史、篡改与受限处理", () => {
	it("只写独立小记录，opened -> started -> completed 幂等且不覆盖首时间", () => {
		const storage = new MemoryStorage();
		let fetchCalls = 0;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async () => {
			fetchCalls++;
			throw new Error("首课记录不得调用网络");
		}) as typeof fetch;
		try {
			assert.deepEqual(recordFirstLessonOpened(storage, 1_000), {
				status: "valid",
				record: {
					format: FIRST_LESSON_FORMAT,
					version: FIRST_LESSON_VERSION,
					openedAt: 1_000,
					startedAt: null,
					completedAt: null,
				},
			});
			const firstRaw = storage.getItem(FIRST_LESSON_STORAGE_KEY);
			assert.ok(firstRaw);
			assert.deepEqual(Object.keys(JSON.parse(firstRaw) as Record<string, unknown>), [
				"format",
				"version",
				"openedAt",
				"startedAt",
				"completedAt",
			]);
			assert.deepEqual(storage.writeKeys, [FIRST_LESSON_STORAGE_KEY]);
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), null);
			assert.equal(recordFirstLessonStarted(storage, 2_000).status, "valid");
			assert.equal(recordFirstLessonCompleted(storage, 5_000).status, "valid");
			assert.deepEqual(recordText(storage), {
				format: FIRST_LESSON_FORMAT,
				version: FIRST_LESSON_VERSION,
				openedAt: 1_000,
				startedAt: 2_000,
				completedAt: 5_000,
			});

			// 重复首页挂载、开始、重练完成都不得覆盖三个首时间。
			recordFirstLessonOpened(storage, 9_000);
			recordFirstLessonStarted(storage, 9_500);
			recordFirstLessonCompleted(storage, 9_900);
			assert.deepEqual(recordText(storage), {
				format: FIRST_LESSON_FORMAT,
				version: FIRST_LESSON_VERSION,
				openedAt: 1_000,
				startedAt: 2_000,
				completedAt: 5_000,
			});
			assert.equal(fetchCalls, 0);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});

	it("旧版已练过的示范记录视为旧历史，不补记新的打开、开始或完成", () => {
		const storage = new MemoryStorage();
		writeOldPracticedDemo(storage);
		assert.equal(readFirstLessonStorage(storage, 10_000).status, "legacy");
		assert.equal(recordFirstLessonOpened(storage, 10_000).status, "legacy");
		assert.equal(recordFirstLessonStarted(storage, 10_000).status, "legacy");
		assert.equal(recordFirstLessonCompleted(storage, 11_000).status, "legacy");
		assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), null);
	});

	it("本地记录损坏或被篡改时保持原值，不修复不改写也不导出", () => {
		const storage = new MemoryStorage();
		const tampered = JSON.stringify({
			format: FIRST_LESSON_FORMAT,
			version: FIRST_LESSON_VERSION,
			openedAt: 5_000,
			startedAt: 4_000,
			completedAt: null,
			email: "someone@example.com",
		});
		storage.setItem(FIRST_LESSON_STORAGE_KEY, tampered);
		assert.deepEqual(readFirstLessonStorage(storage, 10_000), { status: "invalid", reason: "corrupt" });
		assert.equal(recordFirstLessonStarted(storage, 10_000).status, "invalid");
		assert.equal(recordFirstLessonCompleted(storage, 12_000).status, "invalid");
		assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), tampered);
	});

	it("存储被限或只读时保守返回不可用且不崩溃", () => {
		const failing = new FailingStorage();
		assert.deepEqual(readFirstLessonStorage(failing, 1_000), { status: "unavailable" });
		assert.deepEqual(recordFirstLessonOpened(failing, 1_000), { status: "unavailable" });
		assert.deepEqual(recordFirstLessonStarted(failing, 1_000), { status: "unavailable" });
		assert.deepEqual(recordFirstLessonCompleted(failing, 1_000), { status: "unavailable" });

		const backing = new MemoryStorage();
		const readOnly: StorageLike = {
			getItem: (key) => backing.getItem(key),
			setItem: () => {
				throw new Error("quota exceeded");
			},
			removeItem: (key) => backing.removeItem(key),
		};
		assert.deepEqual(recordFirstLessonStarted(readOnly, 1_000), { status: "unavailable" });
		assert.equal(backing.getItem(FIRST_LESSON_STORAGE_KEY), null);

		assert.equal(clearFirstLessonRecord(failing), false);
		const clearStorage = new MemoryStorage();
		recordFirstLessonOpened(clearStorage, 1_000);
		assert.equal(clearFirstLessonRecord(clearStorage), true);
		assert.equal(clearFirstLessonRecord(clearStorage), true);
		assert.equal(clearStorage.getItem(FIRST_LESSON_STORAGE_KEY), null);
	});
});

describe("私人版首页 openedAt hook：真实可见、水合与双标签保守处理", () => {
	it("首个真实可见挂载记录一次 openedAt，后续挂载与另一标签不覆盖", async () => {
		const storage = new MemoryStorage();
		setupDom(storage, "visible");
		const clock = installClock(10_000);
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		const host2 = document.createElement("div");
		document.body.append(host2);
		const root2 = createRoot(host2);
		try {
			await act(async () => {
				root.render(<OpenedProbe />);
			});
			assert.deepEqual(recordText(storage), {
				format: FIRST_LESSON_FORMAT,
				version: FIRST_LESSON_VERSION,
				openedAt: 10_000,
				startedAt: null,
				completedAt: null,
			});
			const firstRaw = storage.getItem(FIRST_LESSON_STORAGE_KEY);
			assert.ok(firstRaw);
			assert.deepEqual(Object.keys(JSON.parse(firstRaw) as Record<string, unknown>), [
				"format",
				"version",
				"openedAt",
				"startedAt",
				"completedAt",
			]);
			assert.deepEqual(storage.writeKeys, [FIRST_LESSON_STORAGE_KEY]);

			// 第二个标签页 / 后续首页挂载不能改写第一个打开时间。
			clock.set(20_000);
			await act(async () => {
				root2.render(<OpenedProbe />);
			});
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), firstRaw);
			assert.deepEqual(storage.writeKeys, [FIRST_LESSON_STORAGE_KEY]);
			await act(async () => {
				root2.unmount();
			});
			await act(async () => {
				root.unmount();
			});
			clock.set(30_000);
			const remount = createRoot(host);
			try {
				await act(async () => {
					remount.render(<OpenedProbe />);
				});
				assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), firstRaw);
				assert.deepEqual(storage.writeKeys, [FIRST_LESSON_STORAGE_KEY]);
			} finally {
				await act(async () => {
					remount.unmount();
				});
			}
		} finally {
			clock.restore();
			await safeUnmount(root);
			await safeUnmount(root2);
			host.remove();
			host2.remove();
		}
	});

	it("隐藏标签等待真实可见再记录，卸载后不写入", async () => {
		const storage = new MemoryStorage();
		const env = setupDom(storage, "hidden");
		const clock = installClock(40_000);
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<OpenedProbe />);
			});
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), null);

			env.setVisibility("visible");
			await act(async () => {
				document.dispatchEvent(new Event("visibilitychange"));
			});
			assert.equal(recordText(storage).openedAt, 40_000);
		} finally {
			await safeUnmount(root);
			clock.restore();
			host.remove();
		}

		// 隐藏挂载后立刻卸载：之后即使变为可见也不能写入。
		const storage2 = new MemoryStorage();
		const env2 = setupDom(storage2, "hidden");
		const host2 = document.createElement("div");
		document.body.append(host2);
		const root2 = createRoot(host2);
		try {
			await act(async () => {
				root2.render(<OpenedProbe />);
			});
			await act(async () => {
				root2.unmount();
			});
			env2.setVisibility("visible");
			await act(async () => {
				document.dispatchEvent(new Event("visibilitychange"));
			});
			assert.equal(storage2.getItem(FIRST_LESSON_STORAGE_KEY), null);
		} finally {
			host2.remove();
		}
	});

	it("不覆盖被篡改记录，也不把旧版示范进度当作新的首次打开", async () => {
		const storage = new MemoryStorage();
		const tampered = JSON.stringify({
			format: FIRST_LESSON_FORMAT,
			version: FIRST_LESSON_VERSION,
			openedAt: 500,
			startedAt: 500,
			completedAt: null,
			answer: "a",
		});
		storage.setItem(FIRST_LESSON_STORAGE_KEY, tampered);
		setupDom(storage, "visible");
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(<OpenedProbe />);
			});
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), tampered);
		} finally {
			await act(async () => {
				root.unmount();
			});
			host.remove();
		}

		const legacyStorage = new MemoryStorage();
		writeOldPracticedDemo(legacyStorage);
		setupDom(legacyStorage, "visible");
		const legacyHost = document.createElement("div");
		document.body.append(legacyHost);
		const legacyRoot = createRoot(legacyHost);
		try {
			await act(async () => {
				legacyRoot.render(<OpenedProbe />);
			});
			assert.equal(legacyStorage.getItem(FIRST_LESSON_STORAGE_KEY), null);
		} finally {
			await act(async () => {
				legacyRoot.unmount();
			});
			legacyHost.remove();
		}
	});
});

describe("DemoLesson 私人模式接入、公开隔离、清空与折叠展示", () => {
	it("真实可见开始计时；三题全部提交（无论正误与提示）才记首次完成；重练、刷新不改首时间", async () => {
		const storage = new MemoryStorage();
		const env = setupDom(storage, "visible");
		const clock = installClock(10_000);
		const originalFetch = globalThis.fetch;
		let fetchCalls = 0;
		globalThis.fetch = (async () => {
			fetchCalls++;
			throw new Error("示范课首课记录不得发网络请求");
		}) as typeof fetch;
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<DemoLesson
						initialStep="practice"
						homeHref="/"
						coursesHref="/courses"
						showHeader
					/>,
				);
			});
			assert.deepEqual(recordText(storage), {
				format: FIRST_LESSON_FORMAT,
				version: FIRST_LESSON_VERSION,
				openedAt: 10_000,
				startedAt: 10_000,
				completedAt: null,
			});

			// 第 1 题看提示并答错；第 2 题答错：不足 3 题不记完成。
			clock.set(11_000);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q1-hint-btn"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q1-option-d"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q1-submit"]')?.click();
			});
			assert.equal(recordText(storage).completedAt, null);

			clock.set(12_000);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q2-option-d"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q2-submit"]')?.click();
			});
			assert.equal(recordText(storage).completedAt, null);

			// 第 3 题提交后（即使全错、看过提示）记首次完成。
			clock.set(13_000);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q3-option-a"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-q-q3-submit"]')?.click();
			});
			assert.deepEqual(recordText(storage), {
				format: FIRST_LESSON_FORMAT,
				version: FIRST_LESSON_VERSION,
				openedAt: 10_000,
				startedAt: 10_000,
				completedAt: 13_000,
			});

			// 摘要下面出现折叠次要入口，文案区分首次体验与知识掌握。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-summary"]')?.click();
			});
			const details = host.querySelector<HTMLDetailsElement>('[data-testid="first-lesson-record"]');
			assert.ok(details);
			assert.match(details.textContent ?? "", /本机首课记录/);
			assert.match(details.textContent ?? "", /本浏览器首次体验的时间，不代表知识掌握/);
			const status = host.querySelector('[data-testid="first-lesson-status"]');
			assert.equal(status?.getAttribute("data-status"), "completed");
			assert.match(status?.textContent ?? "", /首次打开/);
			assert.match(status?.textContent ?? "", /首次完成/);
			assert.match(status?.textContent ?? "", /首节开始到完成/);
			assert.doesNotMatch(details.textContent ?? "", /已掌握/);

			// 手动下载：仅包含严格契约字段的脱敏 JSON，无上传。
			const capture = installDownloadCapture(env.dom);
			try {
				details.open = true;
				await act(async () => {
					host.querySelector<HTMLButtonElement>('[data-testid="first-lesson-download"]')?.click();
				});
				assert.equal(capture.downloads.length, 1);
				assert.equal(capture.downloads[0]!.filename, FIRST_LESSON_EXPORT_FILENAME);
				const exported = JSON.parse(await capture.downloads[0]!.blob.text()) as Record<string, unknown>;
				assert.deepEqual(exported, {
					format: "huoran-first-lesson",
					version: 1,
					openedAt: 10_000,
					startedAt: 10_000,
					completedAt: 13_000,
				});
				assert.deepEqual(Object.keys(exported), [
					"format",
					"version",
					"openedAt",
					"startedAt",
					"completedAt",
				]);
			} finally {
				capture.restore();
			}

			// 再来一次并重做三题：不修改首次完成时间。
			clock.set(20_000);
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-restart-lesson"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-step-tab-practice"]')?.click();
			});
			for (const [qid, opt, at] of [
				["q1", "a", 21_000],
				["q2", "b", 22_000],
				["q3", "b", 23_000],
			] as const) {
				clock.set(at);
				await act(async () => {
					host.querySelector<HTMLButtonElement>(`[data-testid="demo-q-${qid}-option-${opt}"]`)?.click();
				});
				await act(async () => {
					host.querySelector<HTMLButtonElement>(`[data-testid="demo-q-${qid}-submit"]`)?.click();
				});
			}
			assert.equal(recordText(storage).completedAt, 13_000);

			// 模拟刷新 / 重开摘要：首时间完全保持不变。
			const beforeReload = storage.getItem(FIRST_LESSON_STORAGE_KEY);
			await act(async () => {
				root.unmount();
			});
			clock.set(30_000);
			const reloadHost = document.createElement("div");
			document.body.append(reloadHost);
			const reloadRoot = createRoot(reloadHost);
			try {
				await act(async () => {
					reloadRoot.render(
						<DemoLesson
							initialStep="summary"
							homeHref="/"
							coursesHref="/courses"
							showHeader
						/>,
					);
				});
				assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), beforeReload);
				assert.equal(
					reloadHost.querySelector('[data-testid="first-lesson-status"]')?.getAttribute("data-status"),
					"completed",
				);
			} finally {
				await act(async () => {
					reloadRoot.unmount();
				});
				reloadHost.remove();
			}
			assert.equal(fetchCalls, 0);
		} finally {
			globalThis.fetch = originalFetch;
			clock.restore();
			await safeUnmount(root);
			host.remove();
		}
	});

	it("URL 直达 summary 只开始计时，不伪造完成；刷新恢复 3/3 且无完成时间也不补写", async () => {
		const storage = new MemoryStorage();
		setupDom(storage, "visible");
		const clock = installClock(50_000);
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<DemoLesson
						initialStep="summary"
						homeHref="/"
						coursesHref="/courses"
						showHeader
					/>,
				);
			});
			assert.deepEqual(recordText(storage), {
				format: FIRST_LESSON_FORMAT,
				version: FIRST_LESSON_VERSION,
				openedAt: 50_000,
				startedAt: 50_000,
				completedAt: null,
			});
			const status = host.querySelector('[data-testid="first-lesson-status"]');
			assert.equal(status?.getAttribute("data-status"), "started");
			assert.match(status?.textContent ?? "", /未完成/);
			assert.match(status?.textContent ?? "", /尚未提交全部 3 题/);
			const download = host.querySelector<HTMLButtonElement>('[data-testid="first-lesson-download"]');
			assert.ok(download, "已开始但未完成的记录可手动导出，completedAt 为 null");

			// 直达 summary 且本地演示状态已恢复 3/3，但首课记录仍缺少 completedAt：刷新不得补造完成时间。
			await act(async () => {
				root.unmount();
			});
			storage.setItem(
				FIRST_LESSON_STORAGE_KEY,
				JSON.stringify({
					format: FIRST_LESSON_FORMAT,
					version: FIRST_LESSON_VERSION,
					openedAt: 40_000,
					startedAt: 45_000,
					completedAt: null,
				}),
			);
			writeOldPracticedDemo(storage);
			clock.set(60_000);
			const restoredHost = document.createElement("div");
			document.body.append(restoredHost);
			const restoredRoot = createRoot(restoredHost);
			try {
				await act(async () => {
					restoredRoot.render(
						<DemoLesson
							initialStep="summary"
							homeHref="/"
							coursesHref="/courses"
							showHeader
						/>,
					);
				});
				const restored = recordText(storage);
				assert.equal(restored.openedAt, 40_000);
				assert.equal(restored.startedAt, 45_000);
				assert.equal(restored.completedAt, null);
				assert.equal(
					restoredHost.querySelector('[data-testid="first-lesson-status"]')?.getAttribute("data-status"),
					"started",
				);
			} finally {
				await act(async () => {
					restoredRoot.unmount();
				});
				restoredHost.remove();
			}
		} finally {
			clock.restore();
			await safeUnmount(root);
			host.remove();
		}
	});

	it("旧版已练过的进度显示为旧历史且不导出；清空本地数据同时清除计时且不立即重建", async () => {
		const storage = new MemoryStorage();
		setupDom(storage, "visible");
		const clock = installClock(70_000);
		writeOldPracticedDemo(storage);
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<DemoLesson
						initialStep="summary"
						homeHref="/"
						coursesHref="/courses"
						showHeader
					/>,
				);
			});
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), null);
			const details = host.querySelector('[data-testid="first-lesson-record"]');
			assert.ok(details);
			const status = host.querySelector('[data-testid="first-lesson-status"]');
			assert.match(status?.textContent ?? "", /旧版示范练习记录/);
			assert.match(status?.textContent ?? "", /不导出/);
			assert.equal(host.querySelector('[data-testid="first-lesson-download"]'), null);
			assert.doesNotMatch(details.textContent ?? "", /已掌握/);

			// 清空本地示范数据同时删除首课计时键，且重置后不立即重建。
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-trigger"]')?.click();
			});
			await act(async () => {
				host.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-accept"]')?.click();
			});
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), null);
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), null);
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 10));
			});
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), null);
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), null);

			// 清空后重新打开页面：从新的首次打开重新计时。
			await act(async () => {
				root.unmount();
			});
			clock.set(80_000);
			const freshHost = document.createElement("div");
			document.body.append(freshHost);
			const freshRoot = createRoot(freshHost);
			try {
				await act(async () => {
					freshRoot.render(
						<DemoLesson
							initialStep="summary"
							homeHref="/"
							coursesHref="/courses"
							showHeader
						/>,
					);
				});
				assert.deepEqual(recordText(storage), {
					format: FIRST_LESSON_FORMAT,
					version: FIRST_LESSON_VERSION,
					openedAt: 80_000,
					startedAt: 80_000,
					completedAt: null,
				});
			} finally {
				await act(async () => {
					freshRoot.unmount();
				});
				freshHost.remove();
			}
		} finally {
			clock.restore();
			await safeUnmount(root);
			host.remove();
		}
	});

	it("公开模式不启用记录、不展示入口、不读写首课键；清空可清理遗留计时", async () => {
		const storage = new MemoryStorage();
		setupDom(storage, "visible");
		const clock = installClock(90_000);
		const host = document.createElement("div");
		document.body.append(host);
		const root = createRoot(host);
		try {
			await act(async () => {
				root.render(
					<DemoLesson
						initialStep="summary"
						showHeader={false}
						homeHref={null}
						coursesHref={null}
					/>,
				);
			});
			assert.equal(storage.countReads(FIRST_LESSON_STORAGE_KEY), 0);
			assert.equal(storage.countWrites(FIRST_LESSON_STORAGE_KEY), 0);
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), null);
			assert.equal(host.querySelector('[data-testid="first-lesson-record"]'), null);
			assert.doesNotMatch(host.textContent ?? "", /本机首课记录/);
		} finally {
			await safeUnmount(root);
		}

		// 已存在的首课计时在公开页挂载时不被改写；显式清空本地示范数据时一并清理。
		const legacy = JSON.stringify({
			format: FIRST_LESSON_FORMAT,
			version: FIRST_LESSON_VERSION,
			openedAt: 55_000,
			startedAt: 56_000,
			completedAt: null,
		});
		storage.setItem(FIRST_LESSON_STORAGE_KEY, legacy);
		writeLocalDemoState(storage, createInitialDemoState("practice"));
		const host2 = document.createElement("div");
		document.body.append(host2);
		const root2 = createRoot(host2);
		try {
			await act(async () => {
				root2.render(
					<DemoLesson
						initialStep="summary"
						showHeader={false}
						homeHref={null}
						coursesHref={null}
					/>,
				);
			});
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), legacy);
			await act(async () => {
				host2.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-trigger"]')?.click();
			});
			await act(async () => {
				host2.querySelector<HTMLButtonElement>('[data-testid="demo-clear-local-accept"]')?.click();
			});
			assert.equal(storage.getItem(DEMO_STORAGE_KEY), null);
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), null);
		} finally {
			clock.restore();
			await act(async () => {
				root2.unmount();
			});
			host2.remove();
			host.remove();
		}
	});

	it("存储被限、只读、篡改与时钟回退均保守展示且不提供导出", async () => {
		// 存储全部抛错：不崩溃，展示不可用且无下载。
		const failingHost = document.createElement("div");
		document.body.append(failingHost);
		setupDom(new FailingStorage(), "visible");
		const failingRoot = createRoot(failingHost);
		try {
			await act(async () => {
				failingRoot.render(
					<DemoLesson
						initialStep="summary"
						homeHref="/"
						coursesHref="/courses"
						showHeader
					/>,
				);
			});
			const status = failingHost.querySelector('[data-testid="first-lesson-status"]');
			assert.match(status?.textContent ?? "", /本机存储不可用/);
			assert.match(status?.textContent ?? "", /不导出/);
			assert.equal(failingHost.querySelector('[data-testid="first-lesson-download"]'), null);
		} finally {
			await act(async () => {
				failingRoot.unmount();
			});
			failingHost.remove();
		}

		// 只读存储：getItem 正常但 setItem 抛错，不产生可导出记录。
		const backing = new MemoryStorage();
		const readOnly: StorageLike = {
			getItem: (key) => backing.getItem(key),
			setItem: () => {
				throw new Error("blocked");
			},
			removeItem: (key) => backing.removeItem(key),
		};
		const readOnlyHost = document.createElement("div");
		document.body.append(readOnlyHost);
		setupDom(readOnly, "visible");
		const readOnlyRoot = createRoot(readOnlyHost);
		try {
			await act(async () => {
				readOnlyRoot.render(
					<DemoLesson
						initialStep="summary"
						homeHref="/"
						coursesHref="/courses"
						showHeader
					/>,
				);
			});
			assert.equal(backing.getItem(FIRST_LESSON_STORAGE_KEY), null);
			const status = readOnlyHost.querySelector('[data-testid="first-lesson-status"]');
			assert.match(status?.textContent ?? "", /本机存储不可用/);
			assert.equal(readOnlyHost.querySelector('[data-testid="first-lesson-download"]'), null);
		} finally {
			await act(async () => {
				readOnlyRoot.unmount();
			});
			readOnlyHost.remove();
		}

		// 篡改记录：不覆盖、不导出。
		const storage = new MemoryStorage();
		const tampered = JSON.stringify({
			format: FIRST_LESSON_FORMAT,
			version: FIRST_LESSON_VERSION,
			openedAt: 5_000,
			startedAt: 4_000,
			completedAt: null,
		});
		storage.setItem(FIRST_LESSON_STORAGE_KEY, tampered);
		const tamperedHost = document.createElement("div");
		document.body.append(tamperedHost);
		setupDom(storage, "visible");
		const clock = installClock(10_000);
		const tamperedRoot = createRoot(tamperedHost);
		try {
			await act(async () => {
				tamperedRoot.render(
					<DemoLesson
						initialStep="summary"
						homeHref="/"
						coursesHref="/courses"
						showHeader
					/>,
				);
			});
			assert.equal(storage.getItem(FIRST_LESSON_STORAGE_KEY), tampered);
			const status = tamperedHost.querySelector('[data-testid="first-lesson-status"]');
			assert.match(status?.textContent ?? "", /异常或已被改动/);
			assert.match(status?.textContent ?? "", /不导出/);
			assert.equal(tamperedHost.querySelector('[data-testid="first-lesson-download"]'), null);
		} finally {
			clock.restore();
			await act(async () => {
				tamperedRoot.unmount();
			});
			tamperedHost.remove();
		}

		// 时钟回退：首页先记录 openedAt，进入示范课时当前时间更早，标记不可核验且不写 startedAt。
		const rollbackStorage = new MemoryStorage();
		recordFirstLessonOpened(rollbackStorage, 20_000);
		const rollbackHost = document.createElement("div");
		document.body.append(rollbackHost);
		setupDom(rollbackStorage, "visible");
		const rollbackClock = installClock(19_000);
		const rollbackRoot = createRoot(rollbackHost);
		try {
			await act(async () => {
				rollbackRoot.render(
					<DemoLesson
						initialStep="summary"
						homeHref="/"
						coursesHref="/courses"
						showHeader
					/>,
				);
			});
			assert.equal(rollbackStorage.getItem(FIRST_LESSON_STORAGE_KEY), JSON.stringify({
				format: FIRST_LESSON_FORMAT,
				version: FIRST_LESSON_VERSION,
				openedAt: 20_000,
				startedAt: null,
				completedAt: null,
				invalidated: "clock_rollback",
			}));
			const status = rollbackHost.querySelector('[data-testid="first-lesson-status"]');
			assert.match(status?.textContent ?? "", /系统时间发生回退/);
			assert.match(status?.textContent ?? "", /不导出/);
			assert.equal(rollbackHost.querySelector('[data-testid="first-lesson-download"]'), null);
		} finally {
			rollbackClock.restore();
			await act(async () => {
				rollbackRoot.unmount();
			});
			rollbackHost.remove();
		}
	});

	it("SSR 首屏不读写本机存储，私人模式含折叠入口，公开模式不含入口", () => {
		const storage = new MemoryStorage();
		setupDom(storage, "visible");
		const privateHtml = renderToStaticMarkup(
			<DemoLesson initialStep="summary" homeHref="/" coursesHref="/courses" showHeader />,
		);
		assert.match(privateHtml, /本机首课记录/);
		assert.match(privateHtml, /正在读取本机记录/);
		assert.equal(storage.readKeys.length, 0);
		assert.equal(storage.writeKeys.length, 0);

		const publicHtml = renderToStaticMarkup(
			<DemoLesson initialStep="summary" showHeader={false} homeHref={null} coursesHref={null} />,
		);
		assert.doesNotMatch(publicHtml, /本机首课记录/);
		assert.equal(storage.readKeys.length, 0);
		assert.equal(storage.writeKeys.length, 0);
	});
});
