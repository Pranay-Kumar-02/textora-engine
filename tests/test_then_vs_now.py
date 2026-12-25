"""
Tests for what was said about a topic over time, and for the dates of videos. The model that compares is replaced.
"""

from datetime import date, timedelta
import json
from pathlib import Path

import pytest
from typer.testing import CliRunner

from test_search import FILLER, TopicModel, add, indexer_with  # noqa: F401
from test_web_app_api import server, speech, submit, upload  # noqa: F401
from textora_engine.ask import AskService
from textora_engine.ask.changes import _folded, _word_patterns, comes_before
from textora_engine.cli import app
from textora_engine.discovery import dates
from textora_engine.discovery.dates import date_in_title, recorded_date, valid_date, video_date
from textora_engine.domain.entities import Role
from textora_engine.sdk.client import TextoraClient
from textora_engine.search import SearchService

OLD = "I think every network should be run by the people of the town."
NEW = "I would never let the people of the town run a network again."


class Topics(TopicModel):
    """Texts about none of the topics have nothing in common with the others."""

    def _vector(self, text):
        vector = super()._vector(text)
        vector[-1] = 0.0
        return vector

    embed_query = _vector


class Judge:
    """Stand-in for the model. It sees a contradiction where one sentence has "never" and the other does not."""

    def __init__(self, one_way=False):
        self.one_way = one_way
        self.requests = []

    def weigh(self, instructions, requests, answers):
        assert answers[0] == "contradiction"
        self.requests += requests
        scores = []
        for request in requests:
            before, after = [line for line in request.splitlines() if '"' in line][:2]
            against = "never" in after and "never" not in before
            against |= not self.one_way and "never" in before and "never" not in after
            scores.append([9.0 if against else -9.0, 0.0, 0.0])
        return scores


@pytest.fixture
def talk(add):
    """Add a video that is long enough to be accepted."""
    return lambda client, key, title, *lines: add(client, key, title, *lines, FILLER, FILLER)


@pytest.fixture
def comparing(server):
    def start(judge=None, **options):
        indexer = indexer_with(server, Topics)
        options = {"find_model": lambda: "model", "supported": lambda: True, "load_model": lambda path: judge, **options}
        return server.client(search_indexer=indexer, ask_service=AskService(SearchService(server.db, indexer), **options))

    return start


def compare(client, key, topic="network", **fields):
    response = client.post("/v1/then-vs-now", json={"topic": topic, **fields}, headers=key)
    assert response.status_code == 200, response.text
    return response.json()


def test_a_change_is_found_between_an_earlier_and_a_later_video(server, talk, comparing):
    client, key = comparing(Judge()), server.key("alpha")
    talk(client, key, "Talk 2024", FILLER, NEW)
    talk(client, key, "Talk 2019", OLD, FILLER)
    talk(client, key, "Cooking 2020", "Knead the dough for about ten minutes until it is soft.")

    found = compare(client, key)

    assert [(m["date"], m["text"]) for m in found["moments"]] == [("2019", OLD), ("2024", NEW)]
    assert (found["changes"], found["reason"]) == ([{"before": 0, "after": 1}], None)
    assert found["moments"][1]["start"] == 5.0
    assert {v["metadata"]["title"]: v["made"]["from"] for v in found["videos"]} == {"Talk 2019": "title", "Talk 2024": "title"}


def test_both_orders_have_to_agree(server, talk, comparing):
    judge = Judge(one_way=True)
    client, key = comparing(judge), server.key("alpha")
    talk(client, key, "Talk 2019", OLD)
    talk(client, key, "Talk 2024", NEW)

    found = compare(client, key)

    assert (found["changes"], found["compared"], len(judge.requests)) == ([], 1, 2)


def test_videos_of_the_same_or_an_unclear_time_are_not_compared(server, talk, comparing):
    judge = Judge()
    client, key = comparing(judge), server.key("alpha")
    talk(client, key, "Talk 2019", OLD)
    talk(client, key, "Talk May 2019", NEW)
    talk(client, key, "Talk", NEW)

    found = compare(client, key)

    assert (found["reason"], found["changes"], judge.requests) == ("dates", [], [])
    # Those without a date come last
    assert [m["date"] for m in found["moments"]] == ["2019", "2019-05", None]


