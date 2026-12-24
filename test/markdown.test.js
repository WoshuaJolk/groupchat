import assert from "node:assert/strict";
import { test } from "node:test";
import { excerpts, layout } from "../src/markdown.js";
import { widthOf } from "../src/width.js";

const plain = (s, width = 80) => layout(s, width).map((l) => l.map((r) => r.text).join(""));
const having = (s, look) => layout(s, 80).flat().filter((r) => r[look]).map((r) => r.text);

test("markers become looks", () => {
  const s = "**codex**: run `npm **test**` _now_, see **the `lib` one**";
  assert.deepEqual(plain(s), ["codex: run npm **test** now, see the lib one"]);
  assert.deepEqual(having(s, "bold"), ["codex", "the ", "lib", " one"]);
  assert.deepEqual(having(s, "code"), ["npm **test**", "lib"]);
  assert.deepEqual(having(s, "italic"), ["now"]);
});

test("lookalikes are left as typed", () => {
  for (const s of ["snake_case_name and __init__", "2 * 3 * 4", "a*b*c", "components/Hero.* and lib/*.ts", "5 ** 2 ** 3", "an open ` tick", "#hashtag", "-1 is less", "xs[0](y z)"]) {
    assert.deepEqual(plain(s), [s]);
  }
});

test("lists hang, headings and fences lose their markers", () => {
  assert.deepEqual(plain("- one two three\n  1. four five six", 12), ["• one two", "  three", "  1. four", "     five", "     six"]);
  assert.deepEqual(plain("## Plan\n```js\nconst a = `**b**`;\n\n- x\n```\nend"), ["Plan", "  const a = `**b**`;", "", "  - x", "end"]);
  assert.deepEqual(plain("[docs](https://a.b)"), ["docs (https://a.b)"]);
});

test("quotes get a bar on every row, and what is in them is laid out too", () => {
  assert.deepEqual(plain("he said:\n> one **two** three\n>\n> - four five six\nno", 14), ["he said:", "│ one two", "│ three", "│ ", "│ • four five", "│   six", "no"]);
  assert.deepEqual(plain(">> a\n> b\n> > c"), ["│ │ a", "│ b", "│ │ c"]);
  assert.deepEqual(plain("- x\n  > y"), ["• x", "  │ y"]);
  assert.deepEqual(plain("> ```\n> > a\n> ```\n> | a | b |\n> |--|--|\n> | c | d |"), ["│   > a", "│ a   b", "│ c   d"]);
  assert.deepEqual(plain("> ```\n> a\nb **c**"), ["│   a", "b c"]); // a fence ends with its quote
  assert.deepEqual(having("> a `b`\nc", "quote"), ["a ", "b"]);
  assert.deepEqual(plain("```\n> a\n```"), ["  > a"]);
  for (const s of ["a > b", ">= 3", ">5", "=> x", "->", "<a> b"]) assert.deepEqual(plain(s), [s]);
  const deep = `${">".repeat(30)} ${"word ".repeat(20).trim()}`;
  for (let w = 10; w < 90; w++) for (const l of plain(deep, w)) assert.ok(widthOf(l) <= w, `${w}: ${l}`);
});

test("quotes and code blocks can be taken out on their own", () => {
  assert.deepEqual(excerpts("just `code` and a > b\n- >= 3"), []);
  assert.deepEqual(excerpts("Send this:\n>\n> Hi **Sam**,\n>\n> - thanks\n> > for this\n>\nor run\n```sh\n  npm i\n\n> log\n```\nok\n> two"), [
    { kind: "quote", text: "Hi **Sam**,\n\n- thanks\nfor this" },
    { kind: "code", text: "  npm i\n\n> log" },
    { kind: "quote", text: "two" },
  ]);
  assert.deepEqual(excerpts("1. do\n   ```\n   a\n     b\n   ```\n```\n\n```\n>\n~~~\nnever closed"), [{ kind: "code", text: "a\n  b" }, { kind: "code", text: "never closed" }]);
  assert.deepEqual(excerpts("> ```\n> > a\n> ```\n> > b"), [{ kind: "quote", text: "```\n> a\n```\nb" }]); // marks in code are code
});

test("no line is too wide and no text is lost", () => {
  const s = `- **${"word ".repeat(20).trim()}** \`${"x".repeat(50)}\` 日本語日本語日本語 end`;
  for (let width = 10; width < 90; width++) {
    const lines = plain(s, width);
    for (const l of lines) assert.ok(widthOf(l) <= width, `${width}: ${l}`);
    assert.equal(lines.join("").replace(/[\s•]/g, ""), s.replace(/[\s*`-]/g, ""));
  }
});

test("tables line up, wrap to fit, and need a rule under the first row", () => {
  assert.deepEqual(plain("So far:\n  | | n |\n  |---|---:|\n  | **Galaxies** | 7 |\n  | Blank `a|b` sky | 18 |\nend"), ["So far:", "                 n", "Galaxies         7", "Blank a|b sky   18", "end"]);
  assert.deepEqual(plain("| a | b |\n|:--|---|\n| one | |\n| | x \\| y |"), ["a     b", "one", "      x | y"]);
  assert.deepEqual(having("| a | b |\n|--|--|\n| c | d |", "bold"), ["a", "b"]);
  assert.deepEqual(plain("| k | v |\n|--|--|\n| x | one two three four |", 14), ["k   v", "x   one two", "    three four"]);
  for (const s of ["a | b\nc | d", "x || y", "```\n| a |\n|---|\n```".slice(4, 9)]) assert.deepEqual(plain(s), s.split("\n"));
  for (let w = 10; w < 60; w++) for (const l of plain("| name | 日本語日本語 |\n|--|--|\n| a long cell here | `averyveryverylongword` and more |", w)) assert.ok(w < 12 || widthOf(l) <= w, `${w}: ${l}`);
});
