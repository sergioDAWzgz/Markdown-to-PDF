import { randomUUID } from "node:crypto";
import { protocol } from "electron";
import { DOCUMENT_CSP } from "../core/document";

const SCHEME = "mdpdf";
const documents = new Map<string, string>();

/** Must run before the app is ready. */
export function registerDocumentScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);
}

export function serveDocuments(): void {
  protocol.handle(SCHEME, (request) => {
    const html = documents.get(new URL(request.url).pathname.slice(1));
    if (html === undefined) return new Response("Not found", { status: 404 });
    return new Response(html, {
      headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": DOCUMENT_CSP },
    });
  });
}

/** Makes a document loadable by URL until `release` is called. */
export function publishDocument(html: string): { url: string; release: () => void } {
  const id = randomUUID();
  documents.set(id, html);
  return { url: `${SCHEME}://document/${id}`, release: () => documents.delete(id) };
}

export function isDocumentUrl(url: string): boolean {
  return url.startsWith(`${SCHEME}://document/`);
}
