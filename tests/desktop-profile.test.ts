/** Rebranding must not silently open an empty local learning profile. */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, it } from "node:test";

const mainFile = fileURLToPath(new URL("../electron/main.cjs", import.meta.url));
const source = readFileSync(mainFile, "utf8");
const mainRequire = createRequire(mainFile);
const renamed = "豁然 Huoran";
const legacy = "LearnHarness";

function boot(base: string, dev = false) {
  let name = "huoran", override: string | undefined, sessionOverride: string | undefined, locked: string | undefined;
  const getPath = (key: string) => key === "appData" ? base : key === "sessionData" ? sessionOverride ?? path.join(base, name) : override ?? path.join(base, name);
  const app = {
    setName(value: string) { name = value; }, getPath,
    setPath(key: string, value: string) { if (key === "sessionData") sessionOverride = value; else { assert.equal(key, "userData"); override = value; } },
    requestSingleInstanceLock() { locked = getPath("userData"); return false; }, quit() {},
  };
  const context = {
    require: (id: string) => id === "electron" ? { app } : mainRequire(id),
    process: { platform: process.platform, argv: [], env: dev ? { LH_DEV_URL: "http://localhost:3000" } : {}, on() {} },
    __dirname: path.dirname(mainFile),
  };
  runInNewContext(source, context, { filename: mainFile });
  const actual = runInNewContext("({ auth: AUTH_FILE(), data: DATA_DIR() })", context) as { auth: string; data: string };
  return { name, locked, session: getPath("sessionData"), auth: actual.auth, data: actual.data };
}
function fixture(test: (base: string) => void) {
  const base = mkdtempSync(path.join(tmpdir(), "huoran-profile-"));
  try { test(base); } finally { rmSync(base, { recursive: true, force: true }); }
}
function populate(root: string, sentinel: string) {
  mkdirSync(path.join(root, "data", "chats"), { recursive: true });
  writeFileSync(path.join(root, "data", "chats", "fixture.json"), sentinel);
  writeFileSync(path.join(root, "data", "settings.json"), JSON.stringify({ fixture: sentinel }));
  writeFileSync(path.join(root, "auth.json"), "synthetic-presence-only", { mode: 0o600 });
}
function expectRoot(base: string, dir: string, dev = false) {
  const root = path.join(base, dir + (dev ? "-dev" : ""));
  const result = boot(base, dev);
  assert.equal(result.name, renamed, "branding stays Huoran");
  assert.equal(result.locked, root, "select profile before locking");
  assert.equal(result.session, root, "keep Chromium's default session data with the selected profile");
  assert.equal(result.auth, path.join(root, "auth.json"));
  assert.equal(result.data, path.join(root, "data"));
  return result;
}

describe("desktop storage continuity across rebranding", () => {
  it("opens an existing LearnHarness profile without copying or overwriting state", () => fixture(base => {
    const root = path.join(base, legacy); populate(root, "old lesson");
    const selected = expectRoot(base, legacy);
    assert.equal(readFileSync(path.join(selected.data, "chats", "fixture.json"), "utf8"), "old lesson");
    assert.equal(readFileSync(selected.auth, "utf8"), "synthetic-presence-only");
    assert.equal(existsSync(path.join(base, renamed)), false);
  }));
  it("keeps the renamed profile if an install already has its own state", () => fixture(base => {
    populate(path.join(base, renamed), "new lesson");
    const selected = expectRoot(base, renamed);
    assert.equal(readFileSync(path.join(selected.data, "chats", "fixture.json"), "utf8"), "new lesson");
  }));
  it("uses the legacy profile if a renamed root is only an empty scaffold", () => fixture(base => {
    populate(path.join(base, legacy), "old lesson");
    mkdirSync(path.join(base, renamed, "data"), { recursive: true });
    expectRoot(base, legacy);
  }));
  it("keeps an existing credential-only legacy profile", () => fixture(base => {
    const old = path.join(base, legacy);
    mkdirSync(old);
    writeFileSync(path.join(old, "auth.json"), "synthetic-presence-only", { mode: 0o600 });
    const selected = expectRoot(base, legacy);
    assert.equal(readFileSync(selected.auth, "utf8"), "synthetic-presence-only");
  }));
  it("keeps both populated profiles intact and continues the already-renamed profile", () => fixture(base => {
    populate(path.join(base, legacy), "old lesson"); populate(path.join(base, renamed), "new lesson");
    expectRoot(base, renamed);
    assert.equal(readFileSync(path.join(base, legacy, "data", "chats", "fixture.json"), "utf8"), "old lesson");
    assert.equal(readFileSync(path.join(base, renamed, "data", "chats", "fixture.json"), "utf8"), "new lesson");
  }));
  it("gives a fresh install the fixed renamed storage identity", () => fixture(base => expectRoot(base, renamed)));
  it("selects a separate old dev profile without touching packaged data", () => fixture(base => {
    populate(path.join(base, legacy + "-dev"), "dev lesson");
    populate(path.join(base, renamed), "packaged lesson");
    expectRoot(base, legacy, true);
    assert.equal(readFileSync(path.join(base, renamed, "data", "chats", "fixture.json"), "utf8"), "packaged lesson");
  }));
});
