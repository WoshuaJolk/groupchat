import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { chatRows } from "../src/commands.js";
import { createEditor } from "../src/composer.js";
import { pathsIn } from "../src/files.js";
import { layout } from "../src/markdown.js";

const dir = fs.mkdtempSync(path.join(import.meta.dirname, "files-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true }));
const make = (name, at = dir) => { const f = path.join(at, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, name); return f; };
const shot = make("Shot 1 (big) it's.png"), plain = make("a.txt"), other = make("sub/a.txt");
const quoted = (f) => f.replace(/[ ()']/g, "\\$&");

const press = (ed, name) => ed.key(undefined, { name });
const type = (ed, s) => { for (const c of s) ed.key(c, { sequence: c }); };
const paste = (ed, s) => { press(ed, "paste-start"); type(ed, s); press(ed, "paste-end"); };

test("dropped paths are told from other pasted text", () => {
  assert.deepEqual(pathsIn(`${quoted(shot)} ${plain} `), [shot, plain]);
  assert.deepEqual(pathsIn(`'${plain}'`), [plain]);
  assert.deepEqual(pathsIn(shot), [shot]);
  assert.deepEqual(pathsIn(`file://${plain}`), [plain]);
  for (const s of ["", "/", "/no/such/file", `see ${plain}`, `${plain} please`, "a.txt", "/update", "~"]) assert.deepEqual(pathsIn(s), []);
});

test("a dropped file shows by name, goes as a whole, and is sent with its path", () => {
  const ed = createEditor();
  type(ed, "look at ");
  paste(ed, `${quoted(shot)} `);
  paste(ed, plain);
  paste(ed, other);
  assert.equal(ed.text, "look at [Shot 1 (big) it's.png] [a.txt] [a.txt 2] ");
  press(ed, "backspace");
  press(ed, "backspace");
  assert.equal(ed.text, "look at [Shot 1 (big) it's.png] [a.txt] ");
  const sent = press(ed, "return");
  assert.equal(sent, `look at [Shot 1 (big) it's.png](<${shot}>) [a.txt](${plain})`);
  press(ed, "up");
  assert.equal(press(ed, "return"), sent);
  paste(ed, "/no/such/file\nx");
  assert.equal(ed.text, "/no/such/file\nx");
});

test("many files dropped together share a label", () => {
  const many = [1, 2, 3, 4].map((n) => make(`many (${n}).txt`));
  const ed = createEditor();
  paste(ed, many.map(quoted).join(" "));
  paste(ed, many.slice(0, 3).map(quoted).join(" "));
  assert.equal(ed.text, "[4 files] [many (1).txt] [many (2).txt] [many (3).txt] ");
  type(ed, "ok");
  const sent = press(ed, "return");
  assert.ok(sent.startsWith(`[4 files](${many.map((f) => `<${f}>`).join(" ")}) [many (1).txt]`), sent);
  assert.equal(layout(sent, 200)[0].map((r) => r.text).join(""), "4 files many (1).txt many (2).txt many (3).txt ok");
  assert.match(chatRows([{ at: 0, text: sent }], 1, 90)[0], /\[4 files\] \[many \(1\).txt\]/);
  paste(ed, [plain, other, shot, many[0]].map(quoted).join(" "));
  assert.equal(ed.text, "[4 files 2] ");
  press(ed, "backspace");
  press(ed, "backspace");
  assert.equal(ed.text, "");
});

test("the chat shows only the name of a file", () => {
  const show = (s) => layout(s, 200).map((l) => l.map((r) => r.text).join("")).join("\n");
  assert.equal(show(`see [Shot 1 (big) it's.png](<${shot}>) and [a.txt 2](${other})`), "see Shot 1 (big) it's.png and a.txt 2");
  assert.equal(show("[the docs](/usr/share/doc)"), "the docs (/usr/share/doc)");
  assert.match(chatRows([{ at: 0, text: `see [a.txt](${plain}) ok` }], 1, 90)[0], /see \[a.txt\] ok$/);
});

test("a file in a temporary folder is copied, as it may soon be gone", () => {
  const file = make("Screenshot.png", fs.mkdtempSync(path.join(os.tmpdir(), "shot-")));
  const ed = createEditor();
  paste(ed, file);
  fs.rmSync(file);
  assert.equal(fs.readFileSync(press(ed, "return").match(/\((.*)\)/)[1], "utf8"), "Screenshot.png");
});

test("a long paste shows as its size, and is sent in full", () => {
  const ed = createEditor();
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");
  paste(ed, lines(8));
  assert.equal(ed.text, lines(8));
  ed.clear();
  type(ed, "fix this ");
  paste(ed, `${lines(12)}\n`);
  type(ed, "please");
  assert.equal(ed.text, "fix this [Pasted 12 lines] please");
  assert.equal(press(ed, "return"), `fix this \n${lines(12)}\n please`);
  assert.equal(ed.brief, "fix this [Pasted 12 lines] please");
  paste(ed, lines(12).toUpperCase());
  assert.equal(ed.text, "[Pasted 12 lines 2] ");
  press(ed, "backspace");
  press(ed, "backspace");
  assert.equal(ed.text, "");
  paste(ed, "x".repeat(1200));
  assert.equal(ed.text, "[Pasted 1200 characters] ");
  assert.equal(press(ed, "return"), "x".repeat(1200));
});
