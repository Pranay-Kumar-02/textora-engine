"""
Command line interface for Textora Engine.
Supports intuitive, single-command usage as well as specialized subcommands:
extract, preview, stats, validate, health, report, retry, doctor.
"""

from contextlib import ExitStack
import json
from pathlib import Path
import socket
import sys
import threading
import time
from typing import Any, Dict, List, Optional
import urllib.request
import webbrowser

import typer
from rich.table import Table

from textora_engine.config import TextoraConfig
from textora_engine.db import APIKeyRepository, MigrationRunner, ProjectRepository, SQLiteDatabase
from textora_engine.discovery.detector import discover_from_query, discover_inputs
from textora_engine.domain.entities import Organization, Project, Role
from textora_engine.models import TranscriptSourcePreference
from textora_engine.phone import PersonalKeys, home_addresses, key_link, personal_keys, qr_code
from textora_engine.pipeline import TextoraPipeline
from textora_engine.reporting.console import console
from textora_engine.reporting.dashboard import generate_html_report
from textora_engine.security.auth import APIKeyManager
from textora_engine.validation.dataset_scanner import (
    print_health_scorecard,
    print_validation_report,
    validate_dataset,
)

app = typer.Typer(
    name="textora_engine",
    help="Textora Engine: Universal Video-to-Text & Multimodal Dataset Platform.",
    no_args_is_help=True,
)


def _build_config(
    output: Path = Path("./output"),
    language: str = "auto",
    transcript_source: str = "auto",
    stt_backend: str = "faster-whisper",
    stt_model: str = "base",
    group_by: str = "none",
    min_words: int = 20,
    min_characters: int = 100,
    workers: int = 1,
    dry_run: bool = False,
    force: bool = False,
    resume: bool = True,
    retry_failed: bool = False,
    export_srt: bool = False,
    export_vtt: bool = False,
    export_json: bool = False,
    export_jsonl: Optional[Path] = None,
    export_csv: bool = True,
    multimodal: bool = False,
    multimodal_provider: str = "null",
    frame_interval_seconds: float = 10.0,
    export_multimodal_md: bool = False,
    export_multimodal_json: bool = False,
    verbose: bool = False,
    quiet: bool = False,
    config_file: Optional[Path] = None,
    profile: Optional[str] = None,
) -> TextoraConfig:
    """Construct configuration with profile presets and optional TOML file loading."""
    if config_file and config_file.exists():
        cfg = TextoraConfig.load_from_toml(config_file)
    elif profile:
        cfg = TextoraConfig.from_profile(profile)
    else:
        cfg = TextoraConfig()

    cfg.output_dir = output
    if language != "auto" or cfg.language == "auto":
        cfg.language = language
    if transcript_source != "auto" or cfg.transcript_source == TranscriptSourcePreference.AUTO:
        cfg.transcript_source = TranscriptSourcePreference(transcript_source)
    if stt_backend:
        cfg.stt_backend = stt_backend
    if stt_model:
        cfg.stt_model = stt_model
    if group_by != "none":
        cfg.group_by = group_by
    if min_words != 20:
        cfg.min_words = min_words
    if min_characters != 100:
        cfg.min_characters = min_characters
    if workers != 1:
        cfg.workers = workers

    cfg.dry_run = dry_run
    cfg.force = force
    cfg.resume = resume
    cfg.retry_failed = retry_failed
    cfg.export_srt = export_srt
    cfg.export_vtt = export_vtt
    cfg.export_json = export_json
    cfg.export_jsonl = export_jsonl
    cfg.export_csv = export_csv
    cfg.verbose = verbose
    cfg.quiet = quiet

    # Multimodal settings
    if multimodal:
        cfg.multimodal = True
        cfg.multimodal_provider = multimodal_provider if multimodal_provider != "null" else "local"
    cfg.frame_interval_seconds = frame_interval_seconds
    cfg.export_multimodal_md = export_multimodal_md
    cfg.export_multimodal_json = export_multimodal_json

    return cfg


