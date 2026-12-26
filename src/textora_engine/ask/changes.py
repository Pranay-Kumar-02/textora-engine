"""
Shows what was said about a topic over time, and which later sentences seem to go against earlier ones.

The search model finds the sentences about the topic. The model that writes answers then compares them two by two.
It only gets to pick one of three words, so it cannot invent anything, but it can pick the wrong one.
"""

import json
import re
import threading
from typing import Any, Dict, Iterator, List, NamedTuple, Optional, Tuple
import unicodedata

from textora_engine.ask.service import AskService
from textora_engine.db.connection import DatabaseBackend
from textora_engine.diarization.speakers import named_speaker
from textora_engine.discovery.dates import video_date
from textora_engine.search import SearchIndexer, embedder
from textora_engine.search.text import ACCENTS, UNSPACED, Statement, parse_query

INSTRUCTIONS = "You label pairs of sentences."
QUESTION = 'Premise: "{before}"\nHypothesis: "{after}"\n\nAnswer with one word: same, contradiction, or unrelated.'
LABELS = ("contradiction", "same", "unrelated")
# Chosen on 60 written pairs of sentences and 100 real ones. Then tried on others: it found 8 of 12 written changes
# and none in 12 pairs without one, but also marked 7 of 160 pairs from courses, where nothing changed
MIN_CONTRADICTION = 3.0

# All sentences are a little close to a short topic, so what they have in common is taken away first. In a small
# library that would be the topic itself, so these sentences about nothing in particular are mixed in
COMMON_SENTENCES = (
    "Hello and welcome back.", "Thank you very much for watching.", "We went there with the whole family last summer.",
    "It costs less than you would expect.", "I think that is a good idea.", "The house was built a long time ago.",
    "You take the first one and put it on the left.", "There are three things that you need to know.",
    "She asked him why he had not called.", "The water was cold and very clear.", "Let me show you how this works.",
    "Most people do not know this.", "The first number is larger than the second.", "He was born in a small village.",
    "And that is why the result is not the same.", "Eat something before you leave.",
    "The new version is faster than the old one.", "They played until it got dark.",
    "The government wants to change the law.", "Turn it slowly until it stops.",
)
COMMON_WEIGHT = 100
# Measured with 20 topics on 19 videos, of which 6 were written for it: 158 of 174 sentences found were right
WORDS_WEIGHT = 0.2
MIN_SCORE = 0.36

MOMENTS_PER_VIDEO = 3
MAX_MOMENTS = 24
MAX_PAIRS = 24
# The model takes about 60 MB more for each pair at the same time
PAIRS_AT_ONCE = 4
# Longer ones hold several thoughts, and the model then finds a difference somewhere
MAX_WORDS_COMPARED = 60


class Moment(NamedTuple):
    job_id: str
    date: Optional[str]
    start: float
    text: str
    vector: Any
    speaker: Optional[str] = None


def _folded(text: str) -> str:
    """Lower case and without accents, like the words of a query."""
    return ACCENTS.sub("", unicodedata.normalize("NFKD", text).casefold())


def _word_patterns(topic: str) -> List[Any]:
    """Finds each word of the topic in a text, also with another ending: "stretching" finds "stretch"."""
    patterns = []
    for phrase in parse_query(topic):
        *first, last = phrase.words
        ending = max(4, len(last) - 3)
        parts = [re.escape(word) for word in first] + [re.escape(last[:ending]) + (r"\w*" if len(last) >= 4 else r"(?!\w)")]
        joined = r"[\W_]*".join(parts)
        patterns.append(re.compile(joined if UNSPACED.search(last) else rf"(?<!\w){joined}"))
    return patterns


def comes_before(one: Optional[str], other: Optional[str]) -> bool:
    """Whether a date is certainly earlier. "2024" and "2024-05" can be in any order."""
    return bool(one and other and one < other and not other.startswith(one))


def are_different_people(one: Moment, other: Moment) -> bool:
    """Only when both have a name, because "Speaker 1" of one video can be "Speaker 2" of another."""
    return bool(one.speaker and other.speaker and one.speaker.casefold() != other.speaker.casefold())


