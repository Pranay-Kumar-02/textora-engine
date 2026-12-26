"""
Finds or downloads the two free models that tell voices apart.

Nemotron 3 Diarization by NVIDIA (OpenMDW 1.1 license), in the ONNX version of the sherpa-onnx project, says when each
voice speaks. WeSpeaker ResNet34 (Apache 2.0 license) tells how alike two voices are. Both run with ONNX Runtime,
which is already installed with faster-whisper, so speaker labels add no dependency.
"""

import hashlib
from importlib.util import find_spec
import logging
import os
from pathlib import Path
import shutil
import tarfile
from typing import Callable, NamedTuple, Optional
import urllib.request
import uuid

from textora_engine.exceptions import SpeechModelUnavailableError

logger = logging.getLogger("textora_engine.diarization")

TURNS_URL = (
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/"
    "sherpa-onnx-nemotron-3-diarization-int8-2026-12-21.tar.bz2"
)
TURNS_BYTES = 67_813_246
TURNS_SHA256 = "cbc655c4bead88b20d4b229b84db6084631a1699170d3c8c5ea38bfa3e5ccf53"
TURNS_FILE = "nemotron-3-diarization.int8.onnx"

VOICE_REPOSITORY = "Wespeaker/wespeaker-voxceleb-resnet34"
VOICE_REVISION = "ff1ac5bca8ef11e90662b879aa923979e0bd277b"
VOICE_FILE = "voxceleb_resnet34.onnx"
VOICE_BYTES = 26_534_127


class SpeakerModels(NamedTuple):
    turns: Path
    voices: Path


def is_supported() -> bool:
    """Whether the packages that run the models are installed."""
    return all(find_spec(name) for name in ("numpy", "onnxruntime", "huggingface_hub"))


def _turns_path() -> Path:
    from huggingface_hub.constants import HF_HOME

    # Next to the other models. The checksum is in the name, so that a new version gets its own place
    return Path(HF_HOME) / "textora" / TURNS_SHA256[:12] / TURNS_FILE


def _voices_path(local_files_only: bool, on_progress: Optional[Callable[[float], None]] = None) -> Path:
    from huggingface_hub import hf_hub_download

    from textora_engine.ask.model import _progress_bar

    shown = {"tqdm_class": _progress_bar(on_progress)} if on_progress else {}
    return Path(hf_hub_download(
        VOICE_REPOSITORY, VOICE_FILE, revision=VOICE_REVISION, local_files_only=local_files_only, **shown
    ))


def find_speaker_models() -> Optional[SpeakerModels]:
    """Return the models on this computer, or None. This never uses the network."""
    if not is_supported() or not _turns_path().is_file():
        return None
    try:
        return SpeakerModels(_turns_path(), _voices_path(local_files_only=True))
    except Exception:
        return None


def get_speaker_models(on_progress: Optional[Callable[[float], None]] = None) -> SpeakerModels:
    """Return the models, downloading them (about 95 MB) if they are not on this computer yet."""
    if not is_supported():
        raise SpeechModelUnavailableError('Speaker labels need: pip install "textora-engine[stt]"')
    found = find_speaker_models()
    if found:
        return found
    logger.info("Downloading the speaker models. This is needed only once.")
    report = on_progress or (lambda done: None)
    share = TURNS_BYTES / (TURNS_BYTES + VOICE_BYTES)
    try:
        if not _turns_path().is_file():
            _download_turns(_turns_path(), lambda done: report(done * share))
        voices = _voices_path(local_files_only=False, on_progress=lambda done: report(share + done * (1 - share)))
        return SpeakerModels(_turns_path(), voices)
    except Exception as e:
        raise SpeechModelUnavailableError(
            "The speaker models are not on this computer and could not be downloaded. "
            f"Connect to the internet once and run: textora-engine models download speakers ({e})"
        )


def _download_turns(target: Path, on_progress: Callable[[float], None]) -> None:
    """Download the packed model, check it, and only then put it in its place."""
    target.parent.mkdir(parents=True, exist_ok=True)
    mark = uuid.uuid4().hex[:8]
    packed, unpacked = target.with_name(f"{mark}.tar.bz2"), target.with_name(f"{mark}.onnx")
    try:
        checksum, done = hashlib.sha256(), 0
        request = urllib.request.Request(TURNS_URL, headers={"User-Agent": "Mozilla/5.0 (compatible; Textora)"})
        with urllib.request.urlopen(request, timeout=60) as response, open(packed, "wb") as file:
            while chunk := response.read(1 << 18):
                file.write(chunk)
                checksum.update(chunk)
                done += len(chunk)
                on_progress(min(1.0, done / TURNS_BYTES))
        if checksum.hexdigest() != TURNS_SHA256:
            raise ValueError("The downloaded file is damaged or was changed")
        with tarfile.open(packed, "r:bz2") as archive:
            # Only the content of this one file is taken, so nothing else in the archive can be written anywhere
            member = next(m for m in archive if m.isfile() and Path(m.name).name == TURNS_FILE)
            with archive.extractfile(member) as source, open(unpacked, "wb") as file:  # type: ignore[union-attr]
                shutil.copyfileobj(source, file)
        os.replace(unpacked, target)
    finally:
        packed.unlink(missing_ok=True)
        unpacked.unlink(missing_ok=True)
