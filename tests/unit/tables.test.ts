import { describe, expect, it } from "vitest";
import { fitTables, numberTables } from "../../src/core/tables";

const HTML = '<table align="center"><tr><td><table><tr><td>a</td></tr></table></td></tr></table><p>&lt;table</p><table></table>';

describe("tables", () => {
  it("numbers every table, also those inside others", () => {
    expect(numberTables(HTML).match(/<table[^>]*>/g)).toEqual([
      '<table data-table="0" align="center">',
      '<table data-table="1">',
      '<table data-table="2">',
    ]);
  });

  it("numbers the cells, but not the other parts of a table", () => {
    expect(numberTables("<table><thead><tr><th>a</th></tr></thead><tr><td>b</td></tr></table>")).toBe(
      '<table data-table="0"><thead><tr><th data-cell="0">a</th></tr></thead><tr><td data-cell="1">b</td></tr></table>',
    );
  });

  it("only keeps the embedded images of tables, and text that looks like one", () => {
    const text = "<p> src=&quot;data:x&quot;</p>";
    const image = '<img src="data:image/png;base64,AA==" alt="b" />';
    const table = `<table><tr><th><table></table>${image}</th></tr></table>`;
    expect(numberTables(`${text}${image}${table}${image}`)).toBe(
      `${text}<img alt="b" /><table data-table="0"><tr><th data-cell="0"><table data-table="1"></table>${image}</th></tr></table><img alt="b" />`,
    );
  });

  it("changes only the tables that do not fit", () => {
    expect(fitTables(HTML, [])).toBe(HTML);
    const fitted = fitTables(HTML, [
      { index: 0, size: 1, keepWords: true, longCells: [1] },
      { index: 2, size: 0.7, keepWords: false, longCells: [] },
    ]);
    expect(fitted.match(/<table[^>]*>/g)).toEqual([
      '<table class="tight keep-words" align="center">',
      "<table>",
      '<table class="tight" style="font-size:0.7em">',
    ]);
    expect(fitted.match(/<td[^>]*>/g)).toEqual(["<td>", '<td class="long-words">']);
  });
});
