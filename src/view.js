// The conversation as rows of the screen, how far up it is scrolled, and what
// is selected in it. It stays on the latest message unless scrolled away.
import { highlight } from "./style.js";
import { joint, pick, widthOf, WORDS, wrapRows } from "./width.js";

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
  let held = null; // where on the screen the mouse has hold of its end

  const rowsFor = (entry, columns) => {
    if (typeof entry.text === "function") return wrapRows(entry.text(), columns);
    if (entry.columns !== columns) Object.assign(entry, { columns, rows: wrapRows(entry.text, columns) });
    return entry.rows;
  };
  // Where the words start: past the icon or margin, past the bars of a quote or
  // the indent of code, and past any other indent if the row only goes on from the one before.
  const margin = (row) => {
    const [ours, words] = row.includes(WORDS) ? row.split(WORDS) : ["", null];
    const plain = (words ?? row).replace(/\x1b\[[0-9;]*m/g, "");
    if (joint(row) !== "\n") return widthOf(ours) + plain.match(/^ */)[0].length;
    return words === null ? plain.match(/^[^\w\n] /)?.[0].length ?? 0 : widthOf(ours);
  };
  // The end of the selection is whatever is under the mouse, also as that scrolls by.
  const reach = () => {
    if (selection && held) selection.to = { row: Math.max(0, Math.min(top + Math.min(held.row, height - 1), rows.length - 1)), col: held.col };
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
      reach();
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
    select(row, col) { held = null; selection = row >= 0 && row < height && top + row < rows.length ? { from: { row: top + row, col }, to: null } : null; },
    extend(row, col) { held = { row, col }; reach(); },
    release() { held = null; },
    unselect() { selection = held = null; },
    // Which way to scroll for more to select: 1 for up, -1 for down, 0 for neither.
    // The mouse can't go above the top row, so there it has to come from another.
    get edge() {
      if (!selection?.to || !held) return 0;
      if (held.row >= height) return -1;
      return held.row <= 0 && selection.from.row !== selection.to.row ? 1 : 0;
    },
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
