// Each agent is an icon plus text lightly tinted with its brand colour.
// theme.json holds the choices (edit it with `npm run styles`): a null color
// means the terminal's own text colour, and strength runs from 0 (plain text)
// to 1 (full brand colour).
import fs from "node:fs";
import { widthOf } from "./width.js";

export const THEME_FILE = new URL("./theme.json", import.meta.url);
export const theme = JSON.parse(fs.readFileSync(THEME_FILE, "utf8"));
const SHARED_ICON = "⚙"; // the menu's entry for settings every agent shares

const enabled = process.stdout.isTTY && !process.env.NO_COLOR;
const truecolor = /truecolor|24bit/.test(process.env.COLORTERM ?? "");
let base = [255, 255, 255]; // tints lean towards this: white on dark, black on light

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const blend = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const sgr = (code, s) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : s);
const fg = ([r, g, b]) => {
  if (truecolor) return `38;2;${r};${g};${b}`;
  const step = (v) => Math.round((v / 255) * 5);
  return `38;5;${16 + 36 * step(r) + 6 * step(g) + step(b)}`;
};


export const dim = (s) => sgr(2, s);
export const bold = (s) => sgr(1, s);
export const red = (s) => sgr(31, s);

// Agent text goes to a real terminal, so drop control characters.
export const clean = (s) => s.replace(/\t/g, "  ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");

export function icon(who) {
  const { icon: glyph, color } = theme[who];
  return sgr(color ? `1;${fg(rgb(color))}` : "1", glyph);
}

function tint(who, s) {
  const { color } = theme[who];
  return color ? sgr(fg(blend(base, rgb(color), theme.strength)), s) : s;
}

function wrap(line, width) {
  const out = [];
  while (line.length > width) {
    const space = line.lastIndexOf(" ", width);
    const cut = space > width / 2 ? space : width;
    out.push(line.slice(0, cut));
    line = line.slice(cut).replace(/^ /, "");
  }
  return [...out, line];
}

const columns = () => Math.max(40, Math.min(process.stdout.columns || 100, 100));

export function message(m) {
  const lead = [icon(m.from)];
  if (m.kind === "done") lead.push(icon(m.from).replace(theme[m.from].icon, "✓"));
  const width = columns() - lead.length * 2;
  const lines = clean(m.text).split("\n").flatMap((l) => wrap(l, width));
  const pad = " ".repeat(lead.length * 2);
  return "\n" + lines.map((l, i) => (i ? pad : lead.join(" ") + " ") + tint(m.from, l)).join("\n");
}

export function activity(who, text) {
  const line = clean(text.replace(/\s+/g, " ")).trim();
  const width = columns() - 4;
  return `${dim(theme[who].icon)} ${dim(line.length > width ? line.slice(0, width - 1) + "…" : line)}`;
}

// Everything at a glance, on one line under the composer. The agents are grey
// until one is selected, which lights it up. Details drop off as the terminal
// narrows; the agents and a yolo warning always stay.
export function footer({ names, agents, messages, seconds, folder, yolo, selected, picking, hint }, width) {
  const glyph = (name) => theme[name]?.icon ?? SHARED_ICON;
  const lit = (name) => (theme[name] ? icon(name) : bold(SHARED_ICON));

  // level 2: model and quota, 1: quota only, 0: just icons
  const resting = (level) => names.map((name) => {
    const { text, quota, low } = agents[name] ?? {};
    const parts = [glyph(name), level === 2 && text].filter(Boolean).join(" ");
    return dim(parts) + (level && quota ? (low ? red : dim)(` ${quota}`) : "");
  }).join("  ");

  // Room for the marker is always kept, so names stay put as it moves.
  const menu = (level) => [...names, "all"].map((name) => {
    if (name !== selected) return `  ${dim(level ? `${glyph(name)} ${name}` : glyph(name))}  `;
    const [open, close] = picking ? [bold("‹"), bold("›")] : [" ", " "];
    return `${open} ${lit(name)} ${bold(name)} ${close}`;
  }).join("");

  const time = `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
  const count = `${messages} message${messages === 1 ? "" : "s"}`;
  const facts = [[folder, count, time], [count, time], [time], []];
  const attempts = selected
    ? [[1, [hint]], [1, []], [0, [hint]], [0, []]]
    : [2, 1, 0].flatMap((level) => facts.map((f) => [level, f]));
  for (const [level, shown] of attempts) {
    const left = selected ? menu(level) : resting(level);
    const right = [...(yolo ? [red("yolo")] : []), ...shown.map(dim)].join(dim(" · "));
    const space = width - widthOf(left) - widthOf(right);
    if (space >= (right ? 2 : 0)) return left + " ".repeat(right ? space : 0) + right;
  }
  return names.map((name) => (name === selected ? lit(name) : dim(glyph(name)))).join(" ") + (yolo ? red(" yolo") : "");
}

export const legend = (names, agents = {}) =>
  names.map((n) => `${icon(n)} ${n}${agents[n] ? dim(` ${agents[n].text}`) : ""}`).join("   ");

// Ask the terminal for its background (OSC 11) so tints suit light themes too.
export async function detectBackground() {
  const { stdin, stdout } = process;
  if (!enabled || !stdin.isTTY) return;
  const reply = await new Promise((resolve) => {
    let seen = "";
    const finish = () => {
      clearTimeout(timer);
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      resolve(seen);
    };
    const onData = (d) => {
      seen += d;
      if (/\x07|\x1b\\/.test(seen)) finish();
    };
    const timer = setTimeout(finish, 200);
    stdin.setRawMode(true);
    stdin.on("data", onData);
    stdin.resume();
    stdout.write("\x1b]11;?\x07");
  });
  const m = reply.match(/rgb:([0-9a-f]{2})[0-9a-f]*\/([0-9a-f]{2})[0-9a-f]*\/([0-9a-f]{2})/i);
  if (!m) return;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  if (0.299 * r + 0.587 * g + 0.114 * b > 140) base = [0, 0, 0];
}
