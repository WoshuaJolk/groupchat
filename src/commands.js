// What can be typed after a slash. The first is what "/" and enter runs, so it
// is one that does no harm.
import { clean, command, dim } from "./style.js";
import { graphemes, widthOf } from "./width.js";

export const COMMANDS = {
  "/update": "get the latest version",
  "/new": "start a fresh chat",
  "/resume": "reopen an older chat",
  "/copy": "copy the last reply",
  "/stop": "stop everyone",
  "/quit": "leave",
};

const looksLikeOne = (text) => /^\/[a-z]*$/i.test(text);
export const isCommand = (text) => Object.hasOwn(COMMANDS, text.trim().toLowerCase());
export const matching = (text) => (looksLikeOne(text) ? Object.keys(COMMANDS).filter((c) => c.startsWith(text.toLowerCase())) : []);

// A row for each command that fits what has been typed, with one picked out.
export const commandRows = (text, picked) => matching(text).map((c, i) => {
  const name = c.padEnd(10);
  return i === picked ? `  ${command(name)}${COMMANDS[c]}` : `  ${dim(name + COMMANDS[c])}`;
});

const MAX_ROWS = 8;
const ago = (at, now) => {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  return minutes < 24 * 60 ? `${Math.floor(minutes / 60)}h ago` : `${Math.floor(minutes / 60 / 24)}d ago`;
};

// A row for each of `chats`, { at, text }, scrolled to the one picked out.
export function chatRows(chats, picked, columns, now = Date.now()) {
  const top = Math.max(0, Math.min(picked - Math.floor(MAX_ROWS / 2), chats.length - MAX_ROWS));
  return chats.slice(top, top + MAX_ROWS).map(({ at, text }, i) => {
    let line = clean(text).trim().split("\n")[0].replace(/(\[[^\]]+\])\((<[^>]*>(?: <[^>]*>)*|[^)]*)\)/g, "$1");
    if (widthOf(line) > columns - 14) line = `${graphemes(line).slice(0, columns - 15).join("")}…`;
    return `  ${dim(ago(at, now).padEnd(10))}${top + i === picked ? command(line) : line}`;
  });
}
