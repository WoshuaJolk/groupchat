import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe as describeAction, isChat } from "./activity.js";
import { AGENTS } from "./agents.js";
import { account, check, connect } from "./connect.js";
import { copy } from "./input.js";
import { browserFor, chromeAllowed, letGoOfChrome } from "./browser.js";
import { createSetup } from "./setup.js";
import { createComposer } from "./composer.js";
import { jobs, killJobs } from "./jobs.js";
import { createMenu, describeAgents } from "./menu.js";
import { kickoff, UNHEARD, YOUR_BROWSER, wake } from "./prompt.js";
import { callsOn, mention, USER, Room, title } from "./room.js";
import { loadCatalogs, loadSettings, resolve, saveChoice, saveShared, userName } from "./settings.js";
import * as style from "./style.js";
import { adopt, begin } from "./turn.js";
import { canStay, updateAvailable, version } from "./update.js";
import { codexContext, createMeters, highest, summary } from "./usage.js";

const { dim, red } = style;

const BIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin");
const POLL_MS = 250;
const MAX_FAILURES = 2;
const LEAD_GRACE_MS = 8000;
const MAX_MESSAGES = 200; // between agents, without a word from the user

// With `room` this picks up an earlier conversation. Returns an exit code, or
// { update, room }, { fresh } or { open: room } when the user asked to update,
// for a new chat or for an older one.
export async function run({ problem, room = null, names, cwd, verbose, choices, maxTurns, minutes }) {
  await style.detectBackground();
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const seats = names.map((name) => ({
    name, session: room?.session(name) ?? null, child: null, turns: 0, failures: 0, out: false, connected: false, next: null,
  }));
  const accounts = {}; // the email each is signed in with
  const status = {}; // "on" for those taking part; see connect.js
  const present = (seat) => !seat.out && status[seat.name] === "on";
  // Not in the middle of a turn. It may still be there for a background job.
  const isFree = (s) => !s.child || Boolean(s.resting && s.jobs && s.child.send);
  // Those at work, but not any that are only waiting for someone else.
  const busy = () => seats.filter((s) => !isFree(s) && !s.waiting && status[s.name] === "on");
  // Everyone to show above the composer, and why.
  let looked = 0;
  const active = () => {
    if (room && Date.now() - looked > 1000) {
      looked = Date.now();
      const all = jobs(room);
      for (const s of seats) s.separate = Math.min(...all.filter((j) => j.who === s.name).map((j) => j.at));
    }
    const now = busy();
    return seats.flatMap((s) => {
      const since = Math.min(s.separate ?? Infinity, s.child && isFree(s) ? s.jobsSince : Infinity);
      const state = now.includes(s) ? (s.busy ? "working" : "typing") : since < Infinity ? "job" : null;
      return state ? [{ name: s.name, doing: s.doing, state, since }] : [];
    });
  };
  let failed = false;
  // The lead hears the user first; the rest once it has replied, so that they
  // do not all answer at once. It is whoever is @named, or the lead so far, or
  // the one with the most quota left.
  let lead = null;
  let asked = { at: 0, someone: false }; // the user's last message
  const chooseLead = (text) => {
    const here = seats.filter(present);
    const named = here.map((s) => [text.search(mention(s.name)), s]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0]);
    asked = { at: Date.now(), someone: named.length > 0 };
    lead = named[0]?.[1] ?? (here.includes(lead) ? lead : freshest(here));
  };
  const freshest = (some) => {
    const used = (s) => highest(meters.of(s.name)) ?? 1;
    return some.sort((a, b) => used(a) - used(b))[0];
  };
  // A lead still on something from before may be a while, so unless the user
  // asked for that one, someone who is free takes over.
  const relieveLead = () => {
    const stuck = lead && !isFree(lead) && !lead.waiting && lead.since < asked.at;
    if (!stuck || asked.someone || answered() || Date.now() - asked.at < LEAD_GRACE_MS) return;
    lead = freshest(seats.filter((s) => present(s) && isFree(s))) ?? lead;
  };
  const hasMail = (seat) => room.unread(seat.name).some((m) => m.kind === "say" || m.kind === "job");
  // Something for this one in particular: from the user, or with its @name in it.
  // The rest can wait until nobody is busy, which saves a lot of empty turns.
  const isWanted = (seat) => room.unread(seat.name).some((m) => m.kind === "job"
    || (m.kind === "say" && (m.from === USER || callsOn(seat.name, m.text))));
  // Everyone the user calls on by name can start at once.
  const isCalled = (seat) => room.unread(seat.name).some((m) => m.from === USER && callsOn(seat.name, m.text));
  const leadIsOnIt = () => !answered() && lead && present(lead) && Boolean(!isFree(lead) || lead.next || hasMail(lead));
  const catalogs = {};
  const meters = createMeters(names);
  const resumed = Boolean(room);
  let updating = false;
  let older = null; // the chat to open instead
  let checked = false; // whether it is known who is connected
  let setUp = null; // resolves the first screen, if nobody was
  let paused = false; // after /stop, until the user speaks
  let notice = "";
  let composer = null;
  let following = null;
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
    for (const m of fresh) if (!m.to) out(style.message(m));
  };

  // What agents are doing shows beside the dots, and not in the chat.
  const noteActions = (seat, actions) => {
    const real = actions.filter((a) => !isChat(a));
    if (!real.length) return;
    seat.busy = true;
    seat.doing = { text: describeAction(real.at(-1), cwd), at: Date.now() };
    if (choices.browser === "yours" && real.some((a) => a.kind === "browser") && !chromeAllowed()) composer?.flash("click Allow in Chrome", 15_000);
    if (verbose) for (const a of real) out(style.activity(seat.name, describeAction(a, cwd)));
  };

  const tell = (text) => room?.post("room", text, { kind: "system" });
  const leave = (seat, why) => {
    seat.out = failed = true;
    if (seat === lead) lead = freshest(seats.filter(present)) ?? null;
    tell(`${title(seat.name)} left: ${why}`);
  };

  // With `running` this picks up a turn that an earlier version started.
  const startTurn = (seat, prompt, running) => {
    const agent = AGENTS[seat.name];
    seat.halted = false;
    seat.waiting = Boolean(running?.waiting);
    seat.busy = Boolean(running?.busy); // has used a tool, and is not just replying
    seat.resting = Boolean(running?.resting);
    seat.since = running ? 0 : Date.now();
    seat.error = running?.error ?? null;
    seat.turns++;
    if (seat.child) return seat.child.send(agent.message(prompt));
    if (!running && choices.browser === "yours" && !seat.toldBrowser) {
      seat.toldBrowser = true;
      prompt = `${YOUR_BROWSER}\n\n${prompt}`;
    }
    seat.jobs = running?.jobs ?? 0;
    seat.jobsSince = running?.jobsSince ?? Date.now();
    const { model, effort, window: listed } = resolve(seat.name, choices, catalogs);
    const meter = meters.of(seat.name);
    const compact = { percent: choices.compactAt, window: listed ?? meter.windows[model] };

    const onLine = (line) => {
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
      if (got.error) seat.error = String(got.error);
      if (got.jobs !== undefined) {
        if (!seat.jobs) seat.jobsSince = Date.now();
        seat.jobs = got.jobs;
      }
      if (got.resting !== undefined && got.resting !== seat.resting) {
        seat.resting = got.resting;
        if (seat.resting) { seat.doing = null; seat.connected = true; if (interactive) checkQuota(seat.name); }
        else { seat.turns++; seat.busy = false; } // woken by its job
      }
      // Nothing left to stay open for.
      if (seat.resting && !seat.jobs) seat.child?.close();
      if (got.context) meter.context = { window: compact.window, ...got.context };
    };

    const onEnd = async (code, spawnError) => {
      seat.doing = null;
      flush();
      if (stopReason || seat.halted || status[seat.name] !== "on") { seat.child = null; return; }
      if (seat.name === "codex" && seat.session) meter.context = codexContext(seat.session) ?? meter.context;
      if (interactive) checkQuota(seat.name);
      // The exit code of one that was picked up is not known.
      if ((code === 0 || running || seat.resting) && !seat.error) {
        seat.child = null;
        seat.failures = 0;
        seat.connected = true;
        return;
      }
      const why = spawnError ?? seat.error ?? `exit code ${code}`;
      seat.failures++;
      if (seat.failures >= MAX_FAILURES) {
        const now = await check(seat.name);
        // One that has never managed a turn waits to be connected again.
        status[seat.name] = now === "on" && !seat.connected ? "disconnected" : now;
        leave(seat, now === "on" ? why : now);
      } else {
        out(`${style.icon(seat.name)} ${dim(`trying again: ${style.clean(why)}`)}`);
        seat.next = seat.session ? "Your last turn was cut off by an error. Pick up where you left off." : prompt ?? opening(seat);
      }
      seat.child = null;
    };

    const log = path.join(room.dir, `${seat.name}.log`);
    if (running) { seat.child = adopt({ ...running, log, onLine, onEnd }); return; }
    const { args, stdin, env = {} } = agent.command({ prompt, session: seat.session, skipPermissions: choices.skipPermissions, browser: browserFor(choices.browser, room, seat.name), model, effort, compact });
    seat.child = begin({
      bin: agent.bin, args, stdin, live: agent.live, log, onLine, onEnd, cwd,
      env: {
        ...process.env,
        ...env,
        PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH}`,
        GROUPCHAT_ROOM: room.dir,
        GROUPCHAT_AGENT: seat.name,
      },
    });
  };

  const killAll = (signal) => {
    for (const { child } of seats) child?.kill(signal);
  };
  const stop = (reason) => { stopReason ??= reason; };
  // Cut everyone's turn short but stay open. They keep what they had done.
  const halt = (why) => {
    const hadWork = seats.some((s) => s.child || s.next || (!paused && present(s) && hasMail(s))) || jobs(room).length;
    if (!hadWork) return;
    paused = true;
    killJobs(room);
    for (const seat of seats) { seat.next = null; seat.halted = Boolean(seat.child); }
    const cut = seats.filter((s) => s.child).map((s) => [s, s.child]);
    killAll("SIGTERM");
    setTimeout(() => {
      for (const [seat, child] of cut) {
        if (seat.child === child) child.kill("SIGKILL");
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
  // The window was closed. Agents would not notice by themselves.
  const onHangup = () => { killAll("SIGTERM"); if (room) killJobs(room); process.exit(129); };
  process.on("SIGHUP", onHangup);
  const removeSignalHandlers = () => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    process.off("SIGHUP", onHangup);
  };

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
    if (field === "browser") {
      for (const s of seats) s.toldBrowser = false;
      if (value !== "yours") letGoOfChrome();
    }
    if (!name) return saveShared(field, value);
    saveChoice(field, name, value);
    if (field === "models") checkQuota(name, { force: true }); // context sizes differ
  };
  const load = async (name) => {
    accounts[name] = await account(name);
    await loadCatalogs([name], catalogs, () => composer?.refresh());
    await checkQuota(name, { force: true }); // Claude's context size comes with it, and depends on the model
  };
  const setOff = (name, off) => {
    choices.off = choices.off.filter((n) => n !== name).concat(off ? [name] : []);
    saveShared("off", choices.off);
  };
  const depart = (name) => {
    const seat = seats.find((s) => s.name === name);
    status[name] = "disconnected";
    composer.repaint();
    seat.next = null;
    seat.child?.kill("SIGTERM");
    if (room) killJobs(room, name);
    tell(`${title(name)} left`);
  };
  const onDisconnect = (name) => {
    setOff(name, true);
    depart(name);
  };
  const join = async (name) => {
    delete catalogs[name];
    await load(name);
    if (!room || stopReason || status[name] !== "on") return;
    const seat = seats.find((s) => s.name === name);
    if (!room.useAccount(name, accounts[name])) seat.session = null;
    tell(`${title(name)} joined`);
    renew();
    start(seat);
  };
  // Connecting and disconnecting is for every chat, so follow what others do.
  let offElsewhere = loadSettings().off;
  const followOthers = async () => {
    let off;
    try { off = loadSettings().off; } catch { return; } // it is being written
    const was = offElsewhere;
    offElsewhere = off;
    if (signingIn) return;
    for (const name of names) {
      if (off.includes(name) === was.includes(name) || off.includes(name) === choices.off.includes(name)) continue;
      choices.off = choices.off.filter((n) => n !== name).concat(off.includes(name) ? [name] : []);
      if (off.includes(name)) { if (status[name] === "on") depart(name); continue; }
      status[name] = await check(name);
      composer.repaint();
      if (status[name] === "on") await join(name);
    }
  };
  const onConnect = async (name, options) => {
    if (signingIn) return;
    signingIn = true;
    const now = await connect(name, composer.lend, options);
    signingIn = false;
    status[name] = now;
    composer.repaint(); // the header too
    if (now !== "on") return;
    setOff(name, false);
    await join(name);
  };
  const menu = createMenu({ names, choices, catalogs, meters, status, accounts, onChange, onConnect, onDisconnect });
  const setup = createSetup({ names, status, onConnect, onDone: () => { composer.repaint(); setUp?.(); } });
  const describe = () => describeAgents(names, choices, catalogs, meters, summary, status);
  const footer = (width) => style.footer({
    names, status, agents: describe(), skipPermissions: choices.skipPermissions, browser: choices.browser,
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
    else if (status[name] === "disconnected") accounts[name] = await account(name);
  }));
  if (interactive) {
    const asked = new Promise((resolve) => { firstMessage = resolve; });
    composer = createComposer({
      footer,
      menu,
      setup,
      hidden: () => !checked && !names.some((n) => status[n] === "on"),
      working: (width) => style.working(active(), frame, width),
      placeholder: () => (room ? "message everyone or @ an agent" : "what should they work on?"),
      onSubmit: (text) => {
        if (!room) return firstMessage(text);
        paused = false;
        renew();
        chooseLead(text);
        room.post(USER, text, { name: userName(choices) });
      },
      onCommand: (name) => {
        if (name === "/stop") return room && halt("everyone stopped");
        if (name === "/copy") {
          const last = room?.messages().findLast((m) => m.kind === "say" && m.from !== USER);
          if (last) copy(last.text, process.stdout);
          return composer.flash(last ? "copied" : "nothing to copy yet");
        }
        if (name === "/new") return room && stop("new");
        if (name === "/resume") {
          const rooms = Room.all(cwd).filter((r) => r.dir !== room?.dir);
          if (!rooms.length) return composer.flash("no older chats here");
          return composer.choose(rooms.map((r) => ({ at: r.used, text: r.info.problem })), (i) => {
            older = rooms[i];
            stop("open");
            firstMessage(null);
          });
        }
        if (name !== "/update") return composer.flash(`no ${name} command`);
        updating = true;
        composer.flash("updating…", 600_000);
        if (!room) { stop("update"); firstMessage(null); }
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
      const now = active().map((s) => s.name + s.state).join();
      if (now !== before) composer.refresh();
      else composer.tick();
      before = now;
    }, 130);
    updateAvailable().then((yes) => { if (yes) { notice = "/update available"; composer.refresh(); } });
    if (setup.open) await Promise.race([new Promise((resolve) => { setUp = resolve; }), asked]);
    if (!room && !stopReason) problem ||= await asked;
    if (stopReason && !room) {
      clearInterval(timer);
      composer.close({ keep: !updating && !older, stay: Boolean(older) });
      removeSignalHandlers();
      if (older) return { open: older };
      return updating ? { update: true } : 0;
    }
  } else {
    await ready;
    if (!names.some((n) => status[n] === "on")) throw new Error("no agents connected");
    greet();
  }

  const topic = room?.info.problem ?? problem;
  room ??= Room.create(cwd, { problem, agents: names });
  if (interactive) following = setInterval(followOthers, 1000);
  composer?.touchUp(style.typingAt, style.typing({ names, status }));
  if (interactive) out(style.message({ from: USER, kind: "say", text: topic }));
  if (resumed) {
    room.touch();
    flush();
    if (problem) room.post(USER, problem, { name: userName(choices) });
  }
  // Whoever was working when it was updated has carried on meanwhile.
  const handover = resumed ? room.takeOver() : {};
  paused = Boolean(handover.paused) && !problem;
  if (handover.note) composer?.flash(handover.note, 4000);
  for (const seat of seats) if (handover.running?.[seat.name]) startTurn(seat, null, handover.running[seat.name]);
  const others = (seat) => names.filter((n) => n !== seat.name && status[n] === "on");
  const opening = (seat) => kickoff({ me: seat.name, others: others(seat), live: AGENTS[seat.name].live, problem: topic, name: userName(choices) });
  await ready; // the default models and context sizes come from here
  for (const seat of seats) if (accounts[seat.name] && !room.useAccount(seat.name, accounts[seat.name])) seat.session = null;
  renew();
  for (const seat of seats) if (handover.cut?.includes(seat.name)) seat.next = seat.session ? "You were interrupted by an update. Carry on." : opening(seat);
  // An agent's first turn, wherever the conversation has got to.
  function start(seat) {
    if (stopReason || paused || !isFree(seat) || seat.session || !present(seat)) return;
    startTurn(seat, [opening(seat), wake(room.take(seat.name))].filter(Boolean).join("\n\n"));
  }
  chooseLead(problem || topic);
  if (lead) start(lead);
  for (const seat of seats) if (callsOn(seat.name, problem || topic)) start(seat);
  if (!stopReason && !seats.some(present)) out(dim("nobody is connected (↓)"));

  const sinceUser = () => {
    const all = room.messages();
    return all.length - 1 - all.findLastIndex((m) => m.from === USER);
  };
  // Has any agent spoken since the user last did?
  function answered() {
    const all = room.messages().filter((m) => m.kind === "say");
    return all.length > 0 && all.at(-1).from !== USER;
  }

  while (!stopReason) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    flush();
    if (stopReason) break;
    if (!interactive && Date.now() > deadline && (seats.some((s) => s.child) || jobs(room).length)) {
      stop(`time limit of ${minutes} minutes reached`);
      break;
    }
    if (updating) {
      const running = {};
      for (const seat of seats) {
        if (seat.child) running[seat.name] = { ...seat.child.release(), waiting: seat.waiting, busy: seat.busy, resting: seat.resting, jobs: seat.jobs, jobsSince: seat.jobsSince, error: seat.error };
        seat.child = null;
      }
      room.handOver({ running, cut: seats.filter((s) => s.next).map((s) => s.name), paused });
      stop("update");
      break;
    }
    if (paused) continue;
    // Agents may go on for as long as the work takes, but not round in circles.
    if (interactive && (seats.some((s) => s.turns > maxTurns) || sinceUser() > MAX_MESSAGES)) {
      paused = true;
      for (const seat of seats) if (seat.waiting) { seat.halted = true; seat.child?.kill("SIGTERM"); }
      tell("paused, as this has gone on for a while without you; say anything to carry on");
      continue;
    }

    relieveLead();
    const quiet = !busy().length;
    for (const seat of seats) {
      if (!isFree(seat) || !present(seat) || (seat !== lead && leadIsOnIt() && !isCalled(seat))) continue;
      const wanted = seat.next || isWanted(seat) || (quiet && hasMail(seat));
      if (!wanted) continue;
      if (!interactive && seat.turns >= maxTurns) {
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
    if (!seats.every(isFree)) continue;
    const active = seats.filter(present);
    if (active.some((s) => s.next || hasMail(s))) continue;
    // The lead had nothing to say, so ask the ones who have not heard yet.
    const unasked = answered() ? [] : active.filter((s) => !s.session && !s.turns);
    if (unasked.length) { unasked.forEach(start); continue; }
    if (!answered() && !reminded && active.length) {
      reminded = true;
      for (const seat of active) seat.next = UNHEARD;
      continue;
    }
    if (!interactive && !seats.some((s) => s.child) && !jobs(room).length) break; // otherwise the human may follow up
  }

  if (stopReason) {
    if (stopReason !== "update") killJobs(room);
    killAll("SIGTERM");
    for (let i = 0; i < 20 && seats.some((s) => s.child); i++) await new Promise((r) => setTimeout(r, 100));
    killAll("SIGKILL");
  }
  flush();
  clearInterval(timer);
  clearInterval(following);
  const goesOn = ["update", "new", "open"].includes(stopReason);
  composer?.close({ keep: !goesOn, stay: goesOn && (stopReason !== "update" || canStay) });
  removeSignalHandlers();

  if (stopReason === "update") return { update: true, room };
  if (stopReason === "new") return { fresh: true };
  if (stopReason === "open") return { open: older };
  const quit = stopReason === "quit";
  console.log();
  if (stopReason && !quit) console.log(red(`stopped: ${stopReason}`));
  else if (!quit && !answered()) console.log(red("nobody answered"));
  console.log(dim(`transcript: ${room.dir}`));
  return quit || (!stopReason && answered() && !failed) ? 0 : 1;
}
