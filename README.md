# Textora

**Read what your videos say.** Textora turns video, sound and recordings into text that you can read, search, correct and take with you. It is free and open source, and your files never leave your device.

**[Use it in your browser](https://pranay-kumar-02.github.io/textora-engine/)** · [Install it for more](#install) · [Android app](https://github.com/Pranay-Kumar-02/textora-engine/releases/latest) · [Guide](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/docs/guide.md)

[![Latest release](https://img.shields.io/github/v/release/Pranay-Kumar-02/textora-engine?color=c98a2b)](https://github.com/Pranay-Kumar-02/textora-engine/releases/latest) [![Tests](https://github.com/Pranay-Kumar-02/textora-engine/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Pranay-Kumar-02/textora-engine/actions/workflows/ci.yml) [![MIT license](https://img.shields.io/badge/license-MIT-4a5a5e)](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/LICENSE)

[![The Textora website: the words "Read what your videos say" next to a realistic 3D tape machine](https://raw.githubusercontent.com/Pranay-Kumar-02/textora-engine/main/docs/images/website.webp)](https://pranay-kumar-02.github.io/textora-engine/)

**Nothing to install:** the [website](https://pranay-kumar-02.github.io/textora-engine/) does the work inside your own browser. Install Textora if you also want YouTube links, and answers from your videos.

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

## In your browser

Open the [website](https://pranay-kumar-02.github.io/textora-engine/), choose a file, and read. No account, no upload, no limit on minutes.

| | |
|:---|:---|
| **Get the text** | Video and sound files, many at once. Record your microphone, the sound of a tab, or both sides of a call, and read live captions meanwhile. Over 90 languages, and into English. Type names and special words to expect, and they come out right more often. See who is speaking. |
| **Correct it** | Edit next to the video, split and join lines, find and replace, remove "um" and "uh", move all times, undo everything. Go through the words the model was unsure about, and hear each one. |
| **Cut it** | Choose words in the text, and they are cut out of the video too. Cut every "um" and long pause in one click, and save a new video. |
| **Make short clips** | Choose words or a length, and save that part as a tall, square or wide video with the captions in the picture, word by word. You choose which part of the picture stays. No watermark. |
| **Hide private details** | Finds phone numbers, emails and names you type, blacks them out in the text and puts a tone over them in the sound. It can miss some, so check the result. |
| **Find things** | Search all your texts at once, by word or by meaning, and go to the moment. See the chapters of a long talk. |
| **Take it with you** | TXT, Word, SRT, VTT, Markdown, CSV, LRC, JSON, PDF, a video with the subtitles in the picture, or everything in one ZIP. Translate it from English into Spanish, French, German or Dutch first if you like. |

The browser downloads a speech model once, about 101 MB for fast English, about 40 MB for each of the other fast models, about 402 MB for "Accurate" on a graphics chip and up to 564 MB for the largest, and smaller ones for speakers, meaning and translation if you use them. After that the website also works without internet. The fast models work on the processor in every browser. "Accurate" uses the graphics chip in Chrome and Edge, which makes it fast too. Your texts are kept in that browser, so download what you want to keep.

## On your computer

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

The website works without this. You need [Python](https://www.python.org/downloads/) 3.10 or newer, and about 500 MB of space.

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
- **Tested** automatically on Windows and Linux, on Mac only the installation. The website is used by a test in real Chrome, Edge, Firefox and Safari, and on a simulated iPhone and Android phone. The Android app was checked on an emulator.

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

Textora is built on [faster-whisper](https://github.com/SYSTRAN/faster-whisper), [FFmpeg](https://ffmpeg.org), [FastAPI](https://fastapi.tiangolo.com), [Typer](https://typer.tiangolo.com), [Rich](https://github.com/Textualize/rich), [xxHash](https://github.com/Cyan4973/xxHash), [youtube-transcript-api](https://github.com/jdepoix/youtube-transcript-api), [Three.js](https://threejs.org), [GSAP](https://gsap.com), [Lenis](https://lenis.dev) and [Poly Haven](https://polyhaven.com). The models are [Whisper](https://github.com/openai/whisper), [Parakeet TDT-CTC 110M](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m) by NVIDIA (CC BY 4.0) in the [small version](https://huggingface.co/mewse/parakeet-tdt_ctc-110m-onnx-int4) of mewse, Moondream's [Parakeet Ultra](https://huggingface.co/moondream/parakeet-ultra) (CC BY 4.0) in the [small version](https://huggingface.co/Olicorne/parakeet-tdt-0.6b-v3-ultra-onnx) of Olicorne, [TinyASR](https://github.com/dkaraush/tinyasr) (GPL 3.0 or later, only on the website), [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small), [Qwen3-1.7B](https://huggingface.co/Qwen/Qwen3-1.7B), [Nemotron 3 Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization) in the version of [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx), [WeSpeaker ResNet34](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34), and [OPUS-MT](https://github.com/Helsinki-NLP/Opus-MT) of the University of Helsinki for translation (Apache 2.0, German CC BY 4.0).

MIT license, see [LICENSE](https://github.com/Pranay-Kumar-02/textora-engine/blob/main/LICENSE). One folder is different: [web/src/local/tinyasr](https://github.com/Pranay-Kumar-02/textora-engine/tree/main/web/src/local/tinyasr) is under the GPL, version 3 or later. Only the website uses it, so the website as a whole is under the GPL. The website also contains sound readers and writers with their own licenses: [FAAD2](https://github.com/knik0/faad2) (GPL 2 or later), [mpg123](https://mpg123.org) (LGPL 2.1), [Opus, Vorbis and FLAC](https://xiph.org) (BSD), all through [wasm-audio-decoders](https://github.com/eshaz/wasm-audio-decoders) (MIT), and [@mediabunny/aac-encoder](https://github.com/Vanilagy/mediabunny) (MPL 2.0) with a part of FFmpeg (LGPL 2.1). The Textora that you install is not affected.
