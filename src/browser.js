// The browser that agents get, through Google's tools for Chrome: a "separate",
// unseen one with none of the user's logins, or "yours", the one the user has
// open. It is handed over as a folder laid out as a plugin, which is the only
// way to give agy a tool for one session.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const BROWSER = "groupchat_browser";
const SEPARATE = path.join(import.meta.dirname, "browser");
const PLUGIN = ".agents/plugins/groupchat";
export const browserConfig = (dir) => path.join(dir, PLUGIN, "mcp_config.json");
export const browserAgent = (dir) => path.join(dir, PLUGIN, "grok.md");
export const browserServer = (dir) => JSON.parse(fs.readFileSync(browserConfig(dir), "utf8")).mcpServers[BROWSER];

// Grok only takes a tool for one session as part of an agent, which is otherwise
// its usual one. JSON is valid in its YAML header.
export const grokAgent = (server) => `---
name: groupchat
description: Grok with a browser of its own
mcpServers: ${JSON.stringify([{ [BROWSER]: server }])}
---
`;
function configure(dir, server) {
  fs.cpSync(path.join(SEPARATE, PLUGIN), path.join(dir, PLUGIN), { recursive: true });
  fs.writeFileSync(browserConfig(dir), JSON.stringify({ mcpServers: { [BROWSER]: server } }));
  fs.writeFileSync(browserAgent(dir), grokAgent(server));
}

// The first process stays while updates replace the one that it started.
const owner = process.env.GROUPCHAT_CHILD ? process.ppid : process.pid;
const socket = path.join(os.tmpdir(), `groupchat-${owner}.sock`);

export function browserFor(which, room, who) {
  if (process.platform === "win32") return windowsBrowser(room, who);
  if (which !== "yours") return SEPARATE;
  const dir = path.join(room.dir, `browser-${who}`);
  const { command, args } = browserServer(SEPARATE);
  const chrome = (process.env.GROUPCHAT_CHROME ?? "--autoConnect").split(" "); // changed by tests
  const server = [command, ...args.filter((a) => a !== "--isolated" && a !== "--headless"), ...chrome];
  configure(dir, { command: process.execPath, args: [path.join(SEPARATE, "bridge.js"), socket, String(owner), who, ...server] });
  return dir;
}

// Windows can only start npx through cmd. The user's own Chrome is not supported there yet.
function windowsBrowser(room, who) {
  const dir = path.join(room.dir, `browser-${who}`);
  const { command, args } = browserServer(SEPARATE);
  configure(dir, { command: "cmd", args: ["/c", command, ...args] });
  return dir;
}

// Whether Chrome lets programs in at all, which it notes in its folder.
export const chromeListens = () => fs.existsSync(path.join(os.homedir(), "Library/Application Support/Google/Chrome/DevToolsActivePort"));
// Whether the user has allowed this chat.
export const chromeAllowed = () => fs.existsSync(`${socket}.ok`);
export const letGoOfChrome = () => net.connect(socket).on("error", () => {}).end('{"quit":true}\n');
