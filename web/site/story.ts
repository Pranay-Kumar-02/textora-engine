import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { loadDeck } from "../src/deck/load";
import type { Shot } from "../src/deck/scene";
import { clock } from "../src/format";
import { reducedMotion } from "../src/motion";
import { transcript } from "./sample";

/** One shot for each part of the story: the machine, its heads, the paper, and everything at once. */
const WIDE: Shot[] = [
  { x: 0, y: 0.1, zoom: 0.8, yaw: -0.36, pitch: -0.08, shiftX: 0.2, shiftY: 0, share: 0 },
  { x: 0, y: -0.68, zoom: 2.2, yaw: 0.34, pitch: -0.2, shiftX: 0.22, shiftY: 0, share: 0.3 },
  { x: 0, y: 3.5, zoom: 1.45, yaw: -0.16, pitch: 0, shiftX: 0.21, shiftY: 0, share: 0.8 },
  { x: 0, y: 1.6, zoom: 0.55, yaw: -0.42, pitch: -0.04, shiftX: 0.21, shiftY: 0, share: 1 },
];
/** Must match the same condition in site.css. */
const UPRIGHT = "(max-width: 56rem) and (max-aspect-ratio: 1)";
const BESIDE = "(min-width: 56.01rem), (min-aspect-ratio: 1001/1000)";
/** On an upright phone or tablet the machine is above the words instead of next to them. */
const NARROW: Shot[] = WIDE.map((shot, i) => ({
  ...shot, shiftX: 0, shiftY: -0.2, zoom: [1, 2.1, 1.25, 1.05][i]!, yaw: shot.yaw * 0.7,
}));

export async function showStory(root: HTMLElement): Promise<void> {
  const canvas = root.querySelector("canvas")!;
  const stage = canvas.parentElement!;
  const beats = [...root.querySelectorAll<HTMLElement>(".beat")];
  const still = reducedMotion();

  try {
    // The paper is drawn once, so its fonts must be there first
    const [{ createDeck }] = await Promise.all([loadDeck(), document.fonts.load("560 52px 'Source Serif 4 Variable'"), document.fonts.load("600 38px 'Archivo Variable'")]);
    const narrow = matchMedia(UPRIGHT);
    const shot = { ...(narrow.matches ? NARROW : WIDE)[0]! };
    const deck = createDeck(canvas, {
      still,
      onReady: () => canvas.classList.add("is-ready"),
      minPixelRatio: 1.25,
      paper: transcript.segments.map(({ start, text }) => ({ time: clock(start), text })),
      shot,
    });
    deck.set({ running: true, progress: null });

    new ResizeObserver(() => deck.resize(stage.clientWidth, stage.clientHeight)).observe(stage);
    new IntersectionObserver(([entry]) => deck.setVisible(entry!.isIntersecting)).observe(stage);
    if (!still) {
      addEventListener("pointermove", (e) => {
        if (e.pointerType === "mouse") deck.point((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
      }, { passive: true });
    }

    const media = gsap.matchMedia();
    const direct = (shots: Shot[]) => {
      Object.assign(shot, shots[0]);
      deck.direct(shot);
      if (still) {
        // No camera moves: each part of the story simply has its own picture
        for (const [i, beat] of beats.entries()) {
          ScrollTrigger.create({
            trigger: beat, start: "top center", end: "bottom center",
            onToggle: ({ isActive }) => {
              if (!isActive) return;
              stage.style.setProperty("--veil", i === 1 ? "1" : "0");
              deck.direct(Object.assign(shot, shots[i]));
            },
          });
        }
        return;
      }
      const film = gsap.timeline({
        defaults: { ease: "sine.inOut", duration: 1 },
        scrollTrigger: { trigger: root, start: "top top", end: "bottom bottom", scrub: 0.6 },
        onUpdate: () => deck.direct(shot),
      });
      // Each shot is held while its words are in the middle of the screen
      // Words over the machine need a dark ground, which only the close-up lacks
      film.fromTo(stage, { "--veil": 0 }, { "--veil": 1, duration: 0.6 }, 0.2).to(stage, { "--veil": 0, duration: 0.5 }, 1.2);
      let at = 0;
      for (const next of shots.slice(1)) {
        film.to(shot, { ...next, duration: 0.8 }, at);
        at += 1;
      }
    };
    media.add(BESIDE, () => direct(WIDE));
    media.add(UPRIGHT, () => direct(NARROW));
  } catch (error) {
    // Without WebGL the page says the same in words
    console.warn("The 3D view is not available", error);
  }
}
