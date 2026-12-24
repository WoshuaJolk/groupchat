// Each agent is an icon plus text lightly tinted with its brand colour.
// theme.json holds the choices (edit it with `npm run styles`): a null color
// means the terminal's own text colour, and strength runs from 0 (plain text)
// to 1 (full brand colour).
import fs from "node:fs";
import os from "node:os";
import { layout } from "./markdown.js";
import { anyOf, mention, title } from "./room.js";
import { cells, clip, goesOn, graphemes, WORDS, widthOf } from "./width.js";

const THEME_FILE = new URL("./theme.json", import.meta.url);
export const theme = JSON.parse(fs.readFileSync(THEME_FILE, "utf8"));
const SHARED_ICON = "@"; // the menu's entry for settings every agent shares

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
export const command = (s) => sgr(fg(base[0] === 0 ? [24, 74, 184] : [90, 169, 255]), s);

// A label in the middle of a row, on a background of its own.
export const pill = (text, width) => {
  const label = width > 2 ? ` ${clip(text, width - 2)} ` : clip(text, width);
  return " ".repeat(Math.max(0, Math.floor((width - widthOf(label)) / 2))) + sgr(`1;${fg(base)};${behind()}`, label);
};
const behind = () => fg(blend(base, base.map((v) => 255 - v), 0.68)).replace("38", "48");
// What goes before and after selected text.
export const highlight = () => [`\x1b[${behind()}m`, "\x1b[49m"];

// Agent text goes to a real terminal, so drop control characters.
export const clean = (s) => s.replace(/\t/g, "  ").replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");

export function icon(who) {
  return lit(who, theme[who].icon);
}

// Mentions stand out: in the composer, in the colour of whoever is called on.
// `rest` is for the text around them, `handles` are other names for them
// and `off` are those who cannot hear it, whose names are text like any other.
const NAMES = "codex|claude|gemini|grok|all";
const MENTION = mention(NAMES);
export const mentions = (text, rest = (s) => s, paint = inOwnColor, handles = {}, off = []) =>
  text.split(Object.keys(handles).length ? mention(`${NAMES}|${anyOf(handles)}`) : MENTION).map((s, i) => (i % 2 && !off.includes(whose(s, handles)) ? paint(s, handles) : s && rest(s))).join("");
const whose = (s, handles) => handles[s.slice(1).toLowerCase()] ?? s.slice(1).toLowerCase();
// "@all" has a letter in each one's colour.
const inOwnColor = (s, handles) => (/^@all$/i.test(s) ? ["codex", "claude", "gemini", "grok"].map((who, i) => lit(who, s[i])).join("") : lit(whose(s, handles), s));
const lit = (who, s) => {
  const { color } = theme[who];
  return sgr(color ? `1;${fg(rgb(color))}` : "1", s);
};

// Code is a brighter shade of the agent's colour. One without a colour is as
// bright as it gets, so its code is grey instead. Quotes are greyer than the rest.
const GREY = [128, 128, 128];
function draw(who, { text, bold, italic, code, quote }, { handles, off } = {}) {
  const { color } = theme[who];
  const tint = color ? blend(base, rgb(color), theme.strength * (code ? 0.5 : 1)) : code ? blend(base, GREY, 0.75) : quote && base;
  const shade = tint && fg(quote ? blend(tint, GREY, 0.45) : tint);
  const paint = (bold) => (s) => {
    const codes = [bold && "1", italic && "3", shade].filter(Boolean).join(";");
    return codes ? sgr(codes, s) : s;
  };
  return code ? paint(bold)(text) : mentions(text, paint(bold), paint(true), handles, off);
}

const columns = () => Math.max(20, Math.min(process.stdout.columns || 100, 100));

export function message(m) {
  const text = clean(m.shown ?? m.text);
  // Piped output keeps its markdown, as there are no styles to show it with.
  const lines = enabled ? layout(text, columns() - 2) : text.split("\n").map((l) => [{ text: l }]);
  return "\n" + lines.map((runs, i) => (i ? `${runs.atSpace === undefined ? "" : goesOn(runs.atSpace)}  ` : `${icon(m.from)} `) + drawRow(m.from, runs, m)).join("\n");
}
const drawRow = (who, runs, m) => {
  const last = runs.findLastIndex((r) => r.margin);
  return runs.map((r, i) => (r.margin ? dim(r.text) + (i === last ? WORDS : "") : draw(who, r, m))).join("");
};

