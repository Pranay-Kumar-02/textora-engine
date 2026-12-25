import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import "lenis/dist/lenis.css";

gsap.registerPlugin(ScrollTrigger);

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

let lenis: Lenis | null = null;

/** One clock for everything that moves: GSAP's ticker drives the smooth scroll and the 3D scene. */
export function startMotion(): void {
  if (lenis || reducedMotion()) return;
  lenis = new Lenis();
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.lagSmoothing(0);
  gsap.ticker.add((time) => lenis?.raf(time * 1000));
}

export function scrollTo(target: HTMLElement | number, immediate = false): void {
  if (lenis) {
    // It measures the page a moment after it grows, and would stop at the old end until then
    lenis.resize();
    lenis.scrollTo(target, { immediate, offset: typeof target === "number" ? 0 : -innerHeight / 3 });
  }
  else if (typeof target === "number") window.scrollTo(0, target);
  else target.scrollIntoView({ block: "center" });
}

export const inView = (element: HTMLElement) => {
  const { top, bottom } = element.getBoundingClientRect();
  return bottom > 0 && top < innerHeight;
};
