// Background jobs, for agents whose own end with their turn. An agent's shell
// starts one, so that it is under the same restrictions, but it outlives that.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const folder = (room) => path.join(room.dir, "jobs");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

export function startJob(room, who, command) {
  fs.mkdirSync(folder(room), { recursive: true });
  const id = `${who}-${Date.now()}`;
  const output = path.join(folder(room), `${id}.txt`);
  const script = 'sh -c "$1" > "$2" 2>&1; groupchat ended "$3" "$?"';
  const child = spawn("sh", ["-c", script, "groupchat-job", command, output, id], { detached: true, stdio: "ignore" });
  child.unref();
  const file = path.join(folder(room), `${id}.json`);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify({ who, command, output, pid: child.pid, at: Date.now() }));
  fs.renameSync(`${file}.tmp`, file);
  return output;
}

export async function endJob(room, id, code) {
  const file = path.join(folder(room), `${id}.json`);
  for (let i = 0; i < 40 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 50));
  const { who, command, output } = read(file);
  room.post("room", `Your job finished with exit code ${code}: ${command}\nIts output is in ${output}`, { kind: "job", to: who });
  fs.rmSync(file);
}

export function jobs(room, who) {
  let names = [];
  try { names = fs.readdirSync(folder(room)).filter((n) => n.endsWith(".json")); } catch { /* there were none */ }
  return names.flatMap((n) => {
    const file = path.join(folder(room), n);
    try { return [{ file, ...read(file) }]; } catch { return []; } // it has just ended
  }).filter((job) => !who || job.who === who);
}

export function killJobs(room, who) {
  const own = jobs(room, who).filter(({ file, pid, at }) => {
    fs.rmSync(file, { force: true });
    // Make sure that the process id has not been used again since.
    const started = Date.parse(spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } }).stdout);
    return Math.abs(started - at) < 5000;
  });
  const kill = () => { for (const { pid } of own) try { process.kill(-pid, "SIGTERM"); } catch { /* already gone */ } };
  kill();
  if (!own.length) return;
  // One that had only just begun may have been starting its command.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
  kill();
}
