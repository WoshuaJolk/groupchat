// What can be typed after a slash. The first is what "/" and enter runs, so it
// is one that does no harm.
import { clean, command, dim } from "./style.js";
import { clip, widthOf } from "./width.js";

const COMMANDS = {
  "/update": "get the latest version",
  "/new": "start a fresh chat",
  "/resume": "reopen an older chat",
  "/copy": "copy the last reply",
  "/login": "sign in, or use another account",
  "/stop": "stop everyone",
  "/quit": "leave",
};

const looksLikeOne = (text) => /^\/[a-z]*$/i.test(text);
export const isCommand = (text) => Object.hasOwn(COMMANDS, text.trim().toLowerCase());
export const matching = (text) => (looksLikeOne(text) ? Object.keys(COMMANDS).filter((c) => c.startsWith(text.toLowerCase())) : []);

// A row for each command that fits what has been typed, with one picked out.
export const commandRows = (text, picked, columns) => matching(text).map((c, i) => {
  const name = c.padEnd(10);
  const row = i === picked ? `  ${command(name)}${COMMANDS[c]}` : `  ${dim(name + COMMANDS[c])}`;
  return columns ? clip(row, columns) : row;
});

const MAX_ROWS = 8;
const topOf = (all, picked) => Math.max(0, Math.min(picked - Math.floor(MAX_ROWS / 2), all.length - MAX_ROWS));

// A row for each thing tab could fill in, { label, note }.
export function offerRows(options, picked, columns) {
  const top = topOf(options, picked);
  const wide = Math.max(...options.map((o) => widthOf(o.label)));
  return options.slice(top, top + MAX_ROWS).map(({ label, note = "" }, i) => {
    const name = `${label}${" ".repeat(note ? wide - widthOf(label) + 2 : 0)}`;
    return clip(top + i === picked ? `  ${command(name)}${note}` : `  ${dim(name + note)}`, columns);
  });
}

const ago = (at, now) => {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  return minutes < 24 * 60 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 60 / 24)}d ago`;
};

// A row for each of `chats`, { at, text }, scrolled to the one picked out. What
// is not a chat has a `label` rather than a time.
export function chatRows(chats, picked, columns, now = Date.now()) {
  const top = topOf(chats, picked);
  return chats.slice(top, top + MAX_ROWS).map(({ at, label = ago(at, now), text }, i) => {
    const raw = clean(text).trim().split("\n")[0].replace(/(\[[^\]]+\])\((<[^>]*>(?: <[^>]*>)*|[^)]*)\)/g, "$1");
    const line = clip(raw, Math.max(0, columns - 14));
    return clip(`  ${dim(label.padEnd(10))}${top + i === picked ? command(line) : line}`, columns);
  });
}
