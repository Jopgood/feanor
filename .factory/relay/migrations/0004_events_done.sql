-- A delivery is claimed when it arrives (done = 0) and marked done once its work has finished.
-- A claim that never finished (the Worker was stopped mid-work) can be taken again by the sender's
-- retry, so an event is no longer lost when its first attempt dies. Rows already here are done.
ALTER TABLE events ADD COLUMN done INTEGER NOT NULL DEFAULT 1;
