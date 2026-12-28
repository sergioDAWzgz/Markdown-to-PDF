import { describe, expect, it } from "vitest";
import { decodeSource, stripFrontMatter } from "../../src/core/source";

describe("decodeSource", () => {
  it("decodes UTF-8 with and without a byte order mark", () => {
    expect(decodeSource(Buffer.from("# Año"))).toBe("# Año");
    expect(decodeSource(Buffer.from("\uFEFF# Año"))).toBe("# Año");
  });

  it("decodes UTF-16 LE and BE files", () => {
    const littleEndian = Buffer.from("\uFEFF# Año", "utf16le");
    expect(decodeSource(littleEndian)).toBe("# Año");
    expect(decodeSource(Buffer.from(littleEndian).swap16())).toBe("# Año");
  });

  it("falls back to Windows-1252 when the bytes are not valid UTF-8", () => {
    expect(decodeSource(Buffer.from("# Año", "latin1"))).toBe("# Año");
  });
});

describe("stripFrontMatter", () => {
  it("removes a leading YAML block", () => {
    expect(stripFrontMatter("---\ntitle: Report\ntags: [a]\n---\n# Hi\n")).toBe("# Hi\n");
    expect(stripFrontMatter("---\r\ntitle: Report\r\n---\r\n# Hi")).toBe("# Hi");
  });

  it("keeps a document that starts with a horizontal rule", () => {
    const source = "---\n\nIntro\n\n---\n\nBody";
    expect(stripFrontMatter(source)).toBe(source);
  });

  it("accepts comments, quoted keys, keys with spaces, lists and nested values", () => {
    for (const block of ["# note\ntitle: x", '"title": x', "date created: 2026-01-01", "tags:\n- a\n- b\n\nmeta:\n  k: v"]) {
      expect(stripFrontMatter(`---\n${block}\n---\nBody`)).toBe("Body");
    }
  });

  it("keeps prose between two rules even when it starts like a key", () => {
    const source = "---\nNote: read this first.\n\nImportant para.\n\n---\n\nRest";
    expect(stripFrontMatter(source)).toBe(source);
  });
});
