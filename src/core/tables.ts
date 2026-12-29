/** How a table that is wider than the page can fit in it. */
export interface TableFit {
  /** Position of the table in the document. */
  index: number;
  /** Size of its text, relative to the text around it. */
  size: number;
  /** Its words fit in a single line. */
  keepWords: boolean;
  /** Positions, among all the cells of the document, of the ones with words that may be split. */
  longCells: number[];
}

/** Longer words may be split, or a single address would make all the text of its table tiny. */
export const SHORT_WORD = 12;

const TABLE_OR_CELL = /<(table|t[dh])(?=[ >])/g;
const TABLE_OR_IMAGE = /<table(?=[ >])|<\/table>| src="data:[^"]*"/g;

/**
 * Numbers the tables and the cells of sanitized HTML, to measure them. The images outside tables are
 * left out, because they may be large and do not change the tables.
 */
export function numberTables(html: string): string {
  let depth = 0;
  const light = html.replace(TABLE_OR_IMAGE, (found) => {
    if (found === "<table") depth++;
    else if (found === "</table>") depth--;
    else if (!depth) return "";
    return found;
  });
  let tables = 0;
  let cells = 0;
  return light.replace(TABLE_OR_CELL, (tag, name: string) =>
    name === "table" ? `${tag} data-table="${tables++}"` : `${tag} data-cell="${cells++}"`,
  );
}

/**
 * Chromium shrinks the whole document when a table is wider than the page, and clips it if that is not
 * enough. This takes padding from those tables, and then makes only their text smaller.
 */
export function fitTables(html: string, fits: TableFit[]): string {
  const byIndex = new Map(fits.map((fit) => [fit.index, fit]));
  const longCells = new Set(fits.flatMap((fit) => fit.longCells));
  let tables = 0;
  let cells = 0;
  return html.replace(TABLE_OR_CELL, (tag, name: string) => {
    if (name !== "table") return longCells.has(cells++) ? `${tag} class="long-words"` : tag;
    const fit = byIndex.get(tables++);
    if (!fit) return tag;
    const size = fit.size < 1 ? ` style="font-size:${fit.size}em"` : "";
    return `${tag} class="tight${fit.keepWords ? " keep-words" : ""}"${size}`;
  });
}
