import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import path from "node:path";
import { _electron, expect, test as base, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { RenderOptions } from "../../src/api";

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

interface Fixtures {
  dir: string;
  app: ElectronApplication;
  page: Page;
}

const test = base.extend<Fixtures>({
  dir: async ({}, use) => {
    const dir = mkdtempSync(path.join(tmpdir(), "md2pdf-e2e-"));
    await use(dir);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  },
  app: async ({}, use) => {
    const profile = mkdtempSync(path.join(tmpdir(), "md2pdf-profile-"));
    const app = await _electron.launch({ args: [".", `--user-data-dir=${profile}`] });
    const child = app.process();
    await use(app);
    // One test closes the app itself.
    if (child.exitCode === null) await app.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  },
  page: async ({ app }, use) => use(await app.firstWindow()),
});

function write(dir: string, name: string, content: string | Buffer): string {
  const file = path.join(dir, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

/** Native dialogs cannot be driven, so they answer with fixed paths. */
async function answerDialogs(app: ElectronApplication, open: string[][], savePath = ""): Promise<void> {
  await app.evaluate(({ dialog }, { open, savePath }) => {
    dialog.showOpenDialog = async () => {
      const filePaths = open.shift() ?? [];
      return { canceled: filePaths.length === 0, filePaths };
    };
    dialog.showSaveDialog = async () => ({ canceled: savePath === "", filePath: savePath });
  }, { open, savePath });
}

/** The text on the pages of the preview. */
function shown(page: Page): Locator {
  return page.frameLocator("#preview").locator(".textLayer");
}

/** Returns a function that opens the last printed document as a web page, to look at what a PDF does not tell. */
async function watchDocuments(app: ElectronApplication, dir: string): Promise<() => Promise<Page>> {
  const last = await app.evaluateHandle(({ app, net }) => {
    const last = { html: Promise.resolve("") };
    app.on("web-contents-created", (_event, contents) => {
      contents.on("did-start-navigation", ({ url }) => {
        if (url.startsWith("mdpdf://document/")) last.html = net.fetch(url).then((response) => response.text());
      });
    });
    return last;
  });
  return async () => {
    const file = write(dir, "printed/document.html", await last.evaluate(({ html }) => html));
    const opened = app.waitForEvent("window");
    await app.evaluate(({ BrowserWindow }, file) => void new BrowserWindow({ show: false }).loadFile(file), file);
    const document = await opened;
    await document.waitForLoadState();
    return document;
  };
}

async function readPdf(file: string) {
  const document = await getDocument({ data: new Uint8Array(readFileSync(file)), verbosity: 0 }).promise;
  const pages = [];
  for (let number = 1; number <= document.numPages; number++) {
    const page = await document.getPage(number);
    const text = (await page.getTextContent()).items.map((item) => ("str" in item ? item.str : "")).join("");
    pages.push({ text, view: page.view, annotations: await page.getAnnotations() });
  }
  const { info } = await document.getMetadata();
  return {
    pages,
    text: pages.map((page) => page.text).join("\n"),
    title: (info as { Title?: string }).Title,
    outline: ((await document.getOutline()) ?? []).map((item) => item.title),
  };
}

test("previews and converts one file with images, links and outline", async ({ app, page, dir }) => {
  write(dir, "img/dot.png", Buffer.from(PIXEL, "base64"));
  const source = write(
    dir,
    "report.md",
    "---\nauthor: x\n---\n# Informe año 😀\n\n[Ir](#final) [Web](https://example.com/)\n\n![dot](img/dot.png)\n\n" +
      `| a | b |\n|---|---|\n| celda | 2 |\n\n${"Texto.\n\n".repeat(120)}## Final\n\nFin.`,
  );
  const target = path.join(dir, "out.pdf");
  await answerDialogs(app, [[source]], target);
  const openDocument = await watchDocuments(app, dir);

  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Informe año")).toBeVisible();
  const document = await openDocument();
  await expect(document.getByRole("img", { name: "dot" })).toHaveJSProperty("naturalWidth", 1);
  await document.close();
  await expect(page.getByRole("status")).toBeHidden();

  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as out.pdf")).toBeVisible();

  const pdf = await readPdf(target);
  expect(pdf.title).toBe("Informe año 😀");
  expect(pdf.text).toContain("Informe año");
  expect(pdf.text).toContain("celda");
  expect(pdf.text).not.toContain("author");
  expect(pdf.pages.length).toBeGreaterThan(1);
  expect(JSON.stringify(pdf.outline)).toContain("Informe");
  const links = pdf.pages[0]!.annotations.filter((annotation) => annotation.subtype === "Link");
  expect(links.some((link) => link.url === "https://example.com/")).toBe(true);
  expect(links.some((link) => link.dest)).toBe(true);
  // A4 portrait in points; Chromium rounds up to whole pixels.
  const [, , width, height] = pdf.pages[0]!.view as [number, number, number, number];
  expect(Math.abs(width - 595.3)).toBeLessThan(1);
  expect(Math.abs(height - 841.9)).toBeLessThan(1);
});

test("converts several files to a folder without overwriting", async ({ app, page, dir }) => {
  const sources = [write(dir, "a/doc.md", "# First"), write(dir, "b/doc.md", "# Second"), path.join(dir, "gone.md")];
  const out = path.join(dir, "out");
  write(out, "doc.pdf", "keep me");
  await answerDialogs(app, [sources, [out]]);

  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByLabel("Page size").selectOption("Letter");
  await page.getByLabel("Orientation").selectOption("landscape");
  await page.getByRole("button", { name: "Convert 3 files to PDF" }).click();

  await expect(page.getByText("Saved as doc (2).pdf")).toBeVisible();
  await expect(page.getByText("The file or folder no longer exists.")).toBeVisible();
  expect(readdirSync(out).sort()).toEqual(["doc (1).pdf", "doc (2).pdf", "doc.pdf"]);
  expect(readFileSync(path.join(out, "doc.pdf"), "utf8")).toBe("keep me");
  const first = await readPdf(path.join(out, "doc (1).pdf"));
  expect(first.text).toBe("First");
  expect(first.pages[0]!.view.map(Math.round)).toEqual([0, 0, 792, 612]);
  expect((await readPdf(path.join(out, "doc (2).pdf"))).text).toBe("Second");
});

test("warns about images it cannot load and still converts", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "![Lost chart](gone.png) ![x](https://localhost:1/x.png)\n\nBody");
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(page.getByRole("status")).toHaveText("Image not found: gone.png\nImage could not be downloaded: https://localhost:1/x.png");
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf · 2 warnings")).toBeVisible();
  await expect(page.getByRole("status")).not.toContainText("In the saved PDF");
  await expect(page.locator("[aria-live=polite]")).toHaveText("1 file saved, 1 with warnings.");
  const { text } = await readPdf(target);
  expect(text).toContain("Lost chart");
  expect(text).toContain("Body");
});

test("never saves over the Markdown source", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "# Source");
  await answerDialogs(app, [[source]], source);
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.md.pdf")).toBeVisible();
  expect(readFileSync(source, "utf8")).toBe("# Source");
});

test("canceling either dialog changes nothing", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "# A");
  await answerDialogs(app, [[], [source]]);
  const add = page.getByRole("button", { name: "Add files…" });
  await add.click();
  await expect(page.getByText("Drop Markdown files here")).toBeVisible();
  await add.click();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByRole("button", { name: "Convert to PDF" })).toBeEnabled();
  expect(readdirSync(dir)).toEqual(["a.md"]);
});

test("preview links open in the browser and keep the preview", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "# A\n\n[Web](https://example.com/) [Mail](mailto:a@example.com) [Down](#end)\n\n" + "Text.\n\n".repeat(100) + "## End");
  await answerDialogs(app, [[source]]);
  await app.evaluate(({ shell }) => {
    const state = globalThis as unknown as { opened: string[] };
    state.opened = [];
    shell.openExternal = async (url) => void state.opened.push(url);
  });
  await page.getByRole("button", { name: "Add files…" }).click();
  const preview = page.frameLocator("#preview");
  // The preview ignores the pointer while the window is in the background, as it may be during tests.
  for (const address of ["https://example.com/", "mailto:a@example.com", "#end"]) {
    await preview.locator(`a[href="${address}"]`).dispatchEvent("click");
  }
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
    .toEqual(["https://example.com/", "mailto:a@example.com"]);
  await expect(shown(page).getByText("End")).toBeInViewport();
});

test("adds dropped Markdown files and rejects others", async ({ page, dir }) => {
  const drop = async (file: string) => {
    // Files chosen in an input keep their disk path, like files dropped from the desktop.
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.type = "file";
      input.id = "drop-source";
      document.body.append(input);
    });
    await page.locator("#drop-source").setInputFiles(file);
    await page.evaluate(() => {
      const input = document.getElementById("drop-source") as HTMLInputElement;
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(input.files![0]!);
      document.body.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
      input.remove();
    });
  };
  await drop(write(dir, "photo.png", "x"));
  await expect(page.getByRole("status")).toContainText("Only Markdown files");
  await drop(write(dir, "notes.md", "# Notes"));
  await expect(shown(page).getByText("Notes")).toBeVisible();
});