def test_nothing_about_the_topic(server, talk, comparing):
    client, key = comparing(Judge()), server.key("alpha")
    talk(client, key, "Talk 2019", OLD)

    found = compare(client, key, topic="the cup final")

    assert (found["moments"], found["reason"]) == ([], "not_found")


def test_moments_are_shown_without_the_model_that_compares(server, talk, comparing):
    client, key = comparing(find_model=lambda: None), server.key("alpha")
    talk(client, key, "Talk 2019", OLD)
    talk(client, key, "Talk 2024", NEW)

    found = compare(client, key)

    assert (len(found["moments"]), found["reason"]) == (2, "model")


def test_other_organizations_are_not_shown(server, talk, comparing):
    client, alpha, beta = comparing(Judge()), server.key("alpha"), server.key("beta")
    talk(client, alpha, "Talk 2019", OLD)

    assert compare(client, beta)["moments"] == []


def test_steps_arrive_as_lines_and_the_model_is_free_again(server, talk, comparing):
    client, key = comparing(Judge()), server.key("alpha")
    talk(client, key, "Talk 2019", OLD)
    talk(client, key, "Talk 2024", NEW)

    for _ in range(2):
        response = client.post("/v1/then-vs-now", json={"topic": "network", "stream": True}, headers=key)
        events = [json.loads(line) for line in response.text.splitlines()]
        assert [e["type"] for e in events] == ["moments", "comparing", "change", "done"]


def test_your_date_wins_and_can_be_taken_back(server, talk, comparing):
    client, key = comparing(Judge()), server.key("alpha")
    job = talk(client, key, "Talk 2019", OLD)

    changed = client.patch(f"/v1/jobs/{job}", json={"date": "2021-03-04"}, headers=key)
    assert changed.json()["made"] == {"date": "2021-03-04", "from": "you"}
    # The rest of the entry stays as it was
    assert changed.json()["metadata"]["title"] == "Talk 2019"
    assert client.patch(f"/v1/jobs/{job}", json={"date": None}, headers=key).json()["made"] == {"date": "2019", "from": "title"}


@pytest.mark.parametrize("day", ["", "soon", "2021-02-30", "2021-3-4", "9999-01-01", "0001-01-01", (date.today() + timedelta(days=9)).isoformat()])
def test_impossible_dates_are_refused(server, talk, comparing, day):
    client, key = comparing(Judge()), server.key("alpha")
    job = talk(client, key, "Talk", OLD)

    assert client.patch(f"/v1/jobs/{job}", json={"date": day}, headers=key).status_code == 422


def test_python_client(server, talk, comparing, monkeypatch):
    client, key = comparing(Judge()), server.key("alpha")
    talk(client, key, "Talk 2019", OLD)
    job = talk(client, key, "Talk", NEW)
    monkeypatch.setattr(TextoraClient, "_request", lambda self, method, path, payload=None, timeout=None: client.request(
        method, path, json=payload, headers=key).json())
    textora = TextoraClient()

    assert textora.then_vs_now("network")["reason"] == "dates"
    assert textora.jobs.set_date(job, "2024-05")["made"] == {"date": "2024-05", "from": "you"}
    assert textora.then_vs_now("network")["changes"] == [{"before": 0, "after": 1}]


def test_command(server, talk, comparing, monkeypatch):
    client, key = comparing(Judge()), server.key("alpha")
    talk(client, key, "Talk 2019", OLD)
    talk(client, key, "Talk 2024", NEW)
    org = server.db.fetchone("SELECT org_id FROM jobs")["org_id"]
    monkeypatch.setattr("textora_engine.cli._open_platform_db", lambda *paths: server.db)
    monkeypatch.setattr("textora_engine.search.SearchIndexer", lambda db, library_dir: indexer_with(server, Topics))
    options = {"find_model": lambda: "model", "supported": lambda: True, "load_model": lambda path: Judge()}
    monkeypatch.setattr("textora_engine.ask.AskService", lambda search: AskService(search, **options))

    result = CliRunner().invoke(app, ["then-vs-now", "network", "--org", org])

    assert result.exit_code == 0, result.output
    assert "Possible change:" in result.output and f"2024  Talk 2024, 0:00\n    {NEW}" in result.output
    assert "Compared 1 pair" in result.output


