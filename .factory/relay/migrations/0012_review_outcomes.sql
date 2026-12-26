-- What happened to reviews and their findings (specs/review-measures.md, delivery step 2): outcomes,
-- the requester's review comments, and merges and reverts. Kept as long as the reviews: nothing
-- deletes them on a schedule.

-- What a review ran with. All null on older rows, and from a runner that doesn't send them yet.
ALTER TABLE reviews ADD COLUMN preset TEXT;
ALTER TABLE reviews ADD COLUMN trace_id TEXT;     -- the review stage's row in `traces`, which may have expired
ALTER TABLE reviews ADD COLUMN settings TEXT;     -- JSON: model, effort, lenses, verifiers, quorum, budget_usd

-- Append-only: a finding's current outcome is a person's latest, else the factory's latest.
-- It has no `repo`, so like `findings` it is reached only through its review.
CREATE TABLE finding_outcomes (
	id INTEGER PRIMARY KEY AUTOINCREMENT,   -- the order they were set in
	review_id TEXT NOT NULL,                -- with `seq`, the finding as first reported
	seq INTEGER NOT NULL,
	outcome TEXT NOT NULL,                  -- fixed | wrong | unimportant | open
	source TEXT NOT NULL,                   -- review | implement (the factory), reply | console (a person)
	set_by TEXT,                            -- the person's GitHub login
	note TEXT,
	commit_sha TEXT,
	comment_kind TEXT,                      -- with `comment_id`, the reply's row in `review_comments`
	comment_id INTEGER,
	trace_id TEXT,
	created_at INTEGER NOT NULL             -- the relay's clock, epoch ms
);
CREATE INDEX finding_outcomes_finding ON finding_outcomes (review_id, seq);
-- One outcome per finding and comment. Outcomes without a comment are checked by the insert (data/outcomes.ts).
CREATE UNIQUE INDEX finding_outcomes_comment ON finding_outcomes (review_id, seq, comment_kind, comment_id) WHERE comment_id IS NOT NULL;

CREATE TABLE review_comments (
	repo TEXT NOT NULL,             -- lowercased, from the OIDC token
	kind TEXT NOT NULL,             -- review (a summary) | line
	github_id INTEGER NOT NULL,     -- GitHub numbers each kind on its own
	pr INTEGER NOT NULL,
	issue INTEGER,                  -- the task's tracking issue, when known
	author TEXT NOT NULL,
	path TEXT,
	line INTEGER,
	body TEXT NOT NULL,             -- redacted by the runner
	url TEXT NOT NULL,
	review_id TEXT,                 -- with `seq`, the finding it replies to, as first reported
	seq INTEGER,
	created_at INTEGER NOT NULL,    -- when it was written on GitHub, epoch ms
	result TEXT,                    -- changed | unchanged; null until a run handles it
	note TEXT,                      -- what changed, or why nothing did
	commit_sha TEXT,
	trace_id TEXT,
	PRIMARY KEY (repo, kind, github_id)
);
CREATE INDEX review_comments_pr ON review_comments (repo, pr);
CREATE INDEX review_comments_task ON review_comments (repo, issue);

-- Pull requests that were reviewed, failed reviews included. The cron keeps them up to date (pull-watch.ts).
CREATE TABLE pull_requests (
	repo TEXT NOT NULL,             -- lowercase
	pr INTEGER NOT NULL,
	issue INTEGER NOT NULL,         -- the task whose review came first
	state TEXT NOT NULL,            -- open | merged | closed (without merging)
	merged_at INTEGER,              -- epoch ms, as the other times here
	merge_sha TEXT,
	reverted_at INTEGER,
	reverted_by TEXT,               -- the reverting commit
	checked_at INTEGER,             -- when the cron last tried to check it
	commits_read_to INTEGER,        -- once merged: the default branch was read for reverts up to here
	PRIMARY KEY (repo, pr)
);
-- The pull requests already reviewed; the cron finds which are merged.
INSERT OR IGNORE INTO pull_requests (repo, pr, issue, state) SELECT repo, pr, issue, 'open' FROM reviews ORDER BY created_at, rowid;
