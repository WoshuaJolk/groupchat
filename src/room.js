// A room is a directory holding an append-only message log plus one read
// cursor per participant. Every process (orchestrator and agents' shells)
// shares state only through these files.
import fs from "node:fs";
import path from "node:path";

export const HUMAN = "you";

export class Room {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.logFile = path.join(this.dir, "log.jsonl");
  }

  static create(cwd, { problem, agents }) {
    const base = path.join(cwd, ".together");
    fs.mkdirSync(base, { recursive: true });
    fs.writeFileSync(path.join(base, ".gitignore"), "*\n");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const room = new Room(path.join(base, stamp));
    fs.mkdirSync(room.dir);
    fs.writeFileSync(path.join(room.dir, "room.json"), JSON.stringify({ problem, agents }, null, 2));
    fs.writeFileSync(room.logFile, "");
    return room;
  }

  static latest(cwd) {
    const base = path.join(cwd, ".together");
    if (!fs.existsSync(base)) return null;
    const names = fs.readdirSync(base)
      .filter((n) => fs.existsSync(path.join(base, n, "room.json")))
      .sort();
    return names.length ? new Room(path.join(base, names.at(-1))) : null;
  }

  get info() {
    return JSON.parse(fs.readFileSync(path.join(this.dir, "room.json"), "utf8"));
  }

  // kind: "say" (conversation), "done" (sign-off) or "system" (room notices)
  post(from, text, { kind = "say" } = {}) {
    const msg = { at: new Date().toISOString(), from, kind, text };
    fs.appendFileSync(this.logFile, JSON.stringify(msg) + "\n");
    return msg;
  }

  messages() {
    const raw = fs.readFileSync(this.logFile, "utf8");
    // Ignore a trailing partial line if a write is in flight.
    return raw.slice(0, raw.lastIndexOf("\n") + 1).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }

  cursorFile(who) {
    return path.join(this.dir, `cursor-${who}`);
  }

  cursor(who) {
    try {
      return Number(fs.readFileSync(this.cursorFile(who), "utf8")) || 0;
    } catch {
      return 0;
    }
  }

  unread(who) {
    return this.messages().slice(this.cursor(who)).filter((m) => m.from !== who);
  }

  take(who) {
    const all = this.messages();
    const fresh = all.slice(this.cursor(who)).filter((m) => m.from !== who);
    fs.writeFileSync(this.cursorFile(who), String(all.length));
    return fresh;
  }

  // Done means your latest word was a sign-off; speaking again reopens it.
  isDone(who) {
    return this.messages().findLast((m) => m.from === who)?.kind === "done";
  }

  signOff(who) {
    return this.messages().findLast((m) => m.from === who && m.kind === "done")?.text ?? null;
  }
}

export function format(m) {
  const tag = m.kind === "done" ? " (done)" : "";
  return `[${m.from}${tag}] ${m.text}`;
}
