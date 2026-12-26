# Commands, API and Python client

The commands need `pip install "textora-engine[app]"`, or at least the add-ons `server` and `stt`. How to use the web app is in [Using Textora](guide.md).

## CLI Reference

Textora Engine exposes 16 CLI commands, and the groups `keys` and `models`, under `textora-engine` (or the alias `textora`).

```bash
textora-engine [COMMAND] [OPTIONS]
```

| Command | Purpose | Primary Options | Example |
|:---|:---|:---|:---|
| `extract` | Ingest and process videos into clean dataset files. | `-o`, `-l`, `--stt-model`, `--multimodal`, `--export-srt` | `textora-engine extract https://youtu.be/dQw4w9WgXcQ -o ./data` |
| `preview` | Inspect discovered sources without downloading or transcribing. | `-f`, `-p`, `-s`, `--json` | `textora-engine preview -p "https://youtube.com/playlist?list=..."` |
| `validate` | Perform cryptographic disk checksum audit against `manifest.json`. | *(Target directory argument)* | `textora-engine validate ./data` |
| `health` | Run an executive dataset health check and render a scorecard. | *(Target directory argument)* | `textora-engine health ./data` |
| `report` | Generate a self-contained, interactive HTML audit dashboard. | `--output-file` | `textora-engine report ./data` |
| `stats` | Display aggregate metrics (words, chars, durations, frames). | *(Target directory argument)* | `textora-engine stats ./data` |
| `retry` | Target and re-process previously failed items in `.state/failed.json`. | `--config`, `--profile`, `-v` | `textora-engine retry ./data` |
| `doctor` | Inspect runtime environment, FFmpeg, Whisper, and permissions. | *(None)* | `textora-engine doctor` |
| `repair` | Non-destructively rebuild missing manifests and unindexed files. | *(Target directory argument)* | `textora-engine repair ./data` |
| `version` | Create or list immutable dataset release snapshots. | `action` (`create`/`list`), `--version-tag` | `textora-engine version create ./data --version-tag v1.0.0` |
| `search` | Find where something was said in all videos processed by the server. | `--meaning`, `--limit`, `-o` | `textora-engine search "next hop" -o ./output` |
| `ask` | Answer a question from what was said in the videos, with the moments. | `-o` | `textora-engine ask "why is the next hop important?" -o ./output` |
| `learning-path` | Show in which order to watch the videos, and why. | `-o` | `textora-engine learning-path -o ./output` |
| `then-vs-now` | Show what was said about a topic over time, and what seems to have changed. | `-o` | `textora-engine then-vs-now remote work -o ./output` |
| `app` | Open Textora in the browser, for yourself on this computer. | `--output`, `--port`, `--phone`, `--no-browser` | `textora app` |
| `serve` | Launch the Textora Engine HTTP REST API server. | `--host`, `--port`, `--output`, `--db-path` | `textora-engine serve --port 8000` |

### Key CLI Examples

```bash
# 1. Extract from YouTube with companion subtitle and JSON formats
textora-engine extract https://www.youtube.com/watch?v=dQw4w9WgXcQ \
  --output ./my_dataset --export-srt --export-vtt --export-json

# 2. Extract from a batch inventory file using configuration profiles
textora-engine extract --file sources.txt --output ./my_dataset --profile high-quality

# 3. Multimodal extraction with 10-second interval frame sampling
textora-engine extract ./lecture.mp4 --output ./multimodal_data \
  --multimodal --frame-interval 10.0 --export-multimodal-md --export-multimodal-json

# 4. Audit dataset integrity and render HTML dashboard
textora-engine validate ./my_dataset
textora-engine report ./my_dataset

# 5. Snapshot dataset into an immutable release
textora-engine version create ./my_dataset --version-tag v1.0.0 --message "Initial release"

# 6. Launch platform API server
textora-engine serve --host 127.0.0.1 --port 8000 --output ./my_dataset
```

## REST API

Textora Engine includes a production-grade FastAPI application (`/v1/...`) with request ID tracing, security middleware, and structured error schemas.

### Starting the Server

```bash
textora-engine serve --host 127.0.0.1 --port 8000 --output ./output_data
```

The server also runs a background worker that processes submitted jobs. Use `--no-worker` to only accept and queue them.

