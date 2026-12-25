-- Feanor on its own (specs/integrations.md, delivery step 3).
-- The account a task was asked from, such as a Linear workspace, so its messages go back there when its
-- repository is connected to more than one. Null for a task from before this, or with no account.
ALTER TABLE task_origins ADD COLUMN account TEXT;
-- Images added to a task written in the console. The row is written before its object in R2
-- (`uploads/<repo>/<id>`, in the TRACES bucket) and deleted after it.
CREATE TABLE uploads (
	id TEXT PRIMARY KEY,            -- a random UUID
	repo TEXT NOT NULL,             -- lowercase
	issue INTEGER,                  -- the task's tracking issue; null until a task uses it
	type TEXT NOT NULL,             -- the image's media type, from its own bytes
	bytes INTEGER NOT NULL,
	created_by TEXT NOT NULL,       -- the GitHub login that added it
	created_at INTEGER NOT NULL     -- epoch ms
);
CREATE INDEX uploads_created ON uploads (created_at);
