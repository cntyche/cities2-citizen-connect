CREATE TABLE IF NOT EXISTS subject_states (id INTEGER PRIMARY KEY, subject_id TEXT NOT NULL REFERENCES subjects(id), data_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS states_subject ON subject_states(subject_id,id);
CREATE VIEW IF NOT EXISTS observed_snapshots AS
SELECT ss.rowid AS rowid,ss.id,ss.capture_id,ss.subject_id,ss.observed_frame,ss.game_date,
CASE WHEN st.id IS NULL THEN ss.data_json ELSE json_remove(json_patch(st.data_json,ss.data_json),'$.stateRef') END AS data_json
FROM subject_snapshots ss LEFT JOIN subject_states st ON st.id=json_extract(ss.data_json,'$.stateRef');
CREATE TABLE IF NOT EXISTS sampling_memberships (scan_id TEXT NOT NULL,subject_id TEXT NOT NULL,metadata_json TEXT NOT NULL,PRIMARY KEY(scan_id,subject_id));
CREATE TABLE IF NOT EXISTS capture_archives (capture_id TEXT PRIMARY KEY REFERENCES captures(capture_key),path TEXT NOT NULL,archived_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS database_archives (id TEXT PRIMARY KEY,path TEXT NOT NULL,created_at TEXT NOT NULL,summary_json TEXT NOT NULL);