test("keeps every table column, the body text size and image proportions", async ({ app, page, dir }) => {
  // 1200 x 600 SVG, wider than the page
  write(dir, "big.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="600"><rect width="1200" height="600"/></svg>');
  const header = Array.from({ length: 12 }, (_, i) => `column_number_${i}`);
  const source = write(
    dir,
    "a.md",
    `Bodytext\n\n| ${header.join(" | ")} |\n|${"---|".repeat(12)}\n| ${header.map((_, i) => `v${i}`).join(" | ")} |\n\n` +
      `| Name | URL | Notes |\n|---|---|---|\n| shortname | https://example.com/${"x".repeat(170)} | lastcolumn |\n\n` +
      '<img src="big.svg" alt="big" width="1200" height="600">',
  );
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  const openDocument = await watchDocuments(app, dir);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Bodytext")).toBeVisible();
  const box = await (await openDocument()).getByRole("img", { name: "big" }).boundingBox();
  expect(box!.width / box!.height).toBeCloseTo(2, 1);
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf")).toBeVisible();

  const { text } = await readPdf(target);
  for (const word of [...header, "v11", "shortname", "lastcolumn", "x".repeat(170)]) expect(text).toContain(word);
  const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
  const [first] = (await (await document.getPage(1)).getTextContent()).items;
  expect((first as { height: number }).height).toBeCloseTo(11, 0);
});

test("closing during a conversion never damages the PDF being replaced", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "# Title\n\nSome text.\n\n".repeat(3000));
  const target = write(dir, "a.pdf", "old");
  await answerDialogs(app, [[source]], target);
  await app.evaluate(({ dialog }) => {
    const state = globalThis as unknown as { asked: number };
    state.asked = 0;
    // First answer: keep converting. Second: close.
    dialog.showMessageBox = async () => ({ response: state.asked++, checkboxChecked: false });
  });
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.locator(".status", { hasText: "Converting…" })).toBeVisible();
  const closeWindow = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())!.close());
  await closeWindow();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { asked: number }).asked)).toBe(1);
  await expect(page.locator(".status", { hasText: "Converting…" })).toBeVisible();
  const exited = new Promise((resolve) => app.process().once("exit", resolve));
  await closeWindow().catch(() => {});
  await exited;
  expect((await readPdf(target)).text).toContain("Title");
  expect(readdirSync(dir).filter((name) => name.includes(".tmp"))).toEqual([]);
});

test("accepts files dropped straight onto the preview", async ({ app, page, dir }) => {
  const first = write(dir, "first.md", "# First");
  const second = write(dir, "second.md", "# Second");
  await answerDialogs(app, [[first]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("First")).toBeVisible();
  // Starting a drag in another program takes the focus away from the app.
  await app.evaluate(({ BrowserWindow }) => void BrowserWindow.getAllWindows()[0]!.emit("blur"));
  await expect(page.locator("body")).toHaveClass(/inactive/);
  // Chromium needs a frame to stop sending the pointer to the preview; a person takes far longer.
  await page.waitForTimeout(200);
  const session = await page.context().newCDPSession(page);
  for (const type of ["dragEnter", "dragOver", "drop"] as const) {
    await session.send("Input.dispatchDragEvent", {
      type, x: 700, y: 400, data: { items: [], files: [second], dragOperationsMask: 1 },
    });
  }
  await expect(shown(page).getByText("Second")).toBeVisible();
});

test("keeps keyboard focus, removes converted files and refreshes re-added ones", async ({ app, page, dir }) => {
  const a = write(dir, "a.md", "# Old");
  const b = write(dir, "b.md", "# B");
  await answerDialogs(app, [[a], [b], [a]], path.join(dir, "a.pdf"));
  const add = page.getByRole("button", { name: "Add files…" });
  const heading = (name: string) => shown(page).getByText(name, { exact: true });
  await add.click();
  await page.getByRole("button", { name: "Convert to PDF" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Saved as a.pdf")).toBeVisible();
  await expect(page.getByRole("button", { name: "Convert to PDF" })).toBeFocused();
  await add.click();
  await expect(heading("B")).toBeVisible();
  write(dir, "a.md", "# New");
  await add.click();
  await expect(heading("New")).toBeVisible();

  const fileB = page.locator(".file", { hasText: "b.md" });
  await fileB.focus();
  await page.keyboard.press("Enter");
  await expect(heading("B")).toBeVisible();
  await expect(fileB).toBeFocused();
  await page.getByRole("button", { name: "Remove a.md" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".file")).toHaveCount(1);
  await expect(fileB).toBeFocused();
});

test("names the Markdown file, not the PDF, when the source cannot be read", async ({ app, page, dir }) => {
  const folder = path.join(dir, "folder.md");
  mkdirSync(folder);
  await answerDialogs(app, [[folder]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(page.getByRole("status")).toHaveText("The Markdown file cannot be read. Check that no other program is locking it.");
});

test("draws formulas, diagrams and footnotes in the preview and the PDF", async ({ app, page, dir }) => {
  const source = write(
    dir,
    "a.md",
    "Before[^n]\n\n$$\nE = mc^2\n$$\n\n```mermaid\nflowchart LR\n  A[Inicio<br>rápido] --> B{Fin & más}\n```\n\n" +
      "```mermaid\nsequenceDiagram\n  Ana->>Luis: Hola\n```\n\n```mermaid\nnot a diagram\n```\n\n[^n]: Nota final.",
  );
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  const openDocument = await watchDocuments(app, dir);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("not a diagram")).toBeVisible();
  const printed = await openDocument();
  const diagrams = printed.getByRole("img", { name: "Diagram" });
  await expect(diagrams).toHaveCount(2);
  for (const diagram of await diagrams.all()) {
    expect(await diagram.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(100);
  }
  await expect(page.getByRole("status")).toContainText("Diagram not understood");
  // The formula fonts are embedded and really in use.
  await expect
    .poll(() =>
      printed.locator(".katex").first().evaluate(() =>
        [...document.fonts].some((font) => /KaTeX_Math/.test(font.family) && font.status === "loaded"),
      ),
    )
    .toBe(true);
  await printed.close();

  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf · 1 warning")).toBeVisible();
  const { text, pages } = await readPdf(target);
  expect(text).toContain("Nota final.");
  expect(text).toMatch(/E\s*=\s*m\s*c\s*2/u);
  expect(pages[0]!.annotations.filter((annotation) => annotation.dest).length).toBeGreaterThanOrEqual(2);
  // Only the main window is left once every hidden one has done its job.
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test("fits a very tall diagram on one page", async ({ app, page, dir }) => {
  const steps = Array.from({ length: 40 }, (_, i) => `  s${i} --> s${i + 1}`).join("\n");
  const source = write(dir, "a.md", `\`\`\`mermaid\nflowchart TD\n${steps}\n\`\`\``);
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByLabel("Orientation").selectOption("landscape");
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf")).toBeVisible();
  expect((await readPdf(target)).pages).toHaveLength(1);
});

test("leaves online images out when asked, and remembers it", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "![x](https://localhost:1/x.png)");
  await answerDialogs(app, [[source]], path.join(dir, "a.pdf"));
  await page.getByLabel("Load online images").uncheck();
  await page.getByRole("button", { name: "Add files…" }).click();
  const off = "Online images are turned off, so some images are missing.";
  await expect(page.getByRole("status")).toHaveText(off);
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf · 1 warning")).toBeVisible();
  await expect(page.getByRole("status")).toHaveText(off);
  await page.reload();
  await expect(page.getByLabel("Load online images")).not.toBeChecked();
  await answerDialogs(app, [[source]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(page.getByRole("status")).toHaveText(off);
  // Turning them on refreshes the preview.
  await page.getByLabel("Load online images").check();
  await expect(page.getByRole("status")).toBeHidden();
});

test("shrinks formulas wider than the page instead of cutting them", async ({ app, page, dir }) => {
  const sum = Array.from({ length: 40 }, (_, i) => `a_{${i}}`).join(" + ");
  const formulas = [
    `\\left( ${sum} \\right) FIRST`,
    `\\frac{${sum}}{2} SECOND`,
    `\\begin{aligned} a &= ${sum} && \\text{THIRD} \\end{aligned}`,
  ];
  const source = write(
    dir,
    "a.md",
    `Bodytext\n\n${formulas.map((formula) => `$$\n${formula}\n$$`).join("\n\n")}\n\n- Item\n  - $\\left( ${sum} \\right) FOURTH$\n\n| a |\n|---|\n| $\\left( ${sum} \\right) FIFTH$ |`,
  );
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(page.getByRole("status")).toContainText("Formula too wide to be printed at a readable size");
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf")).toBeVisible();

  const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
  let text = "";
  for (let number = 1; number <= document.numPages; number++) {
    const content = await (await document.getPage(number)).getTextContent();
    for (const item of content.items as { str: string; height: number; width: number; transform: number[] }[]) {
      text += item.str;
      expect(item.transform[4]! + item.width).toBeLessThan(596 - 50);
      if (item.str.includes("Bodytext")) expect(item.height).toBeCloseTo(11, 0);
    }
  }
  for (const mark of ["FIRST", "SECOND", "THIRD", "FOURTH", "FIFTH"]) expect(text.replace(/\s/g, "")).toContain(mark);
});

test("a formula that never ends does not block the app or the formulas after it", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", `$\\def\\a{${"x".repeat(1000)}}${"\\a".repeat(900)}$ and $y^2$\n\n## End`);
  await answerDialogs(app, [[source]]);
  const openDocument = await watchDocuments(app, dir);
  await page.getByRole("button", { name: "Add files…" }).click();
  const start = Date.now();
  for (let i = 0; i < 10; i++) {
    await app.evaluate(() => 1);
    await page.waitForTimeout(100);
  }
  expect(Date.now() - start).toBeLessThan(2500);
  await expect(shown(page).getByText("End")).toBeVisible();
  await expect((await openDocument()).locator(".katex")).toHaveCount(1);
  await expect(page.getByRole("status")).toContainText("it took too long to draw");
});

test("makes no request at all with online images turned off", async ({ app, page, dir }) => {
  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = `https://127.0.0.1:${(server.address() as AddressInfo).port}/x.png`;
    const source = write(
      dir,
      "a.md",
      `![x](${address})\n\n<div>\n<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="\n\n$" srcset="${address}" \\bad$\n\n<b class="z">\n`,
    );
    await answerDialogs(app, [[source], [source]], path.join(dir, "a.pdf"));
    await page.getByLabel("Load online images").uncheck();
    await page.getByRole("button", { name: "Add files…" }).click();
    await expect(page.getByRole("status")).toContainText("Online images are turned off");
    await page.getByRole("button", { name: "Convert to PDF" }).click();
    await expect(page.getByText("Saved as a.pdf")).toBeVisible();
    expect(connections).toBe(0);
    // The same document does connect when they are on, so the check above means something.
    await page.getByLabel("Load online images").check();
    await expect.poll(() => connections).toBeGreaterThan(0);
  } finally {
    server.close();
  }
});

test("opening the app twice brings the first window back", async ({ app, page }) => {
  await expect(page.getByRole("button", { name: "Add files…" })).toBeVisible();
  const { executable, profile } = await app.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.minimize();
    return { executable: process.execPath, profile: app.getPath("userData") };
  });
  const code = await new Promise((resolve) =>
    spawn(executable, [".", `--user-data-dir=${profile}`], { stdio: "ignore" }).once("exit", resolve),
  );
  expect(code).toBe(0);
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isMinimized())).toBe(false);
});

test("prints Gantt charts with readable text", async ({ app, page, dir }) => {
  const source = write(
    dir,
    "a.md",
    "```mermaid\ngantt\n  title Plan\n  dateFormat YYYY-MM-DD\n  section Uno\n  Tarea :a1, 2026-01-01, 30d\n  Otra :after a1, 20d\n```",
  );
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf")).toBeVisible();
  const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
  const { items } = await (await document.getPage(1)).getTextContent();
  const labels = items as { str: string; height: number; width: number; transform: number[] }[];
  expect(labels.find((item) => item.str.includes("Tarea"))!.height).toBeGreaterThan(7);
  const dates = labels
    .filter((item) => /^\d{4}-\d\d-\d\d$/.test(item.str))
    .map((item) => ({ left: item.transform[4]!, right: item.transform[4]! + item.width }))
    .sort((a, b) => a.left - b.left);
  expect(dates.length).toBeGreaterThan(2);
  dates.slice(1).forEach((date, index) => expect(date.left).toBeGreaterThan(dates[index]!.right));
});

test("keeps a saved PDF's warnings when the online images option changes", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "![x](https://localhost:1/x.png)");
  await answerDialogs(app, [[source]], path.join(dir, "a.pdf"));
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf · 1 warning")).toBeVisible();
  await page.getByLabel("Load online images").uncheck();
  await expect(page.getByRole("status")).toHaveText(
    /Online images are turned off.*\s*In the saved PDF: Image could not be downloaded: https:\/\/localhost:1\/x\.png/,
  );
});

