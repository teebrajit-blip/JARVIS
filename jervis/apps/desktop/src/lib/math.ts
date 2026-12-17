import katex from "katex";

/**
 * Render trusted-widget-free LaTeX with KaTeX. KaTeX runs with trust disabled
 * so LaTeX from an AI response cannot emit links or raw HTML; malformed
 * formulas render as an inline error instead of throwing.
 */
export function renderLatex(latex: string): string {
  try {
    return katex.renderToString(latex, {
      displayMode: true,
      throwOnError: false,
      strict: "ignore",
      trust: false,
      output: "html",
    });
  } catch {
    return "";
  }
}
