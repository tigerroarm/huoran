/**
 * 普通聊天 Markdown 的站内学习路径：仅完整、已校验的 `/courses` / `/review`
 * 链接渲染为同 tab 的普通 <a>；外链、宿主纯展示与安全校验保持原流程。
 */
import React, { type ReactNode } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MessageResponse, ToolContentResponse } from "../components/ai-elements/message.tsx";
import { HostMarkdown } from "../components/host-markdown.tsx";
import { PassiveMarkdown } from "../components/passive-markdown.tsx";
import { allowedStudyHref } from "../components/ai-elements/study-link.tsx";
import { validStudyDate } from "../src/core/index.ts";

function documentFor(node: ReactNode): Document {
	return parseHTML(`<html><body>${renderToStaticMarkup(<>{node}</>)}</body></html>`).document;
}

function chat(markdown: string, props: Partial<React.ComponentProps<typeof MessageResponse>> = {}): Document {
	return documentFor(<MessageResponse mode="static" {...props}>{markdown}</MessageResponse>);
}

describe("核心入口的日期校验", () => {
	it("接受合法自然日并拒绝自动进位或格式错误的日期", () => {
		for (const value of ["2024-02-29", "2027-01-20"]) assert.equal(validStudyDate(value), true, value);
		for (const value of ["2027-02-29", "2026-02-30", "2027-1-01", "2027-01-20 ", "0000-01-01"]) {
			assert.equal(validStudyDate(value), false, value);
		}
	});
});

describe("allowedStudyHref", () => {
	const valid = [
		"/courses",
		"/review",
		"/courses?id=course_calc-01",
		"/courses?id=5f72ece0-0d7f-4509-b327-d6364777ace3",
		`/courses?id=${"a".repeat(128)}`,
		"/courses?id=course_calc-01&examDate=2027-01-20",
		"/courses?examDate=2027-01-20&id=course-a",
		"/courses?id=course-a&examDate=2028-02-29",
		"/review?question=5f72ece0-0d7f-4509-b327-d6364777ace3&minutes=10",
		"/review?question=q-1&topic=topic_1&minutes=1",
		"/review?minutes=480&course=course-b&topic=topic-a&question=question_b",
		"/review?course=course-b",
		"/review?question=q_1",
		"/review?topic=topic-1",
		"/review?minutes=25",
	];
	for (const href of valid) {
		it(`accepts ${href}`, () => {
			assert.equal(allowedStudyHref(href), href);
		});
	}

	const invalid: Record<string, string[]> = {
		"absolute/external": [
			"https://example.com/review",
			"http://localhost:3000/courses",
			"https://huoran.local/review",
			"mailto:user@example.com",
			"tel:+100",
		],
		"dangerous protocol": ["javascript:alert(1)", "data:text/html,<b>x</b>", "vbscript:msgbox(1)"],
		"protocol-relative / backslash / relative": [
			"//example.com/review",
			"///example.com/courses",
			"/review\\evil",
			"/review?topic=a\\b",
			"\\evil.com/review",
			"review?topic=a",
			"./review",
			"../review",
			"/%5Cevil",
		],
		"dot paths": [
			"/review/../review",
			"/./review",
			"/./courses",
			"/review/./courses",
			"/courses/../review",
			"/review/%2e%2e/courses",
		],
		"other routes / paths": [
			"/",
			"/atlas",
			"/classroom",
			"/review/",
			"/courses/extra",
			"/Review",
			"/Courses",
			"",
		],
		"unknown params / implicit exam": [
			"/review?mode=exam&course=c",
			"/review?mode=exam",
			"/review?exam=exam-1&course=c",
			"/review?minutes=10&foo=bar",
			"/courses?topic=topic-1",
			"/courses?id=course-1&topic=topic-1",
			"/review?id=course-1",
		],
		"duplicate params": [
			"/review?question=q-1&question=q-2",
			"/review?topic=topic-1&topic=topic-2",
			"/review?minutes=10&minutes=20",
			"/review?course=c-1&course=c-2",
			"/courses?id=course-1&id=course-2",
			"/review?%71uestion=q-1&question=q-2",
		],
		"invalid minutes": [
			"/review?minutes=0",
			"/review?minutes=-1",
			"/review?minutes=481",
			"/review?minutes=10.5",
			"/review?minutes=1e2",
			"/review?minutes=010",
			"/review?minutes=",
			"/review?minutes=abc",
			"/review?minutes=99999999999999999999",
		],
		"invalid ids": [
			"/courses?id=",
			"/courses?id=a/b",
			"/courses?id=a.b",
			"/courses?id=a%20b",
			`/courses?id=${"a".repeat(129)}`,
			"/review?topic=topic%2F1",
			"/review?question=q%201",
			"/review?course=c%2E1",
			"/review?question=",
		],
		"invalid exam date links": [
			"/courses?examDate=2027-01-20",
			"/courses?id=course-a&examDate=",
			"/courses?id=course-a&examDate=2026-02-30",
			"/courses?id=course-a&examDate=2027-02-29",
			"/courses?id=course-a&examDate=2027-13-01",
			"/courses?id=course-a&examDate=2027-00-10",
			"/courses?id=course-a&examDate=2027-1-01",
			"/courses?id=course-a&examDate=2027-01-1",
			"/courses?id=course-a&examDate=0000-01-01",
			"/courses?id=course-a&examDate=2027-01-20T00:00:00",
			"/courses?id=course-a&examDate=2027-01-20%20",
			"/courses?id=course-a&examDate=2027-01-20&examDate=2027-01-21",
			"/courses?id=course-a&id=course-b&examDate=2027-01-20",
			"/courses?id=course-a&examDate=2027-01-20&foo=bar",
			"/courses?id=course-a&examDate=2027-01-20#frag",
			"/review?course=course-a&examDate=2027-01-20",
		],
		"malformed query/fragment": [
			"/review?",
			"/courses?",
			"/review?topic=topic-1&",
			"/review?topic=topic-1&&minutes=10",
			"/review?topic=topic-1#frag",
			"/review#frag",
			"/courses?id=course-1#",
		],
	};
	for (const [name, values] of Object.entries(invalid)) {
		it(`rejects ${name}`, () => {
			for (const href of values) assert.equal(allowedStudyHref(href), null, href);
		});
	}

	it("rejects missing or non-string values", () => {
		for (const value of [undefined, null, 42, {}, []]) {
			assert.equal(allowedStudyHref(value as never), null);
		}
	});
});

