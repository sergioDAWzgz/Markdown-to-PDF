import type { RenderOptions } from "../api";
import { TEXT_POINTS, USUAL_ROOM } from "./page";

export function documentCsp(onlineImages: boolean): string {
  return `default-src 'none'; img-src data:${onlineImages ? " https:" : ""}; font-src data:; style-src 'unsafe-inline'`;
}

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body {
  margin: 0; color: #1f2328; background: #fff;
  font: ${TEXT_POINTS.standard}pt/1.6 "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, "Segoe UI Emoji", sans-serif;
  overflow-wrap: break-word;
}
@media screen { body { max-width: 48rem; margin: 0 auto; padding: 2.5rem; } }
h1, h2, h3, h4, h5, h6 { margin: 1.5em 0 .6em; line-height: 1.25; break-after: avoid; }
h1 { font-size: 1.9em; } h2 { font-size: 1.45em; } h3 { font-size: 1.2em; } h4, h5, h6 { font-size: 1em; }
h1, h2 { padding-bottom: .3em; border-bottom: 1px solid #d1d9e0; }
body > :first-child { margin-top: 0; }
p, ul, ol, blockquote, table, pre, details { margin: 0 0 1em; }
li > ul, li > ol { margin-bottom: 0; }
p { orphans: 3; widows: 3; }
a[href] { color: #0969da; text-decoration: none; }
img { max-width: 100%; object-fit: contain; break-inside: avoid; }
img:not([height]), img[width] { height: auto; }
code, kbd, pre, samp { font-family: "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace; font-size: .88em; }
code { padding: .15em .35em; border-radius: 4px; background: #eff1f3; }
pre { padding: 1em; border-radius: 6px; background: #f6f8fa; line-height: 1.45; white-space: pre-wrap; }
pre code { padding: 0; background: none; font-size: 1em; }
kbd { padding: .1em .4em; border: 1px solid #d1d9e0; border-radius: 4px; }
blockquote { padding: 0 1em; border-left: 4px solid #d1d9e0; color: #59636e; }
table { border-collapse: collapse; max-width: 100%; overflow-wrap: anywhere; }
.whole-words { overflow-wrap: break-word; }
th, td { padding: .4em .8em; border: 1px solid #d1d9e0; text-align: left; }
th { background: #f6f8fa; }
tr { break-inside: avoid; }
hr { height: 1px; margin: 1.5em 0; border: 0; background: #d1d9e0; }
.contains-task-list { padding-left: 1.5em; list-style: none; }
.task-list-item input { margin: 0 .5em 0 0; vertical-align: middle; }
ul > .task-list-item input { margin-left: -1.4em; }
.footnote-ref { font-size: .75em; line-height: 0; }
.footnotes { font-size: .9em; color: #59636e; }
.katex-display { margin: 1em 0; }
/* Lets long formulas continue on the next line instead of being clipped. */
.katex-display > .katex { white-space: normal; }
/* --width is how many times wider than its font size the formula is. */
.fit { display: block; container-type: inline-size; }
.fit .katex { font-size: min(1.21em, calc(100cqw / var(--width))); white-space: normal; }
td .fit, th .fit { min-width: var(--cell-formula, 20em); }
/* A formula in a table claims an even share of the page, and .room asks for its full width if there is more. */
.cell-fit { display: block; }
.cell-fit .fit { min-width: 0; }
/* In a heading, a formula stays next to the text when it fits. --natural is its width in a single line. */
.heading-fit { display: inline-block; max-width: 100%; contain-intrinsic-inline-size: calc(1.21em * var(--natural)); }
.room { display: block; height: 0; overflow: hidden; }
.room i { display: inline-block; width: 1em; }
.contents { margin: 0 0 2em; }
.contents ul { margin: 0; padding: 0; list-style: none; }
.contents li { break-inside: avoid; }
.contents .level-0 { margin-top: .4em; font-weight: 600; }
.contents .level-1 { margin-left: 1.5em; } .contents .level-2 { margin-left: 3em; }
.contents a { display: flex; align-items: last baseline; color: inherit; }
.contents .text { min-width: 0; }
/* A formula that shrinks takes the width it is given, and none when it is not given any. */
.contents .text:has(.fit:not(.heading-fit)) { flex: 1; }
.contents .katex-display { margin: 0; }
.contents .leader { flex: 1; min-width: 1em; margin: 0 .4em; border-bottom: 1px dotted #59636e; }
.contents .text:has(.fit:not(.heading-fit)) + .leader { flex: none; }
/* As wide for any number, so that writing it does not move the text. */
.contents .page { flex: none; width: 2.3em; text-align: right; font-weight: 400; white-space: nowrap; }
@media screen { .contents .leader, .contents .page { visibility: hidden; } }
.diagram { display: block; width: auto; height: auto; max-height: 100vh; margin: 0 auto 1em; }
.hljs-comment, .hljs-quote { color: #59636e; }
.hljs-keyword, .hljs-type, .hljs-template-tag, .hljs-doctag { color: #cf222e; }
.hljs-string, .hljs-regexp { color: #0a3069; }
.hljs-title, .hljs-section { color: #6639ba; }
.hljs-number, .hljs-literal, .hljs-attr, .hljs-attribute, .hljs-variable, .hljs-meta, .hljs-selector-class, .hljs-selector-id { color: #0550ae; }
.hljs-built_in, .hljs-symbol { color: #953800; }
.hljs-name, .hljs-selector-tag, .hljs-addition { color: #116329; }
.hljs-deletion { color: #82071e; }
.hljs-emphasis { font-style: italic; } .hljs-strong { font-weight: 600; }
`;

/** What each style changes. These rules come last, so they win over the ones above. */
const STYLES: Record<RenderOptions["style"], string> = {
  standard: "",
  classic: `
body { font: ${TEXT_POINTS.classic}pt/1.55 Cambria, Georgia, "Times New Roman", "Segoe UI Emoji", serif; color: #1a1a1a; }
h1, h2 { padding-bottom: 0; border-bottom: 0; }
h1:not([align], [align] *) { text-align: center; }
h3 { font-style: italic; }
a[href] { color: #1f4e8c; }
.contents a { color: inherit; }
code, pre { background: none; }
code { padding: 0; }
pre { padding: .8em 1em; border: 1px solid #c8c8c8; border-radius: 0; }
blockquote { border-left: 0; padding: 0 1.25em; font-style: italic; }
:is(blockquote, h3) :is(em, i, code, kbd, pre, samp) { font-style: normal; }
table { border-top: 1.5px solid #1a1a1a; border-bottom: 1.5px solid #1a1a1a; }
th, td { border: 0; }
th { background: none; }
thead th, tr:not(:has(td)) > th { border-bottom: 1px solid #1a1a1a; }
@page { @bottom-center { font-family: Cambria, Georgia, serif; } }
`,
  compact: `
body { font-size: ${TEXT_POINTS.compact}pt; line-height: 1.4; }
h1, h2, h3, h4, h5, h6 { margin: 1em 0 .4em; }
h1 { font-size: 1.6em; } h2 { font-size: 1.3em; } h3 { font-size: 1.1em; }
h1, h2 { padding-bottom: .2em; }
p, ul, ol, blockquote, table, pre, details { margin-bottom: .6em; }
pre { padding: .6em .8em; line-height: 1.35; }
th, td { padding: .2em .6em; }
hr { margin: 1em 0; }
.katex-display { margin: .6em 0; }
.diagram { margin-bottom: .6em; }
.contents { margin-bottom: 1.2em; }
`,
};

/** For tables that would be wider than the page. See `fitTables`. */
const TIGHT_TABLES = `
.tight :is(th, td) { padding-left: .2em; padding-right: .2em; overflow-wrap: anywhere; }
.tight.keep-words :is(th, td) { overflow-wrap: break-word; }
/* About as wide as the longest of the short words. */
.tight.keep-words .long-words { min-width: 7em; overflow-wrap: anywhere; }
/* The text of an image that does not load. */
.tight img { overflow-wrap: anywhere; }
.tight :is(ul, ol) { padding-left: 1.2em; }
.tight :is(h1, h2, h3, h4, h5, h6) { font-size: 1em; }
.tight :is(code, kbd) { padding-left: 0; padding-right: 0; }
.tight pre { padding-left: .2em; padding-right: .2em; }
.tight blockquote { padding: 0 .3em; border-left-width: 1px; }
.tight input { width: 1em; height: 1em; margin: 0; font-size: inherit; }
`;

export const PAGE_NUMBERS_CSS = `
@page { @bottom-center { content: counter(page) " / " counter(pages); color: #59636e; font: 9pt "Segoe UI", system-ui, sans-serif; } }
`;

/** On narrower pages, lets two formulas still fit side by side in a table written as HTML. */
export function cellFormulaCss(room: number): string {
  return room < USUAL_ROOM ? `:root { --cell-formula: ${(room / 2 - 1.8).toFixed(2)}em; }\n` : "";
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function unescapeHtml(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

export function buildDocument(title: string, body: string, style: RenderOptions["style"], extraCss = ""): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${extraCss}${CSS}${STYLES[style]}${TIGHT_TABLES}</style></head><body>${body}</body></html>`;
}