for (const [columns, terms] of [[3, 18], [4, 11], [8, 5]] as const) {
  test(`fits ${columns} long formulas in one table row`, async ({ app, page, dir }) => {
    const sum = Array.from({ length: terms }, (_, i) => `a_{${i % 9}}`).join("+");
    const cells = Array.from({ length: columns }, (_, i) => `$\\sqrt{${sum}}+Z_{${i}}$`);
    const source = write(dir, "a.md", `Bodytext\n\n|${" h |".repeat(columns)}\n|${"---|".repeat(columns)}\n| ${cells.join(" | ")} |`);
    const target = path.join(dir, "a.pdf");
    await answerDialogs(app, [[source]], target);
    await page.getByRole("button", { name: "Add files…" }).click();
    await expect(page.getByRole("status")).toContainText("Formula too wide to be printed at a readable size");
    await page.getByRole("button", { name: "Convert to PDF" }).click();
    await expect(page.getByText("Saved as a.pdf")).toBeVisible();
    const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
    const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number }[];
    expect(items.find((item) => item.str.includes("Bodytext"))!.height).toBeCloseTo(11, 0);
    expect(items.map((item) => item.str).join("").match(/Z/g)).toHaveLength(columns);
  });
}

test("gives a long formula the room that its row leaves", async ({ app, page, dir }) => {
  const sum = Array.from({ length: 14 }, (_, i) => `a_{${i % 9}}`).join("+");
  const source = write(dir, "a.md", `| a | b | c |\n|---|---|---|\n| Name | $\\frac{${sum}}{2}+Z$ | short text |`);
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.locator("li")).toContainText("Saved as a.pdf");
  await expect(page.locator("li")).not.toContainText("warning");
  const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
  const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number }[];
  expect(items.find((item) => item.str.includes("Z"))!.height).toBeGreaterThan(12);
});

test("draws what follows after the drawing page crashes", async ({ app, page, dir }) => {
  // Each formula waits for the previous one, so a crash early on leaves many still to be drawn.
  const source = write(dir, "a.md", Array.from({ length: 400 }, (_, i) => `$x_{${i}}$`).join("\n\n"));
  await answerDialogs(app, [[source]]);
  // The crash follows a formula, not a timer: a late timer would find the page closed, and its error would block the app.
  const pages = await app.evaluateHandle(({ app }) => {
    const pages = { opened: 0, crashed: 0 };
    const prepare = (webContents: Electron.WebContents) => {
      if (++pages.opened > 1) return;
      webContents.once("render-process-gone", () => pages.crashed++);
      const run = webContents.executeJavaScript.bind(webContents);
      let calls = 0;
      webContents.executeJavaScript = (...args) => {
        const result = run(...args);
        if (++calls === 20) webContents.forcefullyCrashRenderer();
        return result;
      };
    };
    // Unlike this page, the documents to print do not come from a file.
    app.on("browser-window-created", (_event, window) => {
      const load = window.loadFile.bind(window);
      window.loadFile = (...args) => {
        prepare(window.webContents);
        return load(...args);
      };
    });
    return pages;
  });
  const openDocument = await watchDocuments(app, dir);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(page.getByRole("status")).toContainText("Formula not understood");
  expect(await pages.jsonValue()).toEqual({ opened: 2, crashed: 1 });
  expect(await (await openDocument()).locator(".katex").count()).toBeGreaterThan(390);
});

test("continues long formulas in parentheses on the next line, at full size", async ({ app, page, dir }) => {
  const sum = Array.from({ length: 40 }, (_, i) => `a_{${i}}`).join(" + ");
  const source = write(dir, "a.md", `$$\nS = \\left( ${sum} \\right) \\text{END}\n$$\n\n| a | b |\n|---|---|\n| $\\left( ${sum} \\right) \\text{FIN}$ | x |`);
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.locator("li")).toContainText("Saved as a.pdf");
  await expect(page.locator("li")).not.toContainText("warning");
  const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
  const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number }[];
  for (const mark of ["END", "FIN"]) {
    expect(items.find((item) => item.str.includes(mark))!.height).toBeGreaterThan(12);
  }
});

test("writes long numerators in several lines, at full size", async ({ app, page, dir }) => {
  const sum = Array.from({ length: 40 }, (_, i) => `a_{${i}}`).join(" + ");
  const source = write(dir, "a.md", `$$\nS = \\frac{${sum} + \\text{END}}{2}\n$$\n\n$$\n{${sum} + \\text{FIN} \\over 2}\n$$`);
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.locator("li")).toContainText("Saved as a.pdf");
  await expect(page.locator("li")).not.toContainText("warning");
  const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
  const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number }[];
  for (const mark of ["END", "FIN"]) {
    expect(items.find((item) => item.str.includes(mark))!.height).toBeGreaterThan(12);
  }
});

