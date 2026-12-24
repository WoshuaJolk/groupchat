import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { isNewer, updater } from "../src/update.js";
import { kickoff } from "../src/prompt.js";
import { jobs, killJobs, startJob } from "../src/jobs.js";
import { Room } from "../src/room.js";

const root = path.join(import.meta.dirname, "..");
const BIN = path.join(root, "bin/groupchat");
const PATH = `${path.join(root, "test/stubs")}:${process.env.PATH}`;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-"));
const env = (extra) => {
  const e = { ...process.env, PATH, GROUPCHAT_SETTINGS: "/nonexistent/settings.json", ...extra };
  delete e.GROUPCHAT_CHILD;
  if (!extra.GROUPCHAT_ROOM) { delete e.GROUPCHAT_ROOM; delete e.GROUPCHAT_AGENT; }
  return e;
};
const session = (cwd, mode, ...args) => sessionWith({}, cwd, mode, ...args);
const sessionWith = (extra, cwd, mode, ...args) =>
  spawnSync(BIN, ["@all solve it", ...args], { cwd, env: env({ STUB_MODE: mode, ...extra }), encoding: "utf8", input: "", timeout: 60_000 });
const as = (room, who, args, input = "") =>
  spawnSync(BIN, args, { env: env({ GROUPCHAT_ROOM: room.dir, GROUPCHAT_AGENT: who }), encoding: "utf8", input });
const newRoom = () => Room.create(tmp(), { problem: "p", agents: ["codex", "claude"] });

test("messages reach the others once, and shell characters survive stdin", () => {
  const room = newRoom();
  as(room, "codex", ["say"], "use `foo` and $BAR\nline two");
  assert.match(as(room, "claude", ["read"]).stdout, /\[Codex\] use `foo` and \$BAR\nline two/);
  assert.match(as(room, "claude", ["read"]).stdout, /nothing new/);
  assert.match(as(room, "codex", ["read"]).stdout, /nothing new/);
});

test("a transcript reuses its snapshot until a complete message is appended", () => {
  const room = newRoom();
  const writer = new Room(room.dir);
  writer.post("codex", "first");
  const first = room.messages();
  assert.equal(room.messages(), first);
  assert.deepEqual(room.take("claude"), first);

  const line = Buffer.from(JSON.stringify({ from: "codex", kind: "say", text: "hello 🪿" }) + "\n");
  const split = line.indexOf("🪿") + 2;
  fs.appendFileSync(writer.logFile, line.subarray(0, split));
  assert.equal(room.messages(), first);
  assert.deepEqual(room.take("claude"), []);
  fs.appendFileSync(writer.logFile, line.subarray(split));
  assert.deepEqual(room.take("claude").map((message) => message.text), ["hello 🪿"]);
  assert.deepEqual(room.take("claude"), []);
  assert.equal(first.length, 1);
});

test("a transcript rereads a replaced or shortened log", () => {
  const room = newRoom();
  room.post("codex", "first");
  room.messages();
  fs.writeFileSync(`${room.logFile}.new`, JSON.stringify({ text: "replacement" }) + "\n");
  fs.renameSync(`${room.logFile}.new`, room.logFile);
  assert.deepEqual(room.messages(), [{ text: "replacement" }]);
  fs.truncateSync(room.logFile);
  assert.deepEqual(room.messages(), []);
  room.post("claude", "second");
  assert.deepEqual(room.messages().map((message) => message.text), ["second"]);
});

test("wait returns when a message arrives, and on timeout", async () => {
  const room = newRoom();
  setTimeout(() => room.post("codex", "ping"), 300);
  const child = spawn(BIN, ["wait", "--timeout", "10"], { env: env({ GROUPCHAT_ROOM: room.dir, GROUPCHAT_AGENT: "claude" }) });
  let out = "";
  for await (const chunk of child.stdout) out += chunk;
  assert.match(out, /ping/);
  assert.match(as(room, "claude", ["wait", "--timeout", "0.5"]).stdout, /nothing new yet/);
});

test("agents cannot start nested sessions", () => {
  assert.equal(as(newRoom(), "codex", ["solve this"]).status, 1);
});

test("every agent answers once, and it ends when they go quiet", () => {
  const cwd = tmp();
  const r = session(cwd, "ok");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(Room.latest(cwd).messages().map((m) => m.from).sort(), ["claude", "codex", "gemini", "grok"]);
});

