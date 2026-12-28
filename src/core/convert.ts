import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RenderOptions } from "../api";
import { buildDocument, escapeHtml } from "./document";
import { createImageResolver } from "./images";
import { createLinkResolver, type Output } from "./links";
import type { Drawing, Insert } from "./inserts";
import { renderMarkdown } from "./markdown";
import { decodeSource, stripFrontMatter } from "./source";

/** What the core needs from the outside. Only used by documents that have formulas or diagrams. */
export interface Renderers {
  mathCss(): Promise<string>;
  /** Returns one drawing per insert, in the same order. */
  draw(inserts: Insert[]): Promise<Drawing[]>;
  /** Returns the positions of the formulas that are too small on a page of that width, in pixels. */
  findHardToRead(document: string, width: number): Promise<number[]>;
}

export interface RenderedFile {
  document: string;
  warnings: string[];
  /** What the address of links to files starts with. See `restoreLinks`. */
  linkMarker: string;
}

/** Width of the page without its margins, in pixels. */
const PAGE_WIDTHS = { A4: { portrait: 640, landscape: 969 }, Letter: { portrait: 662, landscape: 902 } };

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
  const { html, title, inserts } = renderMarkdown(
    stripFrontMatter(decodeSource(bytes)),
    images.resolve,
    links.resolve,
    options,
  );

  const warnings = new Set([...images.warnings, ...links.warnings]);
  const drawings = inserts.items.length ? await renderers.draw(inserts.items) : [];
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
  const document = buildDocument(title ?? path.parse(file).name, inserts.fill(html, contents), mathCss);
  if (drawings.some((drawing) => "shrinks" in drawing && drawing.shrinks)) {
    const width = PAGE_WIDTHS[options.pageSize][options.landscape ? "landscape" : "portrait"];
    for (const index of await renderers.findHardToRead(document, width)) {
      warnings.add(`Formula too wide to be printed at a readable size: ${inserts.items[index]!.source.trim()}`);
    }
  }
  return { document, warnings: [...warnings], linkMarker: links.marker };
}
