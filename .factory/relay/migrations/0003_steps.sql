-- Step traces: one row per finished run of a stage, posted by the runner (`POST /runner/trace`).
-- `repo` is the calling repository from the OIDC token, lowercased; `issue` its tracking issue.
CREATE TABLE steps (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	repo TEXT NOT NULL,
	issue INTEGER NOT NULL,
	linear TEXT,
	stage TEXT NOT NULL,
	run_url TEXT NOT NULL,
	preset TEXT NOT NULL,
	worker TEXT NOT NULL,
	model TEXT NOT NULL,
	effort TEXT,
	budget_usd REAL,
	cost_usd REAL NOT NULL,
	started_at TEXT NOT NULL,
	duration_ms INTEGER NOT NULL,
	result TEXT NOT NULL,
	questions INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX steps_repo_issue ON steps (repo, issue);
