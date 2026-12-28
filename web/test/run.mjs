// Bundles the tests, because Node alone can't follow the imports of the app
import { readdir } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { rolldown } from "rolldown";
for (const file of (await readdir("test")).filter((name) => name.endsWith(".test.ts"))) {
  const bundle = await rolldown({ input: `test/${file}`, platform: "node", resolve: { alias: { "#engine": "./test/no-engine.ts" } } });
  const out = `node_modules/.tests/${file.replace(".ts", ".mjs")}`;
  await bundle.write({ file: out, codeSplitting: false });
  await import(pathToFileURL(out).href);
}
