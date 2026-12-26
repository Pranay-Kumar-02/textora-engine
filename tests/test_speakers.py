"""
Tests for who speaks in a video. The models are replaced, except for the parts of the engine that need none.
"""

import hashlib
import io
import json
import tarfile
import wave

import numpy as np
import pytest
from typer.testing import CliRunner

from test_search import FILLER, add  # noqa: F401
from test_then_vs_now import NEW, OLD, Judge, compare, comparing, talk  # noqa: F401
from test_web_app_api import server, speech, stored_files, submit, upload  # noqa: F401
from textora_engine.cli import app
from textora_engine.diarization import model as models
from textora_engine.diarization import voices
from textora_engine.diarization.listen import ListeningProcess
from textora_engine.diarization.speakers import SpeakerFinder
from textora_engine.domain.entities import Role
from textora_engine.exceptions import SpeechModelUnavailableError
from textora_engine.models import TranscriptSegment
from textora_engine.storage.formatter import export_with_speakers

LINES = (
    "Welcome to the show about small networks.", "Thank you very much for having me here.",
    "It is a pleasure to talk about this.", "So, let us begin with the first question.",
)


class Ears:
    """Stand-in for the models: the voices take turns, one for each line of five seconds."""

    def __init__(self, *turns, during=lambda: None):
        self.turns = turns
        self.during = during

    def listen(self, path, on_progress):
        on_progress(0.0)
        self.during()
        on_progress(1.0)
        speaking = np.zeros((500 * len(self.turns), 3), bool)
        for i, voice in enumerate(self.turns):
            if voice is not None:
                speaking[500 * i:500 * (i + 1), voice] = True
        return speaking


@pytest.fixture
def listening(server, monkeypatch, tmp_path):
    """Return a client and its speaker finder, whose models hear these turns."""

    def start(*turns, during=lambda: None, **options):
        def extract(video):
            wav = tmp_path / "speakers.wav"
            wav.write_bytes(b"audio")
            return wav

        monkeypatch.setattr("textora_engine.diarization.speakers.extract_audio", extract)
        options = {"find_models": lambda: "models", "supported": lambda: True, "load_models": lambda found: Ears(*turns, during=during), **options}
        finder = SpeakerFinder(server.db, server.output, **options)
        # The tests do the work of the background thread themselves
        finder.running = True
        return server.client(speaker_finder=finder), finder

    return start


def speakers(client, key, job_id):
    response = client.get(f"/v1/jobs/{job_id}/speakers", headers=key)
    assert response.status_code == 200, response.text
    return response.json()


def labelled(client, finder, key, job_id):
    response = client.post(f"/v1/jobs/{job_id}/speakers", headers=key)
    assert response.status_code == 202, response.text
    finder.update()
    return speakers(client, key, job_id)


def change(client, key, job_id, **fields):
    return client.patch(f"/v1/jobs/{job_id}/speakers", json=fields, headers=key)


def names(found):
    return [p["name"] for p in found["people"]]


def test_people_are_numbered_by_when_they_first_speak(server, add, listening, tmp_path):
    (client, finder), key = listening(2, 0, None, 2), server.key("alpha")
    job = add(client, key, "Show", *LINES)
    before = speakers(client, key, job)
    assert (before["state"], before["people"], before["has_sound"], before["can_edit"]) == ("none", [], True, True)

    found = labelled(client, finder, key, job)

    assert (found["state"], found["progress"], found["lines"]) == ("done", None, [0, 1, None, 0])
    assert [(p["name"], p["named"], p["seconds"]) for p in found["people"]] == [("Speaker 1", False, 10.0), ("Speaker 2", False, 5.0)]
    assert not (tmp_path / "speakers.wav").exists()


def test_a_name_is_kept_and_the_same_name_joins_two_people(server, add, listening):
    (client, finder), key = listening(0, 1, 2, 0), server.key("alpha")
    job = add(client, key, "Show", *LINES)
    labelled(client, finder, key, job)

    assert names(change(client, key, job, person=0, name="  Asha   Rao ").json()) == ["Asha Rao", "Speaker 2", "Speaker 3"]
    joined = change(client, key, job, person=2, name="asha rao").json()
    assert (names(joined), joined["lines"]) == (["Speaker 2", "asha rao"], [2, 1, 2, 2])
    assert names(change(client, key, job, person=2, name=None).json()) == ["Speaker 2", "Speaker 3"]
    # This is what everyone is called without a name, so it is not kept as one
    assert not change(client, key, job, person=1, name="Speaker 3").json()["people"][0]["named"]


