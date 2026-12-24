import assert from "node:assert/strict";
import { test } from "node:test";
import { installCommand } from "../src/connect.js";
import { createMenu } from "../src/menu.js";
import { AGENTS } from "../src/agents.js";
import { userName } from "../src/settings.js";
import { createMeters } from "../src/usage.js";
import { widthOf } from "../src/width.js";

const press = (menu, ...names) => names.map((name) => menu.key({ name }));
const setup = () => {
  const choices = { models: {}, efforts: {}, skipPermissions: false, compactAt: 80 };
  const saved = [];
  const status = { codex: "on", claude: "on", gemini: "on" };
  const catalogs = {
    codex: [
      { id: "gpt-2-sol", label: "Sol 2", efforts: ["low", "high", "max"] },
      { id: "gpt-1-sol", label: "Sol 1", efforts: ["low", "high"] },
    ],
    claude: [{ id: "opus", label: "Opus 9", efforts: ["low", "high"] }, { id: "haiku", label: "Haiku 9", efforts: [] }],
  };
  const menu = createMenu({ names: ["codex", "claude", "gemini"], choices, catalogs, meters: createMeters(["codex", "claude", "gemini"]), status, onChange: (...c) => saved.push(c), accounts: { claude: "me@example.com" }, onConnect: (n, { another }) => saved.push([another ? "another" : "connect", n]), onDisconnect: (n) => saved.push(["disconnect", n]), onCopy: (s) => saved.push(["copy", s]) });
  menu.enter();
  return { menu, choices, saved, status };
};

test("arrows pick an agent, then its model and effort", () => {
  const { menu, choices, saved } = setup();
  press(menu, "down", "right", "down", "left");
  assert.deepEqual([choices.models, choices.efforts], [{ codex: "gpt-1-sol" }, { codex: "low" }]);
  assert.deepEqual(saved.at(-1), ["efforts", "low", "codex"]);
});

test("an effort the new model lacks falls back, and returns with the old model", () => {
  const { menu } = setup();
  press(menu, "down", "down", "right");
  assert.match(menu.lines()[1], /max/);
  press(menu, "up", "right");
  assert.match(menu.lines().join(), /Sol 1.*high/);
  press(menu, "left");
  assert.match(menu.lines().join(), /Sol 2.*max/);
});

test("the default model is shown by name but not pinned", () => {
  const { menu, choices } = setup();
  press(menu, "right", "down");
  assert.match(menu.lines()[0], /Opus 9/);
  press(menu, "right");
  assert.match(menu.lines()[1], /not adjustable/);
  press(menu, "right");
  assert.deepEqual(choices.models, {});
});

test("up from the bar closes it, and typing falls through to the composer", () => {
  const { menu } = setup();
  assert.deepEqual(press(menu, "up"), [true]);
  assert.equal(menu.open, false);
  menu.enter();
  assert.deepEqual(press(menu, "h"), [false]);
  assert.equal(menu.open, false);
});

test("nothing changes while a catalog is still loading", () => {
  const { menu, saved } = setup();
  press(menu, "right", "right", "down", "right");
  assert.equal(menu.selected, "gemini");
  assert.match(menu.lines()[0], /loading/);
  assert.deepEqual(saved, []);
});

test("a changed-model warning from codex is not a failure", () => {
  assert.equal(AGENTS.codex.parse({ type: "error", message: "recorded with another model" }).error, undefined);
  assert.equal(AGENTS.codex.parse({ type: "turn.failed", error: { message: "no" } }).error, "no");
});

test("settings show while picking, and enter or down moves into them", () => {
  for (const opener of ["return", "down"]) {
    const { menu } = setup();
    assert.deepEqual([menu.picking, menu.lines().length, menu.lines().join().includes("‹")], [true, 6, false]);
    press(menu, opener);
    assert.deepEqual([menu.picking, menu.lines().length, menu.lines()[0].includes("‹")], [false, 6, true]);
    press(menu, "return");
    assert.equal(menu.open, false);
  }
});

test("auto-compact and skipping permissions are shared by every agent", () => {
  const { menu, choices, saved } = setup();
  press(menu, "left", "down", "right", "down", "right", "down", "right");
  assert.equal(menu.selected, "all");
  assert.deepEqual([choices.compactAt, choices.skipPermissions, choices.browser], [90, true, "yours"]);
  assert.deepEqual(saved, [["compactAt", 90], ["skipPermissions", true], ["browser", "yours"]]);
  assert.match(menu.lines()[2], /browser.*‹ yours ›/);
  press(menu, "left", "up");
  assert.match(menu.lines()[2], /separate  no logins/);
  assert.match(menu.lines()[1], /dangerously-skip-permissions.*‹ on ›/);
});

