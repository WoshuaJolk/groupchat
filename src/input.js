// Key presses and mouse events from the terminal. Node knows nothing of mouse
// events and would take them for typing, so they are picked out first.
import { spawn } from "node:child_process";
import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import { StringDecoder } from "node:string_decoder";

const MOUSE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
const CUT_OFF = /\x1b(\[(<[\d;]*|2(0[01]?)?)?)?$/; // an event may be split over two reads

export function createInput(stdin, { onKey, onMouse }) {
  const keys = new PassThrough();
  const decoder = new StringDecoder("utf8");
  let rest = "";
  let pasting = false;
  let timer = null;
  emitKeypressEvents(keys);
  keys.on("keypress", onKey);
  keys.resume();

  const pass = (text) => {
    const typed = text.replace(MOUSE, (_, button, x, y, end) => {
      const b = Number(button);
      const kind = b & 64 ? (b & 1 ? "down" : "up") : end === "m" ? "release" : b & 32 ? "drag" : (b & 3) === 0 ? "press" : null;
      if (kind && !(b & 64 && b & 2)) onMouse(kind, y - 1, x - 1);
      return "";
    });
    if (!typed) return;
    const startAt = typed.lastIndexOf("\x1b[200~");
    const endAt = typed.lastIndexOf("\x1b[201~");
    if (startAt > endAt) pasting = true;
    else if (endAt > startAt) pasting = false;
    keys.write(typed);
  };
  const onData = (chunk) => {
    clearTimeout(timer);
    const text = rest + decoder.write(chunk);
    rest = text === "\x1b" ? "" : text.match(CUT_OFF)?.[0] ?? ""; // alone, it is the escape key
    // Not every terminal marks dropped files as a paste.
    if (!pasting && /^(["']?\/|file:)[^\x1b\r\n]{4,}$/.test(text)) return pass(`\x1b[200~${text}\x1b[201~`);
    pass(text.slice(0, text.length - rest.length));
    if (rest) timer = setTimeout(() => { const late = rest; rest = ""; pass(late); }, 30);
  };
  return {
    start() { stdin.setRawMode(true); stdin.resume(); stdin.on("data", onData); },
    stop() { clearTimeout(timer); rest = ""; pasting = false; stdin.off("data", onData); stdin.setRawMode(false); stdin.pause(); },
  };
}

export function copy(text, stdout) {
  if (process.platform !== "darwin" || process.env.SSH_TTY) return stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
  const child = spawn("pbcopy", { env: { ...process.env, LC_CTYPE: "UTF-8" }, stdio: ["pipe", "ignore", "ignore"] });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  child.stdin.end(text);
}
