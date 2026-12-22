// A room is a directory holding an append-only message log plus one read
// cursor per participant. Every process (orchestrator and agents' shells)
// shares state only through these files.
import fs from "node:fs";
import path from "node:path";

export const USER = "you";

export class Room {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.logFile = path.join(this.dir, "log.jsonl");
  }

  static create(cwd, { problem, agents }) {
    const base = path.join(cwd, ".groupchat");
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
    const base = path.join(cwd, ".groupchat");
    if (!fs.existsSync(base)) return null;
    const names = fs.readdirSync(base)
      .filter((n) => fs.existsSync(path.join(base, n, "room.json")))
      .sort();
    return names.length ? new Room(path.join(base, names.at(-1))) : null;
  }

  get info() {
    return JSON.parse(fs.readFileSync(path.join(this.dir, "room.json"), "utf8"));
  }

  // name: what the user goes by, if they gave one
  // kind: "say" (conversation) or "system" (room notices)
  post(from, text, { kind = "say", name } = {}) {
    const msg = { at: new Date().toISOString(), from, name, kind, text };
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

  // The agent's own conversation, so that it can be picked up again.
  sessionFile(who) {
    return path.join(this.dir, `session-${who}`);
  }

  session(who) {
    try {
      return fs.readFileSync(this.sessionFile(who), "utf8") || null;
    } catch {
      return null;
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
}

export const title = (name) => name[0].toUpperCase() + name.slice(1);

export const format = (m) => `[${m.from === USER ? m.name || "user" : title(m.from)}] ${m.text}`;
