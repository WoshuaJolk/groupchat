import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const script = path.join(import.meta.dirname, "../install.sh");

// Runs it in an empty home, with a stand-in for npm whose own folder is locked.
function install(shell, files = {}, input) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-"));
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(home, "locked"), { mode: 0o555 });
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  fs.writeFileSync(path.join(bin, "npm"), '#!/bin/sh\n[ "$1" = prefix ] && echo "$HOME/locked" && exit\necho "$*" >> "$HOME/npm-ran"\n', { mode: 0o755 });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(home, name), text);
  const r = spawnSync("/bin/sh", input === undefined ? [script] : [], { input, encoding: "utf8", env: { HOME: home, SHELL: shell, PATH: `${bin}:/usr/bin:/bin` } });
  const read = (name) => { try { return fs.readFileSync(path.join(home, name), "utf8"); } catch { return null; } };
  return { ...r, read, line: `export PATH="${home}/.local/bin:$PATH"` };
}

test("it installs into the home folder if npm's own is locked, and adds that to the PATH", () => {
  const r = install("/bin/zsh");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.read("npm-ran"), /^install -g --prefix \S+\/\.local groupchat\.sh@latest/);
  assert.ok(r.read(".zshrc").includes(r.line));
  assert.match(r.stdout, /open a new terminal window.*type:\n\n    groupchat\n\n$/);
});

test("bash keeps reading the profile it had", { skip: process.platform !== "darwin" }, () => {
  const had = install("/bin/bash", { ".profile": "export MINE=1\n" });
  assert.ok(had.read(".profile").includes(had.line));
  assert.equal(had.read(".bash_profile"), null);
  const none = install("/bin/bash");
  assert.ok(none.read(".bash_profile").includes(none.line));
});

test("fish gets it in a file that fish reads", () => {
  const r = install("/opt/homebrew/bin/fish");
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.read(".config/fish/config.fish").includes(r.line));
});

test("nothing runs if the download is cut short", () => {
  const text = fs.readFileSync(script, "utf8");
  const cut = text.slice(0, text.indexOf("npm install -g") + "npm install -g".length);
  assert.equal(install("/bin/zsh", {}, cut).read("npm-ran"), null);
  assert.match(install("/bin/zsh", {}, text).read("npm-ran"), /^install -g/);
});

test("an update goes where npm installed it, and nowhere if something else did", () => {
  const update = (folder, status) => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-")));
    const to = path.join(home, folder, "groupchat.sh");
    for (const f of ["bin", "src", "package.json"]) fs.cpSync(path.join(import.meta.dirname, "..", f), path.join(to, f), { recursive: true });
    fs.writeFileSync(path.join(home, "npm"), `#!/bin/sh\necho "$*" > "${home}/npm-ran"\nexit ${status}\n`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${home}:${process.env.PATH}`, NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent('globalThis.fetch = async () => Response.json({ version: "99.0.0" });')}` };
    delete env.GROUPCHAT_ROOM;
    const { stdout } = spawnSync(path.join(to, "bin/groupchat"), ["update"], { env, encoding: "utf8" });
    const ran = fs.existsSync(path.join(home, "npm-ran")) && fs.readFileSync(path.join(home, "npm-ran"), "utf8");
    return { stdout, ran, home };
  };
  const good = update("lib/node_modules", 0);
  assert.equal(good.stdout, "updated to 99.0.0\n");
  assert.ok(good.ran.startsWith(`install -g --prefix ${good.home} groupchat.sh@99.0.0`));
  assert.match(update("lib/node_modules", 1).stdout, /^couldn't update, still on \d/);
  const npx = update("_npx/1a2b/node_modules", 0);
  assert.match(npx.stdout, /^couldn't update, still on \d/);
  assert.equal(npx.ran, false);
});
