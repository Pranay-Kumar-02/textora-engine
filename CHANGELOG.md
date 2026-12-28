# Changes

## Not released yet

- **Textora works in the browser**: the website turns video, sound and recordings into text itself, with nothing to install. The work happens on the visitor's device, and no file is uploaded.
- English is recognized by a small, fast model (about 101 MB) on several processor cores. A five-minute meeting took about 19 seconds on the laptop it was measured on, first start included, without the download.
- "Accurate" uses a much better model (Parakeet Ultra, about 402 MB) for English and 24 other European languages when the browser can use the graphics chip. In a real five-minute meeting it made 15.8 % word errors, against 19.5 % with "Fast" and 18.9 % with the model before it, and is several times faster than that one.
- 74 more languages, among them Hindi, Telugu, Tamil, Arabic, Spanish, French, German, Chinese and Japanese, have small, fast models of about 30 to 40 MB, and the spoken language is found by itself. They use TinyASR, which is under the GPL, so the website as a whole is too. The installed version stays under the MIT license.
- On the website: record the microphone, the sound of a tab or both sides of a call, correct the text and its times, and save it as TXT, Word, SRT, VTT, Markdown, CSV, LRC, JSON or PDF, or as a video with the subtitles in the picture.
- **Cut a video by its text**: choose words, every "um" or long pauses, and save a new video without them, with subtitles that fit. The original stays as it is.
- **Short clips**: choose words, or a length of about 15, 30 or 60 seconds that ends with a sentence, and save it as a tall, portrait, square or wide video. Captions mark each word as it is said, the preview shows the result, and recordings without a picture get moving bars.
- **Live captions**: while you record the microphone, a tab or a call on the website, the words appear as they are said, in English and 74 other languages. Show them on the page, over the whole screen in large letters, or in Chrome and Edge in a small window above other programs. In a test talk 2 of 127 words differed from the text that is written afterwards. On a busy laptop the words came about 3 seconds after they were said, and the first ones took 15 seconds or more while the model started.
- On a first visit the website can use all processor cores much sooner: it no longer waits until every file is kept for use without internet.
- The fast English model uses at most four processor cores now. On a busy laptop a 20-second piece took 2.9 seconds instead of 5.7.
- **Names or words to expect**: type the names and special words of a recording, and Textora writes them right more often. In 100 pieces of real company calls with a list of 91 names it got 86 of 118 names right instead of 67, and the word errors went from about 21 % to 20 %. In 7 places it put a name where another word was said, so check the result.
- **Works in every current browser**: Chrome, Edge, Firefox and Safari, on computers, Android and the iPhone. Textora brings its own readers for AAC, MP3, Opus, Vorbis and FLAC sound where a browser has none, and its own AAC writer for videos. In private windows that can't keep large files, a file stays until the page is closed. When the browser loses a file while it is read, as Safari sometimes does, Textora tries again by itself. Each change to the website is now tried in the real browsers, from the file to the saved clip.
- **Hide private details**: finds phone and card numbers, email addresses, links and names you type. They become black in every text you save, and a tone in the sound. It can miss some, so check the result before you share it. The picture and the names of speakers are not changed.
- **Check words**: marks the words the model was unsure about, in English and, with "Accurate", in 24 other European languages. In a real meeting that was every tenth word, with about 4 in 10 of the mistakes among them.
- Also on the website: who is speaking, search by meaning, chapters, translation from English into Spanish, French, German and Dutch, and use without internet after the first visit.
- Installing has its own page in the menu.
- The tape machine appears sooner on a slow connection: its files are about 0.5 MB instead of 2.8 MB.

## 0.2.0 (2026-12-27)

- **Who is speaking**: Textora can tell the voices in your own video files apart and write who says what. Give the speakers names, correct them, and copy or download the text with the names. It needs one free download of about 95 MB, then works offline.
- **Then vs now** compares a person only with themselves where you named the speakers.
- **On your phone**: `textora app --phone` shows a code. Scan it to open your videos on a phone in the same Wi-Fi, and add videos from there.
- **Android app**: opens the Textora on your computer, takes links that you share from YouTube, uploads videos from the phone, and saves texts to it.
- The menu fits on narrow phones, a wrong address shows a page that leads back, and copying text also works over a home network.
- Going back, for example from a video, returns to the place in the list where you were.
- The web app is now also checked in Firefox and in WebKit, the engine of Safari.

Known limits: the phone needs the computer to be on, the connection between them is not encrypted, and the Android app was checked on an emulator only.

## 0.1.0 (2026-12-25)

The first release.

- **Text from videos**: from a YouTube link or your own video file, as plain text, subtitles or JSON. Speech is recognized on your own computer.
- **Web app**: follow the progress, read along while the video plays, copy and download. Start it with `textora app`.
- **Search**: find where something was said in all your videos, by word or by meaning.
- **Ask**: get a short answer from your videos. Each sentence links to the moment it comes from.
- **What's new here**: see which parts of a video your other videos already cover.
- **Learning path**: see in which order to watch your videos, and why.
- **Then vs now**: see where a later video seems to go against an earlier one.
- **For developers**: commands, an HTTP API with keys, a Python client, Docker, and versioned datasets.

Known limits: Textora does not recognize who is speaking, answers come from a small model and can be wrong, and the web app was checked in Chrome, not in Firefox or Safari.
