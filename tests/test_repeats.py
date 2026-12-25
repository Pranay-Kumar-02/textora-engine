"""
Tests for finding what a video says that other videos also say.
"""

import hashlib

import numpy as np
import pytest

from test_search import Talk, add, indexer_with  # noqa: F401
from test_web_app_api import server, speech  # noqa: F401
from textora_engine.search import SearchModelState
from textora_engine.search.repeats import nearness
from textora_engine.search.text import split_statements, split_words

ADDRESS = "Every packet carries the address of the machine it wants to reach."
NETWORKS = (ADDRESS, "Routers read that address and choose the next step of the journey.")
SECURITY = (
    "Encryption puts the letter inside a sealed envelope nobody else can open.",
    ADDRESS,
    "Browsers show a small lock when the connection is protected this way.",
)
BREAD = ("Knead the dough for about ten minutes until it feels smooth.", "Leave it in a warm place for one whole hour.")


class WordModel:
    """Stand-in for the model: texts are as close as the words they share."""

    def embed_passages(self, texts):
        vectors = np.zeros((len(texts), 512), dtype="float32")
        for i, text in enumerate(texts):
            for word in split_words(text):
                vectors[i, int(hashlib.md5(word.text.encode()).hexdigest(), 16) % 512] += 1
        return vectors / np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-9)


@pytest.fixture
def client(server):
    return server.client(search_indexer=indexer_with(server, WordModel))


def repeats(client, key, job_id):
    response = client.get(f"/v1/jobs/{job_id}/repeats", headers=key)
    assert response.status_code == 200, response.text
    return response.json()


def without_spaces(text):
    return "".join(text.split())


def test_finds_what_another_video_also_says(server, add, client):
    key = server.key("alpha")
    networks, security = add(client, key, "Networks", *NETWORKS), add(client, key, "Security", *SECURITY)
    add(client, key, "Cooking", *BREAD)

    found = repeats(client, key, security)

    assert (found["ready"], found["compared"], found["waiting"], found["sentences"]) == (True, 2, 0, 3)
    [repeat] = found["repeats"]
    assert repeat["text"] == ADDRESS
    # The second line, of five seconds each
    assert (repeat["start"], repeat["end"]) == (5.0, 10.0)
    assert without_spaces(" ".join(SECURITY))[repeat["from"]:repeat["to"]] == without_spaces(ADDRESS)
    assert repeat["also"] == {"job_id": networks, "start": 0.0, "text": ADDRESS}
    assert [v["metadata"]["title"] for v in found["videos"]] == ["Networks"]


def test_a_video_about_something_else_has_no_repeats(server, add, client):
    key = server.key("alpha")
    add(client, key, "Networks", *NETWORKS)
    found = repeats(client, key, add(client, key, "Cooking", *BREAD))
    assert (found["ready"], found["compared"], found["repeats"], found["videos"]) == (True, 1, [], [])


def test_result_follows_added_and_deleted_videos(server, add, client):
    key = server.key("alpha")
    security = add(client, key, "Security", *SECURITY)
    assert (repeats(client, key, security)["compared"], repeats(client, key, security)["repeats"]) == (0, [])

    networks = add(client, key, "Networks", *NETWORKS)
    assert len(repeats(client, key, security)["repeats"]) == 1

    assert client.delete(f"/v1/jobs/{networks}", headers=key).status_code < 300
    assert repeats(client, key, security)["repeats"] == []
    assert server.db.fetchone("SELECT COUNT(*) AS n FROM search_statements")["n"] == 1


def test_other_organizations_stay_private(server, add, client):
    alpha, beta = server.key("alpha"), server.key("beta")
    add(client, alpha, "Networks", *NETWORKS)
    security = add(client, beta, "Security", *SECURITY)

    found = repeats(client, beta, security)
    assert (found["compared"], found["waiting"], found["repeats"]) == (0, 0, [])
    assert client.get(f"/v1/jobs/{security}/repeats", headers=alpha).status_code == 403


def test_without_the_model_nothing_is_claimed(server, add):
    indexer = indexer_with(server, WordModel, find_model=lambda: None)
    client, key = server.client(search_indexer=indexer), server.key("alpha")
    add(client, key, "Networks", *NETWORKS)
    security = add(client, key, "Security", *SECURITY)

    found = repeats(client, key, security)
    assert (found["model"], found["ready"], found["waiting"], found["repeats"]) == ("missing", False, 1, [])

    # Videos from before the model was there are read once it is
    indexer._find_model = lambda: "model"
    indexer.model_state = SearchModelState.READY
    assert len(repeats(client, key, security)["repeats"]) == 1


def test_general_sentences_are_close_to_everything():
    general = [1.0, 1.0, 1.0, 1.0]
    vectors = np.array([general, [1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], dtype="float32")
    vectors /= np.linalg.norm(vectors, axis=1, keepdims=True)
    near = nearness(vectors)
    assert near[0] > near[1:].max()
    assert nearness(vectors[:1]).tolist() == [0.0]


def test_sentences_across_lines_keep_their_time_and_place():
    lines = [(0.0, "Yes. The network notices"), (4.0, "the gap very quickly. Then it carries on"), (8.0, "with the next packet in line.")]
    text = without_spaces(" ".join(line for _, line in lines))

    first, second = split_statements(lines, 12.0)

    assert (first.text, second.text) == (
        "The network notices the gap very quickly.", "Then it carries on with the next packet in line.",
    )
    assert [text[s.first:s.last] for s in (first, second)] == [without_spaces(s.text) for s in (first, second)]
    assert 0.0 < first.start < 4.0 < first.end <= second.start < 8.0
    assert second.end == 12.0


def test_captions_without_punctuation_are_cut_after_a_line():
    lines = [(i * 2.0, f"and then we talk about number {i} for some time") for i in range(20)]
    statements = split_statements(lines, 40.0)
    assert len(statements) > 3
    assert all(len(s.text) < 250 for s in statements)
    assert " ".join(s.text for s in statements) == " ".join(line for _, line in lines)


@pytest.mark.parametrize("text, count", [
    ("网络会很快注意到丢失的数据包。然后它会继续发送下一个数据包。", 2),
    ("नेटवर्क बहुत जल्दी खोए हुए पैकेट को पहचान लेता है। फिर वह अगले पैकेट को आगे भेज देता है।", 2),
    ("It costs 3.50 dollars for each of the ten small packets.", 1),
    ("Thank you. Bye!", 0),
    ("", 0),
])
def test_sentences_in_different_scripts(text, count):
    assert len(split_statements([(0.0, text)] if text else [], 10.0)) == count
