"""
Finds the moments of an organization's videos where something was said.
"""

import json
import threading
from typing import Any, Dict, List, Optional, Tuple

from textora_engine.db.connection import DatabaseBackend
from textora_engine.search import embedder
from textora_engine.search.index import SearchIndexer
from textora_engine.search.text import Phrase, parse_query, split_words

# A very common word in a large library would otherwise take seconds
MAX_CANDIDATES = 20_000
PREVIEW_MOMENTS = 3
SNIPPET_CHARACTERS = 240
# With more moments than this in a video, their marks show when the passage begins, not the word
MAX_EXACT_STARTS = 60

# Measured with multilingual-e5-small on five videos: the best passage scored 0.82 to 0.91 for 14 topics that
# are in them, and 0.75 to 0.82 for 18 that are not. The ranges touch, so an unrelated result is possible
MIN_SIMILARITY = 0.80
MAX_BELOW_BEST = 0.03
MAX_MEANING_RESULTS = 8

QUESTION_CANDIDATES = 20
# Lower than for search, because the model that reads the excerpts also judges whether they answer the question
MIN_QUESTION_SIMILARITY = 0.78
# Usual constant of reciprocal rank fusion. It keeps one high rank from outweighing two good ones
RANK_OFFSET = 60


class SearchService:
    def __init__(self, db: DatabaseBackend, indexer: SearchIndexer):
        self.db = db
        self.indexer = indexer
        self._vectors: Dict[str, Tuple[Any, Any, Any]] = {}
        self._vectors_lock = threading.Lock()

    def by_words(
        self, org_id: str, query: str, limit: int = 20, offset: int = 0, job_id: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Videos where all words of the query are said close together, best match first.
        Each has a few moments, or all of them when job_id names the video.
        """
        phrases = parse_query(query)
        found = self._matching_passages(org_id, phrases, job_id) if phrases else []
        truncated = len(found) > MAX_CANDIDATES

        videos: Dict[str, Dict[str, Any]] = {}
        for row in found[:MAX_CANDIDATES]:
            words = row["words"].split(" ")
            places = [p.find(words) for p in phrases]
            # Words shared with the next passage only complete a match that begins in this one
            if not all(places) or min(p[0] for p in places) >= row["own_words"]:
                continue
            exact = all(any(tuple(words[i:i + len(p.words)]) == p.words for i in at) for p, at in zip(phrases, places))
            video = videos.setdefault(row["job_id"], {"rank": 0.0, "ids": [], "exact": []})
            video["rank"] = min(video["rank"], row["rank"])
            video["ids"].append(row["id"])
            if exact:
                video["exact"].append(row["id"])

        ordered = sorted(videos.items(), key=lambda item: (not item[1]["exact"], item[1]["rank"], item[0]))
        page = ordered[offset:offset + limit]
        details = self._videos([job for job, _ in page])
        results = []
        for job, video in page:
            if job not in details:
                # Deleted while this search was running
                continue
            ids = sorted(video["ids"])
            if len(ids) <= MAX_EXACT_STARTS:
                starts = [m["start"] for m in self._moments(ids, phrases)]
            else:
                starts = self._passage_starts(ids)
            preferred = sorted(video["exact"])[:PREVIEW_MOMENTS]
            others = [i for i in ids if i not in preferred][:PREVIEW_MOMENTS - len(preferred)]
            shown = ids if job_id else sorted(preferred + others)
            results.append({
                **details[job],
                "moment_count": len(ids),
                "starts": starts,
                "moments": self._moments(shown, phrases),
            })
        return {
            "query": query,
            "video_count": len(ordered),
            "moment_count": sum(len(v["ids"]) for _, v in ordered),
            "truncated": truncated,
            "videos": results,
        }

    def by_meaning(self, org_id: str, query: str) -> List[Dict[str, Any]]:
        """Moments that say something close to the query in other words, closest first."""
        model = self.indexer.model()
        phrases = parse_query(query)
        if model is None or not phrases:
            return []
        ids, vectors = self._load_vectors(org_id)
        if len(ids) == 0:
            return []

        import numpy as np

        scores = vectors @ model.embed_query(query)
        best = float(scores.max())
        moments: List[Dict[str, Any]] = []
        for i in np.argsort(-scores)[:MAX_MEANING_RESULTS * 4]:
            score = float(scores[i])
            if score < max(MIN_SIMILARITY, best - MAX_BELOW_BEST) or len(moments) == MAX_MEANING_RESULTS:
                break
            moment = self._moments([int(ids[i])], phrases)
            # Passages where the words themselves are said are already in the results by word
            if moment and not moment[0].pop("complete"):
                moments.append({**moment[0], "score": round(score, 3)})
        details = self._videos(list({m["job_id"] for m in moments}))
        return [{**details[m["job_id"]], **m} for m in moments if m["job_id"] in details]

    def for_question(
        self, org_id: str, question: str, job_id: Optional[str] = None, limit: int = 6
    ) -> List[Dict[str, Any]]:
        """
        The excerpts most likely to answer a question, best first, or none when nothing comes close.
        Meaning and words are ranked apart and then combined, because each finds what the other misses.
        """
        model = self.indexer.model()
        phrases = parse_query(question)
        if model is None or not phrases:
            return []
        ids, vectors = self._load_vectors(org_id)
        if job_id:
            import numpy as np

            own = {r["id"] for r in self.db.fetchall(
                "SELECT p.id FROM search_passages p JOIN search_videos v ON v.id = p.video_id WHERE v.job_id = ?",
                (job_id,),
            )}
            keep = np.array([int(i) in own for i in ids], dtype=bool)
            ids, vectors = ids[keep], vectors[keep]
        if len(ids) == 0:
            return []

        scores = vectors @ model.embed_query(question)
        if float(scores.max()) < MIN_QUESTION_SIMILARITY:
            return []
        by_meaning = [int(ids[i]) for i in (-scores).argsort()[:QUESTION_CANDIDATES]]
        only_job = "AND j.id = ?" if job_id else ""
        by_words = [r["id"] for r in self.db.fetchall(
            f"""
            SELECT p.id FROM search_words JOIN search_passages p ON p.id = search_words.rowid
            JOIN search_videos v ON v.id = p.video_id JOIN jobs j ON j.id = v.job_id
            WHERE search_words MATCH ? AND j.org_id = ? {only_job}
            ORDER BY bm25(search_words) LIMIT ?
            """,
            (" OR ".join(p.fts() for p in phrases), org_id, *([job_id] if job_id else []), QUESTION_CANDIDATES),
        )]
        points: Dict[int, float] = {}
        for ranking in (by_meaning, by_words):
            for place, passage in enumerate(ranking):
                points[passage] = points.get(passage, 0.0) + 1.0 / (RANK_OFFSET + place)
        chosen = sorted(points, key=lambda i: (-points[i], i))[:limit]
        return self._excerpts(chosen)

    def _excerpts(self, passage_ids: List[int]) -> List[Dict[str, Any]]:
        """Passages with the one that follows, since an answer often continues there. Neighbours are joined."""
        # IDs of one video follow each other, and the next video is ruled out by its video_id
        wanted = sorted({i + step for i in passage_ids for step in (0, 1)})
        rows = {r["id"]: r for r in self.db.fetchall(
            "SELECT p.id, p.video_id, v.job_id, p.text, p.lines_json FROM search_passages p "
            f"JOIN search_videos v ON v.id = p.video_id WHERE p.id IN ({','.join('?' * len(wanted))})",
            tuple(wanted),
        )}
        videos = {rows[i]["video_id"] for i in passage_ids if i in rows}
        excerpts: List[Dict[str, Any]] = []
        for i in wanted:
            row = rows.get(i)
            if row is None or row["video_id"] not in videos:
                continue
            if i not in passage_ids and (i - 1 not in rows or rows[i - 1]["video_id"] != row["video_id"]):
                continue
            lines = _lines(row["text"], json.loads(row["lines_json"]))
            rank = passage_ids.index(i) if i in passage_ids else len(passage_ids)
            last = excerpts[-1] if excerpts else None
            if last and last["job_id"] == row["job_id"] and last["last_id"] == i - 1:
                last["lines"] += lines
                last["last_id"], last["rank"] = i, min(last["rank"], rank)
            else:
                excerpts.append({"job_id": row["job_id"], "lines": lines, "last_id": i, "rank": rank})
        excerpts.sort(key=lambda e: e["rank"])
        return [{"job_id": e["job_id"], "lines": e["lines"]} for e in excerpts]

    def _matching_passages(self, org_id: str, phrases: List[Phrase], job_id: Optional[str]) -> List[Dict[str, Any]]:
        only_job = "AND j.id = ?" if job_id else ""
        return self.db.fetchall(
            f"""
            SELECT p.id, v.job_id, p.own_words, search_words.words AS words, bm25(search_words) AS rank
            FROM search_words JOIN search_passages p ON p.id = search_words.rowid
            JOIN search_videos v ON v.id = p.video_id JOIN jobs j ON j.id = v.job_id
            WHERE search_words MATCH ? AND j.org_id = ? {only_job}
            LIMIT ?
            """,
            (" AND ".join(p.fts() for p in phrases), org_id, *([job_id] if job_id else []), MAX_CANDIDATES + 1),
        )

    def _videos(self, job_ids: List[str]) -> Dict[str, Dict[str, Any]]:
        if not job_ids:
            return {}
        rows = self.db.fetchall(
            f"SELECT job_id, duration FROM search_videos WHERE job_id IN ({','.join('?' * len(job_ids))})",
            tuple(job_ids),
        )
        return {r["job_id"]: r for r in rows}

    def _moments(self, passage_ids: List[int], phrases: List[Phrase]) -> List[Dict[str, Any]]:
        """Describe passages for display, with the time at which the first matching words are said."""
        moments = []
        for at in range(0, len(passage_ids), 500):
            batch = passage_ids[at:at + 500]
            rows = self.db.fetchall(
                "SELECT p.id, v.job_id, p.text, p.lines_json, p.own_words, w.words "
                "FROM search_passages p JOIN search_words w ON w.rowid = p.id JOIN search_videos v ON v.id = p.video_id "
                f"WHERE p.id IN ({','.join('?' * len(batch))}) ORDER BY p.id",
                tuple(batch),
            )
            moments += [self._moment(row, phrases) for row in rows]
        return moments

    @staticmethod
    def _moment(row: Dict[str, Any], phrases: List[Phrase]) -> Dict[str, Any]:
        text, lines = row["text"], json.loads(row["lines_json"])
        words, own = split_words(text), row["own_words"]
        found = [[i for i in p.find(row["words"].split(" ")) if i < own] for p in phrases]
        # A phrase can continue in the next passage. Only the part in this one is shown
        spans = sorted(
            (words[i].start, words[min(i + len(p.words), own) - 1].end) for p, at in zip(phrases, found) for i in at
        )
        first = spans[0][0] if spans else 0
        return {
            "job_id": row["job_id"],
            "start": next((start for start, offset in reversed(lines) if offset <= first), 0.0),
            "snippet": _snippet(text, spans),
            "complete": all(found),
        }

    def _passage_starts(self, passage_ids: List[int]) -> List[float]:
        starts: List[float] = []
        for at in range(0, len(passage_ids), 500):
            batch = passage_ids[at:at + 500]
            rows = self.db.fetchall(
                f"SELECT lines_json FROM search_passages WHERE id IN ({','.join('?' * len(batch))}) ORDER BY id",
                tuple(batch),
            )
            starts += [json.loads(r["lines_json"])[0][0] for r in rows]
        return starts

    def _load_vectors(self, org_id: str) -> Tuple[Any, Any]:
        """Return the passage IDs and vectors of an organization, kept in memory until they change."""
        import numpy as np

        # IDs are never used twice, so these numbers change whenever a video is added or deleted
        state = self.db.fetchone(
            """
            SELECT COUNT(*) AS n, MAX(v.id) AS last, SUM(v.id) AS total
            FROM search_videos v JOIN jobs j ON j.id = v.job_id WHERE j.org_id = ? AND v.vector_model = ?
            """,
            (org_id, embedder.MODEL_ID),
        )
        version = tuple(state.values())
        with self._vectors_lock:
            cached = self._vectors.get(org_id)
            if cached and cached[0] == version:
                return cached[1], cached[2]
            rows = self.db.fetchall(
                """
                SELECT p.id, s.vector FROM jobs j JOIN search_videos v ON v.job_id = j.id
                JOIN search_passages p ON p.video_id = v.id JOIN search_vectors s ON s.passage_id = p.id
                WHERE j.org_id = ? AND v.vector_model = ? ORDER BY p.id
                """,
                (org_id, embedder.MODEL_ID),
            )
            ids = np.array([r["id"] for r in rows], dtype=np.int64)
            vectors = np.frombuffer(b"".join(r["vector"] for r in rows), dtype="<f4").reshape(len(rows), -1 if rows else 0)
            self._vectors[org_id] = (version, ids, vectors)
            return ids, vectors


def _lines(text: str, offsets: List[List[float]]) -> List[Tuple[float, str]]:
    """Split a passage back into its spoken lines, as (seconds, text)."""
    ends = [int(offset) for _, offset in offsets[1:]] + [len(text)]
    return [(start, text[int(offset):end].strip()) for (start, offset), end in zip(offsets, ends)]


def _snippet(text: str, spans: List[Tuple[int, int]]) -> List[Dict[str, Any]]:
    """Cut the text around the first match, as parts that say whether they match."""
    begin, end = 0, len(text)
    if end > SNIPPET_CHARACTERS:
        first = spans[0][0] if spans else 0
        begin = max(0, min(first - SNIPPET_CHARACTERS // 3, end - SNIPPET_CHARACTERS))
        end = begin + SNIPPET_CHARACTERS
        # Do not cut words in half, except in scripts without spaces
        if begin and 0 <= (space := text.find(" ", begin, begin + 30)) and space < (spans[0][0] if spans else end):
            begin = space + 1
        if end < len(text) and (space := text.rfind(" ", end - 30, end)) > begin:
            end = space

    parts: List[Dict[str, Any]] = []
    position = begin
    for start, stop in spans:
        start, stop = max(start, position), min(stop, end)
        if start >= stop:
            continue
        if start > position:
            parts.append({"text": text[position:start], "match": False})
        parts.append({"text": text[start:stop], "match": True})
        position = stop
    if position < end:
        parts.append({"text": text[position:end], "match": False})
    if begin:
        parts.insert(0, {"text": "… ", "match": False})
    if end < len(text):
        parts.append({"text": " …", "match": False})
    return parts
