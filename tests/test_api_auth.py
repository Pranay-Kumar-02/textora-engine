"""
API authentication, role, tenant boundary, and local file access tests.
"""

from pathlib import Path

from fastapi.testclient import TestClient
import pytest

from textora_engine.api.app import create_app
from textora_engine.db import (
    APIKeyRepository,
    JobRepository,
    MigrationRunner,
    ProjectRepository,
    SQLiteDatabase,
)
from textora_engine.domain.entities import Organization, Project, Role
from textora_engine.jobs.queue import SQLiteDurableJobQueue
from textora_engine.security.auth import APIKeyManager
from textora_engine.storage.backend import LocalStorageBackend

VIDEO_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw"


class Platform:
    def __init__(self, root: Path):
        self.root = root
        self.output = root / "output"
        self.media = root / "media"
        self.media.mkdir()
        self.db = SQLiteDatabase(root / "auth.db")
        MigrationRunner(self.db).run_pending_migrations()
        self.projects = ProjectRepository(self.db)
        self.keys = APIKeyRepository(self.db)

    def client(self, **options) -> TestClient:
        app = create_app(
            db=self.db,
            queue=SQLiteDurableJobQueue(self.db),
            storage=LocalStorageBackend(self.output),
            **options,
        )
        return TestClient(app, raise_server_exceptions=False)

    def add_org(self, org_id: str) -> None:
        self.projects.create_organization(Organization(id=org_id, name=org_id))
        self.projects.create_project(Project(id=f"prj_{org_id}", org_id=org_id, name="Main"))

    def headers(self, org_id: str, role: Role = Role.MEMBER) -> dict:
        entity, raw_key = APIKeyManager.generate_key(org_id=org_id, project_id=f"prj_{org_id}", role=role)
        self.keys.create_key(entity)
        return {"X-API-Key": raw_key}


@pytest.fixture(autouse=True)
def no_dns(monkeypatch):
    """Resolve every host to a public address so that no test needs the network."""
    monkeypatch.setattr(
        "textora_engine.security.ssrf.socket.getaddrinfo",
        lambda host, port: [(2, 1, 6, "", ("142.250.0.1", port))],
    )


@pytest.fixture
def platform(tmp_path: Path) -> Platform:
    p = Platform(tmp_path)
    p.add_org("alpha")
    p.add_org("beta")
    return p


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/v1/projects"),
        ("POST", "/v1/projects"),
        ("POST", "/v1/jobs"),
        ("GET", "/v1/jobs/job_x"),
        ("POST", "/v1/jobs/job_x/cancel"),
        ("GET", "/v1/jobs/job_x/artifacts"),
        ("GET", "/v1/datasets"),
        ("GET", "/v1/datasets/default/versions"),
        ("POST", "/v1/datasets/default/versions"),
    ],
)
def test_requests_without_a_key_are_rejected_by_default(platform, method, path):
    body = {"name": "x", "source_uri": VIDEO_URL, "version_tag": "v1"}
    res = platform.client().request(
        method, path, json=body if method == "POST" else None, headers={"X-Org-ID": "alpha"}
    )
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "AUTHENTICATION_REQUIRED"


def test_health_needs_no_key(platform):
    assert platform.client().get("/v1/health").status_code == 200


def test_org_header_cannot_override_the_key(platform):
    client = platform.client()
    alpha, beta = platform.headers("alpha"), platform.headers("beta")
    job = client.post("/v1/jobs", json={"source_uri": VIDEO_URL}, headers=alpha).json()["job"]
    assert (job["org_id"], job["project_id"]) == ("alpha", "prj_alpha")

    assert client.get(f"/v1/jobs/{job['id']}", headers=alpha).status_code == 200
    res = client.get(f"/v1/jobs/{job['id']}", headers={**beta, "X-Org-ID": "alpha"})
    assert res.status_code == 403


def test_bearer_token_is_accepted(platform):
    raw = platform.headers("alpha")["X-API-Key"]
    res = platform.client().get("/v1/projects", headers={"Authorization": f"Bearer {raw}"})
    assert [p["id"] for p in res.json()] == ["prj_alpha"]


def test_idempotency_key_does_not_return_another_organizations_job(platform):
    client = platform.client()
    ids = {}
    for org in ("alpha", "beta"):
        headers = {**platform.headers(org), "Idempotency-Key": "run_001"}
        first = client.post("/v1/jobs", json={"source_uri": VIDEO_URL}, headers=headers).json()
        again = client.post("/v1/jobs", json={"source_uri": VIDEO_URL}, headers=headers).json()
        assert first["is_new"] is True and again["is_new"] is False
        assert first["job"]["org_id"] == org
        ids[org] = first["job"]["id"]
    assert ids["alpha"] != ids["beta"]


def test_job_cannot_be_put_in_another_organizations_project(platform):
    client = platform.client()
    headers = platform.headers("alpha")
    for project_id, status in (("prj_beta", 403), ("missing", 404)):
        res = client.post("/v1/jobs", json={"source_uri": VIDEO_URL, "project_id": project_id}, headers=headers)
        assert res.status_code == status


