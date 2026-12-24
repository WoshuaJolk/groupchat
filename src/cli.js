import fs from "node:fs";
import path from "node:path";
import { text as readAll } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { AGENTS } from "./agents.js";
import { endJob, startJob } from "./jobs.js";
import { format, USER, Room } from "./room.js";
import { run } from "./run.js";
import { handOverChoices, loadSettings, takeOverChoices } from "./settings.js";
import { detectBackground, message } from "./style.js";
import { install, restart, version } from "./update.js";

const HELP = `Put Gemini, Claude, Codex and Grok on the same problem.

  groupchat                                open, then type the problem
  groupchat "fix the flaky test in auth"   start right away (or pipe it on stdin)
  groupchat --resume                       reopen the latest conversation here
  groupchat log                            show the latest conversation here
  groupchat settings                       choose models, effort, permissions and your name
  groupchat update                         get the latest version

While it is open: ↓ for the menu, / for commands, @ to call on someone, tab to
complete names and paths, and ctrl-j (or \\ and then enter) for a new line

Options
  -a, --agents LIST    who takes part (default: codex,claude,gemini,grok)
  -m, --model A=M      model for one agent, e.g. -m claude=opus (repeatable)
  -e, --effort A=E     thinking effort for one agent, e.g. -e codex=high (repeatable)
      --compact-at N   compact an agent's context at N% full (default: 80)
  -C, --cd DIR         directory to work in (default: here)
  -v, --verbose        show every command and file in the chat
      --max-turns N    pause once an agent has had N turns without a word from you (default: 40)
      --minutes N      without a terminal, give up after N minutes (default: 30)
      --yolo, --dangerously-skip-permissions
                       no sandbox and no permission checks, for every agent
      --no-yolo, --no-dangerously-skip-permissions
                       keep the checks on, whatever your settings say
      --version        show the version

Used by the agents, inside a session
  groupchat say [TEXT]                post a message (text or stdin)
  groupchat read                      show unread messages
  groupchat wait [--timeout SECONDS]  block until there is something to read
  groupchat run COMMAND               run in the background, and be woken when it ends`;

const ROOM_COMMANDS = { say, read, wait, run: runJob, ended };

export async function main(argv) {
  const [first, ...rest] = argv;
  if (process.env.GROUPCHAT_ROOM) {
    if (Object.hasOwn(ROOM_COMMANDS, first)) return ROOM_COMMANDS[first](seat(), rest);
    // Stops an agent from recursively starting more agents.
    throw new Error("inside a session, use: say, read, wait, run");
  }
  if (first === "log" && !rest.length) return showLog();
  if (first === "settings" && !rest.length) return void await import("../dev/playground-ui.js");
  if (first === "update" && !rest.length) return void console.log(await install());
  if (Object.hasOwn(ROOM_COMMANDS, first) && rest.length === 0) {
    throw new Error(`"${first}" only works for agents inside a session`);
  }
  return start(argv);
}