@app.command(name="extract", help="Extract transcripts from YouTube URLs, local videos, or search queries.")
def extract(
    inputs: List[str] = typer.Argument(None, help="Video URLs, local file paths, or directories to process."),
    file: Optional[Path] = typer.Option(None, "--file", "-f", help="Input file containing URLs or paths, one per line."),
    playlist: Optional[str] = typer.Option(None, "--playlist", "-p", help="YouTube playlist URL to process."),
    query: Optional[str] = typer.Option(None, "--query", "-s", help="Search query to discover relevant YouTube videos."),
    config_file: Optional[Path] = typer.Option(None, "--config", "-c", help="Path to TOML configuration file."),
    profile: Optional[str] = typer.Option(None, "--profile", help="Configuration profile: 'fast', 'balanced', 'high-quality'."),
    output: Path = typer.Option(Path("./output"), "--output", "-o", help="Target dataset output directory."),
    language: str = typer.Option("auto", "--language", "-l", help="Language filter ('auto' for any, or 'en', 'es', etc.)."),
    transcript_source: str = typer.Option("auto", "--transcript-source", help="Transcript source: 'auto', 'captions', or 'stt'."),
    stt_backend: str = typer.Option("faster-whisper", "--stt-backend", help="Speech-to-text engine ('faster-whisper')."),
    stt_model: str = typer.Option("base", "--stt-model", help="STT model size: 'tiny', 'base', 'small', 'medium'."),
    group_by: str = typer.Option("none", "--group-by", help="Folder grouping: 'none', 'source', 'language'."),
    min_words: int = typer.Option(20, "--min-words", help="Minimum required words."),
    min_characters: int = typer.Option(100, "--min-characters", help="Minimum required characters."),
    workers: int = typer.Option(1, "--workers", "-w", help="Worker count for processing."),
    dry_run: bool = typer.Option(False, "--dry-run", help="Simulate pipeline without writing files."),
    force: bool = typer.Option(False, "--force", help="Force reprocessing even if already in state."),
    resume: bool = typer.Option(True, "--resume/--no-resume", help="Skip already processed videos."),
    retry_failed: bool = typer.Option(False, "--retry-failed", help="Retry previously failed items."),
    export_srt: bool = typer.Option(False, "--export-srt", help="Also export .srt subtitle files."),
    export_vtt: bool = typer.Option(False, "--export-vtt", help="Also export .vtt subtitle files."),
    export_json: bool = typer.Option(False, "--export-json", help="Also export .json metadata+segments."),
    export_jsonl: Optional[Path] = typer.Option(None, "--export-jsonl", help="Stream records to a .jsonl dataset file."),
    export_csv: bool = typer.Option(True, "--export-csv/--no-csv", help="Generate manifest.csv."),
    multimodal: bool = typer.Option(False, "--multimodal", help="Enable multimodal video frame extraction."),
    multimodal_provider: str = typer.Option("local", "--multimodal-provider", help="Video understanding provider ('local', 'null')."),
    frame_interval: float = typer.Option(10.0, "--frame-interval", help="Frame extraction interval in seconds."),
    export_multimodal_md: bool = typer.Option(False, "--export-multimodal-md", help="Export synchronized Markdown (.multimodal.md)."),
    export_multimodal_json: bool = typer.Option(False, "--export-multimodal-json", help="Export structured JSON (.multimodal.json)."),
    verbose: bool = typer.Option(False, "--verbose", "-v", help="Verbose debug logging."),
    quiet: bool = typer.Option(False, "--quiet", "-q", help="Suppress non-error console output."),
):
    # Collect all inputs
    raw_inputs: List[str] = list(inputs or [])
    if file:
        raw_inputs.append(str(file))
    if playlist:
        raw_inputs.append(playlist)

    discovered = []
    if raw_inputs:
        console.print("[bold cyan]Textora Engine[/bold cyan] discovering inputs...")
        discovered.extend(discover_inputs(raw_inputs))

    if query:
        console.print(f"[bold cyan]Textora Engine[/bold cyan] searching for query: [italic]{query}[/italic]")
        query_items = discover_from_query(query, limit=10)
        discovered.extend(query_items)

    if not discovered:
        console.print("[bold yellow]No video sources discovered.[/bold yellow] Pass a URL, local path, query, or use --file / --playlist.")
        raise typer.Exit(code=1 if not (raw_inputs or query) else 0)

    config = _build_config(
        output=output,
        language=language,
        transcript_source=transcript_source,
        stt_backend=stt_backend,
        stt_model=stt_model,
        group_by=group_by,
        min_words=min_words,
        min_characters=min_characters,
        workers=workers,
        dry_run=dry_run,
        force=force,
        resume=resume,
        retry_failed=retry_failed,
        export_srt=export_srt,
        export_vtt=export_vtt,
        export_json=export_json,
        export_jsonl=export_jsonl,
        export_csv=export_csv,
        multimodal=multimodal,
        multimodal_provider=multimodal_provider,
        frame_interval_seconds=frame_interval,
        export_multimodal_md=export_multimodal_md,
        export_multimodal_json=export_multimodal_json,
        verbose=verbose,
        quiet=quiet,
        config_file=config_file,
        profile=profile,
    )

    console.print(f"Discovered [bold green]{len(discovered)}[/bold green] video source items.")
    pipeline = TextoraPipeline(config=config)
    pipeline.run(discovered)


@app.command(name="preview", help="Preview discovered sources without fetching or transcribing.")
def preview(
    inputs: List[str] = typer.Argument(None, help="Video URLs, local file paths, or directories."),
    file: Optional[Path] = typer.Option(None, "--file", "-f", help="Input file with links or paths."),
    playlist: Optional[str] = typer.Option(None, "--playlist", "-p", help="YouTube playlist URL."),
    query: Optional[str] = typer.Option(None, "--query", "-s", help="Search query to preview."),
):
    raw_inputs: List[str] = list(inputs or [])
    if file:
        raw_inputs.append(str(file))
    if playlist:
        raw_inputs.append(playlist)

    discovered = []
    if raw_inputs:
        discovered.extend(discover_inputs(raw_inputs))
    if query:
        discovered.extend(discover_from_query(query, limit=10))

    if not discovered:
        console.print("[bold yellow]No inputs provided or discovered.[/bold yellow]")
        raise typer.Exit(code=1)

    table = Table(title=f"Discovered Sources ({len(discovered)} items)", border_style="cyan")
    table.add_column("#", justify="right", style="dim")
    table.add_column("Type", style="cyan")
    table.add_column("ID / Name", style="bold white")
    table.add_column("URI / Path", style="dim")

    for i, item in enumerate(discovered, start=1):
        table.add_row(str(i), item.source_type.value, item.display_name, item.uri[:60])

    console.print(table)


