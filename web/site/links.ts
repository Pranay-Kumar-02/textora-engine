import { scrollTo } from "../src/motion";

/** Links within a page use the same smooth scroll as everything else. */
export function followLinks(): void {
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
}