test("only the lead wakes for a message, unless it calls on someone", () => {
  const cwd = tmp();
  const ask = (mode) => spawnSync(BIN, ["solve it"], { cwd, env: env({ STUB_MODE: mode }), encoding: "utf8", input: "" });
  assert.equal(ask("ok").status, 0);
  assert.equal(Room.latest(cwd).messages().length, 1);
  assert.equal(ask("delegate").status, 0);
  const room = Room.latest(cwd);
  const [lead, helper] = room.messages().map((m) => m.from);
  assert.deepEqual(room.messages().map((m) => m.text), [`@${helper} please check`, `checked by ${helper}`, `thanks from ${lead}`]);
  assert.equal(room.messages()[2].from, lead);
  assert.equal(fs.readdirSync(room.dir).filter((f) => f.startsWith("turns-")).length, 2);
});

test("the chosen lead takes messages that name nobody, unless it is away", () => {
  const first = (lead, question, extra = {}) => {
    const cwd = tmp();
    const file = path.join(cwd, "settings.json");
    fs.writeFileSync(file, JSON.stringify({ lead }));
    const r = spawnSync(BIN, [question], { cwd, env: env({ STUB_MODE: "ok", GROUPCHAT_SETTINGS: file, ...extra }), encoding: "utf8", input: "" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return Room.latest(cwd).messages().map((m) => m.from);
  };
  for (const lead of ["codex", "claude", "gemini", "grok"]) assert.deepEqual(first(lead, "solve it"), [lead]);
  assert.deepEqual(first("claude", "@gemini solve it"), ["gemini"]);
  const signedOut = tmp();
  fs.writeFileSync(path.join(signedOut, "claude"), "");
  const [instead, ...more] = first("claude", "solve it", { STUB_SIGNED_OUT: signedOut });
  assert.ok(["codex", "gemini", "grok"].includes(instead) && !more.length);
});

test("an idle agent is woken by a message, and may leave the reply unanswered", () => {
  const cwd = tmp();
  const r = spawnSync(BIN, ["@claude solve it", "-a", "codex,claude"], { cwd, env: env({ STUB_MODE: "wake" }), encoding: "utf8", input: "" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const room = Room.latest(cwd);
  assert.deepEqual(room.messages().map((m) => m.text), ["@codex question", "reply"]);
  assert.match(fs.readFileSync(path.join(room.dir, "turns-claude"), "utf8"), /^fresh\nresumed\n$/);
});

test("a crashing agent leaves and the rest finish", () => {
  const r = session(tmp(), "crash");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Gemini left: exit code 3/);
  assert.match(r.stdout, /answer from codex/);
});

test("after the lead runs out of quota, someone else leads the next message", { timeout: 12_000 }, async (t) => {
  const cwd = tmp();
  const child = spawn(process.execPath, ["--import", path.join(root, "test/stubs/terminal.js"), BIN, "-a", "codex,claude", "@codex @claude first question"], {
    cwd, env: env({ STUB_MODE: "quota", CODEX_HOME: cwd }), stdio: ["pipe", "ignore", "inherit"],
  });
  const exit = once(child, "exit");
  t.after(async () => { child.kill(); await exit; });
  const waitForReply = async (count) => {
    for (let i = 0; i < 100; i++) {
      const messages = Room.latest(cwd)?.messages().map((m) => m.text) ?? [];
      if (messages.filter((m) => m === "answer from claude").length === count) return messages;
      await delay(50);
    }
    assert.fail("Claude did not reply");
  };
  await waitForReply(1);
  child.stdin.write("@codex use the rest of your quota\r");
  const afterQuota = await waitForReply(2);
  assert.deepEqual(afterQuota.slice(-3), ["@codex use the rest of your quota", "Codex left: Usage limit reached", "answer from claude"]);
  child.stdin.write("next question\r");
  const afterNext = await waitForReply(3);
  assert.equal(afterNext[afterNext.indexOf("next question") + 1], "answer from claude");
  child.stdin.write("/quit\r");
  assert.deepEqual(await exit, [0, null]);
});

test("a lead who forgets to post is reminded once", () => {
  const cwd = tmp();
  assert.equal(session(cwd, "forgetful").status, 0);
  assert.equal(Room.latest(cwd).messages().length, 1);
  const r = session(tmp(), "silent");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /nobody answered/);
});

test("the time limit stops hung agents", () => {
  const r = session(tmp(), "hang", "--minutes", "0.02");
  assert.equal(r.status, 1);
  assert.match(r.stdout, /time limit/);
});

test("the time limit stops background jobs after their agents finish", () => {
  const cwd = tmp();
  const r = session(cwd, "background", "--agents", "codex", "--minutes", "0.025");
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /time limit/);
  const room = Room.latest(cwd);
  assert.deepEqual(jobs(room), []);
  assert.ok(room.messages().some((m) => m.text === "answer from codex"));
  assert.ok(!room.messages().some((m) => m.kind === "job"));
});

test("stop pauses queued turns and leaves an idle chat alone", { timeout: 12_000 }, async (t) => {
  const cwd = tmp();
  const child = spawn(process.execPath, ["--import", path.join(root, "test/stubs/terminal.js"), BIN, "--agents", "codex", "first question"], {
    cwd, env: { ...env({ STUB_MODE: "ok", CODEX_HOME: cwd }), GROUPCHAT_CHILD: "2" }, stdio: ["pipe", "ignore", "pipe"],
  });
  const exit = once(child, "exit");
  t.after(async () => { child.kill(); await exit; });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const transcript = () => Room.latest(cwd)?.messages().map((m) => m.text) ?? [];
  const replies = (messages) => messages.filter((m) => m === "answer from codex").length;
  const waitFor = async (condition) => {
    for (let i = 0; i < 100; i++) {
      const messages = transcript();
      if (condition(messages)) return messages;
      await delay(50);
    }
    assert.fail(stderr || JSON.stringify(transcript()));
  };

  await waitFor((messages) => replies(messages) === 1);
  await delay(500); // let the stub finish the turn in which it replied
  child.stdin.write("second question\r/stop\r");
  const stopped = await waitFor((messages) => messages.includes("everyone stopped") || replies(messages) > 1);
  assert.deepEqual(stopped, ["answer from codex", "second question", "everyone stopped"]);
  await delay(400);
  assert.deepEqual(transcript(), stopped);
  child.stdin.write("third question\r");
  await waitFor((messages) => replies(messages) === 2);
  await delay(500);
  child.stdin.write("/stop\r/update\r");
  const [, signal] = await exit;
  assert.equal(signal, null, stderr);
  assert.equal(Room.latest(cwd).takeOver().paused, false);
});

test("submitting and finishing turns wake the chat before the file poll", { timeout: 10_000 }, async (t) => {
  const cwd = tmp();
  const slowPoll = path.join(cwd, "slow-poll.mjs");
  fs.writeFileSync(slowPoll, `
    const timeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...args) => timeout(fn, ms === 250 ? 10_000 : ms, ...args);
  `);
  const child = spawn(process.execPath, ["--import", path.join(root, "test/stubs/terminal.js"), "--import", slowPoll, BIN,
    "--agents", "codex,claude", "@codex @claude first question"], {
    cwd, env: env({ STUB_MODE: "ok", CODEX_HOME: cwd }), stdio: ["pipe", "ignore", "inherit"],
  });
  const exit = once(child, "exit");
  t.after(async () => { child.kill(); await exit; });
  const waitForClaude = async (count) => {
    for (let i = 0; i < 100; i++) {
      const messages = Room.latest(cwd)?.messages() ?? [];
      if (messages.filter((m) => m.from === "claude").length === count) return;
      await delay(30);
    }
    assert.fail(`Claude did not reach reply ${count} before the file poll`);
  };

  await waitForClaude(1);
  child.stdin.write("@all second question\r");
  await waitForClaude(2);
  child.stdin.write("/quit\r");
  assert.deepEqual(await exit, [0, null]);
});

const SKIP_FLAGS = {
  codex: "--dangerously-bypass-approvals-and-sandbox",
  claude: "bypassPermissions",
  gemini: "--dangerously-skip-permissions",
  grok: "--always-approve",
};
const argsOf = (cwd, who) => fs.readFileSync(path.join(Room.latest(cwd).dir, `args-${who}`), "utf8");
const settingsWith = (value) => {
  const file = path.join(tmp(), "settings.json");
  fs.writeFileSync(file, JSON.stringify(value));
  return { GROUPCHAT_SETTINGS: file };
};

test("saved permissions and models reach every agent", () => {
  const cwd = tmp();
  const r = sessionWith(settingsWith({ skipPermissions: true, models: { codex: "m1", claude: "m2", gemini: "m3" }, efforts: { codex: "low", claude: "max" } }), cwd, "ok", "-m", "claude=override", "-e", "gemini=high");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const [who, flag] of Object.entries(SKIP_FLAGS)) assert.ok(argsOf(cwd, who).includes(flag), who);
  assert.match(argsOf(cwd, "codex"), /-m m1/);
  assert.match(argsOf(cwd, "claude"), /--model override/);
  assert.match(argsOf(cwd, "gemini"), /--model m3 --effort high/);
  assert.match(argsOf(cwd, "codex"), /model_reasoning_effort="low"/);
  assert.match(argsOf(cwd, "claude"), /--effort max/);
});

