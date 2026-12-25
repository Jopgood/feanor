-- Integrations (specs/integrations.md): where tasks come from and where Feanor answers, in tables that
-- name no integration. `connections` replaces `workspaces`, `routes` replaces `links` and `task_origins`
-- replaces `sessions`; `step_tasks` is new. Every row is copied across.
CREATE TABLE connections (
	id TEXT PRIMARY KEY,            -- `<integration>:<account>` (connectionId in src/data/connections.ts)
	integration TEXT NOT NULL,      -- linear | ...
	account TEXT NOT NULL,          -- the integration's own account, such as a Linear workspace's ID
	secret_enc TEXT NOT NULL,       -- the access token, encrypted
	refresh_enc TEXT,               -- the refresh token, encrypted
	bot_user_id TEXT,               -- Feanor's own user there, whose events are ignored
	expires_at INTEGER,             -- when the access token expires, epoch ms
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	UNIQUE (integration, account)
);
CREATE TABLE routes (
	connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
	scope TEXT NOT NULL,            -- the integration's own key: for Linear `<team>`, or `<team>/<project>`
	repo TEXT NOT NULL,
	input INTEGER NOT NULL DEFAULT 1,       -- 1 when requests in this scope start tasks in `repo`
	output_events TEXT NOT NULL DEFAULT '', -- comma list of the events posted there
	PRIMARY KEY (connection_id, scope)
);
CREATE INDEX routes_repo ON routes (repo);
CREATE TABLE task_origins (
	integration TEXT NOT NULL,
	external_ref TEXT NOT NULL,     -- the item's own ID there (a Linear issue's UUID, not JOP-n)
	repo TEXT NOT NULL,             -- lowercase
	issue INTEGER,                  -- the tracking issue
	external_session TEXT,          -- the conversation, such as a Linear agent session
	thread TEXT,                    -- the thread replies go in, when it isn't the session
	PRIMARY KEY (integration, external_ref)
);
CREATE INDEX task_origins_task ON task_origins (repo, issue);
-- A spec's delivery steps as tasks of their own. Nothing writes it until step 4 of the spec.
CREATE TABLE step_tasks (
	repo TEXT NOT NULL,             -- lowercase
	parent_issue INTEGER NOT NULL,  -- the parent task's tracking issue
	step INTEGER NOT NULL,          -- 1 is the first
	issue INTEGER,                  -- the step's own tracking issue
	title TEXT NOT NULL,
	external_ref TEXT,              -- its mirror in the parent's origin, such as a Linear sub-issue
	PRIMARY KEY (repo, parent_issue, step)
);

INSERT INTO connections (id, integration, account, secret_enc, refresh_enc, bot_user_id, expires_at, created_at)
SELECT 'linear:' || linear_org_id, 'linear', linear_org_id, app_token_enc, refresh_token_enc, app_user_id, expires_at, created_at FROM workspaces ORDER BY rowid;
INSERT INTO routes (connection_id, scope, repo)
SELECT 'linear:' || linear_org_id, linear_team_id || iif(linear_project_id = '', '', '/' || linear_project_id), repo FROM links ORDER BY rowid;
INSERT INTO task_origins (integration, external_ref, repo, issue, external_session)
SELECT 'linear', linear_issue_id, repo, tracking_issue, agent_session_id FROM sessions ORDER BY rowid;

-- The old tables stay for one release, so a rollback works: this release writes both
-- (src/data/old-tables.ts). The Worker before it writes only the old ones, between this migration and
-- the deploy and again after a rollback, and Linear replaces a refresh token each time it is used. So
-- these triggers copy every write to an old table across. They go when the old tables are dropped.
CREATE TRIGGER workspaces_insert AFTER INSERT ON workspaces BEGIN
	INSERT INTO connections (id, integration, account, secret_enc, refresh_enc, bot_user_id, expires_at, created_at)
	VALUES ('linear:' || NEW.linear_org_id, 'linear', NEW.linear_org_id, NEW.app_token_enc, NEW.refresh_token_enc, NEW.app_user_id, NEW.expires_at, NEW.created_at)
	ON CONFLICT(id) DO UPDATE SET secret_enc = excluded.secret_enc, refresh_enc = excluded.refresh_enc, bot_user_id = excluded.bot_user_id, expires_at = excluded.expires_at;
END;
CREATE TRIGGER workspaces_update AFTER UPDATE ON workspaces BEGIN
	UPDATE connections SET secret_enc = NEW.app_token_enc, refresh_enc = NEW.refresh_token_enc, bot_user_id = NEW.app_user_id, expires_at = NEW.expires_at
	WHERE id = 'linear:' || NEW.linear_org_id;
END;
CREATE TRIGGER workspaces_delete AFTER DELETE ON workspaces BEGIN
	DELETE FROM connections WHERE id = 'linear:' || OLD.linear_org_id;
END;
CREATE TRIGGER links_insert AFTER INSERT ON links BEGIN
	INSERT INTO routes (connection_id, scope, repo)
	VALUES ('linear:' || NEW.linear_org_id, NEW.linear_team_id || iif(NEW.linear_project_id = '', '', '/' || NEW.linear_project_id), NEW.repo)
	ON CONFLICT(connection_id, scope) DO UPDATE SET repo = excluded.repo;
END;
CREATE TRIGGER links_update AFTER UPDATE ON links BEGIN
	UPDATE routes SET repo = NEW.repo
	WHERE connection_id = 'linear:' || NEW.linear_org_id AND scope = NEW.linear_team_id || iif(NEW.linear_project_id = '', '', '/' || NEW.linear_project_id);
END;
CREATE TRIGGER links_delete AFTER DELETE ON links BEGIN
	DELETE FROM routes
	WHERE connection_id = 'linear:' || OLD.linear_org_id AND scope = OLD.linear_team_id || iif(OLD.linear_project_id = '', '', '/' || OLD.linear_project_id);
END;
CREATE TRIGGER sessions_insert AFTER INSERT ON sessions BEGIN
	INSERT INTO task_origins (integration, external_ref, repo, issue, external_session)
	VALUES ('linear', NEW.linear_issue_id, NEW.repo, NEW.tracking_issue, NEW.agent_session_id)
	ON CONFLICT(integration, external_ref) DO UPDATE SET repo = excluded.repo, issue = excluded.issue, external_session = excluded.external_session;
END;
CREATE TRIGGER sessions_update AFTER UPDATE ON sessions BEGIN
	UPDATE task_origins SET repo = NEW.repo, issue = NEW.tracking_issue, external_session = NEW.agent_session_id
	WHERE integration = 'linear' AND external_ref = NEW.linear_issue_id;
END;
CREATE TRIGGER sessions_delete AFTER DELETE ON sessions BEGIN
	DELETE FROM task_origins WHERE integration = 'linear' AND external_ref = OLD.linear_issue_id;
END;
