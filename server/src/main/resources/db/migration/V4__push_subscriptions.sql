-- Web-push subscriptions (round-6 Task 6): one row per browser/device endpoint. account_id links
-- the device to its player; endpoint is globally unique per the Push API contract.
CREATE TABLE push_subscriptions (
  id SERIAL PRIMARY KEY,
  account_id INT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
