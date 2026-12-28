import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { isOnAnotherShare, localPath } from "./local-files";

export type ResolveLink = (href: string) => string | undefined;

/** Where the PDF will be saved. */
export interface Output {
  dir: string;
  /** Names of the PDFs made together with this one, by the path of their source. */
  pdfs: Record<string, string>;
}

const ENDS_IN_INVALID = /^https:\/\/[\da-f-]{36}\.invalid\//;

export const resolveWebLink: ResolveLink = (href) => (/^(#|https?:|mailto:)/i.test(href) ? href : undefined);

/** Tells the links to files, which only work once they are in the PDF. */
export function isFileLink(url: string): boolean {
  return ENDS_IN_INVALID.test(url);
}

// Parentheses delimit text in a PDF.
function encodeParenthesis(character: string): string {
  return character === "(" ? "%28" : "%29";
}

function encode(text: string): string {
  return encodeURIComponent(text).replace(/[()]/g, encodeParenthesis);
}

function isSame(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Chromium only prints complete addresses, but a link to a file has to be relative to the PDF.
 * So these get an address that starts with `marker`, and `restoreLinks` makes them relative.
 */
export function createLinkResolver(
  source: string,
  output: Output = { dir: path.dirname(source), pdfs: {} },
): { resolve: ResolveLink; marker: string; warnings: string[] } {
  const marker = `https://${randomUUID()}.invalid/`;
  const warnings: string[] = [];
  const baseDir = path.dirname(source);

  const warn = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message);
  };

  const load: ResolveLink = (href) => {
    const web = resolveWebLink(href);
    if (web !== undefined) return web;
    if (!href || (/^[a-z][a-z\d+.-]+:/i.test(href) && !/^file:/i.test(href))) return undefined;

    let file: string;
    try {
      file = localPath(href, baseDir);
    } catch {
      return undefined;
    }
    const fragment = /#[^#]+$/.exec(href)?.[0] ?? "";
    if (isSame(file, path.resolve(source))) return fragment || undefined;
    if (isOnAnotherShare(file, baseDir) || !isFile(file)) return undefined;

    const pdf = Object.entries(output.pdfs).find(([made]) => isSame(path.resolve(made), file))?.[1];
    const relative = pdf ?? path.relative(output.dir, file);
    if (path.isAbsolute(relative)) {
      warn("Links to files were left out, because the PDF is saved on another drive.");
      return undefined;
    }
    if (!pdf) {
      const named = path.relative(baseDir, file).split(path.sep);
      if (relative.split(path.sep).some((part) => part !== ".." && !named.includes(part))) {
        warn("Links to files include names of folders on this computer. To avoid it, save the PDF next to the document.");
      }
    }
    const address = relative.split(path.sep).map(encode).join("/");
    let suffix = "";
    // Headings have no name that another file can use in a PDF.
    if (!pdf) {
      try {
        const written = /[?#].*$/s.exec(href)?.[0] ?? "";
        suffix = encodeURI(written)
          .replace(/%25(?=[\da-f]{2})/gi, "%")
          .replace(/[()]/g, encodeParenthesis);
      } catch {
        // The link still opens the file.
      }
    }
    // Encoded once more, because browsers resolve any "../" in an address.
    return marker + encode(address + suffix);
  };

  const resolved = new Map<string, string | undefined>();
  const resolve: ResolveLink = (href) => {
    if (!resolved.has(href)) resolved.set(href, load(href));
    return resolved.get(href);
  };
  return { resolve, marker, warnings };
}

/**
 * Makes the links to files in a PDF relative. A PDF holds the position of each of its parts, so
 * nothing may move: the new address is always shorter, and spaces fill what is left.
 */
export function restoreLinks(pdf: Buffer, marker: string): void {
  const start = `/URI (${marker}`;
  for (let at = pdf.indexOf(start); at !== -1; at = pdf.indexOf(start, at + 1)) {
    const end = pdf.indexOf(")", at);
    if (end === -1) return;
    const address = decodeURIComponent(pdf.toString("latin1", at + start.length, end));
    // Without "./" some readers take the name of a file for that of a website.
    pdf.write(`/URI (./${address})`.padEnd(end + 1 - at), at, "latin1");
  }
}
