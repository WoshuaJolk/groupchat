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
  for (const bin of ["codex", "claude", "agy"]) {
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
    const status = { claude: await check("claude"), gemini: await check("gemini") };
    const emails = { claude: await account("claude"), gemini: await account("gemini") };
    console.log(JSON.stringify({ status, emails }));
  `);
  assert.deepEqual(result, {
    status: { claude: "on", gemini: "on" },
    emails: { claude: "old@example.com", gemini: "old@example.com" },
  });
  assert.deepEqual(calls, ["claude auth status", "agy login --status"]);
});
