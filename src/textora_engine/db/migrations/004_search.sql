-- One row for each video whose text is in the search index. IDs are never reused, so that a change can be
-- noticed. vector_model names the model once all passages of the video have their vectors
CREATE TABLE search_videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL UNIQUE,
    duration REAL NOT NULL,
    passages INTEGER NOT NULL,
    vector_model TEXT,
    indexed_at TEXT NOT NULL,
    FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
);

-- A few spoken lines each. own_words is how many of its indexed words are its own. The rest are the first
-- words of the next passage, so that a phrase which runs from one passage into the next is found too
CREATE TABLE search_passages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL,
    text TEXT NOT NULL,
    lines_json TEXT NOT NULL,
    own_words INTEGER NOT NULL,
    FOREIGN KEY (video_id) REFERENCES search_videos(id) ON DELETE CASCADE
);
CREATE INDEX idx_search_passages_video ON search_passages(video_id);

-- Kept apart from the text, because they are larger than it
CREATE TABLE search_vectors (
    passage_id INTEGER PRIMARY KEY,
    model TEXT NOT NULL,
    vector BLOB NOT NULL,
    FOREIGN KEY (passage_id) REFERENCES search_passages(id) ON DELETE CASCADE
);

-- The words are prepared by textora_engine.search.text, so marks that belong to letters must not split them
CREATE VIRTUAL TABLE search_words USING fts5(
    words,
    tokenize = "unicode61 remove_diacritics 0 categories 'L* M* N* Co'"
);
CREATE TRIGGER search_passages_deleted AFTER DELETE ON search_passages BEGIN
    DELETE FROM search_words WHERE rowid = old.id;
END;
