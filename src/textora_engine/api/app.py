"""
REST API application factory for Textora Engine platform.
Standardizes /v1 endpoints, request IDs, authentication, and error handling.
"""

import contextlib
from datetime import datetime, timezone
import hashlib
import hmac
import json
import logging
from pathlib import Path
import secrets
import threading
import time
from importlib.util import find_spec
from typing import Any, AsyncIterator, Callable, Dict, Iterator, List, Literal, Optional, Tuple, Union
from urllib.parse import quote, urlsplit
import uuid

from anyio import to_thread
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


from textora_engine.api.errors import (
    authentication_required_handler,
    create_error_response,
    generic_exception_handler,
    permission_error_handler,
    security_error_handler,
    storage_error_handler,
)
from textora_engine.db.connection import DatabaseBackend
from textora_engine.db.repositories import (
    APIKeyRepository,
    ArtifactRepository,
    JobRepository,
    ProjectRepository,
)
from textora_engine.dataset.versioning import DatasetVersionManager
from textora_engine.diarization.speakers import MAX_NAME, SpeakerFinder
from textora_engine.discovery.dates import valid_date, video_date
from textora_engine.discovery.detector import (
    SUPPORTED_VIDEO_EXTENSIONS,
    YOUTUBE_ID_REGEX,
)
from textora_engine.domain.entities import (
    ArtifactType,
    Job,
    JobState,
    Project,
    Role,
)
from textora_engine.exceptions import StorageError
from textora_engine.jobs.deletion import JobInUseError, delete_job
from textora_engine.jobs.idempotency import (
    IdempotencyManager,
    compute_config_hash,
    compute_idempotency_key,
)
from textora_engine.jobs.limiter import ResourceLimiter
from textora_engine.jobs.queue import JobQueue
from textora_engine.media.ffmpeg_util import find_ffmpeg
from textora_engine.observability.logging import MetricsRegistry
from textora_engine.ask import AnswerModelState, AskService, ChangeFinder
from textora_engine.search import LearningPathFinder, RepeatFinder, SearchIndexer, SearchModelState, SearchService
from textora_engine.models import TranscriptSourcePreference
from textora_engine.security.auth import (
    Actor,
    APIKeyManager,
    AuthenticationRequiredError,
    PermissionError,
    TenantAuthorizer,
)
from textora_engine.security.ssrf import SecurityError, URLValidator
from textora_engine.storage.backend import StorageBackend
from textora_engine.storage.formatter import export_with_speakers
from textora_engine.storage.library import UPLOADS_DIR, LibraryFiles
from textora_engine.storage.uploads import UploadRejectedError, UploadStore
from textora_engine.storage.writer import sanitize_filename

logger = logging.getLogger("textora_engine.api")

LOOPBACK_HOSTS = ("127.0.0.1", "localhost", "::1")

# File name ending and media type of each downloadable artifact
ARTIFACT_DOWNLOADS = {
    ArtifactType.TRANSCRIPT_TXT: (".txt", "text/plain; charset=utf-8"),
    ArtifactType.SRT: (".srt", "application/x-subrip; charset=utf-8"),
    ArtifactType.VTT: (".vtt", "text/vtt; charset=utf-8"),
    ArtifactType.SEGMENTS_JSON: (".json", "application/json"),
    ArtifactType.MULTIMODAL_JSON: (".multimodal.json", "application/json"),
}

# Media types browsers know. They cannot play every video format, but the player can still try
VIDEO_MEDIA_TYPES = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/mp4", ".webm": "video/webm", ".mkv": "video/webm",
}

MEDIA_LINK_SECONDS = 6 * 3600

WEB_APP_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; img-src 'self' data: blob:; connect-src 'self' data: blob:; "
        "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
    ),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
}


class WebAppFiles(StaticFiles):
    """Serves the built web app with its security headers."""

    async def get_response(self, path: str, scope):
        if path.replace("\\", "/").startswith("v1/"):
            # A mistyped API path. Programs expect JSON here and not a page
            raise HTTPException(status_code=404, detail="Not Found")
        response = await super().get_response(path, scope)
        response.headers.update(WEB_APP_HEADERS)
        # Files in assets/ have a hash in their name, so they never change
        hashed = path.replace("\\", "/").startswith("assets/") and response.status_code == 200
        response.headers["Cache-Control"] = "public, max-age=31536000, immutable" if hashed else "no-cache"
        return response


# Request/Response Pydantic Schemas
class CreateProjectRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    description: Optional[str] = None


class CreateJobRequest(BaseModel):
    source_uri: str = Field(..., description="YouTube URL or video ID, an upload ID, or a video in the server's media directory")
    title: Optional[str] = Field(None, max_length=200, description="Name to show, and to use for the files")
    project_id: Optional[str] = None
    language: str = Field("auto", pattern=r"^[A-Za-z]{2,4}(-[A-Za-z0-9]{2,8})*$")
    transcript_source: TranscriptSourcePreference = TranscriptSourcePreference.AUTO
    stt_backend: Literal["faster-whisper"] = "faster-whisper"
    # Only known sizes: other names would make the server load or download an arbitrary model
    stt_model: Literal[
        "tiny", "tiny.en", "base", "base.en", "small", "small.en", "medium", "medium.en",
        "large-v1", "large-v2", "large-v3", "large", "large-v3-turbo", "turbo",
    ] = "base"
    multimodal: bool = False
    frame_interval_seconds: float = Field(10.0, ge=0.5, le=3600.0)
    priority: int = 0


