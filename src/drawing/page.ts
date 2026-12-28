import mermaid from "mermaid";
import type { Drawing, Insert } from "../core/inserts";
import { renderFormula } from "./formula";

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
// Pixels at the usual text size. Narrower formulas fit anywhere; an A4 page is about 640 wide.
const WIDE_DISPLAY = 300;
const WIDE_INLINE = 500;
const HARD_TO_READ = 1300;
const TEXT_SIZE = 14.67 * 1.21;
// In em of the text: what a table can take on a portrait page, with some room for being in a list.
const TABLE_WIDTH = 40;
const CELL_PADDING = 1.9;
/** A guess of what a cell without formulas takes. */
const TEXT_CELL = 6;
let count = 0;

/** Width of the widest part that cannot be split between lines, relative to the font size. */
async function measure(html: string): Promise<number> {
  const box = document.createElement("div");
  box.className = "measure";
  box.innerHTML = html;
  document.body.append(box);
  const formula = box.querySelector<HTMLElement>(".katex")!;
  Object.assign(box.style, { position: "absolute", width: "0" });
  Object.assign(formula.style, { display: "inline-block", width: "min-content", whiteSpace: "normal", fontSize: "100px" });
  void formula.offsetWidth; // Starts loading the fonts it uses.
  await document.fonts.ready;
  const { width } = formula.getBoundingClientRect();
  box.remove();
  return width / 100;
}

function shrinkToFit(html: string, width: number): string {
  return `<span class="fit" style="--width:${(width * 1.02).toFixed(2)}">${html}</span>`;
}

/** A table is as wide as its cells ask for, so a formula there needs a minimum and a preferred width. */
function fitInCell(html: string, width: number, columns: number, cellsWithFormulas: number): Drawing {
  const natural = width * 1.02 * 1.21;
  const share = Math.max(TABLE_WIDTH / columns - CELL_PADDING, 1);
  if (natural <= share) return { content: html };
  const free = (TABLE_WIDTH - TEXT_CELL * (columns - cellsWithFormulas)) / cellsWithFormulas - CELL_PADDING;
  const room = "<i></i>".repeat(Math.min(Math.ceil(natural), TABLE_WIDTH));
  return {
    content: `<span class="cell-fit" style="min-width:${share.toFixed(2)}em"><span class="room">${room}</span>${shrinkToFit(html, width)}</span>`,
    tooWide: natural > Math.max(share, free) * 1.6,
  };
}

/** Formulas that may not fit are wrapped so that they shrink to the space available. */
async function drawFormula({ source, display, columns, cellsWithFormulas = 1 }: Insert): Promise<Drawing> {
  const html = renderFormula(source, display);
  if (html.length > MAX_FORMULA_HTML) throw new Error("it is too large");
  const width = await measure(html);
  if (columns) return fitInCell(html, width, columns, cellsWithFormulas);
  const pixels = width * TEXT_SIZE;
  if (pixels <= (display ? WIDE_DISPLAY : WIDE_INLINE)) return { content: html };
  return { content: shrinkToFit(html, width), tooWide: pixels > HARD_TO_READ };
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

async function draw(insert: Insert): Promise<Drawing> {
  try {
    return await (insert.kind === "formula" ? drawFormula(insert) : drawDiagram(insert.source));
  } catch (error) {
    return { error: String((error as Error)?.message ?? error).split("\n")[0]! };
  }
}

Object.assign(window, { draw });
