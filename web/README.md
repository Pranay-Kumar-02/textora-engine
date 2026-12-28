# Textora website

The website that `textora-engine serve` shows in the browser: React and TypeScript, Three.js for the tape machine, GSAP and Lenis for motion.

## Build it

Needs Node.js 22 or newer.

```bash
cd web
npm install
npm run build
```

The build goes to `src/textora_engine/web/static`, where the server finds it. Python packages and the Docker image include it.

## Work on it

Run the server in one terminal, and the website with live reload in another:

```bash
textora-engine serve --no-auth
cd web && npm run dev
```

## Pages

It is one website. `index.html` and `site/` are the front page at `/`, and `app/index.html` and `src/` are the app at `/app/`. `developer/index.html` is the page about the developer at `/developer/`. They share the tape machine, colors, and fonts. After the first visit, `public/enter.js` sends people from the front page to the app; **About Textora** in the app leads back.

`npm run build:site` writes the public website to `dist-site/`, which any web host can serve, also from a subdirectory. `npm run site` shows it with live reload at http://localhost:8140. It has the same app, but the visitor's browser does the work instead of a server, and `install/index.html` tells how to run Textora on a computer. The parts that differ are marked in `index.html`.

## Two engines

The views only talk to `api` in `src/api.ts`. The `#engine` alias in `vite.config.ts` decides what is behind it:

- `src/server.ts` asks the Textora server.
- `src/local/engine.ts` works in the browser. English is recognized in `quick.worker.ts` with Parakeet on several processor cores, which browsers allow because `offline.js` adds the headers for it. "Accurate" uses a larger Parakeet for 25 languages in `strong.worker.ts`, with its largest part on the graphics chip in `ears.worker.ts`. Which language is spoken, and 74 other languages, come from TinyASR in `tinyasr/`, a folder under the GPL with its own README. The remaining languages and the more accurate choices use `speech.worker.ts` with Whisper through [Transformers.js](https://github.com/huggingface/transformers.js), on the graphics chip where the browser allows it. [Mediabunny](https://github.com/Vanilagy/mediabunny) reads and writes the media files, and everything is kept in IndexedDB. `local` holds what only this version can do, such as editing.

| File | What it does |
|:---|:---|
| `voices.ts`, `voices.worker.ts` | Who is speaking. A port of `src/textora_engine/diarization/voices.py`, so change both together |
| `meaning.ts`, `understand.ts` | Search by meaning, and chapters. The passages follow `src/textora_engine/search/text.py` |
| `translate.ts`, `pairs.ts` | Translation. Only language pairs whose model was tried are listed |
| `phrases.ts` | Names and words to expect: a head start while Parakeet writes, and a careful correction after every model |
| `codecs.ts`, `writes.ts` | Readers for sound that a browser can't open, and a writer for AAC. Loaded only where they are needed |
| `offline.js` | The service worker. The build adds the list of files |

`npm test` checks the text, subtitle, editing and search logic of the browser version.

The example in `site/sample/` is real output of `textora-engine`.

## Credits

The lighting (`studio_small_09`) and the walnut texture (`black_walnut_veneer_02`) are from [Poly Haven](https://polyhaven.com), CC0. The fonts are [Archivo](https://github.com/Omnibus-Type/Archivo) and [Source Serif 4](https://github.com/adobe-fonts/source-serif), SIL Open Font License.
