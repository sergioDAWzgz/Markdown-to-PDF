import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { protocol } from "electron";
import type { RenderOptions } from "../api";
import { documentCsp } from "../core/document";

const SCHEME = "mdpdf";
const PREVIEW_CSP =
  "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data: blob:";
const PREVIEW_FILES: Record<string, string> = {
  "index.html": "text/html; charset=utf-8",
  "preview.css": "text/css; charset=utf-8",
  "preview.js": "text/javascript; charset=utf-8",
  "worker.js": "text/javascript; charset=utf-8",
};

const documents = new Map<string, { html: string; csp: string }>();
const previews = new Map<string, Uint8Array<ArrayBuffer>>();

/** Must run before the app is ready. */
export function registerDocumentScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

function respond(body: BodyInit, type: string, csp: string): Response {
  return new Response(body, { headers: { "content-type": type, "content-security-policy": csp } });
}

export function serveDocuments(): void {
  protocol.handle(SCHEME, async (request) => {
    const { host, pathname } = new URL(request.url);
    const [, id = "", file = ""] = pathname.split("/");
    if (host === "document") {
      const document = documents.get(id);
      if (document) return respond(document.html, "text/html; charset=utf-8", document.csp);
    }
    if (host === "preview") {
      const pdf = previews.get(id);
      if (pdf && file === "document.pdf") return respond(pdf, "application/pdf", PREVIEW_CSP);
      const type = Object.hasOwn(PREVIEW_FILES, file) && PREVIEW_FILES[file];
      if (type) return respond(await readFile(path.join(__dirname, "preview", file)), type, PREVIEW_CSP);
    }
    return new Response("Not found", { status: 404 });
  });
}

/** Makes a document loadable by URL until `release` is called. */
export function publishDocument(html: string, { onlineImages }: RenderOptions): { url: string; release: () => void } {
  const id = randomUUID();
  documents.set(id, { html, csp: documentCsp(onlineImages) });
  return { url: `${SCHEME}://document/${id}`, release: () => documents.delete(id) };
}

let place = "";

/**
 * Makes a page that shows a PDF loadable by URL until `release` is called.
 * With `keepPlace` it opens where the previous one was.
 */
export function publishPreview(pdf: Uint8Array, keepPlace: boolean): { url: string; release: () => void } {
  const id = randomUUID();
  if (!keepPlace) place = id;
  previews.set(id, new Uint8Array(pdf));
  return { url: `${SCHEME}://preview/${id}/index.html#${place}`, release: () => previews.delete(id) };
}

export function isPreviewUrl(url: string): boolean {
  return url.startsWith(`${SCHEME}://preview/`);
}
