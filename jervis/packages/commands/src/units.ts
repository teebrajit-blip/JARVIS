import type { ParamValue } from "@jervis/schemas";

export type LengthUnit = ParamValue["unit"];

const MILLIMETRES_PER: Record<LengthUnit, number> = {
  mm: 1,
  cm: 10,
  m: 1000,
  in: 25.4,
};

/** Convert a length to the millimetres the scene stores. */
export function toMillimetres(value: number, unit: LengthUnit): number {
  return Math.round(value * MILLIMETRES_PER[unit] * 1000) / 1000;
}

/**
 * Parse "5 cm" / "5cm" / "0.5 m" / "2 in". A bare number defaults to
 * centimetres because spoken sizes are human-scale. Values must be positive.
 */
export function parseLength(text: string, defaultUnit: LengthUnit = "cm"): ParamValue | null {
  const match = /(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return { value, unit: (match[2] as LengthUnit | undefined) ?? defaultUnit };
}

/** Human-readable length for the UI, switching to the largest sensible unit. */
export function formatLength(millimetres: number): string {
  if (millimetres >= 1000) return `${trim(millimetres / 1000)} m`;
  if (millimetres >= 10) return `${trim(millimetres / 10)} cm`;
  return `${trim(millimetres)} mm`;
}

function trim(value: number): string {
  return String(Math.round(value * 100) / 100);
}
