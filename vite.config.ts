import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// Builds the editor app into dist/editor, served by the Worker at /editor/.
export default defineConfig({
  root: path.resolve(import.meta.dirname, "app"),
  base: "/editor/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/editor"),
    emptyOutDir: true,
  },
  server: {
    port: 8790,
    // With `wrangler dev` running on 8787, the API and sign-in go through it.
    proxy: { "/api": "http://127.0.0.1:8787", "/auth": "http://127.0.0.1:8787" },
  },
});
