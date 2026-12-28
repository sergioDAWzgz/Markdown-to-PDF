import { randomUUID } from "node:crypto";
import { open, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export function pdfName(source: string): string {
  return `${path.parse(source).name}.pdf`;
}

/** Writes `name` into `dir`, adding " (1)", " (2)"… when the name is taken. Returns the final path. */
export async function writeWithoutOverwriting(dir: string, name: string, data: Uint8Array): Promise<string> {
  const { name: stem, ext } = path.parse(name);
  for (let copy = 0; ; copy++) {
    const target = path.join(dir, copy === 0 ? name : `${stem} (${copy})${ext}`);
    const file = await open(target, "wx").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!file) continue;
    try {
      await file.writeFile(data);
      await file.close();
      return target;
    } catch (error) {
      await file.close().catch(() => {});
      await rm(target, { force: true });
      throw error;
    }
  }
}

/** Replaces `target` in one step, so a failure never leaves a damaged file in its place. */
export async function replaceFile(target: string, data: Uint8Array): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, data, { flag: "wx" });
    await rename(temporary, target);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
