"""
Tests for search across all videos, by word and by meaning.
"""

import json
import re

import pytest

from test_web_app_api import Server, SpokenVideo, server, speech, submit, upload  # noqa: F401
from textora_engine.domain.entities import Role
from textora_engine.models import TranscriptSegment
from textora_engine.search import SearchIndexer, SearchModelState
from textora_engine.search.text import build_passages, parse_query, split_words

FILLER = "Then the speaker talks for a while about the weather and the coffee in the kitchen next door."


class Talk(SpokenVideo):
    def __init__(self, *lines):
        super().__init__()
        self.lines = lines

    def transcribe(self, audio_path, language=None, initial_prompt=None):
        return [TranscriptSegment(text=t, start=i * 5.0, duration=5.0) for i, t in enumerate(self.lines)], "en", 0.99


class TopicModel:
    """Stand-in for the model: texts about the same topic get the same vector."""

    TOPICS = (("packet", "network", "lost data"), ("bread", "dough"), ("weather",))

    def _vector(self, text):
        import numpy as np

        vector = np.array([float(any(w in text.lower() for w in topic)) for topic in self.TOPICS] + [0.01])
        return (vector / np.linalg.norm(vector)).astype("float32")

    def embed_passages(self, texts):
        import numpy as np

        return np.stack([self._vector(t) for t in texts])

    embed_query = _vector


def indexer_with(server: Server, model=TopicModel, **options) -> SearchIndexer:
    options = {"find_model": lambda: "model", "supported": lambda: True, **options}
    return SearchIndexer(server.db, load_model=lambda directory: model(), **options)


@pytest.fixture
def add(server, speech):
    """Add a finished video with these spoken lines, and return its job ID."""

    def add_video(client, key, title, *lines):
        speech(Talk(*lines))
        upload_id = upload(client, key, name=f"{title}.mp4", content=title.encode()).json()["upload_id"]
        job = submit(client, key, upload_id, title=title, language="en").json()["job"]
        server.process()
        assert client.get(f"/v1/jobs/{job['id']}", headers=key).json()["state"] == "COMPLETED"
        return job["id"]

    return add_video


def find(client, key, query, **params):
    response = client.get("/v1/search", params={"q": query, **params}, headers=key)
    assert response.status_code == 200, response.text
    return response.json()


def titles(result):
    return [v["job"]["metadata"]["title"] for v in result["videos"]]


def matched(moment):
    return [p["text"] for p in moment["snippet"] if p["match"]]


def test_finds_every_video_where_a_word_is_said_and_when(server, add):
    client, key = server.client(), server.key("alpha")
    add(client, key, "Networks", FILLER, "Each packet carries an address.", FILLER, FILLER, FILLER, FILLER, "A lost packet is sent again.")
    add(client, key, "Post", "The postman brought a packet to the door this morning.", FILLER)
    add(client, key, "Cooking", FILLER, "Knead the dough for ten minutes.")

    result = find(client, key, "PACKET")

    assert sorted(titles(result)) == ["Networks", "Post"]
    assert (result["video_count"], result["moment_count"], result["truncated"]) == (2, 3, False)
    networks = next(v for v in result["videos"] if v["job"]["metadata"]["title"] == "Networks")
    assert [m["start"] for m in networks["moments"]] == networks["starts"] == [5.0, 30.0]
    assert networks["duration"] == 35.0
    assert [matched(m) for m in networks["moments"]] == [["packet"], ["packet"]]


def test_all_words_are_needed_and_quotes_need_their_order(server, add):
    client, key = server.client(), server.key("alpha")
    add(client, key, "One", "The next hop is chosen by the router.", FILLER)
    add(client, key, "Two", "Hop over to the next room, please.", FILLER)
    assert sorted(titles(find(client, key, "next hop"))) == ["One", "Two"]
    assert titles(find(client, key, '"next hop"')) == ["One"]
    assert titles(find(client, key, "next elephant")) == []


def test_exact_words_come_before_longer_ones(server, add):
    client, key = server.client(), server.key("alpha")
    add(client, key, "Longer", "Networks, networks and more networks everywhere.", FILLER)
    add(client, key, "Exact", FILLER, "This is one network.", FILLER, FILLER)
    assert titles(find(client, key, "network")) == ["Exact", "Longer"]
    assert titles(find(client, key, '"network"')) == ["Exact"]


