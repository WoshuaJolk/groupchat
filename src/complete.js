// What tab fills in: who to call on after an "@", or else a file or folder.
// Both give { from, options }, where `from` is where in the text the part to
// replace starts and an option is { label, note, text }, or null if nothing fits.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// `people` is [{ label: "@gemini", note }]. Nothing for a name that is complete.
export function namesFor(before, people) {
  const typed = before.match(/(?<![\w@./])@[\w.-]*$/)?.[0].toLowerCase();
  if (!typed || people.some((p) => p.label === typed)) return null;
  const options = people.filter((p) => p.label.startsWith(typed)).map((p) => ({ ...p, text: `${p.label} ` }));
  return options.length ? { from: before.length - typed.length, options } : null;
}

const MAX_WORDS = 8; // that a path with spaces in it may have
const SLASH = process.platform === "win32" ? /[/\\]/g : /\//g;
const isFolder = (file) => { try { return fs.statSync(file).isDirectory(); } catch { return false; } };

export function pathsFor(before, cwd) {
  const line = before.slice(before.lastIndexOf("\n") + 1);
  const words = [...line.matchAll(/(?<!\S)\S/g)].map((m) => m.index).slice(-MAX_WORDS);
  // The longest that is there, as a name can have spaces in it.
  for (const at of words) {
    const typed = line.slice(at).replace(/^["'@]/, "");
    if (!typed) continue;
    const cut = ([...typed.matchAll(SLASH)].at(-1)?.index ?? -1) + 1;
    const part = typed.slice(cut);
    const folder = path.resolve(cwd, typed.slice(0, cut).replace(/^~(?=[/\\])/, () => os.homedir()));
    let all;
    try { all = fs.readdirSync(folder).sort(); } catch { continue; }
    all = all.filter((name) => (part.startsWith(".") || !name.startsWith(".")) && !/[\x00-\x1f\x7f-\x9f]/.test(name));
    const exact = all.filter((name) => name.startsWith(part));
    const fits = exact.length ? exact : all.filter((name) => name.toLowerCase().startsWith(part.toLowerCase()));
    if (!fits.length) continue;
    const options = fits.map((name) => (isFolder(path.join(folder, name)) ? { label: `${name}/`, text: `${name}/` } : { label: name, text: `${name} ` }));
    return { from: before.length - part.length, options };
  }
  return null;
}

// How far all the options agree.
export function shared(options) {
  let [{ label }] = options;
  for (const o of options) while (!o.label.startsWith(label)) label = [...label].slice(0, -1).join("");
  return label;
}