def test_wrong_lines_are_corrected(server, add, listening):
    (client, finder), key = listening(0, 1, 0, 0), server.key("alpha")
    job = add(client, key, "Show", *LINES)
    labelled(client, finder, key, job)
    change(client, key, job, person=1, name="Ben")

    assert change(client, key, job, lines=[2, 3], person=1).json()["lines"] == [0, 1, 1, 1]
    assert change(client, key, job, lines=[3, 3], person="new").json()["lines"] == [0, 1, 1, 2]
    assert change(client, key, job, lines=[0, 0], person=None).json()["lines"] == [None, 1, 1, 2]
    # Someone who says nothing any more is gone, and so is the name
    assert names(change(client, key, job, lines=[1, 2], person=2).json()) == ["Speaker 3"]
    assert names(change(client, key, job, lines=[0, 0], person="new").json()) == ["Speaker 3", "Speaker 4"]


@pytest.mark.parametrize("fields", [
    {"person": 9, "name": "Ben"}, {"person": "new", "name": "Ben"}, {"name": "Ben"}, {"person": 0, "name": "x" * 61},
    {"person": 9, "lines": [0, 0]}, {"person": 0, "lines": [0, 4]}, {"person": 0, "lines": [2, 1]}, {"person": 0, "lines": [-1, 0]},
])
def test_unknown_people_and_lines_are_refused(server, add, listening, fields):
    (client, finder), key = listening(0, 1, 0, 0), server.key("alpha")
    job = add(client, key, "Show", *LINES)
    before = labelled(client, finder, key, job)
    assert change(client, key, job, **fields).status_code == 422
    assert speakers(client, key, job) == before


def test_others_cannot_see_and_viewers_cannot_change(server, add, listening):
    (client, finder), key = listening(0, 1, 0, 0), server.key("alpha")
    job = add(client, key, "Show", *LINES)
    labelled(client, finder, key, job)
    url, viewer, other = f"/v1/jobs/{job}/speakers", server.key("alpha", Role.VIEWER), server.key("beta")

    assert client.get(url, headers=viewer).json()["can_edit"] is False
    for headers in (viewer, other):
        assert client.post(url, headers=headers).status_code == 403
        assert client.delete(url, headers=headers).status_code == 403
        assert change(client, headers, job, person=0, name="Ben").status_code == 403
    assert client.get(url, headers=other).status_code == 403
    assert names(speakers(client, key, job)) == ["Speaker 1", "Speaker 2"]


def test_only_a_finished_upload_with_its_file_can_be_labelled(server, add, listening):
    (client, finder), key = listening(0, 1, 0, 0), server.key("alpha")
    unfinished = submit(client, key, upload(client, key).json()["upload_id"]).json()["job"]["id"]
    assert client.post(f"/v1/jobs/{unfinished}/speakers", headers=key).status_code == 409
    server.process()

    job = add(client, key, "Show", *LINES)
    for path in stored_files(server):
        path.unlink()
    assert client.post(f"/v1/jobs/{job}/speakers", headers=key).status_code == 409
    assert speakers(client, key, job)["has_sound"] is False


def test_models_are_downloaded_only_when_someone_asks(server, add, listening):
    ready = []

    def download(on_progress):
        on_progress(0.5)
        ready.append("models")

    (client, finder), key = listening(0, 1, 0, 0, find_models=lambda: ready, get_models=download), server.key("alpha")
    job = add(client, key, "Show", *LINES)
    finder.update()
    assert (speakers(client, key, job)["model"], ready) == ("missing", [])

    asked = client.post(f"/v1/jobs/{job}/speakers", headers=key).json()
    assert (asked["model"], asked["state"]) == ("downloading", "waiting")
    finder.update()
    found = speakers(client, key, job)
    assert (found["model"], found["downloaded"], found["state"]) == ("ready", 0.5, "done")


