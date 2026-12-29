import { tex } from "@mdit/plugin-tex";
import hljs from "highlight.js/lib/common";
import MarkdownIt, { type Env, type Token } from "markdown-it";
import footnote from "markdown-it-footnote";
import taskLists from "markdown-it-task-lists";
import sanitizeHtml from "sanitize-html";
import { unescapeHtml } from "./document";
import { USUAL_ROOM } from "./page";
import type { ResolveImage } from "./images";
import { Inserts, type Insert } from "./inserts";
import { resolveWebLink, type ResolveLink } from "./links";

export interface RenderedMarkdown {
  html: string;
  /** Text of the first heading, if there is one. */
  title: string | undefined;
  /** Formulas and diagrams that still have to be drawn and put in the HTML. */
  inserts: Inserts;
}

interface RenderEnv extends Env {
  inserts: Inserts;
}

// Some highlight.js grammars take time that grows with the square of the line length.
const MAX_HIGHLIGHTED_LINE = 1000;

function canHighlight(code: string, language: string): boolean {
  return !!hljs.getLanguage(language) && code.split("\n").every((line) => line.length <= MAX_HIGHLIGHTED_LINE);
}

// Dollar signs that do not start a formula: variables like ${HOME}, two shell expansions like
// $(a)/$(b), amounts followed by words, and a currency sign placed after its amount.
const LITERAL_DOLLAR =
  /\$(?:\{[A-Za-z_][\w.:-]*\}(?![\^_$])|[({](?:[^$\\]|\\[^])*\$[({]|\d[\d.,]*\s+\p{L}{2,}|[\s,.;:!?)])/uy;
const DISPLAY_FORMULA = /\$\$(?!\$)((?:[^$\\]|\\[^])+)\$\$(?!\$)/y;
const COMMANDS = /\\\p{L}+\*?(?:\{[^{}]*\})?/gu;
const WORD = /\p{L}{3,}|(?<!\p{L})(?:or|to)(?!\p{L})/u;
// Formulas attached to what comes before, which are nearly always scripts: H$_2$O, 10$^2$ and 3$\times 10^5$.
const SCRIPT = String.raw`[\^_](?:\{[^{}$]{0,80}\}|\d{1,20}|[+-]|\\[a-zA-Z]{1,20})`;
const UNIT =
  "times|cdot|pm|mp|div|leq?|geq?|approx|sim|mu|Omega|degree|circ|alpha|beta|gamma|sigma|lambda|pi|text|mathrm|mathsf|frac|sqrt";
const ATTACHED_FORMULA = new RegExp(
  String.raw`(?<=[\p{L}\p{N})\]])\$((?:${SCRIPT}){1,2})\$|(?<=[\d)])\$(\\(?:${UNIT})(?![a-zA-Z])[^$\n"*\x60]{0,80})(?<!\s)\$(?![\p{L}\p{N}])`,
  "uy",
);
// As on GitHub, for formulas that could be confused with text.
const CODE_FORMULA = /\$`((?:[^`\\]|\\[^])+)`\$/y;
// What follows ^[ is a footnote when it reads like one, and a regular expression otherwise.
const CHARACTER_CLASS = /^\^|\[:\w+:\]|a-z|A-Z|(?<!\d)0-9(?!\d)|\\[dswDSW](?!\p{L}{2})/u;
const PROSE = /\p{L}{2,}[,.;:*_`"')]*\s+[*_`"'(]*\p{L}{2,}/u;
const QUANTIFIER = /[+*?{$]/;
// Notes too short to read like prose: "Ibid.", "Idem", "p. 5" and "See p. 12".
const SHORT_NOTE = /^(?:(?:\p{Lu}\p{L}+|ibid|idem|cf|op|id|sic|passim)\.|\p{Lu}\p{Ll}{3,}|\p{L}{1,4}\. ?\d+(?:[-–]\d+)?\.?|\p{L}{2,}\s[\p{L}\p{N}]\S*\s[\p{L}\p{N}].*)$/su;
const LINK_ADDRESS = /\((?:<[^<>\n]*>|[^\s()<]+)(?:\s+["'(][^\n]*)?\)/y;
const AFTER_TEXT = /(?:[\p{L}\p{N}.,;:!?)”’»*_`]|[\p{L}\p{N}.,;:!?)”’»*_`]["'])$/u;

/** Tells $$x$$ and $$ x^2 $$ from text between two price ratings, such as "$$ (cheap) or $$ (fair)". */
function isDisplayFormula(content: string): boolean {
  const opensWithSpace = /^\s/.test(content);
  if (!content.trim() || opensWithSpace !== /\s$/.test(content)) return false;
  return !opensWithSpace || !WORD.test(content.replace(COMMANDS, ""));
}

function createParser(dollarFormulas: boolean) {
  const markdown = new MarkdownIt({
    html: true,
    linkify: true,
    highlight: (code, language) =>
      canHighlight(code, language) ? hljs.highlight(code, { language, ignoreIllegals: true }).value : "",
  })
    .use(taskLists)
    .use(footnote)
    .use(tex, {
      mathFence: true,
      render: (source: string, display: boolean, env: unknown) =>
        (env as RenderEnv).inserts.add({ kind: "formula", source, display }),
    });
  // Otherwise file names such as README.md become links, because .md is a real top-level domain.
  markdown.linkify.set({ fuzzyLink: false });

  markdown.inline.ruler.before("math_inline_dollar", "math_inline_code", (state, silent) => {
    CODE_FORMULA.lastIndex = state.pos;
    const formula = CODE_FORMULA.exec(state.src);
    if (!formula || state.pos + formula[0].length > state.posMax) return false;
    if (!silent) state.push("math_inline", "math", 0).content = formula[1]!;
    state.pos += formula[0].length;
    return true;
  });

  markdown.inline.ruler.before("footnote_inline", "caret_exceptions", (state, silent) => {
    if (!state.src.startsWith("^[", state.pos)) return false;
    const end = state.md.helpers.parseLinkLabel(state, state.pos + 1);
    if (end >= 0) {
      const content = state.src.slice(state.pos + 2, end);
      const words = content.match(/\p{L}{2,}/gu)?.length ?? 0;
      const attached = AFTER_TEXT.test(state.src.slice(Math.max(0, state.pos - 2), state.pos));
      // After several words, "?" and "*" are punctuation and emphasis.
      const [before = " ", after = " "] = [state.src[state.pos - 1], state.src[end + 1]];
      const isShort = SHORT_NOTE.test(content.replace(/^[*_]+|[*_]+$/g, "")) && !/["'/]/.test(before) && !/[\p{L}\p{N}[]/u.test(after);
      const quantifier = isShort || PROSE.test(content) ? /[+{$]/ : QUANTIFIER;
      LINK_ADDRESS.lastIndex = end + 1;
      const isNote = !CHARACTER_CLASS.test(content) && !quantifier.test(after) && !LINK_ADDRESS.test(state.src);
      if (isNote && (isShort || words >= (attached ? 1 : 2))) return false;
    }
    if (!silent) state.pending += "^";
    state.pos++;
    return true;
  });

  markdown.inline.ruler.before("math_inline_dollar", "dollar_exceptions", (state, silent) => {
    if (state.src[state.pos] !== "$") return false;
    ATTACHED_FORMULA.lastIndex = state.pos;
    const attached = ATTACHED_FORMULA.exec(state.src);
    const hasWords = WORD.test((attached?.[2] ?? "").replace(COMMANDS, ""));
    if (attached && !hasWords && state.pos + attached[0].length <= state.posMax) {
      if (!silent) state.push("math_inline", "math", 0).content = (attached[1] ?? attached[2])!;
      state.pos += attached[0].length;
      return true;
    }
    let end = state.pos;
    while (end < state.posMax && state.src[end] === "$") end++;

    DISPLAY_FORMULA.lastIndex = LITERAL_DOLLAR.lastIndex = state.pos;
    const formula = DISPLAY_FORMULA.exec(state.src);
    if (formula && state.pos + formula[0].length <= state.posMax && isDisplayFormula(formula[1]!)) {
      if (!silent) state.push("math_display", "math", 0).content = formula[1]!;
      state.pos += formula[0].length;
      return true;
    }
    if (end - state.pos === 1 && !LITERAL_DOLLAR.test(state.src)) return false;
    if (!silent) state.pending += state.src.slice(state.pos, end);
    state.pos = end;
    return true;
  });

  for (const [rule, display] of [["math_inline", false], ["math_display", true]] as const) {
    markdown.renderer.rules[rule] = (tokens, index, _options, env) => {
      const { content, meta } = tokens[index]!;
      const place = meta as Pick<Insert, "columns"> | null;
      return (env as RenderEnv).inserts.add({ kind: "formula", source: content, display, ...place });
    };
  }

  const renderImage = markdown.renderer.rules.image!;
  markdown.renderer.rules.image = (tokens, index, options, env, renderer) => {
    // Alternative text only keeps text tokens, so formulas go back to what the author wrote.
    for (const child of tokens[index]!.children ?? []) {
      if (!child.type.startsWith("math_")) continue;
      child.content = child.type === "math_display" ? `$$${child.content}$$` : `$${child.content}$`;
      child.type = "text";
    }
    return renderImage(tokens, index, options, env, renderer);
  };

  const renderFence = markdown.renderer.rules.fence!;
  markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!;
    return token.info.trim().toLowerCase() === "mermaid"
      ? (env as RenderEnv).inserts.add({ kind: "diagram", source: token.content, display: true })
      : renderFence(tokens, index, options, env, renderer);
  };

  // Local and embedded images are filtered later, together with those written as HTML.
  const { validateLink } = markdown;
  markdown.validateLink = (url) => /^(file:|data:image\/)/i.test(url.trim()) || validateLink(url);

  if (!dollarFormulas) {
    markdown.inline.ruler.disable(["dollar_exceptions", "math_inline_dollar"]);
    markdown.block.ruler.disable("math_block_dollar");
  }
  return markdown;
}

const parsers = { withDollars: createParser(true), withoutDollars: createParser(false) };

function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

// Only whole attributes count, because their text may look like an id.
const OWN_ID = /^((?: [\w-]+(?:="[^"]*")?)*?) id="([^"]*)"/;

/**
 * Gives every heading, from Markdown or raw HTML, a unique id, and marks the drawings in them.
 * Expects sanitized, well-formed HTML.
 */
function identifyHeadings(html: string, inserts: Inserts): Pick<RenderedMarkdown, "html" | "title"> {
  const used = new Map<string, number>();
  for (const { 1: id, index } of html.matchAll(/ id="([^"]*)"/g)) {
    if (!used.has(id!)) used.set(id!, index);
  }
  const copies = new Map<string, number>();
  let title: string | undefined;

  const identified = html.replace(
    /<(h[1-6])((?: [^>]*)?)>([\s\S]*?)<\/\1>/g,
    (heading, tag: string, attributes: string, content: string, start: number) => {
      for (const insert of inserts.within(content)) insert.heading = true;
      const text = inserts.toSources(plainText(content));
      title ??= text || undefined;
      const own = OWN_ID.exec(attributes);
      // Links lead to the first element with an id, so a repeated one is of no use.
      if (own && used.get(own[2]!) === start + 1 + tag.length + own[1]!.length) return heading;
      const base = slugify(text) || "section";
      let copy = copies.get(base) ?? 0;
      let slug = copy === 0 ? base : `${base}-${copy}`;
      while (used.has(slug)) slug = `${base}-${++copy}`;
      copies.set(base, copy + 1);
      used.set(slug, start);
      return `<${tag}${own ? own[1]! + attributes.slice(own[0].length) : attributes} id="${slug}">${content}</${tag}>`;
    },
  );
  return { html: identified, title };
}

function plainText(html: string): string {
  return unescapeHtml(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

// Roughly how many characters fit across an A4 page, and what each cell's padding takes away.
const PAGE_CHARACTERS = 70;
const CELL_PADDING_CHARACTERS = 3;

/**
 * Chromium clips tables wider than the page, so cells may split words anywhere by default.
 * This marks the cells whose words all fit in an even share of the page, to keep those whole,
 * and tells the formulas in a table how many columns they share the page with.
 */
function prepareTables(tokens: Token[], pageRoom: number): void {
  const characters = PAGE_CHARACTERS * Math.min(1, pageRoom / USUAL_ROOM);
  let room = 0;
  let columns = 0;
  tokens.forEach((token, index) => {
    if (token.type === "table_open") {
      columns = 0;
      for (let next = index; tokens[next]!.type !== "thead_close"; next++) {
        if (tokens[next]!.type === "th_open") columns++;
      }
      room = Math.floor(characters / columns) - CELL_PADDING_CHARACTERS;
    } else if (token.type === "th_open" || token.type === "td_open") {
      const children = tokens[index + 1]?.children ?? [];
      for (const child of children) {
        if (child.type.startsWith("math_")) child.meta = { columns };
      }
      const words = children.map((child) => child.content).join("").split(/\s+/);
      if (words.every((word) => word.length <= room)) token.attrSet("class", "whole-words");
    }
  });
}

const ALIGN = { "text-align": [/^(left|right|center)$/] };

function sanitize(html: string, resolveImage: ResolveImage, resolveLink: ResolveLink): string {
  return sanitizeHtml(html, {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      "img", "del", "ins", "input", "details", "summary", "picture",
    ],
    allowedAttributes: {
      "*": ["id", "align", "title", "lang", "dir"],
      a: ["class", "href", "name"],
      code: ["class"],
      details: ["open"],
      img: ["src", "alt", "width", "height"],
      input: ["type", "checked", "disabled"],
      li: ["class", "value"],
      ol: ["class", "start", "type"],
      section: ["class"],
      sup: ["class"],
      span: ["class"],
      td: ["class", "style", "colspan", "rowspan"],
      th: ["class", "style", "colspan", "rowspan", "scope"],
      ul: ["class"],
    },
    allowedClasses: {
      a: ["footnote-backref"],
      code: ["language-*"],
      li: ["task-list-item", "footnote-item"],
      ol: ["footnotes-list"],
      section: ["footnotes"],
      sup: ["footnote-ref"],
      span: ["hljs-*", "function_", "class_", "inherited__"],
      td: ["whole-words"],
      th: ["whole-words"],
      ul: ["contains-task-list"],
    },
    allowedStyles: { td: ALIGN, th: ALIGN },
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["https", "data"] },
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, { href, ...attribs }) => {
        const resolved = href === undefined ? undefined : resolveLink(href);
        return { tagName, attribs: resolved ? { ...attribs, href: resolved } : attribs };
      },
      // Nobody can expand a collapsed section on paper.
      details: (tagName, attribs) => ({ tagName, attribs: { ...attribs, open: "" } }),
      img: (tagName, { src, ...attribs }) => {
        const resolved = src ? resolveImage(src) : undefined;
        return { tagName, attribs: resolved ? { ...attribs, src: resolved } : attribs };
      },
      input: (tagName, attribs) => ({
        tagName,
        attribs: { type: "checkbox", disabled: "", ...("checked" in attribs ? { checked: "" } : {}) },
      }),
    },
  });
}

export function renderMarkdown(
  source: string,
  resolveImage: ResolveImage,
  resolveLink: ResolveLink = resolveWebLink,
  { dollarFormulas = true, room = USUAL_ROOM }: { dollarFormulas?: boolean; room?: number } = {},
): RenderedMarkdown {
  const markdown = parsers[dollarFormulas ? "withDollars" : "withoutDollars"];
  const inserts = new Inserts();
  const env: RenderEnv = { inserts };
  const tokens = markdown.parse(source, env);
  prepareTables(tokens, room);
  const sanitized = sanitize(markdown.renderer.render(tokens, markdown.options, env), resolveImage, resolveLink);
  const { html, title } = identifyHeadings(sanitized, inserts);
  return { html, title, inserts };
}
