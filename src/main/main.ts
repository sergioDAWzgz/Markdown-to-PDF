import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell } from "electron";
import type { Api, Destination, RenderOptions, Result } from "../api";
import { renderFile, type RenderedFile, type Renderers } from "../core/convert";
import { MARKDOWN_EXTENSIONS } from "../core/markdown-files";
import { restoreLinks, type Output } from "../core/links";
import { pagesOfPlaces } from "../core/places";
import { pdfName, planNames, replaceFile, writeWithoutOverwriting } from "../core/output";
import { isPreviewUrl, publishPreview, registerDocumentScheme, serveDocuments } from "./documents";
import { createDownloader } from "./download";
import { draw, findHardToRead, measureTables } from "./drawing";
import { printToPdf, type PrintedPdf, type PrintLimits } from "./pdf";

type Handlers = { [K in Exclude<keyof Api, "droppedPath" | "onActiveChange">]: Api[K] };

let mainWindow: BrowserWindow | undefined;
const renderers: Renderers = {
  mathCss: () => readFile(path.join(__dirname, "katex.css"), "utf8"),
  draw,
  findHardToRead,
  measureTables,
  download: createDownloader(),
};
const conversions = new Set<Promise<unknown>>();

function describeError(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === "ENOENT") return "The file or folder no longer exists.";
  if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
    return "The PDF cannot be saved. If it is open in another program, close it and try again.";
  }
  return message;
}

async function attempt<T>(work: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await work()) };
  } catch (error) {
    return { ok: false, error: describeError(error) };
  }
}

async function save(source: string, destination: Destination, data: Uint8Array): Promise<string> {
  if (destination.kind === "folder") {
    return writeWithoutOverwriting(destination.path, destination.names[source] ?? pdfName(source), data);
  }
  if (path.extname(destination.path).toLowerCase() !== ".pdf") {
    // The dialog confirmed replacing the name as typed, not the one with .pdf added.
    const { dir, base } = path.parse(destination.path);
    return writeWithoutOverwriting(dir, `${base}.pdf`, data);
  }
  await replaceFile(destination.path, data);
  return destination.path;
}

const PREVIEW_IMAGES_MS = 5_000;
const CONVERSION_IMAGES_MS = 30_000;
const MAX_REMEMBERED_PLACES = 500;
const remembered = new Map<string, Map<string, number>>();
/** The images that took too long in this batch, so that its other files do not wait for them again. */
const lateImages = new Set<string>();

async function placesKey(source: string, options: RenderOptions): Promise<string> {
  const { mtimeMs, size } = await stat(source);
  return JSON.stringify([source, mtimeMs, size, options]);
}

function rememberPlaces(key: string, pdf: Buffer): Map<string, number> {
  const places = pagesOfPlaces(pdf);
  if (remembered.size >= MAX_REMEMBERED_PLACES) remembered.delete(remembered.keys().next().value!);
  remembered.set(key, places);
  return places;
}

/**
 * The pages for the table of contents are only known once the document is printed, so it is printed
 * again with them. An image that only loads the second time may move the text, so that is checked.
 */
async function print(
  { document, withPages }: RenderedFile,
  options: RenderOptions,
  limits: PrintLimits,
): Promise<PrintedPdf> {
  let pdf = await printToPdf(document, options, limits);
  let printed = document;
  for (let tries = 0; withPages && tries < 2; tries++) {
    const numbered = withPages(pagesOfPlaces(pdf.data));
    if (numbered === printed) break;
    pdf = await printToPdf(numbered, options, limits);
    printed = numbered;
  }
  return pdf;
}

function printForGood(rendered: RenderedFile, options: RenderOptions): Promise<PrintedPdf> {
  return print(rendered, options, { imagesMs: CONVERSION_IMAGES_MS, late: lateImages });
}

/** The page of each section of a document, which is only known once it is printed. */
async function findPlaces(source: string, options: RenderOptions, output: Output): Promise<Map<string, number>> {
  try {
    const key = await placesKey(source, options);
    const known = remembered.get(key);
    if (known) return known;
    const rendered = await renderFile(source, options, renderers, output);
    return rememberPlaces(key, (await printForGood(rendered, options)).data);
  } catch {
    // The link still opens the PDF. Its own conversion tells what is wrong.
    return new Map();
  }
}

function failedImage(address: string): string {
  return `Image could not be downloaded: ${address}`;
}

