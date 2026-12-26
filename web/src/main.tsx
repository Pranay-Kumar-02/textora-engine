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
startMotion();
keepPlace();
createRoot(document.getElementById("root")!).render(<App />);
