import { readFileSync } from "node:fs";
import path from "node:path";
import { isOnAnotherShare, localPath } from "./local-files";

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

/**
 * Embeds local images as data URIs, so the rendered page never needs file access.
 * Images on a network share are only read when the document lives on that same share.
 */
export function createImageResolver(
  baseDir: string,
  { online } = { online: true },
): {
  resolve: ResolveImage;
  warnings: string[];
  /** The images that the document asks for over http. */
  insecure: () => string[];
  /** Puts the content of an image in place of its address. */
  use: (src: string, data: string) => void;
} {
  const warnings: string[] = [];
  const resolved = new Map<string, string | undefined>();

  const warn = (message: string): undefined => {
    if (!warnings.includes(message)) warnings.push(message);
    return undefined;
  };

  const load: ResolveImage = (src) => {
    if (/^data:image\//i.test(src)) return src;
    if (/^https?:/i.test(src)) {
      if (!online) return warn("Online images are turned off, so some images are missing.");
      if (/^https:/i.test(src)) return src;
      // Nearly every server answers to https too, and nobody can alter or read that on the way.
      // For the others, `insecure` tells what can be downloaded separately.
      const secure = src.replace(/^http:/i, "https:").replace(/^(https:\/\/[^/?#]*):80(?=[/?#]|$)/, "$1");
      return URL.canParse(src) && URL.canParse(secure) ? secure : warn(`Image address is not valid: ${src}`);
    }

    let file: string;
    try {
      file = localPath(src, baseDir);
    } catch {
      return warn(`Image address is not valid: ${src}`);
    }
    if (isOnAnotherShare(file, baseDir)) {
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
  return {
    resolve,
    warnings,
    insecure: () => [...resolved].flatMap(([src, address]) => (address && /^http:/i.test(src) ? src : [])),
    use: (src, data) => void resolved.set(src, data),
  };
}
