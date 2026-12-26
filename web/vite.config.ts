import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Textora is one website: the front page at /, the app at /app/, and the developer's page at /developer/.
 * A public copy (--mode public) leaves out the app, because the app needs Textora running on a computer.
 * In the pages, <!--app--> ... <!--/app--> is for the first, and <!--public--> ... <!--/public--> for the second.
 */
const frontPage = (kind: "app" | "public"): Plugin => ({
  name: "textora-front-page",
  transformIndexHtml: {
    order: "pre",
    handler: (html) => {
      const other = kind === "app" ? "public" : "app";
      return html.replace(new RegExp(`<!--${other}-->[\\s\\S]*?<!--/${other}-->`, "g"), "").replace(new RegExp(`<!--/?${kind}-->`, "g"), "");
    },
  },
});

export default defineConfig(({ mode }) => {
  const isPublic = mode === "public";
  return {
    plugins: [react(), frontPage(isPublic ? "public" : "app")],
    // Relative paths let a web host serve the public copy from a subdirectory
    base: isPublic ? "./" : "/",
    build: {
      // The Python package serves the website from here
      outDir: isPublic ? "dist-site" : "../src/textora_engine/web/static",
      emptyOutDir: true,
      rolldownOptions: { input: isPublic ? ["index.html", "404.html", "developer/index.html"] : ["index.html", "404.html", "app/index.html", "developer/index.html"] },
      // The server's content security policy does not allow inlined fonts
      assetsInlineLimit: 0,
      // Three.js alone is over the default limit, and it loads separately from the app
      chunkSizeWarningLimit: 800,
    },
    server: { proxy: { "/v1": "http://127.0.0.1:8000" } },
  };
});