class UpdateJobRequest(BaseModel):
    date: Optional[str] = Field(..., description='When the video was made: "2024-05-31", "2024-05" or "2024". null forgets it')


class UpdateSpeakersRequest(BaseModel):
    """Either a new name for one person, or another person for some spoken lines."""

    person: Union[int, Literal["new"], None] = Field(
        None, description='The number of a person. For lines also "new" for someone who is not in the list yet, or null when it is not known'
    )
    name: Optional[str] = Field(None, max_length=MAX_NAME, description="Name of the person. null takes the name away")
    lines: Optional[Tuple[int, int]] = Field(None, description="The first and the last spoken line that this person says, counted from 0")


class AskRequest(BaseModel):
    question: str = Field(..., min_length=1, max_length=500)
    job_id: Optional[str] = Field(None, description="Answer from this one video only")
    stream: bool = Field(False, description="Send the answer sentence by sentence, as one JSON object per line")


class ThenVsNowRequest(BaseModel):
    topic: str = Field(..., min_length=1, max_length=200)
    stream: bool = Field(False, description="Send what is found step by step, as one JSON object per line")


class CreateVersionRequest(BaseModel):
    version_tag: str = Field(..., pattern=r"^v[0-9]+(\.[0-9]+)*$")
    dataset_name: str = "default"


def resolve_source_uri(source_uri: str, media_dir: Optional[Path]) -> str:
    """
    Validate a submitted source and return the exact URL or path the worker will use.
    Local files are limited to videos inside media_dir, so clients cannot read other server files.
    """
    source = source_uri.strip()
    if "://" in source:
        return URLValidator.validate_url(source)
    if YOUTUBE_ID_REGEX.match(source):
        return f"https://www.youtube.com/watch?v={source}"
    if media_dir is None:
        raise SecurityError(
            "Expected a full video URL. Local files are only accepted when the server has a media directory."
        )

    root = media_dir.resolve()
    try:
        path = (root / source).resolve()
        allowed = path.is_relative_to(root) and path.is_file()
    except (OSError, ValueError):
        allowed = False
    if not allowed or path.suffix.lower() not in SUPPORTED_VIDEO_EXTENSIONS:
        raise SecurityError(f"No video '{source}' in the server's media directory")
    return str(path)