@app.command(name="validate", help="Scan and audit an existing dataset directory on disk against manifest.json.")
def validate_cmd(
    output_dir: Path = typer.Argument(Path("./output"), help="Path to output dataset directory."),
):
    if not output_dir.exists():
        console.print(f"[bold red]Directory does not exist:[/bold red] {output_dir}")
        raise typer.Exit(code=1)

    report = validate_dataset(output_dir)
    print_validation_report(report, output_dir)


@app.command(name="health", help="Run comprehensive dataset health check and print scorecard.")
def health_cmd(
    output_dir: Path = typer.Argument(Path("./output"), help="Path to output dataset directory."),
):
    if not output_dir.exists():
        console.print(f"[bold red]Directory does not exist:[/bold red] {output_dir}")
        raise typer.Exit(code=1)

    report = validate_dataset(output_dir)
    print_health_scorecard(report, output_dir)


@app.command(name="report", help="Generate standalone interactive HTML dataset audit dashboard.")
def report_cmd(
    output_dir: Path = typer.Argument(Path("./output"), help="Path to output dataset directory."),
    output_file: Optional[Path] = typer.Option(None, "--target", "-t", help="Target HTML file path (default: <output_dir>/report.html)."),
):
    if not output_dir.exists():
        console.print(f"[bold red]Directory does not exist:[/bold red] {output_dir}")
        raise typer.Exit(code=1)

    target_path = generate_html_report(output_dir, target_file=output_file)
    console.print(f"[bold green]HTML dashboard generated successfully:[/bold green] {target_path.resolve()}")


@app.command(name="stats", help="Display aggregate statistics for an existing dataset.")
def stats_cmd(
    output_dir: Path = typer.Argument(Path("./output"), help="Path to output dataset directory."),
):
    manifest_file = output_dir / "manifest.json"
    stats_file = output_dir / "stats.json"

    if stats_file.exists():
        import json
        with open(stats_file, "r", encoding="utf-8") as f:
            data = json.load(f)
        table = Table(title=f"Dataset Statistics: {output_dir}", border_style="green")
        table.add_column("Metric", style="bold white")
        table.add_column("Value", justify="right", style="bold green")
        for k, v in data.items():
            if isinstance(v, dict):
                continue
            table.add_row(str(k).replace("_", " ").title(), str(v))
        console.print(table)
    elif manifest_file.exists():
        report = validate_dataset(output_dir)
        print_validation_report(report, output_dir)
    else:
        console.print(f"[bold yellow]No manifest.json or stats.json found in {output_dir}[/bold yellow]")


@app.command(name="retry", help="Retry all previously failed items recorded in .state/failed.json.")
def retry_cmd(
    output: Path = typer.Option(Path("./output"), "--output", "-o", help="Target dataset output directory."),
    language: str = typer.Option("auto", "--language", "-l", help="Language filter."),
):
    state_file = output / ".state" / "failed.json"
    if not state_file.exists():
        console.print("[green]No failed items found in state.[/green]")
        raise typer.Exit(code=0)

    import json
    with open(state_file, "r", encoding="utf-8") as f:
        failed_data = json.load(f)

    if not failed_data:
        console.print("[green]No failed items found in state.[/green]")
        raise typer.Exit(code=0)

    console.print(f"Found [yellow]{len(failed_data)}[/yellow] failed items to retry.")
    sources = discover_inputs(list(failed_data.keys()))
    config = TextoraConfig(output_dir=output, language=language, force=True)
    pipeline = TextoraPipeline(config=config)
    pipeline.run(sources)


@app.command(name="doctor", help="Run system diagnostics, checking dependencies, FFmpeg, and provider readiness.")
def doctor_cmd(
    target_dir: Path = typer.Option(Path("./output"), "--target-dir", "-t", help="Directory to verify write permissions."),
):
    import sys
    from rich.table import Table

    table = Table(title="Textora Engine System Diagnostics", border_style="cyan")
    table.add_column("Component", style="bold white", width=25)
    table.add_column("Status", width=15)
    table.add_column("Details / Recommendations")

    # 1. Python Environment
    py_ver = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
    py_ok = sys.version_info >= (3, 10)
    table.add_row(
        "Python Runtime",
        "[green]OK[/green]" if py_ok else "[red]UPGRADE NEEDED[/red]",
        f"Version {py_ver} ({sys.executable})",
    )

    # 2. Core Dependencies
    core_pkgs = [
        ("typer", "CLI interface framework"),
        ("rich", "Terminal UI & formatting"),
        ("youtube_transcript_api", "YouTube transcript extraction engine"),
        ("langdetect", "Deterministic language detection fallback"),
        ("xxhash", "High-speed 64-bit hashing for deduplication"),
    ]
    for mod_name, desc in core_pkgs:
        try:
            m = __import__(mod_name)
            ver = getattr(m, "__version__", "Installed")
            table.add_row(f"Dependency: {mod_name}", "[green]OK[/green]", f"{desc} (v{ver})")
        except ImportError:
            table.add_row(f"Dependency: {mod_name}", "[bold red]MISSING[/bold red]", f"Run: pip install {mod_name}")

    # 3. Media & FFmpeg
    try:
        from textora_engine.media.ffmpeg_util import find_ffmpeg
        ff_path = find_ffmpeg()
        table.add_row("Media: FFmpeg", "[green]FOUND[/green]", f"Available at: {ff_path}")
    except Exception:
        table.add_row(
            "Media: FFmpeg",
            "[yellow]NOT FOUND[/yellow]",
            "Required for audio extraction and visual frame sampling. Install FFmpeg on PATH or run: pip install imageio-ffmpeg",
        )

    # 4. Speech-to-Text Providers
    try:
        import faster_whisper
        fw_ver = getattr(faster_whisper, "__version__", "Installed")
        table.add_row("STT: faster-whisper", "[green]AVAILABLE[/green]", f"Local Whisper transcription ready (v{fw_ver})")
    except ImportError:
        table.add_row(
            "STT: faster-whisper",
            "[yellow]NOT INSTALLED[/yellow]",
            "Optional for local Speech-to-Text. Run: pip install faster-whisper",
        )

    # 5. Video Understanding Registry
    try:
        from textora_engine.video_understanding import VideoUnderstandingRegistry
        providers = VideoUnderstandingRegistry.list_available()
        table.add_row("Video Understanding", "[green]READY[/green]", f"Registered providers: {', '.join(providers)}")
    except Exception as e:
        table.add_row("Video Understanding", "[yellow]NOT READY[/yellow]", str(e))

    # 6. Filesystem & Write Permissions
    try:
        test_dir = target_dir / ".doctor_test"
        test_dir.mkdir(parents=True, exist_ok=True)
        test_file = test_dir / "write_test.tmp"
        test_file.write_text("ok", encoding="utf-8")
        test_file.unlink()
        test_dir.rmdir()
        table.add_row("Filesystem Access", "[green]WRITABLE[/green]", f"Read/write access confirmed for: {target_dir.resolve()}")
    except Exception as e:
        table.add_row("Filesystem Access", "[bold red]ERROR[/bold red]", f"Cannot write to {target_dir}: {e}")

    console.print(table)


