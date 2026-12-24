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
