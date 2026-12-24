import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AGENTS } from "../src/agents.js";
import { BROWSER, browserAgent, browserServer, grokAgent } from "../src/browser.js";

test("Claude preapproves chat messages and reads without preapproving jobs", () => {
  const { args } = AGENTS.claude.command({ prompt: "hi", browser: "/browser", compact: {} });
  const start = args.indexOf("--allowedTools");
  assert.notEqual(start, -1);
  assert.deepEqual(args.slice(start + 1), [
    "Bash(groupchat say *)", "Bash(groupchat read)", "Bash(groupchat wait *)", `mcp__${BROWSER}`,
  ]);
});

test("Grok preapproves chat messages and its browser, and takes the prompt on stdin", () => {
  const { args, stdin, env } = AGENTS.grok.command({ prompt: "hi", session: "s1", browser: "/browser", model: "grok-1", effort: "high", compact: { percent: 70 } });
  assert.deepEqual(args.flatMap((a, i) => (args[i - 1] === "--allow" ? [a] : [])), [
    "Bash(groupchat say*)", "Bash(groupchat read)", "Bash(groupchat wait*)", `MCPTool(${BROWSER}__*)`,
  ]);
  assert.match(args.join(" "), /--permission-mode auto .*--model grok-1 --effort high --resume s1 -p$/);
  assert.deepEqual([stdin, env], ["hi", { GROK_AUTO_COMPACT_THRESHOLD_PERCENT: "70" }]);
});

test("Grok's agent file has the same browser as the others", () => {
  const dir = path.join(import.meta.dirname, "../src/browser");
  assert.equal(fs.readFileSync(browserAgent(dir), "utf8"), grokAgent(browserServer(dir)));
});

test("Grok's events give its conversation, context, actions and errors", () => {
  const { parse } = AGENTS.grok;
  const use = (name, input) => parse({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } }).actions[0];
  assert.deepEqual([
    use("run_terminal_command", { command: "npm test" }), use("read_file", { target_file: "a.js" }), use("search_replace", { file_path: "b.js" }),
    use("list_dir", { target_directory: "src" }), use("use_tool", { tool_name: `${BROWSER}__new_page`, tool_input: { url: "https://a.example" } }),
    use("use_tool", { tool_name: "linear__get_issue", tool_input: {} }),
  ], [
    { kind: "run", what: "npm test" }, { kind: "read", what: "a.js" }, { kind: "edit", what: "b.js" },
    { kind: "search", what: "src" }, { kind: "browser", what: "https://a.example" }, { kind: "tool", what: "linear__get_issue" },
  ]);
  const usage = { input_tokens: 1000, cache_read_input_tokens: 200, output_tokens: 34 };
  assert.deepEqual(parse({ type: "assistant", session_id: "s1", message: { content: [], usage } }), { session: "s1", context: { used: 1234 } });
  assert.equal(parse({ type: "assistant", parent_tool_use_id: "t1", message: { content: [], usage } }).context, undefined);
  assert.deepEqual(parse({ type: "result", is_error: true, subtype: "error_during_execution", errors: ["Not signed in."], session_id: "" }), { error: "Not signed in." });
  assert.deepEqual(parse({ type: "result", is_error: false, result: "done" }), {});
});
