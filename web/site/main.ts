import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/source-serif-4";
import { startMotion } from "../src/motion";
import "../src/styles.css";
import { beginHere } from "./begin";
import { addCopyButtons } from "./copy";
import { followLinks } from "./links";
import { showSample } from "./sample";
import { showStory } from "./story";
import "./site.css";

startMotion();
followLinks();
showSample(document.querySelector(".sample")!);
void showStory(document.querySelector(".story")!);

addCopyButtons();
const begin = document.querySelector<HTMLElement>(".begin");
if (begin) beginHere(begin);
// Ready before the app is opened, see src/local/offline.js
if (import.meta.env.MODE === "public" && import.meta.env.PROD) void navigator.serviceWorker?.register(new URL("./sw.js", location.href))
  .then(() => navigator.serviceWorker.ready).then((r) => r.active?.postMessage("keep site")).catch(() => undefined);
