import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { AGENTS } from "./agents.js";
import { createComposer } from "./composer.js";
import { createMenu, describeAgents } from "./menu.js";
import { kickoff, wake, NUDGE } from "./prompt.js";
import { HUMAN, Room } from "./room.js";
import { loadCatalogs, resolve, saveChoice, saveShared } from "./settings.js";
import * as style from "./style.js";
import { codexContext, createMeters, summary } from "./usage.js";

const { dim, red } = style;

const BIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin");
const POLL_MS = 250;
const MAX_NUDGES = 2;
const MAX_FAILURES = 2;

export async function run({ problem, names, absent = [], cwd, quiet, choices, maxTurns, minutes }) {
  await style.detectBackground();
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const seats = names.map((name) => ({
    name, session: null, child: null, turns: 0, failures: 0, out: false, connected: false, next: null,
  }));
  const catalogs = {};
  const meters = createMeters(names);
  let room = null;
  let composer = null;
  const out = (text) => (composer ? composer.print(text) : console.log(text));
  let printed = 0;
  let stopReason = null;
  let firstMessage = null; // resolves the opening question, if there is one

  const flush = () => {
    const all = room.messages();
    const fresh = all.slice(printed);
    printed = all.length;
    for (const m of fresh) out(style.message(m));
  };

  const activity = (seat, text) => {
    if (quiet || /\btogether (say|read|wait|done)\b/.test(text)) return;
    out(style.activity(seat.name, text));
  };

  const leave = (seat, why) => {
    seat.out = true;
    room.post("room", `${seat.name} has left: ${why}`, { kind: "system" });
  };

  const startTurn = (seat, prompt) => {
    const agent = AGENTS[seat.name];
    const { model, effort, window: listed } = resolve(seat.name, choices, catalogs);
    const meter = meters.of(seat.name);
    const compact = { percent: choices.compactAt, window: listed ?? meter.windows[model] };
    const { args, stdin, env = {} } = agent.command({ prompt, session: seat.session, yolo: choices.yolo, model, effort, compact });
    const log = fs.createWriteStream(path.join(room.dir, `${seat.name}.log`), { flags: "a" });
    const child = spawn(agent.bin, args, {
      cwd,
      detached: true, // own process group, so stop() also reaches its shells
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...env,
        PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH}`,
        TOGETHER_ROOM: room.dir,
        TOGETHER_AGENT: seat.name,
      },
    });
    seat.child = child;
    seat.turns++;
    let error = null;

    child.stdin.on("error", () => {}); // the CLI may exit before reading it all
    child.stdin.end(stdin);
    child.stderr.on("data", (d) => log.write(d));
    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      log.write(line + "\n");
      let event;
      try { event = JSON.parse(line); } catch { return; }
      const got = agent.parse(event);
      if (got.session) seat.session = got.session;
      if (got.activity) activity(seat, got.activity);
      if (got.error) error = String(got.error);
      if (got.context) meter.context = { window: compact.window, ...got.context };
    });

    let settled = false;
    const finish = (code, spawnError) => {
      if (settled) return;
      settled = true;
      log.end();
      seat.child = null;
      if (stopReason) return;
      if (seat.name === "codex" && seat.session) meter.context = codexContext(seat.session) ?? meter.context;
      if (interactive) checkQuota(seat.name);
      if (code === 0 && !error) {
        seat.failures = 0;
        seat.connected = true;
        return;
      }
      const why = spawnError ?? error ?? `exit code ${code}`;
      seat.failures++;
      if (seat.failures >= MAX_FAILURES) leave(seat, why);
      else {
        out(`${style.icon(seat.name)} ${dim(`trying again: ${style.clean(why)}`)}`);
        seat.next = seat.session ? "Your last turn was cut off by an error. Pick up where you left off." : prompt;
      }
    };
    child.on("error", (e) => finish(null, e.message));
    child.on("close", (code) => finish(code));
  };

  const killAll = (signal) => {
    for (const { child } of seats) {
      if (!child) continue;
      try { process.kill(-child.pid, signal); } catch { /* already gone */ }
    }
  };
  const stop = (reason) => { stopReason ??= reason; };

  const onSignal = () => {
    if (stopReason) { killAll("SIGKILL"); process.exit(130); }
    stop("interrupted");
    firstMessage?.(null);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  // A message from the human starts a fresh allowance of time, turns and nudges.
  let startedAt = Date.now();
  let lastActive = startedAt;
  let deadline = 0;
  let nudges = 0;
  const renew = () => {
    startedAt = lastActive = Date.now();
    deadline = startedAt + minutes * 60_000;
    nudges = 0;
    for (const seat of seats) {
      // Do not keep retrying an agent that has never managed a turn.
      if (seat.out && !seat.connected) continue;
      Object.assign(seat, { turns: 0, failures: 0, out: false });
    }
  };

  const checkQuota = (name, options) =>
    meters.refresh(name, resolve(name, choices, catalogs).model, options).then(() => composer?.refresh());
  // Choices apply from an agent's next turn and are remembered for next time.
  const onChange = (field, value, name) => {
    if (!name) return saveShared(field, value);
    saveChoice(field, name, value);
    if (field === "models") checkQuota(name, { force: true }); // context sizes differ
  };
  const menu = createMenu({ names, choices, catalogs, meters, onChange });
  const describe = () => describeAgents(names, choices, catalogs, meters, summary);
  const footer = (width) => style.footer({
    names, agents: describe(), yolo: choices.yolo, messages: printed, seconds: (lastActive - startedAt) / 1000,
    folder: path.basename(cwd), selected: menu.selected, picking: menu.picking, hint: menu.hint,
  }, width);
  const greet = () => {
    out(style.legend(names, interactive ? {} : describe()));
    if (choices.yolo) out(red("yolo: no sandbox and no permission checks"));
    for (const name of absent) out(dim(`without ${name}: "${AGENTS[name].bin}" is not installed`));
  };

  // Claude's context size comes with its quota, and depends on the model.
  const ready = loadCatalogs(names, catalogs, () => composer?.refresh())
    .then(() => Promise.all(names.map((n) => checkQuota(n))));
  if (interactive) {
    const asked = new Promise((resolve) => { firstMessage = resolve; });
    composer = createComposer({
      footer,
      menu,
      placeholder: () => (room ? "message everyone" : "what should they work on?"),
      onSubmit: (text) => {
        if (!room) return firstMessage(text);
        renew();
        room.post(HUMAN, text);
      },
      onQuit: (reason) => {
        if (stopReason) { killAll("SIGKILL"); process.exit(130); }
        stop(reason);
        firstMessage(null);
      },
    });
    greet();
    problem ||= await asked;
    if (stopReason) {
      composer.close();
      return 0;
    }
  } else {
    await ready;
    greet();
  }

  room = Room.create(cwd, { problem, agents: names });
  if (interactive) out(style.message({ from: HUMAN, kind: "say", text: problem }));
  const others = (seat) => names.filter((n) => n !== seat.name);
  const opening = (seat) => kickoff({ me: seat.name, others: others(seat), problem });
  await ready; // the default models and context sizes come from here
  renew();
  if (!stopReason) for (const seat of seats) startTurn(seat, opening(seat));

  let shown = 0;
  while (!stopReason) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    flush();
    if (stopReason) break;
    if (composer) {
      if (seats.some((s) => s.child)) lastActive = Date.now();
      const now = Math.floor((lastActive - startedAt) / 1000);
      if (now !== shown) composer.refresh();
      shown = now;
    }
    if (Date.now() > deadline && seats.some((s) => s.child)) { stop(`time limit of ${minutes} minutes reached`); break; }

    for (const seat of seats) {
      if (seat.child || seat.out) continue;
      // A signed-off agent is only woken by conversation, not by other sign-offs.
      const unread = room.unread(seat.name);
      const wanted = seat.next || (room.isDone(seat.name) ? unread.some((m) => m.kind === "say") : unread.length > 0);
      if (!wanted) continue;
      if (seat.turns >= maxTurns) {
        if (room.isDone(seat.name)) seat.out = true;
        else leave(seat, `used all ${maxTurns} turns`);
        continue;
      }
      let prompt = seat.next;
      if (!prompt) {
        const news = wake(room.take(seat.name));
        prompt = seat.session ? news : `${opening(seat)}\n\n${news}`;
      }
      seat.next = null;
      startTurn(seat, prompt);
    }

    if (seats.some((s) => s.child)) continue;
    const active = seats.filter((s) => !s.out);
    if (active.some((s) => s.next || room.unread(s.name).some((m) => m.kind === "say"))) continue;
    const open = active.filter((s) => !room.isDone(s.name));
    if (!open.length) {
      if (interactive) continue; // the human may follow up
      break;
    }
    if (nudges >= MAX_NUDGES && interactive) continue;
    if (nudges++ >= MAX_NUDGES) { stop("everyone went quiet without signing off"); break; }
    for (const seat of open) seat.next = NUDGE;
  }

  if (stopReason) {
    killAll("SIGTERM");
    for (let i = 0; i < 20 && seats.some((s) => s.child); i++) await new Promise((r) => setTimeout(r, 100));
    killAll("SIGKILL");
  }
  flush();
  composer?.close();
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);

  const signedOff = seats.filter((s) => room.isDone(s.name)).map((s) => s.name);
  const quit = stopReason === "quit";
  console.log();
  if (stopReason && !quit) console.log(red(`stopped: ${stopReason}`));
  console.log(dim(`signed off: ${signedOff.join(", ") || "nobody"} · transcript: ${room.dir}`));
  return (!stopReason || quit) && signedOff.length === seats.length ? 0 : 1;
}