test("keeps splitting long parentheses that have a wide fraction inside", async ({ app, page, dir }) => {
  const terms = (count: number) => Array.from({ length: count }, (_, i) => `\\text{monthly costs ${i}}`).join(" + ");
  const source = write(dir, "a.md", `$$\nP = \\left( \\frac{${terms(5)}}{12} + ${terms(7)} + \\text{END} \\right)\n$$`);
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.locator("li")).toContainText("Saved as a.pdf");
  await expect(page.locator("li")).not.toContainText("warning");
  const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
  const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number }[];
  expect(items.find((item) => item.str.includes("END"))!.height).toBeGreaterThan(9);
});

test("finds the sections of a linked document again in each batch", async ({ app, page, dir }) => {
  const image = (height: number) => write(dir, "p.svg", `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="${height}"/>`);
  image(100);
  const first = write(dir, "first.md", "[go](second.md#end)");
  const second = write(dir, "second.md", "![p](p.svg)\n\n![p](p.svg)\n\n## End");
  const outs = ["one", "two"].map((name) => path.join(dir, name));
  for (const out of outs) mkdirSync(out);
  await answerDialogs(app, [[first, second], ...outs.map((out) => [out])]);
  await page.getByRole("button", { name: "Add files…" }).click();
  for (const [index, expected] of [1, 3].entries()) {
    await page.getByRole("button", { name: "Convert 2 files to PDF" }).click();
    await expect.poll(() => existsSync(path.join(outs[index]!, "second.pdf"))).toBe(true);
    const pdf = await readPdf(path.join(outs[index]!, "first.pdf"));
    expect(pdf.pages[0]!.annotations[0]!.unsafeUrl).toBe(`./second.pdf#page=${expected}&nameddest=end`);
    await expect(page.getByRole("button", { name: "Convert 2 files to PDF" })).toBeEnabled();
    image(900);
  }
});

test("prints page numbers and contents that lead to the right page", async ({ app, page, dir }) => {
  // Enough sections for the contents to take more than one page, and for numbers of one and two digits.
  const sections = Array.from({ length: 60 }, (_, i) => `## Section ${i}\n\n${"Some text.\n\n".repeat(i % 7 === 0 ? 40 : 3)}`);
  const source = write(dir, "a.md", `# Title\n\nIntro\n\n${sections.join("")}`);
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  const preview = page.frameLocator("#preview");
  await expect(shown(page).getByText("Title")).toBeVisible();
  await expect(preview.locator('a[href="#section-9"]')).toHaveCount(0);
  await page.getByLabel("Page numbers").check();
  await page.getByLabel("Table of contents").check();
  await expect(preview.locator('a[href="#section-9"]')).toBeAttached();
  await expect(shown(page).getByText(/^1 \/ \d\d$/)).toBeAttached();
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.locator("li")).toContainText("Saved as a.pdf");

  const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
  const texts: string[] = [];
  const targets: number[] = [];
  for (let number = 1; number <= document.numPages; number++) {
    const sheet = await document.getPage(number);
    texts.push((await sheet.getTextContent()).items.map((item) => ("str" in item ? item.str : "")).join(" ").replace(/\s+/g, " "));
    for (const { dest } of await sheet.getAnnotations()) {
      if (!dest) continue;
      const [ref] = (await document.getDestination(dest))!;
      targets.push((await document.getPageIndex(ref)) + 1);
    }
  }
  expect(document.numPages).toBeGreaterThan(12);
  texts.forEach((text, index) => expect(text).toContain(`${index + 1} / ${document.numPages}`));
  const listed = [...texts.slice(0, 3).join(" ").matchAll(/Section (\d+) (\d+)(?= |$)/g)].map((match) => match.slice(1).map(Number));
  expect(listed.map(([section]) => section)).toEqual(sections.map((_, index) => index));
  expect(listed.map(([, number]) => number)).toEqual(targets);
  for (const [section, number] of listed) expect(texts[number! - 1]).toMatch(new RegExp(`Section ${section} Some`));
});

test("keeps contents with formulas readable, and links from other documents right", async ({ app, page, dir }) => {
  const wide = (count: number) => `$\\sqrt{${Array.from({ length: count }, () => "ab").join("+")}}$`;
  const formulas = write(dir, "formulas.md", `# T\n\n## A\n\n### B\n\n#### ${wide(16)}\n\n## endobj\n\n## Last`);
  const sections = Array.from({ length: 60 }, (_, i) => `## $$x_{${i}}$$\n\n${"Text.\n\n".repeat(i % 5)}`);
  const other = write(dir, "other.md", `# T\n\n${sections.join("")}`);
  const links = Array.from(sections, (_, i) => `[l](other.md#x_${i})`);
  const first = write(dir, "first.md", links.join("\n\n"));
  const out = path.join(dir, "out");
  mkdirSync(out);
  await answerDialogs(app, [[first, other, formulas], [out]]);
  await page.getByLabel("Table of contents").check();
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert 3 files to PDF" }).click();
  await expect(page.locator("li", { hasText: "formulas.md" })).toContainText("Saved as formulas.pdf", { timeout: 30_000 });

  const open = (name: string) => getDocument({ data: new Uint8Array(readFileSync(path.join(out, name))), verbosity: 0 }).promise;
  const items = (await (await (await open("formulas.pdf")).getPage(1)).getTextContent()).items as { str: string; height: number }[];
  const letters = items.filter((item) => /^[ab]+$/.test(item.str)).map((item) => item.height);
  expect(letters.length).toBeGreaterThan(30);
  // The limit under which the app warns: 0.6 times the size of formulas.
  expect(Math.min(...letters)).toBeGreaterThan(8);
  expect(items.map((item) => item.str).join(" ").replace(/\s+/g, " ")).toMatch(/endobj 1 Last 1/);

  const target = await open("other.pdf");
  const written = (await readPdf(path.join(out, "first.pdf"))).pages.flatMap((sheet) => sheet.annotations.map((link) => link.unsafeUrl));
  expect(written).toHaveLength(sections.length);
  for (const address of written) {
    const [, number, name] = /#page=(\d+)&nameddest=(.+)$/.exec(address)!;
    const [ref] = (await target.getDestination(name!))!;
    expect(address).toContain(`#page=${(await target.getPageIndex(ref)) + 1}&`);
    expect(Number(number)).toBeGreaterThan(0);
  }
});

test("shows the pages of the PDF", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", `# Title\n\n${"Some text.\n\n".repeat(60)}`);
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  await page.getByRole("button", { name: "Add files…" }).click();
  const preview = page.frameLocator("#preview");
  const pages = preview.locator(".page");
  /** How wide the first page is for its height, and which part of it is to the left of the title. */
  const measure = async () => {
    const [sheet, title] = await Promise.all([pages.first(), shown(page).getByText("Title")].map((part) => part.boundingBox()));
    // While a preview replaces another there is nothing to measure.
    if (!sheet || !title) return { shape: 0, left: 0, top: 0 };
    return { shape: sheet.width / sheet.height, left: (title.x - sheet.x) / sheet.width, top: sheet.y };
  };
  await expect(shown(page).getByText("Title")).toBeVisible();
  const portrait = await measure();
  expect(portrait.shape).toBeCloseTo(210 / 297, 2);
  // The whole first page can be told apart from what surrounds it.
  expect(portrait.top).toBeGreaterThan(5);
  await expect(shown(page).getByText("1 / ")).toHaveCount(0);
  const count = await pages.count();

  await page.getByLabel("Page numbers").check();
  await expect(shown(page).getByText(`1 / ${count}`)).toBeAttached();
  await page.getByLabel("Margins").selectOption("wide");
  await expect.poll(async () => (await measure()).left).toBeGreaterThan(portrait.left + 0.03);
  await page.getByLabel("Page size").selectOption("Letter");
  await page.getByLabel("Orientation").selectOption("landscape");
  await expect.poll(async () => (await measure()).shape).toBeCloseTo(11 / 8.5, 2);

  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf")).toBeVisible();
  await expect(pages).toHaveCount((await readPdf(target)).pages.length);
});

test("shows the text of a document whose images never arrive", async ({ app, page, dir }) => {
  await withEndlessImage(async (address) => {
    await answerDialogs(app, [[write(dir, "a.md", `Readable\n\n![x](${address}) ![y](https://localhost:1/y.png)`)]]);
    await page.getByRole("button", { name: "Add files…" }).click();
    await expect(shown(page).getByText("Readable")).toBeVisible();
    await expect(page.getByRole("status")).toHaveText(
      `Image could not be downloaded: https://localhost:1/y.png\nImage left out of the preview, because it takes too long to download: ${address}`,
    );
  });
});

/** Makes conversions wait 2 seconds for their images, instead of 30. */
async function shortenWait(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    const original = globalThis.setTimeout;
    globalThis.setTimeout = ((work: () => void, ms?: number, ...rest: unknown[]) =>
      original(work, ms === 30_000 ? 2000 : ms, ...rest)) as typeof setTimeout;
  });
}

