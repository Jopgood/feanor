-- Task budget raises: the requester's "raise the budget to $N" reply, posted by the runner
-- (`POST /runner/budget`). One row per tracking issue; a newer raise replaces the older one.
-- `repo` is the calling repository from the OIDC token, lowercased.
CREATE TABLE budgets (
	repo TEXT NOT NULL,
	issue INTEGER NOT NULL,
	budget_usd REAL NOT NULL,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (repo, issue)
);
