import { findObjectType, type ObjectTypeSpec } from "@jervis/geometry";
import type {
  Action,
  AppearancePatch,
  CommandEnvelope,
  CreateObjectAction,
  ParamMap,
} from "@jervis/schemas";

import { normalise } from "./normalise";
import type { LengthUnit } from "./units";

const CREATE_VERB = /^(?:create|make|add|draw|insert|new|give me)\s+(.+)$/;
const UNDO = /^undo\b/;
const REDO = /^(?:redo|repeat)\b/;
const DELETE = /^(?:delete|remove|erase|get rid of)\b\s*(.*)$/;

/**
 * The local grammar: deterministic, offline, and fast.
 *
 * It covers the phrases the first milestone needs — create an object, size it,
 * change its appearance, delete it, undo and redo — and returns null for
 * anything else. Phase 4 widens the vocabulary; phase 8 sends unmatched text
 * to Gemini, which must produce the same envelope shape.
 */
export function parseLocalCommand(input: string): CommandEnvelope | null {
  const raw = input.trim();
  if (!raw) return null;
  const text = normalise(raw);
  if (!text) return null;

  if (UNDO.test(text)) {
    return envelope(raw, [{ type: "UNDO" }]);
  }
  if (REDO.test(text)) {
    return envelope(raw, [{ type: "REDO" }]);
  }

  // Creation must be recognised before appearance changes so "create a
  // transparent cube" is one CREATE_OBJECT, while "add wireframe to the cube"
  // falls through to SET_APPEARANCE.
  const verb = CREATE_VERB.exec(text);
  if (verb) {
    const rest = verb[1];
    if (startsWithArticle(rest) || typeAtStart(rest)) {
      const created = createFrom(rest, raw);
      if (created) return created;
    }
  }

  const appearance = appearanceActions(text);
  if (appearance) return envelope(raw, appearance);

  const deletion = DELETE.exec(text);
  if (deletion) {
    return envelope(raw, [{ type: "DELETE_OBJECT", target: targetForDelete(deletion[1] ?? "") }]);
  }

  // Bare type: "cube", "a cube of side 5 cm".
  const bare = text.replace(/^(?:a|an)\s+/, "");
  if (typeAtStart(bare)) return createFrom(bare, raw);

  return null;
}

function envelope(rawText: string, actions: Action[]): CommandEnvelope {
  return { schemaVersion: 1, source: "text", rawText, actions };
}

function startsWithArticle(text: string): boolean {
  return /^(?:a|an)\s+/.test(text);
}

function typeAtStart(text: string): boolean {
  const spec = findObjectType(text);
  if (!spec) return false;
  return spec.synonyms.some(
    (synonym) => text === synonym || text.startsWith(`${synonym} `),
  );
}

function createFrom(text: string, rawText: string): CommandEnvelope | null {
  const spec = findObjectType(text);
  if (!spec) return null;

  const params = parseParams(text, spec);
  const appearance = appearancePatch(text);
  const action: CreateObjectAction = { type: "CREATE_OBJECT", objectType: spec.type };
  if (Object.keys(params).length > 0) action.params = params;
  if (Object.keys(appearance).length > 0) action.appearance = appearance;

  return envelope(rawText, [action]);
}

/** Units are converted to millimetres by the action engine, not here. */
function parseParams(text: string, spec: ObjectTypeSpec): ParamMap {
  const params: ParamMap = {};
  const usedRanges: Array<[number, number]> = [];
  const assigned = new Set<string>();

  // Longest keyword first so "tube radius" beats "radius".
  const keywords = Object.entries(spec.params)
    .flatMap(([key, param]) => param.keywords.map((keyword) => ({ key, keyword })))
    .sort((a, b) => b.keyword.length - a.keyword.length);

  for (const { key, keyword } of keywords) {
    if (assigned.has(key)) continue;
    const pattern = new RegExp(
      `\\b${escapeRegex(keyword)}\\b(?:\\s+(?:of|is|to))?\\s*(\\d+(?:\\.\\d+)?)\\s*(mm|cm|m|in)?`,
    );
    const match = pattern.exec(text);
    if (!match) continue;
    const start = match.index;
    const end = start + match[0].length;
    if (usedRanges.some(([from, to]) => start < to && end > from)) continue;
    params[key] = { value: Number(match[1]), unit: (match[2] as LengthUnit | undefined) ?? "cm" };
    assigned.add(key);
    usedRanges.push([start, end]);
  }

  // Bare sizes ("create a 5 cm cube") fill the remaining parameters in order.
  const bare = lengthMatches(text).filter(
    (match) =>
      match.unit !== undefined &&
      !usedRanges.some(([from, to]) => match.start < to && match.end > from),
  );
  for (const match of bare) {
    const key = Object.keys(spec.params).find((candidate) => !assigned.has(candidate));
    if (!key) break;
    params[key] = { value: match.value, unit: match.unit ?? "cm" };
    assigned.add(key);
  }

  return params;
}

