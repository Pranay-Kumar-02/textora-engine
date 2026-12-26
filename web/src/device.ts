/** What the Android app adds to the page. A browser has none of it. */
interface TextoraAndroid {
  /** Ask where to keep a text file, and write it there. */
  save(name: string, type: string, text: string): void;
  /** Choose another computer. */
  connect(): void;
}

export const android = (window as { TextoraAndroid?: TextoraAndroid }).TextoraAndroid ?? null;

export async function saveFile(name: string, content: Blob): Promise<void> {
  if (android) return android.save(name, content.type.split(";")[0] || "text/plain", await content.text());
  const url = URL.createObjectURL(content);
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function copyText(text: string): Promise<void> {
  // The clipboard API only exists on https and localhost, and a phone opens Textora over the home network
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const field = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
  field.style.cssText = "position: fixed; top: 0; opacity: 0";
  const focused = document.activeElement as HTMLElement | null;
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  focused?.focus({ preventScroll: true });
  if (!copied) throw new Error("The browser didn't allow copying.");
}
