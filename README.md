# Markdown-to-PDF

Desktop app that converts Markdown files to PDF. Built with Electron and TypeScript.

- Preview each document before converting it.
- Convert one file, or several at once into a folder. Existing PDFs in that folder are never overwritten.
- Tables, task lists, highlighted code, local images, and basic HTML.
- PDFs keep links, a heading outline, and selectable text.
- A4 or Letter, portrait or landscape.

Math formulas, Mermaid diagrams and footnotes are not supported yet.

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
- `src/renderer`: the interface.

## Security

Markdown files are treated as untrusted. HTML is sanitized, scripts never run, and images on other
network shares are not read. Images with an `https` address are downloaded when you open the document.

## License

[MIT](LICENSE)