def test_a_failed_download_can_be_tried_again(server, add, listening):
    tries = []

    def download(on_progress):
        tries.append(1)
        if len(tries) == 1:
            raise SpeechModelUnavailableError("no internet")

    (client, finder), key = listening(0, 1, 0, 0, find_models=lambda: len(tries) > 1, get_models=download), server.key("alpha")
    job = add(client, key, "Show", *LINES)
    assert labelled(client, finder, key, job)["model"] == "failed"
    assert labelled(client, finder, key, job)["state"] == "done"


def test_a_video_that_fails_does_not_stop_the_others(server, add, listening):
    tries = []

    def during():
        tries.append(1)
        if len(tries) == 1:
            raise RuntimeError("damaged sound")

    (client, finder), key = listening(0, 1, 0, 0, during=during), server.key("alpha")
    first, second = add(client, key, "One", *LINES), add(client, key, "Two", *LINES)
    for job in (first, second):
        client.post(f"/v1/jobs/{job}/speakers", headers=key)
    finder.update()

    assert [speakers(client, key, job)["state"] for job in (first, second)] == ["failed", "done"]
    assert labelled(client, finder, key, first)["state"] == "done"


def test_stopping_and_deleting_while_it_listens(server, add, listening, tmp_path):
    job = None
    (client, finder), key = listening(0, 1, 0, 0, during=lambda: action()), server.key("alpha")
    job = add(client, key, "Show", *LINES)

    def action():
        # The next report of progress comes at once
        finder_time[0] += 1
        assert client.delete(f"/v1/jobs/{job}/speakers", headers=key).status_code == 204

    finder_time = [0.0]
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("textora_engine.diarization.speakers.time.monotonic", lambda: finder_time[0])
        assert labelled(client, finder, key, job)["state"] == "none"
    assert not (tmp_path / "speakers.wav").exists()

    def action():
        assert client.delete(f"/v1/jobs/{job}", headers=key).status_code == 204

    client.post(f"/v1/jobs/{job}/speakers", headers=key)
    finder.update()
    assert server.db.fetchall("SELECT * FROM speaker_labels") == []


def test_labels_go_with_the_video_and_unfinished_work_starts_again(server, add, listening):
    (client, finder), key = listening(0, 1, 0, 0), server.key("alpha")
    job = add(client, key, "Show", *LINES)
    labelled(client, finder, key, job)
    assert client.delete(f"/v1/jobs/{job}", headers=key).status_code == 204
    assert server.db.fetchall("SELECT * FROM speaker_labels") == []

    job = add(client, key, "Again", *LINES)
    finder.request(job)
    server.db.execute("UPDATE speaker_labels SET state = 'listening', progress = 0.5")
    thread = finder.start(poll_interval_seconds=0.01)
    try:
        for _ in range(300):
            if speakers(client, key, job)["state"] == "done":
                break
            thread.join(0.02)
        assert speakers(client, key, job)["state"] == "done"
    finally:
        finder.stop()
        thread.join(5)
    assert not thread.is_alive()


def test_downloads_have_the_names_only_when_asked(server, add, listening):
    (client, finder), key = listening(0, 1, 1, 0), server.key("alpha")
    job = add(client, key, "Show", *LINES)
    files = {a["artifact_type"]: a["id"] for a in client.get(f"/v1/jobs/{job}/artifacts", headers=key).json()}

    def content(kind, **params):
        response = client.get(f"/v1/jobs/{job}/artifacts/{files[kind]}/content", params=params, headers=key)
        assert response.status_code == 200 and "Show" in response.headers["content-disposition"]
        return response.text

    plain = {kind: content(kind) for kind in files}
    assert {kind: content(kind, speakers=True) for kind in files} == plain
    labelled(client, finder, key, job)
    change(client, key, job, person=0, name="Zoë & <Co>")

    assert {kind: content(kind) for kind in files} == plain
    assert content("TRANSCRIPT_TXT", speakers=True) == (
        f"Zoë & <Co>: {LINES[0]}\n\nSpeaker 2: {LINES[1]} {LINES[2]}\n\nZoë & <Co>: {LINES[3]}\n"
    )
    assert f"<v Zoë &amp; &lt;Co&gt;>{LINES[0]}" in content("VTT", speakers=True)
    assert f"Speaker 2: {LINES[1]}" in content("SRT", speakers=True)
    segments = json.loads(content("SEGMENTS_JSON", speakers=True))["segments"]
    assert [s["speaker"] for s in segments] == ["Zoë & <Co>", "Speaker 2", "Speaker 2", "Zoë & <Co>"]


