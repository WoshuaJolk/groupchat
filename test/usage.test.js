import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { describeContext, describeQuota, grokContext, summary } from "../src/usage.js";

const meter = (quota, context = null) => ({ quota, context, checkedAt: 1 });

test("the tightest limit leads", () => {
  const m = meter([{ used: 0.21, period: "this week" }, { used: 0.92, period: "in 5 hours" }]);
  assert.deepEqual(summary(m), { text: "92%", low: true });
  assert.equal(describeQuota(m), "92% used in 5 hours  ·  21% used this week");
});

test("context shows in the bar only once it is filling up", () => {
  assert.equal(summary(meter([], { used: 100_000, window: 1_000_000 })).text, "");
  assert.equal(summary(meter([], { used: 700_000, window: 1_000_000 })).text, "context 70%");
});

test("nothing is made up when a CLI does not report it", () => {
  assert.equal(describeContext(meter([], { used: 38_000 })), "38k used");
  assert.equal(describeContext(meter([], { used: null })), "not reported");
  assert.equal(summary(meter([], { used: null })).text, "");
  assert.equal(describeQuota(meter([])), "no limit reported");
});

// Before Node 22.13 this needs a flag, and the menu says "not reported".
let sqlite;
try { sqlite = await import("node:sqlite"); } catch { /* skipped below */ }

test("Grok's context is read from its session file", { skip: !sqlite }, (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "grok-home-"));
  const before = process.env.GROK_HOME;
  process.env.GROK_HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.GROK_HOME;
    else process.env.GROK_HOME = before;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const save = (session, state) => {
    const dir = path.join(home, "agent-host", "sessions", session);
    fs.mkdirSync(dir, { recursive: true });
    const db = new sqlite.DatabaseSync(path.join(dir, "session.sqlite"));
    db.exec("CREATE TABLE ItemTable (key TEXT, value BLOB); CREATE TABLE cursorDiskKV (key TEXT, value BLOB)");
    db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run("agentHost:sessionManifest", JSON.stringify({ latestRootBlobIdHex: "ab" }));
    db.prepare("INSERT INTO cursorDiskKV VALUES (?, ?)").run("agentKv:blob:ab", Buffer.from(state, "hex"));
    db.close();
  };
  // Field 1 is some hash; field 5 holds 25,265 used of 256,000, as Grok 2.0.25 wrote it.
  save("s1", "0a02ffff" + "2a08" + "08b1c501" + "1080d00f" + "5001");
  assert.deepEqual(grokContext("s1"), { used: 25_265, window: 256_000 });
  save("s2", "0a02ffff"); // no such field
  save("s3", "2a08ffff"); // cut short
  for (const session of ["s2", "s3", "missing"]) assert.equal(grokContext(session), null, session);
});
