import { defineConfig } from "vitest/config";

// One runner for the workspace: pure packages plus the desktop IPC tests.
export default defineConfig({
  test: {
    environment: "node",
    include: ["packages/*/src/**/*.test.ts", "apps/desktop/src/**/*.test.ts"],
  },
});
