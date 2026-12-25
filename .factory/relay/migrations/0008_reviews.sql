-- Reviews of Feanor's own pull requests (specs/review-stage.md): one `reviews` row per review that ran
-- to the end or failed twice, and its `findings`, the rejected ones included. The runner posts both
-- (`POST /runner/reviews`). Like `steps`, they are kept: nothing deletes them on a schedule.
CREATE TABLE reviews (
	id TEXT PRIMARY KEY,            -- UUID made by the runner
	repo TEXT NOT NULL,             -- lowercased, from the OIDC token
	issue INTEGER NOT NULL,         -- the task's tracking issue
	pr INTEGER NOT NULL,
	run_url TEXT NOT NULL,          -- the Actions run, as in `steps`
	round INTEGER NOT NULL,         -- 1 is the task's first review
	base_sha TEXT NOT NULL,         -- where the reviewed diff starts
	head_sha TEXT NOT NULL,         -- the last commit it covers
	full_diff INTEGER NOT NULL,     -- 1 for the whole pull request, 0 for the changes since the last review
	outcome TEXT NOT NULL,          -- fix | done | failed
	created_at INTEGER NOT NULL     -- the relay's clock, epoch ms
);
CREATE INDEX reviews_pr ON reviews (repo, pr, created_at);
CREATE INDEX reviews_task ON reviews (repo, issue);

CREATE TABLE findings (
	review_id TEXT NOT NULL,
	seq INTEGER NOT NULL,           -- order in the review
	lens TEXT NOT NULL,
	verdict TEXT NOT NULL,          -- bug | nit | pre_existing; the finder's own when rejected
	severity TEXT NOT NULL,         -- high | medium | low; the finder's own when rejected
	file TEXT NOT NULL,
	line INTEGER,                   -- NULL when it is about the whole file
	title TEXT NOT NULL,
	detail TEXT NOT NULL,
	agreed INTEGER NOT NULL,        -- 1 when a quorum of verifiers said it is real, 0 when rejected
	votes_real INTEGER NOT NULL,    -- how many verifiers said it is real
	votes TEXT NOT NULL,            -- JSON array: each verifier's vote
	carried_from TEXT,              -- JSON {review_id, seq}: the earlier finding, for a bug checked again
	PRIMARY KEY (review_id, seq)
);
