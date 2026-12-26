"""
Listens to a recording and says who speaks when.

One model follows up to eight voices through the recording. It can take two similar voices for one, so a second model
compares short clips of each voice, and a voice that turns out to be several people is split.

In six recordings that were not used to choose the numbers below (four meetings and two earnings calls, 163 minutes),
91 to 100 % of the lines where one person talks got the right one in five of them, and 84 % in the sixth.

The memory of voices follows nemotron-diarization.cc of sherpa-onnx, Copyright (c) 2026 Xiaomi Corporation and
Pingfeng Luo, Apache License 2.0 (see LICENSE-sherpa-onnx.txt in this folder), rewritten in Python.
"""

import os
from pathlib import Path
from typing import Any, Callable, List, Optional, Sequence, Tuple
import wave

import numpy as np

from textora_engine.diarization.model import SpeakerModels

RATE = 16000
# The sound is read in steps of 10 ms
HOP = 160
STEPS = RATE // HOP

VOICES = 8
WIDTH = 512
# The model hears 30.4 seconds at a time and keeps the first 27.2. It counts them in blocks of 8 steps
BLOCK = 8
KEPT, AHEAD = 340, 40
RECENT, REMEMBERED, FORGET_AT_ONCE = 40, 264, 300
FFT = 512
SPEAKING = 0.5

CLIP_SECONDS = 4
MIN_CLIP_SECONDS = 2
CLIP_EVERY_SECONDS = 8
# Comparing more clips than this takes long and tells nothing new
MAX_CLIPS = 400
# Chosen on 22 other recordings: none of 56 people was split, and all 122 pairs taken for one were noticed
SAME_VOICE_DISTANCE = 0.45
MIN_CLIPS_OF_A_PERSON = 4
MIN_SHARE_OF_A_PERSON = 0.1

Progress = Callable[[float], None]


class Recording:
    """Reads parts of a WAV file with 16-bit mono sound, because a long recording would fill the memory."""

    def __init__(self, path: Path):
        self._file = wave.open(str(path), "rb")
        if (self._file.getframerate(), self._file.getnchannels(), self._file.getsampwidth()) != (RATE, 1, 2):
            self._file.close()
            raise ValueError("Expected 16 kHz mono sound with 16 bits")
        self.length = self._file.getnframes()

    def __enter__(self) -> "Recording":
        return self

    def __exit__(self, *_: Any) -> None:
        self._file.close()

    def part(self, start: int, end: int) -> Any:
        """Samples from start to end, with silence where there is no recording."""
        first, last = max(0, start), min(self.length, end)
        samples = np.zeros(max(0, end - start), np.float32)
        if last > first:
            self._file.setpos(first)
            sound = np.frombuffer(self._file.readframes(last - first), "<i2")
            samples[first - start:first - start + len(sound)] = sound / 32768
        return samples


