import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { createEditor, render } from "../src/composer.js";
import { widthOf } from "../src/width.js";

const type = (ed, s) => { for (const c of s) ed.key(c, { sequence: c }); };
const press = (ed, name, mods = {}) => ed.key(undefined, { name, ...mods });

test("editing in the middle, by word and by line", () => {
  const ed = createEditor();
  type(ed, "hello brave world");
  press(ed, "b", { meta: true });
  press(ed, "w", { ctrl: true });
  assert.equal(ed.text, "hello world");
  press(ed, "a", { ctrl: true });
  type(ed, ">");
  press(ed, "e", { ctrl: true });
  press(ed, "backspace");
  assert.equal(ed.text, ">hello worl");
  press(ed, "u", { ctrl: true });
  assert.equal(ed.text, "");
});

test("enter submits trimmed text, and up recalls it without losing the draft", () => {
  const ed = createEditor();
  assert.equal(press(ed, "return"), null);
  type(ed, " first ");
  assert.equal(press(ed, "return"), "first");
  type(ed, "draft");
  press(ed, "up");
  assert.equal(ed.text, "first");
  press(ed, "down");
  assert.equal(ed.text, "draft");
});

test("pasted newlines do not submit, and escape codes are stripped", () => {
  const ed = createEditor();
  press(ed, "paste-start");
  for (const c of "a\r\nb\rc\x1b") assert.equal(ed.key(c, { sequence: c, name: c === "\r" ? "return" : undefined }), null);
  press(ed, "paste-end");
  assert.equal(ed.text, "a\nb\nc");
  press(ed, "up");
  type(ed, "!");
  assert.equal(ed.text, "a\nb!\nc");
});

test("bracketed paste starting with a slash does not trigger command completion", () => {
  const script = `
    import { PassThrough } from "node:stream";
    import { createComposer } from "./src/composer.js";
    const fakeIn = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
    const fakeOut = Object.assign(new PassThrough(), { isTTY: true, rows: 24, columns: 80 });
    Object.defineProperty(process, "stdin", { value: fakeIn });
    Object.defineProperty(process, "stdout", { value: fakeOut });
    const submitted = [];
    const composer = createComposer({
      footer: () => "",
      menu: { open: false, lines: () => [], enter() {}, key: () => false },
      placeholder: () => "",
      onSubmit: (t) => submitted.push(t),
      onCommand: (c) => submitted.push("cmd:" + c),
      onQuit: () => submitted.push("quit"),
    });
    fakeIn.write("\\x1b[200~/s\\rhello\\x1b[201~\\r");
    await new Promise((r) => setTimeout(r, 30));
    // A stuck paste (no paste-end) can still be cancelled and quit with ctrl+c.
    fakeIn.write("\\x1b[200~stuck\\x03\\x03");
    await new Promise((r) => setTimeout(r, 30));
    composer.close({ keep: false });
    process.stderr.write(JSON.stringify(submitted));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stderr), ["/s\nhello", "quit"]);
});

test("dragging to an edge and holding there scrolls on, and copies it all", () => {
  const script = `
    import { PassThrough } from "node:stream";
    import { createComposer } from "./src/composer.js";
    const fakeIn = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
    const fakeOut = Object.assign(new PassThrough(), { isTTY: true, rows: 12, columns: 80 });
    Object.defineProperty(process, "stdin", { value: fakeIn });
    Object.defineProperty(process, "stdout", { value: fakeOut });
    let out = "";
    fakeOut.on("data", (d) => out += d);
    const composer = createComposer({
      footer: () => "",
      menu: { open: false, lines: () => [], enter() {}, key: () => false },
      placeholder: () => "",
      onSubmit() {}, onCommand() {}, onQuit() {},
    });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const copied = () => [...out.matchAll(/\\x1b\\]52;c;([^\\x07]*)/g)].map((m) => Buffer.from(m[1], "base64").toString());
    for (let i = 1; i <= 20; i++) composer.print("m" + i);
    await wait(30);
    fakeIn.write("\x1b[<0;1;5M\x1b[<32;1;1M");
    await wait(1500);
    fakeIn.write("\x1b[<0;1;1m");
    await wait(30);
    fakeIn.write("\x1b[<0;1;2M\x1b[<32;3;12M");
    await wait(1500);
    fakeIn.write("\x1b[<0;3;12m");
    await wait(30);
    composer.close({ keep: false });
    process.stderr.write(JSON.stringify(copied()));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, SSH_TTY: "1" } });
  assert.equal(r.status, 0, r.stderr);
  const [up, down] = JSON.parse(r.stderr).map((text) => text.split("\n"));
  assert.equal(up[0], "m1");
  assert.ok(up.length > 12, up.join());
  assert.deepEqual(down, Array.from({ length: 19 }, (_, i) => `m${i + 2}`));
});

