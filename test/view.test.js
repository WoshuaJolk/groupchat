import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createInput } from "../src/input.js";
import { createView } from "../src/view.js";
import { goesOn } from "../src/width.js";
import { WORDS, wrapRows } from "../src/width.js";

test("rows cut from styled text keep their style", () => {
  assert.deepEqual(wrapRows("\x1b[1mabcd\x1b[0mef\n\ngh", 3), ["\x1b[1mabc", "\x1b[1md\x1b[0mef", "", "gh"]);
  assert.deepEqual(wrapRows("a日本", 3), ["a日", "本"]);
  assert.deepEqual(wrapRows("日", 1), ["日"]);
});

test("scrolled up, it stays put as messages come in, until sent back", () => {
  const view = createView();
  for (let i = 1; i <= 9; i++) view.add(`m${i}`, 20);
  assert.deepEqual(view.show(20, 3), ["m7", "m8", "m9"]);
  view.scroll(2);
  assert.deepEqual(view.show(20, 3), ["m5", "m6", "m7"]);
  view.add("new\nmessage", 20);
  assert.deepEqual(view.show(20, 3), ["m5", "m6", "m7"]);
  assert.equal(view.unseen, 1);
  view.scroll(99);
  assert.deepEqual(view.show(20, 3), ["m1", "m2", "m3"]);
  view.latest();
  assert.deepEqual(view.show(20, 3), ["m9", "new", "message"]);
  assert.deepEqual([view.away, view.unseen], [false, 0]);
});