test("who leads can be chosen, or left to groupchat", () => {
  const { menu, choices, saved, status } = setup();
  press(menu, "left", "down", "down", "down", "down");
  assert.match(menu.lines()[3], /lead.*‹ auto ›/);
  press(menu, "right", "right");
  assert.deepEqual([choices.lead, saved.at(-1)], ["claude", ["lead", "claude"]]);
  assert.match(menu.lines()[3], /‹ Claude ›$/);
  status.claude = "signed out";
  assert.match(menu.lines()[3], /someone else leads/);
  press(menu, "right", "right");
  assert.equal(choices.lead, "auto");
});

test("a name is typed in place, and an agent's own name is refused", () => {
  const { menu, choices, saved } = setup();
  const type = (text) => [...text].forEach((c) => assert.equal(menu.key({ name: c === " " ? "space" : c.toLowerCase(), sequence: c }), true));
  press(menu, "left", "down", "down", "down", "down", "down", "down");
  assert.match(menu.lines()[4], /‹ user ›/);
  type("Sam [Q]x");
  press(menu, "backspace", "left");
  assert.equal(choices.name, "Sam Q");
  assert.deepEqual(saved.at(-1), ["name", "Sam Q"]);
  assert.equal(userName(choices), "Sam Q");
  assert.equal(menu.lines().length, 6);
  menu.key({ name: "u", ctrl: true });
  assert.equal(userName(choices), undefined);
  type("claude");
  assert.match(menu.lines()[4], /taken/);
  assert.equal(userName(choices), undefined);
  menu.key({ name: "u", ctrl: true });
  menu.key({ name: "paste-start" });
  type("Sam");
  assert.equal(menu.key({ name: "return", sequence: "\r" }), true);
  assert.equal(menu.open, true);
  menu.key({ name: "paste-end" });
  assert.equal(choices.name, "Sam");
  press(menu, "return");
  assert.equal(menu.open, false);
});

test("enter connects an agent that is away, and disconnects from the last row", () => {
  const { menu, saved, status } = setup();
  status.codex = "signed out";
  assert.match(menu.lines()[0], /signed out/);
  assert.match(menu.hint, /enter connect/);
  press(menu, "down", "return");
  assert.deepEqual([saved.at(-1), menu.picking, menu.lines().length], [["connect", "codex"], true, 6]);
  status.codex = "not installed";
  assert.match(menu.lines()[0], /chatgpt\.com\/codex\/install\.sh/);
  assert.match(menu.hint, /enter install/);
  assert.doesNotMatch(menu.lines()[0], /enter to copy/);
  press(menu, "down", "down");
  assert.match(menu.lines()[0], /install\.sh \| sh  enter to copy$/);
  assert.match(menu.hint, /enter copy/);
  press(menu, "return");
  assert.deepEqual(saved.at(-1), ["copy", installCommand("codex")]);
  press(menu, "up", "return");
  assert.deepEqual([saved.at(-1), menu.picking], [["connect", "codex"], true]);
  press(menu, "right", "down", "down", "down", "right", "return");
  assert.deepEqual([saved.at(-1), menu.picking], [["disconnect", "claude"], true]);

  press(menu, "down", "down", "down");
  assert.match(menu.lines()[4], /enter to disconnect me@example\.com/);
  press(menu, "down", "down");
  assert.match(menu.lines()[5], /enter to use another account/);
  press(menu, "return");
  assert.deepEqual([saved.at(-1), menu.picking], [["another", "claude"], true]);
  status.claude = "disconnected";
  assert.match(menu.lines().join("\n"), /enter to connect me@example\.com\n +use another account/);
  press(menu, "return");
  assert.deepEqual(saved.at(-1), ["connect", "claude"]);
  press(menu, "down", "right");
  assert.match(menu.lines()[1], /enter to use another account/);
  press(menu, "return");
  assert.deepEqual([saved.at(-1), menu.picking], [["another", "claude"], true]);
});

test("menu rows fit narrow terminals and stay in bounds if an agent disconnects", () => {
  const { menu, status } = setup();
  press(menu, "down", "down", "down"); // disconnect row
  status.codex = "disconnected";
  assert.match(menu.lines()[1], /enter to use another account/);
  press(menu, "up", "left", "down", "down", "down", "right"); // all -> browser: yours
  for (const w of [25, 40, 80]) {
    for (const l of menu.lines(w)) assert.ok(widthOf(l) <= w, `${w}: ${l}`);
  }
});