export function activity(who, text) {
  const line = clean(text.replace(/\s+/g, " ")).trim();
  return `${dim(theme[who].icon)} ${dim(clip(line, columns() - 4))}`;
}

// Everything at a glance, on one line under the composer. The agents are grey
// until one is selected, which lights it up. Details drop off as the terminal
// narrows; the agents and the warnings stay for as long as they fit.
export function footer({ names, agents, status = {}, folder, skipPermissions, browser, selected, picking, hint, notice }, width) {
  const glyph = (name) => theme[name]?.icon ?? SHARED_ICON;
  const warnings = [skipPermissions && "skip-permissions", browser === "yours" && "your browser"].filter(Boolean).map((w) => red(w));
  const lit = (name) => (!theme[name] ? bold(SHARED_ICON) : (status[name] ?? "on") === "on" ? icon(name) : dim(glyph(name)));

  // level 2: model and quota, 1: quota only, 0: just icons
  const resting = (level) => names.map((name) => {
    const { text, quota, low } = agents[name] ?? {};
    const parts = [glyph(name), level === 2 && text].filter(Boolean).join(" ");
    return dim(parts) + (level && quota ? (low ? red : dim)(` ${quota}`) : "");
  }).join("  ");

  // Room for the marker is always kept, so names stay put as it moves.
  const menu = (level) => [...names, "all"].map((name) => {
    if (name !== selected) return `  ${dim(level ? `${glyph(name)} ${title(name)}` : glyph(name))}  `;
    const [open, close] = picking ? [bold("‹"), bold("›")] : [" ", " "];
    return `${open} ${lit(name)} ${bold(title(name))} ${close}`;
  }).join("");

  const facts = [[notice, folder], [notice], []].map((f) => f.filter(Boolean));
  const hints = [hint].filter(Boolean);
  const attempts = selected
    ? [[1, hints], [1, []], [0, hints], [0, []]]
    : [2, 1, 0].flatMap((level) => facts.map((f) => [level, f]));
  for (const [level, shown] of attempts) {
    const left = selected ? menu(level) : resting(level);
    const right = [...warnings, ...shown.map((s) => s.replace(/^(\/\w+)?(.*)$/, (_, c, rest) => (c ? command(c) : "") + dim(rest)))].join(dim(" · "));
    const space = width - widthOf(left) - widthOf(right);
    if (space >= (right ? 2 : 0)) return left + " ".repeat(right ? space : 0) + right;
  }
  const icons = selected === "all" ? [...names, "all"] : names;
  return clip([...icons.map((name) => (name === selected ? lit(name) : dim(glyph(name)))), ...warnings.slice(0, 1)].join(" "), width);
}

export const legend = (names, agents = {}) =>
  names.map((n) => `${icon(n)} ${title(n)}${agents[n] ? dim(` ${agents[n].full}`) : ""}`).join("   ");

// A speech bubble drawn in braille, which gives 2x4 dots per character.
const BUBBLE = ["⡠⠊⠉⠉⠉⠉⠉⠉⠉⠑⢄", "⡇         ⢸", "⠑⢄  ⣀⣀⣀⣀⣀⡠⠊", " ⢰⠕⠊       "];
const WIDE = BUBBLE[0].length;

// Someone is typing: a dot per agent, in its colour or grey if it is not here,
// which hop one after another. Sits in the bubble at `typingAt`.
export const typingAt = { row: 2, col: 3 };
export function typing({ names, status, frame = -1 }) {
  const dots = names.map((n, i) => {
    const dot = i === frame % TYPING_FRAMES ? "⠛" : "⠶";
    return status[n] === "on" ? draw(n, { text: dot }) : dim(dot);
  }).join(" ");
  const pad = " ".repeat(Math.max(0, (WIDE - 4 - (names.length * 2 - 1)) / 2));
  return pad + dots + pad;
}
export const TYPING_FRAMES = 8; // longer than the agents, for a pause between waves

const lasting = (ms) => {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1 ? "" : minutes < 100 ? `${minutes}m` : minutes < 6000 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
};

// Grey text with a light passing over it, in the agent's colour. `at` is the letter it is on.
const glint = (who, text, at) => {
  const grey = blend(base, [128, 128, 128], 0.9);
  const light = theme[who].color ? rgb(theme[who].color) : base;
  return [...text].map((c, i) => sgr(fg(blend(grey, light, Math.max(0, 1 - Math.abs(i - at) / 2.5))), c)).join("");
};

