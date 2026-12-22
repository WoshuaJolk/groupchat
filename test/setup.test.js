import assert from "node:assert/strict";
import { test } from "node:test";
import { createSetup } from "../src/setup.js";

test("the first screen connects agents one by one, then goes on", async () => {
  const names = ["codex", "claude", "gemini"];
  const status = { codex: "not installed", claude: "signed out", gemini: "not installed" };
  let done = 0;
  const setup = createSetup({ names, status, onConnect: async (n) => { if (n !== "gemini") status[n] = "on"; }, onDone: () => { done++; } });
  setup.show();
  const shown = () => setup.lines().join("\n");
  assert.match(shown(), /Codex +enter to install\n.*Claude +signed out/);
  assert.match(shown(), /chatgpt\.com\/codex/);
  assert.doesNotMatch(shown(), /start chatting/);

  await setup.key({ name: "up" });
  await setup.key({ name: "return" }); // gemini, which does not work out
  assert.match(shown(), /Gemini +enter to install/);

  await setup.key({ name: "down" });
  await setup.key({ name: "return" });
  assert.match(shown(), /Codex +connected\n.*Claude +enter to sign in[^]*  start chatting/);
  assert.equal(done, 0);
  await setup.key({ name: "up" });
  assert.match(shown(), /enter to start chatting/);
  await setup.key({ name: "return" });
  assert.deepEqual([setup.open, done], [false, 1]);
});
