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

  it("renders footnotes with links both ways", () => {
    const { html } = render("Text[^a].\n\n[^a]: The **note**.");
    expect(html).toContain('href="#fn1"');
    expect(html).toContain('id="fn1"');
    expect(html).toContain('href="#fnref1"');
    expect(html).toContain('id="fnref1"');
    expect(html).toContain("<strong>note</strong>");
  });

  it.each(["Text^[A *quick* note].", "Text ^[A *quick* note].", "Text.^[A *quick* note]", "“Text”^[A *quick* note]?", "**Text^[A *quick* note]**"])(
    "renders the inline footnote in %j",
    (source) => {
      const { html } = render(source);
      expect(html).toContain('href="#fn1"');
      expect(html).toContain("A <em>quick</em> note");
      expect(html).not.toContain("^[");
    },
  );

  it.each([
    "regex ^[a-z]+$ matches [^0-9]",
    "use ^[A-Z a-z]* or ^[0-9 ]{2}",
    "starts ^[abc] and x^[n] and ^[aeiou]",
    "find '^[Idem]' or /^[Nota]/ or ^[Warn]ing",
    "both foo^[a-z] and ^[A-Za-z ab cd]",
    "grep '^[abc]' file and '^[Ee]rror' or '^[[:space:]]'",
    "matches ^[[:alpha:][:digit:]] only or ^[^abc def]",
  ])("leaves the regular expressions in %j alone", (source) => {
    expect(render(source).html).toBe(`<p>${source}</p>\n`);
  });

  it.each(["Text ^[Ibid.].", "Text ^[*Idem*]", "Text^[p. 5]", "Text^[Ibid.]?", "Text^[Nota]*", "Text ^[Ver p. 12]."])(
    "reads short inline footnotes: %s",
    (source) => {
      expect(render(source).html).toContain("footnote-ref");
    },
  );

  it.each([
    ["10$^2$ m and cm$^{-1}$", ["^2", "^{-1}"]],
    ["H$_2$O, SO$_4^{2-}$, Na$^+$ and 20$^\\circ$C", ["_2", "_4^{2-}", "^+", "^\\circ"]],
    ["about 3$\\times 10^5$ people", ["\\times 10^5"]],
  ])("reads formulas attached to text: %s", (source, expected) => {
    expect(formulas(source).map((formula) => formula[1])).toEqual(expected);
  });

  it("keeps links after a caret", () => {
    for (const source of ["See ^[Fuente](https://a.co/x) end", "^[Arriba](#arriba)", "Text^[A longer label](#ref3) y"]) {
      const { html } = render(source);
      expect(html).toContain("<a href=");
      expect(html).not.toContain("footnote");
    }
  });

  it("leaves character classes with punctuation as text", () => {
    for (const source of ["Use ^[aeiou.] here", "regex ^[abc.]* and ^[xyz.] end", "regex ^[ab , ;]? y"]) {
      expect(render(source).html).not.toContain("footnote");
    }
  });

  it("stays fast with a formula that never ends", () => {
    const start = performance.now();
    for (const text of ["1$\\", "x$_{", "x$_\\", "1$\\times "]) render(text + "a".repeat(40_000));
    expect(performance.now() - start).toBeLessThan(500);
  });

  it.each([
    "\\\\NAS\\backup2024$\\enero y \\\\NAS\\backup2025$\\enero",
    "Copy \\\\srv\\data1$\\in to **all** \\\\srv\\data2$\\out",
    "Cuesta 10$\\mes o 100$\\mes.",
    "10$\\mes con `echo 5$` fin",
    'printf "10$\\n20$\\n"',
    "regex ^1$\\r?\\n^2$ x",
    "a 5$\\text to many 6$ b",
  ])("never takes %s for a formula", (source) => {
    expect(formulas(source)).toEqual([]);
  });

  it.each(["Shares C$\\docs and D$\\docs", "from 5$/10$ to 100$-200$", "use $_GET and $_POST", "/^foo$ or ^bar$/"])(
    "still leaves %s as text",
    (source) => {
      expect(formulas(source)).toEqual([]);
    },
  );

  it.each(["Text^[See Smith, pp. 90-98].", "Text^[Active 1980-90 only].", '"Text"^[Stored in C:\\docs\\web folder].'])(
    "renders the footnote with ranges or paths in %j",
    (source) => expect(render(source).html).toContain('id="fn1"'),
  );

  it("finds formulas between a dollar sign and a backtick", () => {
    expect(formulas("Costs $5, $`a_1 + b$ c`$ and $`x`$.")).toEqual([
      ["formula", "a_1 + b$ c", false],
      ["formula", "x", false],
    ]);
  });

  it("can leave every dollar sign alone", () => {
    const source = "Pay $a$ or $$b$$ or $`x`$\n\n$$\nc\n$$\n\n```math\nd\n```";
    const { html, inserts } = renderMarkdown(source, () => undefined, () => undefined, { dollarFormulas: false });
    expect(inserts.items.map((item) => item.source.trim())).toEqual(["x", "d"]);
    expect(html).toContain("Pay $a$ or $$b$$ or ");
    expect(html).toContain("<p>$$\nc\n$$</p>");
  });

  it("resolves the address of links", () => {
    const { html } = renderMarkdown("[a](b%20c.md) [d](e.txt)", () => undefined, (href) =>
      href === "b%20c.md" ? "https://a.co/" : undefined,
    );
    expect(html).toBe('<p><a href="https://a.co/">a</a> <a>d</a></p>\n');
  });

  const formulas = (source: string) => {
    const { inserts } = render(source);
    return inserts.items.map(({ kind, source, display }) => [kind, source.trim(), display]);
  };

  it("finds inline, block and fenced formulas", () => {
    expect(formulas("Area $a^2$\n\n$$\n\\frac{1}{2}\n$$\n\n```math\n\\sqrt{x}\n```")).toEqual([
      ["formula", "a^2", false],
      ["formula", "\\frac{1}{2}", true],
      ["formula", "\\sqrt{x}", true],
    ]);
  });

  it("finds display formulas inside a line", () => {
    for (const source of ["The result $$x^2$$ is", "- item $$x^2$$", "$$x^2$$.", "$$ x^2 $$ (1)", "$$ x^2 $$ inline?"]) {
      expect(formulas(source)).toEqual([["formula", "x^2", true]]);
    }
  });

  it.each([
    "It costs $5 and then $10.",
    "from $5 to 10 US$.",
    "Costs $20 or 25$, whichever $x is.",
    "Path ${HOME}/bin:${PATH} here.",
    "Deploys to ${ENV}-${REGION} daily.",
    "The PID $$ and $$ again.",
    "Price: $$ (cheap), $$$ (pricey)",
    "Rated $$$ (expensive) or $$ (moderate)",
    "I paid $$5, then $$3.",
    "Jobs pay $$, but not $$.",
    "In make use $$@ and $$?.",
    "Run $(pwd)/$(date) now",
    "Set $HOME/bin:$PATH first",
    "Use ${VAR}_${X} here",
  ])("does not mistake %j for formulas", (source) => {
    const { html, inserts } = render(source);
    expect(inserts.items).toEqual([]);
    expect(html).toBe(`<p>${source}</p>\n`);
  });

  it("finds short formulas made only of letters", () => {
    expect(formulas("text $$xy$$ here $$ab$$ inline? $ab$, $(x+1)^2$ and ${x}^2$")).toEqual([
      ["formula", "xy", true],
      ["formula", "ab", true],
      ["formula", "ab", false],
      ["formula", "(x+1)^2", false],
      ["formula", "{x}^2", false],
    ]);
  });

  it("tells how many columns share the page with a formula", () => {
    const { inserts } = render("$a$\n\n| $b$ | x | y |\n|---|---|---|\n| 1 | $c$ | 2 |\n\n$d$");
    expect(inserts.items.map(({ columns }) => columns)).toEqual([undefined, 3, 3, undefined]);
  });

  it("tells which formulas are in a heading", () => {
    const { inserts } = render("# T $a$\n\n$b$\n\n<h2>\n\n$c$\n\n</h2>");
    expect(inserts.items.map(({ heading }) => heading)).toEqual([true, undefined, true]);
  });

  it("uses the source of a formula in titles, anchors and alternative text", () => {
    const { html, title } = render("# Energy $E=mc$\n\n![Plot of $x^2$ here](a.png)");
    expect(title).toBe("Energy E=mc");
    expect(html).toContain('id="energy-emc"');
    expect(html).toContain('alt="Plot of $x^2$ here"');
  });

  it("hands Mermaid blocks over and leaves the document untouched by their content", () => {
    const { html, inserts } = render("a\n\n```mermaid\ngraph TD; A-->B\n```\n\n```js\nmermaid\n```");
    expect(inserts.items).toEqual([{ kind: "diagram", source: "graph TD; A-->B\n", display: true }]);
    expect(html).not.toContain("graph TD");
    expect(inserts.fill(html, ["<i>drawing</i>"])).toContain("<i>drawing</i>");
  });
});
