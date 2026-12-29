import { BrowserWindow, type Session } from "electron";
import type { RenderOptions } from "../api";
import { MARGIN_INCHES } from "../core/page";
import { publishDocument } from "./documents";

const LOAD_TIMEOUT_MS = 30_000;
const PRINT_TIMEOUT_MS = 120_000;

export interface PrintedPdf {
  data: Buffer;
  warnings: string[];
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

/** Images that each window could not load, by the id of its contents. */
const failures = new Map<number, Set<string>>();
let watched = false;

/** A session has only one listener of each kind, and several documents may be printed at once. */
function watchImages({ webRequest }: Session): void {
  if (watched) return;
  watched = true;
  const online = { urls: ["https://*/*"] };
  webRequest.onErrorOccurred(online, ({ webContentsId, url }) => void failures.get(webContentsId ?? 0)?.add(url));
  webRequest.onCompleted(online, ({ webContentsId, url, statusCode }) => {
    if (statusCode >= 400) failures.get(webContentsId ?? 0)?.add(url);
  });
}

export interface PrintLimits {
  /** Stops at once when it is aborted. */
  signal?: AbortSignal;
  /** How long to wait for the images before printing without the ones that are missing. */
  imagesMs?: number;
}

export async function printToPdf(
  html: string,
  options: RenderOptions,
  { signal, imagesMs }: PrintLimits = {},
): Promise<PrintedPdf> {
  signal?.throwIfAborted();
  const { url, release } = publishDocument(html, options);
  const window = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  const failedImages = new Set<string>();
  const { id } = window.webContents;
  failures.set(id, failedImages);
  watchImages(window.webContents.session);
  const margin = MARGIN_INCHES[options.margins];
  let imagesTimer: NodeJS.Timeout | undefined;
  let failedInTime: string[] | undefined;
  if (imagesMs !== undefined) {
    // The text is complete by then, so stopping only leaves out images.
    window.webContents.once("dom-ready", () => {
      imagesTimer = setTimeout(() => {
        failedInTime = [...failedImages];
        window.webContents.stop();
      }, imagesMs);
    });
  }
  try {
    // Resolves once every image has loaded or failed.
    const loaded = window.loadURL(url).catch((error: unknown) => {
      if (!failedInTime) throw error;
    });
    await withTimeout(
      loaded,
      LOAD_TIMEOUT_MS,
      "The document took too long to load. Check its online images.",
      signal,
    );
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
    const warnings = [...failedImages].map((address) =>
      !failedInTime || failedInTime.includes(address)
        ? `Image could not be downloaded: ${address}`
        : `Image left out of the preview, because it takes too long to download: ${address}`,
    );
    return { data, warnings };
  } finally {
    clearTimeout(imagesTimer);
    failures.delete(id);
    window.destroy();
    release();
  }
}
