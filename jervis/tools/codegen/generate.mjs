#!/usr/bin/env node
// Code generated inputs: packages/schemas/json/*.schema.json
// Code generated outputs:
//   packages/schemas/src/generated.ts   (TypeScript types + Zod validators)
//   core/internal/schema/generated.go   (Go structs)
//   core/internal/schema/json/*.json    (embedded copies for runtime validation)
//
// Supports the JSON Schema subset used by this project:
//   object/properties/required/additionalProperties, string/enum, integer, number,
//   boolean, array/items (+ minItems/maxItems), numeric bounds, const, oneOf
//   (emitted as a discriminated union when every branch has a single-value
//   "type" enum), local $ref to #/$defs, title, description.
// Extend it deliberately; unsupported constructs fail loudly.

import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const schemaDir = join(root, "packages", "schemas", "json");
const tsOut = join(root, "packages", "schemas", "src", "generated.ts");
const goOut = join(root, "core", "internal", "schema", "generated.go");
const goJSONDir = join(root, "core", "internal", "schema", "json");
const registrySource = join(root, "packages", "geometry", "src", "registry.json");
const registryOut = join(root, "core", "internal", "ai", "registry.generated.json");

const files = readdirSync(schemaDir)
  .filter((f) => f.endsWith(".schema.json"))
  .sort();

if (files.length === 0) fail(`No schemas found in ${schemaDir}`);

/** @type {Map<string, any>} */
const defs = new Map();
/** @type {{name: string, schema: any}[]} */
const roots = [];

for (const file of files) {
  const schema = JSON.parse(readFileSync(join(schemaDir, file), "utf8"));
  for (const [key, def] of Object.entries(schema.$defs ?? {})) {
    if (defs.has(key)) fail(`Duplicate $defs key "${key}" (also defined elsewhere)`);
    defs.set(key, def);
  }
  if (schema.properties && Object.keys(schema.properties).length > 0) {
    if (!schema.title) fail(`${file}: root schema with properties needs a title`);
    roots.push({ name: schema.title, schema });
  }
}

// ---- naming ----------------------------------------------------------------

const GO_ABBREVIATIONS = new Set([
  "id", "ids", "url", "urls", "uri", "api", "ipc", "ws", "http", "https",
  "json", "ai", "tts", "stt", "vad", "ui", "db", "sql", "llm", "cpu", "gpu",
]);

