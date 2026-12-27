/** On the public website a file can be chosen or dropped right on the front page. The app then opens with it. */
export function beginHere(root: HTMLElement): void {
  const picker = root.querySelector("input")!;
  const button = root.querySelector("button")!;
  const note = document.querySelector<HTMLElement>("#begin-note")!;
  const usual = note.textContent;
  const label = button.textContent;

  const open = async (files: File[]) => {
    if (!files.length || button.disabled) return;
    button.disabled = true;
    button.textContent = "Opening";
    try {
      const { api } = await import("../src/api");
      const saved = JSON.parse(localStorage.getItem("textora.browser-settings") ?? "{}") as { language?: string; stt_model?: string; translate?: boolean };
      const { upload_extensions: known } = await api.session();
      const jobs = [];
      for (const file of files) {
        const dot = file.name.lastIndexOf(".");
        if (!known.includes(file.name.slice(dot).toLowerCase())) throw new Error(`Textora can't open ${file.name}. Use a video, a sound file, or subtitles in SRT or VTT.`);
        const id = await api.upload(file, () => undefined, new AbortController().signal);
        jobs.push(await api.submit(id, { language: saved.language ?? "auto", stt_model: saved.stt_model || "quick", translate: saved.translate ?? false }, file.name.slice(0, dot).slice(0, 200) || undefined));
      }
      location.href = jobs.length === 1 ? `app/#/v/${jobs[0]!.id}` : "app/";
    } catch (error) {
      note.textContent = (error as Error).message;
      note.classList.add("error");
      note.setAttribute("role", "alert");
      button.disabled = false;
      button.textContent = label;
    }
  };

  button.addEventListener("click", () => picker.click());
  picker.addEventListener("change", () => { const files = [...picker.files!]; picker.value = ""; void open(files); });

  const drop = Object.assign(document.createElement("div"), { className: "drop", hidden: true });
  document.body.append(drop);
  let depth = 0;
  const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
  const show = (on: boolean) => { drop.hidden = !on; if (!note.classList.contains("error")) note.textContent = on ? "Drop it anywhere" : usual; };
  addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; show(true); } });
  addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; show(false); } });
  addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    show(false);
    void open([...e.dataTransfer!.files]);
  });
}
