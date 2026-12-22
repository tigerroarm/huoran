/**
 * An independent learner attempts the same concept in a new context,
 * with a process restart between the correction and the transfer answer.
 * This is the native handler + scripted engine: no paid or online provider.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { it } from "node:test";

it("persists a wrong prediction and correction, then resumes the transfer check in a fresh process", { timeout: 130_000 }, () => {
	const data = fs.mkdtempSync(path.join(os.tmpdir(), "huoran-lesson-restart-"));
	try {
		const auth = path.join(data, "auth.json");
		fs.writeFileSync(auth, "{}");
		const fixture = fileURLToPath(new URL("./helpers/huoran-synthetic-lesson.ts", import.meta.url));
		for (const stage of ["before", "after"]) {
			// Only synthetic BYOK key-presence data; the handler's factory
			// pins the faux engine, and never constructs a real provider.
			const child = spawnSync(process.execPath, ["--import", "tsx", fixture, stage], {
				encoding: "utf8",
				timeout: 60_000,
				env: {
					PATH: process.env.PATH,
					NODE_ENV: "test",
					LH_DATA_DIR: data,
					LH_AUTH_FILE: auth,
					OPENROUTER_API_KEY: "test-key-presence-gate",
				},
			});
			assert.equal(child.error, undefined);
			assert.equal(child.status, 0, child.stdout + child.stderr);
			assert.match(child.stdout, /PASS:/);
		}
	} finally {
		fs.rmSync(data, { recursive: true, force: true });
	}
});
