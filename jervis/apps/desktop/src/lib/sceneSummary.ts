// Compact scene summary sent with an unmatched command to online AI.
//
// The summary contains only object names, types, stored key parameters,
// selection and mode. It never contains vertex arrays, indices, topology or
// file paths, and it is always at most 2048 UTF-8 bytes.
import type { SceneDocument } from "@jervis/schemas";

export const MAX_SCENE_SUMMARY_BYTES = 2048;

interface SummaryObject {
  name: string;
  type: string;
  params?: Record<string, number>;
  baked?: true;
}

function clip(value: string, maxCodePoints: number): string {
  const chars = Array.from(value);
  if (chars.length <= maxCodePoints) return value;
  return `${chars.slice(0, maxCodePoints - 1).join("")}…`;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

function summaryObject(object: SceneDocument["objects"][number]): SummaryObject {
  const params: Record<string, number> = {};
  let count = 0;
  for (const key of Object.keys(object.params ?? {}).sort()) {
    if (count >= 12) break;
    const value = object.params[key]?.value;
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    params[clip(key, 32)] = Math.round(value * 1000) / 1000;
    count += 1;
  }
  const summary: SummaryObject = {
    name: clip(object.name, 64),
    type: clip(object.type, 32),
  };
  if (Object.keys(params).length > 0) summary.params = params;
  if (object.mesh) summary.baked = true;
  return summary;
}

/**
 * Build a bounded JSON summary for the prompt. If the scene is too large to
 * fit, later objects (and, only as a last resort, selection entries) are
 * omitted and `truncated` is set so the model knows the list is partial.
 */
export function buildSceneSummary(
  document: SceneDocument,
  selection: readonly string[] = [],
  mode = "create",
): string {
  const byId = new Map(document.objects.map((object) => [object.id, object]));
  const allSelectionNames = selection
    .map((id) => byId.get(id)?.name ?? id)
    .map((name) => clip(name, 64));
  const selectionNames = allSelectionNames.slice(0, 24);
  let truncated = allSelectionNames.length > selectionNames.length;
  const objects = document.objects.map(summaryObject);

  const compose = (
    included: SummaryObject[],
    selected: string[],
    isTruncated: boolean,
  ): string =>
    JSON.stringify({
      mode: clip(mode, 24),
      selection: selected,
      objectCount: document.objects.length,
      truncated: isTruncated,
      objects: included,
    });

  while (
    selectionNames.length > 0 &&
    utf8Bytes(compose([], selectionNames, true)) > MAX_SCENE_SUMMARY_BYTES
  ) {
    selectionNames.pop();
    truncated = true;
  }

  const included: SummaryObject[] = [];
  for (const entry of objects) {
    if (
      included.length === 0 &&
      selectionNames.length > 0 &&
      utf8Bytes(compose([entry], selectionNames, true)) > MAX_SCENE_SUMMARY_BYTES &&
      utf8Bytes(compose([entry], [], true)) <= MAX_SCENE_SUMMARY_BYTES
    ) {
      // Selection is kept when possible, but never at the cost of omitting
      // every object from the summary.
      while (
        selectionNames.length > 0 &&
        utf8Bytes(compose([entry], selectionNames, true)) > MAX_SCENE_SUMMARY_BYTES
      ) {
        selectionNames.pop();
        truncated = true;
      }
    }
    const candidate = compose([...included, entry], selectionNames, truncated);
    if (utf8Bytes(candidate) > MAX_SCENE_SUMMARY_BYTES) {
      truncated = true;
      break;
    }
    included.push(entry);
  }
  if (included.length < objects.length) truncated = true;

  return compose(included, selectionNames, truncated);
}
