import { cp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

await rm("dist", { recursive: true, force: true });

const shared = { bundle: true, minify: true, metafile: true, logLevel: "warning" };
const node = { ...shared, platform: "node", format: "cjs", target: "node24", external: ["electron"] };

const results = await Promise.all([
  build({ ...node, entryPoints: ["src/main/main.ts"], outfile: "dist/main.cjs" }),
  build({ ...node, entryPoints: ["src/main/preload.ts"], outfile: "dist/preload.cjs" }),
  build({ ...shared, platform: "browser", target: "chrome140", entryPoints: ["src/renderer/renderer.ts"], outfile: "dist/renderer.js" }),
  build({ ...shared, platform: "browser", target: "chrome140", entryPoints: ["src/drawing/page.ts"], outfile: "dist/drawing.js" }),
  build({
    ...shared,
    platform: "browser",
    target: "chrome140",
    format: "esm",
    entryPoints: ["src/preview/preview.ts", "src/preview/preview.css"],
    outdir: "dist/preview",
    loader: { ".svg": "dataurl", ".gif": "dataurl" },
  }),
  cp("src/preview/index.html", "dist/preview/index.html"),
  cp("node_modules/pdfjs-dist/build/pdf.worker.min.mjs", "dist/preview/worker.js"),
  cp("src/drawing/index.html", "dist/drawing.html"),
  cp("src/renderer/index.html", "dist/index.html"),
  cp("src/renderer/styles.css", "dist/styles.css"),
  writeMathCss(),
]);

/** Embeds the formula fonts, because documents cannot load files. Chromium only needs the WOFF2 ones. */
async function writeMathCss() {
  const folder = "node_modules/katex/dist";
  let css = await readFile(path.join(folder, "katex.min.css"), "utf8");
  css = css.replace(/,url\([^)]*\.(?:woff|ttf)\) format\("[^"]*"\)/g, "");
  for (const [address, file] of css.matchAll(/url\((fonts\/[^)]+\.woff2)\)/g)) {
    const font = await readFile(path.join(folder, file), "base64");
    css = css.replace(address, `url(data:font/woff2;base64,${font})`);
  }
  if (/url\((?!data:)/.test(css)) throw new Error("A formula font was not embedded.");
  await writeFile("dist/katex.css", css);
}

/** Code from others inside the worker of pdf.js, whose licenses are not at the root of the package. */
const PDFJS_LICENSES = [
  "node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_QCMS",
  "node_modules/pdfjs-dist/wasm/LICENSE_PDFJS_OPENJPEG",
  "scripts/LICENSE_BROTLI",
];

/** The licenses of the bundled packages require shipping their text. */
async function notice(folder) {
  const { name, version, license } = JSON.parse(await readFile(path.join(folder, "package.json"), "utf8"));
  const files = (await readdir(folder)).filter((entry) => /^(licen[cs]e|copying|notice|third[-_]?party)/i.test(entry));
  if (!files.some((entry) => /^(licen[cs]e|copying)/i.test(entry))) throw new Error(`${name} has no license file; add its notice before shipping it.`);
  const paths = files.sort().map((file) => path.join(folder, file));
  if (name === "pdfjs-dist") paths.push(...PDFJS_LICENSES);
  const texts = await Promise.all(paths.map((file) => readFile(file, "utf8")));
  return `${name} ${version} (${license})\n\n${texts.map((text) => text.trim()).join("\n\n")}\n`;
}

const inputs = results.flatMap((result) => Object.keys(result?.metafile?.inputs ?? {}));
const folders = new Set(inputs.map((input) => /^.*node_modules\/(@[^/]+\/)?[^/]+/.exec(input)?.[0]).filter(Boolean));
const notices = await Promise.all([...folders].sort().map(notice));
await writeFile("dist/THIRD_PARTY_NOTICES.txt", notices.join(`\n${"=".repeat(80)}\n\n`));
