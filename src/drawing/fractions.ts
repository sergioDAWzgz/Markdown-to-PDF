/** These act until the end of their group, so what they reach depends on where the group ends. */
export const COLOR = /\\color(?![a-zA-Z])/;
export const SIZE =
  /\\(?:(?:display|text|script|scriptscript)style|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge)(?![a-zA-Z])/;
const INFIX = /\\(?:over|atop|choose|brace|brack|above|\w+withdelims)(?![a-zA-Z])/;
const FONT_OR_MACRO =
  /\\(?:rm|bf|it|sf|tt|cal|[egx]?def|g?let|futurelet|global|long|(?:re)?newcommand|providecommand)(?![a-zA-Z])/;
export const CANNOT_REGROUP = new RegExp(`${INFIX.source}|${FONT_OR_MACRO.source}`);

const STYLE = /\\(?:display|text|script|scriptscript)style(?![a-zA-Z])/;
const OPERATOR = /^(?:[+\-=<>]|\\(?:pm|mp|times|cdot|div|leq?|geq?|neq?|approx|equiv|sim|to|implies|iff|Rightarrow))$/;
const COMPOUND = /^(?:[<>=]=|[-=]>|<-|<<|>>)$/;
const SPACING = /^\\(?:[,;:! >]|quad|qquad|(?:neg)?(?:thin|med|thick)space|enspace|nobreakspace|limits|nolimits)$/;
const SIGN = /^[+-]$/;
// A sign after one of these, or after an operator, belongs to what follows.
const RELATION =
  /^\\(?:\w*arrow|mapsto|gets|in|notin|ni|subset(?:eq)?|supset(?:eq)?|cup|cap|land|lor|wedge|vee|mid|parallel|propto|cong|simeq|ll|gg|prec|succ|oplus|otimes|bigl?|sum|prod|colon)$/;
