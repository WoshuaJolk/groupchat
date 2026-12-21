// How much each agent has left: its account's quota and its context window.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askClaude, askCodex, run } from "./ask.js";

const FRESH_MS = 60_000;

const period = (minutes) => (minutes >= 1440 ? (minutes === 10080 ? "this week" : `for ${Math.round(minutes / 1440)} days`)
  : `for ${Math.round(minutes / 60)} hours`);

// Each returns [{ left (0 to 1), period, resets }], empty if there is no limit.
const QUOTAS = {
  async codex() {
    const { rateLimits } = await askCodex("account/rateLimits/read") ?? {};
    return [rateLimits?.primary, rateLimits?.secondary].filter(Boolean).map((w) => ({
      left: 1 - w.usedPercent / 100, period: period(w.windowDurationMins), resets: w.resetsAt && new Date(w.resetsAt * 1000),
    }));
  },
  async claude(meter, model) {
    const answers = await askClaude(["get_usage", "get_context_usage"], model);
    const window = answers.get_context_usage?.rawMaxTokens;
    if (window) meter.windows[model] = window;
    const limits = answers.get_usage?.rate_limits;
    return [[limits?.five_hour, 300], [limits?.seven_day, 10080]].filter(([w]) => w).map(([w, minutes]) => ({
      left: 1 - w.utilization / 100, period: period(minutes), resets: w.resets_at && new Date(w.resets_at),
    }));
  },
  async gemini() {
    const { command } = JSON.parse(await run("agy", ["usage", "--json"]));
    const group = command.data.groups.find((g) => g.name.startsWith("Gemini"));
    return (group?.buckets ?? []).filter((b) => b.remaining_fraction !== undefined).map((b) => ({
      left: b.remaining_fraction, period: period(b.window === "weekly" ? 10080 : parseInt(b.window, 10) * 60),
      resets: b.reset_time && new Date(b.reset_time),
    }));
  },
};

export function createMeters(names) {
  const meters = Object.fromEntries(names.map((n) => [n, { quota: [], context: null, windows: {}, checkedAt: 0 }]));
  return {
    of: (name) => meters[name],
    // Quota is left as it was if the CLI cannot say. `model` may matter to it.
    async refresh(name, model, { force = false } = {}) {
      const meter = meters[name];
      if (!force && Date.now() - meter.checkedAt < FRESH_MS) return;
      meter.checkedAt = Date.now();
      try { meter.quota = await QUOTAS[name](meter, model); } catch { /* keep the last reading */ }
    },
  };
}

// `codex exec` does not report context use, but its session file does.
export function codexContext(session) {
  const root = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "sessions");
  try {
    const file = fs.readdirSync(root, { recursive: true }).find((f) => f.endsWith(`${session}.jsonl`));
    const line = fs.readFileSync(path.join(root, file), "utf8").split("\n").findLast((l) => l.includes('"token_count"') && l.includes('"last_token_usage"'));
    const { info } = JSON.parse(line).payload;
    return { used: info.last_token_usage.total_tokens, window: info.model_context_window };
  } catch {
    return null;
  }
}

const percent = (x) => `${Math.round(x * 100)}%`;
const tokens = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);

function when(date) {
  const hours = (date - Date.now()) / 3.6e6;
  if (hours < 20) return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return date.toLocaleDateString([], hours < 24 * 6 ? { weekday: "long" } : { month: "short", day: "numeric" });
}

// The tightest limit is the one that will stop an agent.
export const lowest = (meter) => (meter.quota.length ? Math.max(0, Math.min(...meter.quota.map((q) => q.left))) : null);

export function describeContext({ context }) {
  if (!context) return "empty";
  if (!context.window) return `${tokens(context.used)} used`;
  return `${tokens(context.used)} of ${tokens(context.window)} used (${percent(context.used / context.window)})`;
}

export function describeQuota(meter) {
  if (!meter.quota.length) return meter.checkedAt ? "no limit reported" : "checking…";
  return [...meter.quota].sort((a, b) => a.left - b.left)
    .map((q) => `${percent(Math.max(0, q.left))} left ${q.period}${q.resets ? `, resets ${when(q.resets)}` : ""}`).join("  ·  ");
}

// The short form for the bar, such as "82% left", plus context once it matters.
export function summary(meter) {
  const left = lowest(meter);
  const full = meter.context?.window ? meter.context.used / meter.context.window : 0;
  return { text: [left === null ? "" : `${percent(left)} left`, full >= 0.6 ? `context ${percent(full)}` : ""].filter(Boolean).join(" "), low: left !== null && left <= 0.1 };
}
