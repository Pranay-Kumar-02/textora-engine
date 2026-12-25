"""
Tests for which of a YouTube video's caption tracks is used when no language was chosen.
"""

from types import SimpleNamespace

import pytest

from textora_engine.transcripts.youtube_captions import YouTubeCaptionRetriever


def track(code, generated=False):
    return SimpleNamespace(
        language_code=code, is_generated=generated, fetch=lambda: [{"text": code, "start": 0.0, "duration": 1.0}]
    )


@pytest.mark.parametrize("tracks, expected", [
    # Tracks are listed in alphabetical order, so the first one is often a translation
    ([track("ar"), track("en"), track("hi"), track("en", generated=True)], ("en", False)),
    ([track("ar"), track("en-GB"), track("en", generated=True)], ("en-GB", False)),
    ([track("ar"), track("fr"), track("en", generated=True)], ("en", True)),
    ([track("es")], ("es", False)),
])
def test_detect_uses_the_spoken_language(monkeypatch, tracks, expected):
    retriever = YouTubeCaptionRetriever(max_retries=0)
    monkeypatch.setattr(retriever, "_get_transcript_list", lambda video_id: tracks)
    transcript = retriever.fetch_captions("abcdefghijk")
    assert (transcript.language_code, transcript.is_generated) == expected
