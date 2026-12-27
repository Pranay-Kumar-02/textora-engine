# How to help

Bug reports, ideas and code are all welcome. Please be kind to each other.

## Report a problem

[Open an issue](https://github.com/Pranay-Kumar-02/textora-engine/issues/new/choose) and say what you did, what happened, and what you expected. The output of `textora doctor` helps. For a security problem, see [SECURITY.md](SECURITY.md) instead.

## Change the code

You need Python 3.10 or newer, Node.js 22 or newer, Git, and FFmpeg.

```bash
git clone https://github.com/Pranay-Kumar-02/textora-engine.git
cd textora-engine
pip install -e ".[app,dev]"
cd web && npm install && npm run build && cd ..
textora app
```

[web/README.md](web/README.md) describes the web app, and [docs/internals.md](docs/internals.md) the rest.

For a larger change, open an issue first, so that we can agree on it before you spend time.

Before you open a pull request:

- Run the tests: `python -m pytest tests --ignore=tests/test_e2e_real_world.py`. They need no internet. `python tests/test_e2e_real_world.py` also tries real YouTube videos.
- Add a test that fails without your change.
- If you changed the web app, run `npm run build` and `npm test` in `web/` and look at the page at phone size too.
- Keep one topic in one pull request.

What Textora promises, and a change should keep:

- It is free, needs no paid service, and works offline after the models are downloaded.
- No model is downloaded without a click or a command.
- What a model guessed is shown as a guess, with the moment to check.

## Publish a version

1. Set the version in `src/textora_engine/__init__.py`, in the install commands in `README.md` and `web/install/index.html`, and add its section to `CHANGELOG.md`.
2. Merge that to `main` and wait for the checks.
3. Push the tag: `git tag v0.2.0 && git push origin v0.2.0`. The release workflow builds the package, tries it on Windows, Mac and Linux, and creates the release.

The Android app is part of a release when the repository variable `PUBLISH_ANDROID` is `true`. It is signed with the key in the secrets `ANDROID_KEYSTORE_BASE64` and `ANDROID_KEYSTORE_PASSWORD`. Keep a copy of that key: without it, phones refuse every later update.

The website is published from `main` when the repository variable `PUBLISH_WEBSITE` is `true` and GitHub Pages is set to GitHub Actions.

To also publish on PyPI, add this repository there as a trusted publisher (workflow `release.yml`, environment `pypi`), then set the repository variable `PUBLISH_TO_PYPI` to `true`.