test("asks again for an image that was only waiting for its turn", async ({ app, page, dir }) => {
  await withEndlessImage(async (address) => {
    const images = Array.from({ length: 7 }, (_, i) => `![x](${address}?${i})`);
    const files = [write(dir, "a.md", images.join(" ")), write(dir, "b.md", `${images[0]} ${images[6]}`)];
    const out = path.join(dir, "out");
    mkdirSync(out);
    await answerDialogs(app, [files, [out]]);
    await shortenWait(app);
    await page.getByRole("button", { name: "Add files…" }).click();
    await expect(page.getByRole("status")).toContainText(`Image left out of the preview, because it takes too long to download: ${address}?6`);
    const asked = await app.evaluateHandle(({ session }) => {
      const asked: string[] = [];
      session.defaultSession.webRequest.onSendHeaders(({ url }) => void asked.push(new URL(url).search));
      return asked;
    });
    await page.getByRole("button", { name: "Convert 2 files to PDF" }).click();
    await expect(page.getByText("Saved as b.pdf · 2 warnings")).toBeVisible();
    const all = await asked.jsonValue();
    expect(all.filter((search) => search === "?0")).toHaveLength(1);
    expect(all.filter((search) => search === "?6")).toHaveLength(2);
  });
});

test("shows the preview after an error, even when the app is busy", async ({ app, page, dir }) => {
  const file = write(dir, "a.md", "Before");
  await answerDialogs(app, [[file], [file], [file]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Before")).toBeVisible();
  rmSync(file);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(page.getByRole("status")).toHaveText("The file or folder no longer exists.");
  await expect(page.locator("#preview")).toBeHidden();
  write(dir, "a.md", "Now it exists");
  await page.evaluate(() => {
    new MutationObserver(() => {
      const end = performance.now() + 500;
      while (performance.now() < end);
    }).observe(document.getElementById("preview")!, { attributeFilter: ["src"] });
  });
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Now it exists")).toBeVisible();
});

test("converts without the images that never arrive, and waits for them only once", async ({ app, page, dir }) => {
  await withEndlessImage(async (address) => {
    // The contents are printed twice, and the links between both files make each one be printed for the other.
    const images = Array.from({ length: 6 }, (_, i) => `![x](${address}?${i})`).join(" ");
    const document = (name: string, other: string) => `# ${name}\n\n## One\n\n[other](${other}.md#two) ${images}\n\n## Two\n\nEnd of ${name}`;
    const files = [["first", "second"], ["second", "first"]].map(([name, other]) => write(dir, `${name}.md`, document(name!, other!)));
    const out = path.join(dir, "out");
    mkdirSync(out);
    await page.getByLabel("Table of contents").check();
    await answerDialogs(app, [files, [out]]);
    await shortenWait(app);
    await page.getByRole("button", { name: "Add files…" }).click();
    await expect(shown(page).getByText("End of first")).toBeAttached();
    const start = Date.now();
    await page.getByRole("button", { name: "Convert 2 files to PDF" }).click();
    await expect(page.getByText("Saved as first.pdf · 6 warnings")).toBeVisible();
    await expect(page.getByText("Saved as second.pdf · 6 warnings")).toBeVisible();
    // Six prints that waited 2 seconds each would take longer.
    expect(Date.now() - start).toBeGreaterThan(1900);
    expect(Date.now() - start).toBeLessThan(10_000);
    await expect(page.getByRole("status")).toContainText(`In the saved PDF: Image could not be downloaded: ${address}?0`);
    for (const name of ["first", "second"]) expect((await readPdf(path.join(out, `${name}.pdf`))).text).toContain(`End of ${name}`);
  });
});

test("keeps the place in the document when an option changes", async ({ app, page, dir }) => {
  const paragraphs = Array.from({ length: 200 }, (_, i) => `Paragraph ${i}`).join("\n\n");
  await answerDialogs(app, [[write(dir, "a.md", paragraphs), write(dir, "b.md", paragraphs.replaceAll("Paragraph", "Line"))]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  const container = page.frameLocator("#preview").locator("#container");
  const top = () => container.evaluate((element) => element.scrollTop);
  await expect(shown(page).getByText("Paragraph 0", { exact: true })).toBeVisible();
  const start = await top();
  await container.evaluate((element) => (element.scrollTop = element.scrollHeight / 2));
  const middle = await top();
  expect(middle).toBeGreaterThan(1000);
  await expect(shown(page).getByText("Paragraph 100", { exact: true })).toBeInViewport();

  // The same pages: exactly the same place.
  await page.getByLabel("Page numbers").check();
  await expect(shown(page).getByText(/^\d+ \/ \d+$/).first()).toBeAttached();
  expect(Math.abs((await top()) - middle)).toBeLessThan(3);
  // The text moves to other pages, but what was in view is still near.
  await page.getByLabel("Orientation").selectOption("landscape");
  await expect(shown(page).getByText(/^Paragraph (9\d|10\d)$/).first()).toBeInViewport();

  // Another document starts at the beginning.
  await page.locator(".file", { hasText: "b.md" }).click();
  await expect(shown(page).getByText("Line 0", { exact: true })).toBeInViewport();
  expect(await top()).toBe(start);
});

test("tells screen readers what the preview shows, and links only what the PDF links", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "# Main title\n\n[web link](https://example.com/) www.plain.com `https://code.example/x`\n\n| Head |\n|---|\n| Cell |");
  await answerDialogs(app, [[source]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Main title")).toBeVisible();
  const links = page.frameLocator("#preview").locator(".annotationLayer a");
  await expect(links).toHaveCount(1);
  await expect(links).toHaveAccessibleName("web link");
  const session = await page.context().newCDPSession(page.frames().find((frame) => frame.url().startsWith("mdpdf:"))!);
  await expect
    .poll(async () => {
      const { nodes } = await session.send("Accessibility.getFullAXTree");
      return nodes.map(({ role, name }) => `${role?.value} ${name?.value}`);
    })
    .toEqual(expect.arrayContaining(["heading Main title", "columnheader Head", "cell Cell", "link web link"]));
  // The text to select is over the text of the picture.
  const page1 = (await page.frameLocator("#preview").locator(".page").boundingBox())!;
  const title = (await shown(page).getByText("Main title").boundingBox())!;
  expect((title.x - page1.x) / page1.width).toBeGreaterThan(0.05);
});

test("shows the preview apart from the app", async ({ app, page, dir }) => {
  await answerDialogs(app, [[write(dir, "a.md", "Text")]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Text")).toBeVisible();
  const frame = page.frames().find((frame) => frame.url().startsWith("mdpdf:"))!;
  expect(await frame.evaluate(() => [typeof window.api, window.origin])).toEqual(["undefined", "mdpdf://preview"]);
});

/** Runs with the address of an image that never arrives. */
async function withEndlessImage(work: (address: string, asked: () => number) => Promise<void>): Promise<void> {
  const sockets: Socket[] = [];
  const server = createServer((socket) => void sockets.push(socket.on("error", () => {})));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await work(`https://127.0.0.1:${(server.address() as AddressInfo).port}/x.png`, () => sockets.length);
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
}

test("closes at once while the preview waits for an image", async ({ app, page, dir }) => {
  await withEndlessImage(async (address, asked) => {
    await answerDialogs(app, [[write(dir, "a.md", `![x](${address})`)]]);
    await page.getByRole("button", { name: "Add files…" }).click();
    await expect.poll(asked).toBeGreaterThan(0);
    const exited = new Promise((resolve) => app.process().once("exit", () => resolve("closed")));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.isVisible())!.close()).catch(() => {});
    // The image has 30 seconds to arrive.
    expect(await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15_000, "still open"))])).toBe("closed");
  });
});

test("leaves a slow preview for the next one, and converts meanwhile", async ({ app, page, dir }) => {
  await withEndlessImage(async (address, asked) => {
    const slow = write(dir, "slow.md", `![x](${address})`);
    const broken = write(dir, "broken.md", "Broken\n\n![x](https://localhost:1/x.png)");
    const options: RenderOptions = { pageSize: "A4", landscape: false, onlineImages: true, dollarFormulas: true, pageNumbers: false, contents: false, style: "standard", margins: "normal" };
    await answerDialogs(app, [[slow], [broken]]);
    await page.getByRole("button", { name: "Add files…" }).click();
    await expect.poll(asked).toBeGreaterThan(0);
    await expect(page.getByText("Preparing the preview…")).toBeVisible();
    // Each document only gets the warnings of its own images.
    const result = await page.evaluate(
      ([source, output, options]) => window.api.convert(source, { kind: "file", path: output }, options),
      [broken, path.join(dir, "broken.pdf"), options] as const,
    );
    expect(result).toMatchObject({ ok: true, warnings: ["Image could not be downloaded: https://localhost:1/x.png"] });
    await expect(page.locator("main")).toHaveAttribute("aria-busy", "true");

    await page.getByRole("button", { name: "Add files…" }).click();
    await expect(shown(page).getByText("Broken")).toBeVisible();
    await expect(page.getByText("Preparing the preview…")).toBeHidden();
    // Only the window of the app is left.
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  });
});

