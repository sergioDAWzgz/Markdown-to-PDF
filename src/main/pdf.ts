import { BrowserWindow, type Session } from "electron";
import type { RenderOptions } from "../api";
import { MARGIN_INCHES } from "../core/page";
import { publishDocument } from "./documents";

const LOAD_TIMEOUT_MS = 60_000;
const PRINT_TIMEOUT_MS = 120_000;

export interface PrintedPdf {
  data: Buffer;
  /** Addresses of the online images that are missing. */
  failedImages: string[];
  /** Those of them that took too long. */
  slowImages: Set<string>;
}

async function withTimeout<T>(work: Promise<T>, ms: number, message: string, signal?: AbortSignal): Promise<T> {
  let stop = (): void => {};
  const stopped = new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    const abort = () => reject(signal?.reason);
    signal?.addEventListener("abort", abort);
    stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    stop();
  }
}

interface Images {
  /** Addresses in the document that are still being downloaded, by the id of their request. */
  pending: Map<number, string>;
  failed: Set<string>;
  slow: Set<string>;
  /** Addresses that are not asked for. */
  late: Set<string>;
}

/** The online images of each window, by the id of its contents. */
const windows = new Map<number, Images>();
let watched = false;

/** A session has only one listener of each kind, and several documents may be printed at once. */
function watchImages({ webRequest }: Session): void {
  if (watched) return;
  watched = true;
  const online = { urls: ["https://*/*"] };
  webRequest.onBeforeRequest(online, ({ id, webContentsId, url }, respond) => {
    const images = windows.get(webContentsId ?? 0);
    const cancel = images?.late.has(url) ?? false;
    if (cancel) {
      const address = images!.pending.get(id) ?? url;
      images!.failed.add(address);
      images!.slow.add(address);
    } else if (!images?.pending.has(id)) {
      // A redirect is the same request with another address.
      images?.pending.set(id, url);
    }
    respond({ cancel });
  });
  webRequest.onErrorOccurred(online, ({ id, webContentsId, url }) => {
    const images = windows.get(webContentsId ?? 0);
    images?.failed.add(images.pending.get(id) ?? url);
    images?.pending.delete(id);
  });
  webRequest.onCompleted(online, ({ id, webContentsId, url, statusCode }) => {
    const images = windows.get(webContentsId ?? 0);
    if (statusCode >= 400) images?.failed.add(images.pending.get(id) ?? url);
    images?.pending.delete(id);
  });
}

// Chromium asks each server for this many images at a time, and the others wait for their turn.
const IMAGES_AT_A_TIME = 6;

/** Gives up on the images that have not arrived. Those that were waiting for their turn may be fine. */
function giveUp({ pending, failed, slow, late }: Images): void {
  const asked = new Map<string, number>();
  for (const address of pending.values()) {
    const { host } = new URL(address);
    const count = (asked.get(host) ?? 0) + 1;
    asked.set(host, count);
    if (count <= IMAGES_AT_A_TIME) late.add(address);
    failed.add(address);
    slow.add(address);
  }
}

export interface PrintLimits {
  /** How long to wait for the online images before printing without the ones that are missing. */
  imagesMs: number;
  /** Images that took too long. They are not asked for again, and the ones found now are added. */
  late: Set<string>;
  /** Stops at once when it is aborted. */
  signal?: AbortSignal;
}

export async function printToPdf(
  html: string,
  options: RenderOptions,
  { imagesMs, late, signal }: PrintLimits,
): Promise<PrintedPdf> {
  signal?.throwIfAborted();
  const { url, release } = publishDocument(html, options);
  const window = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  const images: Images = { pending: new Map(), failed: new Set(), slow: new Set(), late };
  const { id } = window.webContents;
  windows.set(id, images);
  watchImages(window.webContents.session);
  const margin = MARGIN_INCHES[options.margins];
  let imagesTimer: NodeJS.Timeout | undefined;
  let stopped = false;
  // The text is complete by then, so stopping only leaves out images.
  window.webContents.once("dom-ready", () => {
    imagesTimer = setTimeout(() => {
      stopped = true;
      giveUp(images);
      window.webContents.stop();
    }, imagesMs);
  });
  try {
    // Resolves once every image has loaded or failed.
    const loaded = window.loadURL(url).catch((error: unknown) => {
      if (!stopped) throw error;
    });
    await withTimeout(loaded, LOAD_TIMEOUT_MS, "The document took too long to load.", signal);
    clearTimeout(imagesTimer);
    const printed = window.webContents.printToPDF({
      pageSize: options.pageSize,
      landscape: options.landscape,
      printBackground: true,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
      margins: { top: margin, bottom: margin, left: margin, right: margin },
    });
    const data = await withTimeout(printed, PRINT_TIMEOUT_MS, "The document took too long to print.", signal);
    return { data, failedImages: [...images.failed], slowImages: images.slow };
  } finally {
    clearTimeout(imagesTimer);
    windows.delete(id);
    window.destroy();
    release();
  }
}
