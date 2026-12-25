"""
Background worker, job settings, server command, and API key command tests.
"""

from pathlib import Path
import time

import pytest
from typer.testing import CliRunner

from textora_engine.cli import app as cli_app
from textora_engine.config import TextoraConfig
from textora_engine.db import (
    APIKeyRepository,
    ArtifactRepository,
    JobRepository,
    MigrationRunner,
    ProjectRepository,
    SQLiteDatabase,
)
from textora_engine.domain.entities import ArtifactType, Job, JobState, Organization, Project, Role
from textora_engine.jobs.queue import SQLiteDurableJobQueue
from textora_engine.jobs.worker import JobWorker
from textora_engine.models import TranscriptSourcePreference
from textora_engine.pipeline import TextoraPipeline
from textora_engine.security.auth import APIKeyManager

SRT = (
    "1\n00:00:01,000 --> 00:00:05,000\nWelcome to this lecture about how computer networks route their traffic.\n\n"
    "2\n00:00:05,500 --> 00:00:10,000\nEvery packet carries an address, and each router uses it to choose the next hop "
    "on the way to the destination.\n"
)


class Jobs:
    def __init__(self, root: Path):
        self.root = root
        self.output = root / "output"
        self.db = SQLiteDatabase(self.output / ".platform" / "textora.db")
        MigrationRunner(self.db).run_pending_migrations()
        projects = ProjectRepository(self.db)
        projects.create_organization(Organization(id="org", name="Org"))
        projects.create_project(Project(id="prj", org_id="org", name="Project"))
        self.queue = SQLiteDurableJobQueue(self.db)
        self.repo = JobRepository(self.db)

    def submit(self, name: str, **settings) -> str:
        video = self.root / f"{name}.mp4"
        video.write_bytes(b"not a real video")
        video.with_suffix(".srt").write_text(SRT, encoding="utf-8")
        job = Job(
            id=f"job_{name}", org_id="org", project_id="prj", source_id=str(video), source_uri=str(video),
            idempotency_key=name, config_hash="h", pipeline_version="1.0.0", metadata=settings,
        )
        self.repo.create_job(job)
        self.queue.enqueue(job)
        return job.id

    def state(self, job_id: str) -> JobState:
        return self.repo.get_job(job_id).state

    def wait_until_finished(self, job_id: str, timeout: float = 20.0) -> JobState:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.state(job_id) in (JobState.COMPLETED, JobState.FAILED):
                break
            time.sleep(0.05)
        return self.state(job_id)

    def worker(self) -> JobWorker:
        return JobWorker(queue=self.queue, db=self.db, output_dir=self.output)


@pytest.fixture
def jobs(tmp_path: Path) -> Jobs:
    return Jobs(tmp_path)


def test_background_worker_processes_jobs_until_stopped(jobs):
    worker = jobs.worker()
    thread = worker.start(poll_interval_seconds=0.05)
    try:
        for name in ("first", "second"):
            assert jobs.wait_until_finished(jobs.submit(name)) == JobState.COMPLETED
    finally:
        worker.stop()
        thread.join(timeout=5)
    assert not thread.is_alive()


