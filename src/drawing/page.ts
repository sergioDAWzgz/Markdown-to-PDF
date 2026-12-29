import mermaid from "mermaid";
import type { Drawing, Insert } from "../core/inserts";
import { TEXT_POINTS, USUAL_ROOM } from "../core/page";
import { SHORT_WORD, type TableFit } from "../core/tables";
import { breakFractions } from "./fractions";
import { formulaHeight, loosenDelimiters, renderFormula } from "./formula";

mermaid.initialize({
  startOnLoad: false,
  securityLevel: "strict",
  suppressErrorRendering: true,
  theme: "default",
  fontFamily: '"Segoe UI", system-ui, sans-serif',
  // The default is 1200 pixels, which leaves tiny text once it is shrunk to a page.
  gantt: { useWidth: 700, fontSize: 12, sectionFontSize: 12 },
});

const MAX_FORMULA_HTML = 500_000;
// KaTeX makes formulas larger than the text around them.
const FORMULA_SCALE = 1.21;
// The widths below, in em of the text, are for a page with the usual room.
// Narrower formulas fit anywhere.
const PAGE_WIDTH = 41;
const WIDE_DISPLAY = 20;
const WIDE_INLINE = 34;
// What a table can take on a portrait page, with some room for being in a list.
const TABLE_WIDTH = 40;
// What a list inside a quote takes.
const INDENTATION = 4.1;
const CELL_PADDING = 1.9;
// A formula this narrow fits in any heading.
const HEADING_WIDTH = 12;
/** Formulas smaller than this, in pixels, are hard to read. Small text does not make them any easier. */
const READABLE = 0.6 * FORMULA_SCALE * (TEXT_POINTS.standard / 72) * 96;
let count = 0;

/** Width of the widest part that cannot be split between lines, or of it all, relative to the font size. */
async function measureExactly(html: string, width: "min-content" | "max-content"): Promise<number> {
  const box = document.createElement("div");
  box.className = "measure";
  box.innerHTML = html;
  document.body.append(box);
  const formula = box.querySelector<HTMLElement>(".katex")!;
  Object.assign(box.style, { position: "absolute", width: "0" });
  Object.assign(formula.style, { display: "inline-block", width, whiteSpace: "normal", fontSize: "100px" });
  void formula.offsetWidth; // Starts loading the fonts it uses.
  await document.fonts.ready;
  const { width: pixels } = formula.getBoundingClientRect();
  box.remove();
  return pixels / 100;
}

/** Width of the widest part that cannot be split between lines, with some room to spare. */
async function measure(html: string): Promise<number> {
  return (await measureExactly(html, "min-content")) * 1.02;
}

function render(source: string, display: boolean): string {
  const html = renderFormula(source, display);
  if (html.length > MAX_FORMULA_HTML) throw new Error("it is too large");
  return html;
}

/** The width of a table. Indentation takes as much from a narrow page as from any other. */
function tableWidth(scale: number): number {
  return scale < 1 ? USUAL_ROOM * scale - INDENTATION : TABLE_WIDTH;
}

/** Width in em of the text that a formula can take without shrinking, wherever it is. */
function guaranteedRoom({ display, columns }: Insert, scale: number): number {
  if (columns) return Math.max(tableWidth(scale) / columns - CELL_PADDING, 1);
  return (display ? WIDE_DISPLAY : WIDE_INLINE) * scale;
}

/** Formulas that may not fit are wrapped so that they shrink to the space available. */
async function drawFormula(insert: Insert, index: number, scale: number): Promise<Drawing> {
  const { source, display, columns, heading } = insert;
  let html = render(source, display);
  let width = await measure(html);
  const natural = width * FORMULA_SCALE;
  const room = guaranteedRoom(insert, scale);
  const limit = columns ? room : PAGE_WIDTH * scale;
  let loosened = false;
  if (natural > limit) {
    try {
      const most = limit / FORMULA_SCALE;
      let loose = render(await loosenDelimiters(source, most, measurePart), display);
      let looseWidth = await measure(loose);
      if (looseWidth > most) {
        // Taller fractions can keep the parentheses around them from being split, so this may be worse.
        const broken = await breakFractions(source, display, most * 0.95, async (part) => (await measurePart(part)).width);
        const second = render(await loosenDelimiters(broken, most, measurePart), display);
        const secondWidth = await measure(second);
        if (secondWidth < looseWidth) [loose, looseWidth] = [second, secondWidth];
      }
      loosened = looseWidth < width * 0.9;
      if (loosened) [html, width] = [loose, looseWidth];
    } catch {
      // Then it can only shrink.
    }
    async function measurePart(part: string) {
      const rendered = render(part, display);
      return { width: await measure(rendered), height: formulaHeight(rendered) };
    }
  }
  if (heading && !display && !columns) {
    if (width * FORMULA_SCALE <= HEADING_WIDTH) return { content: html };
    // More room than it needs could send the text after it to the next line.
    const [part, whole] = [await measureExactly(html, "min-content"), await measureExactly(html, "max-content")];
    const style = `--width:${(part * 1.01).toFixed(3)};--natural:${(whole + 0.002).toFixed(3)}`;
    return { content: `<span class="fit heading-fit" data-formula="${index}" style="${style}">${html}</span>`, shrinks: true };
  }
  // What was cut to the width of the page may still be too wide for a heading.
  if (width * FORMULA_SCALE <= (loosened && !columns ? WIDE_DISPLAY * scale : room)) return { content: html };
  const fit = `<span class="fit" data-formula="${index}" style="--width:${width.toFixed(2)}">${html}</span>`;
  if (!columns) return { content: fit, shrinks: true };
  // A table is as wide as its cells ask for, so a formula there needs a minimum and a preferred width.
  const preferred = "<i></i>".repeat(Math.min(Math.ceil(natural), Math.floor(tableWidth(scale))));
  return {
    content: `<span class="cell-fit" style="min-width:${room.toFixed(2)}em"><span class="room">${preferred}</span>${fit}</span>`,
    shrinks: true,
  };
}

