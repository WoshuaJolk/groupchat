// Files dropped on the composer, and long pastes. A terminal pastes the paths of
// files, quoted for a shell, and they show as [name] until the message is sent.
// Text that would fill the composer shows as [Pasted 12 lines].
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
function keep(file) {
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

const LONG = { lines: 8, characters: 1000 }; // more than this is not shown
const MANY = 4; // dropped together, this many share a label
const link = (file) => (/[\s()]/.test(file) ? `<${file}>` : file);

const long = (text) => {
  const lines = text.replace(/\n$/, "").split("\n").length;
  return lines > LONG.lines ? `${lines} lines` : text.length > LONG.characters ? `${text.length} characters` : "";
};

export function createFiles() {
  const known = new Map(); // "[name]" -> { dropped, files } or, for text, { dropped }
  const all = () => new RegExp([...known.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") || "$^", "g");
  const add = (name, files, dropped = files.join("\n")) => {
    const same = (label) => known.get(label).dropped === dropped;
    let label = `[${name}]`;
    for (let n = 2; known.has(label) && !same(label); n++) label = `[${name} ${n}]`;
    if (!known.has(label)) known.set(label, { dropped, files: files?.map(keep) });
    return `${label} `;
  };
  return {
    // What to show for pasted text: the text itself, unless it is files or long.
    drop(text) {
      const files = pathsIn(text);
      if (files.length >= MANY) return add(`${files.length} files`, files);
      return files.map((f) => add(path.basename(f).replace(/[[\]]/g, ""), [f])).join("") || (long(text) ? add(`Pasted ${long(text)}`, null, text) : text);
    },
    // Files become markdown links, which tell the agents where they are. Pasted
    // text goes back in, on lines of its own, unless it is `brief`.
    expand: (text, { brief = false } = {}) => text.replace(all(), (label, at) => {
      const { files, dropped } = known.get(label);
      if (!files && brief) return label;
      if (!files) return `${/(^|\n)[ ]*$/.test(text.slice(0, at)) ? "" : "\n"}${dropped.replace(/\n$/, "")}${/^[ ]*(\n|$)/.test(text.slice(at + label.length)) ? "" : "\n"}`;
      return `${label}(${files.length > 1 ? files.map((f) => `<${f}>`).join(" ") : link(files[0])})`;
    }),
    paint: (text, color) => text.replace(all(), (label) => color(label)),
    endOf: (text) => [...known.keys()].find((label) => text.endsWith(label))?.length ?? 0,
  };
}
