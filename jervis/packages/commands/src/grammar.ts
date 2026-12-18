import { findObjectType, type ObjectTypeSpec } from "@jervis/geometry";
import type {
  Action,
  AppearancePatch,
  CommandEnvelope,
  CreateObjectAction,
  ParamMap,
  Vec3,
} from "@jervis/schemas";

import { normalise } from "./normalise";
import { toMillimetres, type LengthUnit } from "./units";

const CREATE_VERB = /^(?:create|make|add|draw|insert|new|give me)\s+(.+)$/;
const UNDO = /^undo\b/;
const REDO = /^(?:redo|repeat)\b/;
const DELETE = /^(?:delete|remove|erase|get rid of)\b\s*(.*)$/;
const ROTATE = /^(?:rotate|turn|spin|twist)\b\s*(.*)$/;
const SCALE = /^(?:scale|enlarge|shrink|magnify)\b\s*(.*)$/;
const MOVE = /^(?:move|translate|shift|nudge)\b\s*(.*)$/;
const EQUATIONS =
  /^(?:(?:show|give|list)\s+(?:me\s+)?(?:the\s+)?(?:equations?|formulas?)|what(?:'s| are)\s+(?:the\s+)?(?:equations?|formulas?)|(?:the\s+)?(?:equations?|formulas?))(?:\s+(?:for|of))?\s*(.*)$/;
const EXPLAIN = /^(?:explain|describe|tell me about|what(?:'s| is))\b\s*(.*)$/;
const DUPLICATE = /^(?:duplicate|copy|clone|make a copy of)\b\s*(.*)$/;
const MEASURE_DIRECT = /^(?:measure|measurement|measurements)\b/;
const MEASURE_COMPUTE = /^(?:calculate|compute|find)\b/;
const MEASURE_WHAT = /^what(?:'s| is| are)\b/;
const MEASURE_NOUN =
  /\b(?:volume|area|surface\s+area|perimeter|measurements?|dimensions?|size|vertices|edges|faces|triangles|polygons)\b/;
const MEASURE_SHOW_NOUN =
  /\b(?:volume|area|surface\s+area|perimeter|measurements?|dimensions?|size|number\s+of\s+(?:vertices|edges|faces|triangles|polygons)|(?:vertex|edge|face|triangle|polygon)\s+count)\b/;
const SECTION_WORD = /\b(?:cross[- ]?section|section(?:\s+plane)?|cutting\s+plane|slice\s+plane)\b/;
const VIEW_2D = /\b(?:2d|2-d|two[- ]dimensional|orthographic|plan\s+view|top\s+view|flat\s+view)\b/;
const VIEW_3D = /\b(?:3d|3-d|three[- ]dimensional|perspective)\b/;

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

  // Duplication before creation so "make a copy of the cube" never creates
  // another plain cube.
  const duplicate = DUPLICATE.exec(text);
  if (duplicate) {
    return envelope(raw, [duplicateAction(text, duplicate[1] ?? "")]);
  }

  const view = viewModeAction(text);
  if (view) return envelope(raw, [view]);

  const section = sectionAction(text);
  if (section) return envelope(raw, [section]);

  const resolution = resolutionAction(text);
  if (resolution) return envelope(raw, [resolution]);

  // Measurements are read-only and topology-derived; recognise them before
  // generic explanations so "what is the volume of the cube" measures it.
  if (isMeasurePhrase(text)) {
    return envelope(raw, [{ type: "MEASURE", target: targetFor(text) }]);
  }

  // Explanations and equations run offline from the registry. They never
  // change the scene, so they are safe to recognise before any edit verbs.
  if (EQUATIONS.test(text)) {
    return envelope(raw, [{ type: "SHOW_EQUATIONS", target: targetFor(text) }]);
  }
  if (EXPLAIN.test(text)) {
    return envelope(raw, [{ type: "EXPLAIN_OBJECT", target: targetFor(text) }]);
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

  const transform = transformActions(text);
  if (transform) return envelope(raw, transform);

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

function looksLikeCreation(text: string): boolean {
  const verb = CREATE_VERB.exec(text);
  if (verb) {
    const rest = verb[1];
    if ((startsWithArticle(rest) || typeAtStart(rest)) && findObjectType(rest)) {
      return true;
    }
  }
  return typeAtStart(text.replace(/^(?:a|an)\s+/, ""));
}

function duplicateAction(text: string, rest: string): Action {
  const action: Extract<Action, { type: "DUPLICATE_OBJECT" }> = {
    type: "DUPLICATE_OBJECT",
    target: targetFor(text),
  };
  const named = /\b(?:named|called)\s+([a-z0-9][a-z0-9 _-]*)$/.exec(text);
  if (named) action.name = named[1].trim();

  const distance = lengthInMillimetres(rest);
  if (distance !== undefined) {
    const delta: Vec3 = [0, 0, 0];
    if (/\bright\b/.test(rest)) delta[0] += distance;
    if (/\bleft\b/.test(rest)) delta[0] -= distance;
    if (/\bup\b|\babove\b/.test(rest)) delta[1] += distance;
    if (/\bdown\b|\bbelow\b/.test(rest)) delta[1] -= distance;
    if (/\b(?:forward|forwards|front)\b/.test(rest)) delta[2] -= distance;
    if (/\b(?:back|backward|backwards|behind)\b/.test(rest)) delta[2] += distance;
    if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) {
      if (/\b[xyz]\b/.test(rest)) delta[axisOf(rest)] += distance;
    }
    if (delta.some((value) => value !== 0)) action.offset = delta;
  }
  return action;
}

function viewModeAction(text: string): Action | null {
  const is2d = VIEW_2D.test(text);
  const is3d = VIEW_3D.test(text);
  if (!is2d && !is3d) return null;
  if (is2d && is3d) return null;
  const switchLike =
    /^(?:switch|go|change|set|use|enter|show|turn)\b/.test(text) ||
    /^(?:to\s+)?(?:the\s+)?(?:2d|3d|two|three|orthographic|perspective|plan|top|flat)\b/.test(
      text,
    );
  if (!switchLike) return null;
  return { type: "SET_VIEW_MODE", mode: is2d ? "2d" : "3d" };
}

function sectionAction(text: string): Action | null {
  const cutLike =
    /^(?:cut|slice)\b/.test(text) &&
    /\b(?:plane|axis|along|x|y|z|at\s+-?\d)\b/.test(text);
  if (!SECTION_WORD.test(text) && !cutLike) return null;

  const action: Extract<Action, { type: "SET_SECTION_PLANE" }> = {
    type: "SET_SECTION_PLANE",
  };
  const axis = /(?:along\s+(?:the\s+)?)?\b([xyz])\b/.exec(text);
  if (axis) action.axis = axis[1] as "x" | "y" | "z";

  const offset = /(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)?\b/.exec(text);
  if (offset) {
    const unit = (offset[2] as LengthUnit | undefined) ?? "cm";
    const value = Number(offset[1]);
    action.offset =
      value < 0 ? -toMillimetres(-value, unit) : toMillimetres(value, unit);
  }

  const off = /\b(?:off|hide|hidden|disable|disabled|deactivate|remove)\b/.test(text);
  const on = /\b(?:on|show|enable|enabled|display)\b/.test(text);
  if (off) action.enabled = false;
  else if (on) action.enabled = true;
  else if (action.axis === undefined && action.offset === undefined) action.enabled = true;

  return action;
}

function resolutionAction(text: string): Action | null {
  if (!/\b(?:resolution|segments?|tessellation|subdivisions?|detail)\b/.test(text)) {
    return null;
  }
  if (looksLikeCreation(text)) return null;
  const commandish =
    /^(?:set|change|adjust|update|increase|decrease|raise|lower|reduce|use|switch|make|give|show|more|less|fewer|higher|high|low|medium|fine|coarser?|draft|max(?:imum)?|ultra|turn)\b/.test(
      text,
    ) ||
    /\b(?:u\s*segments?|v\s*segments?|resolution|tessellation)\b/.test(text);
  if (!commandish) return null;

  const resolution: { uSegments?: number; vSegments?: number } = {};
  const uMatch =
    /\b(?:u\s*segments?|usegments?|u(?=\s*(?:=|:|to|of|at)?\s*\d))\s*(?:=|:|to|of|at)?\s*(\d+)/.exec(
      text,
    );
  const vMatch =
    /\b(?:v\s*segments?|vsegments?|v(?=\s*(?:=|:|to|of|at)?\s*\d))\s*(?:=|:|to|of|at)?\s*(\d+)/.exec(
      text,
    );
  if (uMatch) resolution.uSegments = clamp(Math.round(Number(uMatch[1])), 2, 512);
  if (vMatch) resolution.vSegments = clamp(Math.round(Number(vMatch[1])), 1, 256);

  if (resolution.uSegments === undefined && resolution.vSegments === undefined) {
    const after =
      /\b(?:resolution|segments?|tessellation|detail)\s*(?:to|=|:|of|at)?\s*(\d+)(?:\s*(?:and|x|,)\s*(\d+))?/.exec(
        text,
      );
    const before = /(\d+)\s*segments?\b/.exec(text);
    if (after) {
      resolution.uSegments = clamp(Math.round(Number(after[1])), 2, 512);
      if (after[2]) resolution.vSegments = clamp(Math.round(Number(after[2])), 1, 256);
    } else if (before) {
      resolution.uSegments = clamp(Math.round(Number(before[1])), 2, 512);
    }
  }

  if (resolution.uSegments === undefined && resolution.vSegments === undefined) {
    if (
      /\b(?:high(?:er)?|increase|max(?:imum)?|ultra|fine|finer|smoother|more\s+(?:detail|segments?))\b/.test(
        text,
      )
    ) {
      resolution.uSegments = 128;
      resolution.vSegments = 32;
    } else if (
      /\b(?:low(?:er)?|decrease|reduce|fewer|coarse|coarser|draft|less\s+(?:detail|resolution))\b/.test(
        text,
      )
    ) {
      resolution.uSegments = 24;
      resolution.vSegments = 8;
    } else if (/\bmedium\b/.test(text)) {
      resolution.uSegments = 64;
      resolution.vSegments = 16;
    }
  }

  if (resolution.uSegments === undefined && resolution.vSegments === undefined) {
    return null;
  }
  return { type: "SET_RESOLUTION", target: targetFor(text), resolution };
}

function isMeasurePhrase(text: string): boolean {
  if (MEASURE_DIRECT.test(text)) return true;
  if (MEASURE_COMPUTE.test(text) && MEASURE_NOUN.test(text)) return true;
  if (MEASURE_WHAT.test(text) && MEASURE_NOUN.test(text)) return true;
  if (/^how\s+(?:big|large)\b/.test(text)) return true;
  if (/^how\s+many\s+(?:vertices|edges|faces|triangles|polygons)\b/.test(text)) {
    return true;
  }
  if (/^(?:show|give|tell)\b/.test(text) && MEASURE_SHOW_NOUN.test(text)) {
    return true;
  }
  return false;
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
 * Transform phrases: rotate, scale, move and reset. These are the offline
 * equivalents of dragging an object or editing the properties panel, and they
 * all produce one TRANSFORM action against the named / selected object.
 */
function transformActions(text: string): Action[] | null {
  const reset = resetAction(text);
  if (reset) return [reset];

  const makeScale = /^(?:make|turn)\b/.test(text) && /\b(?:big(?:ger)?|large|larger|small(?:er)?|tiny|tinier|half|size)\b/.test(text);
  if (makeScale) {
    const factor = scaleFactor(text, /\b(?:small(?:er)?|tiny|tinier)\b/.test(text) ? 0.8 : 1.25);
    return [{ type: "TRANSFORM", target: targetFor(text), scaleBy: uniform(factor) }];
  }

  const rotate = ROTATE.exec(text);
  if (rotate) {
    const target = targetFor(text);
    // Remove the target phrase (including any instance suffix such as "2")
    // before reading the angle, so "rotate cube 2 by 15 degrees" is 15°/not 2°.
    const body = target.startsWith("$")
      ? rotate[1]
      : rotate[1].replace(new RegExp(escapeRegex(target), "i"), " ");
    const amount = firstNumber(body) ?? 45;
    const axis = axisOf(body);
    const direction = /\b(?:left|down|clockwise)\b/.test(body) ? -1 : 1;
    const degrees: Vec3 = [0, 0, 0];
    degrees[axis] = amount * direction;
    return [{ type: "TRANSFORM", target, rotate: degrees }];
  }

  const scale = SCALE.exec(text);
  if (scale) {
    const shrinking = /\b(?:shrink|smaller|small|down|reduce)\b/.test(text);
    const factor = scaleFactor(text, shrinking ? 0.8 : 1.25);
    return [{ type: "TRANSFORM", target: targetFor(text), scaleBy: uniform(factor) }];
  }

  const move = MOVE.exec(text);
  if (move) {
    const rest = move[1];
    const distance = lengthInMillimetres(rest) ?? 10;
    const delta: Vec3 = [0, 0, 0];
    if (/\bright\b/.test(rest)) delta[0] += distance;
    if (/\bleft\b/.test(rest)) delta[0] -= distance;
    if (/\bup\b|\babove\b/.test(rest)) delta[1] += distance;
    if (/\bdown\b|\bbelow\b/.test(rest)) delta[1] -= distance;
    if (/\b(?:forward|forwards|front)\b/.test(rest)) delta[2] -= distance;
    if (/\b(?:back|backward|backwards|behind)\b/.test(rest)) delta[2] += distance;
    if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) {
      const axis = axisOf(rest);
      delta[axis] += distance;
    }
    return [{ type: "TRANSFORM", target: targetFor(text), translate: delta }];
  }

  return null;
}

function resetAction(text: string): Action | null {
  if (!/^(?:reset|clear|straighten)\b/.test(text)) return null;

  const target = targetFor(text);
  if (/\b(?:rotation|orientation)\b/.test(text) || /^straighten\b/.test(text)) {
    return { type: "TRANSFORM", target, transform: { rotation: [0, 0, 0] } };
  }
  if (/\b(?:position|location|placement)\b/.test(text)) {
    return { type: "TRANSFORM", target, transform: { position: [0, 0, 0] } };
  }
  if (/\b(?:scale|size)\b/.test(text)) {
    return { type: "TRANSFORM", target, transform: { scale: [1, 1, 1] } };
  }
  if (/\b(?:transform|everything|all)\b/.test(text)) {
    return {
      type: "TRANSFORM",
      target,
      transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
    };
  }
  return null;
}

/** 0 = x, 1 = y, 2 = z. Spoken directions map to the intuitive axis. */
function axisOf(text: string): 0 | 1 | 2 {
  if (/\b(?:x|pitch)\b/.test(text) || /\b(?:up|down)\b/.test(text)) return 0;
  if (/\b(?:z|roll|clockwise|counterclockwise|anticlockwise|tilt)\b/.test(text)) return 2;
  return 1;
}

function scaleFactor(text: string, fallback: number): number {
  const percent = /(\d+(?:\.\d+)?)\s*%/.exec(text);
  if (percent) {
    const value = Number(percent[1]) / 100;
    if (/\b(?:small(?:er)?|tiny|tinier|shrink|reduce|down)\b/.test(text)) return clamp(1 - value, 0.01, 100);
    if (/\b(?:big(?:ger)?|large|larger|enlarge|grow|up)\b/.test(text)) return clamp(1 + value, 0.01, 100);
    return clamp(value, 0.01, 100);
  }
  const times = /(\d+(?:\.\d+)?)\s*(?:x|times)\b/.exec(text);
  if (times) return clamp(Number(times[1]), 0.01, 100);
  if (/\b(?:twice|double)\b/.test(text)) return 2;
  if (/\b(?:thrice|triple)\b/.test(text)) return 3;
  if (/\bhalf\b/.test(text)) return 0.5;
  const bare = /(?:by|to)\s+(\d+(?:\.\d+)?)\b/.exec(text);
  if (bare) return clamp(Number(bare[1]), 0.01, 100);
  return fallback;
}

function firstNumber(text: string): number | undefined {
  const match = /(-?\d+(?:\.\d+)?)/.exec(text);
  return match ? Number(match[1]) : undefined;
}

function lengthInMillimetres(text: string): number | undefined {
  const match = /(-?\d+(?:\.\d+)?)\s*(mm|cm|m|in)\b/.exec(text);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? toMillimetres(Math.abs(value), match[2] as LengthUnit) : undefined;
}

function uniform(value: number): Vec3 {
  return [value, value, value];
}

/**
 * Appearance phrases. Returns a SET_APPEARANCE action against the object the
 * sentence names, or the selected / last object when it names none.
 */
function appearanceActions(text: string): Action[] | null {
  const patch = appearancePatch(text);
  if (Object.keys(patch).length === 0) return null;
  return [{ type: "SET_APPEARANCE", target: targetFor(text), appearance: patch }];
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

function targetFor(text: string): string {
  if (/\b(?:all|everything)\b/.test(text)) return "$all";
  if (/\b(?:it|this|that|selected|selection)\b/.test(text)) return "$selected";

  const spec = findObjectType(text);
  if (spec) {
    for (const synonym of spec.synonyms) {
      // A trailing number is an instance suffix ("cube 2"), not a measurement
      // ("cube 30 degrees", "cube 5 cm"). Only treat it as part of the name
      // when it is not followed by an angle, a unit or an axis.
      const match = new RegExp(
        `\\b${escapeRegex(synonym)}\\b(?:\\s+(\\d+)\\b(?!\\s*(?:°|degrees?\\b|deg\\b|mm\\b|cm\\b|m\\b|in\\b)))?`,
      ).exec(text);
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
