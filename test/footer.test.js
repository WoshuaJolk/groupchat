import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { activity, footer, header, pill, typing, typingAt, TYPING_FRAMES, working } from "../src/style.js";
import { widthOf } from "../src/width.js";

const info = {
  names: ["codex", "claude", "gemini"], agents: { codex: { text: "some-long-model-name high", quota: "18%" }, gemini: { text: "x", quota: "95%", low: true } },
  folder: "my-project", skipPermissions: true,
};

test("the footer shows everything when there is room", () => {
  const line = footer(info, 130);
  assert.match(footer({ ...info, browser: "yours" }, 130), /skip-permissions · your browser · my-project/);
  for (const part of ["some-long-model-name high 18%", "95%", "skip-permissions", "my-project"]) assert.ok(line.includes(part), part);
});

test("the footer always fits, and never drops the skipped-permissions warning", () => {
  for (const extra of [{}, { selected: "claude", picking: true, hint: "←→ choose  ↓ edit  ↑ back" }, { selected: "all", hint: "x" }, { browser: "yours" }]) {
    for (let width = 10; width <= 120; width++) {
      const line = footer({ ...info, ...extra }, width);
      assert.ok(widthOf(line) <= width, `${width}: ${line}`);
      if (width >= 24) assert.ok(line.includes("skip-permissions"), `${width}: ${line}`);
    }
  }
  assert.ok(footer({ ...info, selected: "all" }, 24).includes("@"));
  for (const width of [4, 12, 30]) assert.ok(widthOf(pill("click Allow in Chrome", width)) <= width);
});

test("an available update shows on the bar", () => {
  assert.match(footer({ ...info, notice: "/update available" }, 150), /\/update available.*my-project/);
});

test("the header says who is here and what to do next", () => {
  const top = (status, more) => header({ names: info.names, status, cwd: "/a/b", version: "1.2.3", ...more });
  const all = { codex: "on", claude: "on", gemini: "on" };
  assert.match(top(all, { user: "Sam" }), /groupchat v1\.2\.3[^]*Codex, Claude, Gemini and Sam[^]*\/a\/b[^]*↓ for models/);
  assert.match(top({ ...all, gemini: "signed out" }), /Codex, Claude and you[^]*connect Gemini/);
  for (const status of ["not installed", "disconnected"]) {
    for (const name of info.names) assert.match(top({ ...all, [name]: status }), /↓ for models/);
  }
  assert.match(top({ codex: "on", claude: "on" }), /Codex, Claude and you[^]*↓ for models/);
  assert.match(top({}), /nobody here yet[^]*connect agents/);
  for (const l of top(all, { cwd: `/${"deep/".repeat(60)}` }).split("\n")) assert.ok(widthOf(l) <= 100, l);
  for (const l of top(all, { cwd: `/${"日本語/".repeat(40)}` }).split("\n")) assert.ok(widthOf(l) <= 100, l);
  assert.ok(widthOf(activity("codex", "日本語".repeat(60))) <= 100);
});

test("the typing dots hop in turn, within the header's bubble", () => {
  const { names } = info;
  const frames = Array.from({ length: TYPING_FRAMES }, (_, frame) => typing({ names, status: {}, frame }));
  assert.deepEqual(frames.map((f) => f.split(" ").filter(Boolean).indexOf("⠛")), [0, 1, 2, -1, -1, -1, -1, -1]);
  for (const some of [names, names.slice(1), names.slice(2)]) {
    const line = header({ names: some, status: {}, cwd: "/", version: "1" }).split("\n")[typingAt.row - 1];
    assert.equal(line.slice(typingAt.col - 1, typingAt.col + 6), typing({ names: some, status: {} }));
  }
});

test("dots, work and jobs are told apart without moving each other, and only the latest action shows, on the right", () => {
  assert.equal(working([], 0, 80), "");
  const seats = [{ name: "claude", doing: { text: "$ npm test -- auth", at: 2 } }, { name: "gemini", doing: { text: "read a.js", at: 1 } }];
  const dots = "❋ ⠶ ⠶ ⠛     ◆ ⠛ ⠶ ⠶";
  assert.equal(working(seats, 2, 80, 9), dots + "❋ $ npm test -- auth".padStart(80 - dots.length));
  seats[1].doing.at = 3;
  assert.equal(working(seats, 2, 80, 9), dots + "◆ read a.js".padStart(80 - dots.length));
  assert.equal(working(seats, 2, 80, 6000), dots);
  seats[1].doing.text = "$ " + "long ".repeat(30);
  for (let width = 20; width < 120; width++) assert.ok(widthOf(working(seats, 0, width, 9)) <= width);
  assert.equal(working(seats, 2, 30, 9), dots);
  const states = [{ name: "codex", state: "working" }, { name: "claude", state: "job", since: 0 }, { name: "gemini", state: "job", since: 0 }];
  const at = (minutes) => working(states, 0, 80, minutes * 60_000);
  assert.equal(at(0.9), "❂ working   ❋ job       ◆ job");
  assert.equal(at(12.5), "❂ working   ❋ job 12m   ◆ job 12m");
  assert.equal(at(130), "❂ working   ❋ job 2h    ◆ job 2h");
  assert.equal(at(7000), "❂ working   ❋ job 4d    ◆ job 4d");
  assert.equal(working(states, 0, 20), "❂ ❋ ◆");
});

const probeColors = (replies, env = {}) => {
  const script = `
    import { PassThrough } from "node:stream";
    const fakeIn = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {} });
    const fakeOut = Object.assign(new PassThrough(), { isTTY: true, rows: 24, columns: 80 });
    Object.defineProperty(process, "stdin", { value: fakeIn });
    Object.defineProperty(process, "stdout", { value: fakeOut });
    const style = await import("./src/style.js");
    const out = [];
    for (const r of ${JSON.stringify(replies)}) {
      const p = style.detectBackground();
      if (r) fakeIn.write(r);
      await p;
      out.push({ highlight: style.highlight()[0], command: style.command("/update") });
    }
    process.stderr.write(JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, COLORTERM: "truecolor", NO_COLOR: "", ...env }, encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stderr);
};

test("detectBackground handles light, dark, short hex, and COLORFGBG fallback", () => {
  const probe = (replies, env) => probeColors(replies, env).map((colors) => colors.highlight);
  const LIGHT = "\x1b[48;2;173;173;173m", DARK = "\x1b[48;2;82;82;82m";
  assert.deepEqual(probe(["\x1b]11;rgb:ffff/ffff/ffff\x07", "\x1b]11;rgb:0000/0000/0000\x07", "\x1b]11;rgb:f/f/f\x07"]), [LIGHT, DARK, LIGHT]);
  assert.deepEqual(probe([""], { COLORFGBG: "0;15" }), [LIGHT]);
  assert.deepEqual(probe([""], { COLORFGBG: "15;0" }), [DARK]);
});

test("commands use a darker blue on light backgrounds in both terminal palettes", () => {
  const backgrounds = ["\x1b]11;rgb:f/f/f\x07", "\x1b]11;rgb:0/0/0\x07"];
  const colors = (env) => probeColors(backgrounds, env).map((result) => result.command);
  assert.deepEqual(colors(), ["\x1b[38;2;24;74;184m/update\x1b[0m", "\x1b[38;2;90;169;255m/update\x1b[0m"]);
  assert.deepEqual(colors({ COLORTERM: "" }), ["\x1b[38;5;26m/update\x1b[0m", "\x1b[38;5;111m/update\x1b[0m"]);
});
