import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

const file = (...at) => path.join(import.meta.dirname, ...at);
const until = async (done) => { for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 50)); return done(); };

test("agents share one connection to the user's Chrome, and keep to their own tabs", async () => {
  const socket = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gc-")), "s");
  const owner = spawn("sleep", ["30"]);
  const agent = (who) => {
    const child = spawn(process.execPath, [file("../src/browser/bridge.js"), socket, owner.pid, who, process.execPath, file("stubs/chrome.js")], { stdio: ["pipe", "pipe", "inherit"] });
    const replies = new Map();
    createInterface({ input: child.stdout }).on("line", (l) => { const m = JSON.parse(l); replies.get(m.id)(m.result); });
    let id = 0;
    const ask = (method, params) => new Promise((r) => { replies.set(++id, r); child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); });
    return { child, ask, use: async (name, args = {}) => (await ask("tools/call", { name, arguments: args })).content[0].text };
  };
  const [a, b] = [agent("codex"), agent("claude")];
  try {
    const inits = await Promise.all([a, b].map((x) => x.ask("initialize", {})));
    assert.deepEqual(inits.map((i) => i.serverInfo.name), ["stub", "stub"]);
    assert.deepEqual((await a.ask("tools/list")).tools.map((t) => t.name), ["new_page"]);
    assert.ok(!fs.existsSync(`${socket}.ok`));
    assert.equal(await a.use("list_pages"), "## Pages\nnone of yours; open one with new_page");
    const opened = await Promise.all([a.use("new_page", { url: "https://a.example" }), b.use("new_page", { url: "https://b.example" })]);
    const [mine, theirs] = opened.map((text) => Number(text.match(/^## Pages\n(\d): /)?.[1]));
    assert.deepEqual([[mine, theirs].sort(), opened], [[2, 3], [`## Pages\n${mine}: https://a.example [selected]`, `## Pages\n${theirs}: https://b.example [selected]`]]);
    assert.ok(fs.existsSync(`${socket}.ok`));
    assert.equal(await a.use("take_snapshot", { pageId: mine }), "https://a.example");
    for (const pageId of [1, theirs, "1"]) assert.match(await a.use("take_snapshot", { pageId }), /Not one of your tabs/);
    assert.match(await a.use("take_snapshot"), /Not one of your tabs/);
    assert.match(await a.use("resize_page", { pageId: mine }), /Not available/);
    assert.match(await a.use("screencast_start", { pageId: mine, browserWindow: true }), /Only your own tab/);
    // The next turn has a new bridge, but the same tabs.
    a.child.kill();
    const again = agent("codex");
    // Whichever tab was opened last is the selected one.
    assert.equal((await again.use("list_pages")).replace(" [selected]", ""), `## Pages\n${mine}: https://a.example`);
  } finally { owner.kill(); }
  assert.ok(await until(() => !fs.existsSync(socket) && b.child.exitCode !== null), "it all goes when the chat does");
});
