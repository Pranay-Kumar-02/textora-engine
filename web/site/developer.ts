import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/source-serif-4";
import gsap from "gsap";
import { loadDeck } from "../src/deck/load";
import type { Shot } from "../src/deck/scene";
import { reducedMotion, startMotion } from "../src/motion";
import "../src/styles.css";
import { followLinks } from "./links";
import "./site.css";
import "./developer.css";

const EMAIL = "vonamala.pranay@gmail.com";

/** What the machine prints. The page says the same in words. */
const STORY = [
  { time: "Name", text: "Pranay Kumar Vonamala" },
  { time: "From", text: "Hyderabad, India" },
  { time: "2024", text: "Started a B.Tech at VIT Vellore, in Computer Science and Information Security." },
  { time: "Work", text: "AI intern at Infosys Springboard, and intern at 10X Technologies." },
  { time: "Made", text: "Textora, Sentinel AI, FluxV2X, Trafiora, Veyra, SupportFlow AI and Spendly." },
  { time: "Likes", text: "Systems that explain themselves and are honest about what they know." },
  { time: "Next", text: "Say hello, further down this page." },
];

startMotion();
followLinks();
void printStory(document.querySelector(".me-machine")!);

async function printStory(stage: HTMLElement): Promise<void> {
  const canvas = stage.querySelector("canvas")!;
  const still = reducedMotion();
  try {
    // The paper is drawn once, so its fonts must be there first
    const [{ createDeck }] = await Promise.all([loadDeck(), document.fonts.load("560 52px 'Source Serif 4 Variable'"), document.fonts.load("600 38px 'Archivo Variable'")]);
    // Only as much paper as there are words. The camera ends close enough to read them
    const readable: Shot = { x: 0, y: 3.4, zoom: 1.5, yaw: -0.08, pitch: 0, shiftX: 0, shiftY: 0, share: 0.82 };
    const shot: Shot = still ? { ...readable } : { ...readable, y: 0.35, zoom: 0.85, yaw: -0.36, share: 0.03 };
    const deck = createDeck(canvas, {
      still,
      paper: STORY,
      printSize: 1.3,
      minPixelRatio: 2,
      shot,
      onReady: () => {
        canvas.classList.add("is-ready");
        if (still) return;
        gsap.to(shot, {
          ...readable, duration: 5, delay: 0.6, ease: "power2.inOut",
          onUpdate: () => deck.direct(shot),
          onComplete: () => deck.set({ running: false, progress: null }),
        });
      },
    });
    deck.set({ running: !still, progress: null });
    new ResizeObserver(() => deck.resize(stage.clientWidth, stage.clientHeight)).observe(stage);
    new IntersectionObserver(([entry]) => deck.setVisible(entry!.isIntersecting)).observe(stage);
    addEventListener("pointermove", (e) => {
      if (e.pointerType === "mouse") deck.point((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
    }, { passive: true });
  } catch (error) {
    // Without WebGL the page says the same in words
    console.warn("The 3D view is not available", error);
  }
}

const form = document.querySelector<HTMLFormElement>(".write")!;
form.addEventListener("submit", (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const part = (name: string) => encodeURIComponent(String(data.get(name)).trim());
  location.href = `mailto:${EMAIL}?subject=${part("subject")}&body=${part("message")}`;
  form.querySelector(".write-note")!.textContent = `If no email app opened, write to ${EMAIL}.`;
});