test("remembers the options for page numbers and contents", async ({ page }) => {
  for (const name of ["Page numbers", "Table of contents"]) await expect(page.getByLabel(name)).not.toBeChecked();
  await expect(page.getByLabel("Load online images")).toBeChecked();
  await page.getByLabel("Page numbers").check();
  await page.getByLabel("Load online images").uncheck();
  await page.reload();
  await expect(page.getByLabel("Page numbers")).toBeChecked();
  await expect(page.getByLabel("Table of contents")).not.toBeChecked();
  await expect(page.getByLabel("Load online images")).not.toBeChecked();
});

test("prints with the chosen margins and style, and remembers them", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", `# Title\n\nBodytext ${"word ".repeat(400)}\n\n| a | b |\n|---|---|\n| $\\sqrt{${"abc+".repeat(20)}x}$ | $\\sqrt{${"abc+".repeat(20)}x}$ |`);
  const layouts = [["Narrow", "Compact", 0.5, 9.5], ["Normal", "Standard", 0.8, 11], ["Wide", "Classic", 1.25, 11]] as const;
  await page.getByRole("button", { name: "Add files…" }).waitFor();
  await expect(page.getByLabel("Margins")).toHaveValue("normal");
  await expect(page.getByLabel("Style")).toHaveValue("standard");
  await answerDialogs(app, [[source]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  for (const [margins, style, inches, points] of layouts) {
    await page.getByLabel("Margins").selectOption(margins);
    await page.getByLabel("Style").selectOption(style);
    await page.getByLabel("Page numbers").check();
    const target = path.join(dir, `${margins}.pdf`);
    await answerDialogs(app, [], target);
    await page.getByRole("button", { name: "Convert to PDF" }).click();
    await expect(page.locator("li")).toContainText(`Saved as ${margins}.pdf`);
    const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
    const sheet = await document.getPage(1);
    const items = (await sheet.getTextContent()).items as { str: string; height: number; width: number; transform: number[] }[];
    const body = items.find((item) => item.str.startsWith("Bodytext"))!;
    expect(body.transform[4]! / 72).toBeCloseTo(inches, 1);
    // A table that did not fit would shrink the whole page.
    expect(body.height).toBeCloseTo(points, 0);
    const right = Math.max(...items.map((item) => item.transform[4]! + item.width));
    expect(right).toBeLessThan(sheet.view[2]! - inches * 72 + 2);
    expect(items.map((item) => item.str).join("")).toContain(`1 / ${document.numPages}`);
  }
  await page.reload();
  await expect(page.getByLabel("Margins")).toHaveValue("wide");
  await expect(page.getByLabel("Style")).toHaveValue("classic");
});

test("fits tables between wide margins without shrinking the page", async ({ app, page, dir }) => {
  const wide = `$\\sqrt{${Array.from({ length: 36 }, () => "ab").join("+")}}$`;
  const files = {
    headers: "| RESPONSABLE | DESCRIPCIÓN | PRESUPUESTO | VENCIMIENTO | COMENTARIOS |\n|---|---|---|---|---|\n| a | b | c | d | e |",
    html: `<table><tr><td>\n\n${wide}\n\n</td><td>\n\n${wide}\n\n</td></tr></table>`,
    quoted: `> - | a |\n>   |---|\n>   | ${wide} |`,
  };
  const sources = Object.entries(files).map(([name, content]) => write(dir, `${name}.md`, `Bodytext\n\n${content}`));
  await answerDialogs(app, [sources]);
  await page.getByRole("button", { name: "Add files…" }).click();
  for (const [style, margins, size] of [["Standard", "Wide", "A4"], ["Classic", "Wide", "Letter"], ["Classic", "Normal", "A4"]] as const) {
    const out = path.join(dir, `${style}-${margins}`);
    mkdirSync(out);
    await answerDialogs(app, [[out]]);
    await page.getByLabel("Style").selectOption(style);
    await page.getByLabel("Margins").selectOption(margins);
    await page.getByLabel("Page size").selectOption(size);
    await page.getByRole("button", { name: "Convert 3 files to PDF" }).click();
    await expect.poll(() => readdirSync(out).length).toBe(3);
    await expect(page.getByRole("button", { name: "Convert 3 files to PDF" })).toBeEnabled();
    for (const name of Object.keys(files)) {
      const document = await getDocument({ data: new Uint8Array(readFileSync(path.join(out, `${name}.pdf`))), verbosity: 0 }).promise;
      const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number }[];
      expect.soft(items.find((item) => item.str.includes("Bodytext"))!.height, `${name} ${style} ${margins}`).toBeGreaterThan(10.95);
    }
  }
});

test("keeps the size of the text with formulas in headings and with wide tables", async ({ app, page, dir }) => {
  const root = (terms: number) => `$\\sqrt{${Array.from({ length: terms }, () => "ab").join("+")}}$`;
  const table = (columns: number, cell: string) =>
    [cell, "---", cell].map((content) => `|${` ${content} |`.repeat(columns)}`).join("\n");
  const cells = (columns: number, cell: string) => `<td>${cell}</td>`.repeat(columns);
  // Each with how many times the letter Z has to be in the PDF.
  const files: Record<string, [string, number]> = {
    title: [`# Z ${root(11)}`, 1],
    section: [`## Z ${root(12)}`, 1],
    html: [`<h1>\n\nZ ${root(11)}\n\n</h1>`, 1],
    nested: [`- - - - # Z ${root(7)}`, 1],
    words: [table(40, "Zwords"), 80],
    formulas: [table(22, "$Z^2+y^2$"), 44],
    emoji: [table(32, "Z✅"), 64],
    checkboxes: [`<table><tr>${cells(31, 'Z<input type="checkbox">')}</tr></table>`, 31],
    lists: [`<table><tr>${cells(22, "<ul><li>Z</li></ul>")}</tr></table>`, 22],
    inner: [`<table><tr><td><table><tr><td>Z</td></tr></table></td>${cells(30, "Zval")}</tr></table>`, 31],
    spans: [`<table><tr>${'<td rowspan="2">Zx</td>'.repeat(12)}<td colspan="12">Z</td></tr><tr>${cells(12, "Zx")}</tr></table>`, 25],
    headings: [`<table><tr>${cells(24, "<h1>Zw</h1>")}</tr></table>`, 24],
    capitals: [table(4, "MMMMMMMMMMMMMZ"), 8],
  };
  const sources = Object.entries(files).map(([name, [content]]) => write(dir, `${name}.md`, `Bodytext\n\n${content}`));
  await answerDialogs(app, [sources]);
  await page.getByRole("button", { name: "Add files…" }).click();
  const convert = page.getByRole("button", { name: `Convert ${sources.length} files to PDF` });
  for (const [margins, style, points] of [["Normal", "Standard", 10.95], ["Wide", "Compact", 9.45]] as const) {
    const out = path.join(dir, style);
    mkdirSync(out);
    await answerDialogs(app, [[out]]);
    await page.getByLabel("Margins").selectOption(margins);
    await page.getByLabel("Style").selectOption(style);
    await convert.click();
    await expect.poll(() => readdirSync(out).length, { timeout: 25_000 }).toBe(sources.length);
    await expect(convert).toBeEnabled();
    for (const [name, [, count]] of Object.entries(files)) {
      const document = await getDocument({ data: new Uint8Array(readFileSync(path.join(out, `${name}.pdf`))), verbosity: 0 }).promise;
      const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number }[];
      expect.soft(items.find((item) => item.str.includes("Bodytext"))!.height, `${name} ${style}`).toBeGreaterThan(points);
      expect.soft(items.map((item) => item.str).join("").match(/Z/g), `${name} ${style}`).toHaveLength(count);
      const letters = items.filter((item) => item.str.includes("Z")).map((item) => item.height);
      expect.soft(Math.min(...letters), `${name} ${style}`).toBeGreaterThan(4);
    }
  }
});