def test_phrase_across_two_passages_is_found_once(server, add):
    client, key = server.client(), server.key("alpha")
    line = "and so it goes on without any full stop because captions rarely have them you know"
    lines = [line] * 12
    lines[4] += " gradient"
    lines[5] = "descent " + line
    assert build_passages([{"text": t, "start": i} for i, t in enumerate(lines)])[0]["text"].endswith("gradient")
    add(client, key, "Captions", *lines)

    result = find(client, key, '"gradient descent"')
    assert result["moment_count"] == 1
    moment = result["videos"][0]["moments"][0]
    assert (moment["start"], matched(moment)) == (20.0, ["gradient"])
    # The first words of a passage are also indexed with the one before it, but count once
    assert find(client, key, "descent")["videos"][0]["starts"] == [25.0]


def test_a_video_shows_a_few_moments_and_all_on_request(server, add):
    client, key = server.client(), server.key("alpha")
    lines = [t for i in range(6) for t in (f"Router number {i} is here.", FILLER, FILLER, FILLER, FILLER)]
    job_id = add(client, key, "Routers", *lines)
    video = find(client, key, "router")["videos"][0]
    assert (video["moment_count"], len(video["moments"]), len(video["starts"])) == (6, 3, 6)
    assert len(find(client, key, "router", job_id=job_id)["videos"][0]["moments"]) == 6


@pytest.mark.parametrize("text, query, expected", [
    ("Un café très cher", "cafe TRES", ["café", "très"]),
    ("आज हम हिन्दी में सीखेंगे", "हिन्दी", ["हिन्दी"]),
    ("ఈ రోజు వర్షం గురించి", "వర్షం", ["వర్షం"]),
    ("今日は天気がいいです", "天気", ["天気"]),
    ("Don’t panic, it's version 3.5", "don't 3.5", ["Don’t", "3.5"]),
])
def test_words_of_many_languages(server, add, text, query, expected):
    client, key = server.client(), server.key("alpha")
    video = _index_text(server, client, key, add, text)
    result = find(client, key, query)
    assert [v["job"]["id"] for v in result["videos"]] == [video]
    joined = "".join(p["text"] for p in result["videos"][0]["moments"][0]["snippet"])
    assert joined == text
    assert "".join(matched(result["videos"][0]["moments"][0])) == "".join(expected)


def _index_text(server, client, key, add, text):
    """Replace the spoken text, because the language check only lets longer texts through."""
    job_id = add(client, key, "Text", FILLER, FILLER)
    path = server.db.fetchone(
        "SELECT storage_path FROM artifacts WHERE job_id = ? AND artifact_type = 'SEGMENTS_JSON'", (job_id,)
    )["storage_path"]
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"segments": [{"start": 0, "end": 5, "text": text}]}, f)
    return job_id


@pytest.mark.parametrize("query", ['"', "***", "a OR", "NEAR(", "x' OR 1=1 --", 'words: "', "-", "^zebra", "{zebra a}"])
def test_search_syntax_in_a_query_is_only_text(server, add, query):
    client, key = server.client(), server.key("alpha")
    add(client, key, "One", FILLER, FILLER)
    assert find(client, key, query)["video_count"] == 0


def test_other_organizations_are_not_searched(server, add):
    client, alpha, beta = server.client(), server.key("alpha"), server.key("beta")
    job_id = add(client, alpha, "Secret", "The secret launch is planned for March.", FILLER)
    assert find(client, beta, "secret")["video_count"] == 0
    assert find(client, beta, "secret", job_id=job_id)["video_count"] == 0
    assert client.get("/v1/search/status", headers=beta).json()["videos"] == 0
    assert client.get("/v1/search", params={"q": "secret"}).status_code == 401
    assert find(client, server.key("alpha", Role.VIEWER), "secret")["video_count"] == 1


def test_deleted_video_leaves_the_index(server, add):
    client, key = server.client(), server.key("alpha")
    job_id = add(client, key, "Gone", "A unicorn walks by.", FILLER)
    indexer = indexer_with(server)
    indexer.update()
    assert find(client, key, "unicorn")["video_count"] == 1

    assert client.delete(f"/v1/jobs/{job_id}", headers=key).status_code == 204

    assert find(client, key, "unicorn")["video_count"] == 0
    for table in ("search_videos", "search_passages", "search_vectors", "search_words"):
        assert server.db.fetchall(f"SELECT * FROM {table}") == []


def test_video_without_a_text_file_is_tried_only_once(server, add):
    client, key = server.client(), server.key("alpha")
    add(client, key, "Lost", FILLER, FILLER)
    server.db.execute("DELETE FROM artifacts WHERE artifact_type = 'SEGMENTS_JSON'")
    indexer = indexer_with(server)
    assert (indexer.index_words(), indexer.index_words()) == (1, 0)
    assert find(client, key, "coffee")["video_count"] == 0


