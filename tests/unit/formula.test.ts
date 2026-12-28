import { describe, expect, it, vi } from "vitest";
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
      ["that change the color or size", `\\left( \\color{red} ${LONG} \\right) + \\left( \\scriptstyle ${LONG} \\right)`],
      ["inside braces", `\\frac{\\left( ${LONG} \\right)}{2}`],
      ["inside environments", `\\begin{aligned} \\left( ${LONG} \\right) \\end{aligned}`],
      ["without an end", `\\left( ${LONG}`],
    ])("leaves alone the delimiters %s", async (_, source) => {
      expect(await loosen(source)).toBe(source);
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

  it("measures the height of formulas", () => {
    expect(formulaHeight(renderFormula("x", false))).toBeCloseTo(0.43, 1);
    expect(formulaHeight(renderFormula("T = \\left[ \\sum_{i=0}^{n} i \\right]^2", true))).toBeGreaterThan(2.5);
  });

  it("never adds links, images or HTML", () => {
    const formula = String.raw`\href{javascript:x()}{a} \includegraphics{https://a.co/x.png} \htmlClass{x}{y}`;
    expect(renderFormula(formula, false)).not.toMatch(/<a|<img|class="[^"]*\bx\b/);
  });
});
