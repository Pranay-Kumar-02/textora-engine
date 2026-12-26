# Changes

## Not released yet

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
