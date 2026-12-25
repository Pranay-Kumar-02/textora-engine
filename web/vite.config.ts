import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: {
    // The Python package serves the app from here
    outDir: "../src/textora_engine/web/static",
    emptyOutDir: true,
    // The server's content security policy does not allow inlined fonts
    assetsInlineLimit: 0,
    // Three.js alone is over the default limit, and it loads separately from the app
    chunkSizeWarningLimit: 800,
  },
  server: { proxy: { "/v1": "http://127.0.0.1:8000" } },
});
