import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildDocument } from "./document";
import { createImageResolver } from "./images";
import { renderMarkdown } from "./markdown";
import { decodeSource, stripFrontMatter } from "./source";

export interface RenderedFile {
  document: string;
  warnings: string[];
}

/** Reads a Markdown file and returns a self-contained HTML document. */
export async function renderFile(file: string): Promise<RenderedFile> {
  const bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    throw error.code === "ENOENT"
      ? error
      : new Error("The Markdown file cannot be read. Check that no other program is locking it.", { cause: error });
  });
  const source = stripFrontMatter(decodeSource(bytes));
  const images = createImageResolver(path.dirname(file));
  const { html, title } = renderMarkdown(source, images.resolve);
  return { document: buildDocument(title ?? path.parse(file).name, html), warnings: images.warnings };
}