function createHandlers(window: BrowserWindow): Handlers {
  let releasePreview = (): void => {};
  let previewed: string | undefined;
  let previewing = new AbortController();
  // A preview that waits for its images would keep the app open.
  window.on("closed", () => previewing.abort());
  return {
    async openFiles() {
      const { filePaths } = await dialog.showOpenDialog(window, {
        properties: ["openFile", "multiSelections"],
        filters: [{ name: "Markdown", extensions: MARKDOWN_EXTENSIONS }],
      });
      return filePaths;
    },
    preview: (source, options) =>
      attempt(async () => {
        // The window only shows the last preview it asks for.
        previewing.abort();
        previewing = new AbortController();
        const { signal } = previewing;
        const rendered = await renderFile(source, options, renderers);
        const pdf = await print(rendered, options, { imagesMs: PREVIEW_IMAGES_MS, late: new Set(), signal });
        signal.throwIfAborted();
        restoreLinks(pdf.data, rendered.linkMarker);
        releasePreview();
        const { url, release } = publishPreview(pdf.data, source === previewed);
        previewed = source;
        releasePreview = release;
        const missing = pdf.failedImages.map((address) =>
          pdf.slowImages.has(address)
            ? `Image left out of the preview, because it takes too long to download: ${address}`
            : failedImage(address),
        );
        return { url, warnings: [...rendered.warnings, ...missing] };
      }),
    async chooseDestination(sources) {
      // The images of a document may have changed since the last batch.
      remembered.clear();
      lateImages.clear();
      const [first] = sources;
      if (first === undefined) return undefined;
      const folder = path.dirname(first);
      if (sources.length === 1) {
        const { filePath } = await dialog.showSaveDialog(window, {
          defaultPath: path.join(folder, pdfName(first)),
          filters: [{ name: "PDF", extensions: ["pdf"] }],
        });
        return filePath ? { kind: "file", path: filePath } : undefined;
      }
      const { filePaths } = await dialog.showOpenDialog(window, {
        title: "Choose a folder for the PDFs",
        defaultPath: folder,
        properties: ["openDirectory", "createDirectory"],
      });
      const [chosen] = filePaths;
      return chosen ? { kind: "folder", path: chosen, names: planNames(sources, chosen) } : undefined;
    },
    async convert(source, destination, options) {
      const conversion = attempt(async () => {
        const target: Output =
          destination.kind === "folder"
            ? { dir: destination.path, pdfs: destination.names }
            : { dir: path.dirname(destination.path), pdfs: {} };
        const key = await placesKey(source, options);
        const rendered = await renderFile(source, options, renderers, target);
        const { warnings, linkMarker, linked } = rendered;
        const pdf = await printForGood(rendered, options);
        if (Object.keys(target.pdfs).length > 1) rememberPlaces(key, pdf.data);
        const places = new Map<string, Map<string, number>>();
        for (const [other, address] of linked) places.set(address, await findPlaces(other, options, target));
        restoreLinks(pdf.data, linkMarker, places);
        const output = await save(source, destination, pdf.data);
        return { output, warnings: [...warnings, ...pdf.failedImages.map(failedImage)] };
      });
      conversions.add(conversion);
      try {
        return await conversion;
      } finally {
        conversions.delete(conversion);
      }
    },
    async showInFolder(file) {
      shell.showItemInFolder(file);
    },
    async focus() {
      window.focus();
    },
  };
}

async function confirmClose(window: BrowserWindow): Promise<void> {
  const { response } = await dialog.showMessageBox(window, {
    type: "warning",
    message: "A conversion is in progress.",
    detail: "If you close now, the current file is finished and the remaining ones are not converted.",
    buttons: ["Keep converting", "Close"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1 && !window.isDestroyed()) window.destroy();
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1100,
    height: 760,
    minWidth: 720,
    // Below this there is no room for the files, but the screen may have even less.
    minHeight: Math.min(600, screen.getPrimaryDisplay().workAreaSize.height),
    title: "Markdown to PDF",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), sandbox: true },
  });

  mainWindow = window;
  window.on("closed", () => (mainWindow = undefined));
  window.on("close", (event) => {
    if (conversions.size === 0) return;
    event.preventDefault();
    void confirmClose(window);
  });
  window.on("focus", () => window.webContents.send("active", true));
  window.on("blur", () => window.webContents.send("active", false));

  // Links in the preview open in the browser; nothing may replace the app or the preview.
  // The page's frame-src must allow these schemes, or they are blocked before reaching this event.
  window.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && isPreviewUrl(event.url)) return;
    event.preventDefault();
    if (/^(https?|mailto):/i.test(event.url)) void shell.openExternal(event.url);
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  for (const [name, handler] of Object.entries(createHandlers(window))) {
    ipcMain.removeHandler(name);
    ipcMain.handle(name, (_event, ...args) => (handler as (...args: unknown[]) => unknown)(...args));
  }
  void window.loadFile(path.join(__dirname, "index.html"));
}

function start(): void {
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  serveDocuments();
  createWindow();
  app.on("activate", () => {
    if (!mainWindow) createWindow();
  });
}

// Two copies of the app would share a profile, and the second could not read its settings.
if (app.requestSingleInstanceLock()) {
  registerDocumentScheme();
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  void app.whenReady().then(start);
} else {
  app.quit();
}
app.on("window-all-closed", async () => {
  // The last PDF may still be on its way to disk.
  await Promise.all(conversions);
  if (process.platform !== "darwin") app.quit();
});
