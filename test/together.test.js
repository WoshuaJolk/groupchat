import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Room } from "../src/room.js";

const root = path.join(import.meta.dirname, "..");
const BIN = path.join(root, "bin/together");
const PATH = `${path.join(root, "test/stubs")}:${process.env.PATH}`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "together-"));
const env = (extra) => {
  const e = { ...process.env, PATH, TOGETHER_SETTINGS: "/nonexistent/settings.json", ...extra };
  if (!extra.TOGETHER_ROOM) { delete e.TOGETHER_ROOM; delete e.TOGETHER_AGENT; }
  return e;
};
const session = (cwd, mode, ...args) => sessionWith({}, cwd, mode, ...args);
const sessionWith = (extra, cwd, mode, ...args) =>
  spawnSync(BIN, ["solve it", ...args], { cwd, env: env({ STUB_MODE: mode, ...extra }), encoding: "utf8", input: "", timeout: 60_000 });
const as = (room, who, args, input = "") =>
  spawnSync(BIN, args, { env: env({ TOGETHER_ROOM: room.dir, TOGETHER_AGENT: who }), encoding: "utf8", input });
const newRoom = () => Room.create(tmp(), { problem: "p", agents: ["codex", "claude"] });

test("messages reach the others once, and shell characters survive stdin", () => {
  const room = newRoom();
  as(room, "codex", ["say"], "use `foo` and $BAR\nline two");
  assert.match(as(room, "claude", ["read"]).stdout, /\[codex\] use `foo` and \$BAR\nline two/);
  assert.match(as(room, "claude", ["read"]).stdout, /nothing new/);
  assert.match(as(room, "codex", ["read"]).stdout, /nothing new/);
});

test("done is refused while there are unseen messages; speaking reopens it", () => {
  const room = newRoom();
  room.post("codex", "wait, bug");
  const refused = as(room, "claude", ["done", "finished"]);
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /wait, bug/);
  assert.equal(as(room, "claude", ["done", "finished"]).status, 0);
  assert.ok(room.isDone("claude"));
  as(room, "claude", ["say", "one more thing"]);
  assert.ok(!room.isDone("claude"));
});

test("wait returns when a message arrives, and on timeout", async () => {
  const room = newRoom();
  setTimeout(() => room.post("codex", "ping"), 300);
  const child = spawn(BIN, ["wait", "--timeout", "10"], { env: env({ TOGETHER_ROOM: room.dir, TOGETHER_AGENT: "claude" }) });
  let out = "";
  for await (const chunk of child.stdout) out += chunk;
  assert.match(out, /ping/);
  assert.match(as(room, "claude", ["wait", "--timeout", "0.5"]).stdout, /nothing new yet/);
});

test("agents cannot start nested sessions", () => {
  assert.equal(as(newRoom(), "codex", ["solve this"]).status, 1);
});

test("three agents talk and all sign off", () => {
  const cwd = tmp();
  const r = session(cwd, "ok");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const a of ["codex", "claude", "gemini"]) assert.ok(Room.latest(cwd).isDone(a));
});

test("a signed-off agent is resumed when someone asks it something", () => {
  const cwd = tmp();
  const r = session(cwd, "wake", "-a", "codex,claude");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(fs.readFileSync(path.join(Room.latest(cwd).dir, "turns-codex"), "utf8"), /^fresh\nresumed\n/);
});

test("a woken agent may stay silent and remains signed off", () => {
  const cwd = tmp();
  const r = session(cwd, "shrug", "-a", "codex,claude");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const room = Room.latest(cwd);
  assert.match(fs.readFileSync(path.join(room.dir, "turns-codex"), "utf8"), /^fresh\nresumed\n$/);
  assert.equal(room.messages().filter((m) => m.from === "codex").length, 1);
});

test("a crashing agent leaves and the rest finish", () => {
  const r = session(tmp(), "crash");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /gemini has left: exit code 3/);
  assert.match(r.stdout, /signed off: codex, claude/);
});

test("silent agents are nudged, then the session stops", () => {
  const r = session(tmp(), "silent");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /went quiet/);
});

test("the time limit stops hung agents", () => {
  const r = session(tmp(), "hang", "--minutes", "0.02");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /time limit/);
});

const YOLO_FLAGS = {
  codex: "--dangerously-bypass-approvals-and-sandbox",
  claude: "bypassPermissions",
  gemini: "--dangerously-skip-permissions",
};
const argsOf = (cwd, who) => fs.readFileSync(path.join(Room.latest(cwd).dir, `args-${who}`), "utf8");
const settingsWith = (value) => {
  const file = path.join(tmp(), "settings.json");
  fs.writeFileSync(file, JSON.stringify(value));
  return { TOGETHER_SETTINGS: file };
};

test("saved yolo and models reach every agent", () => {
  const cwd = tmp();
  const r = sessionWith(settingsWith({ yolo: true, models: { codex: "m1", claude: "m2", gemini: "m3" }, efforts: { codex: "low", claude: "max" } }), cwd, "ok", "-m", "claude=override", "-e", "gemini=high");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const [who, flag] of Object.entries(YOLO_FLAGS)) assert.ok(argsOf(cwd, who).includes(flag), who);
  assert.match(argsOf(cwd, "codex"), /-m m1/);
  assert.match(argsOf(cwd, "claude"), /--model override/);
  assert.match(argsOf(cwd, "gemini"), /--model m3 --effort high/);
  assert.match(argsOf(cwd, "codex"), /model_reasoning_effort="low"/);
  assert.match(argsOf(cwd, "claude"), /--effort max/);
});

test("--no-yolo beats saved settings, and yolo is off by default", () => {
  for (const [settings, ...flags] of [[{ yolo: true }, "--no-yolo"], [{}], [{ yolo: "false" }]]) {
    const cwd = tmp();
    assert.equal(sessionWith(settingsWith(settings), cwd, "ok", ...flags).status, 0);
    for (const [who, flag] of Object.entries(YOLO_FLAGS)) assert.ok(!argsOf(cwd, who).includes(flag), who);
  }
});

test("a missing CLI is noted and the others carry on", () => {
  const cwd = tmp();
  const bin = tmp();
  for (const f of ["codex", "claude", "agent.js"]) fs.symlinkSync(path.join(root, "test/stubs", f), path.join(bin, f));
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  const r = sessionWith({ PATH: `${bin}:/usr/bin:/bin` }, cwd, "ok");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /without gemini/);
});

test("with nothing chosen, each agent runs its newest default model by name", () => {
  const cwd = tmp();
  const r = session(cwd, "ok");
  assert.match(r.stdout, /codex Sol 1\.10 high.*claude Opus 9 high.*gemini Neon high/);
  assert.match(argsOf(cwd, "codex"), /-m gpt-1\.10-sol -c model_reasoning_effort="high"/);
  assert.match(argsOf(cwd, "claude"), /--model opus --effort high/);
  assert.match(argsOf(cwd, "gemini"), /--model gemini-1-neon --effort high/);
});

test("the shared compaction point reaches each agent in its own terms", () => {
  const cwd = tmp();
  sessionWith(settingsWith({ compactAt: 50 }), cwd, "ok");
  assert.match(argsOf(cwd, "codex"), /model_auto_compact_token_limit=95000/); // half of 95% of 200k
  assert.match(argsOf(cwd, "claude"), /--autocompact 533000/); // Claude stops 33k short
  assert.match(argsOf(cwd, "gemini"), /compact-env=50%/);
});
