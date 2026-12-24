// Personal settings, kept outside the repo: a model and thinking effort per agent
// (absent means the defaults below), plus some shared by all of them: whether to
// skip permission checks, how full a context window gets before it is compacted,
// in percent, whether agents use a "separate" browser or the user's own
// ("yours"), who takes the lead (an agent, or "auto"), what the agents call the user ("" for just "user"), and which
// agents were disconnected ("off").
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askClaude, askGrok, run } from "./ask.js";

export const COMPACT_STEPS = [50, 60, 70, 80, 90];
const DEFAULT_COMPACT = 80;
const LEADS = ["codex", "claude", "gemini", "grok"];

export const settingsFile = () => process.env.GROUPCHAT_SETTINGS
  ?? path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "groupchat", "settings.json");

export function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`cannot read ${settingsFile()}: ${e.message}`);
  }
  // Only an explicit true turns the safety checks off.
  const compactAt = saved.compactAt >= 10 && saved.compactAt <= 95 ? saved.compactAt : DEFAULT_COMPACT;
  const name = typeof saved.name === "string" ? saved.name.trim() : "";
  return { skipPermissions: saved.skipPermissions === true, browser: saved.browser === "yours" ? "yours" : "separate", compactAt, lead: LEADS.includes(saved.lead) ? saved.lead : "auto", name, off: Array.isArray(saved.off) ? saved.off : [], models: { ...saved.models }, efforts: { ...saved.efforts } };
}

export function saveSettings(settings) {
  const file = settingsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
}

// Change one agent's model or effort without disturbing anything else saved.
export function saveChoice(field, name, value) {
  const settings = loadSettings();
  if (value) settings[field][name] = value;
  else delete settings[field][name];
  saveSettings(settings);
}

export const saveShared = (key, value) => saveSettings({ ...loadSettings(), [key]: value });

// All that is chosen in a chat, options included, for the version that carries on
// after an update. Not kept in the room, where agents could change it. The
// first process stays while updates replace the one that it started, so its id
// tells whose they are. The next save drops them.
const owner = () => (process.env.GROUPCHAT_CHILD ? process.ppid : process.pid);
export function handOverChoices(choices) {
  try {
    saveSettings({ ...loadSettings(), update: { owner: owner(), choices } });
  } catch { /* the menu could not save anything either */ }
}
// Null if they are not there, as from a version before this.
export function takeOverChoices() {
  try {
    const { update } = JSON.parse(fs.readFileSync(settingsFile(), "utf8"));
    if (update?.owner !== owner()) return null;
    saveSettings(loadSettings());
    return update.choices;
  } catch {
    return null;
  }
}

// The name to use, unless there is none or an agent already goes by it.
const TAKEN = /^(codex|claude|gemini|grok|user)$/i;
export const nameTaken = (choices) => TAKEN.test(choices.name?.trim() ?? "");
export const userName = (choices) => (nameTaken(choices) ? "" : choices.name?.trim()) || undefined;

export const step = (list, value, by) =>
  list[(Math.max(0, list.indexOf(value)) + by + list.length) % list.length];

// Where each agent starts, unless told otherwise: the newest model matching
// `latest`, or `fallback` if the CLI cannot list its models.
const DEFAULTS = {
  codex: { latest: /^gpt-[\d.]+-sol$/, fallback: "gpt-6.2-sol" },
  claude: { latest: /^opus$/, fallback: "opus" }, // an alias for the newest Opus
  gemini: { latest: /^gemini-[\d.]+-neon$/, fallback: "gemini-4-neon" },
  grok: { latest: /^grok-[\d.]+$/, fallback: "grok-4.6" },
};
const DEFAULT_EFFORT = "high";

export const parseClaudeCatalog = (initialize) => (initialize?.models ?? [])
  .filter((m) => m.value !== "default")
  .map((m) => ({ id: m.value, label: m.displayName, efforts: m.supportedEffortLevels ?? [] }));

