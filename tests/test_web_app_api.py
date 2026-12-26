"""
Tests for what the web app uses: uploads, job list, downloads, session, progress, and serving the app itself.
"""

from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from textora_engine.api.app import create_app
from textora_engine.config import TextoraConfig
from textora_engine.db import APIKeyRepository, JobRepository, MigrationRunner, ProjectRepository, SQLiteDatabase
from textora_engine.domain.entities import JobState, Organization, Project, Role
from textora_engine.exceptions import ProcessingCancelled
from textora_engine.jobs.limiter import ResourceLimiter, ResourceLimits
from textora_engine.jobs.queue import SQLiteDurableJobQueue
from textora_engine.jobs.worker import JobWorker
from textora_engine.models import SourceItem, SourceType, TranscriptSegment
from textora_engine.pipeline import TextoraPipeline
from textora_engine.security.auth import APIKeyManager
from textora_engine.storage.backend import LocalStorageBackend
from textora_engine.stt.base import BaseSTTProvider

SENTENCE = "Every packet carries an address, and each router uses it to choose the next hop on the way."


class SpokenVideo(BaseSTTProvider):
    """Speech-to-text stand-in that reports progress and lets a test act between two segments."""

    name = "faster-whisper"
    model_name = "base"

    def __init__(self, between=lambda: None):
        self.between = between
        self.finished = False

    def transcribe(self, audio_path, language=None, initial_prompt=None):
        self.on_progress(0.5)
        self.between()
        self.on_progress(1.0)
        self.finished = True
        return [TranscriptSegment(text=SENTENCE, start=i * 5.0, duration=5.0) for i in range(3)], "en", 0.99

    def get_metadata(self):
        return {"stt_backend": self.name, "stt_model": self.model_name}


class Server:
    def __init__(self, root: Path):
        self.output = root / "output"
        self.db = SQLiteDatabase(self.output / ".platform" / "textora.db")
        MigrationRunner(self.db).run_pending_migrations()
        self.queue = SQLiteDurableJobQueue(self.db)
        self.jobs = JobRepository(self.db)

    def client(self, **options) -> TestClient:
        app = create_app(db=self.db, queue=self.queue, storage=LocalStorageBackend(self.output), **options)
        return TestClient(app, raise_server_exceptions=False)

    def key(self, org_id: str, role: Role = Role.MEMBER) -> dict:
        projects = ProjectRepository(self.db)
        if not projects.get_organization(org_id):
            projects.create_organization(Organization(id=org_id, name=org_id))
            projects.create_project(Project(id=f"prj_{org_id}", org_id=org_id, name="Main"))
        entity, raw_key = APIKeyManager.generate_key(org_id=org_id, project_id=f"prj_{org_id}", role=role)
        APIKeyRepository(self.db).create_key(entity)
        return {"X-API-Key": raw_key}

    def process(self) -> None:
        JobWorker(queue=self.queue, db=self.db, output_dir=self.output).process_one()


@pytest.fixture
def server(tmp_path: Path) -> Server:
    return Server(tmp_path)


@pytest.fixture
def speech(monkeypatch, tmp_path):
    """Replace audio extraction and the speech model."""

    def use(provider: SpokenVideo) -> SpokenVideo:
        def extract(video):
            wav = tmp_path / "audio.wav"
            wav.write_bytes(b"audio")
            return wav

        monkeypatch.setattr("textora_engine.transcripts.coordinator.extract_audio", extract)
        monkeypatch.setattr("textora_engine.pipeline.get_stt_provider", lambda **kwargs: provider)
        return provider

    return use


def upload(client, headers, name="My talk.mp4", content=b"video bytes"):
    return client.post("/v1/uploads", params={"filename": name}, content=content, headers=headers)


def submit(client, headers, upload_id, **fields):
    return client.post("/v1/jobs", json={"source_uri": upload_id, **fields}, headers=headers)


def stored_files(server: Server) -> list:
    return [p for p in (server.output / ".platform" / "uploads").rglob("*") if p.is_file()]


def test_uploaded_video_is_transcribed_and_downloaded(server, speech):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    upload_id = upload(client, key).json()["upload_id"]
    job = submit(client, key, upload_id).json()["job"]
    assert job["state"] == "QUEUED"
    assert job["metadata"]["title"] == "My_talk"

    server.process()

    job = client.get(f"/v1/jobs/{job['id']}", headers=key).json()
    assert (job["state"], job["progress"]) == ("COMPLETED", None)
    files = {a["artifact_type"]: a["id"] for a in client.get(f"/v1/jobs/{job['id']}/artifacts", headers=key).json()}
    assert set(files) == {"TRANSCRIPT_TXT", "SRT", "VTT", "SEGMENTS_JSON"}

    text = client.get(f"/v1/jobs/{job['id']}/artifacts/{files['TRANSCRIPT_TXT']}/content", headers=key)
    assert SENTENCE in text.text
    assert 'filename="My_talk.txt"' in text.headers["content-disposition"]
    data = client.get(f"/v1/jobs/{job['id']}/artifacts/{files['SEGMENTS_JSON']}/content", headers=key).json()
    assert [s["start"] for s in data["segments"]] == [0.0, 5.0, 10.0]


