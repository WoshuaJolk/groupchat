import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { address, calledIn, callsOn, handlesOf } from "../src/room.js";
import { mentions } from "../src/style.js";

test("mentions of agents are told apart from the text around them", () => {
  const rest = (s) => `[${s}]`;
  assert.equal(mentions("hey @Codex, ask @gemini.", rest), "[hey ]@Codex[, ask ]@gemini[.]");
  assert.equal(mentions("@claude", rest), "@claude");
  assert.equal(mentions("ok @all, go", rest), "[ok ]@all[, go]");
  assert.deepEqual(["@all go", "@codex go", "@claude go", "codex"].map((s) => callsOn("codex", s)), [true, true, false, false]);
  for (const s of ["me@gemini.com", "@claude/sdk", "@codexes", "@allow", "all", "@josh", "codex", "@gemini-cli", "a/@codex"]) assert.equal(mentions(s, rest), `[${s}]`);
});

test("in the chat a mention is only bold", () => {
  assert.equal(mentions("hey @codex", (s) => s, (s) => `*${s}*`), "hey *@codex*");
});

test("an agent can be called on by its model, but not by what all of a maker's are called", () => {
  assert.deepEqual(["opus", "gemini-helium", "gpt-6.2-sol", "claude-fable-5[1m]"].map(handlesOf), [["opus"], ["helium", "gemini-helium"], ["sol", "gpt-6.2-sol"], ["fable"]]);
  const handles = { helium: "gemini", "gpt-6.2-sol": "codex", opus: "claude" };
  assert.equal(address("@Helium and @gpt-6.2-sol, ask @opus.", handles), "@gemini and @codex, ask @claude.");
  for (const s of ["helium", "me@opus.com", "@opus/x", "@opus-5", "@gpt-6x2-sol", "@codex"]) assert.equal(address(s, handles), s);
  assert.equal(address("@opus", {}), "@opus");
  assert.equal(mentions("ask @opus now", (s) => `[${s}]`, (s) => `*${s}*`, handles), "[ask ]*@opus*[ now]");
});

test("a sent message keeps the model's name, as bold as an agent's", () => {
  const handles = { opus: "claude", helium: "gemini" };
  assert.deepEqual(calledIn("ask @Opus, not helium", handles), { opus: "claude" });
  const script = `
    Object.assign(process.stdout, { isTTY: true, columns: 80 });
    const { message } = await import("./src/style.js");
    const show = (text, more) => message({ from: "you", text, ...more });
    const drawn = [show("hey @claude go"), show("hey @claude go", { shown: "hey @opus go", handles: { opus: "claude" } })];
    process.stderr.write(JSON.stringify(drawn));
  `;
  const env = { ...process.env };
  delete env.NO_COLOR;
  const [agent, model] = JSON.parse(spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env }).stderr);
  assert.match(agent, /\x1b\[1[;m][^@]*@claude/);
  assert.equal(model, agent.replace("@claude", "@opus"));
});

test("only those who can hear it stand out", () => {
  const draw = (s, off) => mentions(s, (t) => t, (t) => `*${t}*`, { helium: "gemini" }, off);
  assert.equal(draw("@gemini, @Helium, @codex and @all", ["gemini"]), "@gemini, @Helium, *@codex* and *@all*");
  assert.equal(draw("@gemini, @helium", []), "*@gemini*, *@helium*");
});
