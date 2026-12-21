// Runs the settings window, restarting it in place whenever the code changes.
import { spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const ui = fileURLToPath(new URL("./playground-ui.js", import.meta.url));
let child = null;
let restarting = false;

function start() {
  restarting = false;
  child = spawn(process.execPath, [ui], { stdio: "inherit" });
  child.on("exit", (code) => {
    child = null;
    if (restarting) start();
    else if (code === 0) process.exit();
    else console.log("\nsettings crashed; waiting for the next code change (ctrl-c to quit)");
  });
}

let timer;
for (const dir of ["../src", "../dev"]) {
  fs.watch(new URL(dir, import.meta.url), (_, file) => {
    if (!file?.endsWith(".js")) return; // the window itself writes theme.json
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!child) return start();
      restarting = true;
      child.kill();
    }, 200);
  });
}
start();
