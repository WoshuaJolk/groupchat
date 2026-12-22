import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { Room } from "../src/room.js";
import { handOverChoices, takeOverChoices } from "../src/settings.js";

const root = path.join(import.meta.dirname, "..");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-"));
const KEYS = { up: "\x1b[A", down: "\x1b[B", left: "\x1b[D", right: "\x1b[C", enter: "\r" };

// The real screen, with the stand-in agents. `press` takes keys by name, or text.
function open(t, cwd, ...args) {
  const env = { ...process.env, PATH: `${path.join(root, "test/stubs")}:${process.env.PATH}`, STUB_MODE: "ok", CODEX_HOME: cwd,
    GROUPCHAT_SETTINGS: path.join(cwd, "settings.json"), NODE_OPTIONS: `--import=${path.join(root, "test/stubs/terminal.js")}` };
  for (const name of ["ROOM", "AGENT", "CHILD", "SCREEN"]) delete env[`GROUPCHAT_${name}`];
  const child = spawn(path.join(root, "bin/groupchat"), args, { cwd, env, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  const exit = once(child, "exit");
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  // All of its group, as after an update the first process waits for the next.
  t.after(async () => { try { process.kill(-child.pid, "SIGTERM"); } catch { /* it has quit */ } await exit; });
  return {
    exit,
    get output() { return stdout; },
    async press(...keys) {
      for (const key of keys) {
        child.stdin.write(KEYS[key] ?? key);
        await delay(80);
      }
    },
    async until(done) {
      for (let i = 0; i < 160; i++) {
        try { if (done()) return; } catch { /* not there yet */ }
        await delay(50);
      }
      assert.fail(`waited too long: ${done}\n${stderr}`);
    },
  };
}
const said = (room, who) => room.messages().filter((m) => m.from === who).length;

test("checks turned back on in the menu stay on after an update, despite --yolo", { timeout: 30_000 }, async (t) => {
  const cwd = tmp();
  const chat = open(t, cwd, "-a", "claude", "-m", "claude=haiku", "--yolo", "hello");
  await chat.until(() => said(Room.latest(cwd), "claude") === 1);
  const room = Room.latest(cwd);
  const args = () => fs.readFileSync(path.join(room.dir, "args-claude"), "utf8");
  assert.match(args(), /bypassPermissions/);
  await chat.press("down", "left", "down", "down", "right");
  await chat.until(() => JSON.parse(fs.readFileSync(path.join(cwd, "settings.json"), "utf8")).skipPermissions === false);
  await chat.press("up", "up", "up", "/update", "enter");
  await chat.until(() => chat.output.includes("updated"));
  await chat.press("again", "enter");
  await chat.until(() => said(room, "claude") === 2);
  assert.doesNotMatch(args(), /bypassPermissions/);
  assert.match(args(), /--model haiku/); // an option that was left alone
  assert.ok(!("update" in JSON.parse(fs.readFileSync(path.join(cwd, "settings.json"), "utf8"))));
  await chat.press("/quit", "enter");
  assert.deepEqual(await chat.exit, [0, null]);
});

test("a lead chosen in the menu takes the next message, and is saved", { timeout: 30_000 }, async (t) => {
  const cwd = tmp();
  const chat = open(t, cwd, "@codex one");
  await chat.until(() => said(Room.latest(cwd), "codex") === 1);
  await chat.press("down", "left", "down", "down", "down", "down", "right", "right", "right");
  await chat.until(() => JSON.parse(fs.readFileSync(path.join(cwd, "settings.json"), "utf8")).lead === "gemini");
  await chat.press("up", "up", "up", "up", "up", "two", "enter");
  await chat.until(() => said(Room.latest(cwd), "gemini") === 1);
  await delay(1000);
  assert.deepEqual(["codex", "claude"].map((n) => said(Room.latest(cwd), n)), [1, 0]);
});

test("a chat reopened with /resume keeps the agents it had", { timeout: 30_000 }, async (t) => {
  const cwd = tmp();
  const older = Room.create(cwd, { problem: "one", agents: ["claude"] });
  older.post("claude", "hello");
  const chat = open(t, cwd, "@all two");
  await chat.until(() => said(Room.all(cwd).find((r) => r.dir !== older.dir), "gemini") === 1);
  await chat.press("/resume", "enter");
  await delay(300);
  await chat.press("enter");
  await delay(1500);
  await chat.press("@all three", "enter");
  await chat.until(() => older.messages().some((m) => m.text === "@all three") && said(older, "claude") > 1);
  await delay(1500);
  assert.deepEqual([said(older, "codex"), said(older, "gemini")], [0, 0]);
});

test("settings that cannot be read are reported, and not waited on", { timeout: 10_000 }, async (t) => {
  const cwd = tmp();
  fs.writeFileSync(path.join(cwd, "settings.json"), "{oops");
  assert.deepEqual(await open(t, cwd, "settings").exit, [1, null]);
});

test("choices are handed over in the settings file, if that can be written at all", (t) => {
  const was = process.env.GROUPCHAT_SETTINGS;
  const folder = tmp();
  t.after(() => {
    fs.chmodSync(folder, 0o755);
    if (was === undefined) delete process.env.GROUPCHAT_SETTINGS; else process.env.GROUPCHAT_SETTINGS = was;
  });
  process.env.GROUPCHAT_SETTINGS = "/nonexistent/settings.json";
  handOverChoices({ skipPermissions: false });
  assert.equal(takeOverChoices(), null);
  const file = process.env.GROUPCHAT_SETTINGS = path.join(folder, "settings.json");
  fs.writeFileSync(file, '{ "name": "Sam" }');
  fs.chmodSync(folder, 0o555);
  handOverChoices({ skipPermissions: false });
  assert.deepEqual([takeOverChoices(), takeOverChoices()], [{ skipPermissions: false }, null]);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).name, "Sam");
});

test("--yolo passed on by an update does not count if the choices got lost", () => {
  const cwd = tmp();
  const env = { ...process.env, PATH: `${path.join(root, "test/stubs")}:${process.env.PATH}`, STUB_MODE: "ok", GROUPCHAT_SETTINGS: path.join(cwd, "settings.json") };
  for (const name of ["ROOM", "AGENT", "SCREEN"]) delete env[`GROUPCHAT_${name}`];
  const args = (extra) => {
    spawnSync(path.join(root, "bin/groupchat"), ["-a", "claude", "--yolo", "hello"], { cwd, env: { ...env, ...extra }, input: "", timeout: 20_000 });
    return fs.readFileSync(path.join(Room.latest(cwd).dir, "args-claude"), "utf8");
  };
  assert.doesNotMatch(args({ GROUPCHAT_CHILD: "2" }), /bypassPermissions/);
  fs.writeFileSync(path.join(cwd, "settings.json"), '{ "skipPermissions": true }');
  assert.match(args({ GROUPCHAT_CHILD: "2" }), /bypassPermissions/);
});
