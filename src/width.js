// How much room text takes up in the terminal.
const segmenter = new Intl.Segmenter();
const WIDE = /\p{Emoji_Presentation}|\ufe0f|[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}]/u;

export const graphemes = (s) => [...segmenter.segment(s)].map((g) => g.segment);
export const cells = (g) => (WIDE.test(g) ? 2 : 1);
export const widthOf = (s) => graphemes(s.replace(/\x1b\[[0-9;]*m/g, "")).reduce((n, g) => n + cells(g), 0);

const SGR = /(\x1b\[[0-9;]*m)/;
// Text cut into rows of the terminal, each starting in the style it is cut in.
export function wrapRows(text, columns) {
  const rows = [];
  let row = "", style = "", used = 0;
  const next = () => { rows.push(row); row = style; used = 0; };
  for (const part of text.split(SGR)) {
    if (SGR.test(part)) {
      if (![AT_SPACE, IN_WORD, WORDS].includes(part)) style = /\[0?m$/.test(part) ? "" : style + part;
      row += part;
    } else for (const g of graphemes(part)) {
      if (g === "\n" || g === "\r\n") { next(); continue; }
      if (used > 0 && used + cells(g) > columns) next();
      row += g;
      used += cells(g);
    }
  }
  rows.push(row);
  return rows;
}
// The part of a row from cell `from` up to `to`, as { row, text }: the row with
// that part highlighted, and the part as plain text.
export function pick(row, from, to, [start, stop] = ["\x1b[7m", "\x1b[27m"]) {
  let out = "", text = "", at = 0, on = false;
  for (const part of row.split(SGR)) {
    if (SGR.test(part)) { out += part + (on ? start : ""); continue; }
    for (const g of graphemes(part)) {
      const w = cells(g);
      const inside = at + w > from && at < to;
      if (inside !== on) { out += inside ? start : stop; on = inside; }
      if (inside) text += g;
      out += g;
      at += w;
    }
  }
  return { row: out + (on ? stop : ""), text };
}

// Marks a row that goes on from the one before, which was only wrapped to fit:
// at a space, or in the middle of a long word. They do nothing on the screen.
const AT_SPACE = "\x1b[28m", IN_WORD = "\x1b[28;28m";
// Likewise, marks where the words start in a row of a quote or of code.
export const WORDS = "\x1b[28;28;28m";
export const goesOn = (atSpace) => (atSpace ? AT_SPACE : IN_WORD);
export const joint = (row) => (row.includes(AT_SPACE) ? " " : row.includes(IN_WORD) ? "" : "\n");

// Plain or ANSI-styled text shortened to at most `width` cells, with "…" if cut.
export function clip(text, width) {
  if (width <= 0) return "";
  if (widthOf(text) <= width) return text;
  if (width === 1) return "…";
  let out = "", used = 0, styled = false;
  for (const part of text.split(SGR)) {
    if (SGR.test(part)) { out += part; styled = !/\[0?m$/.test(part); continue; }
    for (const g of graphemes(part)) {
      const w = cells(g);
      if (used + w >= width) return `${out}…${styled ? "\x1b[0m" : ""}`;
      out += g;
      used += w;
    }
  }
  return out;
}