// Who is active, as in a group chat. Hopping dots, each a little out of step, are
// for those about to reply; it says so if they are at work, or only have
// a background job going, and for how long. A light passes over those words, slower for a job. All are as wide, so that nobody moves the others.
// The latest thing any of them did goes on the right, and away after a while.
const LINGER_MS = 5000;
const STATE_WIDTH = 7;
export function working(seats, frame, width, now = Date.now()) {
  const states = seats.map(({ name, state, since }, i) => {
    // From just before the first letter to just after the last, then a pause.
    if (state === "job") return [name, glint(name, `job ${lasting(now - since)}`.trim(), ((frame / 2 + 12 - i * 2) % 12) - 2)];
    if (state === "working") return [name, glint(name, "working", ((frame + 12 - i * 2) % 12) - 2)];
    const up = (frame + TYPING_FRAMES - i * 2) % TYPING_FRAMES;
    return [name, [0, 1, 2].map((dot) => draw(name, { text: dot === up ? "⠛" : "⠶" })).join(" ")];
  }).map(([name, text]) => `${icon(name)} ${text}${" ".repeat(Math.max(0, STATE_WIDTH - widthOf(text)))}`);
  const dots = states.join("   ").trimEnd();
  if (widthOf(dots) > width) return seats.map(({ name }) => icon(name)).join(" ");
  const latest = seats.filter((s) => s.doing && now - s.doing.at < LINGER_MS).sort((a, b) => b.doing.at - a.doing.at)[0];
  const room = Math.min(40, width - widthOf(dots) - 4);
  if (!latest || room < 12) return dots;
  const text = `${theme[latest.name].icon} ${clip(clean(latest.doing.text).replace(/\s+/g, " "), room - 2)}`;
  return dots + " ".repeat(width - widthOf(dots) - widthOf(text)) + dim(text);
}

// The top of a chat: who is here. The last line is whatever helps most right now.
export function header({ names, status, user, cwd, version, resumed, setup }) {
  const here = names.filter((n) => status[n] === "on");
  // Not those that were never installed or were disconnected, which may be how the user wants it.
  const signedOut = names.filter((n) => status[n] === "signed out");
  const people = [...here.map((n) => draw(n, { text: title(n) })), draw("you", { text: user ?? "you" })];
  const members = people.length > 1 ? `${people.slice(0, -1).join(dim(", "))} ${dim("and")} ${people.at(-1)}` : dim("nobody here yet");
  const outline = fg(blend(base, [128, 128, 128], 0.45));
  const line = (s) => sgr(outline, s);

  const home = os.homedir();
  let place = clean(cwd === home || cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd);
  const room = Math.max(10, columns() - WIDE - 3);
  if (widthOf(place) > room) {
    let tail = "", used = 1;
    for (const g of graphemes(place).reverse()) {
      if (used + cells(g) > room) break;
      tail = g + tail;
      used += cells(g);
    }
    place = `…${tail}`;
  }

  const tip = resumed ? "picking up where you left off"
    : signedOut.length ? `↓ to connect ${signedOut.length > 1 ? "agents" : title(signedOut[0])}`
    : !here.length ? "↓ to connect agents"
    : "↓ for models and settings";
  return [
    `${line(BUBBLE[0])}  ${bold("groupchat")} ${dim(`v${version}`)}`,
    `${line(BUBBLE[1].slice(0, 2))}${typing({ names, status })}${line(BUBBLE[1].slice(-2))}  ${members}`,
    `${line(BUBBLE[2])}  ${dim(place)}`,
    line(BUBBLE[3].trimEnd()),
    ...(setup ? [] : ["", dim(tip)]),
  ].join("\n");
}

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
  const m = reply.match(/rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})/i);
  if (m) {
    const [r, g, b] = m.slice(1).map((h) => (parseInt(h, 16) * 255) / ((1 << (4 * h.length)) - 1));
    base = 0.299 * r + 0.587 * g + 0.114 * b > 140 ? [0, 0, 0] : [255, 255, 255];
    return;
  }
  const bg = process.env.COLORFGBG?.split(";").at(-1);
  if (bg && /^\d+$/.test(bg)) base = bg === "7" || bg === "15" ? [0, 0, 0] : [255, 255, 255];
}