@app.command(name="repair", help="Safely audit and reconstruct corrupted or missing manifest.json without data loss.")
def repair_cmd(
    output_dir: Path = typer.Argument(Path("./output"), help="Path to output dataset directory."),
    dry_run: bool = typer.Option(False, "--dry-run", help="Simulate repair without modifying manifest."),
):
    if not output_dir.exists():
        console.print(f"[bold red]Directory does not exist:[/bold red] {output_dir}")
        raise typer.Exit(code=1)

    from textora_engine.dataset import DatasetRepairer
    report = DatasetRepairer.repair(output_dir, dry_run=dry_run)
    console.print(f"[bold green]Dataset Repair Status:[/bold green] {report['status']}")
    console.print(f"  Files audited: [cyan]{report['total_files_audited']}[/cyan]")
    console.print(f"  Newly indexed: [green]{len(report['newly_indexed_files'])}[/green]")
    console.print(f"  Updated hashes: [yellow]{len(report['updated_hash_files'])}[/yellow]")
    console.print(f"  Total manifest records: [bold]{report['total_manifest_records']}[/bold]")


@app.command(name="version", help="Manage immutable dataset releases and snapshot manifests.")
def version_cmd(
    action: str = typer.Argument(..., help="Action: 'create' or 'list'."),
    version_tag: Optional[str] = typer.Option(None, "--tag", "-t", help="Version tag (e.g. v1.0)."),
    name: str = typer.Option("default", "--name", "-n", help="Dataset name."),
    output_dir: Path = typer.Option(Path("./output"), "--output", "-o", help="Dataset output directory."),
):
    from textora_engine.dataset import DatasetVersionManager
    mgr = DatasetVersionManager()
    if action == "create":
        if not version_tag:
            console.print("[bold red]--tag is required to create a dataset version[/bold red]")
            raise typer.Exit(code=1)
        try:
            ver = mgr.create_version(output_dir, version_tag=version_tag, dataset_name=name)
            console.print(f"[bold green]Created immutable dataset version:[/bold green] {ver.version_tag} ({ver.total_sources} sources, {ver.total_words} words)")
        except Exception as e:
            console.print(f"[bold red]Failed to create version:[/bold red] {e}")
            raise typer.Exit(code=1)
    elif action == "list":
        versions = mgr.list_versions(output_dir)
        if not versions:
            console.print(f"[yellow]No versions found in {output_dir}/versions/[/yellow]")
            return
        table = Table(title=f"Dataset Versions: {output_dir}", border_style="cyan")
        table.add_column("Tag", style="bold white")
        table.add_column("Sources", justify="right")
        table.add_column("Words", justify="right")
        table.add_column("Created At", style="dim")
        for v in versions:
            table.add_row(v.get("version_tag", ""), str(v.get("total_sources", "")), str(v.get("total_words", "")), str(v.get("created_at", "")))
        console.print(table)
    else:
        console.print(f"[bold red]Unknown version action:[/bold red] {action}. Use 'create' or 'list'.")
        raise typer.Exit(code=1)


@app.command(name="serve", help="Launch the Textora Engine web app and REST API server.")
def serve_cmd(
    host: str = typer.Option("127.0.0.1", "--host", "-h", help="Host interface to bind."),
    port: int = typer.Option(8000, "--port", "-p", help="Port number."),
    output_dir: Path = typer.Option(Path("./output"), "--output", "-o", help="Root output directory."),
    db_path: Optional[Path] = typer.Option(None, "--db-path", help="Path to SQLite platform database."),
    worker: bool = typer.Option(True, "--worker/--no-worker", help="Process submitted jobs in this server."),
    auth: bool = typer.Option(True, "--auth/--no-auth", help="Require an API key. --no-auth works only on a loopback host."),
    media_dir: Optional[Path] = typer.Option(
        None, "--media-dir", exists=True, file_okay=False, help="Directory of local videos that API clients may submit."
    ),
):
    if not auth and host not in ("127.0.0.1", "localhost", "::1"):
        console.print("[bold red]--no-auth is only allowed on a loopback host such as 127.0.0.1.[/bold red]")
        raise typer.Exit(code=1)
    _run_server(host, port, output_dir, db_path, worker=worker, auth=auth, media_dir=media_dir)


