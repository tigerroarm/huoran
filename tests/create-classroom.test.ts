/**
 * 自托管学习组隔离部署配置生成器的离线回归。
 * 只检查生成文件、安全配置和错误处理；不运行 Docker、不访问网络或外部服务。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
	buildDeployment,
	parseCli,
	parseRoster,
	projectName,
	renderCaddyfile,
	renderCompose,
	validatePasswordHash,
} from "../scripts/create-classroom.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(REPO_ROOT, "scripts", "create-classroom.mjs");
const HASH_A = `$2a$14$${"a".repeat(53)}`;
const HASH_B = `$2b$12$${"b".repeat(53)}`;

interface RosterMember {
	id: string;
	passwordHash: string;
}

interface Roster {
	domain: string;
	members: RosterMember[];
}

function roster(domain = "localhost", members: RosterMember[] = [
	{ id: "alice", passwordHash: HASH_A },
	{ id: "bob", passwordHash: HASH_B },
]): Roster {
	return { domain, members };
}

function withFixture(run: (root: string) => void): void {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lh-classroom-")));
	try {
		run(root);
	} finally {
		fs.rmSync(root, { recursive: true, force: true });
	}
}

function writeRoster(root: string, value: unknown, name = "roster.json"): string {
	const file = path.join(root, name);
	fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
	return file;
}

function runCli(args: string[]) {
	return spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: REPO_ROOT,
		encoding: "utf8",
		timeout: 30_000,
		maxBuffer: 4 * 1024 * 1024,
		env: { ...process.env, NODE_ENV: "test" },
	});
}

function serviceBlock(compose: string, service: string): string {
	const lines = compose.split("\n");
	const header = `  ${service}:`;
	const start = lines.indexOf(header);
	assert.notEqual(start, -1, `missing service ${service}`);
	const body: string[] = [];
	for (let index = start + 1; index < lines.length; index += 1) {
		const line = lines[index]!;
		if (line.length === 0) continue;
		if (!line.startsWith("    ")) break;
		body.push(line);
	}
	return body.join("\n");
}

function caddySite(caddy: string, site: string): string {
	const lines = caddy.split("\n");
	const start = lines.indexOf(`${site} {`);
	assert.notEqual(start, -1, `missing site ${site}`);
	const body: string[] = [];
	for (let index = start + 1; index < lines.length; index += 1) {
		const line = lines[index]!;
		if (line === "}") break;
		body.push(line);
	}
	return body.join("\n");
}

function assertSafeMemberBlock(compose: string, id: string, other: string, host: string, url: string, image: string): void {
	const block = serviceBlock(compose, `huoran-${id}`);
	assert.match(block, new RegExp(`image: "${image.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
	assert.match(block, /LH_DATA_DIR: "\/data"/);
	assert.match(block, /LH_AUTH_FILE: "\/data\/auth\.json"/);
	assert.match(block, new RegExp(`LH_ALLOWED_HOSTS: "${host.replace(/\./g, "\\.")}"`));
	assert.match(block, new RegExp(`NEXT_PUBLIC_SITE_URL: "${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
	assert.match(block, new RegExp(`source: "huoran-data-${id}"`));
	assert.match(block, /target: "\/data"/);
	assert.match(block, new RegExp(`- "edge-${id}"`));
	assert.doesNotMatch(block, /\bports:/);
	assert.doesNotMatch(block, /\bexpose:/);
	assert.doesNotMatch(block, /network_mode:/);
	assert.doesNotMatch(block, new RegExp(`edge-${other}`));
	assert.doesNotMatch(block, new RegExp(`huoran-data-${other}`));
}

describe("classroom generator — localhost acceptance", () => {
	it("writes a loopback-only Compose/Caddy pair with per-member container, volume and network", () => {
		withFixture((root) => {
			const rosterFile = writeRoster(root, roster());
			const out = path.join(root, "classroom");
			const result = runCli(["--roster", rosterFile, "--out", out, "--image", "huoran:local", "--port", "43180"]);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(fs.existsSync(out), true);
			assert.deepEqual(fs.readdirSync(out).sort(), ["Caddyfile", "docker-compose.yml"]);
			assert.equal(fs.statSync(out).mode & 0o777, 0o700);
			assert.equal(fs.statSync(path.join(out, "Caddyfile")).mode & 0o777, 0o600);
			assert.equal(fs.statSync(path.join(out, "docker-compose.yml")).mode & 0o777, 0o600);

			const summary = JSON.parse(result.stdout);
			assert.equal(summary.out, out);
			assert.equal(summary.mode, "local-http");
			assert.equal(summary.project, "huoran-classroom-localhost");
			assert.equal(summary.bind, "127.0.0.1");
			assert.equal(summary.port, 43180);
			assert.deepEqual(summary.members, [
				{ id: "alice", host: "alice.localhost", url: "http://alice.localhost:43180" },
				{ id: "bob", host: "bob.localhost", url: "http://bob.localhost:43180" },
			]);
			assert.doesNotMatch(result.stdout, /\$2[ab]\$/);
			assert.doesNotMatch(result.stdout, /passwordHash/);

			const compose = fs.readFileSync(path.join(out, "docker-compose.yml"), "utf8");
			const caddy = fs.readFileSync(path.join(out, "Caddyfile"), "utf8");

			assert.match(compose, /^name: "huoran-classroom-localhost"$/m);
			const caddyBlock = serviceBlock(compose, "caddy");
			assert.match(caddyBlock, /image: "caddy:2"/);
			assert.match(caddyBlock, /- "127\.0\.0\.1:43180:43180"/);
			assert.doesNotMatch(caddyBlock, /0\.0\.0\.0|2019|:443|:80:/);
			assert.match(caddyBlock, /source: "\.\/Caddyfile"[\s\S]*target: "\/etc\/caddy\/Caddyfile"[\s\S]*read_only: true/);
			assert.match(caddyBlock, /- "edge-alice"[\s\S]*- "edge-bob"/);
			assert.match(caddyBlock, /depends_on:[\s\S]*- "huoran-alice"[\s\S]*- "huoran-bob"/);

			assertSafeMemberBlock(compose, "alice", "bob", "alice.localhost", "http://alice.localhost:43180", "huoran:local");
			assertSafeMemberBlock(compose, "bob", "alice", "bob.localhost", "http://bob.localhost:43180", "huoran:local");

			for (const volume of ["caddy-config", "caddy-data", "huoran-data-alice", "huoran-data-bob"]) {
				assert.match(compose, new RegExp(`^  ${volume}: \\{\\}$`, "m"));
			}
			assert.match(compose, /^  edge-alice: \{\}$/m);
			assert.match(compose, /^  edge-bob: \{\}$/m);

			assert.match(caddy, /^\{\n\tadmin off\n\tauto_https off\n\}$/m);
			const aliceSite = caddySite(caddy, "http://alice.localhost:43180");
			const bobSite = caddySite(caddy, "http://bob.localhost:43180");
			assert.match(aliceSite, /basic_auth \{\n\t\talice \$2a\$14\$/);
			assert.match(aliceSite, /reverse_proxy huoran-alice:3000 \{/);
			assert.doesNotMatch(aliceSite, /bob|huoran-bob|\$2b\$/);
			assert.match(bobSite, /basic_auth \{\n\t\tbob \$2b\$12\$/);
			assert.match(bobSite, /reverse_proxy huoran-bob:3000 \{/);
			assert.doesNotMatch(bobSite, /alice|huoran-alice|\$2a\$/);
			for (const site of [aliceSite, bobSite]) {
				assert.match(site, /flush_interval -1/);
				assert.match(site, /header_up Host \{http\.request\.hostport\}/);
				assert.match(site, /header_up X-Forwarded-Host \{http\.request\.hostport\}/);
				assert.match(site, /header_up X-Forwarded-Proto \{scheme\}/);
				assert.match(site, /header_up -Authorization/);
				assert.doesNotMatch(site, /\bencode\b|\bstream\b|\btls\b/);
			}
			assert.doesNotMatch(caddy, /\*\."?|wildcard/i);
			const fallback = caddySite(caddy, ":43180");
			assert.match(fallback, /respond "Unknown host" 421/);
			assert.doesNotMatch(fallback, /reverse_proxy|basic_auth/);
		});
	});

	it("never emits Docker/network execution APIs in the offline generator", () => {
		const source = fs.readFileSync(SCRIPT, "utf8");
		assert.doesNotMatch(source, /node:child_process/);
		assert.doesNotMatch(source, /\bfetch\s*\(/);
		assert.doesNotMatch(source, /\b(?:spawn|execFile)(?:Sync)?\s*\(/);
	});

	it("is deterministic for the same roster and domain so volumes can be reattached", () => {
		const input = roster();
		const first = buildDeployment(input, {});
		const second = buildDeployment(input, {});
		assert.deepEqual(first.files, second.files);
		assert.equal(first.project, projectName("localhost"));
		assert.equal(first.project, "huoran-classroom-localhost");
	});
});

describe("classroom generator — HTTPS production mode", () => {
	it("generates exact HTTPS sites, per-site accounts and loopback-bound 80/443 by default", () => {
		withFixture((root) => {
			const rosterFile = writeRoster(root, roster("learn.example.com"));
			const out = path.join(root, "classroom");
			const result = runCli(["--roster", rosterFile, "--out", out]);
			assert.equal(result.status, 0, result.stderr);
			const summary = JSON.parse(result.stdout);
			assert.equal(summary.mode, "https");
			assert.equal(summary.bind, "127.0.0.1");
			assert.equal(summary.project, "huoran-classroom-learn-example-com");
			assert.deepEqual(summary.members.map((member: { url: string }) => member.url), [
				"https://alice.learn.example.com",
				"https://bob.learn.example.com",
			]);

			const compose = fs.readFileSync(path.join(out, "docker-compose.yml"), "utf8");
			const caddy = fs.readFileSync(path.join(out, "Caddyfile"), "utf8");
			const caddyBlock = serviceBlock(compose, "caddy");
			assert.match(caddyBlock, /- "127\.0\.0\.1:80:80"/);
			assert.match(caddyBlock, /- "127\.0\.0\.1:443:443"/);
			assert.match(caddyBlock, /- "127\.0\.0\.1:443:443\/udp"/);
			assert.doesNotMatch(caddyBlock, /0\.0\.0\.0|43180/);
			assertSafeMemberBlock(compose, "alice", "bob", "alice.learn.example.com", "https://alice.learn.example.com", "huoran:local");
			assertSafeMemberBlock(compose, "bob", "alice", "bob.learn.example.com", "https://bob.learn.example.com", "huoran:local");

			assert.doesNotMatch(caddy, /auto_https off/);
			const aliceSite = caddySite(caddy, "https://alice.learn.example.com");
			const bobSite = caddySite(caddy, "https://bob.learn.example.com");
			assert.match(aliceSite, /basic_auth \{\n\t\talice \$2a\$14\$/);
			assert.match(bobSite, /basic_auth \{\n\t\tbob \$2b\$12\$/);
			assert.doesNotMatch(aliceSite, /bob/);
			assert.doesNotMatch(bobSite, /alice/);
			assert.doesNotMatch(caddy, /http:\/\/alice|http:\/\/bob|Unknown host/);
		});
	});

	it("requires an explicit --bind to publish beyond loopback and formats IPv6 safely", () => {
		withFixture((root) => {
			const rosterFile = writeRoster(root, roster("learn.example.com"));
			const out = path.join(root, "classroom");
			const result = runCli(["--roster", rosterFile, "--out", out, "--bind", "0.0.0.0", "--image", "registry.example.com:5000/team/huoran:v2"]);
			assert.equal(result.status, 0, result.stderr);
			const compose = fs.readFileSync(path.join(out, "docker-compose.yml"), "utf8");
			const caddyBlock = serviceBlock(compose, "caddy");
			assert.match(caddyBlock, /- "0\.0\.0\.0:80:80"/);
			assert.match(caddyBlock, /- "0\.0\.0\.0:443:443"/);
			assert.match(caddyBlock, /- "0\.0\.0\.0:443:443\/udp"/);
			assert.match(serviceBlock(compose, "huoran-alice"), /image: "registry\.example\.com:5000\/team\/huoran:v2"/);
		});
		const ipv6 = buildDeployment(roster("learn.example.com"), { bind: "::" });
		assert.match(serviceBlock(ipv6.files["docker-compose.yml"]!, "caddy"), /- "\[::\]:443:443"/);
	});

	it("rejects binding localhost acceptance to a non-loopback address", () => {
		withFixture((root) => {
			const rosterFile = writeRoster(root, roster());
			const out = path.join(root, "classroom");
			const result = runCli(["--roster", rosterFile, "--out", out, "--bind", "0.0.0.0"]);
			assert.notEqual(result.status, 0);
			assert.match(result.stderr, /loopback/);
			assert.equal(fs.existsSync(out), false);
		});
	});
});

describe("classroom generator — roster and injection validation", () => {
	it("accepts valid bcrypt hashes from allowed variants and costs 10..31", () => {
		assert.equal(validatePasswordHash(HASH_A, 0), HASH_A);
		assert.equal(validatePasswordHash(`$2b$10$${"c".repeat(53)}`, 0), `$2b$10$${"c".repeat(53)}`);
		assert.equal(validatePasswordHash(`$2a$31$${"d".repeat(53)}`, 0), `$2a$31$${"d".repeat(53)}`);
	});

	it("rejects malformed roster documents and plaintext or weak hashes", () => {
		const invalidRosters: unknown[] = [
			null,
			[],
			"{}",
			{ domain: "localhost" },
			{ domain: "localhost", members: [] },
			{ domain: "localhost", members: "alice" },
			{ domain: "localhost", members: [null] },
			{ domain: "localhost", members: [{ id: "alice" }] },
			{ domain: "localhost", members: [{ id: "alice", passwordHash: "plaintext-password" }] },
			{ domain: "localhost", members: [{ id: "alice", passwordHash: HASH_A, password: "plaintext-password" }] },
			{ domain: "localhost", members: [{ id: "alice", passwordHash: HASH_A }, { id: "alice", passwordHash: HASH_B }] },
			{ domain: "localhost", members: [{ id: "alice", passwordHash: HASH_A }], extra: true },
			{ domain: "LOCALHOST", members: [{ id: "alice", passwordHash: HASH_A }] },
			{ domain: "localhost", members: [{ id: "Alice", passwordHash: HASH_A }] },
			{ domain: "localhost", members: [{ id: "alice_x", passwordHash: HASH_A }] },
			{ domain: "localhost", members: [{ id: "alice.bob", passwordHash: HASH_A }] },
			{ domain: "localhost", members: [{ id: "-alice", passwordHash: HASH_A }] },
			{ domain: "localhost", members: [{ id: "alice-", passwordHash: HASH_A }] },
			{ domain: "localhost", members: [{ id: "a".repeat(64), passwordHash: HASH_A }] },
			{ domain: "localhost", members: [{ id: "alice\nreverse_proxy evil", passwordHash: HASH_A }] },
		];
		for (const value of invalidRosters) assert.throws(() => parseRoster(value));

		for (const domain of [
			"https://example.com",
			"example.com:443",
			"*.example.com",
			"example.com/path",
			"example",
			"127.0.0.1",
			"-bad.example.com",
			"bad-.example.com",
			"bad..example.com",
			"bad.example.com\n}",
			"alice.localhost",
			`${"a".repeat(64)}.example.com`,
		]) {
			assert.throws(() => parseRoster({ domain, members: [{ id: "alice", passwordHash: HASH_A }] }), Error, domain);
		}

		for (const passwordHash of [
			"password",
			"$2a$14$short",
			`$2a$04$${"a".repeat(53)}`,
			`$2a$09$${"a".repeat(53)}`,
			`$2a$32$${"a".repeat(53)}`,
			`$2y$14$${"a".repeat(53)}`,
			`${HASH_A}\nreverse_proxy evil`,
			`${HASH_A} {evil}`,
			null,
			42,
		]) {
			assert.throws(() => parseRoster({ domain: "localhost", members: [{ id: "alice", passwordHash }] }), Error, String(passwordHash));
		}
	});

	it("never echoes a rejected plaintext password or writes output for invalid rosters", () => {
		withFixture((root) => {
			const secret = "do-not-print-this-plaintext";
			const rosterFile = writeRoster(root, { domain: "localhost", members: [{ id: "alice", passwordHash: HASH_A, password: secret }] });
			const out = path.join(root, "classroom");
			const result = runCli(["--roster", rosterFile, "--out", out]);
			assert.notEqual(result.status, 0);
			assert.match(result.stderr, /unsupported field/);
			assert.doesNotMatch(result.stderr, new RegExp(secret));
			assert.doesNotMatch(result.stdout, new RegExp(secret));
			assert.equal(fs.existsSync(out), false);

			const plainHashRoster = writeRoster(root, { domain: "localhost", members: [{ id: "alice", passwordHash: secret }] }, "plain.json");
			const plainResult = runCli(["--roster", plainHashRoster, "--out", out]);
			assert.notEqual(plainResult.status, 0);
			assert.match(plainResult.stderr, /bcrypt hash/);
			assert.doesNotMatch(plainResult.stderr, new RegExp(secret));
			assert.equal(fs.existsSync(out), false);
		});
	});

	it("rejects roster path/JSON errors and CLI injection options without creating output", () => {
		withFixture((root) => {
			const out = path.join(root, "classroom");
			const missing = runCli(["--roster", path.join(root, "missing.json"), "--out", out]);
			assert.notEqual(missing.status, 0);
			assert.match(missing.stderr, /does not exist/);

			const invalidJson = writeRoster(root, "{ not json");
			const jsonResult = runCli(["--roster", invalidJson, "--out", out]);
			assert.notEqual(jsonResult.status, 0);
			assert.match(jsonResult.stderr, /not valid JSON/);

			const directoryRoster = path.join(root, "dir-roster");
			fs.mkdirSync(directoryRoster);
			const dirResult = runCli(["--roster", directoryRoster, "--out", out]);
			assert.notEqual(dirResult.status, 0);
			assert.match(dirResult.stderr, /not a regular file/);

			const realRoster = writeRoster(root, roster());
			const linkedRoster = path.join(root, "linked-roster.json");
			fs.symlinkSync(realRoster, linkedRoster);
			const linkResult = runCli(["--roster", linkedRoster, "--out", out]);
			assert.notEqual(linkResult.status, 0);
			assert.match(linkResult.stderr, /symbolic link/);

			const validRoster = realRoster;
			for (const [args, pattern] of [
				[["--roster", validRoster, "--out", out, "--image", "huoran:local\nports: [\"0.0.0.0:80:80\"]"], /--image/],
				[["--roster", validRoster, "--out", out, "--image", "huoran:local$EVIL"], /--image/],
				[["--roster", validRoster, "--out", out, "--port", "0"], /--port/],
				[["--roster", validRoster, "--out", out, "--port", "65536"], /--port/],
				[["--roster", validRoster, "--out", out, "--port", "43180\n"], /--port/],
				[["--roster", validRoster, "--out", out, "--bind", "127.0.0.1;evil"], /--bind/],
				[["--roster", validRoster, "--out", out, "--unknown", "x"], /unknown option/],
				[["--roster", validRoster, "--out", out, "positional"], /positional/],
				[["--roster", validRoster, "--roster", validRoster, "--out", out], /duplicate option/],
				[["--roster", validRoster, "--out", out, "--image"], /requires a value/],
				[["--roster", validRoster], /--out is required/],
				[["--out", out], /--roster is required/],
			] as [string[], RegExp][]) {
				const result = runCli(args);
				assert.notEqual(result.status, 0, args.join(" "));
				assert.match(result.stderr, pattern, args.join(" "));
				assert.equal(fs.existsSync(out), false, args.join(" "));
			}
		});
	});
});

describe("classroom generator — output directory safety and CLI contract", () => {
	it("refuses existing non-empty, existing empty, file, symlink and missing-parent outputs", () => {
		withFixture((root) => {
			const rosterFile = writeRoster(root, roster());

			const nonEmpty = path.join(root, "non-empty");
			fs.mkdirSync(nonEmpty);
			fs.writeFileSync(path.join(nonEmpty, "keep.txt"), "keep");
			const first = runCli(["--roster", rosterFile, "--out", nonEmpty]);
			assert.notEqual(first.status, 0);
			assert.match(first.stderr, /already exists/);
			assert.equal(fs.readFileSync(path.join(nonEmpty, "keep.txt"), "utf8"), "keep");

			const empty = path.join(root, "empty");
			fs.mkdirSync(empty);
			const second = runCli(["--roster", rosterFile, "--out", empty]);
			assert.notEqual(second.status, 0);
			assert.match(second.stderr, /already exists/);
			assert.deepEqual(fs.readdirSync(empty), []);

			const file = path.join(root, "file");
			fs.writeFileSync(file, "existing");
			const third = runCli(["--roster", rosterFile, "--out", file]);
			assert.notEqual(third.status, 0);
			assert.match(third.stderr, /already exists/);
			assert.equal(fs.readFileSync(file, "utf8"), "existing");

			const linkTarget = path.join(root, "link-target");
			const link = path.join(root, "link-out");
			fs.symlinkSync(linkTarget, link);
			const fourth = runCli(["--roster", rosterFile, "--out", link]);
			assert.notEqual(fourth.status, 0);
			assert.match(fourth.stderr, /already exists/);
			assert.equal(fs.existsSync(linkTarget), false);

			const missingParent = path.join(root, "missing", "classroom");
			const fifth = runCli(["--roster", rosterFile, "--out", missingParent]);
			assert.notEqual(fifth.status, 0);
			assert.match(fifth.stderr, /parent directory does not exist/);
			assert.equal(fs.existsSync(path.join(root, "missing")), false);
		});
	});

	it("supports --flag=value, --help and rejects a second run on the same output", () => {
		withFixture((root) => {
			const rosterFile = writeRoster(root, roster());
			const out = path.join(root, "classroom");
			const help = runCli(["--help"]);
			assert.equal(help.status, 0);
			assert.match(help.stdout, /Usage:/);
			assert.match(help.stdout, /--roster/);
			assert.doesNotMatch(help.stdout, /passwordHash.*plaintext/);

			const parsed = parseCli([`--roster=${rosterFile}`, `--out=${out}`, "--image=huoran:custom:tag", "--port=43181", "--bind=127.0.0.1"]);
			assert.equal(parsed.help, false);
			assert.equal(parsed.image, "huoran:custom:tag");
			assert.equal(parsed.port, "43181");
			assert.equal(parsed.bind, "127.0.0.1");

			const first = runCli([`--roster=${rosterFile}`, `--out=${out}`, "--image=huoran:custom:tag", "--port=43181"]);
			assert.equal(first.status, 0, first.stderr);
			const second = runCli(["--roster", rosterFile, "--out", out]);
			assert.notEqual(second.status, 0);
			assert.match(second.stderr, /already exists/);
			assert.deepEqual(fs.readdirSync(out).sort(), ["Caddyfile", "docker-compose.yml"]);
		});
	});

	it("keeps the generated compose and caddy output self-contained and maintains independent site identity", () => {
		const input = roster("study.example.org", [
			{ id: "alice", passwordHash: HASH_A },
			{ id: "carol", passwordHash: HASH_B },
		]);
		const caddy = renderCaddyfile(input, { port: 43180 });
		const compose = renderCompose(input, { image: "huoran:local", bind: "127.0.0.1", port: 43180 });
		assert.equal((caddy.match(/basic_auth \{/g) ?? []).length, 2);
		assert.equal((caddy.match(/reverse_proxy huoran-/g) ?? []).length, 2);
		assert.doesNotMatch(caddy, /alice[\s\S]*bob|carol[\s\S]*alice/);
		assert.match(caddy, /alice \$2a\$14\$/);
		assert.match(caddy, /carol \$2b\$12\$/);
		assert.match(compose, /source: "huoran-data-alice"[\s\S]*source: "huoran-data-carol"/);
		assert.doesNotMatch(serviceBlock(compose, "huoran-alice"), /\bports:/);
		assert.doesNotMatch(serviceBlock(compose, "huoran-carol"), /\bports:/);
	});
});