def test_a_line_without_a_known_speaker_has_no_name_in_front():
    data = {"segments": [{"text": t, "start": i, "end": i + 1} for i, t in enumerate(("One.", "Two.", "Three."))]}
    assert export_with_speakers("txt", data, ["Asha", None, "Asha"]) == "Asha: One.\n\nTwo.\n\nAsha: Three.\n"


def name_everyone(client, finder, key, job, name):
    for person in labelled(client, finder, key, job)["people"]:
        change(client, key, job, person=person["id"], name=name)


def test_then_vs_now_compares_a_person_only_with_themselves(server, talk, comparing, listening):
    judge = Judge()
    client, key = comparing(judge), server.key("alpha")
    (editor, finder) = listening(0, 0, 0)
    old, new = talk(client, key, "Talk 2019", OLD), talk(client, key, "Talk 2024", NEW)

    # Numbers mean nothing across videos, so without names everything is compared
    labelled(editor, finder, key, old)
    name_everyone(editor, finder, key, new, "Asha")
    found = compare(client, key)
    assert (len(found["changes"]), [m["speaker"] for m in found["moments"]]) == (1, [None, "Asha"])

    name_everyone(editor, finder, key, old, "Ben")
    judge.requests.clear()
    found = compare(client, key)
    assert (found["changes"], found["reason"], judge.requests) == ([], "people", [])

    name_everyone(editor, finder, key, old, "asha")
    assert len(compare(client, key)["changes"]) == 1


def test_models_that_cannot_be_opened_are_tried_again(server, add, listening, tmp_path):
    broken = models.SpeakerModels(tmp_path / "turns.onnx", tmp_path / "voices.onnx")
    broken.turns.write_bytes(b"damaged")
    working = []
    (client, finder), key = listening(
        find_models=lambda: broken, get_models=lambda on_progress: broken,
        load_models=lambda found: Ears(0, 1, 0, 0) if working else ListeningProcess(found),
    ), server.key("alpha")
    job = add(client, key, "Show", *LINES)

    found = labelled(client, finder, key, job)
    assert (found["model"], found["state"]) == ("failed", "waiting")
    assert not list(tmp_path.glob("*.npy"))

    working.append(True)
    assert labelled(client, finder, key, job)["state"] == "done"


def test_sentences_that_are_too_long_are_not_blamed_on_the_speakers(server, talk, comparing, listening):
    client, key = comparing(Judge()), server.key("alpha")
    (editor, finder) = listening(0, 0, 0)
    long = OLD[:-1] + " and" * 80 + " so on."
    for title, line in (("Talk 2019", long), ("Talk 2024", NEW)):
        name_everyone(editor, finder, key, talk(client, key, title, line), "Asha")
    assert compare(client, key)["reason"] == "long"


# The engine, without its models


def prints_of(*people, spread=0.15, seed=1):
    """A vector for each clip. Clips of one person are alike, those of two are not."""
    random = np.random.default_rng(seed)
    centers = np.linalg.qr(random.normal(size=(64, 8)))[0].T
    vectors = np.array([centers[p] + spread * random.normal(size=64) / 8 for p in people])
    return vectors / np.linalg.norm(vectors, axis=1, keepdims=True)


def test_one_voice_is_split_only_when_two_people_speak_a_lot():
    assert set(voices.group_voices(prints_of(*[0] * 20))) == {0}
    groups = voices.group_voices(prints_of(*[0] * 10, *[1] * 10))
    assert len(set(groups[:10])) == len(set(groups[10:])) == 1 and groups[0] != groups[10]
    # A few odd clips can be a cough or a jingle
    assert set(voices.group_voices(prints_of(*[0] * 20, *[1] * 3))) == {0}
    assert len(voices.group_voices(prints_of(0))) == 1


def test_a_mixed_voice_becomes_two_people_who_never_speak_at_once():
    speaking = np.zeros((20000, 2), bool)
    for start in range(0, 20000, 1000):
        speaking[start:start + 900, 0] = True
    who = [0] * 10 + [1] * 10
    prints = [(0, 10.0 * i + 4.5, vector) for i, vector in enumerate(prints_of(*who))]

    split = voices.split_mixed_voices(speaking, prints)

    assert split.shape == (20000, 3) and split.sum(axis=1).max() == 1
    assert np.array_equal(split.any(axis=1), speaking.any(axis=1))
    lines = [(10.0 * i, 10.0 * i + 9) for i in range(20)]
    assert voices.who_says(lines, split) == who


