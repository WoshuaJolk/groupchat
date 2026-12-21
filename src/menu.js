// The bar under the composer. First pick an agent, or "all" for the settings
// they share; opening it then shows what can be changed. Whatever the arrows act
// on is marked ‹ like this ›.
import { COMPACT_STEPS, defaultModel, resolve, step } from "./settings.js";
import { bold, dim, red } from "./style.js";
import { describeContext, describeQuota } from "./usage.js";

export const SHARED = "all";

// `choices` is { models, efforts, yolo, compactAt }; models and efforts are keyed
// by agent and hold only what differs from the defaults. `catalogs` fills in as
// each CLI lists its models. `onChange(field, value, agent?)` saves a change.
export function createMenu({ names, choices, catalogs, meters, onChange }) {
  const items = [...names, SHARED];
  let open = false;
  let item = 0;
  let row = 0;

  const changeAgent = (name, field, by) => {
    const catalog = catalogs[name];
    if (!Array.isArray(catalog)) return;
    const now = resolve(name, choices, catalogs);
    const options = field === "models" ? catalog.map((m) => m.id) : now.efforts;
    if (!options.length) return;
    let value = step(options, field === "models" ? now.model : now.effort, by);
    // Leaving the default model unsaved lets it follow new releases.
    if (field === "models" && value === defaultModel(name, catalog)) value = undefined;
    if (value) choices[field][name] = value;
    else delete choices[field][name];
    onChange(field, value, name);
  };

  const change = (by) => {
    const name = items[item];
    if (name !== SHARED) return changeAgent(name, row === 1 ? "models" : "efforts", by);
    const field = row === 1 ? "compactAt" : "yolo";
    choices[field] = field === "yolo" ? !choices.yolo : step(COMPACT_STEPS, choices.compactAt, by);
    onChange(field, choices[field]);
  };

  // Returns false for keys it has no use for, having closed itself.
  const key = (k) => {
    const by = { left: -1, right: 1 }[k.name];
    if (by && row === 0) item = (item + by + items.length) % items.length;
    else if (by) change(by);
    else if (k.name === "return" && row === 0) row = 1;
    else if (k.name === "down") row = Math.min(row + 1, 2);
    else if (k.name === "up" && row > 0) row--;
    else {
      open = false;
      return ["up", "escape", "return", "tab"].includes(k.name) || Boolean(k.ctrl);
    }
    return true;
  };

  const line = (label, value, active, note = "") =>
    `  ${dim(label.padEnd(14))}${active ? bold(`‹ ${value} ›`) : dim(`  ${value}`)}${dim(note)}`;

  const lines = () => {
    if (!open || row === 0) return [];
    const name = items[item];
    if (name === SHARED) {
      const yolo = choices.yolo ? red("  no sandbox, no permission checks, for every agent") : "";
      return [
        line("auto-compact", `at ${choices.compactAt}% full`, row === 1),
        line("yolo", choices.yolo ? "on" : "off", row === 2) + yolo,
      ];
    }
    const meter = meters.of(name);
    const about = [line("context", describeContext(meter)), line("quota", describeQuota(meter))];
    if (!catalogs[name]) return [line("model", "loading…"), line("effort", ""), ...about];
    const now = resolve(name, choices, catalogs);
    const note = catalogs[name] === "failed" ? "  could not list models" : "";
    return [line("model", now.label, row === 1, note), line("effort", now.effort ?? "not adjustable", row === 2), ...about];
  };

  return {
    key,
    enter() { open = true; row = 0; },
    get open() { return open; },
    get selected() { return open ? items[item] : null; },
    get picking() { return open && row === 0; },
    get hint() { return row === 0 ? "←→ choose  enter open  esc back" : "←→ change  ↑↓ move  esc done"; },
    lines,
  };
}

// What the bar says about each agent, once known: { text, quota, low }.
export function describeAgents(names, choices, catalogs, meters, summary) {
  return Object.fromEntries(names.filter((n) => catalogs[n]).map((n) => {
    const { label, effort } = resolve(n, choices, catalogs);
    const { text, low } = summary(meters.of(n));
    return [n, { text: effort ? `${label} ${effort}` : label, quota: text, low }];
  }));
}