test("dragging selects text, in either direction", () => {
  const view = createView();
  view.add("\x1b[34mhello there\x1b[0m\ngeneral", 20);
  view.show(20, 5);
  view.select(1, 2);
  assert.equal(view.selection, "");
  view.extend(0, 6);
  assert.equal(view.selection, "there\ngen");
  assert.match(view.show(20, 5)[0], /hello \x1b\[48;[\d;]+mthere/);

  // Wide characters count when selection starts on their second cell, and resize clears selection.
  const wide = createView();
  wide.add("❂ 日本語", 20);
  wide.show(20, 5);
  wide.select(0, 3); // second cell of 日
  wide.extend(0, 4); // first cell of 本
  assert.equal(wide.selection, "日本");
  wide.show(10, 5);
  assert.equal(wide.selection, "");
});

test("a selection held at the edge grows as it scrolls", () => {
  const view = createView();
  for (let i = 1; i <= 9; i++) view.add(`m${i}`, 20);
  view.show(20, 3); // m7 to m9
  view.select(0, 0);
  view.extend(0, 1);
  assert.equal(view.edge, 0); // only along the top row
  view.select(2, 0);
  view.extend(0, 0);
  assert.equal(view.edge, 1);
  view.scroll(2);
  view.show(20, 3);
  assert.equal(view.selection, "m5\nm6\nm7\nm8\nm");
  view.extend(1, 0);
  assert.equal(view.edge, 0);
  view.release();
  view.scroll(9);
  view.show(20, 3);
  assert.equal(view.selection, "m6\nm7\nm8\nm");

  view.select(2, 0); // m3, down past the end
  view.extend(3, 1);
  assert.equal(view.edge, -1);
  view.scroll(-9);
  view.show(20, 3);
  assert.equal(view.selection, "m3\nm4\nm5\nm6\nm7\nm8\nm9");
  view.unselect();
  assert.equal(view.edge, 0);
});

test("mouse events are told apart from typing, even when cut in two", async () => {
  const stdin = Object.assign(new PassThrough(), { setRawMode() {} });
  const got = [];
  const input = createInput(stdin, { onKey: (str, k) => got.push(k.name), onMouse: (...e) => got.push(e.join()) });
  input.start();
  stdin.write("a\x1b[<64;5;7Mb\x1b[<0;1;2M\x1b[<32;3;2M\x1b[<0;3");
  await new Promise((r) => setTimeout(r, 5));
  stdin.write(";2m\x1b[A");
  await new Promise((r) => setTimeout(r, 5));
  stdin.write("\x1b");
  await new Promise((r) => setTimeout(r, 700));
  input.stop();
  assert.deepEqual(got.filter((x) => x.includes(",")), ["up,6,4", "press,1,0", "drag,1,2", "release,1,2"]);
  assert.deepEqual(got.filter((x) => !x.includes(",")), ["a", "b", "up", "escape"]);
});

test("path-like chunks inside a bracketed paste are not wrapped again", async () => {
  const stdin = Object.assign(new PassThrough(), { setRawMode() {} });
  const got = [];
  const input = createInput(stdin, { onKey: (str, k) => got.push(k.name ?? str), onMouse() {} });
  input.start();
  stdin.write("\x1b[200~line1\n");
  stdin.write("/etc/hosts");
  stdin.write("\nline3\x1b[201~");
  await new Promise((r) => setTimeout(r, 30));
  input.stop();
  assert.deepEqual(got.filter((x) => x === "paste-start" || x === "paste-end"), ["paste-start", "paste-end"]);
});

test("copied messages come without the margin, the icons and the wrapping", () => {
  // as message() lays them out: marked where a line only goes on
  const view = createView();
  view.add(`\x1b[1m❋\x1b[0m one two\n${goesOn(true)}  three abc\n${goesOn(false)}  def\n  • item\n${goesOn(true)}    more\n      code\n  \n\x1b[1m◆\x1b[0m next`, 40);
  const shown = () => view.show(40, 9);
  shown();
  view.select(0, 0);
  view.extend(8, 30);
  assert.equal(view.selection, "one two three abcdef\n• item more\n    code\n\nnext");
  assert.ok(shown()[1].startsWith(`${goesOn(true)}  \x1b[48;`));
  assert.equal(shown()[6], "  ");
  view.select(1, 0);
  view.extend(1, 6);
  assert.equal(view.selection, "three");
});

test("copied quotes come without the bars, as whole lines", () => {
  // as message() lays them out
  const bar = `\x1b[2m│ \x1b[0m`, q = bar + WORDS;
  const view = createView();
  view.add(`\x1b[1m❋\x1b[0m ${q}one two\n${goesOn(true)}  ${q}three abc\n${goesOn(false)}  ${q}def\n  ${q}\n  ${q}• item\n${goesOn(true)}  ${q}  more\n  ${q}  code\n  ${bar}${q}deeper\n${goesOn(true)}  ${bar}${q}still\n  I agree\n  │ drawn`, 40);
  const shown = () => view.show(40, 11);
  shown();
  view.select(0, 0);
  view.extend(10, 30);
  assert.equal(view.selection, "one two three abcdef\n\n• item more\n  code\ndeeper still\nI agree\n│ drawn");
  assert.ok(shown()[1].startsWith(`${goesOn(true)}  ${q}\x1b[48;`)); // nor are the bars highlighted
  view.select(1, 0); // from on the bar
  view.extend(1, 8);
  assert.equal(view.selection, "three");
  view.select(0, 8);
  view.extend(1, 8);
  assert.equal(view.selection, "two three");

  // Cut again by a narrower window, a row does not take the mark along.
  assert.deepEqual(wrapRows(`${q}abcd`, 4), [`${q}ab`, "cd"]);
});

test("copied code comes without the indent it is shown with, but with its own", () => {
  const script = `
    process.stdout.isTTY = true;
    process.stdout.columns = 30;
    const { message } = await import("./src/style.js");
    const { createView } = await import("./src/view.js");
    const copied = (text, from = [1, 0]) => {
      const view = createView();
      view.add(message({ from: "codex", text }), 30);
      view.show(30, 20);
      view.select(...from);
      view.extend(19, 29);
      return view.selection;
    };
    const code = "\`\`\`\\ndef f(x):\\n    if x:\\n\\n        return some_long_name(x)\\n\`\`\`";
    process.stderr.write(JSON.stringify([
      copied(code),
      copied(code, [1, 8]),
      copied("Run:\\n" + code + "\\n  ok"),
      copied(code.split("\\n").map((l) => "> " + l).join("\\n")),
    ]));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, NO_COLOR: "" } });
  assert.equal(r.status, 0, r.stderr);
  const code = "def f(x):\n    if x:\n\n        return some_long_name(x)";
  assert.deepEqual(JSON.parse(r.stderr), [code, code.slice(4), `Run:\n${code}\n  ok`, code]);
});
