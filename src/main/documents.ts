import { randomUUID } from "node:crypto";
import { protocol } from "electron";
import type { RenderOptions } from "../api";
import { documentCsp } from "../core/document";

const SCHEME = "mdpdf";
const documents = new Map<string, { html: string; csp: string }>();

/** Must run before the app is ready. */
export function registerDocumentScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true } }]);
}

export function serveDocuments(): void {
  protocol.handle(SCHEME, (request) => {
    const document = documents.get(new URL(request.url).pathname.slice(1));
    if (!document) return new Response("Not found", { status: 404 });
    return new Response(document.html, {
      headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": document.csp },
    });
  });
}

/** Makes a document loadable by URL until `release` is called. */
export function publishDocument(html: string, { onlineImages }: RenderOptions): { url: string; release: () => void } {
  const id = randomUUID();
  documents.set(id, { html, csp: documentCsp(onlineImages) });
  return { url: `${SCHEME}://document/${id}`, release: () => documents.delete(id) };
}

export function isDocumentUrl(url: string): boolean {
  return url.startsWith(`${SCHEME}://document/`);
}