test("dragging over the input selects, to delete, replace or leave", () => {
  const ed = createEditor();
  const over = (from, to) => { ed.view(20); ed.press(...from); ed.drag(...to); ed.release(); };
  type(ed, "hello brave world");
  over([0, 6], [0, 10]);
  assert.equal(ed.selection, "brave");
  assert.deepEqual(ed.view(20).picked, [[6, 11]]);
  type(ed, "new");
  assert.equal(ed.text, "hello new world");
  assert.equal(ed.selection, "");
  over([0, 8], [0, 5]); // backwards
  assert.equal(ed.selection, " new");
  press(ed, "backspace");
  assert.equal(ed.text, "hello world");
  over([0, 0], [0, 4]);
  press(ed, "left");
  type(ed, ">");
  assert.equal(ed.text, ">hello world");
  over([0, 1], [0, 5]);
  press(ed, "paste-start");
  type(ed, "bye");
  press(ed, "paste-end");
  assert.equal(ed.text, ">bye world");
  over([0, 5], [0, 5]);
  press(ed, "delete");
  assert.equal(ed.text, ">bye orld");
  ed.view(20);
  ed.press(0, 5); // only a click
  ed.release();
  assert.equal(ed.selection, "");
  type(ed, "w");
  assert.equal(ed.text, ">bye world");
  over([0, 0], [0, 50]);
  assert.equal(press(ed, "return"), ">bye world");
  assert.equal(ed.selection, "");
});

test("the input's selection goes over wrapped rows, new lines and emoji", () => {
  const ed = createEditor();
  type(ed, "hello there this");
  press(ed, "enter");
  ed.key("👩‍💻", { sequence: "👩‍💻" });
  type(ed, "ab");
  assert.deepEqual(ed.view(11).rows, ["hello there", "this", "👩‍💻ab"]);
  ed.press(0, 6);
  ed.drag(2, 1); // the emoji's second cell
  assert.equal(ed.selection, "there this\n👩‍💻");
  assert.deepEqual(ed.view(11).picked.map(([a, b]) => b > a), [true, true, true]);
  assert.deepEqual(ed.view(11).picked[2], [0, 2]);
  ed.press(1, 9); // past the end of a row is the end of that row
  type(ed, "!");
  assert.equal(ed.text, "hello there this!\n👩‍💻ab");
});

test("a click leaves the rows of a long input where they are, and holding past them scrolls", () => {
  const ed = createEditor();
  for (let i = 0; i < 12; i++) { type(ed, `m${i}`); if (i < 11) press(ed, "enter"); }
  assert.equal(ed.view(20).rows[0], "m4");
  ed.press(2, 1);
  assert.equal(ed.view(20).rows[0], "m4");
  assert.equal(ed.edge, false);
  ed.drag(-3, 0);
  for (let i = 0; i < 20 && ed.edge; i++) { ed.view(20); ed.pull(); }
  assert.equal(ed.view(20).rows[0], "m0");
  assert.equal(ed.selection, "m0\nm1\nm2\nm3\nm4\nm5\nm6");
  ed.drag(9, 9);
  for (let i = 0; i < 20 && ed.edge; i++) { ed.view(20); ed.pull(); }
  assert.equal(ed.selection, "6\nm7\nm8\nm9\nm10\nm11");
});

