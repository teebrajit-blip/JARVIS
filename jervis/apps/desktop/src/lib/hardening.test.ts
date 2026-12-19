import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = resolve(desktopRoot, "..", "..");
const tauriDir = join(desktopRoot, "src-tauri");

function readJSON(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function cspDirectives(policy: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    directives.set(tokens[0]!.toLowerCase(), tokens.slice(1));
  }
  return directives;
}

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...sourceFiles(full));
    } else if (
      /\.(ts|tsx|js|mjs|html)$/.test(entry.name) &&
      !/\.test\./.test(entry.name)
    ) {
      files.push(full);
    }
  }
  return files;
}

describe("phase 10 hardening: Tauri security configuration", () => {
  it("keeps strict CSP with no remote or unsafe script sources", () => {
    const config = readJSON(join(tauriDir, "tauri.conf.json"));
    const app = config.app as { security?: { csp?: string } } | undefined;
    const policy = app?.security?.csp ?? "";
    expect(policy.length).toBeGreaterThan(0);
    const directives = cspDirectives(policy);
    const scripts = directives.get("script-src") ?? [];
    expect(scripts).toContain("'self'");
    expect(scripts).not.toContain("'unsafe-eval'");
    expect(scripts).not.toContain("'unsafe-inline'");
    expect(scripts.some((token) => /[*]|https?:|data:|blob:/.test(token))).toBe(false);
    expect(directives.get("object-src")).toEqual(["'none'"]);
    expect(directives.get("base-uri")).toEqual(["'self'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'none'"]);
    expect(directives.get("default-src")).toEqual(["'self'"]);
    // WASM is bundled locally; only the WASM compile exception is needed.
    expect(scripts.every((token) => token === "'self'" || token === "'wasm-unsafe-eval'")).toBe(true);
  });

  it("grants only the used core/plugin permissions to the two app windows", () => {
    const capability = readJSON(join(tauriDir, "capabilities", "default.json"));
    expect(capability.windows).toEqual(["main", "assistant"]);
    const permissions = capability.permissions as string[];
    const allowed = new Set([
      "core:default",
      "core:window:allow-start-dragging",
      "global-shortcut:default",
      "autostart:default",
    ]);
    expect(permissions.length).toBeGreaterThan(0);
    for (const permission of permissions) {
      expect(allowed.has(permission), permission).toBe(true);
    }
    expect(permissions.some((permission) => permission.includes("*"))).toBe(false);
    expect(
      permissions.some((permission) =>
        /^(fs|shell|http|process|dialog|clipboard|path):/.test(permission),
      ),
    ).toBe(false);
  });

  it("bundles the core sidecar and has no remote script tags in the shell", () => {
    const config = readJSON(join(tauriDir, "tauri.conf.json"));
    const bundle = config.bundle as { externalBin?: string[]; targets?: string[] };
    expect(bundle.externalBin).toEqual(["binaries/jervis-core"]);
    expect(bundle.targets).toContain("msi");

    const html = readFileSync(join(desktopRoot, "index.html"), "utf8");
    expect(html).not.toMatch(/<script[^>]+src=["']https?:/i);
    expect(html).not.toMatch(/https?:\/\//i);
  });

  it("keeps runtime code free of dynamic code execution and remote assets", () => {
    const roots = [join(desktopRoot, "src"), ...["renderer", "geometry", "commands", "scene", "interaction", "vision", "assistant", "schemas"].map((pkg) => join(repoRoot, "packages", pkg, "src"))];
    const violations: string[] = [];
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        const text = readFileSync(file, "utf8");
        if (/\beval\s*\(/.test(text)) violations.push(`${file}: eval`);
        if (/\bnew\s+Function\s*\(/.test(text)) violations.push(`${file}: new Function`);
        if (/<script[^>]+src=["']https?:/i.test(text)) violations.push(`${file}: remote script`);
        if (/import\s*\(\s*["']https?:/i.test(text)) violations.push(`${file}: remote import`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("references MediaPipe WASM and the landmarker model only through local paths", () => {
    const store = readFileSync(join(desktopRoot, "src", "state", "useGestureStore.ts"), "utf8");
    expect(store).toContain('modelUrl: "/mediapipe/hand_landmarker.task"');
    expect(store).toContain('wasmBase: "/mediapipe/wasm"');

    const prepare = readFileSync(join(repoRoot, "tools", "prepare-vision-assets.mjs"), "utf8");
    expect(prepare).toContain('join(desktop, "node_modules", "@mediapipe", "tasks-vision", "wasm")');
    expect(prepare).toContain('join(desktop, "public", "mediapipe")');
    expect(prepare).not.toMatch(/https?:\/\//);
  });

  it("keeps generated command actions data-only and never sources executable actions", () => {
    const generated = readFileSync(
      join(repoRoot, "packages", "schemas", "src", "generated.ts"),
      "utf8",
    );
    const schema = readFileSync(
      join(repoRoot, "packages", "schemas", "json", "command.schema.json"),
      "utf8",
    );
    const validate = readFileSync(
      join(repoRoot, "core", "internal", "schema", "validate.go"),
      "utf8",
    );
    // Every generated action object is strict, so unknown/AI-injected keys and
    // actions (including any would-be code-execution action) are rejected.
    expect(generated).toContain("export const ActionSchema = z.discriminatedUnion");
    expect(generated).not.toMatch(/RUN_CODE|EVAL|EXEC/);
    expect(schema).toContain('"additionalProperties": false');
    expect(schema).not.toMatch(/"RUN_CODE"|"EVAL"|"EXEC"/);
    // Only local schema identifiers and the draft meta-schema URL appear;
    // nothing is fetched or executed from a remote host.
    const urls = schema.match(/https?:\/\/[^"\s]+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(
        url.startsWith("https://jervis.local/") ||
          url === "https://json-schema.org/draft/2020-12/schema",
        url,
      ).toBe(true);
    }
    expect(generated).not.toMatch(/https?:\/\//);
    expect(validate).toContain("ValidateCommand");
  });
});