def test_who_may_set_a_date(server, talk, comparing):
    client, key = comparing(Judge()), server.key("alpha")
    job = talk(client, key, "Talk", OLD)

    for other in (server.key("alpha", Role.VIEWER), server.key("beta")):
        assert client.patch(f"/v1/jobs/{job}", json={"date": "2020"}, headers=other).status_code in (403, 404)


def test_the_file_says_when_it_was_recorded(server, talk, comparing, monkeypatch):
    monkeypatch.setattr("textora_engine.jobs.worker.recorded_date", lambda path: "2018-07-06")
    client, key = comparing(Judge()), server.key("alpha")
    job = talk(client, key, "Talk", OLD)

    assert client.get(f"/v1/jobs/{job}", headers=key).json()["made"] == {"date": "2018-07-06", "from": "file"}


def test_the_words_of_a_topic_are_found_with_another_ending_or_accent():
    def finds(topic, text):
        return [pattern.search(_folded(text)) is not None for pattern in _word_patterns(topic)]

    assert finds("stretching ads", "Stretch before you go. Adding up.") == [True, False]
    assert finds("café", "The CAFÉ is open") == [True] and finds("cafe", "Two cafés") == [True]
    assert finds("机器学习", "今天我们谈机器学习。") == [True]
    assert finds("(a+", "Not a pattern: a") == [True]


@pytest.mark.parametrize("title, expected", [
    ("Keynote 2019", "2019"), ("talk 2023-05-14", "2023-05-14"), ("20230514 talk", "2023-05-14"),
    ("14 May 2023 talk", "2023-05-14"), ("May 14, 2023", "2023-05-14"), ("Sept 3rd, 2020", "2020-09-03"),
    ("Update March 2021", "2021-03"), ("From 2010 to 2020", None), ("Blade Runner 2049", None), ("Costs $2000", None),
    ("IMG 20240230", None), ("1920x1080 test", None), ("Top 10 tips", None), ("", None),
])
def test_dates_in_titles(title, expected):
    assert date_in_title(title) == expected


def test_which_date_is_trusted_most():
    known = {"title": "Keynote 2019", "published": "2021-02-03", "recorded": "2022-01-01"}
    assert video_date(known) == {"date": "2021-02-03", "from": "youtube"}
    assert video_date({**known, "title": "Keynote_2019-05-06"}) == {"date": "2019-05-06", "from": "title"}
    assert video_date({"title": "Keynote 2019", "recorded": "2022-01-01"}) == {"date": "2019", "from": "title"}
    assert video_date({"recorded": "2022-01-01"}) == {"date": "2022-01-01", "from": "file"}
    assert video_date({}) == {"date": None, "from": None}


def test_only_a_certain_order_counts():
    assert comes_before("2019", "2020-01-01") and comes_before("2019-04", "2019-05-01")
    assert not any(comes_before(*pair) for pair in [("2019", "2019-05"), ("2019", "2019"), ("2020", "2019"), (None, "2019"), ("2019", None)])
    assert valid_date(" 2019-05 ") == "2019-05"


@pytest.mark.parametrize("page, expected", [
    ('<meta itemprop="datePublished" content="2012-10-01T08:00:00-07:00">', "2012-10-01"),
    ('{"publishDate":"2012-10-01","other":1}', "2012-10-01"),
    ("<html>Before you continue</html>", None),
])
def test_date_on_a_youtube_page(monkeypatch, page, expected):
    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *error):
            return None

        def read(self, size):
            return page.encode()

    monkeypatch.setattr(dates.urllib.request, "urlopen", lambda request, timeout: Response())
    assert dates.fetch_youtube_date("abcdefghijk") == expected


def test_date_in_a_video_file(tmp_path: Path):
    from textora_engine.media.ffmpeg_util import run_ffmpeg_command

    def video(name, *notes):
        path = tmp_path / name
        source = ["-f", "lavfi", "-i", "color=black:s=64x64:d=0.2"]
        run_ffmpeg_command(["-v", "error", *source, *(part for note in notes for part in ("-metadata", note)), str(path)])
        return path

    assert recorded_date(video("a.mp4", "creation_time=2021-04-05T10:00:00Z", "title=తెలుగు పాఠం")) == "2021-04-05"
    assert recorded_date(video("b.mp4")) is None
    assert recorded_date(tmp_path / "missing.mp4") is None
