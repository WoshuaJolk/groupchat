import assert from "node:assert/strict";
import { test } from "node:test";
import { callsOn } from "../src/room.js";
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
