// The markdown agents tend to write, laid out for the terminal. Returns lines
// of runs: [{ text, bold, italic, code }]. Anything unrecognised stays as typed.
import { cells, graphemes, widthOf } from "./width.js";

const INLINE = new RegExp([
  /(?<ticks>`+)(?<code>.+?)\k<ticks>(?!`)/,
  /\*\*(?<bold>\S|\S.*?\S)\*\*/,
  /(?<![\w*])\*(?<star>[^\s*]|[^\s*][^*]*[^\s*])\*(?![\w*])/,
  /(?<![\w_])_(?<under>[^\s_]|[^\s_][^_]*[^\s_])_(?![\w_])/,
  /\[(?<label>[^\]]+)\]\((?<url>[^\s)]+)\)/,
].map((r) => r.source).join("|"));

function inline(s, look = {}) {
  const m = s.match(INLINE);
  if (!m) return s ? [{ ...look, text: s }] : [];
  const { code, bold, star, under, label, url } = m.groups;
  const middle = code !== undefined ? [{ ...look, code: true, text: code }]
    : bold !== undefined ? inline(bold, { ...look, bold: true })
    : label !== undefined ? [...inline(label, look), ...(label === url ? [] : [{ ...look, text: ` (${url})` }])]
    : inline(star ?? under, { ...look, italic: true });
  return [...(m.index ? [{ ...look, text: s.slice(0, m.index) }] : []), ...middle, ...inline(s.slice(m.index + m[0].length), look)];
}

// Break runs into lines at spaces, or mid-word when a word is too long to fit.
function wrap(runs, width) {
  const chars = runs.flatMap(({ text, ...look }) => graphemes(text).map((g) => ({ g, look })));
  const lines = [];
  while (chars.length) {
    let used = 0, fits = 0;
    while (fits < chars.length && used + cells(chars[fits].g) <= width) used += cells(chars[fits++].g);
    let cut = Math.max(fits, 1);
    if (cut < chars.length) {
      const space = chars.slice(0, cut + 1).findLastIndex((c) => c.g === " ");
      if (space > cut / 2) cut = space;
    }
    const line = [];
    for (const { g, look } of chars.splice(0, cut)) {
      if (line.at(-1)?.look === look) line.at(-1).text += g;
      else line.push({ look, text: g });
    }
    lines.push(line.map(({ look, text }) => ({ ...look, text })));
    if (chars[0]?.g === " ") chars.shift();
  }
  return lines.length ? lines : [[]];
}

export function layout(text, width) {
  const out = [];
  let fence = null;
  for (const line of text.split("\n")) {
    const mark = line.match(/^\s*(```+|~~~+)/)?.[1];
    if (mark && (!fence || (mark.startsWith(fence) && line.trim() === mark))) {
      fence = fence ? null : mark;
      continue;
    }
    // Wrapped lines hang under the text, past any bullet or number.
    let lead = "", body;
    const item = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    const heading = line.match(/^#{1,6}\s+(.*?)\s*#*$/);
    if (fence) [lead, body] = line ? ["  ", [{ text: line, code: true }]] : ["", []];
    else if (item) [lead, body] = [`${item[1]}${/\d/.test(item[2]) ? item[2] : "•"} `, inline(item[3])];
    else if (heading) body = inline(heading[1], { bold: true });
    else [lead, body] = [line.match(/^\s*/)[0], inline(line.trimStart())];
    if (widthOf(lead) > width / 2) lead = "";
    const pad = " ".repeat(widthOf(lead));
    wrap(body, width - pad.length).forEach((runs, i) => out.push([{ text: i ? pad : lead }, ...runs].filter((r) => r.text)));
  }
  return out;
}
