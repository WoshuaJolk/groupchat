// Stand-in for a real agent CLI: scripted by STUB_MODE, emits that CLI's events.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createInterface } from "node:readline";
const waitForFile = async (file) => {
  while (file && !fs.existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 25));
};
const email = () => {
  try { return fs.readFileSync(`${process.env.STUB_SIGNED_OUT}/${process.env.STUB_BIN}-account`, "utf8"); } catch { return "old@example.com"; }
};
// Signed out while a file named after the CLI exists in STUB_SIGNED_OUT.
if (["login", "logout", "auth"].includes(process.argv[2])) {
  const mark = `${process.env.STUB_SIGNED_OUT ?? "/nonexistent"}/${process.env.STUB_BIN}`;
  if (process.argv.some((a) => a.endsWith("status"))) {
    if (process.env.STUB_BIN === "agy") await waitForFile(process.env.STUB_GEMINI_STATUS_GATE);
    console.log(process.env.STUB_BIN === "claude" ? JSON.stringify({ email: email() }) : `Signed in as ${email()} (Google OAuth).`);
    process.exit(fs.existsSync(mark) ? 1 : 0);
  }
  if (process.argv[2] === "logout") { fs.writeFileSync(mark, ""); process.exit(); }
  console.log(`${process.env.STUB_BIN}: opening your browser to sign in...`);
  await new Promise((r) => setTimeout(r, 800));
  if (process.env.STUB_MODE === "giveup") process.exit(1);
  fs.rmSync(mark, { force: true });
  if (process.env.STUB_SIGNED_OUT) fs.writeFileSync(`${mark}-account`, "new@example.com");
  process.exit();
}
if (process.argv[2] === "debug") {
  const levels = (...l) => l.map((effort) => ({ effort }));
  console.log(JSON.stringify({ models: [
    { slug: "gpt-1.10-sol", display_name: "GPT-1.10-Sol", visibility: "list", context_window: 200000, effective_context_window_percent: 95, supported_reasoning_levels: levels("low", "high", "max", "persistent") },
    { slug: "gpt-1.9-sol", display_name: "GPT-1.9 Sol", visibility: "list", context_window: 200000, effective_context_window_percent: 95, supported_reasoning_levels: levels("low", "high") },
    { slug: "secret", visibility: "hide", supported_reasoning_levels: [] },
  ] }));
  process.exit();
}
if (process.env.STUB_BIN === "grok" && process.argv[2] === "models") {
  const out = fs.existsSync(`${process.env.STUB_SIGNED_OUT ?? "/nonexistent"}/grok`);
  console.log(`${out ? "You are not authenticated." : "You are logged in with grok.com."}\n\nDefault model: grok-1.9`);
  process.exit();
}
if (process.argv[2] === "models") {
  await waitForFile(process.env.STUB_GEMINI_CATALOG_GATE);
  console.log("Fetching...\ngemini-1-neon-high\tNeon (High)\ngemini-1-neon-low\tNeon (Low)\ngemini-solo\tSolo\nclaude-y-low\tY");
  process.exit();
}
if (process.env.STUB_BIN === "grok" && process.argv[2] === "usage") {
  console.log(JSON.stringify({ status: "ok", period: "weekly", usedPercent: 50.7, resetsAt: "2100-01-01T00:00:00Z" }));
  process.exit();
}
if (process.argv[2] === "usage") {
  console.log(JSON.stringify({ command: { data: { groups: [{ name: "Gemini Models", buckets: [{ window: "5h", remaining_fraction: 0.05 }] }] } } }));
  process.exit();
}
const answer = (reply) => {
  createInterface({ input: process.stdin }).on("line", (l) => {
    const r = reply(JSON.parse(l));
    if (r) console.log(JSON.stringify(r));
  });
  return new Promise(() => {}); // until killed
};
if (process.env.STUB_BIN === "grok" && process.argv[2] === "agent") {
  const model = (modelId, ...efforts) => ({ modelId, name: modelId.replace("grok-", "Grok "), _meta: { totalContextTokens: 500000, reasoningEfforts: efforts.map((id) => ({ id })) } });
  const availableModels = [model("claude-y", "high"), model("grok-1.9", "high", "low"), model("grok-1.10", "xhigh", "high", "low"), model("grok-2-mini")];
  await answer((q) => ({ jsonrpc: "2.0", id: q.id, result: { _meta: { modelState: { availableModels } } } }));
}
if (process.argv[2] === "app-server") {
  const primary = { usedPercent: 18, windowDurationMins: 10080, resetsAt: 4102444800 };
  await answer((q) => q.id !== undefined && { id: q.id, result: q.id ? { account: { email: email() }, rateLimits: { primary, secondary: null } } : {} });
}
if (process.argv.includes("--input-format") && !process.env.GROUPCHAT_AGENT) {
  const supportedEffortLevels = ["low", "high", "max"];
  const replies = {
    initialize: { models: [["default", "Default"], ["opus", "Opus 9"], ["haiku", "Haiku 9"]]
      .map(([value, displayName]) => ({ value, displayName, supportedEffortLevels })) },
    get_usage: { rate_limits: { five_hour: null, seven_day: { utilization: 7, resets_at: "2100-01-01T00:00:00Z" } } },
    get_context_usage: { rawMaxTokens: 1000000 },
  };
  await answer((q) => ({ type: "control_response", response: { request_id: q.request_id, response: replies[q.request.subtype] } }));
}
const me = process.env.GROUPCHAT_AGENT;
const emit = (e) => console.log(JSON.stringify(e));
const t = (...a) => {
  try { return execFileSync("groupchat", a, { encoding: "utf8", input: "" }); } catch (e) { return e.stdout; }
};
fs.writeFileSync(`${process.env.GROUPCHAT_ROOM}/args-${me}`, `${process.argv.slice(2).join(" ")} compact-env=${process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE ?? process.env.GROK_AUTO_COMPACT_THRESHOLD_PERCENT}`);
const resumed = process.argv.some((a) => ["resume", "--resume", "--conversation"].includes(a));
fs.appendFileSync(`${process.env.GROUPCHAT_ROOM}/turns-${me}`, resumed ? "resumed\n" : "fresh\n");
if (me === "codex") emit({ type: "thread.started", thread_id: "s-codex" });
if (me === "claude") emit({ type: "system", session_id: "s-claude" });
if (me === "gemini") emit({ event: "init", conversation_id: "s-gemini" });
if (me === "grok") emit({ type: "system", subtype: "init", session_id: "s-grok" });