@app.command(name="app", help="Open Textora in the browser, for yourself on this computer.")
def open_app_cmd(
    output_dir: Optional[Path] = typer.Option(None, "--output", "-o", help="Folder for your videos and texts. Without it, the folder Textora in your home folder."),
    port: int = typer.Option(8000, "--port", "-p", help="Port number. The next free one is used when it is taken."),
    browser: bool = typer.Option(True, "--browser/--no-browser", help="Open the browser."),
    phone: bool = typer.Option(False, "--phone", help="Also open it on your phone, in the same Wi-Fi. Shows a code to scan."),
):
    host = "127.0.0.1"
    for free_port in range(port, port + 20):
        if _is_free(host, free_port) and (not phone or _is_free("0.0.0.0", free_port)):
            break
        # Two servers must not work on the same folder
        if output_dir is None and _is_textora(f"http://{host}:{free_port}"):
            console.print(f"Textora is already running at [cyan]http://{host}:{free_port}/app/[/cyan]")
            if phone:
                console.print("Stop it first, then run this again to connect your phone.")
                raise typer.Exit(code=1)
            if browser:
                webbrowser.open(f"http://{host}:{free_port}/app/")
            return
    else:
        console.print(f"[bold red]No free port from {port} to {port + 19}.[/bold red] Choose another one with --port.")
        raise typer.Exit(code=1)
    _run_server(
        "0.0.0.0" if phone else host, free_port, output_dir or Path.home() / "Textora", None,
        worker=True, auth=phone, media_dir=None, personal=True, browser=browser,
    )


def _is_free(host: str, port: int) -> bool:
    with socket.socket() as probe:
        if sys.platform != "win32":
            # A port that was just closed can be used again, like the server does it
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind((host, port))
        except OSError:
            return False
    return True


def _is_textora(address: str) -> bool:
    try:
        with urllib.request.urlopen(f"{address}/v1/health", timeout=2) as reply:
            return json.load(reply).get("service") == "textora-engine"
    except (OSError, ValueError, AttributeError):
        return False


def _open_when_ready(address: str, page: str) -> None:
    for _ in range(120):
        if _is_textora(address):
            webbrowser.open(page)
            return
        time.sleep(0.25)


def _run_server(
    host: str, port: int, output_dir: Path, db_path: Optional[Path], *, worker: bool, auth: bool, media_dir: Optional[Path],
    personal: bool = False, browser: bool = False,
) -> None:
    try:
        import fastapi  # noqa: F401
        import uvicorn
    except ImportError:
        console.print('[bold red]This needs the app add-on.[/bold red] Run: pip install "textora-engine\\[app]"')
        raise typer.Exit(code=1)
    from textora_engine.jobs.queue import SQLiteDurableJobQueue
    from textora_engine.jobs.worker import JobWorker
    from textora_engine.storage.backend import LocalStorageBackend
    from textora_engine.api.app import create_app
    from textora_engine.diarization.speakers import SpeakerFinder
    from textora_engine.search import SearchIndexer

    resolved_output = output_dir.resolve()
    db = _open_platform_db(output_dir, db_path)
    queue = SQLiteDurableJobQueue(db)
    storage = LocalStorageBackend(resolved_output)

    web_dir = Path(__file__).parent / "web" / "static"
    has_web_app = (web_dir / "index.html").is_file()
    indexer = SearchIndexer(db, library_dir=resolved_output)
    speaker_finder = SpeakerFinder(db, resolved_output)
    api_app = create_app(
        db=db,
        queue=queue,
        storage=storage,
        require_api_key=auth,
        media_dir=media_dir,
        loopback_only=not auth,
        web_dir=web_dir if has_web_app else None,
        search_indexer=indexer,
        speaker_finder=speaker_finder,
    )
    local = f"http://127.0.0.1:{port}" if personal else f"http://{host}:{port}"
    page = f"{local}/app/"
    # With keys, a personal server is the one that a phone can open
    keys = ExitStack()
    if personal and auth:
        page = _connect_phone(keys.enter_context(personal_keys(APIKeyRepository(db))), local, port)
    if personal:
        console.print(f"[bold green]Textora is starting[/bold green] at [cyan]{page}[/cyan]", soft_wrap=True)
        console.print(f"  Your videos and texts: {resolved_output}", soft_wrap=True)
        console.print("  To stop it, press Ctrl+C or close this window.")
        if not has_web_app:
            console.print("  [bold yellow]The web app is not built, see web/README.md[/bold yellow]")
    else:
        _describe_server(host, port, db, resolved_output, has_web_app, worker, auth)

    job_worker = JobWorker(queue=queue, db=db, output_dir=resolved_output) if worker else None
    worker_thread = job_worker.start() if job_worker else None
    indexer_thread = indexer.start()
    speaker_thread = speaker_finder.start() if worker else None
    if browser and has_web_app:
        threading.Thread(target=_open_when_ready, args=(local, page), daemon=True).start()
    try:
        uvicorn.run(api_app, host=host, port=port, log_level="warning" if personal else None)
    finally:
        keys.close()
        indexer.stop()
        speaker_finder.stop()
        indexer_thread.join(timeout=5)
        if speaker_thread:
            speaker_thread.join(timeout=5)
        if job_worker and worker_thread:
            # A job still running after this is picked up again once its lease expires
            job_worker.stop()
            worker_thread.join(timeout=10)


