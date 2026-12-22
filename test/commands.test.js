import assert from "node:assert/strict";
import { test } from "node:test";
import { commandRows, isCommand, matching } from "../src/commands.js";

test("commands are recognised, and the ones that fit are listed", () => {
  assert.deepEqual(["/update", "/STOP ", "/up", "/update now", "update", "/usr/bin"].map(isCommand), [true, true, false, false, false, false]);
  assert.deepEqual(matching("/"), ["/update", "/new", "/stop", "/quit"]);
  assert.deepEqual(matching("/u"), ["/update"]);
  assert.deepEqual([matching(""), matching("/usr/bin"), matching("what about /u")], [[], [], []]);
  assert.deepEqual(commandRows("/s", 0), ["  /stop     stop everyone"]);
  assert.equal(commandRows("/", 1).length, 4);
  assert.deepEqual(commandRows("hello", 0), []);
});