test("keeps short words whole in tables with many columns, even next to a long address", async ({ app, page, dir }) => {
  const table = (head: string[], cells: string[]) => [head, head.map(() => "---"), cells].map((row) => `| ${row.join(" | ")} |`).join("\n");
  const months = ["Product", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Total", "Mean", "State", "Zone"];
  const values = ["Screws", ...Array.from({ length: 12 }, (_, i) => String(120 + i * 7)), "1,902", "158.5", "active", "north"];
  const address = `https://example.com/${"path/".repeat(20)}`;
  const files = {
    months: [table(months, values), [...months, ...values]],
    address: [table([...months, "Web"], [...values, address]), [...months, ...values, "Web"]],
    html: [`<table><tr>${months.map((name) => `<td>${name}</td>`).join("")}</tr></table>`, months],
  } as const;
  const sources = Object.entries(files).map(([name, [content]]) => write(dir, `${name}.md`, `Bodytext\n\n${content}`));
  const out = path.join(dir, "out");
  mkdirSync(out);
  await answerDialogs(app, [sources, [out]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert 3 files to PDF" }).click();
  await expect.poll(() => readdirSync(out).length, { timeout: 25_000 }).toBe(3);
  await expect(page.getByRole("button", { name: "Convert 3 files to PDF" })).toBeEnabled();
  for (const [name, [, words]] of Object.entries(files)) {
    const document = await getDocument({ data: new Uint8Array(readFileSync(path.join(out, `${name}.pdf`))), verbosity: 0 }).promise;
    const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number }[];
    expect.soft(items.map((item) => item.str.trim()), name).toEqual(expect.arrayContaining([...words]));
    expect.soft(items.find((item) => item.str.includes("Bodytext"))!.height, name).toBeGreaterThan(10.95);
    expect.soft(Math.min(...items.filter((item) => item.str.trim()).map((item) => item.height)), name).toBeGreaterThan(6.9);
  }
});

/** Converts one document per table, and returns the text of each PDF with its size and place. */
async function printTables(app: ElectronApplication, page: Page, dir: string, tables: Record<string, string>) {
  const names = Object.keys(tables);
  const sources = names.map((name) => write(dir, `${name}.md`, `Bodytext\n\n${tables[name]}\n\nAftertext`));
  const out = path.join(dir, "out");
  mkdirSync(out);
  await answerDialogs(app, [sources, [out]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  const convert = page.getByRole("button", { name: `Convert ${names.length} files to PDF` });
  await convert.click();
  await expect.poll(() => readdirSync(out).length, { timeout: 25_000 }).toBe(names.length);
  await expect(convert).toBeEnabled();
  const printed: Record<string, { text: string; size: number; x: number }[]> = {};
  for (const name of names) {
    const document = await getDocument({ data: new Uint8Array(readFileSync(path.join(out, `${name}.pdf`))), verbosity: 0 }).promise;
    const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number; transform: number[] }[];
    printed[name] = items
      .filter((item) => item.str.trim())
      .map((item) => ({ text: item.str.trim(), size: item.height, x: Math.round(item.transform[4]!) }));
  }
  return printed;
}
const rows = (...cells: string[][]) =>
  [cells[0]!, cells[0]!.map(() => "---"), ...cells.slice(1)].map((row) => `| ${row.join(" | ")} |`).join("\n");
const image = (width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`;

test("measures tables with their images, not with the text that replaces them", async ({ app, page, dir }) => {
  write(dir, "icon.svg", image(16, 16));
  write(dir, "wide.svg", image(900, 200));
  const head = ["Product", "Status", "Location", "City", "Provider", "Quantity", "A", "B"];
  const icons = (alt: string) => rows(head, ["Bolt", "yes", "north", "Vigo", "Acme", "12", `![${alt}](icon.svg)`, `![${alt}](icon.svg)`]);
  const words = ["Screwdriver", "available", "Warehouse", "Barcelona", "Supplier"];
  const printed = await printTables(app, page, dir, {
    plain: icons(""),
    named: icons("Increasing-every-month"),
    picture: rows(["Product", "Picture", "Status", "Location", "City", "Provider"], [words[0]!, "![x](wide.svg)", ...words.slice(1)]),
  });
  expect(printed["named"]).toEqual(printed["plain"]);
  expect(printed["picture"]!.map(({ text }) => text)).toEqual(expect.arrayContaining(words));
});

test("fits tables with images that are not available", async ({ app, page, dir }) => {
  const head = ["Feature", "Windows", "macOS", "Linux", "Android", "Compliance", "Tablets", "Browsers"];
  const many = Array.from({ length: 24 }, () => "Zx");
  const tables = {
    missing: rows(head, ["Printing", ...head.slice(1).map(() => "![Implemented](missing.png)")]),
    // This server does not exist.
    unreachable: rows(head, ["Printing", ...head.slice(1).map(() => "![Implemented](https://example.invalid/a.png)")]),
    many: rows(many, many.map(() => "![Implemented](missing.png)")),
  };
  const printed = await printTables(app, page, dir, tables);
  for (const [name, items] of Object.entries(printed)) {
    expect.soft(items.find(({ text }) => text.includes("Bodytext"))!.size, name).toBeGreaterThan(10.95);
  }
  expect(printed["many"]!.filter(({ text }) => text === "Zx")).toHaveLength(24);
});

test("leaves alone a table whose words fit almost exactly", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", rows(Array(10).fill("Department"), Array(10).fill("value")));
  await answerDialogs(app, [[source]]);
  await page.getByLabel("Style").selectOption("Compact");
  await page.getByLabel("Margins").selectOption("Wide");
  await page.getByLabel("Orientation").selectOption("Landscape");
  const openDocument = await watchDocuments(app, dir);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Department").first()).toBeVisible();
  await expect((await openDocument()).locator("table")).not.toHaveClass(/tight/);
});

test("leaves room for long words in tables with many columns", async ({ app, page, dir }) => {
  const head = ["Identifier", "Description", "Category", "Quantity", "UnitPrice", "Currency", "Discount", "Supplier", "Warehouse", "Available"];
  const values = ["1000234", "Steel", "Hardware", "12500", "1234.56", "EUR", "10%", "Contoso", "Rotterdam", "yes"];
  const text = "Internationalization of the product needs several more weeks of work before it can be sold";
  const html = (...cells: string[][]) => `<table>${cells.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</table>`;
  const code = [["Variable", "Old name", "Meaning"], ["APPLICATION_DATABASE_CONNECTION_POOL_SIZE", "APP_DATABASE_CONNECTION_POOL_MAXIMUM_SIZE", "Connections kept open"]];
  const printed = await printTables(app, page, dir, {
    markdown: rows([...head, "Info"], [...values, text]),
    html: html([...head, "Info"], [...values, text]),
    code: rows(head, values.map((value) => `\`${value}\``)),
    names: html(...code),
    fits: html(["Variable", "Old name", "Meaning"], ["SIZE", "OLD", "Connections kept open"]),
  });
  const pieces = text.split(" ").slice(1);
  for (const name of ["markdown", "html"]) {
    const lines = printed[name]!.map((item) => item.text);
    expect.soft(lines, name).toEqual(expect.arrayContaining([...head, ...values]));
    // The end of the long word may share its line with the next ones, but no other word is split.
    expect.soft(pieces.filter((piece) => !lines.join(" ").split(" ").includes(piece)), name).toEqual([]);
  }
  for (const items of Object.values(printed)) expect.soft(Math.min(...items.map(({ size }) => size))).toBeGreaterThan(6.95);
  // Only the long names are split there, so nothing is gained by changing the table.
  expect(printed["names"]!.find((item) => item.text === "Variable")).toEqual(printed["fits"]!.find((item) => item.text === "Variable"));
});

test("closes the drawing page that crashes while it waits", async ({ app, page, dir }) => {
  const [first, second] = ["a", "b"].map((name) => write(dir, `${name}.md`, `| ${name} |\n|---|\n| 1 |`));
  // The second preview waits for the crash itself, because how long it takes depends on the computer.
  const pages = await app.evaluateHandle(({ app }) => {
    let crashed = () => {};
    const pages = { opened: 0, crash: new Promise<void>((resolve) => (crashed = resolve)) };
    const prepare = (webContents: Electron.WebContents) => {
      if (++pages.opened > 1) return;
      webContents.once("render-process-gone", crashed);
      // A slow crash comes after the page was closed for being idle.
      webContents.once("destroyed", crashed);
      const run = webContents.executeJavaScript.bind(webContents);
      webContents.executeJavaScript = async (...args) => {
        const result = await run(...args);
        setTimeout(() => webContents.isDestroyed() || webContents.forcefullyCrashRenderer(), 5);
        return result;
      };
    };
    // Unlike this page, the documents to print do not come from a file.
    app.on("browser-window-created", (_event, window) => {
      const load = window.loadFile.bind(window);
      window.loadFile = (...args) => {
        prepare(window.webContents);
        return load(...args);
      };
    });
    return pages;
  });
  const options: RenderOptions = { pageSize: "A4", landscape: false, onlineImages: false, dollarFormulas: true, pageNumbers: false, contents: false, style: "standard", margins: "normal" };
  const preview = (file: string) => page.evaluate(([file, options]) => window.api.preview(file, options), [file, options] as const);
  await preview(first!);
  await pages.evaluate(({ crash }) => crash);
  await preview(second!);
  expect(await pages.evaluate(({ opened }) => opened)).toBe(2);
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test("shows tables even when they cannot be measured", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "| Apple | Pear |\n|---|---|\n| 1 | 2 |");
  await answerDialogs(app, [[source]]);
  await app.evaluate(({ app }) => {
    app.on("browser-window-created", (_event, window) => {
      window.loadFile = () => Promise.reject(new Error("The page did not open."));
    });
  });
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(page.frameLocator("#preview").getByText("Apple")).toBeVisible();
});

