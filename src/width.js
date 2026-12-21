// How much room text takes up in the terminal.
const segmenter = new Intl.Segmenter();
const WIDE = /\p{Emoji_Presentation}|\ufe0f|[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\u{20000}-\u{3fffd}]/u;

export const graphemes = (s) => [...segmenter.segment(s)].map((g) => g.segment);
export const cells = (g) => (WIDE.test(g) ? 2 : 1);
export const widthOf = (s) => graphemes(s.replace(/\x1b\[[0-9;]*m/g, "")).reduce((n, g) => n + cells(g), 0);
export const rowsOf = (s, columns) =>
  s.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(widthOf(line) / columns)), 0);
