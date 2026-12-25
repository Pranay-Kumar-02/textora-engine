"""
Finds the sentences of a video that were also said in other videos.
"""

from collections import Counter
import json
import math
import threading
from typing import Any, Dict, List, Optional, Set, Tuple

from textora_engine.db.connection import DatabaseBackend
from textora_engine.search import embedder
from textora_engine.search.index import SearchIndexer
from textora_engine.search.text import Statement, split_words

# Measured with multilingual-e5-small on five videos and on 24 pairs of sentences written for it. The closeness
# of two sentences is not enough, because a long, general sentence is close to everything about its topic. So the
# average closeness of each to its own video is taken away. The least that is taken away keeps a sentence that
# fits nowhere, in a short video about something else, from looking like a match
NEIGHBOURS = 10
MIN_NEARNESS = 0.89
WORDS_WEIGHT = 0.05
MIN_SCORE = 0.07
CANDIDATES = 5


def nearness(vectors: Any) -> Any:
    """How close each sentence is to the sentences of its own video that are closest to it."""
    import numpy as np

    if len(vectors) < 2:
        return np.zeros(len(vectors), dtype=np.float32)
    scores = vectors @ vectors.T
    np.fill_diagonal(scores, -1.0)
    count = min(NEIGHBOURS, len(vectors) - 1)
    return np.partition(scores, -count, axis=1)[:, -count:].mean(axis=1)


class RepeatFinder:
    def __init__(self, db: DatabaseBackend, indexer: SearchIndexer):
        self.db = db
        self.indexer = indexer
        self._last: Optional[Tuple[Any, Dict[str, Any]]] = None
        self._lock = threading.Lock()

    def find(self, org_id: str, job_id: str) -> Dict[str, Any]:
        """
        Compare a video with the other videos of its organization.
        "ready" is false until the sentences of this video are in the index. "waiting" counts the other
        videos that are not compared yet.
        """
        rows = self.db.fetchall(
            """
            SELECT v.id, j.id AS job_id, s.model FROM jobs j JOIN search_videos v ON v.job_id = j.id
            LEFT JOIN search_statements s ON s.video_id = v.id WHERE j.org_id = ? ORDER BY v.id
            """,
            (org_id,),
        )
        videos = [(r["id"], r["job_id"]) for r in rows if r["model"] == embedder.MODEL_ID]
        own = next((video_id for video_id, job in videos if job == job_id), None)
        result = {
            "ready": own is not None,
            "compared": len([v for v, _ in videos if v != own]) if own is not None else 0,
            "waiting": len([r for r in rows if r["model"] != embedder.MODEL_ID and r["job_id"] != job_id]),
            "sentences": 0,
            "repeats": [],
        }
        if own is None:
            return result
        # IDs are never used twice, so this list changes whenever a video is added or deleted
        key = (org_id, own, tuple(videos))
        with self._lock:
            if self._last is None or self._last[0] != key:
                self._last = (key, self._compare(own, [v for v in videos if v[0] != own]))
            return {**result, **self._last[1]}

    def _load(self, video_id: int) -> Tuple[List[Statement], Any]:
        import numpy as np

        row = self.db.fetchone("SELECT statements_json, vectors FROM search_statements WHERE video_id = ?", (video_id,))
        statements = [Statement(*s) for s in json.loads(row["statements_json"])] if row else []
        vectors = np.frombuffer(row["vectors"] if row else b"", dtype="<f2").astype(np.float32)
        return statements, vectors.reshape(len(statements), -1 if statements else 0)

    def _compare(self, own: int, others: List[Tuple[int, str]]) -> Dict[str, Any]:
        import numpy as np

        statements, vectors = self._load(own)
        if not statements:
            return {"sentences": 0, "repeats": []}
        near = np.maximum(nearness(vectors), MIN_NEARNESS)

        # One video at a time, so that a large library does not have to fit into memory
        candidates: List[List[Tuple[float, str, Statement]]] = [[] for _ in statements]
        for video_id, job_id in others:
            said, their_vectors = self._load(video_id)
            if not said:
                continue
            their_near = np.maximum(nearness(their_vectors), MIN_NEARNESS)
            scores = 2 * (vectors @ their_vectors.T) - near[:, None] - their_near[None]
            for i in np.flatnonzero(scores.max(axis=1) >= MIN_SCORE - WORDS_WEIGHT):
                best = np.argsort(-scores[i])[:CANDIDATES]
                candidates[i] += [(float(scores[i, j]), job_id, said[j]) for j in best]
                candidates[i] = sorted(candidates[i], key=lambda c: -c[0])[:CANDIDATES]

        words = [{w.text for w in split_words(s.text)} for s in statements]
        their_words = [[{w.text for w in split_words(c[2].text)} for c in found] for found in candidates]
        counts = Counter(word for one in [*words, *(w for found in their_words for w in found)] for word in one)
        total = sum(1 for _ in words) + sum(map(len, their_words))
        weights = {word: math.log((total + 1) / count) for word, count in counts.items()}

        repeats = []
        for statement, mine, found, theirs in zip(statements, words, candidates, their_words):
            scored = [(c[0] + WORDS_WEIGHT * _shared(mine, other, weights), c) for c, other in zip(found, theirs)]
            score, best = max(scored, key=lambda s: s[0], default=(0.0, None))
            if best and score >= MIN_SCORE:
                repeats.append({
                    "start": statement.start, "end": statement.end,
                    "from": statement.first, "to": statement.last, "text": statement.text,
                    "also": {"job_id": best[1], "start": best[2].start, "text": best[2].text},
                })
        return {"sentences": len(statements), "repeats": repeats}


def _shared(words: Set[str], other: Set[str], weights: Dict[str, float]) -> float:
    """The part of a sentence's words that the other one has too. Rare words count more."""
    beginnings = {w[:5] for w in other if len(w) > 4}
    shared = sum(weights[w] for w in words if w in other or (len(w) > 4 and w[:5] in beginnings))
    return shared / max(sum(weights[w] for w in words), 1e-9)
