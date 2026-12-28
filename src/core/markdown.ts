import hljs from "highlight.js/lib/common";
import MarkdownIt, { type Token } from "markdown-it";
import taskLists from "markdown-it-task-lists";
import sanitizeHtml from "sanitize-html";
import type { ResolveImage } from "./images";

export interface RenderedMarkdown {
  html: string;
  /** Text of the first heading, if there is one. */
  title: string | undefined;
}

// Some highlight.js grammars take time that grows with the square of the line length.
const MAX_HIGHLIGHTED_LINE = 1000;

function canHighlight(code: string, language: string): boolean {
  return !!hljs.getLanguage(language) && code.split("\n").every((line) => line.length <= MAX_HIGHLIGHTED_LINE);
}

const markdown = new MarkdownIt({
  html: true,
  linkify: true,
  highlight: (code, language) =>
    canHighlight(code, language) ? hljs.highlight(code, { language, ignoreIllegals: true }).value : "",
}).use(taskLists);
// Otherwise file names such as README.md become links, because .md is a real top-level domain.
markdown.linkify.set({ fuzzyLink: false });

// Local and embedded images are filtered later, together with those written as HTML.
const { validateLink } = markdown;
markdown.validateLink = (url) => /^(file:|data:image\/)/i.test(url.trim()) || validateLink(url);

function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/** Gives every heading, from Markdown or raw HTML, a unique id. Expects sanitized, well-formed HTML. */
function identifyHeadings(html: string): RenderedMarkdown {
  const used = new Set([...html.matchAll(/ id="([^"]*)"/g)].map((match) => match[1]));
  const copies = new Map<string, number>();
  let title: string | undefined;

  const identified = html.replace(
    /<(h[1-6])((?: [^>]*)?)>([\s\S]*?)<\/\1>/g,
    (heading, tag: string, attributes: string, content: string) => {
      const text = plainText(content);
      title ??= text || undefined;
      if (/ id="/.test(attributes)) return heading;
      const base = slugify(text) || "section";
      let copy = copies.get(base) ?? 0;
      let slug = copy === 0 ? base : `${base}-${copy}`;
      while (used.has(slug)) slug = `${base}-${++copy}`;
      copies.set(base, copy + 1);
      used.add(slug);
      return `<${tag}${attributes} id="${slug}">${content}</${tag}>`;
    },
  );
  return { html: identified, title };
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// Roughly how many characters fit across an A4 page, and what each cell's padding takes away.
const PAGE_CHARACTERS = 70;
const CELL_PADDING_CHARACTERS = 3;

/**
 * Chromium clips tables wider than the page, so cells may split words anywhere by default.
 * This marks the cells whose words all fit in an even share of the page, to keep those whole.
 */
function markCellsWithRoom(tokens: Token[]): void {
  let room = 0;
  tokens.forEach((token, index) => {
    if (token.type === "table_open") {
      let columns = 0;
      for (let next = index; tokens[next]!.type !== "thead_close"; next++) {
        if (tokens[next]!.type === "th_open") columns++;
      }
      room = Math.floor(PAGE_CHARACTERS / columns) - CELL_PADDING_CHARACTERS;
    } else if (token.type === "th_open" || token.type === "td_open") {
      const words = (tokens[index + 1]?.children ?? []).map((child) => child.content).join("").split(/\s+/);
      if (words.every((word) => word.length <= room)) token.attrSet("class", "whole-words");
    }
  });
}

const ALIGN = { "text-align": [/^(left|right|center)$/] };

function sanitize(html: string, resolveImage: ResolveImage): string {
  return sanitizeHtml(html, {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      "img", "del", "ins", "input", "details", "summary", "picture",
    ],
    allowedAttributes: {
      "*": ["id", "align", "title", "lang", "dir"],
      a: ["href", "name"],
      code: ["class"],
      details: ["open"],
      img: ["src", "alt", "width", "height"],
      input: ["type", "checked", "disabled"],
      li: ["class", "value"],
      ol: ["start", "type"],
      span: ["class"],
      td: ["class", "style", "colspan", "rowspan"],
      th: ["class", "style", "colspan", "rowspan", "scope"],
      ul: ["class"],
    },
    allowedClasses: {
      code: ["language-*"],
      li: ["task-list-item"],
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
      a: (tagName, { href, ...attribs }) => ({
        tagName,
        // Relative links would point nowhere once the PDF leaves the source folder.
        attribs: href && /^(#|https?:|mailto:)/i.test(href) ? { ...attribs, href } : attribs,
      }),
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

export function renderMarkdown(source: string, resolveImage: ResolveImage): RenderedMarkdown {
  const env = {};
  const tokens = markdown.parse(source, env);
  markCellsWithRoom(tokens);
  return identifyHeadings(sanitize(markdown.renderer.render(tokens, markdown.options, env), resolveImage));
}
