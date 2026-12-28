import { describe, expect, it, vi } from "vitest";
import { breakFractions } from "../../src/drawing/fractions";
import { formulaHeight, loosenDelimiters, renderFormula } from "../../src/drawing/formula";

describe("renderFormula", () => {
  it("renders inline and display formulas", () => {
    expect(renderFormula("x^2", false)).toMatch(/^<span class="katex">/);
    expect(renderFormula("x^2", true)).toMatch(/^<span class="katex-display">/);
  });

  it("explains what is wrong with a formula", () => {
    expect(() => renderFormula("\\frac{a", false)).toThrow(/^Unexpected end of input/);
  });

  it("limits sizes, so that a formula cannot fill thousands of pages", () => {
    const height = /height:([\d.]+)em/.exec(renderFormula("\\rule{1em}{3000000em}", true))![1];
    expect(Number(height)).toBeLessThan(200);
  });

  describe("loosenDelimiters", () => {
    /** Pretends that every character is one em wide, and that fractions are tall. */
    const loosen = (source: string) =>
      loosenDelimiters(source, 20, async (pair) => ({
        width: pair.length,
        height: /matrix/.test(pair) ? 7 : /frac/.test(pair) ? 2.2 : 1,
      }));
    const LONG = "a + b + c + d + e + f";

    it("replaces the delimiters that keep a long formula on one line", async () => {
      expect(await loosen(`x = \\left\\{ ${LONG} \\middle| c \\right. \\leftarrow y`)).toBe(
        `x = \\bigl\\{ ${LONG} \\big| c \\bigr. \\leftarrow y`,
      );
      expect(await loosen(`\\left(\\frac{1}{2} ${LONG}\\right)`)).toBe(`\\biggl(\\frac{1}{2} ${LONG}\\biggr)`);
      expect(() => renderFormula(`\\bigl\\{ ${LONG} \\big| c \\bigr.`, true)).not.toThrow();
    });

    it("sizes each pair by its own content, and keeps those that fit", async () => {
      const source = `f\\left(x\\right) = \\left[ ${LONG} + \\left(y\\right) \\right]`;
      expect(await loosen(source)).toBe(`f\\left(x\\right) = \\bigl[ ${LONG} + \\left(y\\right) \\bigr]`);
    });

    it.each([
      ["taller than any fixed size", `\\left[ \\begin{matrix} ${LONG} \\end{matrix} \\right]`],
      ["with an infix fraction", `\\left( ${LONG} \\over 2 \\right)`],
      ["with an infix binomial", `\\left( n \\choose ${LONG} \\right)`],
      ["that change the font or define commands", `\\left( \\bf ${LONG} \\right) + \\left( \\def\\x{y} ${LONG} \\right)`],
      ["that change both color and size", `\\left( \\color{red} \\scriptstyle ${LONG} \\right)`],
      ["inside braces", `\\frac{\\left( ${LONG} \\right)}{2}`],
      ["inside environments", `\\begin{aligned} \\left( ${LONG} \\right) \\end{aligned}`],
      ["without an end", `\\left( ${LONG}`],
    ])("leaves alone the delimiters %s", async (_, source) => {
      expect(await loosen(source)).toBe(source);
    });

    it("keeps colors and sizes inside of the delimiters", async () => {
      const color = await loosen(`\\left( \\color{red} ${LONG} \\right) + y`);
      expect(color).toBe(`\\begingroup\\bigl( \\color{red} ${LONG} \\bigr)\\endgroup  + y`);
      const size = await loosen(`\\left( \\scriptstyle ${LONG} \\right) + y`);
      expect(size).toBe(`\\bigl(\\begingroup  \\scriptstyle ${LONG} \\endgroup\\bigr) + y`);
      const red = (html: string) => html.split("color:red").length;
      expect(red(renderFormula(`${color} + z`, true))).toBe(red(renderFormula(color, true)));
    });

    it("can loosen around a pair that has to stay", async () => {
      const source = `\\left[ ${LONG} + \\left( ${LONG} \\over 2 \\right) \\right]`;
      expect(await loosen(source)).toBe(`\\bigl[ ${LONG} + \\left( ${LONG} \\over 2 \\right) \\bigr]`);
    });

    it("gives up on formulas with too many pairs", async () => {
      const measure = vi.fn(async () => ({ width: 1, height: 1 }));
      await loosenDelimiters("\\left(x\\right)".repeat(5000), 20, measure);
      expect(measure.mock.calls.length).toBeLessThan(100);
    });
  });

  describe("breakFractions", () => {
    /** Pretends that every letter is one em wide. */
    const split = (source: string, display = true) =>
      breakFractions(source, display, 4, async (part) => part.replace(/\\[a-zA-Z]+/g, "").replace(/[^a-z]/g, "").length);

    it("splits wide numerators and denominators after an operator", async () => {
      expect(await split("x = \\frac{a+b+c+d-e+f}{2} + y")).toBe(
        "x = \\frac{\\begin{matrix}\\textstyle a+b+c+d-{}\\\\\\textstyle e+f\\end{matrix}}{2} + y",
      );
      expect(await split("\\dfrac 1{abc = -def}")).toBe("\\dfrac 1{abc = -def}");
      expect(await split("\\dfrac{1}{abc = -def}")).toBe(
        "\\dfrac{1}{\\begin{matrix}\\textstyle abc ={}\\\\\\textstyle  -def\\end{matrix}}",
      );
      expect(await split("\\frac{a+b+c+d+e}{2}", false)).toContain("\\scriptstyle a+b");
      expect(await split("\\left(\\frac{a+b+c+d+e}{2}\\right)")).toContain("matrix");
    });

    it("takes a fraction written with \\over for what it is", async () => {
      expect(await split("a+b+c+d+e \\over 2")).toBe(await split("\\frac{a+b+c+d+e }{ 2}"));
      expect(await split("x + {a+b+c+d+e \\over 2}")).toBe(`x + {${await split("\\frac{a+b+c+d+e }{ 2}")}}`);
      const pair = await split("\\left(a+b+c+d+e \\over 2\\right)");
      expect(pair).toBe(`\\left(${await split("\\frac{a+b+c+d+e }{ 2}")}\\right)`);
    });

    it.each([
      "\\frac{a+b}{c}",
      "\\frac{abcdefgh}{2}",
      "\\frac{\\color{red} a+b+c+d+e}{2}",
      "\\frac{x^{a+b+c+d+e}}{2}",
      "\\frac{\\left(a+b+c+d+e\\right)}{2}",
      "\\frac{\\sqrt[a+b+c+d]{e}}{2}",
      "\\frac{a % b+c+d+e+f\n}{2}",
      "x^{\\frac{a+b+c+d+e}{2}}",
      "\\scriptstyle \\frac{a+b+c+d+e}{2}",
      "a & b+c+d \\over e",
      "a \\over b+c+d \\over e",
      "\\frac{a+b+c+d+e",
    ])("leaves %s alone", async (source) => {
      expect(await split(source)).toBe(source);
    });

    it.each([
      "{\\let\\x\\y a \\over a+b+c+d+e}",
      "{\\Large a \\over a+b+c+d+e}",
      "x^\\frac{a+b+c+d+e}{2}",
      "{\\frac{a+b+c+d+e}{2} \\atop y}",
    ])("leaves %s alone, because it would look different", async (source) => {
      expect(await split(source)).toBe(source);
    });

    it.each([
      ["abc <= def", "abc <="],
      ["abc -> def", "abc ->"],
      ["abc \\Rightarrow -def+g", "abc \\Rightarrow"],
      ["abc =\\; -def+g", "abc ="],
      ["abc+\\sum_{i=1}^{n} -def+g", "abc+"],
    ])("keeps the operators of %s together", async (part, first) => {
      const result = await split(`\\frac{${part}}{2}`);
      expect(result).toContain(`\\textstyle ${first}{}`);
      expect(result).not.toContain("-{}");
    });

    it("never splits a sign from its number, nor a script from its base", async () => {
      const result = await split("\\frac{(-abc)+x^+de+x_-fg+\\kern-1em h}{2}");
      expect(result).not.toMatch(/\(-\{\}|\^\+\{\}|_-\{\}|kern-\{\}/);
      expect(() => renderFormula(result, true)).not.toThrow();
    });
  });

  it("measures the height of formulas", () => {
    expect(formulaHeight(renderFormula("x", false))).toBeCloseTo(0.43, 1);
    expect(formulaHeight(renderFormula("T = \\left[ \\sum_{i=0}^{n} i \\right]^2", true))).toBeGreaterThan(2.5);
  });

  it("never adds links, images or HTML", () => {
    const formula = String.raw`\href{javascript:x()}{a} \includegraphics{https://a.co/x.png} \htmlClass{x}{y}`;
    expect(renderFormula(formula, false)).not.toMatch(/<a|<img|class="[^"]*\bx\b/);
  });
});
