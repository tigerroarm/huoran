/** Run after next build. Use --standalone after build-server.mjs and --electron with that payload. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { probeEnv } from "./smoke-demo-runtime.mjs";

const root = resolve(import.meta.dirname, "..");
const electron = process.argv.includes("--electron");
const standalone = electron || process.argv.includes("--standalone");
const cwd = standalone ? join(root, ".next", "standalone") : root;
const require = createRequire(import.meta.url);
const runtime = electron ? require("electron") : process.execPath;
const host = "127.0.0.1";
const routes = ["/review?minutes=15", "/courses", "/materials", "/mistakes", "/memory", "/demo", "/"];

async function freePort() {
	const socket = createServer().listen(0, host);
	await once(socket, "listening");
	const port = socket.address().port;
	await new Promise(resolve => socket.close(resolve));
	return port;
}

// 每个入口必须是一个新进程里的第一个 HTTP 请求。预热首页或重试 500 会掩盖模块初始化顺序错误。
async function probe(route) {
	const port = await freePort();
	const args = standalone ? [join(cwd, "server.js")] : [require.resolve("next/dist/bin/next"), "start", "-H", host, "-p", String(port)];
	const home = mkdtempSync(join(tmpdir(), "huoran-cold-start-"));
	const env = probeEnv(process.env, home);
	delete env.VERCEL;
	delete env.VERCEL_ENV;
	const child = spawn(runtime, args, {
		cwd, stdio: ["ignore", "pipe", "pipe"],
		env: { ...env, LH_PUBLIC_DEMO: "0", NEXT_TELEMETRY_DISABLED: "1", HOSTNAME: host, PORT: String(port),
			...(electron && { ELECTRON_RUN_AS_NODE: "1" }) },
	});
	let tail = "";
	const keep = chunk => { tail = (tail + chunk.toString()).slice(-4096); };
	child.stdout.on("data", keep);
	child.stderr.on("data", keep);
	let stopped = false;
	const closed = new Promise(resolve => {
		child.on("error", error => { keep(error.message); });
		child.once("close", () => { stopped = true; resolve(); });
	});
	try {
		const deadline = Date.now() + 30_000;
		while (Date.now() < deadline && !stopped) {
			let response;
			try {
				response = await fetch("http://" + host + ":" + port + route, {
					redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { Accept: "text/html" },
				});
			} catch (error) {
				if (error.cause?.code !== "ECONNREFUSED") throw error;
				await delay(100);
				continue;
			}
			const html = await response.text();
			if (response.status !== 200 || !response.headers.get("content-type")?.startsWith("text/html") ||
				!html.includes("</html>") || html.includes('data-dgst="') || tail.includes("ReferenceError:")) {
				throw new Error("首次请求未完整渲染，HTTP " + response.status);
			}
			console.log("[learning-startup]", route, "200");
			return;
		}
		throw new Error(stopped ? "服务意外退出" : "启动超时");
	} catch (error) {
		throw new Error(route + " " + error.message + "\n" + tail, { cause: error });
	} finally {
		if (!stopped) child.kill("SIGTERM");
		const force = setTimeout(() => { if (!stopped) child.kill("SIGKILL"); }, 3000);
		await closed;
		clearTimeout(force);
		rmSync(home, { recursive: true, force: true });
	}
}

for (const route of routes) await probe(route);
