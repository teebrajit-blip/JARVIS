import { defineConfig } from "vitest/config";

// One runner for the workspace: pure packages plus the desktop IPC tests.
export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/*/src/**/*.test.ts", "apps/desktop/src/**/*.test.ts"],
    // Mesh generation for every registered type takes a couple of seconds even
    // on an idle machine; keep headroom when tests share CPU with a build.
    testTimeout: 15000,
  },
});
