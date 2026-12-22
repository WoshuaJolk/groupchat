import assert from "node:assert/strict";
import { test } from "node:test";
import { createEditor } from "../src/composer.js";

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
  press(ed, "down");
  press(ed, "right"); // 12|34 (col 2, wait: X is col 1 -> down goes to 1|234, right -> 12|34)
  press(ed, "up"); // col 2 lands after X (1) and before 😀 (1+2 > 2)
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
});
