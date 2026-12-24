// One adapter per CLI: how to start or resume a headless turn, and how to read
// its JSON event stream. parse() returns { session?, actions?, error?, refused?,
// context? }; for actions see activity.js.
//
// `browser` is a folder from browser.js.
// `compact` is { percent, window }: how full the context may get, and its size.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toolKind } from "./activity.js";
import { BROWSER, browserConfig, browserServer } from "./browser.js";

const browsing = (tool, input) => ({ kind: "browser", what: input?.url ?? tool.replace(/_/g, " ") });

// Codex would otherwise control the user's own apps, and so their logins.
const codexBrowser = (dir) => {
  const { command, args } = browserServer(dir);
  return [
    ...["browser", "computer-use", "unified-computer-use"].map((name) => `plugins.${name}@openai-bundled.enabled=false`),
    `mcp_servers.${BROWSER}.command=${JSON.stringify(command)}`,
    `mcp_servers.${BROWSER}.args=${JSON.stringify(args)}`,
    `mcp_servers.${BROWSER}.startup_timeout_sec=60`,
    `mcp_servers.${BROWSER}.tool_timeout_sec=300`, // the user may first have to allow it
    `mcp_servers.${BROWSER}.default_tools_approval_mode="approve"`,
  ].flatMap((setting) => ["-c", setting]);
};

// Where agy has no sandbox, as on Windows before 11 24H2, it refuses every command
// that it cannot ask about, the ones to talk in the chat included. So those are
// allowed by name. On Windows a rule has to match the whole command, and only
// text that PowerShell takes literally may be in it. It has five kinds of '.
const QUOTE = "'\u2018\u2019\u201a\u201b";
const LINE = `(?:[^${QUOTE}\\r\\n][^\\r\\n]*|[${QUOTE}](?:[^@\\r\\n][^\\r\\n]*)?)?`;
const HERE_STRING = `@'[ \\t]*\\r?\\n(?:${LINE}\\r?\\n)*'@`;
const STRING = `'(?:[^${QUOTE}]|'')*'`;
export const POWERSHELL_CHAT = [
  `(?:\\$OutputEncoding = \\[Text\\.UTF8Encoding\\]::new\\(\\$false\\)\\s*[;\\n]\\s*)?(?:${HERE_STRING}|${STRING}) \\| groupchat say\\s*`,
  `groupchat say ${STRING}\\s*`, "groupchat read\\s*", "groupchat wait(?: --timeout \\d+)?\\s*",
];
// These would replace the user's own rules, so they are added to them. If those
// cannot be read, nothing is changed, as some may be there to forbid something.
export function agyChatRules(file = path.join(os.homedir(), ".gemini/antigravity-cli/settings.json")) {
  try {
    const { permissions = {} } = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    const allow = [...(permissions.allow ?? []), ...POWERSHELL_CHAT.map((rule) => `command(regex:${rule})`)];
    return ["--settings", JSON.stringify({ permissions: { ...permissions, allow } })];
  } catch {
    return [];
  }
}

// Codex may write in the project folder only, and use the internet like the others.
const CODEX_SANDBOX = [
  'sandbox_mode="workspace-write"',
  "sandbox_workspace_write.network_access=true",
  // Windows has several sandboxes: use the newest where the PC has it, or else Codex's usual one.
  ...(process.platform === "win32" ? ["features.prefer_mxc=true"] : []),
].flatMap((setting) => ["-c", setting]);

