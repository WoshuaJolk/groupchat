import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe as describeAction, isChat } from "./activity.js";
import { AGENTS } from "./agents.js";
import { account, check, connect } from "./connect.js";
import { browserFor, chromeAllowed, letGoOfChrome } from "./browser.js";
import { createSetup } from "./setup.js";
import { createComposer } from "./composer.js";
import { jobs, killJobs } from "./jobs.js";
import { createMenu, describeAgents } from "./menu.js";
import { kickoff, UNHEARD, YOUR_BROWSER, wake } from "./prompt.js";
import { address, anyOf, calledIn, callsOn, handlesOf, mention, USER, Room, title } from "./room.js";
import { loadSettings, resolve, saveChoice, saveShared, userName } from "./settings.js";
import * as style from "./style.js";
import { adopt, begin } from "./turn.js";
import { canStay, updateAvailable, version } from "./update.js";
import { codexContext, createMeters, grokContext, highest, loadAgent, summary } from "./usage.js";

const { dim, red } = style;

const BIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bin");
const POLL_MS = 250;
const UNHEARD_MS = 6000; // to read why someone was not reached
const MAX_FAILURES = 2;
const LEAD_GRACE_MS = 8000;
const MAX_MESSAGES = 200; // between agents, without a word from the user

// With `room` this picks up an earlier conversation. Returns an exit code, or
// { update, room }, { fresh } or { open: room } when the user asked to update,
// for a new chat or for an older one.
export async function run({ problem, room = null, names, cwd, verbose, choices, maxTurns, minutes }) {
  const background = style.detectBackground();
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const seats = names.map((name) => ({
    name, session: room?.session(name) ?? null, child: null, turns: 0, failures: 0, out: false, connected: false, next: null,
  }));
  const accounts = {}; // the email each is signed in with
  const status = {}; // "on" for those taking part; see connect.js
  const present = (seat) => !seat.out && status[seat.name] === "on";
  const available = (seat) => seat.ready && present(seat);
  const canLead = (seat) => status[seat.name] === undefined || present(seat);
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
  // The lead hears everything and decides whether to call on the others, who
  // sleep until someone @names them. It is whoever the user @names, or the one
  // chosen in the settings, or the lead so far, or who has the most quota left.
  let lead = null;
  let asked = { at: 0, text: "", someone: false }; // the user's last message
  const chooseLead = (text, at = Date.now()) => {
    const here = seats.filter(canLead);
    const named = here.map((s) => [text.search(mention(s.name)), s]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0]);
    asked = { at, text, someone: named.length > 0 };
    lead = named[0]?.[1] ?? here.find((s) => s.name === choices.lead) ?? (here.includes(lead) ? lead : freshest(here.filter(available)));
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
    lead = freshest(seats.filter((s) => available(s) && isFree(s))) ?? lead;
  };
  const hasMail = (seat) => room.unread(seat.name).some((m) => m.kind === "say" || m.kind === "job");
  // Something for this one in particular: its @name, or the user talking to the
  // lead. What the others post can wait until nobody is busy, which saves the
  // lead a lot of empty turns.
  const isWanted = (seat) => room.unread(seat.name).some((m) => m.kind === "job"
    || (m.kind === "say" && ((seat === lead && m.from === USER) || callsOn(seat.name, m.text))));
  const hasNews = (seat) => isWanted(seat) || (seat === lead && hasMail(seat));
  // Everyone the user calls on by name can start at once.
  const isCalled = (seat) => room.unread(seat.name).some((m) => m.from === USER && callsOn(seat.name, m.text));
  const leadIsOnIt = () => !answered() && lead && canLead(lead) && (!lead.ready || !isFree(lead) || lead.next || hasMail(lead));
  const catalogs = {};
  // The models they run with now, which they can be called on by too.
  const handles = () => Object.fromEntries(names.flatMap((n) => handlesOf(resolve(n, choices, catalogs).model).map((h) => [h, n])).reverse());
  const people = () => {
    const here = names.filter((n) => status[n] === "on");
    const row = (called, n) => ({ label: `@${called}`, note: resolve(n, choices, catalogs).label });
    return [
      ...here.map((n) => row(n, n)), { label: "@all", note: "everyone" },
      ...Object.entries(handles()).filter(([h, n]) => here.includes(n) && /^[a-z]+$/.test(h)).reverse().map(([h, n]) => row(h, n)),
    ];
  };
  const off = () => Object.keys(AGENTS).filter((n) => !names.includes(n) || (status[n] && status[n] !== "on"));
  // How the chat shows a message to the agents: as the user typed it.
  const asTyped = (typed, text) => {
    const missing = off().filter((n) => mention(n).test(address(typed, handles())));
    return { ...(typed !== text && { shown: typed, handles: calledIn(typed, handles()) }), ...(missing.length && { off: missing }) };
  };
  // Why nobody hears one of the calls in a message, if so.
  const unheard = (typed) => {
    const text = address(typed, handles());
    const called = (n) => mention(n).test(text);
    const gone = Object.keys(AGENTS).find((n) => !names.includes(n) && called(n));
    if (gone) return `${title(gone)} isn't in this chat`;
    const off = names.find((n) => status[n] && status[n] !== "on" && called(n));
    if (off) return `${title(off)} isn't connected, use /login`;
    const now = handles();
    for (const n of names) {
      if (status[n] !== "on" || !Array.isArray(catalogs[n])) continue;
      const others = Object.fromEntries(catalogs[n].flatMap((m) => handlesOf(m.id)).filter((h) => !now[h]).map((h) => [h, n]));
      if (Object.keys(others).length && called(anyOf(others))) return `${title(n)} is running ${resolve(n, choices, catalogs).label}, press ↓ to change it`;
    }
    return null;
  };
  let typed = {}; // the opening question
  if (problem) {
    typed = asTyped(problem, address(problem, handles()));
    problem = address(problem, handles());
  }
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
  let haveConnection;
  let openingPending = true;
  const openingCalls = new Set();
  let workQueued = true;
  let wakeLoop;
  const wakeScheduler = () => {
    workQueued = true;
    wakeLoop?.();
  };
  const waitForWork = async () => {
    if (!workQueued) await new Promise((resolveWait) => {
      const finish = () => {
        clearTimeout(poll);
        wakeLoop = null;
        resolveWait();
      };
      const poll = setTimeout(finish, POLL_MS);
      wakeLoop = finish;
    });
    workQueued = false;
  };

  const flush = () => {
    const all = room.messages();
    const fresh = all.slice(printed);
    printed = all.length;
    if (!interactive && fresh.length && !greeted) greet();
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
    if (seat === lead) lead = freshest(seats.filter(available)) ?? null;
    tell(`${title(seat.name)} left: ${why}`);
  };

  // With `running` this picks up a turn that an earlier version started.
  const startTurn = (seat, prompt, running) => {
    if (!deadline) renew();
    const agent = AGENTS[seat.name];
    seat.halted = false;
    seat.waiting = Boolean(running?.waiting);
    seat.busy = Boolean(running?.busy); // has used a tool, and is not just replying
    seat.resting = Boolean(running?.resting);
    seat.since = running ? 0 : Date.now();
    seat.error = running?.error ?? null;
    seat.turns++;
    if (seat.child) return seat.child.send(agent.message(prompt));
    if (!running && choices.browser === "yours" && !agent.noBrowser && !seat.toldBrowser) {
      seat.toldBrowser = true;
      prompt = `${YOUR_BROWSER}\n\n${prompt}`;
    }
    seat.jobs = running?.jobs ?? 0;
    seat.jobsSince = running?.jobsSince ?? Date.now();
    const { model, effort, window: listed } = resolve(seat.name, choices, catalogs);
    const meter = meters.of(seat.name);
    const compact = { percent: choices.compactAt, window: listed ?? meter.windows[model] };

    const said = room.messages().length;
    let refused = false;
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
      if (got.refused) refused = true;
      if (got.jobs !== undefined) {
        if (!seat.jobs) seat.jobsSince = Date.now();
        seat.jobs = got.jobs;
      }
      if (got.resting !== undefined && got.resting !== seat.resting) {
        seat.resting = got.resting;
        if (seat.resting) {
          seat.doing = null;
          seat.connected = true;
          if (interactive) checkQuota(seat.name);
          wakeScheduler();
        }
        else { seat.turns++; seat.busy = false; } // woken by its job
      }
      // Nothing left to stay open for.
      if (seat.resting && !seat.jobs) seat.child?.close();
      if (got.context) meter.context = { window: compact.window, ...got.context };
    };

    const finishTurn = () => {
      seat.child = null;
      wakeScheduler();
    };
    const onEnd = async (code, spawnError) => {
      seat.doing = null;
      flush();
      if (stopReason || seat.halted || status[seat.name] !== "on") return finishTurn();
      if (seat.name === "codex" && seat.session) meter.context = codexContext(seat.session) ?? meter.context;
      if (seat.name === "grok" && seat.session) meter.context = grokContext(seat.session) ?? meter.context ?? { used: null };
      if (interactive) checkQuota(seat.name);
      // Or it would look as if it had nothing to say.
      const spoke = room.messages().slice(said).some((m) => m.from === seat.name);
      if (refused && !spoke && !seat.refused) out(dim(`${title(seat.name)} did not reply: it was refused permission to use a tool`));
      seat.refused = refused && !spoke;
      // The exit code of one that was picked up is not known.
      if ((code === 0 || running || seat.resting) && !seat.error) {
        seat.failures = 0;
        seat.connected = true;
        return finishTurn();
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
      finishTurn();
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
  const stop = (reason) => {
    stopReason ??= reason;
    haveConnection?.(false);
    setUp?.();
    wakeScheduler();
  };
  // Cut everyone's turn short but stay open. They keep what they had done.
  const halt = (why) => {
    const hadWork = (!paused && openingPending && seats.some(canLead))
      || seats.some((s) => s.child || s.next || (!paused && present(s) && hasMail(s))) || jobs(room).length;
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
  const load = (name) => loadAgent(name, { choices, catalogs, meters, onUpdate: () => composer?.refresh() });
  const bindAccount = (seat) => {
    if (room && accounts[seat.name] && !room.useAccount(seat.name, accounts[seat.name])) seat.session = null;
  };
  const prepare = async (seat, lookup) => {
    seat.ready = false;
    const pending = seat.loading = lookup();
    const email = await pending;
    if (seat.loading !== pending || stopReason) return false;
    accounts[seat.name] = email;
    bindAccount(seat);
    seat.ready = true;
    return true;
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
    const seat = seats.find((s) => s.name === name);
    delete catalogs[name];
    if (!await prepare(seat, () => load(name)) || !room || status[name] !== "on") return;
    tell(`${title(name)} joined`);
    renew();
    if (!openingPending && !leadIsOnIt()) start(seat);
    wakeScheduler();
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
    // It cannot carry on with the account it is about to lose.
    const switching = status[name] === "on";
    if (switching) depart(name);
    signingIn = true;
    const seat = seats.find((s) => s.name === name);
    seat.ready = false;
    seat.loading = null;
    let now = await connect(name, composer.lend, options);
    if (switching && now === "disconnected") now = "on"; // given up, so back with the account it had
    signingIn = false;
    status[name] = now;
    composer.repaint(); // the header too
    if (now !== "on") return;
    setOff(name, false);
    await join(name);
  };
  // What /login offers.
  const logins = () => names.filter((n) => status[n]).flatMap((n) => {
    const row = (text, another = false) => ({ name: n, label: title(n), text, another });
    const email = accounts[n];
    if (status[n] === "on") return [row(`use another account${email ? ` (now ${email})` : ""}`, true)];
    if (status[n] === "disconnected") return [row(`connect ${email ?? ""}`), row("use another account", true)];
    return [row(status[n] === "not installed" ? "install and sign in" : "sign in")];
  });
  const onCopy = (text) => composer.copyText(text);
  const menu = createMenu({ names, choices, catalogs, meters, status, accounts, onChange, onConnect, onDisconnect, onCopy });
  const setup = createSetup({ names, status, onConnect, onCopy, onDone: () => { composer.repaint(); setUp?.(); } });
  const describe = () => describeAgents(names, choices, catalogs, meters, summary, status);
  const footer = (width) => style.footer({
    names, status, agents: describe(), skipPermissions: choices.skipPermissions, browser: choices.browser,
    folder: path.basename(cwd), notice, selected: menu.selected, picking: menu.picking, hint: menu.hint,
  }, width);
  let greeted = false;
  const reportAway = (name) => {
    if (status[name] && status[name] !== "on") out(dim(`without ${title(name)}: ${status[name]}`));
  };
  const greet = () => {
    greeted = true;
    if (interactive) return out(() => style.header({ names, status, user: userName(choices), cwd, version, resumed, setup: setup.open }));
    out(style.legend(seats.filter(available).map((s) => s.name), describe()));
    if (choices.skipPermissions) out(red("dangerously-skip-permissions is on"));
    names.forEach(reportAway);
  };

  const firstConnection = new Promise((resolveConnection) => { haveConnection = resolveConnection; });
  const checks = names.map(async (name) => {
    status[name] = choices.off.includes(name) ? "disconnected" : await check(name);
    if (status[name] === "on") haveConnection(true);
    else if (!interactive && greeted) reportAway(name);
    composer?.refresh();
    wakeScheduler();
  });
  Promise.all(checks).then(() => haveConnection(false));
  let loaded = false;
  const given = problem; // rather than typed in the chat
  Promise.all(seats.map((seat, i) => prepare(seat, async () => {
    const name = seat.name;
    await checks[i];
    if (status[name] === "on") return load(name);
    if (status[name] === "disconnected") return account(name);
  }).then(wakeScheduler))).then(() => {
    loaded = true;
    wakeScheduler();
    const why = given && !stopReason && unheard(given);
    if (why && composer) composer.flash(why, UNHEARD_MS);
    else if (why && !why.includes("/login")) out(dim(why)); // who is away has been said
  });
  await background;
  if (interactive) {
    let told = false; // that the last message did not reach someone
    const asked = new Promise((resolve) => { firstMessage = resolve; });
    composer = createComposer({
      cwd,
      people,
      handles,
      off,
      footer,
      menu,
      setup,
      hidden: () => !checked && !names.some((n) => status[n] === "on"),
      working: (width) => style.working(active(), frame, width),
      placeholder: () => (room ? "message everyone or @ an agent" : "what should they work on?"),
      onSubmit: (text, brief) => {
        const why = unheard(brief ?? text);
        if (why || told) composer.flash(why, UNHEARD_MS);
        told = Boolean(why);
        if (!room) { typed = asTyped(brief ?? text, text); return firstMessage(text); }
        paused = false;
        openingPending = false;
        openingCalls.clear();
        renew();
        chooseLead(text);
        room.post(USER, text, { name: userName(choices), ...asTyped(brief ?? text, text) });
        wakeScheduler();
      },
      onCommand: (name) => {
        if (name === "/stop") return room && halt("everyone stopped");
        if (name === "/copy") {
          const last = room?.messages().findLast((m) => m.kind === "say" && m.from !== USER);
          return last ? composer.copyReply(last.text) : composer.flash("nothing to copy yet");
        }
        if (name === "/login") {
          const rows = logins();
          if (!rows.length) return composer.flash("still checking who is signed in");
          return composer.choose(rows, (i) => onConnect(rows[i].name, { another: rows[i].another }), "choose");
        }
        if (name === "/new") return room && stop("new");
        if (name === "/resume") {
          const rooms = Room.all(cwd).filter((r) => r.dir !== room?.dir);
          if (!rooms.length) return composer.flash("no older chats here");
          return composer.choose(rooms.map((r) => ({ at: r.used, text: r.info.shown ?? r.info.problem })), (i) => {
            older = rooms[i];
            stop("open");
            firstMessage(null);
          });
        }
        if (name !== "/update") return composer.flash(`no ${name} command`);
        updating = true;
        composer.flash("updating…", 600_000);
        if (!room) { stop("update"); firstMessage(null); }
        else wakeScheduler();
      },
      onQuit: (reason) => {
        if (stopReason) { killAll("SIGKILL"); process.exit(130); }
        stop(reason);
        firstMessage(null);
      },
    });
    await firstConnection;
    checked = true;
    if (!stopReason && !names.some((n) => status[n] === "on")) setup.show();
    greet();
    // The header's dots hop until the first message; then it is whoever is working.
    let before = "";
    timer = setInterval(() => {
      frame++;
      if (!room) return composer.touchUp(style.typingAt, style.typing({ names, status, frame }));
      const now = active().map((s) => s.name + s.state).join();
      if (now !== before) composer.refresh();
      else composer.tick();
      before = now;
    }, 130);
    updateAvailable().then((yes) => { if (yes) { notice = "/update available"; composer.refresh(); } });
    if (setup.open) await new Promise((resolve) => { setUp = resolve; });
    if (!room && !stopReason) problem ||= await asked;
    if (stopReason && !room) {
      clearInterval(timer);
      composer.close({ keep: !updating && !older, stay: Boolean(older) });
      removeSignalHandlers();
      if (older) return { open: older };
      return updating ? { update: true } : 0;
    }
  } else {
    if (!await firstConnection) {
      removeSignalHandlers();
      if (stopReason) return 1;
      throw new Error("no agents connected");
    }
  }

  const topic = room?.info.problem ?? problem;
  room ??= Room.create(cwd, { problem, ...typed, agents: names });
  for (const seat of seats) if (seat.ready) bindAccount(seat);
  if (interactive) following = setInterval(followOthers, 1000);
  composer?.touchUp(style.typingAt, style.typing({ names, status }));
  if (interactive) out(style.message({ from: USER, kind: "say", text: topic, shown: room.info.shown, handles: room.info.handles, off: room.info.off }));
  if (resumed) {
    renew();
    room.touch();
    flush();
    if (problem) room.post(USER, problem, { name: userName(choices), ...typed });
  }
  // Whoever was working when it was updated has carried on meanwhile.
  const handover = resumed ? room.takeOver() : {};
  paused = Boolean(handover.paused) && !problem;
  // A command to type stays in the chat. The rest is only in passing.
  if (handover.note?.startsWith("update with")) out(style.dim(`· ${handover.note}`));
  else if (handover.note) composer?.flash(handover.note, 4000);
  for (const seat of seats) if (handover.running?.[seat.name]) startTurn(seat, null, handover.running[seat.name]);
  const others = (seat) => names.filter((n) => n !== seat.name && (status[n] === undefined || status[n] === "on"));
  const opening = (seat) => kickoff({ me: seat.name, others: others(seat), live: AGENTS[seat.name].live, problem: topic, name: userName(choices) });
  const cut = new Set(handover.cut);
  // An agent's first turn, wherever the conversation has got to.
  function start(seat) {
    if (stopReason || paused || !isFree(seat) || seat.session || !available(seat)) return;
    startTurn(seat, [opening(seat), wake(room.take(seat.name))].filter(Boolean).join("\n\n"));
  }
  chooseLead(problem || topic);
  for (const seat of seats) if (callsOn(seat.name, problem || topic)) openingCalls.add(seat);
  if (!stopReason && !seats.some(canLead)) out(dim("nobody is connected (↓)"));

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
    await waitForWork();
    flush();
    if (stopReason) break;
    if (!interactive && deadline && Date.now() > deadline && (seats.some((s) => s.child) || jobs(room).length)) {
      stop(`time limit of ${minutes} minutes reached`);
      break;
    }
    if (updating) {
      const running = {};
      for (const seat of seats) {
        if (seat.child) running[seat.name] = { ...seat.child.release(), waiting: seat.waiting, busy: seat.busy, resting: seat.resting, jobs: seat.jobs, jobsSince: seat.jobsSince, error: seat.error };
        seat.child = null;
      }
      room.handOver({ running, cut: [...cut, ...seats.filter((s) => s.next).map((s) => s.name)], paused });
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

    if (!lead || !canLead(lead)) chooseLead(asked.text, asked.at);
    if (openingPending && lead && available(lead)) {
      openingPending = false;
      openingCalls.delete(lead);
      start(lead);
    }
    for (const seat of openingCalls) {
      if (!available(seat)) continue;
      openingCalls.delete(seat);
      start(seat);
    }
    relieveLead();
    const quiet = !busy().length;
    for (const seat of seats) {
      if (!isFree(seat) || !available(seat) || (seat !== lead && leadIsOnIt() && !isCalled(seat))) continue;
      if (cut.delete(seat.name)) seat.next = seat.session ? "You were interrupted by an update. Carry on." : opening(seat);
      const wanted = seat.next || isWanted(seat) || (quiet && hasNews(seat));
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
    if (!answered() && lead && canLead(lead) && !lead.ready) continue;
    const active = seats.filter(available);
    if (active.some((s) => s.next || hasNews(s))) continue;
    // The lead had nothing to say, so ask the ones who have not heard yet.
    const unasked = answered() ? [] : active.filter((s) => !s.session && !s.turns);
    if (unasked.length) { unasked.forEach(start); continue; }
    if (!answered() && !reminded && active.length) {
      reminded = true;
      for (const seat of active.includes(lead) ? [lead] : active) seat.next = UNHEARD;
      continue;
    }
    if (!interactive && loaded && !seats.some((s) => s.child) && !jobs(room).length) break; // otherwise the human may follow up
  }

  if (stopReason) {
    if (stopReason !== "update") killJobs(room);
    killAll("SIGTERM");
    for (let i = 0; i < 20 && seats.some((s) => s.child); i++) await new Promise((r) => setTimeout(r, 100));
    killAll("SIGKILL");
  }
  flush();
  if (!interactive && !greeted) greet();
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
