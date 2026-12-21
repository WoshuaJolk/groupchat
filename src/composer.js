// The input line at the bottom of a session. createEditor() is the text being
// typed; createComposer() keeps it pinned below the scrolling conversation.
import { emitKeypressEvents } from "node:readline";
import { clean, dim, icon } from "./style.js";
import { cells, graphemes, rowsOf } from "./width.js";

const MAX_ROWS = 8;
const MAX_HISTORY = 400;

export function createEditor() {
  let before = "";
  let after = "";
  let pasting = false;
  let lastPasted = "";
  const history = [];
  let at = 0; // position in history; history.length is the draft
  let draft = "";

  const insert = (s) => { before += s; };
  const set = (text) => { before = text; after = ""; };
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

  // Returns the message when enter submits one, otherwise null.
  const key = (str, k) => {
    if (k.name === "paste-start") { pasting = true; lastPasted = ""; return null; }
    if (k.name === "paste-end") { pasting = false; return null; }
    if (pasting) {
      const s = k.sequence ?? str ?? "";
      if (s === "\r" || (s === "\n" && lastPasted !== "\r")) insert("\n");
      else if (s !== "\n") insert(clean(s));
      lastPasted = s;
      return null;
    }
    const isReturn = k.name === "return";
    if (k.name === "enter" || (isReturn && k.meta)) insert("\n"); // ctrl-j, option-enter
    else if (isReturn) {
      const text = (before + after).trim();
      if (!text) return null;
      history.push(text);
      at = history.length;
      set("");
      return text;
    } else if ((k.ctrl && k.name === "w") || (k.meta && k.name === "backspace")) before = before.slice(0, wordLeft());
    else if (k.name === "backspace") before = graphemes(before).slice(0, -1).join("");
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
      const column = before.length - lineStart();
      if (up && before.includes("\n")) {
        const start = before.lastIndexOf("\n", lineStart() - 2) + 1;
        moveTo(Math.min(start + column, lineStart() - 1));
      } else if (!up && after.includes("\n")) {
        const start = before.length + lineEnd() + 1;
        const next = (before + after).indexOf("\n", start);
        moveTo(Math.min(start + column, next < 0 ? before.length + after.length : next));
      } else recall(at + (up ? -1 : 1));
    } else if (str && !k.ctrl && !k.meta) insert(clean(str));
    return null;
  };

  // Wrap to `width` cells and keep the cursor's row within view.
  const view = (width) => {
    const rows = [""];
    let col = 0;
    const put = (g) => {
      if (g === "\n") { rows.push(""); col = 0; return; }
      if (col + cells(g) > width) { rows.push(""); col = 0; }
      rows[rows.length - 1] += g;
      col += cells(g);
    };
    graphemes(before).forEach(put);
    if (col >= width) { rows.push(""); col = 0; }
    const cursor = { row: rows.length - 1, col };
    graphemes(after).forEach(put);
    const top = Math.max(0, Math.min(cursor.row - MAX_ROWS + 1, rows.length - MAX_ROWS));
    return { rows: rows.slice(top, top + MAX_ROWS), row: cursor.row - top, col: cursor.col };
  };

  return {
    key,
    view,
    clear: () => set(""),
    get text() { return before + after; },
    // Nothing further down to move to, in the text or in the history.
    get atBottom() { return !pasting && !after.includes("\n") && at === history.length; },
  };
}

// The block at the bottom: a rule, the input, a rule, the footer line, and the
// menu's rows when it is open.
// Also says where the cursor goes within it.
export function render(editor, { footer, menu = [], placeholder, columns }) {
  const v = editor.view(Math.max(10, columns - 3));
  const input = editor.text ? v.rows : [dim(placeholder.slice(0, columns - 3))];
  const rule = dim("─".repeat(columns));
  return {
    lines: ["", rule, ...input.map((r, i) => (i ? "  " : `${icon("you")} `) + r), rule, footer, ...menu],
    row: 2 + v.row,
    col: 2 + v.col,
  };
}

