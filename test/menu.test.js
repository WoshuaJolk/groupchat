import assert from "node:assert/strict";
import { test } from "node:test";
import { createMenu } from "../src/menu.js";
import { AGENTS } from "../src/agents.js";
import { createMeters } from "../src/usage.js";

const press = (menu, ...names) => names.map((name) => menu.key({ name }));
const setup = () => {
  const choices = { models: {}, efforts: {}, yolo: false, compactAt: 80 };
  const saved = [];
  const catalogs = {
    codex: [
      { id: "gpt-2-sol", label: "Sol 2", efforts: ["low", "high", "max"] },
      { id: "gpt-1-sol", label: "Sol 1", efforts: ["low", "high"] },
    ],
    claude: [{ id: "opus", label: "Opus 9", efforts: ["low", "high"] }, { id: "haiku", label: "Haiku 9", efforts: [] }],
  };
  const menu = createMenu({ names: ["codex", "claude", "gemini"], choices, catalogs, meters: createMeters(["codex", "claude", "gemini"]), onChange: (...c) => saved.push(c) });
  menu.enter();
  return { menu, choices, saved };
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

test("settings stay hidden until an agent is opened, by enter or down", () => {
  for (const opener of ["return", "down"]) {
    const { menu } = setup();
    assert.deepEqual([menu.picking, menu.lines().length], [true, 0]);
    press(menu, opener);
    assert.deepEqual([menu.picking, menu.lines().length], [false, 4]);
    press(menu, "return");
    assert.equal(menu.open, false);
  }
});

test("auto-compact and yolo are shared by every agent", () => {
  const { menu, choices, saved } = setup();
  press(menu, "left", "down", "right", "down", "right");
  assert.equal(menu.selected, "all");
  assert.deepEqual([choices.compactAt, choices.yolo], [90, true]);
  assert.deepEqual(saved, [["compactAt", 90], ["yolo", true]]);
  assert.match(menu.lines()[1], /on.*no sandbox/);
});