function words(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function pascal(value) {
  return words(value)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("");
}

function goName(value) {
  return words(value)
    .map((w) => {
      const lower = w.toLowerCase();
      return GO_ABBREVIATIONS.has(lower) ? lower.toUpperCase() : w[0].toUpperCase() + w.slice(1);
    })
    .join("");
}

function refKey(ref) {
  // Local refs ("#/$defs/X") and cross-document refs
  // ("https://…/schema.json#/$defs/X") both resolve against the shared defs
  // table, which is how the generators see this schema set.
  const match = /^(?:[^#]*)?#\/\$defs\/([A-Za-z0-9_]+)$/.exec(ref ?? "");
  if (!match) fail(`Unsupported $ref "${ref}" (only local or same-set #/$defs/<Name> is supported)`);
  return match[1];
}

function typeOf(schema) {
  if (schema.$ref) return "object";
  if (schema.type) return Array.isArray(schema.type) ? schema.type[0] : schema.type;
  // An empty schema ({}) accepts any JSON value.
  if (schema.const !== undefined) {
    if (typeof schema.const === "number") return "number";
    if (typeof schema.const === "boolean") return "boolean";
    return "string";
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return typeof schema.enum[0] === "number" ? "number" : "string";
  }
  return "any";
}

// ---- zod -------------------------------------------------------------------

function zodExpr(schema, indent) {
  if (schema.$ref) return `${refKey(schema.$ref)}Schema`;
  if (schema.const !== undefined) return `z.literal(${JSON.stringify(schema.const)})`;
  if (schema.oneOf) return zodUnion(schema, indent);

  switch (typeOf(schema)) {
    case "string": {
      if (schema.enum) return `z.enum([${schema.enum.map((v) => JSON.stringify(v)).join(", ")}])`;
      let expr = "z.string()";
      if (schema.minLength !== undefined) expr += `.min(${schema.minLength})`;
      if (schema.maxLength !== undefined) expr += `.max(${schema.maxLength})`;
      return expr;
    }
    case "integer":
      return `z.number().int()${zodBounds(schema)}`;
    case "number":
      return `z.number()${zodBounds(schema)}`;
    case "boolean":
      return "z.boolean()";
    case "array": {
      let expr = `z.array(${zodExpr(schema.items ?? {}, indent)})`;
      if (schema.minItems !== undefined && schema.maxItems === schema.minItems) {
        expr += `.length(${schema.minItems})`;
      } else {
        if (schema.minItems !== undefined) expr += `.min(${schema.minItems})`;
        if (schema.maxItems !== undefined) expr += `.max(${schema.maxItems})`;
      }
      return expr;
    }
    case "object": {
      if (schema.properties) {
        const required = new Set(schema.required ?? []);
        const fields = Object.entries(schema.properties).map(([key, prop]) => {
          let expr = zodExpr(prop, indent + "  ");
          if (prop.description) expr += `.describe(${JSON.stringify(prop.description)})`;
          if (!required.has(key)) expr += ".optional()";
          return `${JSON.stringify(key)}: ${expr}`;
        });
        const factory = schema.additionalProperties === false ? "z.strictObject" : "z.object";
        return `${factory}({\n${indent}  ${fields.join(`,\n${indent}  `)}\n${indent}})`;
      }
      if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        return `z.record(z.string(), ${zodExpr(schema.additionalProperties, indent)})`;
      }
      return "z.record(z.string(), z.unknown())";
    }
    case "any":
      return "z.unknown()";
    default:
      fail(`Unsupported type "${schema.type}"`);
  }
}

function zodBounds(schema) {
  let expr = "";
  if (schema.minimum !== undefined) expr += `.min(${schema.minimum})`;
  if (schema.exclusiveMinimum !== undefined) expr += `.gt(${schema.exclusiveMinimum})`;
  if (schema.maximum !== undefined) expr += `.max(${schema.maximum})`;
  if (schema.exclusiveMaximum !== undefined) expr += `.lt(${schema.exclusiveMaximum})`;
  return expr;
}

/**
 * Emit a discriminated union when every branch is a named object with a
 * single-value `type` enum; Zod then reports the exact failed action instead
 * of a wall of union errors.
 */
function zodUnion(schema, indent) {
  const branches = schema.oneOf;
  const refs = branches.map((branch) => (branch.$ref ? refKey(branch.$ref) : null));
  const discriminates =
    refs.every(Boolean) &&
    new Set(refs).size === refs.length &&
    refs.every((name) => {
      const values = defs.get(name)?.properties?.type?.enum;
      return Array.isArray(values) && values.length === 1;
    });

  if (discriminates) {
    return `z.discriminatedUnion("type", [${refs.map((name) => `${name}Schema`).join(", ")}])`;
  }
  return `z.union([${branches.map((branch) => zodExpr(branch, indent)).join(", ")}])`;
}

function emitZod(name, schema) {
  return (
    `/** ${schema.description ?? name} */\n` +
    `export const ${name}Schema = ${zodExpr(schema, "")};\n` +
    `export type ${name} = z.infer<typeof ${name}Schema>;\n`
  );
}

// defs first (topologically, so a def can reference one declared before it),
// then root schemas.
function orderedDefs() {
  const remaining = new Map(defs);
  const ordered = [];
  const emitted = new Set();
  let guard = 0;
  while (remaining.size > 0) {
    if (guard++ > defs.size + 1) fail("Cyclic $refs between $defs are not supported");
    for (const [key, def] of [...remaining]) {
      const refs = collectRefs(def);
      if (refs.every((r) => emitted.has(r) || r === key)) {
        ordered.push({ name: key, schema: def });
        emitted.add(key);
        remaining.delete(key);
      }
    }
    if (ordered.length === 0) fail("Could not order $defs; check for cycles");
  }
  return ordered;
}

function collectRefs(value, out = []) {
  if (value && typeof value === "object") {
    if (typeof value.$ref === "string") out.push(refKey(value.$ref));
    for (const v of Object.values(value)) collectRefs(v, out);
  }
  return out;
}

let ts = "// Code generated by tools/codegen from packages/schemas/json. DO NOT EDIT.\n";
ts += 'import { z } from "zod";\n\n';
for (const { name, schema } of orderedDefs()) ts += emitZod(name, schema);
for (const { name, schema } of roots) ts += "\n" + emitZod(name, schema);

// ---- go --------------------------------------------------------------------

function goType(schema) {
  if (schema.$ref) return refKey(schema.$ref);
  if (schema.oneOf) return "map[string]any";

  switch (typeOf(schema)) {
    case "string":
      return "string";
    case "integer":
      return "int";
    case "number":
      return "float64";
    case "boolean":
      return "bool";
    case "array":
      return `[]${goType(schema.items ?? { type: "object", additionalProperties: true })}`;
    case "object":
      if (!schema.properties && schema.additionalProperties && typeof schema.additionalProperties === "object") {
        return `map[string]${goType(schema.additionalProperties)}`;
      }
      return "map[string]any";
    case "any":
      return "any";
    default:
      fail(`Unsupported Go type "${schema.type}"`);
  }
}

// Only a named *struct* referenced with $ref becomes a pointer when optional;
// unions, maps, slices and scalars are already nil-able or omitempty.
function isOptionalPointer(schema) {
  if (!schema.$ref) return false;
  const def = defs.get(refKey(schema.$ref));
  return Boolean(def?.properties);
}

function emitGoStruct(name, schema) {
  const required = new Set(schema.required ?? []);
  const lines = [];
  if (schema.description) lines.push(`// ${name} ${schema.description}`.trimEnd());

  const fields = Object.entries(schema.properties ?? {}).map(([key, prop]) => {
    const optional = !required.has(key);
    let goTypeName = goType(prop);
    if (optional && isOptionalPointer(prop)) goTypeName = `*${goTypeName}`;

    const tag = optional ? `${key},omitempty` : key;
    const doc = prop.description ? `\t// ${prop.description}` : null;
    const field = `\t${goName(key)} ${goTypeName} \`json:"${tag}"\``;
    return doc ? `${doc}\n${field}` : field;
  });

  lines.push(`type ${name} struct {`);
  if (fields.length === 0) lines.push("\t// no fields");
  else lines.push(...fields);
  lines.push("}");
  return lines.join("\n") + "\n";
}

let go = "// Code generated by tools/codegen from packages/schemas/json. DO NOT EDIT.\n\n";
go += "package schema\n";
for (const { name, schema } of orderedDefs()) go += "\n" + emitGoDecl(name, schema);
for (const { name, schema } of roots) go += "\n" + emitGoDecl(name, schema);

function emitGoDecl(name, schema) {
  if (schema.oneOf) {
    return (
      `// ${name} is a union of several shapes.\n` +
      `// Kept as a free-form JSON object; the frontend validates it with Zod.\n` +
      `type ${name} = map[string]any\n`
    );
  }
  if (!schema.properties && typeOf(schema) === "object") {
    return (
      `// ${name} is a string-keyed map.\n` +
      `type ${name} = ${goType(schema)}\n`
    );
  }
  return emitGoStruct(name, schema);
}

// ---- emit ------------------------------------------------------------------

mkdirSync(dirname(tsOut), { recursive: true });
mkdirSync(dirname(goOut), { recursive: true });
writeFileSync(tsOut, ts, "utf8");
writeFileSync(goOut, go, "utf8");

// Keep the generated Go formatted when the local toolchain is available.
try {
  execFileSync("gofmt", ["-w", goOut], { stdio: "ignore" });
} catch {
  // Go is not required to run codegen for frontend work.
}

rmSync(goJSONDir, { recursive: true, force: true });
mkdirSync(goJSONDir, { recursive: true });
for (const file of files) {
  writeFileSync(join(goJSONDir, file), readFileSync(join(schemaDir, file)));
}

// The registry metadata is shared with the Go core's Gemini prompt and offline
// explanations. The TypeScript registry imports the same JSON source.
mkdirSync(dirname(registryOut), { recursive: true });
copyFileSync(registrySource, registryOut);

console.log(`codegen: ${files.length} schemas, ${defs.size} defs, ${roots.length} roots`);
console.log(`  -> ${rel(tsOut)}`);
console.log(`  -> ${rel(goOut)}`);
console.log(`  -> ${rel(goJSONDir)}/`);
console.log(`  -> ${rel(registryOut)}`);

function rel(p) {
  return p.slice(root.length + 1).replaceAll("\\", "/");
}

function fail(message) {
  console.error(`codegen: ${message}`);
  process.exit(1);
}
