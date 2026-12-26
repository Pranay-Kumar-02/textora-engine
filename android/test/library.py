"""Fills a new library for the test of the Android app, and prints the link that connects to it from an emulator."""

import json
from pathlib import Path
import subprocess
import sys
import time
import urllib.request

from textora_engine.media.ffmpeg_util import find_ffmpeg

LINES = [
    "Every message on the internet is cut into small packets.", "Each packet finds its own way through the network.",
    "At the other end the packets are put back together.", "When one of them is lost, it is simply sent again.",
]


def make_video(path: Path, seconds: int) -> None:
    subprocess.run([find_ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i", f"testsrc2=s=320x180:d={seconds}", "-f", "lavfi", "-i",
                    f"sine=d={seconds}", "-pix_fmt", "yuv420p", "-shortest", str(path)], check=True)


def main(folder: Path, port: int, key: str) -> None:
    def call(path: str, body=None):
        request = urllib.request.Request(
            f"http://127.0.0.1:{port}{path}", data=body and json.dumps(body).encode(), headers={"X-API-Key": key, "Content-Type": "application/json"})
        return json.load(urllib.request.urlopen(request, timeout=20))

    # A video with subtitles next to it needs no speech model
    video = folder / "media" / "talk.mp4"
    make_video(video, 12)
    video.with_suffix(".srt").write_text("\n".join(
        f"{i + 1}\n00:00:{i * 3:02d},000 --> 00:00:{i * 3 + 3:02d},000\n{line}\n" for i, line in enumerate(LINES)), encoding="utf-8")
    make_video(folder / "phone-video.mp4", 3)
    job = call("/v1/jobs", {"source_uri": str(video), "title": "Packets and routers"})["job"]["id"]
    for _ in range(60):
        state = call(f"/v1/jobs/{job}")
        if state["state"] in ("COMPLETED", "FAILED"):
            break
        time.sleep(1)
    assert state["state"] == "COMPLETED", state


if __name__ == "__main__":
    main(Path(sys.argv[1]), int(sys.argv[2]), sys.argv[3])