/**
 * Lays a document out as on a page of that width, in pixels, and gives it to `use`. The document is
 * sanitized, and its frame can neither run scripts nor load anything.
 */
async function layOut<T>(html: string, width: number, use: (page: Document) => T): Promise<T> {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin");
  // A scroll bar would take some of the width.
  frame.setAttribute("scrolling", "no");
  Object.assign(frame.style, { position: "absolute", width: `${width}px`, height: "1000px", border: "0" });
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  frame.srcdoc = html;
  document.body.append(frame);
  await loaded;
  const page = frame.contentDocument!;
  // On screen, the preview adds these.
  Object.assign(page.body.style, { maxWidth: "none", padding: "0" });
  await page.fonts.ready;
  try {
    return use(page);
  } finally {
    frame.remove();
  }
}

/** Returns the formulas that end up too small on a page of that width. */
function findHardToRead(html: string, width: number): Promise<number[]> {
  return layOut(html, width, (page) =>
    [...page.querySelectorAll<HTMLElement>(".fit[data-formula]")]
      .filter((fit) => parseFloat(getComputedStyle(fit.querySelector(".katex")!).fontSize) < READABLE)
      .map((fit) => Number(fit.dataset["formula"])),
  );
}

/** Width that an element leaves for what it holds. */
function innerWidth(element: Element): number {
  const { paddingLeft, paddingRight, borderLeftWidth, borderRightWidth } = getComputedStyle(element);
  const around = [paddingLeft, paddingRight, borderLeftWidth, borderRightWidth].reduce((sum, value) => sum + parseFloat(value), 0);
  return element.getBoundingClientRect().width - around;
}

// Text is not exactly as wide on paper as it is here.
const TABLE_MARGIN = 0.995;
/** In case something in a table does not shrink along with its text. */
const SMALLEST_SIZE = 0.2;

interface MeasuredTable {
  table: HTMLElement;
  /** Width it can take. */
  room: number;
  /** It is not wider than the page as it is. */
  fits: boolean;
  /** Smallest size at which all its text is easy to read. */
  least: number;
  size: number;
}

/**
 * Finds the size at which each table fits, from the one it has. Not all of a table shrinks along with
 * its text. All change before any is measured, because each layout takes time.
 */
function shrink(tables: MeasuredTable[]): void {
  let left = tables;
  for (let tries = 0; left.length && tries < 12; tries++) {
    for (const { table, size } of left) table.style.fontSize = `${size}em`;
    const widths = left.map(({ table }) => table.getBoundingClientRect().width);
    left = left.filter((measured, position) => {
      const { room, size } = measured;
      const width = widths[position]!;
      if (width <= room || size === SMALLEST_SIZE) return false;
      // Rounded down, or it could stop just short of fitting.
      measured.size = Math.max(SMALLEST_SIZE, Math.floor(size * (room / width) * 1000) / 1000);
      return true;
    });
  }
}

const WORD = /[\p{L}\p{N}.,]+/gu;
// These are written without spaces, so a line may end anywhere.
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/u;

/** Whether a short word of the table continues on the next line. */
function splitsWords(table: HTMLElement): boolean {
  const texts = table.ownerDocument.createTreeWalker(table, NodeFilter.SHOW_TEXT);
  const range = table.ownerDocument.createRange();
  while (texts.nextNode()) {
    const text = texts.currentNode as Text;
    if (text.parentElement!.closest(".katex")) continue;
    for (const { 0: run, index: start } of text.data.matchAll(/\S+/g)) {
      // The parts of an address are not words.
      if (run.length < 2 || run.length > SHORT_WORD || NO_SPACES.test(run)) continue;
      for (const { 0: word, index } of run.matchAll(WORD)) {
        range.setStart(text, start + index);
        range.setEnd(text, start + index + word.length);
        const [first, ...others] = range.getClientRects();
        if (others.some(({ top }) => top >= first!.bottom)) return true;
      }
    }
  }
  return false;
}

