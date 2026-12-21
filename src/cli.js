import fs from "node:fs";
import path from "node:path";
import { text as readAll } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { AGENTS } from "./agents.js";
import { format, Room } from "./room.js";
import { run } from "./run.js";
import { loadSettings } from "./settings.js";
import { detectBackground, message } from "./style.js";

const HELP = `Put Codex, Claude and Gemini on the same problem.

  together                                 open, then type the problem
  together "fix the flaky test in auth"    start right away (or pipe it on stdin)
  together log                             show the latest conversation here
  together settings                        choose models, effort, auto-compact, yolo and colours

Options
  -a, --agents LIST    who takes part (default: codex,claude,gemini)
  -m, --model A=M      model for one agent, e.g. -m claude=opus (repeatable)
  -e, --effort A=E     thinking effort for one agent, e.g. -e codex=high (repeatable)
      --compact-at N   compact an agent's context at N% full (default: 80)
  -C, --cd DIR         directory to work in (default: here)
  -q, --quiet          show only messages, not the commands agents run
      --max-turns N    turns per agent before it is dropped (default: 12)
      --minutes N      overall time limit (default: 30)
      --yolo           no sandbox and no permission checks, for every agent
      --no-yolo        keep the checks on, whatever your settings say

Used by the agents, inside a session
  together say [TEXT]                post a message (text or stdin)
  together read                      show unread messages
  together wait [--timeout SECONDS]  block until there is something to read
  together done [TEXT]               sign off with a final answer`;

const ROOM_COMMANDS = { say, read, wait, done };

export async function main(argv) {
  const [first, ...rest] = argv;
  if (process.env.TOGETHER_ROOM) {
    if (Object.hasOwn(ROOM_COMMANDS, first)) return ROOM_COMMANDS[first](seat(), rest);
    // Stops an agent from recursively starting more agents.
    throw new Error("inside a session, use: say, read, wait, done");
  }
  if (first === "log" && !rest.length) return showLog();
  if (first === "settings" && !rest.length) return void await import("../dev/playground.js");
  if (Object.hasOwn(ROOM_COMMANDS, first) && rest.length === 0) {
    throw new Error(`"${first}" only works for agents inside a session`);
  }
  return start(argv);
}

async function start(argv) {
  const { values: o, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    allowNegative: true,
    options: {
      agents: { type: "string", short: "a", default: Object.keys(AGENTS).join(",") },
      model: { type: "string", short: "m", multiple: true, default: [] },
      effort: { type: "string", short: "e", multiple: true, default: [] },
      "compact-at": { type: "string" },
      cd: { type: "string", short: "C", default: "." },
      quiet: { type: "boolean", short: "q", default: false },
      "max-turns": { type: "string", default: "12" },
      minutes: { type: "string", default: "30" },
      yolo: { type: "boolean" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (o.help) return void console.log(HELP);
  const problem = (positionals.join(" ") || (process.stdin.isTTY ? "" : await readAll(process.stdin))).trim();
  if (!problem && !(process.stdin.isTTY && process.stdout.isTTY)) {
    console.log(HELP);
    return 1;
  }

  const requested = [...new Set(o.agents.split(",").map((s) => s.trim()).filter(Boolean))];
  for (const n of requested) known(n);
  const names = requested.filter((n) => onPath(AGENTS[n].bin));
  const absent = requested.filter((n) => !names.includes(n));
  if (names.length < 2) throw new Error("need at least two agents");

  const settings = loadSettings();
  const models = { ...settings.models, ...perAgent(o.model, "--model") };
  const efforts = { ...settings.efforts, ...perAgent(o.effort, "--effort") };
  const compactAt = Number(o["compact-at"] ?? settings.compactAt);
  if (!(compactAt >= 10 && compactAt <= 95)) throw new Error("--compact-at wants a number from 10 to 95");
  const choices = { models, efforts, compactAt, yolo: o.yolo ?? settings.yolo };
  const cwd = path.resolve(o.cd);
  if (!fs.existsSync(cwd)) throw new Error(`no such directory: ${cwd}`);

  return run({
    problem, names, absent, cwd, choices, quiet: o.quiet,
    maxTurns: positive(o["max-turns"], "--max-turns"),
    minutes: positive(o.minutes, "--minutes"),
  });
}

// ["claude=opus"] -> { claude: "opus" }
function perAgent(pairs, flag) {
  return Object.fromEntries(pairs.map((pair) => {
    const eq = pair.indexOf("=");
    if (eq < 1) throw new Error(`${flag} wants AGENT=VALUE, got "${pair}"`);
    return [known(pair.slice(0, eq)), pair.slice(eq + 1)];
  }));
}

function known(name) {
  if (!Object.hasOwn(AGENTS, name)) throw new Error(`unknown agent "${name}" (have: ${Object.keys(AGENTS).join(", ")})`);
  return name;
}

function positive(value, flag) {
  const n = Number(value);
  if (!(n > 0)) throw new Error(`${flag} wants a positive number`);
  return n;
}

function onPath(bin) {
  return (process.env.PATH ?? "").split(path.delimiter).some((d) => {
    try { fs.accessSync(path.join(d, bin), fs.constants.X_OK); return true; } catch { return false; }
  });
}

async function showLog() {
  const room = Room.latest(process.cwd());
  if (!room) throw new Error("no conversations in this directory");
  await detectBackground();
  console.log(room.info.problem);
  for (const m of room.messages()) console.log(message(m));
}

// --- commands the agents run ---

function seat() {
  const me = process.env.TOGETHER_AGENT;
  if (!me) throw new Error("TOGETHER_AGENT is not set");
  return { room: new Room(process.env.TOGETHER_ROOM), me };
}

const show = (messages) => console.log(messages.map(format).join("\n\n"));

async function body(words) {
  const text = (words.length ? words.join(" ") : await readAll(process.stdin)).trim();
  if (!text) throw new Error("empty message");
  return text;
}

async function say({ room, me }, args) {
  room.post(me, await body(args));
  const fresh = room.take(me);
  console.log("sent.");
  if (fresh.length) {
    console.log("\nPosted since you last looked:\n");
    show(fresh);
  }
}

function read({ room, me }) {
  const fresh = room.take(me);
  if (fresh.length) show(fresh);
  else console.log("nothing new.");
}

async function wait({ room, me }, args) {
  const seconds = args[0] === "--timeout" ? positive(args[1], "--timeout") : 60;
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (room.unread(me).length) return read({ room, me });
    if (room.info.agents.every((a) => a === me || room.isDone(a))) {
      console.log("nothing new, and everyone else has signed off.");
      return;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log("nothing new yet. Keep working, wait again, or end your turn: you will be woken when someone posts.");
}

async function done({ room, me }, args) {
  const text = await body(args);
  // Refuse to sign off past a message the agent has not seen.
  const fresh = room.take(me);
  if (fresh.some((m) => m.kind === "say")) {
    console.log("Not signed off yet: these arrived first. If they change nothing, just run `together done` again.\n");
    show(fresh);
    return 1;
  }
  room.post(me, text, { kind: "done" });
  console.log("signed off.");
}
