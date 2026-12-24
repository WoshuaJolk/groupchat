// How much each agent has used of its account's quota and its context window.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askClaude, askCodex, askCodexAll, run } from "./ask.js";
import { account } from "./connect.js";
import { defaultModel, loadCatalogs, parseClaudeCatalog, resolve } from "./settings.js";

const FRESH_MS = 60_000;

const period = (minutes) => (minutes >= 1440 ? (minutes === 10080 ? "this week" : `in ${Math.round(minutes / 1440)} days`)
  : `in ${Math.round(minutes / 60)} hours`);

const parseCodexQuota = (rateLimits) => (rateLimits ? [rateLimits.primary, rateLimits.secondary].filter(Boolean).map((w) => ({
  used: w.usedPercent / 100, period: period(w.windowDurationMins), resets: w.resetsAt && new Date(w.resetsAt * 1000),
})) : null);

const parseClaudeQuota = (answers, meter, model) => {
  const window = answers.get_context_usage?.rawMaxTokens;
  if (window) meter.windows[model] = window;
  if (!answers.get_usage) return null;
  const limits = answers.get_usage.rate_limits;
  return [[limits?.five_hour, 300], [limits?.seven_day, 10080]].filter(([w]) => w).map(([w, minutes]) => ({
    used: w.utilization / 100, period: period(minutes), resets: w.resets_at && new Date(w.resets_at),
  }));
};

// Each returns [{ used (0 to 1), period, resets }], empty if there is no limit.
const QUOTAS = {
  async codex() {
    const { rateLimits } = await askCodex("account/rateLimits/read") ?? {};
    return parseCodexQuota(rateLimits);
  },
  async claude(meter, model) {
    return parseClaudeQuota(await askClaude(["get_usage", "get_context_usage"], model), meter, model);
  },
  async gemini() {
    const { command } = JSON.parse(await run("agy", ["usage", "--json"]));
    const group = command.data.groups.find((g) => g.name.startsWith("Gemini"));
    return (group?.buckets ?? []).filter((b) => b.remaining_fraction !== undefined).map((b) => ({
      used: 1 - b.remaining_fraction, period: period(b.window === "weekly" ? 10080 : parseInt(b.window, 10) * 60),
      resets: b.reset_time && new Date(b.reset_time),
    }));
  },
  // Fails before version 2, which leaves it empty.
  async grok() {
    const { usedPercent, period: name, resetsAt } = JSON.parse(await run("grok", ["usage", "--json"]));
    if (usedPercent == null) return [];
    const days = { daily: 1, weekly: 7, monthly: 30 }[name];
    return [{ used: usedPercent / 100, period: days ? period(days * 1440) : "", resets: resetsAt && new Date(resetsAt) }];
  },
};

// Load one agent's account, model catalog, and quota with as few CLI starts as possible.
// Returns the account email (or null); never rejects if a lookup fails.
export async function loadAgent(name, { choices, catalogs, meters, onUpdate = () => {} }) {
  const meter = meters.of(name);
  if (name === "claude") {
    const want = choices.models.claude ?? defaultModel("claude");
    const [email] = await Promise.all([
      account("claude"),
      askClaude(["get_usage", "get_context_usage"], want).then((answers) => {
        const list = parseClaudeCatalog(answers.initialize);
        catalogs.claude = list.length ? list : "failed";
        meter.checkedAt = Date.now();
        const quota = parseClaudeQuota(answers, meter, want);
        if (quota) meter.quota = quota;
        onUpdate();
      }, async () => {
        meter.checkedAt = Date.now();
        if (choices.models.claude) await loadCatalogs(["claude"], catalogs, onUpdate);
        else { catalogs.claude = "failed"; onUpdate(); }
      }),
    ]);
    const actual = resolve("claude", choices, catalogs).model;
    if (actual !== want && Array.isArray(catalogs.claude)) {
      await meters.refresh("claude", actual, { force: true });
      onUpdate();
    }
    return email;
  }
  if (name === "codex") {
    const [email] = await Promise.all([
      askCodexAll([["account/read", {}], ["account/rateLimits/read"]]).then(([acc, limits]) => {
        meter.checkedAt = Date.now();
        const quota = parseCodexQuota(limits?.rateLimits);
        if (quota) meter.quota = quota;
        onUpdate();
        return acc?.account?.email ?? null;
      }, () => { meter.checkedAt = Date.now(); onUpdate(); return null; }),
      loadCatalogs(["codex"], catalogs, onUpdate),
    ]);
    return email;
  }
  const [email] = await Promise.all([
    account(name),
    loadCatalogs([name], catalogs, onUpdate),
    meters.refresh(name, choices.models[name] ?? defaultModel(name), { force: true }).then(onUpdate),
  ]);
  return email;
}

