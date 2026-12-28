import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../../src/core/markdown";

const keepImage = (src: string) => src;
const render = (source: string) => renderMarkdown(source, keepImage);

describe("renderMarkdown", () => {
  it("renders tables with column alignment", () => {
    const { html } = render("| a | b |\n|---|--:|\n| 1 | 2 |");
    expect(html).toContain("<table>");
    expect(html).toMatch(/<td style="text-align:right"[^>]*>2<\/td>/);
  });

  it("renders task lists, strikethrough and bare links", () => {
    const { html } = render("- [x] done\n- [ ] ~~todo~~ https://example.com");
    expect(html.match(/type="checkbox"/g)).toHaveLength(2);
    expect(html.match(/checked/g)).toHaveLength(1);
    expect(html).toContain("<s>todo</s>");
    expect(html).toContain('href="https://example.com"');
  });

  it("highlights known languages and escapes unknown ones", () => {
    expect(render("```js\nconst a = 1;\n```").html).toContain("hljs-keyword");
    expect(render("```nope\n<b>\n```").html).toContain("&lt;b&gt;");
  });

  it("gives headings GitHub-style unique ids so in-page links work", () => {
    const { html } = render("# Año *nuevo*!\n\n## Setup\n\n## Setup\n\n[go](#setup-1)");
    expect(html).toContain('<h1 id="año-nuevo">');
    expect(html).toContain('<h2 id="setup">');
    expect(html).toContain('<h2 id="setup-1">');
    expect(html).toContain('href="#setup-1"');
  });

  it("never repeats an id when a literal heading matches a numbered one", () => {
    const ids = [...render("# a\n\n# a-1\n\n# a").html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(3);
  });

  it("uses the first heading as title", () => {
    expect(render("text\n\n## A `b` & c\n\n# Later").title).toBe("A b & c");
    expect(render("text").title).toBeUndefined();
  });

  it("removes active and disruptive HTML but keeps safe tags", () => {
    const { html } = render(
      '<script>x()</script><iframe src="https://a"></iframe><style>*{}</style>' +
        '<meta http-equiv="refresh" content="0"><a href="javascript:x()">j</a>' +
        '<b onclick="x()">ok</b><br><kbd>Ctrl</kbd>',
    );
    expect(html).not.toMatch(/script|iframe|style|meta|onclick/);
    expect(html).toContain("<b>ok</b>");
    expect(html).toContain("<br");
    expect(html).toContain("<kbd>Ctrl</kbd>");
  });

  it("expands collapsed sections, which nobody could open on paper", () => {
    expect(render("<details><summary>More</summary>Hidden</details>").html).toMatch(/<details open(="")?>/);
  });

  it("does not turn file names into links", () => {
    expect(render("See README.md").html).not.toContain("<a");
  });

  it("drops links that cannot work from a PDF and keeps their text", () => {
    const { html } = render("[other](other.md) [mail](mailto:a@b.co) [site](https://a.co)");
    expect(html).toContain("<a>other</a>");
    expect(html).toContain('href="mailto:a@b.co"');
    expect(html).toContain('href="https://a.co"');
  });

  it("passes every image through the resolver and shows alt text when it is missing", () => {
    const seen: string[] = [];
    const { html } = renderMarkdown('![one](a%20b.png)\n\n<img src="c.png" alt="two" width="40">', (src) => {
      seen.push(src);
      return src === "c.png" ? undefined : "data:image/png;base64,AA==";
    });
    expect(seen).toEqual(["a%20b.png", "c.png"]);
    expect(html).toContain('src="data:image/png;base64,AA=="');
    expect(html).not.toContain("c.png");
    expect(html).toContain('alt="two"');
  });

  it("titles and links raw HTML headings too, keeping their own ids", () => {
    const { html, title } = render('<h1 align="center"><b>My</b> Project</h1>\n\n<h2 id="own">X</h2>\n\n## Own');
    expect(title).toBe("My Project");
    expect(html).toContain('<h1 align="center" id="my-project">');
    expect(html).toContain('<h2 id="own">X</h2>');
    expect(html).toContain('<h2 id="own-1">');
  });

  it("accepts file and data images in Markdown syntax", () => {
    const seen: string[] = [];
    renderMarkdown("![a](file:///C:/a.png) ![b](data:image/svg+xml;base64,AA==)", (src) => void seen.push(src));
    expect(seen).toEqual(["file:///C:/a.png", "data:image/svg+xml;base64,AA=="]);
    expect(render("[a](file:///C:/a.txt)").html).toContain("<a>a</a>");
  });

  it("only lets table cells split words when their column has no room for them", () => {
    const { html } = render(`| Name | URL |\n|---|---|\n| short | ${"x".repeat(170)} |`);
    expect(html).toContain('<td class="whole-words">short</td>');
    expect(html).toContain(`<td>${"x".repeat(170)}</td>`);
  });

  it("stays fast with thousands of equal headings or huge code lines", () => {
    const start = performance.now();
    render("# a\n".repeat(20_000));
    render(`\`\`\`ini\n${"a1B2c3D4".repeat(10_000)}\n\`\`\``);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
