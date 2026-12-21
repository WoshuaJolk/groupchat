// One adapter per CLI: how to start or resume a headless turn, and how to read
// its JSON event stream. parse() returns { session?, activity?, error?, context? }.
// `compact` is { percent, window }: how full the context may get, and its size.
export const AGENTS = {
  codex: {
    bin: "codex",
    color: 36,
    command({ prompt, session, yolo, model, effort, compact }) {
      const args = ["exec", "--json", "--skip-git-repo-check"];
      if (yolo) args.push("--dangerously-bypass-approvals-and-sandbox");
      else args.push("-s", "workspace-write", "-c", 'approval_policy="never"');
      if (model) args.push("-m", model);
      if (effort) args.push("-c", `model_reasoning_effort="${effort}"`);
      if (compact.window) args.push("-c", `model_auto_compact_token_limit=${Math.floor(compact.window * compact.percent / 100)}`);
      if (session) args.push("resume", session);
      return { args: [...args, "-"], stdin: prompt };
    },
    parse(e) {
      if (e.type === "thread.started") return { session: e.thread_id };
      if (e.type === "item.started" && e.item?.type === "command_execution") return { activity: `$ ${e.item.command}` };
      if (e.type === "item.completed" && e.item?.type === "file_change") {
        return { activity: `edit ${(e.item.changes ?? []).map((c) => c.path).join(", ")}` };
      }
      // Plain "error" events are only warnings, such as a changed model.
      if (e.type === "turn.failed") return { error: e.error?.message ?? "turn failed" };
      return {};
    },
  },

  claude: {
    bin: "claude",
    color: 33,
    command({ prompt, session, yolo, model, effort, compact }) {
      const args = ["-p", "--output-format", "stream-json", "--verbose"];
      args.push("--permission-mode", yolo ? "bypassPermissions" : "auto");
      if (model) args.push("--model", model);
      if (effort) args.push("--effort", effort);
      if (compact.window) {
        // Claude compacts this many tokens short of the window it is given.
        const window = Math.floor(compact.window * compact.percent / 100) + 33_000;
        args.push("--autocompact", String(Math.max(100_000, Math.min(window, compact.window))));
      }
      if (session) args.push("--resume", session);
      args.push("--allowedTools", "Bash(together:*)");
      return { args, stdin: prompt };
    },
    parse(e) {
      const out = {};
      if (e.session_id) out.session = e.session_id;
      if (e.type === "assistant") {
        const tools = (e.message?.content ?? []).filter((c) => c.type === "tool_use");
        if (tools.length) {
          out.activity = tools.map((t) => t.input?.command
            ? `$ ${t.input.command}`
            : `${t.name.toLowerCase()} ${t.input?.file_path ?? t.input?.pattern ?? ""}`).join("; ");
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
    color: 35,
    command({ prompt, session, yolo, model, effort, compact }) {
      // --no-server: a shared server would not carry this process's environment,
      // which is how the agent's shell knows its room and name.
      const args = ["--no-server", "--output-format", "stream-json"];
      if (yolo) args.push("--dangerously-skip-permissions");
      else args.push("--mode", "auto");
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
        out.activity = p.CommandLine ? `$ ${p.CommandLine}` : `${step.tool_name} ${p.Path ?? p.TargetFile ?? p.AbsolutePath ?? ""}`;
      }
      // agy does not say how large the window is, only how much is in it.
      const u = step?.usage;
      if (u) out.context = { used: (u.input_tokens ?? 0) + (u.cache_read_tokens ?? 0) + (u.output_tokens ?? 0) };
      if (e.event === "result" && e.result?.status !== "SUCCESS") out.error = e.result?.error ?? e.result?.status;
      return out;
    },
  },
};
