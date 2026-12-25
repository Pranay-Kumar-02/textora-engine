"""
Tests for a library whose output folder was moved, renamed, or copied after its videos were processed.
The database keeps the full paths from before.
"""

import json
from pathlib import Path
import shutil

import pytest

from test_job_deletion_and_media import finished_job
from test_web_app_api import SENTENCE, Server, SpokenVideo, server, speech, stored_files, submit, upload  # noqa: F401
from textora_engine.domain.entities import JobState
from textora_engine.models import ErrorCategory
from textora_engine.search import SearchIndexer
from textora_engine.state.checkpoint import StateManager
from textora_engine.storage.library import find_in_library, find_upload
from textora_engine.validation.dataset_scanner import validate_dataset


def copied(server: Server, root: Path) -> Server:
    """The same library in another folder, while the old folder still exists."""
    shutil.copytree(server.output, root / "output")
    return Server(root)


def moved(server: Server, root: Path) -> Server:
    """The same library in another folder. Nothing is left at the old place."""
    new = copied(server, root)
    # The open database would keep Windows from removing the old folder itself
    for path in server.output.rglob("*"):
        if path.is_file() and ".db" not in path.name:
            path.unlink()
    return new


@pytest.fixture(params=[moved, copied])
def relocate(request, tmp_path):
    return lambda server, name="new place": request.param(server, tmp_path / name)


def contents(client, key, job_id) -> dict:
    """The status and text of each file of a job."""
    files = client.get(f"/v1/jobs/{job_id}/artifacts", headers=key).json()
    responses = {
        a["artifact_type"]: client.get(f"/v1/jobs/{job_id}/artifacts/{a['id']}/content", headers=key) for a in files
    }
    return {kind: (r.status_code, r.text) for kind, r in responses.items()}


def test_text_opens_and_video_plays_after_a_move(server, speech, relocate):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    job = finished_job(server, client, key)
    before = contents(client, key, job["id"])

    client = relocate(server).client()

    assert contents(client, key, job["id"]) == before
    assert {status for status, _ in before.values()} == {200}
    now = client.get(f"/v1/jobs/{job['id']}", headers=key).json()
    assert (now["has_media"], now["source_uri"]) == (True, job["source_uri"])
    link = client.post(f"/v1/jobs/{job['id']}/media-link", headers=key).json()["url"]
    assert client.get(link).content == b"video bytes"


def test_deleting_after_a_move_removes_only_the_files_of_this_library(server, speech, relocate):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    job = finished_job(server, client, key)
    kept_job = finished_job(server, client, key)
    new = relocate(server)
    old_files = sorted(p for p in server.output.rglob("*") if p.is_file() and ".db" not in p.name)
    client = new.client()

    assert client.delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 204

    assert len(stored_files(new)) == 1
    assert len(list((new.output / "transcripts").iterdir())) == 4
    assert len(json.loads((new.output / "manifest.json").read_text(encoding="utf-8"))) == 1
    assert len(StateManager(new.output)._processed) == 1
    assert {status for status, _ in contents(client, key, kept_job["id"]).values()} == {200}
    assert sorted(p for p in server.output.rglob("*") if p.is_file() and ".db" not in p.name) == old_files


def test_upload_used_before_and_after_a_move_is_kept_until_its_last_job(server, speech, relocate):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    first = finished_job(server, client, key)
    new = relocate(server)
    client = new.client()
    second = finished_job(new, client, key, first["source_uri"], language="en")
    assert (second["state"], second["id"] != first["id"]) == ("COMPLETED", True)

    assert client.delete(f"/v1/jobs/{first['id']}", headers=key).status_code == 204
    assert client.get(f"/v1/jobs/{second['id']}", headers=key).json()["has_media"]
    assert {status for status, _ in contents(client, key, second["id"]).values()} == {200}

    assert client.delete(f"/v1/jobs/{second['id']}", headers=key).status_code == 204
    assert stored_files(new) == []


def test_shared_transcript_is_kept_while_a_job_from_before_the_move_uses_it(server, speech, relocate):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    first, second = finished_job(server, client, key), finished_job(server, client, key)
    new = relocate(server)
    # Both jobs name the same files, one of them with the new path
    for a in server.db.fetchall("SELECT * FROM artifacts WHERE job_id = ?", (first["id"],)):
        path = new.output / "transcripts" / Path(a["storage_path"]).name
        new.db.execute(
            "UPDATE artifacts SET storage_path = ?, content_hash = ? WHERE job_id = ? AND artifact_type = ?",
            (str(path), a["content_hash"], second["id"], a["artifact_type"]),
        )
    client = new.client()

    assert client.delete(f"/v1/jobs/{first['id']}", headers=key).status_code == 204
    assert {status for status, _ in contents(client, key, second["id"]).values()} == {200}


def test_failed_job_leaves_nothing_after_a_move(server, relocate):
    client, key = server.client(), server.key("alpha")
    job = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]
    server.jobs.update_job_state(job["id"], JobState.FAILED)
    from textora_engine.discovery.detector import generate_local_file_id

    source_id = generate_local_file_id(stored_files(server)[0])
    StateManager(server.output).mark_failed(source_id, ErrorCategory.UNKNOWN_ERROR, "no speech")
    new = relocate(server)

    assert new.client().delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 204
    assert stored_files(new) == []
    assert StateManager(new.output).get_failed_sources() == {}


def test_job_that_waited_during_the_move_is_processed(server, speech, relocate):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    job = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]
    new = relocate(server)
    for path in stored_files(server):
        path.unlink()
    new.process()
    assert new.client().get(f"/v1/jobs/{job['id']}", headers=key).json()["state"] == "COMPLETED"


