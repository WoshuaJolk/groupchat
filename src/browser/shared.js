// The one connection to the user's own Chrome, as Chrome asks them to allow each.
// Agents share it by way of bridge.js for as long as the chat is open, over
// updates too. Each can only see and use the tabs that it opened itself.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import { createInterface } from "node:readline";

const [socket, owner, command, ...args] = process.argv.slice(2);
const ANY = ["list_pages", "new_page"]; // the rest must name a tab
const HIDDEN = ["resize_page", "open_devtools", "reveal_in_devtools"]; // these act on the user's window

const server = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
const waiting = new Map();
let ids = 0;
const ask = (method, params) => new Promise((resolve) => {
  waiting.set(++ids, resolve);
  server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ids, method, params })}\n`);
});
createInterface({ input: server.stdout }).on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  waiting.get(m.id)?.(m);
  waiting.delete(m.id);
});
server.stdin.on("error", () => {});
server.on("error", () => quit());
server.on("exit", () => quit());

const ready = ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "groupchat", version: "1" } }).then((r) => {
  server.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return r.result;
});

const tabs = new Map(); // who opened which, by id
const PAGE = /^(\d+): .*$/;
const pagesIn = (text) => {
  const lines = text.split("\n");
  const from = lines.indexOf("## Pages");
  if (from < 0) return null;
  let to = from + 1;
  while (to < lines.length && lines[to] && !lines[to].startsWith("## ")) to++;
  return { lines, from, to, pages: lines.slice(from + 1, to) };
};
const textOf = (reply) => (reply.result?.content ?? []).filter((c) => c.type === "text");
const failure = (text) => ({ result: { content: [{ type: "text", text }], isError: true } });

async function call(who, { name, arguments: input = {} }) {
  if (HIDDEN.includes(name)) return failure("Not available in the user's own browser.");
  if (!ANY.includes(name) && tabs.get(Number(input.pageId)) !== who) return failure("Not one of your tabs. Open your own with new_page.");
  if (input.browserWindow) return failure("Only your own tab can be recorded, not the user's window."); // it shows whichever tab is in front
  const opens = name === "new_page";
  const reply = await ask("tools/call", { name, arguments: opens ? { ...input, background: true } : input });
  if (!reply.result?.isError) fs.writeFileSync(`${socket}.ok`, "");
  for (const part of textOf(reply)) {
    const found = pagesIn(part.text);
    if (!found) continue;
    if (opens) {
      const id = Number(found.pages.find((l) => l.endsWith("[selected]"))?.match(PAGE)?.[1]);
      if (id && !tabs.has(id)) tabs.set(id, who);
    }
    const own = found.pages.filter((l) => tabs.get(Number(l.match(PAGE)?.[1])) === who);
    found.lines.splice(found.from + 1, found.to - found.from - 1, ...(own.length ? own : ["none of yours; open one with new_page"]));
    part.text = found.lines.join("\n");
  }
  if (name === "close_page" && !reply.result?.isError) tabs.delete(Number(input.pageId));
  return reply;
}

let last = Promise.resolve(); // one call at a time
async function answer(who, { method, params }) {
  if (method === "initialize") return { result: await ready };
  if (method === "ping") return { result: {} };
  if (method === "tools/list") {
    await ready;
    const { result } = await ask(method, params);
    return { result: { ...result, tools: result.tools.filter((t) => !HIDDEN.includes(t.name)) } };
  }
  if (method === "tools/call") return last = last.then(() => call(who, params)).catch((e) => failure(e.message));
  return { error: { code: -32601, message: "Method not found" } };
}

const hub = net.createServer((link) => {
  let who;
  link.on("error", () => {});
  createInterface({ input: link }).on("line", async (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    if (m.quit) return quit();
    if (m.who) { who = m.who; return; }
    if (m.id === undefined || !m.method) return;
    const { result, error } = await answer(who, m);
    if (link.writable) link.write(`${JSON.stringify({ jsonrpc: "2.0", id: m.id, ...(error ? { error } : { result }) })}\n`);
  });
});
hub.on("error", () => { server.kill(); process.exit(); }); // another one was first
hub.listen(socket, () => fs.chmodSync(socket, 0o600));

let quitting = false;
async function quit() {
  if (quitting) return;
  quitting = true;
  const closing = [...tabs.keys()].map((pageId) => ask("tools/call", { name: "close_page", arguments: { pageId } }));
  await Promise.race([Promise.all(closing), new Promise((r) => setTimeout(r, 2000))]);
  for (const file of [socket, `${socket}.ok`]) fs.rmSync(file, { force: true });
  server.kill();
  process.exit();
}
// The chat may have closed without saying so.
setInterval(() => { try { process.kill(Number(owner), 0); } catch { quit(); } }, 1000);