test("the mouse selects in the input, ctrl+c copies it, and typing replaces it", () => {
  const script = `
    import { PassThrough } from "node:stream";
    import { createComposer } from "./src/composer.js";
    const fakeIn = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
    const fakeOut = Object.assign(new PassThrough(), { isTTY: true, rows: 12, columns: 80 });
    Object.defineProperty(process, "stdin", { value: fakeIn });
    Object.defineProperty(process, "stdout", { value: fakeOut });
    let out = "";
    fakeOut.on("data", (d) => out += d);
    const events = [];
    const menu = { open: false, lines: () => (menu.open ? ["", ""] : []), enter() {}, key: () => false, leave() { menu.open = false; events.push("left menu"); } };
    const composer = createComposer({
      footer: () => "", menu, placeholder: () => "",
      onSubmit: (t) => events.push(t), onCommand() {}, onQuit: () => events.push("quit"),
    });
    const send = async (s) => { fakeIn.write(s); await new Promise((r) => setTimeout(r, 40)); };
    const copied = () => [...out.matchAll(/\\x1b\\]52;c;([^\\x07]*)/g)].map((m) => Buffer.from(m[1], "base64").toString());
    await send("hello world");
    // The input is on the tenth of twelve rows, its text from the third column.
    await send("\x1b[<0;9;10M\x1b[<32;13;10M\x1b[<0;13;10m");
    events.push(copied().length, out.includes("ctrl+c to copy"));
    await send("\x03");
    events.push(...copied());
    await send("there\\r");
    // With the menu open the input is two rows up, until the mouse lets go.
    await send("again");
    menu.open = true;
    composer.refresh();
    await send(""); // let it draw
    await send("\x1b[<0;3;8M\x1b[<32;7;8M");
    events.push(menu.open);
    await send("\x1b[<0;7;8m");
    await send("\x7f");
    await send("\x03");
    composer.close({ keep: false });
    process.stderr.write(JSON.stringify(events));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, SSH_TTY: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stderr), [0, true, "world", "hello there", true, "left menu", "quit"]);
});

test("copying a reply asks which part only if there are any, and typing on is not lost", () => {
  const script = `
    import { PassThrough } from "node:stream";
    import { createComposer } from "./src/composer.js";
    const fakeIn = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
    const fakeOut = Object.assign(new PassThrough(), { isTTY: true, rows: 20, columns: 80 });
    Object.defineProperty(process, "stdin", { value: fakeIn });
    Object.defineProperty(process, "stdout", { value: fakeOut });
    let out = "";
    fakeOut.on("data", (d) => out += d);
    const sent = [];
    const composer = createComposer({
      footer: () => "", menu: { open: false, lines: () => [], enter() {}, key: () => false }, placeholder: () => "",
      onSubmit: (t) => sent.push(t), onCommand() {}, onQuit: () => sent.push("quit"),
    });
    const send = async (s) => { fakeIn.write(s); await new Promise((r) => setTimeout(r, 40)); };
    const copied = () => [...out.matchAll(/\\x1b\\]52;c;([^\\x07]*)/g)].map((m) => Buffer.from(m[1], "base64").toString());
    const reply = "Send:\\n> Hi\\n> Sam\\n\\nor\\n\`\`\`\\nnpm i\\n\`\`\`";
    composer.copyReply("plain");
    await send("");
    sent.push(copied().length, out.includes("enter copy"));
    for (const keys of ["\\r", "\\x1b[B\\r", "\\x1b[A\\r", "\\x03", "typed\\r", "\\x1b[200~a\\rb\\x1b[201~\\r"]) {
      composer.copyReply(reply);
      await send("");
      await send(keys);
    }
    sent.push(out.includes("enter copy"));
    composer.close({ keep: false });
    process.stderr.write(JSON.stringify({ copied: copied(), sent }));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, SSH_TTY: "1" } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stderr), {
    copied: ["plain", "Send:\n> Hi\n> Sam\n\nor\n```\nnpm i\n```", "Hi\nSam", "npm i"],
    sent: [1, false, "typed", "a\nb", true],
  });
});

test("emoji delete whole and count as two cells", () => {
  const ed = createEditor();
  type(ed, "a👩‍💻");
  assert.deepEqual(ed.view(20), { rows: ["a👩‍💻"], row: 0, col: 3 });
  press(ed, "backspace");
  assert.equal(ed.text, "a");
});

test("moving up and down across lines keeps emoji intact and aligns by display width", () => {
  const ed = createEditor();
  type(ed, "😀abc");
  press(ed, "enter");
  type(ed, "1234");
  press(ed, "left");
  press(ed, "left");
  press(ed, "left"); // 1|234 (col 1)
  press(ed, "up");
  type(ed, "X");
  assert.equal(ed.text, "X😀abc\n1234");
  press(ed, "down"); // 1|234 (col 1)
  press(ed, "right"); // 12|34 (col 2)
  press(ed, "up"); // col 2 lands after X and before 😀 (1 + 2 > 2)
  press(ed, "right"); // after 😀 (col 3)
  press(ed, "down");
  type(ed, "Y");
  assert.equal(ed.text, "X😀abc\n123Y4");
});

