// One turn of an agent CLI. It writes to a log file and not to this process, so
// that it can outlive it: after an update, the new version reads on from there.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";

const WINDOWS = process.platform === "win32"; // which has no `tail` or process groups
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
// A process id can be used again, but not with the same start time.
const started = (pid) => spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).stdout?.trim() ?? "";

// Calls onLine with each line, and onEnd with an exit code (null if unknown).
function follow({ pid, log, at, onLine, onEnd }) {
  let rest = Buffer.alloc(0);
  const read = () => {
    let fd;
    try { fd = fs.openSync(log, "r"); } catch { return; }
    try {
      const chunk = Buffer.alloc(1 << 16);
      for (let n; (n = fs.readSync(fd, chunk, 0, chunk.length, at + rest.length)) > 0;) {
        rest = Buffer.concat([rest, chunk.subarray(0, n)]);
        for (let end; (end = rest.indexOf(10)) >= 0;) {
          const line = rest.toString("utf8", 0, end);
          rest = rest.subarray(end + 1);
          at += end + 1;
          onLine(line);
        }
      }
    } finally { fs.closeSync(fd); }
  };
  const timer = setInterval(read, 100);
  const turn = {
    pid,
    kill(signal) {
      if (WINDOWS) return void spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      try { process.kill(-pid, signal); } catch { /* already gone */ }
    },
    send: null,
    close() {},
    // Stop following, but let it run. adopt() takes what this returns.
    release() {
      turn.end = () => {};
      clearInterval(timer);
      return { pid, at, started: started(pid) };
    },
    end(code, error) {
      turn.end = () => {};
      clearInterval(timer);
      turn.close();
      read();
      onEnd(code, error);
    },
  };
  return turn;
}

// With `live` it is kept open for more input. That comes from a file, by way of
// `tail`, as a pipe from this process would close with it.
function feed(turn, { pid, input, kill = () => process.kill(pid, "SIGTERM") }) {
  const { kill: killTurn, release } = turn;
  turn.send = (line) => fs.appendFileSync(input, `${line}\n`);
  turn.close = () => {
    turn.send = null;
    turn.close = () => {};
    try { kill(); } catch { /* already gone */ }
  };
  turn.kill = (signal) => { killTurn(signal); turn.close(); };
  turn.release = () => ({ ...release(), ...(turn.send && { feeder: { pid, input, started: started(pid) } }) });
}

export function begin({ bin, args, stdin, live, log, onLine, onEnd, ...options }) {
  const files = [log, log.replace(/\.log$/, ".err")].map((f) => fs.openSync(f, "a"));
  const at = fs.fstatSync(files[0]).size;
  // In its own process group, so that kill() also reaches its shells.
  const input = log.replace(/\.log$/, ".in");
  let tail;
  if (live && !WINDOWS) {
    fs.writeFileSync(input, `${stdin}\n`);
    tail = spawn("tail", ["-n", "+1", "-f", input], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    tail.unref();
  }
  const child = spawn(bin, args, { ...options, detached: !WINDOWS, windowsHide: true, stdio: [tail?.stdout ?? "pipe", ...files] });
  tail?.stdout.destroy();
  files.forEach((f) => fs.closeSync(f));
  child.unref();
  child.stdin?.on("error", () => {}); // it may exit before reading it all
  if (live && WINDOWS) child.stdin.write(`${stdin}\n`);
  else child.stdin?.end(stdin);
  const turn = follow({ pid: child.pid, log, at, onLine, onEnd });
  if (tail) feed(turn, { pid: tail.pid, input });
  else if (live) {
    turn.send = (line) => child.stdin.write(`${line}\n`);
    turn.close = () => { turn.send = null; child.stdin.end(); };
  }
  child.on("error", (e) => turn.end(null, e.message));
  child.on("exit", (code) => turn.end(code));
  return turn;
}

export function adopt({ pid, at, started: then, feeder, log, onLine, onEnd }) {
  const turn = follow({ pid, log, at, onLine, onEnd: (...a) => { clearInterval(watch); onEnd(...a); } });
  const same = then && started(pid) === then;
  if (same && feeder && started(feeder.pid) === feeder.started) feed(turn, feeder);
  if (!same) turn.kill = () => {}; // someone else's by now
  const watch = setInterval(() => { if (!same || !alive(pid)) turn.end(null); }, 200);
  const release = turn.release;
  turn.release = () => { clearInterval(watch); return release(); };
  return turn;
}