test("--no-dangerously-skip-permissions beats saved settings, and checks are on by default", () => {
  for (const [settings, ...flags] of [[{ skipPermissions: true }, "--no-dangerously-skip-permissions"], [{ skipPermissions: true }, "--no-yolo"], [{}], [{ skipPermissions: "false" }]]) {
    const cwd = tmp();
    assert.equal(sessionWith(settingsWith(settings), cwd, "ok", ...flags).status, 0);
    for (const [who, flag] of Object.entries(SKIP_FLAGS)) assert.ok(!argsOf(cwd, who).includes(flag), who);
  }
});

test("--yolo skips every agent's checks, and --version shows the version", () => {
  const cwd = tmp();
  assert.equal(session(cwd, "ok", "--yolo").status, 0);
  for (const [who, flag] of Object.entries(SKIP_FLAGS)) assert.ok(argsOf(cwd, who).includes(flag), who);
  assert.match(spawnSync(BIN, ["--version"], { env: env({}), encoding: "utf8" }).stdout, /^\d+\.\d+\.\d+\n$/);
});

test("codex writes only in the project, with internet access, unless checks are off", () => {
  const cwd = tmp();
  session(cwd, "ok");
  assert.match(argsOf(cwd, "codex"), /sandbox_mode="workspace-write".*network_access=true/);
});