def test_who_says_takes_the_one_who_speaks_most():
    speaking = np.zeros((1000, 3), bool)
    speaking[0:300, 2] = True
    speaking[300:500, 1] = True
    assert voices.who_says([(0, 5), (3.2, 5), (6, 8), (3, 3), (20, 30)], speaking) == [0, 1, None, 1, None]
    assert voices.who_says([(0, 1)], np.zeros((0, 8), bool)) == [None]


def write_wav(path, samples, rate=16000):
    with wave.open(str(path), "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(rate)
        file.writeframes(np.asarray(samples, "<i2").tobytes())


def test_a_recording_is_read_in_parts_with_silence_around_it(tmp_path):
    write_wav(tmp_path / "a.wav", [100, 200, 300])
    with voices.Recording(tmp_path / "a.wav") as sound:
        assert (sound.part(-2, 5) * 32768).round().tolist() == [0, 0, 100, 200, 300, 0, 0]
        assert (sound.part(1, 2) * 32768).round().tolist() == [200]
        assert sound.part(9, 11).tolist() == [0, 0]
    write_wav(tmp_path / "b.wav", [1, 2], rate=8000)
    with pytest.raises(ValueError):
        voices.Recording(tmp_path / "b.wav")


def test_memory_of_voices_stays_small():
    memory, random = voices.VoiceMemory(), np.random.default_rng(1)
    for _ in range(6):
        rows = len(memory.features) + voices.KEPT + voices.AHEAD
        memory.add(
            random.normal(size=(rows, voices.WIDTH)).astype("float32"),
            random.normal(size=(rows * voices.BLOCK, voices.VOICES)).astype("float32"),
            np.zeros(voices.WIDTH, "float32"),
        )
        assert len(memory.features) <= voices.REMEMBERED + voices.RECENT and memory.features.dtype == np.float32


# The download


def packed_model(content=b"model", name=f"folder/{models.TURNS_FILE}"):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:bz2") as archive:
        for path, body in (("../../outside.txt", b"bad"), (name, content)):
            member = tarfile.TarInfo(path)
            member.size = len(body)
            archive.addfile(member, io.BytesIO(body))
    return data.getvalue()


def test_only_the_checked_model_is_taken_from_the_download(tmp_path, monkeypatch):
    packed, target, seen = packed_model(), tmp_path / "models" / models.TURNS_FILE, []
    monkeypatch.setattr(models.urllib.request, "urlopen", lambda request, timeout: io.BytesIO(packed))

    with pytest.raises(ValueError, match="damaged"):
        models._download_turns(target, seen.append)
    assert list(target.parent.iterdir()) == []

    monkeypatch.setattr(models, "TURNS_SHA256", hashlib.sha256(packed).hexdigest())
    models._download_turns(target, seen.append)
    assert target.read_bytes() == b"model"
    assert [p.name for p in tmp_path.rglob("*") if p.is_file()] == [models.TURNS_FILE]


def test_command_line_knows_the_speaker_models(monkeypatch):
    monkeypatch.setattr(models, "find_speaker_models", lambda: None)
    result = CliRunner().invoke(app, ["models", "list"])
    assert result.exit_code == 0 and "speakers  not downloaded" in result.output
    asked = []
    monkeypatch.setattr(models, "get_speaker_models", lambda: asked.append(1))
    assert CliRunner().invoke(app, ["models", "download", "speakers"]).exit_code == 0
    assert asked == [1]


def test_provider_labels_segments(monkeypatch, tmp_path):
    from textora_engine.diarization import LocalDiarizationProvider

    monkeypatch.setattr(models, "get_speaker_models", lambda: "models")
    monkeypatch.setattr(voices, "VoiceModel", lambda found: type("V", (), {"listen": lambda self, path: Ears(1, 0).listen(path, lambda d: None)})())
    segments = [TranscriptSegment("One.", 0, 5), TranscriptSegment("Two.", 5, 5)]
    assert [s.speaker for s in LocalDiarizationProvider().diarize(tmp_path / "a.wav", segments)] == ["Speaker 1", "Speaker 2"]
