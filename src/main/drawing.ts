import path from "node:path";
import { BrowserWindow } from "electron";
import type { Drawing, Insert } from "../core/inserts";
import type { TableFit } from "../core/tables";

const TIMEOUT_MS = { formula: 3_000, diagram: 15_000 };
const LOAD_TIMEOUT_MS = 15_000;
const LAYOUT_TIMEOUT_MS = 10_000;
/** Limit for one document. What is left when it runs out is shown as text. */
const TOTAL_MS = 60_000;

const TOO_SLOW: Drawing = { error: "it took too long to draw" };
const CRASHED: Drawing = { error: "it could not be drawn" };

/** Resolves to undefined when the work takes too long. */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function openPage(): Promise<BrowserWindow> {
  const page = new BrowserWindow({ show: false, webPreferences: { sandbox: true, backgroundThrottling: false } });
  page.webContents.on("will-navigate", (event) => event.preventDefault());
  page.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const loaded = page.loadFile(path.join(__dirname, "drawing.html")).then(() => true);
  try {
    if (!(await withTimeout(loaded, LOAD_TIMEOUT_MS))) throw new Error("Formulas and diagrams could not be drawn.");
    return page;
  } catch (error) {
    page.destroy();
    throw error;
  }
}

// Opening a page takes longer than most of what is done in it, and a document needs it several times.
const IDLE_MS = 200;
let idle: { page: BrowserWindow; timer: NodeJS.Timeout } | undefined;

async function takePage(): Promise<BrowserWindow> {
  if (!idle) return openPage();
  const { page, timer } = idle;
  idle = undefined;
  clearTimeout(timer);
  if (!page.isDestroyed() && !page.webContents.isCrashed()) return page;
  // The app does not quit while a window is left, even one that crashed.
  page.destroy();
  return openPage();
}

/** Keeps the page for a moment, in case the same document needs it again. */
function leavePage(page: BrowserWindow): void {
  if (idle || page.isDestroyed()) {
    page.destroy();
    return;
  }
  const timer = setTimeout(() => {
    idle = undefined;
    page.destroy();
  }, IDLE_MS);
  idle = { page, timer };
}

/**
 * Draws formulas and diagrams in a hidden page without network, file or Node.js access.
 * A page that hangs or crashes is replaced, so one bad formula affects neither the app nor the others.
 */
export async function draw(inserts: Insert[], room: number): Promise<Drawing[]> {
  const deadline = Date.now() + TOTAL_MS;
  const drawings: Drawing[] = [];
  let page: BrowserWindow | undefined;
  try {
    for (const [index, insert] of inserts.entries()) {
      if (Date.now() > deadline) {
        drawings.push(TOO_SLOW);
        continue;
      }
      page ??= await takePage();
      // The page reports its own errors, so this only rejects when the page is gone.
      const work: Promise<Drawing> = page.webContents
        .executeJavaScript(`draw(${JSON.stringify(insert)}, ${index}, ${room})`)
        .catch(() => CRASHED);
      const drawing = (await withTimeout(work, TIMEOUT_MS[insert.kind])) ?? TOO_SLOW;
      drawings.push(drawing);
      if (drawing === TOO_SLOW || drawing === CRASHED) {
        page.webContents.forcefullyCrashRenderer();
        page.destroy();
        page = undefined;
      }
    }
    return drawings;
  } finally {
    if (page) leavePage(page);
  }
}

/** Finds how to fit in a page of that width, in pixels, the tables that are wider. */
export function measureTables(document: string, width: number, smallest: number): Promise<TableFit[]> {
  return measure(`measureTables(${JSON.stringify(document)}, ${width}, ${smallest})`);
}

/** Returns the positions of the formulas that are too small on a page of that width, in pixels. */
export function findHardToRead(document: string, width: number): Promise<number[]> {
  return measure(`findHardToRead(${JSON.stringify(document)}, ${width})`);
}

/** Runs a script that lays out a document. A document that cannot be laid out, or takes too long, is left as it is. */
async function measure<T>(script: string): Promise<T[]> {
  const page = await takePage().catch(() => undefined);
  if (!page) return [];
  let failed = false;
  try {
    const work: Promise<T[]> = page.webContents.executeJavaScript(script).catch(() => {
      failed = true;
      return [];
    });
    const found = await withTimeout(work, LAYOUT_TIMEOUT_MS);
    if (!found) {
      failed = true;
      page.webContents.forcefullyCrashRenderer();
    }
    return found ?? [];
  } finally {
    if (failed) page.destroy();
    else leavePage(page);
  }
}
