import assert from "node:assert/strict";
import { test } from "node:test";
import { chatRows, commandRows, isCommand, matching } from "../src/commands.js";
import { widthOf } from "../src/width.js";

test("commands are recognised, and the ones that fit are listed", () => {
  assert.deepEqual(["/update", "/STOP ", "/up", "/update now", "update", "/usr/bin"].map(isCommand), [true, true, false, false, false, false]);
  assert.deepEqual(matching("/"), ["/update", "/new", "/resume", "/copy", "/login", "/stop", "/quit"]);
  assert.deepEqual(matching("/u"), ["/update"]);
  assert.deepEqual([matching(""), matching("/usr/bin"), matching("what about /u")], [[], [], []]);
  assert.deepEqual(commandRows("/s", 0), ["  /stop     stop everyone"]);
  assert.equal(commandRows("/", 1).length, 7);
  assert.deepEqual(commandRows("hello", 0), []);
});

test("older chats are listed with when they were used, scrolled to the one picked", () => {
  const now = Date.UTC(2026, 11, 21);
  const chat = (minutes, text) => ({ at: now - minutes * 60_000, text });
  assert.deepEqual(chatRows([chat(0, "fix it\nplease"), chat(90, "a very long question indeed")], 0, 30, now),
    ["  just now  fix it", "  1h ago    a very long que…"]);
  const many = Array.from({ length: 20 }, (_, i) => chat(1440 * i, `chat ${i}`));
  const rows = chatRows(many, 15, 60, now);
  assert.equal(rows.length, 8);
  assert.ok(rows.some((r) => r.endsWith("chat 15")));
  assert.match(chatRows(many, 19, 60, now).at(-1), /19d ago +chat 19/);
});

test("what is not a chat is listed with a label", () => {
  assert.deepEqual(chatRows([{ label: "all", text: "Send this:\n> Hi" }, { label: "quote", text: "Hi" }], 1, 40), ["  all       Send this:", "  quote     Hi"]);
});

test("command and chat rows fit narrow widths and wide characters", () => {
  for (const w of [10, 14, 15, 25, 30]) {
    for (const row of commandRows("/", 0, w)) assert.ok(widthOf(row) <= w, `${w}: ${row}`);
    for (const row of chatRows([{ at: 0, text: "日本語日本語日本語日本語" }, { at: 0, text: "a very long chat title" }], 0, w, 0)) {
      assert.ok(widthOf(row) <= w, `${w}: ${row}`);
    }
  }
});