/** Whether a cell has words that may be split. The core already marked the ones whose words all fit. */
function hasLongWords(cell: HTMLElement): boolean {
  if (cell.classList.contains("whole-words")) return false;
  const text = [...cell.querySelectorAll(".katex")].reduce((text, formula) => text.replace(formula.textContent!, " "), cell.textContent!);
  return text.split(/\s+/).some((run) => run.length > SHORT_WORD && run.split(NO_SPACES).some((word) => word.length > SHORT_WORD));
}

/**
 * Size of the smallest text of a table, relative to the rest. Formulas have their own limit, and marks like
 * superscripts are always smaller than their text.
 */
function smallestText(table: HTMLElement): number {
  const size = parseFloat(getComputedStyle(table).fontSize);
  const small = [...table.querySelectorAll("code, kbd, pre, samp, small")].map((element) => parseFloat(getComputedStyle(element).fontSize) / size);
  return small.reduce((least, ratio) => Math.min(least, ratio), 1);
}

/**
 * Finds the tables that are wider than the page even at their narrowest, or that split short words, and
 * how each can fit. Tables inside others are as narrow as their cell, so only the outer ones count.
 */
function measureTables(html: string, width: number, smallest: number): Promise<TableFit[]> {
  return layOut(html, width, (page) => {
    // Online images are not available here, but on paper they usually take the place of their text.
    for (const image of page.images) if (image.hasAttribute("src") && !image.naturalWidth) image.removeAttribute("alt");
    const tables = [...page.querySelectorAll<HTMLElement>("table[data-table]")].filter((table) => !table.parentElement!.closest("table"));
    const rooms = tables.map((table) => innerWidth(table.parentElement!));
    const split = tables.map(splitsWords);
    // A word that almost fits here may fit on paper.
    const doubtful = tables.filter((_, position) => split[position]);
    for (const table of doubtful) table.style.fontSize = `${TABLE_MARGIN}em`;
    for (const [position, table] of tables.entries()) split[position] &&= splitsWords(table);
    for (const table of doubtful) table.style.fontSize = "";
    // A table is never narrower than its content.
    for (const table of tables) table.style.width = "0";
    const widths = tables.map((table) => table.getBoundingClientRect().width);
    const changed = tables.flatMap((table, position): MeasuredTable[] => {
      const fits = widths[position]! <= rooms[position]! + 0.5;
      if (fits && !split[position]) return [];
      const text = parseFloat(getComputedStyle(table.parentElement!).fontSize) * smallestText(table);
      return [{ table, room: rooms[position]! * TABLE_MARGIN, fits, least: ((smallest / 72) * 96) / text, size: 1 }];
    });
    const longCells = changed.map(({ table }) => [...table.querySelectorAll<HTMLElement>("[data-cell]")].filter(hasLongWords));
    for (const { table } of changed) table.classList.add("tight", "keep-words");
    for (const cell of longCells.flat()) cell.classList.add("long-words");
    shrink(changed);
    for (const { table } of changed) table.style.width = "";
    const keepWords = changed.map(({ table, size, least, fits }) => size >= least && !(fits && splitsWords(table)));
    const others = changed.filter(({ fits }, position) => !keepWords[position] && !fits);
    for (const other of others) {
      other.table.classList.remove("keep-words");
      other.table.style.width = "0";
      other.size = Math.min(1, other.least);
    }
    shrink(others);
    return changed.flatMap(({ table, size, fits }, position): TableFit[] =>
      fits && !keepWords[position]
        ? []
        : [
            {
              index: Number(table.dataset["table"]),
              size,
              keepWords: keepWords[position]!,
              longCells: keepWords[position] ? longCells[position]!.map((cell) => Number(cell.dataset["cell"])) : [],
            },
          ],
    );
  });
}

/** Removes the dates of a Gantt chart that would be printed on top of the previous one. */
function thinOutDates(svg: SVGSVGElement): void {
  let end = -Infinity;
  for (const label of svg.querySelectorAll<SVGTextElement>(".grid .tick text")) {
    const { left, right } = label.getBoundingClientRect();
    if (left < end + 6) label.remove();
    else end = right;
  }
}

/** Returns a standalone SVG file with its real size, so it can be used as an image. */
async function drawDiagram(source: string): Promise<Drawing> {
  const container = document.createElement("div");
  container.innerHTML = (await mermaid.render(`diagram-${count++}`, source)).svg;
  const svg = container.querySelector("svg")!;
  const { width, height } = svg.viewBox.baseVal;
  svg.setAttribute("width", String(Math.ceil(width)));
  svg.setAttribute("height", String(Math.ceil(height)));
  svg.style.removeProperty("max-width");
  document.body.append(container);
  thinOutDates(svg);
  container.remove();
  return { content: new XMLSerializer().serializeToString(svg) };
}

/** `room` is the width of the page, relative to the size of its text. */
async function draw(insert: Insert, index: number, room: number): Promise<Drawing> {
  try {
    return await (insert.kind === "formula" ? drawFormula(insert, index, Math.min(1, room / USUAL_ROOM)) : drawDiagram(insert.source));
  } catch (error) {
    return { error: String((error as Error)?.message ?? error).split("\n")[0]! };
  }
}

Object.assign(window, { draw, findHardToRead, measureTables });
