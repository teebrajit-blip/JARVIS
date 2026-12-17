// One Euro filter: jitter removal at low speed with low lag at high speed.
// Pure math, no DOM, deterministic for replay tests.

export interface OneEuroOptions {
  /** Minimum cutoff frequency in Hz. Lower = smoother at rest. */
  minCutoff?: number;
  /** Speed coefficient. Higher = responds faster to quick movement. */
  beta?: number;
  /** Cutoff for the derivative estimate. */
  dCutoff?: number;
}

const DEFAULTS: Required<OneEuroOptions> = {
  minCutoff: 1.5,
  beta: 1.0,
  dCutoff: 1.0,
};

function alpha(cutoff: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}

export class OneEuroFilter {
  private readonly minCutoff: number;
  private readonly beta: number;
  private readonly dCutoff: number;
  private previousRaw: number | undefined;
  private previousFiltered: number | undefined;
  private previousDerivative = 0;
  private previousTime: number | undefined;

  constructor(options: OneEuroOptions = {}) {
    this.minCutoff = options.minCutoff ?? DEFAULTS.minCutoff;
    this.beta = options.beta ?? DEFAULTS.beta;
    this.dCutoff = options.dCutoff ?? DEFAULTS.dCutoff;
  }

  reset(): void {
    this.previousRaw = undefined;
    this.previousFiltered = undefined;
    this.previousDerivative = 0;
    this.previousTime = undefined;
  }

  /** Filter one scalar sample. Timestamps are milliseconds. */
  filter(value: number, timestampMs: number): number {
    if (!Number.isFinite(value)) {
      return this.previousFiltered ?? 0;
    }
    if (
      this.previousRaw === undefined ||
      this.previousFiltered === undefined ||
      this.previousTime === undefined
    ) {
      this.previousRaw = value;
      this.previousFiltered = value;
      this.previousTime = timestampMs;
      return value;
    }

    const dt = Math.max(1e-3, (timestampMs - this.previousTime) / 1000);
    const derivative = (value - this.previousRaw) / dt;
    const derivativeHat =
      alpha(this.dCutoff, dt) * derivative +
      (1 - alpha(this.dCutoff, dt)) * this.previousDerivative;
    const cutoff = this.minCutoff + this.beta * Math.abs(derivativeHat);
    const filtered = alpha(cutoff, dt) * value + (1 - alpha(cutoff, dt)) * this.previousFiltered;

    this.previousRaw = value;
    this.previousFiltered = filtered;
    this.previousDerivative = derivativeHat;
    this.previousTime = timestampMs;
    return filtered;
  }
}