### Authentication

Every endpoint except health, readiness, and metrics needs an API key. Create one for the same `--output` directory as the server. The key is shown only once:

```bash
textora-engine keys create --org acme --role member --output ./output_data
textora-engine keys list --output ./output_data
textora-engine keys revoke <key_id> --output ./output_data
```

| Role | Can do |
|:---|:---|
| `viewer` | Read jobs, projects, and datasets |
| `member` | Also submit, cancel, and delete jobs |
| `admin`, `owner` | Also create projects and dataset versions |

The key decides which organization a request belongs to. For local development, `serve --no-auth` turns keys off, but only on a loopback host.

### Local Videos

Clients can submit YouTube URLs and uploaded files. To let them also submit videos stored on the server, name the directory with `serve --media-dir ./videos`. Files outside it are refused.

### API Endpoints

#### System & Health
- `GET /v1/health`: Basic liveness check.
- `GET /v1/readiness`: Deep readiness check auditing database connection, storage access, FFmpeg availability, and queue depth.
- `GET /v1/metrics`: Returns operational Prometheus-compatible metrics snapshots (API requests, queue depths, latencies).

#### Projects
- `POST /v1/projects`: Create a project boundary.
- `GET /v1/projects`: List projects within the authenticated organization.

#### Jobs (Asynchronous & Idempotent)
- `POST /v1/uploads?filename=talk.mp4`: Send a video file as the request body (up to 1 GB). Use the returned `upload_id` as the `source_uri` of a job.
- `GET /v1/jobs`: List your organization's jobs, newest first (`limit`, `offset`).
- `POST /v1/jobs`: Submit a video for asynchronous processing.
  - Headers: `X-API-Key` or `Authorization: Bearer <key>`, `Idempotency-Key` *(optional, unique within your organization)*. `X-Org-ID` is only used with `--no-auth`.
  - Body parameters: `source_uri`, `project_id`, `language`, `transcript_source`, `stt_model`, `multimodal`, `frame_interval_seconds`, `priority`.
- `GET /v1/jobs/{job_id}`: Retrieve job status, stage, `progress` (0 to 1, or null when it is not known), attempt counts, and metadata.
- `POST /v1/jobs/{job_id}/cancel`: Cancel a queued or running job. Speech recognition stops at the next segment.
- `PATCH /v1/jobs/{job_id}`: Say when the video was made, for example `{"date": "2024-05-31"}`, `"2024-05"` or `"2024"`. `null` takes it back.
- `DELETE /v1/jobs/{job_id}`: Permanently delete a finished job, its files, and its uploaded video. Files that another job also uses are kept.
- `POST /v1/jobs/{job_id}/media-link`: Get a temporary link that plays the uploaded video.
- `GET /v1/jobs/{job_id}/artifacts`: List verified artifacts registered to this job.
- `GET /v1/jobs/{job_id}/artifacts/{artifact_id}/content`: Download one of them. Add `?speakers=true` to write who speaks, where that is known.

#### Speakers
- `POST /v1/jobs/{job_id}/speakers`: Find out who speaks in an uploaded video, in the background. The first time, the server also downloads the free models (about 95 MB).
- `GET /v1/jobs/{job_id}/speakers`: The state, the people, and for each segment of the transcript the number of the person who says it, or `null`.
- `PATCH /v1/jobs/{job_id}/speakers`: Name a person with `{"person": 0, "name": "Asha"}`, or correct the first to the last of some segments with `{"lines": [4, 6], "person": 1}`. `"person": "new"` adds someone.
- `DELETE /v1/jobs/{job_id}/speakers`: Stop finding out who speaks, or remove the labels and names.

#### Search
- `GET /v1/search?q=next+hop`: Find the videos in which these words are said, with their moments (`limit`, `offset`). Add `job_id` for all moments of one video.
- `GET /v1/search?q=lost+data&mode=meaning`: Find moments that say something similar, closest first.
- `GET /v1/jobs/{job_id}/repeats`: Find the sentences of a video that your other videos also say, each with its moment there.
- `GET /v1/learning-path`: Your videos in the order to watch them, with the quotes that say why, and the videos for which no order was found.
- `GET /v1/search/status`: How much of the text can be searched, and whether the model for search by meaning is ready.
- `POST /v1/search/model`: Download that model in the background.