@pytest.mark.parametrize(
    "role,job_status,project_status,version_status",
    [
        (Role.VIEWER, 403, 403, 403),
        (Role.MEMBER, 202, 403, 403),
        (Role.ADMIN, 202, 201, 404),  # 404: allowed, but the dataset is still empty
        (Role.OWNER, 202, 201, 404),
    ],
)
def test_roles_are_enforced(platform, role, job_status, project_status, version_status):
    client = platform.client()
    headers = platform.headers("alpha", role)
    assert client.get("/v1/projects", headers=headers).status_code == 200
    assert client.post("/v1/jobs", json={"source_uri": VIDEO_URL}, headers=headers).status_code == job_status
    assert client.post("/v1/projects", json={"name": "n"}, headers=headers).status_code == project_status
    version = client.post("/v1/datasets/default/versions", json={"version_tag": "v1"}, headers=headers)
    assert version.status_code == version_status


def test_viewer_cannot_cancel_a_job(platform):
    client = platform.client()
    member, viewer = platform.headers("alpha"), platform.headers("alpha", Role.VIEWER)
    job_id = client.post("/v1/jobs", json={"source_uri": VIDEO_URL}, headers=member).json()["job"]["id"]
    assert client.post(f"/v1/jobs/{job_id}/cancel", headers=viewer).status_code == 403
    assert client.post(f"/v1/jobs/{job_id}/cancel", headers=member).status_code == 200


@pytest.mark.parametrize("path,body", [("/v1/jobs", {"source_uri": VIDEO_URL}), ("/v1/projects", {"name": "n"})])
def test_unknown_organization_is_a_clear_error_without_keys(platform, path, body):
    res = platform.client(require_api_key=False).post(path, json=body, headers={"X-Org-ID": "nobody"})
    assert res.status_code == 404
    assert "nobody" in res.text


def test_unexpected_errors_use_the_error_schema(platform, monkeypatch):
    client = platform.client()
    headers = platform.headers("alpha")
    monkeypatch.setattr(ProjectRepository, "list_projects", lambda self, org_id: 1 / 0)
    res = client.get("/v1/projects", headers=headers)
    assert res.status_code == 500
    assert res.json()["error"]["code"] == "INTERNAL_SERVER_ERROR"
    assert "division" not in res.text


def test_local_files_are_refused_unless_a_media_directory_is_set(platform):
    video = platform.media / "talk.mp4"
    video.write_bytes(b"x")
    res = platform.client().post("/v1/jobs", json={"source_uri": str(video)}, headers=platform.headers("alpha"))
    assert res.status_code == 400
    assert res.json()["error"]["code"] == "SECURITY_VIOLATION"


def test_only_videos_inside_the_media_directory_are_accepted(platform):
    client = platform.client(media_dir=platform.media)
    headers = platform.headers("alpha")
    inside = platform.media / "talk.mp4"
    outside = platform.root / "private.mp4"
    list_file = platform.media / "list.txt"
    for f in (inside, outside):
        f.write_bytes(b"x")
    list_file.write_text(str(outside), encoding="utf-8")

    def submit(source):
        return client.post("/v1/jobs", json={"source_uri": str(source)}, headers=headers)

    for source in (inside, "talk.mp4"):
        res = submit(source)
        assert res.status_code == 202
        assert res.json()["job"]["source_uri"] == str(inside.resolve())
    for source in (outside, "../private.mp4", list_file, platform.media, platform.media / "none.mp4"):
        assert submit(source).status_code == 400, source


def test_bare_youtube_id_becomes_a_full_url(platform):
    res = platform.client().post(
        "/v1/jobs", json={"source_uri": "jNQXAC9IVRw"}, headers=platform.headers("alpha")
    )
    assert res.json()["job"]["source_uri"] == VIDEO_URL


@pytest.mark.parametrize(
    "setting",
    [
        {"transcript_source": "magic"},
        {"stt_backend": "mock"},
        {"stt_model": "../../some/model"},
        {"language": "../en"},
        {"frame_interval_seconds": 0},
    ],
)
def test_invalid_job_settings_are_rejected(platform, setting):
    res = platform.client().post(
        "/v1/jobs", json={"source_uri": VIDEO_URL, **setting}, headers=platform.headers("alpha")
    )
    assert res.status_code == 422


def test_dataset_versions_come_from_the_server_output_directory(platform):
    (platform.output / "versions" / "v7").mkdir(parents=True)
    res = platform.client().get("/v1/datasets/default/versions", headers=platform.headers("alpha"))
    assert res.json() == [{"version_tag": "v7"}]


def test_revoked_key_stops_working(platform):
    headers = platform.headers("alpha")
    client = platform.client()
    assert client.get("/v1/projects", headers=headers).status_code == 200
    key = platform.keys.list_keys("alpha")[0]
    assert key.role == Role.MEMBER
    assert platform.keys.revoke_key(key.id) is True
    assert client.get("/v1/projects", headers=headers).status_code == 403


def test_idempotency_and_jobs_survive_in_database(platform):
    client = platform.client()
    job = client.post("/v1/jobs", json={"source_uri": VIDEO_URL}, headers=platform.headers("alpha")).json()["job"]
    assert JobRepository(platform.db).get_job(job["id"]).metadata["stt_model"] == "base"
