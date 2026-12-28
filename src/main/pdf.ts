import { BrowserWindow } from "electron";
import type { PdfOptions } from "../api";
import { publishDocument } from "./documents";

const LOAD_TIMEOUT_MS = 30_000;
const MARGIN_INCHES = 0.8;

export interface PrintedPdf {
  data: Buffer;
  warnings: string[];
}

/** Conversions must run one at a time: they share the session whose requests are watched. */
export async function printToPdf(html: string, options: PdfOptions): Promise<PrintedPdf> {
  const { url, release } = publishDocument(html);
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
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("The document took too long to load. Check its online images.")),
        LOAD_TIMEOUT_MS,
      );
    });
    // Resolves once every image has loaded or failed.
    await Promise.race([window.loadURL(url), timeout]);
    const data = await window.webContents.printToPDF({
      ...options,
      printBackground: true,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
      margins: { top: MARGIN_INCHES, bottom: MARGIN_INCHES, left: MARGIN_INCHES, right: MARGIN_INCHES },
    });
    return { data, warnings: [...failedImages].map((address) => `Image could not be downloaded: ${address}`) };
  } finally {
    clearTimeout(timer);
    webRequest.onErrorOccurred(null);
    webRequest.onCompleted(null);
    window.destroy();
    release();
  }
}