test("leaves alone the tables and headings that fit", async ({ app, page, dir }) => {
  const formula = `$\\sqrt{${Array.from({ length: 6 }, () => "ab").join("+")}}$`;
  const source = write(dir, "a.md", `# Before ${formula} after\n\n|${" 1 |".repeat(16)}\n|${"---|".repeat(16)}\n|${" 2 |".repeat(16)}`);
  const target = path.join(dir, "a.pdf");
  await answerDialogs(app, [[source]], target);
  const openDocument = await watchDocuments(app, dir);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Before")).toBeVisible();
  await expect((await openDocument()).locator("table")).not.toHaveClass(/tight/);
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.locator("li")).toContainText("Saved as a.pdf");
  const document = await getDocument({ data: new Uint8Array(readFileSync(target)), verbosity: 0 }).promise;
  const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; transform: number[] }[];
  const [before, after] = ["Before", "after"].map((text) => items.find((item) => item.str.includes(text))!.transform[5]!);
  expect(after).toBeCloseTo(before!, 0);
});

test("keeps what the author wrote visible in the classic style", async ({ app, page, dir }) => {
  const source = write(
    dir,
    "a.md",
    "> Quote *quoted* `code`\n\n### Third *level*\n\nPlain *plain*\n\n" +
      '<div align="right"><h1>Right</h1></div>\n\n<h1>Centered</h1>\n\n' +
      "<table><tr><th>Header</th><th>x</th></tr><tr><th>Row</th><td>y</td></tr></table>",
  );
  await answerDialogs(app, [[source]]);
  await page.getByLabel("Style").selectOption("Classic");
  const openDocument = await watchDocuments(app, dir);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Centered")).toBeVisible();
  const document = await openDocument();
  await document.emulateMedia({ media: "print" });
  for (const [text, style] of [["quoted", "normal"], ["code", "normal"], ["level", "normal"], ["plain", "italic"]] as const) {
    await expect.soft(document.getByText(text, { exact: true })).toHaveCSS("font-style", style);
  }
  await expect.soft(document.getByRole("heading", { name: "Right" })).not.toHaveCSS("text-align", "center");
  await expect.soft(document.getByRole("heading", { name: "Centered" })).toHaveCSS("text-align", "center");
  await expect.soft(document.getByText("Header")).toHaveCSS("border-bottom-style", "solid");
  await expect.soft(document.getByText("Row")).toHaveCSS("border-bottom-style", "none");
});

test("fits on small screens", async ({ dir }) => {
  const app = await _electron.launch({ args: [".", `--user-data-dir=${path.join(dir, "profile")}`, "--force-device-scale-factor=2.5"] });
  try {
    await app.firstWindow();
    const [least, screenHeight] = await app.evaluate(({ BrowserWindow, screen }) => [
      BrowserWindow.getAllWindows()[0]!.getMinimumSize()[1]!,
      screen.getPrimaryDisplay().workAreaSize.height,
    ]);
    expect(least).toBeLessThanOrEqual(screenHeight!);
  } finally {
    await app.close();
  }
});

test("keeps room for the files in the smallest window", async ({ app, page }) => {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(100, 100));
  await expect.poll(() => page.evaluate(() => innerHeight)).toBeLessThan(620);
  expect(await page.locator("#files").evaluate((list) => list.clientHeight)).toBeGreaterThan(80);
  await expect(page.getByRole("button", { name: "Convert to PDF" })).toBeInViewport({ ratio: 1 });
});

test("changes the preview with the style", async ({ app, page, dir }) => {
  await answerDialogs(app, [[write(dir, "a.md", "Text\n\n# A\n\n# B")]]);
  await page.getByLabel("Table of contents").check();
  const openDocument = await watchDocuments(app, dir);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("Text")).toBeVisible();
  const width = async () => (await shown(page).getByText("Text").boundingBox())!.width;
  const standard = await width();
  await expect((await openDocument()).getByText("Text")).toHaveCSS("font-family", /^"Segoe UI"/);
  await page.getByLabel("Style").selectOption("Classic");
  await expect.poll(width).not.toBeCloseTo(standard, 1);
  const document = await openDocument();
  const text = document.getByText("Text");
  await expect(text).toHaveCSS("font-family", /^Cambria/);
  const entry = document.getByRole("link", { name: "A" });
  await expect(entry).toHaveCSS("color", await text.evaluate((element) => getComputedStyle(element).color));
});

test("judges the size of formulas on the chosen page", async ({ app, page, dir }) => {
  const sum = Array.from({ length: 29 }, () => "abc").join("+");
  const source = write(dir, "a.md", `$$\n\\sqrt{${sum}}\n$$`);
  await answerDialogs(app, [[source]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(page.getByRole("status")).toContainText("Formula too wide to be printed at a readable size in portrait");
  await page.getByLabel("Orientation").selectOption("landscape");
  await expect(page.getByRole("status")).toBeHidden();
});

test("links files and the PDFs converted together", async ({ app, page, dir }) => {
  const first = write(dir, "in/first.md", "[next](second.md#año-2) [data](data/d%20(1).csv) [up](../up.txt) [gone](gone.md) [me](first.md#end)\n\n## End");
  const second = write(dir, "in/second.md", `# Second\n\n${"x\n\n".repeat(60)}## Año 2`);
  write(dir, "in/data/d (1).csv", "1");
  write(dir, "up.txt", "1");
  const out = path.join(dir, "out");
  write(out, "second.pdf", "keep me");
  await answerDialogs(app, [[first, second], [out]]);
  await app.evaluate(({ shell }) => {
    const opened: string[] = ((globalThis as { opened?: string[] }).opened = []);
    shell.openExternal = async (url) => void opened.push(url);
  });
  await page.getByRole("button", { name: "Add files…" }).click();
  const preview = page.frameLocator("#preview");
  await expect(shown(page).getByText("next")).toBeVisible();
  for (const link of await preview.locator(".linkAnnotation a").all()) await link.dispatchEvent("click");
  await page.waitForTimeout(300);
  expect(await app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual([]);
  await expect(shown(page).getByText("next")).toBeVisible();

  await page.getByRole("button", { name: "Convert 2 files to PDF" }).click();
  await expect(page.getByText("Saved as second (1).pdf")).toBeVisible();
  const pdf = await readPdf(path.join(out, "first.pdf"));
  expect(pdf.outline).toEqual(["End"]);
  const links = pdf.pages[0]!.annotations.filter((annotation) => annotation.subtype === "Link");
  expect(links.map((link) => link.unsafeUrl ?? "internal")).toEqual([
    "./second%20%281%29.pdf#page=3&nameddest=a%25C3%25B1o-2",
    "./../in/data/d%20%281%29.csv",
    "./../up.txt",
    "internal",
  ]);
  expect(readFileSync(path.join(out, "first.pdf"), "latin1")).not.toContain(".invalid");
  const document = await getDocument({ data: new Uint8Array(readFileSync(path.join(out, "second (1).pdf"))), verbosity: 0 }).promise;
  const [target] = (await document.getDestination("a%C3%B1o-2")) as [Parameters<typeof document.getPageIndex>[0]];
  expect(await document.getPageIndex(target)).toBe(2);
});

test("can turn formulas between dollar signs off, and remembers it", async ({ app, page, dir }) => {
  const source = write(dir, "a.md", "From $a to b$ here");
  await answerDialogs(app, [[source]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await expect(shown(page).getByText("From")).toBeVisible();
  await expect(shown(page).getByText("$")).toHaveCount(0);
  await page.getByLabel("Read $…$ as formulas").uncheck();
  await expect(shown(page).getByText("From $a to b$ here")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Read $…$ as formulas")).not.toBeChecked();
});

test("judges formulas by their printed size, wherever they are", async ({ app, page, dir }) => {
  const sum = (count: number) => Array.from({ length: count }, () => "abc").join("+");
  const wide = (count: number) => `\\sqrt{${sum(count)}}`;
  const limit = "\\frac{a\\hspace{30em}\\hspace{26.5em}b}{2}";
  const files = {
    heading: [`# T $${wide(16)}$\n\nBodytext`, false],
    loose: [`# T $\\left( ${wide(10)} + ${wide(10)} + x \\right)$\n\nBodytext`, false],
    long: [`Bodytext\n\n${"x\n\n".repeat(60)}$$\n${limit}\n$$`, false],
    image: [`Bodytext\n\n| a | b |\n|---|---|\n| ![a](big.svg) | $${wide(18)}$ |`, true],
  } as const;
  write(dir, "big.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="300"/>');
  const sources = Object.entries(files).map(([name, [content]]) => write(dir, `${name}.md`, content));
  const out = path.join(dir, "out");
  mkdirSync(out);
  await answerDialogs(app, [sources, [out]]);
  await page.getByRole("button", { name: "Add files…" }).click();
  await page.getByRole("button", { name: "Convert 4 files to PDF" }).click();
  for (const [name, [, warns]] of Object.entries(files)) {
    await expect(page.locator("li", { hasText: `${name}.md` })).toContainText(`Saved as ${name}.pdf${warns ? " · 1 warning" : ""}`);
    if (!warns) await expect(page.locator("li", { hasText: `${name}.md` })).not.toContainText("warning");
    const document = await getDocument({ data: new Uint8Array(readFileSync(path.join(out, `${name}.pdf`))), verbosity: 0 }).promise;
    const items = (await (await document.getPage(1)).getTextContent()).items as { str: string; height: number }[];
    expect(items.find((item) => item.str.includes("Bodytext"))!.height).toBeCloseTo(11, 0);
  }
});
