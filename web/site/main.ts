import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/source-serif-4";
import { scrollTo, startMotion } from "../src/motion";
import "../src/styles.css";
import { showSample } from "./sample";
import { showStory } from "./story";
import "./site.css";

startMotion();
showSample(document.querySelector(".sample")!);
void showStory(document.querySelector(".story")!);

// Links within the page use the same smooth scroll as everything else
for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]:not(.skip)')) {
  link.addEventListener("click", (event) => {
    const target = document.querySelector<HTMLElement>(link.hash);
    if (!target) return;
    event.preventDefault();
    history.pushState(null, "", link.hash);
    scrollTo(link.hash === "#top" ? 0 : target.getBoundingClientRect().top + scrollY - 24);
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  });
}

for (const block of document.querySelectorAll<HTMLElement>(".steps pre, .way pre")) {
  const button = Object.assign(document.createElement("button"), { type: "button", className: "copy", textContent: "Copy" });
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(block.textContent!);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Select it to copy";
    }
    setTimeout(() => { button.textContent = "Copy"; }, 2000);
  });
  const wrap = Object.assign(document.createElement("div"), { className: "copyable" });
  block.replaceWith(wrap);
  wrap.append(block, button);
}
