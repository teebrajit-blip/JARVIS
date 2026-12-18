import { renderLatex } from "../lib/math";
import { useSceneStore } from "../state/useSceneStore";

/** Renders the last EXPLAIN_OBJECT / SHOW_EQUATIONS result with KaTeX. */
export function MathExplanation() {
  const explanation = useSceneStore((state) => state.explanation);
  const clearExplanation = useSceneStore((state) => state.clearExplanation);
  if (!explanation) return null;

  const heading =
    explanation.kind === "equations"
      ? `${explanation.target} equations`
      : explanation.kind === "measure"
        ? `${explanation.target} measurements`
        : explanation.target;
  const category =
    explanation.kind === "equations"
      ? "Equations"
      : explanation.kind === "measure"
        ? "Measurements"
        : "Explanation";

  return (
    <section
      aria-label="Math explanation"
      data-testid="jv-math-explanation"
      className="rounded-2xl border border-accent/30 bg-panel/90 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[10px] uppercase tracking-[0.18em] text-accent">
            {category}
          </p>
          <h2 className="mt-0.5 text-sm font-semibold tracking-tight text-ink">
            {heading}
          </h2>
        </div>
        <button
          type="button"
          onClick={clearExplanation}
          aria-label="Dismiss explanation"
          className="rounded-full border border-line px-2 py-0.5 text-[10px] text-muted transition hover:border-line-2 hover:text-ink"
        >
          Dismiss
        </button>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted">{explanation.text}</p>
      {explanation.equations.length > 0 ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          {explanation.equations.map((equation, index) => (
            <div
              key={`${equation.latex}-${index}`}
              className="rounded-xl border border-line bg-void/50 px-3 py-2"
            >
              {equation.label ? (
                <div className="mb-1 text-[10px] uppercase tracking-wider text-dim">
                  {equation.label}
                </div>
              ) : null}
              <div
                className="overflow-x-auto text-[13px] text-ink"
                // KaTeX runs with trust disabled and output escaped HTML.
                dangerouslySetInnerHTML={{ __html: renderLatex(equation.latex) }}
              />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
