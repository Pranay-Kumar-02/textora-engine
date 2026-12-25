"""
Tests for the order in which to watch videos.
"""

import pytest
from typer.testing import CliRunner

from test_search import FILLER as LINE, add  # noqa: F401
from test_web_app_api import server, speech  # noqa: F401
from textora_engine.cli import app
from textora_engine.search.learning_path import group_series, read_number

# Videos with fewer than 20 words are turned down
FILLER = f"{LINE} {LINE}"
GARDEN = "Plant the tomato seeds in warm soil and water the garden every morning before the sun is high."
NETWORK = "The router sends each packet over the network, and the router reads the packet address again."


@pytest.fixture
def client(server):
    return server.client()


def learning_path(client, key):
    response = client.get("/v1/learning-path", headers=key)
    assert response.status_code == 200, response.text
    return response.json()


def order(found):
    """The titles of each path."""
    title = {v["id"]: v["metadata"]["title"] for v in found["videos"]}
    return [[title[step["job_id"]] for step in path["videos"]] for path in found["paths"]]


@pytest.mark.parametrize("title, unit, value", [
    ("Vectors | Chapter 1, Essence of linear algebra", "chapter", (1,)),
    ("Gradient descent | Deep Learning Chapter 12", "chapter", (12,)),
    ("The CPU: Crash Course Computer Science #7", "#", (7,)),
    ("Networking Part Two", "part", (2,)),
    ("Lecture_03_Matrices", "lecture", (3,)),
    ("Lec 4. Factorization", "lecture", (4,)),
    ("My Show S02E11", "season", (2, 11)),
    ("01_intro", "leading", (1,)),
    ("3. Matrices", "leading", (3,)),
    ("గణితం Part 3", "part", (3,)),
])
def test_reads_the_number_of_a_title(title, unit, value):
    number = read_number(title)
    assert (number.unit, number.value) == (unit, value)


@pytest.mark.parametrize("title", [
    "", "Bread", "10 tips for better bread", "2024 in review", "3.5 million people", "Top 5 routers", "Part 1000 of nothing",
    "Chapter 3.5", "Apartment tour", "24 hours in Hyderabad",
])
def test_other_numbers_are_not_a_place_in_a_series(title):
    assert read_number(title) is None


def series(*titles):
    numbers = {i: n for i, n in enumerate(map(read_number, titles)) if n}
    return [(name, [titles[i] for i in ids]) for name, ids in group_series(numbers)]


def test_series_are_told_apart_by_their_names():
    assert series(
        "Limits | Chapter 2, Essence of calculus", "Span | Chapter 2, Essence of linear algebra",
        "Vectors | Chapter 1, Essence of linear algebra", "Slopes | Chapter 1, Essence of calculus",
    ) == [
        ("Essence of calculus", ["Slopes | Chapter 1, Essence of calculus", "Limits | Chapter 2, Essence of calculus"]),
        ("Essence of linear algebra", [
            "Vectors | Chapter 1, Essence of linear algebra", "Span | Chapter 2, Essence of linear algebra",
        ]),
    ]


def test_ten_comes_after_nine():
    assert series("Lecture 10", "Lecture 9", "Lecture 2") == [("", ["Lecture 2", "Lecture 9", "Lecture 10"])]


def test_numbers_of_different_things_are_not_a_series():
    assert series("Car repair | Part 2", "Cooking | Part 1") == []
    assert series("Vlog #3 | My channel", "Review #4 | My channel") == []
    # Two courses without a name, so nobody knows which lecture belongs to which
    assert series("Lecture 1: Atoms", "Lecture 1: Verbs", "Lecture 2: Bonds", "Lecture 2: Nouns") == []


