"""
Local model that places texts with a similar meaning close to each other.

It is multilingual-e5-small (MIT license, about 100 languages), run by ONNX Runtime. That is already
installed with faster-whisper, so search by meaning adds no dependency.
"""

from importlib.util import find_spec
import logging
import os
from pathlib import Path
from typing import Any, List, Optional

from textora_engine.exceptions import SpeechModelUnavailableError

logger = logging.getLogger("textora_engine.search")

REPOSITORY = "Xenova/multilingual-e5-small"
# A fixed revision, because vectors of different models cannot be compared
REVISION = "761b726dd34fb83930e26aab4e9ac3899aa1fa78"
MODEL_FILE = "onnx/model_quantized.onnx"
TOKENIZER_FILE = "tokenizer.json"

MODEL_ID = f"{REPOSITORY}@{REVISION[:12]}"
DIMENSIONS = 384
MAX_TOKENS = 256


def is_supported() -> bool:
    """Whether the packages that run the model are installed."""
    return all(find_spec(name) for name in ("numpy", "onnxruntime", "tokenizers", "huggingface_hub"))


def _fetch(local_files_only: bool) -> Path:
    from huggingface_hub import hf_hub_download

    for name in (TOKENIZER_FILE, MODEL_FILE):
        path = hf_hub_download(REPOSITORY, name, revision=REVISION, local_files_only=local_files_only)
    return Path(path).parent.parent


def find_search_model() -> Optional[Path]:
    """Return the directory of the model on this computer, or None. This never uses the network."""
    if not is_supported():
        return None
    try:
        return _fetch(local_files_only=True)
    except Exception:
        return None


def get_search_model() -> Path:
    """Return the directory of the model, downloading it (about 135 MB) if it is not on this computer yet."""
    if not is_supported():
        raise SpeechModelUnavailableError('Search by meaning needs: pip install "textora-engine[stt]"')
    directory = find_search_model()
    if directory:
        return directory
    logger.info("Downloading the search model. This is needed only once.")
    try:
        return _fetch(local_files_only=False)
    except Exception as e:
        raise SpeechModelUnavailableError(
            "The search model is not on this computer and could not be downloaded. "
            f"Connect to the internet once and run: textora-engine models download search ({e})"
        )


class SearchModel:
    """Turns texts into vectors of length 1, so that their dot product says how close they are in meaning."""

    def __init__(self, directory: Path):
        import onnxruntime
        from tokenizers import Tokenizer

        options = onnxruntime.SessionOptions()
        # Leave room for speech recognition and for the rest of the computer
        options.intra_op_num_threads = max(1, min(4, (os.cpu_count() or 2) // 2))
        self._session = onnxruntime.InferenceSession(
            str(directory / MODEL_FILE), options, providers=["CPUExecutionProvider"]
        )
        self._inputs = {i.name for i in self._session.get_inputs()}
        self._tokenizer = Tokenizer.from_file(str(directory / TOKENIZER_FILE))
        self._tokenizer.enable_truncation(MAX_TOKENS)
        self._tokenizer.enable_padding(pad_id=1, pad_token="<pad>")

    def embed_passages(self, texts: List[str]) -> Any:
        return self._embed([f"passage: {text}" for text in texts])

    def embed_query(self, text: str) -> Any:
        return self._embed([f"query: {text}"])[0]

    def _embed(self, texts: List[str]) -> Any:
        import numpy as np

        encoded = self._tokenizer.encode_batch(texts)
        ids = np.array([e.ids for e in encoded], dtype=np.int64)
        mask = np.array([e.attention_mask for e in encoded], dtype=np.int64)
        inputs = {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}
        hidden = self._session.run(None, {k: v for k, v in inputs.items() if k in self._inputs})[0]
        weights = mask[..., None].astype(np.float32)
        vectors = (hidden * weights).sum(axis=1) / weights.sum(axis=1)
        return (vectors / np.linalg.norm(vectors, axis=1, keepdims=True)).astype(np.float32)
