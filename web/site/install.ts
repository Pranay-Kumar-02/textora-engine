import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/source-serif-4";
import { startMotion } from "../src/motion";
import "../src/styles.css";
import { addCopyButtons } from "./copy";
import { followLinks } from "./links";
import "./site.css";

startMotion();
followLinks();
addCopyButtons();
