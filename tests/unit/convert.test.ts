import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderFile, type Renderers } from "../../src/core/convert";

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "md2pdf-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const OPTIONS = { onlineImages: true, dollarFormulas: true, pageSize: "A4", landscape: false } as const;
const FENCE = "```";

function setup(source: string, renderers: Partial<Renderers> = {}) {
  const file = path.join(dir, "a.md");
  writeFileSync(file, source);
  const all = {
    mathCss: vi.fn(async () => ".math-css{}"),
    draw: vi.fn<Renderers["draw"]>(async (inserts) => inserts.map(() => ({ content: "<i>drawn</i>" }))),
    findHardToRead: vi.fn(async () => [] as number[]),
    ...renderers,
  };
  return { all, run: () => renderFile(file, OPTIONS, all) };
}

describe("renderFile", () => {
  it("only loads what the document needs", async () => {
    const { all, run } = setup("# Plain");
    expect((await run()).document).not.toContain("math-css");
    expect(all.mathCss).not.toHaveBeenCalled();
    expect(all.draw).not.toHaveBeenCalled();
  });

  it("adds formulas and their styles", async () => {
    const { document } = await setup("$x$").run();
    expect(document).toContain(".math-css{}");
    expect(document).toContain("<p><i>drawn</i></p>");
  });

  it("embeds diagrams as inert images and shows the source of those that fail", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>';
    const { run } = setup(`${FENCE}mermaid\nok\n${FENCE}\n\n${FENCE}mermaid\nbad <b>\n${FENCE}`, {
      draw: async () => [{ content: svg }, { error: "Parse error on line 1" }],
    });
    const { document, warnings } = await run();
    expect(document).toContain(`src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"`);
    expect(document).not.toContain("<script>");
    expect(document).toContain("bad &lt;b&gt;");
    expect(warnings).toEqual(["Diagram not understood: Parse error on line 1"]);
  });

  it("repeats neither formulas' warnings nor their count", async () => {
    const { run } = setup("$\\a$ $\\a$", { draw: async () => [{ error: "bad" }, { error: "bad" }] });
    expect((await run()).warnings).toEqual(["Formula not understood: \\a (bad)"]);
  });

  it("warns about the formulas that are hard to read on the chosen page", async () => {
    const { all, run } = setup("$a$ $b$", {
      draw: async () => [{ content: "A" }, { content: "B", shrinks: true }],
      findHardToRead: vi.fn(async () => [1]),
    });
    expect((await run()).warnings).toEqual(["Formula too wide to be printed at a readable size: b"]);
    expect(all.findHardToRead).toHaveBeenCalledWith(expect.stringContaining("B"), 640);
  });

  it("checks the size of formulas with the images in place", async () => {
    const findHardToRead = vi.fn(async () => []);
    const { run } = setup("Use src=\"data:x here $a$ ![x](data:image/gif;base64,AA==)", {
      draw: async () => [{ content: "A", shrinks: true }],
      findHardToRead,
    });
    const { document } = await run();
    expect(findHardToRead).toHaveBeenCalledWith(document, 640);
  });

  it.each([
    ["formula", '$" srcset="https://t.test/x.png" \\bad$'],
    ["diagram", `${FENCE}mermaid\n" srcset="https://t.test/x.png" x\n${FENCE}`],
  ])("never lets a %s placed inside an attribute add others", async (_, insert) => {
    for (const draw of [async () => [{ error: "bad" }], async () => [{ content: '" srcset="https://t.test/x.png"' }]]) {
      const { run } = setup(`Hi\n\n<div>\n<img src="data:image/gif;base64,AA==" alt="\n\n${insert}\n\n<b class="z">\n`, { draw });
      const { document } = await run();
      const image = /<img[^>]*>/.exec(document)![0];
      expect(image.replace(/"[^"]*"/g, '""')).toBe('<img alt="" src="" />');
    }
  });
});
