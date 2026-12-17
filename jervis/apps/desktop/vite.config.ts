import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// 1420 is the fixed Tauri dev port. Keep it strict so the core origin
// allowlist stays predictable.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "chrome105",
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/three/") || id.includes(".pnpm/three@")) {
            return "three";
          }
          if (
            id.includes("node_modules/react/") ||
            id.includes("node_modules/react-dom/") ||
            id.includes("node_modules/zustand/") ||
            id.includes(".pnpm/react@") ||
            id.includes(".pnpm/react-dom@") ||
            id.includes(".pnpm/zustand@")
          ) {
            return "react";
          }
          return undefined;
        },
      },
    },
  },
});
