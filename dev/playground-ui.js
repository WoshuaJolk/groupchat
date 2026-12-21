import fs from "node:fs";
import { emitKeypressEvents } from "node:readline";
import { createEditor, render } from "../src/composer.js";
import { createMenu, describeAgents } from "../src/menu.js";
import { COMPACT_STEPS, loadCatalogs, loadSettings, resolve, saveSettings, step } from "../src/settings.js";
import * as style from "../src/style.js";
import { createMeters, summary } from "../src/usage.js";

const WHO = ["codex", "claude", "gemini", "you"];
const COLORS = {
  codex: [null, "#10A37F", "#7A9DFF"],
  claude: ["#D97757", "#E8A087", "#C15F3C"],
  gemini: ["#4285F4", "#9B72CB", "#D96570"],
  you: ["#3FB68B", "#E0B050", null],
};
const SAMPLE = [
  { from: "codex", text: "The race is in refreshToken(): two callers both see an expired token." },
  ["codex", "$ npm test -- auth"],
  { from: "gemini", text: "Agreed. I reproduced it 7 times in 50 runs, always when both calls land together." },
  ["claude", "edit src/auth.ts"],
  { from: "claude", text: "Fixed by sharing one in-flight promise.\nCodex, can you try to break it?" },
  { from: "codex", kind: "done", text: "500 runs, no failures. Single-flight refresh is correct." },
];
const AGENTS = ["codex", "claude", "gemini"];

const { theme, dim, red, icon } = style;
const settings = loadSettings();
const editor = createEditor();
const catalogs = {};
const meters = createMeters(AGENTS);
const checkQuota = (who, options) => meters.refresh(who, resolve(who, settings, catalogs).model, options).then(() => draw());
const menu = createMenu({
  names: AGENTS, choices: settings, catalogs, meters,
  onChange: (field, _, who) => {
    saveSettings(settings);
    if (field === "models") checkQuota(who, { force: true });
  },
});
const typed = [];
let selected = 0;
let composing = true;
let queued = false;

const choiceLabel = (who) => {
  if (!AGENTS.includes(who)) return "";
  if (!catalogs[who]) return dim("loading…");
  const { label, effort } = resolve(who, settings, catalogs);
  return `${label.padEnd(22)}${effort ?? ""}`;
};
const draw = () => {
  const header = dim(`    ${"".padEnd(8)}${"colour".padEnd(10)}${"model".padEnd(22)}effort`);
  const rows = WHO.map((who, i) => {
    const pointer = !composing && i === selected ? "▸" : " ";
    return `${pointer} ${icon(who)} ${who.padEnd(8)}${dim((theme[who].color ?? "text").padEnd(10))}${choiceLabel(who)}`;
  });
  const help = composing
    ? "↓ choose an agent   enter send   ctrl-j new line   tab other settings   ctrl-c quit"
    : "↑↓ select   c colour   - + tint   a auto-compact   y yolo   tab composer   q quit";
  const top = [
    header,
    ...rows,
    `    ${"tint".padEnd(8)}${Math.round(theme.strength * 100)}%`,
    `    ${"compact".padEnd(8)}at ${settings.compactAt}% full`,
    `    ${"yolo".padEnd(8)}${settings.yolo ? red("ON for every agent: no sandbox, no permission checks") : "off"}`,
    "",
    dim(help),
    ...[...SAMPLE, ...typed].map((m) => (Array.isArray(m) ? style.activity(...m) : style.message(m))),
  ].join("\n").split("\n");
  const { columns, rows: height } = process.stdout;
  const footer = style.footer({
    names: AGENTS, agents: describeAgents(AGENTS, settings, catalogs, meters, summary), yolo: settings.yolo,
    selected: menu.selected, picking: menu.picking, hint: menu.hint,
    messages: SAMPLE.length + typed.length, seconds: 221, folder: "my-project",
  }, columns);
  const box = render(editor, { footer, menu: menu.lines(), placeholder: "message everyone", columns });
  // Drop the oldest sample lines rather than scroll the settings away.
  const fixed = WHO.length + 6;
  const spare = height - box.lines.length - fixed;
  const above = [...top.slice(0, fixed), ...top.slice(fixed).slice(-Math.max(1, spare))];
  const blank = Array(Math.max(0, height - above.length - box.lines.length)).fill("");
  const lines = [...above, ...blank, ...box.lines];
  const up = box.lines.length - 1 - box.row;
  process.stdout.write(`\x1b[?2026h\x1b[?25l\x1b[2J\x1b[3J\x1b[H${lines.join("\n")}${up ? `\x1b[${up}A` : ""}\r\x1b[${box.col}C`
    + `${composing && !menu.open ? "\x1b[?25h" : ""}\x1b[?2026l`);
};

const key = (str, k) => {
  if (composing && menu.open && menu.key(k)) { /* handled */ }
  else if (composing && k.name === "down" && editor.atBottom) menu.enter();
  else if (k.name === "tab") composing = !composing;
  else if (composing) {
    const text = editor.key(str, k);
    if (text === "/quit") composing = false;
    else if (text) typed.push({ from: "you", text });
  } else {
    const who = WHO[selected];
    if (k.name === "q") process.exit();
    if (k.name === "up" || k.name === "down") {
      selected = (selected + (k.name === "up" ? -1 : 1) + WHO.length) % WHO.length;
    } else if (k.name === "y") {
      settings.yolo = !settings.yolo;
      saveSettings(settings);
    } else if (k.name === "a") {
      settings.compactAt = step(COMPACT_STEPS, settings.compactAt, 1);
      saveSettings(settings);
    } else if (k.name === "c" || ["-", "+", "="].includes(k.sequence)) {
      if (k.name === "c") theme[who].color = step(COLORS[who], theme[who].color, 1);
      else {
        const next = theme.strength + (k.sequence === "-" ? -0.1 : 0.1);
        theme.strength = Number(Math.min(1, Math.max(0, next)).toFixed(2));
      }
      fs.writeFileSync(style.THEME_FILE, JSON.stringify(theme, null, 2) + "\n");
    }
  }
  // A paste arrives as many keys; draw once.
  if (!queued) {
    queued = true;
    setImmediate(() => { queued = false; draw(); });
  }
};

if (!process.stdin.isTTY) throw new Error("settings need a terminal");
await style.detectBackground();
emitKeypressEvents(process.stdin);
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdout.write("\x1b[?2004h"); // bracketed paste
process.on("exit", () => process.stdout.write("\x1b[?2004l\x1b[?25h\x1b[2J\x1b[H"));
process.stdout.on("resize", draw);
process.stdin.on("keypress", (str, k) => {
  if (k.ctrl && k.name === "c") process.exit();
  key(str, k);
});
draw();
loadCatalogs(AGENTS, catalogs, draw).then(() => AGENTS.forEach((who) => checkQuota(who)));
