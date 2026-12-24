// The markdown agents tend to write, laid out for the terminal. Returns lines
// of runs: [{ text, bold, italic, code, quote, margin }]. Anything unrecognised
// stays as typed. A `margin` is ours: the bar of a quote, or the indent of code.
import { basename, isAbsolute } from "node:path";
import { cells, graphemes, widthOf } from "./width.js";

const INLINE = new RegExp([
  /(?<ticks>`+)(?<code>.+?)\k<ticks>(?!`)/,
  /\*\*(?<bold>\S|\S.*?\S)\*\*/,
  /(?<![\w*])\*(?<star>[^\s*]|[^\s*][^*]*[^\s*])\*(?![\w*])/,
  /(?<![\w_])_(?<under>[^\s_]|[^\s_][^_]*[^\s_])_(?![\w_])/,
  /\[(?<many>\d+ files(?: \d+)?)\]\(<[^>]+>(?: <[^>]+>)+\)/,
  /\[(?<label>[^\]]+)\]\((?:<(?<file>[^>]+)>|(?<url>[^\s)]+))\)/,
].map((r) => r.source).join("|"));

function inline(s, look = {}) {
  const m = s.match(INLINE);
  if (!m) return s ? [{ ...look, text: s }] : [];
  const { many, code, bold, star, under, label, file, url = file } = m.groups;
  const middle = many ? [{ ...look, code: true, text: many }]
    : code !== undefined ? [{ ...look, code: true, text: code }]
    : bold !== undefined ? inline(bold, { ...look, bold: true })
    : label !== undefined && isAbsolute(url) && label.startsWith(basename(url).replace(/[[\]]/g, "")) ? [{ ...look, code: true, text: label }]
    : label !== undefined ? [...inline(label, look), ...(label === url ? [] : [{ ...look, text: ` (${url})` }])]
    : inline(star ?? under, { ...look, italic: true });
  return [...(m.index ? [{ ...look, text: s.slice(0, m.index) }] : []), ...middle, ...inline(s.slice(m.index + m[0].length), look)];
}

// Break runs into lines at spaces, or mid-word when a word is too long to fit.
function wrap(runs, width) {
  const chars = runs.flatMap(({ text, ...look }) => graphemes(text).map((g) => ({ g, look })));
  const lines = [];
  let atSpace; // whether the line before was cut there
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
    lines.push(Object.assign(line.map(({ look, text }) => ({ ...look, text })), { atSpace }));
    atSpace = chars[0]?.g === " ";
    if (atSpace) chars.shift();
  }
  return lines.length ? lines : [[]];
}

