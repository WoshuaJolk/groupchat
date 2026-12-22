// The user's own Chrome, as an agent's CLI sees it: a tool server that only
// passes everything on to the one the agents share (see shared.js).
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";

const [socket, owner, who, ...server] = process.argv.slice(2);
let tries = 0;

function connect() {
  const link = net.connect(socket);
  link.on("connect", () => {
    link.write(`${JSON.stringify({ who })}\n`);
    process.stdin.pipe(link);
    link.pipe(process.stdout);
    link.on("close", () => process.exit());
  });
  link.on("error", () => {
    if (link.bytesWritten || tries > 100) process.exit(1);
    if (!tries++) spawn(process.execPath, [path.join(import.meta.dirname, "shared.js"), socket, owner, ...server], { detached: true, stdio: "ignore" }).unref();
    setTimeout(connect, 100);
  });
}
connect();
