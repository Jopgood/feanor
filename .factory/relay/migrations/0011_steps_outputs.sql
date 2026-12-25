-- Steps for every origin, and output-only connections (specs/integrations.md, delivery step 4).
-- The spec a step delivers, so asking for the same spec's steps again finds them instead of adding more.
ALTER TABLE step_tasks ADD COLUMN spec TEXT;
-- When the step was started, epoch ms; null until then. Setting it is what stops a second start.
ALTER TABLE step_tasks ADD COLUMN started_at INTEGER;
CREATE UNIQUE INDEX step_tasks_issue ON step_tasks (repo, issue);
-- The item's page in its integration, such as a Linear issue's. Null for a task from before this, or with no page.
ALTER TABLE task_origins ADD COLUMN url TEXT;
-- The console's address when the route's events were chosen: the watchdog posts links to it with no request to read it from.
ALTER TABLE routes ADD COLUMN console TEXT;
