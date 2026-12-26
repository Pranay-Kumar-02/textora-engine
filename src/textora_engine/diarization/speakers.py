"""
Finds out who speaks in a video, in the background, and keeps the labels with their names and corrections.

The labels are in the database, so the files of the transcript stay as they were made.
"""

from datetime import datetime, timezone
import json
import logging
from pathlib import Path
import re
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from textora_engine.db.connection import DatabaseBackend
from textora_engine.db.repositories import ArtifactRepository, JobRepository
from textora_engine.diarization import model as models
from textora_engine.diarization.listen import ListeningProcess
from textora_engine.exceptions import SpeechModelUnavailableError
from textora_engine.media.extractor import extract_audio
from textora_engine.search.index import SearchModelState as ModelState
from textora_engine.storage.library import UPLOADS_DIR, LibraryFiles, find_upload, read_segments

logger = logging.getLogger("textora_engine.diarization")

MAX_NAME = 60
# Every video has a "Speaker 1", so this is not the name of a person
NUMBERED = re.compile(r"speaker \d+", re.IGNORECASE)
NEW_PERSON = "new"

Line = Tuple[float, float, Optional[int]]


class _Stopped(Exception):
    """The server stops, or the labels are no longer wanted."""


def label_lines(lines: List[Tuple[float, float]], speaking: Any) -> List[Optional[int]]:
    # Imported here, because the rest of Textora works without numpy
    from textora_engine.diarization.voices import who_says

    return who_says(lines, speaking)


