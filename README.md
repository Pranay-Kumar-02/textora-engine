# Textora

Turn videos into text, then read it, search it and ask it questions. Textora is free, open source, and runs on your own computer.

![The start page of Textora: a field for a YouTube link, a button for a video file, and a tape machine that shows the progress](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/home.webp)

## What you can do

- **Get the text** of a YouTube video or your own video file, as plain text or subtitles.
- **Read along**: click a sentence and the video plays from there.
- **Search all your videos** at once, by word or by meaning.
- **Ask a question** and get a short answer. Each sentence links to the moment it comes from.
- **See what is new** in a video compared with your others.
- **Get an order to watch them in**, with the reasons.
- **Compare then and now**: see where a later video goes against an earlier one.

| Ask your videos | Then vs now |
|:---:|:---:|
| ![A question about stretching, answered in one sentence that links to the moment 0:06](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/ask.webp) | ![Two quotes about remote work next to each other, from 2019 and 2021](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/then-vs-now.webp) |

The pictures show the real app with example talks written for it.

## Install

You need [Python](https://www.python.org/downloads/) 3.10 or newer, and about 500 MB of space.

**Windows**

```powershell
py -m pip install "textora-engine[app] @ https://github.com/Pranay-Kumar-02/textora-engine/releases/download/v0.1.0/textora_engine-0.1.0-py3-none-any.whl"
```

```powershell
py -m textora_engine app
```

**Mac and Linux**, with [pipx](https://pipx.pypa.io/stable/installation/)

```bash
pipx install "textora-engine[app] @ https://github.com/Pranay-Kumar-02/textora-engine/releases/download/v0.1.0/textora_engine-0.1.0-py3-none-any.whl"
textora app
```

Your browser opens with Textora. Paste a YouTube link or choose a video file. Your videos and texts stay in the folder `Textora` in your home folder.

## Private and offline

Your video files are processed on your own computer and never sent anywhere. There is no account and no paid service. Internet is needed only for:

- YouTube videos
- one download of each model: about 150 MB for speech, 135 MB for search by meaning, and 1.7 GB for answers and Then vs now. Textora downloads the last two only when you ask for them.

## Good to know

- Answers and comparisons come from a small model, so they can be wrong. Textora always shows the moments, so that you can check.
- Answers need about 2 GB of free memory, and up to 4 GB while the model starts.
- Version 0.1.0 does not tell who is speaking. The next version can, in your own video files, and you can correct it.
- YouTube can block a network for a while after many videos in a short time.
- Tested automatically on Windows and Linux. On Mac, only the installation is tested. The web app was checked in Chrome, not in Firefox or Safari.

## More

- [Using Textora](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/docs/guide.md): every feature and its limits
- [Commands, API and Python client](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/docs/api.md): for scripts, servers and datasets
- [How it works inside](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/docs/internals.md)
- [What changed in each version](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/CHANGELOG.md)
- [How to help](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/CONTRIBUTING.md) and [how to report a security problem](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/SECURITY.md)

## Thanks

Textora is built on [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [FFmpeg](https://ffmpeg.org), [FastAPI](https://fastapi.tiangolo.com), [Typer](https://typer.tiangolo.com), [Rich](https://github.com/Textualize/rich), [xxHash](https://github.com/Cyan4973/xxHash), [youtube-transcript-api](https://github.com/jdepoix/youtube-transcript-api), [Three.js](https://threejs.org), [GSAP](https://gsap.com), [Lenis](https://lenis.dev) and [Poly Haven](https://polyhaven.com). The models are [Whisper](https://github.com/openai/whisper), [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small), [Qwen3-1.7B](https://huggingface.co/Qwen/Qwen3-1.7B), [Nemotron 3 Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization) in the version of [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), and [WeSpeaker ResNet34](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34).

MIT license, see [LICENSE](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/LICENSE).