describe("MessageResponse 普通聊天站内学习链接", () => {
	it("直接链接、多个参数顺序与边界分钟数都渲染为同 tab 普通链接", () => {
		const cases: Array<[string, string]> = [
			["/review", "复习"],
			["/courses", "课程"],
			["/courses?id=course_calc-01", "课程详情"],
			["/review?question=5f72ece0-0d7f-4509-b327-d6364777ace3&minutes=10", "今日计划"],
			["/review?course=course-b&minutes=480&topic=topic_1&question=q-1", "完整计划"],
			["/review?topic=topic_chain&minutes=1", "边界分钟"],
			["/courses?id=course-a&examDate=2027-01-20", "核对考试日期"],
		];
		for (const [href, text] of cases) {
			const doc = chat(`[${text}](${href})`);
			const link = doc.querySelector("a")!;
			assert.ok(link, href);
			assert.equal(link.getAttribute("href"), href);
			assert.equal(link.getAttribute("target"), null);
			assert.equal(link.getAttribute("rel"), null);
			assert.equal(link.getAttribute("data-streamdown"), "link");
			assert.equal(link.getAttribute("data-incomplete"), "false");
			assert.equal(link.getAttribute("data-lh-study-link"), null);
			assert.match(link.getAttribute("class")!, /wrap-anywhere/);
			assert.match(link.getAttribute("class")!, /font-medium text-primary underline/);
			assert.equal(link.textContent, text);
			assert.equal(doc.querySelector("button"), null);
		}
	});

	it("表格内的安全链接同样是普通链接，并保留表格与复制入口", () => {
		const md = [
			"| 任务 | 链接 |",
			"| --- | --- |",
			"| 今日 | [复习](/review?topic=topic-a&minutes=10) |",
			"| 课程 | [课程](/courses?id=course-a) |",
		].join("\n");
		const doc = chat(md);
		const links = [...doc.querySelectorAll("table td a")];
		assert.deepEqual(links.map((link) => link.getAttribute("href")), [
			"/review?topic=topic-a&minutes=10",
			"/courses?id=course-a",
		]);
		for (const link of links) {
			assert.equal(link.getAttribute("target"), null);
			assert.equal(link.getAttribute("rel"), null);
		}
		assert.equal(doc.querySelectorAll("table").length, 1);
		assert.ok(doc.querySelector('[data-testid="md-copy"]'));
	});

	it("静态与流式渲染保持一致的普通链接，未完成的链接仍走原流程", () => {
		const md = "先看 [今日计划](/review?question=q-1&minutes=10) 和 [课程](/courses?id=course-a)。";
		const staticDoc = chat(md);
		const streamingDoc = documentFor(<MessageResponse streaming>{md}</MessageResponse>);
		assert.deepEqual(
			[...streamingDoc.querySelectorAll("a")].map((link) => link.outerHTML),
			[...staticDoc.querySelectorAll("a")].map((link) => link.outerHTML),
		);
		for (const link of streamingDoc.querySelectorAll("a")) {
			assert.equal(link.getAttribute("target"), null);
			assert.equal(link.getAttribute("rel"), null);
		}
		const partial = documentFor(
			<MessageResponse streaming>{"正在生成 [计划](/review?topic=topic-a&minutes=10"}</MessageResponse>,
		);
		assert.equal(partial.querySelector("a"), null);
		assert.ok(partial.body.textContent?.includes("[blocked]"));
		assert.equal(partial.querySelector("[data-lh-study-link]"), null);
	});

	it("普通外链仍走外部确认按钮，不变成站内锚点", () => {
		const doc = chat("[官网](https://example.com/paper)");
		const link = doc.querySelector('[data-streamdown="link"]')!;
		assert.equal(link.tagName, "BUTTON");
		assert.equal(link.getAttribute("data-href"), "https://example.com/paper");
		assert.equal(doc.querySelector("a"), null);

		const disabled = chat("[官网](https://example.com/paper)", { linkSafety: { enabled: false } });
		const anchor = disabled.querySelector("a")!;
		assert.equal(anchor.getAttribute("href"), "https://example.com/paper");
		assert.equal(anchor.getAttribute("target"), "_blank");
		assert.equal(anchor.getAttribute("rel"), "noopener noreferrer");
	});

	it("危险协议、反斜线、协议相对与点路径不放行", () => {
		const cases = [
			"[危险协议](javascript:alert(1))",
			"[数据协议](data:text/html,<b>x</b>)",
			String.raw`[反斜线](/review\evil)`,
			"[协议相对](//example.com/review)",
			"[点路径](/review/../review)",
			"[点路径二](/./courses)",
			"[未知路由](/atlas)",
		];
		for (const md of cases) {
			const doc = chat(md);
			assert.equal(doc.querySelector("a"), null, md);
		}
		const dotPath = chat("[点路径](/review/../review)").querySelector('[data-streamdown="link"]')!;
		assert.equal(dotPath.tagName, "BUTTON", "被 harden 规范化后的点路径仍走原外部确认流程");
		const unsafe = chat("[危险协议](javascript:alert(1))");
		assert.equal(unsafe.querySelector('[data-href^="javascript"]'), null);
		assert.match(unsafe.body.textContent ?? "", /\[blocked\]/);
	});

	it("重复、越界、未知参数与隐式考试参数都不放行", () => {
		const cases = [
			"[重复题目](/review?question=q-1&question=q-2)",
			"[重复分钟](/review?minutes=10&minutes=20)",
			"[越界分钟](/review?minutes=481)",
			"[零分钟](/review?minutes=0)",
			"[非法分钟](/review?minutes=10.5)",
			"[未知参数](/review?minutes=10&topic=topic-1&foo=bar)",
			"[隐式考试](/review?mode=exam&course=course-a)",
			"[考试编号](/review?exam=exam-1&course=course-a)",
			"[课程重复](/courses?id=course-a&id=course-b)",
			"[课程未知参数](/courses?id=course-a&topic=topic-1)",
			"[非法考试日期](/courses?id=course-a&examDate=2026-02-30)",
			"[重复考试日期](/courses?id=course-a&examDate=2027-01-20&examDate=2027-01-21)",
			"[缺少课程编号](/courses?examDate=2027-01-20)",
			"[考试日期未知参数](/courses?id=course-a&examDate=2027-01-20&foo=bar)",
		];
		for (const md of cases) {
			assert.equal(chat(md).querySelector("a"), null, md);
		}
	});

	it("HostMarkdown 消费者继续沿用纯展示宿主链路，显式组件覆盖不被替换", () => {
		const host = documentFor(<HostMarkdown text={"[复习](/review?question=q-1&minutes=10)"} />);
		const hostLink = host.querySelector("a")!;
		assert.equal(hostLink.getAttribute("href"), "/review?question=q-1&minutes=10");
		assert.equal(hostLink.getAttribute("target"), "_blank");
		assert.equal(hostLink.getAttribute("rel"), "noopener noreferrer");
		assert.equal(hostLink.getAttribute("data-lh-study-link"), null);
		assert.equal(host.querySelector("button, [role='button']"), null);

		const passive = documentFor(<PassiveMarkdown markdown={"[课程](/courses?id=course-a)"} />);
		assert.equal(passive.querySelector("a"), null);
		assert.equal(passive.querySelector("button"), null);
		assert.equal(passive.body.textContent, "课程");

		const tool = documentFor(
			<ToolContentResponse mode="static">{"[课程](/courses?id=course-a)"}</ToolContentResponse>,
		);
		assert.equal(tool.querySelector("a")?.getAttribute("href"), "/courses?id=course-a");
		assert.equal(tool.querySelector("a")?.getAttribute("target"), null);
	});

	it("代码、数学与插件覆盖继续使用既有渲染结果", () => {
		const doc = chat("`/review?topic=t1`\n\n$$\nx^2\n$$\n\n```js\nconst x = 1;\n```");
		assert.equal(doc.querySelector("a"), null);
		assert.equal(doc.querySelector('[data-streamdown="inline-code"]')?.textContent, "/review?topic=t1");
		assert.ok(doc.querySelector(".katex-display"));
		assert.ok(doc.querySelector('[data-streamdown="code-block-body"]'));
	});
});
