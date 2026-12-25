-- Run traces (specs/run-traces.md): one `traces` row per stage run, with its totals, and its `spans`
-- (the stage, its turns, tool calls and subagents). The runner redacts and posts them
-- (`POST /runner/spans`). The full transcript is in R2 (binding TRACES), at
-- `traces/<owner>/<name>/<trace id>.jsonl.gz`. The watchdog's cron deletes both after TRACE_RETENTION_DAYS.
CREATE TABLE traces (
	id TEXT PRIMARY KEY,            -- UUID made by the runner
	repo TEXT NOT NULL,             -- lowercased, from the OIDC token
	issue INTEGER NOT NULL,
	run_id TEXT NOT NULL,           -- Actions run, from the OIDC token
	stage TEXT NOT NULL,
	model TEXT NOT NULL,
	status TEXT NOT NULL,           -- ok | failed | interrupted
	started_at INTEGER NOT NULL,    -- epoch ms
	duration_ms INTEGER NOT NULL,
	input_tokens INTEGER,
	cache_read_tokens INTEGER,
	cache_write_tokens INTEGER,
	output_tokens INTEGER,
	cost_usd REAL,
	other_cost_usd REAL,            -- requests that belong to no turn
	spans_dropped INTEGER NOT NULL DEFAULT 0,
	transcript_bytes INTEGER,       -- compressed size; NULL when R2 holds no transcript
	created_at INTEGER NOT NULL     -- the relay's clock; retention counts from here
);
CREATE INDEX traces_task ON traces (repo, issue, started_at);
CREATE INDEX traces_run ON traces (repo, run_id, stage);
CREATE INDEX traces_created ON traces (created_at);

CREATE TABLE spans (
	trace_id TEXT NOT NULL,
	seq INTEGER NOT NULL,           -- order in the trace; 0 is the stage
	parent INTEGER,                 -- the parent's seq
	type TEXT NOT NULL,             -- stage | turn | tool | subagent
	name TEXT NOT NULL,
	ref TEXT,                       -- message ID or tool_use ID
	started_at INTEGER NOT NULL,
	duration_ms INTEGER NOT NULL,
	model TEXT,
	input_tokens INTEGER,
	cache_read_tokens INTEGER,
	cache_write_tokens INTEGER,
	output_tokens INTEGER,
	cost_usd REAL,
	error INTEGER NOT NULL DEFAULT 0,
	input_preview TEXT,
	output_preview TEXT,
	lines TEXT NOT NULL,            -- JSON array: the transcript lines that hold its content
	PRIMARY KEY (trace_id, seq)
) WITHOUT ROWID;

-- The step's trace, which may be missing (a failed upload) or already deleted.
ALTER TABLE steps ADD COLUMN trace_id TEXT;
