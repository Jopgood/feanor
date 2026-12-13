-- The activity log (specs/observability.md): one row for each thing Feanor does or refuses to do,
-- written by `log()` in src/log.ts and read by `GET /api/activity`. Messages come from templates
-- and never quote outside input; `data` is small JSON checked against its kind's schema
-- (src/types/activity.ts). The integration columns name no integration: Linear fills them with
-- its workspace, issue identifier and agent session, and another integration fills the same four.
CREATE TABLE activity (
	id TEXT PRIMARY KEY,          -- time-sortable (ULID), so ties on `at` still page in order
	at INTEGER NOT NULL,          -- epoch ms; the cursor
	level TEXT NOT NULL,          -- debug | info | warn | error
	source TEXT NOT NULL,         -- what wrote the row: an integration (linear, github), console, runner, relay or watchdog
	kind TEXT NOT NULL,           -- e.g. webhook.received, dispatch.sent, run.finished, gate.blocked
	outcome TEXT NOT NULL,        -- ok | skipped | blocked | failed | stopped
	integration TEXT,             -- where the task came from: linear | github | console | ...
	account TEXT,                 -- the integration's account (a Linear workspace), for rows with no repository yet
	external_ref TEXT,            -- the task's ID there, e.g. JOP-121
	external_session TEXT,        -- the integration's conversation, e.g. a Linear agent session
	repo TEXT,                    -- lowercased owner/name
	issue INTEGER,                -- tracking issue
	run_id TEXT,                  -- Actions run ID
	stage TEXT,
	delivery_id TEXT,             -- webhook delivery, joins `events`
	duration_ms INTEGER,
	cost_usd REAL,
	message TEXT NOT NULL,        -- from a template, at most 300 characters
	data TEXT                     -- small JSON per kind (status codes, counts), at most 2 KB
);
CREATE INDEX activity_at ON activity (at);
CREATE INDEX activity_task ON activity (repo, issue, at);
CREATE INDEX activity_run ON activity (run_id);
CREATE INDEX activity_open ON activity (kind, at); -- the watchdog's lookups
