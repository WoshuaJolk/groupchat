// The conversation as rows of the screen, how far up it is scrolled, and what
// is selected in it. It stays on the latest message unless scrolled away.
import { highlight } from "./style.js";
import { joint, pick, wrapRows } from "./width.js";

const MAX_HISTORY = 5000;

export function createView() {
  const printed = []; // { text, columns, rows }; text can be a function, for what may change
  let up = 0; // rows scrolled up from the latest
  let unseen = 0; // how many came in since
  let top = 0; // the first row showing
  let height = 0;
  let lastColumns = 0;
  let rows = [];
  let selection = null; // { from, to }, each { row, col }

  const rowsFor = (entry, columns) => {
    if (typeof entry.text === "function") return wrapRows(entry.text(), columns);
    if (entry.columns !== columns) Object.assign(entry, { columns, rows: wrapRows(entry.text, columns) });
    return entry.rows;
  };
  // Where the words start: past the icon or margin, and past the indent if the
  // row only goes on from the one before.
  const margin = (row) => {
    const plain = row.replace(/\x1b\[[0-9;]*m/g, "");
    return joint(row) === "\n" ? plain.match(/^[^\w\n] /)?.[0].length ?? 0 : plain.match(/^ */)[0].length;
  };
  // The selected cells of a row, if any, as [from, to].
  const selected = (row) => {
    if (!selection?.to) return null;
    const { from, to } = selection;
    const [a, b] = from.row < to.row || (from.row === to.row && from.col <= to.col) ? [from, to] : [to, from];
    if (row < a.row || row > b.row) return null;
    return [Math.max(margin(rows[row]), row === a.row ? a.col : 0), row === b.row ? b.col + 1 : Infinity];
  };

  return {
    get away() { return up > 0; },
    get unseen() { return unseen; },
    get top() { return top; },
    add(text, columns) {
      const entry = { text };
      printed.push(entry);
      if (printed.length > MAX_HISTORY) { printed.shift(); selection = null; }
      if (up) { up += rowsFor(entry, columns).length; unseen++; }
    },
    // What to show in `space` rows: never more than that, but maybe fewer.
    show(columns, space) {
      if (columns !== lastColumns) { lastColumns = columns; selection = null; }
      rows = printed.flatMap((entry) => rowsFor(entry, columns));
      height = Math.max(0, space);
      const most = Math.max(0, rows.length - height);
      up = Math.min(up, most);
      if (!up) unseen = 0;
      top = most - up;
      return rows.slice(top, top + height).map((row, i) => {
        const range = selected(top + i);
        return range ? pick(row, ...range, highlight()).row : row;
      });
    },
    all: (columns) => printed.flatMap((entry) => rowsFor(entry, columns)),
    scroll(by) { up = Math.max(0, up + by); },
    page: () => Math.max(1, height - 2),
    latest() { up = 0; },
    // `row` and `col` are of the screen, from 0.
    select(row, col) { selection = row >= 0 && row < height && top + row < rows.length ? { from: { row: top + row, col }, to: null } : null; },
    extend(row, col) { if (selection) selection.to = { row: Math.max(0, Math.min(top + Math.min(row, height - 1), rows.length - 1)), col }; },
    unselect() { selection = null; },
    get selection() {
      if (!selection?.to) return "";
      let text = null;
      rows.forEach((row, i) => {
        const range = selected(i);
        if (range) text = (text === null ? "" : text + joint(row)) + pick(row, ...range).text.trimEnd();
      });
      return text ?? "";
    },
  };
}