def test_meaning_finds_other_words(server, add):
    key = server.key("alpha")
    client = server.client(search_indexer=indexer_with(server))
    add(client, key, "Networks", "A packet can disappear on the way, and then it is sent again after a short wait. The other side does not even notice it.")
    add(client, key, "Cooking", "Knead the dough for ten minutes and let it rest. After that you shape it with your hands and put it in the oven.")

    moments = find(client, key, "lost data", mode="meaning")["moments"]
    assert [m["job"]["metadata"]["title"] for m in moments] == ["Networks"]
    # Moments that say the words themselves are already in the results by word
    assert find(client, key, "packet", mode="meaning")["moments"] == []
    # Nothing is about this topic
    assert find(client, key, "elephants", mode="meaning")["moments"] == []


def test_meaning_notices_added_and_deleted_videos(server, add):
    key = server.key("alpha")
    client = server.client(search_indexer=indexer_with(server))
    first = add(client, key, "First", "A packet can disappear on the way to the other side, and then it is sent again after a short wait without anybody noticing.")
    assert len(find(client, key, "lost data", mode="meaning")["moments"]) == 1
    client.delete(f"/v1/jobs/{first}", headers=key)
    assert find(client, key, "lost data", mode="meaning")["moments"] == []
    add(client, key, "Second", "Every packet has an address, so that it finds its way to the other side, however many machines there are between the two.")
    moments = find(client, key, "lost data", mode="meaning")["moments"]
    assert [m["job"]["metadata"]["title"] for m in moments] == ["Second"]


def test_model_is_downloaded_only_when_asked(server, add):
    downloaded = []
    indexer = indexer_with(
        server,
        find_model=lambda: "model" if downloaded else None,
        get_model=lambda: downloaded.append(True),
    )
    client, key = server.client(search_indexer=indexer), server.key("alpha")
    add(client, key, "Networks", "A packet can disappear on the way to the other side, and then it is sent again after a short wait without anybody noticing.")
    status = lambda: client.get("/v1/search/status", headers=key).json()  # noqa: E731

    indexer.update()
    assert (status()["model"], status()["understood"], downloaded) == ("missing", 0, [])
    assert find(client, key, "packet")["video_count"] == 1
    assert find(client, key, "lost data", mode="meaning")["moments"] == []

    indexer.running = True
    assert client.post("/v1/search/model", headers=server.key("alpha", Role.VIEWER)).status_code == 403
    assert client.post("/v1/search/model", headers=key).json() == {"model": "downloading"}
    indexer.update()
    assert (status()["model"], status()["understood"], status()["passages"]) == ("ready", 1, 1)
    assert len(find(client, key, "lost data", mode="meaning")["moments"]) == 1


def test_failed_download_can_be_tried_again(server):
    def fail():
        raise RuntimeError("offline")

    indexer = indexer_with(server, find_model=lambda: None, get_model=fail)
    for _ in range(2):
        indexer.request_model()
        assert indexer.model_state == SearchModelState.DOWNLOADING
        indexer.update()
        assert indexer.model_state == SearchModelState.FAILED


def test_damaged_model_does_not_stop_search_by_word(server, add):
    def damaged():
        raise RuntimeError("bad file")

    indexer = indexer_with(server, model=damaged)
    client, key = server.client(search_indexer=indexer), server.key("alpha")
    add(client, key, "One", FILLER, FILLER)
    indexer.update()
    assert indexer.model_state == SearchModelState.FAILED
    assert find(client, key, "coffee")["video_count"] == 1


def test_background_indexer_adds_new_videos(server, add):
    import time

    indexer = indexer_with(server)
    client, key = server.client(search_indexer=indexer), server.key("alpha")
    thread = indexer.start(poll_interval_seconds=0.05)
    try:
        add(client, key, "One", FILLER, FILLER)
        deadline = time.monotonic() + 10
        while not find(client, key, "coffee")["video_count"] and time.monotonic() < deadline:
            time.sleep(0.05)
        assert find(client, key, "coffee")["video_count"] == 1
    finally:
        indexer.stop()
        thread.join(timeout=10)
    assert not thread.is_alive()


def test_words_keep_their_place_in_the_text():
    text = "It's 50% İstanbul, naïve\u00adly said"
    assert [text[w.start:w.end] for w in split_words(text)] == ["It", "s", "50", "İstanbul", "naïve\u00adly", "said"]
    assert [p.words for p in parse_query('“next hop” router router')] == [("next", "hop"), ("router",)]


def test_passages_keep_all_words_and_line_times():
    segments = [{"text": f"line {i} has some words", "start": float(i)} for i in range(100)]
    passages = build_passages(segments)
    assert " ".join(p["text"] for p in passages) == " ".join(s["text"] for s in segments)
    for passage in passages:
        for start, offset in passage["lines"]:
            assert re.match(rf"line {int(start)} ", passage["text"][offset:])