export function createMeters(names) {
  const meters = Object.fromEntries(names.map((n) => [n, { quota: [], context: null, windows: {}, checkedAt: 0 }]));
  return {
    of: (name) => meters[name],
    // Quota is left as it was if the CLI cannot say. `model` may matter to it.
    async refresh(name, model, { force = false } = {}) {
      const meter = meters[name];
      if (!force && Date.now() - meter.checkedAt < FRESH_MS) return;
      meter.checkedAt = Date.now();
      try {
        const quota = await QUOTAS[name](meter, model);
        if (quota) meter.quota = quota;
      } catch { /* keep the last reading */ }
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

// Protobuf fields, as [number, value]: a number, or bytes to read the same way.
function* fields(buf) {
  let i = 0;
  const varint = () => {
    let n = 0;
    for (let scale = 1; ; scale *= 128) {
      if (i >= buf.length) throw new Error("cut short");
      const byte = buf[i++];
      n += (byte & 127) * scale;
      if (byte < 128) return n;
    }
  };
  while (i < buf.length) {
    const key = varint();
    const type = key % 8;
    const number = Math.floor(key / 8);
    if (type === 0) yield [number, varint()];
    else if (type === 2) { const size = varint(); yield [number, buf.subarray(i, i += size)]; }
    else if (type === 1) i += 8;
    else if (type === 5) i += 4;
    else throw new Error(`unknown type ${type}`);
  }
}

// node:sqlite, without its "experimental" warning landing on the screen.
function sqlite() {
  const warn = process.emitWarning;
  process.emitWarning = () => {};
  try { return process.getBuiltinModule("node:sqlite"); } finally { process.emitWarning = warn; }
}

// Grok 2 only says how many tokens a whole turn used, which counts the context
// once per step. Its session file has the real number, in a format that is not
// documented, so anything unexpected is taken as not reported. Grok 1 has no
// such file, and Node before 22.13 cannot open it.
export function grokContext(session) {
  let db;
  try {
    const home = process.env.GROK_HOME || path.join(os.homedir(), ".grok");
    const { DatabaseSync } = sqlite();
    db = new DatabaseSync(path.join(home, "agent-host", "sessions", session, "session.sqlite"), { readOnly: true });
    const { value } = db.prepare("SELECT value FROM ItemTable WHERE key = 'agentHost:sessionManifest'").get();
    const root = JSON.parse(typeof value === "string" ? value : Buffer.from(value).toString()).latestRootBlobIdHex;
    const state = db.prepare("SELECT value FROM cursorDiskKV WHERE key = ?").get(`agentKv:blob:${root}`).value;
    const { 5: size } = Object.fromEntries(fields(state));
    const { 1: used, 2: window } = Object.fromEntries(fields(size));
    return used > 0 && window >= used ? { used, window } : null;
  } catch {
    return null;
  } finally {
    db?.close();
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
export const highest = (meter) => (meter.quota.length ? Math.max(...meter.quota.map((q) => q.used)) : null);

export function describeContext({ context }) {
  if (!context) return "empty";
  if (!context.used) return "not reported";
  if (!context.window) return `${tokens(context.used)} used`;
  return `${tokens(context.used)} of ${tokens(context.window)} used (${percent(context.used / context.window)})`;
}

export function describeQuota(meter) {
  if (!meter.quota.length) return meter.checkedAt ? "no limit reported" : "checking…";
  return [...meter.quota].sort((a, b) => b.used - a.used)
    .map((q) => `${percent(q.used)} used ${q.period}${q.resets ? `, resets ${when(q.resets)}` : ""}`).join("  ·  ");
}

// The short form for the bar, such as "18%", plus context once it matters.
export function summary(meter) {
  const used = highest(meter);
  const full = meter.context?.window ? meter.context.used / meter.context.window : 0;
  return { text: [used === null ? "" : percent(used), full >= 0.6 ? `context ${percent(full)}` : ""].filter(Boolean).join(" "), low: used !== null && used >= 0.9 };
}
