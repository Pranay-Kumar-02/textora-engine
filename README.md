# Textora

**Read what your videos say.** Textora turns YouTube links and video files into text that you can read, search, and ask questions about. It is free, open source, and runs on your own computer.

**[Visit the website](https://pranay-kumar-02.github.io/textora-engine/)** · [Install](#install) · [Android app](https://github.com/Pranay-Kumar-02/textora-engine/releases/latest) · [Guide](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/docs/guide.md)

[![Latest release](https://img.shields.io/github/v/release/Pranay-Kumar-02/textora-engine?color=c98a2b)](https://github.com/Pranay-Kumar-02/textora-engine/releases/latest) [![Tests](https://github.com/Pranay-Kumar-02/textora-engine/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Pranay-Kumar-02/textora-engine/actions/workflows/ci.yml) [![MIT license](https://img.shields.io/badge/license-MIT-4a5a5e)](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/LICENSE)

[![The Textora website: the words "Read what your videos say" next to a realistic 3D tape machine](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/website.webp)](https://pranay-kumar-02.github.io/textora-engine/)

## Why it exists

A lot of what we learn is locked inside videos. You remember that someone explained it, but not in which video or at which minute, so you watch it all again. Textora makes your videos as easy to use as a page of text: find the sentence, click it, and you are at that moment.

## What makes it different

- **It works across all your videos.** Search them, ask them, and compare them with each other, instead of keeping one text file for each video.
- **It shows where everything comes from.** Answers, comparisons and suggestions link to the exact moment, so you can check them.
- **Your files stay with you.** Speech recognition, search and answers run on your own computer. No account, no subscription, no paid service.
- **It works offline.** After the downloads, your own videos need no internet.

## How it works

| 1. It listens | 2. It writes | 3. You use it |
|:---:|:---:|:---:|
| ![Close-up of the 3D tape machine and its recording heads](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/listen.webp) | ![A transcript with times, printed on paper by the 3D tape machine](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/write.webp) | ![The whole 3D tape machine with the finished transcript](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/read.webp) |
| A speech model on your computer listens to the video. YouTube videos with captions skip this step. | Every line is saved with its time, as text, subtitles or data. | Read, search, ask and compare. Each result opens the video at that moment. |

## Features

| Feature | What it does |
|:---|:---|
| **Text from videos** | From a YouTube link or your own file. Copy it, or save it as TXT, SRT, VTT or JSON. |
| **Read along** | The spoken line lights up while your own video plays. Click a time to jump there. |
| **Search** | Finds a word, or something close in meaning, in all your videos at once. |
| **Ask your videos** | A short answer in which each sentence links to its moment. |
| **What's new here** | Marks what your other videos already say, so you can spend time on the rest. |
| **Learning path** | The order to watch your videos in, with the reasons. |
| **Then vs now** | Shows where a later video seems to go against an earlier one. |
| **Who is speaking** | Tells the voices in your own video files apart, and you can name them. |
| **Phone and Android app** | Opens the Textora on your computer from your phone, in the same Wi-Fi. |
| **For developers** | Commands, a web API, a Python client, Docker and versioned datasets. |

| Ask your videos | Then vs now |
|:---:|:---:|
| ![A question about stretching, answered in one sentence that links to the moment 0:06](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/ask.webp) | ![Two quotes about remote work next to each other, from 2019 and 2021](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/then-vs-now.webp) |

These two pictures show the real app with example talks written for it.

## What people can use it for

- **Students:** find one explanation in a whole course, and see which lecture comes first.
- **Meetings and interviews:** see who said what, and jump back to the moment.
- **Creators:** make subtitles, or find an old quote in your own videos.
- **Researchers and journalists:** follow how a statement changed over the years.
- **Developers:** build clean text datasets from videos.

## Install

You need [Python](https://www.python.org/downloads/) 3.10 or newer, and about 500 MB of space.

**Windows**

```powershell
py -m pip install "textora-engine[app] @ https://github.com/Pranay-Kumar-02/textora-engine/releases/download/v0.2.0/textora_engine-0.2.0-py3-none-any.whl"
```

```powershell
py -m textora_engine app
```

**Mac and Linux**, with [pipx](https://pipx.pypa.io/stable/how-to/install-pipx.html)

```bash
pipx install "textora-engine[app] @ https://github.com/Pranay-Kumar-02/textora-engine/releases/download/v0.2.0/textora_engine-0.2.0-py3-none-any.whl"
textora app
```

Your browser opens with Textora. Paste a YouTube link or choose a video file. Your videos and texts stay in the folder `Textora` in your home folder.

### On your phone

Start Textora with `textora app --phone` (on Windows `py -m textora_engine app --phone`) and scan the code it shows. It opens in the phone's browser, or in the Android app, the `.apk` file of the [latest release](https://github.com/Pranay-Kumar-02/textora-engine/releases/latest). The computer does the work, so it has to stay on. [More about it](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/docs/guide.md#on-your-phone)

## Good to know

- **Downloads:** each model is downloaded once: about 150 MB for speech, 95 MB for who is speaking, 135 MB for search by meaning and What's new here, and 1.7 GB for answers and Then vs now. The last three only when you ask for them.
- **Mistakes:** the models are small, so texts, names and answers can be wrong. Check the moment before you rely on it.
- **Memory:** answers need about 2 GB of free memory, and up to 4 GB while the model starts.
- **YouTube** always needs internet, and can block a network for a while after many videos in a short time.
- **Tested** automatically on Windows and Linux, on Mac only the installation. The web app was checked in Chrome, Firefox and WebKit, the engine of Safari, and the Android app on an emulator.

## What comes next

Plans, not promises, in this order:

1. **Summaries and chapters** for every video
2. **Audio files and podcasts**
3. **Text from slides, PDFs and pictures**
4. **Translation**, also for subtitles
5. **A shorter install**: `pip install textora-engine`

Later ideas: turn a coding tutorial into its code files, find a video by describing a picture, and add new videos from a folder by itself. Do you miss something? [Tell us](https://github.com/Pranay-Kumar-02/textora-engine/issues).

## More

- [Every feature and its limits](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/docs/guide.md)
- [Commands, API and Python client](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/docs/api.md)
- [How it works inside](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/docs/internals.md)
- [What changed in each version](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/CHANGELOG.md)
- [How to help](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/CONTRIBUTING.md) and [how to report a security problem](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/SECURITY.md)
- [About the developer](https://pranay-kumar-02.github.io/textora-engine/developer/)

## Thanks

Textora is built on [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [FFmpeg](https://ffmpeg.org), [FastAPI](https://fastapi.tiangolo.com), [Typer](https://typer.tiangolo.com), [Rich](https://github.com/Textualize/rich), [xxHash](https://github.com/Cyan4973/xxHash), [youtube-transcript-api](https://github.com/jdepoix/youtube-transcript-api), [Three.js](https://threejs.org), [GSAP](https://gsap.com), [Lenis](https://lenis.dev) and [Poly Haven](https://polyhaven.com). The models are [Whisper](https://github.com/openai/whisper), [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small), [Qwen3-1.7B](https://huggingface.co/Qwen/Qwen3-1.7B), [Nemotron 3 Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization) in the version of [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), and [WeSpeaker ResNet34](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34).

MIT license, see [LICENSE](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/LICENSE).
