import path from "node:path";
import { fileURLToPath } from "node:url";

/** Path of the file that a relative or file: address points to. Throws when the address is not valid. */
export function localPath(address: string, baseDir: string): string {
  if (/^file:/i.test(address)) return fileURLToPath(address);
  return path.resolve(baseDir, decodeURIComponent(address.split(/[?#]/, 1)[0]!));
}

/**
 * Tells files on a network share other than the document's own. They must not even be looked for:
 * on Windows, merely opening a UNC path sends the user's credentials to its host.
 */
export function isOnAnotherShare(file: string, baseDir: string): boolean {
  const { root } = path.parse(file);
  return /^[\\/]{2}/.test(root) && root.toLowerCase() !== path.parse(path.resolve(baseDir)).root.toLowerCase();
}
