import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron, expect, test as base, type ElectronApplication, type Page } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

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

  await page.getByRole("button", { name: "Add files…" }).click();
  const preview = page.frameLocator("#preview");
  await expect(preview.getByRole("heading", { name: "Informe año" })).toBeVisible();
  await expect(preview.getByRole("img", { name: "dot" })).toHaveJSProperty("naturalWidth", 1);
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
  await expect(page.getByRole("status")).toHaveText("Image not found: gone.png");
  await page.getByRole("button", { name: "Convert to PDF" }).click();
  await expect(page.getByText("Saved as a.pdf · 2 image warnings")).toBeVisible();
  await expect(page.getByRole("status")).toContainText("Image could not be downloaded: https://localhost:1/x.png");
  await expect(page.locator("[aria-live=polite]")).toHaveText("1 file saved, 1 with image warnings.");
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
  const source = write(dir, "a.md", "# A\n\n[Web](https://example.com/) [Mail](mailto:a@example.com) [Down](#end)\n\n## End");
  await answerDialogs(app, [[source]]);
  await app.evaluate(({ shell }) => {
    const state = globalThis as unknown as { opened: string[] };
    state.opened = [];
    shell.openExternal = async (url) => void state.opened.push(url);
  });
  await page.getByRole("button", { name: "Add files…" }).click();
  const preview = page.frameLocator("#preview");
  // The preview ignores the pointer while the window is in the background, as it may be during tests.
  await preview.getByRole("link", { name: "Down" }).dispatchEvent("click");
  await preview.getByRole("link", { name: "Web" }).dispatchEvent("click");
  await preview.getByRole("link", { name: "Mail" }).dispatchEvent("click");
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
    .toEqual(["https://example.com/", "mailto:a@example.com"]);
  await expect(preview.getByRole("heading", { name: "End" })).toBeVisible();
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
  await expect(page.frameLocator("#preview").getByRole("heading", { name: "Notes" })).toBeVisible();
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
  await page.getByRole("button", { name: "Add files…" }).click();
  const box = await page.frameLocator("#preview").getByRole("img", { name: "big" }).boundingBox();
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
  await expect(page.frameLocator("#preview").getByRole("heading", { name: "First" })).toBeVisible();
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
  await expect(page.frameLocator("#preview").getByRole("heading", { name: "Second" })).toBeVisible();
});

test("keeps keyboard focus, removes converted files and refreshes re-added ones", async ({ app, page, dir }) => {
  const a = write(dir, "a.md", "# Old");
  const b = write(dir, "b.md", "# B");
  await answerDialogs(app, [[a], [b], [a]], path.join(dir, "a.pdf"));
  const add = page.getByRole("button", { name: "Add files…" });
  const heading = (name: string) => page.frameLocator("#preview").getByRole("heading", { name });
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