// "| a | b |" -> ["a", "b"], leaving "\\|" and pipes in code alone.
const split = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, "")
  .match(/(?:\\.|`[^`]*`|[^|])+|(?<=\|)(?=\|)|^(?=\|)|(?<=\|)$/g)?.map((c) => c.trim().replaceAll("\\|", "|")) ?? [""];
const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const isTable = (lines, i) => lines[i].includes("|") && lines[i + 1]?.includes("|") && RULE.test(lines[i + 1])
  && split(lines[i]).length === split(lines[i + 1]).length;

const GAP = 3;
// Columns line up, and the widest give way if they do not all fit.
function table([head, rule, ...body], width) {
  const right = split(rule).map((c) => /^-+:$/.test(c));
  const rows = [head, ...body].map((line, i) => right.map((_, at) => inline(split(line)[at] ?? "", i ? {} : { bold: true })));
  if (!rows[0].flat().length) rows.shift();
  const size = (runs) => runs.reduce((n, r) => n + widthOf(r.text), 0);
  const wide = right.map((_, at) => Math.max(1, ...rows.map((r) => size(r[at]))));
  const room = width - GAP * (wide.length - 1);
  if (room < wide.length * 4) return null;
  while (wide.reduce((a, b) => a + b) > room) wide[wide.indexOf(Math.max(...wide))]--;
  return rows.flatMap((row) => {
    const cells = row.map((runs, at) => wrap(runs, wide[at]));
    return Array.from({ length: Math.max(...cells.map((c) => c.length)) }, (_, n) => {
      const line = [];
      cells.forEach((cell, at) => {
        const runs = cell[n] ?? [];
        const pad = { text: " ".repeat(Math.max(0, wide[at] - size(runs))) };
        line.push(...(at ? [{ text: " ".repeat(GAP) }] : []), ...(right[at] ? [pad, ...runs] : [...runs, pad]));
      });
      while (line.length && !line.at(-1).text.trim()) line.pop();
      return line.filter((r) => r.text);
    });
  });
}

// "> " or ">> ", but not ">= 3" or ">5". The part before it is the indent.
const QUOTE = /^(\s*)>(?=>*(?:\s|$)) ?/;
const BAR = "│ ";
const NARROW = 8; // no room to quote in; those stay as typed

// The quote that starts at line `i`, if any, as { indent, inner, end }.
function quoteAt(lines, i) {
  const indent = lines[i].match(QUOTE)?.[1];
  if (indent === undefined) return null;
  let end = i;
  while (lines[end]?.match(QUOTE)?.[1] === indent) end++;
  return { indent, inner: lines.slice(i, end).map((l) => l.replace(QUOTE, "")), end };
}
// What `line` does to the `fence` it is in, or null if it is not in one: the
// fence after it, or undefined if it is no mark.
function fenceAfter(line, fence) {
  const mark = line.match(/^\s*(```+|~~~+)/)?.[1];
  if (!mark || (fence && !(mark.startsWith(fence) && line.trim() === mark))) return undefined;
  return fence ? null : mark;
}

// The quotes and code blocks in a text, as [{ kind, text }], without their marks.
export function excerpts(text) {
  const out = [];
  const add = (kind, lines) => {
    const body = lines.join("\n").replace(/^(\s*\n)+|\s+$/g, "");
    if (body) out.push({ kind, text: body });
  };
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const fence = fenceAfter(lines[i], null);
    const quote = quoteAt(lines, i);
    if (fence) {
      const indent = lines[i].match(/^\s*/)[0].length;
      const start = ++i;
      while (i < lines.length && fenceAfter(lines[i], fence) === undefined) i++;
      add("code", lines.slice(start, i).map((l) => l.slice(Math.min(indent, l.match(/^\s*/)[0].length))));
    } else if (quote) {
      add("quote", unquote(quote.inner));
      i = quote.end - 1;
    }
  }
  return out;
}
// Also without the marks of quotes within it, except in code.
function unquote(lines) {
  let fence = null;
  return lines.map((line) => {
    const after = fenceAfter(line, fence);
    if (after !== undefined) fence = after;
    else if (!fence) while (QUOTE.test(line)) line = line.replace(QUOTE, "$1");
    return line;
  });
}

export function layout(text, width) {
  const out = [];
  let fence = null;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const after = fenceAfter(line, fence);
    if (after !== undefined) { fence = after; continue; }
    const quote = fence ? null : quoteAt(lines, i);
    const room = quote && width - quote.indent.length - BAR.length;
    if (quote && room >= NARROW) {
      // Laid out as a text of its own, next to a bar.
      for (const runs of layout(quote.inner.join("\n"), room)) {
        const before = [{ text: quote.indent }, { text: BAR, margin: true }].filter((r) => r.text);
        out.push(Object.assign([...before, ...runs.map((r) => ({ ...r, quote: true }))], { atSpace: runs.atSpace }));
      }
      i = quote.end - 1;
      continue;
    }
    if (!fence && isTable(lines, i)) {
      let end = i + 2;
      while (lines[end]?.includes("|")) end++;
      const rows = table(lines.slice(i, end), width);
      if (rows) { out.push(...rows); i = end - 1; continue; }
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
    wrap(body, width - pad.length).forEach((runs, n) => out.push(Object.assign([{ text: n ? pad : lead, ...(fence && { margin: true }) }, ...runs].filter((r) => r.text), { atSpace: runs.atSpace })));
  }
  return out;
}