interface LengthMatch {
  value: number;
  unit?: LengthUnit;
  start: number;
  end: number;
}

function lengthMatches(text: string): LengthMatch[] {
  const pattern = /(\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/g;
  const matches: LengthMatch[] = [];
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    matches.push({
      value: Number(match[1]),
      unit: match[2] as LengthUnit | undefined,
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return matches;
}

/**
 * Appearance phrases. Returns a SET_APPEARANCE action against the object the
 * sentence names, or the selected / last object when it names none.
 */
function appearanceActions(text: string): Action[] | null {
  const patch = appearancePatch(text);
  if (Object.keys(patch).length === 0) return null;
  return [{ type: "SET_APPEARANCE", target: targetForAppearance(text), appearance: patch }];
}

function appearancePatch(text: string): AppearancePatch {
  const patch: AppearancePatch = {};

  const percent = /(\d+(?:\.\d+)?)\s*(?:%|percent\b)/.exec(text);
  const percentValue = percent ? clamp(Number(percent[1]) / 100, 0, 1) : undefined;
  const explicit = /\bopacity\s*(?:of|=|:)?\s*(\d+(?:\.\d+)?)\s*(%|percent)?/.exec(text);
  const explicitValue = explicit
    ? clamp(
        (explicit[2] !== undefined || Number(explicit[1]) > 1
          ? Number(explicit[1]) / 100
          : Number(explicit[1])),
        0,
        1,
      )
    : undefined;

  if (/\b(?:transparent|translucent|transparency|see[- ]?through|see[- ]?thru)\b/.test(text)) {
    patch.opacity = percentValue ?? explicitValue ?? 0.5;
  } else if (/\bopaque\b/.test(text)) {
    patch.opacity = explicitValue ?? percentValue ?? 1;
  } else if (explicitValue !== undefined) {
    patch.opacity = explicitValue;
  }

  if (/\bwireframe\b/.test(text)) {
    patch.wireframe = !hasNegative(text);
  } else if (/\b(?:shaded|solid)\b/.test(text)) {
    patch.wireframe = false;
  }

  toggle(text, "vertices?", "showVertices", patch);
  toggle(text, "vertex", "showVertices", patch);
  toggle(text, "vertex handles?", "showVertices", patch);
  toggle(text, "edges?", "showEdges", patch);
  toggle(text, "diagonals?", "showDiagonals", patch);

  return patch;
}

function toggle(
  text: string,
  word: string,
  key: "showVertices" | "showEdges" | "showDiagonals",
  patch: AppearancePatch,
): void {
  if (!new RegExp(`\\b${word}\\b`).test(text)) return;
  patch[key] = !hasNegative(text);
}

function hasNegative(text: string): boolean {
  return /\b(?:hide|hidden|off|remove|without|disable|disabled|no)\b/.test(text);
}

function targetForAppearance(text: string): string {
  if (/\b(?:all|everything)\b/.test(text)) return "$all";
  if (/\b(?:it|this|that|selected|selection)\b/.test(text)) return "$selected";

  const spec = findObjectType(text);
  if (spec) {
    for (const synonym of spec.synonyms) {
      const match = new RegExp(`\\b${escapeRegex(synonym)}\\b(?:\\s+(\\d+))?`).exec(text);
      if (match) return match[1] ? `${synonym} ${match[1]}` : synonym;
    }
    return spec.label;
  }
  return "$selected";
}

function targetForDelete(rest: string): string {
  const cleaned = rest.replace(/^(?:the|a|an)\s+/, "").trim();
  if (!cleaned) return "$selected";
  if (/\b(?:all|everything)\b/.test(cleaned)) return "$all";
  if (/^(?:it|this|that|selected|selection)\b/.test(cleaned)) return "$selected";
  return cleaned;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
