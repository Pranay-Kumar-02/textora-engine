-- The sentences of a video with their vectors, to find what was also said in other videos. One row for each
-- video, because they are always read together. statements_json has [seconds, end, from, to, text] for each
-- sentence, where from and to count the characters of the video's text without its spaces
CREATE TABLE search_statements (
    video_id INTEGER PRIMARY KEY,
    model TEXT NOT NULL,
    statements_json TEXT NOT NULL,
    vectors BLOB NOT NULL,
    FOREIGN KEY (video_id) REFERENCES search_videos(id) ON DELETE CASCADE
);
