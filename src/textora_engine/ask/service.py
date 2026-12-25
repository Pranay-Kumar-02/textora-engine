"""
Answers questions from what was said in the videos, and only from that.

A small model can invent things, so every sentence of an answer is compared with the excerpts it was given.
A sentence far from anything in them is left out. The others carry the moment they come closest to, so that
they can be checked. This does not catch an invented detail about the right topic.
"""

from contextlib import contextmanager
from enum import Enum
import itertools
import logging
from pathlib import Path
import re
import threading
from typing import Any, Callable, Dict, Iterator, List, NamedTuple, Optional

from textora_engine.ask import model as answer_model
from textora_engine.search import SearchService

logger = logging.getLogger("textora_engine.ask")

INSTRUCTIONS = """\
You answer questions about the user's videos. Use only the numbered excerpts of what was said in them. \
Do not use anything else you know.
Answer in one to three short sentences of your own. Do not copy conversations. End each sentence with the number \
of the excerpt it comes from, like [2].
If the excerpts do not answer the question, write only: NOT FOUND"""
NOT_FOUND = "NOT FOUND"
MAX_SENTENCES = 4

# Scripts of India and Sri Lanka. Qwen3-1.7B understands questions in them, but its own Hindi and Telugu were
# broken in tests, so it answers in the language of the video there
UNDERSTOOD_ONLY = re.compile("[\u0900-\u0dff]")

# Consecutive lines that are compared with a sentence of the answer, since captions cut sentences into pieces
LINES_COMPARED = 3
# One line of the group is where the sentence was said, unless the whole group is closer by more than this
GROUP_ADVANTAGE = 0.02
MIN_SUPPORT = 0.84

# The model takes about 2 GB of memory, which is given back when nobody asks anything for a while
UNLOAD_AFTER_SECONDS = 600.0

CITATION = re.compile(r"\s*\[(\d+(?:\s*,\s*\d+)*)\]")
SENTENCE_END = re.compile(r"(?:[.!?…。！？।][\"'”’)]*(?:\s*\[[\d\s,]+\])*(?=\s+[^\s\[])|[。！？](?=[^\s\[])|\n+)")


class AnswerModelState(str, Enum):
    UNSUPPORTED = "unsupported"
    MISSING = "missing"
    DOWNLOADING = "downloading"
    FAILED = "failed"
    READY = "ready"


class _Window(NamedTuple):
    excerpt: int
    line: int
    text: str


