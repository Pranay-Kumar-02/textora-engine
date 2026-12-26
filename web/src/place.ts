import { scrollTo } from "./motion";

/** Going back returns to the place that was left. Browsers try it before the content is there, and end at the top. */
let timer = 0;
let stop = () => {};

function save(): void {
  clearTimeout(timer);
  const y = Math.round(scrollY);
  if ((history.state?.y ?? 0) !== y) history.replaceState({ ...history.state, y }, "");
}

/** Goes to the place kept with this entry of the history, or to the top. Waits for the page to grow, until someone scrolls. */
export function returnToPlace(): void {
  clearTimeout(timer);
  stop();
  const y: number = history.state?.y ?? 0;
  scrollTo(y, true);
  if (!y) return;
  const done = new AbortController();
  const grown = new ResizeObserver(() => {
    scrollTo(y, true);
    if (document.documentElement.scrollHeight - innerHeight >= y) stop();
  });
  const giveUp = window.setTimeout(() => stop(), 10_000);
  stop = () => {
    grown.disconnect();
    clearTimeout(giveUp);
    done.abort();
    stop = () => {};
  };
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) addEventListener(event, () => stop(), { signal: done.signal, passive: true });
  grown.observe(document.body);
}

export function keepPlace(): void {
  history.scrollRestoration = "manual";
  // Browsers limit how often the history may change, so not on every scroll event
  addEventListener("scroll", () => {
    clearTimeout(timer);
    timer = window.setTimeout(save, 150);
  }, { passive: true });
  // A scroll just before leaving must neither get lost nor end up in the next entry
  addEventListener("click", save, { capture: true });
  addEventListener("pagehide", save);
  addEventListener("popstate", () => clearTimeout(timer));
}
