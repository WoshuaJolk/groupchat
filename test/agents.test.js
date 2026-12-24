import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENTS, agyChatRules, POWERSHELL_CHAT } from "../src/agents.js";
import { BROWSER } from "../src/browser.js";

test("Claude preapproves chat messages and reads without preapproving jobs", () => {
  const { args } = AGENTS.claude.command({ prompt: "hi", browser: "/browser", compact: {} });
  const start = args.indexOf("--allowedTools");
  assert.notEqual(start, -1);
  assert.deepEqual(args.slice(start + 1), [
    "Bash(groupchat say *)", "Bash(groupchat read)", "Bash(groupchat wait *)", `mcp__${BROWSER}`,
  ]);
});

test("on Windows Gemini may post, read and wait, and nothing can be added to that", () => {
  const allowed = (s) => POWERSHELL_CHAT.some((rule) => new RegExp(`^(?:${rule})$`).test(s));
  const encoding = "$OutputEncoding = [Text.UTF8Encoding]::new($false)\n";
  const post = (s) => `${encoding}@'\n${s}\n'@ | groupchat say`;
  for (const s of [post("hi"), post("it's $x; (fine)\n\n'quoted' and ’@ inside"), post("a\r\nb").replaceAll("\n", "\r\n").replaceAll("\r\r", "\r"), "'it''s ok' | groupchat say",
    "groupchat say 'hi'", "groupchat read", "groupchat wait", "groupchat wait --timeout 60\n"]) assert.ok(allowed(s), s);
  for (const s of [`${post("hi")}; rm x`, `${post("hi")}\nrm x`, post("hi\n'@; rm x; @'\nho"), post("hi\n’@; rm x; @'\nho"), post("hi\r'@; rm x; @'\rho"), `rm x; ${post("hi")}`,
    'groupchat say "$(rm x)"', "groupchat say 'a’; rm x; ’b'", "groupchat say hi; rm x", "groupchat read; rm x", "groupchat wait --timeout 5; rm x", "groupchat run 'rm x'", "@\"\n$(rm x)\n\"@ | groupchat say"]) assert.ok(!allowed(s), s);
});

test("the rules for the chat are added to the user's own, or left out if those cannot be read", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-agy-")), "settings.json");
  const rules = POWERSHELL_CHAT.map((rule) => `command(regex:${rule})`);
  const given = () => JSON.parse(agyChatRules(file)[1]);
  assert.deepEqual(given(), { permissions: { allow: rules } });
  fs.writeFileSync(file, JSON.stringify({ model: "x", permissions: { allow: ["command(gh)"], deny: ["command(rm)"] } }));
  assert.deepEqual(given(), { permissions: { allow: ["command(gh)", ...rules], deny: ["command(rm)"] } });
  fs.writeFileSync(file, "{ // mine");
  assert.deepEqual(agyChatRules(file), []);
});

test("Gemini says when it was refused something, although its turn is a success", () => {
  const { parse } = AGENTS.gemini;
  assert.deepEqual(parse({ event: "result", result: { status: "SUCCESS", denied_actions: [{ action: "command" }] } }), { refused: true });
  assert.deepEqual(parse({ event: "result", result: { status: "SUCCESS" } }), {});
});

test("Grok preapproves chat messages, and takes the prompt on stdin", () => {
  const { args, stdin, env } = AGENTS.grok.command({ prompt: "hi", session: "s1", model: "grok-1", effort: "high", compact: { percent: 70 } });
  assert.deepEqual(args.flatMap((a, i) => (args[i - 1] === "--allow" ? [a] : [])), [
    "Bash(groupchat say*)", "Bash(groupchat read)", "Bash(groupchat wait*)",
  ]);
  assert.match(args.join(" "), /--permission-mode auto .*--model grok-1 --effort high --resume s1 -p$/);
  assert.deepEqual([stdin, env], ["hi", { GROK_AUTO_COMPACT_THRESHOLD_PERCENT: "70", GROK_SHARED_DAEMON: "0" }]);
});

test("Grok's events give its conversation, context, actions and errors", () => {
  const { parse } = AGENTS.grok;
  const use = (name, input) => parse({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } }).actions[0];
  assert.deepEqual([
    use("run_terminal_command", { command: "npm test" }), use("read_file", { target_file: "a.js" }), use("search_replace", { file_path: "b.js" }),
    use("list_dir", { target_directory: "src" }), use("use_tool", { tool_name: "linear__get_issue", tool_input: {} }),
  ], [
    { kind: "run", what: "npm test" }, { kind: "read", what: "a.js" }, { kind: "edit", what: "b.js" },
    { kind: "search", what: "src" }, { kind: "tool", what: "linear__get_issue" },
  ]);
  const usage = { input_tokens: 1000, cache_read_input_tokens: 200, output_tokens: 34 };
  assert.deepEqual(parse({ type: "assistant", session_id: "s1", message: { content: [], usage } }), { session: "s1", context: { used: 1234 } });
  assert.equal(parse({ type: "assistant", parent_tool_use_id: "t1", message: { content: [], usage } }).context, undefined);
  assert.equal(parse({ type: "assistant", message: { content: [], usage: { input_tokens: 0, output_tokens: 0 } } }).context, undefined);
  assert.deepEqual(parse({ type: "result", is_error: true, subtype: "error_during_execution", errors: ["Not signed in."], session_id: "" }), { error: "Not signed in." });
  assert.deepEqual(parse({ type: "result", is_error: false, result: "done" }), {});
});
