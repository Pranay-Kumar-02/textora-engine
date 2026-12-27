import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

/**
 * Textora is one website: the front page at /, the app at /app/, and the developer's page at /developer/.
 * In the public copy (--mode public) the app does its work inside the visitor's browser (src/local), and /install/ tells how to
 * run Textora on a computer.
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

/** The public copy opens without internet, and can be put on the home screen. Runs last, when all files are written. */
const offline = (): Plugin => ({
  name: "textora-offline",
  writeBundle: {
    order: "post",
    sequential: true,
    handler({ dir }) {
      const files = readdirSync(dir!, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== "sw.js" && f.name !== "404.html")
        .map((f) => join(f.parentPath, f.name).slice(dir!.length + 1).replaceAll("\\", "/"));
      const worker = readFileSync(fileURLToPath(new URL("./src/local/offline.js", import.meta.url)), "utf8");
      writeFileSync(join(dir!, "sw.js"), worker.replace("/*files*/[]", JSON.stringify(files)));
      writeFileSync(join(dir!, "textora.webmanifest"), JSON.stringify({
        name: "Textora", short_name: "Textora", description: "Turns video and sound into text, on your own device.", start_url: "./app/", scope: "./",
        display: "standalone", background_color: "#1c2224", theme_color: "#1c2224", icons: [{ src: "./icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
      }));
    },
  },
});

export default defineConfig(({ mode }) => {
  const isPublic = mode === "public";
  return {
    plugins: [react(), frontPage(isPublic ? "public" : "app"), ...(isPublic ? [offline()] : [])],
    // Relative paths let a web host serve the public copy from a subdirectory
    base: isPublic ? "./" : "/",
    // The app asks a server on the visitor's computer, or does the work inside the browser
    resolve: { alias: { "#engine": fileURLToPath(new URL(isPublic ? "./src/local/engine.ts" : "./src/server.ts", import.meta.url)) } },
    worker: { format: "es" },
    build: {
      // The Python package serves the website from here
      outDir: isPublic ? "dist-site" : "../src/textora_engine/web/static",
      emptyOutDir: true,
      rolldownOptions: { input: isPublic ? ["index.html", "404.html", "app/index.html", "developer/index.html", "install/index.html"] : ["index.html", "404.html", "app/index.html", "developer/index.html"] },
      // The server's content security policy does not allow inlined fonts
      assetsInlineLimit: 0,
      // Three.js alone is over the default limit, and it loads separately from the app
      chunkSizeWarningLimit: 800,
    },
    server: { proxy: { "/v1": "http://127.0.0.1:8000" } },
  };
});