def create_app(
    db: DatabaseBackend,
    queue: JobQueue,
    storage: StorageBackend,
    metrics: Optional[MetricsRegistry] = None,
    require_api_key: bool = True,
    media_dir: Optional[Path] = None,
    loopback_only: bool = False,
    web_dir: Optional[Path] = None,
    search_indexer: Optional[SearchIndexer] = None,
    ask_service: Optional[AskService] = None,
    speaker_finder: Optional[SpeakerFinder] = None,
) -> FastAPI:
    """
    Construct and configure FastAPI application.

    With require_api_key=False, any client can act as any organization named in X-Org-ID.
    Use that only for local development, with loopback_only=True. That refuses requests sent to
    any other host name, so that a website cannot reach the server through its own domain.
    web_dir is the built web app to serve at the root path.
    A search_indexer that was not started adds finished videos when someone searches.
    """
    app = FastAPI(
        title="Textora Engine Platform API",
        version="1.0.0",
        description="Universal Video-to-Text & Multimodal Dataset Engineering Platform",
    )

    metrics_reg = metrics or MetricsRegistry()
    job_repo = JobRepository(db)
    proj_repo = ProjectRepository(db)
    key_repo = APIKeyRepository(db)
    artifact_repo = ArtifactRepository(db)
    idemp_mgr = IdempotencyManager(db)
    version_mgr = DatasetVersionManager(db)
    dataset_dir = Path(getattr(storage, "root_dir", "./output")).resolve()
    library = LibraryFiles(artifact_repo, dataset_dir)
    indexer = search_indexer or SearchIndexer(db, library_dir=dataset_dir)
    search = SearchService(db, indexer)
    repeats = RepeatFinder(db, indexer)
    learning_path = LearningPathFinder(db)
    ask = ask_service or AskService(search)
    changes = ChangeFinder(db, indexer, ask)
    speakers = speaker_finder or SpeakerFinder(db, dataset_dir)
    limiter = ResourceLimiter()
    uploads = UploadStore(dataset_dir / UPLOADS_DIR, limiter.limits.max_file_size_bytes)

    # Links to videos are signed for this run of the server, so they stop working when it restarts
    media_link_secret = secrets.token_bytes(32)

    def sign_media_link(job_id: str, expires: int) -> str:
        return hmac.new(media_link_secret, f"{job_id}:{expires}".encode("utf-8"), hashlib.sha256).hexdigest()

    # Seed default organization and project if not present
    if not proj_repo.get_organization("default_org"):
        from textora_engine.domain.entities import Organization
        proj_repo.create_organization(Organization(id="default_org", name="Default Organization"))
    if not proj_repo.get_project("default_project"):
        proj_repo.create_project(Project(id="default_project", org_id="default_org", name="Default Project"))

    # Register Exception Handlers

    app.add_exception_handler(SecurityError, security_error_handler)
    app.add_exception_handler(PermissionError, permission_error_handler)
    app.add_exception_handler(StorageError, storage_error_handler)
    app.add_exception_handler(AuthenticationRequiredError, authentication_required_handler)
    app.add_exception_handler(Exception, generic_exception_handler)

    def refuse_untrusted_origin(request: Request) -> Optional[str]:
        """
        Without API keys, a page on any website could send requests to this server from the user's
        browser. Return why such a request is refused, or None if it is fine.
        """
        if require_api_key:
            return None
        host = request.headers.get("host", "")
        if loopback_only and urlsplit(f"//{host}").hostname not in LOOPBACK_HOSTS:
            return "This server only answers requests sent to localhost"
        origin = request.headers.get("origin")
        if origin and request.method not in ("GET", "HEAD") and urlsplit(origin).netloc != host:
            return "Requests from other websites are refused"
        return None

    # Middleware: Request ID and Metrics Tracking
    @app.middleware("http")
    async def request_lifecycle_middleware(request: Request, call_next):
        req_id = request.headers.get("X-Request-ID") or f"req_{uuid.uuid4().hex[:12]}"
        request.state.request_id = req_id
        start_time = time.time()

        metrics_reg.inc_counter("api_requests_total")

        refusal = refuse_untrusted_origin(request)
        if refusal:
            response = create_error_response("SECURITY_VIOLATION", refusal, req_id, status_code=403)
        else:
            response = await call_next(request)
        response.headers["X-Request-ID"] = req_id
        response.headers["X-Response-Time-Ms"] = f"{(time.time() - start_time) * 1000:.2f}"
        return response

    # 1. Health & Readiness
    @app.get("/v1/health", tags=["System"])
    async def health_check():
        return {"status": "healthy", "service": "textora-engine", "timestamp": datetime.now(timezone.utc).isoformat()}

    @app.get("/v1/readiness", tags=["System"])
    async def readiness_check():
        checks = {}
        # Check Database
        try:
            db.fetchone("SELECT 1")
            checks["database"] = "OK"
        except Exception as e:
            checks["database"] = f"FAIL: {e}"

        # Check Storage
        try:
            checks["storage"] = "OK" if storage.exists("") or True else "FAIL"
        except Exception as e:
            checks["storage"] = f"FAIL: {e}"

        # Check FFmpeg
        try:
            find_ffmpeg()
            checks["ffmpeg"] = "OK"
        except Exception as e:
            checks["ffmpeg"] = f"NOT_FOUND: {e}"

        # Check Queue
        try:
            depth = queue.get_queue_depth()
            checks["queue"] = f"OK (depth={depth})"
        except Exception as e:
            checks["queue"] = f"FAIL: {e}"

        is_ready = all(v.startswith("OK") for v in checks.values())
        status_code = status.HTTP_200_OK if is_ready else status.HTTP_503_SERVICE_UNAVAILABLE
        return JSONResponse(status_code=status_code, content={"status": "ready" if is_ready else "not_ready", "checks": checks})

    @app.get("/v1/metrics", tags=["System"])
    async def get_metrics():
        metrics_reg.set_gauge("queue_depth", queue.get_queue_depth())
        return metrics_reg.get_snapshot()

    def get_actor(
        x_org_id: str = Header("default_org", alias="X-Org-ID"),
        x_api_key: Optional[str] = Header(None, alias="X-API-Key"),
        authorization: Optional[str] = Header(None),
    ) -> Actor:
        raw_key = x_api_key
        if not raw_key and authorization and authorization.lower().startswith("bearer "):
            raw_key = authorization[7:].strip()

        if raw_key:
            key_entity = APIKeyManager.verify_key(raw_key, key_repo)
            if not key_entity:
                raise PermissionError("Invalid or revoked API key")
            return Actor(org_id=key_entity.org_id, role=key_entity.role, project_id=key_entity.project_id)

        if require_api_key:
            raise AuthenticationRequiredError(
                "An API key is required. Send it in the X-API-Key header or as a bearer token."
            )
        if not proj_repo.get_organization(x_org_id):
            raise HTTPException(status_code=404, detail=f"Organization {x_org_id} not found")
        return Actor(org_id=x_org_id, role=Role.OWNER)

    def require(permission: str) -> Callable[..., Actor]:
        def authorize(actor: Actor = Depends(get_actor)) -> Actor:
            TenantAuthorizer.check_permission(actor.role, permission)
            return actor

        return authorize

    def get_own_job(job_id: str, actor: Actor) -> Job:
        job = job_repo.get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail=f"Job {job_id} not found")
        TenantAuthorizer.authorize_tenant(actor_org_id=actor.org_id, resource_org_id=job.org_id)
        return job

    def describe_job(job: Job) -> Dict[str, Any]:
        """Return the job for a client, naming an upload by its ID instead of its path on the server."""
        data = job.to_dict()
        video = uploads.locate(job.source_uri)
        if video:
            data["source_uri"] = data["source_id"] = video.parent.name
        data["has_media"] = video is not None and video.is_file()
        data["made"] = video_date(job.metadata)
        return data

    @app.get("/v1/session", tags=["System"])
    async def get_session(actor: Actor = Depends(get_actor)):
        """What this client may do and what the server can process."""
        try:
            find_ffmpeg()
            has_ffmpeg = True
        except Exception:
            has_ffmpeg = False
        return {
            "org_id": actor.org_id,
            "role": actor.role.value,
            "requires_key": require_api_key,
            "can_submit": "create:jobs" in TenantAuthorizer.ROLE_PERMISSIONS[actor.role],
            "can_delete": "delete:jobs" in TenantAuthorizer.ROLE_PERMISSIONS[actor.role],
            "speech_to_text": has_ffmpeg and find_spec("faster_whisper") is not None,
            "max_upload_bytes": uploads.max_bytes,
            "upload_extensions": sorted(SUPPORTED_VIDEO_EXTENSIONS),
        }

    # 2. Projects
    @app.post("/v1/projects", status_code=status.HTTP_201_CREATED, tags=["Projects"])
    async def create_project(req: CreateProjectRequest, actor: Actor = Depends(require("manage:projects"))):
        proj_id = f"prj_{uuid.uuid4().hex[:10]}"
        proj = Project(id=proj_id, org_id=actor.org_id, name=req.name, description=req.description)
        proj_repo.create_project(proj)
        return proj.to_dict()

    @app.get("/v1/projects", tags=["Projects"])
    async def list_projects(actor: Actor = Depends(require("read:projects"))):
        projects = proj_repo.list_projects(actor.org_id)
        return [p.to_dict() for p in projects]

    # 3. Uploads
    @app.post("/v1/uploads", status_code=status.HTTP_201_CREATED, tags=["Jobs"])
    async def upload_video(
        request: Request,
        filename: str = Query(..., min_length=1, max_length=255),
        actor: Actor = Depends(require("create:jobs")),
    ):
        """Send the video as the request body, then submit a job with the returned upload_id as its source_uri."""
        try:
            declared_size = int(request.headers.get("content-length") or 0)
        except ValueError:
            declared_size = 0
        allowed, reason = limiter.check_media_limits(file_size_bytes=declared_size)
        if not allowed:
            raise HTTPException(status_code=413, detail=reason)
        _, free_bytes = limiter.check_disk_space(uploads.root)
        if free_bytes - declared_size < limiter.limits.min_free_disk_bytes:
            raise HTTPException(status_code=507, detail="The server does not have enough free disk space")
        try:
            return {"upload_id": await uploads.save(actor.org_id, filename, request.stream())}
        except UploadRejectedError as e:
            raise HTTPException(status_code=e.status_code, detail=str(e))

    # 4. Jobs
    @app.get("/v1/jobs", tags=["Jobs"])
    async def list_jobs(
        limit: int = Query(50, ge=1, le=200),
        offset: int = Query(0, ge=0),
        actor: Actor = Depends(require("read:jobs")),
    ) -> List[Dict[str, Any]]:
        """Jobs of your organization, newest first."""
        return [describe_job(j) for j in job_repo.list_jobs(org_id=actor.org_id, limit=limit, offset=offset)]

    @app.post("/v1/jobs", status_code=status.HTTP_202_ACCEPTED, tags=["Jobs"])
    async def submit_job(
        req: CreateJobRequest,
        idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key"),
        actor: Actor = Depends(require("create:jobs")),
    ):
        # 1. Validate the source and the project it goes into
        title = (req.title or "").strip()
        if req.source_uri.startswith("upl_"):
            upload = uploads.find(actor.org_id, req.source_uri)
            if not upload:
                raise HTTPException(status_code=404, detail=f"Upload {req.source_uri} not found")
            source_uri = str(upload)
            title = title or upload.stem.removeprefix("video_")
        else:
            source_uri = resolve_source_uri(req.source_uri, media_dir)

        project_id = req.project_id or actor.project_id or "default_project"
        project = proj_repo.get_project(project_id)
        if not project:
            raise HTTPException(status_code=404, detail=f"Project {project_id} not found")
        TenantAuthorizer.authorize_tenant(actor_org_id=actor.org_id, resource_org_id=project.org_id)

        # 2. Compute canonical configuration hash
        config_dict = {
            "language": req.language,
            "transcript_source": req.transcript_source.value,
            "stt_backend": req.stt_backend,
            "stt_model": req.stt_model,
            "multimodal": req.multimodal,
            "frame_interval_seconds": req.frame_interval_seconds,
        }
        cfg_hash = compute_config_hash(config_dict)

        # 3. Idempotency Key Resolution. A client's key only applies within its organization
        idemp_val = f"{actor.org_id}:{idempotency_key}" if idempotency_key else compute_idempotency_key(
            org_id=actor.org_id,
            project_id=project_id,
            source_id=source_uri,
            source_uri=source_uri,
            config_hash=cfg_hash,
            pipeline_version="1.0.0",
        )

        job_id = f"job_{uuid.uuid4().hex[:12]}"
        job = Job(
            id=job_id,
            org_id=actor.org_id,
            project_id=project_id,
            source_id=source_uri,
            source_uri=source_uri,
            idempotency_key=idemp_val,
            config_hash=cfg_hash,
            pipeline_version="1.0.0",
            state=JobState.QUEUED,
            priority=req.priority,
            metadata={**config_dict, "title": title} if title else config_dict,
        )

        saved_job, is_new = idemp_mgr.register_or_get_job(job)
        if is_new:
            queue.enqueue(saved_job)
            metrics_reg.set_gauge("queue_depth", queue.get_queue_depth())

        return {
            "job": describe_job(saved_job),
            "is_new": is_new,
            "message": "Job enqueued for processing" if is_new else "Existing job returned via idempotency key",
        }

    @app.get("/v1/jobs/{job_id}", tags=["Jobs"])
    async def get_job(job_id: str, actor: Actor = Depends(require("read:jobs"))):
        return describe_job(get_own_job(job_id, actor))

    @app.patch("/v1/jobs/{job_id}", tags=["Jobs"])
    async def update_job(job_id: str, req: UpdateJobRequest, actor: Actor = Depends(require("create:jobs"))):
        """Say when a video was made. This wins over the date that Textora found by itself."""
        get_own_job(job_id, actor)
        day = valid_date(req.date) if req.date is not None else None
        if req.date is not None and day is None:
            raise HTTPException(status_code=422, detail='Give a date that is not in the future, as "2024-05-31", "2024-05" or "2024"')
        job_repo.set_job_detail(job_id, "date", day)
        return describe_job(get_own_job(job_id, actor))

    @app.post("/v1/jobs/{job_id}/cancel", tags=["Jobs"])
    async def cancel_job(job_id: str, actor: Actor = Depends(require("cancel:jobs"))):
        job = get_own_job(job_id, actor)
        if job.state in (JobState.COMPLETED, JobState.FAILED, JobState.CANCELLED):
            return {"status": job.state.value, "message": "Job is already terminal"}

        # The job can finish at the same moment, so do not overwrite its result
        if not job_repo.update_unfinished_job_state(job_id, JobState.CANCELLED):
            return {"status": get_own_job(job_id, actor).state.value, "message": "Job is already terminal"}
        return {"status": "CANCELLED", "job_id": job_id}

    # Not async, because deleting can wait for a file to be closed
    @app.delete("/v1/jobs/{job_id}", status_code=status.HTTP_204_NO_CONTENT, tags=["Jobs"])
    def remove_job(job_id: str, actor: Actor = Depends(require("delete:jobs"))):
        """Permanently delete a finished job with its files and its uploaded video."""
        try:
            delete_job(db, get_own_job(job_id, actor), dataset_dir, uploads)
        except JobInUseError as e:
            raise HTTPException(status_code=409, detail=str(e))

    @app.post("/v1/jobs/{job_id}/media-link", tags=["Jobs"])
    async def create_media_link(job_id: str, actor: Actor = Depends(require("read:jobs"))):
        """
        Return a temporary link to the uploaded video.
        A video element cannot send an API key, and a key must not be part of a link.
        """
        job = get_own_job(job_id, actor)
        if not describe_job(job)["has_media"]:
            raise HTTPException(status_code=404, detail="This job has no uploaded video")
        expires = int(time.time()) + MEDIA_LINK_SECONDS
        return {
            "url": f"/v1/jobs/{job_id}/media?expires={expires}&signature={sign_media_link(job_id, expires)}",
            "expires_at": datetime.fromtimestamp(expires, timezone.utc).isoformat(),
        }

    @app.get("/v1/jobs/{job_id}/media", tags=["Jobs"])
    async def stream_media(job_id: str, expires: int = Query(...), signature: str = Query(..., max_length=64)):
        """Stream the uploaded video. Needs a link from the media-link endpoint instead of a key."""
        valid = hmac.compare_digest(sign_media_link(job_id, expires).encode(), signature.encode("utf-8"))
        if not valid or expires < time.time():
            raise PermissionError("This video link is not valid or has expired")
        job = job_repo.get_job(job_id)
        if not job or not describe_job(job)["has_media"]:
            raise HTTPException(status_code=404, detail="The video is no longer on the server")
        path = uploads.locate(job.source_uri)
        return FileResponse(
            path,
            media_type=VIDEO_MEDIA_TYPES.get(path.suffix.lower(), "application/octet-stream"),
            headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-cache"},
        )

    @app.get("/v1/jobs/{job_id}/artifacts", tags=["Jobs"])
    async def list_job_artifacts(job_id: str, actor: Actor = Depends(require("read:jobs"))):
        get_own_job(job_id, actor)
        artifacts = artifact_repo.list_by_job(job_id)
        return [a.to_dict() for a in artifacts]

    def write_with_speakers(job_id: str, kind: str) -> Optional[str]:
        """The transcript with the names of the speakers, or None when they are not known."""
        found = speakers.describe(job_id)
        artifact = next((a for a in artifact_repo.list_by_job(job_id) if a.artifact_type == ArtifactType.SEGMENTS_JSON), None)
        path = library.find(artifact) if artifact else None
        if not found["people"] or not path or not path.is_file() or kind not in ("txt", "srt", "vtt", "json"):
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        if len(data["segments"]) != len(found["lines"]):
            return None
        names = {p["id"]: p["name"] for p in found["people"]}
        return export_with_speakers(kind, data, [names.get(person) for person in found["lines"]])

    @app.get("/v1/jobs/{job_id}/artifacts/{artifact_id}/content", tags=["Jobs"])
    def download_artifact(
        job_id: str,
        artifact_id: str,
        speakers_named: bool = Query(False, alias="speakers", description="Write who speaks, where that is known"),
        actor: Actor = Depends(require("read:jobs")),
    ):
        """Download one of the job's files."""
        job = get_own_job(job_id, actor)
        artifact = next((a for a in artifact_repo.list_by_job(job_id) if a.id == artifact_id), None)
        if not artifact or artifact.artifact_type not in ARTIFACT_DOWNLOADS:
            raise HTTPException(status_code=404, detail=f"Artifact {artifact_id} not found")
        path = library.find(artifact)
        if not path or not path.is_file():
            raise HTTPException(status_code=404, detail="The file is no longer on the server")
        ending, media_type = ARTIFACT_DOWNLOADS[artifact.artifact_type]
        name = sanitize_filename(job.metadata.get("title") or path.name.split(".")[0])
        labelled = write_with_speakers(job_id, ending[1:]) if speakers_named else None
        if labelled is not None:
            return Response(labelled, media_type=media_type, headers={
                "Content-Disposition": f"attachment; filename*=utf-8''{quote(name + ending)}", "X-Content-Type-Options": "nosniff",
            })
        return FileResponse(
            path, media_type=media_type, filename=f"{name}{ending}", headers={"X-Content-Type-Options": "nosniff"}
        )

    # 5. Search. Not async, because a search reads the database and can load a model
    # 4b. Who speaks. Not async, because reading and changing the labels waits for the database
    def describe_speakers(job: Job, actor: Actor) -> Dict[str, Any]:
        return {
            "model": speakers.model_state.value,
            "downloaded": round(speakers.downloaded, 3),
            "can_edit": "create:jobs" in TenantAuthorizer.ROLE_PERMISSIONS[actor.role],
            "has_sound": speakers.video_of(job.source_uri) is not None,
            **speakers.describe(job.id),
        }

    @app.get("/v1/jobs/{job_id}/speakers", tags=["Speakers"])
    def get_speakers(job_id: str, actor: Actor = Depends(require("read:jobs"))):
        """
        Who speaks in a video. "state" is none, waiting, listening, done or failed. "lines" has the number of the
        person for each segment of the transcript, or null where no clear voice was heard.
        """
        return describe_speakers(get_own_job(job_id, actor), actor)

    @app.post("/v1/jobs/{job_id}/speakers", status_code=status.HTTP_202_ACCEPTED, tags=["Speakers"])
    def find_speakers(job_id: str, actor: Actor = Depends(require("create:jobs"))):
        """Find out who speaks, in the background. Downloads the free models first if needed, about 95 MB and only once."""
        job = get_own_job(job_id, actor)
        if speakers.model_state == SearchModelState.UNSUPPORTED:
            raise HTTPException(status_code=409, detail='The server needs: pip install "textora-engine[stt]"')
        if not speakers.running:
            raise HTTPException(status_code=409, detail="This server does not process videos")
        if job.state != JobState.COMPLETED or not speakers.video_of(job.source_uri):
            raise HTTPException(status_code=409, detail="This needs a finished video whose file is on the server")
        speakers.request_model()
        speakers.request(job_id)
        return describe_speakers(job, actor)

    @app.patch("/v1/jobs/{job_id}/speakers", tags=["Speakers"])
    def update_speakers(job_id: str, req: UpdateSpeakersRequest, actor: Actor = Depends(require("create:jobs"))):
        """Name a person, or correct who says some lines. Two people who get the same name become one."""
        job = get_own_job(job_id, actor)
        if req.lines is not None:
            changed = speakers.assign(job_id, *req.lines, req.person)
        else:
            changed = isinstance(req.person, int) and speakers.rename(job_id, req.person, req.name)
        if not changed:
            raise HTTPException(status_code=422, detail="There is no such person or line in this video")
        return describe_speakers(job, actor)

    @app.delete("/v1/jobs/{job_id}/speakers", status_code=status.HTTP_204_NO_CONTENT, tags=["Speakers"])
    def forget_speakers(job_id: str, actor: Actor = Depends(require("create:jobs"))):
        """Stop finding out who speaks, or remove the labels with their names."""
        get_own_job(job_id, actor)
        speakers.forget(job_id)

    def with_job(result: Dict[str, Any], actor: Actor) -> Dict[str, Any]:
        return {**result, "job": describe_job(get_own_job(result.pop("job_id"), actor))}

    @app.get("/v1/search", tags=["Search"])
    def search_videos(
        q: str = Query(..., min_length=1, max_length=200),
        mode: Literal["words", "meaning"] = "words",
        job_id: Optional[str] = Query(None, description="Return all moments of this one video. Only for words"),
        limit: int = Query(20, ge=1, le=100),
        offset: int = Query(0, ge=0),
        actor: Actor = Depends(require("read:jobs")),
    ):
        """
        Find where something was said in all videos of your organization.
        "words" finds videos in which every word is said close together. Words in double quotes must follow
        each other. "meaning" finds moments that say something similar in other words or another language.
        """
        if not indexer.running:
            indexer.index_words()
        if mode == "meaning":
            if not indexer.running:
                indexer.update()
            return {"query": q, "moments": [with_job(m, actor) for m in search.by_meaning(actor.org_id, q)]}
        found = search.by_words(actor.org_id, q, limit=limit, offset=offset, job_id=job_id)
        for video in found["videos"]:
            for moment in video["moments"]:
                del moment["job_id"], moment["complete"]
        return {**found, "videos": [with_job(v, actor) for v in found["videos"]]}

    @app.get("/v1/search/status", tags=["Search"])
    def get_search_status(actor: Actor = Depends(require("read:jobs"))):
        """How much of the text can be searched, and whether search by meaning is ready."""
        return {
            "model": indexer.model_state.value,
            "can_download": "create:jobs" in TenantAuthorizer.ROLE_PERMISSIONS[actor.role],
            **indexer.progress(actor.org_id),
        }

    @app.post("/v1/search/model", status_code=status.HTTP_202_ACCEPTED, tags=["Search"])
    def download_search_model(actor: Actor = Depends(require("create:jobs"))):
        """Download the free model for search by meaning, about 135 MB. It is needed only once."""
        if indexer.model_state == SearchModelState.UNSUPPORTED:
            raise HTTPException(status_code=409, detail='The server needs: pip install "textora-engine[stt]"')
        if not indexer.running:
            raise HTTPException(status_code=409, detail="Run on the server: textora-engine models download search")
        indexer.request_model()
        return {"model": indexer.model_state.value}

    @app.get("/v1/jobs/{job_id}/repeats", tags=["Search"])
    def find_repeats(job_id: str, actor: Actor = Depends(require("read:jobs"))):
        """
        Find the sentences of a video that were also said in your other videos. The rest is likely new.
        "from" and "to" count the characters of the text without its spaces. "ready" is false until the video
        is compared, and "waiting" counts the other videos that are not compared yet.
        """
        get_own_job(job_id, actor)
        if not indexer.running:
            indexer.update()
        found = repeats.find(actor.org_id, job_id)
        others = dict.fromkeys(r["also"]["job_id"] for r in found["repeats"])
        return {
            **found,
            "model": indexer.model_state.value,
            "can_download": "create:jobs" in TenantAuthorizer.ROLE_PERMISSIONS[actor.role],
            "videos": [describe_job(get_own_job(other, actor)) for other in others],
        }

    @app.get("/v1/learning-path", tags=["Search"])
    def get_learning_path(actor: Actor = Depends(require("read:jobs"))):
        """
        Put your videos in the order to watch them. A path is ordered "by" the "numbers" in the titles of a series,
        or by the "speech" that refers to an earlier or later video. The reasons of a video name the videos to
        watch before it, with the words and the moment that say so. Videos without such a sign are "unplaced",
        and "waiting" counts the videos whose text is not read yet.
        """
        if not indexer.running:
            indexer.index_words()
        found = learning_path.find(actor.org_id)
        listed = [s["job_id"] for p in found["paths"] for s in p["videos"]] + found["unplaced"]
        # A video can be deleted while this is worked out
        jobs = {job.id: describe_job(job) for job in map(job_repo.get_job, listed) if job}
        return {**found, "videos": list(jobs.values())}

    def stream_events(events: Iterator[Dict[str, Any]], stop: threading.Event) -> StreamingResponse:
        """Send events as JSON lines while a model on this computer works on them."""

        async def lines() -> AsyncIterator[str]:
            try:
                # Abandoned when the client leaves, so that the model is told to stop right away
                while event := await to_thread.run_sync(next, events, None, abandon_on_cancel=True):
                    yield json.dumps(event, ensure_ascii=False) + "\n"
            finally:
                stop.set()
                with contextlib.suppress(ValueError):
                    # ValueError means that it is still busy in its thread. It ends there by itself
                    events.close()

        return StreamingResponse(lines(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})

    # 6. Questions. Not async, because the answer is written by a model on this computer
    @app.post("/v1/ask", tags=["Ask"])
    def ask_videos(payload: AskRequest, actor: Actor = Depends(require("read:jobs"))):
        """
        Answer a question from what was said in your videos. Each sentence has the moment it comes from.
        When the videos do not answer it, "found" is false and there are no sentences.
        """
        if payload.job_id:
            get_own_job(payload.job_id, actor)
        for state, name in ((indexer.model_state, "search"), (ask.model_state, "answers")):
            if state.value != "ready":
                raise HTTPException(
                    status_code=409, detail=f"Answers need a model. Run on the server: textora-engine models download {name}"
                )
        if not indexer.running:
            indexer.update()

        stop = threading.Event()

        def events() -> Iterator[Dict[str, Any]]:
            for event in ask.answer(actor.org_id, payload.question, payload.job_id, stop):
                yield with_job(event, actor) if event["type"] == "sentence" else event

        if payload.stream:
            return stream_events(events(), stop)
        answer = list(events())
        return {
            "question": payload.question,
            "found": answer[-1]["found"],
            "reason": answer[-1]["reason"],
            "sentences": [{k: v for k, v in event.items() if k != "type"} for event in answer if event["type"] == "sentence"],
        }

    @app.post("/v1/then-vs-now", tags=["Ask"])
    def compare_then_and_now(payload: ThenVsNowRequest, actor: Actor = Depends(require("read:jobs"))):
        """
        Show what was said about a topic over time, oldest first, and which later sentences seem to go against an
        earlier one. "changes" names two moments by their place in the list. "reason" says why nothing was compared:
        "not_found", "dates" when no two videos have different dates, "people" when all pairs are from people with
        different names, "long" when the sentences are too long to compare, or "model" when the answer model is not ready.
        """
        if indexer.model_state != SearchModelState.READY:
            raise HTTPException(
                status_code=409, detail="This needs a model. Run on the server: textora-engine models download search answers"
            )
        if not indexer.running:
            indexer.update()

        stop = threading.Event()

        def events() -> Iterator[Dict[str, Any]]:
            for event in changes.find(actor.org_id, payload.topic, stop):
                if event["type"] == "moments":
                    # A video can be deleted while this is worked out
                    ids = dict.fromkeys(m["job_id"] for m in event["moments"])
                    event["videos"] = [describe_job(job) for job in map(job_repo.get_job, ids) if job]
                yield event

        if payload.stream:
            return stream_events(events(), stop)
        found = list(events())
        return {
            "topic": payload.topic,
            "moments": found[0]["moments"],
            "videos": found[0]["videos"],
            "changes": [{"before": e["before"], "after": e["after"]} for e in found if e["type"] == "change"],
            "compared": found[-1]["compared"],
            "reason": found[-1]["reason"],
        }

    @app.get("/v1/ask/status", tags=["Ask"])
    def get_ask_status(actor: Actor = Depends(require("read:jobs"))):
        """Whether the models that answers need are ready. "downloaded" goes from 0 to 1."""
        return {
            "model": ask.model_state.value,
            "search_model": indexer.model_state.value,
            "downloaded": round(ask.downloaded, 3),
            "can_download": "create:jobs" in TenantAuthorizer.ROLE_PERMISSIONS[actor.role],
            **indexer.progress(actor.org_id),
        }

    @app.post("/v1/ask/model", status_code=status.HTTP_202_ACCEPTED, tags=["Ask"])
    def download_answer_model(actor: Actor = Depends(require("create:jobs"))):
        """Download the free models that answers need, about 1.7 GB, and 135 MB for search. It is needed only once."""
        if AnswerModelState.UNSUPPORTED == ask.model_state or SearchModelState.UNSUPPORTED == indexer.model_state:
            raise HTTPException(status_code=409, detail='The server needs: pip install "textora-engine[stt]"')
        if not indexer.running:
            raise HTTPException(status_code=409, detail="Run on the server: textora-engine models download search answers")
        indexer.request_model()
        ask.request_model()
        return {"model": ask.model_state.value, "search_model": indexer.model_state.value}

    # 7. Datasets & Versions
    @app.get("/v1/datasets", tags=["Datasets"])
    async def list_datasets(actor: Actor = Depends(require("read:datasets"))):
        return [{"dataset_id": "default", "name": "Default Dataset"}]

    @app.get("/v1/datasets/{dataset_id}/versions", tags=["Datasets"])
    async def list_dataset_versions(dataset_id: str, actor: Actor = Depends(require("read:datasets"))):
        versions = version_mgr.list_versions(dataset_dir)
        return versions

    @app.post("/v1/datasets/{dataset_id}/versions", status_code=status.HTTP_201_CREATED, tags=["Datasets"])
    async def create_dataset_version(
        dataset_id: str,
        req: CreateVersionRequest,
        actor: Actor = Depends(require("manage:datasets")),
    ):
        try:
            ver = version_mgr.create_version(
                output_dir=dataset_dir,
                version_tag=req.version_tag,
                dataset_name=req.dataset_name,
            )
            return ver.to_dict()
        except ValueError as e:
            raise HTTPException(status_code=409, detail=str(e))
        except FileNotFoundError as e:
            raise HTTPException(status_code=404, detail=str(e))

    # 8. Web app. Mounted last, so that it cannot hide an API path
    if web_dir:
        app.mount("/", WebAppFiles(directory=web_dir, html=True), name="web")

    return app