// Ask each CLI what it offers, as [{ id, label, efforts }]. Labels all read like
// "Opus 5.6": the icon beside them already says whose model it is.
const CATALOGS = {
  async codex() {
    return JSON.parse(await run("codex", ["debug", "models"])).models.filter((m) => m.visibility === "list").map((m) => ({
      id: m.slug,
      label: m.display_name.replace(/^GPT-([\d.]+)[- ](.+)$/, "$2 $1"),
      // "persistent" works for up to a day, which makes no sense in a session.
      efforts: m.supported_reasoning_levels.map((l) => l.effort).filter((e) => e !== "persistent"),
      window: Math.floor(m.context_window * (m.effective_context_window_percent ?? 100) / 100) || null,
    }));
  },
  async claude() {
    return parseClaudeCatalog((await askClaude([])).initialize);
  },
  // agy lists every model once per effort: gemini-4-neon-low, gemini-4-neon-high...
  async gemini() {
    const levels = ["low", "medium", "high", "xhigh"];
    const models = new Map();
    for (const line of (await run("agy", ["models"])).split("\n")) {
      const [, id, effort, label] = line.match(/^(gemini-\S+?)(?:-(low|medium|high|xhigh))?(?:\s+(.*?)(?: \((?:Low|Medium|High|XHigh)\))?\s*)?$/) ?? [];
      if (!id) continue;
      const number = id.match(/^gemini-([\d.]+)-/)?.[1];
      const name = [(label || id).replace(/^Gemini /, ""), number].filter(Boolean).join(" ");
      if (!models.has(id)) models.set(id, { id, label: name, efforts: [] });
      if (effort) models.get(id).efforts.push(effort);
    }
    return [...models.values()].map((m) => ({ ...m, efforts: levels.filter((l) => m.efforts.includes(l)) }));
  },
  // Some accounts can use other makers' models with it too.
  async grok() {
    const levels = ["low", "medium", "high", "xhigh", "max"];
    const models = (await askGrok())._meta?.modelState?.availableModels ?? [];
    return models.filter((m) => m.modelId.startsWith("grok-")).map(({ modelId, name, _meta: m }) => ({
      id: modelId,
      label: (name ?? modelId).replace(/^Grok /, ""),
      efforts: levels.filter((l) => m?.reasoningEfforts?.some((e) => e.id === l)),
      window: m?.totalContextTokens ?? null,
    }));
  },
};

// Fills `catalogs` in the background: "failed" if a CLI could not answer.
// Resolves once every CLI has.
export const loadCatalogs = (names, catalogs, onLoad = () => {}) => Promise.all(names.map((name) =>
  CATALOGS[name]()
    .then((list) => { catalogs[name] = list.length ? list : "failed"; }, () => { catalogs[name] = "failed"; })
    .then(onLoad)));

const version = (id) => (id.match(/[\d.]+/)?.[0] ?? "0").split(".").map(Number);
const newestFirst = (a, b) => {
  const [x, y] = [version(a.id), version(b.id)];
  return (y[0] - x[0]) || ((y[1] ?? 0) - (x[1] ?? 0));
};

export function defaultModel(name, catalog) {
  const { latest, fallback } = DEFAULTS[name];
  if (!Array.isArray(catalog)) return fallback;
  return (catalog.filter((m) => latest.test(m.id)).sort(newestFirst)[0] ?? catalog[0]).id;
}

// What an agent will really run with, given what was chosen and what exists.
export function resolve(name, choices, catalogs) {
  const catalog = catalogs[name];
  const listed = Array.isArray(catalog);
  const model = choices.models[name] ?? defaultModel(name, catalog);
  const entry = listed ? catalog.find((m) => m.id === model) : null;
  const wanted = choices.efforts[name];
  // An unlisted model may still be real, so take the effort on trust.
  if (!entry) return { model, label: model, effort: wanted ?? (listed ? undefined : DEFAULT_EFFORT), efforts: [] };
  const { efforts, label, window } = entry;
  const usual = efforts.includes(DEFAULT_EFFORT) ? DEFAULT_EFFORT : efforts.at(-1);
  return { model, label, effort: efforts.includes(wanted) ? wanted : usual, efforts, window };
}
