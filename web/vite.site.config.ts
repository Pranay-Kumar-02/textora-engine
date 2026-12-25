import { defineConfig } from "vite";

/** The public website. It is static, so any web host can serve it, also from a subdirectory. */
export default defineConfig({
  root: "site",
  base: "./",
  publicDir: "../public",
  build: { outDir: "../dist-site", emptyOutDir: true, chunkSizeWarningLimit: 800 },
  server: { port: 8140, strictPort: true },
});
