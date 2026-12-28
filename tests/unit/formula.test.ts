import { describe, expect, it } from "vitest";
import { renderFormula } from "../../src/drawing/formula";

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

  it("never adds links, images or HTML", () => {
    const formula = String.raw`\href{javascript:x()}{a} \includegraphics{https://a.co/x.png} \htmlClass{x}{y}`;
    expect(renderFormula(formula, false)).not.toMatch(/<a|<img|class="[^"]*\bx\b/);
  });
});
