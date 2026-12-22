import assert from "node:assert/strict";
import { test } from "node:test";
import { layout } from "../src/markdown.js";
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

test("no line is too wide and no text is lost", () => {
  const s = `- **${"word ".repeat(20).trim()}** \`${"x".repeat(50)}\` 日本語日本語日本語 end`;
  for (let width = 10; width < 90; width++) {
    const lines = plain(s, width);
    for (const l of lines) assert.ok(widthOf(l) <= width, `${width}: ${l}`);
    assert.equal(lines.join("").replace(/[\s•]/g, ""), s.replace(/[\s*`-]/g, ""));
  }
});
