import { BrowserWindow } from "electron";
import type { RenderOptions } from "../api";
import { MARGIN_INCHES } from "../core/page";
import { publishDocument } from "./documents";

const LOAD_TIMEOUT_MS = 30_000;
const PRINT_TIMEOUT_MS = 120_000;

export interface PrintedPdf {
  data: Buffer;
  warnings: string[];
}

async function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Conversions must run one at a time: they share the session whose requests are watched. */
export async function printToPdf(html: string, options: RenderOptions): Promise<PrintedPdf> {
  const { url, release } = publishDocument(html, options);
  const window = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  const failedImages = new Set<string>();
  const { id } = window.webContents;
  const { webRequest } = window.webContents.session;
  const online = { urls: ["https://*/*"] };
  webRequest.onErrorOccurred(online, (request) => {
    if (request.webContentsId === id) failedImages.add(request.url);
  });
  webRequest.onCompleted(online, (request) => {
    if (request.webContentsId === id && request.statusCode >= 400) failedImages.add(request.url);
  });
  const margin = MARGIN_INCHES[options.margins];
  try {
    // Resolves once every image has loaded or failed.
    await withTimeout(
      window.loadURL(url),
      LOAD_TIMEOUT_MS,
      "The document took too long to load. Check its online images.",
    );
    const printed = window.webContents.printToPDF({
      pageSize: options.pageSize,
      landscape: options.landscape,
      printBackground: true,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
      margins: { top: margin, bottom: margin, left: margin, right: margin },
    });
    const data = await withTimeout(printed, PRINT_TIMEOUT_MS, "The document took too long to print.");
    return { data, warnings: [...failedImages].map((address) => `Image could not be downloaded: ${address}`) };
  } finally {
    webRequest.onErrorOccurred(null);
    webRequest.onCompleted(null);
    window.destroy();
    release();
  }
}
