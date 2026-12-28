import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RenderOptions } from "../api";
import { buildDocument, escapeHtml } from "./document";
import { createImageResolver } from "./images";
import type { Drawing, Insert } from "./inserts";
import { renderMarkdown } from "./markdown";
import { decodeSource, stripFrontMatter } from "./source";

/** What the core needs from the outside. Only used by documents that have formulas or diagrams. */
export interface Renderers {
  mathCss(): Promise<string>;
  /** Returns one drawing per insert, in the same order. */
  draw(inserts: Insert[]): Promise<Drawing[]>;
}

export interface RenderedFile {
  document: string;
  warnings: string[];
}

/** Reads a Markdown file and returns a self-contained HTML document. */
export async function renderFile(file: string, options: RenderOptions, renderers: Renderers): Promise<RenderedFile> {
  const bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "ENOENT"
      ? error
      : new Error("The Markdown file cannot be read. Check that no other program is locking it.", { cause: error });
  });
  const images = createImageResolver(path.dirname(file), { online: options.onlineImages });
  const { html, title, inserts } = renderMarkdown(stripFrontMatter(decodeSource(bytes)), images.resolve);

  const warnings = new Set(images.warnings);
  const drawings = inserts.items.length ? await renderers.draw(inserts.items) : [];
  const contents = inserts.items.map(({ kind, source, display }, index) => {
    const drawing = drawings[index]!;
    if ("error" in drawing) {
      const subject = kind === "formula" ? `Formula not understood: ${source.trim()}` : "Diagram not understood";
      warnings.add(kind === "formula" ? `${subject} (${drawing.error})` : `${subject}: ${drawing.error}`);
      const code = `<code>${escapeHtml(source.trim())}</code>`;
      return kind === "diagram" ? `<pre>${code}</pre>` : code;
    }
    if (drawing.tooWide) warnings.add(`Formula too wide to be printed at a readable size: ${source.trim()}`);
    if (kind === "formula") return drawing.content;
    // Inside an image, an SVG can neither run scripts nor load anything.
    const data = Buffer.from(drawing.content).toString("base64");
    return `<img class="diagram" alt="Diagram" src="data:image/svg+xml;base64,${data}">`;
  });

  const mathCss = inserts.items.some(({ kind }) => kind === "formula") ? await renderers.mathCss() : "";
  return {
    document: buildDocument(title ?? path.parse(file).name, inserts.fill(html, contents), mathCss),
    warnings: [...warnings],
  };
}
