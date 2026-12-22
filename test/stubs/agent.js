// Stand-in for a real agent CLI: scripted by STUB_MODE, emits that CLI's events.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createInterface } from "node:readline";
// Signed out while a file named after the CLI exists in STUB_SIGNED_OUT.
if (["login", "auth"].includes(process.argv[2])) {
  const mark = `${process.env.STUB_SIGNED_OUT ?? "/nonexistent"}/${process.env.STUB_BIN}`;
  if (process.argv.some((a) => a.endsWith("status"))) process.exit(fs.existsSync(mark) ? 1 : 0);
  console.log(`${process.env.STUB_BIN}: opening your browser to sign in...`);
  await new Promise((r) => setTimeout(r, 800));
  fs.rmSync(mark);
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
if (process.argv[2] === "models") {
  console.log("Fetching...\ngemini-1-neon-high\tNeon (High)\ngemini-1-neon-low\tNeon (Low)\ngemini-solo\tSolo\nclaude-y-low\tY");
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
if (process.argv[2] === "app-server") {
  const primary = { usedPercent: 18, windowDurationMins: 10080, resetsAt: 4102444800 };
  await answer((q) => q.id !== undefined && { id: q.id, result: q.id ? { rateLimits: { primary, secondary: null } } : {} });
}
if (process.argv.includes("--input-format")) {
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
fs.writeFileSync(`${process.env.GROUPCHAT_ROOM}/args-${me}`, `${process.argv.slice(2).join(" ")} compact-env=${process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE}`);
const resumed = process.argv.some((a) => ["resume", "--resume", "--conversation"].includes(a));
fs.appendFileSync(`${process.env.GROUPCHAT_ROOM}/turns-${me}`, resumed ? "resumed\n" : "fresh\n");
if (me === "codex") emit({ type: "thread.started", thread_id: "s-codex" });
if (me === "claude") emit({ type: "system", session_id: "s-claude" });
if (me === "gemini") emit({ event: "init", conversation_id: "s-gemini" });

const prompt = me === "gemini" ? process.argv.at(-1) : fs.readFileSync(0, "utf8");
const mode = process.env.STUB_MODE;
if (mode === "crash" && me === "gemini") process.exit(3);
if (mode === "silent") process.exit(0);
if (mode === "forgetful" && !prompt.includes("Nobody has answered")) process.exit(0);
if (mode === "slow") await new Promise((r) => setTimeout(r, me === "claude" ? 1000 : me === "codex" ? 1500 : 2500));
if (mode === "hang") setInterval(() => {}, 1000);
else if (mode === "wake") {
  // claude leads and asks, codex replies, and claude is woken but stays silent
  if (!resumed) t("say", me === "claude" ? "question" : "reply");
} else if (!resumed || prompt.includes("[user]") || mode === "forgetful") t("say", `answer from ${me}`);
