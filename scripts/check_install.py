"""
Checks an installed Textora like a new user would use it: start it, open the pages, and turn a video into text.

Run it with the Python of the environment in which Textora is installed: python scripts/check_install.py
"""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.request

PORT = 8765
ADDRESS = f"http://127.0.0.1:{PORT}"


def get(path: str) -> bytes:
    with urllib.request.urlopen(ADDRESS + path, timeout=10) as reply:
        return reply.read()


def main() -> None:
    from textora_engine import __file__ as installed, __version__
    from textora_engine.media.ffmpeg_util import find_ffmpeg

    assert "site-packages" in installed, f"This checks the source code, not an installed package: {installed}"
    textora = [sys.executable, "-m", "textora_engine"]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        library = Path(folder) / "My videos"
        server = subprocess.Popen([*textora, "app", "--no-browser", "--port", str(PORT), "--output", str(library)])
        try:
            for _ in range(240):
                try:
                    assert json.loads(get("/v1/health"))["service"] == "textora-engine"
                    break
                except OSError:
                    assert server.poll() is None, "Textora stopped while starting"
                    time.sleep(0.5)
            else:
                raise AssertionError("Textora did not start in two minutes")
            for page in ("/", "/app/", "/developer/"):
                assert b"<title>" in get(page), page
            assert json.loads(get("/v1/jobs")) == []
        finally:
            server.terminate()
            server.wait(timeout=30)

        # A video with subtitles next to it needs no model, so nothing is downloaded
        video = Path(folder) / "talk.mp4"
        subprocess.run([find_ffmpeg(), "-v", "error", "-f", "lavfi", "-i", "color=black:s=64x64:d=12", str(video)], check=True)
        lines = ["Every message on the internet is cut into small packets.", "Each packet finds its own way through the network.",
                 "At the other end the packets are put back together.", "When one of them is lost, it is simply sent again."]
        video.with_suffix(".srt").write_text("\n".join(
            f"{i + 1}\n00:00:{i * 3:02d},000 --> 00:00:{i * 3 + 3:02d},000\n{line}\n" for i, line in enumerate(lines)), encoding="utf-8")
        texts = Path(folder) / "texts"
        subprocess.run([*textora, "extract", str(video), "--output", str(texts)], check=True)
        written = " ".join(path.read_text(encoding="utf-8") for path in texts.rglob("*.txt"))
        assert "cut into small packets" in written, written
    print(f"Textora {__version__} works on Python {sys.version.split()[0]}")


if __name__ == "__main__":
    main()
