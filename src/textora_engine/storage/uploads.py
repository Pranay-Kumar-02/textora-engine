"""
Storage for videos uploaded through the API.
Each upload has its own directory, inside a directory that belongs to one organization.
"""

import hashlib
from pathlib import Path
import re
import shutil
from typing import AsyncIterator, Optional
import uuid

from fastapi.concurrency import run_in_threadpool

from textora_engine.discovery.detector import SUPPORTED_VIDEO_EXTENSIONS
from textora_engine.storage.library import UPLOAD_ID_REGEX, find_upload
from textora_engine.storage.writer import sanitize_filename

CONTROL_CHARACTERS_REGEX = re.compile(r"[\x00-\x1f\x7f]")


class UploadRejectedError(Exception):
    """Raised when an upload cannot be accepted. The message is safe to show to the client."""

    def __init__(self, message: str, status_code: int):
        super().__init__(message)
        self.status_code = status_code


class UploadStore:
    """Saves uploaded videos and finds them again by upload ID."""

    def __init__(self, root: Path, max_bytes: int):
        self.root = Path(root).resolve()
        self.max_bytes = max_bytes

    def _org_dir(self, org_id: str) -> Path:
        # Hashed, because organization IDs may hold characters that are not safe in a path
        return self.root / hashlib.sha256(org_id.encode("utf-8")).hexdigest()[:24]

    async def save(self, org_id: str, filename: str, chunks: AsyncIterator[bytes]) -> str:
        """Write the chunks to a new upload and return its ID. Nothing is kept if this fails."""
        name = Path(CONTROL_CHARACTERS_REGEX.sub("", filename).replace("\\", "/")).name
        extension = Path(name).suffix.lower()
        if extension not in SUPPORTED_VIDEO_EXTENSIONS:
            supported = ", ".join(sorted(e.lstrip(".") for e in SUPPORTED_VIDEO_EXTENSIONS))
            raise UploadRejectedError(f"This file type is not supported. Use one of: {supported}", 415)

        upload_id = f"upl_{uuid.uuid4().hex}"
        directory = self._org_dir(org_id) / upload_id
        directory.mkdir(parents=True)
        size = 0
        saved = False
        try:
            with open(directory / f"video_{sanitize_filename(Path(name).stem)}{extension}", "wb") as target:
                async for chunk in chunks:
                    size += len(chunk)
                    if size > self.max_bytes:
                        raise UploadRejectedError(
                            f"The file is larger than the {self.max_bytes // (1024 * 1024)} MB limit", 413
                        )
                    await run_in_threadpool(target.write, chunk)
            if size == 0:
                raise UploadRejectedError("The file is empty", 400)
            saved = True
        finally:
            if not saved:
                shutil.rmtree(directory, ignore_errors=True)
        return upload_id

    def find(self, org_id: str, upload_id: str) -> Optional[Path]:
        """Return the uploaded video, or None if this organization has no such upload."""
        if not UPLOAD_ID_REGEX.match(upload_id):
            return None
        directory = self._org_dir(org_id) / upload_id
        return next((p for p in directory.glob("video_*") if p.is_file()), None) if directory.is_dir() else None

    def delete(self, path: str) -> None:
        """Delete a stored video and its directory. Paths that are not an upload are ignored."""
        video = self.locate(path)
        if video and video.parent.is_dir():
            shutil.rmtree(video.parent)

    def locate(self, path: str) -> Optional[Path]:
        """
        Return where a stored video belongs in this store, or None if the path is not an upload.
        Also takes a path from before the library was moved. The video itself can be missing.
        """
        return find_upload(path, self.root)