export const AGENTS = {
  codex: {
    bin: "codex",
    command({ prompt, session, skipPermissions, browser, model, effort, compact }) {
      const args = ["exec", "--json", "--skip-git-repo-check", ...codexBrowser(browser)];
      if (skipPermissions) args.push("--dangerously-bypass-approvals-and-sandbox");
      else args.push(...CODEX_SANDBOX, "-c", 'approval_policy="never"');
      if (model) args.push("-m", model);
      if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
      if (compact.window) args.push("-c", `model_auto_compact_token_limit=${Math.floor(compact.window * compact.percent / 100)}`);
      if (session) args.push("resume", session);
      return { args: [...args, "-"], stdin: prompt };
    },
    parse(e) {
      if (e.type === "thread.started") return { session: e.thread_id };
      if (e.type === "item.started" && e.item?.type === "command_execution") return { actions: [{ kind: "run", what: e.item.command }] };
      if (e.type === "item.started" && e.item?.type === "web_search") return { actions: [{ kind: "search", what: "the web" }] };
      if (e.type === "item.started" && e.item?.type === "mcp_tool_call" && e.item.server === BROWSER) return { actions: [browsing(e.item.tool, e.item.arguments)] };
      if (e.type === "item.completed" && e.item?.type === "file_change") {
        return { actions: (e.item.changes ?? []).map((c) => ({ kind: "edit", what: c.path })) };
      }
      // Plain "error" events are only warnings, such as a changed model.
      if (e.type === "turn.failed") return { error: e.error?.message ?? "turn failed" };
      return {};
    },
  },

  claude: {
    bin: "claude",
    live: true, // takes messages while a background job runs
    command({ prompt, session, skipPermissions, browser, model, effort, compact }) {
      const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
      args.push("--permission-mode", skipPermissions ? "bypassPermissions" : "auto");
      if (model) args.push("--model", model);
      if (effort) args.push("--effort", effort);
      if (compact.window) {
        // Claude compacts this many tokens short of the window it is given.
        const window = Math.floor(compact.window * compact.percent / 100) + 33_000;
        args.push("--autocompact", String(Math.max(100_000, Math.min(window, compact.window))));
      }
      if (session) args.push("--resume", session);
      // Background jobs go through the normal Bash permission checks.
      args.push("--mcp-config", browserConfig(browser), "--allowedTools",
        "Bash(groupchat say *)", "Bash(groupchat read)", "Bash(groupchat wait *)", `mcp__${BROWSER}`);
      return { args, stdin: this.message(prompt) };
    },
    message: (prompt) => JSON.stringify({ type: "user", message: { role: "user", content: prompt } }),
    parse(e) {
      const out = {};
      if (e.session_id) out.session = e.session_id;
      if (e.subtype === "background_tasks_changed") out.jobs = e.tasks.length;
      if (e.type === "result") out.resting = true;
      if (e.type === "assistant") out.resting = false;
      if (e.type === "assistant") {
        const tools = (e.message?.content ?? []).filter((c) => c.type === "tool_use");
        if (tools.length) {
          out.actions = tools.map((t) => (t.name === "Bash" ? { kind: "run", what: t.input?.command ?? "" }
            : t.name.startsWith(`mcp__${BROWSER}__`) ? browsing(t.name.split("__")[2], t.input)
            : { kind: toolKind(t.name), what: t.input?.file_path ?? t.input?.pattern ?? t.input?.query ?? t.name }));
        }
      }
      const u = e.parent_tool_use_id ? null : e.message?.usage; // subagents have their own
      if (e.type === "assistant" && u) {
        out.context = { used: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0) };
      }
      if (e.type === "result" && e.is_error) out.error = e.result ?? e.subtype;
      return out;
    },
  },

  // Gemini models, through Google's Antigravity CLI.
  gemini: {
    bin: "agy",
    command({ prompt, session, skipPermissions, browser, model, effort, compact }) {
      // --no-server: a shared server would not carry this process's environment,
      // which is how the agent's shell knows its room and name.
      const args = ["--no-server", "--output-format", "stream-json", "--add-dir", browser];
      if (skipPermissions) args.push("--dangerously-skip-permissions");
      else args.push("--mode", "auto", ...(process.platform === "win32" ? agyChatRules() : []));
      if (model) args.push("--model", model);
      // agy rejects an effort alongside a model name that already includes one.
      if (effort && !/-(low|medium|high|xhigh)$/.test(model ?? "")) args.push("--effort", effort);
      if (session) args.push("--conversation", session);
      return { args: [...args, "-p", prompt], stdin: "", env: { AGY_CLI_AUTO_COMPACT_OVERRIDE: `${compact.percent}%` } };
    },
    parse(e) {
      const out = {};
      if (e.conversation_id) out.session = e.conversation_id;
      const step = e.step_update;
      if (step?.step_type === "tool" && step.state === "ACTIVE") {
        const p = step.tool_info?.parameters ?? {};
        out.actions = [p.CommandLine ? { kind: "run", what: p.CommandLine }
          : p.ServerName === BROWSER ? browsing(p.ToolName, p.Arguments)
          : { kind: toolKind(step.tool_name), what: p.Path ?? p.TargetFile ?? p.AbsolutePath ?? step.tool_name }];
      }
      // agy does not say how large the window is, only how much is in it.
      const u = step?.usage;
      if (u) out.context = { used: (u.input_tokens ?? 0) + (u.cache_read_tokens ?? 0) + (u.output_tokens ?? 0) };
      if (e.event === "result" && e.result?.denied_actions?.length) out.refused = true; // still a "SUCCESS"
      if (e.event === "result" && e.result?.status !== "SUCCESS") out.error = e.result?.error ?? e.result?.status;
      return out;
    },
  },

  // Grok Build, xAI's own CLI. Its version 2 has no way to add a browser for one
  // session, but it can search and read the web by itself.
  grok: {
    bin: "grok",
    noBrowser: true,
    command({ prompt, session, skipPermissions, model, effort, compact }) {
      const args = ["--output-format", "streaming-messages-json"];
      if (skipPermissions) args.push("--always-approve");
      else {
        // Without the space before the *, as Grok does not match "say <<'EOF'" with one.
        const allowed = ["Bash(groupchat say*)", "Bash(groupchat read)", "Bash(groupchat wait*)"];
        args.push("--permission-mode", "auto", ...allowed.flatMap((rule) => ["--allow", rule]));
      }
      if (model) args.push("--model", model);
      if (effort) args.push("--effort", effort);
      if (session) args.push("--resume", session);
      // With nothing after -p it reads the prompt from stdin.
      const env = {
        GROK_AUTO_COMPACT_THRESHOLD_PERCENT: String(compact.percent),
        GROK_SHARED_DAEMON: "0", // for the same reason as agy's --no-server
      };
      return { args: [...args, "-p"], stdin: prompt, env };
    },
    parse(e) {
      const out = {};
      if (e.session_id) out.session = e.session_id;
      if (e.type === "assistant") {
        const tools = (e.message?.content ?? []).filter((c) => c.type === "tool_use" || c.type === "server_tool_use");
        if (tools.length) {
          out.actions = tools.map(({ name, input }) => (name === "run_terminal_command" ? { kind: "run", what: input?.command ?? "" }
            : { kind: name === "search_replace" ? "edit" : toolKind(name), what: input?.file_path ?? input?.target_file ?? input?.target_directory ?? input?.pattern ?? input?.query ?? input?.tool_name ?? name }));
        }
        const u = e.parent_tool_use_id ? null : e.message?.usage; // subagents have their own
        const used = (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.output_tokens ?? 0);
        if (used) out.context = { used }; // version 2 only says 0: see grokContext
      }
      if (e.type === "result" && e.is_error) out.error = e.errors?.join("\n") || e.result || e.subtype;
      return out;
    },
  },
};