def _connect_phone(keys: PersonalKeys, local: str, port: int) -> str:
    """Show how to open Textora on a phone. Returns the page for this computer."""
    addresses = home_addresses()
    if addresses:
        link = key_link(f"http://{addresses[0]}:{port}", keys.phone)
        console.print("[bold]On your phone[/bold], in the same Wi-Fi, scan this with the Textora app or the camera:")
        try:
            typer.echo(qr_code(link))
        except UnicodeEncodeError:
            # An old terminal without these characters. The link does the same
            pass
        console.print(f"  Or open: {link}", soft_wrap=True)
        for other in addresses[1:]:
            console.print(f"  If that doesn't open, try {other} in place of {addresses[0]}.", soft_wrap=True)
        console.print("  Whoever has this code can open your videos. Use it only in a Wi-Fi you trust.")
    else:
        console.print("[bold yellow]This computer isn't in a home network, so a phone can't reach it.[/bold yellow] Connect to Wi-Fi and start again.")
    return key_link(local, keys.computer)


def _describe_server(host: str, port: int, db: Any, output: Path, has_web_app: bool, worker: bool, auth: bool) -> None:
    console.print(f"[bold green]Starting Textora Engine API[/bold green] on [cyan]http://{host}:{port}[/cyan]")
    console.print(f"  Web app:  {f'http://{host}:{port}' if has_web_app else 'not built, see web/README.md'}")
    console.print(f"  Database: {db.db_path}")
    console.print(f"  Storage:  {output}")
    console.print(f"  Worker:   {'running' if worker else 'off, submitted jobs stay queued'}")
    if not auth:
        console.print("  [bold yellow]Authentication is off. Use this for local development only.[/bold yellow]")
    elif not any(not key.revoked for key in APIKeyRepository(db).list_keys()):
        console.print("  [bold yellow]No API keys yet.[/bold yellow] Create one with: textora-engine keys create")


@app.command(name="search", help="Find where something was said in all videos processed by the server.")
def search_cmd(
    query: List[str] = typer.Argument(..., help="Words to find. Put them in quotes to find an exact phrase."),
    meaning: bool = typer.Option(False, "--meaning", help="Find moments that say something similar in other words."),
    limit: int = typer.Option(10, "--limit", min=1, max=100, help="Largest number of videos to show."),
    org_id: str = typer.Option("default_org", "--org", help="Organization whose videos to search."),
    output_dir: Path = typer.Option(Path("./output"), "--output", "-o", help="Root output directory."),
    db_path: Optional[Path] = typer.Option(None, "--db-path", help="Path to SQLite platform database."),
):
    from textora_engine.db import JobRepository
    from textora_engine.search import SearchIndexer, SearchModelState, SearchService

    db = _open_platform_db(output_dir, db_path)
    indexer = SearchIndexer(db, library_dir=output_dir)
    if meaning and indexer.model_state != SearchModelState.READY:
        typer.echo("Search by meaning needs its model. Run once: textora-engine models download search", err=True)
        raise typer.Exit(code=1)
    if meaning:
        indexer.update()
    else:
        indexer.index_words()

    service, jobs, text = SearchService(db, indexer), JobRepository(db), " ".join(query)
    if meaning:
        videos: dict = {}
        for moment in service.by_meaning(org_id, text):
            videos.setdefault(moment["job_id"], []).append(moment)
    else:
        videos = {v["job_id"]: v["moments"] for v in service.by_words(org_id, text, limit=limit)["videos"]}
    for job_id, moments in list(videos.items())[:limit]:
        job = jobs.get_job(job_id)
        typer.echo(job.metadata.get("title") or job.source_uri)
        for moment in moments:
            minutes, seconds = divmod(int(moment["start"]), 60)
            typer.echo(f"  {minutes}:{seconds:02d}  {''.join(p['text'] for p in moment['snippet'])}")
    if not videos:
        typer.echo("Nothing found")


@app.command(name="learning-path", help="Show in which order to watch the videos processed by the server, and why.")
def learning_path_cmd(
    org_id: str = typer.Option("default_org", "--org", help="Organization whose videos to order."),
    output_dir: Path = typer.Option(Path("./output"), "--output", "-o", help="Root output directory."),
    db_path: Optional[Path] = typer.Option(None, "--db-path", help="Path to SQLite platform database."),
):
    from textora_engine.db import JobRepository
    from textora_engine.search import LearningPathFinder, SearchIndexer

    db = _open_platform_db(output_dir, db_path)
    SearchIndexer(db, library_dir=output_dir).index_words()
    found, jobs = LearningPathFinder(db).find(org_id), JobRepository(db)

    def title(job_id: str) -> str:
        job = jobs.get_job(job_id)
        return (job.metadata.get("title") or job.source_uri) if job else job_id

    for path in found["paths"]:
        typer.echo(path["name"] or ("Numbered videos" if path["by"] == "numbers" else "Videos that follow each other"))
        for place, video in enumerate(path["videos"], start=1):
            typer.echo(f"  {video['number'] or place}. {title(video['job_id'])}")
            for reason in video["reasons"]:
                minutes, seconds = divmod(int(reason["start"]), 60)
                typer.echo(f"       after {title(reason['job_id'])}: \"{reason['text']}\" ({minutes}:{seconds:02d})")
        typer.echo("")
    if found["unplaced"]:
        typer.echo("No order found for:" if found["paths"] else "No order found. These videos do not say what comes first:")
        for job_id in found["unplaced"]:
            typer.echo(f"  {title(job_id)}")
    elif not found["paths"]:
        typer.echo("There are no finished videos yet")


