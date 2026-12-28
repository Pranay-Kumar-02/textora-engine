import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/source-serif-4";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startMotion } from "./motion";
import { keepPlace } from "./place";
import "./styles.css";

try {
  // From now on the address of the website opens the app (see public/enter.js)
  localStorage.setItem("textora-used", "1");
} catch {
  // Without storage the front page is shown first each time
}
if (import.meta.env.MODE === "public" && import.meta.env.PROD) {
  // The app is always one folder below the website
  void navigator.serviceWorker?.register(new URL("../sw.js", new URL("./", location.href))).then(async () => {
    const { active } = await navigator.serviceWorker.ready;
    // The first page came without the headers that let the engine use all cores. Get it again, unless somebody already uses it
    if (!crossOriginIsolated && navigator.userActivation?.hasBeenActive === false && !sessionStorage.getItem("textora-again")) {
      sessionStorage.setItem("textora-again", "1");
      location.reload();
    } else active?.postMessage("keep site");
  }).catch(() => undefined);
  document.head.append(Object.assign(document.createElement("link"), { rel: "manifest", href: "../textora.webmanifest" }));
}
startMotion();
keepPlace();
createRoot(document.getElementById("root")!).render(<App />);
