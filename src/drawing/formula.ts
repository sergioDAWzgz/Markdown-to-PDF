import katex from "katex";

// In em. Without a limit, \rule and similar commands can fill thousands of pages.
const MAX_SIZE = 40;

/** Height of the tallest part of a rendered formula, in em. */
export function formulaHeight(html: string): number {
  const struts = [...html.matchAll(/class="katex-strut" style="height:([\d.]+)em/g)];
  return Math.max(...struts.map((strut) => Number(strut[1])));
}

// Total height that each size covers, in em. KaTeX also takes the largest for content a bit taller than it.
const DELIMITER_SIZES = [[1.2, "big"], [1.8, "Big"], [2.4, "bigg"], [3.3, "Bigg"]] as const;
const MAX_PAIRS = 50;

// These act until the end of their group, so without \left and \right they would reach further.
const REACHES_FURTHER =
  /\\(?:over|atop|choose|brace|brack|above|\w+withdelims|color|(?:display|text|script|scriptscript)style|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|rm|bf|it|sf|tt|cal|[egx]?def|g?let|futurelet|global|long|(?:re)?newcommand|providecommand)(?![a-zA-Z])/;

type Part = string | { text: string; open: string; content: string; close: string };

/** Separates the outermost \left…\right pairs, except those inside of braces or environments. */
function splitPairs(source: string): Part[] {
  const DELIMITER = String.raw`\s*(\\[a-zA-Z]+|\\[^]|[^\\\s])`;
  const token = new RegExp(String.raw`\\left(?![a-zA-Z])${DELIMITER}|\\right(?![a-zA-Z])${DELIMITER}|\\(begin|end)(?![a-zA-Z])|\\[^]|([{}])`, "g");
  const parts: Part[] = [];
  let last = 0;
  let nesting = 0;
  let pairs = 0;
  let opened = { at: 0, contentAt: 0, open: "" };
  for (const match of source.matchAll(token)) {
    const [text, open, close, environment, brace] = match;
    if (open !== undefined) {
      if (pairs++ === 0) opened = { at: nesting === 0 ? match.index : -1, contentAt: match.index + text.length, open };
    } else if (close !== undefined) {
      if (--pairs < 0) break;
      if (pairs > 0 || opened.at < 0) continue;
      const end = match.index + text.length;
      const content = source.slice(opened.contentAt, match.index);
      parts.push(source.slice(last, opened.at), { text: source.slice(opened.at, end), open: opened.open, content, close });
      last = end;
    } else if (pairs === 0) {
      if (environment === "begin" || brace === "{") nesting++;
      else if (environment === "end" || brace === "}") nesting--;
    }
  }
  return [...parts, source.slice(last)];
}

/**
 * KaTeX never splits what is between \left and \right. With delimiters of a fixed size, a long
 * formula can continue on the next line. This changes the pairs that are wider than the limit,
 * as long as the result looks the same.
 */
export async function loosenDelimiters(
  source: string,
  limit: number,
  measure: (source: string) => Promise<{ width: number; height: number }>,
): Promise<string> {
  let measured = 0;
  const loosen = async (parts: Part[]): Promise<string> => {
    let result = "";
    for (const part of parts) {
      if (typeof part === "string") {
        result += part;
        continue;
      }
      const inner = splitPairs(part.content);
      const reaches = inner.some((inside) => typeof inside === "string" && REACHES_FURTHER.test(inside));
      const box = reaches || ++measured > MAX_PAIRS ? undefined : await measure(part.text);
      const size = box && box.width > limit && DELIMITER_SIZES.find(([covered]) => box.height <= covered)?.[1];
      if (!size) {
        result += part.text;
        continue;
      }
      const middle = inner.map((inside) =>
        typeof inside === "string" ? inside.replace(/\\middle(?![a-zA-Z])/g, `\\${size}`) : inside,
      );
      result += `\\${size}l${part.open}${await loosen(middle)}\\${size}r${part.close}`;
    }
    return result;
  };
  return loosen(splitPairs(source));
}

/** Throws an error that explains what is wrong with the formula. */
export function renderFormula(source: string, display: boolean): string {
  try {
    return katex.renderToString(source, { displayMode: display, output: "html", strict: "ignore", maxSize: MAX_SIZE });
  } catch (error) {
    throw new Error((error as Error).message.replace(/^KaTeX parse error: /, ""), { cause: error });
  }
}