test("agents get a clean browser, and codex no control of the user's apps", () => {
  const cwd = tmp();
  session(cwd, "ok", "--yolo");
  assert.match(argsOf(cwd, "codex"), /plugins\.unified-computer-use@openai-bundled\.enabled=false.*mcp_servers\.groupchat_browser\.args=.*--isolated/);
  assert.match(argsOf(cwd, "claude"), /--mcp-config \S+mcp_config\.json/);
  assert.match(argsOf(cwd, "gemini"), /--add-dir \S+browser /);
  sessionWith(settingsWith({ browser: "yours" }), cwd, "ok");
  assert.match(argsOf(cwd, "codex"), /bridge\.js.*"codex".*--autoConnect/);
  for (const who of ["claude", "gemini"]) assert.match(argsOf(cwd, who), new RegExp(`browser-${who}`));
});

test("a missing CLI is noted and the others carry on", () => {
  const cwd = tmp();
  const bin = tmp();
  for (const f of ["codex", "claude", "agent.js"]) fs.symlinkSync(path.join(root, "test/stubs", f), path.join(bin, f));
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  const r = sessionWith({ PATH: `${bin}:/usr/bin:/bin`, HOME: tmp() }, cwd, "ok");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /without Gemini: not installed/);
});

test("with nothing chosen, each agent runs its newest default model by name", () => {
  const cwd = tmp();
  const r = session(cwd, "ok");
  const labels = { codex: /Codex Sol 1\.10 high/, claude: /Claude Opus 9 high/, gemini: /Gemini Neon 1 high/, grok: /Grok 1\.10 high/ };
  assert.match(r.stdout, labels[Room.latest(cwd).messages()[0].from]);
  assert.match(argsOf(cwd, "codex"), /-m gpt-1\.10-sol -c model_reasoning_effort="high"/);
  assert.match(argsOf(cwd, "claude"), /--model opus --effort high/);
  assert.match(argsOf(cwd, "gemini"), /--model gemini-1-neon --effort high/);
  assert.match(argsOf(cwd, "grok"), /--model grok-1\.10 --effort high/);
});

test("the shared compaction point reaches each agent in its own terms", () => {
  const cwd = tmp();
  sessionWith(settingsWith({ compactAt: 50 }), cwd, "ok");
  assert.match(argsOf(cwd, "codex"), /model_auto_compact_token_limit=95000/); // half of 95% of 200k
  assert.match(argsOf(cwd, "claude"), /--autocompact 533000/); // Claude stops 33k short
  assert.match(argsOf(cwd, "gemini"), /compact-env=50%/);
  assert.match(argsOf(cwd, "grok"), /compact-env=50$/);
});

