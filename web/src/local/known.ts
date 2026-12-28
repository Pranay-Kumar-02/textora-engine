/** Which model knows which language, and what they all listen to: samples for each second, on one channel. */

export const RATE = 16000;

/** The models for languages other than English, about 30 to 40 MB each. [our code, the model's own code where it differs] */
const FILES: Record<string, string> = {
  "am": "am", "ar": "ar", "be": "be", "bg-sr-hr-bs-sl-mk": "bg sr hr bs sl mk", "bn": "bn", "el": "el", "en-es-it-pt": "es it pt", "en-km": "km", "en-ru-uk": "ru uk",
  "fa": "fa", "fr-de": "fr de", "gu-bn-pa-si-or-as": "gu pa si or as", "he": "he", "hi-mr-ur": "hi mr ur", "hu-fi-et": "hu fi et", "id-ms": "id ms", "ja": "ja",
  "ka-hy": "ka hy", "kk-ky": "kk ky", "ko": "ko", "ku": "kmr ckb", "lt-lv": "lt lv", "mn": "mn", "my": "my", "nl-sv-no-da-is-af": "nl sv no nn da is af",
  "pl-cs-sk": "pl cs sk", "ro-sq": "ro sq", "ta-te-kn-ml": "ta te kn ml", "tg": "tg", "th-lo": "th lo", "tk": "tk", "tr-az": "tr az", "tt-ba": "tt ba", "uz": "uz",
  "vi": "vi", "yue": "yue", "zh": "zh",
};
/** Where the model calls a language or its spelling differently. */
const CALLED: Record<string, string> = { zh: "zh-Hans", no: "no-Bokmål", nn: "no-Nynorsk", kmr: "ku-Kurmanji", ckb: "ku-Sorani", uz: "uz-Latn" };

export const SMALL = new Map(Object.entries(FILES).flatMap(([file, codes]) => codes.split(" ").map((code) => [code, { file, called: CALLED[code] ?? code }] as const)));

/** The language finder has names of its own for a few. */
export const ourCode = (found: string): string | null => (found === "other" ? null : Object.entries(CALLED).find(([, called]) => called === found)?.[0] ?? found);

/** The languages of the large Parakeet, English among them. */
export const STRONG = new Set("bg cs da de el en es et fi fr hr hu it lt lv mt nl pl pt ro ru sk sl sv uk".split(" "));

/** Every language that Whisper was trained on. */
export const WHISPER = new Set("af am ar as az ba be bg bn bo br bs ca cs cy da de el en es et eu fa fi fo fr gl gu ha haw he hi hr ht hu hy id is it ja jw ka kk km kn ko la lb ln lo lt lv mg mi mk ml mn mr ms mt my ne nl nn no oc pa pl ps pt ro ru sa sd si sk sl sn so sq sr su sv sw ta te tg th tk tl tr tt uk ur uz vi yi yo zh".split(" "));
