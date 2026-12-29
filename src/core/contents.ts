import { unescapeHtml } from "./document";
import type { Inserts } from "./inserts";
import { encodeSpaces, placeName } from "./links";

/** The page of each named place of a PDF, counted from 1. */
export type Places = Map<string, number>;

interface Section {
  level: number;
  id: string;
  content: string;
  /** Position in the HTML. */
  start: number;
}

const LEVELS = 3;
const VOID_ELEMENT = /^(?:area|br|col|hr|img|input|source|track|wbr)$/;
const FORMATTING = /^(?:b|code|del|em|i|kbd|s|strong|sub|sup)$/;
/** A heading with an id. Only whole attributes count, because their text may look like an id. */
const HEADING = /<h([1-6])(?: [\w-]+(?:="[^"]*")?)*? id="([^"]*)"[^>]*>([^]*?)<\/h\1>/g;

/** Keeps the look of a heading, without what belongs only in its place: links, images, notes and ids. */
function simplify(content: string): string {
  // A heading inside another one cuts it, so some elements may be left open.
  const open: string[] = [];
  const simple = content
    .replace(/<sup class="footnote-ref">[^]*?<\/sup>/g, "")
    .replace(/<br[^>]*>/g, " ")
    .replace(/<(\/?)([a-z][a-z\d]*)[^>]*>/g, (_, slash: string, tag: string) => {
      if (!FORMATTING.test(tag) || (slash && open.at(-1) !== tag)) return "";
      if (slash) open.pop();
      else open.push(tag);
      return `<${slash}${tag}>`;
    });
  return simple.trim() + open.reverse().map((tag) => `</${tag}>`).join("");
}

/** The ids of all the headings, as they are in the HTML. */
export function headingIds(html: string): string[] {
  return [...html.matchAll(HEADING)].map((heading) => heading[2]!);
}

function findSections(html: string, inserts: Inserts): Section[] {
  return [...html.matchAll(HEADING)]
    .map(({ 1: level, 2: id, 3: content, index }) => ({
      level: Number(level),
      id: id!,
      content: simplify(inserts.withoutDiagrams(content!)),
      start: index,
    }))
    .filter(({ content }) => content.replace(/<[^>]*>/g, "").trim());
}

/** Where the outermost element that holds that position starts. */
function outermostStart(html: string, position: number): number {
  let depth = 0;
  let start = position;
  for (const { 0: tag, 1: slash, 2: name, index } of html.matchAll(/<(\/?)([a-z][a-z\d]*)[^>]*>/g)) {
    if (index > position) break;
    const isVoid = tag.endsWith("/>") || VOID_ELEMENT.test(name!);
    if (!slash && depth === 0) start = index;
    if (!isVoid) depth += slash ? -1 : 1;
  }
  return start;
}

/**
 * Adds a table of contents before the first section. Expects sanitized, well-formed HTML whose headings
 * have ids. The pages are only known once the document is printed, so this returns a function that
 * writes them. They take the same room whatever they are, so they never move the text.
 */
export function addContents(html: string, inserts: Inserts): ((places: Places) => string) | undefined {
  const sections = findSections(html, inserts);
  // The only main heading, when it comes first, is the title of the document.
  if (sections[0]?.level === 1 && sections.filter(({ level }) => level === 1).length === 1) sections.shift();
  if (sections.length < 2) return undefined;

  const top = sections.reduce((least, { level }) => Math.min(least, level), 6);
  const listed = sections.filter(({ level }) => level < top + LEVELS);
  const start = outermostStart(html, listed[0]!.start);
  return (places) => {
    const lines = listed.map(({ level, id, content }) => {
      // Without a number, a space gives the line its final height.
      const page = places.get(placeName(unescapeHtml(id))) ?? "&nbsp;";
      return (
        `<li class="level-${level - top}"><a href="#${encodeSpaces(id)}"><span class="text">${content}</span>` +
        `<span class="leader"></span><span class="page">${page}</span></a></li>`
      );
    });
    return `${html.slice(0, start)}<nav class="contents"><ul>${lines.join("")}</ul></nav>${html.slice(start)}`;
  };
}
