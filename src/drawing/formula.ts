import katex from "katex";

// In em. Without a limit, \rule and similar commands can fill thousands of pages.
const MAX_SIZE = 40;

/** Throws an error that explains what is wrong with the formula. */
export function renderFormula(source: string, display: boolean): string {
  try {
    return katex.renderToString(source, { displayMode: display, output: "html", strict: "ignore", maxSize: MAX_SIZE });
  } catch (error) {
    throw new Error((error as Error).message.replace(/^KaTeX parse error: /, ""), { cause: error });
  }
}