test("log replays the latest conversation", () => {
  const cwd = tmp();
  session(cwd, "ok");
  const r = spawnSync(BIN, ["log"], { cwd, env: env({}), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /› \S[^]*answer from codex/);
});

test("agents see the user's name if there is one", () => {
  assert.match(kickoff({ me: "codex", others: ["claude"], problem: "hi", name: "Sam" }), /and Sam \(the user\)[^]*\[Sam\] hi$/);
  assert.match(kickoff({ me: "codex", others: ["claude"], problem: "hi" }), /and the user\.[^]*\[user\] hi$/);
  const room = newRoom();
  room.post("you", "one", { name: "Sam" });
  room.post("you", "two");
  assert.match(as(room, "claude", ["read"]).stdout, /\[Sam\] one[^]*\[user\] two/);
});

test("resume continues the latest conversation with the same agents", () => {
  const cwd = tmp();
  session(cwd, "ok", "-a", "codex,claude");
  const r = session(cwd, "ok", "--resume");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const room = Room.latest(cwd);
  assert.deepEqual(room.messages().map((m) => m.from).sort(), ["claude", "claude", "codex", "codex", "you"]);
  assert.match(fs.readFileSync(path.join(room.dir, "turns-codex"), "utf8"), /^fresh\n(resumed\n)+$/);
  assert.match(session(tmp(), "ok", "--resume").stderr, /no conversations to resume/);
});

test("a new message resumes a chat that was paused before updating", () => {
  const cwd = tmp();
  const room = Room.create(cwd, { problem: "first question", agents: ["codex"] });
  room.post("codex", "first answer");
  fs.writeFileSync(room.sessionFile("codex"), "s-codex");
  room.handOver({ paused: true });

  const r = spawnSync(BIN, ["--resume", "second question"], {
    cwd, env: env({ STUB_MODE: "ok" }), encoding: "utf8", input: "", timeout: 2500,
  });
  assert.equal(r.status, 0, r.error?.message ?? r.stdout + r.stderr);
  assert.deepEqual(room.messages().map((m) => m.text), ["first answer", "second question", "answer from codex"]);
});

test("interrupting a chat opened from the first screen stops its agent", { timeout: 12_000 }, async (t) => {
  const cwd = tmp();
  const room = Room.create(cwd, { problem: "first question", agents: ["codex"] });
  const child = spawn(process.execPath, ["--import", path.join(root, "test/stubs/terminal.js"), BIN, "-a", "codex"], {
    cwd, env: env({ STUB_MODE: "job", CODEX_HOME: cwd }), stdio: ["pipe", "pipe", "inherit"],
  });
  const exit = once(child, "exit");
  let output = "";
  let pid;
  child.stdout.on("data", (chunk) => { output += chunk; });
  t.after(async () => {
    child.kill();
    await exit;
    if (pid) {
      try { process.kill(pid, "SIGTERM"); } catch (e) { if (e.code !== "ESRCH") throw e; }
    }
  });
  const waitFor = async (read) => {
    for (let i = 0; i < 100; i++) {
      const value = read();
      if (value) return value;
      await delay(50);
    }
    assert.fail("waited too long for the chat to open");
  };
  await waitFor(() => output.includes("what should they work on?"));
  child.stdin.write("/resume\r\r");
  const first = await waitFor(() => room.messages().find((m) => /^codex started \d+$/.test(m.text)));
  pid = Number(first.text.split(" ").at(-1));
  child.kill("SIGTERM");
  assert.deepEqual(await exit, [1, null]);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  pid = undefined;
});

test("versions compare by number", () => {
  assert.deepEqual([isNewer("0.10.0", "0.9.0"), isNewer("0.1.0", "0.1.0"), isNewer("0.1.0", "0.2.0")], [true, false, false]);
});

test("agents that are signed out or disconnected sit out, unless asked for", () => {
  const out = tmp();
  fs.writeFileSync(path.join(out, "agy"), "");
  const r = sessionWith({ STUB_SIGNED_OUT: out }, tmp(), "ok");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /without Gemini: signed out/);
  for (const n of ["codex", "claude", "grok"]) fs.writeFileSync(path.join(out, n), "");
  assert.match(sessionWith({ STUB_SIGNED_OUT: out }, tmp(), "ok").stderr, /no agents connected/);
  const saved = settingsWith({ off: ["codex"] });
  assert.match(sessionWith(saved, tmp(), "ok").stdout, /without Codex: disconnected/);
  assert.match(sessionWith(saved, tmp(), "ok", "-a", "codex").stdout, /answer from codex/);
});