// Owns the terminal while a session runs. The conversation starts at the top and
// grows down; the block stays on the last rows, with `gap` blank rows between.
export function createComposer({ footer, menu, placeholder, onSubmit, onQuit }) {
  const { stdin, stdout } = process;
  const editor = createEditor();
  const printed = [];
  let height = 0;
  let gap = 0;
  let queued = false;
  let closed = false;

  const goto = (row, col = 1) => `\x1b[${Math.max(1, row)};${col}H`;
  const eraseCode = () => `${goto(stdout.rows - height - gap + 1)}\x1b[J`;
  // Add text to the conversation, then draw the block back on the last rows.
  // Once the gap is used up, the newlines scroll the conversation up.
  const advance = (text) => {
    const { rows, columns } = stdout;
    const block = render(editor, { footer: footer(columns), menu: menu.lines(), placeholder: placeholder(), columns });
    const used = text === null ? 0 : rowsOf(text, columns);
    const room = height + gap - used - block.lines.length;
    height = block.lines.length;
    gap = Math.max(0, room);
    return (text === null ? "" : `${text}\n`) + "\n".repeat(gap) + block.lines.join("\n")
      + goto(rows - height + block.row + 1, block.col + 1) + (menu.open ? "\x1b[?25l" : "\x1b[?25h");
  };
  // Synchronized output, so the terminal never shows a half-drawn frame.
  const write = (code) => stdout.write(`\x1b[?2026h${code}\x1b[?2026l`);
  const draw = (text) => {
    const erase = eraseCode();
    write(erase + advance(text));
  };

  // After a resize nothing is where it was, so repaint the visible screen.
  const repaint = () => {
    if (closed) return;
    const { rows, columns } = stdout;
    const tail = [];
    let left = rows - 5;
    for (let i = printed.length - 1; i >= 0 && left > 0; i--) {
      left -= rowsOf(printed[i], columns);
      if (left >= 0) tail.unshift(printed[i]);
    }
    height = 0;
    gap = rows;
    write(`${goto(1)}\x1b[J${advance(tail.length ? tail.join("\n") : null)}`);
  };

  const refresh = () => {
    if (queued || closed) return;
    queued = true;
    setImmediate(() => { queued = false; if (!closed) draw(null); });
  };
  const print = (text) => {
    if (closed) return console.log(text);
    printed.push(text);
    if (printed.length > MAX_HISTORY) printed.shift();
    draw(text);
  };

  const onKey = (str, k) => {
    // The menu passes on keys it has no use for, so typing goes to the input.
    if (menu.open && menu.key(k)) return refresh();
    if (k.name === "down" && editor.atBottom) {
      menu.enter();
      return refresh();
    }
    if (k.ctrl && k.name === "c") {
      if (!editor.text) return onQuit("interrupted");
      editor.clear();
    } else if (k.ctrl && k.name === "d" && !editor.text) return onQuit("quit");
    else {
      const text = editor.key(str, k);
      if (text === "/quit" || text === "/exit") return onQuit("quit");
      if (text) onSubmit(text);
    }
    refresh();
  };
  const restore = () => { stdout.write("\x1b[?2004l\x1b[?25h"); };
  const close = () => {
    if (closed) return;
    closed = true;
    stdout.write(eraseCode());
    restore();
    process.off("exit", restore);
    stdin.off("keypress", onKey);
    stdout.off("resize", repaint);
    stdin.setRawMode(false);
    stdin.pause();
  };

  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.on("keypress", onKey);
  stdout.on("resize", repaint);
  process.on("exit", restore);
  // Bracketed paste keeps pasted newlines from submitting. The newlines move
  // what was on screen into the scrollback instead of overwriting it.
  stdout.write(`\x1b[?2004h${"\n".repeat(stdout.rows - 1)}`);
  gap = stdout.rows;
  draw(null);
  return { print, refresh, close };
}
