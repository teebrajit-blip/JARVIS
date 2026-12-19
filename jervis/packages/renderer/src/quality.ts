// Adaptive render quality policy. The imperative view samples frame times and
// applies the returned settings. This module is pure so degradation thresholds
// and manual overrides can be tested without WebGL.

export type QualityTier = "auto" | "high" | "medium" | "low";
export type EffectiveTier = Exclude<QualityTier, "auto">;

export interface QualitySettings {
  /** Pixel ratio applied to the WebGL renderer. */
  pixelRatio: number;
  /** Whether edge, diagonal and vertex overlays are visible. */
  overlays: boolean;
  /** Manual low tier can disable MSAA at renderer creation; see ADR 0010. */
  antialias: boolean;
  label: EffectiveTier;
}

export interface QualityState extends QualitySettings {
  manual: QualityTier;
  /** Auto ladder step, 0 = highest; always 0 for manual tiers. */
  autoStep: number;
}

export interface AdaptiveQualityOptions {
  devicePixelRatio?: number;
  manual?: QualityTier;
  /** Number of frames averaged before deciding to degrade. */
  windowFrames?: number;
  /** Degrade when the window average exceeds this many milliseconds. */
  degradeAverageMs?: number;
  /** Ignore gaps larger than this (backgrounded tab or sleep). */
  maxFrameMs?: number;
  onChange?: (state: QualityState) => void;
}

export const QUALITY_STORAGE_KEY = "jervis.quality";
export const DEFAULT_QUALITY_TIER: QualityTier = "auto";
export const DEFAULT_QUALITY_WINDOW_FRAMES = 45;
export const DEFAULT_DEGRADE_AVERAGE_MS = 26;
export const DEFAULT_MAX_FRAME_MS = 200;

/** Minimal local-storage face so persistence is testable without a DOM. */
export interface QualityStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Read the persisted manual tier; unavailable or corrupt storage means auto. */
export function loadStoredQuality(storage: QualityStorage | null | undefined): QualityTier {
  if (!storage) return DEFAULT_QUALITY_TIER;
  try {
    return normalizeQualityTier(storage.getItem(QUALITY_STORAGE_KEY));
  } catch {
    return DEFAULT_QUALITY_TIER;
  }
}

/** Persist the manual tier. Storage failures never break the viewport. */
export function saveStoredQuality(
  storage: QualityStorage | null | undefined,
  tier: QualityTier,
): void {
  if (!storage) return;
  try {
    storage.setItem(QUALITY_STORAGE_KEY, normalizeQualityTier(tier));
  } catch {
    // Ignore private-mode/quota failures: quality still applies for this run.
  }
}

interface AutoStep {
  scale: number;
  overlays: boolean;
}

// Ordered by cost: first render resolution, then the heaviest overlays.
const AUTO_LADDER: readonly AutoStep[] = [
  { scale: 1, overlays: true },
  { scale: 0.75, overlays: true },
  { scale: 0.55, overlays: true },
  { scale: 0.55, overlays: false },
];

