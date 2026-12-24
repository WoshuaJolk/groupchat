// The input line at the bottom of a session. createEditor() is the text being
// typed; createComposer() keeps it pinned below the scrolling conversation.
import { chatRows, commandRows, isCommand, matching, offerRows } from "./commands.js";
import { namesFor, pathsFor, shared } from "./complete.js";
import { clean, command, dim, highlight, icon, mentions, pill } from "./style.js";
import { createFiles } from "./files.js";
import { createInput, copy } from "./input.js";
import { excerpts } from "./markdown.js";
import { address } from "./room.js";
import { createView } from "./view.js";
import { cells, clip, graphemes, pick, widthOf } from "./width.js";

const MAX_ROWS = 8;
const MODIFIED_ENTER = /^\x1b\[13;[2-8]u$/; // from terminals that tell it from enter

// `handles` gives the other names agents go by (see address()), and `off` those
// who are not here.
export function createEditor({ handles = () => ({}), off = () => [] } = {}) {
  let before = "";
  let after = "";
  let pasting = false;
  let lastPasted = "";
  let pasteFrom = 0;
  const files = createFiles();
  const history = [];
  let at = 0; // position in history; history.length is the draft
  let draft = "";
  let brief = ""; // the last message sent, as typed, which is how the chat shows it
  let top = 0; // the first row showing
  let wrapped = 80; // the width it was last shown at
  let range = null; // what is selected, as [from, to] in the text; the cursor is at one end
  let anchor = null; // the character the mouse was pressed on, also as [from, to]
  let held = null; // where the mouse is while it is down, as { row, col }

  const unselect = () => { range = anchor = held = null; };
  const insert = (s) => { before += s; };
  const set = (text) => { before = text; after = ""; unselect(); };
  const recall = (to) => {
    if (to < 0 || to > history.length) return;
    if (at === history.length) draft = before + after;
    at = to;
    set(at === history.length ? draft : history[at]);
  };
  const lineStart = () => before.lastIndexOf("\n") + 1;
  const lineEnd = () => (after.includes("\n") ? after.indexOf("\n") : after.length);
  const wordLeft = () => before.length - before.match(/\S*\s*$/)[0].length;
  const wordRight = () => after.match(/^\s*\S*/)[0].length;
  const moveTo = (i) => {
    const all = before + after;
    before = all.slice(0, i);
    after = all.slice(i);
  };
  const offsetAt = (line, target) => {
    let used = 0, offset = 0;
    for (const g of graphemes(line)) {
      if (used + cells(g) > target) break;
      used += cells(g);
      offset += g.length;
    }
    return offset;
  };

  // Returns the message when enter submits one, otherwise null.
  const key = (str, k) => {
    // Whatever the key does, it does to the selection if it can.
    const chosen = range;
    unselect();
    const cut = () => {
      if (!chosen) return;
      const all = before + after;
      before = all.slice(0, chosen[0]);
      after = all.slice(chosen[1]);
    };
    if (k.name === "paste-start") { cut(); pasting = true; lastPasted = ""; pasteFrom = before.length; return null; }
    if (k.name === "paste-end") {
      pasting = false;
      before = before.slice(0, pasteFrom) + files.drop(before.slice(pasteFrom));
      return null;
    }
    if (pasting) {
      const s = k.sequence ?? str ?? "";
      if (s === "\r" || (s === "\n" && lastPasted !== "\r")) insert("\n");
      else if (s !== "\n") insert(clean(s));
      lastPasted = s;
      return null;
    }
    const isReturn = k.name === "return";
    if (k.name === "enter" || (isReturn && k.meta) || MODIFIED_ENTER.test(k.sequence)) { cut(); insert("\n"); } // ctrl-j, option-enter
    // For terminals where those do something else: \ and then enter.
    else if (isReturn && !chosen && before.endsWith("\\")) before = `${before.slice(0, -1)}\n`;
    else if (isReturn) {
      const text = (before + after).trim();
      if (!text) return null;
      history.push(text);
      at = history.length;
      set("");
      brief = files.expand(text, { brief: true });
      return files.expand(address(text, handles()));
    } else if (chosen && (["backspace", "delete"].includes(k.name) || (k.ctrl && ["w", "d", "u", "k"].includes(k.name)))) cut();
    else if (chosen && !k.meta && (k.name === "left" || k.name === "right")) moveTo(chosen[k.name === "left" ? 0 : 1]);
    else if ((k.ctrl && k.name === "w") || (k.meta && k.name === "backspace")) before = before.slice(0, wordLeft());
    else if (k.name === "backspace") before = files.endOf(before) ? before.slice(0, -files.endOf(before)) : graphemes(before).slice(0, -1).join("");
    else if (k.name === "delete" || (k.ctrl && k.name === "d")) after = graphemes(after).slice(1).join("");
    else if (k.ctrl && k.name === "u") before = before.slice(0, lineStart());
    else if (k.ctrl && k.name === "k") after = after.slice(lineEnd());
    else if (k.name === "home" || (k.ctrl && k.name === "a")) moveTo(lineStart());
    else if (k.name === "end" || (k.ctrl && k.name === "e")) moveTo(before.length + lineEnd());
    else if (k.meta && (k.name === "b" || k.name === "left")) moveTo(wordLeft());
    else if (k.meta && (k.name === "f" || k.name === "right")) moveTo(before.length + wordRight());
    else if (k.name === "left") moveTo(before.length - (graphemes(before).at(-1)?.length ?? 0));
    else if (k.name === "right") moveTo(before.length + (graphemes(after)[0]?.length ?? 0));
    else if (k.name === "up" || k.name === "down") {
      const up = k.name === "up";
      const column = widthOf(before.slice(lineStart()));
      if (up && before.includes("\n")) {
        const start = before.lastIndexOf("\n", lineStart() - 2) + 1;
        moveTo(start + offsetAt(before.slice(start, lineStart() - 1), column));
      } else if (!up && after.includes("\n")) {
        const start = before.length + lineEnd() + 1;
        const all = before + after;
        const next = all.indexOf("\n", start);
        moveTo(start + offsetAt(all.slice(start, next < 0 ? all.length : next), column));
      } else recall(at + (up ? -1 : 1));
    } else if (str && !k.ctrl && !k.meta && clean(str)) { cut(); insert(clean(str)); }
    return null;
  };

  // Wrap to `width` cells, between words where possible. A space that does not
  // fit stays unseen at the row's end.
  const layout = (width) => {
    const all = [...graphemes(before), ...graphemes(after)];
    const size = (from, to) => all.slice(from, to).reduce((n, g) => n + cells(g), 0);
    const starts = [0];
    let col = 0;
    all.forEach((g, i) => {
      if (g === "\n") { starts.push(i + 1); col = 0; return; }
      if (g !== " " && col > 0 && col + cells(g) > width) {
        const word = all.lastIndexOf(" ", i - 1) + 1;
        starts.push(word > starts.at(-1) ? word : i);
        col = size(starts.at(-1), i);
      }
      col += cells(g);
    });
    if (col >= width) starts.push(all.length);
    const rows = starts.map((from, r) => {
      let row = "", used = 0;
      for (const g of all.slice(from, starts[r + 1])) {
        if (g === "\n" || (used > 0 && used + cells(g) > width)) break;
        row += g;
        used += cells(g);
      }
      return row;
    });
    return { all, starts, rows, size };
  };
  // The rows showing, which move no more than it takes to have the cursor's among
  // them, and which cells of each are `picked`, if any are.
  const view = (width) => {
    const { all, starts, rows, size } = layout(width);
    const at = graphemes(before).length;
    const row = starts.findLastIndex((from) => from <= at);
    wrapped = width;
    top = Math.max(0, Math.min(top, rows.length - MAX_ROWS));
    top = Math.min(row, Math.max(top, row - MAX_ROWS + 1));
    const shown = { rows: rows.slice(top, top + MAX_ROWS), row: row - top, col: Math.min(width, size(starts[row], at)) };
    if (range) {
      const [a, b] = range.map((offset) => { let i = 0; while (offset > 0) offset -= all[i++].length; return i; });
      shown.picked = shown.rows.map((_, i) => {
        const from = starts[top + i], to = starts[top + i + 1] ?? all.length;
        return [a, b].map((n) => size(from, Math.max(from, Math.min(n, to))));
      });
    }
    return shown;
  };

  // The character at a cell of the rows showing, as [from, to] in the text. Past
  // the end of a row there is none, only the place.
  const charAt = (row, col) => {
    const { all, starts } = layout(wrapped);
    const r = Math.max(0, Math.min(top + row, starts.length - 1));
    const next = starts[r + 1];
    const end = next === undefined ? all.length : /^[\n ]$/.test(all[next - 1]) ? next - 1 : next;
    let i = starts[r];
    for (let used = 0; i < end && used + cells(all[i]) <= col; i++) used += cells(all[i]);
    const from = all.slice(0, i).join("").length;
    return [from, from + (i < end ? all[i].length : 0)];
  };
  // Selects from the character pressed on to the one at the mouse, both included.
  const drag = (row, col) => {
    if (!anchor) return;
    held = { row, col };
    const [from, to] = charAt(Math.max(-1, Math.min(row, MAX_ROWS)), col);
    const back = from < anchor[0];
    range = back ? [from, anchor[1]] : [anchor[0], to];
    if (range[0] === range[1]) range = null;
    moveTo(back ? from : to);
  };

  return {
    key,
    view,
    clear: () => { pasting = false; set(""); },
    fill: set,
    // Puts `text` in place of what is between `from` and the cursor.
    complete(from, text) { unselect(); before = before.slice(0, from) + text; },
    get before() { return before; },
    get brief() { return brief; },
    // `row` and `col` are of the rows showing, from 0.
    press(row, col) { unselect(); anchor = charAt(row, col); held = { row, col }; moveTo(anchor[0]); },
    drag,
    pull: () => held && drag(held.row, held.col),
    release() { anchor = held = null; },
    unselect,
    get holding() { return Boolean(held); },
    // Whether the mouse is held past the rows showing, with more that way.
    get edge() { return Boolean(held) && (held.row < 0 ? top > 0 : held.row >= MAX_ROWS && top + MAX_ROWS < layout(wrapped).rows.length); },
    get selection() { return range ? (before + after).slice(...range) : ""; },
    paint: (row) => mentions(row, (s) => files.paint(s, command), undefined, handles(), off()),
    get text() { return before + after; },
    get pasting() { return pasting; },
    // Nothing further down to move to, in the text or in the history.
    get atBottom() { return !pasting && !after.includes("\n") && at === history.length; },
  };
}

// The block at the bottom: who is working, if anyone, the commands while one is
// being typed, a rule, the input, a rule, the footer line, and the menu's rows
// when it is open. Also says where the cursor and the input's rows go within it.
export function render(editor, { footer, menu = [], working = "", commands = [], placeholder, columns }) {
  const width = Math.max(1, columns - 3);
  const v = editor.view(width);
  const painted = isCommand(editor.text) ? v.rows.map(command) : editor.text ? v.rows.map(editor.paint) : [dim(clip(placeholder, Math.max(0, columns - 3)))];
  const input = v.picked ? painted.map((r, i) => pick(r, ...v.picked[i], highlight()).row) : painted;
  const rule = dim("─".repeat(columns));
  return {
    lines: ["", ...(working ? [working] : []), ...commands, rule, ...input.map((r, i) => (i ? "  " : `${icon("you")} `) + r), rule, footer, ...menu],
    row: (working ? 3 : 2) + commands.length + v.row,
    input: { row: (working ? 3 : 2) + commands.length, rows: input.length },
    col: 2 + v.col,
  };
}

// The alternate screen, so scrolling is up to us, with mouse events and bracketed
// paste, which keeps pasted newlines from submitting.
const TAKE = "\x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?2004h";
const LET_GO = "\x1b[?2004l\x1b[?1006l\x1b[?1002l";
const GIVE_BACK = `${LET_GO}\x1b[?1049l\x1b[?25h`;

// Between one chat and the next the screen stays up, also over an update, so
// that what is underneath does not flash by.
let isUp = process.env.GROUPCHAT_SCREEN === "1";
delete process.env.GROUPCHAT_SCREEN; // not for the agents to inherit
const take = (stdout) => {
  stdout.write(isUp ? TAKE.replace("\x1b[?1049h", "") : TAKE);
  isUp = false;
  process.off("exit", neverTaken);
};
const neverTaken = () => process.stdout.write(GIVE_BACK);
if (isUp) process.on("exit", neverTaken);
const WHEEL_ROWS = 2;
const PULL_MS = 50; // between scrolls while a selection is held at the edge
const PULL_ROWS = 5; // at most, each time

// Owns the terminal while a session runs. The conversation starts at the top and
// scrolls; the block always stays on the last rows. While `setup` is open it
// takes the place of the block, right under the text. `people` are those that
// can be called on; see namesFor().
export function createComposer({ cwd = process.cwd(), people = () => [], handles, off, footer, menu, setup = {}, hidden = () => false, working = () => "", placeholder, onSubmit, onCommand, onQuit }) {
  const { stdin, stdout } = process;
  const editor = createEditor({ handles, off });
  const view = createView();
  let shown = []; // the rows as they are on the screen
  let height = 0; // of the block
  let field = null; // where the input is on the screen, as { row, rows }
  let busy = false; // whether the block has a row saying who is working
  let queued = false;
  let picked = null; // which command is picked out while one is being typed
  let offer = null; // what tab can fill in, as { from, options, picked, path }
  let choice = null; // { chats, picked, onPick, verb } while an older chat, or something else, is being chosen
  let closed = false;
  let lent = false; // the terminal is in use by another program
  let flashed = null; // { text, timer } while saying something in passing
  let pulling = null; // the timer while a selection is held at the edge

  const goto = (row, col = 1) => `\x1b[${Math.max(1, row)};${col}H`;
  const picking = () => picked !== null && !menu.open && matching(editor.text).length > 0;
  // Synchronized output, so the terminal never shows a half-drawn frame.
  const write = (code) => stdout.write(`\x1b[?2026h${code}\x1b[?2026l`);

  const draw = () => {
    const { rows, columns } = stdout;
    const who = working(columns);
    busy = Boolean(who);
    const bare = setup.open || hidden();
    const block = setup.open ? { lines: ["", ...setup.lines().map((l) => clip(l, columns))], row: 0, col: 0 } : bare ? { lines: [""], row: 0, col: 0 } : render(editor, { footer: footer(columns), commands: choice ? chatRows(choice.chats, choice.picked, columns) : picking() ? commandRows(editor.text, picked, columns) : offer && !menu.open ? offerRows(offer.options, offer.picked, columns) : [], menu: menu.lines(columns), working: who, placeholder: choice ? `↑↓ choose  enter ${choice.verb}  esc back` : placeholder(), columns });
    height = block.lines.length;
    field = block.input ? { ...block.input, row: rows - height + block.input.row } : null;
    const lines = view.show(columns, rows - height);
    if (flashed) block.lines[0] = pill(flashed.text, columns);
    else if (view.away) block.lines[0] = pill(`↓ ${view.unseen ? `${view.unseen} new` : "jump to latest"}`, columns);
    if (!setup.open) while (lines.length < rows - height) lines.push("");
    lines.push(...block.lines);
    while (lines.length < rows) lines.push("");
    const now = lines.slice(-rows);
    // Only the rows that changed.
    const code = now.map((line, i) => (line === shown[i] ? "" : `${goto(i + 1)}\x1b[0m\x1b[2K${line}\x1b[0m`)).join("");
    shown = now;
    write(code + goto(rows - height + block.row + 1, block.col + 1) + (menu.open || bare ? "\x1b[?25l" : "\x1b[?25h"));
  };
  const repaint = () => {
    if (closed || lent) return;
    shown = [];
    draw();
  };
  const refresh = () => {
    if (queued || closed || lent) return;
    queued = true;
    setImmediate(() => { queued = false; if (!closed && !lent) draw(); });
  };
  // `text` can be a function, for what may have changed by the next repaint.
  const print = (text) => {
    if (closed) return console.log(typeof text === "function" ? text() : text);
    view.add(text, stdout.columns);
    refresh();
  };

  // Without a text it takes away the last one.
  const flash = (text, ms = 1500) => {
    clearTimeout(flashed?.timer);
    flashed = text && { text, timer: setTimeout(() => { flashed = null; refresh(); }, ms) };
    refresh();
  };

  const letGo = () => { clearInterval(pulling); pulling = null; view.release(); editor.release(); };
  // The mouse says nothing while it is held still, so keep scrolling until it
  // leaves the edge, faster after a while.
  const pull = () => {
    const atEdge = () => view.edge || editor.edge;
    if (pulling || !atEdge()) return;
    let times = 0;
    pulling = setInterval(() => {
      if (!atEdge()) { clearInterval(pulling); pulling = null; return; }
      if (editor.edge) editor.pull();
      else view.scroll(view.edge * Math.min(PULL_ROWS, 1 + Math.floor(times++ / 20)));
      refresh();
    }, PULL_MS);
  };
  const onMouse = (kind, row, col) => {
    const typing = editor.holding;
    if (kind === "press" || kind === "release") letGo();
    if (kind === "up") view.scroll(WHEEL_ROWS);
    else if (kind === "down") view.scroll(-WHEEL_ROWS);
    else if (kind === "press") {
      if (view.away && row === stdout.rows - height) view.latest();
      view.select(row, col);
      editor.unselect();
      if (field && row >= field.row && row < field.row + field.rows) editor.press(row - field.row, col - 2);
    } else if (kind === "drag") {
      if (!typing) view.extend(row, col);
      else if (field) editor.drag(row - field.row, col - 2);
      pull();
    } else if (typing) {
      // Not before: without the menu the input is somewhere else.
      if (menu.open) menu.leave();
      // Copying right away would lose what is about to be pasted over it.
      if (editor.selection) flash("ctrl+c to copy");
    } else if (view.selection) {
      copy(view.selection, stdout);
      flash("copied");
    }
    refresh();
  };
  const accept = () => {
    editor.complete(offer.from, offer.options[offer.picked].text);
    offer = null;
  };
  // Tab goes as far as is certain, and then through what is left to choose from.
  const complete = () => {
    if (offer) return accept();
    const found = pathsFor(editor.before, cwd);
    if (!found) return;
    offer = { ...found, picked: 0, path: true };
    if (offer.options.length === 1) return accept();
    const sure = shared(offer.options);
    if (sure.length >= editor.before.length - offer.from) editor.complete(offer.from, sure);
  };
  const onKey = (str, k) => {
    view.unselect();
    if (editor.pasting && !(k.ctrl && k.name === "c")) {
      editor.key(str, k);
      picked = offer = null;
      return refresh();
    }
    if (k.name === "pageup" || k.name === "pagedown") {
      view.scroll(k.name === "pageup" ? view.page() : -view.page());
      return refresh();
    }
    if (setup.open) {
      if (k.ctrl && (k.name === "c" || k.name === "d")) return onQuit("quit");
      setup.key(k).then(refresh);
      return refresh();
    }
    if (choice) {
      const { chats, picked: at, onPick } = choice;
      const by = { up: -1, down: 1 }[k.name];
      if (by) choice.picked = (at + by + chats.length) % chats.length;
      else choice = null; // anything else goes back
      if (k.name === "return") onPick(at);
      // Whoever goes on typing or pastes something should not lose any of it.
      if (choice || (k.name !== "paste-start" && (k.ctrl || k.meta || !/[^\x00-\x1f\x7f]/.test(str ?? "")))) return refresh();
    }
    // The menu passes on keys it has no use for, so typing goes to the input.
    if (menu.open && menu.key(k)) return refresh();
    if (k.name === "escape" && editor.selection) { editor.unselect(); return refresh(); }
    if (picking()) {
      const fits = matching(editor.text);
      const by = { up: -1, down: 1 }[k.name];
      if (by) { picked = (picked + by + fits.length) % fits.length; return refresh(); }
      if (k.name === "escape") { editor.clear(); return refresh(); }
      if (k.name === "tab" || (k.name === "return" && !k.meta)) editor.fill(fits[picked]);
      if (k.name === "tab") { picked = 0; return refresh(); }
    }
    if (offer && !menu.open) {
      const by = { up: -1, down: 1 }[k.name];
      if (by) { offer.picked = (offer.picked + by + offer.options.length) % offer.options.length; return refresh(); }
      if (k.name === "escape") { offer = null; return refresh(); }
      if (k.name === "return" && !k.meta) { accept(); return refresh(); }
    }
    if (k.name === "tab") { if (!menu.open && !k.shift) complete(); return refresh(); }
    if (k.name === "down" && editor.atBottom) {
      editor.unselect();
      if (view.away) view.latest();
      else menu.enter();
      return refresh();
    }
    if (k.ctrl && k.name === "c" && editor.selection) {
      copy(editor.selection, stdout);
      flash("copied");
    } else if (k.ctrl && k.name === "c") {
      if (!editor.text) return onQuit("interrupted");
      editor.clear();
    } else if (k.ctrl && k.name === "d" && !editor.text) return onQuit("quit");
    else {
      const was = editor.text;
      const text = editor.key(str, k);
      const typed = editor.text !== was && k.name !== "up" && k.name !== "down";
      const again = typed && offer?.path ? pathsFor(editor.before, cwd) : null;
      const next = again?.from === offer?.from && again ? { ...again, path: true } : typed ? namesFor(editor.before, people()) : null;
      offer = next && { ...next, picked: 0 };
      // Not for a command brought back with the arrows, which go on to the next.
      if (editor.text !== was) picked = k.name === "up" || k.name === "down" ? null : 0;
      const name = text && /^\/[a-z]+$/i.test(text) ? text.toLowerCase() : null;
      if (text) view.latest();
      if (name === "/quit" || name === "/exit") return onQuit("quit");
      if (name) onCommand(name);
      else if (text) onSubmit(text, editor.brief === text ? undefined : editor.brief);
    }
    refresh();
  };
  const input = createInput(stdin, { onKey: (str, k) => { if (!closed && !lent) onKey(str, k); }, onMouse });
  const restore = () => { if (!lent) stdout.write(GIVE_BACK); };
  // Animation redraws only the characters that move, never the whole block.
  const patch = (row, col, text) => {
    if (closed || lent || stdout.columns < 40) return;
    shown[row - 1] = null; // to be drawn in full next time
    write(`\x1b7${goto(row, col)}${text}\x1b8`);
  };
  // Part of the first thing printed, while it is in sight.
  const touchUp = ({ row, col }, text) => { if (!queued && shown.length && !view.top) patch(row, col, text); };
  let ticked = "";
  const tick = () => {
    if (!busy || queued || stdout.rows - height + 2 < 1) return;
    const row = working(stdout.columns);
    if (row !== ticked) patch(stdout.rows - height + 2, 1, `\x1b[2K${row}`);
    ticked = row;
  };
  // Let `use` have the terminal, then draw everything again.
  const lend = async (use) => {
    letGo();
    input.stop();
    restore();
    lent = true;
    stdout.write(`${"\n".repeat(stdout.rows - 1)}${goto(1)}\x1b[J`); // keeps what was there in the scrollback
    await use();
    lent = false;
    if (closed) return;
    stdout.write(TAKE);
    input.start();
    repaint();
  };
  // Leaves the conversation in the terminal, unless it is about to be shown again.
  const close = ({ keep = true, stay = false } = {}) => {
    if (closed) return;
    if (stay && queued && !lent) draw(); // it will be seen for a while
    closed = true;
    letGo();
    clearTimeout(flashed?.timer);
    process.off("exit", restore);
    stdout.off("resize", repaint);
    if (!lent) input.stop();
    isUp = stay && !lent;
    if (isUp) return stdout.write(`${LET_GO}\x1b[?25l`);
    restore();
    if (keep) stdout.write(`${view.all(stdout.columns).join("\x1b[0m\n")}\x1b[0m\n`);
  };

  take(stdout);
  input.start();
  stdout.on("resize", repaint);
  process.on("exit", restore);
  draw();
  const choose = (chats, onPick, verb = "open") => { choice = { chats, picked: 0, onPick, verb }; refresh(); };
  const copyText = (text) => { copy(text, stdout); flash("copied"); };
  // Asks which part, if the reply has a quote or code that may be all that is wanted.
  const copyReply = (reply) => {
    const parts = [{ label: "all", text: reply }, ...excerpts(reply).map(({ kind, text }) => ({ label: kind, text }))];
    const take = (i) => copyText(parts[i].text);
    if (parts.length > 1) choose(parts, take, "copy");
    else take(0);
  };
  return { print, flash, choose, copyText, copyReply, refresh, repaint, touchUp, tick, lend, close };
}