class AskService:
    def __init__(
        self,
        search: SearchService,
        find_model: Callable[[], Optional[Path]] = answer_model.find_answer_model,
        get_model: Callable[[Callable[[float], None]], Path] = answer_model.get_answer_model,
        load_model: Callable[[Path], Any] = answer_model.AnswerModel,
        supported: Callable[[], bool] = answer_model.is_supported,
        unload_after_seconds: float = UNLOAD_AFTER_SECONDS,
    ):
        self.search = search
        self._find_model = find_model
        self._get_model = get_model
        self._load_model = load_model
        self._unload_after = unload_after_seconds
        self._model: Any = None
        # Part of the model that is downloaded, from 0 to 1
        self.downloaded = 0.0
        self._unloader: Optional[threading.Timer] = None
        # One answer at a time. Two at once would each take twice as long and need more memory
        self._turn = threading.Lock()
        self._state_lock = threading.Lock()
        if not supported():
            self.model_state = AnswerModelState.UNSUPPORTED
        else:
            self.model_state = AnswerModelState.READY if find_model() else AnswerModelState.MISSING

    def request_model(self) -> None:
        """Download the model in the background."""
        with self._state_lock:
            if self.model_state not in (AnswerModelState.MISSING, AnswerModelState.FAILED):
                return
            self.model_state = AnswerModelState.DOWNLOADING
            self.downloaded = 0.0
        threading.Thread(target=self._download, name="answer-model-download", daemon=True).start()

    def _download(self) -> None:
        try:
            self._get_model(self._note_progress)
            self.model_state = AnswerModelState.READY
        except Exception as e:
            logger.warning(str(e))
            self.model_state = AnswerModelState.FAILED

    def _note_progress(self, part: float) -> None:
        self.downloaded = part

    def answer(
        self, org_id: str, question: str, job_id: Optional[str] = None, stop: Optional[threading.Event] = None
    ) -> Iterator[Dict[str, Any]]:
        """
        Yield the answer as events:
        {"type": "waiting"} while another answer is written,
        {"type": "reading", "excerpts": n} once the excerpts are chosen,
        {"type": "sentence", "text", "job_id", "start"} for each sentence, with the moment it comes from,
        {"type": "done", "found": bool, "reason"} at the end. The reason is null, "not_found" or "model".
        Once stop is set, the answer ends early and without a "done" event.
        """
        stop = stop or threading.Event()
        excerpts = self.search.for_question(org_id, question, job_id)
        if not excerpts:
            yield {"type": "done", "found": False, "reason": "not_found"}
            return
        if not self._turn.acquire(blocking=False):
            yield {"type": "waiting"}
            while not self._turn.acquire(timeout=0.2):
                if stop.is_set():
                    return
        try:
            yield {"type": "reading", "excerpts": len(excerpts)}
            model = self._loaded_model()
            if model is None:
                yield {"type": "done", "found": False, "reason": "model"}
                return
            sentences = 0
            for sentence in self._supported_sentences(model, question, excerpts, stop):
                sentences += 1
                yield {"type": "sentence", **sentence}
            if stop.is_set():
                return
            yield {"type": "done", "found": sentences > 0, "reason": None if sentences else "not_found"}
        finally:
            self._turn.release()
            self._unload_later(self._unload_after)

    @property
    def busy(self) -> bool:
        return self._turn.locked()

    @contextmanager
    def borrow_model(self, stop: threading.Event) -> Iterator[Any]:
        """Wait for the model and use it for something else. It is None when it is not ready, or once stop is set."""
        while not self._turn.acquire(timeout=0.2):
            if stop.is_set():
                yield None
                return
        try:
            yield self._loaded_model()
        finally:
            self._turn.release()
            self._unload_later(self._unload_after)

    def _loaded_model(self) -> Any:
        if self.model_state != AnswerModelState.READY:
            return None
        if self._model is None:
            directory = self._find_model()
            if directory is None:
                self.model_state = AnswerModelState.MISSING
                return None
            try:
                self._model = self._load_model(directory)
            except Exception:
                # For example too little free memory. The next question tries again
                logger.exception("The answer model could not be loaded")
        return self._model

    def _unload_later(self, seconds: float) -> None:
        if self._unloader:
            self._unloader.cancel()
        self._unloader = threading.Timer(seconds, self._unload)
        self._unloader.daemon = True
        self._unloader.start()

    def _unload(self) -> None:
        # Each answer restarts the timer when it ends, so nothing is due while one is written
        if self._turn.acquire(blocking=False):
            self._model = None
            self._turn.release()

    def _supported_sentences(
        self, model: Any, question: str, excerpts: List[Dict[str, Any]], stop: threading.Event
    ) -> Iterator[Dict[str, Any]]:
        texts = [" ".join(text for _, text in e["lines"]) for e in excerpts]
        numbered = "\n\n".join(f"[{i + 1}] {text}" for i, text in enumerate(texts))
        support = _Support(self.search.indexer.model(), excerpts)
        seen: set = set()
        given = 0
        request = f"Excerpts:\n\n{numbered}\n\nQuestion: {question}\n\n{_language_note(question)}"
        writing = itertools.takewhile(lambda _: not stop.is_set(), model.write(INSTRUCTIONS, request))
        for sentence in _sentences(writing):
            if stop.is_set():
                return
            if NOT_FOUND in sentence.upper():
                return
            cited = [int(n) - 1 for group in CITATION.findall(sentence) for n in group.split(",")]
            text = CITATION.sub("", sentence).strip()
            if not re.search(r"\w", text) or text in seen:
                continue
            seen.add(text)
            source = support.find(text, [i for i in cited if 0 <= i < len(excerpts)])
            if source is None:
                logger.info("Left out a sentence that the excerpts do not support")
                continue
            yield {"text": text, "job_id": excerpts[source.excerpt]["job_id"],
                   "start": excerpts[source.excerpt]["lines"][source.line][0]}
            given += 1
            if given == MAX_SENTENCES:
                return


class _Support:
    """Finds the lines that a sentence of the answer comes from."""

    def __init__(self, model: Any, excerpts: List[Dict[str, Any]]):
        self._model = model
        self._excerpts = excerpts
        self._windows = [
            _Window(i, at, " ".join(text for _, text in e["lines"][at:at + LINES_COMPARED]))
            for i, e in enumerate(excerpts) for at in range(len(e["lines"]))
        ]
        self._vectors: Any = None

    def find(self, sentence: str, cited: List[int]) -> Optional[_Window]:
        if self._vectors is None:
            self._vectors = self._model.embed_passages([w.text for w in self._windows])
        vector = self._model.embed_passages([sentence])[0]
        scores = self._vectors @ vector
        # The model sometimes gives the wrong number, so another excerpt wins when it is clearly closer
        ranked = sorted(
            range(len(self._windows)),
            key=lambda i: float(scores[i]) + (0.01 if self._windows[i].excerpt in cited else 0.0),
            reverse=True,
        )
        best = self._windows[ranked[0]]
        score = float(scores[ranked[0]])
        if score < MIN_SUPPORT:
            return None
        lines = self._excerpts[best.excerpt]["lines"][best.line:best.line + LINES_COMPARED]
        alone = self._model.embed_passages([text for _, text in lines]) @ vector
        closest = int(alone.argmax())
        return best._replace(line=best.line + closest) if float(alone[closest]) >= score - GROUP_ADVANTAGE else best


def _language_note(question: str) -> str:
    source = "excerpts" if UNDERSTOOD_ONLY.search(question) else "question"
    return f"Write the answer in the language of the {source}."


def _sentences(growing: Iterator[str]) -> Iterator[str]:
    """Cut a text that is still being written into its finished sentences."""
    done, text = 0, ""
    for text in growing:
        while match := SENTENCE_END.search(text, done):
            if sentence := text[done:match.end()].strip():
                yield sentence
            done = match.end()
    if rest := text[done:].strip():
        yield rest
