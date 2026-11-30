-- Control-plane schema (hosted mode). Stores credentials and links, never issue content.
CREATE TABLE workspaces (
	linear_org_id TEXT PRIMARY KEY,
	app_token_enc TEXT NOT NULL,
	refresh_token_enc TEXT,
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE installations (
	github_installation_id INTEGER NOT NULL,
	repo TEXT NOT NULL,
	PRIMARY KEY (github_installation_id, repo)
);
CREATE TABLE links (
	linear_org_id TEXT NOT NULL REFERENCES workspaces(linear_org_id) ON DELETE CASCADE,
	linear_team_id TEXT NOT NULL,
	linear_project_id TEXT NOT NULL DEFAULT '',
	repo TEXT NOT NULL,
	PRIMARY KEY (linear_org_id, linear_team_id, linear_project_id)
);
CREATE TABLE sessions (
	linear_issue_id TEXT PRIMARY KEY,
	repo TEXT NOT NULL,
	tracking_issue INTEGER,
	agent_session_id TEXT
);
CREATE TABLE events (
	delivery_id TEXT PRIMARY KEY,
	received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
