-- Who speaks in a video. One row for each video for which someone asked. state is waiting, listening, done or failed.
-- lines_json has [seconds, end, person] for each spoken line, where person is a number, or null when it is not known.
-- names_json has the names people gave to these numbers
CREATE TABLE speaker_labels (
    job_id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    progress REAL,
    lines_json TEXT NOT NULL DEFAULT '[]',
    names_json TEXT NOT NULL DEFAULT '{}',
    requested_at TEXT NOT NULL,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);