def test_video_finished_before_the_move_can_be_searched(server, speech, relocate):
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    job = finished_job(server, client, key)
    new = relocate(server)
    for path in (server.output / "transcripts").glob("*"):
        path.unlink()
    found = new.client().get("/v1/search", params={"q": "router"}, headers=key).json()
    assert [v["job"]["id"] for v in found["videos"]] == [job["id"]]


def test_indexer_without_a_folder_still_reads_the_stored_path(server, speech):
    speech(SpokenVideo())
    finished_job(server, server.client(), server.key("alpha"))
    SearchIndexer(server.db, supported=lambda: False).index_words()
    assert server.db.fetchone("SELECT passages FROM search_videos")["passages"] > 0


def test_text_of_another_video_with_the_same_file_name_is_not_used(server, speech, tmp_path):
    """One database can serve two output folders, and both can hold a transcript named My_talk.txt."""
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    first = finished_job(server, client, key)
    other = Server.__new__(Server)
    other.__dict__.update(server.__dict__, output=tmp_path / "other")
    client = other.client()

    class OtherWords(SpokenVideo):
        def transcribe(self, *args, **kwargs):
            segments, *rest = super().transcribe(*args, **kwargs)
            segments[0].text = "This talk is about something else entirely."
            return (segments, *rest)

    speech(OtherWords())
    second = finished_job(other, client, key)
    names = [
        Path(r["storage_path"]).name
        for r in server.db.fetchall("SELECT storage_path FROM artifacts WHERE artifact_type = 'TRANSCRIPT_TXT'")
    ]
    assert names[0] == names[1]

    assert {status for status, _ in contents(client, key, first["id"]).values()} == {404}
    assert client.delete(f"/v1/jobs/{first['id']}", headers=key).status_code == 204
    assert {status for status, _ in contents(client, key, second["id"]).values()} == {200}


def test_unknown_file_with_the_same_name_is_not_deleted(server, speech, relocate):
    """For example a transcript that the person edited, or one that the command line made in this folder."""
    speech(SpokenVideo())
    client, key = server.client(), server.key("alpha")
    job = finished_job(server, client, key)
    new = relocate(server)
    text = next((new.output / "transcripts").glob("*.txt"))
    text.write_text("Edited by hand", encoding="utf-8")
    client = new.client()

    assert contents(client, key, job["id"])["TRANSCRIPT_TXT"] == (200, "Edited by hand")
    assert client.delete(f"/v1/jobs/{job['id']}", headers=key).status_code == 204
    assert [p.name for p in (new.output / "transcripts").iterdir()] == [text.name]


def test_command_line_finds_its_files_after_a_move(server, speech, relocate):
    speech(SpokenVideo())
    finished_job(server, server.client(), server.key("alpha"))
    new = relocate(server)
    for path in (server.output / "transcripts").glob("*"):
        path.unlink()
    state = StateManager(new.output)
    assert [state.is_processed(source_id) for source_id in state._processed] == [True]
    report = validate_dataset(new.output)
    assert (report.valid_files_on_disk, report.missing_files, report.unindexed_files) == (1, [], [])


@pytest.mark.parametrize("stored, found", [
    (r"C:\Users\me\old\transcripts\talk.txt", "transcripts/talk.txt"),
    ("/home/me/old/transcripts/talk.txt", "transcripts/talk.txt"),
    ("/home/me/transcripts/old/transcripts/youtube/talk.txt", "transcripts/youtube/talk.txt"),
    ("/home/me/old/transcripts/../../secret.txt", None),
    (r"C:\old\transcripts\..\.platform\textora.db", None),
    ("/home/me/old/.platform/textora.db", None),
    ("/home/me/secret.txt", None),
    ("/home/me/transcripts", None),
    ("", None),
])
def test_only_library_files_are_found_and_only_inside_the_folder(tmp_path, stored, found):
    root = tmp_path / "library"
    (tmp_path / "secret.txt").write_text("secret")
    for name in ("transcripts/talk.txt", "transcripts/youtube/talk.txt", ".platform/textora.db", "secret.txt"):
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_text("text")
    assert find_in_library(stored, root) == ((root / found).resolve() if found else None)


def test_folder_moved_up_one_level_is_found(tmp_path):
    (tmp_path / "transcripts").mkdir()
    (tmp_path / "transcripts" / "talk.txt").write_text("text")
    stored = tmp_path / "output" / "transcripts" / "talk.txt"
    assert find_in_library(str(stored), tmp_path) == (tmp_path / "transcripts" / "talk.txt").resolve()


def test_link_that_leaves_the_folder_is_not_followed(tmp_path):
    root = tmp_path / "library"
    (root / "transcripts").mkdir(parents=True)
    (tmp_path / "secret.txt").write_text("secret")
    try:
        (root / "transcripts" / "talk.txt").symlink_to(tmp_path / "secret.txt")
    except OSError:
        pytest.skip("This computer does not allow making links")
    assert find_in_library("/old/transcripts/talk.txt", root) is None


@pytest.mark.parametrize("folder, known", [
    ("/home/me/old/.platform/uploads", True), ("C:\\old\\.platform\\uploads", True), ("/home/me/videos", False),
])
def test_upload_from_another_system_is_found(tmp_path, folder, known):
    org, upload_id = "a" * 24, "upl_" + "0" * 32
    slash = "\\" if "\\" in folder else "/"
    stored = slash.join([folder, org, upload_id, "video_talk.mp4"])
    assert find_upload(stored, tmp_path) == (tmp_path / org / upload_id / "video_talk.mp4" if known else None)
    assert find_upload(slash.join([folder, org, upload_id, ".."]), tmp_path) is None
    assert find_upload(slash.join([folder, org, "..", "video_talk.mp4"]), tmp_path) is None
