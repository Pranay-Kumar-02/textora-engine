import { clock, paragraphs } from "../src/format";
import json from "./sample/talk.json?raw";
import srt from "./sample/talk.srt?raw";
import txt from "./sample/talk.txt?raw";
import vtt from "./sample/talk.vtt?raw";
import type { Transcript } from "../src/api";

export const transcript = JSON.parse(json) as Transcript;
const files: Record<string, string> = { txt, srt, vtt, json };

/** The example transcript: search it, or look at the files Textora makes. */
export function showSample(root: HTMLElement): void {
  const view = root.querySelector<HTMLElement>(".sample-view")!;
  const find = root.querySelector<HTMLInputElement>("input")!;
  const count = root.querySelector("output")!;
  const buttons = [...root.querySelectorAll<HTMLButtonElement>("[data-format]")];
  let format = "read";

  const marked = (text: string): (string | HTMLElement)[] => {
    const needle = find.value.trim();
    if (!needle) return [text];
    const pattern = new RegExp(`(${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
    return text.split(pattern).map((part, i) => {
      if (i % 2 === 0) return part;
      const mark = document.createElement("mark");
      mark.textContent = part;
      return mark;
    });
  };

  const draw = () => {
    if (format === "read") {
      const list = Object.assign(document.createElement("ol"), { className: "text" });
      for (const { start, text } of paragraphs(transcript.segments)) {
        const item = document.createElement("li");
        const time = Object.assign(document.createElement("span"), { className: "at", textContent: clock(start) });
        const body = document.createElement("p");
        body.append(...marked(text));
        item.append(time, body);
        list.append(item);
      }
      view.replaceChildren(list);
    } else {
      const block = document.createElement("pre");
      block.append(...marked(files[format]!));
      view.replaceChildren(block);
    }
    const matches = view.querySelectorAll("mark");
    count.textContent = !find.value.trim() ? "" : matches.length ? `${matches.length} found` : "Not found";
    const first = matches[0];
    if (first) view.scrollTop += first.getBoundingClientRect().top - view.getBoundingClientRect().top - view.clientHeight / 3;
  };

  find.addEventListener("input", draw);
  for (const button of buttons) {
    button.addEventListener("click", () => {
      format = button.dataset.format!;
      for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
      view.scrollTop = 0;
      draw();
    });
  }
  draw();
}
