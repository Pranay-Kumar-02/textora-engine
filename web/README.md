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

`npm run build:site` writes a public copy of the front page and the developer page to `dist-site/`, which any web host can serve, also from a subdirectory. It has install steps in place of the app, because the app needs Textora running on a computer. `npm run site` shows it with live reload at http://localhost:8140. The parts that differ are marked in `index.html`.

The example in `site/sample/` is real output of `textora-engine`.

## Credits

The lighting (`studio_small_09`) and the walnut texture (`black_walnut_veneer_02`) are from [Poly Haven](https://polyhaven.com), CC0. The fonts are [Archivo](https://github.com/Omnibus-Type/Archivo) and [Source Serif 4](https://github.com/adobe-fonts/source-serif), SIL Open Font License.