// Claude takes messages until its input ends, one per line.
const inbox = me === "claude" && createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const heard = async () => {
  const { value } = await inbox.next();
  return value && JSON.parse(value).message.content;
};
const prompt = me === "gemini" ? process.argv.at(-1) : me === "claude" ? await heard() : fs.readFileSync(0, "utf8");
const mode = process.env.STUB_MODE;
if (process.env.STUB_RECORD_PROMPTS) fs.writeFileSync(`${process.env.GROUPCHAT_ROOM}/prompt-${me}`, prompt);
await waitForFile(process.env.STUB_REPLY_GATE);
if (mode === "quota" && me === "codex") {
  const quota = `${process.env.GROUPCHAT_ROOM}/quota-reached`;
  if (prompt.includes("use the rest of your quota")) fs.writeFileSync(quota, "");
  if (fs.existsSync(quota)) {
    emit({ type: "turn.failed", error: { message: "Usage limit reached" } });
    process.exit(1);
  }
}
if (mode === "crash" && me === "gemini") process.exit(3);
if (mode === "refused" && me === "gemini") {
  emit({ event: "result", result: { status: "SUCCESS", response: "", denied_actions: [{ action: "command" }] } });
  process.exit(0);
}
if (mode === "silent") process.exit(0);
if (mode === "forgetful" && !prompt.includes("Nobody has answered")) process.exit(0);
if (mode === "slow") await new Promise((r) => setTimeout(r, me === "claude" ? 1000 : me === "codex" ? 1500 : 2500));
if (mode === "hang") setInterval(() => {}, 1000);
else if (mode === "job") {
  if (prompt.includes("[user]")) {
    t("say", `${me} started ${process.pid}`);
    await new Promise((r) => setTimeout(r, 7000));
    t("say", `${me} finished ${process.pid}`);
  }
} else if (mode === "busy") {
  t("say", `${me} heard ${prompt.match(/\[user\] (.*)/)?.[1]}`);
  if (me === "claude") await new Promise((r) => setTimeout(r, 30000));
} else if (mode === "endless") {
  // never quiet: each turn takes a while and asks the next one for more
  await new Promise((r) => setTimeout(r, 1200));
  t("say", `${me} did a step, @${{ codex: "claude", claude: "gemini", gemini: "grok", grok: "codex" }[me]} next`);
} else if (mode === "wake") {
  // claude leads and asks, codex replies, and claude is woken but stays silent
  if (!resumed) t("say", me === "claude" ? "@codex question" : "reply");
} else if (mode === "delegate") {
  // whoever leads calls on one other, who answers without naming anyone
  const helper = me === "codex" ? "claude" : "codex";
  if (prompt.includes("checked by")) t("say", `thanks from ${me}`);
  else if (prompt.includes("please check")) t("say", `checked by ${me}`);
  else t("say", `@${helper} please check`);
} else if (!resumed || prompt.includes("[user]") || mode === "forgetful") t("say", `answer from ${me}`);

if (mode === "background" && /\[user\] (@\w+ )?(go|solve)/.test(prompt)) {
  if (me === "claude") {
    const tasks = (n) => emit({ type: "system", subtype: "background_tasks_changed", tasks: Array(n).fill({}) });
    tasks(1);
    emit({ type: "result" });
    const job = new Promise((r) => setTimeout(r, 9000));
    for (let next; (next = await Promise.race([heard(), job.then(() => null)]));) {
      emit({ type: "assistant" });
      t("say", `claude heard ${next.match(/\[user\] (.*)/)?.[1]} meanwhile, in ${process.pid}`);
      emit({ type: "result" });
    }
    emit({ type: "assistant" });
    tasks(0);
    t("say", `claude's job ended, in ${process.pid}`);
  } else console.error(t("run", "sleep 3; echo hello $((40 + 2))"));
}
if (mode === "background" && prompt.includes("Your job finished")) t("say", `${me} was told: ${fs.readFileSync(prompt.match(/output is in (.*)/)[1], "utf8").trim()} ${prompt.match(/exit code \d/)}`);
if (me === "claude") emit({ type: "result" });
if (inbox) process.exit();
