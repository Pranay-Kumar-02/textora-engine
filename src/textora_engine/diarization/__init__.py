"""
Speaker diarization extension interface for Textora Engine.
Provides a clean extension boundary for optional multi-speaker identification.
"""

from abc import ABC, abstractmethod
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Dict, List, Optional

from textora_engine.models import TranscriptSegment


@dataclass
class DiarizationSegment:
    """A time range attributed to a specific speaker."""
    speaker: str
    start: float
    end: float
    confidence: Optional[float] = None

    @property
    def duration(self) -> float:
        return self.end - self.start


class BaseDiarizationProvider(ABC):
    """
    Abstract interface for speaker diarization providers.
    """
    name: str = "base"

    def is_available(self) -> bool:
        return False

    @abstractmethod
    def diarize(
        self,
        audio_path: Path,
        segments: Optional[List[TranscriptSegment]] = None,
        **kwargs: Any,
    ) -> List[TranscriptSegment]:
        """
        Assign speaker labels to transcript segments.
        Returns a new list of segments with speaker labels populated.
        """
        pass


class NullDiarizationProvider(BaseDiarizationProvider):
    """
    Default no-op diarization provider.
    Leaves speaker labels unassigned (None) with zero overhead.
    """
    name: str = "null"

    def is_available(self) -> bool:
        return True

    def diarize(
        self,
        audio_path: Path,
        segments: Optional[List[TranscriptSegment]] = None,
        **kwargs: Any,
    ) -> List[TranscriptSegment]:
        return list(segments or [])


class LocalDiarizationProvider(BaseDiarizationProvider):
    """
    Tells voices apart on this computer, with free models that are downloaded once.
    Speakers are called "Speaker 1", "Speaker 2" and so on, by when they first speak.
    """
    name: str = "local"

    def is_available(self) -> bool:
        from textora_engine.diarization.model import find_speaker_models

        return find_speaker_models() is not None

    def diarize(
        self,
        audio_path: Path,
        segments: Optional[List[TranscriptSegment]] = None,
        **kwargs: Any,
    ) -> List[TranscriptSegment]:
        """audio_path is a WAV file with 16 kHz mono sound, as extract_audio makes it."""
        from textora_engine.diarization.model import get_speaker_models
        from textora_engine.diarization.voices import VoiceModel, who_says

        segments = list(segments or [])
        speaking = VoiceModel(get_speaker_models()).listen(Path(audio_path))
        people = who_says([(s.start, s.end) for s in segments], speaking)
        return [
            replace(s, speaker=None if person is None else f"Speaker {person + 1}") for s, person in zip(segments, people)
        ]


__all__ = [
    "DiarizationSegment",
    "BaseDiarizationProvider",
    "LocalDiarizationProvider",
    "NullDiarizationProvider",
]
