import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RenderOptions } from "../api";
import { addContents, headingIds, type Places } from "./contents";
import { buildDocument, cellFormulaCss, escapeHtml, PAGE_NUMBERS_CSS } from "./document";
import { createImageResolver } from "./images";
import { createLinkResolver, encodeSpaces, type Output } from "./links";
import type { Drawing, Insert } from "./inserts";
import { renderMarkdown } from "./markdown";
import { pageRoom, pageWidth, SMALLEST_POINTS } from "./page";
import { decodeSource, stripFrontMatter } from "./source";
import { fitTables, numberTables, type TableFit } from "./tables";

/** What the core needs from the outside. Only used by documents that have formulas, diagrams or tables. */
export interface Renderers {
  mathCss(): Promise<string>;
  /** Returns one drawing per insert, in the same order. `room` is the width of the page, relative to the size of its text. */
  draw(inserts: Insert[], room: number): Promise<Drawing[]>;
  /**
   * Finds how the tables that are wider than a page of that width, in pixels, can fit in it. The tables
   * are the ones that `numberTables` numbered. `smallest` is the size of text, in points, that is still
   * easy to read.
   */
  measureTables(document: string, width: number, smallest: number): Promise<TableFit[]>;
  /** Returns the positions of the formulas that are too small on a page of that width, in pixels. */
  findHardToRead(document: string, width: number): Promise<number[]>;
  /** Downloads an image of a server that may not have https. Returns a data URI, if it can. */
  download(address: string): Promise<string | undefined>;
}

export interface RenderedFile {
  document: string;
  /** Writes the page of each section in the table of contents, when there is one. */
  withPages?: ((places: Places) => string) | undefined;
  warnings: string[];
  /** What the address of links to files starts with. See `restoreLinks`. */
  linkMarker: string;
  /** Address of each document converted together with this one that it links to a section of. */
  linked: Map<string, string>;
}

const MAX_DOWNLOADED = 100_000_000;
const DOWNLOAD_MS = 15_000;

/** Downloads what fits within the limits. Chromium asks for the rest over https, like for any other image. */
async function embed(
  addresses: string[],
  use: (address: string, data: string) => void,
  download: Renderers["download"],
): Promise<void> {
  const deadline = Date.now() + DOWNLOAD_MS;
  const pending = [...addresses];
  let size = 0;
  const work = async (): Promise<void> => {
    while (pending.length && size < MAX_DOWNLOADED && Date.now() < deadline) {
      const address = pending.shift()!;
      const data = await download(address);
      if (!data) continue;
      size += data.length;
      use(address, data);
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
}

/** Chromium only names the places in a PDF that something links to, and other PDFs need those names. */
function linkHeadings(html: string): string {
  return headingIds(html).map((id) => `<a hidden href="#${encodeSpaces(id)}"></a>`).join("");
}

/** Reads a Markdown file and returns a self-contained HTML document. */
export async function renderFile(
  file: string,
  options: RenderOptions,
  renderers: Renderers,
  output?: Output,
): Promise<RenderedFile> {
  const bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "ENOENT"
      ? error
      : new Error("The Markdown file cannot be read. Check that no other program is locking it.", { cause: error });
  });
  const images = createImageResolver(path.dirname(file), { online: options.onlineImages });
  const links = createLinkResolver(file, output);
  const source = stripFrontMatter(decodeSource(bytes));
  const room = pageRoom(options);
  const render = () =>
    renderMarkdown(source, images.resolve, links.resolve, { dollarFormulas: options.dollarFormulas, room });
  let rendered = render();
  const insecure = images.insecure();
  if (insecure.length) {
    await embed(insecure, images.use, renderers.download);
    rendered = render();
  }
  const { title, inserts } = rendered;

  const warnings = new Set([...images.warnings, ...links.warnings]);
  const drawings = inserts.items.length ? await renderers.draw(inserts.items, room) : [];
  const contents = inserts.items.map(({ kind, source, display }, index) => {
    const drawing = drawings[index]!;
    if ("error" in drawing) {
      const subject = kind === "formula" ? `Formula not understood: ${source.trim()}` : "Diagram not understood";
      warnings.add(kind === "formula" ? `${subject} (${drawing.error})` : `${subject}: ${drawing.error}`);
      const code = `<code>${escapeHtml(source.trim())}</code>`;
      return kind === "diagram" ? `<pre>${code}</pre>` : code;
    }
    if (kind === "formula") return drawing.content;
    // Inside an image, an SVG can neither run scripts nor load anything.
    const data = Buffer.from(drawing.content).toString("base64");
    return `<img class="diagram" alt="Diagram" src="data:image/svg+xml;base64,${data}">`;
  });

  const mathCss = inserts.items.some(({ kind }) => kind === "formula") ? await renderers.mathCss() : "";
  const css = mathCss + (options.pageNumbers ? PAGE_NUMBERS_CSS : "") + cellFormulaCss(room);
  const build = (body: string) =>
    buildDocument(title ?? path.parse(file).name, inserts.fill(body, contents), options.style, css);
  let { html } = rendered;
  if (html.includes("<table")) {
    const numbered = build(numberTables(html));
    html = fitTables(html, await renderers.measureTables(numbered, pageWidth(options, options.landscape), SMALLEST_POINTS));
  }
  const anchors = output && Object.keys(output.pdfs).length ? linkHeadings(html) : "";
  const listSections = options.contents ? addContents(html, inserts) : undefined;
  const withPages = listSections && ((places: Places) => build(listSections(places) + anchors));
  const document = withPages?.(new Map()) ?? build(html + anchors);
  if (drawings.some((drawing) => "shrinks" in drawing && drawing.shrinks)) {
    const hard = await renderers.findHardToRead(document, pageWidth(options, options.landscape));
    const always =
      hard.length && !options.landscape ? await renderers.findHardToRead(document, pageWidth(options, true)) : hard;
    for (const index of hard) {
      const where = always.includes(index) ? "" : " in portrait";
      warnings.add(`Formula too wide to be printed at a readable size${where}: ${inserts.items[index]!.source.trim()}`);
    }
  }
  return { document, withPages, warnings: [...warnings], linkMarker: links.marker, linked: links.linked };
}
