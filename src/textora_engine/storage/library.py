"""
Finds the files of a library after its output folder was moved, renamed, or copied.
The database and the manifests keep the full path from when a file was made.
"""

import hashlib
from pathlib import Path, PureWindowsPath
import re
from typing import Optional

from textora_engine.db.repositories import ArtifactRepository
from textora_engine.domain.entities import Artifact

TRANSCRIPTS_DIR = "transcripts"
UPLOADS_DIR = Path(".platform") / "uploads"
UPLOAD_ID_REGEX = re.compile(r"^upl_[0-9a-f]{32}$")
ORG_DIR_REGEX = re.compile(r"^[0-9a-f]{24}$")


def find_in_library(stored_path: str, root: Path) -> Optional[Path]:
    """
    Return where a stored file belongs in the output folder root, or None if it does not belong there.
    The file itself can be missing. The result is never outside root.
    """
    if not stored_path:
        return None
    root = Path(root).resolve()
    stored = Path(stored_path).resolve()
    inside = stored if stored.is_relative_to(root) else None
    if inside and inside.is_file():
        return inside

    # Splits at both kinds of slashes, because the library can come from another operating system
    parts = PureWindowsPath(stored_path).parts
    folders = [i for i, part in enumerate(parts[:-1]) if part == TRANSCRIPTS_DIR]
    if folders:
        moved = root.joinpath(*parts[folders[-1]:]).resolve()
        if moved.is_relative_to(root / TRANSCRIPTS_DIR) and (moved.is_file() or not inside):
            return moved
    return inside


def find_upload(stored_path: str, uploads_root: Path) -> Optional[Path]:
    """Like find_in_library, for an uploaded video in the uploads folder. None if the path is not an upload."""
    try:
        parts = Path(stored_path).relative_to(uploads_root).parts
        return Path(stored_path) if len(parts) == 3 else None
    except ValueError:
        pass
    parts = PureWindowsPath(stored_path).parts[-5:]
    if len(parts) != 5 or parts[:2] != UPLOADS_DIR.parts:
        return None
    org_dir, upload_id, name = parts[2:]
    if ORG_DIR_REGEX.match(org_dir) and UPLOAD_ID_REGEX.match(upload_id) and name.startswith("video_"):
        return uploads_root / org_dir / upload_id / name
    return None


class LibraryFiles:
    """Finds the files that belong to the artifacts in the database."""

    def __init__(self, artifacts: ArtifactRepository, root: Path):
        self.artifacts = artifacts
        self.root = Path(root).resolve()

    def find(self, artifact: Artifact) -> Optional[Path]:
        """Return where the file of an artifact belongs, or None if that is not in this library."""
        path = find_in_library(artifact.storage_path, self.root)
        if path is None or path == Path(artifact.storage_path).resolve():
            return path
        # One database can serve several output folders, and those can use the same file name for other videos
        for other in self.artifacts.list_by_file_name(path.name):
            if other.content_hash != artifact.content_hash and Path(other.storage_path).resolve() == path:
                return None
        return path

    def find_deletable(self, artifact: Artifact) -> Optional[Path]:
        """
        Like find, but None if another job uses the file too. A file that is only found by its name,
        because the library was moved, must also have the same content as when it was made.
        """
        path = self.find(artifact)
        if path is None:
            return None
        if path.is_file() and path != Path(artifact.storage_path).resolve():
            if hashlib.sha256(path.read_bytes()).hexdigest() != artifact.content_hash:
                return None
        others = (a for a in self.artifacts.list_by_file_name(path.name) if a.job_id != artifact.job_id)
        return None if any(self.find(a) == path for a in others) else path
