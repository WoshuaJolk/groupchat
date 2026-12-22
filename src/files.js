// Files dropped on the composer. A terminal pastes their paths, quoted for a
// shell, and they show as [name] until the message is sent.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WORD = /(?:'[^']*'|"[^"]*"|\\.|[^\s'"\\])+/g;
const unquote = (word) => word.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, a, b, c) => a ?? b ?? c);
const exists = (file) => path.isAbsolute(file) && fs.existsSync(file);

// The paths in some pasted text, or [] if it is anything else.
export function pathsIn(text) {
  const whole = text.trim();
  if (!/^(["']?[/~]|file:)/.test(whole)) return [];
  if (whole.length > 1 && exists(whole)) return [whole];
  const paths = (whole.match(WORD) ?? []).map((word) => {
    const s = unquote(word);
    try { return s.startsWith("file:") ? fileURLToPath(s) : s.replace(/^~(?=\/)/, os.homedir()); } catch { return s; }
  });
  return paths.every((p) => p.length > 1 && exists(p)) ? paths : [];
}

// A screenshot dragged from the corner of the screen is gone moments later.
export function keep(file) {
  try {
    const temporary = fs.realpathSync(file).startsWith(fs.realpathSync(os.tmpdir()) + path.sep);
    if (!temporary || !fs.statSync(file).isFile()) return file;
    const copy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "groupchat-")), path.basename(file));
    fs.copyFileSync(file, copy);
    return copy;
  } catch {
    return file;
  }
}

const MANY = 4; // dropped together, this many share a label
const link = (file) => (/[\s()]/.test(file) ? `<${file}>` : file);

export function createFiles() {
  const known = new Map(); // "[name]" -> paths
  const all = () => new RegExp([...known.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") || "$^", "g");
  const add = (name, files) => {
    const same = (label) => known.get(label).dropped === files.join("\n");
    let label = `[${name}]`;
    for (let n = 2; known.has(label) && !same(label); n++) label = `[${name} ${n}]`;
    if (!known.has(label)) known.set(label, { dropped: files.join("\n"), files: files.map(keep) });
    return `${label} `;
  };
  return {
    // What to show for pasted text: the text itself, unless it is files.
    drop(text) {
      const files = pathsIn(text);
      if (files.length >= MANY) return add(`${files.length} files`, files);
      return files.map((f) => add(path.basename(f).replace(/[[\]]/g, ""), [f])).join("") || text;
    },
    // Markdown links, which tell the agents where they are.
    expand: (text) => text.replace(all(), (label) => {
      const { files } = known.get(label);
      return `${label}(${files.length > 1 ? files.map((f) => `<${f}>`).join(" ") : link(files[0])})`;
    }),
    paint: (text, color) => text.replace(all(), (label) => color(label)),
    endOf: (text) => [...known.keys()].find((label) => text.endsWith(label))?.length ?? 0,
  };
}
