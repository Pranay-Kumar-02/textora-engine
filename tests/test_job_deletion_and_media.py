"""
Tests for deleting a job with everything it left on the disk, and for playing its uploaded video.
"""

from datetime import datetime, timedelta, timezone
import json

import pytest

from test_web_app_api import Server, SpokenVideo, server, speech, stored_files, submit, upload  # noqa: F401
from textora_engine.domain.entities import JobState, Role
from textora_engine.jobs import deletion
from textora_engine.models import ManifestRecord
from textora_engine.storage.manifest import ManifestManager


def finished_job(server: Server, client, key, upload_id=None, **fields) -> dict:
    upload_id = upload_id or upload(client, key).json()["upload_id"]
    job = submit(client, key, upload_id, **fields).json()["job"]
    server.process()
    return client.get(f"/v1/jobs/{job['id']}", headers=key).json()


def mentions(server: Server, *words: str) -> list:
    """Files of the dataset that contain any of these words in their name or text."""
    return [
        p for p in server.output.rglob("*")
        if p.is_file() and ".db" not in p.name
        and any(w in p.name or w in p.read_text(encoding="utf-8", errors="replace") for w in words)
    ]


def test_deleting_a_job_leaves_nothing_of_it_on_the_disk(server, speech):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    job = finished_job(server, client, key)
    assert job["state"] == "COMPLETED"
    assert mentions(server, "My_talk", job["id"])

    assert client.delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 204

    assert client.get(f"/v1/jobs/{job['id']}", headers=key).status_code == 404
    assert mentions(server, "My_talk", job["id"]) == []
    assert stored_files(server) == []
    for table in ("job_attempts", "artifacts", "lineage_records"):
        assert server.db.fetchall(f"SELECT * FROM {table}") == []


def test_deleting_keeps_files_that_another_job_uses(server, speech):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    first = finished_job(server, client, key)
    upload_id = first["source_uri"]
    second = finished_job(server, client, key, upload_id, language="en")
    assert second["id"] != first["id"]

    assert client.delete(f"/v1/jobs/{first['id']}", headers=key).status_code == 204

    assert client.get(f"/v1/jobs/{second['id']}", headers=key).json()["has_media"]
    for artifact in client.get(f"/v1/jobs/{second['id']}/artifacts", headers=key).json():
        url = f"/v1/jobs/{second['id']}/artifacts/{artifact['id']}/content"
        assert client.get(url, headers=key).status_code == 200


def test_unfinished_job_cannot_be_deleted(server):
    client, key = server.client(), server.key("alpha")
    job = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]
    assert client.delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 409
    client.post(f"/v1/jobs/{job['id']}/cancel", headers=key)
    assert client.delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 204


def test_cancelled_job_is_deleted_only_after_its_worker_let_go(server):
    client, key = server.client(), server.key("alpha")
    job = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]
    _, attempt = server.queue.claim("worker")
    client.post(f"/v1/jobs/{job['id']}/cancel", headers=key)
    assert client.delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 409

    # A worker that crashed never lets go, so an old heartbeat must not block deleting
    old = (datetime.now(timezone.utc) - timedelta(minutes=5)).isoformat()
    server.db.execute("UPDATE job_attempts SET heartbeat_at = ? WHERE id = ?", (old, attempt.id))
    assert client.delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 204


def test_job_is_kept_when_a_file_cannot_be_deleted(server, speech, monkeypatch):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    job = finished_job(server, client, key)
    monkeypatch.setattr(deletion.time, "sleep", lambda seconds: None)

    def locked(self, path):
        raise PermissionError("in use")

    monkeypatch.setattr(deletion.UploadStore, "delete", locked)
    response = client.delete(f"/v1/jobs/{job['id']}", headers=key)
    assert (response.status_code, "open in another program" in response.text) == (409, True)
    monkeypatch.undo()
    assert client.delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 204


def test_deleting_needs_permission_in_the_same_organization(server):
    client, key = server.client(), server.key("alpha")
    job = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]
    server.jobs.update_job_state(job["id"], JobState.FAILED)
    url = f"/v1/jobs/{job['id']}"
    assert client.delete(url).status_code == 401
    assert client.delete(url, headers=server.key("beta")).status_code == 403
    assert client.delete(url, headers=server.key("alpha", Role.VIEWER)).status_code == 403
    assert client.delete(url, headers=key).status_code == 204


def test_deleting_does_not_touch_files_outside_the_dataset(server, speech, tmp_path):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    job = finished_job(server, client, key)
    outside = tmp_path / "private.txt"
    outside.write_text("keep")
    server.db.execute("UPDATE artifacts SET storage_path = ? WHERE artifact_type = 'SRT'", (str(outside),))
    assert client.delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 204
    assert outside.read_text() == "keep"


def test_manifest_changes_from_two_places_are_both_kept(tmp_path):
    def record(name):
        return ManifestRecord(
            source_id=name, source_type="LOCAL", uri=name, title=name, output_path=name, transcript_source="STT"
        )

    api = ManifestManager(tmp_path)
    api.add_record(record("old"))
    api.save()
    worker = ManifestManager(tmp_path)
    worker.add_record(record("new"))
    ManifestManager(tmp_path).remove(["old"])
    worker.save()
    assert [r["source_id"] for r in json.loads((tmp_path / "manifest.json").read_text())] == ["new"]
    ManifestManager(tmp_path).remove(["new"])
    assert not (tmp_path / "manifest.csv").exists()


def test_uploaded_video_is_streamed_in_parts_with_a_signed_link(server):
    client, key = server.client(), server.key("alpha")
    job = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]
    assert job["has_media"]
    link = client.post(f"/v1/jobs/{job['id']}/media-link", headers=key).json()["url"]
    whole = client.get(link)
    assert (whole.status_code, whole.headers["content-type"]) == (200, "video/mp4")
    part = client.get(link, headers={"Range": "bytes=1-3"})
    assert (part.status_code, part.content) == (206, whole.content[1:4])


def test_media_needs_a_valid_link_for_the_same_job(server, monkeypatch):
    client, key = server.client(), server.key("alpha")
    first, second = (submit(client, key, upload(client, key).json()["upload_id"]).json()["job"] for _ in range(2))
    assert client.post(f"/v1/jobs/{first['id']}/media-link", headers=server.key("beta")).status_code == 403
    link = client.post(f"/v1/jobs/{first['id']}/media-link", headers=key).json()["url"]
    assert client.get(link.replace(first["id"], second["id"])).status_code == 403
    assert client.get(link.replace("expires=", "expires=9")).status_code == 403
    assert client.get(link[:-1] + "é").status_code == 403
    assert client.get(link.split("&")[0]).status_code == 422
    from textora_engine.api import app as api

    later = api.time.time() + api.MEDIA_LINK_SECONDS + 1
    monkeypatch.setattr(api.time, "time", lambda: later)
    assert client.get(link).status_code == 403


def test_youtube_job_has_no_media(server):
    client, key = server.client(), server.key("alpha")
    job = submit(client, key, "https://www.youtube.com/watch?v=jNQXAC9IVRw").json()["job"]
    assert not job["has_media"]
    assert client.post(f"/v1/jobs/{job['id']}/media-link", headers=key).status_code == 404
