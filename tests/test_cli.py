"""
Tests for Textora Engine CLI commands using CliRunner.
"""

from pathlib import Path
import socket
from typer.testing import CliRunner

from textora_engine.cli import _is_free, app

runner = CliRunner()


def test_cli_help():
    result = runner.invoke(app, ["--help"])
    assert result.exit_code == 0
    assert "Textora Engine" in result.stdout
    assert "extract" in result.stdout
    assert "preview" in result.stdout
    assert "validate" in result.stdout
    assert "stats" in result.stdout


def test_cli_preview_youtube():
    result = runner.invoke(app, ["preview", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"])
    assert result.exit_code == 0
    assert "dQw4w9WgXcQ" in result.stdout
    assert "YOUTUBE" in result.stdout


def test_cli_extract_dry_run(tmp_path: Path):
    dummy_video = tmp_path / "lecture.mp4"
    dummy_video.write_bytes(b"dummy")

    result = runner.invoke(app, [
        "extract",
        str(dummy_video),
        "--output", str(tmp_path / "out"),
        "--dry-run",
    ])
    assert result.exit_code == 0
    assert "DRY-RUN SIMULATED" in result.stdout


def test_cli_validate_and_stats(tmp_path: Path):
    out_dir = tmp_path / "dataset"
    out_dir.mkdir(parents=True)
    manifest = out_dir / "manifest.json"
    manifest.write_text("[]", encoding="utf-8")

    val_res = runner.invoke(app, ["validate", str(out_dir)])
    assert val_res.exit_code == 0
    assert "Dataset Integrity Audit" in val_res.stdout
    assert "HEALTHY" in val_res.stdout

    stats_res = runner.invoke(app, ["stats", str(out_dir)])
    assert stats_res.exit_code == 0


def test_cli_doctor(tmp_path: Path):
    doc_res = runner.invoke(app, ["doctor", "--target-dir", str(tmp_path)])
    assert doc_res.exit_code == 0
    assert "System Diagnostics" in doc_res.stdout
    assert "Python Runtime" in doc_res.stdout


def _app_command(monkeypatch, *options, taken=(), textora=()):
    """Run "textora app" without a server. Returns its output, how the server was started and the pages opened."""
    started, opened = [], []
    monkeypatch.setattr("textora_engine.cli._is_free", lambda host, port: port not in taken)
    monkeypatch.setattr("textora_engine.cli._is_textora", lambda address: int(address.rsplit(":")[-1]) in textora)
    monkeypatch.setattr("textora_engine.cli._run_server", lambda host, port, output, *rest, **more: started.append((host, port, output, more["auth"])))
    monkeypatch.setattr("textora_engine.cli.webbrowser.open", opened.append)
    return runner.invoke(app, ["app", *options]), started, opened


def test_app_uses_a_folder_in_the_home_folder_and_only_this_computer(monkeypatch):
    result, started, _ = _app_command(monkeypatch)
    assert result.exit_code == 0
    assert started == [("127.0.0.1", 8000, Path.home() / "Textora", False)]


def test_app_takes_the_next_port_when_another_program_uses_it(monkeypatch):
    _, started, _ = _app_command(monkeypatch, taken=[8000, 8001])
    assert started[0][1] == 8002


def test_app_opens_the_one_that_is_already_running(monkeypatch):
    result, started, opened = _app_command(monkeypatch, taken=[8000], textora=[8000])
    assert (started, opened) == ([], ["http://127.0.0.1:8000/app/"])
    assert "already running" in result.output


def test_app_with_another_folder_starts_next_to_it(monkeypatch, tmp_path):
    _, started, opened = _app_command(monkeypatch, "--output", str(tmp_path), taken=[8000], textora=[8000])
    assert (started[0][1:3], opened) == ((8001, tmp_path), [])


def test_app_without_a_free_port(monkeypatch):
    result, started, _ = _app_command(monkeypatch, taken=range(8000, 8020))
    assert (result.exit_code, started) == (1, [])


def test_a_port_in_use_is_noticed():
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        port = other.getsockname()[1]
        assert not _is_free("127.0.0.1", port)
    assert _is_free("127.0.0.1", port)


def test_app_for_a_phone_needs_a_key_and_answers_the_home_network(monkeypatch):
    _, started, _ = _app_command(monkeypatch, "--phone")
    assert started == [("0.0.0.0", 8000, Path.home() / "Textora", True)]


def test_app_for_a_phone_does_not_pretend_when_it_already_runs_without(monkeypatch):
    result, started, _ = _app_command(monkeypatch, "--phone", taken=[8000], textora=[8000])
    assert (result.exit_code, started) == (1, [])
    assert "Stop it first" in result.output