// After these, a sign belongs to what follows, or is not an operator at all.
const NOT_AFTER =
  /^(?:|[([{|,;/^_]|\\[{|]|\\(?:[bB]igg?[lrm]?|m?kern|[mh]?skip|not|sum|prod|i*nt|oint|lim|max|min|sup|inf|log|ln|exp|sin|cos|tan)(?:\W.*)?)$/s;
const TOKEN =
  /\\(?:left|right)(?![a-zA-Z])\s*(?:\\[a-zA-Z]+|\\[^]|[^\\\s])|\\(?:begin|end)\s*\{[^}]*\}|\\[a-zA-Z]+\*?(?:\s*\[[^\]]*\])?|\\[^]|\s+|[^]/g;
const MAX_TERMS = 300;

type Measure = (source: string) => Promise<number>;

function tokenize(source: string): string[] {
  return source.match(TOKEN) ?? [];
}

/** Position after the group that starts there, or undefined if it never ends. */
function groupEnd(tokens: string[], start: number): number | undefined {
  let depth = 0;
  for (let index = start; index < tokens.length; index++) {
    if (/^(?:\{$|\\left(?![a-zA-Z])|\\begin(?![a-zA-Z]))/.test(tokens[index]!)) depth++;
    else if (/^(?:\}$|\\right(?![a-zA-Z])|\\end(?![a-zA-Z]))/.test(tokens[index]!)) depth--;
    if (depth <= 0) return depth === 0 ? index + 1 : undefined;
  }
  return undefined;
}

/** Splits what is outside of any group after its operators. */
function splitTerms(source: string): string[] {
  const tokens = tokenize(source);
  const terms = [""];
  // What an operator applies to. Scripts and spaces do not count.
  let previous = "";
  let isScript = false;
  for (let index = 0; index < tokens.length; ) {
    const end = groupEnd(tokens, index) ?? tokens.length;
    const text = tokens.slice(index, end).join("");
    const next = tokens[end] ?? "";
    terms[terms.length - 1] += text;
    if (isScript) {
      if (text.trim()) isScript = false;
    } else if (/^[\^_]$/.test(text)) {
      isScript = true;
    } else if (text.trim() && !SPACING.test(text)) {
      const completes = COMPOUND.test(tokens[index - 1] + text) && previous === tokens[index - 1];
      const isOperator =
        OPERATOR.test(text) &&
        !NOT_AFTER.test(previous) &&
        (completes || !OPERATOR.test(previous)) &&
        !(SIGN.test(text) && RELATION.test(previous)) &&
        !COMPOUND.test(text + next);
      // "x <-b" may be an arrow or a sign, so it stays whole.
      if (isOperator && tokens[index - 1] + text !== "<-") terms.push("");
      previous = text;
    }
    index = end;
  }
  return terms;
}

/**
 * KaTeX never splits a fraction. This writes the wide numerators and denominators in several lines,
 * each one ending in an operator, as one would by hand. It leaves alone the fractions inside
 * scripts, roots and environments, and whatever could look different.
 */
export async function breakFractions(source: string, display: boolean, limit: number, measure: Measure): Promise<string> {
  if (STYLE.test(source) || /(?<!\\)(?:\\\\)*%/.test(source)) return source;
  let changed = false;

  // Braces keep what is measured from being split.
  const breakPart = async (part: string, style: string): Promise<string> => {
    if (COLOR.test(part) || SIZE.test(part) || CANNOT_REGROUP.test(part)) return part;
    if ((await measure(`{${style}${part}}`)) <= limit) return part;
    const terms = splitTerms(part);
    if (terms.length > MAX_TERMS) return part;
    const lines: string[] = [];
    let room = 0;
    for (const term of terms) {
      const width = await measure(`{${style}${term}{}}`);
      if (lines.length && width <= room) lines[lines.length - 1] += term;
      else {
        lines.push(term);
        room = limit;
      }
      room -= width;
    }
    if (lines.length < 2) return part;
    changed = true;
    // Without {}, an operator at the end of a line loses its space.
    return `\\begin{matrix}${lines.map((line) => style + line).join("{}\\\\")}\\end{matrix}`;
  };

  const breakFraction = async (command: string, above: string, below: string): Promise<string> => {
    const isLarge = command === "\\frac" ? display : command !== "\\tfrac";
    const style = isLarge ? "\\textstyle " : "\\scriptstyle ";
    return `${command}{${await breakPart(above, style)}}{${await breakPart(below, style)}}`;
  };

  const visit = async (content: string): Promise<string> => {
    const tokens = tokenize(content);
    let result = "";
    let previous = "";
    const infix: number[] = [];
    let hasCells = false;
    let hasInfix = false;
    for (let index = 0; index < tokens.length; ) {
      const token = tokens[index]!;
      let end = groupEnd(tokens, index);
      if (end === undefined) return content;
      let text = tokens.slice(index, end).join("");
      if (/[\^_]$/.test(previous)) {
        // A script, which has its own size.
      } else if (/^\\[dtc]?frac$/.test(token)) {
        const parts: string[] = [];
        let next = end;
        while (parts.length < 2) {
          while (/^\s+$/.test(tokens[next] ?? "")) next++;
          const close = tokens[next] === "{" ? groupEnd(tokens, next) : undefined;
          if (close === undefined) break;
          parts.push(tokens.slice(next + 1, close - 1).join(""));
          next = close;
        }
        if (parts.length === 2) {
          const broken = await breakFraction(token, parts[0]!, parts[1]!);
          text = broken === `${token}{${parts[0]}}{${parts[1]}}` ? tokens.slice(index, next).join("") : broken;
          end = next;
        }
      } else if (token.startsWith("\\left") && end > index + 1) {
        text = token + (await visit(tokens.slice(index + 1, end - 1).join(""))) + tokens[end - 1]!;
      } else if (token === "{" && !/^(?:[\^_}]|\\[a-zA-Z])|\}$/.test(previous)) {
        text = `{${await visit(tokens.slice(index + 1, end - 1).join(""))}}`;
      } else if (token === "\\over") {
        infix.push(index);
      } else if (token === "&" || token === "\\\\") {
        hasCells = true;
      } else if (INFIX.test(token)) {
        hasInfix = true;
      }
      result += text;
      if (text.trim()) previous = text;
      index = end;
    }
    if (infix.length === 0) return hasInfix ? content : result;
    if (infix.length > 1 || hasCells || hasInfix) return content;
    const [above, below] = [tokens.slice(0, infix[0]).join(""), tokens.slice(infix[0]! + 1).join("")];
    // These reach both parts of the fraction, wherever they are.
    if ([COLOR, SIZE, FONT_OR_MACRO].some((command) => command.test(content))) return content;
    const broken = await breakFraction("\\frac", above, below);
    return broken === `\\frac{${above}}{${below}}` ? content : broken;
  };

  const result = await visit(source);
  return changed ? result : source;
}
