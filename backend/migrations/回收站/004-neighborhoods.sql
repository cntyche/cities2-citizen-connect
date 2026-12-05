CREATE TABLE IF NOT EXISTS collector_scans (
  id TEXT PRIMARY KEY, timeline_id TEXT NOT NULL, session_id TEXT NOT NULL,
  domain TEXT NOT NULL, total INTEGER NOT NULL, processed INTEGER NOT NULL,
  complete INTEGER NOT NULL, frame_start INTEGER NOT NULL, frame_end INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scans_domain ON collector_scans(timeline_id,domain,frame_end);
CREATE INDEX IF NOT EXISTS links_to ON subject_links(to_id,relation_type,valid_from,valid_to,from_id);
CREATE INDEX IF NOT EXISTS snapshots_capture ON subject_snapshots(capture_id,subject_id);
CREATE INDEX IF NOT EXISTS events_recent ON city_events(timeline_id,detected_frame);
CREATE TABLE IF NOT EXISTS rental_observations (
  scan_id TEXT NOT NULL, building_id TEXT NOT NULL, tenant_id TEXT NOT NULL, observed_frame INTEGER NOT NULL,
  PRIMARY KEY(scan_id,building_id,tenant_id)
);
