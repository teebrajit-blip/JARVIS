import { describe, expect, it } from "vitest";

import { renderLatex } from "./math";

describe("renderLatex", () => {
  it("renders display equations with KaTeX HTML", () => {
    const html = renderLatex("V = s^{3}");
    expect(html).toContain("katex-display");
    expect(html).toContain("katex");
    expect(html).not.toContain("<script");
  });

  it("keeps malicious commands inert with trust disabled", () => {
    const href = renderLatex("\\href{javascript:alert(1)}{x}");
    expect(href).not.toContain("<a");
    expect(href).not.toContain("javascript:");
    expect(href).not.toContain("alert(1)");

    const html = renderLatex("\\htmlClass{evil}{x}\\includegraphics{secret.png}");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("secret.png");
  });

  it("never throws on malformed LaTeX", () => {
    expect(() => renderLatex("\\frac{1}{")).not.toThrow();
    expect(() => renderLatex("\\def\\x{")).not.toThrow();
    expect(renderLatex("\\frac{1}{")).toContain("katex");
  });

  it("renders multi-line aligned equations from the registry", () => {
    const html = renderLatex(
      "\\begin{aligned}x &= (R + r\\cos v)\\cos u\\\\ y &= (R + r\\cos v)\\sin u\\end{aligned}",
    );
    expect(html).toContain("katex-display");
    expect(html).not.toContain("ParseError");
  });
});