class VoiceModel:
    def __init__(self, models: SpeakerModels):
        import onnxruntime

        options = onnxruntime.SessionOptions()
        # Half the processor, so that the computer stays usable meanwhile
        options.intra_op_num_threads = max(1, min(8, (os.cpu_count() or 2) // 2))
        providers = ["CPUExecutionProvider"]
        self._turns = onnxruntime.InferenceSession(str(models.turns), options, providers=providers)
        self._voices = onnxruntime.InferenceSession(str(models.voices), options, providers=providers)

    def listen(self, path: Path, on_progress: Progress = lambda done: None) -> Any:
        """Return which voice speaks in each step of 10 ms, as rows of booleans with a column for each person."""
        with Recording(path) as sound:
            speaking = self._follow(sound, lambda done: on_progress(done * 0.7))
            clips = [clip for voice in range(speaking.shape[1]) for clip in _clips(speaking, voice)]
            prints: List[Tuple[int, float, Any]] = []
            for i, (voice, start, end) in enumerate(clips):
                on_progress(0.7 + 0.3 * i / len(clips))
                prints.append((voice, (start + end) / 2, self._print(sound.part(int(start * RATE), int(end * RATE)))))
        return split_mixed_voices(speaking, prints)

    def _follow(self, sound: Recording, on_progress: Progress) -> Any:
        memory = VoiceMemory()
        found: List[Any] = []
        at = 0
        most = ((KEPT + AHEAD) * BLOCK - 1) * HOP + 200
        while sound.length - at >= HOP:
            on_progress(at / sound.length)
            heard = min(sound.length - at, most)
            steps = heard // HOP
            window = min((KEPT + AHEAD) * BLOCK, steps + 1)
            kept = min(KEPT * BLOCK, steps)
            logits, features, silence = self._turns.run(None, {
                "frontend/preemphasized": _sharpened(sound, at, at + heard, window)[None],
                "chunk_mel_length": np.array(steps, np.int64),
                "context_embeds": memory.features[None],
                "context_length": np.array(len(memory.features), np.int64),
            })
            before = len(memory.features) * BLOCK
            found.append(_probability(logits[0][before:before + kept]) > SPEAKING)
            if steps > kept:
                memory.add(features[0], logits[0], silence)
            at += kept * HOP
        return np.concatenate(found) if found else np.zeros((0, VOICES), bool)

    def _print(self, samples: Any) -> Any:
        """A vector of length 1 for the voice in a short clip. Vectors of the same person point the same way."""
        spectrum = _spectrum(samples)
        vector = self._voices.run(None, {self._voices.get_inputs()[0].name: spectrum[None]})[0][0]
        return vector / max(float(np.linalg.norm(vector)), 1e-9)


def _probability(logits: Any) -> Any:
    return 1 / (1 + np.exp(-np.clip(logits, -50, 50)))


def _sharpened(sound: Recording, start: int, end: int, steps: int) -> Any:
    """The window of sound the model expects: high tones raised, and half an FFT more on both sides."""
    first = start - FFT // 2
    samples = sound.part(first - 1, min(end, first + (steps - 1) * HOP + FFT))
    window = np.zeros((steps - 1) * HOP + FFT, np.float32)
    window[:len(samples) - 1] = samples[1:] - np.float32(0.97) * samples[:-1]
    return window


class VoiceMemory:
    """What the model has to remember, so that a voice keeps its number through the whole recording."""

    def __init__(self) -> None:
        self.features = np.zeros((0, WIDTH), np.float32)
        self._old = 0
        self._probabilities = np.zeros((0, VOICES))

    def add(self, features: Any, logits: Any, silence: Any) -> None:
        end = len(self.features) + KEPT
        waiting = end - self._old
        if waiting <= RECENT:
            self.features = features[:end].copy()
            return
        candidates = self._old + min(waiting, max(FORGET_AT_ONCE, waiting - RECENT))
        if candidates <= REMEMBERED:
            self.features, self._old = features[:end].copy(), candidates
            return
        known = len(self._probabilities)
        new = _probability(logits[known * BLOCK:candidates * BLOCK].astype(np.float64))
        probabilities = np.concatenate([self._probabilities, new.reshape(-1, BLOCK, VOICES).mean(axis=1)])
        chosen = _most_telling(probabilities)
        # The last row stands for silence
        self.features = np.concatenate([
            np.concatenate([features[:candidates], silence[None]])[chosen], features[candidates:end],
        ])
        self._probabilities = np.concatenate([probabilities, np.zeros((1, VOICES))])[chosen]
        self._old = REMEMBERED


def _most_telling(probabilities: Any) -> Any:
    """Choose the moments to remember: for each voice those where it is clearest and alone, and one of silence."""
    count = len(probabilities)
    quiet = np.log(np.maximum(0.25, 1 - probabilities))
    alone = np.log(np.maximum(probabilities, 1e-9)) - quiet + quiet.sum(axis=1, keepdims=True) + np.log(2)
    scores = np.where(probabilities > 0.5, alone, -np.inf).T
    late = np.arange(count) >= REMEMBERED
    each = REMEMBERED // VOICES - 1
    table = np.full((VOICES, count + 1), np.inf)
    for voice, score in enumerate(scores):
        score = np.where(late, score + 0.05, score) if (score > 0).sum() < each // 2 else np.where(
            score <= 0, -np.inf, np.where(late, score + 0.05, score)
        )
        best = np.argsort(-score, kind="stable")[:each * 3 // 2]
        score[best] += np.log(2)
        score[best[:each * 3 // 4]] += 2 * np.log(2)
        table[voice, :count] = score
    flat = table.ravel()
    order = np.argsort(-flat, kind="stable")[:REMEMBERED]
    order = np.where(flat[order] == -np.inf, len(flat), order)
    order = np.sort(np.concatenate([order, np.full(REMEMBERED - len(order), len(flat), dtype=order.dtype)]))
    return np.where(order == len(flat), count, order % (count + 1))


def _mel_filters() -> Any:
    def mel(frequency: Any) -> Any:
        return 1127 * np.log(1 + frequency / 700)

    edges = np.linspace(mel(20.0), mel(RATE / 2), 82)
    tones = mel(np.arange(257) * RATE / FFT)
    rising = (tones - edges[:-2, None]) / (edges[1:-1] - edges[:-2])[:, None]
    falling = (edges[2:, None] - tones) / (edges[2:] - edges[1:-1])[:, None]
    filters = np.maximum(0, np.minimum(rising, falling)).T
    filters[256] = 0
    return filters.astype(np.float32)


_FILTERS = _mel_filters()
_FRAME = np.hamming(400).astype(np.float32)


def _spectrum(samples: Any) -> Any:
    """The spectrum in the form the voice model was trained on (Kaldi filter banks), without its average."""
    frames = np.lib.stride_tricks.sliding_window_view(samples, 400)[::HOP] * 32768
    frames = frames - frames.mean(axis=1, keepdims=True)
    frames = np.concatenate([frames[:, :1] * 0.03, frames[:, 1:] - 0.97 * frames[:, :-1]], axis=1) * _FRAME
    power = np.abs(np.fft.rfft(frames, FFT)) ** 2
    bands = np.log(np.maximum(power @ _FILTERS, 1.19e-7)).astype(np.float32)
    return bands - bands.mean(axis=0)


def _runs(row: Any) -> List[Tuple[int, int]]:
    """Where a row of booleans is true, as (first, after the last)."""
    edges = np.flatnonzero(np.diff(np.concatenate([[0], row.astype(np.int8), [0]])))
    return [(int(a), int(b)) for a, b in zip(edges[::2], edges[1::2])]


def _stretches(row: Any, longest_pause: int) -> List[Tuple[int, int]]:
    """Like _runs, but short pauses do not end a stretch."""
    joined: List[Tuple[int, int]] = []
    for start, end in _runs(row):
        if joined and start - joined[-1][1] <= longest_pause:
            joined[-1] = (joined[-1][0], end)
        else:
            joined.append((start, end))
    return joined


def _clips(speaking: Any, voice: int) -> List[Tuple[int, float, float]]:
    """Short clips in which only this voice speaks, as (voice, start, end) in seconds."""
    alone = speaking[:, voice] & (speaking.sum(axis=1) == 1)
    clips: List[Tuple[int, float, float]] = []
    for first, after in _stretches(alone, longest_pause=30):
        start, end = first / STEPS, after / STEPS
        while end - start >= MIN_CLIP_SECONDS:
            if not clips or start - clips[-1][1] >= CLIP_EVERY_SECONDS:
                clips.append((voice, start, min(end, start + CLIP_SECONDS)))
            start += CLIP_EVERY_SECONDS
    if len(clips) > MAX_CLIPS:
        clips = [clips[i] for i in np.linspace(0, len(clips) - 1, MAX_CLIPS).astype(int)]
    return clips


def group_voices(prints: Any) -> Any:
    """Return a number for the person in each clip. One person, unless several clearly different voices speak a lot."""
    one = np.zeros(len(prints), int)
    if len(prints) < 2 * MIN_CLIPS_OF_A_PERSON:
        return one
    groups = _join_closest(1 - prints @ prints.T)
    sizes = np.bincount(groups)
    people = np.flatnonzero(sizes >= max(MIN_CLIPS_OF_A_PERSON, MIN_SHARE_OF_A_PERSON * len(prints)))
    if len(people) < 2:
        return one
    centers = np.array([prints[groups == person].mean(axis=0) for person in people])
    centers /= np.linalg.norm(centers, axis=1, keepdims=True)
    return (prints @ centers.T).argmax(axis=1)


def _join_closest(distances: Any) -> Any:
    """Join the two closest groups again and again, by their average distance, until all are too far apart."""
    distances = distances.astype(np.float64).copy()
    np.fill_diagonal(distances, np.inf)
    groups = np.arange(len(distances))
    sizes = np.ones(len(distances))
    while True:
        a, b = np.unravel_index(int(distances.argmin()), distances.shape)
        if distances[a, b] > SAME_VOICE_DISTANCE:
            break
        joined = (distances[a] * sizes[a] + distances[b] * sizes[b]) / (sizes[a] + sizes[b])
        distances[a], distances[:, a] = joined, joined
        distances[a, a] = np.inf
        distances[b], distances[:, b] = np.inf, np.inf
        sizes[a] += sizes[b]
        groups[groups == b] = a
    return np.unique(groups, return_inverse=True)[1]


def split_mixed_voices(speaking: Any, prints: Sequence[Tuple[int, float, Any]]) -> Any:
    """Give each person their own column. prints has (voice, seconds, vector) for the clips, in order of time."""
    columns = []
    middle = (np.arange(len(speaking)) + 0.5) / STEPS
    for voice in range(speaking.shape[1]):
        row = speaking[:, voice]
        own = [(at, vector) for number, at, vector in prints if number == voice]
        people = group_voices(np.array([vector for _, vector in own])) if own else np.zeros(0, int)
        if not len(people) or people.max() == 0:
            columns.append(row)
            continue
        # Each moment belongs to the person of the closest clip
        times = np.array([at for at, _ in own])
        after = np.clip(np.searchsorted(times, middle), 1, len(times) - 1)
        nearest = np.where(middle - times[after - 1] <= times[after] - middle, after - 1, after)
        who = people[nearest]
        for first, end in _stretches(row, longest_pause=30):
            if end - first < 12 * STEPS:
                who[first:end] = np.bincount(who[first:end]).argmax()
        columns += [row & (who == person) for person in range(people.max() + 1)]
    return np.stack(columns, axis=1) if columns else speaking


def who_says(lines: Sequence[Tuple[float, float]], speaking: Any) -> List[Optional[int]]:
    """For each line, as (start, end) in seconds, the person who speaks most in it. Numbers go by first appearance."""
    numbers: dict = {}
    result: List[Optional[int]] = []
    for start, end in lines:
        time = speaking[int(start * STEPS):max(int(start * STEPS) + 1, int(end * STEPS))].sum(axis=0)
        if not len(time) or not time.max():
            result.append(None)
            continue
        result.append(numbers.setdefault(int(time.argmax()), len(numbers)))
    return result
