"""Opening a personal library on a phone."""

import re

import pytest

from textora_engine import cli
from textora_engine.db import APIKeyRepository, MigrationRunner, ProjectRepository, SQLiteDatabase
from textora_engine.domain.entities import Organization, Project
from textora_engine.phone import home_addresses, key_link, personal_keys, qr_code
from textora_engine.security.auth import APIKeyManager


@pytest.fixture
def keys(tmp_path):
    db = SQLiteDatabase(tmp_path / "textora.db")
    MigrationRunner(db).run_pending_migrations()
    projects = ProjectRepository(db)
    projects.create_organization(Organization(id="default_org", name="Default"))
    projects.create_project(Project(id="default_project", org_id="default_org", name="Default"))
    return APIKeyRepository(db)


def works(keys, raw_key):
    return APIKeyManager.verify_key(raw_key, keys) is not None


def test_a_connected_phone_stays_connected_and_the_computer_does_not(keys):
    with personal_keys(keys) as first:
        assert works(keys, first.computer) and works(keys, first.phone)
    assert not works(keys, first.computer)
    with personal_keys(keys) as second:
        assert works(keys, first.phone)
        assert second.phone != first.phone


def test_a_code_that_no_phone_used_stops_working(keys):
    with personal_keys(keys) as unused:
        pass
    assert not works(keys, unused.phone)


def test_keys_left_by_a_crash_are_cleaned_up_and_other_keys_are_not(keys):
    mine, raw = APIKeyManager.generate_key("default_org", "default_project", name="My script")
    keys.create_key(mine)
    crashed = personal_keys(keys)
    left = crashed.__enter__()
    with personal_keys(keys):
        assert not works(keys, left.computer) and not works(keys, left.phone)
        assert works(keys, raw)


@pytest.mark.parametrize(
    "found, expected",
    [
        (["172.20.0.1", "192.168.1.7", "192.168.1.7", "127.0.0.1"], ["192.168.1.7", "172.20.0.1"]),
        (["10.1.2.3"], ["10.1.2.3"]),
        # A public address, a mobile network and a computer without a network
        (["8.8.8.8", "100.96.0.4", "169.254.3.4", "172.32.0.1"], []),
        ([], []),
    ],
)
def test_only_addresses_in_a_home_network_are_offered(found, expected):
    assert home_addresses(found) == expected


def test_the_code_fits_in_a_terminal():
    lines = qr_code(key_link("http://192.168.100.200:8000", "tx_live_" + "a1" * 20)).splitlines()
    assert max(map(len, lines)) <= 60 and len(lines) <= 30


@pytest.mark.parametrize("addresses", [["192.168.1.7", "172.20.0.1"], []])
def test_the_start_message_shows_how_to_connect(monkeypatch, capsys, addresses):
    monkeypatch.setattr(cli, "home_addresses", lambda: addresses)
    page = cli._connect_phone(cli.PersonalKeys("tx_live_computer", "tx_live_phone"), "http://127.0.0.1:8000", 8000)
    assert page == "http://127.0.0.1:8000/app/#/key/tx_live_computer"
    output = re.sub(r"\s+", " ", capsys.readouterr().out)
    assert ("http://192.168.1.7:8000/app/#/key/tx_live_phone" in output) == bool(addresses)
    assert ("isn't in a home network" in output) == (not addresses)
