"""
Finds out when a video was made, as far as this can be known.

Dates are "2024-05-31", "2024-05" or "2024", so that nothing is claimed that is not known. As text they are in the
order of time.
"""

from datetime import date, datetime, timezone
from pathlib import Path
import re
from typing import Any, Dict, Optional
import urllib.request

from textora_engine.discovery.youtube import USER_AGENT

FIRST_YEAR = 1900
MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
MONTH = (
    r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?"
    r"|nov(?:ember)?|dec(?:ember)?)\.?"
)
YEAR = r"((?:19|20)\d\d)"
ISO = re.compile(rf"(?<!\d){YEAR}([-_./ ]?)(\d\d)\2(\d\d)(?!\d)")
DAY_FIRST = re.compile(rf"(?<!\d)(\d{{1,2}})(?:st|nd|rd|th)?[ _-]{MONTH}[ _,-]+{YEAR}(?!\d)", re.I)
MONTH_FIRST = re.compile(rf"(?<![a-z]){MONTH}[ _](\d{{1,2}})(?:st|nd|rd|th)?[ _,]+{YEAR}(?!\d)", re.I)
MONTH_ONLY = re.compile(rf"(?<![a-z]){MONTH}[ _,-]+{YEAR}(?!\d)", re.I)
YEAR_ONLY = re.compile(rf"(?<![\d.,$€£₹#x×]){YEAR}(?![\d%x×]|[.,]\d)")

PUBLISHED = re.compile(r'itemprop="(?:datePublished|uploadDate)" content="(\d{4}-\d\d-\d\d)|"publishDate":\s*"(\d{4}-\d\d-\d\d)')
MAX_PAGE_BYTES = 4_000_000


def valid_date(text: str) -> Optional[str]:
    """Return a date in one of the three forms, or None when there is no such day or it is still to come."""
    match = re.fullmatch(r"(\d{4})(?:-(\d\d)(?:-(\d\d))?)?", text.strip())
    if not match:
        return None
    year, month, day = (int(part) if part else None for part in match.groups())
    try:
        begins = date(year, month or 1, day or 1)
    except ValueError:
        return None
    # A day more, because it can already be tomorrow somewhere else
    today = datetime.now(timezone.utc).date()
    return match[0] if begins.year >= FIRST_YEAR and (begins - today).days <= 1 else None


def _month(name: str) -> int:
    return MONTHS.index(name[:3].lower()) + 1


def date_in_title(title: str) -> Optional[str]:
    """Read a date such as "2024-05-31", "31 May 2024", "May 2024" or "2024" from a title or a file name."""
    for match in ISO.finditer(title):
        # Eight digits in a row can be any number, but then the month and the day seldom exist
        if found := valid_date(f"{match[1]}-{match[3]}-{match[4]}"):
            return found
    if match := DAY_FIRST.search(title):
        if found := valid_date(f"{match[3]}-{_month(match[2]):02}-{int(match[1]):02}"):
            return found
    if match := MONTH_FIRST.search(title):
        if found := valid_date(f"{match[3]}-{_month(match[1]):02}-{int(match[2]):02}"):
            return found
    if match := MONTH_ONLY.search(title):
        if found := valid_date(f"{match[2]}-{_month(match[1]):02}"):
            return found
    years = {found for match in YEAR_ONLY.finditer(title) if (found := valid_date(match[1]))}
    # "From 2010 to 2020" does not say when the video was made
    return years.pop() if len(years) == 1 else None


def video_date(metadata: Dict[str, Any]) -> Dict[str, Optional[str]]:
    """
    When a video was made, and what says so: "you", its "title", "youtube" or its "file".
    A file can carry the day it was exported instead of the day it was recorded, so it comes last.
    """
    written = date_in_title(str(metadata.get("title") or "").replace("_", " "))
    known = [
        (metadata.get("date"), "you"),
        (written if written and len(written) == 10 else None, "title"),
        (metadata.get("published"), "youtube"),
        (written, "title"),
        (metadata.get("recorded"), "file"),
    ]
    return next(({"date": day, "from": source} for day, source in known if day), {"date": None, "from": None})


def fetch_youtube_date(video_id: str, timeout: int = 8) -> Optional[str]:
    """Read from its public page when a video was published. None when YouTube does not say."""
    request = urllib.request.Request(
        f"https://www.youtube.com/watch?v={video_id}", headers={"User-Agent": USER_AGENT, "Accept-Language": "en-US,en;q=0.9"}
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            page = response.read(MAX_PAGE_BYTES).decode("utf-8", errors="replace")
    except Exception:
        return None
    match = PUBLISHED.search(page)
    return valid_date(match[1] or match[2]) if match else None


def recorded_date(path: Path) -> Optional[str]:
    """Read from a video file when it was recorded. Many files do not say."""
    from textora_engine.media.ffmpeg_util import run_ffmpeg_command

    # Other notes in the file are left out, because their text can have any encoding
    without = [part for name in ("title", "artist", "album", "comment", "description") for part in ("-metadata", f"{name}=")]
    try:
        notes = run_ffmpeg_command(
            ["-v", "error", "-i", str(path), "-map_metadata", "0", *without, "-f", "ffmetadata", "-"], timeout=20
        ).stdout
    except Exception:
        return None
    match = re.search(r"^creation_time=(\d{4}-\d\d-\d\d)", notes, re.M)
    # Cameras whose clock is not set write the first day they know
    return valid_date(match[1]) if match and match[1] not in ("1904-01-01", "1970-01-01") else None
