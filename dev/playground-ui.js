// A session with no agents behind it: a sample conversation and the real
// composer and menu, for changing settings and seeing how things look.
import { createComposer } from "../src/composer.js";
import { account, check, connect } from "../src/connect.js";
import { createMenu, describeAgents } from "../src/menu.js";
import { loadSettings, resolve, saveChoice, saveShared, userName } from "../src/settings.js";
import * as style from "../src/style.js";
import { version } from "../src/update.js";
import { createMeters, loadAgent, summary } from "../src/usage.js";

const AGENTS = ["codex", "claude", "gemini", "grok"];
const SAMPLE = [
  { from: "codex", text: "The race is in refreshToken(): two callers both see an expired token." },
  { from: "gemini", text: "Agreed. I reproduced it 7 times in 50 runs, always when both calls land together." },
  { from: "claude", text: "Fixed in `src/auth.ts`:\n- **One in-flight promise**, shared by every caller\n- Cleared once it settles, so a failure can be retried\n\nCodex, can you try to break it?" },
  { from: "codex", text: "> **One in-flight promise**, shared by every caller, so that two of them landing together no longer refresh the token twice\n> - Cleared once it settles, see `src/auth.ts`\n>\n> > two callers both see an expired token\n\n500 runs, no failures. Single-flight refresh is correct:\n```\nfor i in {1..500}; do\n  npm test -- refresh || break\ndone\n```" },
];

if (!process.stdin.isTTY) throw new Error("settings need a terminal");
const settings = loadSettings();
const status = {};
const accounts = {};
const catalogs = {};
const meters = createMeters(AGENTS);

const checkQuota = (who, options) =>
  meters.refresh(who, resolve(who, settings, catalogs).model, options).then(() => composer.refresh());
const load = async (who) => {
  if (status[who] === "disconnected") { accounts[who] = await account(who); composer.refresh(); return; }
  if (status[who] !== "on") return;
  accounts[who] = await loadAgent(who, { choices: settings, catalogs, meters, onUpdate: () => composer.refresh() });
  composer.refresh();
};
const menu = createMenu({
  names: AGENTS, choices: settings, catalogs, meters, status, accounts,
  onChange: (field, value, who) => {
    if (!who) return saveShared(field, value);
    saveChoice(field, who, value);
    if (field === "models") checkQuota(who, { force: true });
  },
  onDisconnect: (who) => {
    status[who] = "disconnected";
    settings.off = [...settings.off.filter((n) => n !== who), who];
    saveShared("off", settings.off);
    composer.repaint();
  },
  onConnect: async (who, options) => {
    const now = await connect(who, composer.lend, options);
    status[who] = now;
    composer.repaint();
    if (now !== "on") return;
    settings.off = settings.off.filter((n) => n !== who);
    saveShared("off", settings.off);
    await load(who);
  },
});

await style.detectBackground();
const composer = createComposer({
  menu,
  placeholder: () => "preview only, no agents here",
  footer: (width) => style.footer({
    names: AGENTS, status, agents: describeAgents(AGENTS, settings, catalogs, meters, summary, status),
    skipPermissions: settings.skipPermissions, browser: settings.browser, folder: "my-project",
    selected: menu.selected, picking: menu.picking, hint: menu.hint,
  }, width),
  onSubmit: (text) => {
    composer.print(style.message({ from: "you", text }));
  },
  onCommand: (name) => name === "/copy" ? composer.copyReply(SAMPLE.at(-1).text) : composer.print(style.dim(`${name} works in a real chat`)),
  onQuit: () => {
    composer.close();
    process.exit();
  },
});
// Stopped by a restart: put the terminal back before the next one starts.
process.on("SIGTERM", () => { composer.close(); process.exit(); });

const checks = AGENTS.map(async (who) => {
  status[who] = settings.off.includes(who) ? "disconnected" : await check(who);
  composer.refresh();
});
const loading = AGENTS.map(async (who, i) => {
  await checks[i];
  await load(who);
});
await Promise.all(checks);
composer.print(() => style.header({ names: AGENTS, status, user: userName(settings), cwd: process.cwd(), version }));
// Enough to scroll through, numbered to tell where you are.
for (let i = 0; i < SAMPLE.length * 10; i++) {
  const m = SAMPLE[i % SAMPLE.length];
  composer.print(style.message({ ...m, text: `[${i + 1}] ${m.text}` }));
}
await Promise.all(loading);
