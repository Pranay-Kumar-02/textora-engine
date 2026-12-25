# Textora web app

The app that `textora-engine serve` shows in the browser: React and TypeScript, Three.js for the tape machine, GSAP and Lenis for motion.

## Build it

Needs Node.js 22 or newer.

```bash
cd web
npm install
npm run build
```

The build goes to `src/textora_engine/web/static`, where the server finds it. Python packages and the Docker image include it.

## Work on it

Run the server in one terminal, and the app with live reload in another:

```bash
textora-engine serve --no-auth
cd web && npm run dev
```

## The website

`site/` is the public page that presents Textora. It shares the tape machine, colors, and fonts with the app. `npm run site` shows it with live reload at http://localhost:8140, and `npm run build:site` writes static files to `dist-site/` that any web host can serve. The example in `site/sample/` is real output of `textora-engine`.

## Credits

The lighting (`studio_small_09`) and the walnut texture (`black_walnut_veneer_02`) are from [Poly Haven](https://polyhaven.com), CC0. The fonts are [Archivo](https://github.com/Omnibus-Type/Archivo) and [Source Serif 4](https://github.com/adobe-fonts/source-serif), SIL Open Font License.
