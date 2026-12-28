import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createImageResolver } from "../../src/core/images";

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "md2pdf-"));
  mkdirSync(path.join(dir, "img"));
  writeFileSync(path.join(dir, "img", "my pic.png"), "png");
  writeFileSync(path.join(dir, "notes.txt"), "secret");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const PNG = `data:image/png;base64,${Buffer.from("png").toString("base64")}`;

describe("createImageResolver", () => {
  it("embeds local images from relative, absolute and file URLs", () => {
    const { resolve, warnings } = createImageResolver(dir);
    const absolute = path.join(dir, "img", "my pic.png");
    expect(resolve("img/my%20pic.png")).toBe(PNG);
    expect(resolve("./img/my pic.png?raw=true#x")).toBe(PNG);
    expect(resolve(encodeURIComponent(absolute))).toBe(PNG);
    expect(resolve(pathToFileURL(absolute).href)).toBe(PNG);
    expect(warnings).toEqual([]);
  });

  it("keeps https and data images", () => {
    const { resolve, warnings } = createImageResolver(dir);
    expect(resolve("https://a.co/x.png")).toBe("https://a.co/x.png");
    expect(resolve(PNG)).toBe(PNG);
    expect(warnings).toEqual([]);
  });

  it("can leave online images out, with a single warning", () => {
    const { resolve, warnings } = createImageResolver(dir, { online: false });
    expect(resolve("https://a.co/x.png")).toBeUndefined();
    expect(resolve("https://a.co/y.png")).toBeUndefined();
    expect(resolve("img/my pic.png")).toBe(PNG);
    expect(warnings).toEqual(["Online images are turned off, so some images are missing."]);
  });

  it("asks for http images over https", () => {
    const { resolve, warnings } = createImageResolver(dir);
    expect(resolve("http://a.co/x.png?a=1")).toBe("https://a.co/x.png?a=1");
    expect(resolve("HTTP://a.co:80/x.png")).toBe("https://a.co/x.png");
    expect(resolve("http://a.co:8080/x.png")).toBe("https://a.co:8080/x.png");
    expect(warnings).toEqual([]);
    expect(createImageResolver(dir, { online: false }).resolve("http://a.co/x.png")).toBeUndefined();
  });

  it("tells the images that were asked for over http, and takes what was downloaded", () => {
    const images = createImageResolver(dir);
    images.resolve("https://a.co/x.png");
    images.resolve("http://a.co/y.png");
    expect(images.insecure()).toEqual(["http://a.co/y.png"]);
    images.use("http://a.co/y.png", PNG);
    expect(images.resolve("http://a.co/y.png")).toBe(PNG);
  });

  it("warns once per missing, unsupported or invalid image", () => {
    const { resolve, warnings } = createImageResolver(dir);
    for (const src of ["gone.png", "gone.png", "notes.txt", "http://", "%E0%A4%A.png", "http://a.co:80:80/x.png"]) {
      expect(resolve(src)).toBeUndefined();
    }
    expect(warnings).toHaveLength(5);
    expect(warnings[0]).toBe("Image not found: gone.png");
  });

  it("stays fast with an address made of thousands of question marks", () => {
    const start = performance.now();
    createImageResolver(dir).resolve(`${"?".repeat(100_000)}\nx`);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  // UNC paths only exist on Windows.
  it.runIf(process.platform === "win32")("never touches network shares other than the document's own", () => {
    const { resolve, warnings } = createImageResolver(dir);
    for (const src of ["//evil.test/s/x.png", "%5C%5Cevil.test%5Cs%5Cx.png", "file://evil.test/s/x.png"]) {
      expect(resolve(src)).toBeUndefined();
    }
    expect(warnings).toHaveLength(3);
    for (const warning of warnings) expect(warning).toMatch(/^Image on another network location skipped/);
  });
});