class SpeakerFinder:
    def __init__(
        self,
        db: DatabaseBackend,
        library_dir: Path,
        find_models: Callable[[], Any] = models.find_speaker_models,
        get_models: Callable[..., Any] = models.get_speaker_models,
        load_models: Callable[[Any], Any] = ListeningProcess,
        supported: Callable[[], bool] = models.is_supported,
    ):
        self.db = db
        self._jobs = JobRepository(db)
        self._artifacts = ArtifactRepository(db)
        self._library = LibraryFiles(self._artifacts, library_dir)
        self._uploads = Path(library_dir).resolve() / UPLOADS_DIR
        self._find_models = find_models
        self._get_models = get_models
        self._load_models = load_models
        self._stop_event = threading.Event()
        self._wake = threading.Event()
        self._download_requested = False
        self.downloaded = 0.0
        self.running = False
        if not supported():
            self.model_state = ModelState.UNSUPPORTED
        else:
            self.model_state = ModelState.READY if find_models() else ModelState.MISSING

    # The work in the background

    def start(self, poll_interval_seconds: float = 2.0) -> threading.Thread:
        self.running = True
        # What the last run of the server did not finish starts again
        self.db.execute("UPDATE speaker_labels SET state = 'waiting', progress = NULL WHERE state = 'listening'")
        thread = threading.Thread(target=self._run_forever, args=(poll_interval_seconds,), name="speaker-finder", daemon=True)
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
                logger.exception("The speakers could not be found")
            self._wake.wait(poll_interval_seconds)

    def request_model(self) -> None:
        """Download the models in the background."""
        if self.model_state in (ModelState.MISSING, ModelState.FAILED):
            self.downloaded = 0.0
            self.model_state = ModelState.DOWNLOADING
            self._download_requested = True
            self._wake.set()

    def update(self) -> None:
        """Download the models if someone asked for them, then label every video that waits."""
        if self._download_requested:
            self._download_requested = False
            self._download()
        while self.model_state == ModelState.READY and not self._stop_event.is_set():
            row = self.db.fetchone("SELECT job_id FROM speaker_labels WHERE state = 'waiting' ORDER BY requested_at LIMIT 1")
            if not row:
                break
            found = self._find_models()
            if not found:
                self.model_state = ModelState.MISSING
                break
            self._label(row["job_id"], self._load_models(found))

    def _download(self) -> None:
        def report(done: float) -> None:
            self.downloaded = done
            if self._stop_event.is_set():
                raise _Stopped()

        try:
            self._get_models(on_progress=report)
            self.model_state = ModelState.READY
        except Exception as e:
            logger.warning(str(e))
            self.model_state = ModelState.FAILED

    def _label(self, job_id: str, voices: Any) -> None:
        saved = 0.0

        def report(done: float) -> None:
            nonlocal saved
            if self._stop_event.is_set():
                raise _Stopped()
            if done and time.monotonic() - saved < 0.5:
                return
            saved = time.monotonic()
            # Nothing is changed when the video was deleted, or when someone stopped this
            if not self.db.execute(
                "UPDATE speaker_labels SET state = 'listening', progress = ? WHERE job_id = ? AND state != 'done'", (done, job_id)
            ):
                raise _Stopped()

        wav: Optional[Path] = None
        try:
            report(0.0)
            job = self._jobs.get_job(job_id)
            video = self.video_of(job.source_uri) if job else None
            lines = [
                (float(s.get("start") or 0.0), float(s.get("end") or s.get("start") or 0.0))
                for s in read_segments(self._artifacts, self._library, job_id)
            ]
            if not video or not lines:
                raise ValueError("The video or its text is no longer there")
            wav = extract_audio(video)
            people = label_lines(lines, voices.listen(wav, report))
            self.db.execute(
                "UPDATE speaker_labels SET state = 'done', progress = NULL, lines_json = ?, names_json = '{}' WHERE job_id = ?",
                (json.dumps([[*line, person] for line, person in zip(lines, people)]), job_id),
            )
        except _Stopped:
            logger.info(f"Stopped finding the speakers of job {job_id}")
        except SpeechModelUnavailableError as e:
            logger.error(str(e))
            self.model_state = ModelState.FAILED
            self.db.execute("UPDATE speaker_labels SET state = 'waiting', progress = NULL WHERE job_id = ?", (job_id,))
        except Exception:
            logger.exception(f"The speakers of job {job_id} could not be found")
            self.db.execute("UPDATE speaker_labels SET state = 'failed', progress = NULL WHERE job_id = ?", (job_id,))
        finally:
            if wav:
                wav.unlink(missing_ok=True)

    # What people ask for and change

    def video_of(self, source_uri: str) -> Optional[Path]:
        """The uploaded video, because the sound of others is not on this computer."""
        video = find_upload(source_uri, self._uploads)
        return video if video and video.is_file() else None

    def request(self, job_id: str) -> None:
        """Find the speakers of this video. Does nothing when that is already done or going on."""
        self.db.execute(
            """
            INSERT INTO speaker_labels (job_id, state, requested_at) VALUES (?, 'waiting', ?)
            ON CONFLICT (job_id) DO UPDATE SET state = 'waiting', progress = NULL WHERE state = 'failed'
            """,
            (job_id, datetime.now(timezone.utc).isoformat()),
        )
        self._wake.set()

    def forget(self, job_id: str) -> None:
        """Stop finding the speakers of this video, or remove its labels."""
        self.db.execute("DELETE FROM speaker_labels WHERE job_id = ?", (job_id,))

    def describe(self, job_id: str) -> Dict[str, Any]:
        """The state, the people, and the number of the person for each spoken line."""
        row = self.db.fetchone("SELECT * FROM speaker_labels WHERE job_id = ?", (job_id,))
        if not row:
            return {"state": "none", "progress": None, "people": [], "lines": []}
        lines, names = _read(row)
        # By number, so that nobody changes place in the list when a line is corrected
        people = sorted({person for *_, person in lines if person is not None})
        return {
            "state": row["state"],
            "progress": row["progress"],
            "people": [
                {
                    "id": person,
                    "name": names.get(person) or f"Speaker {person + 1}",
                    "named": person in names,
                    "seconds": round(sum(end - start for start, end, other in lines if other == person), 1),
                }
                for person in people
            ],
            "lines": [person for *_, person in lines],
        }

    def rename(self, job_id: str, person: int, name: Optional[str]) -> bool:
        """
        Give a person a name, or take it away with None. Two people with the same name become one, because a voice
        is sometimes taken for two. Returns False if there is no such person.
        """
        name = " ".join((name or "").split())[:MAX_NAME]
        if NUMBERED.fullmatch(name):
            name = ""

        def change(lines: List[Line], names: Dict[int, str]) -> Optional[List[Line]]:
            if person not in {p for *_, p in lines}:
                return None
            names.pop(person, None)
            if name:
                same = next((p for p, other in names.items() if other.casefold() == name.casefold()), None)
                names[person] = name
                if same is not None:
                    del names[same]
                    return [(start, end, person if p == same else p) for start, end, p in lines]
            return lines

        return self._change(job_id, change)

    def assign(self, job_id: str, first: int, last: int, person: Any) -> bool:
        """Say who speaks from the first to the last of these lines: a person, NEW_PERSON, or None when it is not known."""

        def change(lines: List[Line], names: Dict[int, str]) -> Optional[List[Line]]:
            known = {p for *_, p in lines if p is not None}
            chosen = max(known, default=-1) + 1 if person == NEW_PERSON else person
            if not 0 <= first <= last < len(lines) or (chosen is not None and person != NEW_PERSON and chosen not in known):
                return None
            changed: List[Line] = [
                (start, end, chosen if first <= i <= last else p) for i, (start, end, p) in enumerate(lines)
            ]
            for gone in known - {p for *_, p in changed}:
                names.pop(gone, None)
            return changed

        return self._change(job_id, change)

    def _change(self, job_id: str, change: Callable[[List[Line], Dict[int, str]], Optional[List[Line]]]) -> bool:
        with self.db.transaction():
            row = self.db.fetchone("SELECT * FROM speaker_labels WHERE job_id = ? AND state = 'done'", (job_id,))
            if not row:
                return False
            lines, names = _read(row)
            changed = change(lines, names)
            if changed is None:
                return False
            self.db.execute(
                "UPDATE speaker_labels SET lines_json = ?, names_json = ? WHERE job_id = ?",
                (json.dumps(changed), json.dumps(names, ensure_ascii=False), job_id),
            )
        return True


def _read(row: Dict[str, Any]) -> Tuple[List[Line], Dict[int, str]]:
    names = {int(person): name for person, name in json.loads(row["names_json"] or "{}").items()}
    return [(start, end, person) for start, end, person in json.loads(row["lines_json"] or "[]")], names


def named_speaker(row: Dict[str, Any], start: float, end: float) -> Optional[str]:
    """The name someone gave to the person who speaks most in this time, or None. row has lines_json and names_json."""
    lines, names = _read(row)
    if not names:
        return None
    time_of: Dict[Optional[int], float] = {}
    for from_, to, person in lines:
        shared = min(end, to) - max(start, from_)
        if shared > 0:
            time_of[person] = time_of.get(person, 0.0) + shared
    most = max(time_of, key=lambda person: time_of[person], default=None)
    return names.get(most) if most is not None else None
