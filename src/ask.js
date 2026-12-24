// Short conversations with each CLI's machine interface. None of these send a
// prompt to a model, so they cost nothing.
import { execFile, spawn } from "node:child_process";
import os from "node:os";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const TIMEOUT = 15_000;
const exec = promisify(execFile);

export async function run(bin, args) {
  const child = exec(bin, args, { timeout: TIMEOUT, maxBuffer: 64 << 20 });
  child.child.stdin.end();
  return (await child).stdout;
}

// Start a process, write `lines`, and resolve with what `onEvent` returns first.
// `onClose` may return partial answers if the process exits or times out early.
function converse(bin, args, lines, onEvent, onClose) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: os.tmpdir(), stdio: ["pipe", "pipe", "ignore"], timeout: TIMEOUT });
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.on("error", reject);
    child.on("close", () => {
      const partial = onClose?.();
      if (partial !== undefined) resolve(partial);
      else reject(new Error(`${bin} gave no answer`));
    });
    child.stdin.on("error", () => {});
    lines.forEach(send);
    createInterface({ input: child.stdout }).on("line", (line) => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      const answer = onEvent(event, send);
      if (answer === undefined) return;
      resolve(answer);
      child.kill();
    });
  });
}

// Claude Code's control requests; resolves with one response per subtype asked.
export function askClaude(subtypes, model) {
  const asked = ["initialize", ...subtypes];
  const answers = {};
  return converse("claude", [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--no-session-persistence", "--setting-sources", "", ...(model ? ["--model", model] : []),
  ], asked.map((subtype) => ({ type: "control_request", request_id: subtype, request: { subtype } })), (event) => {
    if (event.type !== "control_response") return undefined;
    answers[event.response.request_id] = event.response.response ?? null;
    return asked.every((s) => s in answers) ? answers : undefined;
  }, () => (Object.keys(answers).length ? answers : undefined));
}

// What Grok says of itself, its models included, when an editor connects to it.
export const askGrok = () => converse("grok", ["agent", "--no-leader", "stdio"], [
  { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } },
], (event) => (event.id === 0 ? event.result ?? {} : undefined));

export function askCodexAll(calls) {
  if (!calls.length) return Promise.resolve([]);
  const answers = {};
  return converse("codex", ["app-server"], [
    { id: 0, method: "initialize", params: { clientInfo: { name: "groupchat", version: "0.1.0" } } },
  ], (event, send) => {
    if (event.id === 0) {
      send({ method: "initialized" });
      calls.forEach(([method, params], i) => send({ id: i + 1, method, params }));
      return undefined;
    }
    if (event.id >= 1 && event.id <= calls.length) answers[event.id - 1] = event.result ?? null;
    return Object.keys(answers).length === calls.length ? calls.map((_, i) => answers[i]) : undefined;
  }, () => (Object.keys(answers).length ? calls.map((_, i) => answers[i] ?? null) : undefined));
}

export const askCodex = (method, params) => askCodexAll([[method, params]]).then(([r]) => r);
