import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIME_TYPES: Record<string, string> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
};

export type ResolveImage = (src: string) => string | undefined;

function localPath(src: string, baseDir: string): string {
  if (/^file:/i.test(src)) return fileURLToPath(src);
  return path.resolve(baseDir, decodeURIComponent(src.split(/[?#]/, 1)[0]!));
}

/**
 * Embeds local images as data URIs, so the rendered page never needs file access.
 * Images on a network share are only read when the document lives on that same share:
 * on Windows, merely opening a UNC path sends the user's credentials to its host.
 */
export function createImageResolver(
  baseDir: string,
  { online } = { online: true },
): { resolve: ResolveImage; warnings: string[] } {
  const warnings: string[] = [];
  const resolved = new Map<string, string | undefined>();

  const warn = (message: string): undefined => {
    if (!warnings.includes(message)) warnings.push(message);
    return undefined;
  };

  const load: ResolveImage = (src) => {
    if (/^data:image\//i.test(src)) return src;
    if (/^https:/i.test(src)) {
      return online ? src : warn("Online images are turned off, so some images are missing.");
    }
    if (/^http:/i.test(src)) return warn(`Image skipped, only https is allowed: ${src}`);

    let file: string;
    try {
      file = localPath(src, baseDir);
    } catch {
      return warn(`Image address is not valid: ${src}`);
    }
    const root = path.parse(file).root;
    if (/^[\\/]{2}/.test(root) && root.toLowerCase() !== path.parse(path.resolve(baseDir)).root.toLowerCase()) {
      return warn(`Image on another network location skipped: ${src}`);
    }
    const mime = MIME_TYPES[path.extname(file).toLowerCase()];
    if (!mime) return warn(`Image format not supported: ${src}`);
    try {
      return `data:${mime};base64,${readFileSync(file).toString("base64")}`;
    } catch {
      return warn(`Image not found: ${src}`);
    }
  };

  const resolve: ResolveImage = (src) => {
    if (!resolved.has(src)) resolved.set(src, load(src));
    return resolved.get(src);
  };
  return { resolve, warnings };
}
