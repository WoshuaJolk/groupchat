import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { adopt, begin } from "../src/turn.js";

const start = (script) => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "turn-")), "x.log");
  fs.writeFileSync(log, "from an earlier turn\n");
  const lines = [];
  const watch = (go, extra) => {
    let ended;
    const end = new Promise((r) => { ended = r; });
    return { turn: go({ log, onLine: (l) => lines.push(l), onEnd: (...a) => ended(a), ...extra }), end };
  };
  return { lines, watch, first: watch(begin, { bin: "sh", args: ["-c", script], stdin: "in\n" }) };
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test("a turn's lines and exit code come through", async () => {
  const { lines, first } = start("cat; echo é; echo err >&2; exit 3");
  assert.deepEqual([(await first.end)[0], lines], [3, ["in", "é"]]);
});

test("a turn can be let go of and picked up, missing and repeating nothing", async () => {
  const { lines, watch, first } = start("echo one; printf tw; sleep 0.6; echo o; echo three");
  await pause(300);
  const state = first.turn.release();
  await pause(600);
  assert.deepEqual(lines, ["in", "one"].slice(1));
  await watch(adopt, state).end;
  assert.deepEqual(lines, ["one", "two", "three"]);
});

test("one picked up can be stopped, but not a stranger with its process id", async () => {
  const { watch, first } = start("sleep 30");
  const state = first.turn.release();
  const wrong = watch(adopt, { ...state, started: "another time" });
  wrong.turn.kill("SIGKILL");
  await wrong.end;
  process.kill(state.pid, 0);
  const right = watch(adopt, state);
  right.turn.kill("SIGKILL");
  await right.end;
});

test("a live turn takes more input, also after being picked up, until closed", async () => {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "turn-")), "x.log");
  const lines = [];
  let ended;
  const end = new Promise((r) => { ended = r; });
  const on = { log, onLine: (l) => lines.push(l), onEnd: (...a) => ended(a) };
  const first = begin({ bin: "sh", args: ["-c", "while read x; do echo got $x; done; echo bye"], stdin: "one", live: true, ...on });
  await pause(300);
  first.send("two");
  await pause(300);
  const second = adopt({ ...first.release(), ...on });
  second.send("three");
  await pause(300);
  second.close();
  await end;
  assert.deepEqual(lines, ["got one", "got two", "got three", "bye"]);
});
