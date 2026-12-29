import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderFile, type Renderers } from "../../src/core/convert";
import type { RenderOptions } from "../../src/api";
import type { Output } from "../../src/core/links";

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "md2pdf-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const OPTIONS: RenderOptions = {
  onlineImages: true,
  dollarFormulas: true,
  pageSize: "A4",
  landscape: false,
  margins: "normal",
  style: "standard",
  pageNumbers: false,
  contents: false,
};
const FENCE = "```";

function setup(source: string, renderers: Partial<Renderers> = {}) {
  const file = path.join(dir, "a.md");
  writeFileSync(file, source);
  const all = {
    mathCss: vi.fn(async () => ".math-css{}"),
    draw: vi.fn<Renderers["draw"]>(async (inserts) => inserts.map(() => ({ content: "<i>drawn</i>" }))),
    findHardToRead: vi.fn(async () => [] as number[]),
    measureTables: vi.fn<Renderers["measureTables"]>(async () => []),
    download: vi.fn<Renderers["download"]>(async () => undefined),
    ...renderers,
  };
  return { all, run: (output?: Output, options?: Partial<RenderOptions>) => renderFile(file, { ...OPTIONS, ...options }, all, output) };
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

  it.each([
    [{}, 640, 44],
    [{ landscape: true }, 969, 44],
    [{ pageSize: "Letter" }, 662, 45],
    [{ pageSize: "Letter", landscape: true }, 902, 45],
    [{ margins: "narrow" }, 698, 48],
    [{ margins: "wide" }, 554, 38],
    [{ margins: "wide", pageSize: "Letter" }, 576, 39],
    [{ style: "compact" }, 640, 51],
    [{ margins: "narrow", landscape: true }, 1027, 48],
  ] as const)("fits formulas to the space that %o leaves", async (options, width, room) => {
    const { all, run } = setup("$a$", { draw: vi.fn(async () => [{ content: "A", shrinks: true }]) });
    await run(undefined, options);
    expect(all.findHardToRead).toHaveBeenCalledWith(expect.anything(), width);
    const [, given] = vi.mocked(all.draw).mock.calls[0]!;
    expect(Math.round(given)).toBe(room);
  });

  it("keeps the words of a table whole only when they fit between the margins", async () => {
    const { run } = setup("| RESPONSABLE | B | C | D | E |\n|---|---|---|---|---|\n| a | b | c | d | e |");
    expect((await run()).document).toContain('<th class="whole-words">RESPONSABLE');
    expect((await run(undefined, { margins: "wide" })).document).toContain("<th>RESPONSABLE");
  });

  it("fits the tables that are too wide, and only measures documents with tables", async () => {
    const table = "| a | b |\n|---|---|\n| 1 | 2 |";
    const { all, run } = setup(`${table}\n\nx\n\n${table}`, {
      measureTables: vi.fn(async () => [{ index: 1, size: 0.8, keepWords: true, longCells: [] }]),
    });
    const { document } = await run(undefined, { landscape: true });
    expect(document.match(/<table[^>]*>/g)).toEqual(["<table>", '<table class="tight keep-words" style="font-size:0.8em">']);
    expect(all.measureTables).toHaveBeenCalledWith(expect.stringContaining('<table data-table="1">'), 969, 7);
    const plain = setup("# Plain");
    await plain.run();
    expect(plain.all.measureTables).not.toHaveBeenCalled();
  });

  it("only changes the look of the document with its style", async () => {
    const { run } = setup("# Uno");
    const [standard, classic, compact] = await Promise.all(
      (["standard", "classic", "compact"] as const).map(async (style) => (await run(undefined, { style })).document),
    );
    const parts = (html: string) => /<style>([^]*)<\/style>([^]*)/.exec(html)!.slice(1) as [string, string];
    expect(new Set([standard, classic, compact].map((html) => parts(html!)[1])).size).toBe(1);
    expect(new Set([standard, classic, compact].map((html) => parts(html!)[0])).size).toBe(3);
  });

  it("says when a formula is only too wide in portrait", async () => {
    const { run } = setup("$a$ $b$", {
      draw: async () => [{ content: "A", shrinks: true }, { content: "B", shrinks: true }],
      findHardToRead: async (_document, width) => (width === 640 ? [0, 1] : [1]),
    });
    expect((await run()).warnings).toEqual([
      "Formula too wide to be printed at a readable size in portrait: a",
      "Formula too wide to be printed at a readable size: b",
    ]);
  });

  it("downloads the images of servers without https", async () => {
    const source = '`src="https://a.co/x.png"` ![x](http://a.co/x.png) ![y](http://a.co/y.png) ![z](https://a.co/z.png)';
    const { all, run } = setup(source, {
      download: vi.fn(async (address) => (address.endsWith("x.png") ? "data:image/png;base64,eA==" : undefined)),
    });
    const { document } = await run();
    expect(document).toContain('<code>src="https://a.co/x.png"</code>');
    expect(document).toContain('src="data:image/png;base64,eA=="');
    expect(document).toContain('src="https://a.co/y.png"');
    expect(all.download).toHaveBeenCalledTimes(2);
  });

  it("stops embedding downloaded images when they add up to too much", async () => {
    const image = `data:image/png;base64,${"A".repeat(20_000_000)}`;
    const source = Array.from({ length: 20 }, (_, i) => `![x](http://a.co/${i}.png)`).join("\n");
    const download = vi.fn(async () => image);
    const { run } = setup(source, { download });
    const { document } = await run();
    expect(document.length).toBeLessThan(300_000_000);
    expect(document).toContain('src="https://a.co/19.png"');
    expect(download.mock.calls.length).toBeLessThan(15);
  });

  it("names the headings that other PDFs can link to", async () => {
    const anchor = '<a hidden href="#uno"></a>';
    const { run } = setup("# Uno");
    expect((await run()).document).not.toContain(anchor);
    expect((await run({ dir, pdfs: { x: "x.pdf" } })).document).toContain(anchor);
  });

  it("numbers the pages only when asked", async () => {
    const { run } = setup("# Uno");
    expect((await run()).document).not.toContain("counter(page)");
    expect((await run(undefined, { pageNumbers: true })).document).toContain("counter(page)");
  });

  describe("contents", () => {
    /** Each line as "level title number", and what comes right after the contents. */
    async function contents(source: string, pages: Record<string, number> = {}, renderers?: Partial<Renderers>) {
      const { withPages, document } = await setup(source, renderers).run(undefined, { contents: true });
      const html = withPages?.(new Map(Object.entries(pages))) ?? document;
      const [, before, list, after] = /<body>([^]*?)<nav class="contents">([^]*?)<\/nav>([^]*)<\/body>/.exec(html) ?? [];
      const lines = [...(list ?? "").matchAll(/<li class="level-(\d)"><a href="([^"]*)"><span class="text">([^]*?)<\/span><span class="leader"><\/span><span class="page">(\d*)(?:&nbsp;)?<\/span><\/a><\/li>/g)];
      return { before, after, hrefs: lines.map((line) => line[2]), lines: lines.map(([, level, , text, page]) => `${level} ${text} ${page}`.trim()) };
    }

    it("lists the sections before the first one, without the title", async () => {
      const { before, after, lines, hrefs } = await contents("# Title\n\nIntro\n\n## Año 1\n\n### B\n\n#### C\n\n##### D\n\n## Año 1", { "a%C3%B1o-1": 2, b: 3, "a%C3%B1o-1-1": 12 });
      expect(lines).toEqual(["0 Año 1 2", "1 B 3", "2 C", "0 Año 1 12"]);
      expect(hrefs).toEqual(["#año-1", "#b", "#c", "#año-1-1"]);
      expect(before).toMatch(/<p>Intro<\/p>\s*$/);
      expect(after).toMatch(/^<h2 id="año-1">/);
    });

    it("starts the document when it has several main headings", async () => {
      const { before, lines } = await contents("# One\n\n# Two\n\n## Three");
      expect(before).toBe("");
      expect(lines).toEqual(["0 One", "0 Two", "1 Three"]);
    });

    it("is left out when there is nothing to choose from, and unless asked", async () => {
      expect((await contents("# Title\n\n## Only")).before).toBeUndefined();
      expect((await contents("Text")).before).toBeUndefined();
      const { document, withPages } = await setup("# A\n\n# B").run();
      expect(document).not.toContain("<nav");
      expect(withPages).toBeUndefined();
    });

    it("goes around whatever holds the first section", async () => {
      const { before, after } = await contents('<div align="center">\n\n# T\n\n<br>\n\n</div>\n\n<div>\n\n<img src="data:image/gif;base64,AA==">\n\n## A\n\n</div>\n\n## B');
      expect(before).toMatch(/<\/div>\s*$/);
      expect(after).toMatch(/^<div>/);
    });

    it("keeps the look of a heading, but not its links, images, notes or ids", async () => {
      const source = '## `a<b>` *x* [link](https://a.co) ![i](data:image/gif;base64,AA==) $y$ note[^1]\n\n## <b id="z">Z</b>\n\n## ![only](data:image/gif;base64,AA==)\n\n[^1]: Note';
      const { lines, after } = await contents(source);
      expect(lines).toEqual(["0 <code>a&lt;b&gt;</code> <em>x</em> link  <i>drawn</i> note", "0 <b>Z</b>"]);
      expect(after!.match(/id="z"/g)).toHaveLength(1);
    });

    it("stays at the top level after elements that are never closed", async () => {
      const { before, after } = await contents("# T\n\nsome<wbr>name\n\n- a\n- b\n\n## A\n\n## B");
      expect(before).toMatch(/<\/ul>\s*$/);
      expect(after).toMatch(/^<h2 id="a">/);
    });

    it("closes the formatting of a heading that is cut", async () => {
      const { lines } = await contents("## <b>Intro <h2>x</h2></b>\n\n## B");
      expect(lines).toEqual(["0 <b>Intro x</b>", "0 B"]);
    });

    it("gives sections that repeat an id their own page", async () => {
      const { lines, hrefs, after } = await contents('<h2 id="x">One</h2>\n\n<h2 id="x">Two</h2>', { x: 1, two: 4 });
      expect(lines).toEqual(["0 One 1", "0 Two 4"]);
      expect(hrefs).toEqual(["#x", "#two"]);
      expect(after).toContain('<h2 id="two">Two</h2>');
    });

    it("tells ids from the text of other attributes", async () => {
      const { lines, hrefs } = await contents('<h2 title=" id=">One</h2>\n\n## B', { b: 2 });
      expect(lines).toEqual(["0 One", "0 B 2"]);
      expect(hrefs).toEqual(["#one", "#b"]);
    });

    it("skips headings that only have a diagram", async () => {
      const { lines } = await contents(`<h2>\n\n${FENCE}mermaid\ngraph LR; A-->B\n${FENCE}\n\n</h2>\n\n## B\n\n## C`);
      expect(lines).toEqual(["0 B", "0 C"]);
    });

    it("finds the page of ids that end in a space", async () => {
      const { lines, hrefs } = await contents('<h2 id="a ">X</h2>\n\n## Y', { "a%20": 7 });
      expect(hrefs[0]).toBe("#a%20");
      expect(lines[0]).toBe("0 X 7");
    });

    it("finds the page of ids that need escaping", async () => {
      const { lines, hrefs } = await contents('<h2 id="a&amp;b &quot;c">X</h2>\n\n## Y', { "a&b%20%22c": 7 });
      expect(hrefs[0]).toBe("#a&amp;b%20&quot;c");
      expect(lines[0]).toBe("0 X 7");
    });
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
