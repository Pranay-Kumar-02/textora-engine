"""
Local speech-to-text provider powered by faster-whisper.
"""

import logging
import math
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import wave

from textora_engine.exceptions import SpeechModelUnavailableError, SpeechToTextError
from textora_engine.models import TranscriptSegment
from textora_engine.stt.base import BaseSTTProvider

logger = logging.getLogger("textora_engine.stt")


SAMPLE_RATE = 16000


def load_audio(audio_path: Path) -> Any:
    """
    Return the samples of a 16 kHz mono 16-bit WAV file, as written by extract_audio.
    For any other file return its path, so that faster-whisper decodes it.

    faster-whisper decodes files with PyAV, and its 1.2.1 release does not work with PyAV 19.
    """
    import numpy as np

    try:
        with wave.open(str(audio_path), "rb") as wav:
            if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (SAMPLE_RATE, 1, 2):
                return str(audio_path)
            return np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
    except (wave.Error, EOFError):
        return str(audio_path)


def find_model(model_size: str) -> Optional[Path]:
    """
    Return the directory of a complete model on this computer, or None.
    This never uses the network, while faster-whisper contacts its model server each time it loads a model.
    """
    if Path(model_size).is_dir():
        return Path(model_size)
    try:
        from faster_whisper.utils import download_model

        directory = Path(download_model(model_size, local_files_only=True))
    except Exception:
        return None
    # An interrupted download leaves a directory without some of these
    complete = all((directory / name).is_file() for name in ("config.json", "model.bin", "tokenizer.json"))
    return directory if complete else None


def get_model(model_size: str) -> Path:
    """Return the directory of a model, downloading it only if it is not on this computer yet."""
    try:
        from faster_whisper.utils import download_model
    except ImportError as e:
        raise SpeechToTextError(f"faster-whisper is not installed. Run: pip install faster-whisper. ({e})")

    directory = find_model(model_size)
    if directory:
        return directory
    logger.info(f"Downloading speech model '{model_size}'. This is needed only once.")
    try:
        return Path(download_model(model_size))
    except ValueError as e:
        raise SpeechToTextError(str(e))
    except Exception as e:
        raise SpeechModelUnavailableError(
            f"The speech model '{model_size}' is not on this computer and could not be downloaded. "
            f"Connect to the internet once and run: textora-engine models download {model_size} ({e})"
        )


class FasterWhisperProvider(BaseSTTProvider):
    """
    Pluggable local speech-to-text provider utilizing faster-whisper (CTranslate2).
    Features lazy model initialization, VAD filtering, and device auto-detection.
    """

    def __init__(
        self,
        model_size: str = "base",
        device: str = "auto",
        compute_type: str = "auto",
    ):
        self._model_size = model_size
        self._device = device
        self._compute_type = compute_type
        self._model = None

    @property
    def name(self) -> str:
        return "faster-whisper"

    @property
    def model_name(self) -> str:
        return self._model_size

    def _resolve_device_and_compute(self) -> Tuple[str, str]:
        device = self._device
        if device == "auto":
            try:
                import torch
                device = "cuda" if torch.cuda.is_available() else "cpu"
            except Exception:
                device = "cpu"

        compute_type = self._compute_type
        if compute_type == "auto":
            compute_type = "float16" if device == "cuda" else "int8"

        return device, compute_type

    def _load_model(self):
        if self._model is not None:
            return self._model

        try:
            from faster_whisper import WhisperModel
        except ImportError as e:
            raise SpeechToTextError(
                f"faster-whisper is not installed. Run: pip install faster-whisper. ({e})"
            )

        model_path = get_model(self._model_size)
        device, compute_type = self._resolve_device_and_compute()
        logger.info(f"Loading faster-whisper model '{self._model_size}' on {device} ({compute_type})...")

        try:
            self._model = WhisperModel(
                str(model_path),
                device=device,
                compute_type=compute_type,
            )
            return self._model
        except Exception as e:
            raise SpeechToTextError(f"Failed to initialize faster-whisper model: {e}")

    def transcribe(
        self,
        audio_path: Path,
        language: Optional[str] = None,
        initial_prompt: Optional[str] = None,
    ) -> Tuple[List[TranscriptSegment], str, float]:
        """
        Transcribe audio file into structured segments.
        """
        if not audio_path.exists():
            raise SpeechToTextError(f"Audio file not found: {audio_path}")

        model = self._load_model()
        lang_arg = None if (not language or language == "auto") else language

        try:
            segments_gen, info = model.transcribe(
                load_audio(audio_path),
                language=lang_arg,
                initial_prompt=initial_prompt,
                vad_filter=True,
                beam_size=5,
            )

            detected_lang = info.language
            lang_prob = float(info.language_probability)

            segments: List[TranscriptSegment] = []
            self._report_progress(0.0, info.duration)
            for s in segments_gen:
                self._report_progress(float(s.end), info.duration)
                text = s.text.strip()
                if not text:
                    continue

                duration = max(0.0, s.end - s.start)
                # Convert avg_logprob to approximate linear confidence [0.0, 1.0]
                conf = None
                if s.avg_logprob is not None:
                    conf = min(1.0, max(0.0, math.exp(s.avg_logprob)))

                segments.append(
                    TranscriptSegment(
                        text=text,
                        start=float(s.start),
                        duration=float(duration),
                        confidence=conf,
                    )
                )

            return segments, detected_lang, lang_prob
        except Exception as e:
            raise SpeechToTextError(f"Error during speech transcription: {e}")

    def _report_progress(self, position_seconds: float, duration_seconds: float) -> None:
        if self.on_progress and duration_seconds > 0:
            self.on_progress(min(1.0, position_seconds / duration_seconds))

    def get_metadata(self) -> Dict[str, Any]:
        device, compute_type = self._resolve_device_and_compute()
        return {
            "stt_backend": self.name,
            "stt_model": self.model_name,
            "device": device,
            "compute_type": compute_type,
        }
