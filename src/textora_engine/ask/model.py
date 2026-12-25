"""
Local language model that writes answers.

It is Qwen3 (Apache 2.0 license), run by CTranslate2. That is already installed with faster-whisper,
so answers add no dependency.
"""

from importlib.util import find_spec
import logging
import os
from pathlib import Path
from typing import Any, Callable, Iterator, List, Optional, Sequence

from textora_engine.exceptions import SpeechModelUnavailableError

logger = logging.getLogger("textora_engine.ask")

REPOSITORY = "jncraton/Qwen3-1.7B-ct2-int8"
REVISION = "4d92852b8d2733fe891aabec779e1d9c8a2f419c"
FILES = ("config.json", "tokenizer.json", "vocabulary.json", "model.bin")

MAX_ANSWER_TOKENS = 320


def is_supported() -> bool:
    """Whether the packages that run the model are installed."""
    return all(find_spec(name) for name in ("ctranslate2", "tokenizers", "huggingface_hub"))


def _fetch(local_files_only: bool, on_progress: Optional[Callable[[float], None]] = None) -> Path:
    from huggingface_hub import hf_hub_download

    for name in FILES:
        # The last file is nearly all of the download, so its progress stands for the whole
        shown = {"tqdm_class": _progress_bar(on_progress)} if on_progress and name == FILES[-1] else {}
        path = hf_hub_download(REPOSITORY, name, revision=REVISION, local_files_only=local_files_only, **shown)
    return Path(path).parent


def _progress_bar(on_progress: Callable[[float], None]) -> Any:
    from tqdm import tqdm

    class Progress(tqdm):
        def update(self, n: Optional[float] = 1) -> Optional[bool]:
            shown = super().update(n)
            if self.total:
                on_progress(min(1.0, self.n / self.total))
            return shown

    return Progress


def find_answer_model() -> Optional[Path]:
    """Return the directory of the model on this computer, or None. This never uses the network."""
    if not is_supported():
        return None
    try:
        return _fetch(local_files_only=True)
    except Exception:
        return None


def get_answer_model(on_progress: Optional[Callable[[float], None]] = None) -> Path:
    """Return the directory of the model, downloading it (about 1.7 GB) if it is not on this computer yet."""
    if not is_supported():
        raise SpeechModelUnavailableError('Answers need: pip install "textora-engine[stt]"')
    directory = find_answer_model()
    if directory:
        return directory
    logger.info("Downloading the answer model. This is needed only once.")
    try:
        return _fetch(local_files_only=False, on_progress=on_progress)
    except Exception as e:
        raise SpeechModelUnavailableError(
            "The answer model is not on this computer and could not be downloaded. "
            f"Connect to the internet once and run: textora-engine models download answers ({e})"
        )


class AnswerModel:
    def __init__(self, directory: Path):
        import ctranslate2
        from tokenizers import Tokenizer

        self._tokenizer = Tokenizer.from_file(str(directory / "tokenizer.json"))
        # Half the processor, so that the computer stays usable while an answer is written
        self._generator = ctranslate2.Generator(
            str(directory), device="cpu", compute_type="int8", intra_threads=max(1, min(8, (os.cpu_count() or 2) // 2))
        )

    def _prompt(self, instructions: str, request: str) -> List[str]:
        # The empty thinking block makes Qwen3 answer directly instead of reasoning at length first
        prompt = (
            f"<|im_start|>system\n{_plain(instructions)}<|im_end|>\n<|im_start|>user\n{_plain(request)}<|im_end|>\n"
            "<|im_start|>assistant\n<think>\n\n</think>\n\n"
        )
        return self._tokenizer.encode(prompt, add_special_tokens=False).tokens

    def weigh(self, instructions: str, requests: List[str], answers: Sequence[str]) -> List[List[float]]:
        """For each request, how strongly the model leans to each of these answers. Only their first part is weighed."""
        import numpy as np

        prompts = [self._prompt(instructions, request) for request in requests]
        first = [self._tokenizer.encode(answer, add_special_tokens=False).ids[0] for answer in answers]
        scores = np.array(self._generator.forward_batch(prompts))
        return [[float(scores[i, len(prompt) - 1, token]) for token in first] for i, prompt in enumerate(prompts)]

    def write(self, instructions: str, request: str) -> Iterator[str]:
        """Yield the whole text written so far, each time it grows."""
        written: List[int] = []
        steps = self._generator.generate_tokens(
            self._prompt(instructions, request),
            max_length=MAX_ANSWER_TOKENS,
            sampling_topk=1,
            end_token=["<|im_end|>", "<|endoftext|>"],
        )
        for step in steps:
            written.append(step.token_id)
            text = self._tokenizer.decode(written)
            # A character can be split over several tokens
            if not text.endswith("\ufffd"):
                yield text


def _plain(text: str) -> str:
    """Take away the marks that separate speakers, so that a transcript cannot pretend to be one."""
    return text.replace("<|", "< |")