def test_job_does_not_reveal_where_the_upload_is_stored(server):
    client, key = server.client(), server.key("alpha")
    upload_id = upload(client, key).json()["upload_id"]
    job = submit(client, key, upload_id, title="Talk").json()["job"]
    assert (job["source_uri"], job["source_id"]) == (upload_id, upload_id)
    assert client.get("/v1/jobs", headers=key).json()[0]["source_uri"] == upload_id


def test_upload_belongs_to_one_organization(server):
    client, alpha, beta = server.client(), server.key("alpha"), server.key("beta")
    upload_id = upload(client, alpha).json()["upload_id"]
    assert submit(client, beta, upload_id).status_code == 404


@pytest.mark.parametrize("upload_id", ["upl_unknown", "upl_../../textora.db", "upl_" + "0" * 32])
def test_unknown_upload_is_not_found(server, upload_id):
    assert submit(server.client(), server.key("alpha"), upload_id).status_code == 404


@pytest.mark.parametrize(
    "name", ["../../escape.mp4", "..\\..\\escape.mp4", "/etc/escape.mp4", "C:\\escape.mp4", "a\x00b.mp4", "CON.mp4"]
)
def test_upload_name_cannot_leave_the_upload_directory(server, name):
    assert upload(server.client(), server.key("alpha"), name).status_code == 201
    (stored,) = stored_files(server)
    assert stored.name.startswith("video_") and stored.read_bytes() == b"video bytes"


@pytest.mark.parametrize(
    "name,content,status", [("notes.txt", b"x", 415), ("video", b"x", 415), ("empty.mp4", b"", 400)]
)
def test_unusable_upload_is_refused(server, name, content, status):
    assert upload(server.client(), server.key("alpha"), name, content).status_code == status
    assert stored_files(server) == []


def test_upload_over_the_limit_is_refused_even_without_a_declared_size(server, monkeypatch):
    small = ResourceLimiter(ResourceLimits(max_file_size_bytes=10))
    monkeypatch.setattr("textora_engine.api.app.ResourceLimiter", lambda: small)
    client, key = server.client(), server.key("alpha")
    assert upload(client, key, content=b"x" * 11).status_code == 413
    assert upload(client, key, content=iter([b"x" * 6, b"x" * 6])).status_code == 413
    assert stored_files(server) == []


def test_viewer_cannot_upload(server):
    assert upload(server.client(), server.key("alpha", Role.VIEWER)).status_code == 403


@pytest.mark.parametrize("method,path", [("GET", "/v1/jobs"), ("GET", "/v1/session"), ("POST", "/v1/uploads?filename=a.mp4")])
def test_new_endpoints_need_a_key(server, method, path):
    assert server.client().request(method, path).status_code == 401


def test_job_list_shows_only_your_organization_newest_first(server):
    client, alpha, beta = server.client(), server.key("alpha"), server.key("beta")
    ids = [submit(client, alpha, upload(client, alpha).json()["upload_id"]).json()["job"]["id"] for _ in range(3)]
    submit(client, beta, upload(client, beta).json()["upload_id"])
    assert [j["id"] for j in client.get("/v1/jobs", headers=alpha).json()] == ids[::-1]
    assert [j["id"] for j in client.get("/v1/jobs?limit=1&offset=1", headers=alpha).json()] == [ids[1]]


def test_download_is_limited_to_the_job_and_its_organization(server, speech, tmp_path):
    speech(SpokenVideo())
    client, alpha, beta = server.client(), server.key("alpha"), server.key("beta")
    first, second = (
        submit(client, alpha, upload(client, alpha).json()["upload_id"]).json()["job"]["id"] for _ in range(2)
    )
    server.process()
    artifact = client.get(f"/v1/jobs/{first}/artifacts", headers=alpha).json()[0]["id"]
    assert client.get(f"/v1/jobs/{first}/artifacts/{artifact}/content", headers=alpha).status_code == 200
    assert client.get(f"/v1/jobs/{first}/artifacts/{artifact}/content", headers=beta).status_code == 403
    assert client.get(f"/v1/jobs/{second}/artifacts/{artifact}/content", headers=alpha).status_code == 404

    secret = tmp_path / "secret.txt"
    secret.write_text("secret")
    server.db.execute("UPDATE artifacts SET storage_path = ? WHERE id = ?", (str(secret), artifact))
    assert client.get(f"/v1/jobs/{first}/artifacts/{artifact}/content", headers=alpha).status_code == 404


