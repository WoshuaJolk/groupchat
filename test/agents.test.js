import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENTS } from "../src/agents.js";
import { BROWSER } from "../src/browser.js";

test("Claude preapproves chat messages and reads without preapproving jobs", () => {
  const { args } = AGENTS.claude.command({ prompt: "hi", browser: "/browser", compact: {} });
  const start = args.indexOf("--allowedTools");
  assert.notEqual(start, -1);
  assert.deepEqual(args.slice(start + 1), [
    "Bash(groupchat say *)", "Bash(groupchat read)", "Bash(groupchat wait *)", `mcp__${BROWSER}`,
  ]);
});
