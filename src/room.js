// A room is a directory holding an append-only message log plus one read
// cursor per participant. Every process (orchestrator and agents' shells)
// shares state only through these files.
import { createHash } from "node:crypto";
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

  // Every conversation in this folder, the last used first.
  static all(cwd) {
    const base = path.join(cwd, ".groupchat");
    if (!fs.existsSync(base)) return [];
    return fs.readdirSync(base).sort().reverse()
      .filter((n) => fs.existsSync(path.join(base, n, "room.json")))
      .map((n) => new Room(path.join(base, n)))
      .map((room) => [room.used, room]).sort((a, b) => b[0] - a[0]).map(([, room]) => room);
  }

  static latest(cwd) {
    return Room.all(cwd)[0] ?? null;
  }

  // When somebody last wrote in it or opened it.
  get used() {
    return Math.max(...["room.json", "log.jsonl"].map((f) => fs.statSync(path.join(this.dir, f), { throwIfNoEntry: false })?.mtimeMs ?? 0));
  }

  touch() {
    fs.utimesSync(path.join(this.dir, "room.json"), new Date(), new Date());
  }

  // What the next version needs to carry on after an update: who was cut off,
  // and whether everyone had been stopped. Read once.
  get handoverFile() {
    return path.join(this.dir, "handover.json");
  }

  handOver(state) {
    fs.writeFileSync(this.handoverFile, JSON.stringify(state));
    this.touch(); // so that it is the one reopened
  }

  takeOver() {
    try {
      const state = JSON.parse(fs.readFileSync(this.handoverFile, "utf8"));
      fs.rmSync(this.handoverFile);
      return state;
    } catch {
      return {};
    }
  }

  get info() {
    return JSON.parse(fs.readFileSync(path.join(this.dir, "room.json"), "utf8"));
  }

  // name: what the user goes by, if they gave one
  // kind: "say" (conversation) or "system" (room notices)
  // to: the only one it is meant for, if not everyone
  post(from, text, { kind = "say", name, to } = {}) {
    const msg = { at: new Date().toISOString(), from, name, to, kind, text };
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

  // Which account that was with, as a hash: another one cannot pick it up.
  accountFile(who) {
    return path.join(this.dir, `account-${who}`);
  }

  // Drops the conversation if it is not with this account. The agent then
  // starts over by reading the whole chat.
  useAccount(who, email) {
    if (!email) return true;
    const id = createHash("sha256").update(email).digest("hex").slice(0, 16);
    let was = id;
    try { was = fs.readFileSync(this.accountFile(who), "utf8"); } catch { /* the first time */ }
    fs.writeFileSync(this.accountFile(who), id);
    if (was === id) return true;
    for (const file of [this.sessionFile(who), this.cursorFile(who)]) fs.rmSync(file, { force: true });
    return false;
  }

  unread(who) {
    return this.messages().slice(this.cursor(who)).filter((m) => isFor(who, m));
  }

  take(who) {
    const all = this.messages();
    const fresh = all.slice(this.cursor(who)).filter((m) => isFor(who, m));
    fs.writeFileSync(this.cursorFile(who), String(all.length));
    return fresh;
  }
}

const isFor = (who, m) => m.from !== who && (!m.to || m.to === who);

// Matches "@codex", which calls on an agent; its name alone only talks about it.
// Not in addresses and package names.
export const mention = (names) => new RegExp(`(?<![\\w@./])(@(?:${names}))(?![\\w/]|[.-]\\w)`, "i");

export const callsOn = (name, text) => mention(`${name}|all`).test(text);

export const title = (name) => name[0].toUpperCase() + name.slice(1);

export const format = (m) => `[${m.from === USER ? m.name || "user" : title(m.from)}] ${m.text}`;
