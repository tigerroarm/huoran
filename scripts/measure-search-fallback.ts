#!/usr/bin/env tsx
/**
 * 免费搜索后备链的真实网络测量脚本（不涉及密钥/账号/私有数据）。
 *
 * 边界与安全：
 * - 不读取环境变量、密钥文件或用户资料；只使用下方固定的公开知识查询样本
 *   （不包含任何个人、课程或私密信息）。
 * - 默认只打印说明、环境提示和样本列表，不发起任何网络请求；必须由使用者
 *   显式传入 --run 才会请求固定的公开搜索端点（DuckDuckGo Lite / Bing RSS /
 *   中文维基百科）。
 * - 只测量本次运行网络下的实际结果。运行网络的地区、运营商与网络策略未知，
 *   因此不能据此得出中国大陆网络可达性或成功率结论，脚本也不做任何此类推断。
 *
 * 用法：
 *   ./node_modules/.bin/tsx scripts/measure-search-fallback.ts
 *   ./node_modules/.bin/tsx scripts/measure-search-fallback.ts --run
 */
import { pathToFileURL } from "node:url";
import { freeSearchProvider } from "../src/server/search-fallback.ts";

/** 公开、无敏感信息的固定测量样本。 */
export const PUBLIC_SCENARIOS = [
	{ id: "boiling-point", query: "水的沸点 标准大气压" },
	{ id: "photosynthesis", query: "光合作用 光反应 暗反应" },
	{ id: "array-map", query: "JavaScript Array.prototype.map documentation" },
] as const;

export const NETWORK_ENV_DISCLAIMER =
	"注意：运行网络的地区/运营商环境未知；本脚本结果不能用于推断中国大陆网络可达性或成功率。";

type SourceName = "DuckDuckGo" | "Bing RSS" | "中文维基百科";

export interface MeasurementOutcome {
	scenarioId: string;
	query: string;
	outcome: "ok" | "empty" | "error";
	hitCount: number;
	answeredBy: SourceName | "none";
	attempted: string[];
	durationMs: number;
	error?: string;
}

function sourceNameForHost(host: string): string {
	if (host === "lite.duckduckgo.com") return "DuckDuckGo";
	if (host === "www.bing.com") return "Bing RSS";
	if (host === "zh.wikipedia.org") return "中文维基百科";
	return host;
}

export async function measureScenarios(
	scenarios: ReadonlyArray<{ id: string; query: string }> = PUBLIC_SCENARIOS,
	fetchImpl: typeof fetch = fetch,
): Promise<MeasurementOutcome[]> {
	const results: MeasurementOutcome[] = [];
	for (const scenario of scenarios) {
		const attempted: string[] = [];
		const countingFetch: typeof fetch = async (input, init) => {
			const url = typeof input === "string" || input instanceof URL ? input : input.url;
			const source = sourceNameForHost(new URL(String(url)).hostname);
			attempted.push(source);
			return fetchImpl(input, init);
		};
		const provider = freeSearchProvider(countingFetch, { fallback: true });
		const startedAt = performance.now();
		try {
			const hits = await provider.search(scenario.query, 5);
			const durationMs = Math.round(performance.now() - startedAt);
			if (hits.length === 0) {
				results.push({
					scenarioId: scenario.id,
					query: scenario.query,
					outcome: "empty",
					hitCount: 0,
					answeredBy: "none",
					attempted,
					durationMs,
				});
			} else {
				const last = attempted.at(-1);
				results.push({
					scenarioId: scenario.id,
					query: scenario.query,
					outcome: "ok",
					hitCount: hits.length,
					answeredBy: last === "DuckDuckGo" || last === "Bing RSS" || last === "中文维基百科" ? last : "none",
					attempted,
					durationMs,
				});
			}
		} catch (error) {
			const durationMs = Math.round(performance.now() - startedAt);
			results.push({
				scenarioId: scenario.id,
				query: scenario.query,
				outcome: "error",
				hitCount: 0,
				answeredBy: "none",
				attempted,
				durationMs,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return results;
}

function printUsage(): void {
	console.log("免费搜索后备链测量脚本（不涉及密钥/账号/私有数据）");
	console.log(NETWORK_ENV_DISCLAIMER);
	console.log("");
	console.log("默认不联网。如需在显式授权后测量当前网络，运行：");
	console.log("  ./node_modules/.bin/tsx scripts/measure-search-fallback.ts --run");
	console.log("");
	console.log("公开样本：");
	for (const scenario of PUBLIC_SCENARIOS) console.log(`  - ${scenario.id}: ${scenario.query}`);
	console.log("");
	console.log("说明：仅发送以上固定公开查询到 DuckDuckGo Lite / Bing RSS / 中文维基百科，不读取密钥或环境配置。");
}

function printReport(results: MeasurementOutcome[]): void {
	console.log(NETWORK_ENV_DISCLAIMER);
	console.log("");
	for (const result of results) {
		console.log(`场景 ${result.scenarioId} | 查询：${result.query}`);
		const status =
			result.outcome === "ok"
				? `返回 ${result.hitCount} 条，来源 ${result.answeredBy}`
				: result.outcome === "empty"
					? "所有来源均成功但无结果"
					: `失败：${result.error ?? "未知错误"}`;
		console.log(`  结果：${status} | 尝试来源：${result.attempted.join(" → ") || "无"} | 耗时：${result.durationMs}ms`);
	}
	const counts = { ok: 0, empty: 0, error: 0 };
	const answers: Record<string, number> = {};
	for (const result of results) {
		counts[result.outcome]++;
		answers[result.answeredBy] = (answers[result.answeredBy] ?? 0) + 1;
	}
	console.log("");
	console.log("汇总（仅本次运行网络，不代表其它网络环境）：");
	console.log(`  ok=${counts.ok} empty=${counts.empty} error=${counts.error}`);
	console.log(`  返回来源：${Object.entries(answers).map(([name, count]) => `${name}=${count}`).join("，")}`);
	console.log("");
	console.log(NETWORK_ENV_DISCLAIMER);
}

export async function main(args: string[]): Promise<number> {
	if (args.includes("--help") || args.includes("-h")) {
		printUsage();
		return 0;
	}
	const unknown = args.filter((arg) => arg !== "--run");
	if (unknown.length > 0) {
		console.error(`未知参数：${unknown.join(" ")}`);
		printUsage();
		return 2;
	}
	if (!args.includes("--run")) {
		printUsage();
		return 0;
	}
	console.log("开始显式联网测量（仅固定公开样本，不涉及密钥）...");
	const results = await measureScenarios();
	printReport(results);
	return 0;
}

const isMain = process.argv[1] ? pathToFileURL(process.argv[1]).href === import.meta.url : false;
if (isMain) {
	process.exitCode = await main(process.argv.slice(2));
}