#### Ask
- `POST /v1/ask`: Answer a question from the videos, for example `{"question": "Why is the next hop important?"}`. Add `job_id` to use one video, or `"stream": true` to get the answer sentence by sentence as JSON lines.
- `POST /v1/then-vs-now`: What was said about a topic, oldest first, and which moments seem to go against earlier ones, for example `{"topic": "remote work"}`. Add `"stream": true` to get each step as a JSON line.
- `GET /v1/ask/status`: Whether the models for answers are ready, and how far their download is.
- `POST /v1/ask/model`: Download those models in the background.

#### Datasets & Versions
- `GET /v1/datasets`: List managed datasets.
- `GET /v1/datasets/{dataset_id}/versions`: List immutable version snapshots.
- `POST /v1/datasets/{dataset_id}/versions`: Create an immutable version release snapshot (`v1.0.0`).

### Example Request & Response

```bash
# Submit an asynchronous video processing job
curl -X POST http://127.0.0.1:8000/v1/jobs \
  -H "Content-Type: application/json" \
  -H "X-API-Key: $TEXTORA_API_KEY" \
  -H "Idempotency-Key: ingest_run_001" \
  -d '{
    "source_uri": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "language": "en",
    "multimodal": true,
    "frame_interval_seconds": 10.0
  }'
```

Response (`202 Accepted`):
```json
{
  "job": {
    "id": "job_3f4e2a1b9c0d",
    "org_id": "default_org",
    "project_id": "default_project",
    "source_uri": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "state": "QUEUED",
    "priority": 0,
    "created_at": "2026-09-10T12:00:00Z"
  },
  "is_new": true,
  "message": "Job enqueued for processing"
}
```

## Python SDK

Textora Engine provides a lightweight, zero-dependency Python client (`TextoraClient`) built entirely on standard library primitives (`urllib.request`).

```python
from textora_engine.sdk import TextoraClient, TextoraAPIError

# Initialize client
client = TextoraClient(base_url="http://127.0.0.1:8000", api_key="tx_live_...")

try:
    # 1. Verify service readiness
    ready_status = client.readiness()
    print("Cluster Status:", ready_status["status"])

    # 2. Submit an idempotent video processing job
    submission = client.jobs.create(
        source_uri="https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        language="en",
        multimodal=True,
        frame_interval_seconds=15.0,
        idempotency_key="batch_item_101",
    )
    job_id = submission["job"]["id"]
    print(f"Submitted Job ID: {job_id} (Is New: {submission['is_new']})")

    # 3. Poll job status
    job_info = client.jobs.get(job_id)
    print(f"Current State: {job_info['state']}")

    # 4. List produced artifacts once completed
    if job_info["state"] == "COMPLETED":
        artifacts = client.jobs.list_artifacts(job_id)
        for art in artifacts:
            print(f"Artifact: {art['artifact_type']} -> {art['storage_path']}")

    # 5. Find where something was said in all videos
    for video in client.search.words("next hop")["videos"]:
        print(video["job"]["metadata"].get("title"), video["starts"])

    # What does this video say that other videos also say?
    for repeat in client.jobs.repeats(job_id)["repeats"]:
        print(repeat["start"], repeat["text"], repeat["also"]["start"])

    # 6. List the videos in the order to watch them
    path = client.learning_path()
    titles = {video["id"]: video["metadata"].get("title") for video in path["videos"]}
    for series in path["paths"]:
        print(series["name"], [titles[video["job_id"]] for video in series["videos"]])

    # 7. Ask a question. Each sentence of the answer has its video and its second
    for sentence in client.ask("Why is the next hop important?")["sentences"]:
        print(sentence["text"], sentence["job"]["id"], sentence["start"])

    # 8. See what seems to have changed over time
    found = client.then_vs_now("remote work")
    for change in found["changes"]:
        before, after = found["moments"][change["before"]], found["moments"][change["after"]]
        print(before["date"], before["text"], "->", after["date"], after["text"])

except TextoraAPIError as e:
    print(f"API Error [{e.status_code}] ({e.error_code}): {e.message}")
    print(f"Request ID: {e.request_id}")
```