class ChangeFinder:
    def __init__(self, db: DatabaseBackend, indexer: SearchIndexer, ask: AskService):
        self.db = db
        self.indexer = indexer
        self.ask = ask

    def find(self, org_id: str, topic: str, stop: Optional[threading.Event] = None) -> Iterator[Dict[str, Any]]:
        """
        Yield what was found as events:
        {"type": "moments", "moments": [{"job_id", "date", "start", "text", "speaker"}]}, oldest first, those without a
        date last. The speaker is the name someone gave, or null,
        {"type": "waiting"} while an answer is written with the same model,
        {"type": "comparing", "done": n, "total": n} as the comparison goes on,
        {"type": "change", "before": n, "after": n} for two moments, by their place in the list,
        {"type": "done", "compared": n, "reason"} at the end. The reason is null, "not_found", "dates" when there are
        no two dates to compare, "people" when only different people could be compared, "long" when the sentences are too long, or "model" when the answer model is not ready.
        Once stop is set, this ends early and without a "done" event.
        """
        stop = stop or threading.Event()
        moments = self._moments(org_id, topic)
        yield {"type": "moments", "moments": [
            {"job_id": m.job_id, "date": m.date, "start": m.start, "text": m.text, "speaker": m.speaker} for m in moments
        ]}
        if not moments:
            yield {"type": "done", "compared": 0, "reason": "not_found"}
            return
        pairs = self._pairs(moments)
        if not pairs:
            yield {"type": "done", "compared": 0, "reason": self._why_no_pairs(moments)}
            return
        if self.ask.busy:
            yield {"type": "waiting"}
        else:
            # Opening the model can take a while, so say already what comes
            yield {"type": "comparing", "done": 0, "total": len(pairs)}
        with self.ask.borrow_model(stop) as model:
            if stop.is_set():
                return
            if model is None:
                yield {"type": "done", "compared": 0, "reason": "model"}
                return
            changed: set = set()
            for at in range(0, len(pairs), PAIRS_AT_ONCE):
                if at:
                    yield {"type": "comparing", "done": at, "total": len(pairs)}
                if stop.is_set():
                    return
                some = pairs[at:at + PAIRS_AT_ONCE]
                for before, after in self._contradicting(model, moments, some):
                    # One earlier sentence is enough to show that a later one is different
                    if after not in changed:
                        changed.add(after)
                        yield {"type": "change", "before": before, "after": after}
        yield {"type": "done", "compared": len(pairs), "reason": None}

    def _moments(self, org_id: str, topic: str) -> List[Moment]:
        """The sentences closest to the topic, a few from each video."""
        import numpy as np

        model = self.indexer.model()
        words = _word_patterns(topic)
        if model is None or not words:
            return []
        rows = self.db.fetchall(
            """
            SELECT j.id AS job_id, j.metadata_json, s.statements_json, s.vectors, l.lines_json, l.names_json FROM jobs j
            JOIN search_videos v ON v.job_id = j.id JOIN search_statements s ON s.video_id = v.id
            LEFT JOIN speaker_labels l ON l.job_id = j.id
            WHERE j.org_id = ? AND s.model = ? AND s.statements_json != '[]' ORDER BY v.id
            """,
            (org_id, embedder.MODEL_ID),
        )
        if not rows:
            return []
        said = [(row, Statement(*s)) for row in rows for s in json.loads(row["statements_json"])]
        vectors = np.frombuffer(b"".join(row["vectors"] for row in rows), dtype="<f2").reshape(len(said), -1).astype(np.float32)

        common = model.embed_passages(list(COMMON_SENTENCES)).mean(axis=0)
        middle = (vectors.sum(axis=0) + COMMON_WEIGHT * common) / (len(said) + COMMON_WEIGHT)
        wanted = model.embed_query(topic) - middle
        apart = vectors - middle
        lengths = np.linalg.norm(apart, axis=1) * np.linalg.norm(wanted)
        scores = apart @ wanted / np.maximum(lengths, 1e-9)

        # The words of the topic count too, and those that are seldom said count more
        texts = [_folded(statement.text) for _, statement in said]
        found = np.array([[word.search(text) is not None for text in texts] for word in words], dtype=np.float32)
        rarity = np.log((len(said) + 1) / (found.sum(axis=1) + 0.5))
        scores += WORDS_WEIGHT * (rarity @ found) / max(float(rarity.sum()), 1e-9)

        moments: List[Moment] = []
        from_video: Dict[str, int] = {}
        for i in np.argsort(-scores):
            row, statement = said[i]
            if scores[i] < MIN_SCORE or len(moments) == MAX_MOMENTS:
                break
            if from_video.get(row["job_id"], 0) < MOMENTS_PER_VIDEO:
                from_video[row["job_id"]] = from_video.get(row["job_id"], 0) + 1
                day = video_date(json.loads(row["metadata_json"] or "{}"))["date"]
                speaker = named_speaker(row, statement.start, statement.end) if row["names_json"] else None
                moments.append(Moment(row["job_id"], day, statement.start, statement.text, vectors[i], speaker))
        return sorted(moments, key=lambda m: (m.date is None, m.date or "", m.job_id, m.start))

    @staticmethod
    def _why_no_pairs(moments: List[Moment]) -> str:
        dated = [(a, b) for a in moments for b in moments if comes_before(a.date, b.date)]
        if not dated:
            return "dates"
        return "people" if all(are_different_people(a, b) for a, b in dated) else "long"

    @staticmethod
    def _pairs(moments: List[Moment]) -> List[Tuple[int, int]]:
        """Sentences of an earlier and a later video, those closest in meaning first. Not of two people with other names."""
        short = [i for i, m in enumerate(moments) if len(m.text.split()) <= MAX_WORDS_COMPARED]
        pairs = [(a, b) for a in short for b in short if comes_before(moments[a].date, moments[b].date)
                 and not are_different_people(moments[a], moments[b])]
        pairs.sort(key=lambda p: -float(moments[p[0]].vector @ moments[p[1]].vector))
        return pairs[:MAX_PAIRS]

    @staticmethod
    def _contradicting(model: Any, moments: List[Moment], pairs: List[Tuple[int, int]]) -> List[Tuple[int, int]]:
        """Both orders have to agree, because the model is easily misled in one of them."""
        for turned in (False, True):
            if not pairs:
                return []
            texts = [(moments[a].text, moments[b].text) for a, b in pairs]
            requests = [QUESTION.format(before=b if turned else a, after=a if turned else b) for a, b in texts]
            scores = model.weigh(INSTRUCTIONS, requests, LABELS)
            pairs = [p for p, (against, *others) in zip(pairs, scores) if against - max(others) >= MIN_CONTRADICTION]
        return pairs
