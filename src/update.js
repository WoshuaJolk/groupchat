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

// Resolves with what came of it, in a few words.
export async function install() {
  const failed = `couldn't update, still on ${version}`;
  if (checkout) return "updated";
  const latest = await newest();
  if (!latest) return failed;
  if (!isNewer(latest, version)) return `${version} is the latest`;
  // Into the folder it is already in: PREFIX/lib/node_modules/groupchat.sh
  const prefix = path.resolve(at(""), "../../..");
  if (path.resolve(at("")) !== path.join(prefix, "lib/node_modules", name)) return failed; // as with npx
  const { status } = spawnSync("npm", ["install", "-g", "--prefix", prefix, `${name}@${latest}`, "--no-audit", "--no-fund"], { stdio: "ignore" });
  return status === 0 ? `updated to ${latest}` : failed;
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
