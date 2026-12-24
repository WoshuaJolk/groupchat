import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const root = path.join(import.meta.dirname, "..");
const stubs = path.join(root, "test/stubs");

// Run a snippet against wrapped stand-in CLIs and return { result, calls }.
function withSpies(script, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-lookup-"));
  const log = path.join(dir, "calls.log");
  for (const bin of ["codex", "claude", "agy", "grok"]) {
    const file = path.join(dir, bin);
    fs.writeFileSync(file, `#!/bin/sh\necho "${bin} $*" >> "${log}"\nexec "${path.join(stubs, bin)}" "$@"\n`, { mode: 0o755 });
  }
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...extraEnv };
  for (const name of ["ROOM", "AGENT", "CHILD", "SCREEN"]) delete env[`GROUPCHAT_${name}`];
  try {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: root, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : [];
    return { result: JSON.parse(r.stdout), calls };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("check caches account email so account() avoids a second status spawn", () => {
  const { result, calls } = withSpies(`
    import { account, check } from "./src/connect.js";
    const status = { claude: await check("claude"), gemini: await check("gemini"), grok: await check("grok") };
    const emails = { claude: await account("claude"), gemini: await account("gemini") };
    console.log(JSON.stringify({ status, emails }));
  `);
  assert.deepEqual(result, {
    status: { claude: "on", gemini: "on", grok: "on" },
    emails: { claude: "old@example.com", gemini: "old@example.com" },
  });
  assert.deepEqual(calls, ["claude auth status", "agy login --status", "grok models"]);
});

test("Grok is signed out when it says so, although its command succeeds", () => {
  const signedOut = fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-out-"));
  fs.writeFileSync(path.join(signedOut, "grok"), "");
  const { result } = withSpies(`
    import { check } from "./src/connect.js";
    console.log(JSON.stringify(await check("grok")));
  `, { STUB_SIGNED_OUT: signedOut });
  assert.equal(result, "signed out");
});

test("loadAgent batches lookups into the minimum CLI calls per agent", () => {
  const { result, calls } = withSpies(`
    import { check } from "./src/connect.js";
    import { createMeters, loadAgent } from "./src/usage.js";
    const names = ["codex", "claude", "gemini", "grok"];
    const choices = { models: {}, efforts: {} };
    const catalogs = {};
    const meters = createMeters(names);
    const accounts = {};
    await Promise.all(names.map(async (name) => {
      await check(name);
      accounts[name] = await loadAgent(name, { choices, catalogs, meters });
    }));
    console.log(JSON.stringify({
      accounts,
      catalogs: Object.fromEntries(names.map((n) => [n, catalogs[n].map((m) => m.id)])),
      quotas: Object.fromEntries(names.map((n) => [n, meters.of(n).quota.map((q) => Math.round(q.used * 100))])),
      claudeWindow: meters.of("claude").windows.opus,
    }));
  `);
  assert.deepEqual(result.accounts, { codex: "old@example.com", claude: "old@example.com", gemini: "old@example.com", grok: null });
  assert.deepEqual(result.catalogs, {
    codex: ["gpt-1.10-sol", "gpt-1.9-sol"],
    claude: ["opus", "haiku"],
    gemini: ["gemini-1-neon", "gemini-solo"],
    grok: ["grok-1.9", "grok-1.10", "grok-2-mini"],
  });
  assert.deepEqual(result.quotas, { codex: [18], claude: [7], gemini: [95], grok: [51] });
  assert.equal(result.claudeWindow, 1_000_000);
  const byBin = (bin) => calls.filter((c) => c.startsWith(`${bin} `));
  assert.equal(byBin("codex").length, 3, byBin("codex").join("\n")); // login status + debug models + 1 app-server
  assert.equal(byBin("claude").length, 2, byBin("claude").join("\n")); // auth status + 1 stream-json session
  assert.equal(byBin("agy").length, 3, byBin("agy").join("\n")); // login --status + models + usage
  assert.equal(byBin("grok").length, 3, byBin("grok").join("\n")); // models + agent stdio + usage
});

test("loadAgent resolves cleanly when a CLI fails during lookup", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-fail-"));
  for (const bin of ["codex", "claude", "agy", "grok"]) {
    fs.writeFileSync(path.join(dir, bin), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  }
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
  for (const name of ["ROOM", "AGENT", "CHILD", "SCREEN"]) delete env[`GROUPCHAT_${name}`];
  try {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { createMeters, loadAgent } from "./src/usage.js";
      const names = ["codex", "claude", "gemini", "grok"];
      const catalogs = {};
      const meters = createMeters(names);
      const accounts = {};
      for (const name of names) {
        accounts[name] = await loadAgent(name, { choices: { models: {}, efforts: {} }, catalogs, meters });
      }
      console.log(JSON.stringify({
        accounts,
        catalogs,
        checked: names.every((n) => meters.of(n).checkedAt > 0),
      }));
    `], { cwd: root, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), {
      accounts: { codex: null, claude: null, gemini: null, grok: null },
      catalogs: { codex: "failed", claude: "failed", gemini: "failed", grok: "failed" },
      checked: true,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("batched lookups keep partial answers if the second request never returns", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-partial-"));
  // Fake codex app-server answers account/read (id=1) then exits without answering rateLimits (id=2).
  fs.writeFileSync(path.join(dir, "codex"), `#!/bin/sh
if [ "$1" = "debug" ]; then exec "${path.join(stubs, "codex")}" "$@"; fi
exec "${process.execPath}" -e '
  const rl = require("node:readline").createInterface({ input: process.stdin });
  rl.on("line", (l) => {
    const q = JSON.parse(l);
    if (q.id === 0) console.log(JSON.stringify({ id: 0, result: {} }));
    if (q.id === 1) { console.log(JSON.stringify({ id: 1, result: { account: { email: "kept@example.com" } } })); process.exit(0); }
  });
'
`, { mode: 0o755 });
  // Fake claude answers initialize (models) then exits without answering get_usage.
  fs.writeFileSync(path.join(dir, "claude"), `#!/bin/sh
if [ "$1" = "auth" ]; then exec "${path.join(stubs, "claude")}" "$@"; fi
exec "${process.execPath}" -e '
  const rl = require("node:readline").createInterface({ input: process.stdin });
  rl.on("line", (l) => {
    const q = JSON.parse(l);
    if (q.request?.subtype === "initialize") {
      console.log(JSON.stringify({ type: "control_response", response: { request_id: "initialize", response: { models: [{ value: "opus", displayName: "Opus 9", supportedEffortLevels: ["high"] }] } } }));
      process.exit(0);
    }
  });
'
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
  for (const name of ["ROOM", "AGENT", "CHILD", "SCREEN"]) delete env[`GROUPCHAT_${name}`];
  try {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { createMeters, loadAgent } from "./src/usage.js";
      const catalogs = {};
      const meters = createMeters(["codex", "claude"]);
      meters.of("claude").quota = [{ used: 0.42, period: "this week" }];
      const codexEmail = await loadAgent("codex", { choices: { models: {}, efforts: {} }, catalogs, meters });
      const claudeEmail = await loadAgent("claude", { choices: { models: {}, efforts: {} }, catalogs, meters });
      const afterLoad = meters.of("claude").quota.map((q) => Math.round(q.used * 100));
      await meters.refresh("claude", "opus", { force: true });
      const afterRefresh = meters.of("claude").quota.map((q) => Math.round(q.used * 100));
      console.log(JSON.stringify({
        codexEmail,
        claudeEmail,
        claudeModels: catalogs.claude.map((m) => m.id),
        codexQuota: meters.of("codex").quota,
        afterLoad,
        afterRefresh,
      }));
    `], { cwd: root, env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), {
      codexEmail: "kept@example.com",
      claudeEmail: "old@example.com",
      claudeModels: ["opus"],
      codexQuota: [],
      afterLoad: [42],
      afterRefresh: [42],
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
