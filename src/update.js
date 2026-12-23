// Updating: install the latest release, then start again in the same terminal.
// A git checkout has nothing to install, so it just restarts into its own code.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const at = (file) => fileURLToPath(new URL(`../${file}`, import.meta.url));
export const { name, version } = JSON.parse(fs.readFileSync(at("package.json"), "utf8"));
const checkout = fs.existsSync(at(".git"));

export const isNewer = (a, b) => a.localeCompare(b, "en", { numeric: true }) > 0;

// The newest release, or null if that cannot be told, as when offline.
async function newest() {
  try {
    const reply = await fetch(`https://registry.npmjs.org/${name}/latest`, { signal: AbortSignal.timeout(3000) });
    return reply.ok ? (await reply.json()).version : null;
  } catch {
    return null;
  }
}

export async function updateAvailable() {
  if (checkout) return false;
  const latest = await newest();
  return Boolean(latest) && isNewer(latest, version);
}

// How to update the copy in this folder: what to run, or only what to tell the
// user to. Null if it was not installed to stay, as with npx.
export function updater(folder, latest) {
  const up = (n) => path.resolve(folder, "../".repeat(n));
  // npm and Bun put the new version into the folder it is already in.
  if (folder === path.join(up(3), "lib/node_modules", name)) {
    return { run: ["npm", "install", "-g", "--prefix", up(3), `${name}@${latest}`, "--no-audit", "--no-fund"] };
  }
  if (folder === path.join(up(4), "install/global/node_modules", name)) {
    return { run: ["bun", "add", "-g", `${name}@${latest}`], env: { BUN_INSTALL: up(4) }, tell: `bun add -g ${name}@latest` };
  }
  // pnpm gives each version its own, so starting again here would bring back the old one.
  if (/[/\\]\.?pnpm[/\\]/.test(folder)) return { tell: `pnpm add -g ${name}@latest` };
  return null;
}

// Resolves with what came of it, in a few words.
export async function install() {
  const failed = `couldn't update, still on ${version}`;
  if (checkout) return "updated";
  const latest = await newest();
  if (!latest) return failed;
  if (!isNewer(latest, version)) return `${version} is the latest`;
  const { run, env, tell } = updater(path.resolve(at("")), latest) ?? {};
  if (run && spawnSync(run[0], run.slice(1), { stdio: "ignore", env: { ...process.env, ...env } }).status === 0) return `updated to ${latest}`;
  return tell ? `update with: ${tell}` : failed;
}

// The first process stays and starts each new version in turn, so that updating
// over and over does not pile up processes. A later one only has to exit.
// It does not block, or agents it started would stay around as zombies.
const AGAIN = 75, AGAIN_RESUMED = 76;
// Whether the next version will be told that the screen is still up. A first
// process from before that was possible cannot.
export const canStay = [undefined, "2"].includes(process.env.GROUPCHAT_CHILD);
export async function restart(args, resume) {
  let code = resume ? AGAIN_RESUMED : AGAIN;
  if (process.env.GROUPCHAT_CHILD) return code;
  for (const signal of ["SIGINT", "SIGTERM"]) process.removeAllListeners(signal).on(signal, () => {});
  while (code === AGAIN || code === AGAIN_RESUMED) {
    const run = [at("bin/groupchat"), ...args, ...(code === AGAIN_RESUMED ? ["--resume"] : [])];
    const next = spawn(process.execPath, run, { stdio: "inherit", env: { ...process.env, GROUPCHAT_CHILD: "2", GROUPCHAT_SCREEN: code === AGAIN_RESUMED ? "1" : "" } });
    code = await new Promise((resolve) => next.on("error", () => resolve(1)).on("exit", resolve));
  }
  return code ?? 1;
}
