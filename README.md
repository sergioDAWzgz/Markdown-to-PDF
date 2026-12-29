# Markdown-to-PDF

Desktop app that converts Markdown files to PDF. Built with Electron and TypeScript.

- Preview the pages of each document, with their margins and page breaks, before converting it.
- Convert one file, or several at once into a folder. Existing PDFs in that folder are never overwritten.
- Tables, task lists, footnotes (`[^1]` or `^[inline]`), highlighted code, images, and basic HTML.
- Math formulas (`$x^2$`, `$$…$$` or a `math` code block) and Mermaid diagrams (a `mermaid` code block).
- Links to other files work from the PDF as long as the files keep their place. Between Markdown files that are
  converted together, they lead to the same section of the other PDF.
- PDFs keep links, a heading outline, and selectable text.
- A4 or Letter, portrait or landscape, with narrow, normal or wide margins.
- Three styles: Standard, Classic (serif text and ruled tables) and Compact (small text, to save paper).
- Optional page numbers, and a table of contents with the page of each section.

If your text has dollar signs that are taken for formulas, turn off **Read $…$ as formulas**. Formulas between
`` $` `` and `` `$ ``, and `math` code blocks, still work.

The table of contents goes before the first section and lists three levels of headings. When the document starts with
its only main heading, that is the title, and it is not listed. A document with fewer than two sections gets no table.

A formula or diagram with an error is shown as text, with a warning. Formulas wider than the page continue on the
next line or shrink, with a warning when they become hard to read. The installer is not digitally signed,
so Windows may show a warning when you run it.

## Run it

You need Node.js 22.12 or later.

```sh
npm install
npm start
```

## Develop

| Command | What it does |
| --- | --- |
| `npm test` | Unit tests of the conversion core |
| `npm run test:e2e` | Tests that drive the real app and read its PDFs |
| `npm run typecheck` | Type checking |
| `npm run package` | Builds the Windows installer into `release/` |

- `src/core`: Markdown to HTML, without Electron.
- `src/main`: windows, dialogs, and PDF printing.
- `src/drawing`: the hidden page that draws formulas and diagrams.
- `src/renderer`: the interface.
- `src/preview`: the isolated page that shows the PDF in the preview.

## Security

Markdown files are treated as untrusted. HTML is sanitized, scripts never run, and images on other
network shares are not read. Formulas and diagrams are drawn in an isolated page without network access. Images on
the web are downloaded when you open the document, unless you turn off **Load online images**. They come over `https`,
except those written as `http` whose server does not have it: these are never asked of servers on your own network.

## License

[MIT](LICENSE)
