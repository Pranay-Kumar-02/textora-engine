import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/source-serif-4";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startMotion } from "./motion";
import "./styles.css";

startMotion();
createRoot(document.getElementById("root")!).render(<App />);