export function normalizeQualityTier(value: unknown): QualityTier {
  return value === "high" || value === "medium" || value === "low" || value === "auto"
    ? value
    : DEFAULT_QUALITY_TIER;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function basePixelRatio(devicePixelRatio: number): number {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  return clamp(ratio, 1, 2);
}

/** Resolve the effective renderer settings for a tier and auto step. */
export function resolveQuality(
  manual: QualityTier,
  devicePixelRatio: number,
  autoStep = 0,
): QualityState {
  const normalized = normalizeQualityTier(manual);
  const base = basePixelRatio(devicePixelRatio);
  if (normalized === "auto") {
    const step = clamp(Math.round(autoStep), 0, AUTO_LADDER.length - 1);
    const entry = AUTO_LADDER[step]!;
    const label: EffectiveTier = step === 0 ? "high" : step === AUTO_LADDER.length - 1 ? "low" : "medium";
    return {
      manual: normalized,
      autoStep: step,
      label,
      pixelRatio: Math.round(clamp(base * entry.scale, 0.5, 2) * 100) / 100,
      overlays: entry.overlays,
      antialias: true,
    };
  }
  if (normalized === "low") {
    return {
      manual: normalized,
      autoStep: 0,
      label: "low",
      pixelRatio: Math.round(clamp(base * 0.75, 0.5, 2) * 100) / 100,
      overlays: false,
      antialias: false,
    };
  }
  if (normalized === "medium") {
    return {
      manual: normalized,
      autoStep: 0,
      label: "medium",
      pixelRatio: Math.round(clamp(base, 0.5, 1.25) * 100) / 100,
      overlays: true,
      antialias: true,
    };
  }
  return {
    manual: "high",
    autoStep: 0,
    label: "high",
    pixelRatio: base,
    overlays: true,
    antialias: true,
  };
}

function sameSettings(a: QualityState, b: QualityState): boolean {
  return (
    a.label === b.label &&
    a.pixelRatio === b.pixelRatio &&
    a.overlays === b.overlays &&
    a.antialias === b.antialias &&
    a.manual === b.manual &&
    a.autoStep === b.autoStep
  );
}

/**
 * Samples frame times and steps down the auto ladder when frames stay over
 * budget. A manual tier disables sampling and returns fixed settings.
 */
export class AdaptiveQuality {
  private readonly options: Required<Omit<AdaptiveQualityOptions, "onChange">> & {
    onChange?: (state: QualityState) => void;
  };
  private manual: QualityTier;
  private autoStep = 0;
  private samples: number[] = [];
  private sum = 0;
  private lastNotified: QualityState;

  constructor(options: AdaptiveQualityOptions = {}) {
    this.options = {
      devicePixelRatio: options.devicePixelRatio ?? 1,
      manual: normalizeQualityTier(options.manual),
      windowFrames: Math.max(1, options.windowFrames ?? DEFAULT_QUALITY_WINDOW_FRAMES),
      degradeAverageMs: options.degradeAverageMs ?? DEFAULT_DEGRADE_AVERAGE_MS,
      maxFrameMs: options.maxFrameMs ?? DEFAULT_MAX_FRAME_MS,
      onChange: options.onChange,
    };
    this.manual = this.options.manual;
    this.lastNotified = this.current();
  }

  get state(): QualityState {
    return this.current();
  }

  get manualTier(): QualityTier {
    return this.manual;
  }

  /** Feed one frame delta in milliseconds; returns the current state. */
  sample(frameMs: number): QualityState {
    if (
      this.manual !== "auto" ||
      !Number.isFinite(frameMs) ||
      frameMs <= 0 ||
      frameMs > this.options.maxFrameMs
    ) {
      return this.current();
    }
    this.samples.push(frameMs);
    this.sum += frameMs;
    if (this.samples.length < this.options.windowFrames) return this.current();
    const average = this.sum / this.samples.length;
    this.samples = [];
    this.sum = 0;
    if (
      average > this.options.degradeAverageMs &&
      this.autoStep < AUTO_LADDER.length - 1
    ) {
      this.autoStep += 1;
      this.notifyIfChanged();
    }
    return this.current();
  }

  /** Override auto mode with a fixed tier (persisted by the UI). */
  setManual(tier: QualityTier): QualityState {
    const next = normalizeQualityTier(tier);
    this.manual = next;
    this.autoStep = 0;
    this.samples = [];
    this.sum = 0;
    this.notifyIfChanged();
    return this.current();
  }

  private current(): QualityState {
    return resolveQuality(this.manual, this.options.devicePixelRatio, this.autoStep);
  }

  private notifyIfChanged(): void {
    const next = this.current();
    if (sameSettings(this.lastNotified, next)) return;
    this.lastNotified = next;
    this.options.onChange?.(next);
  }
}
