import { copyText } from "../src/device";

export function addCopyButtons(): void {
  for (const block of document.querySelectorAll<HTMLElement>(".steps pre, .way pre")) {
    const button = Object.assign(document.createElement("button"), { type: "button", className: "copy", textContent: "Copy" });
    button.addEventListener("click", async () => {
      try {
        await copyText(block.textContent!);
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
}
