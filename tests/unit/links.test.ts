import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLinkResolver, restoreLinks } from "../../src/core/links";

let dir: string;
let source: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "md2pdf-"));
  mkdirSync(path.join(dir, "docs"));
  source = path.join(dir, "docs", "main.md");
  for (const file of ["docs/main.md", "docs/other.md", "docs/año (1).txt", "top.pdf"]) {
    writeFileSync(path.join(dir, file), "x");
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The address that the PDF ends up with. */
function link(href: string, output?: { dir: string; pdfs: Record<string, string> }): string | undefined {
  const { resolve, marker } = createLinkResolver(source, output);
  const resolved = resolve(href);
  if (!resolved?.startsWith(marker)) return resolved;
  // What a browser does to an address before printing it.
  const pdf = Buffer.from(`<</S /URI\n/URI (${new URL(resolved).href})>> end`);
  const restored = Buffer.from(pdf);
  restoreLinks(restored, marker);
  expect(restored.length).toBe(pdf.length);
  const match = /^<<\/S \/URI\n\/URI \((.*)\) *>> end$/.exec(restored.toString("latin1"));
  return match![1];
}

describe("createLinkResolver", () => {
  it("keeps web, mail and internal links", () => {
    for (const href of ["https://a.co/x", "http://a.co", "mailto:a@b.co", "#top"]) expect(link(href)).toBe(href);
  });

  it("links existing files by their path from the PDF", () => {
    expect(link("other.md#part")).toBe("./other.md#part");
    expect(link("./a%C3%B1o%20(1).txt")).toBe("./a%C3%B1o%20%281%29.txt");
    expect(link("../top.pdf#page=2")).toBe("./../top.pdf#page=2");
    expect(link(pathToFileURL(path.join(dir, "top.pdf")).href)).toBe("./../top.pdf");
    expect(link("other.md", { dir, pdfs: {} })).toBe("./docs/other.md");
  });

  it("keeps what follows the name of a file", () => {
    expect(link("other.md#/install?id=x")).toBe("./other.md#/install?id=x");
    expect(link("other.md?q=a%20b&c=1#:~:text=ñ (1)")).toBe("./other.md?q=a%20b&c=1#:~:text=%C3%B1%20%281%29");
    expect(link("other.md#100%")).toBe("./other.md#100%25");
  });

  it("says when links show folders that the document does not name", () => {
    const check = (href: string, out: string) => {
      const { resolve, warnings } = createLinkResolver(source, { dir: path.join(dir, out), pdfs: {} });
      expect(resolve(href)).toBeDefined();
      return warnings;
    };
    expect(check("other.md", "public")).toEqual([
      "Links to files include names of folders on this computer. To avoid it, save the PDF next to the document.",
    ]);
    expect(check("../top.pdf", "public")).toEqual([]);
    expect(check("other.md", "docs")).toEqual([]);
  });

  it("links to the PDFs made together with it", () => {
    const pdfs = { [path.join(dir, "docs", "other.md")]: "other (1).pdf" };
    expect(link("other.md", { dir, pdfs })).toBe("./other%20%281%29.pdf");
    expect(link("other.md#part", { dir, pdfs })).toBe("./other%20%281%29.pdf#nameddest=part");
    // Chromium names the places of a PDF by their encoded address.
    for (const href of ["other.md#año-1", "other.md#a%C3%B1o-1"]) {
      expect(link(href, { dir, pdfs })).toBe("./other%20%281%29.pdf#nameddest=a%25C3%25B1o-1");
    }
    expect(link("other.md#100%", { dir, pdfs })).toBe("./other%20%281%29.pdf");
  });

  it("names sections as Chromium does", () => {
    const pdfs = { [path.join(dir, "docs", "other.md")]: "other.pdf" };
    expect(link("other.md#sec:a+b/c", { dir, pdfs })).toBe("./other.pdf#nameddest=sec%3Aa%2Bb%2Fc");
  });

  it("adds the page of a section when it is known", () => {
    const made = path.join(dir, "docs", "other.md");
    const { resolve, marker, linked } = createLinkResolver(source, { dir, pdfs: { [made]: "other.pdf" } });
    resolve("other.md");
    expect(linked.size).toBe(0);
    const pdf = Buffer.from(`/URI (${resolve("other.md#año")}) /URI (${resolve("other.md#gone")})`);
    expect([...linked]).toEqual([[made, "./other.pdf"]]);
    restoreLinks(pdf, marker, new Map([["./other.pdf", new Map([["a%C3%B1o", 12]])]]));
    expect(pdf.toString().replace(/ +/g, " ")).toBe(
      "/URI (./other.pdf#page=12&nameddest=a%25C3%25B1o) /URI (./other.pdf#nameddest=gone) ".trimEnd() + " ",
    );
  });

  it("turns links to the document itself into internal ones", () => {
    expect(link("main.md#part")).toBe("#part");
    expect(link("main.md")).toBeUndefined();
  });

  it("drops the rest", () => {
    for (const href of ["gone.md", ".", "javascript:x()", "vbscript:x", "%E0%A4%A", "", "mdpdf://document/x"]) {
      expect(link(href)).toBeUndefined();
    }
  });

  it.runIf(process.platform === "win32")("never touches other network shares", () => {
    const { resolve } = createLinkResolver(source);
    const start = performance.now();
    for (const href of ["//evil.test/s/x.md", "%5C%5Cevil.test%5Cs%5Cx.md", "file://evil.test/s/x.md"]) {
      expect(resolve(href)).toBeUndefined();
    }
    expect(performance.now() - start).toBeLessThan(200);
  });

  it.runIf(process.platform === "win32")("links by the whole path from a PDF on another drive", () => {
    const { resolve, warnings } = createLinkResolver(source, { dir: "Q:\\out", pdfs: {} });
    expect(resolve("other.md")).toBeDefined();
    expect(warnings).toEqual([
      "Links to files only work on this computer and show the names of its folders, because the PDF is saved on another drive.",
    ]);
    const address = pathToFileURL(path.join(dir, "docs", "año (1).txt")).href.replace("(", "%28").replace(")", "%29");
    expect(link("año (1).txt#x", { dir: "Q:\\out", pdfs: {} })).toBe(`${address}#x`);
  });

  it("does not confuse a document's own text with its marks", () => {
    const { marker } = createLinkResolver(source);
    const pdf = Buffer.from("/URI (https://a.invalid/x) " + marker);
    restoreLinks(pdf, marker);
    expect(pdf.toString()).toBe("/URI (https://a.invalid/x) " + marker);
  });
});