async function start(argv) {
  const { values: o, positionals, tokens } = parseArgs({
    args: argv,
    tokens: true,
    allowPositionals: true,
    allowNegative: true,
    options: {
      agents: { type: "string", short: "a" },
      model: { type: "string", short: "m", multiple: true, default: [] },
      effort: { type: "string", short: "e", multiple: true, default: [] },
      "compact-at": { type: "string" },
      cd: { type: "string", short: "C", default: "." },
      verbose: { type: "boolean", short: "v", default: false },
      "max-turns": { type: "string", default: "40" },
      minutes: { type: "string", default: "30" },
      "dangerously-skip-permissions": { type: "boolean" },
      yolo: { type: "boolean" },
      version: { type: "boolean", default: false },
      resume: { type: "boolean", short: "r", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (o.help) return void console.log(HELP);
  if (o.version) return void console.log(version);
  const problem = (positionals.join(" ") || (process.stdin.isTTY ? "" : await readAll(process.stdin))).trim();
  if (!problem && !(process.stdin.isTTY && process.stdout.isTTY)) {
    console.log(HELP);
    return 1;
  }

  const cwd = path.resolve(o.cd);
  if (!fs.existsSync(cwd)) throw new Error(`no such directory: ${cwd}`);
  const room = o.resume ? Room.latest(cwd) : null;
  if (o.resume && !room) throw new Error("no conversations to resume in this directory");

  const teamFor = (room) => {
    const team = o.agents?.split(",") ?? room?.info.agents ?? Object.keys(AGENTS);
    const names = [...new Set(team.map((s) => s.trim()).filter(Boolean))];
    for (const n of names) known(n);
    if (!names.length) throw new Error("--agents wants at least one name");
    return names;
  };
  teamFor(room);

  const settings = loadSettings();
  const models = { ...settings.models, ...perAgent(o.model, "--model") };
  const efforts = { ...settings.efforts, ...perAgent(o.effort, "--effort") };
  const compactAt = Number(o["compact-at"] ?? settings.compactAt);
  if (!(compactAt >= 10 && compactAt <= 95)) throw new Error("--compact-at wants a number from 10 to 95");
  const choices = { models, efforts, compactAt, skipPermissions: o.yolo ?? o["dangerously-skip-permissions"] ?? settings.skipPermissions, browser: settings.browser, lead: settings.lead, name: settings.name, off: o.agents ? [] : settings.off };
  // After an update the same options are passed again, but what was changed in
  // the menu since then counts. If that got lost, --yolo alone is not enough.
  if (process.env.GROUPCHAT_CHILD) Object.assign(choices, takeOverChoices() ?? { skipPermissions: choices.skipPermissions && settings.skipPermissions });
  const start = (problem, room) => run({
    problem, room, names: teamFor(room), cwd, choices, verbose: o.verbose,
    maxTurns: positive(o["max-turns"], "--max-turns"),
    minutes: positive(o.minutes, "--minutes"),
  });
  let result = await start(problem, room);
  while (result.fresh || result.open) result = await start("", result.open ?? null);
  if (!result.update) return result;
  const note = await install();
  handOverChoices(choices);
  // The new screen would cover it, so it is shown there.
  if (result.room) result.room.handOver({ ...result.room.takeOver(), note });
  else console.log(note);
  // Same options again, minus the problem, which is part of the conversation.
  const words = new Set(tokens.filter((t) => t.kind !== "option").map((t) => t.index));
  const args = argv.filter((a, i) => !words.has(i) && a !== "--resume" && a !== "-r");
  return restart(args, Boolean(result.room));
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

async function showLog() {
  const room = Room.latest(process.cwd());
  if (!room) throw new Error("no conversations in this directory");
  await detectBackground();
  console.log(message({ from: USER, text: room.info.problem, shown: room.info.shown, handles: room.info.handles, off: room.info.off }));
  for (const m of room.messages().filter((m) => !m.to)) console.log(message(m));
}

// --- commands the agents run ---

function seat() {
  const me = process.env.GROUPCHAT_AGENT;
  if (!me) throw new Error("GROUPCHAT_AGENT is not set");
  return { room: new Room(process.env.GROUPCHAT_ROOM), me };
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

function runJob({ room, me }, args) {
  const command = args.join(" ").trim();
  if (!command) throw new Error("run what?");
  if (process.platform === "win32") throw new Error("background jobs do not work on Windows yet");
  console.log(`started. You will be woken when it ends, so end your turn if there is nothing else to do. Output: ${startJob(room, me, command)}`);
}

function ended({ room }, [id, code]) {
  return endJob(room, id, code);
}

async function wait({ room, me }, args) {
  const seconds = args[0] === "--timeout" ? positive(args[1], "--timeout") : 60;
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if (room.unread(me).length) return read({ room, me });
    await new Promise((r) => setTimeout(r, 250));
  }
  console.log("nothing new yet. Keep working, wait again, or end your turn: you will be woken when someone posts.");
}