test("long text wraps and the cursor's row stays in view", () => {
  const ed = createEditor();
  type(ed, "x".repeat(10));
  assert.deepEqual(ed.view(10), { rows: ["x".repeat(10), ""], row: 1, col: 0 });
  type(ed, "y".repeat(200));
  assert.equal(ed.view(10).rows.length, 8);
  assert.equal(ed.view(10).row, 7);
  press(ed, "a", { ctrl: true });
  assert.equal(ed.view(10).row, 0);
});

test("lines break between words, with no space left at the start of the next", () => {
  const ed = createEditor();
  const typed = "hello there this is a long message";
  type(ed, typed);
  assert.deepEqual(ed.view(11), { rows: ["hello there", "this is a ", "long ", "message"], row: 3, col: 7 });
  // Wherever the cursor is, it sits on the character it is in front of.
  for (let i = typed.length - 1; i >= 0; i--) {
    press(ed, "left");
    const { rows, row, col } = ed.view(11);
    assert.equal(rows[row][col] ?? " ", typed[i]);
  }
  const lines = createEditor();
  type(lines, "ab");
  press(lines, "enter");
  type(lines, "cd ");
  assert.deepEqual(lines.view(2), { rows: ["ab", "cd", ""], row: 2, col: 0 });

  const narrow = createEditor();
  type(narrow, "日");
  assert.deepEqual(narrow.view(1), { rows: ["日", ""], row: 1, col: 0 });
  const r = render(createEditor(), { footer: "", placeholder: "message everyone or @ an agent", columns: 10 });
  for (const l of r.lines) assert.ok(widthOf(l) <= 10, l);
});

test("a new line can be typed in any terminal", () => {
  const ed = createEditor();
  type(ed, "a\\");
  assert.equal(press(ed, "return"), null);
  type(ed, "b");
  press(ed, "enter"); // ctrl-j
  type(ed, "c");
  ed.key(undefined, { sequence: "\x1b[13;5u" }); // ctrl-enter, where it can be told
  type(ed, "d");
  assert.equal(ed.text, "a\nb\nc\nd");
  assert.equal(press(ed, "return"), "a\nb\nc\nd");
});

test("tab fills in names and paths, and enter takes what is picked before it sends", () => {
  const script = `
    import fs from "node:fs"; import os from "node:os"; import path from "node:path";
    import { PassThrough } from "node:stream";
    import { createComposer } from "./src/composer.js";
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-tab-"));
    fs.mkdirSync(path.join(cwd, "src/my dir"), { recursive: true });
    for (const f of ["src/room.js", "src/run.js", "src/my dir/a.txt", "README.md", ".env"]) fs.writeFileSync(path.join(cwd, f), "");
    const fakeIn = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
    const fakeOut = Object.assign(new PassThrough(), { isTTY: true, rows: 24, columns: 80 });
    Object.defineProperty(process, "stdin", { value: fakeIn });
    Object.defineProperty(process, "stdout", { value: fakeOut });
    let out = "";
    fakeOut.on("data", (d) => out += d);
    const sent = [];
    const composer = createComposer({
      cwd, people: () => [{ label: "@gemini", note: "Helium" }, { label: "@all", note: "everyone" }, { label: "@helium", note: "Helium" }], handles: () => ({ helium: "gemini" }),
      footer: () => "", menu: { open: false, lines: () => [], enter() { sent.push("menu"); }, key: () => false }, placeholder: () => "",
      onSubmit: (t) => sent.push(t), onCommand() {}, onQuit: () => sent.push("quit"),
    });
    const send = async (s) => { fakeIn.write(s); await new Promise((r) => setTimeout(r, 40)); };
    const tries = ["@g\\tgo\\r", "@h\\rgo\\r", "@\\x1b[B\\tgo\\r", "@helium\\r", "@josh\\r", "see READ\\tok\\r", "sr\\tru\\t\\r", "src/r\\t\\x1b[B\\t\\r", "src/my\\ta\\t\\r", "readme\\t\\r", ".e\\t\\r", "no such\\t\\r", "@src/ro\\t\\r"];
    for (const keys of tries) for (const key of keys.match(/\\x1b\\[B|[^]/g)) await send(key);
    sent.push(out.includes("everyone"));
    composer.close({ keep: false });
    process.stderr.write(JSON.stringify(sent));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stderr), ["@gemini go", "@gemini go", "@all go", "@gemini", "@josh", "see README.md ok", "src/run.js", "src/run.js", "src/my dir/a.txt", "README.md", ".env", "no such", "@src/room.js", true]);
});
