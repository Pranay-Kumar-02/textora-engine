# Using Textora

## Start it

`textora app` starts Textora for yourself on this computer and opens it in your browser. Add a YouTube link or a video file, follow the progress, then read, search, copy, and download the text. Everything is kept in the folder `Textora` in your home folder; choose another one with `textora app --output <folder>`.

To run a server for other people, with API keys, use `textora serve`. See [commands and API](api.md).

Uploaded videos play next to their text: the line being spoken is highlighted, and a timestamp jumps to that moment. Deleting a video removes its text, its files, and the uploaded copy.

You can move, rename, or copy the output folder. Stop Textora first, then start it with the new `--output`.

## On Your Phone

```bash
textora app --phone
```

This opens Textora on this computer as usual and shows a code. Scan it with your phone's camera, in the same Wi-Fi, and your videos open in the phone's browser. You can read, search, ask, and add videos. The work is still done by the computer, so it has to stay on.

The **Android app** is the `.apk` file of the [latest release](https://github.com/Pranay-Kumar-02/textora-engine/releases/latest). Open it on the phone; Android asks whether you allow apps from this source, because it isn't in the Play Store. Then choose **Scan the code**. In the YouTube app, share a video and choose Textora to get its text.

- A phone that connected once stays connected. To disconnect it, find its key with `textora keys list --output <your Textora folder>` and stop it with `textora keys revoke <key> --output <your Textora folder>`.
- Codes that no phone used stop working when Textora stops.
- Windows may ask whether Python may use the network. Allow it for private networks.
- If the page doesn't open, check that both are in the same Wi-Fi. Guest networks and VPNs often keep devices apart.
- The connection is not encrypted, because a home network has no certificate for your computer. Use it only in a Wi-Fi you trust, not in a café.

## Search All Videos

**Search** finds every video in which something was said, shows where in the video it comes up, and opens the text and the video at that moment. All words must be said close together. Put them in "quotes" to find them exactly in that order.

It can also find moments that are close in meaning: other words for the same thing, or a question in another language than the video. This uses a free model ([multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small), MIT license, about 100 languages) that runs on your own computer. Download it once, about 135 MB, from the search page or with `textora-engine models download search`. Results by meaning are a guess, so an unrelated moment can appear among them.

Videos from before this feature are added when the server starts.

## What's New Here

When you open a video, **What's new here** shows which sentences your other videos also say, even in other words. It can fade them, so that the parts that are likely new stand out, and links each one to the moment in the other video.

It uses the same free model as search by meaning and works offline. It only compares, so it can be wrong: of 43 sentences it marked in five real videos, about 8 in 10 were true repeats when checked by reading. It marks only close matches, so it also misses some.

## Who Is Speaking

For your own video files, **Who is speaking** tells the voices apart and writes who says each paragraph. Start it with the button when you open a video. YouTube videos have no sound on your computer, so it isn't offered there.

- The people are called Speaker 1, Speaker 2 and so on. Type a name to use it everywhere in this video. Two people with the same name become one.
- To correct a paragraph, choose another name above it. "Someone else" adds a person.
- While the names are shown, copied and downloaded text has them too.

It uses two free models on your own computer: [Nemotron 3 Diarization](https://huggingface.co/nvidia/Nemotron-3-Diarization) (OpenMDW 1.1 license) and [WeSpeaker ResNet34](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34) (Apache 2.0 license). Download them once, about 95 MB, with the button or with `textora-engine models download speakers`. It takes a few minutes for each hour of video, and longer while the computer is busy, because it lets other programs go first.

It makes mistakes, so check names before you rely on them. In a test on six recordings that were not used to choose its settings (four meetings and two earnings calls in English, 163 minutes), it named the right person for 91 to 100% of the lines where one person talks in five of them, and 84% in the sixth. It is weaker where people talk over each other: over all lines of the meetings it was right for about 80 to 87%. Each line of the text gets one name, even if two people speak in it. It can tell at most about eight people apart. Other languages, noisy videos and speech over music were not tested.

## Learning Path

**Learning path** puts your videos in the order to watch them and says why. It needs no model and no download.

- Videos of a series are ordered by the numbers in their titles, such as "Chapter 3", "Part 2", "#7" or "S01E04". Numbers that are missing from your library are pointed out.
- Other videos are ordered by what the speaker says, such as "in the last video we built a small network". This works only in English, and only when the speaker uses words of the other video's title.

Each reason is a quote that opens at its moment. Videos without such a sign are listed separately instead of being put in a guessed order. References can be misread: in four courses with a known order (57 videos, with the numbers taken out of the titles), 18 of 19 links pointed the right way. The rules were adjusted on these same courses, so expect somewhat less on others.

## Ask Your Videos

**Ask** answers a question from what was said in your videos, or in one of them. Each sentence of the answer has the moment it comes from, and one click opens the video there. When the videos do not answer a question, Textora says so.

The answer is written on your own computer by a free model ([Qwen3-1.7B](https://huggingface.co/Qwen/Qwen3-1.7B), Apache 2.0 license). Download it once, about 1.7 GB, from the Ask page or with `textora-engine models download search answers`. It uses about 2 GB of memory, and up to 4 GB for a moment while it starts. The memory is freed after ten minutes without a question. It is a small model and can still get a detail wrong, so check the moments before you rely on an answer. Questions in Hindi, Telugu and other Indian languages are understood, but the answer comes in the language of the video, because the model does not write those languages well.

## Then vs Now

**Then vs now** shows what your videos say about a topic, oldest first, and marks where a later video seems to go against an earlier one. Both moments are shown next to each other, and each opens in its video.

- The date of a video is the one you set, a date in its title, the day it was published on YouTube, or the day stored in the video file. A video without a date is still shown, but not compared until you add one.
- It uses the same two free models as Ask and works offline. The model only sorts pairs of sentences and never writes text. Without it you still see what was said over time.
- It is a hint, not a verdict. In a test on sentences that were not used to build it, it found 8 of 12 changes and marked none of 12 pairs without a change. In 160 pairs from two mathematics courses, where nothing changed, it still marked 7. It compares up to 24 pairs for each topic.
- Two people who disagree look the same as one person who changed their mind. To avoid that, name the speakers in both videos (see Who Is Speaking). Then a person is compared only with themselves. A sentence whose speaker has no name is still compared with all others.

## Use Without Internet

Textora is free and needs no paid service or outside account. Video files are processed on your own computer. Internet is needed only to install Textora, to read YouTube videos, and to download each model once. Do that ahead of time with:

```bash
textora-engine models download base   # tiny, base, small, medium, or large-v3
textora-engine models download search # search by meaning
textora-engine models download answers # answers to questions, together with search
textora-engine models download speakers # who is speaking
textora-engine models list
```

Interactive OpenAPI documentation is available at `http://127.0.0.1:8000/docs`.
