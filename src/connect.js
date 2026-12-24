// Whether each agent can take part, and setting up the ones that cannot.
// Disconnecting only leaves the chats; nobody is signed out of an account until
// they sign in to another.
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { AGENTS } from "./agents.js";
import { askCodex, run } from "./ask.js";

// Where installers put things, which a terminal may not know about yet.
const LOCAL_BIN = path.join(os.homedir(), ".local/bin");
if (!(process.env.PATH ?? "").split(path.delimiter).includes(LOCAL_BIN)) process.env.PATH += path.delimiter + LOCAL_BIN;
const GROK_BIN = path.join(process.env.GROK_HOME || path.join(os.homedir(), ".grok"), "bin");
if (!process.env.PATH.split(path.delimiter).includes(GROK_BIN)) process.env.PATH += path.delimiter + GROK_BIN;
const WINDOWS = process.platform === "win32";
if (WINDOWS) for (const dir of ["Programs/OpenAI/Codex/bin", "agy/bin"]) process.env.PATH += path.delimiter + path.join(process.env.LOCALAPPDATA, dir);

// The makers' own installers, which only touch the home folder.
const ACCOUNT = {
  codex: { status: ["login", "status"], login: ["login"], install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh" },
  claude: { status: ["auth", "status"], login: ["auth", "login"], install: "curl -fsSL https://claude.ai/install.sh | bash" },
  gemini: { status: ["login", "--status"], login: ["login"], logout: ["logout"], install: "curl -fsSL https://antigravity.google/cli/install.sh | bash" },
  // Grok has no status command, but says it before listing its models.
  grok: { status: ["models"], signedOut: /^You are not authenticated/m, login: ["login"], install: "curl -fsSL https://x.ai/cli/install.sh | bash" },
};
const WINDOWS_INSTALL = { codex: "https://chatgpt.com/codex/install.ps1", claude: "https://claude.ai/install.ps1", gemini: "https://antigravity.google/cli/install.ps1", grok: "https://x.ai/cli/install.ps1" };
export const installCommand = (name) => (WINDOWS ? `powershell -ExecutionPolicy ByPass -c "irm ${WINDOWS_INSTALL[name]} | iex"` : ACCOUNT[name].install);

const EMAIL_FROM_STATUS = {
  claude: (out) => JSON.parse(out).email,
  gemini: (out) => out.match(/\S+@[\w.-]*\w/)?.[0],
};
const EMAIL_TTL = 5000;
const seenEmail = {};

// "on", "signed out" or "not installed". If a CLI cannot say, let it try.
export async function check(name) {
  delete seenEmail[name];
  try {
    const out = await run(AGENTS[name].bin, ACCOUNT[name].status);
    if (ACCOUNT[name].signedOut?.test(out)) return "signed out";
    if (EMAIL_FROM_STATUS[name]) {
      try {
        const email = EMAIL_FROM_STATUS[name](out);
        if (email) seenEmail[name] = { email, at: Date.now() };
      } catch { /* ignore unparseable status output */ }
    }
  } catch (e) {
    if (e.code === "ENOENT") return "not installed";
    if (e.code === 1) return "signed out";
  }
  return "on";
}

// The email of the account a CLI is signed in to, or null if it cannot say.
const EMAIL = {
  codex: async () => (await askCodex("account/read", {}))?.account?.email,
  claude: async () => EMAIL_FROM_STATUS.claude(await run("claude", ACCOUNT.claude.status)),
  gemini: async () => EMAIL_FROM_STATUS.gemini(await run("agy", ACCOUNT.gemini.status)),
  grok: async () => null, // it does not say
};
export async function account(name) {
  const cached = seenEmail[name];
  delete seenEmail[name];
  if (cached && Date.now() - cached.at < EMAIL_TTL) return cached.email;
  try { return await EMAIL[name]() ?? null; } catch { return null; }
}

const inTerminal = (command, args, options) => new Promise((resolve) => {
  spawn(command, args, { stdio: "inherit", ...options }).on("error", resolve).on("close", resolve);
});

// Installs the CLI if need be, then runs its own sign-in if need be. `lend`
// hands over the terminal for as long as that takes. With `another` it signs in
// even if it already is. Resolves with check(), or "disconnected" if given up.
export async function connect(name, lend, { another = false } = {}) {
  let now = await check(name);
  if (now === "on" && !another) return now;
  let failed = false;
  await lend(async () => {
    if (now === "not installed") {
      console.log(`$ ${installCommand(name)}\n`);
      await inTerminal(installCommand(name), [], {
        shell: true, env: { ...process.env, CODEX_NON_INTERACTIVE: "1" }, // or it offers to start Codex
      });
      now = await check(name);
      if (now === "not installed") {
        console.log("\nThat did not work. Press enter to go back.");
        await new Promise((resolve) => process.stdin.resume().once("data", resolve));
        process.stdin.pause();
      }
    }
    const { login, logout } = ACCOUNT[name];
    // Or it might take the account it has for an answer.
    if (now === "on" && logout) await inTerminal(AGENTS[name].bin, logout);
    if (now !== "not installed") failed = Boolean(await inTerminal(AGENTS[name].bin, login));
  });
  now = await check(name);
  return now === "on" && another && failed ? "disconnected" : now;
}