def test_background_worker_survives_an_unexpected_error(jobs, monkeypatch):
    worker = jobs.worker()
    real_claim, calls = jobs.queue.claim, []

    def flaky_claim(*args, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("database is locked")
        return real_claim(*args, **kwargs)

    monkeypatch.setattr(jobs.queue, "claim", flaky_claim)
    job_id = jobs.submit("after_error")
    thread = worker.start(poll_interval_seconds=0.05)
    try:
        assert jobs.wait_until_finished(job_id) == JobState.COMPLETED
    finally:
        worker.stop()
        thread.join(timeout=5)


def test_finished_job_does_not_wait_for_the_heartbeat(jobs):
    jobs.submit("quick")
    started = time.monotonic()
    assert jobs.worker().process_one() is True
    assert time.monotonic() - started < 1.9


def test_job_settings_reach_the_pipeline(jobs, monkeypatch):
    seen = []

    class RecordingPipeline(TextoraPipeline):
        def __init__(self, config, **kwargs):
            seen.append(config)
            super().__init__(config, **kwargs)

    monkeypatch.setattr("textora_engine.jobs.worker.TextoraPipeline", RecordingPipeline)
    jobs.submit(
        "settings", language="en", transcript_source="captions", stt_backend="faster-whisper",
        stt_model="small", multimodal=True, frame_interval_seconds=3.0,
    )
    jobs.worker().process_one()
    config = seen[0]
    assert config.language == "en"
    assert config.transcript_source == TranscriptSourcePreference.CAPTIONS
    assert (config.stt_backend, config.stt_model) == ("faster-whisper", "small")
    assert (config.multimodal, config.multimodal_provider) == (True, "local")
    assert config.frame_interval_seconds == 3.0


def test_language_setting_rejects_other_languages(jobs):
    job_id = jobs.submit("english_only", language="en")
    (jobs.root / "english_only.srt").write_text(
        "1\n00:00:01,000 --> 00:00:09,000\n" + "यह कंप्यूटर नेटवर्क के बारे में एक व्याख्यान है " * 5 + "\n", encoding="utf-8"
    )
    jobs.worker().process_one()
    job = jobs.repo.get_job(job_id)
    assert (job.state, job.error_code) == (JobState.FAILED, "LANGUAGE_MISMATCH")


def test_frames_are_registered_as_artifacts(jobs, monkeypatch):
    from textora_engine.models import MultimodalTranscript, VisualFrame
    from textora_engine.video_understanding import align_frames_to_segments

    class FakeProvider:
        def process(self, source, segments, **kwargs):
            frame = VisualFrame(frame_id="f1", timestamp=2.0, file_path="frames/f1.jpg", visual_type="sampled_frame")
            return MultimodalTranscript(
                source_id=source.source_id,
                segments=align_frames_to_segments([frame], segments),
                visual_frames=[frame],
            )

    monkeypatch.setattr(
        "textora_engine.pipeline.VideoUnderstandingRegistry.get_provider", lambda *a, **k: FakeProvider()
    )
    job_id = jobs.submit("frames", multimodal=True)
    jobs.worker().process_one()
    types = {a.artifact_type for a in ArtifactRepository(jobs.db).list_by_job(job_id)}
    assert ArtifactType.MULTIMODAL_JSON in types


def test_job_cancelled_while_running_stays_cancelled(jobs, monkeypatch):
    job_id = jobs.submit("cancelled")
    real = TextoraPipeline.process_single_source

    def cancel_midway(self, source):
        jobs.repo.update_job_state(job_id, JobState.CANCELLED)
        return real(self, source)

    monkeypatch.setattr(TextoraPipeline, "process_single_source", cancel_midway)
    jobs.worker().process_one()
    assert jobs.state(job_id) == JobState.CANCELLED


def test_pipeline_uses_the_configured_speech_model(tmp_path):
    pipeline = TextoraPipeline(TextoraConfig(output_dir=tmp_path, stt_model="small", quiet=True))
    assert pipeline.coordinator.stt_provider.model_name == "small"


@pytest.fixture
def fake_uvicorn(monkeypatch):
    """Replace the blocking server with a function each test chooses."""
    holder = {}
    monkeypatch.setattr("uvicorn.run", lambda api, **kwargs: holder["run"](api, **kwargs))
    return holder


def test_serve_starts_a_worker_that_processes_jobs(jobs, fake_uvicorn):
    job_id = jobs.submit("served")
    result = {}
    fake_uvicorn["run"] = lambda api, **kwargs: result.update(state=jobs.wait_until_finished(job_id))
    res = CliRunner().invoke(cli_app, ["serve", "--output", str(jobs.output)])
    assert res.exit_code == 0, res.output
    assert result["state"] == JobState.COMPLETED


def test_serve_can_run_without_a_worker(jobs, fake_uvicorn):
    job_id = jobs.submit("unserved")
    fake_uvicorn["run"] = lambda api, **kwargs: time.sleep(1.5)
    res = CliRunner().invoke(cli_app, ["serve", "--output", str(jobs.output), "--no-worker"])
    assert res.exit_code == 0, res.output
    assert jobs.state(job_id) == JobState.QUEUED


def test_serve_refuses_to_drop_authentication_on_a_public_address(jobs, fake_uvicorn):
    started = []
    fake_uvicorn["run"] = lambda api, **kwargs: started.append(1)
    args = ["serve", "--output", str(jobs.output), "--no-auth", "--no-worker"]
    assert CliRunner().invoke(cli_app, [*args, "--host", "0.0.0.0"]).exit_code != 0
    assert started == []
    assert CliRunner().invoke(cli_app, args).exit_code == 0
    assert started == [1]


def test_keys_can_be_created_listed_and_revoked(tmp_path):
    out = ["--output", str(tmp_path / "output")]
    created = CliRunner().invoke(cli_app, ["keys", "create", "--org", "acme", "--role", "viewer", *out])
    assert created.exit_code == 0, created.output
    raw_key = next(w for w in created.output.split() if w.startswith("tx_live_"))

    db = SQLiteDatabase(tmp_path / "output" / ".platform" / "textora.db")
    key = APIKeyManager.verify_key(raw_key, APIKeyRepository(db))
    assert (key.org_id, key.role) == ("acme", Role.VIEWER)

    listed = CliRunner().invoke(cli_app, ["keys", "list", *out])
    assert key.id in listed.output
    assert raw_key not in listed.output

    assert CliRunner().invoke(cli_app, ["keys", "revoke", key.id, *out]).exit_code == 0
    assert APIKeyManager.verify_key(raw_key, APIKeyRepository(db)) is None
    assert CliRunner().invoke(cli_app, ["keys", "revoke", "key_missing", *out]).exit_code != 0


def test_key_cannot_use_a_project_of_another_organization(tmp_path):
    out = ["--output", str(tmp_path / "output")]
    assert CliRunner().invoke(cli_app, ["keys", "create", "--org", "acme", *out]).exit_code == 0
    res = CliRunner().invoke(cli_app, ["keys", "create", "--org", "other", "--project", "acme_default", *out])
    assert res.exit_code != 0


def test_database_migrations_are_declared_as_package_data():
    pyproject = Path(__file__).parents[1] / "pyproject.toml"
    try:
        import tomllib
    except ModuleNotFoundError:
        import tomli as tomllib
    data = tomllib.loads(pyproject.read_text(encoding="utf-8"))
    assert "migrations/*.sql" in data["tool"]["setuptools"]["package-data"]["textora_engine.db"]