def test_session_describes_the_client(server):
    client = server.client()
    viewer = client.get("/v1/session", headers=server.key("alpha", Role.VIEWER)).json()
    assert (viewer["role"], viewer["can_submit"], viewer["requires_key"]) == ("VIEWER", False, True)
    assert ".mp4" in viewer["upload_extensions"] and viewer["max_upload_bytes"] > 0


def test_progress_is_visible_while_a_video_is_transcribed(server, speech):
    client, key = server.client(), server.key("alpha")
    job_id = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]["id"]
    seen = []
    speech(SpokenVideo(between=lambda: seen.append(client.get(f"/v1/jobs/{job_id}", headers=key).json())))
    server.process()
    assert [(j["state"], j["progress"]) for j in seen] == [("TRANSCRIBING", 0.5)]


def test_cancelling_a_running_job_stops_the_transcription(server, speech, monkeypatch):
    monkeypatch.setattr("textora_engine.jobs.worker.time.monotonic", iter(range(1000)).__next__)
    client, key = server.client(), server.key("alpha")
    job_id = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]["id"]
    provider = speech(SpokenVideo(between=lambda: client.post(f"/v1/jobs/{job_id}/cancel", headers=key)))
    server.process()
    assert provider.finished is False
    assert server.jobs.get_job(job_id).state == JobState.CANCELLED
    assert client.get(f"/v1/jobs/{job_id}/artifacts", headers=key).json() == []


def test_cancelling_does_not_overwrite_a_job_that_just_finished(server):
    client, key = server.client(), server.key("alpha")
    job_id = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]["id"]
    server.jobs.update_job_state(job_id, JobState.COMPLETED)
    assert client.post(f"/v1/jobs/{job_id}/cancel", headers=key).json()["status"] == "COMPLETED"


def test_pipeline_does_not_report_a_cancellation_as_a_failure(tmp_path, speech):
    speech(SpokenVideo())
    video = tmp_path / "talk.mp4"
    video.write_bytes(b"video")

    def cancel(stage, progress):
        raise ProcessingCancelled()

    pipeline = TextoraPipeline(TextoraConfig(output_dir=tmp_path / "out", quiet=True), on_progress=cancel)
    source = SourceItem(source_type=SourceType.LOCAL_FILE, source_id="s", uri=str(video), file_path=video)
    with pytest.raises(ProcessingCancelled):
        pipeline.process_single_source(source)


@pytest.mark.parametrize(
    "headers,status",
    [
        ({"Host": "localhost:8000"}, 201),
        ({"Host": "[::1]:8000"}, 201),
        ({"Host": "localhost:8000", "Origin": "http://localhost:8000"}, 201),
        ({"Host": "localhost:8000", "Origin": "https://evil.example"}, 403),
        ({"Host": "localhost:8000", "Origin": "http://localhost:9999"}, 403),
        ({"Host": "localhost:8000", "Origin": "null"}, 403),
        ({"Host": "evil.example"}, 403),
        ({"Host": "evil.example", "Origin": "http://evil.example"}, 403),
    ],
)
def test_other_websites_cannot_use_a_server_without_keys(server, headers, status):
    client = server.client(require_api_key=False, loopback_only=True)
    assert upload(client, headers).status_code == status


def test_web_app_is_served_with_security_headers_and_does_not_hide_the_api(server, tmp_path):
    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text("<title>Textora</title>")
    (web / "app").mkdir()
    (web / "app" / "index.html").write_text("<title>The app</title>")
    (web / "assets" / "app-1a2b.js").write_text("1")
    (web / "404.html").write_text("<title>Page not found</title>")
    client = server.client(web_dir=web)
    page = client.get("/")
    assert "Textora" in page.text
    assert "default-src 'self'" in page.headers["content-security-policy"]
    assert page.headers["cache-control"] == "no-cache"
    for path in ("/app/", "/app"):
        app_page = client.get(path)
        assert "The app" in app_page.text
        assert "default-src 'self'" in app_page.headers["content-security-policy"]
        assert app_page.headers["cache-control"] == "no-cache"
    assert "immutable" in client.get("/assets/app-1a2b.js").headers["cache-control"]
    assert client.get("/v1/health").json()["status"] == "healthy"
    assert client.get("/v1/jobs").status_code == 401
    missing = client.get("/missing")
    assert (missing.status_code, "Page not found" in missing.text) == (404, True)
    assert "default-src 'self'" in missing.headers["content-security-policy"]
    # Programs that mistype an API path get JSON and not a page
    assert client.get("/v1/missing").status_code == 404
    assert "Page not found" not in client.get("/v1/missing").text