keys_app = typer.Typer(help="Create, list, and revoke API keys for the REST API.", no_args_is_help=True)
app.add_typer(keys_app, name="keys")


def _open_platform_db(output_dir: Path, db_path: Optional[Path]) -> SQLiteDatabase:
    """Open the platform database that serve uses for these options."""
    db = SQLiteDatabase(db_path or output_dir / ".platform" / "textora.db")
    MigrationRunner(db).run_pending_migrations()
    return db


@keys_app.command(name="create", help="Create an API key and show it once.")
def create_key_cmd(
    org_id: str = typer.Option("default_org", "--org", help="Organization ID. Created if it does not exist."),
    project_id: Optional[str] = typer.Option(None, "--project", help="Existing project ID for submitted jobs."),
    role: str = typer.Option("member", "--role", help="Role: 'viewer', 'member', 'admin', or 'owner'."),
    name: str = typer.Option("Default Ingest Key", "--name", help="Label to recognize the key by."),
    output_dir: Path = typer.Option(Path("./output"), "--output", "-o", help="Root output directory."),
    db_path: Optional[Path] = typer.Option(None, "--db-path", help="Path to SQLite platform database."),
):
    if role.upper() not in Role.__members__:
        raise typer.BadParameter(f"Unknown role '{role}'", param_hint="--role")

    db = _open_platform_db(output_dir, db_path)
    projects = ProjectRepository(db)
    default_project_id = "default_project" if org_id == "default_org" else f"{org_id}_default"
    project = projects.get_project(project_id or default_project_id)
    if (project_id and not project) or (project and project.org_id != org_id):
        raise typer.BadParameter(f"Organization '{org_id}' has no project '{project_id or default_project_id}'")

    with db.transaction():
        if not projects.get_organization(org_id):
            projects.create_organization(Organization(id=org_id, name=org_id))
        if not project:
            project = projects.create_project(Project(id=default_project_id, org_id=org_id, name="Default Project"))
        key, raw_key = APIKeyManager.generate_key(
            org_id=org_id, project_id=project.id, name=name, role=Role[role.upper()]
        )
        APIKeyRepository(db).create_key(key)

    console.print(f"Created {key.role.value} key {key.id} for organization {org_id}. Copy it now, it is not shown again:")
    typer.echo(raw_key)


@keys_app.command(name="list", help="List API keys without showing their secrets.")
def list_keys_cmd(
    output_dir: Path = typer.Option(Path("./output"), "--output", "-o", help="Root output directory."),
    db_path: Optional[Path] = typer.Option(None, "--db-path", help="Path to SQLite platform database."),
):
    for key in APIKeyRepository(_open_platform_db(output_dir, db_path)).list_keys():
        status = "revoked" if key.revoked else "active"
        typer.echo(f"{key.id}  {key.key_prefix}...  {key.org_id}  {key.role.value}  {status}  {key.name}")


@keys_app.command(name="revoke", help="Revoke an API key.")
def revoke_key_cmd(
    key_id: str = typer.Argument(..., help="Key ID, as shown by 'keys list'."),
    output_dir: Path = typer.Option(Path("./output"), "--output", "-o", help="Root output directory."),
    db_path: Optional[Path] = typer.Option(None, "--db-path", help="Path to SQLite platform database."),
):
    if not APIKeyRepository(_open_platform_db(output_dir, db_path)).revoke_key(key_id):
        console.print(f"[bold red]No active key {key_id}[/bold red]")
        raise typer.Exit(code=1)
    console.print(f"Revoked {key_id}")


@app.command(name="ask", help="Answer a question from what was said in the videos processed by the server.")
def ask_cmd(
    question: List[str] = typer.Argument(..., help="Your question, in any language."),
    org_id: str = typer.Option("default_org", "--org", help="Organization whose videos to use."),
    output_dir: Path = typer.Option(Path("./output"), "--output", "-o", help="Root output directory."),
    db_path: Optional[Path] = typer.Option(None, "--db-path", help="Path to SQLite platform database."),
):
    from textora_engine.ask import AnswerModelState, AskService
    from textora_engine.db import JobRepository
    from textora_engine.search import SearchIndexer, SearchModelState, SearchService

    db = _open_platform_db(output_dir, db_path)
    indexer = SearchIndexer(db, library_dir=output_dir)
    service, jobs = AskService(SearchService(db, indexer)), JobRepository(db)
    if indexer.model_state != SearchModelState.READY or service.model_state != AnswerModelState.READY:
        typer.echo("Answers need two models. Run once: textora-engine models download search answers", err=True)
        raise typer.Exit(code=1)
    indexer.update()
    for event in service.answer(org_id, " ".join(question)):
        if event["type"] == "sentence":
            job, seconds = jobs.get_job(event["job_id"]), int(event["start"])
            typer.echo(event["text"])
            typer.echo(f"  {seconds // 60}:{seconds % 60:02d}  {job.metadata.get('title') or job.source_uri}")
        elif event["type"] == "done" and event["reason"] == "not_found":
            typer.echo("Your videos don't seem to answer this.")
        elif event["type"] == "done" and event["reason"] == "model":
            typer.echo("The answer model could not be opened. It can need up to 4 GB of memory to start.", err=True)
            raise typer.Exit(code=1)


