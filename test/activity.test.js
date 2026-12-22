import assert from "node:assert/strict";
import { test } from "node:test";
import { describe, isChat } from "../src/activity.js";
import { AGENTS } from "../src/agents.js";

test("actions are described briefly, and talking in the chat is not one", () => {
  const read = (what) => ({ kind: "read", what }), run = (what) => ({ kind: "run", what });
  assert.equal(describe(read("/a/b/src/x.js"), "/a/b"), "read src/x.js");
  assert.equal(describe(run(`/bin/zsh -lc "npm test\n -- auth"`)), "$ npm test -- auth");
  const chat = (what) => isChat(run(what));
  assert.deepEqual([`/bin/zsh -lc "groupchat say 'hi'"`, "cd /x && groupchat read", `/bin/zsh -lc 'zsh -lc "groupchat say hi"'`, "touch a && groupchat say hi", "grep -r 'groupchat say' ."].map(chat), [true, true, true, false, false]);
  const shown = (what) => describe(run(what));
  assert.equal(shown("PYTHONDONTWRITEBYTECODE=1 .venv/bin/python -m pytest -q"), "$ python -m pytest -q");
  assert.equal(shown(`cd "/a b" && A=1 B="x y" npm test`), "$ npm test");
  assert.equal(shown("/usr/bin/env node a.js"), "$ env node a.js");
  assert.deepEqual(["V=$(mktemp -d)/x", "A=1", "./run.sh", "ls src/a/b", "cd src"].map(shown), ["$ V=$(mktemp -d)/x", "$ A=1", "$ ./run.sh", "$ ls src/a/b", "$ cd src"]);
  assert.equal(describe(read("/etc/hosts"), "/a/b"), "read /etc/hosts");
});

test("each CLI's tools are understood", () => {
  const claude = (...content) => AGENTS.claude.parse({ type: "assistant", message: { content: content.map((c) => ({ type: "tool_use", ...c })) } }).actions;
  assert.deepEqual(claude({ name: "Read", input: { file_path: "a" } }, { name: "Bash", input: { command: "ls" } }, { name: "Task", input: {} }),
    [{ kind: "read", what: "a" }, { kind: "run", what: "ls" }, { kind: "tool", what: "Task" }]);
  const gemini = (tool_name, parameters) => AGENTS.gemini.parse({ step_update: { step_type: "tool", state: "ACTIVE", tool_name, tool_info: { parameters } } }).actions[0];
  assert.deepEqual([gemini("write_file", { Path: "b" }), gemini("run_command", { CommandLine: "ls" })], [{ kind: "edit", what: "b" }, { kind: "run", what: "ls" }]);
  assert.deepEqual(AGENTS.codex.parse({ type: "item.completed", item: { type: "file_change", changes: [{ path: "c" }] } }).actions, [{ kind: "edit", what: "c" }]);
});

test("browser use is recognised in each CLI", () => {
  const input = { url: "http://localhost:3000" };
  const actions = [
    AGENTS.codex.parse({ type: "item.started", item: { type: "mcp_tool_call", server: "groupchat_browser", tool: "new_page", arguments: input } }),
    AGENTS.claude.parse({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__groupchat_browser__new_page", input }] } }),
    AGENTS.gemini.parse({ step_update: { step_type: "tool", state: "ACTIVE", tool_name: "call_mcp_tool", tool_info: { parameters: { ServerName: "groupchat_browser", ToolName: "new_page", Arguments: input } } } }),
  ].map((parsed) => parsed.actions.map((a) => describe(a)));
  assert.deepEqual(actions, Array(3).fill(["browser http://localhost:3000"]));
  const [click] = AGENTS.claude.parse({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__groupchat_browser__take_screenshot", input: {} }] } }).actions;
  assert.equal(describe(click), "browser take screenshot");
});
