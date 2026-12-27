import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "../motion";
import type { Deck, DeckState } from "./scene";

/** The 3D tape machine. It is a picture of the progress that the page also gives in words. */
export function DeckView({ running, progress }: DeckState) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const deck = useRef<Deck | null>(null);
  const state = useRef<DeckState>({ running, progress });
  const [ready, setReady] = useState(false);
  state.current = { running, progress };

  useEffect(() => {
    const element = canvas.current!;
    let gone = false;
    let stop = () => {};
    // The machine keeps the browser busy while it is built, so the page and its buttons come first
    new Promise<void>((begin) => ("requestIdleCallback" in window ? requestIdleCallback(() => begin(), { timeout: 2000 }) : setTimeout(begin, 300)))
      .then(() => import("./scene"))
      .then(({ createDeck }) => {
        if (gone) return;
        const scene = createDeck(element, { still: reducedMotion(), onReady: () => setReady(true) });
        deck.current = scene;
        scene.set(state.current);
        const box = element.parentElement!;
        const size = new ResizeObserver(() => scene.resize(box.clientWidth, box.clientHeight));
        size.observe(box);
        const seen = new IntersectionObserver(([entry]) => scene.setVisible(entry!.isIntersecting));
        seen.observe(box);
        const point = (e: PointerEvent) => {
          if (e.pointerType === "mouse") scene.point((e.clientX / innerWidth) * 2 - 1, (e.clientY / innerHeight) * 2 - 1);
        };
        addEventListener("pointermove", point, { passive: true });
        stop = () => {
          size.disconnect();
          seen.disconnect();
          removeEventListener("pointermove", point);
          scene.dispose();
          deck.current = null;
        };
      })
      // Without WebGL the page works the same, just without the machine
      .catch((error: unknown) => console.warn("The 3D view is not available", error));
    return () => {
      gone = true;
      stop();
    };
  }, []);

  useEffect(() => deck.current?.set({ running, progress }), [running, progress]);

  return (
    <div className="deck" aria-hidden="true">
      <canvas ref={canvas} className={ready ? "is-ready" : undefined} />
    </div>
  );
}
