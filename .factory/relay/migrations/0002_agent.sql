-- Linear agent install: the app user's id and when the app token expires.
ALTER TABLE workspaces ADD COLUMN app_user_id TEXT;
ALTER TABLE workspaces ADD COLUMN expires_at INTEGER;
