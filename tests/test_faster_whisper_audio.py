"""
Tests for how audio reaches faster-whisper. They need the stt extra, but not a speech model.
"""

from pathlib import Path
from types import SimpleNamespace
import wave

import pytest

np = pytest.importorskip("numpy")

from textora_engine.exceptions import SpeechModelUnavailableError
from textora_engine.models import ErrorCategory
from textora_engine.stt.faster_whisper_provider import FasterWhisperProvider, find_model, get_model, load_audio


def write_wav(path: Path, samples, rate: int = 16000, channels: int = 1) -> Path:
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(channels)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(np.array(samples, dtype="<i2").tobytes())
    return path


def test_extracted_audio_is_loaded_as_samples(tmp_path):
    audio = load_audio(write_wav(tmp_path / "a.wav", [0, 16384, -32768]))
    assert audio.dtype == np.float32
    assert audio.tolist() == [0.0, 0.5, -1.0]


@pytest.mark.parametrize("options", [{"rate": 44100}, {"channels": 2}])
def test_other_wav_formats_are_left_to_faster_whisper(tmp_path, options):
    path = write_wav(tmp_path / "a.wav", [0, 1, 2, 3], **options)
    assert load_audio(path) == str(path)


def test_other_files_are_left_to_faster_whisper(tmp_path):
    path = tmp_path / "a.mp3"
    path.write_bytes(b"not a wav file")
    assert load_audio(path) == str(path)


def test_transcribe_reports_progress_and_passes_samples_to_the_model(tmp_path):
    received = []

    class Model:
        def transcribe(self, audio, **options):
            received.append(audio)
            segments = [SimpleNamespace(text=" Hello.", start=0.0, end=2.0, avg_logprob=-0.1),
                        SimpleNamespace(text=" ", start=2.0, end=4.0, avg_logprob=-0.1)]
            return iter(segments), SimpleNamespace(language="en", language_probability=0.9, duration=4.0)

    provider = FasterWhisperProvider()
    provider._model = Model()
    progress = []
    provider.on_progress = progress.append
    segments, language, _ = provider.transcribe(write_wav(tmp_path / "a.wav", [0] * 100))
    assert isinstance(received[0], np.ndarray)
    assert ([s.text for s in segments], language) == (["Hello."], "en")
    assert progress == [0.0, 0.5, 1.0]


def fake_download(monkeypatch, directory: Path, online: bool = True) -> list:
    """Replace the model download. Returns the list of requests that would use the network."""
    utils = pytest.importorskip("faster_whisper.utils")
    network = []

    def download_model(size, local_files_only=False):
        if not local_files_only:
            network.append(size)
            if not online:
                raise ConnectionError("offline")
            for name in ("config.json", "model.bin", "tokenizer.json"):
                (directory / name).write_text("{}")
        return str(directory)

    monkeypatch.setattr(utils, "download_model", download_model)
    return network


def test_model_is_downloaded_once_and_then_used_without_network(tmp_path, monkeypatch):
    network = fake_download(monkeypatch, tmp_path)
    (tmp_path / "config.json").write_text("{}")  # what an interrupted download leaves
    assert find_model("base") is None
    assert get_model("base") == tmp_path
    assert get_model("base") == tmp_path
    assert network == ["base"]


def test_missing_model_without_internet_explains_what_to_do(tmp_path, monkeypatch):
    fake_download(monkeypatch, tmp_path, online=False)
    with pytest.raises(SpeechModelUnavailableError, match="models download small") as error:
        get_model("small")
    assert error.value.category == ErrorCategory.NETWORK_ERROR