def test_a_series_is_ordered_by_its_numbers_and_quotes_the_speaker(server, add, client):
    key = server.key("alpha")
    third = add(client, key, "Safety, Networks Part 3", FILLER, "As we saw in part 1, every packet has an address.")
    second = add(client, key, "Routers, Networks Part 2", "In the last video we looked at packets.", FILLER)
    first = add(client, key, "Packets, Networks Part 1", FILLER)
    bread = add(client, key, "Bread", FILLER)

    found = learning_path(client, key)

    [path] = found["paths"]
    assert (path["by"], path["name"]) == ("numbers", "Networks")
    assert [(s["job_id"], s["number"]) for s in path["videos"]] == [(first, "1"), (second, "2"), (third, "3")]
    assert [s["reasons"] for s in path["videos"]] == [
        [],
        [{"job_id": first, "said_in": second, "start": 0.0, "text": "In the last video we looked at packets."}],
        [{"job_id": first, "said_in": third, "start": 5.0, "text": "As we saw in part 1, every packet has an address."}],
    ]
    assert (found["unplaced"], found["waiting"]) == ([bread], 0)


def test_the_last_video_is_not_one_that_is_missing(server, add, client):
    key = server.key("alpha")
    add(client, key, "Networks Part 1", FILLER)
    add(client, key, "Networks Part 3", "In the last video we looked at routers.", "In a previous video we saw more.", FILLER)
    [path] = learning_path(client, key)["paths"]
    assert [s["reasons"] for s in path["videos"]] == [[], []]


def test_what_the_speaker_says_orders_videos_without_numbers(server, add, client):
    key = server.key("alpha")
    after = add(client, key, "Encryption keeps secrets", NETWORK, "In the last video we saw how packet routers work in a network.", NETWORK)
    add(client, key, "Tomato garden", GARDEN, GARDEN)
    add(client, key, "Baking bread", FILLER, "Knead the dough and leave it in a warm place.")
    before = add(client, key, "How packet routers work", NETWORK, NETWORK)

    found = learning_path(client, key)

    [path] = found["paths"]
    assert path["by"] == "speech"
    assert [(s["job_id"], s["number"]) for s in path["videos"]] == [(before, None), (after, None)]
    [reason] = path["videos"][1]["reasons"]
    assert (reason["job_id"], reason["said_in"], reason["start"]) == (before, after, 5.0)
    assert "In the last video we saw how packet routers work" in reason["text"]
    assert len(found["unplaced"]) == 2


def test_a_reference_to_a_video_that_is_not_here_orders_nothing(server, add, client):
    key = server.key("alpha")
    add(client, key, "Encryption", NETWORK, "In the last video we saw how whales sing in the ocean.")
    add(client, key, "Tomato garden", GARDEN, GARDEN)
    add(client, key, "Baking bread", FILLER, "Knead the dough and leave it in a warm place.")
    found = learning_path(client, key)
    assert (found["paths"], len(found["unplaced"])) == ([], 3)


def test_follows_added_and_deleted_videos(server, add, client):
    key = server.key("alpha")
    assert learning_path(client, key) == {"paths": [], "unplaced": [], "waiting": 0, "videos": []}
    add(client, key, "Networks Part 1", FILLER)
    second = add(client, key, "Networks Part 2", FILLER)
    assert order(learning_path(client, key)) == [["Networks Part 1", "Networks Part 2"]]
    assert client.delete(f"/v1/jobs/{second}", headers=key).status_code < 300
    found = learning_path(client, key)
    assert (found["paths"], len(found["unplaced"])) == ([], 1)


def test_other_organizations_stay_private(server, add, client):
    alpha, beta = server.key("alpha"), server.key("beta")
    add(client, alpha, "Networks Part 1", FILLER)
    add(client, beta, "Networks Part 2", FILLER)
    found = learning_path(client, beta)
    assert ([v["metadata"]["title"] for v in found["videos"]], found["paths"]) == (["Networks Part 2"], [])


def test_command_line_shows_the_order_and_why(server, add, client, tmp_path):
    key = server.key("alpha")
    add(client, key, "Networks Part 2", "In the last video we looked at packets.", FILLER)
    add(client, key, "Networks Part 1", FILLER)
    add(client, key, "Bread", FILLER)
    options = ["--org", "alpha", "--output", str(tmp_path), "--db-path", str(server.db.db_path)]
    result = CliRunner().invoke(app, ["learning-path", *options])
    assert result.exit_code == 0, result.output
    assert result.output.index("1. Networks Part 1") < result.output.index("2. Networks Part 2")
    assert 'after Networks Part 1: "In the last video we looked at packets." (0:00)' in result.output
    assert "No order found for:\n  Bread" in result.output
