import studioLight from "./assets/studio_small_09_512.hdr?url";
import walnutColor from "./assets/walnut_diff.webp";
import walnutRoughness from "./assets/walnut_rough.webp";

/** Gets the machine's code, light and wood at the same time. Otherwise the last two only start once the code is there. */
export function loadDeck(): Promise<typeof import("./scene")> {
  for (const [href, as] of [[studioLight, "fetch"], [walnutColor, "image"], [walnutRoughness, "image"]] as const) {
    document.head.append(Object.assign(document.createElement("link"), { rel: "preload", as, href, crossOrigin: "anonymous" }));
  }
  return import("./scene");
}
