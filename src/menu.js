// The bar under the composer. Pick an agent, or "all" for the settings they
// share; its settings show underneath, and down moves into them. Whatever the
// arrows act on is marked ‹ like this ›.
import { installCommand } from "./connect.js";
import { COMPACT_STEPS, defaultModel, nameTaken, resolve, step } from "./settings.js";
import { title } from "./room.js";
import { bold, clean, dim } from "./style.js";
import { chromeListens } from "./browser.js";
import { describeContext, describeQuota } from "./usage.js";
import { clip, graphemes } from "./width.js";

const SHARED = "all";
const NAME_ROW = 5; // under "all"; typed rather than chosen
const MAX_NAME = 24;
const DISCONNECT_ROW = 3; // under each agent
const ANOTHER_ROW = 4;
const HEIGHT = 6; // always the same, so the composer stays put

// `choices` is { models, efforts, skipPermissions, browser, compactAt, lead, name }; models and efforts are keyed
// by agent and hold only what differs from the defaults. `catalogs` fills in as
// each CLI lists its models. `onChange(field, value, agent?)` saves a change.
// `status` says who is "on"; the rest can only be connected.
export function createMenu({ names, choices, catalogs, meters, status, accounts = {}, onChange, onConnect, onDisconnect, onCopy = () => {} }) {
  const items = [...names, SHARED];
  let open = false;
  let opened = false; // at least once
  let pasting = false;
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
    if (name !== SHARED) return row < DISCONNECT_ROW && changeAgent(name, row === 1 ? "models" : "efforts", by);
    const field = ["compactAt", "skipPermissions", "browser", "lead"][row - 1];
    choices[field] = field === "skipPermissions" ? !choices.skipPermissions
      : field === "browser" ? (choices.browser === "yours" || process.platform === "win32" ? "separate" : "yours") : field === "lead" ? step(["auto", ...names], choices.lead, by) : step(COMPACT_STEPS, choices.compactAt, by);
    onChange(field, choices[field]);
  };

  const away = () => items[item] !== SHARED && status[items[item]] !== undefined && status[items[item]] !== "on";
  // Signed in, but out of the chats: the same account or another one?
  const returning = () => away() && status[items[item]] === "disconnected";
  // Or to be installed, by us or by the user, who can copy the command.
  const missing = () => away() && status[items[item]] === "not installed";
  const lastRow = () => (away() ? Number(returning() || missing()) : items[item] === SHARED ? NAME_ROW : ANOTHER_ROW);
  const atRow = () => Math.min(row, lastRow());
  const leaving = () => items[item] !== SHARED && atRow() === DISCONNECT_ROW;
  const switching = () => items[item] !== SHARED && atRow() === ANOTHER_ROW;
  const naming = () => items[item] === SHARED && atRow() === NAME_ROW;
  // Edits the name; false if the key is not one that types.
  const typeName = (k) => {
    if (k.name === "paste-start") { pasting = true; return true; }
    if (k.name === "paste-end") { pasting = false; return true; }
    if (["left", "right"].includes(k.name)) return true;
    const now = choices.name ?? "";
    let next;
    if (pasting) {
      const piece = clean(k.sequence ?? "").replace(/[\r\n[\]]/g, "");
      if (!piece) return true;
      next = graphemes((now + piece).trimStart()).slice(0, MAX_NAME).join("");
    } else if (k.name === "backspace") next = graphemes(now).slice(0, -1).join("");
    else if (k.ctrl && k.name === "u") next = "";
    else if (!k.ctrl && !k.meta && k.sequence && !/[\x00-\x1f\x7f]/.test(k.sequence)) {
      next = graphemes((now + clean(k.sequence).replace(/[[\]]/g, "")).trimStart()).slice(0, MAX_NAME).join("");
    } else return false;
    choices.name = next;
    onChange("name", next.trim());
    return true;
  };

  const leave = () => { open = pasting = false; };
  // Returns false for keys it has no use for, having closed itself.
  const key = (k) => {
    if (naming() && typeName(k)) return true;
    const by = { left: -1, right: 1 }[k.name];
    row = atRow();
    if (by && row === 0) item = (item + by + items.length) % items.length;
    else if (by) away() || change(by);
    else if (k.name === "return" && missing() && row === 1) onCopy(installCommand(items[item]));
    else if (k.name === "return" && away()) {
      const another = row === 1;
      row = 0;
      onConnect(items[item], { another });
    }
    else if (k.name === "return" && leaving()) { row = 0; onDisconnect(items[item]); }
    else if (k.name === "return" && switching()) { row = 0; onConnect(items[item], { another: true }); }
    else if (k.name === "return" && row === 0) row = 1;
    else if (k.name === "down") row = Math.min(row + 1, lastRow());
    else if (k.name === "up" && row > 0) row--;
    else {
      leave();
      return ["up", "escape", "return", "tab"].includes(k.name) || Boolean(k.ctrl);
    }
    return true;
  };

  const line = (label, value, active, note = "", width = 14) =>
    `  ${dim(label.padEnd(width))}${active ? bold(`‹ ${value} ›`) : dim(`  ${value}`)}${dim(note)}`;

  const lines = (columns) => {
    if (!open) return [];
    const shown = settings().map((l) => (columns ? clip(l, columns) : l));
    return [...shown, ...Array(HEIGHT - shown.length).fill("")];
  };
  const settings = () => {
    const name = items[item];
    const r = atRow();
    if (name === SHARED) {
      const leader = choices.lead && choices.lead !== "auto" ? choices.lead : null;
      return [
        line("auto-compact", `at ${choices.compactAt}% full`, r === 1, "", 30),
        line("dangerously-skip-permissions", choices.skipPermissions ? "on" : "off", r === 2, "", 30),
        line("browser", choices.browser === "yours" ? "yours" : "separate", r === 3, browserNote(choices.browser), 30),
        line("lead", leader ? title(leader) : "auto", r === 4, leader && status[leader] !== "on" ? "  away, so someone else leads" : "", 30),
        line("your name", choices.name || "user", naming(), nameTaken(choices) ? "  taken, so they will see \"user\"" : naming() ? "  Type it." : "", 30),
      ];
    }
    const email = accounts[name] ? ` ${clean(accounts[name])}` : "";
    const action = (text, active) => `  ${active ? bold(`enter to ${text}`) : dim(text)}`;
    if (returning()) return [action(`connect${email}`, r === 0), action("use another account", r === 1)];
    if (missing()) return [`  ${r === 1 ? `${bold(installCommand(name))}${dim("  enter to copy")}` : dim(installCommand(name))}`];
    if (away()) return [`  ${dim(status[name])}`];
    const meter = meters.of(name);
    const about = [
      line("context", describeContext(meter)), line("quota", describeQuota(meter)),
      action(`disconnect${email}`, leaving()), action("use another account", switching()),
    ];
    if (!catalogs[name]) return [line("model", "loading…"), line("effort", ""), ...about];
    const now = resolve(name, choices, catalogs);
    const note = catalogs[name] === "failed" ? "  could not list models" : "";
    return [line("model", now.label, r === 1, note), line("effort", now.effort ?? "not adjustable", r === 2), ...about];
  };

  return {
    key,
    leave,
    enter() {
      // The first time, go to someone who still needs setting up.
      if (!opened) item = Math.max(0, names.findIndex((n) => ["signed out", "not installed"].includes(status[n])));
      open = opened = true;
      row = 0;
    },
    get open() { return open; },
    get selected() { return open ? items[item] : null; },
    get picking() { return open && atRow() === 0; },
    get hint() { return missing() && atRow() === 1 ? "enter copy  ↑ back" : away() && atRow() === 1 ? "enter sign in  ↑ back" : away() ? `←→ choose  enter ${status[items[item]] === "not installed" ? "install" : "connect"}  ↑ back` : switching() ? "enter sign in  ↑ move  esc done" : leaving() ? "enter disconnect  ↑ move  esc done" : atRow() === 0 ? "←→ choose  ↓ edit  ↑ back" : naming() ? "↑ move  esc done" : "←→ change  ↑↓ move  esc done"; },
    lines,
  };
}

const browserNote = (browser) => (browser !== "yours" ? "  no logins" : chromeListens() ? "  Chrome, with your logins" : "  first turn it on at chrome://inspect/#remote-debugging");

// What the bar says about each agent, once known: { text, full, quota, low }.
// Effort is only in `full`: the bar is tight, and the menu shows it.
export function describeAgents(names, choices, catalogs, meters, summary, status) {
  return Object.fromEntries(names.filter((n) => catalogs[n] && status[n] === "on").map((n) => {
    const { label, effort } = resolve(n, choices, catalogs);
    const { text, low } = summary(meters.of(n));
    return [n, { text: label, full: effort ? `${label} ${effort}` : label, quota: text, low }];
  }));
}
