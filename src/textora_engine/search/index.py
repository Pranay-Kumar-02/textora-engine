"""
Keeps the search index up to date with the finished videos.
"""

from dataclasses import astuple
from datetime import datetime, timezone
from enum import Enum
import json
import logging
from pathlib import Path
import sqlite3
import threading
from typing import Any, Callable, Dict, Optional

from textora_engine.db.connection import DatabaseBackend
from textora_engine.db.repositories import ArtifactRepository
from textora_engine.domain.entities import ArtifactType, JobState
from textora_engine.search import embedder
from textora_engine.search.text import SHARED_WORDS, build_passages, split_lines, split_statements, split_words
from textora_engine.storage.library import LibraryFiles

logger = logging.getLogger("textora_engine.search")

EMBED_BATCH = 16


class SearchModelState(str, Enum):
    UNSUPPORTED = "unsupported"
    MISSING = "missing"
    DOWNLOADING = "downloading"
    FAILED = "failed"
    READY = "ready"


class SearchIndexer:
    """
    Adds finished videos to the search index, including those from before search existed.

    Words are added first, because that is quick. Vectors for search by meaning follow when the model is on
    this computer. It runs in its own thread, so that a long transcription does not hold it up.
    """

    def __init__(
        self,
        db: DatabaseBackend,
        find_model: Callable[[], Optional[Path]] = embedder.find_search_model,
        get_model: Callable[[], Path] = embedder.get_search_model,
        load_model: Callable[[Path], Any] = embedder.SearchModel,
        supported: Callable[[], bool] = embedder.is_supported,
        library_dir: Optional[Path] = None,
    ):
        """library_dir is the current output folder, to find the texts of a library that was moved."""
        self.db = db
        self._artifacts = ArtifactRepository(db)
        self._library = LibraryFiles(self._artifacts, library_dir) if library_dir else None
        self._find_model = find_model
        self._get_model = get_model
        self._load_model = load_model
        self._model: Any = None
        self._model_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._wake = threading.Event()
        self._download_requested = False
        self.running = False
        if not supported():
            self.model_state = SearchModelState.UNSUPPORTED
        else:
            self.model_state = SearchModelState.READY if find_model() else SearchModelState.MISSING

    def model(self) -> Any:
        """Return the loaded model, or None while it is not on this computer."""
        if self.model_state != SearchModelState.READY:
            return None
        with self._model_lock:
            if self._model is None:
                directory = self._find_model()
                if directory is None:
                    self.model_state = SearchModelState.MISSING
                    return None
                try:
                    self._model = self._load_model(directory)
                except Exception:
                    # For example a damaged file. Search by word keeps working
                    logger.exception("The search model could not be loaded")
                    self.model_state = SearchModelState.FAILED
            return self._model

    def request_model(self) -> None:
        """Download the model in the background."""
        if self.model_state in (SearchModelState.MISSING, SearchModelState.FAILED):
            self.model_state = SearchModelState.DOWNLOADING
            self._download_requested = True
            self._wake.set()

    def start(self, poll_interval_seconds: float = 2.0) -> threading.Thread:
        self.running = True
        thread = threading.Thread(
            target=self._run_forever, args=(poll_interval_seconds,), name="search-indexer", daemon=True
        )
        thread.start()
        return thread

    def stop(self) -> None:
        self._stop_event.set()
        self._wake.set()

    def _run_forever(self, poll_interval_seconds: float) -> None:
        while not self._stop_event.is_set():
            self._wake.clear()
            try:
                self.update()
            except Exception:
                logger.exception("The search index could not be updated")
            self._wake.wait(poll_interval_seconds)

    def update(self) -> None:
        """Bring the index up to date."""
        self.index_words()
        if self._download_requested:
            self._download_requested = False
            try:
                self._get_model()
                self.model_state = SearchModelState.READY
            except Exception as e:
                logger.warning(str(e))
                self.model_state = SearchModelState.FAILED
        while not self._stop_event.is_set() and (self._embed_batch() or self._embed_statements()):
            # A video that finished meanwhile should be found by its words right away
            self.index_words()

    def index_words(self) -> int:
        """Add the finished videos that are not in the index yet. Returns how many were added."""
        rows = self.db.fetchall(
            """
            SELECT j.id FROM jobs j LEFT JOIN search_videos v ON v.job_id = j.id
            WHERE j.state = ? AND v.job_id IS NULL ORDER BY j.created_at
            """,
            (JobState.COMPLETED.value,),
        )
        added = 0
        for row in rows:
            if self._stop_event.is_set():
                break
            try:
                self._add_video(row["id"], self._read_segments(self._find_segments(row["id"])))
                added += 1
            except sqlite3.IntegrityError:
                # The video was deleted, or another server added it, since the list was read
                continue
        return added

    def _find_segments(self, job_id: str) -> Optional[Path]:
        files = [a for a in self._artifacts.list_by_job(job_id) if a.artifact_type == ArtifactType.SEGMENTS_JSON]
        if not files:
            return None
        newest = max(files, key=lambda a: a.created_at)
        path = self._library.find(newest) if self._library else None
        return path if path and path.is_file() else Path(newest.storage_path)

    @staticmethod
    def _read_segments(path: Optional[Path]) -> list:
        try:
            data = json.loads(Path(path or "").read_text(encoding="utf-8"))
            return [s for s in data["segments"] if isinstance(s, dict)]
        except (OSError, ValueError, KeyError, TypeError) as e:
            logger.warning(f"No text to search in {path}: {e}")
            return []

    def _add_video(self, job_id: str, segments: list) -> None:
        passages = build_passages(segments)
        words = [[w.text for w in split_words(p["text"])] for p in passages]
        duration = max((float(s.get("end") or s.get("start") or 0.0) for s in segments), default=0.0)
        with self.db.transaction() as conn:
            video_id = conn.execute(
                "INSERT INTO search_videos (job_id, duration, passages, indexed_at) VALUES (?, ?, ?, ?)",
                (job_id, duration, len(passages), datetime.now(timezone.utc).isoformat()),
            ).lastrowid
            for i, passage in enumerate(passages):
                passage_id = conn.execute(
                    "INSERT INTO search_passages (video_id, text, lines_json, own_words) VALUES (?, ?, ?, ?)",
                    (video_id, passage["text"], json.dumps(passage["lines"]), len(words[i])),
                ).lastrowid
                following = words[i + 1][:SHARED_WORDS] if i + 1 < len(words) else []
                conn.execute(
                    "INSERT INTO search_words (rowid, words) VALUES (?, ?)",
                    (passage_id, " ".join(words[i] + following)),
                )

    def _embed_batch(self) -> bool:
        """Add vectors to some passages. Returns False when there is nothing left to do."""
        if self.model_state != SearchModelState.READY:
            return False
        video = self.db.fetchone(
            "SELECT id FROM search_videos WHERE vector_model IS NOT ? ORDER BY id LIMIT 1", (embedder.MODEL_ID,)
        )
        if not video:
            return False
        rows = self.db.fetchall(
            """
            SELECT p.id, p.text FROM search_passages p LEFT JOIN search_vectors v ON v.passage_id = p.id
            WHERE p.video_id = ? AND v.model IS NOT ? ORDER BY p.id LIMIT ?
            """,
            (video["id"], embedder.MODEL_ID, EMBED_BATCH),
        )
        if not rows:
            self.db.execute("UPDATE search_videos SET vector_model = ? WHERE id = ?", (embedder.MODEL_ID, video["id"]))
            return True
        model = self.model()
        if model is None:
            return False
        vectors = model.embed_passages([r["text"] for r in rows])
        try:
            with self.db.transaction() as conn:
                conn.executemany(
                    "INSERT OR REPLACE INTO search_vectors (passage_id, model, vector) VALUES (?, ?, ?)",
                    [(r["id"], embedder.MODEL_ID, v.astype("<f4").tobytes()) for r, v in zip(rows, vectors)],
                )
        except sqlite3.IntegrityError:
            logger.info("A video was deleted while its search vectors were made")
        return True

    def _embed_statements(self) -> bool:
        """Add the sentences of one video with their vectors. Returns False when there is nothing left to do."""
        if self.model_state != SearchModelState.READY:
            return False
        video = self.db.fetchone(
            """
            SELECT v.id, v.duration FROM search_videos v LEFT JOIN search_statements s ON s.video_id = v.id
            WHERE s.model IS NOT ? ORDER BY v.id LIMIT 1
            """,
            (embedder.MODEL_ID,),
        )
        model = self.model() if video else None
        if model is None:
            return False
        import numpy as np

        rows = self.db.fetchall("SELECT text, lines_json FROM search_passages WHERE video_id = ? ORDER BY id", (video["id"],))
        lines = [line for r in rows for line in split_lines(r["text"], json.loads(r["lines_json"]))]
        statements = split_statements(lines, video["duration"])
        vectors: Any = [None] * len(statements)
        # Texts of similar length together, because a batch takes as long as its longest text
        order = sorted(range(len(statements)), key=lambda i: len(statements[i].text))
        for at in range(0, len(order), EMBED_BATCH):
            if self._stop_event.is_set():
                return False
            batch = order[at:at + EMBED_BATCH]
            for i, vector in zip(batch, model.embed_passages([statements[i].text for i in batch])):
                vectors[i] = vector
            self.index_words()
        # Half precision is exact enough and takes half the space
        data = np.stack(vectors).astype("<f2").tobytes() if vectors else b""
        try:
            self.db.execute(
                "INSERT OR REPLACE INTO search_statements (video_id, model, statements_json, vectors) VALUES (?, ?, ?, ?)",
                (video["id"], embedder.MODEL_ID, json.dumps([astuple(s) for s in statements], ensure_ascii=False), data),
            )
        except sqlite3.IntegrityError:
            logger.info("A video was deleted while its sentences were read")
        return True

    def progress(self, org_id: str) -> Dict[str, int]:
        """How much of an organization's text can be searched."""
        row = self.db.fetchone(
            """
            SELECT COUNT(*) AS videos, COALESCE(SUM(v.passages), 0) AS passages,
                   COALESCE(SUM(CASE WHEN v.vector_model = ? THEN v.passages END), 0) AS understood
            FROM search_videos v JOIN jobs j ON j.id = v.job_id WHERE j.org_id = ?
            """,
            (embedder.MODEL_ID, org_id),
        )
        finished = self.db.fetchone(
            "SELECT COUNT(*) AS n FROM jobs WHERE org_id = ? AND state = ?", (org_id, JobState.COMPLETED.value)
        )
        return {**row, "finished_videos": finished["n"]}
