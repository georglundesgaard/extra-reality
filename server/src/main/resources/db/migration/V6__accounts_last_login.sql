-- Round-6 Task 483: "has this friend logged in yet, and when?" — nothing recorded it before.
-- Nullable stamp because NULL is the honest answer for an account that has never logged in
-- (a default of now() would claim a visit that never happened); the counter starts at 0 so
-- existing rows read as "never seen" rather than as one anonymous visit.
ALTER TABLE accounts ADD COLUMN last_login_at TIMESTAMPTZ;
ALTER TABLE accounts ADD COLUMN login_count INT NOT NULL DEFAULT 0;
