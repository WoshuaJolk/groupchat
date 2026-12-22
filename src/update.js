// Updating: install the latest release, then start again in the same terminal.
// A git checkout has nothing to install, so it just restarts into its own code.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const at = (file) => fileURLToPath(new URL(`../${file}`, import.meta.url));
export const { name, version } = JSON.parse(fs.readFileSync(at("package.json"), "utf8"));
const checkout = fs.existsSync(at(".git"));

export const isNewer = (a, b) => a.localeCompare(b, "en", { numeric: true }) > 0;

export async function updateAvailable() {
  if (checkout) return false;
  try {
    const reply = await fetch(`https://registry.npmjs.org/${name}/latest`, { signal: AbortSignal.timeout(3000) });
    return reply.ok && isNewer((await reply.json()).version, version);
  } catch {
    return false; // offline is fine
  }
}

export function install() {
  if (checkout) return true;
  // Into the folder it is already in: PREFIX/lib/node_modules/groupchat.sh
  const prefix = path.resolve(at(""), "../../..");
  return spawnSync("npm", ["install", "-g", "--prefix", prefix, `${name}@latest`, "--no-audit", "--no-fund"], { stdio: "inherit" }).status === 0;
}

// The first process stays and starts each new version in turn, so that updating
// over and over does not pile up processes. A later one only has to exit.
const AGAIN = 75, AGAIN_RESUMED = 76;
export function restart(args, resume) {
  let code = resume ? AGAIN_RESUMED : AGAIN;
  if (process.env.GROUPCHAT_CHILD) return code;
  while (code === AGAIN || code === AGAIN_RESUMED) {
    const run = [at("bin/groupchat"), ...args, ...(code === AGAIN_RESUMED ? ["--resume"] : [])];
    code = spawnSync(process.execPath, run, { stdio: "inherit", env: { ...process.env, GROUPCHAT_CHILD: "1" } }).status;
  }
  return code ?? 1;
}
