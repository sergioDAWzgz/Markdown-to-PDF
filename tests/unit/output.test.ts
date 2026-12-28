import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pdfName, planNames, replaceFile, writeWithoutOverwriting } from "../../src/core/output";

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "md2pdf-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("pdfName", () => {
  it("replaces only the Markdown extension", () => {
    expect(pdfName(path.join("a", "report.v1.md"))).toBe("report.v1.pdf");
    expect(pdfName("README.MARKDOWN")).toBe("README.pdf");
  });
});

describe("writeWithoutOverwriting", () => {
  it("adds a number instead of replacing an existing file", async () => {
    writeFileSync(path.join(dir, "a.pdf"), "original");
    expect(await writeWithoutOverwriting(dir, "a.pdf", Buffer.from("1"))).toBe(path.join(dir, "a (1).pdf"));
    expect(await writeWithoutOverwriting(dir, "a.pdf", Buffer.from("2"))).toBe(path.join(dir, "a (2).pdf"));
    expect(readFileSync(path.join(dir, "a.pdf"), "utf8")).toBe("original");
    expect(readdirSync(dir)).toHaveLength(3);
  });

  it("reports other write errors", async () => {
    await expect(writeWithoutOverwriting(path.join(dir, "missing"), "a.pdf", Buffer.from("1"))).rejects.toThrow("ENOENT");
  });
});

describe("replaceFile", () => {
  it("replaces the content and leaves no temporary file", async () => {
    const target = path.join(dir, "a.pdf");
    writeFileSync(target, "old");
    await replaceFile(target, Buffer.from("new"));
    expect(readFileSync(target, "utf8")).toBe("new");
    expect(readdirSync(dir)).toEqual(["a.pdf"]);
  });

  it("cleans up when the target cannot be replaced", async () => {
    mkdirSync(path.join(dir, "a.pdf"));
    await expect(replaceFile(path.join(dir, "a.pdf"), Buffer.from("new"))).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(["a.pdf"]);
  });
});

describe("planNames", () => {
  it("gives every source its own free name", () => {
    writeFileSync(path.join(dir, "Doc.pdf"), "x");
    const [a, b, c] = [path.join("a", "Doc.md"), path.join("b", "doc.md"), path.join("c", "new.md")];
    expect(planNames([a, b, c], dir)).toEqual({ [a]: "Doc (1).pdf", [b]: "doc (2).pdf", [c]: "new.pdf" });
  });
});
