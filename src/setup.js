// The first screen when nobody is connected: a list of agents to connect, in
// place of the composer. It takes at least one to go on.
import { installCommand } from "./connect.js";
import { title } from "./room.js";
import { bold, dim, icon, theme } from "./style.js";

const ACTIONS = { "not installed": "install", "signed out": "sign in", disconnected: "connect" };

// `onDone` is called once the user is ready to chat.
export function createSetup({ names, status, onConnect, onDone, onCopy = () => {} }) {
  let open = false;
  let picked = 0;
  const on = (name) => status[name] === "on";
  // Only what can be done: connecting someone, or starting once somebody is there.
  const rows = () => [...names.filter((n) => !on(n)), ...(names.some(on) ? ["start"] : [])];

  const key = async (k) => {
    const options = rows();
    const by = { up: -1, down: 1, tab: 1 }[k.name];
    if (by) picked = (picked + by + options.length) % options.length;
    if (k.name === "c" && status[options[picked]] === "not installed") onCopy(installCommand(options[picked]));
    if (k.name !== "return") return;
    if (options[picked] !== "start") {
      // Once connected it leaves the choices, which puts the next one in its place.
      await onConnect(options[picked]);
      if (!open || names.some((n) => !on(n))) return;
    }
    open = false;
    onDone();
  };

  const lines = () => {
    const now = rows()[picked];
    return [
      ...names.map((n) => (on(n) ? `  ${icon(n)} ${title(n).padEnd(9)}${dim("connected")}`
        : `  ${n === now ? icon(n) : dim(theme[n].icon)} ${(n === now ? bold : dim)(title(n).padEnd(9))}${n === now ? `enter to ${ACTIONS[status[n]]}` : dim(status[n])}`)),
      "",
      ...(names.some(on) ? [now === "start" ? `  ${bold("enter to start chatting")}` : dim("  start chatting"), ""] : []),
      dim(status[now] === "not installed" ? `  c to copy  ${installCommand(now)}` : ""),
    ];
  };

  return { key, lines, show: () => { open = true; }, get open() { return open; } };
}
