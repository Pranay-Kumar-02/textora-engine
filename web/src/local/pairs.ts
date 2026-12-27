/**
 * The translation models that were tried and work, each at a fixed version. Try a new one with several sentences before it is
 * added: some of the compressed models invent words, and the ones for several languages mix them up.
 */
export const PAIRS: Record<string, string> = {
  "en-de": "1ca130c44c4c5441ef16d48aae521a424ab644f7",
  "en-es": "4b002a4c7edd54a7ced58877258b87f7efd3f892",
  "en-fr": "28726206f80896b90035bd99cccd5cc1e151f916",
  "en-nl": "c3a0541231a7329b4492809fc2bd7ab7d2ceb0bc",
};

const from = new Set(Object.keys(PAIRS).map((p) => p.split("-")[0]!));
const to = new Set(Object.keys(PAIRS).map((p) => p.split("-")[1]!));
/** Languages a text can be translated to. */
export const targetsOf = (language: string): string[] =>
  !from.has(language) ? [] : [...to].filter((code) => code !== language && (language === "en" || code === "en" || PAIRS[`en-${code}`]));
/** How many models that takes. */
export const modelsFor = (language: string, target: string): string[] => (PAIRS[`${language}-${target}`] ? [`${language}-${target}`] : [`${language}-en`, `en-${target}`]);
export const SOURCES = [...from];
