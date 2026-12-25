"""
Permanent removal of a finished job with everything it left on the disk.
"""

from datetime import datetime, timedelta, timezone
import json
import logging
from pathlib import Path
import shutil
import time
from typing import Callable

from textora_engine.db.connection import DatabaseBackend
from textora_engine.db.repositories import ArtifactRepository, JobRepository
from textora_engine.discovery.detector import generate_local_file_id
from textora_engine.domain.entities import Job, JobState
from textora_engine.lineage.tracker import forget_job
from textora_engine.state.checkpoint import StateManager
from textora_engine.storage.library import LibraryFiles, find_in_library
from textora_engine.storage.manifest import ManifestManager
from textora_engine.storage.uploads import UploadStore

logger = logging.getLogger("textora_engine.jobs.deletion")

FINISHED_STATES = (JobState.COMPLETED, JobState.FAILED, JobState.CANCELLED)


class JobInUseError(Exception):
    """Raised when a job cannot be deleted yet. The message is safe to show to the client."""


def delete_job(db: DatabaseBackend, job: Job, dataset_dir: Path, uploads: UploadStore) -> None:
    """
    Delete a finished job, its files, and its uploaded video.
    Files that another job also uses are kept. If a file cannot be deleted, the job is kept too,
    so that deleting it can be tried again.
    """
    jobs = JobRepository(db)
    artifacts = ArtifactRepository(db)
    library = LibraryFiles(artifacts, dataset_dir)
    if job.state not in FINISHED_STATES:
        raise JobInUseError("This video is still being processed. Stop it first.")
    # A cancelled job keeps running until its next progress report. A crashed one has no heartbeat
    if jobs.has_running_attempt(job.id, since=datetime.now(timezone.utc) - timedelta(seconds=90)):
        raise JobInUseError("This video is still stopping. Try again in a moment.")

    dataset_dir = Path(dataset_dir).resolve()
    files = [path for path in map(library.find_deletable, artifacts.list_by_job(job.id)) if path]
    video = uploads.locate(job.source_uri)
    removes_upload = video is not None and not jobs.is_upload_used_by_another_job(video.parent.name, job.id)

    records = ManifestManager(dataset_dir).all_records()
    source_ids = {r.source_id for r in records if find_in_library(r.output_path, dataset_dir) in files}
    if removes_upload and video.is_file():
        source_ids.add(generate_local_file_id(video, known_as=job.source_uri))

    try:
        for path in files:
            _retry_while_open(lambda: path.unlink(missing_ok=True))
        if removes_upload:
            _retry_while_open(lambda: uploads.delete(job.source_uri))
        for source_id in source_ids:
            shutil.rmtree(dataset_dir / "frames" / source_id, ignore_errors=True)
        _delete_execution_manifests(dataset_dir, job.id)
        forget_job(dataset_dir, job.id)
    except OSError as e:
        logger.warning(f"Could not delete the files of job {job.id}: {e}")
        raise JobInUseError("A file of this video is open in another program. Close it, then try again.") from e

    if source_ids:
        ManifestManager(dataset_dir).remove(source_ids)
        StateManager(dataset_dir).remove(source_ids)
    jobs.delete_job(job.id)


def _delete_execution_manifests(dataset_dir: Path, job_id: str) -> None:
    for path in (dataset_dir / "_manifests").glob("*.json"):
        try:
            belongs_to_job = json.loads(path.read_text(encoding="utf-8")).get("job_id") == job_id
        except (ValueError, AttributeError):
            continue
        if belongs_to_job:
            path.unlink(missing_ok=True)


def _retry_while_open(delete: Callable[[], None], attempts: int = 10, wait_seconds: float = 0.2) -> None:
    """Windows cannot delete a file while a browser is still playing it, so allow it time to close."""
    for attempt in range(attempts):
        try:
            return delete()
        except PermissionError:
            if attempt == attempts - 1:
                raise
            time.sleep(wait_seconds)
