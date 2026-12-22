import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { describe as describeAction, isChat } from "./activity.js";
import { AGENTS } from "./agents.js";
import { check, connect } from "./connect.js";
import { createSetup } from "./setup.js";
import { createComposer } from "./composer.js";
import { createMenu, describeAgents } from "./menu.js";
import { kickoff, UNHEARD, wake } from "./prompt.js";
import { USER, Room, title } from "./room.js";
import { loadCatalogs, resolve, saveChoice, saveShared, userName } from "./settings.js";
import * as style from "./style.js";
import { updateAvailable, version } from "./update.js";
import { codexContext, createMeters, highest, summary } from "./usage.js";

const { dim, red } = style;

const BIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin");
const POLL_MS = 250;
const MAX_FAILURES = 2;

// With `room` this picks up an earlier conversation. Returns an exit code, or
// { update, room } or { fresh } when the user asked to update or for a new chat.
export async function run({ problem, room = null, names, cwd, verbose, choices, maxTurns, minutes }) {
  await style.detectBackground();
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const seats = names.map((name) => ({
    name, session: room?.session(name) ?? null, child: null, turns: 0, failures: 0, out: false, connected: false, next: null,
  }));
  const status = {}; // "on" for those taking part; see connect.js
  const present = (seat) => !seat.out && status[seat.name] === "on";
  // Those at work, but not any that are only waiting for someone else.
  const busy = () => seats.filter((s) => s.child && !s.waiting && status[s.name] === "on");
  let failed = false;
  // The lead hears the user first; the rest once it has replied, so that they
  // do not all answer at once. It is whoever is named, or the lead so far, or
  // the one with the most quota left.
  let lead = null;
  const chooseLead = (text) => {
    const here = seats.filter(present);
    const named = here.map((s) => [text.search(new RegExp(`\\b${s.name}\\b`, "i")), s]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0]);
    const used = (s) => highest(meters.of(s.name)) ?? 1;
    lead = named[0]?.[1] ?? (here.includes(lead) ? lead : here.sort((a, b) => used(a) - used(b))[0]);
  };
  const hasMail = (seat) => room.unread(seat.name).some((m) => m.kind === "say");
  // Something for this one in particular: from the user, or with its name in it.
  // The rest can wait until nobody is busy, which saves a lot of empty turns.
  const isWanted = (seat) => room.unread(seat.name).some((m) => m.kind === "say"
    && (m.from === USER || new RegExp(`\\b${seat.name}\\b`, "i").test(m.text)));
  const leadIsOnIt = () => !answered() && lead && present(lead) && Boolean(lead.child || lead.next || hasMail(lead));
  const catalogs = {};
  const meters = createMeters(names);
  const resumed = Boolean(room);
  let updating = false;
  let checked = false; // whether it is known who is connected
  let setUp = null; // resolves the first screen, if nobody was
  let paused = false; // after /stop, until the user speaks
  let notice = "";
  let composer = null;
  let timer = null;
  let frame = 0;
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

  // What agents are doing shows beside the dots, and not in the chat.
  const noteActions = (seat, actions) => {
    const real = actions.filter((a) => !isChat(a));
    if (!real.length) return;
    seat.doing = { text: describeAction(real.at(-1), cwd), at: Date.now() };
    if (verbose) for (const a of real) out(style.activity(seat.name, describeAction(a, cwd)));
  };

  const tell = (text) => room?.post("room", text, { kind: "system" });
  const leave = (seat, why) => {
    seat.out = failed = true;
    tell(`${title(seat.name)} left: ${why}`);
  };

  const startTurn = (seat, prompt) => {
    const agent = AGENTS[seat.name];
    const { model, effort, window: listed } = resolve(seat.name, choices, catalogs);
    const meter = meters.of(seat.name);
    const compact = { percent: choices.compactAt, window: listed ?? meter.windows[model] };
    const { args, stdin, env = {} } = agent.command({ prompt, session: seat.session, skipPermissions: choices.skipPermissions, model, effort, compact });
    const log = fs.createWriteStream(path.join(room.dir, `${seat.name}.log`), { flags: "a" });
    const child = spawn(agent.bin, args, {
      cwd,
      detached: true, // own process group, so stop() also reaches its shells
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...env,
        PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH}`,
        GROUPCHAT_ROOM: room.dir,
        GROUPCHAT_AGENT: seat.name,
      },
    });
    seat.child = child;
    seat.waiting = seat.halted = false;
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
      if (got.session && got.session !== seat.session) {
        seat.session = got.session;
        fs.writeFileSync(room.sessionFile(seat.name), seat.session);
      }
      const actions = got.actions ?? [];
      seat.waiting = actions.some((a) => /\bgroupchat wait\b/.test(a.what));
      noteActions(seat, actions);
      if (got.error) error = String(got.error);
      if (got.context) meter.context = { window: compact.window, ...got.context };
    });

    let settled = false;
    const finish = async (code, spawnError) => {
      if (settled) return;
      settled = true;
      log.end();
      seat.doing = null;
      flush();
      if (stopReason || seat.halted || status[seat.name] !== "on") { seat.child = null; return; }
      if (seat.name === "codex" && seat.session) meter.context = codexContext(seat.session) ?? meter.context;
      if (interactive) checkQuota(seat.name);
      if (code === 0 && !error) {
        seat.child = null;
        seat.failures = 0;
        seat.connected = true;
        return;
      }
      const why = spawnError ?? error ?? `exit code ${code}`;
      seat.failures++;
      if (seat.failures >= MAX_FAILURES) {
        const now = await check(seat.name);
        // One that has never managed a turn waits to be connected again.
        status[seat.name] = now === "on" && !seat.connected ? "disconnected" : now;
        leave(seat, now === "on" ? why : now);
      } else {
        out(`${style.icon(seat.name)} ${dim(`trying again: ${style.clean(why)}`)}`);
        seat.next = seat.session ? "Your last turn was cut off by an error. Pick up where you left off." : prompt;
      }
      seat.child = null;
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
  // Cut everyone's turn short but stay open. They keep what they had done.
  const halt = (why) => {
    if (!seats.some((s) => s.child || s.next)) return;
    paused = true;
    for (const seat of seats) { seat.next = null; seat.halted = Boolean(seat.child); }
    const cut = seats.filter((s) => s.child).map((s) => [s, s.child]);
    killAll("SIGTERM");
    setTimeout(() => {
      for (const [seat, child] of cut) {
        if (seat.child === child) try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
      }
    }, 2000).unref();
    tell(why);
  };

  let signingIn = false;
  const onSignal = () => {
    if (signingIn) return; // ctrl-c is for the sign-in
    if (stopReason) { killAll("SIGKILL"); process.exit(130); }
    stop("interrupted");
    firstMessage?.(null);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  // A message from the human starts a fresh allowance of time and turns.
  let deadline = 0;
  let reminded = false;
  const renew = () => {
    deadline = Date.now() + minutes * 60_000;
    reminded = false;
    for (const seat of seats) {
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
  const load = async (name) => {
    await loadCatalogs([name], catalogs, () => composer?.refresh());
    await checkQuota(name); // Claude's context size comes with it, and depends on the model
  };
  const setOff = (name, off) => {
    choices.off = choices.off.filter((n) => n !== name).concat(off ? [name] : []);
    saveShared("off", choices.off);
  };
  const onDisconnect = (name) => {
    const seat = seats.find((s) => s.name === name);
    status[name] = "disconnected";
    setOff(name, true);
    composer.repaint();
    seat.next = null;
    if (seat.child) try { process.kill(-seat.child.pid, "SIGTERM"); } catch { /* already gone */ }
    tell(`${title(name)} left`);
  };
  const onConnect = async (name) => {
    if (signingIn) return;
    signingIn = true;
    const now = await connect(name, composer.lend);
    signingIn = false;
    status[name] = now;
    composer.repaint(); // the header too
    if (now !== "on") return;
    setOff(name, false);
    await load(name);
    if (!room || stopReason) return;
    tell(`${title(name)} joined`);
    renew();
    start(seats.find((s) => s.name === name));
  };
  const menu = createMenu({ names, choices, catalogs, meters, status, onChange, onConnect, onDisconnect });
  const setup = createSetup({ names, status, onConnect, onDone: () => { composer.repaint(); setUp?.(); } });
  const describe = () => describeAgents(names, choices, catalogs, meters, summary, status);
  const footer = (width) => style.footer({
    names, status, agents: describe(), skipPermissions: choices.skipPermissions,
    folder: path.basename(cwd), notice, selected: menu.selected, picking: menu.picking, hint: menu.hint,
  }, width);
  const greet = () => {
    if (interactive) return out(() => style.header({ names, status, user: userName(choices), cwd, version, resumed, setup: setup.open }));
    out(style.legend(names.filter((n) => status[n] === "on"), describe()));
    if (choices.skipPermissions) out(red("dangerously-skip-permissions is on"));
    for (const n of names) if (status[n] !== "on") out(dim(`without ${title(n)}: ${status[n]}`));
  };

  const checks = names.map(async (name) => {
    status[name] = choices.off.includes(name) ? "disconnected" : await check(name);
    composer?.refresh();
  });
  const ready = Promise.all(names.map(async (name, i) => {
    await checks[i];
    if (status[name] === "on") await load(name);
  }));
  if (interactive) {
    const asked = new Promise((resolve) => { firstMessage = resolve; });
    composer = createComposer({
      footer,
      menu,
      setup,
      hidden: () => !checked && !names.some((n) => status[n] === "on"),
      working: (width) => style.working(busy(), frame, width),
      placeholder: () => (room ? "message everyone" : "what should they work on?"),
      onSubmit: (text) => {
        if (!room) return firstMessage(text);
        paused = false;
        renew();
        chooseLead(text);
        room.post(USER, text, { name: userName(choices) });
      },
      onCommand: (name) => {
        if (name === "/stop") return room && halt("everyone stopped");
        if (name === "/new") return room && stop("new");
        if (name !== "/update") return out(dim(`no ${name} command`));
        updating = true;
        if (!room) { stop("update"); firstMessage(null); }
        else if (seats.some((s) => s.child)) out(dim("updating once everyone has finished"));
      },
      onQuit: (reason) => {
        if (stopReason) { killAll("SIGKILL"); process.exit(130); }
        stop(reason);
        firstMessage(null);
      },
    });
    await Promise.all(checks); // the header says who is here
    checked = true;
    if (!names.some((n) => status[n] === "on")) setup.show();
    greet();
    // The header's dots hop until the first message; then it is whoever is working.
    let before = "";
    timer = setInterval(() => {
      frame = (frame + 1) % style.TYPING_FRAMES;
      if (!room) return composer.touchUp(style.typingAt, style.typing({ names, status, frame }));
      const now = busy().map((s) => s.name).join();
      if (now !== before) composer.refresh();
      else composer.tick();
      before = now;
    }, 130);
    updateAvailable().then((yes) => { if (yes) { notice = "/update available"; composer.refresh(); } });
    if (setup.open) await Promise.race([new Promise((resolve) => { setUp = resolve; }), asked]);
    if (!room && !stopReason) problem ||= await asked;
    if (stopReason && !room) {
      clearInterval(timer);
      composer.close({ keep: !updating });
      return updating ? { update: true } : 0;
    }
  } else {
    await ready;
    if (!names.some((n) => status[n] === "on")) throw new Error("no agents connected");
    greet();
  }

  const topic = room?.info.problem ?? problem;
  room ??= Room.create(cwd, { problem, agents: names });
  composer?.touchUp(style.typingAt, style.typing({ names, status }));
  if (interactive) out(style.message({ from: USER, kind: "say", text: topic }));
  if (resumed) {
    flush();
    if (problem) room.post(USER, problem, { name: userName(choices) });
  }
  const others = (seat) => names.filter((n) => n !== seat.name && status[n] === "on");
  const opening = (seat) => kickoff({ me: seat.name, others: others(seat), problem: topic, name: userName(choices) });
  await ready; // the default models and context sizes come from here
  renew();
  // An agent's first turn, wherever the conversation has got to.
  function start(seat) {
    if (stopReason || paused || seat.child || seat.session || !present(seat)) return;
    startTurn(seat, [opening(seat), wake(room.take(seat.name))].filter(Boolean).join("\n\n"));
  }
  chooseLead(problem || topic);
  if (lead) start(lead);
  if (!stopReason && !seats.some(present)) out(dim("nobody is connected (↓)"));

  // Has any agent spoken since the user last did?
  function answered() {
    const all = room.messages().filter((m) => m.kind === "say");
    return all.length > 0 && all.at(-1).from !== USER;
  }

  while (!stopReason) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    flush();
    if (stopReason) break;
    if (Date.now() > deadline && seats.some((s) => s.child)) {
      if (interactive) { halt(`paused after ${minutes} minutes; say anything to carry on`); continue; }
      stop(`time limit of ${minutes} minutes reached`);
      break;
    }
    if (paused) {
      if (updating && !seats.some((s) => s.child)) stop("update");
      continue;
    }

    const quiet = !seats.some((s) => s.child && !s.waiting);
    for (const seat of seats) {
      if (seat.child || !present(seat) || (seat !== lead && leadIsOnIt())) continue;
      const wanted = seat.next || isWanted(seat) || (quiet && hasMail(seat));
      if (!wanted) continue;
      if (seat.turns >= maxTurns) {
        leave(seat, `used all ${maxTurns} turns`);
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

    // Everyone is idle once nobody is running and nobody has mail.
    if (seats.some((s) => s.child)) continue;
    const active = seats.filter(present);
    if (active.some((s) => s.next || hasMail(s))) continue;
    if (updating) { stop("update"); break; }
    // The lead had nothing to say, so ask the ones who have not heard yet.
    const unasked = answered() ? [] : active.filter((s) => !s.session && !s.turns);
    if (unasked.length) { unasked.forEach(start); continue; }
    if (!answered() && !reminded && active.length) {
      reminded = true;
      for (const seat of active) seat.next = UNHEARD;
      continue;
    }
    if (!interactive) break; // otherwise the human may follow up
  }

  if (stopReason) {
    killAll("SIGTERM");
    for (let i = 0; i < 20 && seats.some((s) => s.child); i++) await new Promise((r) => setTimeout(r, 100));
    killAll("SIGKILL");
  }
  flush();
  clearInterval(timer);
  composer?.close({ keep: stopReason !== "update" && stopReason !== "new" });
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);

  if (stopReason === "update") return { update: true, room };
  if (stopReason === "new") return { fresh: true };
  const quit = stopReason === "quit";
  console.log();
  if (stopReason && !quit) console.log(red(`stopped: ${stopReason}`));
  else if (!quit && !answered()) console.log(red("nobody answered"));
  console.log(dim(`transcript: ${room.dir}`));
  return quit || (!stopReason && answered() && !failed) ? 0 : 1;
}