@app.command(name="then-vs-now", help="Show what was said about a topic over time, and what seems to have changed.")
def then_vs_now_cmd(
    topic: List[str] = typer.Argument(..., help="The topic, in any language."),
    org_id: str = typer.Option("default_org", "--org", help="Organization whose videos to use."),
    output_dir: Path = typer.Option(Path("./output"), "--output", "-o", help="Root output directory."),
    db_path: Optional[Path] = typer.Option(None, "--db-path", help="Path to SQLite platform database."),
):
    from textora_engine.ask import AskService, ChangeFinder
    from textora_engine.db import JobRepository
    from textora_engine.search import SearchIndexer, SearchModelState, SearchService

    db = _open_platform_db(output_dir, db_path)
    indexer = SearchIndexer(db, library_dir=output_dir)
    if indexer.model_state != SearchModelState.READY:
        typer.echo("This needs two models. Run once: textora-engine models download search answers", err=True)
        raise typer.Exit(code=1)
    indexer.update()
    jobs, moments = JobRepository(db), []

    def show(moment: Dict[str, Any], indent: str = "") -> None:
        job, seconds = jobs.get_job(moment["job_id"]), int(moment["start"])
        title = (job.metadata.get("title") or job.source_uri) if job else moment["job_id"]
        typer.echo(f"{indent}{moment['date'] or 'No date'}  {title}, {seconds // 60}:{seconds % 60:02d}")
        typer.echo(f"{indent}  {moment['speaker'] + ': ' if moment['speaker'] else ''}{moment['text']}")

    for event in ChangeFinder(db, indexer, AskService(SearchService(db, indexer))).find(org_id, " ".join(topic)):
        if event["type"] == "moments":
            moments = event["moments"]
            for moment in moments:
                show(moment)
        elif event["type"] == "change":
            typer.echo("\nPossible change:")
            show(moments[event["before"]], "  ")
            show(moments[event["after"]], "  ")
        elif event["type"] == "done":
            typer.echo("\n" * bool(moments) + {
                None: f"Compared {event['compared']} pair{'s' * (event['compared'] != 1)} of sentences. A small model did this, so check the moments.",
                "not_found": "Nothing about this in your videos.",
                "dates": "Nothing to compare: this needs two videos with different dates.",
                "people": "Nothing to compare: the speakers you named are different people.",
                "long": "Not compared: these sentences are too long for the small model.",
                "model": "Not compared, because the answer model could not be opened. It needs up to 4 GB of free memory. "
                         "If it is not on this computer yet, run once: textora-engine models download answers",
            }[event["reason"]])


models_app = typer.Typer(help="Download speech, search, answer and speaker models, so that they work without internet.", no_args_is_help=True)
app.add_typer(models_app, name="models")

SPEECH_MODELS = ("tiny", "base", "small", "medium", "large-v3")
SEARCH_MODEL = "search"
ANSWER_MODEL = "answers"
SPEAKER_MODELS = "speakers"


@models_app.command(name="download", help="Download models once, for use without internet.")
def download_models_cmd(
    names: List[str] = typer.Argument(..., help="Speech models: tiny, base, small, medium, or large-v3. For search by meaning: search. For answers to questions: answers. For who is speaking: speakers."),
):
    from textora_engine.exceptions import TextoraEngineError
    from textora_engine.ask import get_answer_model
    from textora_engine.diarization.model import get_speaker_models
    from textora_engine.search import get_search_model
    from textora_engine.stt.faster_whisper_provider import get_model

    known = (*SPEECH_MODELS, SEARCH_MODEL, ANSWER_MODEL, SPEAKER_MODELS)
    unknown = [name for name in names if name not in known]
    if unknown:
        raise typer.BadParameter(f"Unknown model '{unknown[0]}'. Use one of: {', '.join(known)}")
    for name in names:
        console.print(f"Getting {name} model")
        try:
            if name == SEARCH_MODEL:
                get_search_model()
            elif name == ANSWER_MODEL:
                get_answer_model()
            elif name == SPEAKER_MODELS:
                get_speaker_models()
            else:
                get_model(name)
        except TextoraEngineError as e:
            console.print(f"[bold red]{e}[/bold red]")
            raise typer.Exit(code=1)
        console.print(f"{name} is ready to use without internet")


@models_app.command(name="list", help="Show which models are on this computer.")
def list_models_cmd():
    from textora_engine.ask import find_answer_model
    from textora_engine.diarization.model import find_speaker_models
    from textora_engine.search import find_search_model
    from textora_engine.stt.faster_whisper_provider import find_model

    for name in SPEECH_MODELS:
        typer.echo(f"{name:<10}{'ready' if find_model(name) else 'not downloaded'}")
    typer.echo(f"{SEARCH_MODEL:<10}{'ready' if find_search_model() else 'not downloaded'}")
    typer.echo(f"{ANSWER_MODEL:<10}{'ready' if find_answer_model() else 'not downloaded'}")
    typer.echo(f"{SPEAKER_MODELS:<10}{'ready' if find_speaker_models() else 'not downloaded'}")


def main():
    app()


if __name__ == "__main__":
    main()
