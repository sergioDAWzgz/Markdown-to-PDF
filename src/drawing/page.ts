import mermaid from "mermaid";
import type { Drawing, Insert } from "../core/inserts";
import { TEXT_POINTS, USUAL_ROOM } from "../core/page";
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
/** Formulas smaller than this, in pixels, are hard to read. Small text does not make them any easier. */
const READABLE = 0.6 * FORMULA_SCALE * (TEXT_POINTS.standard / 72) * 96;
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
  return (width / 100) * 1.02;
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
  const { source, display, columns } = insert;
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
 * Lays a document out as on a page of that width, in pixels, and returns the formulas that end up
 * too small. The document is sanitized, and its frame can neither run scripts nor load anything.
 */
async function findHardToRead(html: string, width: number): Promise<number[]> {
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
  const small = [...page.querySelectorAll<HTMLElement>(".fit[data-formula]")].filter((fit) => {
    const size = (element: Element) => parseFloat(frame.contentWindow!.getComputedStyle(element).fontSize);
    return size(fit.querySelector(".katex")!) < READABLE;
  });
  frame.remove();
  return small.map((fit) => Number(fit.dataset["formula"]));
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

Object.assign(window, { draw, findHardToRead });
