import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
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

function placeAddress(name: string): string {
  return `#nameddest=${encode(name)}`;
}

/** Browsers drop the spaces at the end of an address, and any line break. */
export function encodeSpaces(id: string): string {
  return id.replace(/\s/g, (space) => encodeURIComponent(space));
}

/** The name that Chromium gives in a PDF to the element with that id. */
export function placeName(id: string): string {
  return new URL(`#${encodeSpaces(id)}`, "https://a").hash.slice(1);
}

function placeInPdf(fragment: string): string {
  try {
    return fragment && placeAddress(placeName(decodeURIComponent(fragment.slice(1))));
  } catch {
    return ""; // The link still opens the PDF.
  }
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
 * So these get an address that starts with `marker`, and `restoreLinks` puts the real one in the PDF.
 */
export function createLinkResolver(
  source: string,
  output: Output = { dir: path.dirname(source), pdfs: {} },
): {
  resolve: ResolveLink;
  marker: string;
  warnings: string[];
  /** The documents converted together with this one that it links to a section of, and their address. */
  linked: Map<string, string>;
} {
  const marker = `https://${randomUUID()}.invalid/`;
  const warnings: string[] = [];
  const linked = new Map<string, string>();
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

    const [made, pdf] = Object.entries(output.pdfs).find(([other]) => isSame(path.resolve(other), file)) ?? [];
    const relative = pdf ?? path.relative(output.dir, file);
    const isElsewhere = path.isAbsolute(relative);
    if (isElsewhere) {
      warn("Links to files only work on this computer and show the names of its folders, because the PDF is saved on another drive.");
    } else if (!pdf) {
      const named = path.relative(baseDir, file).split(path.sep);
      if (relative.split(path.sep).some((part) => part !== ".." && !named.includes(part))) {
        warn("Links to files include names of folders on this computer. To avoid it, save the PDF next to the document.");
      }
    }
    const address = isElsewhere
      ? pathToFileURL(file).href.replace(/[()]/g, encodeParenthesis)
      : `./${relative.split(path.sep).map(encode).join("/")}`; // Without "./" some readers take a file for a website.
    let suffix = "";
    if (made && pdf) {
      suffix = placeInPdf(fragment);
      if (suffix) linked.set(made, address);
    } else {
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
  return { resolve, marker, warnings, linked };
}

/**
 * Gives the links to files in a PDF their real address. A PDF holds the position of each of its parts, so
 * nothing may move: the new address is always shorter, and spaces fill what is left.
 * `places` has the page of each section of the linked documents, by their address: some readers,
 * such as Edge, only understand pages.
 */
export function restoreLinks(pdf: Buffer, marker: string, places = new Map<string, Map<string, number>>()): void {
  const pages = new Map<string, number>();
  for (const [address, sections] of places) {
    for (const [name, page] of sections) pages.set(address + placeAddress(name), page);
  }
  const start = `/URI (${marker}`;
  for (let at = pdf.indexOf(start); at !== -1; at = pdf.indexOf(start, at + 1)) {
    const end = pdf.indexOf(")", at);
    if (end === -1) return;
    const address = decodeURIComponent(pdf.toString("latin1", at + start.length, end));
    const page = pages.get(address);
    const full = page ? address.replace("#", `#page=${page}&`) : address;
    pdf.write(`/URI (${full})`.padEnd(end + 1 - at), at, "latin1");
  }
}