test("one agent leads when named, even if others are ready earlier", () => {
  const cwd = tmp();
  const r = spawnSync(BIN, ["solve it, @Gemini, like codex did"], { cwd, env: env({ STUB_MODE: "ok" }), encoding: "utf8", input: "" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(Room.latest(cwd).messages()[0].from, "gemini");
});

test("the first prompt goes to one ready agent while another lookup waits", { timeout: 12_000 }, async (t) => {
  for (const [question, delayed] of [["@codex solve it", "STUB_GEMINI_STATUS_GATE"], ["solve it", "STUB_GEMINI_CATALOG_GATE"]]) {
    const cwd = tmp();
    const catalog = path.join(cwd, "catalog-ready");
    const reply = path.join(cwd, "reply-ready");
    const child = spawn(BIN, [question], {
      cwd, env: env({ STUB_MODE: "ok", CODEX_HOME: cwd, [delayed]: catalog, STUB_REPLY_GATE: reply, STUB_RECORD_PROMPTS: "1" }),
      stdio: ["ignore", "ignore", "inherit"],
    });
    const exit = once(child, "exit");
    t.after(async () => {
      for (const gate of [catalog, reply]) fs.writeFileSync(gate, "");
      child.kill();
      await exit;
    });

    const names = ["codex", "claude", "gemini", "grok"];
    const started = () => {
      const room = Room.latest(cwd);
      return room ? names.filter((name) => fs.existsSync(path.join(room.dir, `turns-${name}`))) : [];
    };
    for (let i = 0; i < 100 && !started().length; i++) await delay(30);
    assert.ok(started().length, "a ready agent should start before the other lookup finishes");
    await delay(350); // another scheduling pass while the lead has not replied
    const lead = started();
    assert.equal(lead.length, 1);
    assert.notEqual(lead[0], "gemini");
    if (question.startsWith("@")) assert.equal(lead[0], "codex");
    const prompt = fs.readFileSync(path.join(Room.latest(cwd).dir, `prompt-${lead[0]}`), "utf8");
    assert.match(prompt.split("\n")[0], /Gemini/);
    fs.writeFileSync(reply, "");
    fs.writeFileSync(catalog, "");
    assert.deepEqual(await exit, [0, null]);
    const messages = Room.latest(cwd).messages().map((message) => message.from);
    assert.deepEqual(messages, lead);
  }
});

test("submitting before a status check finishes waits before showing setup", { timeout: 10_000 }, async (t) => {
  const cwd = tmp();
  const status = path.join(cwd, "status-ready");
  for (const name of ["codex", "claude", "grok"]) fs.writeFileSync(path.join(cwd, name), "");
  const child = spawn(process.execPath, ["--import", path.join(root, "test/stubs/terminal.js"), BIN], {
    cwd, env: env({ STUB_MODE: "ok", STUB_SIGNED_OUT: cwd, STUB_GEMINI_STATUS_GATE: status, NO_COLOR: "1" }),
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exit = once(child, "exit");
  t.after(async () => { fs.writeFileSync(status, ""); child.kill(); await exit; });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  const waitFor = async (predicate) => {
    for (let i = 0; i < 100 && !predicate(); i++) await delay(30);
    assert.ok(predicate());
  };
  await waitFor(() => output.includes("\x1b[?1049h"));
  child.stdin.write("solve it\r");
  await delay(300);
  assert.doesNotMatch(output, /enter to sign in|enter to undefined/);
  fs.writeFileSync(status, "");
  await waitFor(() => Room.latest(cwd)?.messages().some((m) => m.from === "gemini"));
  assert.doesNotMatch(output, /enter to sign in|enter to undefined/);
  child.stdin.write("/quit\r");
  assert.deepEqual(await exit, [0, null]);
});

test("a resumed agent checks the account before reusing its conversation", () => {
  const cwd = tmp();
  const room = Room.create(cwd, { problem: "first question", agents: ["codex"] });
  room.useAccount("codex", "other@example.com");
  fs.writeFileSync(room.sessionFile("codex"), "previous-account-session");
  room.post("codex", "first answer");
  room.take("codex");

  const r = session(cwd, "ok", "--resume");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(fs.readFileSync(path.join(room.dir, "turns-codex"), "utf8"), /^fresh\n/);
  assert.doesNotMatch(argsOf(cwd, "codex"), /previous-account-session/);
});

test("the chat used last is the latest, not the one started last", async () => {
  const cwd = tmp();
  const first = Room.create(cwd, { problem: "one", agents: [] });
  await new Promise((r) => setTimeout(r, 15));
  const second = Room.create(cwd, { problem: "two", agents: [] });
  assert.deepEqual(Room.all(cwd).map((r) => r.info.problem), ["two", "one"]);
  await new Promise((r) => setTimeout(r, 15));
  first.handOver({ cut: ["codex"], paused: false });
  assert.equal(Room.latest(cwd).dir, first.dir);
  assert.deepEqual([first.takeOver().cut, first.takeOver(), second.takeOver()], [["codex"], {}, {}]);
});

test("an agent with another account starts over, and reads the whole chat", () => {
  const room = Room.create(tmp(), { problem: "one", agents: ["codex"] });
  room.post("claude", "hello");
  assert.equal(room.useAccount("codex", "a@example.com"), true);
  fs.writeFileSync(room.sessionFile("codex"), "s1");
  room.take("codex");
  assert.deepEqual([room.useAccount("codex", null), room.useAccount("codex", "a@example.com"), room.session("codex")], [true, true, "s1"]);
  assert.equal(room.useAccount("codex", "b@example.com"), false);
  assert.deepEqual([room.session("codex"), room.unread("codex").length], [null, 1]);
  assert.doesNotMatch(fs.readFileSync(room.accountFile("codex"), "utf8"), /@/);
});

test("a job outlives the turn that started it, and wakes only its owner", () => {
  const cwd = tmp();
  const r = session(cwd, "background", "--agents", "codex,gemini");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const room = Room.latest(cwd);
  const said = room.messages().filter((m) => m.kind === "say").map((m) => m.text);
  for (const who of ["codex", "gemini"]) assert.equal(said.filter((t) => t === `${who} was told: hello 42 exit code 0`).length, 1, said.join("\n"));
  assert.doesNotMatch(r.stdout, /Your job finished/);
  assert.deepEqual(jobs(room), []);
});

test("jobs can be stopped, all of them or one agent's", async () => {
  const room = Room.create(tmp(), { problem: "x", agents: [] });
  startJob(room, "codex", "sleep 30");
  startJob(room, "gemini", "sleep 30");
  const [a, b] = jobs(room);
  killJobs(room, a.who);
  assert.deepEqual(jobs(room).map((j) => j.who), [b.who]);
  killJobs(room);
  const gone = ({ pid }) => { try { process.kill(-pid, 0); return false; } catch { return true; } };
  for (let i = 0; i < 50 && ![a, b].every(gone); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok([a, b].every(gone));
});

test("it updates with whatever installed it", () => {
  const how = (folder) => updater(folder, "9.9.9");
  assert.deepEqual(how("/usr/local/lib/node_modules/groupchat.sh").run.slice(0, 6), ["npm", "install", "-g", "--prefix", "/usr/local", "groupchat.sh@9.9.9"]);
  const bun = how("/home/me/.bun/install/global/node_modules/groupchat.sh");
  assert.deepEqual(bun.run, ["bun", "add", "-g", "groupchat.sh@9.9.9"]);
  assert.deepEqual(bun.env, { BUN_INSTALL: "/home/me/.bun" });
  // Its old and new layouts. Neither can be started again in place.
  for (const folder of ["/home/me/.local/share/pnpm/global/5/.pnpm/groupchat.sh@0.1.2/node_modules/groupchat.sh", "/Users/me/Library/pnpm/store/v11/links/@/groupchat.sh/0.1.2/7e44/node_modules/groupchat.sh"]) {
    assert.deepEqual(how(folder), { tell: "pnpm add -g groupchat.sh@latest" });
  }
  assert.equal(how("/home/me/.npm/_npx/1a2b/node_modules/groupchat.sh"), null);
});

test("an agent that was refused permission to post does not just look silent", () => {
  const r = session(tmp(), "refused");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.match(/Gemini did not reply: it was refused permission/g)?.length, 1, r.stdout);
  assert.doesNotMatch(session(tmp(), "ok").stdout, /did not reply/);
});

test("calling on an agent by its model reaches it, under its own name", () => {
  const cwd = tmp();
  const r = spawnSync(BIN, ["@neon solve it"], { cwd, env: env({ STUB_MODE: "ok" }), encoding: "utf8", input: "", timeout: 60_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const { problem, shown, handles } = Room.latest(cwd).info;
  assert.deepEqual([problem, shown, handles], ["@gemini solve it", "@neon solve it", { neon: "gemini" }]);
  const log = spawnSync(BIN, ["log"], { cwd, env: env({}), encoding: "utf8" }).stdout;
  assert.ok(log.includes("@neon solve it") && !log.includes("@gemini"), log);
  assert.deepEqual(Room.latest(cwd).messages().map((m) => m.from), ["gemini"]);
});

for (const [mode, account] of [["ok", "new@example.com"], ["giveup", "old@example.com"]]) test(`/login ${mode === "ok" ? "switches an agent to another account" : "keeps the account if the user gives up"}`, { timeout: 30_000 }, async (t) => {
  const cwd = tmp();
  const accounts = tmp();
  const child = spawn(process.execPath, ["--import", path.join(root, "test/stubs/terminal.js"), BIN, "--agents", "claude"], {
    cwd, env: env({ STUB_MODE: mode, STUB_SIGNED_OUT: accounts, NO_COLOR: "1", GROUPCHAT_SETTINGS: path.join(tmp(), "settings.json") }), stdio: ["pipe", "pipe", "inherit"],
  });
  const exit = once(child, "exit");
  t.after(async () => { child.kill(); await exit; });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  const waitFor = async (predicate) => {
    for (let i = 0; i < 200 && !predicate(); i++) await delay(30);
    assert.ok(predicate(), output.slice(-2000));
  };
  const login = async (email) => {
    output = "";
    for (let i = 0; i < 20 && !output.includes(`(now ${email})`); i++) {
      child.stdin.write("\x1b[C"); // closes the list
      await delay(100);
      child.stdin.write("/login\r");
      await delay(200);
    }
    assert.ok(output.includes(`use another account (now ${email})`), output.slice(-2000));
  };
  await waitFor(() => output.includes("Claude"));
  await login("old@example.com");
  child.stdin.write("\r");
  await waitFor(() => output.includes("opening your browser"));
  await delay(1200);
  await login(account);
  child.stdin.write("\x1b[C"); // closes the list
  await delay(100);
  child.stdin.write("/quit\r");
  assert.deepEqual(await exit, [0, null]);
});

test("the user is told when someone they call on cannot hear it", { timeout: 30_000 }, async (t) => {
  const cwd = tmp();
  const signedOut = tmp();
  fs.writeFileSync(path.join(signedOut, "agy"), "");
  const child = spawn(process.execPath, ["--import", path.join(root, "test/stubs/terminal.js"), BIN, "--agents", "claude,gemini"], {
    cwd, env: env({ STUB_MODE: "ok", STUB_SIGNED_OUT: signedOut, NO_COLOR: "1" }), stdio: ["pipe", "pipe", "inherit"],
  });
  const exit = once(child, "exit");
  t.after(async () => { child.kill(); await exit; });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  const says = async (message, expected) => {
    output = "";
    for (let i = 0; i < 100 && !output.includes(expected); i++) {
      if (i % 20 === 0) child.stdin.write(`${message}\r`); // it may not know yet
      await delay(30);
    }
    assert.ok(output.includes(expected), output.slice(-1500));
  };
  await says("@gemini hi", "Gemini isn't connected, use /login");
  await says("@codex hi", "Codex isn't in this chat");
  const last = () => Room.latest(cwd).messages().findLast((m) => m.from === "you");
  assert.deepEqual(last().off, ["codex"]);
  await says("@gemini again", "Gemini isn't connected, use /login");
  assert.deepEqual(last().off, ["gemini"]);
  await says("@haiku hi", "Claude is running Opus 9, press ↓ to change it");
  await delay(200);
  assert.ok(Room.latest(cwd).messages().some((m) => m.from === "you" && m.text === "@haiku hi")); // sent all the same
  output = "";
  child.stdin.write("@");
  await delay(200);
  for (const row of [/@claude +Opus 9/, /@opus +Opus 9/, /@all +everyone/]) assert.match(output, row);
  child.stdin.write("\x7f");
  await delay(100);
  output = "";
  child.stdin.write("@opus thanks\r");
  await delay(400);
  assert.doesNotMatch(output, /isn't|is running/);
  const { text, shown, handles, off } = last();
  assert.deepEqual([text, shown, handles, off], ["@claude thanks", "@opus thanks", { opus: "claude" }, undefined]);
  child.stdin.write("/quit\r");
  assert.deepEqual(await exit, [0, null]);
  assert.match(spawnSync(BIN, ["@haiku hi", "--agents", "claude"], { cwd: tmp(), env: env({ STUB_MODE: "ok" }), encoding: "utf8", input: "" }).stdout, /Claude is running Opus 9/);
});
