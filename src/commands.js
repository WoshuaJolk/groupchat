// What can be typed after a slash. The first is what "/" and enter runs, so it
// is one that does no harm.
import { command, dim } from "./style.js";

export const COMMANDS = {
  "/update": "get the latest version",
  "/new": "start a fresh chat",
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
