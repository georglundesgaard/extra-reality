-- Soft-delete for accounts (round-6 Task 3): a disabled account cannot log in, and existing
-- sessions for it are rejected at the gate. Restore by clearing the flag — nothing is dropped.
ALTER TABLE accounts ADD COLUMN disabled BOOLEAN NOT NULL DEFAULT FALSE;
