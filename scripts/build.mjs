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
  cp("src/renderer/index.html", "dist/index.html"),
  cp("src/renderer/styles.css", "dist/styles.css"),
]);

/** The licenses of the bundled packages require shipping their text. */
async function notice(folder) {
  const { name, version, license } = JSON.parse(await readFile(path.join(folder, "package.json"), "utf8"));
  const file = (await readdir(folder)).find((entry) => /^(licen[cs]e|copying)/i.test(entry));
  if (!file) throw new Error(`${name} has no license file; add its notice before shipping it.`);
  return `${name} ${version} (${license})\n\n${(await readFile(path.join(folder, file), "utf8")).trim()}\n`;
}

const inputs = results.flatMap((result) => Object.keys(result?.metafile?.inputs ?? {}));
const folders = new Set(inputs.map((input) => /^.*node_modules\/(@[^/]+\/)?[^/]+/.exec(input)?.[0]).filter(Boolean));
const notices = await Promise.all([...folders].sort().map(notice));
await writeFile("dist/THIRD_PARTY_NOTICES.txt", notices.join(`\n${"=".repeat(80)}\n\n`));
